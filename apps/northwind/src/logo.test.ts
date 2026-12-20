import { expect, it } from "vitest";
import { publishedLogo } from "@poppy-lab/pap-company/testing";
import { lab, origin, setup } from "./test-harness.ts";

it("serves the logo its discovery document names: a square PNG, 512 pixels a side", async () => {
  await setup();
  expect(await publishedLogo(lab.app)).toEqual({
    uri: `${origin}/logo.png`,
    status: 200,
    type: "image/png",
    width: 512,
    height: 512,
  });
});
