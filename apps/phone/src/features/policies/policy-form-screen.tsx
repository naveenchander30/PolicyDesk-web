import { useCallback, useState } from "react";
import { StyleSheet, View } from "react-native";
import { AmountField } from "@/components/amount-field";
import { ChoiceField } from "@/components/choice-field";
import { DateField } from "@/components/date-field";
import { Form } from "@/components/form";
import { Loaded, useLoad } from "@/components/load";
import { GroupHeading } from "@/components/list-parts";
import { SwitchField } from "@/components/switch-field";
import { Text } from "@/components/text";
import { TextField } from "@/components/text-field";
import { dayInIndia, formatDate, isDay } from "@policydesk/shared/dates";
import { errorMessage } from "@policydesk/shared/errors";
import { usualGraceDays } from "@policydesk/shared/grace";
import { AMOUNT_HELP, parseRupees } from "@policydesk/shared/money";
import { changeStart, isOneOff, ONE_OFFS, paymentPlan, serviceChoices } from "@policydesk/shared/services";
import { supabase } from "@/lib/supabase";
import { checkPolicy } from "@policydesk/shared/policy-check";
import { type ChangedMeanwhile, POLICY_RULES, RecordSaver, type SavedPolicy } from "@policydesk/shared/safe-save";
import { TEXTS } from "@policydesk/shared/texts";
import { newId } from "@/lib/new-id";
import { recordStore } from "@/lib/record-store";
import { fetchClients } from "@/features/clients/client.queries";
import { Client } from "@/features/clients/client.types";
import { fetchInsuranceTypes } from "@/features/insurance-types/insurance-type.queries";
import { InsuranceType } from "@/features/insurance-types/insurance-type.types";
import { useAppRoute } from "@/navigation/routes";
import { commissionChangesInWords, previewCommission } from "./commission-preview";
import { addMissedInstalments, previewInstalments } from "./instalments";
import { policyLabel } from "./policy-label";
import { createPolicy, fetchPolicy } from "./policy.queries";
import type { PolicyInput, PolicyWithDetails } from "./policy.types";
import { lateInstalmentsWarning, missedInWords, previewInWords } from "./policy-words";
import { renewalOf } from "./renewals";
import { usePolicyPreview } from "./use-policy-preview";

export default function PolicyFormScreen() {
  const params: { id?: string; clientId?: string; renews?: string } | undefined =
    useAppRoute<"PolicyCreate" | "PolicyEdit">().params;
  const { id, renews } = params ?? {};

  const load = useLoad(
    useCallback(async (signal: AbortSignal) => {
      const [clients, types, policy, renewed] = await Promise.all([
        fetchClients(signal),
        fetchInsuranceTypes(signal),
        id ? fetchPolicy(id, signal) : null,
        renews ? fetchPolicy(renews, signal) : null,
      ]);
      return { clients, types, policy, renewed };
    }, [id, renews]),
  );

  return <Loaded load={load}>{(data) => <PolicyForm {...data} forClientId={params?.clientId} />}</Loaded>;
}

type Props = {
  clients: Client[];
  types: InsuranceType[];
  /** The policy to edit. */
  policy: PolicyWithDetails | null;
  /** The policy that the new one follows. */
  renewed: PolicyWithDetails | null;
  forClientId?: string;
};

const DAYS = [
  { fact: "starts_on", problem: "Enter a valid start date, or leave it empty." },
  { fact: "expires_on", problem: "Enter a valid expiry date, or leave it empty." },
  { fact: "last_premium_on", problem: "Enter a valid date for the last premium, or leave it empty." },
] as const;

const FREQUENCIES = [
  { id: "", label: "Not set" },
  ...Object.entries(TEXTS.frequency).map(([id, label]) => ({ id, label })),
];

/** What the fields show for a policy. */
const factsFrom = (from: Partial<SavedPolicy>) => ({
  client_id: from.client_id ?? "",
  insurance_type_id: from.insurance_type_id ?? "",
  policy_number: from.policy_number ?? "",
  premium: from.premium_amount?.toString() ?? "",
  frequency: from.frequency ?? "",
  due_date: from.due_date ?? "",
  starts_on: from.starts_on ?? "",
  expires_on: from.expires_on ?? "",
  last_premium_on: from.last_premium_on ?? "",
  grace_days: from.grace_days?.toString() ?? "",
});

