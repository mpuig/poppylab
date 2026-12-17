/**
 * The OpenAPI 3.1 description of `/api/v1` (`api-http.ts`), for a client
 * app built on the agent's API. Request bodies and path parameters are
 * derived from the Zod contracts in `api-contract/` using `z.toJSONSchema`;
 * response shapes sit beside the types they describe (`api.ts`,
 * `api-events.ts`). The committed `openapi.json` is served directly by
 * `api-http.ts`, and the tests hold every route and real answer to it.
 */
import { z, type ZodType } from "zod";
import { OPERATION_STATES } from "./run-types";
import { MAX_LABEL_LENGTH, MAX_LABELS } from "./term-labels";
import {
  accountOperations,
  answerInputSchema,
  authenticationCredentialSchema,
  conversationOperations,
  modelChoiceSchema,
  opaqueIdSchema,
  proposalRefInputSchema,
  registrationCredentialSchema,
  STEP_UP_HEADER,
} from "./api-contract/index.ts";

type Schema = Record<string, unknown>;
const dispatchStateOnError = {
  type: "string",
  enum: ["not_dispatched"],
  description:
    "This request stopped before approval transport. Reload the exact proposal before allowing a new manual decision. This does not rule out an earlier attempt or a saved checkpoint. Absence is not proof of dispatch or non-dispatch.",
};

const operationStateOnError = {
  type: "string",
  enum: OPERATION_STATES,
  description:
    "Optional status of an approval already dispatched. After a save failure, this is the observed outcome, not a guarantee it was saved. Reload to check; an uncertain approval must be retried as the same approval or settled, not replaced.",
};
type DescriptionOverlay = {
  description?: string;
  properties?: Record<string, string | DescriptionOverlay>;
  oneOfByKey?: Record<string, string | DescriptionOverlay>;
  /** In `oneOfByKey`: the branch's other members, beside the one it is named by. */
  beside?: Record<string, string>;
};

const COMPONENT_REFS = new Map<unknown, string>([
  [modelChoiceSchema, "ModelChoice"],
  [answerInputSchema, "Answer"],
  [proposalRefInputSchema, "ProposalRef"],
  [registrationCredentialSchema, "RegistrationCredential"],
  [authenticationCredentialSchema, "AuthenticationCredential"],
]);

const isRecord = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNullSchema = (value: unknown): boolean =>
  isRecord(value) && value.type === "null" && Object.keys(value).length === 1;

/**
 * Normalizes a Zod 4 JSON Schema into the OpenAPI 3.1 subset used across this
 * document and its reference renderer (`type: [T, "null"]`, `enum` instead of
 * single-value `const`, explicit `required` arrays on objects).
 */
function normalizeSchema(raw: Schema, unionAsOneOf = false): Schema {
  const node: Schema = { ...raw };
  delete node.$schema;

  if (Array.isArray(node.anyOf)) {
    const branches = node.anyOf;
    if (branches.length === 2 && branches.some(isNullSchema)) {
      const other = branches.find((branch) => !isNullSchema(branch));
      if (isRecord(other) && typeof other.type === "string") {
        const normalized = normalizeSchema(other);
        delete node.anyOf;
        return {
          ...normalized,
          ...node,
          type: [other.type, "null"],
          ...(Array.isArray(normalized.enum)
            ? { enum: [...normalized.enum, null] }
            : {}),
        };
      }
    }
    const normalized = branches.map((branch) =>
      isRecord(branch) ? normalizeSchema(branch) : branch,
    );
    if (unionAsOneOf) {
      delete node.anyOf;
      node.oneOf = normalized;
    } else {
      node.anyOf = normalized;
    }
  }

  if ("const" in node) {
    node.enum = [node.const];
    delete node.const;
  }

  if (
    node.type === "integer" &&
    node.minimum === Number.MIN_SAFE_INTEGER &&
    node.maximum === Number.MAX_SAFE_INTEGER
  ) {
    delete node.minimum;
    delete node.maximum;
  }

  if (node.type === "object") {
    if (
      isRecord(node.propertyNames) &&
      node.propertyNames.type === "string" &&
      Object.keys(node.propertyNames).length === 1 &&
      isRecord(node.additionalProperties) &&
      Object.keys(node.additionalProperties).length === 0
    ) {
      delete node.propertyNames;
      node.additionalProperties = true;
    }
    if (isRecord(node.properties)) {
      const properties: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(node.properties))
        properties[key] = isRecord(value) ? normalizeSchema(value) : value;
      node.properties = properties;
      if (node.required === undefined) node.required = [];
    }
  }

  if (isRecord(node.items)) node.items = normalizeSchema(node.items);
  if (Array.isArray(node.oneOf))
    node.oneOf = node.oneOf.map((branch) =>
      isRecord(branch) ? normalizeSchema(branch) : branch,
    );

  return node;
}

/** Overlays OpenAPI descriptions onto a Zod-derived schema, failing on drift. */
function applyDescriptions(
  schema: Schema,
  overlay: string | DescriptionOverlay,
): Schema {
  if (typeof overlay === "string") return { ...schema, description: overlay };
  const next: Schema = {
    ...schema,
    ...(overlay.description ? { description: overlay.description } : {}),
  };
  if (overlay.properties) {
    if (!isRecord(next.properties))
      throw new Error("Description overlay targets properties on non-object.");
    const properties: Record<string, Schema> = {
      ...(next.properties as Record<string, Schema>),
    };
    for (const [name, child] of Object.entries(overlay.properties)) {
      const existing = properties[name];
      if (!existing)
        throw new Error(`Description overlay names unknown property: ${name}`);
      properties[name] = applyDescriptions(existing, child);
    }
    next.properties = properties;
  }
  if (overlay.oneOfByKey) {
    if (!Array.isArray(next.oneOf))
      throw new Error("Description overlay targets oneOf on non-union.");
    const matched = new Set<string>();
    next.oneOf = next.oneOf.map((branch) => {
      if (!isRecord(branch) || !isRecord(branch.properties)) return branch;
      // A branch is named by its first member: `message` may come with
      // its `company`.
      const key = Object.keys(branch.properties)[0];
      if (key === undefined) return branch;
      const child = overlay.oneOfByKey![key];
      if (!child) return branch;
      matched.add(key);
      const beside = typeof child === "string" ? {} : (child.beside ?? {});
      return applyDescriptions(branch, {
        properties: { [key]: child, ...beside },
      });
    });
    for (const key of Object.keys(overlay.oneOfByKey))
      if (!matched.has(key))
        throw new Error(`Description overlay names unknown union key: ${key}`);
  }
  return next;
}

/** Converts a Zod contract schema to an OpenAPI 3.1 schema via `z.toJSONSchema`. */
function fromZod(
  schema: ZodType,
  overlay?: string | DescriptionOverlay,
  options: { unionAsOneOf?: boolean } = {},
): Schema {
  const raw = z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    override(ctx) {
      if ((ctx.zodSchema as unknown) === schema) return;
      const component = COMPONENT_REFS.get(ctx.zodSchema);
      if (!component) return;
      for (const key of Object.keys(ctx.jsonSchema)) delete ctx.jsonSchema[key];
      ctx.jsonSchema.$ref = `#/components/schemas/${component}`;
    },
  }) as Schema;
  const normalized = normalizeSchema(raw, options.unionAsOneOf ?? false);
  return overlay ? applyDescriptions(normalized, overlay) : normalized;
}

/** Derives OpenAPI path parameters from an operation's Zod path schema. */
function pathParameters(schema: ZodType, descriptions: Record<string, string>) {
  const objectSchema = fromZod(schema);
  const properties = objectSchema.properties as
    Record<string, Schema> | undefined;
  const required = new Set(
    (objectSchema.required as string[] | undefined) ?? [],
  );
  if (!properties) throw new Error("Path parameter schema must be an object.");
  for (const name of Object.keys(descriptions))
    if (!(name in properties))
      throw new Error(`Unknown path parameter description: ${name}`);
  return Object.entries(properties).map(([name, paramSchema]) => ({
    name,
    in: "path",
    required: required.has(name),
    schema: paramSchema,
    ...(descriptions[name] ? { description: descriptions[name] } : {}),
  }));
}

/**
 * Derives `PasskeyAnswer` from the registration and sign-in request contracts,
 * verifying their shared envelope stays identical across all three routes.
 */
function passkeyAnswerSchema(overlay: DescriptionOverlay): Schema {
  const registration = fromZod(accountOperations.createAccount.body);
  const authentication = fromZod(accountOperations.signIn.body);
  const addPasskey = fromZod(accountOperations.addPasskey.body);
  if (JSON.stringify(registration) !== JSON.stringify(addPasskey))
    throw new Error("addPasskey body diverged from createAccount body.");
  const withoutCredential = (schema: Schema) => {
    const props = { ...(schema.properties as Record<string, Schema>) };
    delete props.credential;
    return { ...schema, properties: props };
  };
  if (
    JSON.stringify(withoutCredential(registration)) !==
    JSON.stringify(withoutCredential(authentication))
  )
    throw new Error("signIn body diverged from createAccount body.");
  const regProps = registration.properties as Record<string, Schema>;
  const authProps = authentication.properties as Record<string, Schema>;
  return applyDescriptions(
    {
      ...registration,
      properties: {
        ...regProps,
        credential: {
          oneOf: [regProps.credential!, authProps.credential!],
        },
      },
    },
    overlay,
  );
}

