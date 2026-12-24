/** Public commercial positioning only; not a billing catalogue or entitlement grant. */
export const marketingPlans = [
  { name: "Free — Smart Tasks", label: "Local-first", detail: "Independent WordPress booking and enquiry workflows, customer records and deterministic Smart Tasks, with no hosted AI calls." },
  { name: "Solo Operator", label: "Launch", detail: "For one owner building the business: service setup, quotes and invoices, a customer-facing storefront and reactive assistance within approved controls." },
  { name: "Small Team", label: "Operate", detail: "For an established crew: role-based coordination, owner cockpit and scoped workflow packs with governed assistance." },
  { name: "Large Team", label: "Automate", detail: "For larger operations: multiple crews, coordinated workflow packs, scheduling and finance oversight, and explicit autonomy controls." },
  { name: "Multi-Location / Multi-Site", label: "Scale", detail: "For multiple locations: branch and team coordination, site boundaries, governed orchestration and agreed commercial scope." },
] as const;
