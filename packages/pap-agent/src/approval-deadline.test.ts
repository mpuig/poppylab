import { createIdentity, parseApprovalHeader } from "@poppy-lab/pap-client";
import { afterEach, expect, it, vi } from "vitest";
import { accountAction } from "./account";
import { discovered } from "./company-fixture";
import { createRun, loadRun, memoryBackend, releaseRun } from "./runs";
import {
  withAgentRuntime,
  clearAgentRuntime,
  configureAgentRuntime,
} from "./runtime-config";
import { sessionHeaders } from "./session";
import {
  recentAgentApprovals,
  setStandingInstruction,
} from "./standing-instruction-store";
import type { Caller } from "./web";

vi.mock("./session", async (original) => ({
  ...(await original<typeof import("./session")>()),
  sessionHeaders: vi.fn(),
}));

afterEach(() => {
  clearAgentRuntime();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.mocked(sessionHeaders).mockReset();
});

const COMPANY = "https://food.papsandbox.com";
const visitor = "approval_deadline_visitor";
const caller: Caller = {
  authentic: true,
  localDev: true,
  origin: "http://localhost:3000",
  ip: "127.0.0.1",
  user: () => visitor,
  signIns: { holds: () => false, bind: () => {}, release: () => {} },
};

it.each(["HTTP", "conversation", "nonce replay", "live", "accepted"] as const)(
  "checks the first approval deadline at the outbound boundary (%s)",
  async (path) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const deadline = Date.now() + 1000;
    vi.stubGlobal("navigator", { userAgent: "Cloudflare-Workers" });
    const fetch = vi.fn(async (_url: string, init?: RequestInit) =>
      path === "nonce replay"
        ? Response.json(
            { error: "use_dpop_nonce" },
            {
              status: 401,
              headers: { "DPoP-Nonce": "fresh" },
            },
          )
        : Response.json(
            {
              ...parseApprovalHeader(
                new Headers(init?.headers).get("Poppy-Approval"),
              ),
              summary: "Order placed",
            },
            { status: path === "accepted" ? 202 : 200 },
          ),
    );
    vi.stubGlobal("fetch", fetch);
    const headers = vi.mocked(sessionHeaders);
    const preparedHeaders = {
      "Poppy-Session": "session",
      "Poppy-Version": "1.0",
      "Signature-Agent": "agent",
      "Signature-Input": "signature input",
      Signature: "signature",
    };
    headers.mockResolvedValue(preparedHeaders);
    const delayedHeaders = async () => {
      await Promise.resolve();
      vi.setSystemTime(deadline);
      return preparedHeaders;
    };
    if (path === "nonce replay")
      headers
        .mockResolvedValueOnce(preparedHeaders)
        .mockImplementationOnce(delayedHeaders);
    else if (path !== "live" && path !== "accepted")
      headers.mockImplementationOnce(delayedHeaders);
    configureAgentRuntime(() => ({ serving: true, storage: memoryBackend() }));
    await withAgentRuntime(async () => {
      const held = await createRun(visitor, COMPANY);
      const connection = held.run.connections[0]!;
      Object.assign(connection, {
        company: discovered(COMPANY, "Lantern"),
        companyAccount: "company_account",
        accountToken: "refresh_token",
        scopes: "poppy:read poppy:write",
        token: "access_token",
        tokenType: path === "nonce replay" ? "DPoP" : "Bearer",
        tokenExpires: deadline + 600_000,
        services: {
          [`${COMPANY}/conversations`]: { until: deadline + 600_000 },
        },
        dpop:
          path === "nonce replay"
            ? (await createIdentity()).privateKey
            : undefined,
        operations: {
          op_1: {
            operation_id: "op_1",
            revision: "r1",
            state: "proposed",
            expires_at: new Date(deadline).toISOString(),
            terms: { total_cents: 1200, currency: "USD" },
            request:
              path === "conversation"
                ? {
                    conversation: {
                      endpoint: `${COMPANY}/conversations`,
                      id: "thread",
                    },
                  }
                : { url: `${COMPANY}/api/order`, body: { item: "ramen" } },
          },
        },
      });
      await setStandingInstruction(visitor, connection, {
        maxCents: 1500,
        currency: "USD",
      });
      expect(await releaseRun(visitor, held)).toBe(true);
      const response = await accountAction(
        {
          conversation: held.id,
          shown: COMPANY,
          read: async () => ({
            action: "approve",
            id: "op_1",
            revision: "r1",
            instruction: true,
          }),
        },
        caller,
      );
      const saved = (await loadRun(visitor, held.id))?.run.connections[0]
        ?.operations?.op_1;
      if (path === "accepted") {
        expect(response).toMatchObject({
          status: 502,
          body: { operationState: "uncertain" },
        });
        expect(saved?.state).toBe("uncertain");
        expect(await recentAgentApprovals(visitor, COMPANY)).toHaveLength(1);
      } else if (path === "live") {
        expect(response.status).toBe(200);
        expect(saved?.state).toBe("succeeded");
        expect(await recentAgentApprovals(visitor, COMPANY)).toHaveLength(1);
      } else {
        expect(response).toMatchObject({
          status: 410,
          body: { code: "proposal_expired" },
        });
        expect(saved?.state).toBe("expired");
        expect(saved?.approval).toBeUndefined();
        expect(await recentAgentApprovals(visitor, COMPANY)).toEqual([]);
      }
      expect(fetch).toHaveBeenCalledTimes(
        path === "nonce replay" || path === "live" || path === "accepted"
          ? 1
          : 0,
      );
      expect(headers).toHaveBeenCalledTimes(path === "nonce replay" ? 2 : 1);
    });
  },
);