const ref = (name: string, description?: string): Schema => ({
  $ref: `#/components/schemas/${name}`,
  ...(description ? { description } : {}),
});
const str = (description?: string): Schema => ({
  type: "string",
  ...(description ? { description } : {}),
});
const bool = (description?: string): Schema => ({
  type: "boolean",
  ...(description ? { description } : {}),
});
const int = (description?: string): Schema => ({
  type: "integer",
  ...(description ? { description } : {}),
});
const string: Schema = { type: "string" };
const opaqueIdString = (description?: string): Schema =>
  fromZod(opaqueIdSchema, description);
const array = (items: Schema, description?: string): Schema => ({
  type: "array",
  items,
  ...(description ? { description } : {}),
});
const object = (
  properties: Record<string, Schema>,
  required: string[] = Object.keys(properties),
  description?: string,
): Schema => ({
  type: "object",
  properties,
  required,
  ...(description ? { description } : {}),
});

function buildSchemas(): Record<string, Schema> {
  return {
    OfferedCompany: object(
      {
        url: str(
          "The Company's origin, such as `https://bank.example`: what `startConversation` and `connect` take.",
        ),
        name: str("The Company's name, as the user can say it to connect it."),
        area: str(
          "The kind of task it is for, in the language asked for (`banking`, `banco`). Absent when the catalog doesn't say it in that language.",
        ),
      },
      ["url", "name"],
      "A Company the deployment offers by name.",
    ),
    CompanyRef: object(
      {
        origin: str(
          "Company origin URL, such as `https://food-demo.poppylab.dev`.",
        ),
        name: str("Human-readable company name for display."),
      },
      ["origin", "name"],
      "Identifies a Company by its origin and display name.",
    ),
    ProposalRef: fromZod(proposalRefInputSchema, {
      description:
        "References a specific proposal at an exact revision. Approvals bind strictly to `revision`.",
      properties: {
        company: "Origin URL of the Company holding the proposal.",
        proposal: "Unique proposal ID issued by the Company.",
        revision: "Exact revision token shown to the user for approval.",
      },
    }),
    Answer: fromZod(
      answerInputSchema,
      {
        description:
          "Structured payload carried by a quick-reply `Choice`. Carries exactly one command, with only that command’s allowed fields; Companies are referenced by origin and values are never parsed as free text. `approve` and `decline` decide a proposal at its exact revision, and `wait` leaves it waiting; `signin` starts that Company's sign-in, and the turn's `TurnResult.signIn` says what to open, as `POST /api/v1/conversations/{id}/sign-ins` would; `signout` signs out of that Company; `resume` retries the request that waited for sign-in when its opaque `resumeId` matches the open wait; `invitation` accepts or declines a Direct Conversation.",
        oneOfByKey: {
          company: "Selects an already-connected Company by origin.",
          together:
            "Selects several connected Companies by origin (2 to 3, each once), the turn's own last: the answer to the agent asking whether to look at another Company too. The request that waited is asked of all of them.",
          connect: "Connects a new Company by origin URL.",
          remove: "Disconnects the listed Company origins.",
          keep: "Keeps the listed Company origins: the answer to the agent's question whether to remove them, or to remove one to make room for another.",
          swap: {
            description:
              "The answer to the agent asking to make room: at a conversation that holds as many Companies as it can (six), removes `remove` and connects `connect` in its place. Without `remove`, the agent asks which one to remove, or connects `connect` at once if there is room by then. `connect` is one of the lab's Companies, or the address the user typed that the agent asked about.",
            properties: {
              connect: "Origin URL of the Company to connect.",
              remove: "Origin URL of the connected Company to remove for it.",
            },
          },
          message: {
            description:
              "Sends one of demo mode's scripted examples, by its exact words, as the user's turn: the guided reply's choices and a demo answer's follow-ups carry it, and the example's own plan runs. Words that are no example are refused (400).",
            beside: {
              company:
                "Origin URL of the Company the example runs at: the one whose answer offered it. The words have to be that Company's example.",
            },
          },
          approve: "Approves the referenced proposal.",
          decline: "Declines the referenced proposal.",
          wait: "Leaves the referenced proposal waiting, at that revision: the answer to the agent asking whether to withdraw it. Nothing is decided or sent.",
          signin: {
            description:
              "Starts a sign-in at that Company: the turn's `TurnResult.signIn` carries what to open.",
            properties: {
              company: "Origin URL of the Company to sign in to.",
              access: "Permission level to request (`read` or `write`).",
              scopes:
                "The exact permissions the sign-in asks for besides `access`, as the Company names them: the ones the request that waits there needs. Present when the agent asks for some, so a client can say what is asked. Send the answer back as it came; the sign-in asks for what the agent keeps with the waiting request, whatever this list says.",
            },
          },
          signout: "Origin URL of the Company to sign out from.",
          resume: {
            description:
              "Origin URL of the Company whose pending request should resume after sign-in.",
            beside: {
              resumeId:
                "Opaque nonce for this wait. Send the complete answer unchanged, including this value. Only pre-existing waits and questions issued without a nonce accept its absence. A stale or mismatched answer does not consume the current wait.",
            },
          },
          invitation: {
            description:
              "Responds to a Company's invitation to speak directly with the user.",
            properties: {
              company: "Origin URL of the Company that sent the invitation.",
              accept:
                "`true` to open a Direct Conversation; `false` to decline.",
            },
          },
        },
      },
      { unionAsOneOf: true },
    ),
    Choice: object(
      {
        label: str("Short button label to display to the user."),
        answer: ref(
          "Answer",
          "Structured payload to submit to `POST /api/v1/conversations/{id}/answers` when chosen.",
        ),
      },
      ["label", "answer"],
      "A quick-reply button attached to an agent message. Render `label` and submit `answer` verbatim. With a model selected, the user may also answer the question in words with `sendMessage`, in any language: the conversation's model reads which choice of the question just asked they mean, and the agent's code acts only on a choice of that question; any other message drops the question. A message with a question mark never approves. A yes approves only the terms the agent's last message asked about. With no such question open, an approval or a decline in words decides nothing: the agent shows the terms and asks once. One of several proposals the question named is never decided on words at once: the agent asks about it alone first. When the reading gives no answer in time, or one the agent can't take, nothing is decided: a question about an approval, a sign-out or a removal is asked again with the same choices, and the message goes on once it is answered; any other question gives way to the message. With no model, typed words answer no question.",
    ),
    AgentStep: object(
      {
        text: str("Plain-language summary of what the agent did."),
        how: {
          type: "string",
          enum: ["API", "Company's agent", "sign-in", "setup"],
          description: "Channel or phase used for this step.",
        },
        access: {
          type: ["string", "null"],
          enum: ["view", "view and change", null],
          description:
            "Access level used for this step, or `null` for signed-out calls.",
        },
        state: {
          type: "string",
          enum: ["done", "failed", "waiting"],
          description: "Outcome of this step.",
        },
        company: str("Origin URL of the Company involved, when applicable."),
        args: str("Sanitized JSON summary of arguments sent to the Company."),
      },
      ["text", "how", "access", "state"],
      "One protocol action taken during a turn, shown in the activity trace.",
    ),
    AgentMessage: object(
      {
        id: str(
          "Only in a turn streamed with `Accept: text/event-stream`, on each of the agent's messages: the ID its `message.delta` events named. Match it to the sentences shown, and drop shown sentences whose ID no message carries.",
        ),
        from: {
          type: "string",
          enum: ["user", "agent", "company"],
          description:
            "Speaker role. `agent` without `company` is the agent's own system voice; `company` is untrusted Company content, always with words in `text` or `data`: what a Company did without any (it asked to talk with the user, or for a sign-in) is told in the agent's own message.",
        },
        text: str("Message body in plain text or light Markdown."),
        spoken: str(
          "Voice-ready version of `text` (one or two short sentences, no Markdown or IDs, spoken currency). Generated deterministically, never by a model. Only on the agent's messages: a Company's words are never rewritten.",
        ),
        company: ref("CompanyRef", "Company this message is from or about."),
        using: array(
          ref("CompanyRef"),
          "Companies consulted while producing this reply.",
        ),
        author: str("Company-provided author label, such as a support agent."),
        direct: bool("`true` when sent inside a Direct Conversation (§8.10)."),
        choices: array(ref("Choice"), "Quick-reply actions for the user."),
        goOn: ref(
          "Answer",
          "The agent goes on by itself with the request this message names (a read the user asked for before signing in): send this answer with `answerChoice` as soon as the message is shown, without waiting for the user. It is also one of `choices`.",
        ),
        links: array(string, "Safe HTTPS links surfaced by the turn."),
        steps: array(
          ref("AgentStep"),
          "Protocol steps executed during this turn.",
        ),
        data: str("Pretty-printed structured payload attached to a message."),
        proposals: array(
          ref("ProposalRef"),
          "Proposals that arrived with this message, at the revision they came with. A client that shows proposals as cards shows each one after this message, found in `ConversationState.proposals` by `company` and `proposal`, and keeps it there once it is decided.",
        ),
      },
      ["from", "text"],
      "A single message in the conversation transcript.",
    ),
    PendingItem: object(
      {
        conversation: str("ID of the conversation it waits in."),
        kind: {
          type: "string",
          enum: ["proposal", "signin", "question"],
          description:
            "`proposal`: a Company holds a change for the user's approval, or an approval was recorded and its outcome is unknown, for the user to check with the Company. `signin`: a Company sign-in to finish or to do again. `question`: the agent asked, and the user's next message or a quick reply answers.",
        },
        company: ref("CompanyRef", "Company it is at, when it is at one."),
        text: str(
          "What it is, in the agent's own words and the conversation's language (never a Company's summary), such as `Approve or decline the $88.00 change`.",
        ),
        expiresAt: str(
          "ISO 8601 timestamp after which it no longer waits, when it runs out on its own.",
        ),
        proposal: object(
          {
            id: str("Proposal (operation) ID."),
            revision: str("Exact revision a decision binds to."),
          },
          ["id", "revision"],
          "For a `proposal`: which one, to decide with `decideProposal`.",
        ),
      },
      ["conversation", "kind", "text"],
      "One thing that waits for the user. Decided, answered and expired items are not listed.",
    ),
    CompanyState: object(
      {
        origin: str("Company origin URL."),
        name: str("Company display name."),
        url: str("Company homepage URL."),
        signedIn: bool("`true` when the user has an active OAuth grant."),
        scopes: str("Space-separated OAuth scopes currently granted."),
        signingIn: bool("`true` while a sign-in flow is in progress."),
        consentVersion: int(
          "Monotonic counter incremented each time consent is granted or upgraded.",
        ),
        accessLost: bool(
          "`true` when the Company revoked or rejected the stored grant.",
        ),
        direct: object(
          {
            open: bool("`true` while a Direct Conversation is active."),
            invitation: {
              type: ["string", "null"],
              description:
                "Reason text for a pending Direct Conversation invitation, or `null`.",
            },
          },
          ["open", "invitation"],
          "Direct Conversation status for this Company.",
        ),
      },
      [
        "origin",
        "name",
        "url",
        "signedIn",
        "signingIn",
        "consentVersion",
        "accessLost",
        "direct",
      ],
      "Connection, authentication, and Direct Conversation state for one Company.",
    ),
    Proposal: object(
      {
        id: str("Operation ID issued by the Company."),
        company: ref("CompanyRef", "Company holding the pending change."),
        revision: str(
          "Exact revision token required when approving. Changes if terms shift.",
        ),
        summary: str("Company-authored plain-text summary of the change."),
        terms: {
          type: "object",
          description:
            "Authoritative structured terms computed by the Company (amounts, dates, balances).",
        },
        labels: {
          type: "object",
          maxProperties: MAX_LABELS,
          additionalProperties: {
            type: "string",
            minLength: 1,
            maxLength: MAX_LABEL_LENGTH,
          },
          description:
            "The Company's own names for fields of `terms`, by key, from the `title` of each field in its OpenAPI description of the operation (the `403 approval_required` answer's `operation.terms`), one short line each; a field of an object in `terms` is named by its own key, unless a field of `terms` itself has that key. Company content: show it as the label of that field, where the terms are shown as the Company's, and never in words of the agent's own. A field without one is labelled from its key. The playground's card labels the terms the same way.",
        },
        state: {
          type: "string",
          enum: OPERATION_STATES,
          description: "Current lifecycle state of the operation.",
        },
        expiresAt: str(
          "ISO 8601 timestamp after which the proposal cannot be approved.",
        ),
        changedAt: int(
          "When the recorded state last changed, as a Unix timestamp (ms). Not the time the Company executed the operation.",
        ),
        informational: {
          type: "boolean",
          enum: [true],
          description:
            "This record is for information only. Do not offer decisions, retries or settlement, or create a receipt from it.",
        },
        tapOnly: {
          type: "boolean",
          enum: [true],
          description:
            "Require a manual card decision. Do not offer voice or automatic approval.",
        },
        result: str("Outcome message or refusal reason once resolved."),
        approvedBy: object(
          {
            approver: {
              type: "string",
              enum: ["user", "agent"],
              description:
                "`user`: the user approved it. `agent`: the agent approved it on the user's standing instruction.",
            },
            rule: str(
              "For an agent approval: the standing instruction's words it was approved under.",
            ),
            reference: str(
              "The approval's ledger reference, as the Company was shown it.",
            ),
          },
          ["approver"],
          "Who approved it. Present once it was performed (`succeeded`), including when the user settled an unknown outcome as done; absent while an approval waits or its outcome is unknown.",
        ),
        declinedBy: object(
          {
            decider: {
              type: "string",
              enum: ["agent"],
              description:
                "`agent`: the agent declined it, after the user's own words in the chat no longer wanted these terms.",
            },
          },
          ["decider"],
          "Who declined it, when it wasn't the user. Present only on a `declined` proposal the agent declined; absent when the user declined it, with a choice, in words or with `decideProposal`.",
        ),
        userSaid: object(
          {
            outcome: {
              type: "string",
              enum: ["done", "not_done"],
              description:
                "`done`: the proposal is `succeeded`. `not_done`: it is `expired`, and that approval is never sent again.",
            },
            at: int("When the user said it, as a Unix timestamp (ms)."),
          },
          ["outcome", "at"],
          "The user's own word on an approval whose outcome was unknown, once they checked with the Company (an explicit `decideProposal` request with `decision: settle`). The Company didn't confirm it. Tells a settle from terms that ran out.",
        ),
        spoken: str(
          "Agent-generated spoken description derived from `terms` (never the Company's summary).",
        ),
      },
      ["id", "company", "revision", "terms", "state", "expiresAt", "spoken"],
      "A state-changing operation held by a Company for explicit user approval (Operations v3). Nothing executes until approved.",
    ),
    ConversationState: object(
      {
        id: str("Unique conversation identifier."),
        active: bool("`true` while open; `false` once ended and read-only."),
        keptUntil: int(
          "Unix timestamp (ms) when an ended conversation is purged from storage.",
        ),
        companies: array(
          ref("CompanyState"),
          "Currently connected Companies (up to 6).",
        ),
        removed: array(
          ref("CompanyRef"),
          "Companies previously disconnected from this conversation.",
        ),
        messages: array(
          ref("AgentMessage"),
          "Ordered conversation transcript.",
        ),
        proposals: array(
          ref("Proposal"),
          "All proposals raised in this conversation.",
        ),
        summary: object(
          {
            text: {
              ...str(
                "The summary, in the model's words: what the user is trying to do, their constraints and preferences in their own words, open threads, and facts they gave.",
              ),
              maxLength: 3000,
            },
            through: int(
              "How many of the user's requests it was written from. Fewer than came before when a summary failed and the turns had to go without one.",
            ),
            at: int("When it was last written, as a Unix timestamp (ms)."),
          },
          ["text", "through", "at"],
          "What the agent remembers of the conversation's earlier part, once the model no longer gets those messages word for word: a summary the conversation's own model wrote from the user's words and the agent's answers. Absent until there is one. It may be incomplete, and it never says whether a change was made: `proposals` do. Show it so the user can see what the agent remembers. Sending a message that says to forget what came before (\"forget everything before\", \"olvida lo anterior\") clears it, and so does a new conversation.",
        ),
      },
      ["id", "active", "companies", "removed", "messages", "proposals"],
      "Complete snapshot of a conversation, its connected Companies, transcript, and proposals.",
    ),
    TurnResult: object(
      {
        conversation: str("Conversation ID."),
        messages: array(
          ref("AgentMessage"),
          "Messages added during this turn (or the full list when `replaced` is `true`).",
        ),
        replaced: bool(
          "`true` when earlier messages were withdrawn (for example after losing access or disconnecting a Company).",
        ),
        state: ref("ConversationState", "Full updated conversation state."),
        signIn: object(
          {
            company: str("Company origin."),
            access: { type: "string", enum: ["read", "write"] },
            url: str(
              "For an API session, the one-time link `startSignIn` gives, to open at once in an `ASWebAuthenticationSession` or browser sheet; for a browser, the Company's own page.",
            ),
            expiresAt: int(
              "API sessions only: milliseconds since 1970; open the link before then.",
            ),
            endUrl: str(
              "API sessions only: where the browser ends, with `?result=done` or `?result=failed`.",
            ),
          },
          ["company", "access", "url"],
          "The user said yes to a sign-in, typed or with its `signin` choice: the same as `startSignIn` gives. `signin.completed` follows on the events.",
        ),
      },
      ["conversation", "messages", "replaced", "state"],
      "Result of a completed message or quick-reply turn.",
    ),
    MessageDelta: object(
      {
        type: {
          type: "string",
          enum: ["message.delta"],
          description: "Always `message.delta`; also the SSE event name.",
        },
        message: str(
          "ID of the agent message this sentence belongs to; the `turn` event's message with this `id` holds the whole text.",
        ),
        index: int("Position of the sentence within its message, from 0."),
        text: str(
          "The sentence as written, with the whitespace before it, so the texts of one message joined are its `text`, exactly: whitespace after a sentence comes at the start of the next one, and the last never ends in whitespace the message's `text` doesn't have. The answer's last sentence comes once the turn's result is known, and a sentence is never sent twice for a message the result goes on from. Ends at a stop, a line's end, or a clause or space before about 220 characters; never inside a word.",
        ),
        spoken: str(
          "The sentence to read aloud, made by the same fixed rules as a message's `spoken`. Empty when it holds nothing to say, such as a table row or a bare address.",
        ),
      },
      ["type", "message", "index", "text", "spoken"],
      "One sentence of one of the agent's messages, sent as soon as it is written. A voice client speaks `spoken` as each one arrives.",
    ),
    TurnEvent: {
      type: "object",
      description:
        "One Server-Sent Event of a turn streamed with `Accept: text/event-stream`; `type` matches the SSE `event:` field. `message.delta` events come first, one per sentence, then exactly one `turn` or `error`. Only the agent's words come as sentences: Company content comes whole in the result as its own message (§10.1). Demo-mode answers and the agent's own lines, which are ready at once, come as sentences too, all together just before `turn`.",
      oneOf: [
        ref("MessageDelta"),
        object(
          {
            type: {
              type: "string",
              enum: ["turn"],
              description:
                "Always `turn`; the last event of a turn that ended.",
            },
            result: ref(
              "TurnResult",
              "The same result as the JSON answer; each agent message carries the `id` its sentences named.",
            ),
          },
          ["type", "result"],
          "The turn ended: show `result` in place of the sentences shown.",
        ),
        object(
          {
            type: {
              type: "string",
              enum: ["error"],
              description:
                "Always `error`; the last event of a turn that failed after it began.",
            },
            status: int("The HTTP status the JSON answer would have had."),
            code: str("Machine-readable error code, when there is one."),
            error: str("User-facing explanation that can be shown as is."),
            dispatchState: dispatchStateOnError,
            operationState: operationStateOnError,
          },
          ["type", "status", "error"],
          "The turn failed after its first sentence: drop the sentences shown and show `error`.",
        ),
      ],
    },
    ModelChoice: fromZod(modelChoiceSchema, {
      description:
        "Selects which model handles a turn. Defaults to `demo` when omitted.",
      properties: {
        provider:
          "Model backend: `demo` (scripted examples only, no LLM: a message that has an example's exact words runs its plan, and any other text, whichever `company` is given, gets the agent's guided reply with the examples as `message` choices and is sent to no Company), `free` (deployment's Workers AI model), or bring-your-own-key (`openai-compatible`, `anthropic`).",
        apiKey:
          "Provider API key for `openai-compatible` or `anthropic`. Sent per request and never stored.",
        model: "Optional model identifier for bring-your-own-key providers.",
        turnstile:
          "Single-use Cloudflare Turnstile token required for `free` turns, made by the deployment's widget on its own host for the action `chat`. Missing, invalid, or over-quota turns fall back to `demo` with an explanatory note.",
      },
    }),
    Decision: object(
      {
        proposal: ref(
          "Proposal",
          "Updated proposal after applying the decision.",
        ),
        state: ref("ConversationState", "Full updated conversation state."),
        code: {
          type: "string",
          enum: ["agent_approval_declined"],
          description:
            "The Company declined the retried agent approval without performing it; the proposal is pending for a manual decision.",
        },
      },
      ["proposal", "state"],
      "Outcome of approving or declining a proposal.",
    ),
    StandingInstruction: object(
      {
        company: ref("CompanyRef", "The Company the instruction is for."),
        maxCents: int(
          "The most the agent approves per exchange without asking, in whole cents of `currency` (1 to 100000).",
        ),
        currency: str("Three-letter currency code, such as `USD`."),
        status: {
          type: "string",
          enum: ["on", "unconfirmed", "other_account", "signed_out"],
          description:
            "Whether it applies now. `on`: set for the Company account the user is signed in with there. `unconfirmed`: kept from a browser before the agent kept instructions, never confirmed for an account. `other_account`: set for an account the current sign-in isn't shown to be. `signed_out`: no sign-in there. Only `on` approves anything; confirm one that is off with `PUT` and the same limit.",
        },
      },
      ["company", "maxCents", "currency", "status"],
      "The user's standing instruction at one Company: the agent approves exchanges there up to the limit, with approver `agent`, only for the Company account it was set for, at most 5 an hour and at most 3 times the limit in total over that hour. These approvals are made for the conversation the playground's page has open; no `/api/v1` request makes one, so through this API alone a proposal waits for the user.",
    ),
    StandingInstructions: object(
      {
        instructions: array(
          ref("StandingInstruction"),
          "One for each of the conversation's Companies the user has an instruction for.",
        ),
      },
      ["instructions"],
      "The user's standing instructions at the conversation's Companies.",
    ),
    SignIn: object(
      {
        url: str(
          "URL to open for consent. For browsers: the Company's consent page. For apps: a single-use agent link to open in `ASWebAuthenticationSession` (or equivalent).",
        ),
        expiresAt: int(
          "Unix timestamp (ms) when an app sign-in link expires (3 minutes).",
        ),
        endUrl: str(
          "Fixed callback completion URL an app watches for (`?result=done` or `?result=failed`).",
        ),
      },
      ["url"],
      "Details for launching a Company OAuth sign-in flow. The agent never sees the user's password; final status arrives on the SSE event stream.",
    ),
    AgentEvent: {
      type: "object",
      description:
        "One Server-Sent Event payload. `type` matches the SSE `event:` field; the initial event is always `state`. Applied in order to that `state`, the events give what `getConversation` returns: `message` appends, `messages.changed` replaces earlier messages in place (as `Array.prototype.splice`), `company.added` and `company.updated` carry the Company as it stands, `proposal.*` the proposal as it stands, and `messages.replaced` the whole state, sent only when a change has no event of its own.",
      properties: {
        type: {
          type: "string",
          enum: [
            "state",
            "message",
            "messages.changed",
            "messages.replaced",
            "signin.completed",
            "signin.failed",
            "access.lost",
            "signout",
            "proposal.created",
            "proposal.expired",
            "proposal.replaced",
            "proposal.updated",
            "company.added",
            "company.updated",
            "company.removed",
            "conversation.ended",
            "session.ended",
          ],
          description: "Event type and SSE event name.",
        },
        state: ref(
          "ConversationState",
          "Present on `state` and `messages.replaced`.",
        ),
        message: ref("AgentMessage", "Present on `message`."),
        start: int(
          "Present on `messages.changed`: the index of the first earlier message replaced.",
        ),
        deleteCount: int(
          "Present on `messages.changed`: how many messages from `start` are replaced.",
        ),
        messages: array(
          ref("AgentMessage"),
          "Present on `messages.changed`: the messages that take their place, possibly none.",
        ),
        company: {
          anyOf: [ref("CompanyRef"), ref("CompanyState")],
          description:
            "Present on `signin.*`, `access.lost`, `signout` and `company.removed` as the Company's `CompanyRef`; on `company.added` and `company.updated` as the Company as it stands now (`CompanyState`).",
        },
        proposal: ref("Proposal", "Present on `proposal.*`."),
        keptUntil: int(
          "Unix timestamp (ms) until an ended conversation is purged. Present on `conversation.ended`.",
        ),
        code: {
          type: "string",
          enum: ["invalid_token", "session_revoked"],
          description:
            "Present on `session.ended`: `invalid_token` means refresh the access token and reconnect; `session_revoked` means sign in again.",
        },
      },
      required: ["type"],
    },
    Error: object(
      {
        code: str(
          "Stable machine-readable error code for programmatic handling.",
        ),
        error: str("Plain-language error message safe to show to the user."),
        dispatchState: dispatchStateOnError,
        operationState: operationStateOnError,
      },
      ["error"],
      "Standard error envelope returned on 4xx and 5xx responses.",
    ),
    Passkey: object(
      {
        id: str("Unique passkey identifier within the account."),
        name: str(
          "Device description captured when the passkey was registered.",
        ),
        created: int("Unix timestamp (ms) when the passkey was added."),
        lastUsed: int(
          "Unix timestamp (ms) when the passkey was last used to sign in.",
        ),
        synced: bool(
          "`true` when the authenticator reports multi-device passkey backup.",
        ),
      },
      ["id", "name", "created", "synced"],
      "Metadata for a WebAuthn passkey registered on an account. Public keys are never returned.",
    ),
    Account: object(
      {
        id: str("Opaque account identifier."),
        label: str("Optional user-chosen label for the account."),
        created: int("Unix timestamp (ms) when the account was created."),
        passkeys: array(ref("Passkey"), "Passkeys registered on this account."),
        channels: array(
          object(
            {
              channel: str("Linked external channel name."),
              linked: int("Unix timestamp (ms) when the channel was linked."),
            },
            ["channel", "linked"],
          ),
          "External channels linked via one-time link codes.",
        ),
        session: str("Session ID authenticating the current request."),
        unclaimed: int(
          "Browser-only count of anonymous pre-sign-in conversations available to claim.",
        ),
      },
      ["id", "created", "passkeys", "channels", "session"],
      "An anonymous passkey-backed agent account. Holds no email or password.",
    ),
    SessionTokens: object(
      {
        session: str("Device session identifier."),
        accessToken: str(
          "Short-lived bearer token (~15 min). Send in `Authorization: Bearer <token>`.",
        ),
        accessTokenExpiresAt: int(
          "Unix timestamp (ms) when `accessToken` expires.",
        ),
        refreshToken: str(
          "Single-use rotating refresh token. Reusing a spent token revokes the entire session.",
        ),
        refreshTokenExpiresAt: int(
          "Unix timestamp (ms) when `refreshToken` expires.",
        ),
      },
      undefined,
      "Bearer and rotating refresh tokens issued to native client apps. Store in the OS keychain; never log or place in URLs.",
    ),
    SignedIn: object(
      {
        account: ref("Account", "The authenticated account."),
        tokens: ref(
          "SessionTokens",
          "Returned only to native apps (requests without an `Origin` header); browsers receive an `HttpOnly` cookie.",
        ),
      },
      ["account"],
      "Returned after creating an account or signing in with a passkey.",
    ),
    CreationOptions: object(
      {
        ceremony: opaqueIdString(
          "Opaque single-use ceremony ID to echo back within 5 minutes.",
        ),
        options: {
          type: "object",
          description:
            "WebAuthn `PublicKeyCredentialCreationOptionsJSON` for `navigator.credentials.create`.",
        },
      },
      undefined,
      "Challenge and WebAuthn creation options for registering a new passkey.",
    ),
    RequestOptions: object(
      {
        ceremony: opaqueIdString(
          "Opaque single-use ceremony ID to echo back within 5 minutes.",
        ),
        options: {
          type: "object",
          description:
            "Discoverable WebAuthn `PublicKeyCredentialRequestOptionsJSON` for `navigator.credentials.get`.",
        },
      },
      undefined,
      "Challenge and WebAuthn request options for usernameless passkey sign-in.",
    ),
    RegistrationCredential: fromZod(registrationCredentialSchema, {
      description:
        "WebAuthn registration response returned after creating a passkey.",
      properties: {
        id: "Credential ID in base64url.",
        rawId: "Credential raw ID in base64url.",
        authenticatorAttachment:
          "Authenticator attachment, when the platform reports it.",
        clientExtensionResults:
          "WebAuthn client extension results. Optional; omitted means an empty object.",
        response: {
          properties: {
            clientDataJSON: "Base64url client data JSON.",
            attestationObject: "Base64url attestation object.",
            transports: "Authenticator transports reported by the platform.",
            publicKey: "Base64url credential public key, when supplied.",
            publicKeyAlgorithm:
              "COSE algorithm identifier, when supplied by the platform.",
          },
        },
      },
    }),
    AuthenticationCredential: fromZod(authenticationCredentialSchema, {
      description:
        "WebAuthn authentication response returned after proving a passkey.",
      properties: {
        id: "Credential ID in base64url.",
        rawId: "Credential raw ID in base64url.",
        authenticatorAttachment:
          "Authenticator attachment, when the platform reports it.",
        clientExtensionResults:
          "WebAuthn client extension results. Optional; omitted means an empty object.",
        response: {
          properties: {
            clientDataJSON: "Base64url client data JSON.",
            authenticatorData: "Base64url authenticator data.",
            signature: "Base64url authenticator signature.",
            userHandle: "Discoverable credential user handle, when supplied.",
          },
        },
      },
    }),
    PasskeyAnswer: passkeyAnswerSchema({
      description: "Completes a passkey registration or sign-in ceremony.",
      properties: {
        ceremony:
          "Ceremony ID received from the corresponding `/options` call.",
        credential:
          "Authenticator response (`RegistrationResponseJSON` or `AuthenticationResponseJSON`).",
        device:
          'Optional device label shown in the sessions list (e.g. "iPhone" or "Chrome on macOS").',
      },
    }),
    Session: object(
      {
        id: str("Unique device session identifier."),
        kind: {
          type: "string",
          enum: ["browser", "app"],
          description: "`browser` (cookie-backed) or `app` (token-backed).",
        },
        device: str("Device description recorded at sign-in."),
        created: int("Unix timestamp (ms) when the session started."),
        lastUsed: int("Unix timestamp (ms) of the last authenticated request."),
        expires: int("Unix timestamp (ms) when the session expires."),
        current: bool("`true` for the session authenticating this request."),
      },
      undefined,
      "An active device session signed in to an account.",
    ),
    StepUpGrant: object(
      {
        stepUp: str(
          `Single-use grant for the operation, valid for 2 minutes, for this session only. Send it in the \`${STEP_UP_HEADER}\` header; never log it or place it in a URL.`,
        ),
        operation: {
          type: "string",
          enum: ["addPasskey", "removePasskey", "createLinkCode"],
          description: "The operation the grant is for.",
        },
        expiresAt: int("Unix timestamp (ms) when `stepUp` expires."),
      },
      undefined,
      "Proof that a passkey already on the account was used just now, for one operation of this session.",
    ),
    LinkCode: object(
      {
        code: str(
          "Formatted 8-character one-time code to enter in the channel.",
        ),
        expiresAt: int(
          "Unix timestamp (ms) when the code expires (5 minutes).",
        ),
      },
      undefined,
      "Single-use code linking an external messaging channel to an account.",
    ),
  };
}

