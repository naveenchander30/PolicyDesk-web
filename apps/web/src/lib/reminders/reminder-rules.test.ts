import { describe, expect, it } from "vitest";
import { whatsAppNumber } from "@/lib/phone";
import { planReminders as plan, type ReminderPayment } from "./reminder-rules";

// 11:30 am on 22 December 2026 in India.
const NOW = new Date("2026-12-22T06:00:00Z");

/** Everyone agreed to messages, unless told otherwise. */
function planReminders(payments: ReminderPayment[], now: Date, permissions: [string, boolean][] = []) {
  const agreed = payments.map(({ policies }) => [policies.clients.id, true] as const);
  return plan(payments, new Map([...agreed, ...permissions]), now);
}

let lastId = 0;

type Facts = Partial<Omit<ReminderPayment, "policies" | "reminder_logs">> & {
  client?: string;
  phone?: string;
  type?: string;
  policyNumber?: string | null;
  policyStatus?: string;
  reminded?: { status: string; at: string };
};

/** An unpaid payment of ₹12,000 for Asha that was due on 10 December, unless told otherwise. */
function payment({
  client = "Asha",
  phone = "98765 43210",
  type = "Motor",
  policyNumber = "POL-1",
  policyStatus = "active",
  reminded,
  ...facts
}: Facts = {}): ReminderPayment {
  return {
    id: `payment-${++lastId}`,
    status: "pending",
    due_date: "2026-12-10",
    amount_due: 12000,
    amount_paid: 0,
    ...facts,
    policies: {
      policy_number: policyNumber,
      status: policyStatus,
      insurance_types: { name: type },
      clients: { id: `id-of-${client}`, name: client, phone }
    },
    reminder_logs: reminded ? [{ id: "log-1", status: reminded.status, created_at: reminded.at }] : []
  };
}

describe("whatsAppNumber", () => {
  it.each([
    ["9876543210", "+919876543210"],
    ["98765 43210", "+919876543210"],
    ["6000-000-001", "+916000000001"],
    ["09876543210", "+919876543210"],
    ["919876543210", "+919876543210"],
    ["+91 98765-43210", "+919876543210"],
    ["0091 98765 43210", "+919876543210"],
    ["+91 (0) 98765 43210", "+919876543210"],
    ["\u202a+91\u00a098765\u201143210\u202c", "+919876543210"],
    ["+91 22 2345 6789", "+912223456789"],
    ["+44 7911 123456", "+447911123456"],
    ["+1 (631) 555-1234", "+16315551234"],
    ["+12345678", "+12345678"],
    ["+123456789012345", "+123456789012345"]
  ])("reads %j as %s", (typed, expected) => {
    expect(whatsAppNumber(typed)).toBe(expected);
  });

  it.each([
    "",
    "12345",
    "5876543210",
    "987654321",
    "98765432101",
    "+91 98765 4321",
    "+91 98765 432101",
    "91 98765 4321",
    "0044 7911 123456",
    "447911123456",
    "+1234567",
    "+1234567890123456",
    "+0 98765 43210",
    "98765 43210 / 98765 43211",
    "98765 43210 office",
    "not known"
  ])("refuses %j", (typed) => {
    expect(whatsAppNumber(typed)).toBeNull();
  });
});

