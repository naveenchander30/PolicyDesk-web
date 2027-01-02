"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { changeStart, isOneOff, ONE_OFFS, paymentPlan, serviceChoices } from "@policydesk/shared/services";
import { dayInIndia } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { usualGraceDays } from "@policydesk/shared/grace";
import { AMOUNT_HELP, parseRupees } from "@policydesk/shared/money";
import { checkPolicy, type PolicyProblems } from "@policydesk/shared/policy-check";
import { type ChangedMeanwhile, POLICY_RULES, RecordSaver, type SavedPolicy } from "@policydesk/shared/safe-save";
import { TEXTS } from "@policydesk/shared/texts";
import { AmountField } from "@/components/amount-field";
import { Field } from "@/components/field";
import { SaveProblem } from "@/components/save-problem";
import { fetchInsurers, type Insurer, previewCommission } from "@/features/commission/commission";
import { commissionChangesInWords } from "@/features/commission/commission-words";
import { InsuranceType } from "@/features/insurance-types/insurance-type.types";
import { insertOnce } from "@/lib/insert-once";
import { newId } from "@/lib/new-id";
import { recordStore } from "@/lib/record-store";
import { createBrowserSupabaseClient } from "@/lib/supabase/browser";
import { missedInWords, previewInWords } from "./instalment-words";
import { addMissedInstalments, previewInstalments } from "./instalments";
import { type InsurerChoice, InsurerField } from "./insurer-field";
import { createPolicyFromBrowser } from "./policy.queries";
import { Policy, PolicyInput } from "./policy.types";
import { usePolicyPreview } from "./use-policy-preview";

export interface PolicyFormProps {
  client: { id: string; name: string; customer_id?: string | null };
  insuranceTypes: InsuranceType[];
  insurers?: Insurer[];
  /** The policy to edit. Left out when adding one. */
  policy?: Policy;
  /** What a new policy starts with, when it follows another one. */
  start?: PolicyInput;
  /** The agent came to have the payments created. */
  startsAutomatic?: boolean;
}

type Problems = PolicyProblems & { insurance_type_id?: string; grace_days?: string; insurer?: string };

const NEW: Partial<PolicyInput> = { frequency: "yearly" };

/** A policy as the form shows it. */
const factsFrom = (from: Partial<PolicyInput>) => ({
  insurance_type_id: from.insurance_type_id ?? "",
  policy_number: from.policy_number ?? "",
  vehicle_number: from.vehicle_number ?? "",
  premium: from.premium_amount?.toString() ?? "",
  due_date: from.due_date ?? "",
  frequency: from.frequency ?? "",
  starts_on: from.starts_on ?? "",
  expires_on: from.expires_on ?? "",
  last_premium_on: from.last_premium_on ?? "",
  grace_days: from.grace_days?.toString() ?? "",
  status: from.status ?? "active"
});

