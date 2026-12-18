/**
 * The lab's addresses in local development (plain HTTP, development only):
 * the playground on `localhost:3000` (`RESERVED_LOCAL_PORTS.playground`) and
 * each Company in `LAB_COMPANIES` on its own `*.localhost` name and port
 * (4100–4500 for the built-in five; 4600 and 4700 are reserved for voice and
 * directory, so new Companies start at 4800 via `nextFreeCompanyPort()`).
 *
 * `POPPY_LOCAL_PORT_OFFSET` moves every port by the same number, so a
 * second set of the lab's servers can run beside a developer's own: the
 * browser scenario (`pnpm e2e`) runs on 23000 and 24100+. The playground's
 * page bundles get the same number from `next.config.ts`.
 */
import {
  LAB_COMPANIES,
  RESERVED_LOCAL_PORTS,
  type LabCompanyId,
} from "./companies.ts";

function portOffset() {
  let raw: string | undefined;
  try {
    // Written out in full, so a bundler can put the value in its place;
    // a runtime without `process` has no offset.
    raw = process.env.POPPY_LOCAL_PORT_OFFSET;
  } catch {
    raw = undefined;
  }
  if (!raw) return 0;
  const offset = Number(raw);
  if (!Number.isInteger(offset) || offset < 0 || offset > 60000)
    throw new Error(
      "Invalid POPPY_LOCAL_PORT_OFFSET: use a whole number from 0 to 60000",
    );
  return offset;
}
const offset = portOffset();
const at = (host: string, port: number) => `http://${host}:${port + offset}`;

/** Each local address, by the lab's key for its site. */
export const LOCAL_ORIGINS: Readonly<
  Record<"playground" | LabCompanyId, string>
> = Object.freeze({
  playground: at("localhost", RESERVED_LOCAL_PORTS.playground),
  ...(Object.fromEntries(
    LAB_COMPANIES.map((company) => [
      company.id,
      at(company.localHost, company.localPort),
    ]),
  ) as Record<LabCompanyId, string>),
});

/** The local agent, which the local Companies accept as their one client. */
export const LOCAL_AGENT_ORIGIN = LOCAL_ORIGINS.playground;
