import { pngSize } from "./logo.ts";

/**
 * Test only. The logo a Company's discovery document names, fetched from
 * the Company itself: its address, and what is served there.
 */
export async function publishedLogo(app: {
  request(path: string): Response | Promise<Response>;
}) {
  const document = (await (
    await app.request("/.well-known/poppy.json")
  ).json()) as { organization?: { logo_uri?: string } };
  const uri = document.organization?.logo_uri;
  if (!uri) return undefined;
  const served = await app.request(new URL(uri).pathname);
  return {
    uri,
    status: served.status,
    type: served.headers.get("content-type"),
    ...pngSize(new Uint8Array(await served.arrayBuffer())),
  };
}
