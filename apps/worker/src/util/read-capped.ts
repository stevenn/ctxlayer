/** Read a request body, or null as soon as it exceeds `maxBytes`. */
export async function readBodyCapped(req: Request, maxBytes: number): Promise<Uint8Array | null> {
  if (Number(req.headers.get('content-length') ?? 0) > maxBytes) return null
  if (!req.body) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  // The declared length can be absent or wrong, so the stream is counted too.
  const reader = (req.body as ReadableStream<Uint8Array>).getReader()
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const out = new Uint8Array(size)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}
