import type { ClientRow } from "./client-list.queries";

const digitsOf = (text: string) => text.replace(/\D/g, "");
const withoutSpaces = (text: string) => text.replace(/\s/g, "").toLowerCase();

/** Finds clients by name, email, phone number or policy number. */
export function searchClients(clients: ClientRow[], search: string): ClientRow[] {
  const query = search.trim().toLowerCase();
  if (!query) return clients;

  // One number can be written as "98765 43210", "+91 9876543210" or "098765-43210", so only digits are compared, and
  // only the last ten of them: a country code or a leading 0 may be missing on either side.
  const digits = /[^\d\s()+.-]/.test(query) ? "" : digitsOf(query.replace(/^(\+91|0+)/, "")).slice(-10);
  const policyNumber = withoutSpaces(query);

  return clients.filter(
    ({ name, email, phone, customer_id, policyNumbers }) =>
      (customer_id && withoutSpaces(customer_id).includes(policyNumber)) ||
      name.toLowerCase().includes(query) ||
      email?.toLowerCase().includes(query) ||
      (digits && digitsOf(phone).includes(digits)) ||
      policyNumbers.some((number) => withoutSpaces(number).includes(policyNumber)),
  );
}
