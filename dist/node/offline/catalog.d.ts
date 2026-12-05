/**
 * Offline mode's moving parts, pinned: the speech engine (whisper.cpp, built
 * here with CUDA), its models, the VAD that keeps Whisper from inventing words
 * over music and silence, and the local diarizer's two models. Everything
 * lives in one folder vtp owns; `vtp offline setup` fills it, and a run in
 * offline mode only ever reads it.
 */
/** whisper.cpp release the engine is built from. */
export declare const WHISPER_CPP_VERSION = "v1.9.5";
export declare const WHISPER_CPP_SOURCE = "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.5.tar.gz";
/** A file setup downloads: where from, how big, and its sha256 when the host publishes one. */
export interface Asset {
    file: string;
    url: string;
    /** Known size; absent for a file whose size isn't pinned (a source tarball). */
    bytes?: number;
    sha256?: string;
}
/** Whisper models the engine can load, by the name `--model` takes. The first is the default. */
export declare const WHISPER_MODELS: {
    readonly 'large-v3': {
        readonly file: "ggml-large-v3.bin";
        readonly url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin";
        readonly bytes: 3095033483;
        readonly sha256: "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2";
        readonly label: "Whisper large-v3";
    };
    readonly 'large-v3-turbo': {
        readonly file: "ggml-large-v3-turbo.bin";
        readonly url: "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin";
        readonly bytes: 1624555275;
        readonly sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69";
        readonly label: "Whisper large-v3-turbo";
    };
};
export type WhisperModel = keyof typeof WHISPER_MODELS;
export declare const DEFAULT_WHISPER_MODEL: WhisperModel;
export declare function isWhisperModel(name: string): name is WhisperModel;
/** Silero VAD for whisper.cpp: only speech reaches the decoder. */
export declare const VAD_MODEL: Asset;
/** pyannote segmentation 3.0 (MIT), as sherpa-onnx ships it: a tarball holding model.onnx. */
export declare const SEGMENTATION_MODEL: Asset & {
    member: string;
};
/** WeSpeaker ResNet34-LM speaker embeddings, trained on VoxCeleb (English). */
export declare const EMBEDDING_MODEL: Asset;
/** The folder offline mode lives in: `$VTP_OFFLINE_DIR`, else `$XDG_DATA_HOME/video-to-prompt/offline`. */
export declare function offlineDir(env?: NodeJS.ProcessEnv): string;
export interface OfflinePaths {
    root: string;
    models: string;
    /** whisper.cpp source + build. */
    engineDir: string;
    /** The server binary a run starts: `$VTP_WHISPER_SERVER` when set, else the one setup built. */
    server: string;
    /** True when the server came from `$VTP_WHISPER_SERVER`. */
    serverFromEnv: boolean;
    vad: string;
    segmentation: string;
    embedding: string;
    whisper(model: WhisperModel): string;
}
export declare function offlinePaths(env?: NodeJS.ProcessEnv): OfflinePaths;
/** Both diarization models are on disk. */
export declare function diarizerModelsPresent(paths: OfflinePaths): boolean;
