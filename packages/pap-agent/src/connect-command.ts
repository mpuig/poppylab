/**
 * "connect with Lantern", typed in the chat. The User's own message can
 * connect a Company to the conversation or remove one, at any moment of
 * it. Only the User's message is ever read here: never Company content, a
 * tool's result or a model's words. The chat route reads it before any
 * model or rule of the demo sees the message.
 *
 * A Company is matched by name against the Companies it is given (the
 * catalog's, and the ones the conversation is connected to), and against
 * nothing else: a name is never turned into an address. An address the
 * User types after "connect with" is taken as one, as the page's field
 * for an address takes it, and discovery says whether a Company is there.
 *
 * In English, and in Spanish, Catalan and French only their plainest
 * wordings with a Company's name ("quita Lantern de esta conversación",
 * "ajoute Harborline"): otherwise the message goes on to the model, which
 * can ask for the same with a Company's name alone (`namedCommand`). A
 * request to connect with a slip in it ("conectate cn fernwik") names its
 * Company as a guess (`slipped`), for the caller to ask about. Two kinds
 * of wording:
 *
 * - "connect with …", "connect to …" and "disconnect from …" are only
 *   ever meant for this (`sure`). After them a Company can be named by
 *   its name, by any word of it ("the noodle place"), by a plain word for
 *   the kind of company it is ("the bank"), or by an address, the message
 *   can go on to ask something else, and with words that fit no Company
 *   the User is told so.
 * - "add …", "also …", "remove …", "drop …", "leave …", "… too" and the
 *   like are also what a person says to a Company about an order ("add a
 *   matcha ice cream", "remove the noodles", "leave the restaurant"). They
 *   count only when everything that follows is the name of a Company, or
 *   several names: never a plain word, and never with something else
 *   asked. Otherwise the message is left as it is. The caller asks before
 *   it removes a Company on words like these.
 *
 * Plain data and no I/O.
 */
import { agentName } from "./agent";
import {
  mentions,
  namedBy,
  namedHow,
  namedIn,
  nearlyNamed,
  plain,
  pointsAt,
  typoDistance,
  type Nameable,
} from "./company-names";

export type ConnectCommand = {
  verb: "connect" | "remove";
  /**
   * The words are only ever meant for connecting or removing a Company.
   * When they are not, they counted because nothing but a Company's name
   * followed, and a person may still have meant an order.
   */
  sure: boolean;
} & (
  | {
      /** The Companies named, each one of those given, in order. */
      companies: Nameable[];
      /** What else the message asks for, in the User's words, or "". */
      rest: string;
      /** A name typed with a typo among them, to ask about. */
      near?: Nameable;
    }
  /** The words fit several Companies: the User is asked which. */
  | { which: Nameable[] }
  /**
   * The words fit none; "" when the message names nothing at all. `near`:
   * the one Company they are a typo of ("Junipr"), to ask about.
   */
  | { unknown: string; near?: Nameable }
);

/**
 * Words before the request that change nothing about it, the agent's own
 * name among them ("Iris, connect with Lantern").
 */
const polite = () => {
  const name = agentName().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    String.raw`^[¿¡]?(?:(?:hey|hi|hello|ok|okay|hola|vale|bonjour|salut)[,!]?\s+)?(?:${name}[,:]?\s+)?` +
      String.raw`(?:(?:please|por\s+favor|porfa|si\s+us\s+plau|s['’]il\s+(?:te|vous)\s+pla[iî]t)[,:]?\s+)?` +
      String.raw`(?:(?:can|could|would|will)\s+you\s+(?:please\s+)?|i(?:'d|’d| would)\s+like\s+(?:you\s+)?to\s+|i\s+want\s+(?:you\s+)?to\s+|let(?:'|’)?s\s+|(?:me\s+)?(?:puedes|podr[ií]as|pots|podries|peux[- ]tu|pouvez[- ]vous|tu\s+peux|vous\s+pouvez)\s+|(?:quiero|vull|je\s+veux|j['’]aimerais)\s+(?:que\s+)?)?`,
    "i",
  );
};

