/** Bytes as a Blob. Copies: Node's Buffers may sit on a shared pool, which a Blob part can't. */
export declare function blobOf(bytes: Uint8Array, type: string): Blob;
