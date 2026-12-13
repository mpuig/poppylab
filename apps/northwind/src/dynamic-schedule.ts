import { airports, flightSchedule } from "./data.ts";

export type ScheduleFlight = {
  id: string;
  number: string;
  origin: string;
  destination: string;
  departure: string;
  arrival: string;
  aircraft: string;
  status: string;
  gate: string;
  economy_cents: number;
  business_cents: number;
};

const AIRPORT_CODES = new Set<string>(airports.map((a) => a.code));
const AIRPORT_INDEX = new Map<string, number>(
  airports.map((a, idx) => [a.code, idx]),
);

const UTC_OFFSET_HOURS: Record<string, number> = {
  PAU: -4,
  CDB: -4,
  NTH: -3,
  SMR: -5,
  ALD: -6,
};

const GATES = ["A04", "A11", "B06", "B14", "C08", "C15", "D07", "D12", "E05"];

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DYN_ID_RE =
  /^flt_dyn_([A-Z]{3})_([A-Z]{3})_(\d{4})(\d{2})(\d{2})_([12])$/;

function parseScheduleDate(date: string): Date | undefined {
  const match = DATE_RE.exec(date);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return undefined;
  }
  return parsed;
}

/** True when `date` is a real YYYY-MM-DD within [today - 1d, today + 400d] or in 2027. */
export function isBookableDate(date: string): boolean {
  const parsed = parseScheduleDate(date);
  if (!parsed) return false;
  if (parsed.getUTCFullYear() === 2027) return true;
  const now = Date.now();
  const minMs = now - 24 * 60 * 60 * 1000;
  const maxMs = now + 400 * 24 * 60 * 60 * 1000;
  const ms = parsed.getTime();
  return ms >= minMs && ms <= maxMs;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function offsetSuffix(hours: number): string {
  return `${hours < 0 ? "-" : "+"}${pad2(Math.abs(hours))}:00`;
}

function buildDynamicFlight(
  origin: string,
  destination: string,
  date: string,
  slot: 1 | 2,
): ScheduleFlight | undefined {
  if (origin === destination) return undefined;
  if (!AIRPORT_CODES.has(origin) || !AIRPORT_CODES.has(destination)) {
    return undefined;
  }
  const parsed = parseScheduleDate(date);
  if (!parsed) return undefined;

  const oi = AIRPORT_INDEX.get(origin) ?? 0;
  const di = AIRPORT_INDEX.get(destination) ?? 1;
  const routeHash = oi * 7 + di * 3;
  const ymd = date.replaceAll("-", "");
  const dow = parsed.getUTCDay();

  // Elapsed minutes, independent of the airports' local offsets.
  const dist = Math.abs(oi - di);
  const durationMins = 115 + dist * 28 + ((oi + di) % 3) * 10;

  const depHour = slot === 1 ? 8 + (routeHash % 3) : 16 + (routeHash % 3);
  const depMin = slot === 1 ? (routeHash % 4) * 15 : ((routeHash + 2) % 4) * 15;
  const origOffset = UTC_OFFSET_HOURS[origin] ?? -4;
  const destOffset = UTC_OFFSET_HOURS[destination] ?? -4;
  const departure = `${date}T${pad2(depHour)}:${pad2(depMin)}:00${offsetSuffix(origOffset)}`;
  const arrivalUtc = Date.parse(departure) + durationMins * 60_000;
  const arrivalLocal = new Date(arrivalUtc + destOffset * 3_600_000);
  const arrival = `${arrivalLocal.toISOString().slice(0, -5)}${offsetSuffix(destOffset)}`;

  // Realistic day-of-week pricing (Tue/Wed cheapest, Fri/Sun pricier)
  const dowMultiplier =
    dow === 2 || dow === 3 ? -2200 : dow === 5 || dow === 0 ? 3400 : 800;
  const baseEconomy = 17900 + dist * 2900 + (slot === 2 ? 2100 : 0);
  const economyCents = Math.max(14900, baseEconomy + dowMultiplier);
  const businessCents = Math.round((economyCents * 2.65) / 100) * 100;

  const flightNum = 600 + oi * 40 + di * 6 + slot;
  const gate = GATES[(routeHash + slot + dow) % GATES.length] ?? "B08";

  return {
    id: `flt_dyn_${origin}_${destination}_${ymd}_${slot}`,
    number: `NA ${flightNum}`,
    origin,
    destination,
    departure,
    arrival,
    aircraft: dist >= 3 ? "Northwind Aster 330" : "Northwind Aster 321",
    status: "scheduled",
    gate,
    economy_cents: economyCents,
    business_cents: businessCents,
  };
}

/** Returns 2 deterministic daily direct flights for any valid route & bookable date. */
export function dynamicFlightsFor(
  origin: string,
  destination: string,
  date: string,
): ScheduleFlight[] {
  if (!isBookableDate(date)) return [];
  const first = buildDynamicFlight(origin, destination, date, 1);
  const second = buildDynamicFlight(origin, destination, date, 2);
  return [first, second].filter((f): f is ScheduleFlight => f !== undefined);
}

/** Resolves seeded and dynamic IDs independently of the current booking window. */
export function resolveFlight(id: string): ScheduleFlight | undefined {
  const seeded = flightSchedule.find((f) => f.id === id);
  if (seeded) return seeded;
  const match = DYN_ID_RE.exec(id);
  if (!match) return undefined;
  const origin = match[1]!;
  const destination = match[2]!;
  const date = `${match[3]}-${match[4]}-${match[5]}`;
  const slot = match[6] === "2" ? 2 : 1;
  return buildDynamicFlight(origin, destination, date, slot);
}

/** Resolves a flight eligible as the target of a new booking or flight change. */
export function resolveBookableFlight(id: string): ScheduleFlight | undefined {
  const flight = resolveFlight(id);
  if (
    flight &&
    DYN_ID_RE.test(id) &&
    !isBookableDate(flight.departure.slice(0, 10))
  ) {
    return undefined;
  }
  return flight;
}

/** Finds seeded flights and generated flights in the public schedule window. */
export function resolveFlightByNumber(
  number: string,
  date: string,
): ScheduleFlight | undefined {
  const normalized = number.toLowerCase();
  const seeded = flightSchedule.find(
    (flight) =>
      flight.number.toLowerCase() === normalized &&
      flight.departure.slice(0, 10) === date,
  );
  if (seeded) return seeded;
  for (const origin of AIRPORT_CODES) {
    for (const destination of AIRPORT_CODES) {
      const flight = dynamicFlightsFor(origin, destination, date).find(
        (candidate) => candidate.number.toLowerCase() === normalized,
      );
      if (flight) return flight;
    }
  }
  return undefined;
}

/** Lists candidate dates in a YYYY-MM month (or next 30 days if omitted). */
export function datesInWindow(month?: string): string[] {
  const out: string[] = [];
  if (month && /^\d{4}-\d{2}$/.test(month)) {
    const [yStr, mStr] = month.split("-");
    const year = Number(yStr);
    const mon = Number(mStr);
    const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    for (let d = 1; d <= daysInMonth; d += 1) {
      const iso = `${year}-${pad2(mon)}-${pad2(d)}`;
      if (isBookableDate(iso)) out.push(iso);
    }
    return out;
  }
  const now = new Date();
  for (let offset = 1; offset <= 30; offset += 1) {
    const dt = new Date(
      Date.UTC(
        now.getUTCFullYear(),
        now.getUTCMonth(),
        now.getUTCDate() + offset,
      ),
    );
    const iso = `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
    if (isBookableDate(iso)) out.push(iso);
  }
  return out;
}
