/**
 * The language the agent's own lines are written in: the one the User
 * writes in. It is read from the User's own typed messages and nothing
 * else: never Company content, a tool's result, a model's answer or a
 * button's label. It stays the same through a conversation until the User
 * clearly writes in another, and is English until they write in one of
 * the others.
 *
 * Fixed word lists, no guessing beyond them: a message that holds no word
 * of any list ("ok", a Company's name, an amount) changes nothing. A word
 * typed with a slip still counts, a little, for the one list it is near,
 * and a message switches the language only when it reads clearly as
 * another: weak or split evidence keeps the conversation's.
 *
 * Plain data and no I/O, so a page can read its own conversation the same
 * way.
 */
import { typoDistance } from "./company-names";

export const LANGUAGES = ["en", "es", "ca", "fr"] as const;
export type Language = (typeof LANGUAGES)[number];

export const isLanguage = (value: unknown): value is Language =>
  typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);

/**
 * Words that say a message is in a language: its common short words, and
 * the words people use with the agent. A word in several lists counts for
 * each of them. Lowercase, with accents, as people type them; a word
 * typed without its accent is read too (`withoutAccents`).
 */
const words = (list: string) => list.trim().split(/\s+/);

const WORDS: Record<Language, readonly string[]> = {
  en: words(`
    the and is are my me you your what whats show please yes yeah can could
    would of for with i it do does how when where which want this that from
    sign approve decline thanks thank hello hi move change order orders
    balance bill pay much many there have has need not dont go on to in at be
    an a all some any delivery basket plan account money send
    was were will just know keep mind remember note about out less more
    month week today tomorrow yesterday eat food dinner lunch flight flights
    budget spend trying wipe start over talked said told everything
  `),
  es: words(`
    el la los las de del que qué y en es mi mis me por para con un una sí si
    vale cuál cual cuánto cuanto cuándo cuando dónde donde cómo como
    muéstrame muestrame enséñame ensename quiero puedes hola gracias mueve
    cambia pedido pedidos aprueba apruébalo apruebalo rechaza sesión sesion
    saldo cuenta factura está esta hay lo le al pero también tambien ahora
    sigue adelante nada todo tengo cuánta dime ver entrega cesta pagar paga
    dinero transferencia ahorros hazlo claro acuerdo inicia cierra conecta
    conéctate quita porfa favor usted tiene hoy mañana
    cambiar cámbiame cambiame vuelo vuelos comer comida cena cenas mucho
    poco muy más menos este ese eso esto ayer semana necesito gustaría
    puedo hacer haz pon ponme busca buscar apunta acuérdate acuerdate
    recuerda olvida borra gastar presupuesto hemos tienes tenemos todos son te mes
    todas
  `),
  ca: words(`
    el la els les de del que què i a en és meu meva meus meves per amb un una
    sí d'acord vull puc pots mostra'm mostra ensenya'm quin quina quins quant
    quanta quan on com comanda comandes hola gràcies gracies aprova rebutja
    entra compte saldo factura ara també tambe però pero endavant res tot
    això aixo aquest aquesta tinc digues veure lliurament cistella pagar paga
    diners transferència transferencia estalvis fes-ho sessió sessio tanca
    connecta treu continua segueix avui demà dema hi ho l' m' d'
    canviar canvia vol vols menjar sopar sopars molt poc més menys ahir
    setmana necessito voldria fer estic sóc són perquè doncs jo nosaltres
    recorda oblida esborra apunta gastar pressupost explicat parlat t'he al
    tens té tenim tots totes comptes sisplau et vaig
  `),
  fr: words(`
    le la les de des du que et est mon ma mes je tu vous votre vos pour avec
    un une oui non d'accord quel quelle quels combien quand où comment
    montre-moi montre montrez-moi veux peux pouvez bonjour salut merci
    commande commandes approuve refuse connecte-moi compte solde facture
    maintenant aussi mais vas-y allez-y rien ce cette c'est j'ai j' l' qu' n'
    ai suis sur livraison panier payer paie argent virement épargne epargne
    s'il plaît plait continue retire aujourd'hui demain très pas ne à toi
    moi connecte connecte-toi d'
    vol vols changer manger dîner dîners beaucoup peu moins hier semaine
    mois besoin voudrais faire fais nous il elle dans chez quoi pourquoi
    dépenser retiens rappelle souviens oublie efface mémoire qu'on s'est
    tous toutes comptes
  `),
};

