/**
 * The agent core's server side, in one module: every route handler that runs
 * the agent imports what it needs from here. Turbopack bundles each route on
 * its own and splits a route's code into chunks by the modules that route
 * reaches, so routes that each imported a different part of the agent core
 * got their own chunks of the same modules, and the Worker carried up to
 * five copies of some. Routes that all reach this one module reach the same
 * modules, share the same chunks, and the Worker carries each module once.
 */
export { withAgentRuntime } from "./agent";
export { withAgentIdentity } from "./agent-identity";

export { account, accountView } from "@poppy-lab/pap-agent/account";
export { agentName } from "@poppy-lab/pap-agent/agent";
export { v1 } from "@poppy-lab/pap-agent/api-http";
export { chat } from "@poppy-lab/pap-agent/chat";
export {
  conversationAction,
  conversationList,
} from "@poppy-lab/pap-agent/conversation-list";
export { publicMode } from "@poppy-lab/pap-agent/deployment";
export { discover } from "@poppy-lab/pap-agent/discover";
export { freeModelStatus } from "@poppy-lab/pap-agent/free-model";
export {
  configuredAgentOrigin,
  identity,
  operatorKey,
} from "@poppy-lab/pap-agent/runtime";
export { signInCallback } from "@poppy-lab/pap-agent/sign-in-callback";
export { operatorDirectoryResponse } from "@poppy-lab/pap-client";
export { LOCAL_AGENT_ORIGIN } from "@poppy-lab/pap-core";
