/**
 * The Company's logo, for `organization.logo_uri` (§3.1): one PNG served
 * from the Company's own origin, so the document names it at every
 * deployment, the local plain-HTTP ones included, with no file to deploy
 * beside the code. A Personal Agent fetches it as it fetches the Company's
 * other metadata and shows its own copy.
 */
import type { Hono } from "hono";

/** The path of the logo from the Company's origin. */
export const LOGO_PATH = "/logo.png";
/** `organization.logo_uri` for a Company that sets `logo`. */
export const logoUri = (origin: string) => `${origin}${LOGO_PATH}`;

/** What every PNG starts with, then the header chunk's length and name. */
const PNG_START = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44,
  0x52,
];

/** The width and height a PNG's header gives, or nothing for other bytes. */
export function pngSize(
  bytes: Uint8Array,
): { width: number; height: number } | undefined {
  if (bytes.length < 24 || PNG_START.some((byte, at) => bytes[at] !== byte))
    return undefined;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: header.getUint32(16), height: header.getUint32(20) };
}

/**
 * Serves the logo, for a Company that has one. `headers` are the caching
 * headers of the discovery document that names it. Bytes that aren't a PNG
 * stop the Company from starting: they would be served as one.
 */
export function mountLogo(
  app: Hono,
  logo: string | undefined,
  headers: Record<string, string>,
) {
  if (logo === undefined) return;
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = Uint8Array.from(atob(logo), (char) => char.charCodeAt(0));
  } catch {
    throw new Error("Invalid logo: not base64");
  }
  if (!pngSize(bytes)) throw new Error("Invalid logo: not a PNG");
  // Public like the document: no Session header and no token.
  app.get(LOGO_PATH, (c) =>
    c.body(bytes, 200, { "Content-Type": "image/png", ...headers }),
  );
}
