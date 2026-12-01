/** Use a copy only when a view does not already own an entire transferable file. */
export function downloadProjectEnvelope(bytes: Uint8Array, name: string): void {
  const buffer = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
    ? bytes.buffer : bytes.slice().buffer;
  const filename = `${name.replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '') || 'RC505-project'}.rc505mem`;
  downloadLcdFile(new Blob([buffer], { type: 'application/octet-stream' }), filename);
}

export function downloadLcdFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  try { link.click(); }
  finally {
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
}
