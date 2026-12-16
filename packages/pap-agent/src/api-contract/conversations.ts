import { z } from "zod";
import { MAX_CONNECTIONS, MAX_TURN_COMPANIES } from "../connections.ts";
import { MAX_LIMIT_CENTS } from "../standing-instructions.ts";
import { RESUME_ID_PATTERN } from "../resume-answer.ts";
import { defineOperation } from "./operation.ts";
import {
  companyInputSchema,
  conversationIdSchema,
  languageTagMessage,
  languageTagSchema,
  modelChoiceMessages,
  modelChoiceSchema,
  operationIdSchema,
  signInTicketSchema,
} from "./schemas.ts";
import { prefixValidationMessages, type ValidationMessages } from "./errors.ts";
const answerMessageSchema = z
  .string()
  .max(2000)
  .refine((value) => value.trim().length > 0);
const companiesSchema = z.array(companyInputSchema).min(1).max(MAX_CONNECTIONS);

export const proposalRefInputSchema = z.strictObject({
  company: companyInputSchema,
  proposal: operationIdSchema,
  revision: operationIdSchema,
});

/**
 * A quick reply is deliberately exact: it carries one command only. Unlike
 * its surrounding request body, unknown members here have never been valid.
 */
export const answerInputSchema = z.union([
  z.strictObject({ company: companyInputSchema }),
  z.strictObject({
    together: z
      .array(companyInputSchema)
      .min(2)
      .max(MAX_TURN_COMPANIES)
      .refine((origins) => new Set(origins).size === origins.length),
  }),
  z.strictObject({ connect: companyInputSchema }),
  z.strictObject({ remove: companiesSchema }),
  z.strictObject({ keep: companiesSchema }),
  z.strictObject({
    swap: z.strictObject({
      connect: companyInputSchema,
      remove: companyInputSchema.optional(),
    }),
  }),
  z.strictObject({
    message: answerMessageSchema,
    company: companyInputSchema.optional(),
  }),
  z.strictObject({ approve: proposalRefInputSchema }),
  z.strictObject({ decline: proposalRefInputSchema }),
  z.strictObject({ wait: proposalRefInputSchema }),
  z.strictObject({
    signin: z.strictObject({
      company: companyInputSchema,
      access: z.enum(["read", "write"]),
      scopes: z
        .array(z.string().regex(/^[!-~]{1,128}$/))
        .min(1)
        .max(16)
        .optional(),
    }),
  }),
  z.strictObject({ signout: companyInputSchema }),
  z.strictObject({
    resume: companyInputSchema,
    resumeId: z.string().regex(RESUME_ID_PATTERN).optional(),
  }),
  z.strictObject({
    invitation: z.strictObject({
      company: companyInputSchema,
      accept: z.boolean(),
    }),
  }),
]);

export type AnswerInput = z.infer<typeof answerInputSchema>;

export const startConversationInputSchema = z.object({
  company: companyInputSchema.optional(),
});

export const sendMessageInputSchema = z.object({
  text: z.string().max(2000),
  noDecisions: z.literal(true).optional(),
  company: companyInputSchema.optional(),
  model: modelChoiceSchema.optional(),
  language: languageTagSchema,
});

export const answerChoiceInputSchema = z.object({
  answer: answerInputSchema,
  model: modelChoiceSchema.optional(),
  language: languageTagSchema,
});

export const decideProposalInputSchema = z
  .object({
    company: companyInputSchema,
    revision: operationIdSchema,
    decision: z.enum(["approve", "decline", "retry", "settle"]),
    outcome: z.enum(["done", "not_done"]).optional(),
  })
  // What the User found at the Company goes with `settle`, and only there.
  .refine((input) => (input.decision === "settle") === !!input.outcome, {
    path: ["outcome"],
  });

export const startSignInInputSchema = z.object({
  company: companyInputSchema,
  access: z.enum(["read", "write"]).optional(),
});

/** A standing instruction's limit: whole cents per exchange, in a currency. */
export const standingInstructionSchema = z.strictObject({
  maxCents: z.number().int().min(1).max(MAX_LIMIT_CENTS),
  currency: z.string().regex(/^[A-Z]{3}$/),
});

export const putStandingInstructionInputSchema = z.object({
  company: companyInputSchema,
  instruction: standingInstructionSchema.nullable(),
});

