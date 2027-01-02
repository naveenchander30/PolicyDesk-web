"use client";

import { Field } from "@/components/field";
import type { Insurer } from "@/features/commission/commission";

/** Either one of the insurers, or the name of a new one. */
export type InsurerChoice = { id: string } | { name: string };

type InsurerFieldProps = {
  insurers: Insurer[];
  value: InsurerChoice;
  onChange: (choice: InsurerChoice) => void;
  disabled: boolean;
  error?: string;
};

/** The insurance company, with a way to add one without leaving the form. */
export function InsurerField({ insurers, value, onChange, disabled, error }: InsurerFieldProps) {
  const isNew = "name" in value;
  return (
    <>
      <Field label="Company name">
        {(ids) => (
          <select
            {...ids}
            value={isNew ? "new" : value.id}
            onChange={(event) => onChange(event.target.value === "new" ? { name: "" } : { id: event.target.value })}
            disabled={disabled}
          >
            <option value="">Not set</option>
            {insurers.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
            <option value="new">Add company...</option>
          </select>
        )}
      </Field>
      {isNew && (
        <Field label="New company name" error={error}>
          {(ids) => <input {...ids} type="text" value={value.name} onChange={(event) => onChange({ name: event.target.value })} disabled={disabled} />}
        </Field>
      )}
    </>
  );
}
