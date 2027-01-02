// Saving from a screen that may have been open for a while. Another tab, another phone or the database itself can have
// changed the record since, and an answer can get lost on the way. So a save sends only what the agent changed, the
// database takes it only while the record still says what the screen showed, and when it does not, the record is read
// again before anything is claimed about it.
import { formatDate } from "./dates";
import { formatRupees } from "./money";
import { fill, TEXTS } from "./texts";

type Value = string | number | boolean | null | undefined;
type Name<T> = keyof T & string;

export type RecordStore<T> = {
  /** Changes the record only while it still says what `expected` says. Answers whether it did. */
  write(changes: Partial<T>, expected: Partial<T>): Promise<boolean>;
  /** The record as it is now, or null when it is gone. */
  read(): Promise<T | null>;
};

export type FieldRule = {
  /** What the agent knows the field as. */
  label: string;
  /** The value in words. Without it only the name is said, such as for a client who is stored as an id. */
  show?: (value: never) => string;
  /** When it was changed elsewhere, nothing is saved, whatever the agent has changed. */
  isGuarded?: boolean;
};

export type RecordRules<T> = {
  /** As in "This policy no longer exists." */
  what: string;
  /** Everything the form can change. */
  fields: { [Field in Name<T>]?: FieldRule };
};

const isSame = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);

/** Whether the database refused, and so has certainly changed nothing. Without an answer it may have been saved all the same. */
export const wasRefused = (error: unknown): boolean => Boolean((error as { code?: string } | null)?.code);

type Narrowed<Query> = { eq(column: string, value: unknown): Query; is(column: string, value: null): Query };

/** Limits a query to a record that still says this. */
export function asSeen<Query extends Narrowed<Query>>(query: Query, seen: object): Query {
  return Object.entries(seen).reduce(
    (narrowed, [column, value]) => (isSame(value, null) ? narrowed.is(column, null) : narrowed.eq(column, value)),
    query
  );
}

/** Nothing was saved, because the record is not what the agent looked at. The form can load what changed. */
export class ChangedMeanwhile<T = unknown> extends Error {
  constructor(message: string, readonly now: T, readonly fields: Name<T>[]) {
    super(message);
    this.name = "ChangedMeanwhile";
  }
}

// The conditions are part of the address of the request, which cannot be endless. Longer texts are compared here.
const LONGEST_CONDITION = 300;

/** Keeps what a form was opened with, and saves the difference. One for each form, for as long as it is open. */
export class RecordSaver<T extends object> {
  private seen: T;
  /** Sent, but without an answer. */
  private unsure: Partial<T> | null = null;

  constructor(opened: T, private readonly rules: RecordRules<T>) {
    this.seen = opened;
  }

  /** Saves what differs from what the form was opened with. Throws ChangedMeanwhile when somebody else was faster. */
  async save(store: RecordStore<T>, wanted: Partial<T>): Promise<void> {
    if (this.unsure) {
      const now: T = await this.readAgain(store);
      // What is there exactly as it was sent came from here. The agent may have changed their mind about it since.
      this.seen = { ...this.seen, ...pick(now, keysOf(this.unsure).filter((field) => isSame(now[field], this.unsure![field]))) };
      this.unsure = null;
    }

    for (;;) {
      const changes = pick(wanted, keysOf(wanted).filter((field) => !isSame(wanted[field], this.seen[field])));
      if (keysOf(changes).length === 0) return;
      const guards = keysOf(this.rules.fields).filter((field) => this.rules.fields[field]!.isGuarded && field in this.seen);
      const decisive = [...new Set([...keysOf(changes), ...guards])];

      if (await this.write(store, changes, pick(this.seen, decisive))) {
        this.seen = { ...this.seen, ...changes };
        return;
      }
      const now: T = await this.readAgain(store);
      const changed = keysOf(this.rules.fields).filter((field) => !isSame(now[field], this.seen[field]) && !isSame(now[field], wanted[field]));
      if (changed.some((field) => decisive.includes(field))) throw new ChangedMeanwhile(this.inWords(now, changed), now, changed);
      const caughtUp = pick(now, decisive);
      if (keysOf(caughtUp).every((field) => isSame(caughtUp[field], this.seen[field]))) throw new Error(TEXTS.error.unknown);
      // What is left was there already, perhaps from an earlier try whose answer was lost.
      this.seen = { ...this.seen, ...caughtUp };
    }
  }

