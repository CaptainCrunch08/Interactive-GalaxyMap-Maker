import { AuthError } from "./auth";

export class ApiError extends Error {
  status: number;
  body: Record<string, unknown>;
  constructor(
    message: string,
    status: number,
    body: Record<string, unknown> = {},
  ) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

export function json(
  data: unknown,
  status = 200,
  headers?: HeadersInit,
): Response {
  const res = new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
  if (headers) {
    for (const [k, v] of new Headers(headers)) res.headers.append(k, v);
  }
  return res;
}

export function noContent(headers?: HeadersInit): Response {
  return new Response(null, { status: 204, headers });
}

export function handleError(err: unknown): Response {
  if (err instanceof AuthError) {
    return json(
      { error: err.message, ...(err.code ? { code: err.code } : {}) },
      err.status,
    );
  }
  if (err instanceof ApiError) {
    const retryAfter = err.body.retryAfter;
    return json(
      { error: err.message, ...err.body },
      err.status,
      typeof retryAfter === "number" ? { "Retry-After": String(retryAfter) } : undefined,
    );
  }
  console.error("[api]", err);
  return json({ error: "Internal server error" }, 500);
}

/** Default cap for small JSON bodies (settings, tokens, names). */
export const SMALL_BODY_BYTES = 16 * 1024;

function tooLarge(maxBytes: number): ApiError {
  return new ApiError("Request body too large", 413, {
    code: "body_too_large",
    maxBytes,
  });
}

/**
 * Parse a JSON body, rejecting it as soon as more than `maxBytes` have been
 * received so oversized uploads are never buffered in full.
 */
export async function readJson<T = unknown>(
  request: Request,
  maxBytes: number = SMALL_BODY_BYTES,
): Promise<T> {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/json\b/i.test(type)) {
    throw new ApiError("Expected application/json", 415, {
      code: "unsupported_media_type",
    });
  }
  const declared = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(maxBytes);
  if (!request.body) throw new ApiError("Request body required", 400);

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(maxBytes);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const c of chunks) {
    bytes.set(c, offset);
    offset += c.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    throw new ApiError("Invalid JSON body", 400, { code: "invalid_json" });
  }
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}
