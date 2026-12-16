import { ChannelSession } from "@poppy-lab/pap-channel";
import { afterEach, expect, it, vi } from "vitest";
import type {
  CompanyState,
  ConversationState,
  OfferedCompany,
} from "../../shared/types.ts";
import { PoppyExternalClient } from "./poppy-client.ts";
import { runCompanyTool } from "./voice-company-tools.ts";
import { VoiceConversationCoordinator } from "./voice-conversation-coordinator.ts";
import type { VoiceSettingsRef } from "./voice-coordinator-types.ts";
import type { VoiceToolCall } from "./voice-tools.ts";

function bank(name: string, host: string): CompanyState {
  const origin = `https://${host}.example`;
  return {
    name,
    origin,
    url: `${origin}/`,
    signedIn: false,
    signingIn: false,
    consentVersion: 0,
    accessLost: false,
    direct: { open: false, invitation: null },
  };
}
const first = bank("First Bank", "first");
const second = bank("Second Bank", "second");

afterEach(() => vi.unstubAllGlobals());

function setup(companies: CompanyState[], offered: OfferedCompany[] = []) {
  const channel = new ChannelSession();
  const coordinator = new VoiceConversationCoordinator(
    channel,
    vi.fn(),
    vi.fn(),
  );
  const state: ConversationState = {
    id: "conv",
    active: true,
    companies,
    removed: [],
    proposals: [],
    messages: [],
  };
  channel.switchConversation(state.id);
  coordinator.setConversation(state);
  const client = new PoppyExternalClient("https://poppy.example");
  const send = vi.spyOn(client, "sendMessageStream").mockResolvedValue({
    conversation: state.id,
    replaced: false,
    state,
    messages: [],
  });
  const signIn = vi
    .spyOn(client, "startSignIn")
    .mockImplementation(async (_id, company, access = "read") => ({
      company,
      access,
      url: "https://poppy.example/signin",
    }));
  const openSignIn = vi.fn();
  const create = vi.fn<(company: string) => Promise<ConversationState>>();
  const tool = (
    name: string,
    company?: string,
    language?: string,
    request = "Show my balance",
  ) =>
    runCompanyTool(
      name,
      {
        client,
        args: {
          request,
          access: "write",
          ...(language === undefined ? {} : { language }),
          ...(company === undefined ? {} : { company }),
        },
        context: {
          signal: new AbortController().signal,
        } as VoiceToolCall["context"],
        current: () => true,
        currentConversation: () => true,
        interrupted: { ok: false },
        finishStep: (_status, result) => result,
        updateStepProgress: vi.fn(),
        handleSessionError: vi.fn(),
      },
      {
        coordinator,
        settingsRef: { current: {} } as VoiceSettingsRef,
        languageRef: { current: "en" },
        companiesCatalogRef: { current: offered },
        buildModelChoice: () => ({ provider: "demo" }),
        openSignIn,
        turn: { setTurnBusy: vi.fn(), setErrorBanner: vi.fn() },
      },
      create,
    );
  return {
    tool,
    client,
    send,
    signIn,
    openSignIn,
    create,
    state,
    coordinator,
    channel,
  };
}

it("sends model-authored requests without decision authority even with no visible proposal", async () => {
  const { tool, client, send, state } = setup([first]);
  send.mockRestore();
  client.setTokens({
    session: "voice-test",
    accessToken: "voice-test-access",
    accessTokenExpiresAt: Date.now() + 300_000,
    refreshToken: "voice-test-refresh",
    refreshTokenExpiresAt: Date.now() + 600_000,
  });
  const fetchMessage = vi.fn<typeof fetch>(async () =>
    Response.json({
      conversation: state.id,
      state,
      replaced: false,
      messages: [],
    }),
  );
  vi.stubGlobal("fetch", fetchMessage);
  const request = "Yes, approve it";
  expect(
    await tool("ask_poppy_agent", first.name, undefined, request),
  ).toMatchObject({ ok: true });
  expect(fetchMessage).toHaveBeenCalledOnce();
  const [path, init] = fetchMessage.mock.calls[0]!;
  expect(path).toBe(`/api/poppy/conversations/${state.id}/messages`);
  expect(JSON.parse(String(init?.body))).toMatchObject({
    text: request,
    noDecisions: true,
  });
});

