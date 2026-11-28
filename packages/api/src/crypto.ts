// Web Crypto helpers: random tokens, SHA-256, PKCE and a constant-time compare.

const enc = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** `n` random bytes, base64url. 32 bytes gives 43 characters. */
export function randomToken(n = 32): string {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return base64url(b);
}

/** A 32-byte token as base64url: exactly 43 characters of [A-Za-z0-9_-]. */
export const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

async function digest(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

/** SHA-256 of a string, base64url. Used for session ids and OAuth states at rest. */
export async function sha256(s: string): Promise<string> {
  return base64url(await digest(s));
}

/** The PKCE S256 code challenge for a verifier (RFC 7636 section 4.2). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(await digest(verifier));
}

/**
 * Constant-time string equality. Both sides are hashed first, so the compare always runs
 * over 32 bytes whatever the input lengths, and an early mismatch leaks no timing.
 */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = a.length ^ b.length;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}
