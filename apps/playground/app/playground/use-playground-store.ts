/**
 * Everything the playground holds, in one place: each piece of state and
 * its setter, the refs that serve requests in flight, and the small reads
 * and writes every part of the page makes (the conversation's header, the
 * Inspector's lines). The hooks that act on the page (`use-playground.ts`
 * composes them) all take this one object from the same render, so none
 * keeps a copy of its own.
 */
import { useCallback, useMemo, useRef, useState } from "react";
import type { ConversationPhase } from "@poppy-lab/pap-channel";
import type { DiscoveryTraceStep } from "@poppy-lab/pap-core";
import { initialModel, type ModelConfig } from "@/lib/model-options";
import { isLanguage, type Language } from "@poppy-lab/pap-agent/language";
import { LOG_LIMITS } from "@poppy-lab/pap-agent/inspector-log";
import { exampleUrl, type CompanyRef } from "./companies";
import type { CompanyState, Former } from "./company-state";
import { answerLines, linesFor, type PageLine } from "./answers";
import {
  applying,
  CONVERSATION,
  type ChatReply,
  type InstructionShown,
  type NativeDisclosure,
  type PageMessage,
} from "./playground-state";

/** What Iris remembers of the earlier part, as the page shows it. */
export type Remembered = { text: string; through: number; at: number };
const remembered = (value: unknown): Remembered | undefined => {
  const v = value as Partial<Remembered> | null | undefined;
  return v &&
    typeof v.text === "string" &&
    typeof v.through === "number" &&
    typeof v.at === "number"
    ? { text: v.text, through: v.through, at: v.at }
    : undefined;
};

