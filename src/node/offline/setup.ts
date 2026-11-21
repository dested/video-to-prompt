import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { cpus } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SAMPLE_RATE } from '../../audio.js'
import { throwIfAborted } from '../../cancel.js'
import { MissingDependencyError, VtpError } from '../errors.js'
import {
  EMBEDDING_MODEL,
  offlinePaths,
  SEGMENTATION_MODEL,
  VAD_MODEL,
  WHISPER_CPP_SOURCE,
  WHISPER_CPP_VERSION,
  WHISPER_MODELS,
  type Asset,
  type OfflinePaths,
  type WhisperModel,
} from './catalog.js'
import { WhisperEngine } from './whisper.js'

/**
 * `vtp offline setup`: the one step of offline mode that uses the network.
 * Builds whisper.cpp with CUDA from a pinned release and downloads the
 * models, each checked against its published sha256. Idempotent: what's
 * already there is kept, so running it again only fills gaps.
 */

export interface GpuInfo {
  name: string
  memoryMiB: number
  /** "8.9" for an RTX 4090. */
  computeCap: string
  driver: string
}

/** The first NVIDIA GPU nvidia-smi reports, or null. Linux, WSL (its nvidia-smi lives in /usr/lib/wsl/lib) or Windows. */
export function detectGpu(): GpuInfo | null {
  for (const bin of ['nvidia-smi', '/usr/lib/wsl/lib/nvidia-smi']) {
    const r = spawnSync(
      bin,
      ['--query-gpu=name,memory.total,compute_cap,driver_version', '--format=csv,noheader,nounits'],
      { encoding: 'utf8', timeout: 10_000 }
    )
    if (r.status !== 0 || !r.stdout) continue
    const [name, mem, cap, driver] = (r.stdout.split('\n')[0] ?? '').split(',').map((s) => s.trim())
    if (!name || !cap) continue
    return { name, memoryMiB: Number(mem) || 0, computeCap: cap, driver: driver ?? '' }
  }
  return null
}

export interface Toolchain {
  nvcc: string
  cudaVersion: string
  cmake: string
  /** A g++ nvcc accepts, when the default one is newer than this CUDA supports. */
  hostCxx?: string
}