describe("planReminders", () => {
  it.each<[string, Facts, boolean]>([
    ["overdue", { due_date: "2026-12-21" }, true],
    ["due today", { due_date: "2026-12-22" }, true],
    ["due in 7 days", { due_date: "2026-12-29" }, true],
    ["due in 10 days", { due_date: "2027-01-01" }, true],
    ["due in 11 days", { due_date: "2027-01-02" }, false],
    ["already paid", { status: "paid", amount_paid: 12000 }, false],
    ["paid in full but not marked", { amount_paid: 12000 }, false],
    ["without an amount", { amount_due: null }, false],
    ["on an inactive policy", { policyStatus: "inactive" }, false]
  ])("decides about a payment that is %s", (_, facts, isDue) => {
    expect(planReminders([payment(facts)], NOW).due).toHaveLength(isDue ? 1 : 0);
  });

  it("counts the 10 days from the date in India", () => {
    const inElevenDays = [payment({ due_date: "2027-01-02" })];

    expect(planReminders(inElevenDays, new Date("2026-12-22T18:29:00Z")).due).toHaveLength(0);
    expect(planReminders(inElevenDays, new Date("2026-12-22T18:30:00Z")).due).toHaveLength(1);
  });

  it("puts all payments of a client in one message, oldest first", () => {
    const { due } = planReminders(
      [
        payment({ client: "Ravi", phone: "+91 98450 12345", due_date: "2026-12-05", type: "Life", policyNumber: null }),
        payment(),
        payment({ type: "Health", policyNumber: "POL-6", amount_due: 20000, amount_paid: 5000, due_date: "2026-12-01" })
      ],
      NOW
    );

    expect(due.map(({ clientName, phone, text }) => ({ clientName, phone, text }))).toEqual([
      {
        clientName: "Asha",
        phone: "+919876543210",
        text: "Health policy POL-6: ₹15,000 due 1 Dec 2026; Motor policy POL-1: ₹12,000 due 10 Dec 2026"
      },
      { clientName: "Ravi", phone: "+919845012345", text: "Life policy: ₹12,000 due 5 Dec 2026" }
    ]);
    expect(due[0].payments).toHaveLength(2);
  });

  it("names five payments and counts the rest", () => {
    const [reminder] = planReminders(
      [7, 6, 5, 4, 3, 2, 1].map((day) => payment({ policyNumber: `P${day}`, due_date: `2026-12-0${day}` })),
      NOW
    ).due;

    expect(reminder.text).toBe(
      "Motor policy P1: ₹12,000 due 1 Dec 2026; Motor policy P2: ₹12,000 due 2 Dec 2026; " +
        "Motor policy P3: ₹12,000 due 3 Dec 2026; Motor policy P4: ₹12,000 due 4 Dec 2026; " +
        "Motor policy P5: ₹12,000 due 5 Dec 2026; and 2 more"
    );
    expect(reminder.payments).toHaveLength(7);
  });

  it("keeps line breaks, tabs and runs of spaces out of the message", () => {
    const [reminder] = planReminders(
      [payment({ client: " Asha \n\t Rao ", type: "Term   Life\n", policyNumber: "TL\t7 " })],
      NOW
    ).due;

    expect(reminder.clientName).toBe("Asha Rao");
    expect(reminder.text).toBe("Term Life policy TL 7: ₹12,000 due 10 Dec 2026");
  });

  it.each([
    ["sent almost 3 days ago", { status: "sent", at: "2026-12-19T06:00:01Z" }, 0],
    ["sent 3 days ago", { status: "sent", at: "2026-12-19T06:00:00Z" }, 1],
    ["not delivered to WhatsApp an hour ago", { status: "failed", at: "2026-12-22T05:00:00Z" }, 1]
  ])("looks at a reminder that was %s", (_, reminded, messages) => {
    // The reminder was about one of the two payments, which counts for the client.
    const plan = planReminders([payment({ reminded }), payment({ policyNumber: "POL-2" })], NOW);

    expect(plan.due).toHaveLength(messages);
    expect(plan.leftOut).toEqual([]);
  });

  it("does not message a client again when the last reminder never got a result", () => {
    const { due, leftOut } = planReminders(
      [payment({ reminded: { status: "pending", at: "2026-12-21T20:00:00Z" } })],
      NOW
    );

    expect(due).toEqual([]);
    expect(leftOut).toEqual([
      { clientId: "id-of-Asha", clientName: "Asha", reason: expect.stringContaining("started on 22 Dec 2026") }
    ]);
  });

  it("names a client whose number cannot be used", () => {
    const { due, leftOut } = planReminders([payment({ client: "John", phone: "12345" })], NOW);

    expect(due).toEqual([]);
    expect(leftOut).toEqual([
      { clientId: "id-of-John", clientName: "John", reason: expect.stringContaining('"12345"') }
    ]);
  });

  it("leaves out clients who said stop, and offers to record a missing permission", () => {
    const payments = [payment(), payment({ client: "Ravi", phone: "98450 12345" })];
    const { due, leftOut } = plan(payments, new Map([["id-of-Asha", false]]), NOW);

    expect(due).toEqual([]);
    expect(leftOut).toEqual([
      { clientId: "id-of-Asha", clientName: "Asha", reason: "This client asked not to be messaged." },
      {
        clientId: "id-of-Ravi",
        clientName: "Ravi",
        reason: expect.stringContaining("not recorded"),
        needsPermission: { phone: "+919845012345", mentions: [expect.objectContaining({ owed: 12000 })] }
      }
    ]);
  });

  it("waits for the answer about a message in the agent's own WhatsApp", () => {
    const opened = payment({ reminded: { status: "pending", at: "2026-12-22T05:00:00Z" } });
    Object.assign(opened.reminder_logs[0], { template_name: null, message_id: "message" });

    expect(planReminders([opened], NOW).leftOut[0].reason).toMatch(/Say at the top of the page whether you sent it/);
  });
});
