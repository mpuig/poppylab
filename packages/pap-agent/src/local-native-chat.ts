/** Development browser host. Never accept a workspace, tool, URL to send to,
 * schema, arguments or approval from chat. Capabilities live in this process. */
import { createHash, randomUUID } from "node:crypto";
import { LOCAL_AGENT_ORIGIN } from "@poppy-lab/pap-core";
import { nativeTurn, startupAnswer } from "./native-turn";
import { pointsAt } from "./company-names";
import { typedAddress } from "./connect-command";
import { browserChat, runChat, type ChatTurn } from "./chat-engine";
import { replaceRequest } from "./chat-turn";
import type { ChatRequest } from "./chat-body";
import { soleApproval } from "./operation-policy";
import { reviewTag } from "./shown-operation";
import {
  canContinueRead,
  reviewCard,
  taskNavigationIdle,
} from "./chat-model-policy";
import { connectionAt, originOf } from "./connections";
import { publicMode } from "./deployment";
import { captureNative, type NativePlan } from "./native-admission";
import { runNative } from "./native-entry";
import {
  currentSelection,
  isPublicSelection,
  NativeWorkspace,
  type Disclosure,
} from "./native-workspace";
import {
  localNativeOrigin,
  withLocalNativeTransport,
} from "./local-native-transport";
import { json, type CookieStore } from "./web";
import { loadRun, type Held } from "./runs";
import { continueLoginTask, dropWaitingRequest } from "./task-memory";
import { forgetConversationMemory } from "./local-memory";

import type { Run } from "./run-types";

// Do not keep a second copy of the conversation or any model credentials.
function context(run: Run, model: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([run.calls, run.transcript, model]))
    .digest("base64url");
}

type Session = {
  workspace: NativeWorkspace;
  until: number;
  pending?: { id: string; card: Disclosure; context: string };
};
const sessions = new Map<string, Session>();
function retire(key: string) {
  sessions.get(key)?.workspace.clear();
  sessions.delete(key);
}
function idleLocalRun(run: Run) {
  return (
    taskNavigationIdle(run, true) &&
    run.connections.length > 0 &&
    run.connections.every((c) => localNativeOrigin(originOf(c)))
  );
}
const unavailable = (): ChatTurn =>
  json(
    {
      error:
        "Select a signed-in local Company and read it again before preparing or sharing details.",
      code: "local_selection_required",
    },
    { status: 409, headers: { "Cache-Control": "no-store" } },
  );

// Existing explicitly addressed connect-and-ask turns keep their whole
// workflow. An unaddressed first message can only offer a connection.
export function startupChat(request: Request, cookies: CookieStore) {
  return browserChat(request, cookies, (input, caller) =>
    runChat(input, caller, () => ({
      channel: "startup",
      choose({ body, provider, modelConfig, written }, catalog, run) {
        if (
          !caller.authentic ||
          caller.origin !== LOCAL_AGENT_ORIGIN ||
          provider !== "openai-compatible" ||
          !(modelConfig.apiKey || process.env.OPENAI_API_KEY) ||
          body.companies !== true ||
          !written.trim() ||
          Object.keys(body).some(
            (k) =>
              ![
                "message",
                "provider",
                "apiKey",
                "model",
                "language",
                "companies",
                "noDecisions",
              ].includes(k),
          ) ||
          !catalog.some((c) => localNativeOrigin(c.url)) ||
          written.split(/\s+/u).some(typedAddress)
        )
          return;
        if (run?.connections.length) return;
        const named = catalog.filter((c) => pointsAt(written, c, true));
        if (named.length)
          return named.length === 1 && localNativeOrigin(named[0]!.url)
            ? ("addressed" as const)
            : undefined;
        return { preserveQuestion: false, execute: startupAnswer };
      },
      resume({ body, provider, modelConfig }, held, connection, waited) {
        const origin = originOf(connection);
        if (
          !caller.authentic ||
          caller.origin !== LOCAL_AGENT_ORIGIN ||
          provider !== "openai-compatible" ||
          !(modelConfig.apiKey || process.env.OPENAI_API_KEY) ||
          body.url !== undefined ||
          (body.company !== undefined && body.company !== origin) ||
          !localNativeOrigin(origin) ||
          waited.companies.length !== 1 ||
          waited.companies[0] !== origin ||
          !waited.taskId ||
          !waited.asked.trim() ||
          !connection.accountToken ||
          connection.auth ||
          connection.accountUnavailable
        )
          return;
        const candidate: Run = {
          ...held.run,
          connections: held.run.connections.map((c) => {
            if (c !== connection) return c;
            const copy = { ...c };
            delete copy.resume;
            return copy;
          }),
        };
        delete candidate.asking;
        if (!canContinueRead(candidate)) return;
        let selection;
        try {
          selection = new NativeWorkspace("direct").select(held, origin);
        } catch {
          return;
        }
        const plan: NativePlan = Object.freeze({
          kind: "read",
          target: selection,
          window: undefined,
        });
        const taskId = waited.taskId;
        const asked = waited.asked;
        const companies = [...waited.companies];
        return {
          preserveQuestion: false,
          execute: (turn) => {
            dropWaitingRequest(held.run, connection);
            continueLoginTask(held.run, taskId, asked, companies);
            replaceRequest(turn, asked, { show: turn.message });
            return withLocalNativeTransport(origin, () =>
              nativeTurn(
                turn,
                plan,
                () => {
                  throw Error("Unexpected local draft");
                },
                undefined,
                () => {},
              ),
            );
          },
        };
      },
    })),
  );
}