/** The request's language hint, as `sendMessage` and `answerChoice` take it. */
const LANGUAGE_HINT =
  "The app's language or the device's locale, such as `es`, `ca-ES` or `fr_CA`. The agent's own lines use it only while the conversation has no language of its own yet, and it is kept apart from the language read from the user's words; once the user's message is read as English, Spanish, Catalan or French, they follow that. Only its first part counts. A value it can't use, another language or anything but a string is ignored, and never refuses the request. A hint, never read as the user's words.";

const json = (schema: Schema) => ({
  content: { "application/json": { schema } },
});
const retryHeader = {
  "Retry-After": {
    description: "Number of seconds to wait before retrying.",
    schema: string,
  },
};
const errors = {
  "400": {
    description: "Invalid request payload or precondition failed.",
    ...json(ref("Error")),
  },
  "403": {
    description: "Cross-origin browser request rejected.",
    ...json(ref("Error")),
  },
  "404": {
    description: "Conversation not found for this caller.",
    ...json(ref("Error")),
  },
  "409": {
    description:
      "Conversation is busy with another request, a consistent read could not be obtained (`conversation_read_conflict`; retry the read, not a mutation), or the Company cannot be added.",
    ...json(ref("Error")),
  },
  "410": {
    description: "Conversation has ended and is now read-only.",
    ...json(ref("Error")),
  },
};
/** The step-up grant an operation that changes how the account is reached needs. */
const stepUpParameter = {
  name: STEP_UP_HEADER,
  in: "header",
  required: true,
  description:
    "`StepUpGrant.stepUp` from `POST /api/v1/account/step-up`, for this operation, this session and (for a removal) this passkey.",
  schema: string,
};
const stepUpErrors = {
  "403": {
    description:
      "Cross-origin browser request rejected (`forbidden`), no step-up grant (`step_up_required`), or a grant that was used, expired, or is for another session, operation or passkey (`step_up_invalid`). Ask for a new step-up.",
    ...json(ref("Error")),
  },
};
const accountErrors = {
  "400": errors["400"],
  "401": {
    description:
      "Authentication required, or the access token has expired or been revoked.",
    ...json(ref("Error")),
  },
  "403": errors["403"],
  "429": {
    description: "Rate limit exceeded. Retry after the `Retry-After` delay.",
    headers: retryHeader,
    ...json(ref("Error")),
  },
};
const ok = (description: string, schema: Schema, status = "200") => ({
  [status]: { description, ...json(schema) },
});
const counted = object({ revoked: int("Number of sessions revoked.") }, [
  "revoked",
]);
const body = (schema: Schema) => ({ required: true, ...json(schema) });
/**
 * A turn's answers: the result, or with `Accept: text/event-stream` the
 * agent's sentences as they are written and then the result.
 */
