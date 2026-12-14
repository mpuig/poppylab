import type {
  AgentMessage as WireAgentMessage,
  CompanyRef,
  ConversationState as WireConversationState,
  Proposal,
  TurnResult as WireTurnResult,
} from "@poppy-lab/pap-agent/conversation-events";

export type {
  AgentEvent,
  Answer,
  Choice,
  CompanyRef,
  CompanyState,
  Proposal,
  ProposalRef,
} from "@poppy-lab/pap-agent/conversation-events";

export type Language = "es" | "en";

export const LANGUAGES: readonly Language[] = ["es", "en"];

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
    name: string;
    created: number;
    lastUsed?: number;
    synced: boolean;
  }>;
  session?: string;
  unclaimed?: number;
};

export type OfferedCompany = {
  url: string;
  name: string;
  area?: string;
};

export type ProposalState = Proposal["state"];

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

export type AgentMessage = WireAgentMessage & {
  trace?: ToolTraceStep[];
};

export type ConversationState = Omit<WireConversationState, "messages"> & {
  messages: AgentMessage[];
};

export type SignInLink = NonNullable<WireTurnResult["signIn"]>;

export type TurnResult = Omit<WireTurnResult, "messages" | "state"> & {
  messages: AgentMessage[];
  state: ConversationState;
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
  | {
      type: "error";
      status: number;
      code?: string;
      error: string;
      operationState?: ProposalState;
    };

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
  userSaid?: Proposal["userSaid"];
  terms: Record<string, unknown>;
  changedAt?: number;
  recordedAt: number;
};

export type ServerConfig = {
  defaultTarget: string;
  allowedTargets: string[];
  hasServerOpenAiKey: boolean;
  hasServerJevKey: boolean;
};
