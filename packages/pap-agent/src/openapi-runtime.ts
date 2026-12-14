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
import { termLabelRoutes, termLabelsAt } from "./term-labels";
import type { Connection } from "./run-types";
import { outgoingProtocolRequest, papRequest } from "./transport";
import { UserFacingError } from "./user-error";

export async function openApiConnect(
  connection: Connection,
  url: string,
  trace: string[],
  sandbox: boolean,
  /** The description, when `connect` has read it already. */
  described?: unknown,
): Promise<Record<string, ApiTool>> {
  const company = connection.company!;
  const profile = companyProfile(company);
  const api = { url };
  const spec = described ?? (await outgoingProtocolRequest(api.url));
  const fdx = profile.extensions?.[FDX_EXTENSION];
  const espi = profile.extensions?.[ESPI_EXTENSION];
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
  const tools = openApiTools(spec, api.url, {
    // Proposals need an allowlisted account Company listing Operations v3.
    allowProposals:
      (sandbox ||
        (!!profile.issuer &&
          new URL(api.url).origin === profile.issuer &&
          proposalsAllowed(profile.issuer))) &&
      profile.operations,
    // Protocol and extension endpoints are never model tools (§3.3).
    blockedPaths: [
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
      // The FDX-shaped routes, should the Company's own API list them.
      ...(fdx
        ? [
            new URL(fdx.base_url).pathname,
            new URL(fdx.consent_endpoint).pathname,
          ]
        : []),
      // And the ESPI-shaped ones.
      ...(espi ? [new URL(espi.resource_endpoint).pathname] : []),
    ],
    trace: (message) => trace.push(message),
    request: async (target, method, body, scopes) => {
      // Stopped here, before the Company is asked: `sent: false` tells the
      // model and the demo that this is no answer of the Company's.
      // A read only reads: once allowed, the agent goes on with it.
      const read = method === "GET" ? { read: true as const } : {};
      if (scopes.length && !connection.accountToken) {
        notSent(trace, "sign-in needed");
        noteNeed(connection, { kind: "signin", ...read });
        return needResult({ kind: "signin" }, false);
      }
      const granted = (connection.scopes ?? "").split(" ");
      const missing = scopes.filter((s) => !granted.includes(s));
      if (missing.length) {
        notSent(trace, "permission not granted");
        const need = { kind: "scopes" as const, scopes: missing };
        noteNeed(connection, { ...need, ...read });
        return needResult(need, false, missing);
      }
      try {
        // An error body of the Company's own is kept on the error, so the
        // chat can show a number from it (never its words).
        return await papRequest(connection, target, method, body, {
          errorBody: true,
        });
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
          if (error instanceof ProtocolError)
            trace.push(
              refusedLine(
                method,
                new URL(target).pathname,
                error.status,
                error.code ?? error.companyCode,
              ),
            );
          // A refusal the User can fix at the Company (a permission the
          // grant lacks, as the Company names it): asked about after the
          // answer, as any need is. A lost sign-in still ends the turn.
          const need = needOfError(connection, error);
          if (need?.kind === "scopes") {
            noteNeed(connection, need);
            return needResult(need, true, need.scopes);
          }
          throw error;
        }
        let op;
        try {
          op = recordOperation(
            connection,
            error.operation,
            { url: target, body },
            { labels: termLabelsAt(labelRoutes, target, method) },
          );
        } catch (refused) {
          if (refused instanceof ClosedRevisionReplay) {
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
            "Approval already sent · outcome not known yet · nothing new proposed",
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
        trace.push("Approval required · nothing performed");
        return approvalRequired(
          op,
          !op.direct &&
            !accountWordsWithheld(op) &&
            op.account === connection.companyAccount,
        );
      }
    },
  });
  if (!Object.keys(tools).length)
    throw new UserFacingError("No supported OpenAPI operations were found.");
  connection.apiBase = (
    typeof server === "string"
      ? new URL(server, api.url)
      : new URL(new URL(api.url).origin)
  ).href.replace(/\/$/, "");
  trace.push(
    `Loaded ${Object.keys(tools).length} API tools; confirmation is never a model tool`,
  );
  return tools;
}
