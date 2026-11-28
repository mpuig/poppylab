/**
 * What the User asks of their sign-ins in so many words, typed in the
 * chat: "sign out of Harborline", "sign in to Lantern", "request change
 * permission", "dame acceso a mis transacciones". The agent asks before
 * any of them: a sign-out revokes the access the User gave and takes back
 * what was read with it, and a sign-in or a new consent opens the
 * Company's own page, which only the User's browser or app can open.
 * Only the User's message is read here, as for `connect-command.ts`.
 *
 * In the languages the agent speaks: English, Spanish, Catalan and
 * French, read as `plain` leaves them (no accents or apostrophes). A
 * sign-in or sign-out counts only when nothing but a connected Company's
 * name follows it, or nothing at all: "sign in to see my balances" is a
 * request to a Company, and goes on as one. A request for change
 * permission or for access is never one, so what follows it only says
 * which Company, if it names one.
 *
 * Plain data and no I/O.
 */
import { namedIn, namedPlainly, plain, type Nameable } from "./company-names";

export type AccountCommand = {
  /**
   * `signin`, `signout`; `write`: ask for change permission; `access`:
   * ask for the access a request needs (a sign-in, or more of it).
   */
  verb: "signin" | "signout" | "write" | "access";
  /** The Companies the words name: none when they name none. */
  named: Nameable[];
};

/** Manners, and "can you", "I want to", before the words that count. */
const MANNERS = new RegExp(
  `^(?:(?:${[
    "hey",
    "hi",
    "hola",
    "ok",
    "okay",
    "vale",
    "dacord",
    "daccord",
    "please",
    "por favor",
    "si us plau",
    "sil te plait",
    "sil vous plait",
    "can you",
    "could you",
    "would you",
    "will you",
    "id like to",
    "i would like to",
    "i want to",
    "let me",
    "quiero",
    "puedes",
    "podrias",
    "vull",
    "pots",
    "podries",
    "je veux",
    "peux tu",
    "pouvez vous",
  ].join("|")}) )*`,
);

/** Where, after the verb: "at", "en", "a", "chez". */
const AT = "(?: (?:of|from|at|to|with|into|for|en|de|del|a|al|au|chez|du))?";

const WORDINGS: Array<{ verb: AccountCommand["verb"]; start: RegExp }> = [
  {
    verb: "signout",
    start: new RegExp(
      `^(?:(?:sign|log) ?(?:out|off)|(?:cierra|cerrar) (?:la )?sesion|(?:tanca|tancar) (?:la )?sessio|(?:deconnecte|deconnectez) moi|(?:me|se) deconnecter)${AT}\\b`,
    ),
  },
  {
    verb: "signin",
    start: new RegExp(
      `^(?:(?:sign|log) ?in|(?:inicia|iniciar) (?:la )?(?:sesion|sessio)|(?:connecte|connectez) moi|(?:me|se) connecter)${AT}\\b`,
    ),
  },
  {
    verb: "write",
    start: new RegExp(
      `^(?:${[
        // English
        "(?:request|ask for|ask|get|give me)(?: the)? changes? permissions?",
        "(?:request|ask for|get)(?: the)? permissions? to (?:make|propose) changes",
        // Spanish
        "(?:pide|pideme|pedir|solicita|solicitar|dame)(?: el| los)? permisos? (?:de|para) (?:hacer |proponer )?cambios",
        // Catalan
        "(?:demana|demanar|demanam|sollicita|sollicitar|donam)(?: el| els)? permis(?:os)? (?:de|per|per a) (?:fer |proposar )?canvis",
        // French
        "(?:demande|demander|demandez|donne moi|donnez moi)(?: la| l)? ?(?:permission|autorisation) (?:de|pour) (?:faire des |proposer des )?(?:changements|modifications|modifier)",
      ].join("|")})\\b`,
    ),
  },
  {
    verb: "access",
    start: new RegExp(
      `^(?:${[
        "(?:give|grant)(?: me| you)? access",
        "(?:request|ask for|get)(?: the)? access",
        "(?:dame|dar|pide|pedir|solicita|solicitar)(?: el)? acceso",
        "(?:donam|dona|demana|demanar)(?: l)? ?acces",
        "(?:donne moi|donnez moi|demande|demander|demandez)(?: l)? ?acces",
      ].join("|")})\\b`,
    ),
  },
];

/** What the message asks of the User's sign-ins, if it does. */
export function accountCommand(
  message: string,
  connected: readonly Nameable[],
): AccountCommand | undefined {
  if (message.length > 200) return undefined;
  const text = plain(message).replace(MANNERS, "");
  for (const { verb, start } of WORDINGS) {
    const begins = start.exec(text);
    if (!begins) continue;
    const rest = text
      .slice(begins[0].length)
      .replace(
        /(?: (?:please|now|for me|por favor|ahora|si us plau|ara|sil te plait|sil vous plait|maintenant))+$/,
        "",
      )
      .trim();
    if (verb === "write" || verb === "access")
      return { verb, named: rest ? namedIn(rest, connected) : [] };
    if (!rest || /^(?:please|now)$/.test(rest)) return { verb, named: [] };
    const named = namedPlainly(rest, connected);
    return named.length ? { verb, named } : undefined;
  }
  return undefined;
}
