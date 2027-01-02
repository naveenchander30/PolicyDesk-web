"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { type ChangedMeanwhile, CLIENT_RULES, RecordSaver, type SavedClient } from "@policydesk/shared/safe-save";
import { SaveProblem } from "@/components/save-problem";
import { newId } from "@/lib/new-id";
import { recordStore } from "@/lib/record-store";
import { linkClient } from "@/features/messages/message.queries";
import { createClientFromBrowser } from "./client.queries";
import { Client } from "./client.types";

export interface ClientFormProps {
  /** The client to edit. Left out when adding one. */
  client?: Client;
  /** Known about a new client who wrote on WhatsApp. */
  name?: string;
  phone?: string;
  /** The conversation that belongs to the new client. */
  conversationId?: string;
}

export function ClientForm({ client, name: knownName, phone: knownPhone, conversationId }: ClientFormProps) {
  const router = useRouter();
  const [newClientId] = useState(newId);
  const [saver] = useState(() => client && new RecordSaver<SavedClient>(client, CLIENT_RULES));
  const [customerId, setCustomerId] = useState(client?.customer_id ?? "");
  const [name, setName] = useState(client?.name || knownName || "");
  const [phone, setPhone] = useState(client?.phone || knownPhone || "");
  const [email, setEmail] = useState(client?.email || "");
  const [notes, setNotes] = useState(client?.notes || "");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const backTo = client ? `/clients/${client.id}` : conversationId ? `/messages/${conversationId}` : "/clients";

  /** Brings what was changed elsewhere into the form. Everything else that was typed stays. */
  function loadChange(change: ChangedMeanwhile<SavedClient>) {
    const { now, fields } = change;
    saver?.load(change);
    if (fields.includes("customer_id")) setCustomerId(now.customer_id ?? "");
    if (fields.includes("name")) setName(now.name);
    if (fields.includes("phone")) setPhone(now.phone);
    if (fields.includes("email")) setEmail(now.email ?? "");
    if (fields.includes("notes")) setNotes(now.notes ?? "");
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError(new Error("Name is required."));
      return;
    }

    if (!phone.trim()) {
      setError(new Error("Phone number is required."));
      return;
    }

    const input = {
      name: name.trim(),
      customer_id: customerId.trim() || null,
      phone: phone.trim(),
      email: email.trim() || null,
      notes: notes.trim() || null
    };

    setIsSaving(true);
    try {
      if (client && saver) {
        await saver.save(recordStore("clients", { id: client.id }), input);
      } else {
        await createClientFromBrowser(newClientId, input);
        if (conversationId) await linkClient(conversationId, newClientId, null);
      }
      router.push(backTo);
      router.refresh();
    } catch (err) {
      setError(err);
      setIsSaving(false);
    }
  }

  return (
    <form method="post" onSubmit={handleSubmit} noValidate>
      <h1>{client ? `Edit ${client.name}` : "Add client"}</h1>

      <SaveProblem error={error} onLoad={loadChange} />

      <label>
        <span>Name</span>
        <input
          name="name"
          onChange={(e) => setName(e.target.value)}
          type="text"
          value={name}
          disabled={isSaving}
          required
        />
      </label>

      <label>
        <span>Customer ID</span>
        <input name="customer_id" value={customerId} onChange={(e) => setCustomerId(e.target.value)}
          maxLength={80} autoComplete="off" disabled={isSaving} />
      </label>

      <label>
        <span>Phone</span>
        <input
          name="phone"
          onChange={(e) => setPhone(e.target.value)}
          type="tel"
          value={phone}
          disabled={isSaving}
          required
        />
      </label>

      <label>
        <span>Email</span>
        <input
          name="email"
          onChange={(e) => setEmail(e.target.value)}
          type="email"
          value={email}
          disabled={isSaving}
        />
      </label>

      <label>
        <span>Notes</span>
        <textarea
          name="notes"
          onChange={(e) => setNotes(e.target.value)}
          value={notes}
          disabled={isSaving}
          rows={3}
        />
      </label>

      <div className="form-actions">
        <button type="submit" disabled={isSaving}>
          {isSaving ? "Saving..." : client ? "Save changes" : "Create client"}
        </button>
        <button type="button" onClick={() => router.push(backTo)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
