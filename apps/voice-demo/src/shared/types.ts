export type Language = "es" | "en" | "ca" | "fr";

export const LANGUAGES: readonly Language[] = ["es", "en", "ca", "fr"];

export type ModelProvider = "openai-compatible" | "anthropic" | "demo";

export type ModelChoice = {
  provider: ModelProvider;
  apiKey?: string;
  model?: string;
};

export type SessionTokens = {
  session: string;
  accessToken: string;
  accessTokenExpiresAt: number;
  refreshToken: string;
  refreshTokenExpiresAt: number;
};

export type Account = {
  id: string;
  label?: string;
  passkeys: Array<{
    id: string;
    device?: string;
    addedAt: number;
    lastUsedAt?: number;
  }>;
  sessions?: number;
  unclaimed?: number;
};

export type CompanyRef = {
  origin: string;
  name: string;
};

export type CompanyState = CompanyRef & {
  url: string;
  signedIn: boolean;
  scopes?: string;
  signingIn: boolean;
  consentVersion: number;
  accessLost: boolean;
  direct: { open: boolean; invitation: string | null };
};

export type OfferedCompany = {
  url: string;
  name: string;
  area?: string;
};

export type ProposalRef = {
  company: string;
  proposal: string;
  revision: string;
};

export type ProposalState =
  | "proposed"
  | "executing"
  | "succeeded"
  | "declined"
  | "expired"
  | "failed"
  | "superseded"
  | "uncertain";

export type Proposal = {
  id: string;
  company: CompanyRef;
  revision: string;
  summary?: string;
  terms: Record<string, unknown>;
  labels?: Record<string, string>;
  state: ProposalState;
  expiresAt: string;
  result?: string;
  approvedBy?: {
    approver: "user" | "agent";
    rule?: string;
    reference?: string;
  };
  declinedBy?: { decider: "agent" };
  userSaid?: { outcome: "done" | "not_done"; at: number };
  spoken: string;
};

export type Answer =
  | { company: string }
  | { together: string[] }
  | { connect: string }
  | { remove: string[] }
  | { keep: string[] }
  | { swap: { connect: string; remove?: string } }
  | { message: string; company?: string }
  | { approve: ProposalRef }
  | { decline: ProposalRef }
  | { wait: ProposalRef }
  | { signin: { company: string; access: "read" | "write"; scopes?: string[] } }
  | { signout: string }
  | { resume: string }
  | { invitation: { company: string; accept: boolean } };

export type Choice = {
  label: string;
  answer: Answer;
};

export type ToolTraceStep = {
  id: string;
  tool: string;
  label: string;
  status: "running" | "done" | "error";
  durationMs?: number;
  input?: unknown;
  output?: unknown;
  sources?: Array<{ title: string; url: string }>;
  nestedSteps?: string[];
};

export type AgentMessage = {
  id?: string;
  from: "user" | "agent" | "company";
  text: string;
  spoken?: string;
  company?: CompanyRef;
  using?: CompanyRef[];
  author?: string;
  direct?: boolean;
  choices?: Choice[];
  goOn?: Answer;
  links?: string[];
  proposals?: ProposalRef[];
  steps?: Array<{ label?: string; summary?: string; detail?: string }>;
  data?: string;
  trace?: ToolTraceStep[];
};

export type ConversationState = {
  id: string;
  active: boolean;
  keptUntil?: number;
  companies: CompanyState[];
  removed: CompanyRef[];
  messages: AgentMessage[];
  proposals: Proposal[];
  summary?: { text: string; through: number; at: number };
};

export type SignInLink = {
  company: string;
  access: "read" | "write";
  url: string;
  expiresAt?: number;
  endUrl?: string;
};

export type TurnResult = {
  conversation: string;
  messages: AgentMessage[];
  replaced: boolean;
  state: ConversationState;
  signIn?: SignInLink;
};

export type TurnEvent =
  | {
      type: "message.delta";
      message: string;
      index: number;
      text: string;
      spoken: string;
    }
  | { type: "turn"; result: TurnResult }
  | { type: "error"; status: number; code?: string; error: string };

export type AgentEvent =
  | { type: "state"; state: ConversationState }
  | { type: "message"; message: AgentMessage }
  | {
      type: "messages.changed";
      at: number;
      remove: number;
      messages: AgentMessage[];
    }
  | { type: "messages.replaced"; state: ConversationState }
  | { type: "company.added"; company: CompanyState }
  | { type: "company.updated"; company: CompanyState }
  | { type: "company.removed"; company: CompanyRef }
  | { type: "signin.completed"; company: CompanyRef }
  | { type: "signin.failed"; company: CompanyRef }
  | { type: "access.lost"; company: CompanyRef }
  | { type: "signout"; company: CompanyRef }
  | { type: "proposal.created"; proposal: Proposal }
  | { type: "proposal.updated"; proposal: Proposal }
  | { type: "proposal.replaced"; proposal: Proposal }
  | { type: "proposal.expired"; proposal: Proposal }
  | { type: "conversation.ended"; keptUntil?: number }
  | { type: "session.ended"; code: "session_revoked" | "invalid_token" };

export type ElevenLabsVoice = {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
  preview_url?: string;
};

export type VoiceMode = "realtime" | "elevenlabs";

export type PendingItem = {
  conversation: string;
  kind: "proposal" | "signin" | "question";
  company?: CompanyRef;
  text: string;
  expiresAt?: string;
  proposal?: { id: string; revision: string };
};

export type ActionReceipt = {
  id: string;
  conversationId: string;
  company: CompanyRef;
  proposalId: string;
  revision: string;
  summary: string;
  spoken: string;
  result?: string;
  reference?: string;
  approver?: "user" | "agent";
  terms: Record<string, unknown>;
  recordedAt: number;
};

export type ServerConfig = {
  defaultTarget: string;
  allowedTargets: string[];
  hasServerElevenLabsKey: boolean;
  hasServerOpenAiKey: boolean;
  hasServerJevKey: boolean;
};