function PolicyForm({ clients, types, policy, renewed, forClientId }: Props) {
  const [newPolicyId] = useState(newId);
  const [renewal] = useState(() => renewed && renewalOf(renewed));
  // The screen reads the policy again whenever the agent comes back to it. The form stays at what it was opened with.
  const [saver] = useState(() => policy && new RecordSaver<SavedPolicy>(policy, POLICY_RULES));
  // What is saved about the payments, so that an edit of something else leaves their days alone.
  const [schedule, setSchedule] = useState<Partial<SavedPolicy> | null>(policy ?? null);
  const start = policy ?? renewal;
  const [facts, setFacts] = useState(() => factsFrom(start ?? { client_id: forClientId, frequency: "yearly" }));
  const [company, setCompany] = useState((policy ?? renewed)?.insurers?.name ?? "");
  const [legacyAutomatic, setLegacyAutomatic] = useState(start?.auto_instalments ?? false);
  const once = policy && policy.insurance_type_id === facts.insurance_type_id
    ? policy.billing_mode === "once"
    : isOneOff(types, facts.insurance_type_id);
  const mode = once ? "once" : policy && !policy.billing_mode && (facts.due_date || !legacyAutomatic) ? null : "expiry";
  const isAutomatic = mode ? once || !!facts.premium.trim() || !!policy?.auto_instalments : legacyAutomatic;
  const [isActive, setIsActive] = useState(start?.status !== "inactive");
  const [addsMissed, setAddsMissed] = useState(false);
  const set = (fact: keyof typeof facts) => (value: string) => setFacts((before) => {
    if (fact === "starts_on" && !once) return { ...before, ...changeStart(before, value) };
    if (fact === "insurance_type_id" && isOneOff(types, value) && !before.starts_on) {
      return { ...before, [fact]: value, starts_on: dayInIndia() };
    }
    if (fact === "insurance_type_id" && once && !isOneOff(types, value)) {
      return { ...before, [fact]: value, ...changeStart(before, before.starts_on),
        frequency: before.frequency === "single" ? "yearly" : before.frequency };
    }
    return { ...before, [fact]: value };
  });

  const input: PolicyInput = {
    client_id: facts.client_id,
    insurance_type_id: facts.insurance_type_id,
    policy_number: facts.policy_number.trim() || null,
    premium_amount: parseRupees(facts.premium),
    ...paymentPlan(facts, mode, isAutomatic, schedule),
    signed_on: policy?.signed_on ?? null,
    grace_days: !once && facts.grace_days.trim() ? Number(facts.grace_days) : null,
    status: isActive ? "active" : "inactive",
  };

  function problem(): string | null {
    const { grace_days } = input;
    if (!input.client_id) return "Choose a client.";
    if (!input.insurance_type_id) return "Choose a service type.";
    if (facts.premium.trim() && input.premium_amount === null) return AMOUNT_HELP;
    const wrongDay = DAYS.find(({ fact }) => facts[fact] && !isDay(facts[fact]));
    if (wrongDay) return wrongDay.problem;
    if (grace_days !== null && !(Number.isInteger(grace_days) && grace_days >= 0 && grace_days <= 365)) {
      return "Enter the days to pay late as a number, like 30.";
    }
    return Object.values(checkPolicy(input))[0] ?? null;
  }

  async function save(signal: AbortSignal) {
    const found = problem();
    if (found) throw new Error(found);
    const saved = { ...input };
    if (company.trim() !== ((policy ?? renewed)?.insurers?.name ?? "")) {
      const { data, error } = await supabase.rpc("company_for", { p_name: company.trim() }).abortSignal(signal);
      if (error) throw error;
      saved.insurer_id = data;
    }
    if (ONE_OFFS.includes(saved.insurance_type_id)) {
      const { data, error } = await supabase.rpc("service_type_for", { p_name: saved.insurance_type_id }).abortSignal(signal);
      if (error) throw error;
      saved.insurance_type_id = data;
    }
    await (policy && saver
      ? saver.save(recordStore("policies", policy.id, signal), saved)
      : createPolicy(newPolicyId, { ...renewal, ...saved }, signal));
    // Not only while the preview is there: it may just be asked again. Where nothing was missed, this adds nothing.
    if (policy && addsMissed) {
      await addMissedInstalments(policy.id, signal).catch((error) => {
        throw new Error(`The policy is saved, but the payments from the pause were not added. ${errorMessage(error)}`);
      });
    }
  }

  /** Brings what was changed elsewhere into the form. Everything else that was typed stays. */
  function loadChange(change: ChangedMeanwhile<SavedPolicy>) {
    const { now, fields } = change;
    saver?.load(change);
    setSchedule(now);
    const names: string[] = fields.map((field) => (field === "premium_amount" ? "premium" : field));
    const changed = Object.entries(factsFrom(now)).filter(([name]) => names.includes(name));
    setFacts((before) => ({ ...before, ...Object.fromEntries(changed) }));
    if (fields.includes("auto_instalments")) setLegacyAutomatic(now.auto_instalments ?? false);
    if (fields.includes("status")) setIsActive(now.status !== "inactive");
  }

  // Payments change only while the database creates them, or when it stops doing so.
  const changesPayments = !ONE_OFFS.includes(facts.insurance_type_id) && (isAutomatic || policy?.auto_instalments) && !problem();
  const answer = usePolicyPreview(changesPayments ? { ...input, ...(policy && { id: policy.id }) } : null, previewInstalments);
  const preview = answer?.result;
  const missed = preview?.missed ?? [];
  const warning = preview && lateInstalmentsWarning(preview, dayInIndia());

  // These decide which commission rate counts, also for premiums that are paid already.
  const { starts_on, signed_on, insurance_type_id } = input;
  const isOtherRate =
    policy && !once &&
    (starts_on !== policy.starts_on || signed_on !== policy.signed_on || insurance_type_id !== policy.insurance_type_id);
  const commission = usePolicyPreview(
    isOtherRate && !problem() ? { id: policy.id, starts_on, signed_on, insurance_type_id } : null,
    previewCommission,
  );
  const commissionWords = commission?.result && commissionChangesInWords(commission.result);

  const category = types.find(({ id }) => id === facts.insurance_type_id)?.category;
  const usualDays = usualGraceDays(category, facts.frequency);

  return (
    <Form saveLabel={policy ? "Save changes" : once ? "Create service" : "Create policy"} onSave={save} onLoad={loadChange}>
      {renewed ? (
        <Text color="dim">
          {`Follows ${policyLabel(renewed)}${renewed.expires_on ? `, until ${formatDate(renewed.expires_on)}` : ""}.`}
        </Text>
      ) : null}
      <ChoiceField
        label="Client"
        choices={clients.map(({ id, name, phone, customer_id }) => ({ id, label: name, detail: [customer_id, phone].filter(Boolean).join(" · ") }))}
        emptyText="There are no clients yet. Add the client first."
        value={facts.client_id}
        onChange={set("client_id")}
      />
      <ChoiceField
        label="Service type"
        choices={serviceChoices(types).map(({ id, name }) => ({ id, label: name }))}
        emptyText="There are no service types yet. Add them in the PolicyDesk web app."
        value={facts.insurance_type_id}
        onChange={set("insurance_type_id")}
      />
      <TextField
        label="Company name"
        value={company}
        onChangeText={setCompany}
        autoCapitalize="words"
      />
      <TextField
        label={once ? "Reference number" : "Policy number"}
        value={facts.policy_number}
        onChangeText={set("policy_number")}
        autoCapitalize="characters"
        autoCorrect={false}
      />
      <DateField label={once ? "Service date" : "Starts on"} value={facts.starts_on} onChange={set("starts_on")} optional={!once} />
      {!once && <DateField label="Expires on" value={facts.expires_on} onChange={set("expires_on")} optional />}

      <GroupHeading title={once ? "Payment" : "Premium"} />
      <AmountField label={once ? "Amount (₹)" : "Premium (₹)"} value={facts.premium} onChange={set("premium")} />
      {once ? <Text color="dim">One payment on the service date.</Text> : <>
      <ChoiceField
        label="Frequency"
        choices={FREQUENCIES}
        emptyText=""
        value={facts.frequency}
        onChange={set("frequency")}
        isShort
      />
      {mode === null && <SwitchField
        label="Create the payments for me"
        hint="Each payment is added 60 days before it is due. Later changes here only touch payments that are still to come."
        value={isAutomatic}
        onChange={setLegacyAutomatic}
      />}
      {(mode === null && isAutomatic) || facts.last_premium_on ? (
        <DateField label="Last premium on" value={facts.last_premium_on} onChange={set("last_premium_on")} optional />
      ) : null}
      <TextField
        label="Days to pay late"
        value={facts.grace_days}
        onChangeText={set("grace_days")}
        keyboardType="number-pad"
        placeholder={usualDays?.toString()}
        hint={
          usualDays === null
            ? "Look in the policy document. Leave it empty when you do not know."
            : `Leave it empty for the usual ${usualDays} days. ${TEXTS.grace.help}`
        }
      />
      </>}
      {policy ? <SwitchField label="Active" value={isActive} onChange={setIsActive} /> : null}

      {changesPayments ? (
        <View accessibilityLiveRegion="polite" style={styles.preview}>
          <Text variant="subheading">When you save</Text>
          {preview ? previewInWords(preview).map((sentence) => <Text key={sentence}>{sentence}</Text>) : null}
          {warning ? <Text variant="strong" color="lateText">{warning}</Text> : null}
          {answer?.error ? <Text variant="strong" color="lateText">{answer.error}</Text> : null}
          {answer ? null : <Text color="dim">Working out the payments...</Text>}
        </View>
      ) : null}
      {policy && missed.length > 0 ? (
        <SwitchField label="Add them as well" hint={missedInWords(missed)} value={addsMissed} onChange={setAddsMissed} />
      ) : null}
      {commissionWords ? <Text accessibilityLiveRegion="polite">{commissionWords}</Text> : null}
      {commission?.error ? (
        <Text variant="strong" color="lateText">
          {`What this does to the commission could not be worked out. ${commission.error}`}
        </Text>
      ) : null}
    </Form>
  );
}

const styles = StyleSheet.create({
  preview: { gap: 4 },
});
