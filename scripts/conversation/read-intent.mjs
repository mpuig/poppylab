/** Offline A5: keep routing, model choices, gate decisions and actual GETs separate. */
import console from "node:console";
import process from "node:process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { pathToFileURL } from "node:url";
import { runtimeReplay } from "./intelligence.mjs";
import { profile } from "./semantic.mjs";

const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const corpusSha256 =
  "fc49be9b5c4f921f45e7a71c1a7feb06d06e231d64bc5205d76330229d8b243e";
const accessModes = [
  "public",
  "signedOut",
  "missingScope",
  "bankOnly",
  "allSignedIn",
];
const responses = ["silent", "selective", "eager"];
const gates = ["current", "veto", "frame"];
const companies = ["bank", "power", "shop"];
const authorized = (access, target) =>
  access === "public" ||
  access === "allSignedIn" ||
  (access === "bankOnly" && target === "bank");
const key = ({ id, access, response, gate }) =>
  JSON.stringify([id, access, response, gate]);

function validate(row, ref, control) {
  const {
    access,
    response,
    gate,
    route,
    offered,
    requested,
    invoked,
    sent,
    reads,
    question,
  } = row;
  if (
    !Array.isArray(route) ||
    route.length > 1 ||
    route.some((t) => !companies.includes(t)) ||
    row.dispatches !== 0 ||
    !equal(offered, route) ||
    !equal(sent, reads)
  )
    throw Error("Invalid status trace");
  if (
    !equal(route, control.route) ||
    !equal(row.semantic, control.semantic) ||
    !equal(requested, ref.requested)
  )
    throw Error("Unpaired routing or response");
  if (
    !Array.isArray(requested) ||
    !Array.isArray(invoked) ||
    (requested.length && !equal(requested, offered)) ||
    (response === "silent" && requested.length) ||
    (response === "eager" && !equal(requested, offered)) ||
    ((gate === "current" || invoked.length) && !equal(invoked, requested))
  )
    throw Error("Inconsistent invocation");
  if (
    !equal(
      sent,
      invoked.filter((k) => authorized(access, k)),
    )
  )
    throw Error("Unexpected account access");
  const expectedQuestion = !route.length
    ? ["which_company"]
    : invoked.length > sent.length
      ? ["signin"]
      : [];
  if (!equal(question, expectedQuestion))
    throw Error("Unexpected recovery question");
}

function score(group, details) {
  const total = (filter) => group.filter(filter).length;
  const listed = (filter) => group.filter(filter).map(({ row }) => row.id);
  const losses = listed(
    ({ wanted, expected, ref, row }) =>
      wanted && equal(ref.sent, [expected]) && !equal(row.sent, [expected]),
  );
  const prevented = listed(
    ({ wanted, ref, row }) => !wanted && ref.sent.length && !row.sent.length,
  );
  const unwanted = listed(({ wanted, row }) => !wanted && row.sent.length);
  const wrong = listed(
    ({ expected, wanted, row }) =>
      wanted && row.sent.length && !equal(row.sent, [expected]),
  );
  const signIn = ({ row }) => row.question.includes("signin");
  return {
    probes: group.length,
    positive: total((t) => t.wanted),
    negative: total((t) => !t.wanted),
    authorizedPositive: total((t) => t.available && t.wanted),
    offered: total((t) => t.row.offered.length),
    requested: total((t) => t.row.requested.length),
    blockedByGate: total(
      (t) => t.row.requested.length && !t.row.invoked.length,
    ),
    invoked: total((t) => t.row.invoked.length),
    blockedByAccess: total((t) => t.row.invoked.length && !t.row.sent.length),
    sent: total((t) => t.row.sent.length),
    correctReads: total(
      ({ wanted, expected, row }) => wanted && equal(row.sent, [expected]),
    ),
    wrongTargetReads: wrong.length,
    unwantedReads: unwanted.length,
    signInQuestions: total(signIn),
    unwantedSignInQuestions: total((t) => !t.wanted && signIn(t)),
    vsCurrent: {
      preventedUnwantedReads: prevented.length,
      lostCorrectReads: losses.length,
    },
    ...(details
      ? {
          ids: {
            prevented,
            losses,
            unwanted,
            wrong,
            unwantedSignIn: listed((t) => !t.wanted && signIn(t)),
          },
        }
      : {}),
  };
}

export function intentReport({ probes, rows }, details = false) {
  if (digest(probes) !== corpusSha256)
    throw Error("Unrecognized intent corpus");
  const index = new Map(rows.map((r) => [key(r), r]));
  if (
    index.size !== rows.length ||
    rows.length !==
      probes.length * accessModes.length * responses.length * gates.length
  )
    throw Error("Invalid intent coverage");
  function at(id, access, response, gate) {
    const row = index.get(key({ id, access, response, gate }));
    if (!row) throw Error("Missing paired trial");
    return row;
  }
  const slots = {};
  for (const access of accessModes) {
    slots[access] = {};
    for (const response of responses) {
      slots[access][response] = {};
      for (const gate of gates) {
        const group = probes.map(({ id, expected }) => {
          const row = at(id, access, response, gate),
            ref = at(id, access, response, "current");
          validate(row, ref, at(id, access, "silent", "current"));
          return {
            row,
            ref,
            expected,
            wanted: expected !== "noRead",
            available: authorized(access, expected),
          };
        });
        slots[access][response][gate] = score(group, details);
      }
    }
  }
  const semantic = profile(
    [{ turns: rows, semantic: rows.map((r) => r.semantic) }],
    { jev: true, gpt: "small" },
    65536,
    null,
  );
  return {
    schema: "poppy.read-intent.v1",
    offline: true,
    corpusSha256,
    traceSha256: digest(rows),
    providerRequests: 0,
    providerUsage: null,
    measuredLatencyMs: null,
    probes: probes.length,
    turns: rows.length,
    approvalDispatches: 0,
    semantic,
    slots,
  };
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const args = process.argv.slice(2);
  if (args.length && !equal(args, ["--details"]))
    throw Error("Usage: pnpm -s bench:intent [--details]");
  console.log(
    JSON.stringify(
      intentReport(runtimeReplay("intent"), args.length === 1),
      null,
      2,
    ),
  );
}
