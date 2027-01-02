import { useCallback, useState } from "react";
import { type ChangedMeanwhile, CLIENT_RULES, RecordSaver, type SavedClient } from "@policydesk/shared/safe-save";
import { Form } from "@/components/form";
import { Loaded, useLoad } from "@/components/load";
import { TextField } from "@/components/text-field";
import { newId } from "@/lib/new-id";
import { recordStore } from "@/lib/record-store";
import { useAppRoute } from "@/navigation/routes";
import { createClient, fetchClient } from "./client.queries";
import { Client } from "./client.types";

export default function ClientFormScreen() {
  const id = useAppRoute<"ClientCreate" | "ClientEdit">().params?.id;
  const load = useLoad(useCallback(async (signal: AbortSignal) => (id ? fetchClient(id, signal) : null), [id]));

  return <Loaded load={load}>{(client) => <ClientForm client={client} />}</Loaded>;
}

function ClientForm({ client }: { client: Client | null }) {
  const [newClientId] = useState(newId);
  // The screen reads the client again whenever the agent comes back to it. The form stays at what it was opened with.
  const [saver] = useState(() => client && new RecordSaver<SavedClient>(client, CLIENT_RULES));
  const [customerId, setCustomerId] = useState(client?.customer_id ?? "");
  const [name, setName] = useState(client?.name ?? "");
  const [email, setEmail] = useState(client?.email ?? "");
  const [phone, setPhone] = useState(client?.phone ?? "");
  const [notes, setNotes] = useState(client?.notes ?? "");

  async function save(signal: AbortSignal) {
    if (!name.trim()) throw new Error("Name is required.");
    if (!phone.trim()) throw new Error("Phone is required.");

    const input = {
      name: name.trim(),
      customer_id: customerId.trim() || null,
      phone: phone.trim(),
      email: email.trim() || null,
      notes: notes.trim() || null,
    };
    await (client && saver
      ? saver.save(recordStore("clients", client.id, signal), input)
      : createClient(newClientId, input, signal));
  }

  /** Brings what was changed elsewhere into the form. Everything else that was typed stays. */
  function loadChange(change: ChangedMeanwhile<SavedClient>) {
    const { now, fields } = change;
    saver?.load(change);
    if (fields.includes("customer_id")) setCustomerId(now.customer_id ?? "");
    if (fields.includes("name")) setName(now.name);
    if (fields.includes("phone")) setPhone(now.phone);
    if (fields.includes("email")) setEmail(now.email ?? "");
    if (fields.includes("notes")) setNotes(now.notes ?? "");
  }

  return (
    <Form saveLabel={client ? "Save changes" : "Create client"} onSave={save} onLoad={loadChange}>
      <TextField label="Name" isRequired value={name} onChangeText={setName} autoCapitalize="words" />
      <TextField label="Customer ID" value={customerId} onChangeText={setCustomerId} maxLength={80} autoCapitalize="none" autoCorrect={false} />
      <TextField label="Phone" isRequired value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
      <TextField
        label="Email"
        value={email}
        onChangeText={setEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
      />
      <TextField label="Notes" value={notes} onChangeText={setNotes} multiline />
    </Form>
  );
}
