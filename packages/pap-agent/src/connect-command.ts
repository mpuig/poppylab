/**
 * A request to connect a Company to the conversation or remove one, as
 * the agent's code carries it out (`company-commands.ts`). Whether the
 * User's message asks for one is the reading's to say, in any language
 * (`message-reading.ts`); nothing here reads what a message means.
 *
 * What is left here is structural: the shape of an address the User typed
 * (`typedAddress`), and a Company's name matched exactly against the
 * Companies given, for the name a model gives `connect_company`
 * (`namedCommand`). A name is never turned into an address.
 *
 * Plain data and no I/O.
 */
import { namedBy, type Nameable } from "./company-names";

export type ConnectCommand = {
  verb: "connect" | "remove";
  /**
   * The User confirmed it, with Iris's button or their answer to Iris's
   * question about it. A removal that isn't is asked about first.
   */
  sure: boolean;
} & (
  | {
      /** The Companies to connect or remove, in order. */
      companies: Nameable[];
      /** What else the message asks for, in the User's words, or "". */
      rest: string;
      /**
       * A Company the User's words don't name exactly: offered, never
       * connected, with the rest of the message waiting on the answer.
       */
      offer?: Nameable;
    }
  /** A name that fits several Companies: the User is asked which. */
  | { which: Nameable[] }
  /** The words name none; "" when nothing at all. */
  | { unknown: string }
);

/**
 * A host as a person types one: "shop.example", "shop.example:8443/menu",
 * "127.0.0.1:8080". Not "e.g" or "i.e": a name ends in two letters or more.
 */
const HOST =
  /^(?:[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/i;

/**
 * The Company at an address the User typed ("https://shop.example",
 * "shop.example"), as the page's own field for an address takes it: by
 * its shape alone, one web address of http or https with no user name or
 * password in it. Discovery then says whether a Company is there.
 */
export function typedAddress(token: string): Nameable | undefined {
  // The brackets or the stop a sentence puts around it are no part of it.
  const said = token
    .trim()
    .replace(/[.,;:!?)]+$/, "")
    .replace(/^[<(]|>$/g, "");
  if (!said || /\s/.test(said)) return undefined;
  const full = /^https?:\/\//i.test(said)
    ? said
    : HOST.test(said)
      ? `https://${said}`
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
  return { url: url.href.replace(/\/$/, ""), name: url.host };
}

/** The Companies a request can name: the conversation's, then the catalog's. */
export type Known = {
  connected: readonly Nameable[];
  catalog: readonly Nameable[];
};

const place = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};

/**
 * Every Company a name is looked for among, once each. A connected Company
 * of the catalog's goes by its own name, and by the catalog's name for it
 * as well.
 */
export function namePool(known: Known): Nameable[] {
  const catalogAt = (url: string) =>
    known.catalog.find((c) => place(c.url) === place(url));
  return [
    ...known.connected.map((c) => {
      const listed = catalogAt(c.url);
      return listed ? { ...c, alias: listed.name } : c;
    }),
    ...known.catalog.filter(
      (c) => !known.connected.some((own) => place(own.url) === place(c.url)),
    ),
  ];
}

/**
 * The request a model makes with `connect_company`, by a Company's name
 * alone (`companies-tool.ts`): the name has to be one of the Companies
 * given, exactly (`namedBy`), and is never an address. A removal is never
 * `sure`, so Iris asks the User before it removes anything: the model's
 * reading of the message is no confirmation.
 */
export function namedCommand(
  verb: "connect" | "remove",
  name: string,
  known: Known,
): ConnectCommand {
  // The tool already bounds input to 120 characters. Never match a
  // truncated prefix: the discarded suffix may identify another origin.
  const said = name.trim();
  const found = namedBy(said, namePool(known)).filter(
    (c, i, all) => all.findIndex((o) => place(o.url) === place(c.url)) === i,
  );
  if (found.length > 1) return { verb, sure: false, which: found };
  if (found.length === 1)
    return { verb, sure: verb === "connect", companies: found, rest: "" };
  return { verb, sure: false, unknown: said };
}
