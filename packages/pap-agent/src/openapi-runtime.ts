import { createHash } from "node:crypto";
import {
  openApiTools,
  ProtocolError,
  type ApiTool,
} from "@poppy-lab/pap-client";
import {
  companyProfile,
  ESPI_EXTENSION,
  FDX_EXTENSION,
} from "@poppy-lab/pap-core";
import { isDeepStrictEqual } from "node:util";
import { proposalsAllowed } from "./deployment";
import { needOfError, needResult, noteNeed } from "./account-needs";
import { notSent } from "./extension-request";
import {
  accountWordsWithheld,
  ClosedRevisionReplay,
  recordOperation,
  UnchangedProposal,
} from "./operation-store";
import { outcomeAllowed } from "./operation-disclosure";
import {
  approvalRequired,
  inactiveReplay,
  outcomeUnknown,
  succeededReplay,
  unchangedResult,
} from "./operation-model-result";
import { refusedLine } from "./protocol-log";
import { pushTraceEvent } from "./protocol-event";
import { termLabelRoutes, termLabelsAt } from "./term-labels";
import type { Connection, Operation } from "./run-types";
import { knownRevision } from "./operation-evidence";
import { outgoingProtocolRequest, papRequest } from "./transport";
import { UserFacingError } from "./user-error";

export type ProposalGate = {
  authorizedPayload?: string;
  authorizedUrl?: string;
  replacement?: {
    url: string;
    proposal: string;
    revision: string;
    /** Return the pinned old card only when publication has been revoked. */
    reconcile: () => Operation | undefined;
  };
  operation: string;
  contract: string;
  beforeSend: () => void;
};
export function apiContract(url: string, spec: unknown) {
  return createHash("sha256")
    .update(JSON.stringify([url, spec]))
    .digest("base64url");
}

/** Protocol and extension endpoints are never model tools (§3.3). */
export function blockedApiPaths(
  company: NonNullable<Connection["company"]>,
  profile = companyProfile(company),
) {
  const fdx = profile.extensions?.[FDX_EXTENSION];
  const espi = profile.extensions?.[ESPI_EXTENSION];
  return [
    "/oauth",
    "/agent",
    "/poppy",
    ...Object.values(company.document.extensions ?? {}).flatMap((entries) =>
      entries.flatMap((v) =>
        v &&
        typeof v === "object" &&
        "endpoint" in v &&
        typeof v.endpoint === "string"
          ? [new URL(v.endpoint).pathname]
          : [],
      ),
    ),
    ...(fdx
      ? [new URL(fdx.base_url).pathname, new URL(fdx.consent_endpoint).pathname]
      : []),
    ...(espi ? [new URL(espi.resource_endpoint).pathname] : []),
  ];
}

/** Turn-local, non-executable descriptions. No credentials or API responses. */
export type InspectedProposals = {
  url: string;
  contract: string;
  json: string;
  options: readonly {
    operation: string;
    schema: ApiTool["schema"];
    description: string;
  }[];
};
export type ReadContracts = Map<string, string> & {
  proposals?: InspectedProposals;
};

function isPublicGetOperation(
  spec: Record<string, unknown>,
  op: unknown,
): boolean {
  if (!op || typeof op !== "object" || Array.isArray(op)) return false;
  const record = op as Record<string, unknown>;
  const scopes = record["x-poppy-scopes"];
  if (scopes !== undefined && scopes !== null) {
    if (!Array.isArray(scopes) || scopes.length > 0) return false;
  }
  const singleScope = record["x-poppy-scope"];
  if (singleScope !== undefined && singleScope !== null) {
    if (typeof singleScope !== "string" || singleScope.trim().length > 0)
      return false;
  }
  const opSecurity = record.security;
  if (opSecurity !== undefined && opSecurity !== null) {
    if (!Array.isArray(opSecurity) || opSecurity.length > 0) return false;
  } else if (spec.security !== undefined && spec.security !== null) {
    const explicitPublic = Array.isArray(scopes) && scopes.length === 0;
    if (
      !explicitPublic &&
      (!Array.isArray(spec.security) || spec.security.length > 0)
    )
      return false;
  }
  return true;
}

function publicOnlySpec(spec: unknown): unknown {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) return spec;
  const record = spec as Record<string, unknown>;
  const paths = record.paths;
  if (!paths || typeof paths !== "object" || Array.isArray(paths)) return spec;
  const filtered: Record<string, unknown> = {};
  for (const [path, item] of Object.entries(paths as Record<string, unknown>)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const entry = item as Record<string, unknown>;
    if (!isPublicGetOperation(record, entry.get)) continue;
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) {
      if (
        ["post", "put", "patch", "delete", "options", "head", "trace"].includes(
          key,
        )
      )
        continue;
      kept[key] = value;
    }
    filtered[path] = kept;
  }
  return { ...record, paths: filtered };
}

