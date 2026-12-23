/** The categories of the one contacts system (#1358), in display order. */
export const CONTACT_CATEGORIES = [
  { id: "customers", label: "Customers" },
  { id: "staff", label: "Staff" },
  { id: "leads", label: "Leads" },
  { id: "campaigns", label: "Campaign contacts" },
] as const;
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number]["id"];

/** A known category from a query value, or customers by default. */
export function contactCategory(value: unknown): ContactCategory {
  return CONTACT_CATEGORIES.some(item => item.id === value) ? (value as ContactCategory) : "customers";
}
