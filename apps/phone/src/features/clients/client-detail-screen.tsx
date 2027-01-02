import { useCallback, useState } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { Button } from "@/components/button";
import { Fact } from "@/components/fact";
import { Empty, GroupHeading } from "@/components/list-parts";
import { Loaded, useLoad } from "@/components/load";
import { Problem } from "@/components/problem";
import { Text } from "@/components/text";
import { errorMessage } from "@policydesk/shared/errors";
import { formatDate, formatDay } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { openConversation } from "@/features/messages/message.queries";
import { MarkPaidButton, type Marking } from "@/features/payments/payment-row";
import type { Payment } from "@/features/payments/payment.types";
import { usePaymentChanges } from "@/features/payments/use-payment-changes";
import { GraceNote } from "@/features/policies/grace-note";
import { PolicyDrawing } from "@/features/policies/policy-drawing";
import { policyLabel } from "@/features/policies/policy-label";
import { webAddress } from "@/lib/ask-server";
import { useAppNavigation, useAppRoute } from "@/navigation/routes";
import { dueInWords } from "@policydesk/shared/rosette";
import { TEXTS } from "@policydesk/shared/texts";
import { COLUMN, EDGE, useColors } from "@/theme";
import { fetchClient } from "./client.queries";
import { ClientWithPolicies } from "./client.types";
import { PhoneNumber } from "./phone-number";

type ClientPolicy = ClientWithPolicies["policies"][number];

// A monthly policy collects dozens of payments. The policy's own page has them all.
const MOST_ROWS = 5;

export default function ClientDetailScreen() {
  const { id } = useAppRoute<"ClientDetail">().params;
  const load = useLoad(useCallback((signal: AbortSignal) => fetchClient(id, signal), [id]));
  const marking = usePaymentChanges();

  return (
    <View style={styles.container}>
      <Loaded load={load}>
        {(client) => (
          <FlatList
            data={client.policies}
            keyExtractor={(policy) => policy.id}
            contentContainerStyle={styles.content}
            initialNumToRender={2}
            ListHeaderComponent={<ClientFacts client={client} />}
            ListEmptyComponent={<Empty text="No policies for this client" />}
            ListFooterComponent={client.policies.length > 0 ? <Summary policies={client.policies} /> : null}
            renderItem={({ item, index }) => (
              // Only the first drawing is on the screen when the page opens.
              <PolicySection policy={item} client={client.name} marking={marking} draws={index === 0} />
            )}
          />
        )}
      </Loaded>
    </View>
  );
}

const sum = (amounts: (number | null)[]) => amounts.reduce<number>((total, amount) => total + (amount ?? 0), 0);
const owed = (payments: Payment[]) => formatRupees(sum(payments.map(amountOwed)));

/** "Rao, with Bela, Kiran. Contact: Bela" */
function familyInWords(client: ClientWithPolicies): string | null {
  const family = client.families;
  if (!family) return null;
  const others = family.clients.filter(({ id }) => id !== client.id).map(({ name }) => name).sort();
  const contact = family.clients.find(({ id }) => id === family.contact_client_id);
  return `${family.name}${others.length > 0 ? `, with ${others.join(", ")}` : ""}${contact ? `. Contact: ${contact.name}` : ""}`;
}

function ClientFacts({ client }: { client: ClientWithPolicies }) {
  const navigation = useAppNavigation<"ClientDetail">();
  const [isOpening, setIsOpening] = useState(false);
  const [problem, setProblem] = useState("");
  const family = familyInWords(client);

  async function write() {
    setIsOpening(true);
    setProblem("");
    try {
      navigation.navigate("Chat", { id: await openConversation(client.id) });
    } catch (error) {
      setProblem(errorMessage(error));
    }
    setIsOpening(false);
  }

  const late = client.policies
    .flatMap(({ payments }) => payments)
    .filter((payment) => paymentState(payment) === "overdue");

  return (
    <View>
      <Text variant="title" accessibilityRole="header">{client.name}</Text>
      {client.customer_id ? <Text color="dim">Customer ID {client.customer_id}</Text> : null}
      {late.length > 0 ? <Text variant="subheading" color="lateText">{owed(late)} late</Text> : null}
      <View style={styles.facts}>
        <PhoneNumber phone={client.phone} client={client.name} />
        <Text selectable color={client.email ? "text" : "dim"}>{client.email ?? "No email"}</Text>
        {family ? <Fact label="Family" value={family} /> : null}
        {client.notes ? <Fact label="Notes" value={client.notes} /> : null}
      </View>
      <View style={styles.actions}>
        <Button title="Add policy" onPress={() => navigation.navigate("PolicyCreate", { clientId: client.id })} />
        <Button title="Edit" onPress={() => navigation.navigate("ClientEdit", { id: client.id })} isQuiet />
        {webAddress() ? <Button title="Message" onPress={write} isBusy={isOpening} isQuiet /> : null}
      </View>
      {problem ? <View style={styles.problem}><Problem message={problem} /></View> : null}
    </View>
  );
}

