import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { InsuranceTypeList } from "./insurance-type-list";

const type = (name: string) => ({ id: name, name, created_at: "2026-01-01T00:00:00Z" });

it("shows each type with its own pattern", () => {
  render(<InsuranceTypeList types={[type("Motor"), type("Health")]} />);
  const patterns = screen.getAllByRole("row").slice(1).map((row) => row.querySelector("svg.rosette path")!.getAttribute("d"));

  expect(new Set(patterns).size).toBe(2);
  expect(screen.getByRole("link", { name: "Add service type" })).toHaveAttribute("href", "/insurance-types/new");
});