function which(cmd: string): string | null {
  const r = spawnSync('sh', ['-c', `command -v ${cmd}`], { encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() || null : null
}

/** The newest g++ major a CUDA release accepts as nvcc's host compiler. */
export function maxGccFor(cudaVersion: string): number {
  const [major = 0, minor = 0] = cudaVersion.split('.').map(Number)
  if (major >= 13) return 15
  if (major === 12 && minor >= 8) return 14
  if (major === 12 && minor >= 4) return 13
  return 12
}

export const TOOLCHAIN_HINT =
  "building the engine needs the CUDA toolkit (nvcc + cuBLAS) and cmake. Ubuntu/WSL: add NVIDIA's apt repo (https://developer.nvidia.com/cuda-downloads → Linux → x86_64 → Ubuntu → deb (network)), then `sudo apt install cuda-toolkit cmake`, and run `vtp offline setup` again. Or build whisper.cpp yourself with -DGGML_CUDA=1 and point VTP_WHISPER_SERVER at its whisper-server"

export function findToolchain(
  env: NodeJS.ProcessEnv = process.env
): Toolchain | { missing: string[] } {
  const missing: string[] = []
  const nvcc =
    which('nvcc') ??
    [env.CUDA_HOME, env.CUDA_PATH, '/usr/local/cuda']
      .filter((d): d is string => Boolean(d))
      .map((d) => join(d, 'bin', 'nvcc'))
      .find((p) => existsSync(p)) ??
    null
  const cmake = which('cmake')
  if (!nvcc) missing.push('nvcc (CUDA toolkit)')
  if (!cmake) missing.push('cmake')
  if (!nvcc || !cmake) return { missing }
  const v = spawnSync(nvcc, ['--version'], { encoding: 'utf8' })
  const cudaVersion = /release (\d+\.\d+)/.exec(v.stdout ?? '')?.[1] ?? '0.0'
  const gccMajor = Number(
    /(\d+)\./.exec(spawnSync('g++', ['-dumpversion'], { encoding: 'utf8' }).stdout ?? '')?.[1] ?? 0
  )
  const max = maxGccFor(cudaVersion)
  let hostCxx: string | undefined
  if (gccMajor > max) {
    for (let n = max; n >= 9; n--) {
      const found = which(`g++-${n}`)
      if (found) {
        hostCxx = found
        break
      }
    }
    if (!hostCxx) {
      return {
        missing: [
          `a g++ no newer than ${max} for CUDA ${cudaVersion} (this g++ is ${gccMajor}; \`sudo apt install g++-${max}\`)`,
        ],
      }
    }
  }
  return { nvcc, cudaVersion, cmake, ...(hostCxx ? { hostCxx } : {}) }
}

export type SetupEvent =
  | { kind: 'step'; step: string; detail?: string }
  | { kind: 'download'; file: string; done: number; total: number }
  | { kind: 'log'; line: string }

export interface SetupOptions {
  model?: WhisperModel
  /** Also fetch the diarizer's models. Default true. */
  speakers?: boolean
  paths?: OfflinePaths
  onEvent?: (e: SetupEvent) => void
  signal?: AbortSignal
}

export interface SetupStep {
  name: string
  ok: boolean
  detail: string
  hint?: string
}

export interface SetupResult {
  ok: boolean
  dir: string
  steps: SetupStep[]
}

async function download(
  asset: Asset,
  dest: string,
  opts: SetupOptions
): Promise<'kept' | 'downloaded'> {
  if (asset.bytes && existsSync(dest) && statSync(dest).size === asset.bytes) return 'kept'
  mkdirSync(dirname(dest), { recursive: true })
  const part = `${dest}.part`
  const res = await fetch(asset.url, {
    ...(opts.signal ? { signal: opts.signal } : {}),
    redirect: 'follow',
  })
  if (!res.ok || !res.body)
    throw new VtpError(
      `couldn't download ${asset.url} (HTTP ${res.status})`,
      'check the network and run `vtp offline setup` again'
    )
  const hash = createHash('sha256')
  let done = 0
  let lastTick = 0
  const reader = res.body.getReader()
  async function* chunks(): AsyncGenerator<Uint8Array> {
    for (;;) {
      const { done: end, value } = await reader.read()
      if (end) return
      hash.update(value)
      done += value.length
      const now = Date.now()
      if (now - lastTick > 500) {
        lastTick = now
        opts.onEvent?.({ kind: 'download', file: asset.file, done, total: asset.bytes ?? 0 })
      }
      yield value
    }
  }
  await pipeline(Readable.from(chunks()), createWriteStream(part))
  const sha = hash.digest('hex')
  if (asset.sha256 && sha !== asset.sha256) {
    rmSync(part, { force: true })
    throw new VtpError(
      `${asset.file} failed its checksum (got ${sha.slice(0, 12)}, want ${asset.sha256.slice(0, 12)})`,
      'run `vtp offline setup` again; if it repeats, the upstream file changed and vtp needs a new pin'
    )
  }
  renameSync(part, dest)
  return 'downloaded'
}

function run(cmd: string, args: string[], opts: SetupOptions & { cwd?: string }): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const tail: string[] = []
    const take = (d: Buffer) => {
      for (const line of String(d).split(/\r?\n/)) {
        if (!line.trim()) continue
        tail.push(line)
        if (tail.length > 30) tail.shift()
        opts.onEvent?.({ kind: 'log', line })
      }
    }
    child.stdout?.on('data', take)
    child.stderr?.on('data', take)
    const onAbort = () => child.kill('SIGKILL')
    opts.signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', reject)
    child.on('close', (code) => {
      opts.signal?.removeEventListener('abort', onAbort)
      if (code === 0) resolve()
      else
        reject(
          new VtpError(
            `${cmd} ${args[0] ?? ''} failed (exit ${code}): ${tail.slice(-8).join(' | ')}`
          )
        )
    })
  })
}

/** whisper.cpp with CUDA, statically linked against itself, into the offline folder. */
async function buildEngine(
  paths: OfflinePaths,
  tc: Toolchain,
  gpu: GpuInfo | null,
  opts: SetupOptions
): Promise<string> {
  const src = paths.engineDir
  if (!existsSync(join(src, 'CMakeLists.txt'))) {
    const tarball = join(paths.root, `whisper.cpp-${WHISPER_CPP_VERSION}.tar.gz`)
    opts.onEvent?.({
      kind: 'step',
      step: 'engine',
      detail: `downloading whisper.cpp ${WHISPER_CPP_VERSION} source`,
    })
    await download(
      { file: `whisper.cpp-${WHISPER_CPP_VERSION}.tar.gz`, url: WHISPER_CPP_SOURCE },
      tarball,
      opts
    )
    mkdirSync(src, { recursive: true })
    await run('tar', ['-xzf', tarball, '-C', src, '--strip-components=1'], opts)
    rmSync(tarball, { force: true })
  }
  const arch = gpu ? gpu.computeCap.replace('.', '') : 'native'
  opts.onEvent?.({
    kind: 'step',
    step: 'engine',
    detail: `building with CUDA ${tc.cudaVersion} for sm_${arch} (several minutes)`,
  })
  await run(
    tc.cmake,
    [
      '-S',
      src,
      '-B',
      join(src, 'build'),
      '-DCMAKE_BUILD_TYPE=Release',
      '-DGGML_CUDA=ON',
      `-DCMAKE_CUDA_ARCHITECTURES=${arch}`,
      `-DCMAKE_CUDA_COMPILER=${tc.nvcc}`,
      ...(tc.hostCxx ? [`-DCMAKE_CUDA_HOST_COMPILER=${tc.hostCxx}`] : []),
      '-DBUILD_SHARED_LIBS=OFF',
      '-DWHISPER_BUILD_TESTS=OFF',
      '-DWHISPER_SDL2=OFF',
      '-DWHISPER_CURL=OFF',
    ],
    opts
  )
  await run(
    tc.cmake,
    [
      '--build',
      join(src, 'build'),
      '--config',
      'Release',
      '-j',
      String(Math.max(2, cpus().length)),
      '--target',
      'whisper-server',
    ],
    opts
  )
  if (!existsSync(paths.server))
    throw new VtpError(`the build finished but ${paths.server} isn't there`)
  return paths.server
}