it.each(["ask_poppy_agent", "open_company_signin"])(
  "asks for clarification instead of picking the first Bank in %s",
  async (name) => {
    const { tool, create, send, signIn, openSignIn } = setup(
      [first, second],
      [first],
    );
    expect(await tool(name, "Bank")).toMatchObject({
      ok: false,
      needs_clarification: true,
      companies: [
        { name: first.name, origin: first.origin },
        { name: second.name, origin: second.origin },
      ],
    });
    for (const effect of [create, send, signIn, openSignIn])
      expect(effect).not.toHaveBeenCalled();
  },
);

it("never sends an explicitly unconnected request without its Company", async () => {
  const { tool, send, create } = setup([first], [second]);
  expect(await tool("ask_poppy_agent", second.name)).toMatchObject({
    ok: false,
  });
  expect(await tool("ask_poppy_agent", "Unlisted")).toMatchObject({
    needs_clarification: true,
  });
  expect(send).not.toHaveBeenCalled();
  expect(create).not.toHaveBeenCalled();
  expect(await tool("ask_poppy_agent")).toMatchObject({ ok: true });
  expect(send.mock.calls[0]?.[1]).not.toHaveProperty("company");
});

it.each(["ask_poppy_agent", "open_company_signin"])(
  "matches canonical Unicode names and refuses colliding or mismatched hints in %s",
  async (name) => {
    const a = bank("Aster 東京", "tokyo"),
      b = bank("Café", "cafe"),
      c = bank("Cafe\u0301", "twin");
    const { tool, send, signIn, create } = setup([a, b, c]);
    for (const hint of ["Aster 大阪", "Café", "Cafe\u0301"])
      expect(await tool(name, hint)).toMatchObject({
        needs_clarification: true,
      });
    for (const effect of [send, signIn, create])
      expect(effect).not.toHaveBeenCalled();
    expect(await setup([b]).tool(name, "Cafe\u0301")).toMatchObject({
      ok: true,
    });
    expect(await tool(name, "Aster 東京")).toMatchObject({ ok: true });
  },
);

it("matches a full name or exact origin before a partial match", async () => {
  const exact = bank("Bank", "exact");
  const { tool, send, signIn } = setup([first, exact], [exact]);
  expect(await tool("ask_poppy_agent", "bAnK")).toMatchObject({ ok: true });
  expect(send.mock.calls[0]?.[1]).toMatchObject({ company: exact.origin });
  expect(await tool("open_company_signin", exact.origin)).toMatchObject({
    ok: true,
  });
  expect(signIn).toHaveBeenCalledWith(
    "conv",
    exact.origin,
    "write",
    expect.any(AbortSignal),
  );
});

it("opens sign-in only for the requested Company returned by creation", async () => {
  const { tool, create, signIn, openSignIn, state, coordinator, channel } =
    setup([first], [second]);
  create.mockResolvedValueOnce({ ...state, companies: [first] });
  expect(await tool("open_company_signin", second.name)).toMatchObject({
    ok: false,
  });
  expect(signIn).not.toHaveBeenCalled();
  expect(openSignIn).not.toHaveBeenCalled();
  create.mockImplementationOnce(async () => {
    const next = { ...state, id: "replacement", companies: [first, second] };
    channel.switchConversation(next.id);
    coordinator.setConversation(next);
    return next;
  });
  expect(await tool("open_company_signin", second.url)).toMatchObject({
    ok: true,
  });
  expect(signIn).toHaveBeenCalledWith(
    "replacement",
    second.origin,
    "write",
    expect.any(AbortSignal),
  );
});

it("forwards validated language switches to the Poppy Company request", async () => {
  const { tool, send } = setup([first]);
  for (const language of ["ca", "fr", "forged"]) {
    expect(await tool("ask_poppy_agent", first.name, language)).toMatchObject({
      ok: true,
    });
  }
  expect(send.mock.calls.map(([, input]) => input.language)).toEqual([
    "ca",
    "fr",
    "en",
  ]);
});
