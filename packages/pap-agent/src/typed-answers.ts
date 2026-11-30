/**
 * What the User types in answer to a question of the agent's own: "yes",
 * "no", "approve the Lantern one", "decline the transfer". The agent's
 * code reads these, never the model: an approval is the User's word, and
 * only their own message counts, never Company content, a tool's result
 * or a model's answer. The caller binds the answer to the question that
 * was asked, and to the message that follows it, and to nothing else.
 *
 * In the languages the agent speaks (`language.ts`): English, Spanish,
 * Catalan and French. A fixed list of words for each, written as `plain`
 * leaves them (lowercase, no accents or apostrophes: "sí" is "si",
 * "d'acord" is "dacord"), and nothing guessed: a message that says
 * anything more is no answer, and goes on as a message.
 *
 * Plain data and no I/O, so the page can read a typed "yes" the same way
 * (a sign-in has to open its tab in the same keystroke).
 */
import { plain } from "./company-names";

/** Longer than this, a message is a message and no answer. */
const LONGEST = 120;

/**
 * A question ("approve it?", "¿lo apruebo?", "ok?") is never an answer or
 * a decision, whatever its words: the User is asking, not deciding.
 */
export const asks = (text: string) => /[?？¿]/.test(text);

/** "a b, c d": the words of a list, each one or more words. */
const words = (list: string) =>
  list
    .split(",")
    .map((w) => w.trim())
    .filter(Boolean);

/** A yes to any question. Each kind of question adds its own verbs. */
const YES = [
  ...words(`yes, y, yeah, yep, yup, sure, ok, okay, alright, all right, fine,
    go ahead, go for it, do it, please do, confirm, confirmed, correct,
    absolutely, of course, definitely, sounds good, i do`),
  // Spanish
  ...words(`si, vale, claro, de acuerdo, dale, adelante, hazlo, por supuesto,
    perfecto, correcto, venga, bueno, conforme, claro que si, sin problema`),
  // Catalan
  ...words(`dacord, endavant, fes ho, fes, es clar, perfecte, correcte, va,
    som hi, vinga, molt be, i tant`),
  // French
  ...words(`oui, ouais, daccord, bien sur, vas y, allez y, fais, faites,
    parfait, ca marche, entendu, exact, volontiers, avec plaisir,
    absolument, carrement`),
];

/** The verbs that say yes to each kind of question. */
export const SAYS_YES = {
  approve: [
    ...words("approve, approved, i approve, accept, agree"),
    ...words(`aprueba, aprobar, apruebo, apruebalo, apruebala, acepta,
      aceptar, acepto, aceptalo`),
    ...words("aprova, aprovar, aprovo, laprovo, accepta, acceptar, accepto"),
    ...words(`approuve, approuver, approuvez, japprouve, accepte, accepter,
      jaccepte, valide, valider`),
  ],
  signin: [
    ...words("sign in, sign me in, log in, log me in, allow"),
    ...words("inicia sesion, iniciar sesion, entra, entrar, permite, permitir"),
    ...words("inicia sessio, iniciar sessio, permet, permetre"),
    ...words(`connecte moi, connectez moi, me connecter, se connecter,
      autorise, autoriser`),
    // Asking for the permission the question is about, in so many words.
    ...words(`ask for permission, ask for it, request permission, request
      it, get permission, ask them`),
    ...words(`pide permiso, pide el permiso, pidelo, pideselo, pidele
      permiso, pedir permiso, solicita permiso, solicitalo`),
    ...words("demana permis, demana el permis, demana ho, demanar permis"),
    ...words(`demande la permission, demande lautorisation, demande la,
      demandez lautorisation, demandez la`),
  ],
  signout: [
    ...words("sign out, sign me out, log out, log me out"),
    ...words("cierra sesion, cerrar sesion, desconecta, desconectar"),
    ...words("tanca sessio, tancar sessio, desconnecta, desconnectar"),
    ...words(`deconnecte moi, deconnectez moi, me deconnecter,
      se deconnecter`),
  ],
  resume: [
    ...words("go on, carry on, continue, ask it, ask again"),
    ...words("sigue, seguir, continua, continuar, sigue adelante"),
    ...words("segueix"),
    ...words("continuez, continuer, poursuis, poursuivez"),
  ],
  invitation: [
    ...words("talk, talk to them, accept, join"),
    ...words("hablar, hablemos, acepta, aceptar, habla con ellos"),
    ...words("parlar, parlem, accepta, acceptar"),
    ...words("parler, parlons, accepte, accepter, rejoindre"),
  ],
} as const;

