import {
  InvalidToolArguments,
  randomId,
  type ApiTool,
} from "@poppy-lab/pap-client";
import { companyProfile } from "@poppy-lab/pap-core";
import { agentName } from "./agent";
import { ownAnswer, type HeldTurn } from "./chat-turn";
import { catalogCompanyAt, catalogKeys } from "./company-catalog";
import type { Choice } from "./company-commands";
import { connectionAt, originOf } from "./connections";
import { demoChange, demoChangeKind, demoChangeReply } from "./demo-changes";
import { demoEspiAnswer, demoEspiReply, espiReads } from "./demo-espi";
import {
  demoExampleById,
  demoGuidedReply,
  type DemoExample,
} from "./demo-examples";
import { demoFdxAnswer, demoFdxReply, fdxReads } from "./demo-fdx";
import {
  agentAnswer,
  feedbackAnswer,
  notSentReply,
  readable,
} from "./demo-text";
import { languageOf } from "./language";
import { say } from "./lines";
import type { Connection } from "./runtime";
import { boundHistory } from "./session-memory";
import { recordOwn } from "./transcript";

/** The lab Company's key for a connection, when the catalog offers it. */
export const demoKey = (turn: HeldTurn, connection: Pick<Connection, "url">) =>
  catalogCompanyAt(connection.url, turn.catalog)?.key;

/**
 * Demo mode's answer to a message that is none of its examples: Iris's
 * own line, with the examples of the conversation's Companies as buttons,
 * and nothing sent to any Company. The message's words are never read.
 */
export function demoGuided(turn: HeldTurn) {
  const { conversation: run, catalog } = turn;
  const connected = (key: string) => {
    const listed = catalog.find((c) => c.key === key);
    return listed && connectionAt(run, listed.url) ? listed : undefined;
  };
  const offered = catalogKeys(catalog);
  const keys = offered.filter(connected);
  // Only the examples of Companies the catalog offers: with none, demo
  // mode says it has nothing to run here.
  const guided = demoGuidedReply(keys, offered);
  const text = say(languageOf(run), "demoGuided", { none: guided.none });
  // A button runs at its example's Company when that one is connected, and
  // the same words at two of them are two buttons, each named for its own.
  const shared = (example: DemoExample) =>
    guided.examples.filter((e) => e.text === example.text).length > 1;
  const choices = guided.examples.map((example): Choice => {
    const at = connected(example.company);
    return {
      label:
        at && shared(example) ? `${example.text} (${at.name})` : example.text,
      answer: {
        message: example.text,
        ...(at ? { company: originOf(at) } : {}),
      },
    };
  });
  recordOwn(run, undefined, turn.asked, text, false, turn.typed !== null);
  boundHistory(run);
  return ownAnswer(turn, text, choices);
}

/**
 * The buttons an answer at `connection` offers: the examples with these
 * IDs, each sent back with that Company, so it runs where it was offered.
 */
const buttons = (
  ids: readonly string[] | undefined,
  but: DemoExample,
  connection: Connection,
) =>
  (ids ?? []).flatMap((id): Choice[] => {
    const example = demoExampleById(id);
    return example && example.id !== but.id
      ? [
          {
            label: example.text,
            answer: { message: example.text, company: originOf(connection) },
          },
        ]
      : [];
  });

/**
 * A demo-mode turn with one Company: the plan of the example the message
 * is, at that Company, with nothing of the message read. Demo mode has no
 * model to put an answer into words: it shows the Company's answer as
 * plain lines, `raw` is the exact JSON it keeps for "Data", and `choices`
 * are the examples it offers next as buttons.
 */
