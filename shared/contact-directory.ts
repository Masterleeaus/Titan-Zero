// Read-only native Contacts directory. Sources retain their own identities.
export const CONTACT_CATEGORIES = [
  { id: "customers", label: "Customers" },
  { id: "staff", label: "Staff" },
  { id: "leads", label: "Leads" },
  { id: "campaigns", label: "Campaign contacts" },
] as const;
export type ContactCategory = (typeof CONTACT_CATEGORIES)[number]["id"];
export type ContactRole = "owner" | "admin" | "member";
export function isContactCategory(value: unknown): value is ContactCategory {
  return CONTACT_CATEGORIES.some(item => item.id === value);
}
export function contactCategories(role: unknown): readonly ContactCategory[] {
  if (role === "owner" || role === "admin") return CONTACT_CATEGORIES.map(item => item.id);
  return role === "member" ? ["customers"] : [];
}
export function mayReadContactCategory(role: unknown, category: ContactCategory): boolean {
  return contactCategories(role).includes(category);
}
export interface ContactDirectoryRow {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  status: string | null;
  campaignName: string | null;
}
export interface ContactDirectoryPage {
  companyId: string;
  actorId: string;
  category: ContactCategory;
  rows: ContactDirectoryRow[];
  nextCursor: string | null;
}