/** Phrases of more than one word, in the same way. */
const PHRASES: Record<Language, readonly string[]> = {
  en: ["thank you", "go ahead"],
  es: ["por favor", "de acuerdo"],
  ca: ["si us plau", "d'acord"],
  fr: ["s'il vous plaît", "s'il te plaît"],
};

/** Marks that only Spanish uses. */
const SPANISH_MARKS = /[¿¡ñ]/;
/** Letters that only Catalan uses. */
const CATALAN_MARKS = /l·l/;
/** Letters French uses and the others don't. */
const FRENCH_MARKS = /[êâûôœëî]/;

const withoutAccents = (word: string) =>
  word.normalize("NFKD").replace(/[̀-ͯ]/g, "");

/**
 * The languages whose lists hold each word: as it is listed, accents and
 * all (`EXACT`), and as it is without them (`BARE`), for a word typed
 * without its accent. "qué" is Spanish alone, and "que" Spanish, Catalan
 * and French.
 */
const holders = (key: (word: string) => string) => {
  const found = new Map<string, Language[]>();
  for (const language of LANGUAGES)
    for (const word of [...WORDS[language], ...PHRASES[language]]) {
      const at = found.get(key(word)) ?? [];
      if (!at.includes(language)) found.set(key(word), [...at, language]);
    }
  return found;
};
const EXACT = holders((word) => word);
const BARE = holders(withoutAccents);

/** The listed words a slip is measured against: long enough to tell. */
const SLIP_WORDS = [...BARE.entries()].filter(
  ([word, languages]) => word.length >= 5 && languages.length === 1,
);

/**
 * The languages a word of a message is a word of, and how much it says of
 * each. It is a word of every list that holds it, with its accents or
 * without them, since people leave accents out and put them where they
 * aren't: "si" is Spanish and Catalan ("sí"), "mes" Catalan ("més") and
 * French. A word in one list alone says the most ("quiero", "vull",
 * "combien"); one several share says little for each ("de", "la", "hola",
 * "al", "son"), never enough alone to move a conversation. A word in no
 * list, five letters or more, that is one slip from a word of one list
 * alone ("pedidso", "balanse") counts half for that one; a slip as near
 * words of several says nothing.
 */
function weighed(word: string): Array<[Language, number]> {
  const bare = withoutAccents(word);
  const listed = [
    ...new Set([...(EXACT.get(word) ?? []), ...(BARE.get(bare) ?? [])]),
  ];
  if (listed.length === 1) return [[listed[0]!, 1]];
  if (listed.length)
    return listed.map((language) => [language, 1 / (2 * listed.length)]);
  if (bare.length < 5) return [];
  const near = new Set(
    SLIP_WORDS.filter(
      ([listedWord]) =>
        Math.abs(listedWord.length - bare.length) <= 1 &&
        typoDistance(listedWord, bare) === 1,
    ).flatMap(([, languages]) => languages),
  );
  return near.size === 1 ? [[[...near][0]!, 0.5]] : [];
}

