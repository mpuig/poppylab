import { expect, it } from "vitest";
import { BROWSER_SCOPE } from "./test-browser.ts";
import { origin, setup } from "./test-company.ts";
import {
  MCP_PATH,
  type CompanyDefinition,
  type InitializableState,
} from "./types.ts";

/** Test only. Companion to browserJoinSuite: exercise the same consent choices
 * against the Company's private data and a concrete change to that data. */
export function readGrantSuite<State extends InitializableState<State>>(
  company: CompanyDefinition<State>,
  fixture: {
    read: {
      path: string;
      tool: string;
      expected: Record<string, unknown>;
    };
    change: {
      path: string;
      body: Record<string, unknown>;
      tool: string;
      args?: Record<string, unknown>;
    };
    /** Required resource choices (for example, a meter). */
    resources?: Record<string, string>;
  },
) {
  const { read, change } = fixture;
  const { readScope } = company;
  it.each([readScope, `${readScope} ${BROWSER_SCOPE}`])(
    "keeps API and MCP access read-only for %s without browser consent",
    async (scope) => {
      const { app, call, signIn, token } = await setup(
        { isolation: "visitor" },
        company,
      );
      const discovery = await app.request("/.well-known/poppy.json");
      expect(discovery.status).toBe(200);
      const resource = `${origin}${MCP_PATH}`;
      expect(await discovery.json()).toMatchObject({
        apis: expect.arrayContaining([
          expect.objectContaining({ type: "openapi" }),
          expect.objectContaining({ type: "mcp", url: resource }),
        ]),
      });
      const api = await signIn(
        scope,
        { write: "no", ...fixture.resources },
        undefined,
        { resource: origin },
      );
      if ("refused" in api)
        throw new Error(`Consent refused: ${api.refused.status}`);
      expect(api.scope).toBe(readScope);
      const mcp = await token({
        grant_type: "refresh_token",
        refresh_token: api.refresh_token,
        resource,
      });
      expect(mcp.scope).toBe(readScope);

      const readApi = async () => {
        const response = await call(read.path, { access: api.access_token });
        expect(response.status).toBe(200);
        return response.json();
      };
      const extensions = '"operations";v="3"';
      const tool = (name: string, args: Record<string, unknown> = {}) =>
        call(MCP_PATH, {
          method: "POST",
          access: mcp.access_token,
          extensions,
          body: {
            jsonrpc: "2.0",
            id: 1,
            method: "tools/call",
            params: { name, arguments: args },
          },
        });
      const before = await readApi();
      expect(before).toMatchObject(read.expected);
      const result = await tool(read.tool);
      expect(result.status).toBe(200);
      const reply = (await result.json()) as {
        result?: { structuredContent?: unknown };
      };
      expect(reply.result?.structuredContent).toEqual(before);

      for (const attempt of [
        () =>
          call(change.path, {
            method: "POST",
            access: api.access_token,
            extensions,
            body: change.body,
          }),
        () => tool(change.tool, change.args ?? change.body),
      ]) {
        const denied = await attempt();
        expect(denied.status).toBe(403);
        expect(await denied.json()).toEqual({ error: "insufficient_scope" });
        expect(await readApi()).toEqual(before);
      }
    },
  );
}