/**
 * How a request about the Companies begins. `sure`: these words are only
 * ever meant for this.
 */
const WORDINGS: Array<{
  verb: "connect" | "remove";
  sure: boolean;
  start: RegExp;
  /** An address after these words is one, though they aren't `sure`. */
  addresses?: true;
}> = [
  {
    verb: "connect",
    sure: true,
    start: /^(?:also\s+)?connect(?:\s+(?:with|to)\b\s*|[.!?]*$)/i,
  },
  { verb: "remove", sure: true, start: /^disconnect\s+from\b\s*/i },
  {
    verb: "connect",
    sure: false,
    start:
      /^(?:also\s+)?(?:connect\s+(?:me|us)\s+(?:with|to)|connect|add|link(?:\s+(?:with|to))?|include|bring\s+in)\s+/i,
  },
  { verb: "connect", sure: false, start: /^(?:also|plus)\s+/i },
  {
    verb: "remove",
    sure: false,
    start: /^(?:disconnect|remove|drop|leave|stop\s+using)\s+/i,
  },
  // The plainest of the same in Spanish, Catalan and French: a name must
  // follow, and nothing else ("añade 2 gyoza" is about an order), or an
  // address, which can't be about an order.
  {
    verb: "connect",
    sure: false,
    addresses: true,
    start:
      /^(?:con[eé]cta(?:me|te)\s+(?:con|a)|conecta(?:r|rte)?(?:\s+(?:con|a))?|a[ñn]ade|a[ñn]adir|agrega(?:r)?|connecta['’]?(?:m|t)\s+(?:amb|a)|connecta-(?:m|t)\s+(?:amb|a)|connecta(?:r)?(?:\s+(?:amb|a))?|afegeix|afegir|connecte-(?:moi|toi)\s+(?:[àa]|avec)|connecte(?:r)?(?:\s+(?:[àa]|avec))?|ajoute(?:r)?)\s+/i,
  },
  {
    verb: "remove",
    sure: false,
    start:
      /^(?:quita(?:r)?|elimina(?:r)?|desconecta(?:r)?|saca(?:r)?|treu(?:re)?|desconnecta(?:r)?|retire(?:r)?|supprime(?:r)?|enl[èe]ve(?:r)?|d[ée]connecte(?:r)?)\s+/i,
  },
];

/** The verbs after which a kind of company names one: they only ever add. */
const KINDS_AFTER =
  /^(?:add|a[ñn]ad|agreg|conect(?:a|ar)\b|connect(?:a|ar)?\s(?!(?:me|us)\b)|connecte(?:r)?\s|afeg|ajout)/i;

/** Where one thing asked for ends and the next begins. */
const NEXT =
  /\s*(?:[,;]?\s+(?:and|y|e|i|et)\s+(?:then|also|luego|despu[eé]s|tambi[eé]n|despr[eé]s|tamb[eé]|ensuite|puis|aussi)\s+|[,;]?\s+(?:and|y|e|i|et)\s+|[,;]\s*(?:then|luego|despu[eé]s|despr[eé]s|ensuite|puis)\s+|\s+(?:then|luego|despu[eé]s|despr[eé]s|ensuite|puis)\s+|[,;.!?]\s+)/i;

/**
 * Manners and nothing else, in the four languages: "…, please", "…, por
 * favor", "…, si us plau", "…, merci".
 */
const MANNERS =
  /^(?:please|thanks|thank you|now|por favor|porfa|gracias|ya|si us plau|gr[aà]cies|ara|s'il (?:te|vous) pla[iî]t|merci|maintenant)[.!]*$/i;

/** "also", said after the verb: "añade también el banco". */
const ALSO = /^(?:also|too|tambi[eé]n|tamb[eé]|aussi)\s+/i;

/**
 * What else a message asks after the Companies it connects, in words that
 * can only be a request to Iris ("y dime mi saldo", "and show me the
 * menu", "et montre-moi le solde"), or a question: never more of an order
 * ("and an iced tea", "et le menu"), and never a wish for one ("y que me
 * traigan pan": "que" without its accent is no question word).
 */
const ASKS =
  /^(?:(?:tell|show|give|get|find|check|read|look|see|what|whats|what's|how|when|where|which|who|is|are|do|does|can|could|dime|dinos|mu[eé]strame|ens[eé][ñn]ame|mira|consulta|revisa|busca|qué|cuánto|cuánta|cuál|cuándo|dónde|cómo|digues|digue'?m|mostra'?m|ensenya'?m|què|quin|quina|quant|dis-moi|dites-moi|montre-moi|montrez-moi|regarde|v[eé]rifie|quel|quelle|combien|comment)\b|[¿?])|\?\s*$/i;

/** "a company", "another one": the message names nothing. */
const NOTHING =
  /^(?:(?:a|an|another|one|some|new|other|company|companies|something|more)\s*)*$/i;

/** A name as it was said, without what is only manners. */
const tidy = (words: string) =>
  words
    .trim()
    .replace(/[.!?]+$/, "")
    .replace(/[,;]?\s*[?]+$/, "")
    .replace(
      /[,;]?\s+(?:please|too|as well|now|for me|thanks|thank you|por favor|porfa|gracias|tambi[eé]n|si us plau|gr[aà]cies|tamb[eé]|s'il (?:te|vous) pla[iî]t|merci|aussi)$/i,
      "",
    )
    // "… from this conversation", "… de esta conversación".
    .replace(
      /\s+(?:(?:from|to|in)\s+(?:this|the)\s+(?:conversation|chat)|(?:de|a|en)\s+(?:esta|la)\s+conversaci[oó]n|(?:d'|de\s+|a\s+)(?:aquesta|la)\s+conversa|(?:de|[àa])\s+(?:cette|la)\s+conversation)$/i,
      "",
    )
    .trim();

const place = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/** One Company for each place, whichever of its names was matched. */
function distinct(found: Nameable[]): Nameable[] {
  const places = found.map((c) => place(c.url));
  return found.filter((_, i) => places.indexOf(places[i]!) === i);
}

/**
 * The Companies the words begin with ("Lantern and Harborline"), then
 * whatever else is asked ("and show me the menu").
 *
 * With `sure`, a plain word for a kind of company names one too ("the
 * bank"), and so do words of a name ("the noodle place") and a name
 * inside a few first words ("the Lantern restaurant"). Without it only
 * names count, and only when nothing else is asked: anything left over
 * means the message is no request about the Companies. `loose` says a
 * Company was named by words of its name only, which is less certain.
 */
function named(
  words: string,
  pool: readonly Nameable[],
  sure: boolean,
  /** A plain word for a kind of company names one too ("añade el banco"). */
  kinds = false,
  /** What follows can be a request to Iris ("y dime mi saldo"). */
  more = false,
) {
  let loose = false;
  const fit = (text: string) => {
    if (!sure && !kinds) return distinct(namedBy(tidy(text), pool));
    const { found, how } = namedHow(tidy(text), pool);
    if (!sure && how === "words") return [];
    if (found.length && how === "words") loose = true;
    return distinct(found);
  };
  // One name can hold an "and": everything said, as one name, comes first.
  const whole = fit(words);
  if (whole.length === 1) return { companies: whole, rest: "", loose };
  loose = false;
  const companies: Nameable[] = [];
  // A name typed with a typo among others ("Junipr and Lantern"), after
  // words only ever meant for this: asked about, the others connected.
  let near: Nameable | undefined;
  let left = words;
  while (left.trim()) {
    const next = NEXT.exec(left);
    const first = next ? left.slice(0, next.index) : left;
    let fits = fit(first);
    if (
      !fits.length &&
      !companies.length &&
      sure &&
      first.trim().split(/\s+/).length <= 4
    )
      fits = distinct(namedIn(first, pool));
    const typo =
      !fits.length && sure && !near && first.trim().split(/\s+/).length <= 4
        ? nearlyNamed(tidy(first), pool)
        : undefined;
    if (typo) {
      near = typo;
      left = next ? left.slice(next.index + next[0].length) : "";
      continue;
    }
    if (!fits.length) break;
    if (fits.length > 1) return { which: fits };
    const one = fits[0]!;
    if (!companies.some((c) => place(c.url) === place(one.url)))
      companies.push(one);
    left = next ? left.slice(next.index + next[0].length) : "";
  }
  // "…, please" asks for nothing else.
  const rest = MANNERS.test(tidy(left)) || !tidy(left) ? "" : left.trim();
  return companies.length && (sure || !rest || (more && ASKS.test(rest)))
    ? { companies, rest, loose, ...(near ? { near } : {}) }
    : undefined;
}

/** The first word of some words, without the brackets or stop around it. */
const firstWord = (words: string) =>
  /^<?(\S+?)>?[.!?,;]*(?=\s|$)/.exec(words.trim());

/**
 * A host as a person types one: "shop.example", "shop.example:8443/menu",
 * "127.0.0.1:8080". Not "e.g" or "i.e": a name ends in two letters or more.
 */
const HOST =
  /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/i;

/**
 * Whether the words begin with an address, or with what is written as one
 * ("javascript:…", "file:///…"): it is read as an address and nothing else,
 * never for a name it holds ("https://bank.example" is no bank of the catalog's).
 */
const addressFirst = (words: string) => {
  const token = firstWord(words)?.[1] ?? "";
  return /^[a-z][a-z0-9+.-]*:\S/i.test(token) || HOST.test(token);
};

/**
 * An address the User typed after "connect with" ("connect to
 * https://shop.example", "connect with shop.example"), as the page's own
 * field for an address takes it, and what else the message asks. Only
 * the User's words are read here, and only an address said as one:
 * discovery then says whether there is a Company there. A name is never
 * made into one.
 */
function typedAddress(words: string) {
  const said = firstWord(words);
  const token = said?.[1] ?? "";
  const full = /^https?:\/\//i.test(token)
    ? token
    : HOST.test(token)
      ? `https://${token}`
      : undefined;
  if (!full) return undefined;
  let url: URL;
  try {
    url = new URL(full);
  } catch {
    return undefined;
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    return undefined;
  const after = words.trim().slice(said![0].length);
  // What else is asked, in the User's words, as after a name.
  const rest = after
    .replace(/^\s*(?:[,;]\s*)?(?:and\s+then|and\s+also|and|then)?\s*/i, "")
    .trim();
  return {
    company: { url: url.href.replace(/\/$/, ""), name: url.host },
    rest: /^(?:please|thanks|thank you|now|por favor|si us plau|s'il (?:te|vous) pla[iî]t)?[.!]*$/i.test(
      rest,
    )
      ? ""
      : rest,
  };
}

/** The Companies a request can name: the conversation's, then the catalog's. */
export type Known = {
  connected: readonly Nameable[];
  catalog: readonly Nameable[];
};

/**
 * Every Company a name is looked for among, once each. A connected Company
 * of the catalog's goes by its own name, and by the catalog's name and words for
 * it as well.
 */
export function namePool(known: Known): Nameable[] {
  const catalogAt = (url: string) =>
    known.catalog.find((c) => place(c.url) === place(url));
  return [
    ...known.connected.map((c) => {
      const listed = catalogAt(c.url);
      return listed
        ? {
            ...c,
            alias: listed.name,
            ...(listed.words ? { words: listed.words } : {}),
          }
        : c;
    }),
    ...known.catalog.filter(
      (c) => !known.connected.some((own) => place(own.url) === place(c.url)),
    ),
  ];
}

/**
 * What the message asks about the conversation's Companies, if it does.
 * `connected` are the conversation's Companies, each by its own name, and
 * `catalog` the catalog's. A name is looked for among all of them. Whether the
 * Company named can be connected, or removed, is for the caller to say.
 */
export function connectCommand(
  message: string,
  known: Known,
): ConnectCommand | undefined {
  const text = message.trim().replace(polite(), "");
  const pool = namePool(known);
  // An address the User typed: connected as the page's field for an
  // address connects it, by discovery. One of the Companies it knows goes
  // by its own name.
  const byAddress = (
    address: NonNullable<ReturnType<typeof typedAddress>>,
    sure: boolean,
  ): ConnectCommand => ({
    verb: "connect",
    sure,
    companies: [
      pool.find((c) => place(c.url) === place(address.company.url)) ??
        address.company,
    ],
    rest: address.rest,
  });
  // A message that is an address and nothing more: it can't be about an
  // order, and is only ever meant for this.
  const alone = addressFirst(text) ? typedAddress(text) : undefined;
  if (alone && !alone.rest) return byAddress(alone, true);
  for (const { verb, sure, start, addresses } of WORDINGS) {
    const begins = start.exec(text);
    if (!begins) continue;
    const words = text.slice(begins[0].length).replace(ALSO, "");
    // After words for connecting, an address is read as an address, never
    // for a name in it.
    if (verb === "connect" && (sure || addresses) && addressFirst(words)) {
      const address = typedAddress(words);
      if (address) return byAddress(address, sure);
      const said = tidy(firstWord(words)?.[1] ?? "");
      return { verb, sure, unknown: said.slice(0, 80) };
    }
    // "add the bank": after a verb that only ever adds, the plain word for
    // a kind of company names one. Never after "connect me to", which is
    // also said of a person ("connect me to the restaurant").
    const kinds =
      verb === "connect" &&
      !sure &&
      KINDS_AFTER.test(begins[0].replace(/^(?:also\s+)/i, ""));
    const found = named(words, pool, sure, kinds, verb === "connect");
    if (found && "which" in found) return { verb, sure, which: found.which };
    if (found)
      return {
        verb,
        // A removal named by words of a name only is asked about first.
        sure: sure && !(verb === "remove" && found.loose),
        companies: found.companies,
        rest: found.rest,
        ...(verb === "connect" && found.near ? { near: found.near } : {}),
      };
    if (!sure) continue;
    const said = tidy(words.split(NEXT)[0] ?? "");
    return unknownName(verb, sure, said, pool);
  }
  // "Harborline too": a Company's name and nothing else.
  const too = /^(.+?)\s+(?:too|as well)[.!]?$/i.exec(text);
  const also = too ? distinct(namedBy(tidy(too[1]!), pool)) : [];
  if (also.length === 1)
    return { verb: "connect", sure: false, companies: also, rest: "" };
  return slipped(text, known);
}

/**
 * Whether the User's own words ask for this Company: they name it, by its
 * name ("Lantern", "Harborline Bank") or with a slip in it ("Lanturn");
 * or ask to connect it, as the typed command reads them ("add the bank",
 * "ajoute la banque", "conectate cn fernwik"), or with a word for
 * connecting, in any of the four languages and with a slip in it, and a
 * word for it ("¿me conectas con el de los noodles?"). A plain word for
 * what it is or sells in any other message ("my restaurant budget", "mi
 * cuenta del banco") only says what the message is about: that asks for
 * no Company, and none is connected for it, only offered.
 */
export function askedInWords(
  text: string,
  company: Nameable,
  known: Known,
): boolean {
  const at = place(company.url);
  if (pointsAt(text, company) === "name" || nearlyNamed(text, [company]))
    return true;
  if (saysConnect(text) && mentions(text, company)) return true;
  const command = connectCommand(text, known);
  if (command?.verb !== "connect") return false;
  return (
    ("companies" in command &&
      command.companies.some((c) => place(c.url) === at)) ||
    ("near" in command && !!command.near && place(command.near.url) === at)
  );
}

/**
 * A word for connecting anywhere in the words, as `slipped` reads the
 * command word ("conectas", "connecter", "afegeix"), never another verb
 * as near ("contacta").
 */
const saysConnect = (text: string) =>
  plain(text)
    .split(" ")
    .some(
      (word) =>
        word.length >= 5 &&
        !OTHER_VERBS.has(word) &&
        within(word, CONNECT_VERBS, word.length >= 8 ? 2 : 1),
    );

/**
 * The verbs a request to connect a Company begins with, in English,
 * Spanish, Catalan and French, as `plain` leaves them: what a slip in the
 * command word is measured against.
 */
const CONNECT_VERBS = `connect conecta conectate conectame conectar conectarte
  connecta connectat connectam connectar connecte connecter afegeix afegir
  ajoute ajouter anade anadir agrega agregar`
  .split(/\s+/)
  .filter(Boolean);
/**
 * Other real verbs, in each language, as near a connect word as a slip:
 * "contacta con Harborline" asks to contact it, never to connect it. A
 * word here is never read as a slip of one above.
 */
const NOT_CONNECT: Record<"en" | "es" | "ca" | "fr", string> = {
  en: "contact contacts correct collect connote convert",
  es: "contacta contactar contactame contesta contestar contestame comenta comentar conoce conocer",
  ca: "contacta contactar contactam contesta contestar comenta comentar coneix",
  fr: "contacte contacter conteste contester commente commenter ajuste ajuster",
};
const OTHER_VERBS = new Set(
  Object.values(NOT_CONNECT).flatMap((list) => list.split(" ")),
);
/** The words that may come between such a verb and the name. */
const CONNECT_LINKS = "with to con a amb avec me te moi toi".split(" ");

/** A word within `most` slips of one of `list` (`typoDistance`). */
const within = (word: string, list: readonly string[], most: number) =>
  list.some(
    (w) =>
      Math.abs(word.length - w.length) <= most && typoDistance(word, w) <= most,
  );

/**
 * "conectate cn fernwik": a request to connect one of the catalog's
 * Companies, with a slip in the command word, the word after it or the
 * name, which no wording above reads. The name is matched as a name
 * typed with a typo is (`nearlyNamed`), or spelt right, against the
 * catalog's Companies that aren't connected, by their names and words.
 * It is a guess, so the caller asks and connects nothing until the User
 * says yes. Nothing but a name may follow: "añade dos gyozas" is an order.
 */
function slipped(text: string, known: Known): ConnectCommand | undefined {
  const [verb = "", ...after] = plain(tidy(text)).split(" ").filter(Boolean);
  if (
    verb.length < 5 ||
    OTHER_VERBS.has(verb) ||
    !within(verb, CONNECT_VERBS, verb.length >= 8 ? 2 : 1)
  )
    return undefined;
  let words = after;
  while (words.length > 1 && within(words[0]!, CONNECT_LINKS, 1))
    words = words.slice(1);
  const said = words.join(" ");
  if (!said || words.length > 3) return undefined;
  const pool = known.catalog.filter(
    (c) => !known.connected.some((own) => place(own.url) === place(c.url)),
  );
  const spelt = distinct(namedBy(said, pool));
  const near = spelt.length === 1 ? spelt[0] : nearlyNamed(said, pool);
  return near
    ? { verb: "connect", sure: false, unknown: said, near }
    : undefined;
}

/**
 * The same request, when a model read it from the User's message, in
 * whatever language it was written, and gives the Company's name alone
 * (`companies-tool.ts`). The name is matched as it is after "connect
 * with", against the same Companies and nothing else, and has to be all
 * that is given: a name and something more names nothing. A removal is
 * never `sure`, so Iris asks the User before it removes anything, as for
 * "remove …": the model's reading of the message is no confirmation.
 */
export function namedCommand(
  verb: "connect" | "remove",
  name: string,
  known: Known,
): ConnectCommand {
  const sure = verb === "connect";
  // A model's words are never an address, nor a name read out of one.
  if (addressFirst(name)) {
    const said = tidy(name);
    return { verb, sure, unknown: said.slice(0, 80) };
  }
  const found = named(name, namePool(known), true);
  if (found && "which" in found) return { verb, sure, which: found.which };
  if (found && !found.rest)
    return { verb, sure, companies: found.companies, rest: "" };
  return unknownName(verb, sure, tidy(name), namePool(known));
}

/** Words that name no Company, and the one they are a typo of, if one. */
function unknownName(
  verb: "connect" | "remove",
  sure: boolean,
  said: string,
  pool: readonly Nameable[],
): ConnectCommand {
  if (NOTHING.test(said)) return { verb, sure, unknown: "" };
  const near =
    said.split(/\s+/).length <= 4 ? nearlyNamed(said, pool) : undefined;
  return {
    verb,
    sure,
    unknown: said.slice(0, 80),
    ...(near ? { near } : {}),
  };
}
