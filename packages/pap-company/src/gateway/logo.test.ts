/**
 * The Company's logo: served where the discovery document names it
 * (§3.1 `organization.logo_uri`), and only by a Company that has one.
 */
import { expect, it } from "vitest";
import { logoUri } from "./logo.ts";
import { origin, setup } from "./test-company.ts";
import { publishedLogo } from "./test-logo.ts";

/** One transparent pixel. */
const pixel =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const named = (at: string) => ({
  organization: {
    name: "Test",
    domain: new URL(at).host,
    logo_uri: logoUri(at),
  },
});

it("serves the logo its discovery document names, cached like the document", async () => {
  const x = await setup({}, { logo: pixel, discovery: named });
  expect(await publishedLogo(x.app)).toEqual({
    uri: `${origin}/logo.png`,
    status: 200,
    type: "image/png",
    width: 1,
    height: 1,
  });
  const [logo, document] = await Promise.all([
    x.app.request("/logo.png"),
    x.app.request("/.well-known/poppy.json"),
  ]);
  expect(logo.headers.get("cache-control")).toBe(
    document.headers.get("cache-control"),
  );
  expect(Buffer.from(await logo.arrayBuffer()).toString("base64")).toBe(pixel);
});

it("serves no logo for a Company without one", async () => {
  const x = await setup();
  expect((await x.app.request("/logo.png")).status).toBe(404);
  expect(await publishedLogo(x.app)).toBeUndefined();
});

it("doesn't start a Company whose logo isn't a PNG", async () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]).toString("base64");
  await expect(setup({}, { logo: jpeg })).rejects.toThrow("not a PNG");
  await expect(setup({}, { logo: "<svg/>" })).rejects.toThrow("not base64");
  await expect(setup({}, { logo: "" })).rejects.toThrow("not a PNG");
});