export function usePlaygroundStore() {
  const [companyUrl, setCompanyUrl] = useState(exampleUrl);
  /** The address form is open: another Company's address. */
  const [addressOpen, setAddressOpen] = useState(false);
  /**
   * The bar's open panel: a Company's, by origin, or "add". A view only:
   * which Company a message is for is never chosen there.
   */
  const [panel, setPanel] = useState<string | undefined>();
  // The conversation this page shows. The ref serves requests in flight.
  const [conversation, setConversation] = useState<string | undefined>();
  const current = useRef<string | undefined>(undefined);
  /** Ended conversations are read-only; `keptUntil` is when they go. */
  const [ended, setEnded] = useState<{ keptUntil?: number } | undefined>();
  /** The address names a conversation this browser can't open. */
  const [phase, setPhase] = useState<ConversationPhase>("open");
  const [missing, setMissing] = useState(false);
  const named = (): Record<string, string> =>
    current.current ? { [CONVERSATION]: current.current } : {};
  // Undefined allows a contextual default; null is the user's explicit clear.
  const [nativeCompany, setNativeCompany] = useState<string | null>();
  const [nativeDisclosure, setNativeDisclosure] = useState<{
    preview: NativeDisclosure;
    model: ModelConfig;
  }>();
  const [modelConfig, setModelConfig] = useState<ModelConfig>(initialModel);
  const configureModel = useCallback(
    (config: ModelConfig) => setModelConfig(config),
    [],
  );
  /** The conversation's Companies, in the order they were connected. */
  const [companies, setCompanies] = useState<CompanyState[]>([]);
  /** The same, for a callback that runs after the render that set them. */
  const shownCompanies = useRef(companies);
  shownCompanies.current = companies;
  /** The ones that were removed, for what the page still shows from them. */
  const [former, setFormer] = useState<Former[]>([]);
  /** The Company the last turn was with, or the one just connected. */
  const [lastTurn, setLastTurn] = useState<string | undefined>();
  const [discovering, setDiscovering] = useState(false);
  const [error, setError] = useState("");
  /** What adding a Company ran into, for the bar that asked. */
  const [addError, setAddError] = useState("");
  /** What removing one ran into, by the Company it was for. */
  const [removeError, setRemoveError] = useState<
    { origin: string; text: string } | undefined
  >();
  /** A line under the bar about the Companies: one was removed. */
  const [barNote, setBarNote] = useState("");
  const [failedTrace, setFailedTrace] = useState<DiscoveryTraceStep[]>([]);
  const [task, setTask] = useState("");
  const [messages, setMessages] = useState<PageMessage[]>([]);
  /**
   * The language the conversation goes on in, as the server keeps it: the
   * page's own blocks in the transcript are said in it.
   */
  const [language, setLanguage] = useState<Language>("en");
  const takeLanguage = (value: unknown) => {
    if (isLanguage(value)) setLanguage(value);
  };
  /**
   * What went wrong with the person's last decision on a proposal's card,
   * by the card's key (`<origin> <operation ID>`): the card says it.
   */
  const [cardError, setCardError] = useState<
    { key: string; text: string } | undefined
  >();
  /**
   * The Inspector's "Session & API calls". The server keeps the same lines
   * with the conversation (`inspector-log.ts`), within the same count, so a
   * reload lists them again.
   */
  const [chatLog, setChatLog] = useState<PageLine[]>([]);
  /**
   * What Iris remembers of the conversation's earlier part, once the
   * model no longer gets it word for word: the summary the server keeps
   * (`session-memory.ts`), for the Inspector to show.
   */
  const [summary, setSummary] = useState<Remembered | undefined>();
  /**
   * The summary an answer or a reload carries. An answer that says
   * nothing of it leaves it; a reload (`whole`) without one has none.
   */
  const takeSummary = (data: { summary?: unknown }, whole = false) => {
    if ("summary" in data) setSummary(remembered(data.summary));
    else if (whole) setSummary(undefined);
  };
  const addTrace = (lines: string[] | undefined, from?: CompanyRef) =>
    setChatLog((old) =>
      [...old, ...linesFor(lines, from)].slice(-LOG_LIMITS.lines),
    );
  /** A chat answer's lines: with several Companies, each with its own. */
  const addAnswerLines = (data: ChatReply, from?: CompanyRef) =>
    setChatLog((old) =>
      [...old, ...answerLines(data, from)].slice(-LOG_LIMITS.lines),
    );
  const [forgetMemoryStatus, setForgetMemoryStatus] = useState("");
  const [sending, setSending] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  /** The next message starts a Direct Conversation with this Company. */
  const [startingDirect, setStartingDirect] = useState<string | undefined>();
  /**
   * The User's standing instruction at each Company, if they wrote one,
   * as the agent keeps it: with whether it applies to the account signed
   * in there now.
   */
  const [instructionsShown, setInstructionsShown] = useState<
    Record<string, InstructionShown>
  >({});
  /** The ones that apply now, which the page's check reads. */
  const instructions = useMemo(
    () => applying(instructionsShown),
    [instructionsShown],
  );
  /** What saving an instruction ran into, by the Company it was for. */
  const [instructionError, setInstructionError] = useState<
    { origin: string; text: string } | undefined
  >();
  /** The revisions each Company's instruction was tried on, once each. */
  const decided = useRef(new Map<string, Set<string>>());
  /**
   * The revisions the hour's allowance left to the User, with the reason,
   * for their cards: a revision is looked at once, so it keeps waiting even
   * when the hour has passed. Keyed by Company, operation and revision.
   */
  const [heldBack, setHeldBack] = useState<Record<string, string>>({});
  // Each grant's status and what it shares, read once for each id.
  const grantRead = useRef(new Map<string, string>());
  const busy =
    sending ||
    discovering ||
    accountBusy ||
    phase === "opening" ||
    phase === "restore-failed";
  const refOf = (origin: string): CompanyRef => ({
    origin,
    name: companies.find((c) => c.origin === origin)?.name ?? origin,
  });
  const nameAt = (origin: string) =>
    companies.find((c) => c.origin === origin)?.name ?? "the company";

  return {
    companyUrl,
    setCompanyUrl,
    addressOpen,
    setAddressOpen,
    panel,
    setPanel,
    conversation,
    setConversation,
    current,
    ended,
    setEnded,
    phase,
    setPhase,
    missing,
    setMissing,
    named,
    modelConfig,
    configureModel,
    nativeCompany,
    setNativeCompany,
    nativeDisclosure,
    setNativeDisclosure,
    companies,
    setCompanies,
    shownCompanies,
    former,
    setFormer,
    lastTurn,
    setLastTurn,
    discovering,
    setDiscovering,
    error,
    setError,
    addError,
    setAddError,
    removeError,
    setRemoveError,
    barNote,
    setBarNote,
    failedTrace,
    setFailedTrace,
    task,
    setTask,
    messages,
    setMessages,
    language,
    setLanguage,
    takeLanguage,
    cardError,
    setCardError,
    chatLog,
    setChatLog,
    summary,
    setSummary,
    takeSummary,
    addTrace,
    addAnswerLines,
    forgetMemoryStatus,
    setForgetMemoryStatus,
    sending,
    setSending,
    accountBusy,
    setAccountBusy,
    startingDirect,
    setStartingDirect,
    instructionsShown,
    setInstructionsShown,
    instructions,
    instructionError,
    setInstructionError,
    decided,
    heldBack,
    setHeldBack,
    grantRead,
    busy,
    refOf,
    nameAt,
  };
}
/** The playground's state from one render, as each of its hooks takes it. */
export type PlaygroundStore = ReturnType<typeof usePlaygroundStore>;
