import { TEXTS } from "./texts";
import { isDay } from "./dates";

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
type Service = { id: string; name: string };

export function serviceChoices(types: Service[]) {
  return [...types, ...ONE_OFFS.filter((name) => !types.some((t) => t.name.trim().toLowerCase() === name.toLowerCase()))
    .map((name) => ({ id: name, name }))];
}

export function isOneOff(types: Service[], id: string) {
  const name = types.find((t) => t.id === id)?.name ?? id;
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

// Count backwards from the expiry, so a normal year has one annual payment or twelve monthly ones.
function firstPayment(start: string, end: string, frequency: string) {
  const steps: Record<string, number> = { monthly: 1, quarterly: 3, half_yearly: 6, yearly: 12 };
  const step = steps[frequency];
  if (!step || !isDay(start) || !isDay(end) || start >= end) return end;
  const months = (Number(end.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(start.slice(5, 7));
  // A few extra days on an annual policy must not create a second annual premium.
  if (frequency === "yearly") {
    const years = Math.floor(months / 12);
    const wholeYears = shiftMonth(start, years * 12) > end ? years - 1 : years;
    return shiftMonth(end, -12 * Math.max(0, wholeYears - 1));
  }
  const offset = Math.floor(months / step) * step;
  const first = shiftMonth(end, -offset);
  return first > start ? first : shiftMonth(end, step - offset);
}

type Fields = { starts_on: string; expires_on: string; frequency: string; due_date: string; last_premium_on: string };
export function paymentPlan(fields: Fields, mode: BillingMode, automatic: boolean) {
  const once = mode === "once";
  const first = once ? fields.starts_on : mode === "expiry"
    ? firstPayment(fields.starts_on, fields.expires_on, fields.frequency) : fields.due_date;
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