const turnResponses = (done: string) => ({
  "200": {
    description: `${done} As JSON, the \`TurnResult\`. With \`Accept: text/event-stream\`, Server-Sent Events (\`TurnEvent\`): one \`message.delta\` per sentence of the agent's as it is written, then \`turn\` with the same result, or \`error\`. A request refused before anything was said is answered as without the header, with its status and an \`Error\`.`,
    content: {
      "application/json": { schema: ref("TurnResult") },
      "text/event-stream": { schema: ref("TurnEvent") },
    },
  },
  ...errors,
  "400": {
    description:
      "Invalid request payload or precondition failed (including `invalid_answer` when a `company`, `together`, `connect` or `swap` choice does not match the open question or allowed Companies).",
    ...json(ref("Error")),
  },
  "409": {
    description:
      "Another request holds the conversation (`busy`), a consistent read or save could not be obtained (`conversation_read_conflict`, `conversation_save_conflict`; reload before taking another action), or the Company proposed a change while all 20 proposals kept for it are approvals whose outcome is unknown (`proposals_full`: nothing was kept or done). Retry one of them, or once the user has checked with the Company settle it with their word (`decideProposal` with `settle`); for something new, start a new conversation.",
    ...json(ref("Error")),
  },
});

const tags = [
  {
    name: "Conversations",
    description:
      "Create and interact with conversations across up to six connected Companies. Each turn returns newly added messages alongside the updated `ConversationState`.",
  },
  {
    name: "Companies",
    description:
      "The Companies this deployment offers by name: the ones the user can connect by saying their name, and that a request can be routed to before they are connected. Any other Company is connected by its address.",
  },
  {
    name: "Company sign-ins",
    description:
      "Authenticate a user directly on a Company's own consent page without exposing credentials to the agent. Final outcomes arrive over the SSE event stream.",
  },
  {
    name: "Standing instructions",
    description:
      "The user's own rules for one Company: the agent approves exchanges there up to a limit without asking. Each is kept by the agent, never sent to the Company, and applies only to the Company account it was set for.",
  },
  {
    name: "Events",
    description:
      "Real-time Server-Sent Events stream delivering sign-in outcomes and the questions after them, proposal updates, cross-device activity, and a Company's Direct Conversation messages once a request has read them.",
  },
  {
    name: "Accounts",
    description:
      "Create passwordless, passkey-backed agent accounts and inspect or claim conversations across devices.",
  },
  {
    name: "Sessions",
    description:
      "Authenticate devices with discoverable WebAuthn passkeys and rotate short-lived bearer and refresh tokens.",
  },
  {
    name: "Passkeys",
    description:
      "Register additional WebAuthn passkeys on an account or remove compromised ones (ending every session they started). Both need a step-up: a fresh assertion from a passkey already on the account.",
  },
  {
    name: "Devices",
    description:
      "List active browser and app sessions (up to 25 per account) and revoke one or all devices.",
  },
  {
    name: "Channels",
    description:
      "Link external messaging channels to an account using short-lived, single-use codes.",
  },
  {
    name: "Schema",
    description: "Machine-readable OpenAPI 3.1 contract for `/api/v1`.",
  },
];

