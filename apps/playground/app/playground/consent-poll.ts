/**
 * Waiting for a consent tab. While a sign-in is under way at a Company,
 * the page asks the server every two seconds how the conversation stands,
 * until the server says the sign-in finished, says it ended without one,
 * or five minutes pass. An answer the page can't read (an error status, a
 * body that isn't the conversation, no network) says nothing about the
 * sign-in: it still waits, and is asked about again. Only the server's
 * own answer ends one, so a failed check never reads as the User's
 * decision while they may still be on the consent tab.
 */
import { useEffect, useRef } from "react";
import { consentProgress, type RestoreWork } from "@poppy-lab/pap-channel";
import type { CompanyState, ConnectionView } from "./company-state";

/** How long a consent tab is waited for before the page stops asking. */
export const SIGN_IN_WAIT = 300000;
/** How often the page asks. */
export const CHECK_EVERY = 2000;
/** How long one check is waited for before it counts as no answer. */
export const CHECK_TIMEOUT = 10_000;

/** The conversation as a reload answers it: its Companies, and the rest. */
export type ConsentAnswer = {
  conversation?: string;
  connections: ConnectionView[];
  readOnly?: boolean;
  keptUntil?: number;
  history?: unknown;
  language?: unknown;
  log?: unknown;
  former?: unknown;
  /** What Iris remembers of the earlier part, when it has a summary. */
  summary?: unknown;
};

/** What one check found. */
export type ConsentCheck =
  /** The server answered with the conversation as it is. */
  | { kind: "answered"; data: ConsentAnswer }
  /** The server says the conversation is gone. */
  | { kind: "missing" }
  | { kind: "ended"; keptUntil?: number }
  /** No answer the page can read: it says nothing about any sign-in. */
  | { kind: "unchecked"; reason: "network" | "status" | "body" };

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

/**
 * A reload's HTTP answer, read as a check: the conversation only when the
 * status is a success and the body is one, with every Company named.
 */
export async function readConsentCheck(
  response: Response,
  conversation?: string,
): Promise<ConsentCheck> {
  if (!response.ok) return { kind: "unchecked", reason: "status" };
  let data: unknown;
  try {
    data = await response.json();
  } catch {
    return { kind: "unchecked", reason: "body" };
  }
  if (!isObject(data)) return { kind: "unchecked", reason: "body" };
  if (
    conversation &&
    data.conversation !== undefined &&
    data.conversation !== conversation
  )
    return { kind: "unchecked", reason: "body" };
  if (data.missing === true) return { kind: "missing" };
  if (data.readOnly === true)
    return {
      kind: "ended",
      ...(typeof data.keptUntil === "number"
        ? { keptUntil: data.keptUntil }
        : {}),
    };
  return isConsentView(data)
    ? { kind: "answered", data }
    : { kind: "unchecked", reason: "body" };
}

/** The complete Companies and transcript of an account view. */
export function isConsentView(data: unknown): data is ConsentAnswer {
  return (
    isObject(data) &&
    Array.isArray(data.history) &&
    data.history.every(
      (m) =>
        isObject(m) &&
        typeof m.role === "string" &&
        typeof m.content === "string",
    ) &&
    Array.isArray(data.connections) &&
    data.connections.every(
      (c) =>
        isObject(c) &&
        typeof c.origin === "string" &&
        typeof c.name === "string",
    )
  );
}

/**
 * Asks the server how the conversation stands. A check with no answer
 * after `timeout` milliseconds is abandoned as no answer, so one request
 * that never settles can't stop the checks after it, or the wait's end.
 * `controller` is the check's own: aborting it (the poll stopped) ends
 * the request too. Its timer goes when the check ends, however it ends.
 */
