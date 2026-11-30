/**
 * The Companies a person names in their own words: "Lantern", "Harborline
 * Bank", and after "connect with", "the bank" or "the noodle place". A
 * Company is matched by its name and by the words its name begins with. A
 * few plain words listed for it ("bank", "restaurant") say what kind of
 * company it is, and any word of its name ("noodle", "bar") can stand for
 * it: they name it only where the caller says the words can mean nothing
 * else, since "remove the noodles" and "leave the restaurant" are also
 * said to a Company about an order. A name is only ever matched against
 * the Companies given: nothing here turns words into an address.
 *
 * Words are read without case, accents or punctuation, a plural as its
 * singular ("the noodles bar" is "the noodle bar"), and without the
 * articles of the four languages the agent speaks ("the", "el", "l'",
 * "la"), so "el banco" and "la aerolínea" are the kind words "banco" and
 * "aerolínea".
 *
 * Plain data and no I/O.
 */

/** A Company that can be named: where it is, its name, and words for it. */
export type Nameable = {
  url: string;
  name: string;
  /** Another name it goes by: the catalog's, for one of the catalog's Companies. */
  alias?: string;
  /** Plain words for the kind of company it is: "bank", "airline". */
  words?: readonly string[];
};

/** Words in lower case, without accents or punctuation, singly spaced. */
export const plain = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/&/g, " and ")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * One word as its singular, by the plainest rules of each language: what
 * ends in "ies" ends in "y", "es" goes after "ss", "sh", "ch" and "x"
 * ("dishes"), and a last "s" goes ("noodles", "bancos", "aerolíneas",
 * "banques"). Both sides of a match go through it, so a word it gets wrong
 * still matches itself.
 */
export function singular(word: string): string {
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (/(?:sses|shes|ches|xes)$/.test(word)) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss"))
    return word.slice(0, -1);
  return word;
}

const wordSet = (list: string) =>
  new Set(
    list
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(singular),
  );

/**
 * The words of a text, as names are matched: plain, each as its singular,
 * and an elided article apart from its word ("l'aerolínia", "d'électricité").
 * A possessive names its owner ("Harborline's rates" is Harborline's);
 * with `owners` false it is kept as it was said, and no plural either, so
 * "the bank's hours" says "banks" and points at no kind of company.
 */
