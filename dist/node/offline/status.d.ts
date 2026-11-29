import { type OfflinePaths, type WhisperModel } from './catalog.js';
/**
 * Is offline mode ready? Cheap checks only (files, the GPU, the engine
 * answering --help): `vtp doctor` runs this, and it never loads a model.
 * `vtp offline setup` ends with the real proof (a model load on the GPU).
 */
export interface OfflineCheck {
    name: string;
    ok: boolean;
    detail: string;
    hint?: string;
    /** Offline runs fail without it (the diarizer isn't: --no-speakers). */
    required: boolean;
}
/** Models already on disk, by name. */
export declare function installedModels(paths?: OfflinePaths): WhisperModel[];
export declare function offlineChecks(opts?: {
    model?: WhisperModel;
    paths?: OfflinePaths;
}): Promise<OfflineCheck[]>;
/**
 * Before an offline run reads a single file: is the engine there, the model,
 * the VAD, and the diarizer when voices are wanted? Throws the missing piece
 * with the command that fixes it.
 */
export declare function offlinePreflight(opts?: {
    model?: WhisperModel;
    speakers?: boolean;
    paths?: OfflinePaths;
}): void;