export async function checkConsent(
  conversation: string,
  fetcher: typeof fetch = fetch,
  timeout = CHECK_TIMEOUT,
  controller = new AbortController(),
): Promise<ConsentCheck> {
  const unchecked: ConsentCheck = { kind: "unchecked", reason: "network" };
  const { signal } = controller;
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const late = new Promise<ConsentCheck>((resolve) => {
      if (signal.aborted) resolve(unchecked);
      signal.addEventListener("abort", () => resolve(unchecked), {
        once: true,
      });
    });
    const read = (async (): Promise<ConsentCheck> => {
      let response: Response;
      try {
        response = await fetcher(
          `/api/account?conversation=${encodeURIComponent(conversation)}`,
          { signal },
        );
      } catch {
        return unchecked;
      }
      return readConsentCheck(response, conversation);
    })();
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A sign-in under way: its consent count when it began, and when. */
export type SignInWait = {
  origin: string;
  baseline: number;
  since: number;
  expiresAt?: number;
};

export const signInWaits = (companies: readonly CompanyState[]): SignInWait[] =>
  companies.flatMap((c) =>
    c.signingIn ? [{ origin: c.origin, ...c.signingIn }] : [],
  );

/** Where one sign-in under way stands, as far as the page knows. */
export type ConsentPhase =
  /** The tab is open, and the server says the sign-in isn't back yet. */
  | "waiting"
  /** A check is out. */
  | "checking"
  /** The last check couldn't be read: the sign-in waits, asked again. */
  | "retrying"
  /** The server says the sign-in finished. */
  | "completed"
  /** The server says it ended without signing in: declined or failed. */
  | "declined"
  /** No answer of the server's ended it within `SIGN_IN_WAIT`. */
  | "late";

/**
 * Where each sign-in stands after one check, at `now`. Only an answer of
 * the server's completes or declines one; without one, a sign-in still
 * waits, until it has waited too long.
 */
export function afterCheck(
  waits: readonly SignInWait[],
  check: Exclude<ConsentCheck, { kind: "missing" | "ended" }>,
  now: number,
): Map<string, ConsentPhase> {
  const phases = new Map<string, ConsentPhase>();
  for (const wait of waits) {
    const view =
      check.kind === "answered"
        ? check.data.connections.find((c) => c.origin === wait.origin)
        : undefined;
    const expiry = view?.signInExpiresAt;
    const pending =
      typeof expiry === "number" && Number.isFinite(expiry) && expiry > now;
    const tooLong =
      !pending && now > (wait.expiresAt ?? wait.since + SIGN_IN_WAIT);
    if (check.kind === "unchecked") {
      phases.set(wait.origin, tooLong ? "late" : "retrying");
      continue;
    }
    // A Company the conversation no longer has can't finish signing in.
    const outcome = consentProgress(
      wait,
      view && {
        origin: view.origin,
        signedIn: view.signedIn === true,
        pending,
        consentVersion: view.consentVersion ?? 0,
      },
      true,
    );
    phases.set(
      wait.origin,
      outcome === "completed"
        ? "completed"
        : outcome === "not_completed"
          ? tooLong
            ? "late"
            : "declined"
          : "waiting",
    );
  }
  return phases;
}

/** What a check settled, or an answered view with a newer deadline. */
export type ConsentSettled = {
  completed: string[];
  declined: string[];
  late: string[];
  /** The conversation as the server answered, when it did. */
  data?: ConsentAnswer;
};

export function settledConsent(
  phases: ReadonlyMap<string, ConsentPhase>,
  data?: ConsentAnswer,
): ConsentSettled {
  const ended = (phase: ConsentPhase) =>
    [...phases].filter(([, p]) => p === phase).map(([origin]) => origin);
  return {
    completed: ended("completed"),
    declined: ended("declined"),
    late: ended("late"),
    ...(data ? { data } : {}),
  };
}

/**
 * The poll itself, without a page: `check` asks once (never twice at a
 * time) and reports settled waits and newer deadlines.
 */
export function consentPoll(options: {
  conversation: () => string | undefined;
  /** Whether the page still shows the scope this poll was started for. */
  isCurrent?: () => boolean;
  signal?: AbortSignal;
  canCheck?: () => boolean;
  beginRead?: () => RestoreWork | undefined;
  /** The sign-ins under way, as the page shows them now. */
  waits: () => SignInWait[];
  onMissing: () => void;
  onEnded?: (keptUntil?: number) => void;
  onSettled: (settled: ConsentSettled) => void;
  fetcher?: typeof fetch;
  now?: () => number;
  /** How long one check is waited for (`CHECK_TIMEOUT`). */
  timeout?: number;
}) {
  const now = options.now ?? Date.now;
  let phases = new Map<string, ConsentPhase>(
    options.waits().map((w) => [w.origin, "waiting"]),
  );
  let checking = false;
  let stopped = false;
  /** The check out, if one is. */
  let out: AbortController | undefined;
  return {
    /** Where each sign-in stands now. */
    phases: (): ReadonlyMap<string, ConsentPhase> => new Map(phases),
    async check() {
      const conversation = options.conversation();
      if (
        checking ||
        stopped ||
        !conversation ||
        options.canCheck?.() === false ||
        options.isCurrent?.() === false
      )
        return;
      const read = options.beginRead?.();
      if (options.beginRead && !read) return;
      checking = true;
      for (const w of options.waits()) phases.set(w.origin, "checking");
      const controller = (out = new AbortController());
      const cancel = () => controller.abort();
      const signal = read?.signal ?? options.signal;
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const check = await checkConsent(
          conversation,
          options.fetcher,
          options.timeout,
          controller,
        );
        if (
          stopped ||
          options.isCurrent?.() === false ||
          (read && !read.isCurrent())
        )
          return;
        if (check.kind === "missing") {
          options.onMissing();
          return;
        }
        if (check.kind === "ended") {
          options.onEnded?.(check.keptUntil);
          return;
        }
        if (options.canCheck?.() === false) return;
        const waits = options.waits();
        const at = now();
        phases = afterCheck(waits, check, at);
        const settled = settledConsent(
          phases,
          check.kind === "answered" ? check.data : undefined,
        );
        const renewed = settled.data?.connections.some((c) => {
          const wait = waits.find((w) => w.origin === c.origin);
          const expiry = c.signInExpiresAt;
          return (
            wait &&
            typeof expiry === "number" &&
            Number.isFinite(expiry) &&
            expiry > at &&
            (wait.expiresAt === undefined || expiry > wait.expiresAt)
          );
        });
        if (
          settled.completed.length ||
          settled.declined.length ||
          settled.late.length ||
          renewed
        )
          options.onSettled(settled);
      } finally {
        signal?.removeEventListener("abort", cancel);
        read?.finish(false);
        checking = false;
        if (out === controller) out = undefined;
      }
    },
    stop() {
      stopped = true;
      out?.abort();
    },
  };
}