/**
 * The verbs that say yes to the agent asking whether to connect a Company
 * ("¿Te refieres a Juniper Market?", "Shall I connect it?"). Apart from
 * `SAYS_YES`: "connect" is no yes to a sign-in.
 */
export const SAYS_CONNECT = [
  ...words("connect, connect it, add it, thats it, that one, yes that one"),
  ...words(`conecta, conectala, conectalo, anade, anadela, anadelo, esa,
    esa misma, eso es, esa es, me refiero a esa`),
  ...words(
    "connecta, connectala, afegeix, afegeix la, aquesta, aquesta mateixa",
  ),
  ...words("connecte, connecte la, ajoute, ajoute la, celle la, cest ca"),
];

/**
 * The answer to the agent asking whether to remove a Company: the verbs
 * that say remove it, and those that say keep it (`typedAnswer`). Apart
 * from `SAYS_YES`, which the agent's other questions read together.
 */
export const SAYS_REMOVE = {
  yes: [
    ...words("remove, remove them, confirm"),
    ...words(`quita, quitala, quitalas, quitar, elimina, eliminala, eliminar,
      borra, borrala`),
    ...words("treu, treure, eliminar"),
    ...words("retire, retirer, supprime, supprimer, enleve, enlever"),
  ],
  no: [
    ...words("keep, keep them"),
    ...words("mantener, mantenla, mantenlas, dejala, dejalas, no quites"),
    ...words("mantenir, mantingues, no treguis"),
    ...words("garde, garder, gardez, ne retire pas"),
  ],
} as const;

/**
 * A decline in so many words: what says no to a proposal even when no
 * question about it is open ("reject it", "no lo quiero", "annule-la").
 * A bare "no" or "not now" isn't one: it answers a question, or nothing.
 */
const DECLINE = [
  ...words(`decline, reject, deny, refuse, cancel, i decline, i refuse,
    dont want, do not want, i dont want, i do not want, dont approve`),
  ...words(`rechaza, rechazar, rechazalo, rechazala, rechazo, cancela,
    cancelar, cancelalo, cancelala, anula, anular, anulalo, anulala,
    deniega, no quiero, no lo quiero, no la quiero, no apruebes,
    no aceptes`),
  ...words(`rebutja, rebutjar, rebutjo, rebutja ho, cancella, cancel la,
    anulla, no vull, no ho vull, no la vull, no aprovis`),
  ...words(`refuse, refuser, refusez, je refuse, rejette, rejeter,
    annule, annuler, annulez, je nen veux pas, je ne veux pas, je ne le
    veux pas, je ne la veux pas, napprouve pas, ne lapprouve pas`),
];

const NO = new Set([
  ...words(`no, n, nope, nah, not now, not yet, later, never mind, nevermind,
    stop, dont, do not, leave, leave it, skip, forget it, forget about it,
    drop it, no need, not needed`),
  // Spanish
  ...words(`ahora no, todavia no, aun no, mas tarde, luego, no hagas, dejalo,
    olvidalo, mejor no, para nada, de ninguna manera, nunca, no hace falta`),
  // Catalan
  ...words(`ara no, encara no, mes tard, despres, no facis, deixa, oblida,
    millor no, de cap manera, mai, no cal`),
  // French
  ...words(`non, pas maintenant, pas encore, plus tard, ne fais pas, laisse,
    laisse tomber, surtout pas, jamais, pas question, plutot pas, oublie ca,
    pas besoin`),
  ...DECLINE,
]);

/**
 * "Wait": a pause before something else, which may or may not take back
 * the proposal asked about. The agent asks rather than guess.
 */
const WAIT = words(`wait, hold on, hang on, one moment, espera, esperate,
  un momento, un segundo, espera un momento, espera t, un moment, attends,
  attendez, un instant`);

/**
 * Words that change nothing about yes or no: manners, and the pronouns
 * and articles a person puts around them ("yes, approve it please", "sí,
 * apruébalo por favor", "oui, approuve-le s'il te plaît").
 */
