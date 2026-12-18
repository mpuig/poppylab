// Public entry point only. Internal clients import the transport directly.
export * from "./transport.ts";
export {
  ProtocolError,
  approvalHeader,
  approvalFrom,
  parseApprovalHeader,
  namedScopes,
  type Approval,
  configureRetryStore,
  type RetryState,
} from "./protocol-error.ts";
export { stateDirectory, vault } from "./vault.ts";
export { LOCAL_AGENT_ORIGIN } from "@poppy-lab/pap-core";
export { addressKey } from "./address-key.ts";
export { onWorkers } from "./on-workers.ts";
export * from "./headers.ts";
export * from "./operator-signature.ts";
export { openApiTools, InvalidToolArguments, type ApiTool } from "./openapi.ts";
export {
  fdxTools,
  fdxStatementPdf,
  validFdxId,
  FDX_SCOPES,
  FDX_LIMITS,
  type FdxRequest,
  type FdxRequestOptions,
  type FdxResponse,
  type FdxDocument,
  type FdxOutcome,
} from "./fdx.ts";
export {
  espiTools,
  decodeDstRule,
  ESPI_SCOPES,
  ESPI_LIMITS,
  type EspiRequest,
  type EspiRequestOptions,
  type EspiResponse,
  type EspiDocument,
  type EspiOutcome,
} from "./espi.ts";
export {
  parseXml,
  xmlChild,
  xmlChildren,
  XmlError,
  XML_LIMITS,
  type XmlElement,
  type XmlLimits,
} from "./xml.ts";
export { sseParser, type SseEvent } from "./sse.ts";
export { mcpTools, mcpResourcePolicy } from "./mcp.ts";
export {
  discoverUcpProfileUrl,
  discoverUcpService,
  ucpTools,
  UCP_EXTENSION,
  type UcpFailure,
  type UcpServiceDiscovery,
} from "./ucp.ts";
export * from "./session.ts";
export * from "./session-header.ts";
export * from "./device-sign-in.ts";
export { decodeProtectedHeader, type JWK } from "jose";
