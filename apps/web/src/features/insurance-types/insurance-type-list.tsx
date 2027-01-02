"use client";

import Link from "next/link";
import { TEXTS } from "@policydesk/shared/texts";
import { Rosette } from "@/components/rosette";
import { InsuranceType } from "./insurance-type.types";

// Shows only the pattern of a type, so it has the most bands a small drawing can have, and a closed ring.
const SAMPLE = { years: 5, ring: "paid", daysLate: 0 } as const;

export interface InsuranceTypeListProps {
  types: InsuranceType[];
}

export function InsuranceTypeList({ types }: InsuranceTypeListProps) {
  if (types.length === 0) {
    return (
      <div className="empty-state">
        <p>No service types yet. Add your first category.</p>
        <Link href="/insurance-types/new" className="button">
          Add service type
        </Link>
      </div>
    );
  }

  return (
    <>
      <div className="page-header with-action">
        <p>Each type has its own pattern. Every policy of that type is drawn with it, with one band for each paid year. A dot in the middle means that no full year is recorded yet.</p>
        <Link href="/insurance-types/new" className="button">Add service type</Link>
      </div>
      <div className="table-wrap">
        <table className="rows">
          <thead>
            <tr>
              <th>Name</th>
              <th>Kind</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {types.map((type) => (
              <tr key={type.id}>
                <td className="row-name long-text">
                  <span className="type-name">
                    <Rosette facts={SAMPLE} typeName={type.name} size={54} />
                    {type.name}
                  </span>
                </td>
                <td className="row-note">
                  <i>{type.category ? TEXTS.category[type.category as keyof typeof TEXTS.category] : "Not chosen yet"}</i>
                </td>
                <td className="actions">
                  <Link href={`/insurance-types/${type.id}/edit`} aria-label={`Edit ${type.name}`}>Edit</Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
