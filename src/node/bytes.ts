/** Bytes as a Blob. Copies: Node's Buffers may sit on a shared pool, which a Blob part can't. */
export function blobOf(bytes: Uint8Array, type: string): Blob {
  return new Blob([new Uint8Array(bytes)], { type })
}
