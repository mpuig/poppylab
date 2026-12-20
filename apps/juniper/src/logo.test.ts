import { expect, it } from "vitest";
import { publishedLogo } from "@poppy-lab/pap-company/testing";
import { juniperApp } from "./test-app.js";

it("serves the logo its discovery document names: a square PNG, 512 pixels a side", async () => {
  const { app } = juniperApp({ fetchJson: async () => ({}) });
  expect(await publishedLogo(app)).toEqual({
    uri: "http://juniper.localhost:4100/logo.png",
    status: 200,
    type: "image/png",
    width: 512,
    height: 512,
  });
});
