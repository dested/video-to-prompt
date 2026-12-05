import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
/**
 * Offline mode's moving parts, pinned: the speech engine (whisper.cpp, built
 * here with CUDA), its models, the VAD that keeps Whisper from inventing words
 * over music and silence, and the local diarizer's two models. Everything
 * lives in one folder vtp owns; `vtp offline setup` fills it, and a run in
 * offline mode only ever reads it.
 */
/** whisper.cpp release the engine is built from. */
export const WHISPER_CPP_VERSION = 'v1.9.5';
export const WHISPER_CPP_SOURCE = `https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${WHISPER_CPP_VERSION}.tar.gz`;
const HF = 'https://huggingface.co';
/** Whisper models the engine can load, by the name `--model` takes. The first is the default. */
export const WHISPER_MODELS = {
    'large-v3': {
        file: 'ggml-large-v3.bin',
        url: `${HF}/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin`,
        bytes: 3095033483,
        sha256: '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2',
        label: 'Whisper large-v3',
    },
    'large-v3-turbo': {
        file: 'ggml-large-v3-turbo.bin',
        url: `${HF}/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo.bin`,
        bytes: 1624555275,
        sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69',
        label: 'Whisper large-v3-turbo',
    },
};
export const DEFAULT_WHISPER_MODEL = 'large-v3';
export function isWhisperModel(name) {
    return Object.hasOwn(WHISPER_MODELS, name);
}
/** Silero VAD for whisper.cpp: only speech reaches the decoder. */
export const VAD_MODEL = {
    file: 'ggml-silero-v6.2.0.bin',
    url: `${HF}/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin`,
    bytes: 885098,
    sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987',
};
const SHERPA = 'https://github.com/k2-fsa/sherpa-onnx/releases/download';
/** pyannote segmentation 3.0 (MIT), as sherpa-onnx ships it: a tarball holding model.onnx. */
export const SEGMENTATION_MODEL = {
    file: 'pyannote-segmentation-3-0.onnx',
    url: `${SHERPA}/speaker-segmentation-models/sherpa-onnx-pyannote-segmentation-3-0.tar.bz2`,
    bytes: 6958444,
    sha256: '24615ee884c897d9d2ba09bb4d30da6bb1b15e685065962db5b02e76e4996488',
    member: 'sherpa-onnx-pyannote-segmentation-3-0/model.onnx',
};
/** WeSpeaker ResNet34-LM speaker embeddings, trained on VoxCeleb (English). */
export const EMBEDDING_MODEL = {
    file: 'wespeaker_en_voxceleb_resnet34_LM.onnx',
    url: `${SHERPA}/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx`,
    bytes: 26530550,
    sha256: 'e9848563da86f263117134dfd7ad63c92355b37de492b55e325400c9d9c39012',
};
/** The folder offline mode lives in: `$VTP_OFFLINE_DIR`, else `$XDG_DATA_HOME/video-to-prompt/offline`. */
export function offlineDir(env = process.env) {
    if (env.VTP_OFFLINE_DIR)
        return env.VTP_OFFLINE_DIR;
    const base = env.XDG_DATA_HOME || join(homedir(), '.local', 'share');
    return join(base, 'video-to-prompt', 'offline');
}
export function offlinePaths(env = process.env) {
    const root = offlineDir(env);
    const models = join(root, 'models');
    const engineDir = join(root, `whisper.cpp-${WHISPER_CPP_VERSION}`);
    return {
        root,
        models,
        engineDir,
        server: env.VTP_WHISPER_SERVER || join(engineDir, 'build', 'bin', 'whisper-server'),
        serverFromEnv: Boolean(env.VTP_WHISPER_SERVER),
        vad: join(models, VAD_MODEL.file),
        segmentation: join(models, SEGMENTATION_MODEL.file),
        embedding: join(models, EMBEDDING_MODEL.file),
        whisper: (model) => join(models, WHISPER_MODELS[model].file),
    };
}
/** Both diarization models are on disk. */
export function diarizerModelsPresent(paths) {
    return existsSync(paths.segmentation) && existsSync(paths.embedding);
}
