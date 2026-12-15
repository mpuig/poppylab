/** Offline shadow only. Never imported by the agent or sent to a provider. */
import { isDeepStrictEqual } from "node:util";
import { connected } from "./company-fixture";
import { originOf } from "./connections";
import { jevTaskHints } from "./jev-routing-context";
import type { Run } from "./run-types";
import { rememberedTasks, TASK_IDLE_MS } from "./task-memory";
import { routingSnapshot } from "./task-routing-context";
import { recordTurn } from "./transcript";

// A name is local to one projection. The request owner keeps the binding;
// neither the durable task ID nor an account identifier is a model feature.
export function shadowFrame(run: Run, now: number) {
  const tasks = rememberedTasks(run, now);
  const snapshot = routingSnapshot(tasks);
  const ordered = structuredClone(
    tasks.active ? [tasks.active, ...tasks.suspended] : tasks.suspended,
  );
  const refs = ordered.map(() => crypto.randomUUID());
  const memory = run.taskMemory!;
  const captured = structuredClone(memory);
  const connections = () =>
    run.connections.map((c) => ({
      origin: originOf(c),
      instance: c.incarnation,
      account: c.companyAccount,
      signedIn: !!c.accountToken,
      unavailable: !!c.accountUnavailable,
      consent: c.consentVersion,
      scopes: c.scopes,
      pending: !!(c.resume || c.auth),
    }));
  const baseline = connections();
  const options = Object.freeze(
    ordered.map((t, i) =>
      Object.freeze({
        ref: refs[i]!,
        state: t.state,
        companies: Object.freeze([...t.companies]),
      }),
    ),
  );
  // Return a candidate only. No login, routing, approval, memory write or tool.
  function resolve(ref: unknown, at: number) {
    const index = refs.findIndex((value) => value === ref);
    if (
      index < 0 ||
      !Number.isFinite(at) ||
      at < now ||
      at >= run.expires ||
      run.archived ||
      run.asking ||
      run.removing ||
      run.waiting ||
      run.taskMemory !== memory ||
      !isDeepStrictEqual(captured, memory) ||
      !isDeepStrictEqual(connections(), baseline)
    )
      return;
    if (
      ordered.some(
        (t) => t.touched + TASK_IDLE_MS < at || t.state === "waiting-login",
      )
    )
      return;
    const task = ordered[index]!;
    if (
      !task.revision ||
      task.companies.some((origin) => {
        const participant = baseline.find((c) => c.origin === origin);
        return (
          !participant ||
          participant.pending ||
          participant.unavailable ||
          (task.accounts.includes(origin) &&
            (!participant.signedIn || !participant.account))
        );
      })
    )
      return;
    return task.id;
  }
  return { snapshot, options, resolve };
}

// Only synthetic user utterances from the corpus below are compared. No
// projection here is a policy for disclosing real conversation history.
const scripts = {
  en: {
    next: "Show the next item.",
    intro: "I have a new question.",
    follow: "More detail, please.",
    sectors: [
      ["My accident claim", "My policy renewal", "My deductible"],
      ["My appointment", "My test results", "My referral"],
      ["My seat assignment", "My missing bag", "My flight delay"],
      ["My pickup slot", "My customs paperwork", "My return label"],
    ],
  },
  es: {
    next: "Enséñame el siguiente asunto.",
    intro: "Tengo otra consulta.",
    follow: "Dame más detalles.",
    sectors: [
      ["El parte del accidente", "La renovación de la póliza", "La franquicia"],
      [
        "Mi cita",
        "Los resultados de mis análisis",
        "La derivación al especialista",
      ],
      ["Mi asiento", "Mi maleta perdida", "El retraso de mi vuelo"],
      [
        "La hora de recogida",
        "Los documentos de aduanas",
        "La etiqueta de devolución",
      ],
    ],
  },
  ca: {
    next: "Mostra'm el següent assumpte.",
    intro: "Tinc una altra consulta.",
    follow: "En vull més detalls.",
    sectors: [
      [
        "El comunicat de l'accident",
        "La renovació de la pòlissa",
        "La franquícia",
      ],
      [
        "La meva cita",
        "Els resultats de les anàlisis",
        "La derivació a l'especialista",
      ],
      ["El meu seient", "La maleta perduda", "El retard del vol"],
      [
        "L'hora de recollida",
        "Els documents de duana",
        "L'etiqueta de devolució",
      ],
    ],
  },
  fr: {
    next: "Montrez-moi le point suivant.",
    intro: "J'ai une autre question.",
    follow: "Plus de détails, s'il vous plaît.",
    sectors: [
      [
        "Mon sinistre automobile",
        "Le renouvellement du contrat",
        "Ma franchise",
      ],
      [
        "Mon rendez-vous",
        "Mes résultats d'analyse",
        "Mon orientation vers un spécialiste",
      ],
      ["Mon siège", "Mon bagage perdu", "Le retard de mon vol"],
      [
        "Le créneau de collecte",
        "Les documents de douane",
        "L'étiquette de retour",
      ],
    ],
  },
};
const orders = [
  [0, 1, 2],
  [0, 2, 1],
  [1, 0, 2],
  [1, 2, 0],
  [2, 0, 1],
  [2, 1, 0],
];
const origin = "https://aster.example";
const limit = (text: string) => Array.from(text).slice(0, 128).join("");

