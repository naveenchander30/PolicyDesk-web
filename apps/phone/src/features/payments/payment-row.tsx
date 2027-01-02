import type { ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Button } from "@/components/button";
import { Text } from "@/components/text";
import { dayInIndia, formatDate } from "@policydesk/shared/dates";
import { formatRupees } from "@policydesk/shared/money";
import { useAppNavigation } from "@/navigation/routes";
import { amountOwed, paymentState } from "@policydesk/shared/payment-status";
import { dueInWords } from "@policydesk/shared/rosette";
import { useColors } from "@/theme";
import { Payment } from "./payment.types";
import type { usePaymentChanges } from "./use-payment-changes";

export type Marking = Pick<ReturnType<typeof usePaymentChanges>, "savingId" | "markPaid">;

function dateLine({ status, paid_on, due_date }: Payment): string {
  if (status === "paid") return paid_on ? `Paid ${formatDate(paid_on)}` : "Paid, date not recorded";
  return due_date ? `Due ${formatDate(due_date)}` : "No due date";
}

type Props = {
  payment: Payment;
  client: string;
  marking: Marking;
  /** Whose payment it is and for what, where the screen does not say so already. */
  children?: ReactNode;
  /** Opens the policy, or on the policy's own page the payment, to correct it. */
  onOpen: () => void;
  opens: "policy" | "payment";
};

export function PaymentRow({ payment, client, marking, children, onOpen, opens }: Props) {
  const colors = useColors();
  const navigation = useAppNavigation<"PaymentList">();
  const today = dayInIndia();
  const isLate = paymentState(payment, today) === "overdue";
  // Less or more than what was due may have been received.
  const amount = payment.status === "paid" ? payment.amount_paid || payment.amount_due :
    payment.amount_due ? amountOwed(payment) : null;

  return (
    <View style={[styles.row, { borderBottomColor: colors.rule }]}>
      <Pressable
        accessibilityRole="button"
        accessibilityHint={opens === "policy" ? "Opens the policy" : "Corrects or deletes this payment"}
        onPress={onOpen}
        style={({ pressed }) => [styles.facts, pressed && styles.pressed]}
      >
        {children}
        <View style={styles.dates}>
          <Text variant="quiet" color="dim">{dateLine(payment)}</Text>
          {isLate ? <Text variant="quiet" color="lateText">{dueInWords(payment.due_date, today)}</Text> : null}
        </View>
        {payment.status !== "paid" && !!payment.amount_paid &&
          <Text variant="quiet" color="dim">{formatRupees(payment.amount_paid)} received</Text>}
        {opens === "payment" ? <Text variant="strong" style={styles.edit}>Edit</Text> : null}
      </Pressable>
      <View style={styles.side}>
        <Text variant="amount">{formatRupees(amount)}</Text>
        <MarkPaidButton payment={payment} client={client} marking={marking} isQuiet={!isLate} />
        {amountOwed(payment) > 0 &&
          <Button title="Part payment" isQuiet disabled={marking.savingId !== null}
            onPress={() => navigation.navigate("PaymentCreate", { payment, client })} />}
      </View>
    </View>
  );
}

type ButtonProps = { payment: Payment; client: string; marking: Marking; isQuiet: boolean };

/** Nothing for a payment that is paid, or that has no amount to record. */
export function MarkPaidButton({ payment, client, marking, isQuiet }: ButtonProps) {
  if (payment.status === "paid" || !payment.amount_due) return null;
  return (
    <Button
      title="Mark paid"
      accessibilityLabel={`Mark paid: ${formatRupees(amountOwed(payment))} from ${client}`}
      isQuiet={isQuiet}
      isBusy={marking.savingId === payment.id}
      disabled={marking.savingId !== null}
      onPress={() => marking.markPaid(payment, client)}
    />
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: 14, paddingVertical: 13, borderBottomWidth: 1 },
  facts: { flex: 1, minHeight: 44, justifyContent: "center", gap: 1 },
  edit: { textDecorationLine: "underline" },
  pressed: { opacity: 0.6 },
  dates: { flexDirection: "row", flexWrap: "wrap", columnGap: 10 },
  side: { alignItems: "flex-end", gap: 6 },
});