// A confirmation is a precondition on a particular browser's idle snapshot,
// not a reusable permission. No transcript or model input is cached here.
const resets = new Map<
  string,
  { challenge: string; version: number; before: number }
>();

export function localBrowserChat(request: Request, cookies: CookieStore) {
  const url = new URL(request.url);
  const actions = url.searchParams.getAll("action");
  const action = actions[0];
  const opensSelection = action === "selected" || action === "context";
  const token = request.headers.get("x-poppy-disclosure");
  const tag = request.headers.get("x-poppy-review");
  return browserChat(request, cookies, async (input, caller) => {
    const id = input.conversation;
    if (
      !caller.authentic ||
      !caller.localDev ||
      caller.origin !== LOCAL_AGENT_ORIGIN ||
      publicMode() ||
      !id ||
      actions.length !== 1 ||
      (tag !== null && action !== "context") ||
      (!opensSelection &&
        action !== "local" &&
        action !== "forget" &&
        action !== "draft" &&
        action !== "disclose") ||
      (action === "disclose") !== (token !== null)
    )
      return unavailable();
    const body = await input.read().catch(() => null);
    if (!body || typeof body !== "object") return unavailable();
    const fields = body as Record<string, unknown>;
    const origin = fields.company;
    const visitor = caller.user(false);
    if (!visitor) return unavailable();
    const key = JSON.stringify([
      caller.origin,
      visitor,
      caller.account?.session,
      id,
    ]);
    if (action === "forget") {
      const headers = { "Cache-Control": "no-store" };
      const denied = () =>
        json({ error: "Memory reset unavailable." }, { status: 409, headers });
      if (
        input.stream ||
        request.method !== "POST" ||
        request.headers.get("origin") !== LOCAL_AGENT_ORIGIN ||
        url.search !== "?action=forget" ||
        request.headers.get("content-type") !== "application/json" ||
        Object.keys(fields).length !== 1 ||
        (fields.prepare !== true && typeof fields.confirm !== "string")
      )
        return denied();
      for (const [k, item] of resets)
        if (item.before <= Date.now()) resets.delete(k);
      try {
        const saved = await loadRun(visitor, id);
        const run = saved?.run;
        if (
          !saved ||
          !run ||
          run.visitor !== visitor ||
          (run.busy && (run.busyUntil ?? 0) > Date.now()) ||
          !idleLocalRun(run)
        )
          return denied();
        if (fields.prepare === true) {
          if (resets.size >= 64 && !resets.has(key)) return denied();
          const challenge = randomUUID();
          resets.set(key, {
            challenge,
            version: saved.version,
            before: Date.now() + 120000,
          });
          return json({ challenge, turns: run.history.length }, { headers });
        }
        const pending = resets.get(key);
        if (
          !pending ||
          fields.confirm !== pending.challenge ||
          pending.version !== saved.version ||
          pending.before <= Date.now()
        )
          return denied();
        resets.delete(key);
        retire(key);
        return (await forgetConversationMemory(caller, id, pending)) ===
          "forgotten"
          ? json({ forgotten: true }, { headers })
          : denied();
      } catch {
        return denied();
      }
    }
    if (
      fields.provider !== "openai-compatible" ||
      fields.answer !== undefined ||
      fields.direct !== undefined ||
      fields.url !== undefined
    )
      return unavailable();
    // Never propagate request abort into a mutating proposal disclosure.
    const message = {
      conversation: id,
      requireConversation: true,
      read: async () => body,
      ...(action !== "disclose" ? { signal: request.signal } : {}),
    };
    const runLocal = (
      resolve: (checked: ChatRequest, held: Held) => NativePlan | null,
    ) =>
      runNative(message, caller, {
        channel: "local",
        resolve(checked, held) {
          return held?.id === id && held.run.visitor === visitor
            ? resolve(checked, held)
            : null;
        },
      });
    if (action === "local") {
      if (
        origin !== undefined ||
        fields.noDecisions !== true ||
        fields.companies !== true
      )
        return unavailable();
      // These browser envelope flags have already been enforced. The local
      // capability accepts only ordinary text and model/locale settings.
      const plain = { ...fields };
      delete plain.companies;
      delete plain.noDecisions;
      const admit = captureNative(message, !!process.env.OPENAI_API_KEY);
      return runLocal((checked, held) => {
        if (!idleLocalRun(held.run)) return null;
        retire(key);
        const plan = admit({ ...checked, body: plain }, held);
        return plan?.kind === "local" && plan.navigation === "optional"
          ? plan
          : null;
      });
    }
    if (typeof origin !== "string" || !localNativeOrigin(origin))
      return unavailable();
    let draftTurn: { session: Session; run: Run } | undefined;
    const result = await withLocalNativeTransport(origin, () =>
      runLocal((checked, held) => {
        if (
          checked.body.company !== origin ||
          (action === "context" &&
            (held.run.connections.length !== 1 || held.run.archived))
        )
          return null;
        const ref = soleApproval(held.run.asking);
        const card =
          opensSelection && ref?.company === origin
            ? reviewCard(held.run, ref)
            : undefined;
        if (
          action === "context" &&
          (tag === null
            ? !canContinueRead(held.run)
            : !card ||
              checked.body.noDecisions !== true ||
              tag !== reviewTag(origin, card.op))
        )
          return null;
        const target = connectionAt(held.run, origin);
        const signedOut =
          !!target &&
          !target.accountToken &&
          !target.companyAccount &&
          !target.accountUnavailable &&
          !target.auth;
        if (signedOut && (!opensSelection || tag !== null)) return null;
        for (const [expiredKey, session] of sessions)
          if (session.until <= Date.now()) retire(expiredKey);
        let previous = sessions.get(key);
        const prior = previous?.workspace.selection;
        if (
          previous &&
          (!prior || prior.company !== origin || !currentSelection(prior, held))
        ) {
          retire(key);
          previous = undefined;
        }
        if (!previous && (!opensSelection || sessions.size >= 64)) return null;
        const pending = previous?.pending;
        const workspace = previous?.workspace ?? new NativeWorkspace("direct");
        try {
          if (!previous) {
            if (signedOut) workspace.selectPublic(held, origin);
            else workspace.select(held, origin);
          }
          if (
            isPublicSelection(workspace.selection!) &&
            (!opensSelection || tag !== null)
          )
            return null;
          // Replace the slot even on a bad token. Only this turn can finalize
          // its preview, and only while the slot still belongs to it.
          const session = { workspace, until: Date.now() + 120000 };
          sessions.set(key, session);
          if (action === "draft") draftTurn = { session, run: held.run };
          if (
            action === "disclose" &&
            (!pending ||
              !token ||
              token !== pending.id ||
              pending.context !== context(held.run, fields.model) ||
              workspace.disclosure !== pending.card)
          )
            return null;
          // The saved question supplies the revision, never the browser or model.
          const review = card && ref ? { nativeReview: ref } : {};
          const capability =
            action === "draft"
              ? {
                  nativePrepare: workspace.draftFromContract(checked.written),
                }
              : action === "disclose"
                ? {
                    nativePrepare: workspace.disclose(
                      pending!.card,
                      checked.written,
                    ),
                  }
                : { nativeRead: workspace.selection!, ...review };
          // Local server keys stay in the adapter. Never copy them into a body,
          // model configuration, browser response or persisted workspace.
          return captureNative(
            { ...message, ...capability },
            !!process.env.OPENAI_API_KEY,
          )(checked, held);
        } catch {
          return null;
        }
      }),
    );
    if (result.status !== 200 || !draftTurn) return result;
    const { session: active, run } = draftTurn;
    const current = () =>
      sessions.get(key) === active && active.until > Date.now();
    if (!current()) return unavailable();
    const { workspace } = active;
    const draft = workspace.disclosure;
    if (!draft) return result;
    try {
      const card = await workspace.previewDraft(draft);
      if (!card.post || !current() || workspace.disclosure !== card)
        return unavailable();
      const disclosure = {
        id: randomUUID(),
        company: origin,
        operation: card.operation,
        ...card.post,
      };
      active.pending = {
        id: disclosure.id,
        card,
        context: context(run, fields.model),
      };
      return { ...result, body: { ...(result.body as object), disclosure } };
    } catch {
      return unavailable();
    }
  });
}
