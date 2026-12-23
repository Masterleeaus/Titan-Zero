// One contacts system (#1358): customers, staff, leads and campaign contacts under one page,
// each in its own category. Each tab reuses the existing screen and its API, so access rules
// stay where they are (for example, only owners and admins see leads and staff).
import { useLocation, useSearch } from "wouter";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import CustomersPage from "@/pages/CustomersPage";
import LeadInboxPage from "@/pages/LeadInboxPage";
import AllContacts from "@/pages/AllContacts";
import { TeamInvitations } from "@/components/team/TeamInvitations";
import { CONTACT_CATEGORIES, contactCategory, type ContactCategory } from "@/lib/contact-categories";

export default function ContactsPage() {
  const search = useSearch();
  const [, setLocation] = useLocation();
  const category = contactCategory(new URLSearchParams(search).get("category"));
  const choose = (value: string) => setLocation("/app/contacts?category=" + contactCategory(value));
  return (
    <div className="space-y-4 p-4 md:p-6" data-testid="page-contacts">
      <div>
        <h1 className="text-2xl font-semibold">Contacts</h1>
        <p className="text-sm text-muted-foreground">Everyone your business deals with, sorted by category.</p>
      </div>
      <Tabs value={category} onValueChange={choose}>
        <TabsList className="flex flex-wrap h-auto">
          {CONTACT_CATEGORIES.map(item => (
            <TabsTrigger key={item.id} value={item.id} data-testid={"tab-contacts-" + item.id}>{item.label}</TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value={"customers" satisfies ContactCategory}><CustomersPage /></TabsContent>
        <TabsContent value={"staff" satisfies ContactCategory}><TeamInvitations /></TabsContent>
        <TabsContent value={"leads" satisfies ContactCategory}><LeadInboxPage /></TabsContent>
        <TabsContent value={"campaigns" satisfies ContactCategory}><AllContacts /></TabsContent>
      </Tabs>
    </div>
  );
}