const POLITE = words(`please, thanks, thank you, thankyou, thx, cheers,
  por favor, porfa, gracias, muchas gracias, mil gracias, si us plau, gracies,
  moltes gracies, sil vous plait, sil te plait, stp, svp, merci,
  merci beaucoup`);
const PRONOUNS = words(`it, that, this, them, one, lo, la, los, las, eso,
  esto, ho, aixo, le, ca, cela`);
const AROUND_WORDS = [
  ...POLITE,
  ...PRONOUNS,
  ...words(`the, a, an, then, now, just, so, thing, with, ya, pues, entonces,
    con, el, les, ja, doncs, ara mateix, amb, alors, donc, avec`),
];
const AROUND = new RegExp(
  `\\b(?:${[...AROUND_WORDS].sort((a, b) => b.length - a.length).join("|")})\\b`,
  "g",
);

/** The words, with manners and pronouns left out. */
const bare = (words: string) =>
  words.replace(AROUND, " ").replace(/\s+/g, " ").trim();

/**
 * Words that describe the proposal a decision is about, and so say
 * nothing more: "the pending change", "el cambio semanal", "la
 * modification en attente".
 */
const QUALIFIERS = words(`pending, waiting, proposed, current, last, latest,
  new, open, recurring, weekly, monthly, daily, day, date, there,
  pendiente, propuesto, propuesta, actual, ultimo, ultima, nuevo, nueva,
  recurrente, semanal, mensual, diario, dia, fecha, ahi,
  pendent, proposat, proposada, darrer, darrera, ultim, nou, recurrent,
  setmanal, diari, alla,
  en attente, attente, propose, proposee, actuel, actuelle, dernier,
  derniere, nouveau, nouvelle, recurrente, hebdomadaire, mensuel,
  quotidien, jour, la bas`);

/** Who to be: "as Marcus", "como elena", "en tant que Léa". */
const AS = words("as, como, com, comme, en tant que").map((w) => w.split(" "));

type Kind = "yes" | "no" | "wait" | "filler";

/**
 * The words read as a whole: each one is part of a yes, a no, a pause or
 * words that say nothing more, or the reading fails. The longest phrase
 * is taken first ("no lo quiero" before "no").
 */
function cover(
  said: string,
  lexicon: ReadonlyMap<string, Kind>,
  /** "as Marcus" may follow a yes: a sign-in's, never an approval's. */
  persona = false,
): Kind[] | undefined {
  const tokens = said.split(" ").filter(Boolean);
  const kinds: Kind[] = [];
  let i = 0;
  while (i < tokens.length) {
    let taken = 0;
    for (let n = Math.min(6, tokens.length - i); n > 0; n--) {
      const kind = lexicon.get(tokens.slice(i, i + n).join(" "));
      if (!kind) continue;
      kinds.push(kind);
      taken = n;
      break;
    }
    // "as Marcus" after a yes: whom to be, one name, said last.
    const as = AS.find(
      (phrase) =>
        tokens.length - i === phrase.length + 1 &&
        phrase.every((word, k) => tokens[i + k] === word),
    );
    if (!taken && persona && as && kinds.includes("yes")) {
      kinds.push("filler");
      taken = as.length + 1;
    }
    if (!taken) return undefined;
    i += taken;
  }
  return kinds;
}

const lexiconOf = (
  verbs: readonly string[],
  noVerbs: readonly string[],
  more: readonly string[],
) => {
  const lexicon = new Map<string, Kind>();
  for (const w of [...AROUND_WORDS, ...more]) lexicon.set(w, "filler");
  for (const w of WAIT) lexicon.set(w, "wait");
  for (const w of [...NO, ...noVerbs]) lexicon.set(w, "no");
  for (const w of [...YES, ...verbs]) lexicon.set(w, "yes");
  return lexicon;
};

/**
 * How words read as an answer: yes, no or a pause, with nothing else in
 * them but manners, pronouns and `more`.
 */
function answerOf(
  said: string,
  verbs: readonly string[],
  noVerbs: readonly string[],
  more: readonly string[] = [],
  persona = false,
): "yes" | "no" | "wait" | undefined {
  if (!said) return undefined;
  // "dont do it", "no, dont approve".
  if (
    /^(?:no )?(?:dont|do not)(?: do| (?:approve|accept|send|sign in|sign out|go on))?$/.test(
      bare(said),
    )
  )
    return "no";
  const lexicon = lexiconOf(verbs, noVerbs, more);
  // As said, or with the pronouns out of a phrase ("tanca la sessió").
  const kinds =
    cover(said, lexicon, persona) ?? cover(bare(said), lexicon, persona);
  if (!kinds) return undefined;
  const yes = kinds.includes("yes"),
    no = kinds.includes("no"),
    wait = kinds.includes("wait");
  if ([yes, no, wait].filter(Boolean).length !== 1) return undefined;
  return yes ? "yes" : no ? "no" : "wait";
}

