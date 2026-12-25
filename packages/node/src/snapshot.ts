import { gunzipSync, gzipSync } from 'node:zlib';

/** Gzip-compress bytes (used for sync snapshots). */
export function compressGzip(data: Uint8Array): Uint8Array {
  const out = gzipSync(data);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}

/** Decompress gzip bytes produced by {@link compressGzip}. */
export function decompressGzip(data: Uint8Array): Uint8Array {
  const out = gunzipSync(data);
  return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
}
