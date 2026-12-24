import { CONTACT_CATEGORIES, contactCategories, isContactCategory, type ContactCategory } from "../../../shared/contact-directory.ts";
export { CONTACT_CATEGORIES, contactCategories, type ContactCategory };
export function contactCategory(value: unknown, role: unknown): ContactCategory | null {
  const allowed = contactCategories(role);
  return isContactCategory(value) && allowed.includes(value) ? value : allowed[0] ?? null;
}
// Keep native customer record/workspace hints unchanged. They are validated again by CustomersPage.
export function customerContactsHref(search = ""): string {
  const query = new URLSearchParams(search);
  query.set("category","customers");
  query.set("mode","manage");
  return "/app/contacts?" + query.toString();
}
export function contactsHref(category: ContactCategory, manage = false): string {
  return "/app/contacts?category="+category+(manage?"&mode=manage":"");
}
