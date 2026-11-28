// Responses, cookies, CORS and bounded body reading. Every response is JSON (or empty)
// and carries the same hardening headers.

export const SESSION_COOKIE = "gf_session";
export const STATE_COOKIE = "gf_oauth";
export const SESSION_MAX_AGE = 30 * 24 * 60 * 60; // seconds
export const STATE_MAX_AGE = 10 * 60; // seconds
export const CALLBACK_PATH = "/auth/callback";

const BASE_HEADERS: Record<string, string> = {
  "Content-Type": "application/json; charset=utf-8",
  "X-Content-Type-Options": "nosniff",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  Vary: "Origin",
};

export function headers(extra: Record<string, string> = {}, cookies: string[] = []): Headers {
  const h = new Headers(BASE_HEADERS);
  for (const [k, v] of Object.entries(extra)) h.set(k, v);
  for (const c of cookies) h.append("Set-Cookie", c);
  return h;
}

export function json(status: number, body: unknown, cookies: string[] = []): Response {
  return new Response(JSON.stringify(body), { status, headers: headers({}, cookies) });
}

export const error = (status: number, code: string, cookies: string[] = []) => json(status, { error: code }, cookies);

export function redirect(location: string, cookies: string[] = []): Response {
  return new Response(JSON.stringify({ redirect: location }), { status: 302, headers: headers({ Location: location }, cookies) });
}

export function empty(status: number, extra: Record<string, string> = {}): Response {
  const h = headers(extra);
  h.delete("Content-Type");
  return new Response(null, { status, headers: h });
}

/** Attach the CORS headers for the site origin. Called only after the Origin was matched exactly. */
export function withCors(res: Response, origin: string): Response {
  res.headers.set("Access-Control-Allow-Origin", origin);
  res.headers.set("Access-Control-Allow-Credentials", "true");
  return res;
}

function cookie(name: string, value: string, path: string, maxAge: number): string {
  return `${name}=${value}; HttpOnly; Secure; SameSite=Lax; Path=${path}; Max-Age=${maxAge}`;
}

export const sessionCookie = (token: string) => cookie(SESSION_COOKIE, token, "/", SESSION_MAX_AGE);
export const clearSessionCookie = () => cookie(SESSION_COOKIE, "", "/", 0);
export const stateCookie = (state: string) => cookie(STATE_COOKIE, state, CALLBACK_PATH, STATE_MAX_AGE);
export const clearStateCookie = () => cookie(STATE_COOKIE, "", CALLBACK_PATH, 0);

/** One cookie's value from the Cookie header, or null. Duplicate names are refused. */
export function readCookie(req: Request, name: string): string | null {
  const raw = req.headers.get("Cookie");
  if (!raw) return null;
  let found: string | null = null;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    if (found !== null) return null;
    found = part.slice(i + 1).trim();
  }
  return found;
}

export type BodyResult = { ok: true; value: unknown } | { ok: false; res: Response };

/** Read a JSON body of at most `max` bytes. Rejects other content types, oversize and bad JSON. */
export async function readJson(req: Request, max: number): Promise<BodyResult> {
  const type = (req.headers.get("Content-Type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") return { ok: false, res: error(415, "content_type") };
  const declared = req.headers.get("Content-Length");
  if (declared !== null && !(Number(declared) <= max)) return { ok: false, res: error(413, "too_large") };
  if (!req.body) return { ok: false, res: error(400, "json") };
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return { ok: false, res: error(413, "too_large") };
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let off = 0;
  for (const c of chunks) {
    bytes.set(c, off);
    off += c.byteLength;
  }
  try {
    return { ok: true, value: JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) };
  } catch {
    return { ok: false, res: error(400, "json") };
  }
}
