"use client";

import { useRouter } from "next/navigation";
import { FormEvent, useState } from "react";
import { type ChangedMeanwhile, type RecordRules, RecordSaver } from "@policydesk/shared/safe-save";
import { TEXTS } from "@policydesk/shared/texts";
import { Field } from "@/components/field";
import { SaveProblem } from "@/components/save-problem";
import { newId } from "@/lib/new-id";
import { recordStore } from "@/lib/record-store";
import { createInsuranceTypeFromBrowser } from "./insurance-type.queries";
import { InsuranceType } from "./insurance-type.types";

export interface InsuranceTypeFormProps {
  /** The service type to edit. Left out when adding one. */
  type?: InsuranceType;
}

type SavedType = Pick<InsuranceType, "name" | "category">;

const RULES: RecordRules<SavedType> = {
  what: "service type",
  fields: {
    name: { label: "Name", show: String },
    category: { label: "Kind", show: (category: keyof typeof TEXTS.category) => TEXTS.category[category] ?? category }
  }
};

export function InsuranceTypeForm({ type }: InsuranceTypeFormProps) {
  const router = useRouter();
  const [newTypeId] = useState(newId);
  const [saver] = useState(() => type && new RecordSaver<SavedType>(type, RULES));
  const [name, setName] = useState(type?.name || "");
  const [category, setCategory] = useState(type?.category || "");
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);

  /** Brings what was changed elsewhere into the form. Everything else that was typed stays. */
  function loadChange(change: ChangedMeanwhile<SavedType>) {
    saver?.load(change);
    if (change.fields.includes("name")) setName(change.now.name);
    if (change.fields.includes("category")) setCategory(change.now.category ?? "");
    setError(null);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!name.trim()) {
      setError(new Error("Name is required."));
      return;
    }

    const input = { name: name.trim(), category: category || null };

    setIsSaving(true);
    try {
      await (type && saver ? saver.save(recordStore("insurance_types", { id: type.id }), input) : createInsuranceTypeFromBrowser(newTypeId, input));
      router.push("/insurance-types");
      router.refresh();
    } catch (err) {
      setError(err);
      setIsSaving(false);
    }
  }

  return (
    <form method="post" onSubmit={handleSubmit} noValidate>
      <h1>{type ? `Edit ${type.name}` : "Add service type"}</h1>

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

      <Field label="Kind" hint={category ? undefined : "Choose a kind, so that PolicyDesk knows the usual time to pay late."}>
        {(ids) => (
          <select {...ids} name="category" value={category} onChange={(e) => setCategory(e.target.value)} disabled={isSaving}>
            <option value="">Not chosen</option>
            {Object.entries(TEXTS.category).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select>
        )}
      </Field>

      <div className="form-actions">
        <button type="submit" disabled={isSaving}>
          {isSaving ? "Saving..." : type ? "Save changes" : "Create service type"}
        </button>
        <button type="button" onClick={() => router.push("/insurance-types")}>
          Cancel
        </button>
      </div>
    </form>
  );
}