export async function openApiConnect(
  connection: Connection,
  url: string,
  trace: string[],
  sandbox: boolean,
  /** The description, when `connect` has read it already. */
  described?: unknown,
  readContracts?: ReadContracts,
  gate?: ProposalGate,
  readSignal?: AbortSignal,
  options?: { publicOnly?: boolean },
): Promise<Record<string, ApiTool>> {
  const publicOnly = options?.publicOnly === true;
  if (publicOnly && gate) throw Error("Not a public read");
  const company = connection.company!;
  const profile = companyProfile(company);
  const api = { url };
  const spec = described ?? (await outgoingProtocolRequest(api.url));
  const toolSpec = publicOnly ? publicOnlySpec(spec) : spec;
  // §4.5: the service is the URL in the description's servers.
  const servers = (spec as { servers?: unknown })?.servers;
  const server = Array.isArray(servers)
    ? (servers[0] as { url?: unknown } | undefined)?.url
    : undefined;
  // What the Company calls its operations' terms, endpoint by endpoint.
  let labelRoutes: ReturnType<typeof termLabelRoutes> = [];
  try {
    labelRoutes = termLabelRoutes(
      spec,
      typeof server === "string" ? new URL(server, api.url).pathname : "",
    );
  } catch {
    labelRoutes = [];
  }
  const tools = openApiTools(toolSpec, api.url, {
    // Proposals need an allowlisted account Company listing Operations v3.
    allowProposals:
      !publicOnly &&
      (sandbox ||
        (!!profile.issuer &&
          new URL(api.url).origin === profile.issuer &&
          proposalsAllowed(profile.issuer))) &&
      profile.operations,
    blockedPaths: blockedApiPaths(company, profile),
    trace: (message) => trace.push(message),
    deferRequestTrace: true,
    request: async (target, method, body, scopes, prepared) => {
      if (publicOnly && (method !== "GET" || scopes.length > 0))
        throw Error("Not a public read");
      // Stopped here, before the Company is asked: `sent: false` tells the
      // model and the demo that this is no answer of the Company's.
      // A read only reads: once allowed, the agent goes on with it.
      if (
        gate &&
        (method !== "POST" ||
          (gate.authorizedUrl !== undefined && gate.authorizedUrl !== target) ||
          (gate.authorizedPayload !== undefined &&
            (new URL(target).search !== "" ||
              !isDeepStrictEqual(body, JSON.parse(gate.authorizedPayload)))) ||
          (gate.replacement && gate.replacement.url !== target) ||
          !scopes.some((scope) => {
            const changes = profile.scopeHints[scope]?.changes;
            return (
              profile.scopes.includes(scope) &&
              (changes === "reversible" || changes === "irreversible")
            );
          }) ||
          new URL(target).origin !== new URL(connection.url).origin)
      )
        throw Error("Not a scoped proposal");
      const path = prepared?.path ?? new URL(target).pathname;
      const read = method === "GET" ? { read: true as const } : {};
      if (scopes.length && !connection.accountToken) {
        notSent(trace, "signin", method, path);
        noteNeed(connection, { kind: "signin", ...read });
        return needResult({ kind: "signin" }, false);
      }
      const granted = (connection.scopes ?? "").split(" ");
      const missing = scopes.filter((s) => !granted.includes(s));
      if (missing.length) {
        notSent(trace, "permission", method, path);
        const need = { kind: "scopes" as const, scopes: missing };
        noteNeed(connection, { ...need, ...read });
        return needResult(need, false, missing);
      }
      let attempted = false;
      try {
        // An error body of the Company's own is kept on the error, so the
        // chat can show a number from it (never its words).
        const response = await papRequest(connection, target, method, body, {
          ...(method === "GET" && readSignal ? { readSignal } : {}),
          errorBody: true,
          beforeSend: () => {
            gate?.beforeSend();
            if (attempted) return;
            attempted = true;
            pushTraceEvent(
              trace,
              prepared?.text ?? `${method} ${path} · Poppy Session`,
              {
                kind: "request",
                method,
                url: path,
              },
            );
          },
        });
        if (gate)
          throw new UserFacingError(
            "The Company did not return reviewable terms. Check its records before making another request.",
          );
        return response;
      } catch (error) {
        // Operations v3 §4: refused, nothing performed, operation attached.
        if (
          method !== "POST" ||
          !(error instanceof ProtocolError) ||
          error.status !== 403 ||
          error.code !== "approval_required"
        ) {
          // Any other error answer is logged before it ends the turn: the
          // chat points at the Inspector, which lists it.
          if (attempted && error instanceof ProtocolError) {
            const code = error.code ?? error.companyCode;
            pushTraceEvent(
              trace,
              refusedLine(method, path, error.status, code),
              {
                kind: "http-error",
                method,
                url: path,
                status: error.status,
                ...(code ? { code } : {}),
              },
            );
          }
          // A refusal the User can fix at the Company (a permission the
          // grant lacks, as the Company names it): asked about after the
          // answer, as any need is. A lost sign-in still ends the turn.
          const need = needOfError(connection, error);
          if (need?.kind === "scopes") {
            noteNeed(connection, need);
            return needResult(need, true, need.scopes);
          }
          if (
            publicOnly &&
            error instanceof ProtocolError &&
            error.status === 401 &&
            need
          ) {
            noteNeed(connection, { ...need, ...read });
            return needResult(need, true);
          }
          throw error;
        }
        if (gate?.replacement) {
          if (!attempted) throw Error("Unsent replacement", { cause: error });
          const raw = error.operation as
            { operation_id?: unknown; revision?: unknown } | undefined;
          if (
            raw?.operation_id !== gate.replacement.proposal ||
            typeof raw.revision !== "string" ||
            raw.revision === gate.replacement.revision ||
            knownRevision(connection, gate.replacement.proposal, raw.revision)
          )
            throw new UserFacingError(
              "The Company did not return a new revision of this proposal.",
            );
        }
        const supersedeOnly = gate?.replacement?.reconcile();
        let op;
        try {
          op = recordOperation(
            connection,
            error.operation,
            { url: target, body },
            {
              labels: termLabelsAt(labelRoutes, target, method),
              ...(gate ? { tapOnly: true as const } : {}),
              ...(supersedeOnly ? { supersedeOnly } : {}),
            },
          );
        } catch (refused) {
          if (refused instanceof ClosedRevisionReplay) {
            if (supersedeOnly)
              throw new UserFacingError(
                "The earlier proposal is no longer available. Request updated terms before deciding.",
              );
            trace.push("Operation not reopened · nothing new proposed");
            return inactiveReplay();
          }
          // Terms whose before is their after: no card, and the model is
          // told why, so it doesn't ask for the same again.
          if (!(refused instanceof UnchangedProposal)) throw refused;
          trace.push("Proposal changes nothing · not shown");
          return unchangedResult();
        }
        // §7: an approval for it is out, so no new proposal was recorded.
        if (op.state === "uncertain") {
          trace.push(
            "Approval recorded · outcome not known yet · nothing new proposed",
          );
          return outcomeUnknown(op, outcomeAllowed(connection, op));
        }
        if (op.state === "succeeded") {
          trace.push("Operation already completed · nothing new proposed");
          return succeededReplay(op);
        }
        if (op.state !== "proposed") {
          trace.push("Operation not reopened · nothing new proposed");
          return inactiveReplay();
        }
        pushTraceEvent(trace, "Approval required · nothing performed", {
          kind: "approval-required",
        });
        return approvalRequired(
          op,
          !op.direct &&
            !accountWordsWithheld(op) &&
            op.account === connection.companyAccount,
        );
      }
    },
  });
  if (!Object.keys(tools).length) {
    if (publicOnly) return {};
    throw new UserFacingError("No supported OpenAPI operations were found.");
  }
  connection.apiBase = (
    typeof server === "string"
      ? new URL(server, api.url)
      : new URL(new URL(api.url).origin)
  ).href.replace(/\/$/, "");
  pushTraceEvent(
    trace,
    `Loaded ${Object.keys(tools).length} API tools; confirmation is never a model tool`,
    {
      kind: "tools-loaded",
      count: Object.keys(tools).length,
      readOnly: false,
    },
  );
  if (readContracts || gate) {
    // A matching name and schema can still target a different service,
    // route or scope. Reject even unrelated changes to the document.
    const contract = apiContract(url, spec);
    if (gate) {
      const tool =
        Object.hasOwn(tools, gate.operation) && tools[gate.operation];
      if (
        sandbox ||
        contract !== gate.contract ||
        !tool ||
        tool.readOnly !== undefined
      )
        throw Error("Unavailable proposal definition");
      return { [gate.operation]: tool };
    }
    if (readContracts) {
      const options = [];
      for (const [operation, tool] of Object.entries(tools)) {
        if (tool.readOnly === true) readContracts.set(operation, contract);
        else if (!sandbox && !publicOnly && tool.readOnly === undefined)
          options.push({
            operation,
            schema: tool.schema,
            description: tool.description,
          });
      }
      // Keep the complete menu or none; never retain a live tool or a callback.
      if (
        !publicOnly &&
        options.length &&
        options.length <= 24 &&
        Buffer.byteLength(JSON.stringify(options)) <= 24000
      ) {
        const json = JSON.stringify(spec);
        if (Buffer.byteLength(json) <= 256000)
          readContracts.proposals = {
            url,
            contract,
            json,
            options: structuredClone(options),
          };
      }
    }
  }
  return tools;
}