  /** The agent has loaded the changes into the form, so the next save starts from them. */
  load(change: ChangedMeanwhile<T>) {
    this.seen = change.now;
  }

  private async write(store: RecordStore<T>, changes: Partial<T>, expected: Partial<T>): Promise<boolean> {
    const isLong = (field: Name<T>) => String(expected[field] ?? "").length > LONGEST_CONDITION;
    if (keysOf(expected).some(isLong)) {
      const now: T = await this.readAgain(store);
      if (keysOf(expected).some((field) => isLong(field) && !isSame(now[field], expected[field]))) return false;
    }
    this.unsure = changes;
    try {
      const isSaved = await store.write(changes, pick(expected, keysOf(expected).filter((field) => !isLong(field))));
      this.unsure = null;
      return isSaved;
    } catch (error) {
      if (wasRefused(error)) this.unsure = null;
      throw error;
    }
  }

  private async readAgain(store: RecordStore<T>): Promise<T> {
    const now = await store.read();
    if (!now) throw new Error(fill(TEXTS.saving.gone, { what: this.rules.what }));
    return now;
  }

  private inWords(now: T, changed: Name<T>[]): string {
    const facts = changed.map((field) => {
      const { label, show } = this.rules.fields[field]!;
      if (!show) return label;
      const value = now[field] as Value;
      return `${label}: ${isSame(value, null) || value === "" ? TEXTS.saving.empty : show(value as never)}`;
    });
    return fill(TEXTS.saving.changed, { what: this.rules.what, facts: facts.join(", ") });
  }
}

const keysOf = <T extends object>(record: T) => Object.keys(record) as Name<T>[];

function pick<T extends object>(record: T, fields: string[]): T {
  return Object.fromEntries(fields.map((field) => [field, record[field as keyof T] ?? null])) as T;
}

const labels = TEXTS.importFields;
const day = { show: formatDate };
const text = { show: String };
const guarded = { isGuarded: true };

export type SavedPolicy = {
  billing_mode?: "expiry" | "once" | null;
  client_id: string;
  insurance_type_id: string;
  policy_number?: string | null;
  premium_amount?: number | null;
  frequency?: string | null;
  due_date?: string | null;
  starts_on?: string | null;
  signed_on?: string | null;
  expires_on?: string | null;
  last_premium_on?: string | null;
  grace_days?: number | null;
  auto_instalments?: boolean;
  status?: string;
  vehicle_number?: string | null;
  insurer_id?: string | null;
};

/** The guarded fields decide together which payments there are, and the preview in the form was worked out from all of them. */
export const POLICY_RULES: RecordRules<SavedPolicy> = {
  what: "policy",
  fields: {
    billing_mode: { label: TEXTS.services.schedule, ...guarded },
    premium_amount: { label: labels.premium, show: formatRupees, ...guarded },
    frequency: { label: labels.frequency, show: (value: keyof typeof TEXTS.frequency) => TEXTS.frequency[value] ?? value, ...guarded },
    due_date: { label: labels.dueDate, ...day, ...guarded },
    status: { label: labels.policyStatus, show: (value: keyof typeof TEXTS.policyStatus) => TEXTS.policyStatus[value] ?? value, ...guarded },
    starts_on: { label: labels.startsOn, ...day, ...guarded },
    expires_on: { label: labels.expiresOn, ...day, ...guarded },
    last_premium_on: { label: labels.lastPremiumOn, ...day, ...guarded },
    auto_instalments: { label: TEXTS.saving.automatic, show: (value: boolean) => (value ? TEXTS.saving.on : TEXTS.saving.off), ...guarded },
    client_id: { label: TEXTS.saving.client },
    insurance_type_id: { label: TEXTS.services.type },
    insurer_id: { label: TEXTS.services.company },
    policy_number: { label: labels.policyNumber, ...text },
    vehicle_number: { label: labels.vehicleNumber, ...text },
    signed_on: { label: labels.signedOn, ...day },
    grace_days: { label: TEXTS.saving.graceDays, ...text }
  }
};

export type SavedClient = { customer_id?: string | null; name: string; phone: string; email?: string | null; notes?: string | null };

export const CLIENT_RULES: RecordRules<SavedClient> = {
  what: "client",
  fields: {
    customer_id: { label: TEXTS.services.customerId, ...text },
    name: { label: labels.clientName, ...text },
    phone: { label: labels.phone, ...text },
    email: { label: labels.email, ...text },
    notes: { label: labels.notes, ...text }
  }
};
