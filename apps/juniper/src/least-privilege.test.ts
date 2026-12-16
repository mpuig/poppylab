import { expect, it } from "vitest";
import { BROWSER_SCOPE, origin, setup } from "@poppy-lab/pap-company/testing";
import { juniperCompany } from "./juniper.js";

it.each(["poppy:read", `poppy:read ${BROWSER_SCOPE}`])(
  "keeps API and MCP basket access read-only for %s without browser consent",
  async (scope) => {
    const { call, signIn, token } = await setup(
      { isolation: "visitor" },
      juniperCompany({ portal: true }),
    );
    // The consent form submits no allow_browser field in either case.
    const api = await signIn(scope, {}, undefined, { resource: origin });
    if ("refused" in api)
      throw new Error(`Consent refused: ${api.refused.status}`);
    expect(api.scope).toBe("poppy:read");
    const mcp = await token({
      grant_type: "refresh_token",
      refresh_token: api.refresh_token,
      resource: `${origin}/mcp`,
    });
    expect(mcp.scope).toBe("poppy:read");

    const readBasket = async () => {
      const response = await call("/api/account/basket", {
        access: api.access_token,
      });
      expect(response.status).toBe(200);
      return response.json();
    };
    const operations = '"operations";v="3"';
    const tool = (name: string, args: Record<string, unknown> = {}) =>
      call("/mcp", {
        method: "POST",
        access: mcp.access_token,
        extensions: operations,
        body: {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name, arguments: args },
        },
      });

    const before = await readBasket();
    expect(before).toMatchObject({
      items: expect.arrayContaining([
        expect.objectContaining({ id: "coffee", quantity: 1 }),
      ]),
    });
    const basket = await tool("my_basket");
    expect(basket.status).toBe(200);
    const { result } = (await basket.json()) as {
      result?: { structuredContent?: unknown };
    };
    expect(result?.structuredContent).toEqual(before);

    const change = { product_id: "coffee", quantity: 2 };
    for (const denied of [
      await call("/api/account/basket-change", {
        method: "POST",
        access: api.access_token,
        extensions: operations,
        body: change,
      }),
      await tool("propose_basket_quantity", change),
    ]) {
      expect(denied.status).toBe(403);
      expect(await denied.json()).toEqual({ error: "insufficient_scope" });
    }
    expect(await readBasket()).toEqual(before);
  },
);
