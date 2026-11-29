import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
/**
 * Transcripts already paid for (or already computed, offline). A Deepgram response is kept raw, keyed by the
 * file's content hash and the exact request (model, language, keyterms…), so
 * a re-run of the same file with the same options never bills again, and a
 * better mapping of words to lines still applies to an old answer.
 */
export function cacheDir(env = process.env) {
    if (env.VTP_CACHE_DIR)
        return env.VTP_CACHE_DIR;
    const base = env.XDG_CACHE_HOME || join(homedir(), '.cache');
    return join(base, 'video-to-prompt');
}
export function transcriptKey(fileHash, request) {
    return createHash('sha256').update(`${fileHash}\n${request}`).digest('hex');
}
function pathOf(key, env, space = 'deepgram') {
    return join(cacheDir(env), space, `${key}.json`);
}
export function readCached(key, env, space = 'deepgram') {
    try {
        const value = JSON.parse(readFileSync(pathOf(key, env, space), 'utf8'));
        return value;
    }
    catch {
        return null;
    }
}
/** Written whole or not at all: a crash mid-write must not leave half a JSON to read later. */
export function writeCached(key, raw, env, space = 'deepgram') {
    const path = pathOf(key, env, space);
    mkdirSync(join(cacheDir(env), space), { recursive: true });
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(raw));
    renameSync(tmp, path);
    return path;
}
