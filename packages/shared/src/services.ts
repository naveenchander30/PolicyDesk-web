import { TEXTS } from "./texts";
import { addDays, dayInIndia, isDay } from "./dates";

/** An agent can use the same search on the whole book or on just the active policies. */
export function matchesService(policy: {
  clients: { name: string; customer_id?: string | null };
  insurers?: { name: string } | null;
  insurance_types: { name: string };
  policy_number?: string | null;
  vehicle_number?: string | null;
}, query: string) {
  const key = (value: string) => value.normalize("NFKC").toLowerCase().replace(/[\s.()+/-]/g, "");
  const needle = key(query);
  return !needle || policy.clients.name.toLowerCase().includes(query.trim().toLowerCase()) || [policy.clients.customer_id, policy.insurers?.name,
    policy.insurance_types.name, policy.policy_number, policy.vehicle_number].some((value) => value && key(value).includes(needle));
}

export const ONE_OFFS: readonly string[] = TEXTS.services.presets;
export type BillingMode = "expiry" | "once" | null;
type Service = { id: string; name: string; category?: string | null };

export function serviceChoices(types: Service[]) {
  return [...types, ...ONE_OFFS.filter((name) => !types.some((t) => t.name.trim().toLowerCase() === name.toLowerCase()))
    .map((name) => ({ id: name, name }))];
}

/** The four that are always there, and every type that the agent gave the kind "One-time service". */
export function isOneOff(types: Service[], id: string) {
  const type = types.find((t) => t.id === id);
  if (type?.category === "service") return true;
  const name = type?.name ?? id;
  return ONE_OFFS.some((preset) => preset.toLowerCase() === name.trim().toLowerCase());
}

/** Clamp the day to the last day of a shorter month, including leap years. */
function shiftMonth(day: string, months: number): string {
  const date = new Date(day + "T00:00:00Z");
  const target = date.getUTCMonth() + months;
  date.setUTCMonth(target + 1, 0);
  date.setUTCDate(Math.min(Number(day.slice(8)), date.getUTCDate()));
  const result = date.toISOString().slice(0, 10);
  return isDay(result) ? result : "";
}

export function anniversary(day: string) {
  return isDay(day) ? shiftMonth(day, 12) : "";
}

export function changeStart(before: { starts_on: string; expires_on: string }, day: string) {
  const followsStart = !before.expires_on || before.expires_on === anniversary(before.starts_on);
  return { starts_on: day, expires_on: followsStart ? anniversary(day) : before.expires_on };
}

const STEPS: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
/** A term often ends the day before the anniversary, or a few days after it. Neither adds nor takes away a payment. */
const DAYS_OFF = 10;

// Count backwards from the expiry, so a normal year has one annual payment or twelve monthly ones.
function firstPayment(start: string, end: string, frequency: string) {
  const step = STEPS[frequency];
  if (!step || !isDay(start) || !isDay(end) || start >= end) return end;
  const months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7));
  if (frequency === "yearly") {
    const years = Math.ceil(months / 12);
    const wholeYears = shiftMonth(start, years * 12) > addDays(end, DAYS_OFF) ? years - 1 : years;
    return shiftMonth(end, -12 * Math.max(0, wholeYears - 1));
  }
  const offset = Math.floor(months / step) * step;
  const first = shiftMonth(end, -offset);
  return first > addDays(start, DAYS_OFF) ? first : shiftMonth(end, step - offset);
}

/** A policy that runs for years already was paid until now, so its payments begin with the next one. */
function nextPayment(first: string, end: string, frequency: string, today: string) {
  const step = STEPS[frequency];
  if (!step || !isDay(first) || !isDay(end) || first >= today) return first;
  // From the expiry, because a day that was moved to the end of a short month would stay moved.
  let day = end;
  for (let months = step; ; months += step) {
    const earlier = shiftMonth(end, -months);
    if (earlier < first || earlier < today) return day;
    day = earlier;
  }
}

type Fields = { starts_on: string; expires_on: string; frequency: string; due_date: string; last_premium_on: string };
type Saved = { billing_mode?: BillingMode; auto_instalments?: boolean | null; starts_on?: string | null; expires_on?: string | null;
  frequency?: string | null; due_date?: string | null };

/** `saved` is the policy before it is edited. Its schedule stays as it is until a date or the frequency changes. */
export function paymentPlan(fields: Fields, mode: BillingMode, automatic: boolean, saved?: Saved | null, today = dayInIndia()) {
  const once = mode === "once";
  const isSame = saved?.billing_mode === "expiry" && saved.auto_instalments && saved.due_date
    && (["starts_on", "expires_on", "frequency"] as const).every((name) => (saved[name] ?? "") === fields[name]);
  const first = once ? fields.starts_on : mode !== "expiry" ? fields.due_date : isSame ? saved.due_date
    : nextPayment(firstPayment(fields.starts_on, fields.expires_on, fields.frequency), fields.expires_on, fields.frequency, today);
  return {
    billing_mode: mode,
    starts_on: fields.starts_on || null,
    expires_on: once ? null : fields.expires_on || null,
    last_premium_on: once ? null : fields.last_premium_on || null,
    frequency: once ? "single" : fields.frequency || null,
    due_date: first || null,
    auto_instalments: once || automatic
  };
}
