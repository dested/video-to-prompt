import { z } from 'zod';
import { MissingDependencyError } from '../errors.js';
/**
 * The one module that touches sherpa-onnx-node (an optional peer with no
 * type declarations): pyannote segmentation 3.0 finds who-spoke-when, WeSpeaker
 * embeddings cluster the turns into voices. CPU, on this machine, no network.
 */
export const diarizeJobSchema = z.object({
    audio: z.instanceof(Float32Array),
    segmentation: z.string().min(1),
    embedding: z.string().min(1),
    threads: z.number().int().min(1),
    /** How many voices, when the caller knows. Default: found by clustering. */
    numSpeakers: z.number().int().min(1).optional(),
    /** Clustering distance threshold; smaller finds more voices. */
    threshold: z.number().min(0).max(2).optional(),
});
const turnsSchema = z.array(z.object({ start: z.number(), end: z.number(), speaker: z.number().int() }));
const sherpaModule = z.object({
    OfflineSpeakerDiarization: z.custom((v) => typeof v === 'function'),
});
export const DIARIZER_HINT = 'install sherpa-onnx-node next to this package (`bun add sherpa-onnx-node`), or run with --no-speakers';
/**
 * Clustering threshold (cosine distance) for WeSpeaker ResNet34-LM: at 0.5 a
 * two-person test clip came out as three voices, at 0.7 as one; 0.6 found two.
 */
export const DIARIZE_THRESHOLD = 0.6;
/**
 * Segmentation window step, as a fraction of its 10 s window. pyannote's own
 * 0.1 ran ~8x realtime on 16 cores; 0.25 runs ~20x (an hour in about three
 * minutes, beside the GPU) and told the same two voices apart.
 */
export const DIARIZE_WINDOW_SHIFT = 0.25;
async function loadSherpa() {
    const specifier = 'sherpa-onnx-node';
    let mod;
    try {
        mod = await import(specifier);
    }
    catch (error) {
        throw new MissingDependencyError(`sherpa-onnx-node isn't installed (${error instanceof Error ? error.message : String(error)})`, DIARIZER_HINT);
    }
    const root = typeof mod === 'object' && mod && 'default' in mod ? mod.default : mod;
    const parsed = sherpaModule.safeParse(root);
    if (!parsed.success)
        throw new MissingDependencyError('sherpa-onnx-node has no OfflineSpeakerDiarization', DIARIZER_HINT);
    return parsed.data;
}
/** Resolves when sherpa-onnx-node loads (for `vtp doctor`). */
export async function diarizerReady() {
    await loadSherpa();
}
export async function runDiarizer(input) {
    const job = diarizeJobSchema.parse(input);
    const sherpa = await loadSherpa();
    const sd = new sherpa.OfflineSpeakerDiarization({
        segmentation: {
            pyannote: { model: job.segmentation, windowShiftRatio: DIARIZE_WINDOW_SHIFT },
            numThreads: job.threads,
            debug: 0,
        },
        embedding: { model: job.embedding, numThreads: job.threads, debug: 0 },
        clustering: {
            numClusters: job.numSpeakers ?? -1,
            threshold: job.threshold ?? DIARIZE_THRESHOLD,
        },
        minDurationOn: 0.3,
        minDurationOff: 0.5,
    });
    if (sd.sampleRate !== 16000)
        throw new Error(`the diarizer wants ${sd.sampleRate} Hz audio, not 16000`);
    return turnsSchema.parse(sd.process(job.audio)).sort((a, b) => a.start - b.start);
}
const extractorModule = z.object({
    SpeakerEmbeddingExtractor: z.custom((v) => typeof v === 'function'),
});
const extractors = new Map();
async function extractorFor(model) {
    let made = extractors.get(model);
    if (!made) {
        made = loadSherpaRoot().then((root) => {
            const parsed = extractorModule.safeParse(root);
            if (!parsed.success)
                throw new MissingDependencyError('sherpa-onnx-node has no SpeakerEmbeddingExtractor', DIARIZER_HINT);
            return new parsed.data.SpeakerEmbeddingExtractor({ model, numThreads: 4, debug: 0 });
        });
        made.catch(() => extractors.delete(model));
        extractors.set(model, made);
    }
    return made;
}
async function loadSherpaRoot() {
    const specifier = 'sherpa-onnx-node';
    try {
        const mod = await import(specifier);
        return typeof mod === 'object' && mod && 'default' in mod ? mod.default : mod;
    }
    catch (error) {
        throw new MissingDependencyError(`sherpa-onnx-node isn't installed (${error instanceof Error ? error.message : String(error)})`, DIARIZER_HINT);
    }
}
/**
 * One WeSpeaker embedding (unit length) per clip of 16 kHz audio: a voice's
 * fingerprint, for telling whether two voices heard in different files are
 * the same person. In this thread: ~60 ms per 3 s on the CPU.
 */
export async function voiceEmbeddings(model, clips) {
    const ex = await extractorFor(model);
    return clips.map((samples) => {
        const stream = ex.createStream();
        stream.acceptWaveform({ samples, sampleRate: 16000 });
        stream.inputFinished();
        const raw = ex.compute(stream, false);
        const vec = raw instanceof Float32Array ? Float32Array.from(raw) : new Float32Array(0);
        let norm = 0;
        for (const v of vec)
            norm += v * v;
        norm = Math.sqrt(norm) || 1;
        return vec.map((v) => v / norm);
    });
}