export const conversationPathSchema = z.object({ id: conversationIdSchema });
export const proposalPathSchema = z.object({
  id: conversationIdSchema,
  proposal: operationIdSchema,
});
export const signInTicketPathSchema = z.object({ ticket: signInTicketSchema });

const messages = {
  startConversation: {
    company: "company must be a non-empty string of at most 2,048 characters.",
  },
  sendMessage: {
    text: "text must be a string of at most 2,000 characters.",
    company: "company must be a non-empty string of at most 2,048 characters.",
    model: "model must be an object.",
    ...prefixValidationMessages("model", modelChoiceMessages),
    language: languageTagMessage,
  },
  answerChoice: {
    answer: "answer must be one valid quick-reply object.",
    model: "model must be an object.",
    ...prefixValidationMessages("model", modelChoiceMessages),
    language: languageTagMessage,
  },
  decideProposal: {
    company: "company must be a non-empty string of at most 2,048 characters.",
    revision:
      "revision must be a URL-safe operation ID of at most 256 characters.",
    decision: "decision must be approve, decline, retry or settle.",
    outcome: "outcome must be done or not_done, with the decision settle only.",
  },
  startSignIn: {
    company: "company must be a non-empty string of at most 2,048 characters.",
    access: "access must be read or write.",
  },
  putStandingInstruction: {
    company: "company must be a non-empty string of at most 2,048 characters.",
    instruction:
      "instruction must be null, or an object with maxCents and currency only.",
    "instruction.maxCents": `instruction.maxCents must be a whole number of cents from 1 to ${MAX_LIMIT_CENTS}, which is $1,000.00.`,
    "instruction.currency":
      "instruction.currency must be a three-letter currency code in capitals, such as USD.",
  },
} as const satisfies Record<string, ValidationMessages>;

export const conversationOperations = {
  startConversation: defineOperation({
    method: "POST",
    path: "/conversations",
    operationId: "startConversation",
    body: startConversationInputSchema,
    messages: messages.startConversation,
  }),
  getConversation: defineOperation({
    method: "GET",
    path: "/conversations/{id}",
    operationId: "getConversation",
    parameters: conversationPathSchema,
  }),
  listPending: defineOperation({
    method: "GET",
    path: "/pending",
    operationId: "listPending",
  }),
  listCompanies: defineOperation({
    method: "GET",
    path: "/companies",
    operationId: "listCompanies",
  }),
  sendMessage: defineOperation({
    method: "POST",
    path: "/conversations/{id}/messages",
    operationId: "sendMessage",
    parameters: conversationPathSchema,
    body: sendMessageInputSchema,
    messages: messages.sendMessage,
  }),
  answerChoice: defineOperation({
    method: "POST",
    path: "/conversations/{id}/answers",
    operationId: "answerChoice",
    parameters: conversationPathSchema,
    body: answerChoiceInputSchema,
    messages: messages.answerChoice,
  }),
  decideProposal: defineOperation({
    method: "POST",
    path: "/conversations/{id}/proposals/{proposal}/decision",
    operationId: "decideProposal",
    parameters: proposalPathSchema,
    body: decideProposalInputSchema,
    messages: messages.decideProposal,
  }),
  startSignIn: defineOperation({
    method: "POST",
    path: "/conversations/{id}/sign-ins",
    operationId: "startSignIn",
    parameters: conversationPathSchema,
    body: startSignInInputSchema,
    messages: messages.startSignIn,
  }),
  getStandingInstructions: defineOperation({
    method: "GET",
    path: "/conversations/{id}/standing-instructions",
    operationId: "getStandingInstructions",
    parameters: conversationPathSchema,
  }),
  putStandingInstruction: defineOperation({
    method: "PUT",
    path: "/conversations/{id}/standing-instructions",
    operationId: "putStandingInstruction",
    parameters: conversationPathSchema,
    body: putStandingInstructionInputSchema,
    messages: messages.putStandingInstruction,
  }),
  conversationEvents: defineOperation({
    method: "GET",
    path: "/conversations/{id}/events",
    operationId: "conversationEvents",
    parameters: conversationPathSchema,
  }),
  openSignInLink: defineOperation({
    method: "GET",
    path: "/sign-ins/{ticket}",
    operationId: "openSignInLink",
    parameters: signInTicketPathSchema,
  }),
} as const;

export type ConversationOperation = keyof typeof conversationOperations;
