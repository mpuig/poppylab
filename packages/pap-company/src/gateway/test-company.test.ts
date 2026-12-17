import { proof, signSessionHeader } from "@poppy-lab/pap-client/core";
import { expect, it } from "vitest";
import { client, origin, setup } from "./test-company.ts";

it.each([
  { name: "default endpoints", endpoints: undefined },
  {
    name: "custom endpoints",
    endpoints: {
      origin: "https://juniper.example",
      client: "https://agent.example/agent/client.json",
      redirect: "https://agent.example/api/account/callback",
    },
  },
])(
  "setup signs in and serves a signed GET with $name",
  async ({ endpoints }) => {
    const path = "/api/account/things";
    const x = await setup(
      {},
      {
        mount: (app, ctx) => {
          app.get(path, (c) => {
            const { account, client, user } = ctx.sessionFor(c);
            return c.json({ account, client, user });
          });
        },
      },
      endpoints,
    );
    const tokens = await x.signIn();
    if ("refused" in tokens)
      throw new Error(`consent: ${tokens.refused.status}`);
    expect(tokens.token_type).toBe("DPoP");

    const audience = endpoints?.origin ?? origin;
    const clientId = endpoints?.client ?? client;
    const userId = "usr_test";
    const method = "GET";
    const url = `${audience}${path}`;
    const accessToken = tokens.access_token;
    const expected = { account: "elena", client: clientId, user: userId };
    const direct = await x.app.request(url, {
      method,
      headers: {
        "Poppy-Version": "1.0",
        "Poppy-Session": await signSessionHeader({
          key: x.sessionKey,
          clientId,
          audience,
          sessionId: x.sessionId,
          userId,
          method,
          url,
          accessToken,
        }),
        Authorization: `DPoP ${accessToken}`,
        DPoP: await proof(x.dpop.privateKey, url, method, accessToken),
      },
    });
    expect(direct.status).toBe(200);
    expect(await direct.json()).toEqual(expected);

    const fromHelper = await x.call(path, { access: accessToken });
    expect(fromHelper.status).toBe(200);
    expect(await fromHelper.json()).toEqual(expected);
  },
);