export function PolicyForm({ client, insuranceTypes, insurers = [], policy, start, startsAutomatic }: PolicyFormProps) {
  const router = useRouter();
  const initial: Partial<PolicyInput> = policy ?? start ?? NEW;
  const [newPolicyId] = useState(newId);
  // One id for each name, because a name can be corrected after a try whose answer was lost.
  const [insurerIds] = useState(() => new Map<string, string>());
  const [saver] = useState(() => policy && new RecordSaver<SavedPolicy>(policy, POLICY_RULES));
  // What is saved about the payments, so that an edit of something else leaves their days alone.
  const [schedule, setSchedule] = useState<Partial<SavedPolicy> | null>(policy ?? null);
  const [facts, setFacts] = useState(() => factsFrom(initial));
  const [legacyAutomatic, setLegacyAutomatic] = useState(startsAutomatic || (initial.auto_instalments ?? false));
  const once = policy && policy.insurance_type_id === facts.insurance_type_id
    ? policy.billing_mode === "once"
    : isOneOff(insuranceTypes, facts.insurance_type_id);
  const mode = once ? "once" : policy && !policy.billing_mode && !startsAutomatic && (facts.due_date || !legacyAutomatic) ? null : "expiry";
  const isAutomatic = mode ? once || !!facts.premium.trim() || !!policy?.auto_instalments : legacyAutomatic;
  const [insurer, setInsurer] = useState<InsurerChoice>({ id: initial.insurer_id ?? "" });
  const [addsMissed, setAddsMissed] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [problems, setProblems] = useState<Problems>({});

  const backTo = policy ? `/policies/${policy.id}` : `/clients/${client.id}`;
  const category = insuranceTypes.find(({ id }) => id === facts.insurance_type_id)?.category ?? null;
  const usualDays = usualGraceDays(category, facts.frequency);
  const today = dayInIndia();

  const input = {
    insurance_type_id: facts.insurance_type_id,
    policy_number: facts.policy_number.trim() || null,
    vehicle_number: once ? null : facts.vehicle_number.trim() || null,
    premium_amount: parseRupees(facts.premium),
    ...paymentPlan(facts, mode, isAutomatic, schedule),
    grace_days: once || facts.grace_days.trim() === "" ? null : Number(facts.grace_days),
    status: facts.status
  };

  // Payments only change while the policy creates them, or when it stops doing so.
  const isAsked = !ONE_OFFS.includes(facts.insurance_type_id) && (isAutomatic || policy?.auto_instalments) && facts.insurance_type_id && Object.keys(checkPolicy(input)).length === 0;
  const { result: preview, error: previewError, isLoading } = usePolicyPreview(
    isAsked
      ? {
          ...(policy ? { id: policy.id } : { client_id: client.id, insurance_type_id: facts.insurance_type_id }),
          premium_amount: input.premium_amount, frequency: input.frequency, due_date: input.due_date, starts_on: input.starts_on,
          billing_mode: mode, expires_on: input.expires_on, last_premium_on: input.last_premium_on, auto_instalments: isAutomatic, status: input.status
        }
      : null,
    previewInstalments
  );

  // These decide which rate counts, also for premiums that are paid already.
  const insurerId = "id" in insurer ? insurer.id || null : null;
  const isOtherRate = policy && !once && (
    input.starts_on !== (policy.starts_on ?? null) || insurerId !== (policy.insurer_id ?? null) || input.insurance_type_id !== policy.insurance_type_id
  );
  const { result: commission, error: commissionError } = usePolicyPreview(
    isOtherRate && input.insurance_type_id
      ? { id: policy.id, starts_on: input.starts_on, insurer_id: insurerId, insurance_type_id: input.insurance_type_id }
      : null,
    previewCommission
  );

  const set = (name: keyof typeof facts) => (value: string) => setFacts((before) => {
    if (name === "starts_on" && !once) return { ...before, ...changeStart(before, value) };
    if (name === "insurance_type_id" && isOneOff(insuranceTypes, value) && !before.starts_on) {
      return { ...before, [name]: value, starts_on: today };
    }
    if (name === "insurance_type_id" && once && !isOneOff(insuranceTypes, value)) {
      return { ...before, [name]: value, ...changeStart(before, before.starts_on),
        frequency: before.frequency === "single" ? "yearly" : before.frequency };
    }
    return { ...before, [name]: value };
  });

  function check(): Problems {
    const found: Problems = { ...checkPolicy(input) };
    if (!input.insurance_type_id) found.insurance_type_id = "Service type is required.";
    if (facts.premium.trim() && input.premium_amount === null) found.premium_amount = AMOUNT_HELP;
    const { grace_days } = input;
    if (grace_days !== null && !(Number.isInteger(grace_days) && grace_days >= 0 && grace_days <= 365)) found.grace_days = "Enter a number of days, like 30.";
    if ("name" in insurer && !insurer.name.trim()) found.insurer = "Enter the name, or choose one from the list.";
    return found;
  }

  async function saveInsurer(): Promise<string | null> {
    if ("id" in insurer) return insurer.id || null;
    const name = insurer.name.trim();
    const known = insurers.find((other) => other.name.toLowerCase() === name.toLowerCase());
    if (known) return known.id;
    const id = insurerIds.get(name.toLowerCase()) ?? newId();
    insurerIds.set(name.toLowerCase(), id);
    try {
      await insertOnce("insurers", { id, name });
      return id;
    } catch (reason) {
      // Added on another device since this page was loaded.
      const now = (reason as { code?: string }).code === "23505" ? await fetchInsurers(createBrowserSupabaseClient()) : [];
      const same = now.find((other) => other.name.toLowerCase() === name.toLowerCase());
      if (!same) throw reason;
      return same.id;
    }
  }

  /** Brings what was changed elsewhere into the form. Everything else that was typed stays. */
  function loadChange(change: ChangedMeanwhile<SavedPolicy>) {
    const { now, fields } = change;
    saver?.load(change);
    setSchedule(now);
    const facts = factsFrom(now);
    const names = fields.map((field) => (field === "premium_amount" ? "premium" : field));
    setFacts((before) => ({ ...before, ...Object.fromEntries(Object.entries(facts).filter(([name]) => names.includes(name as never))) }));
    if (fields.includes("auto_instalments")) setLegacyAutomatic(now.auto_instalments ?? false);
    if (fields.includes("insurer_id")) setInsurer({ id: now.insurer_id ?? "" });
    setProblems({});
    setError(null);
    // The other device may have added the insurer or the type as well.
    router.refresh();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    const found = check();
    setProblems(found);
    if (Object.keys(found).length > 0) return;

    setIsSaving(true);
    try {
      const saved = { ...input, insurer_id: await saveInsurer() };
      if (ONE_OFFS.includes(saved.insurance_type_id)) {
        const { data, error } = await createBrowserSupabaseClient().rpc("service_type_for", { p_name: saved.insurance_type_id });
        if (error) throw error;
        saved.insurance_type_id = data;
      }
      await (policy && saver
        ? saver.save(recordStore("policies", { id: policy.id }), saved)
        : createPolicyFromBrowser(newPolicyId, {
            ...saved, client_id: client.id, ...(start?.renews_policy_id && { renews_policy_id: start.renews_policy_id })
          }));
      if (policy && missed && addsMissed) {
        await addMissedInstalments(createBrowserSupabaseClient(), policy.id).catch((reason) => {
          throw new Error(`The policy is saved, but the payments from the pause were not added. ${errorMessage(reason)}`);
        });
      }
      router.push(backTo);
      router.refresh();
    } catch (err) {
      setError(err);
      setIsSaving(false);
    }
  }

  const text = (name: "policy_number" | "vehicle_number", label: string, hint?: string) => (
    <Field label={label} hint={hint}>
      {(ids) => <input {...ids} name={name} type="text" autoComplete="off" value={facts[name]} onChange={(e) => set(name)(e.target.value)} disabled={isSaving} />}
    </Field>
  );
  const day = (name: "starts_on" | "expires_on" | "last_premium_on", label: string, hint?: string) => (
    <Field label={label} hint={hint} error={problems[name]}>
      {(ids) => <input {...ids} name={name} type="date" value={facts[name]} onChange={(e) => set(name)(e.target.value)} disabled={isSaving} />}
    </Field>
  );

  const words = isAsked && preview ? previewInWords(preview, today) : null;
  const missed = isAsked && preview ? missedInWords(preview.missed) : null;
  const commissionWords = isOtherRate && commission ? commissionChangesInWords(commission) : null;

  return (
    <form method="post" onSubmit={handleSubmit} noValidate>
      <h1>{policy ? "Edit policy" : start ? "Renew policy" : "Add policy"}</h1>
      <p>Client: {[client.name, client.customer_id].filter(Boolean).join(" · ")}</p>

      {insuranceTypes.length === 0 && (
        <p>
          For insurance, add a type such as Motor or Health.{" "}
          <Link href="/insurance-types/new">Add a service type</Link>
        </p>
      )}

      <SaveProblem error={error} onLoad={loadChange} />

      <Field label="Service type" error={problems.insurance_type_id}>
        {(ids) => (
          <select {...ids} name="insurance_type_id" value={facts.insurance_type_id} onChange={(e) => set("insurance_type_id")(e.target.value)} disabled={isSaving} required>
            <option value="">Select type...</option>
            {serviceChoices(insuranceTypes).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        )}
      </Field>
      <InsurerField insurers={insurers} value={insurer} onChange={setInsurer} disabled={isSaving} error={problems.insurer} />
      {text("policy_number", once ? "Reference number" : "Policy number", start && "The new one, when the insurer gives a new number.")}
      {!once && (category === "motor" || category === null || facts.vehicle_number) && text("vehicle_number", "Vehicle number", "Only for motor insurance.")}

      <div className="field-pair">
        {day("starts_on", once ? "Service date" : "Start date")}
        {!once && day("expires_on", "Expires on", "Defaults to one year after the start date.")}
      </div>

      <h2>{once ? "Payment" : "Premium"}</h2>
      <AmountField label={once ? "Amount (₹)" : "Premium (₹)"} name="premium_amount" value={facts.premium} onChange={set("premium")} disabled={isSaving} error={problems.premium_amount} />
      {once ? <p className="field-hint">One payment on the service date.</p> : <>
      <div className="field-pair">
        <Field label="Frequency" error={problems.frequency}>
          {(ids) => (
            <select {...ids} name="frequency" value={facts.frequency} onChange={(e) => set("frequency")(e.target.value)} disabled={isSaving}>
              <option value="">Not set</option>
              {Object.entries(TEXTS.frequency).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          )}
        </Field>
      </div>

      {mode === null && <div className="choices">
        <label>
          <input type="checkbox" checked={isAutomatic} onChange={(e) => setLegacyAutomatic(e.target.checked)} disabled={isSaving} aria-describedby="automatic-hint" />
          Create the payments for me
        </label>
        <p id="automatic-hint" className="field-hint">Each payment is added 60 days before it is due. Later changes here only touch payments that are still to come.</p>
      </div>}
      {((isAutomatic && mode === null) || facts.last_premium_on) && day("last_premium_on", "Last premium on", "Only when premiums end before the policy does.")}

      <Field
        label="Days to pay late"
        error={problems.grace_days}
        hint={
          usualDays !== null
            ? `Leave it empty for the usual ${usualDays === 1 ? "1 day" : `${usualDays} days`}. ${TEXTS.grace.help}`
            : "Look in the policy document. Leave it empty when you do not know."
        }
      >
        {(ids) => (
          <input
            {...ids} className="short-input" name="grace_days" type="text" inputMode="numeric" autoComplete="off" value={facts.grace_days}
            placeholder={usualDays?.toString()} onChange={(e) => set("grace_days")(e.target.value)} disabled={isSaving}
          />
        )}
      </Field>

      </>}
      {policy && (
        <Field label="Status">
          {(ids) => (
            <select {...ids} name="status" value={facts.status} onChange={(e) => set("status")(e.target.value)} disabled={isSaving}>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          )}
        </Field>
      )}

      {isAsked && (
        <div className="notice instalment-preview" role="status" aria-busy={isLoading}>
          <h2>When you save</h2>
          {words?.lines.map((line) => <p key={line}>{line}</p>)}
          {words?.lines.length === 0 && <p>No payment changes.</p>}
          {words?.warning && <p className="is-late">{words.warning}</p>}
          {previewError && <p className="is-late">{previewError}</p>}
          {!words && !previewError && <p>Working out the payments...</p>}
        </div>
      )}
      {missed && (
        <div className="choices">
          <p>{missed}</p>
          <label>
            <input type="checkbox" checked={addsMissed} onChange={(e) => setAddsMissed(e.target.checked)} disabled={isSaving} />
            Add them as well
          </label>
        </div>
      )}
      <div role="status">
        {commissionWords && <p className="notice">{commissionWords}</p>}
        {isOtherRate && commissionError && <p className="notice is-late">What this does to the commission could not be worked out. {commissionError}</p>}
      </div>

      <div className="form-actions">
        <button type="submit" disabled={isSaving}>
          {isSaving ? "Saving..." : policy ? "Save changes" : once ? "Create service" : "Create policy"}
        </button>
        <button type="button" onClick={() => router.push(backTo)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
