/**
 * Read a request body as UTF-8 text with a HARD byte ceiling, enforced while
 * streaming (finding L8).
 *
 * `await request.text()` buffers the whole body before you can look at its
 * size, and a `Content-Length` pre-check only helps when the client sends one:
 * a chunked (`Transfer-Encoding: chunked`) POST has no length, so an anonymous
 * caller could make an unauthenticated route buffer an arbitrarily large body.
 * This reads chunk by chunk and cancels the stream the moment the running total
 * passes `maxBytes`, so memory use is bounded by `maxBytes` + one chunk no
 * matter what the client claims or sends.
 *
 * Returns `{ ok: false, reason: "too_large" }` on overflow (the caller should
 * answer 413), and `{ ok: false, reason: "read_error" }` if the stream errors.
 */
export type CappedBody =
  | { ok: true; text: string }
  | { ok: false; reason: "too_large" | "read_error" };

export async function readBodyCapped(request: Request, maxBytes: number): Promise<CappedBody> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    const n = Number(declared);
    if (Number.isFinite(n) && n > maxBytes) return { ok: false, reason: "too_large" };
  }

  const body = request.body;
  if (!body) return { ok: true, text: "" };

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        // Stop reading and tell the source we're done -- don't drain the rest.
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    await reader.cancel().catch(() => {});
    return { ok: false, reason: "read_error" };
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(merged) };
}