// Permute three independent threads at the same Company. The question stays
// constant while the correct position changes. The query is a literal topic
// repeat, deliberately easier than an implicit reference or paraphrase.
export function* shadowCases() {
  for (const [language, { intro, next, follow, sectors }] of Object.entries(
    scripts,
  ))
    for (const [sector, subjects] of sectors.entries())
      for (const profile of ["short", "long", "middle", "answer"] as const)
        for (const order of orders) {
          const depth = profile === "short" ? 1 : 4;
          const company = connected(origin, "Aster");
          const run: Run = {
            busy: false,
            calls: 0,
            expires: Date.now() + 60_000,
            history: [],
            connections: [company],
          };
          const ids: string[] = [];
          for (const index of order) {
            const middle = profile === "middle";
            const fromAnswer = profile === "answer";
            const subject = subjects[index]!;
            recordTurn(
              run,
              company,
              fromAnswer ? next : middle ? intro : subject,
              fromAnswer ? subject : "Synthetic response",
            );
            ids[index] = run.history.at(-2)!.taskId!;
            // Supply an explicit continuation to isolate information loss from
            // the current lexical interpreter's language coverage.
            for (let n = 0; n < depth; n++)
              recordTurn(
                run,
                company,
                middle && n === 0 ? subjects[index]! : follow,
                "Synthetic response",
                { continuingTopic: "other" },
              );
          }
          const restored = structuredClone(run);
          const now = Date.now();
          const { snapshot, options, resolve } = shadowFrame(restored, now);
          const positions = options.map((o) => resolve(o.ref, now));
          if (
            positions.length !== 3 ||
            new Set(ids).size !== 3 ||
            positions.some((id, i) => !id || id !== ids[order[2 - i]!])
          )
            throw Error("Unexpected task identity");
          const history = restored.history.filter((t) => t.role === "user");
          if (history.length !== 3 * (depth + 1))
            throw Error("Incomplete history");
          // Canonicalize random references before comparing inputs. The ordinal is
          // the task's current recency, never its subject or corpus index.
          const slots = options.map(({ state, companies }, slot) => ({
            slot,
            state,
            companies,
          }));
          const messages = history.map((t) => ({
            slot: positions.indexOf(t.taskId),
            text: limit(t.content),
          }));
          if (messages.some((m) => m.slot < 0))
            throw Error("Unbound user message");
          const edges = (source: typeof messages, latestOnly = false) =>
            slots.map((s) => {
              const lines = source
                .filter((m) => m.slot === s.slot)
                .map((m) => m.text);
              return {
                ...s,
                lines:
                  latestOnly || lines.length < 2
                    ? lines.slice(-1)
                    : [lines[0], lines.at(-1)],
              };
            });
          const context = {
            jevHints: jevTaskHints(snapshot),
            routingLabels: {
              active: snapshot.active,
              suspended: snapshot.suspended,
            },
            slots,
            dialogue: restored.history.map((t) => [t.role, limit(t.content)]),
            direct: messages.map((m) => m.text),
            recent: messages.slice(-4).map((m) => m.text),
            latest: edges(messages, true),
            edges: edges(messages),
            trimmedEdges: edges(messages.slice(-4)),
          };
          for (const [index, query] of subjects.entries())
            yield {
              language,
              sector,
              profile,
              query,
              context,
              target: positions.indexOf(ids[index]),
            };
        }
}