/**
 * Whether these words are a yes or a no, and nothing else: "yes", "yes
 * please", "ok, go ahead", "no thanks", "not now", "sí, como Elena".
 * `verbs` are the words that also say yes to the question asked
 * ("approve", "sign in"). Mixed words, or words that ask for something
 * more ("yes, but pay from savings"), are neither.
 */
export function yesOrNo(
  text: string,
  verbs: readonly string[] = [],
  /** The words that also say no to the question asked ("keep it"). */
  noVerbs: readonly string[] = [],
  /** Who to be may follow a yes ("sí, como Elena"): a sign-in's question. */
  options: { persona?: boolean } = {},
): "yes" | "no" | undefined {
  if (text.length > LONGEST || asks(text)) return undefined;
  const answer = answerOf(plain(text), verbs, noVerbs, [], options.persona);
  return answer === "wait" ? undefined : answer;
}

/** Words that only acknowledge, with nothing to answer or ask. */
const THANKS = words(`thanks, thank you, thankyou, thx, cheers, ty,
  gracias, muchas gracias, mil gracias, gracies, moltes gracies, merci,
  merci beaucoup, merci bien`);
const OK = words(`ok, okay, k, alright, all right, fine, great, perfect,
  got it, understood, cool, nice, good, sounds good, noted, vale, perfecto,
  genial, entendido, de acuerdo, bien, muy bien, estupendo, okey, dacord,
  perfecte, entesos, entes, molt be, be, daccord, parfait, compris, tres bien,
  super, entendu, nickel`);

/**
 * "ok", "gracias", "perfect, thanks": a message that only acknowledges
 * what was said. `thanks` when it thanks. Anything more is a message.
 */
export function acknowledgement(text: string): "ok" | "thanks" | undefined {
  if (text.length > LONGEST || asks(text)) return undefined;
  const tokens = plain(text);
  const lexicon = new Map<string, Kind>();
  for (const w of OK) lexicon.set(w, "yes");
  for (const w of THANKS) lexicon.set(w, "filler");
  const kinds = cover(tokens, lexicon);
  if (!kinds?.length) return undefined;
  return kinds.includes("filler") ? "thanks" : "ok";
}