export function openApiDocument() {
  return {
    openapi: "3.1.0",
    info: {
      title: "Personal Agent API",
      version: "1.0.0",
      description:
        "HTTP API for building clients on top of the Personal Agent over Personal Agent Protocol (Poppy 1.0): multi-company conversations, quick replies, Operations v3 approval workflows, Company OAuth sign-in, real-time SSE events, and passkey-backed multi-device accounts. Browser clients authenticate via same-origin cookies; native apps send no `Origin` header and authenticate with `Authorization: Bearer <accessToken>`.",
    },
    servers: [{ url: "/" }],
    tags,
    paths: {
      "/api/v1/conversations": {
        post: {
          tags: ["Conversations"],
          operationId: "startConversation",
          summary: "Start a conversation",
          description:
            "Creates an empty conversation, or connects an initial Company signed out when `company` is provided.",
          requestBody: body(
            fromZod(conversationOperations.startConversation.body, {
              properties: {
                company:
                  "Optional Company origin URL to discover and connect immediately.",
              },
            }),
          ),
          responses: {
            "201": {
              description: "Conversation created.",
              ...json(ref("ConversationState")),
            },
            "422": {
              description:
                "Company discovery failed (`discovery_failed`). No conversation was started: nothing is left in the user's list, and no place among their five is taken.",
              ...json(ref("Error")),
            },
            ...errors,
            "409": {
              description:
                "The user has five conversations running or being started, and none of them can end yet (`too_many_conversations`): none is ended under its request, and no conversation was started. Try again in a moment. Or the Company cannot be added (`conversation_full`), and then too no conversation was started.",
              ...json(ref("Error")),
            },
          },
        },
      },
      "/api/v1/pending": {
        get: {
          tags: ["Conversations"],
          operationId: "listPending",
          summary: "List what waits for the user",
          description:
            "Lists everything that waits for the user across their running conversations, newest conversation first: proposals to approve or decline, approvals whose outcome is unknown to check, sign-ins to finish or do again, and questions the agent asked. For an inbox: open the item's `conversation` to act on it there. Ended conversations, and decided, answered or expired items, are left out.",
          responses: {
            "200": {
              description: "What waits, possibly nothing.",
              ...json(
                object({
                  items: array(ref("PendingItem"), "What waits, in order."),
                }),
              ),
            },
            "409": errors["409"],
            "403": {
              description: "The agent is disabled on this deployment.",
              ...json(ref("Error")),
            },
          },
        },
      },
      "/api/v1/companies": {
        get: {
          tags: ["Companies"],
          operationId: "listCompanies",
          summary: "List the Companies offered",
          description:
            "Lists the Companies the deployment's catalog offers, in its order: each one's origin, its name, and the kind of task it is for in `language`, when the catalog says it in that language. A deployment that offers none answers an empty list, and the user connects a Company by its address (\"connect to https://…\"). Needs no sign-in: it is the deployment's configuration, the same for every user.",
          parameters: [
            {
              name: "language",
              in: "query",
              required: false,
              description:
                "The language of each `area`: `en` (the default), `es`, `ca` or `fr`, as the conversation's.",
              schema: { type: "string", enum: ["en", "es", "ca", "fr"] },
            },
          ],
          responses: {
            "200": {
              description: "The Companies offered, possibly none.",
              ...json(
                object({
                  companies: array(
                    ref("OfferedCompany"),
                    "The Companies offered, in the catalog's order.",
                  ),
                }),
              ),
            },
            "400": {
              description: "`language` is none of `en`, `es`, `ca` or `fr`.",
              ...json(ref("Error")),
            },
            "403": {
              description: "The agent is disabled on this deployment.",
              ...json(ref("Error")),
            },
          },
        },
      },
      "/api/v1/conversations/{id}": {
        get: {
          tags: ["Conversations"],
          operationId: "getConversation",
          summary: "Retrieve a conversation",
          description:
            "Returns the current `ConversationState`, including connected Companies, transcript messages, and all proposals.",
          parameters: pathParameters(
            conversationOperations.getConversation.parameters,
            { id: "Conversation ID." },
          ),
          responses: {
            "200": {
              description: "Current conversation state.",
              ...json(ref("ConversationState")),
            },
            "404": errors["404"],
            "409": errors["409"],
          },
        },
      },
      "/api/v1/conversations/{id}/messages": {
        post: {
          tags: ["Conversations"],
          operationId: "sendMessage",
          summary: "Send a message",
          description:
            "Submits a user message and runs one agent turn. If `company` is omitted in a multi-company conversation, the agent routes automatically or replies with disambiguation `choices`. In demo mode only a scripted example's exact words run, and any other text gets the guided reply. A turn asks at most three Companies. When the model chose one and the request's words fit only another, the agent asks first whether to look there too (a `together` choice).",
          parameters: pathParameters(
            conversationOperations.sendMessage.parameters,
            { id: "Conversation ID." },
          ),
          requestBody: body(
            fromZod(conversationOperations.sendMessage.body, {
              properties: {
                text: "User message text.",
                noDecisions:
                  "Optional; only `true` is accepted. Prevents this turn from approving or declining proposals through conversation, including model-assisted declines. It never grants authority or replaces a separate proposal decision.",
                company:
                  "Optional target Company origin URL to scope this turn.",
                model: "Model configuration for this turn. Defaults to `demo`.",
                language: LANGUAGE_HINT,
              },
            }),
          ),
          responses: turnResponses("Turn completed."),
        },
      },
      "/api/v1/conversations/{id}/answers": {
        post: {
          tags: ["Conversations"],
          operationId: "answerChoice",
          summary: "Submit a quick-reply answer",
          description:
            "Submits the structured `answer` payload from a previous message's `Choice` without free-text parsing.",
          parameters: pathParameters(
            conversationOperations.answerChoice.parameters,
            { id: "Conversation ID." },
          ),
          requestBody: body(
            fromZod(conversationOperations.answerChoice.body, {
              properties: {
                answer: "Exact `answer` object from a `Choice`.",
                model: "Model configuration if the choice triggers a turn.",
                language: LANGUAGE_HINT,
              },
            }),
          ),
          responses: turnResponses("Answer applied."),
        },
      },
      "/api/v1/conversations/{id}/proposals/{proposal}/decision": {
        post: {
          tags: ["Conversations"],
          operationId: "decideProposal",
          summary: "Decide a proposal, or an approval whose outcome is unknown",
          description:
            "Approves or declines a pending Operations v3 proposal. Approvals bind strictly to `revision` and execute at most once. A decline is kept by the agent; nothing is sent to the Company. If the Company answers the approval with other terms, nothing is performed: the answer is 409 `terms_changed`, and the proposal waits again at a new `revision` (or, when the Company gave the new terms another ID, this one becomes `superseded` and a new proposal waits).\n\nAn approval whose outcome is unknown (`state: uncertain`: the agent recorded the approval but cannot confirm the outcome or even guarantee delivery) may have been performed, so it is neither approved again nor declined (409 `outcome_unknown`). Two decisions answer it, as the playground's own do: `retry` resends that same approval, which the Company performs at most once; `settle`, with `outcome` (`done` or `not_done`), records what the user found when they checked with the Company, and sends nothing. Settlement requires an explicit decision for the current `revision`; a free-text message never settles an outcome. A settled proposal carries `userSaid`. Either is answered 409 `outcome_known` once the outcome is known, and a `retry` with no approval out 409 `nothing_to_retry`.\n\nA decision is never made twice: on a proposal already decided or answered (performed, declined, refused, superseded, settled) it is answered 409 `outcome_known` and nothing is sent, so a client that resends a decision whose answer was lost learns what happened. Only terms that ran out are answered 410 `proposal_expired`, the one case to ask for the change again.",
          parameters: pathParameters(
            conversationOperations.decideProposal.parameters,
            {
              id: "Conversation ID.",
              proposal: "Proposal (operation) ID.",
            },
          ),
          requestBody: body(
            fromZod(conversationOperations.decideProposal.body, {
              properties: {
                company: "Origin URL of the Company holding the proposal.",
                revision:
                  "Exact `revision` token from the proposal shown to the user.",
                decision:
                  "The user's decision: `approve` or `decline` a proposal that waits; for an approval whose outcome is unknown, `retry` it or `settle` it.",
                outcome:
                  "With `settle` only, and required there: `done` when the user found the change made at the Company, `not_done` when they found it wasn't.",
              },
            }),
          ),
          responses: {
            "200": {
              description:
                "Decision recorded. A retry performed is `succeeded`; `agent_approval_declined` leaves the proposal `proposed` for manual decision. A settle is `succeeded` (`done`) or `expired` (`not_done`), with `userSaid`.",
              ...json(ref("Decision")),
            },
            ...errors,
            "404": {
              description:
                "No such conversation for this caller (`conversation_not_found`), or no proposal with that ID at that Company in it (`proposal_not_found`).",
              ...json(ref("Error")),
            },
            "409": {
              description:
                "Another request holds the conversation; a storage save conflict occurred (`conversation_save_conflict`: reload and check the outcome before taking another action); the account-wide approval fence prevented a new decision (`approval_unsettled`): no new request was sent, check the original conversation and do not ask for a new approval; the revision isn't the proposal's current one, or the Company answered the approval with other terms (`terms_changed`): nothing was performed, so show the proposal as `getConversation` gives it now; a `retry` was refused by the Company on the same terms (`approval_not_accepted`: reread the conversation for an active `proposed` revision before reopening manual review); the proposal's approval was already recorded and its outcome is unknown (`outcome_unknown`): `retry` or `settle` it, and don't ask for the change again, since it may have been made; the proposal was already decided or answered, or a `retry` or `settle` found its outcome known (`outcome_known`): nothing was sent, and the proposal says how it ended; or a `retry` with no approval out (`nothing_to_retry`).",
              ...json(ref("Error")),
            },
            "410": {
              description:
                "The conversation has ended (`conversation_ended`), or the proposal's terms ran out before it was approved (`proposal_expired`): nothing was sent. Ask for the change again to get fresh terms.",
              ...json(ref("Error")),
            },
            "429": {
              ...accountErrors["429"],
              description:
                "With `account_rate_limited`, this request was refused before dispatch; wait for `Retry-After` before taking another action, without replaying automatically. Otherwise the Company may already have performed the approval: wait for `Retry-After` before retrying the same approval, or settle after verifying the outcome.",
            },
            "503": {
              description:
                "Conversation storage unavailable (`conversation_not_saved`). If present, `operationState` is the observed outcome of a dispatched approval; reload before any further decision.",
              ...json(ref("Error")),
            },
            "507": {
              description:
                "Conversation storage size limit exceeded (`conversation_too_large`). If present, `operationState` is the observed outcome of a dispatched approval; reload before any further decision.",
              ...json(ref("Error")),
            },
            "502": {
              description:
                "The agent cannot confirm the outcome of the approval or its retry (`outcome_unknown`): the change may have been made, and the proposal is now `uncertain`. `retry` it or `settle` it; don't ask for the change again.",
              ...json(ref("Error")),
            },
          },
        },
      },
      "/api/v1/conversations/{id}/sign-ins": {
        post: {
          tags: ["Company sign-ins"],
          operationId: "startSignIn",
          summary: "Start a Company sign-in",
          description:
            "Initiates Direct Sign-In (§4.2) at a connected Company. Browser callers receive the Company's consent URL; bearer-authenticated apps receive a single-use agent link (`SignIn.url`) to open in an in-app browser session. Completion emits `signin.completed` or `signin.failed` on the event stream.",
          parameters: pathParameters(
            conversationOperations.startSignIn.parameters,
            { id: "Conversation ID." },
          ),
          requestBody: body(
            fromZod(conversationOperations.startSignIn.body, {
              properties: {
                company: "Origin URL of the connected Company.",
                access:
                  "Permission tier to request (`read` default, or `write` to propose changes).",
              },
            }),
          ),
          responses: {
            "200": {
              description: "Sign-in launch details.",
              ...json(ref("SignIn")),
            },
            ...errors,
            "401": accountErrors["401"],
            "429": accountErrors["429"],
          },
        },
      },
      "/api/v1/sign-ins/{ticket}": {
        get: {
          tags: ["Company sign-ins"],
          operationId: "openSignInLink",
          summary: "Open an app sign-in link",
          description:
            "Opened by a native app's browser (`SignIn.url`). Consumes the one-time 3-minute ticket, binds the OAuth state to that browser via cookie, and redirects to the Company's consent page. Expired, reused, revoked-session, or mismatched-account tickets redirect to `endUrl?result=failed`.",
          parameters: pathParameters(
            conversationOperations.openSignInLink.parameters,
            { ticket: "One-time ticket from `SignIn.url`." },
          ),
          responses: {
            "303": {
              description:
                "Redirects to the Company's consent page, or to `endUrl?result=failed`.",
              headers: {
                Location: {
                  description: "Redirect destination URL.",
                  schema: string,
                },
              },
            },
          },
        },
      },
      "/api/v1/conversations/{id}/standing-instructions": {
        get: {
          tags: ["Standing instructions"],
          operationId: "getStandingInstructions",
          summary: "List standing instructions",
          description:
            "The user's standing instructions at the conversation's Companies, each with whether it applies to the sign-in there now. A Company never says which of its accounts a sign-in is for, so the agent keeps each instruction with the account it was set for: a later sign-in at that Company that isn't shown to be the same account (a check in the earlier Session, §5.4) leaves it off until the user confirms it again.",
          parameters: pathParameters(
            conversationOperations.getStandingInstructions.parameters,
            { id: "Conversation ID." },
          ),
          responses: {
            "200": {
              description: "The instructions, with their status.",
              ...json(ref("StandingInstructions")),
            },
            "401": accountErrors["401"],
            "403": {
              description:
                "The agent is disabled on this deployment (`disabled`).",
              ...json(ref("Error")),
            },
            "404": errors["404"],
            "409": errors["409"],
          },
        },
        put: {
          tags: ["Standing instructions"],
          operationId: "putStandingInstruction",
          summary: "Set, confirm or remove a standing instruction",
          description:
            "Sets the user's standing instruction at one of the conversation's Companies for the account signed in there now, or removes it with `instruction: null`. Setting the same limit again confirms an instruction that is off. Setting one needs a sign-in at the Company (`409 signin_required`). Nothing is sent to the Company.",
          parameters: pathParameters(
            conversationOperations.putStandingInstruction.parameters,
            { id: "Conversation ID." },
          ),
          requestBody: body(
            fromZod(conversationOperations.putStandingInstruction.body, {
              properties: {
                company: "Origin URL of the connected Company.",
                instruction: {
                  description:
                    "The limit to set, or `null` to remove the instruction.",
                  properties: {
                    maxCents:
                      "The most to approve per exchange, in whole cents (1 to 100000).",
                    currency: "Three-letter currency code, such as `USD`.",
                  },
                },
              },
            }),
          ),
          responses: {
            "200": {
              description: "The instructions as they now apply.",
              ...json(ref("StandingInstructions")),
            },
            ...errors,
            "401": accountErrors["401"],
            "403": {
              description:
                "Cross-origin browser request rejected, or the agent is disabled on this deployment (`disabled`).",
              ...json(ref("Error")),
            },
            "409": {
              description:
                "Another request holds the conversation, there is no sign-in at the Company to set the instruction for (`signin_required`), the user already has 20 instructions and this one is for another Company (`too_many_instructions`), or other saves of the same instruction kept coming between (`instruction_conflict`): nothing was saved, and sending it again works.",
              ...json(ref("Error")),
            },
          },
        },
      },
      "/api/v1/conversations/{id}/events": {
        get: {
          tags: ["Events"],
          operationId: "conversationEvents",
          summary: "Stream conversation events",
          description:
            "Opens a Server-Sent Events stream starting with `state`, followed by incremental changes polled every 2 seconds. Closes automatically after 5 minutes or when the conversation ends; reconnect and resync from `state`. Signed-in streams emit `session.ended` if the session or access token becomes invalid. Concurrency is capped at 10 open streams per account (4 per anonymous visitor, `too_many_streams`).",
          parameters: pathParameters(
            conversationOperations.conversationEvents.parameters,
            { id: "Conversation ID." },
          ),
          responses: {
            "200": {
              description:
                "SSE stream (`text/event-stream`); each `data` payload is an `AgentEvent`.",
              content: { "text/event-stream": { schema: ref("AgentEvent") } },
            },
            "404": errors["404"],
            "409": errors["409"],
            "429": accountErrors["429"],
          },
        },
      },
      ...accountPaths(),
      "/api/v1/openapi.json": {
        get: {
          tags: ["Schema"],
          operationId: "getOpenApi",
          summary: "Retrieve the OpenAPI schema",
          description: "Returns this OpenAPI 3.1.0 specification as JSON.",
          responses: {
            "200": {
              description: "OpenAPI 3.1.0 document.",
              ...json({ type: "object" }),
            },
          },
        },
      },
    },
    components: {
      schemas: buildSchemas(),
      securitySchemes: {
        apiSession: {
          type: "http",
          scheme: "bearer",
          description:
            "Short-lived access token from `SessionTokens` (`Authorization: Bearer <accessToken>`). Browser clients on the playground's origin authenticate with `HttpOnly` cookies instead.",
        },
      },
    },
  };
}

