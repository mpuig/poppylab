/**
 * The playground's configuration of the agent's core
 * (`@poppy-lab/pap-agent`). Every route that reaches the core runs inside
 * `withAgentRuntime` from here so the provider is evaluated once per
 * request into an immutable snapshot: the agent takes its configured name,
 * and on Workers conversations are kept in the visitor's Durable Object,
 * agent accounts in their own, and the free model in the Worker's Workers
 * AI binding; in Node the core keeps both itself, in memory, with the
 * conversations also in the vault, and there is no free model.
 */
import { onWorkers } from "@poppy-lab/pap-client";
import { configureAgent } from "@poppy-lab/pap-agent/agent";
import {
  configureAgentRuntime,
  withAgentRuntime,
} from "@poppy-lab/pap-agent/deployment";
import { AGENT_NAME } from "./agent-name";
import { accountStorage, visitorStorage, workersAi } from "./visitor-storage";

configureAgent({ name: AGENT_NAME });
configureAgentRuntime(() => ({
  agentName: AGENT_NAME,
  ...(onWorkers()
    ? {
        storage: visitorStorage(),
        accountStorage: accountStorage(),
        freeModel: { binding: workersAi() },
      }
    : {}),
}));

export { withAgentRuntime };
