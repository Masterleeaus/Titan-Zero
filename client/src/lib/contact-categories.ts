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

const LEAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function leadInboxHref(leadId:string,companyId:string):string|null {
  if(typeof leadId!=="string"||typeof companyId!=="string"||!LEAD_ID.test(leadId)||!LEAD_ID.test(companyId))return null;
  return contactsHref("leads",true)+"&"+new URLSearchParams({record:leadId.toLowerCase(),workspace:companyId.toLowerCase()});
}
export function leadInboxSelection(search:string,companyId:string):{kind:"latest"|"invalid"}|{kind:"selected";leadId:string} {
  const params=new URLSearchParams(search);
  if(!params.has("record")&&!params.has("workspace"))return {kind:"latest"};
  const records=params.getAll("record"),workspaces=params.getAll("workspace");
  if(!LEAD_ID.test(companyId)||records.length!==1||workspaces.length!==1||!LEAD_ID.test(records[0])||workspaces[0].toLowerCase()!==companyId.toLowerCase())return {kind:"invalid"};
  return {kind:"selected",leadId:records[0].toLowerCase()};
}