export async function demoReply(
  connection: Connection,
  tools: Record<string, ApiTool>,
  example: DemoExample,
): Promise<{ text: string; raw: unknown; choices: Choice[] }> {
  const { plan } = example;
  let raw: unknown;
  let choices: Choice[] = [];
  const show = (value: unknown) => {
    raw = value;
    return readable(value);
  };
  const companyName = connection.company!.document.organization.name;
  // What the Company's agent said is shown above as Company content; the
  // demo's lines point to it, and "Data" keeps the exact answer.
  const fromAgent = (value: unknown) => {
    raw = value;
    return agentAnswer(value, companyName);
  };
  const refused = (tool: string) =>
    `Protocol demo (no LLM). The demo prepared a request for ${tool} that this Company's description of the tool doesn't accept, so the demo didn't send it. To ask in your own words, select a model.`;
  let text: string;
  if ("agent" in plan) {
    const send = tools.company_agent_send;
    if (!send)
      text =
        "Protocol demo (no LLM). This Company has no agent of its own here, so the demo sent nothing.";
    else if (plan.agent === "not-delivered") {
      // The demo's way into a Direct Conversation (§8.10): report an order
      // that never arrived; the Company may ask to talk with the user.
      const status = (await send.execute({
        data: { request: "order_status" },
      })) as {
        replies?: Array<{ data?: { last_delivery?: { id?: unknown } } }>;
      };
      const order = status.replies
        ?.map((r) => r.data?.last_delivery?.id)
        .find((id): id is string => typeof id === "string");
      const result = order
        ? await send.execute({
            data: { request: "order_not_delivered", order_id: order },
          })
        : status;
      text = `Protocol demo (no LLM). ${order ? `Told the Company's agent that order ${order} never arrived.` : "Asked the Company's agent for your orders first."} ${fromAgent(result)}\n\nIf the Company asks to talk with you, ${agentName()} asks you in the conversation, and you can answer in words.`;
    } else {
      // The demo's way into a conversation (§8): ask what the Company's
      // agent handles, or ask for a person (which needs a conversation first).
      const person = plan.agent === "person";
      const results: unknown[] = [];
      if (!person || !connection.conversation?.id)
        results.push(await send.execute({ data: { request: "help" } }));
      if (person && tools.company_agent_handoff)
        results.push(await tools.company_agent_handoff.execute({}));
      text = `Protocol demo (no LLM). Live Company Agent ${person ? "handoff" : "reply"}. ${fromAgent(results.at(-1))}\n\nThe Company's agent answers structured requests. For a real conversation with it, select a model.`;
    }
  } else if ("feedback" in plan) {
    // The demo's way into feedback (§9.3): a fixed, identifier-free report.
    const report = tools.report_unsupported_task;
    if (!report)
      text =
        "Protocol demo (no LLM). This Company takes no feedback reports here, so the demo sent nothing.";
    else {
      const result = await report.execute({
        task: "Pay with a gift card",
        description:
          "The User wanted to pay with a gift card they were given. None of the Company's APIs or its agent's requests apply a gift card.",
      });
      // Iris doesn't send a report twice in a Session, or one for a task
      // the Company already lists: the heading says which happened.
      const sent = (result as { sent?: unknown } | null)?.sent !== false;
      // An alternative the Company gave is shown above as its own entry.
      raw = result;
      text = `Protocol demo (no LLM). Feedback report ${sent ? "sent" : "not sent"} to the Company (§9.3):\n\n${feedbackAnswer(result, companyName)}\n\nWith a model, ${agentName()} reports a task only after trying the Company's tools.`;
    }
  } else if ("payBill" in plan) {
    // Run with both of its Companies (`severalTurn`), never with one.
    text =
      "Protocol demo (no LLM). This example needs two companies, and the demo sent nothing.";
  } else if ("call" in plan) {
    if (plan.fdx && fdxReads(plan.fdx, tools))
      // Use FDX on: balances and transactions through the FDX-shaped tools.
      text = demoFdxReply(await demoFdxAnswer(plan.fdx, tools), show);
    else if (plan.espi && espiReads(plan.espi, tools))
      // Use ESPI on: usage and bills through the ESPI-shaped tools.
      text = demoEspiReply(await demoEspiAnswer(plan.espi, tools), show);
    else {
      const tool = tools[plan.call];
      let result: unknown;
      try {
        result = tool ? await tool.execute({ ...plan.args }) : undefined;
      } catch (error) {
        // The plan chose the arguments; when the Company's description of
        // the tool rejects them, nothing was sent. Say that in words.
        if (!(error instanceof InvalidToolArguments)) throw error;
        return { text: refused(plan.call), raw: undefined, choices: [] };
      }
      // Signed out, or without the permission, Iris stops before asking:
      // there is no answer of the Company's to show, only what to press.
      const hints = companyProfile(connection.company!).scopeHints;
      const unsent = !tool
        ? `This example calls ${plan.call}, which this Company doesn't offer here, so the demo sent nothing.`
        : notSentReply(
            result,
            companyName,
            (scope) => hints[scope]?.changes !== "none",
          );
      if (unsent) text = `Protocol demo (no LLM). ${unsent}`;
      else {
        text = `Protocol demo (no LLM). The company answered:\n\n${show(result)}\n\n${tools.my_basket ? "Basket edits and checkout are proposals only until you approve them. Demo quantities are absolute totals, not increments." : `The demo called ${plan.call}, ${plan.args ? "with the example's own values" : "a tool that needs no arguments"}.`} For natural-language reasoning, select a model.`;
        choices = buttons(plan.next, example, connection);
      }
    }
  } else if (!demoChangeKind(plan, tools)) {
    text = "Protocol demo (no LLM). The demo can't prepare that change here.";
  } else if (!connection.accountToken) {
    text =
      "Protocol demo (no LLM). Sign in first: the demo reads your account to prepare this change, and nothing changes until you approve it.";
  } else {
    // The demo read the account and asks for one change with exact
    // arguments. The Company answers approval_required and holds it for
    // the User.
    const prepared = await demoChange(plan, tools, randomId);
    if (!prepared)
      text = "Protocol demo (no LLM). The demo can't prepare that change here.";
    else if ("say" in prepared) {
      text = `Protocol demo (no LLM). ${prepared.say}`;
      choices = buttons(prepared.next, example, connection);
    } else {
      try {
        // A dish sold in packs (`x-poppy-pack`): the demo's examples count
        // it as the menu lists it ("Add 2 pork gyoza", two of "Pork gyoza
        // (6)"), so its count is in packs.
        const tool = tools[prepared.call]!;
        const counted = Object.hasOwn(
          (tool.schema.properties ?? {}) as object,
          "user_counted",
        );
        const result = await tool.execute(
          counted ? { ...prepared.args, user_counted: "packs" } : prepared.args,
        );
        text = `Protocol demo (no LLM). ${demoChangeReply(prepared, result, show)}`;
      } catch (error) {
        // The demo chose the arguments; when the Company's description
        // of the tool rejects them, the request wasn't sent. Say that, not
        // "check the Company is running".
        if (!(error instanceof InvalidToolArguments)) throw error;
        text = refused(prepared.call);
      }
    }
  }
  return { text, raw, choices };
}