const tokens = (text: string, owners = true) =>
  text
    .replace(/(^|[^\p{L}])([ld])['’](?=\p{L})/giu, "$1$2 ")
    .split(/\s+/)
    .flatMap((word) => {
      const possessive = /\p{L}['’]s\P{L}*$/iu.test(word);
      if (possessive && !owners) return plain(word).split(" ").filter(Boolean);
      return plain(possessive ? word.replace(/['’]s(\P{L}*)$/iu, "$1") : word)
        .split(" ")
        .filter(Boolean)
        .map(singular);
    });

/** Articles and possessives, which say nothing about which Company is meant. */
const ARTICLES = wordSet(`the a an my our,
  el la los las lo un una mi mis nuestro nuestra,
  els les l meu meva,
  le des du mon ma mes notre`);

/** The words without the articles they begin with, as one phrase. */
const bare = (words: readonly string[]) => {
  let start = 0;
  while (start < words.length && ARTICLES.has(words[start]!)) start++;
  return words.slice(start).join(" ");
};

/** A text as a name is matched: "The Noodles Bar" is "noodle bar". */
const said = (text: string) => bare(tokens(text));

/**
 * Words around a Company's name or the words for it that change nothing
 * about which Company is meant ("the one with the noodles", "la de los
 * noodles", "the noodle place"), in the four languages.
 */
const FILLER = wordSet(`the a an my our your one ones that this with of for
    at from called named and place spot shop store company business,
  el la los las lo un una uno mi mis tu nuestro nuestra de del que con al y
    llamada llamado sitio lugar tienda empresa compania,
  els les l meu meva dels d amb i anomenada anomenat lloc botiga
    companyia,
  le des du mon ma mes notre celle celui qui avec au et appelee nommee
    endroit boutique magasin entreprise societe`);

/** A name that is a host: what a Company not read yet goes by. */
const isHost = (name: string) => /^\S+\.\S+$/.test(name.trim());

/** A Company's names: its own, and the catalog's for it. */
const names = (company: Nameable) =>
  [company.name, company.alias ?? ""].filter((name) => said(name));

/** The same, as they are said in full. */
const wholeNames = (company: Nameable) => names(company).map(said);

/**
 * The ways to say a Company's name: in full, or by the words it begins
 * with ("Lantern", "Lantern Noodle"). A Company that hasn't been read yet
 * goes by its host, and a host is only said in full: the first label of
 * "noodles.localhost" is no name for it.
 */
const nameWays = (company: Nameable) =>
  names(company).flatMap((name) => {
    const whole = said(name);
    if (isHost(name)) return [whole];
    const words = whole.split(" ");
    return words.map((_, i) => words.slice(0, i + 1).join(" "));
  });

/** The plain words listed for the kind of company it is. */
const kindWays = (company: Nameable) =>
  (company.words ?? []).map(said).filter(Boolean);

/**
 * The words of a Company's names, each of which can stand for it after
 * "connect with": "noodle", "bar", "harborline". Not a host's, and none
 * that changes nothing (`FILLER`).
 */
const nameWords = (company: Nameable) =>
  new Set(
    names(company)
      .filter((name) => !isHost(name))
      .flatMap((name) => tokens(name))
      .filter((word) => !FILLER.has(word)),
  );

/**
 * The Companies these words are the name of, and nothing more than the
 * name: "Lantern" names Lantern Noodle Bar, "Lantern's opening hours"
 * none, and "the restaurant" none either, since that is no name. A name
 * said in full is that Company alone, though another's name begins with
 * the same words.
 */
export function namedBy<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const words = said(text);
  if (!words) return [];
  const whole = companies.filter((c) => wholeNames(c).includes(words));
  return whole.length
    ? whole
    : companies.filter((c) => nameWays(c).includes(words));
}

/**
 * The Companies these words are the whole name of, and no shorter way of
 * saying it: "Yes Please Pay" is named by those three words, never by "yes".
 */
export function namedFully<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const words = said(text);
  return words ? companies.filter((c) => wholeNames(c).includes(words)) : [];
}

/**
 * The same, and for words that are no name, the Companies of the kind the
 * words say ("the bank", "el banco", "la aerolínea"); else the Companies
 * whose names hold every word said, with the words that change nothing
 * left out ("the noodle place", "la de los noodles"). Several when the
 * words fit several as well, for the caller to ask which. Only for words
 * that can mean nothing but a Company, such as those after "connect with".
 */
export function namedPlainly<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  return namedHow(text, companies).found;
}

/**
 * The same, and how the words named them: by a name, by the kind of
 * company, or by words of a name only (`words`), which a caller that
 * acts on less certain words can ask about first.
 */
export function namedHow<T extends Nameable>(
  text: string,
  companies: readonly T[],
): { found: T[]; how: "name" | "kind" | "words" } {
  const byName = namedBy(text, companies);
  if (byName.length) return { found: byName, how: "name" };
  const words = said(text);
  const byKind = words
    ? companies.filter((c) => kindWays(c).includes(words))
    : [];
  if (byKind.length) return { found: byKind, how: "kind" };
  const meant = tokens(text).filter((word) => !FILLER.has(word));
  return {
    found: meant.length
      ? companies.filter((c) => {
          const own = nameWords(c);
          return meant.every((word) => own.has(word));
        })
      : [],
    how: "words",
  };
}

/**
 * The words of a text, spaced at both ends, to find whole words in: a name
 * with a possessive's owner ("Lantern's menu"), a kind word without it
 * ("the bank's hours" is no bank).
 */
const within = (text: string) => {
  const named = ` ${tokens(text).join(" ")} `;
  const kinds = ` ${tokens(text, false).join(" ")} `;
  return {
    name: (way: string) => named.includes(` ${way} `),
    kind: (way: string) => kinds.includes(` ${way} `),
  };
};

/**
 * Whether a text holds a phrase as whole words, read as names are (case,
 * accents, plurals and the articles before it aside): "la del banco, por
 * favor" holds "banco", "the travel one" holds "travel".
 */
export const holds = (text: string, phrase: string) => {
  const way = said(phrase);
  return !!way && within(text).kind(way);
};

/**
 * The Companies named somewhere in these words, as whole words: "Lantern
 * or the bank" names two. A Company's name wins over a plain word for
 * another: "Harborline Bank" names one bank, not every one. Like
 * `namedPlainly`, only for words that can mean nothing but a Company.
 */
export function namedIn<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const has = within(text);
  const byName = companies.filter((c) => nameWays(c).some(has.name));
  return byName.length
    ? byName
    : companies.filter((c) => kindWays(c).some(has.kind));
}

/**
 * How a request points at one Company, as whole words anywhere in it: by
 * its name ("what's new at Lantern"), by a plain word for its kind ("my
 * bank accounts", "la banque"), or not at all. For weighing which Company
 * a request is for (`routing.ts`), never for naming one in a command. A
 * single word of a name doesn't count here ("noodles", "air", "power"):
 * that is what a request says about what a Company sells.
 */
export function pointsAt(
  text: string,
  company: Nameable,
  /** Only its whole names count: a Company that isn't the catalog's. */
  whole = false,
): "name" | "kind" | undefined {
  const has = within(text);
  if ((whole ? wholeNames(company) : nameWays(company)).some(has.name))
    return "name";
  return kindWays(company).some(has.kind) ? "kind" : undefined;
}

/**
 * Whether a text points at a Company in any way at all, as whole words:
 * by a name, by a plain word for its kind, or by one word of its name
 * ("los noodles", "the bank"). Only for words that already say what is to
 * be done with a Company, such as connecting it.
 */
export function mentions(text: string, company: Nameable): boolean {
  if (pointsAt(text, company)) return true;
  const has = within(text);
  return [...nameWords(company)].some(
    (word) => word.length >= 4 && has.name(word),
  );
}

/**
 * How many letters differ between two words: one added, left out, changed,
 * or two side by side swapped ("junipr", "harbrline", "lnatern").
 */
export function typoDistance(a: string, b: string): number {
  const rows = [...Array(a.length + 1)].map((_, i) =>
    [...Array(b.length + 1)].map((_, j) => (i === 0 ? j : j === 0 ? i : 0)),
  );
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        rows[i - 1]![j]! + 1,
        rows[i]![j - 1]! + 1,
        rows[i - 1]![j - 1]! + cost,
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = best;
    }
  return rows[a.length]![b.length]!;
}

/**
 * The Company a word is a typo of: the word a Company's name begins with
 * ("Juniper", "Harborline"), which is what a person types for it, with a
 * letter or two wrong. One letter in a name word of seven letters or
 * more, two in one of eight or more: a shorter one ("Stripe") is too near
 * plain words ("strip", "strike"). Never a word spelt right, which is for
 * `namedBy`. Only one Company can fit: a word near two names is no typo
 * of either, and the caller keeps its list.
 */
export function nearlyNamed<T extends Nameable>(
  text: string,
  companies: readonly T[],
  /** The words are that name and nothing else ("the junipr"). */
  only = false,
): T | undefined {
  const typed = tokens(text).filter((word) => !FILLER.has(word));
  if (only && typed.length !== 1) return undefined;
  return slipOf(typed, companies);
}

/** The one Company one of these words is a slip of, by `nearlyNamed`'s rule. */
function slipOf<T extends Nameable>(
  typed: readonly string[],
  companies: readonly T[],
): T | undefined {
  const fits = companies.filter((company) =>
    firstWords(company).some(
      (first) =>
        first.length >= 7 && typed.some((word) => slipped(word, first)),
    ),
  );
  return fits.length === 1 ? fits[0] : undefined;
}

/** The words a Company's names begin with: what a person types for it. */
const firstWords = (company: Nameable) =>
  names(company)
    .filter((name) => !isHost(name))
    .map((name) => tokens(name)[0] ?? "");

/** A word a letter or two from a name's first word, as `nearlyNamed` reads it. */
const slipped = (word: string, first: string) => {
  const apart = typoDistance(word, first);
  return (
    apart > 0 &&
    Math.abs(word.length - first.length) <= 2 &&
    apart <= (first.length >= 8 ? 2 : 1)
  );
};

/**
 * The Company a word somewhere in a sentence is a slip of ("k tengo pa
 * comer en lanter", "¿qué vuelos tiene nortwind?"), by the same rule as
 * a name typed alone (`nearlyNamed`), with what a sentence holds besides
 * kept out: a word of five letters or fewer, a common word (`common`, a
 * word of the agent's languages), a word of any Company's name as it is
 * spelt (`taken`), and a word that is the whole name with more after it,
 * which is another word made from it ("lanterne", "lanterna"). Only one
 * Company can fit. A guess, for the caller to ask about.
 */
export function slipIn<T extends Nameable>(
  text: string,
  companies: readonly T[],
  common: (word: string) => boolean,
  taken: readonly Nameable[],
): T | undefined {
  const spelt = new Set(taken.flatMap((c) => [...nameWords(c)]));
  const firsts = companies.flatMap(firstWords);
  // Common words as typed, before a plural is read off them ("gracias").
  const commonly = new Set(
    plain(text)
      .split(" ")
      .filter((word) => word && common(word))
      .map(singular),
  );
  const typed = tokens(text).filter(
    (word) =>
      word.length > 5 &&
      !FILLER.has(word) &&
      !spelt.has(word) &&
      !common(word) &&
      !commonly.has(word) &&
      !firsts.some(
        (first) => word.length > first.length && word.startsWith(first),
      ),
  );
  return typed.length ? slipOf(typed, companies) : undefined;
}

/**
 * The Companies a person names in answer to "Which company is this for?":
 * a name alone, or said as an answer ("for Lantern", "it's Harborline,
 * please"). Only a name counts (`namedBy`). One Company is the answer;
 * several mean the name fits more than one, and the caller asks again;
 * none means the message is no answer.
 */
export function answeredWith<T extends Nameable>(
  text: string,
  companies: readonly T[],
): T[] {
  const words = plain(text)
    .replace(/^(?:it is|its|that is|thats|this is|this one is) /, "")
    .replace(/^(?:for|at|to|with|use|ask) /, "")
    .replace(/ (?:please|thanks|thank you)$/, "");
  return namedBy(words, companies);
}
