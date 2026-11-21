import { spawnSync } from 'node:child_process'
import { existsSync, statSync } from 'node:fs'
import { MissingDependencyError } from '../errors.js'
import {
  DEFAULT_WHISPER_MODEL,
  offlinePaths,
  VAD_MODEL,
  WHISPER_MODELS,
  type OfflinePaths,
  type WhisperModel,
} from './catalog.js'
import { diarizerReady, DIARIZER_HINT } from './diarize.js'
import { detectGpu } from './setup.js'

/**
 * Is offline mode ready? Cheap checks only (files, the GPU, the engine
 * answering --help): `vtp doctor` runs this, and it never loads a model.
 * `vtp offline setup` ends with the real proof (a model load on the GPU).
 */

export interface OfflineCheck {
  name: string
  ok: boolean
  detail: string
  hint?: string
  /** Offline runs fail without it (the diarizer isn't: --no-speakers). */
  required: boolean
}

const SETUP_HINT = 'run `vtp offline setup`'

function sizeOk(path: string, bytes: number | undefined): boolean {
  return existsSync(path) && (!bytes || statSync(path).size === bytes)
}

/** Models already on disk, by name. */
export function installedModels(paths: OfflinePaths = offlinePaths()): WhisperModel[] {
  return (Object.keys(WHISPER_MODELS) as WhisperModel[]).filter((m) =>
    sizeOk(paths.whisper(m), WHISPER_MODELS[m].bytes)
  )
}

export async function offlineChecks(
  opts: { model?: WhisperModel; paths?: OfflinePaths } = {}
): Promise<OfflineCheck[]> {
  const paths = opts.paths ?? offlinePaths()
  const model = opts.model ?? DEFAULT_WHISPER_MODEL
  const checks: OfflineCheck[] = []

  const gpu = detectGpu()
  checks.push(
    gpu
      ? {
          name: 'offline gpu',
          ok: true,
          detail: `${gpu.name} (${Math.round(gpu.memoryMiB / 1024)} GB, driver ${gpu.driver})`,
          required: true,
        }
      : {
          name: 'offline gpu',
          ok: false,
          detail: 'nvidia-smi found no NVIDIA GPU',
          hint: 'offline mode runs Whisper on an NVIDIA GPU',
          required: true,
        }
  )

  if (!existsSync(paths.server)) {
    checks.push({
      name: 'offline engine',
      ok: false,
      detail: `not built (${paths.server})`,
      hint: SETUP_HINT,
      required: true,
    })
  } else {
    const r = spawnSync(paths.server, ['--help'], { encoding: 'utf8', timeout: 15_000 })
    const ok = r.status === 0 && /whisper|--model/i.test(`${r.stdout}${r.stderr}`)
    checks.push({
      name: 'offline engine',
      ok,
      detail: ok
        ? `${paths.server}${paths.serverFromEnv ? ' (VTP_WHISPER_SERVER)' : ''}`
        : `${paths.server} doesn't run (${r.error?.message ?? `exit ${r.status}`})`,
      ...(ok
        ? {}
        : { hint: `${SETUP_HINT}; or point VTP_WHISPER_SERVER at a working whisper-server` }),
      required: true,
    })
  }

  const info = WHISPER_MODELS[model]
  const have = installedModels(paths)
  checks.push(
    sizeOk(paths.whisper(model), info.bytes)
      ? {
          name: 'offline model',
          ok: true,
          detail: `${model} (${paths.whisper(model)})${have.length > 1 ? `; also ${have.filter((m) => m !== model).join(', ')}` : ''}`,
          required: true,
        }
      : {
          name: 'offline model',
          ok: false,
          detail: `${model} not downloaded`,
          hint: `${SETUP_HINT}${model === DEFAULT_WHISPER_MODEL ? '' : ` --model ${model}`}`,
          required: true,
        }
  )
  checks.push(
    sizeOk(paths.vad, VAD_MODEL.bytes)
      ? { name: 'offline vad', ok: true, detail: paths.vad, required: true }
      : {
          name: 'offline vad',
          ok: false,
          detail: 'Silero VAD not downloaded',
          hint: SETUP_HINT,
          required: true,
        }
  )

  const models = existsSync(paths.segmentation) && existsSync(paths.embedding)
  let sherpa: string | null = null
  try {
    await diarizerReady()
  } catch (error) {
    sherpa = error instanceof Error ? error.message : String(error)
  }
  checks.push(
    models && !sherpa
      ? {
          name: 'offline speakers',
          ok: true,
          detail: 'pyannote 3.0 + WeSpeaker ResNet34-LM (sherpa-onnx, CPU)',
          required: false,
        }
      : {
          name: 'offline speakers',
          ok: false,
          detail: sherpa ?? 'diarizer models not downloaded',
          hint: sherpa ? DIARIZER_HINT : `${SETUP_HINT}; or run offline with --no-speakers`,
          required: false,
        }
  )
  return checks
}

/**
 * Before an offline run reads a single file: is the engine there, the model,
 * the VAD, and the diarizer when voices are wanted? Throws the missing piece
 * with the command that fixes it.
 */
export function offlinePreflight(
  opts: { model?: WhisperModel; speakers?: boolean; paths?: OfflinePaths } = {}
): void {
  const paths = opts.paths ?? offlinePaths()
  const model = opts.model ?? DEFAULT_WHISPER_MODEL
  const fix = `${SETUP_HINT}${model === DEFAULT_WHISPER_MODEL ? '' : ` --model ${model}`} (then \`vtp doctor --offline\`)`
  if (!existsSync(paths.server)) {
    throw new MissingDependencyError(`offline mode isn't set up: no engine at ${paths.server}`, fix)
  }
  if (!sizeOk(paths.whisper(model), WHISPER_MODELS[model].bytes)) {
    throw new MissingDependencyError(
      `offline mode has no ${model} model (${paths.whisper(model)})`,
      fix
    )
  }
  if (!sizeOk(paths.vad, VAD_MODEL.bytes)) {
    throw new MissingDependencyError(`offline mode has no VAD model (${paths.vad})`, fix)
  }
  if ((opts.speakers ?? true) && !(existsSync(paths.segmentation) && existsSync(paths.embedding))) {
    throw new MissingDependencyError(
      "offline mode can't tell voices apart: the diarizer's models aren't downloaded",
      `${SETUP_HINT}, or pass --no-speakers`
    )
  }
}
