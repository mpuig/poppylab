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
  /** Another name it goes by: the lab's, for one of the lab's Companies. */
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
 * A possessive is no plural: "the bank's hours" says "banks", as it always
 * did, and names no bank.
 */
const tokens = (text: string) =>
  text
    .replace(/(^|[^\p{L}])([ld])['’](?=\p{L})/giu, "$1$2 ")
    .split(/\s+/)
    .flatMap((word) => {
      const words = plain(word).split(" ").filter(Boolean);
      return /\p{L}['’]s\P{L}*$/iu.test(word) ? words : words.map(singular);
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

/** A Company's names: its own, and the lab's for it. */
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
      .flatMap(tokens)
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

/** The words of a text, spaced at both ends, to find whole words in. */
const within = (text: string) => {
  const spaced = ` ${tokens(text).join(" ")} `;
  return (way: string) => spaced.includes(` ${way} `);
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
  const byName = companies.filter((c) => nameWays(c).some(has));
  return byName.length
    ? byName
    : companies.filter((c) => kindWays(c).some(has));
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
): "name" | "kind" | undefined {
  const has = within(text);
  if (nameWays(company).some(has)) return "name";
  return kindWays(company).some(has) ? "kind" : undefined;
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