const answerBody = body(ref("PasskeyAnswer"));
const bearer = [{ apiSession: [] }];

/** The agent account's routes (`agent-account-http.ts`). */
function accountPaths() {
  return {
    "/api/v1/accounts/options": {
      post: {
        tags: ["Accounts"],
        operationId: "accountOptions",
        summary: "Create registration options",
        description:
          "Starts passkey account creation. Returns WebAuthn options (discoverable, user verification required, no attestation) and a single-use ceremony ID valid for 5 minutes.",
        requestBody: body(
          fromZod(accountOperations.accountOptions.body, {
            properties: {
              label: "Optional user-chosen display label for the account.",
            },
          }),
        ),
        responses: {
          ...ok(
            "WebAuthn creation options and ceremony ID.",
            ref("CreationOptions"),
          ),
          ...accountErrors,
        },
      },
    },
    "/api/v1/accounts": {
      post: {
        tags: ["Accounts"],
        operationId: "createAccount",
        summary: "Create an account",
        description:
          "Verifies the passkey registration response, creates the account, and starts a signed-in session for the calling device.",
        requestBody: answerBody,
        responses: {
          ...ok("Account created and signed in.", ref("SignedIn"), "201"),
          ...accountErrors,
        },
      },
    },
    "/api/v1/account": {
      get: {
        tags: ["Accounts"],
        operationId: "getAccount",
        summary: "Retrieve the current account",
        description:
          "Returns the account, passkeys, linked channels, and current session ID for the authenticated device.",
        security: bearer,
        responses: {
          ...ok("Authenticated account.", ref("Account")),
          "401": accountErrors["401"],
        },
      },
    },
    "/api/v1/account/claim": {
      post: {
        tags: ["Accounts"],
        operationId: "claimConversations",
        summary: "Claim browser conversations",
        description:
          "Browser-only. Moves anonymous pre-sign-in conversations from the visitor cookie into the signed-in account so they sync across devices. Busy conversations stay behind and are counted in `skipped`.",
        requestBody: body(fromZod(accountOperations.claimConversations.body)),
        responses: {
          ...ok(
            "Migration counts and updated account.",
            object({
              moved: int("Number of conversations moved into the account."),
              skipped: int("Number of busy conversations left unclaimed."),
              account: ref("Account", "Updated account state."),
            }),
          ),
          ...accountErrors,
        },
      },
    },
    "/api/v1/sessions/options": {
      post: {
        tags: ["Sessions"],
        operationId: "signInOptions",
        summary: "Create sign-in options",
        description:
          "Starts usernameless passkey sign-in. Returns WebAuthn request options and a single-use ceremony ID valid for 5 minutes.",
        requestBody: body(fromZod(accountOperations.signInOptions.body)),
        responses: {
          ...ok(
            "WebAuthn request options and ceremony ID.",
            ref("RequestOptions"),
          ),
          ...accountErrors,
        },
      },
    },
    "/api/v1/sessions": {
      post: {
        tags: ["Sessions"],
        operationId: "signIn",
        summary: "Sign in with a passkey",
        description:
          "Verifies a passkey assertion and starts a new device session. Returns `SessionTokens` to native apps or sets an `HttpOnly` cookie for browsers.",
        requestBody: answerBody,
        responses: {
          ...ok("Signed in.", ref("SignedIn"), "201"),
          ...accountErrors,
        },
      },
    },
    "/api/v1/sessions/refresh": {
      post: {
        tags: ["Sessions"],
        operationId: "refreshSession",
        summary: "Refresh session tokens",
        description:
          "Exchanges a native app's refresh token for a fresh access and refresh token pair. Each refresh token is single-use; replaying a spent token revokes the entire session (`session_revoked`).",
        requestBody: body(
          fromZod(accountOperations.refreshSession.body, {
            properties: {
              refreshToken: "Current refresh token from `SessionTokens`.",
            },
          }),
        ),
        responses: {
          ...ok("Rotated token pair.", ref("SessionTokens")),
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/step-up/options": {
      post: {
        tags: ["Passkeys"],
        operationId: "stepUpOptions",
        summary: "Create step-up options",
        description:
          "Starts a step-up for one operation that changes how the account is reached: adding a passkey, removing one (named by `passkey`), or creating a channel link code. Returns WebAuthn request options listing only the account's own passkeys, with user verification required, and a single-use ceremony ID valid for 5 minutes that only this session can answer. Refused up front (`passkey_not_found`, `last_passkey`, `too_many_passkeys`) when the operation could not succeed anyway.",
        security: bearer,
        requestBody: body(
          fromZod(accountOperations.stepUpOptions.body, {
            properties: {
              operation: "The operation the step-up is for.",
              passkey:
                "For `removePasskey` only: the ID of the passkey to remove.",
            },
          }),
        ),
        responses: {
          ...ok(
            "WebAuthn request options and ceremony ID.",
            ref("RequestOptions"),
          ),
          "404": {
            description: "Passkey not found on this account.",
            ...json(ref("Error")),
          },
          "409": {
            description:
              "The passkey is the account's last (`last_passkey`), or the account holds the maximum number of passkeys (`too_many_passkeys`).",
            ...json(ref("Error")),
          },
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/step-up": {
      post: {
        tags: ["Passkeys"],
        operationId: "stepUp",
        summary: "Answer a step-up",
        description:
          "Verifies an assertion from a passkey already on the account (user verification required, same relying party and origin as sign-in) against the step-up ceremony this session started, and returns a single-use grant for its operation, valid for 2 minutes. A passkey that isn't on the account is refused (`passkey_not_verified`); a ceremony that expired, was used, or was started by another session is `ceremony_expired`.",
        security: bearer,
        requestBody: body(
          fromZod(accountOperations.stepUp.body, {
            properties: {
              ceremony:
                "Ceremony ID from `POST /api/v1/account/step-up/options`.",
              credential:
                "`AuthenticationResponseJSON` from one of the account's passkeys.",
            },
          }),
        ),
        responses: {
          ...ok("Step-up grant.", ref("StepUpGrant")),
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/passkeys/options": {
      post: {
        tags: ["Passkeys"],
        operationId: "passkeyOptions",
        summary: "Create passkey options",
        description: `Starts adding a new passkey to the authenticated account. Needs a step-up grant for \`addPasskey\` in the \`${STEP_UP_HEADER}\` header; the ceremony it returns can only be answered by this session. Accounts hold up to 10 passkeys.`,
        security: bearer,
        parameters: [stepUpParameter],
        requestBody: body(fromZod(accountOperations.passkeyOptions.body)),
        responses: {
          ...ok(
            "WebAuthn creation options and ceremony ID.",
            ref("CreationOptions"),
          ),
          "409": {
            description:
              "Account already holds the maximum number of passkeys.",
            ...json(ref("Error")),
          },
          ...accountErrors,
          ...stepUpErrors,
        },
      },
    },
    "/api/v1/account/passkeys": {
      post: {
        tags: ["Passkeys"],
        operationId: "addPasskey",
        summary: "Add a passkey",
        description:
          "Verifies the WebAuthn registration response and attaches the new passkey to the account. Only the session that asked for the options can answer them, and only while the passkey it signed in with is still on the account (`401 session_revoked` otherwise).",
        security: bearer,
        requestBody: answerBody,
        responses: {
          ...ok(
            "Passkey registered.",
            object({
              passkey: ref("Passkey", "Newly added passkey."),
              account: ref("Account", "Updated account state."),
            }),
            "201",
          ),
          "409": {
            description: "Passkey is already registered on this account.",
            ...json(ref("Error")),
          },
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/passkeys/{passkey}": {
      delete: {
        tags: ["Passkeys"],
        operationId: "removePasskey",
        summary: "Remove a passkey",
        description: `Deletes a passkey. Every session started with it stops authenticating and renewing in the same request (including the current one), even if deleting their records is interrupted; asking again finishes that cleanup, without a step-up, and answers \`404 passkey_not_found\`. The step-up and the calling session's own passkey are checked in the same write that removes it: a session whose passkey was removed meanwhile gets \`401 session_revoked\`. Needs a step-up grant for \`removePasskey\` and this passkey in the \`${STEP_UP_HEADER}\` header. Fails with \`409 last_passkey\` if it is the account's only remaining passkey.`,
        security: bearer,
        parameters: [
          ...pathParameters(accountOperations.removePasskey.parameters, {
            passkey: "Passkey ID from `Account.passkeys`.",
          }),
          { ...stepUpParameter, required: false },
        ],
        responses: {
          ...ok("Passkey removed.", ref("Account")),
          "404": {
            description: "Passkey not found on this account.",
            ...json(ref("Error")),
          },
          "409": {
            description: "Cannot remove the account's last remaining passkey.",
            ...json(ref("Error")),
          },
          ...accountErrors,
          ...stepUpErrors,
        },
      },
    },
    "/api/v1/account/sessions": {
      get: {
        tags: ["Devices"],
        operationId: "listSessions",
        summary: "List active sessions",
        description:
          "Returns all active device sessions ordered by most recently used. Accounts keep up to 25 sessions; signing in on a 26th device evicts the least recently used session.",
        security: bearer,
        responses: {
          ...ok(
            "Active device sessions.",
            object({
              sessions: array(ref("Session"), "Active sessions, newest first."),
            }),
          ),
          "401": accountErrors["401"],
        },
      },
      delete: {
        tags: ["Devices"],
        operationId: "revokeAllSessions",
        summary: "Revoke all sessions",
        description:
          "Signs out every device on the account, including the device making this request.",
        security: bearer,
        responses: {
          ...ok("All sessions revoked.", counted),
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/sessions/{session}": {
      delete: {
        tags: ["Devices"],
        operationId: "revokeSession",
        summary: "Revoke a session",
        description:
          "Signs out a single device session without affecting other signed-in devices.",
        security: bearer,
        parameters: pathParameters(accountOperations.revokeSession.parameters, {
          session: "Device session ID from `GET /api/v1/account/sessions`.",
        }),
        responses: {
          ...ok("Session revoked.", counted),
          "404": {
            description: "Session not found on this account.",
            ...json(ref("Error")),
          },
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/sign-out": {
      post: {
        tags: ["Devices"],
        operationId: "signOut",
        summary: "Sign out the current device",
        description:
          "Revokes the calling device's session (and clears the browser cookie) while leaving other devices signed in.",
        security: bearer,
        requestBody: body(fromZod(accountOperations.signOut.body)),
        responses: {
          ...ok("Current device signed out.", counted),
          ...accountErrors,
        },
      },
    },
    "/api/v1/account/link-codes": {
      post: {
        tags: ["Channels"],
        operationId: "createLinkCode",
        summary: "Create a channel link code",
        description: `Issues an 8-character single-use code valid for 5 minutes. Entering it in a supported channel links that channel user to this account. Needs a step-up grant for \`createLinkCode\` in the \`${STEP_UP_HEADER}\` header. The code works only while the session that asked for it stays signed in and its passkey stays on the account.`,
        security: bearer,
        parameters: [stepUpParameter],
        requestBody: body(fromZod(accountOperations.createLinkCode.body)),
        responses: {
          ...ok("Link code created.", ref("LinkCode"), "201"),
          ...accountErrors,
          ...stepUpErrors,
        },
      },
    },
    "/api/v1/link-codes/redeem": {
      post: {
        tags: ["Channels"],
        operationId: "redeemLinkCode",
        summary: "Redeem a channel link code",
        description:
          "Called by a configured external channel backend (using its channel authentication) to redeem a user's one-time code and link the channel user ID to the account.",
        requestBody: body(
          fromZod(accountOperations.redeemLinkCode.body, {
            properties: {
              channel: "Configured external channel identifier.",
              user: "User identifier within that channel.",
              code: "8-character one-time link code provided by the user.",
            },
          }),
        ),
        responses: {
          ...ok(
            "Channel linked.",
            object({
              account: str("Linked agent account ID."),
              linked: bool("Always `true` on success."),
            }),
          ),
          ...accountErrors,
        },
      },
    },
  };
}