/** "Try again", typed after a message that failed. */
export function tryAgain(text: string) {
  if (text.length > LONGEST) return false;
  const said = plain(text)
    .replace(
      /\b(?:please|ok|okay|yes|can you|could you|por favor|si|vale|puedes|si us plau|pots|sil vous plait|sil te plait|oui|pouvez vous|peux tu)\b/g,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  return /^(?:try (?:it |that )?again|retry|again|one more time|send (?:it |that )?again|intentalo (?:de nuevo|otra vez)|vuelve a intentarlo|prueba (?:de nuevo|otra vez)|otra vez|de nuevo|reintenta(?:r|lo)?|torna (?:ho )?a provar|prova ho (?:de nou|un altre cop)|un altre cop|una altra vegada|de nou|reessaie|reessayez|reessayer|encore une fois|essaie (?:encore|a nouveau)|recommence|recommencez)$/.test(
    said,
  );
}

/**
 * What the User found out about an approval whose outcome is unknown,
 * once they checked with the Company: "it was done", "it wasn't done"
 * (Operations v3 §7). The words of each language and nothing more; a
 * message that says anything else is a message.
 */
export function saysOutcome(text: string): "done" | "not_done" | undefined {
  // A question ("was it done?") is no answer.
  if (text.length > LONGEST || /[?¿]/.test(text)) return undefined;
  const said = plain(text)
    .replace(
      /\b(?:i checked|i have checked|ive checked|yes|no|si|oui|non|it|that|the change)\b/g,
      (w) => (w === "no" || w === "non" ? w : " "),
    )
    .replace(/\s+/g, " ")
    .trim();
  if (NOT_DONE.test(said)) return "not_done";
  if (DONE.test(said)) return "done";
  return undefined;
}
const DONE =
  /^(?:was done|is done|was made|happened|went through|was performed|done|se hizo|si se hizo|esta hecho|ya esta hecho|se ha hecho|ya se ha hecho|es va fer|sha fet|ja sha fet|esta fet|ja esta fet|cest fait|ca a ete fait|a ete fait|ca sest fait|cest passe)$/;
const NOT_DONE =
  /^(?:no |non )?(?:wasnt done|was not done|isnt done|is not done|wasnt made|was not made|didnt happen|did not happen|didnt go through|did not go through|wasnt performed|was not performed|not done|no se hizo|no se ha hecho|no esta hecho|no es va fer|no sha fet|no esta fet|ce nest pas fait|ca na pas ete fait|na pas ete fait|ca ne sest pas fait|non (?:fait|pas fait))$/;

/** One proposal as an answer can name it. */
export type Named = {
  /** The Company's names and the plain words for its kind. */
  names: readonly string[];
  /** The amount the question named, in cents, if it named one. */
  cents?: number | undefined;
  /** What kind of change it is, in one word: "transfer", "payment", "change". */
  noun: string;
};

/**
 * Words that name a kind of change, each with the English word for it,
 * which is the kind a proposal goes by (`proposalNoun`).
 */
const NOUNS = new Map<string, string>([
  ...words(
    "change, transfer, payment, order, booking, upgrade, delivery, proposal",
  ).map((w): [string, string] => [w, w]),
  ...(
    [
      ["change", "cambio, canvi, modification, changement"],
      ["transfer", "transferencia, virement, transfert"],
      ["payment", "pago, pagament, paiement"],
      ["order", "pedido, comanda, commande"],
      ["booking", "reserva, reservation"],
      ["delivery", "entrega, lliurament, livraison"],
      ["proposal", "propuesta, proposta, proposition"],
    ] as const
  ).flatMap(([kind, list]) =>
    words(list).map((w): [string, string] => [w, kind]),
  ),
]);
/** Words that say where, or what for, beside a name or an amount. */
const LINKS = new RegExp(
  `\\b(?:${[
    ...words(`at, for, from, of, to, with, in, on, by, and, both, one, ones,
      dollars?, usd, bucks?`),
    // Not "y" or "i", which are also a yes and a pronoun.
    ...words(`de, del, en, a, al, con, para, por, el, la, los, las, un, una,
      uno, dolar, dolares, las dos, ambas`),
    ...words("per, amb, els, les, dolars, totes dues"),
    ...words("chez, pour, avec, du, des, le, une, et, les deux, dollar"),
  ].join("|")})\\b`,
  "g",
);

/** The amounts in the words, in cents: "$88", "88.00", "$1,000". */
function amounts(text: string) {
  // "1,000" and "1.000" are a thousand; "500,50" and "500.50" have cents.
  const figures = text.matchAll(
    /(?<![\d.,])(\d{1,3}(?:([.,])\d{3})+|\d+)(?:[.,](\d{1,2}))?(?![\d])/g,
  );
  return [...figures].map((m) => {
    const whole = m[1]!.replace(/[.,]/g, "");
    return Math.round(Number(`${whole}.${(m[3] ?? "0").padEnd(2, "0")}`) * 100);
  });
}

/** A name and the words it begins with, the longest first. */
const ways = (name: string) => {
  const words = plain(name)
    .replace(/^(?:the|a|an|my) /, "")
    .split(" ")
    .filter(Boolean);
  return words.map((_, i) => words.slice(0, words.length - i).join(" "));
};

/** A decision on one of the proposals asked about, as `readApproval` reads it. */
export type Decision =
  | {
      decision: "approve" | "decline";
      picked: number;
      /** What the message asks besides, after the decision: a new request. */
      rest?: string;
    }
  | { unclear: "approve" | "decline" }
  /**
   * A pause or a no that may be part of what follows ("no solo esta
   * semana", "wait, Tuesday instead"): ask whether it declines `picked`
   * before `rest` is asked as a new request.
   */
  | { unsure: "decline"; picked: number; rest: string };

/** Verbs that carry the pronoun of what they decide: "apruébalo", "l'aprovo". */
const CLITIC = new Set(
  words(`apruebalo, apruebala, aceptalo, aceptala, rechazalo, rechazala,
    cancelalo, cancelala, anulalo, anulala, laprovo, lapprouve, laccepte`),
);

/** Where a message says one thing and goes on to another. */
const BOUNDARY = /[,;:.!?¿¡…]+|\s[-–—]\s/;

/**
 * The answer to "Approve it?", or to "Which do you approve: A or B?",
 * read from the User's words alone. `asked` are the proposals the
 * question named, in its order. A reference by a Company's name, by the
 * amount the question gave or by the kind of change picks among them; a
 * bare yes or no picks the one there is. `which` says the question asked
 * which one, so a reference alone is the answer ("the Lantern one").
 *
 * `unasked`: no question about them is open, though they wait. Only a
 * decision in so many words and aimed at a proposal counts then ("reject
 * the pending change", "no lo quiero", "approve the transfer"): a bare
 * yes or no answers some other question, or none.
 *
 * A no that goes on to ask for something else ("no, only this week")
 * declines first and gives the rest as a new request; a pause, or a no
 * run into the words after it, is `unsure`. A yes that goes on is a
 * message: the User asked for something other than these terms.
 *
 * - `{ decision, picked, rest? }`: the index of the one proposal meant.
 * - `{ unclear }`: an answer, but not which proposal: ask again.
 * - `{ unsure }`: maybe a decline: ask before deciding.
 * - `undefined`: no answer at all; the message goes on as a message.
 */
export function readApproval(
  text: string,
  asked: readonly Named[],
  which = false,
  options: { unasked?: boolean } = {},
): Decision | undefined {
  if (text.length > LONGEST || !asked.length || asks(text)) return undefined;
  const whole = decisionIn(text, asked, which, options.unasked);
  if (whole || options.unasked) return whole;
  // "no, only this week": the no, then a request of its own.
  const cut = BOUNDARY.exec(text);
  if (cut && cut.index > 0) {
    const head = text.slice(0, cut.index);
    const rest = text.slice(cut.index + cut[0].length).trim();
    const first = reading(head, asked);
    // Only a reference after the no ("no, the Lantern one") is part of
    // the answer, and so is a word or two that could be ("no, not that").
    if (rest && first?.answer && contentOf(rest, asked) >= 2) {
      if (first.answer === "wait") {
        const picked = pickedOf(first, asked);
        return picked === undefined
          ? undefined
          : { unsure: "decline", picked, rest };
      }
      if (first.answer === "no") {
        const read = decisionIn(head, asked, which);
        if (read && "decision" in read) return { ...read, rest };
        return read;
      }
    }
  }
  // "no solo esta semana": a no run into what follows.
  const tokens = plain(text).split(" ");
  for (let n = Math.min(3, tokens.length - 1); n > 0; n--) {
    const head = reading(tokens.slice(0, n).join(" "), asked);
    if (
      (head?.answer === "no" || head?.answer === "wait") &&
      contentOf(tokens.slice(n).join(" "), asked) >= 2
    ) {
      const picked = pickedOf(head, asked);
      return picked === undefined
        ? undefined
        : { unsure: "decline", picked, rest: text.trim() };
    }
  }
  return undefined;
}

/**
 * A yes with no question about the proposals open ("sí", "ok", "the
 * Lantern one, yes"), read as an answer to "Approve it?" would be: never
 * an approval to act on, only one to ask about once, naming the terms. A
 * no is never read so: it may answer something else, and only a decline
 * in so many words counts with no question open (`readApproval`).
 */
export function approvalUnasked(
  text: string,
  asked: readonly Named[],
  which = false,
): Decision | undefined {
  const read = readApproval(text, asked, which);
  if (read && "decision" in read)
    return read.decision === "approve" && !read.rest ? read : undefined;
  return read && "unclear" in read && read.unclear === "approve"
    ? read
    : undefined;
}

type Reading = {
  answer: "yes" | "no" | "wait" | undefined;
  /** The answer is a decision in so many words ("reject", "approve"). */
  explicit: boolean;
  /** The words point at a proposal: a reference, a pronoun or "pending". */
  aimed: boolean;
  referred: boolean;
  sets: Set<number>[];
};

/** The one proposal a reading's references fit, if one. */
function pickedOf(read: Reading, asked: readonly Named[]) {
  const fits = asked
    .map((_, i) => i)
    .filter((i) => read.sets.every((set) => set.has(i)));
  return fits.length === 1 ? fits[0] : undefined;
}

/** A decision read from the whole of these words, or none. */
function decisionIn(
  text: string,
  asked: readonly Named[],
  which: boolean,
  unasked = false,
): Decision | undefined {
  const read = reading(text, asked);
  if (!read) return undefined;
  const { answer, referred } = read;
  if (answer === "wait") return undefined;
  if (unasked && !(answer && read.explicit && read.aimed)) return undefined;
  // A reference alone answers only "which one?".
  if (!answer && !(which && referred)) return undefined;
  const decision = answer === "no" ? "decline" : "approve";
  const picked = pickedOf(read, asked);
  if (picked !== undefined) return { decision, picked };
  return { unclear: decision };
}

/** How many words of a request these are, besides references and manners. */
function contentOf(text: string, asked: readonly Named[]) {
  const { said } = references(text, asked);
  const qualifiers = new Set(QUALIFIERS);
  return bare(said.replace(LINKS, " "))
    .split(" ")
    .filter((w) => w && !qualifiers.has(w)).length;
}

/**
 * The words as an answer about these proposals: what they decide, and
 * which ones their references fit. Nothing when words besides the
 * references are no yes or no: a message.
 */
function reading(text: string, asked: readonly Named[]): Reading | undefined {
  const { said, figures, byName, byAmount, byNoun, nouns } = references(
    text,
    asked,
  );
  const rest = said.replace(LINKS, " ").replace(/\s+/g, " ").trim();
  // What is left once manners, pronouns and words like "pending" go.
  const left = QUALIFIERS.reduce(
    (words, q) => ` ${words} `.replaceAll(` ${q} `, " ").trim(),
    bare(rest),
  );
  const answer = left
    ? answerOf(rest, SAYS_YES.approve, [], QUALIFIERS)
    : undefined;
  // Words besides the references that are no yes or no: a message.
  if (left && !answer) return undefined;
  const referred = byName.size > 0 || figures.length > 0 || nouns > 0;
  const pointing = new Set(PRONOUNS);
  const says = (phrases: readonly string[]) =>
    phrases.some((p) => ` ${rest} `.includes(` ${p} `));
  return {
    answer,
    explicit:
      (answer === "yes" && says(SAYS_YES.approve)) ||
      (answer === "no" && says(DECLINE)),
    aimed:
      referred ||
      rest.split(" ").some((w) => pointing.has(w) || CLITIC.has(w)) ||
      QUALIFIERS.some((q) => ` ${rest} `.includes(` ${q} `)),
    referred,
    // Every reference given has to hold for the one picked. A kind of
    // change that none of them is doesn't rule any out: "the change" fits
    // a transfer.
    sets: [
      ...(byName.size ? [byName] : []),
      ...(figures.length ? [byAmount] : []),
      ...(byNoun.size ? [byNoun] : []),
    ],
  };
}

/** The proposals the words name, and the words left once they are taken out. */
function references(text: string, asked: readonly Named[]) {
  const figures = amounts(text);
  let said = ` ${plain(text).replace(/\b\d+\b/g, " ")} `.replace(/\s+/g, " ");
  // Which proposals the words point at: by a Company's name or kind…
  const byName = new Set<number>();
  const named = asked.flatMap((one, i) =>
    one.names.flatMap((name) => ways(name).map((way) => ({ way, i }))),
  );
  for (const { way, i } of named.sort((a, b) => b.way.length - a.way.length))
    if (said.includes(` ${way} `)) {
      byName.add(i);
      said = said.replaceAll(` ${way} `, " ");
    }
  // …by its amount…
  // Every amount given is the one proposal's: "500 and 5000" fits none.
  const byAmount = new Set<number>(
    asked
      .map((_, i) => i)
      .filter(
        (i) =>
          figures.length > 0 &&
          figures.every((cents) => asked[i]!.cents === cents),
      ),
  );
  // …or by the kind of change, when that tells one from another.
  const byNoun = new Set<number>();
  let nouns = 0;
  for (const word of said.trim().split(" ")) {
    const noun = NOUNS.get(word) ?? NOUNS.get(word.replace(/s$/, ""));
    if (!noun) continue;
    nouns++;
    said = said.replace(` ${word} `, " ");
    asked.forEach((one, i) => {
      if (one.noun === noun) byNoun.add(i);
    });
  }
  return { said, figures, byName, byAmount, byNoun, nouns };
}