/** Fill the offline folder. Every step reports; one failing doesn't stop the downloads after it. */
export async function offlineSetup(opts: SetupOptions = {}): Promise<SetupResult> {
  const paths = opts.paths ?? offlinePaths()
  const model = opts.model ?? 'large-v3'
  const steps: SetupStep[] = []
  mkdirSync(paths.models, { recursive: true })
  const attempt = async (name: string, fn: () => Promise<string>) => {
    throwIfAborted(opts.signal)
    opts.onEvent?.({ kind: 'step', step: name })
    try {
      steps.push({ name, ok: true, detail: await fn() })
    } catch (error) {
      throwIfAborted(opts.signal)
      steps.push({
        name,
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
        ...(error instanceof VtpError && error.hint ? { hint: error.hint } : {}),
      })
    }
  }

  const gpu = detectGpu()
  steps.push(
    gpu
      ? {
          name: 'gpu',
          ok: true,
          detail: `${gpu.name}, ${Math.round(gpu.memoryMiB / 1024)} GB, sm_${gpu.computeCap.replace('.', '')}, driver ${gpu.driver}`,
        }
      : {
          name: 'gpu',
          ok: false,
          detail: 'nvidia-smi found no NVIDIA GPU',
          hint: 'offline mode runs Whisper on an NVIDIA GPU; install the driver (on WSL, the Windows driver brings CUDA in)',
        }
  )

  await attempt('engine', async () => {
    if (existsSync(paths.server))
      return `${paths.server}${paths.serverFromEnv ? ' (VTP_WHISPER_SERVER)' : ' (already built)'}`
    const tc = findToolchain()
    if ('missing' in tc)
      throw new MissingDependencyError(
        `can't build the engine: no ${tc.missing.join(', no ')}`,
        TOOLCHAIN_HINT
      )
    return buildEngine(paths, tc, gpu, opts)
  })

  const fetchModel = (name: string, asset: Asset, dest: string) =>
    attempt(name, async () => `${dest} (${await download(asset, dest, opts)})`)
  await fetchModel(`model ${model}`, WHISPER_MODELS[model], paths.whisper(model))
  await fetchModel('vad', VAD_MODEL, paths.vad)

  if (opts.speakers ?? true) {
    await attempt('diarizer segmentation', async () => {
      if (existsSync(paths.segmentation)) return `${paths.segmentation} (kept)`
      const tarball = join(paths.models, 'segmentation.tar.bz2')
      await download({ ...SEGMENTATION_MODEL, file: 'segmentation.tar.bz2' }, tarball, opts)
      const tmp = join(paths.models, '.segmentation')
      mkdirSync(tmp, { recursive: true })
      await run('tar', ['-xjf', tarball, '-C', tmp, SEGMENTATION_MODEL.member], opts)
      renameSync(join(tmp, SEGMENTATION_MODEL.member), paths.segmentation)
      rmSync(tmp, { recursive: true, force: true })
      rmSync(tarball, { force: true })
      return `${paths.segmentation} (downloaded)`
    })
    await fetchModel('diarizer embeddings', EMBEDDING_MODEL, paths.embedding)
  }

  // The proof: the engine loads the model and hears two seconds of silence, on the GPU.
  if (
    steps.find((s) => s.name === 'engine')?.ok &&
    steps.find((s) => s.name === `model ${model}`)?.ok
  ) {
    await attempt('engine check', async () => {
      const started = Date.now()
      const engine = await WhisperEngine.start({
        server: paths.server,
        model: paths.whisper(model),
        ...(existsSync(paths.vad) ? { vad: paths.vad } : {}),
        onLog: (line) => opts.onEvent?.({ kind: 'log', line }),
        ...(opts.signal ? { signal: opts.signal } : {}),
      })
      try {
        await engine.transcribe(new Float32Array(SAMPLE_RATE * 2), { language: 'en' })
        if (!engine.onGpu()) {
          throw new VtpError(
            'the engine runs, but on the CPU: whisper.cpp found no CUDA device',
            'rebuild: delete the engine folder and run `vtp offline setup` again with the CUDA toolkit installed'
          )
        }
        return `loads ${model} on the GPU in ${((Date.now() - started) / 1000).toFixed(1)} s`
      } finally {
        await engine.close()
      }
    })
  }

  return { ok: steps.every((s) => s.ok), dir: paths.root, steps }
}