/**
 * The poll for a page: it runs while `key` names sign-ins under way, and
 * starts again when they change. The callbacks are read when a check
 * answers, so they see the page as it is then.
 */
export function useConsentPoll(
  key: string,
  options: Parameters<typeof consentPoll>[0],
) {
  const latest = useRef(options);
  latest.current = options;
  useEffect(() => {
    if (!key) return;
    const poll = consentPoll({
      isCurrent: () => options.isCurrent?.() ?? true,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.beginRead ? { beginRead: options.beginRead } : {}),
      canCheck: () => latest.current.canCheck?.() ?? true,
      conversation: () => latest.current.conversation(),
      waits: () => latest.current.waits(),
      onMissing: () => latest.current.onMissing(),
      onEnded: (keptUntil) => latest.current.onEnded?.(keptUntil),
      onSettled: (settled) => latest.current.onSettled(settled),
      fetcher: (...args) => (latest.current.fetcher ?? fetch)(...args),
      now: () => (latest.current.now ?? Date.now)(),
      timeout: latest.current.timeout ?? CHECK_TIMEOUT,
    });
    const interval = setInterval(() => void poll.check(), CHECK_EVERY);
    return () => {
      poll.stop();
      clearInterval(interval);
    };
  }, [key, options.signal]);
}