/** The words of a message, as the lists hold them. */
function wordsOf(text: string) {
  const lower = text.toLowerCase().replace(/[’`]/g, "'");
  const words: string[] = [];
  for (const [token] of lower.matchAll(/[\p{L}·]+(?:['-][\p{L}·]+)*'?/gu)) {
    words.push(token);
    // "l'adreça", "d'accord", "mostra'm", "montre-moi": the whole, and
    // each part, alone and as an elision ("l'", "d'", "m'").
    const parts = token.split(/['-]/).filter(Boolean);
    if (parts.length > 1 || token.endsWith("'"))
      for (const part of parts) words.push(part, `${part}'`);
  }
  // Two-word phrases in the lists ("si us plau").
  const plain = lower.replace(/[^\p{L}' ]+/gu, " ");
  for (const list of Object.values(PHRASES))
    for (const phrase of list)
      if (` ${plain} `.includes(` ${phrase} `)) words.push(phrase);
  return words;
}

/**
 * How much a message says of each language: its words, each weighed by
 * how many lists hold it (`weighed`), and the marks only one uses.
 */
export function languageScores(text: string): Record<Language, number> {
  const scores = { en: 0, es: 0, ca: 0, fr: 0 } as Record<Language, number>;
  for (const word of wordsOf(text))
    for (const [language, weight] of weighed(word)) scores[language] += weight;
  if (SPANISH_MARKS.test(text)) scores.es += 2;
  if (CATALAN_MARKS.test(text)) scores.ca += 2;
  if (FRENCH_MARKS.test(text)) scores.fr += 1;
  return scores;
}

/** Ties among the others go this way, the most widely spoken first. */
const ORDER: readonly Language[] = ["en", "es", "fr", "ca"];

/**
 * How far ahead of every other the leading language has to be for a
 * message to read clearly as it: one word that only its list holds.
 */
const CLEAR_LEAD = 1 - 1e-9;

/**
 * The language a text reads clearly as, or nothing: the one it says most
 * of, by a word that only that language's list holds at least. "sí",
 * "hola", "el vuelo a Lisboa" and "Lantern" read clearly as none.
 */
export function clearLanguage(
  text: string,
  /** How far ahead it has to be, in words only its list holds. */
  lead = 1,
): Language | undefined {
  const scores = languageScores(text);
  const [first, second] = [...ORDER].sort((a, b) => scores[b] - scores[a]);
  return scores[first!] > 0 &&
    scores[first!] - scores[second!] >= lead * CLEAR_LEAD
    ? first
    : undefined;
}

/**
 * The language the conversation goes on in after the User's message:
 * the one the message reads clearly as; otherwise `current`, when the
 * evidence is weak or split ("sí" after Catalan, a message with typos
 * whose words two languages share), or when it holds no words of a
 * language at all ("ok", "Lantern", "$88"). A first message (`current`
 * unknown) with any words of a language goes the way they lean most.
 */
export function followLanguage(
  current: Language | undefined,
  text: string,
): Language {
  const clear = clearLanguage(text);
  if (clear) return clear;
  if (current) return current;
  const scores = languageScores(text);
  const best = Math.max(...LANGUAGES.map((l) => scores[l]));
  return best > 0 ? ORDER.find((l) => scores[l] === best)! : "en";
}

/** A conversation's language, as it is kept: English until it is another. */
export function languageOf(run: { language?: unknown } | undefined): Language {
  const kept = run?.language;
  return isLanguage(kept) ? kept : "en";
}

/**
 * The User's own typed message, read for the conversation's language.
 * Only ever called with what the User typed: never a button's label, a
 * Company's words or a model's answer. Kept once the User has written
 * words of a language, English too. Answers the language the message
 * itself reads clearly as, if any (`clearLanguage`): what the model is
 * told to answer this message in.
 */
export function noteLanguage(
  run: { language?: Language },
  typed: string,
): Language | undefined {
  const scores = languageScores(typed);
  if (LANGUAGES.every((l) => scores[l] === 0)) return undefined;
  run.language = followLanguage(
    isLanguage(run.language) ? run.language : undefined,
    typed,
  );
  return clearLanguage(typed);
}

/** Each language by its English name, for text the model reads. */
const ENGLISH_NAMES: Record<Language, string> = {
  en: "English",
  es: "Spanish",
  ca: "Catalan",
  fr: "French",
};

/**
 * What the model is told of the language to answer in, every turn, after
 * its instructions. When the User's latest message reads clearly as one
 * of the four (`latest`, from `noteLanguage`), English included, that
 * one, whatever the earlier turns were in: after a switch from Catalan to
 * English, a note that still named Catalan, or none at all, left the
 * earlier turns to lead the answer back to Catalan.
 *
 * Otherwise, the conversation's language as the fallback only: the model
 * answers in the language of the User's latest message, whatever it is,
 * since it reads any language and the word lists here know four, and in
 * the conversation's when that message holds no words of any language
 * ("ok", a Company's name, an amount, a button's label). Without it, such
 * a message left the model nothing but the turns before it, and the
 * Companies' content in them, mostly English, pulled the answer there.
 * Nothing before the User has written words of a language: the model
 * then reads the language itself, which may be none of the four.
 */
export function languageNote(
  run: { language?: unknown },
  latest?: Language,
): string | undefined {
  if (latest) {
    const name = ENGLISH_NAMES[latest];
    return `Language note: the user's latest message reads as ${name}: answer in ${name}, whatever language the earlier turns, Company content or tool results are in.`;
  }
  if (!isLanguage(run.language)) return undefined;
  const name = ENGLISH_NAMES[run.language];
  return `Language note: the user's own words in this conversation read as ${name}, the language of the agent's own lines. Answer in the language of the user's latest message; when it has no words of a language, such as a name, an amount or a time, answer in ${name}.`;
}

/** The language of a conversation, from the User's own messages in order. */
export const languageFrom = (messages: readonly string[]) =>
  messages.reduce<Language | undefined>(
    (now, text) =>
      LANGUAGES.some((l) => languageScores(text)[l] > 0)
        ? followLanguage(now, text)
        : now,
    undefined,
  ) ?? "en";

/**
 * The language a text the agent wrote is in, for saying it aloud
 * (`spoken.ts`): the one it reads clearly as, or `fallback`, the
 * conversation's. An answer in another language than the conversation's
 * is said in its own, never with one language's words for numbers in
 * another's sentences.
 */
export const writtenIn = (text: string, fallback: Language): Language =>
  clearLanguage(
    text,
    // A short answer has few words to tell by ("Son 12,50 € al mes."): it
    // takes two that only one list holds, or stays the conversation's.
    text.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length <
      SHORT_ANSWER
      ? 2
      : 1,
  ) ?? fallback;

/** Fewer words than this make a short answer, for `writtenIn`. */
const SHORT_ANSWER = 12;

/**
 * Whether a word is one of the common words of the four languages, as
 * the lists hold them: never a slip of a Company's name
 * (`company-names.ts`'s `slipIn`).
 */
export const commonWord = (word: string) => {
  const lower = word.toLowerCase();
  return EXACT.has(lower) || BARE.has(withoutAccents(lower));
};

/** "A", "A and B", "A, B or C", in the language. */
export function listIn(
  language: Language,
  names: readonly string[],
  last: "and" | "or" = "and",
) {
  if (names.length < 2) return names[0] ?? "";
  const word = {
    en: { and: "and", or: "or" },
    es: { and: "y", or: "o" },
    ca: { and: "i", or: "o" },
    fr: { and: "et", or: "ou" },
  }[language][last];
  return `${names.slice(0, -1).join(", ")} ${word} ${names.at(-1)}`;
}

/** The User's own words, quoted as each language quotes. */
export function quoteIn(language: Language, words: string) {
  if (language === "en") return `“${words}”`;
  if (language === "fr") return `« ${words} »`;
  return `«${words}»`;
}

export const capital = (words: string) =>
  words.charAt(0).toUpperCase() + words.slice(1);