type SectionProps = { policy: ClientPolicy; client: string; marking: Marking; draws: boolean };

function PolicySection({ policy, client, marking, draws }: SectionProps) {
  const navigation = useAppNavigation<"ClientDetail">();
  const colors = useColors();
  const { payments } = policy;
  const open = () => navigation.navigate("PolicyDetail", { id: policy.id });

  const unpaid = payments
    .filter((payment) => payment.status !== "paid")
    .sort((a, b) => (a.due_date ?? "9999").localeCompare(b.due_date ?? "9999"));
  const paid = payments
    .filter((payment) => payment.status === "paid")
    .sort((a, b) => (b.paid_on ?? "").localeCompare(a.paid_on ?? ""));
  const hasMore = unpaid.length > MOST_ROWS || paid.length > MOST_ROWS;

  return (
    <View style={[styles.policy, { borderTopColor: colors.text }]}>
      <Pressable accessibilityRole="button" onPress={open} style={({ pressed }) => pressed && styles.pressed}>
        <Text variant="heading" style={styles.link}>{policyLabel(policy)}</Text>
        <Text variant="quiet" color="dim">
          {policy.billing_mode === "once" ? "Amount" : "Premium"} {formatRupees(policy.premium_amount)}, {TEXTS.policyStatus[policy.status].toLowerCase()}
        </Text>
      </Pressable>
      <PolicyDrawing policy={policy} draws={draws} />
      <GraceNote policy={policy} />

      {unpaid.length > 0 ? <Text variant="subheading" style={styles.part}>To pay</Text> : null}
      {unpaid.slice(0, MOST_ROWS).map((payment, i) => {
        const isLate = paymentState(payment) === "overdue";
        return (
          <View key={payment.id ?? i} style={[styles.row, { borderBottomColor: colors.rule }]}>
            <Text variant="quiet" color={isLate ? "lateText" : "dim"} style={styles.when}>
              {dueInWords(payment.due_date)}
            </Text>
            <View style={styles.side}>
              <Text variant="amount">{payment.amount_due ? formatRupees(amountOwed(payment)) : "No amount"}</Text>
              <MarkPaidButton payment={payment} client={client} marking={marking} isQuiet={!isLate} />
            </View>
          </View>
        );
      })}

      <Text variant="subheading" style={styles.part}>Paid before</Text>
      {paid.length === 0 ? <Text color="dim">Nothing is recorded yet.</Text> : null}
      {paid.slice(0, MOST_ROWS).map((payment, i) => (
        <View key={payment.id ?? i} style={[styles.row, { borderBottomColor: colors.rule }]}>
          {payment.paid_on ? (
            <Text variant="strong" accessibilityLabel={formatDate(payment.paid_on)} style={styles.when}>
              {payment.paid_on.slice(0, 4)} <Text variant="quiet" color="dim">{formatDay(payment.paid_on)}</Text>
            </Text>
          ) : (
            <Text variant="quiet" color="dim" style={styles.when}>Day not recorded</Text>
          )}
          <Text variant="name">{formatRupees(payment.amount_paid || payment.amount_due)}</Text>
        </View>
      ))}
      {hasMore ? <Button title={`All ${payments.length} payments`} onPress={open} isQuiet style={styles.more} /> : null}
    </View>
  );
}

function Summary({ policies }: { policies: ClientPolicy[] }) {
  const colors = useColors();
  return (
    <View style={styles.summary}>
      <GroupHeading title="Payment summary" />
      {policies.map(({ id, payments, ...policy }) => (
        <View key={id} style={[styles.sum, { borderBottomColor: colors.rule }]}>
          <Text variant="strong">{`${policyLabel(policy)}: ${owed(payments)} remaining`}</Text>
          <Text variant="quiet" color="dim">
            {`Paid: ${formatRupees(sum(payments.map((p) => p.amount_paid)))} of ${formatRupees(sum(payments.map((p) => p.amount_due)))}`}
          </Text>
        </View>
      ))}
      <Text variant="subheading" style={styles.total}>
        Total remaining: {owed(policies.flatMap((policy) => policy.payments))}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  // Room at the end so that the notice never covers the total.
  content: { ...COLUMN, padding: EDGE, paddingTop: 6, paddingBottom: 96 },
  facts: { marginTop: 14, gap: 3 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 12, marginTop: 18 },
  problem: { marginTop: 14 },
  policy: { marginTop: 34, paddingTop: 16, borderTopWidth: 1.5 },
  pressed: { opacity: 0.6 },
  link: { textDecorationLine: "underline" },
  part: { marginTop: 26 },
  row: { flexDirection: "row", alignItems: "center", gap: 14, minHeight: 48, paddingVertical: 11, borderBottomWidth: 1 },
  when: { flex: 1 },
  side: { alignItems: "flex-end", gap: 6 },
  more: { alignSelf: "flex-start", marginTop: 16 },
  summary: { marginTop: 14 },
  sum: { paddingVertical: 11, borderBottomWidth: 1 },
  total: { marginTop: 16 },
});
