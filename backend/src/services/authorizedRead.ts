// Recheck revocable permissions at the moment an asynchronous read becomes usable.
export async function readWhileAuthorized<T>(read: () => Promise<T>, allowed: () => boolean): Promise<T | undefined> {
  if (!allowed()) return undefined;
  const value = await read();
  return allowed() ? value : undefined;
}

export async function readPhotoResponse(response: Response, allowed: () => boolean, maxBytes: number): Promise<Buffer | null> {
  const cancelBody = async () => { try { await response.body?.cancel(); } catch { /* best effort */ } };
  if (!allowed() || response.status === 404) {
    await cancelBody();
    return null;
  }
  if (!response.ok || !response.body) {
    await cancelBody();
    throw new Error("Private photo provider returned an invalid response.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (allowed()) {
      const { value, done } = await reader.read();
      if (!allowed()) return null;
      if (done) return Buffer.concat(chunks, bytes);
      bytes += value.byteLength;
      if (bytes > maxBytes) return null;
      chunks.push(value);
    }
    return null;
  } catch {
    if (!allowed()) return null;
    throw new Error("Private photo provider stream failed.");
  } finally {
    await reader.cancel().catch(() => {});
  }
}
