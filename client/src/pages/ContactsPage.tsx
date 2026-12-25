// One native Contacts entry point (#1358); each source retains its canonical identity.
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useSearch } from "wouter";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiRequest } from "@/lib/queryClient";
import { AuthStorage } from "@/lib/auth-storage";
import { workspaceActorId } from "@/lib/workspace-company-request";
import { CONTACT_CATEGORIES, contactCategories, contactCategory, contactsHref, leadInboxHref, leadInboxSelection, type ContactCategory } from "@/lib/contact-categories";
import { recordHref } from "@/lib/business-record-links";
import type { ContactDirectoryPage } from "@shared/contact-directory";
import CustomersPage from "@/pages/CustomersPage";
import LeadInboxPage from "@/pages/LeadInboxPage";

type CompanyList = { activeCompanyId: string | null; companies: Array<{id:string; role:string|null}> };
async function readDirectory(companyId:string,actorId:string,category:ContactCategory,cursor:string,search:string) {
  const query=new URLSearchParams({cursor,search});
  const response=await apiRequest("GET",`/api/desk/contacts/${category}?${query.toString()}`,undefined,{expectedCompanyId:companyId,expectedActorId:actorId});
  const {data}=await response.json() as {data:ContactDirectoryPage};
  if (data.companyId!==companyId || data.actorId!==actorId || data.category!==category) throw new Error("Your contact workspace changed.");
  return data;
}
function ContactList({companyId,actorId,category}:{companyId:string;actorId:string;category:ContactCategory}) {
  const [pages,setPages]=useState<string[]>([""]);
  const [input,setInput]=useState("");
  const [search,setSearch]=useState("");
  const cursor=pages[pages.length-1];
  const directory=useQuery({queryKey:["native-contacts",companyId,actorId,category,cursor,search],
    queryFn:()=>readDirectory(companyId,actorId,category,cursor,search),retry:false,staleTime:0,gcTime:0});
  return <Card className="p-4 space-y-3">
    <form className="flex flex-wrap gap-2 items-end" onSubmit={event=>{event.preventDefault();setPages([""]);setSearch(input.trim());}}>
      <div className="space-y-1"><label htmlFor="contacts-search" className="text-sm">Search this category</label><Input id="contacts-search" type="search" value={input} maxLength={100} onChange={event=>setInput(event.target.value)}/></div>
      <Button type="submit">Search</Button>
      {search&&<Button type="button" variant="outline" onClick={()=>{setInput("");setSearch("");setPages([""]);}}>Clear search</Button>}
    </form>
    {directory.isPending || directory.isFetching ? <p role="status">Loading contacts…</p> :
      directory.isError ? <div role="alert">Could not load contacts. <Button variant="outline" onClick={()=>void directory.refetch()}>Try again</Button></div> :
      <>
        {directory.data.rows.length===0 ? <p>No contacts in this category.</p> :
          <div className="overflow-x-auto"><table className="w-full text-sm text-left">
            <thead><tr><th scope="col" className="p-2">Name</th><th scope="col" className="p-2">Email</th><th scope="col" className="p-2">Phone</th><th scope="col" className="p-2">Status</th>{category==="campaigns"&&<th scope="col" className="p-2">Campaign</th>}</tr></thead>
            <tbody>{directory.data.rows.map(row=>{
              const href=category==="customers"?recordHref("customer",row.id,companyId):category==="leads"?leadInboxHref(row.id,companyId):null;
              return <tr className="border-t" key={row.id}><td className="p-2">{href?<Link className="underline" href={href}>{row.name}</Link>:row.name}</td><td className="p-2">{row.email??"—"}</td><td className="p-2">{row.phone??"—"}</td><td className="p-2">{row.status??"—"}</td>{category==="campaigns"&&<td className="p-2">{row.campaignName??"—"}</td>}</tr>;
            })}</tbody>
          </table></div>}
        <div className="flex gap-2">
          <Button variant="outline" disabled={pages.length===1} onClick={()=>setPages(prev=>prev.slice(0,-1))}>Previous</Button>
          <Button variant="outline" disabled={!directory.data.nextCursor} onClick={()=>{const next=directory.data.nextCursor;if(next)setPages(prev=>[...prev,next]);}}>Next</Button>
        </div>
      </>}
  </Card>;
}
export default function ContactsPage() {
  const search=useSearch(),params=new URLSearchParams(search);
  const companies=useQuery({queryKey:["/api/auth/companies"],queryFn:async()=>await(await apiRequest("GET","/api/auth/companies")).json() as CompanyList,retry:false,refetchOnMount:"always"});
  if(companies.isPending)return <p role="status">Checking your company…</p>;
  const active=companies.data?.companies.find(c=>c.id===companies.data?.activeCompanyId);
  const requested=params.get("category");
  const category=contactCategory(requested,active?.role);
  if(companies.isError || !active || !category)return <p role="alert">Select a company with an active membership to view contacts.</p>;
  let actorId:string;
  try{actorId=workspaceActorId(AuthStorage.getAuthHeader(),active.id);}catch{return <p role="alert">Your company or user session changed. Reload contacts before continuing.</p>;}
  const managed=params.get("mode")==="manage"&&(category==="customers"||category==="leads")&&(requested===null||requested===category);
  const key=active.id+":"+actorId+":"+category;
  const leadSelection=leadInboxSelection(search,active.id);
  return <div className="space-y-4" data-testid="page-contacts">
    <div><h1 className="text-2xl font-semibold">Contacts</h1><p className="text-sm text-muted-foreground">Your company's customer, workforce and enquiry relationships.</p></div>
    <nav className="flex flex-wrap gap-2" aria-label="Contact categories">
      {CONTACT_CATEGORIES.filter(item=>contactCategories(active.role).includes(item.id)).map(item=><Button key={item.id} asChild variant={category===item.id?"default":"outline"}><Link href={contactsHref(item.id)} aria-current={category===item.id?"page":undefined}>{item.label}</Link></Button>)}
    </nav>
    {category==="staff"?<Link className="underline text-sm" href="/app/settings?tab=team">Manage invitations</Link>:category!=="campaigns"&&<Link className="underline text-sm" href={contactsHref(category,!managed)}>{managed?"Back to contact list":category==="customers"?"Manage customers":"Open lead inbox"}</Link>}
    {managed ? category==="customers"?<CustomersPage key={key+":"+search}/>:leadSelection.kind==="invalid"?<p role="alert">This enquiry link is not valid for the current company. Return to Contacts and select it again.</p>:leadSelection.kind==="selected"?<LeadInboxPage key={key+":"+leadSelection.leadId} selection={{leadId:leadSelection.leadId,companyId:active.id,actorId}}/>:<LeadInboxPage key={key}/> :
      <ContactList key={key} companyId={active.id} actorId={actorId} category={category}/>}
  </div>;
}
