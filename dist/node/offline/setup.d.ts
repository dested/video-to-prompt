import { type OfflinePaths, type WhisperModel } from './catalog.js';
/**
 * `vtp offline setup`: the one step of offline mode that uses the network.
 * Builds whisper.cpp with CUDA from a pinned release and downloads the
 * models, each checked against its published sha256. Idempotent: what's
 * already there is kept, so running it again only fills gaps.
 */
export interface GpuInfo {
    name: string;
    memoryMiB: number;
    /** "8.9" for an RTX 4090. */
    computeCap: string;
    driver: string;
}
/** The first NVIDIA GPU nvidia-smi reports, or null. Linux, WSL (its nvidia-smi lives in /usr/lib/wsl/lib) or Windows. */
export declare function detectGpu(): GpuInfo | null;
export interface Toolchain {
    nvcc: string;
    cudaVersion: string;
    cmake: string;
    /** A g++ nvcc accepts, when the default one is newer than this CUDA supports. */
    hostCxx?: string;
}
/** The newest g++ major a CUDA release accepts as nvcc's host compiler. */
export declare function maxGccFor(cudaVersion: string): number;
export declare const TOOLCHAIN_HINT = "building the engine needs the CUDA toolkit (nvcc + cuBLAS) and cmake. Ubuntu/WSL: add NVIDIA's apt repo (https://developer.nvidia.com/cuda-downloads \u2192 Linux \u2192 x86_64 \u2192 Ubuntu \u2192 deb (network)), then `sudo apt install cuda-toolkit cmake`, and run `vtp offline setup` again. Or build whisper.cpp yourself with -DGGML_CUDA=1 and point VTP_WHISPER_SERVER at its whisper-server";
export declare function findToolchain(env?: NodeJS.ProcessEnv): Toolchain | {
    missing: string[];
};
export type SetupEvent = {
    kind: 'step';
    step: string;
    detail?: string;
} | {
    kind: 'download';
    file: string;
    done: number;
    total: number;
} | {
    kind: 'log';
    line: string;
};
export interface SetupOptions {
    model?: WhisperModel;
    /** Also fetch the diarizer's models. Default true. */
    speakers?: boolean;
    paths?: OfflinePaths;
    onEvent?: (e: SetupEvent) => void;
    signal?: AbortSignal;
}
export interface SetupStep {
    name: string;
    ok: boolean;
    detail: string;
    hint?: string;
}
export interface SetupResult {
    ok: boolean;
    dir: string;
    steps: SetupStep[];
}
/** Fill the offline folder. Every step reports; one failing doesn't stop the downloads after it. */
export declare function offlineSetup(opts?: SetupOptions): Promise<SetupResult>;
