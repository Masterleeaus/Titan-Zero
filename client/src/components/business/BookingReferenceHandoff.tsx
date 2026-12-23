import { useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { AuthStorage } from "@/lib/auth-storage";
import { checkedWorkspaceAuthorization } from "@/lib/workspace-company-request";
import { apiRequest } from "@/lib/queryClient";
import { bookingHandoffPath, checkedBookingHandoff } from "@/lib/booking-handoff";
import { BookingHandoff } from "@/components/business/BookingHandoff";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// Deliberately accept only the opaque UUID returned by the connected booking connector.
const referenceSchema = z.string().uuid();
export function BookingReferenceHandoff({ companyId, actorId, disabled }: { companyId: string; actorId: string; disabled: boolean }) {
  const [input, setInput] = useState("");
  const [reviewed, setReviewed] = useState(false);
  const [reference, setReference] = useState("");
  const valid = referenceSchema.safeParse(input.trim());
  const lookup = useQuery({
    queryKey: ["booking-reference-handoff", companyId, actorId, reference],
    enabled: !!reference && !disabled,
    retry: false, staleTime: 0, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async () => {
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
      const response = await apiRequest("GET", bookingHandoffPath(reference, "handoff"), undefined, { expectedCompanyId: companyId, expectedActorId: actorId });
      const result = checkedBookingHandoff((await response.json()).data, companyId, reference);
      checkedWorkspaceAuthorization(AuthStorage.getAuthHeader(), companyId, actorId);
      return result;
    },
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || !reviewed || !valid.success) return;
    if (reference === valid.data) void lookup.refetch();
    else setReference(valid.data);
    setReviewed(false);
  }
  const result = lookup.isSuccess && !lookup.isFetching ? lookup.data : null;
  return <Card className="space-y-3 p-4 md:p-6">
    <h2 className="text-lg font-semibold">Open a connected booking</h2>
    <p className="text-sm text-muted-foreground">If a customer booked through the paired Scheduling &amp; Enquiries Manager, enter the booking reference from their confirmation. Only records in your current company are accessible. No information is imported, sent or charged by this lookup.</p>
    <form className="space-y-2" onSubmit={submit}>
      <Label className="grid gap-1">Booking reference<Input value={input} maxLength={36} autoComplete="off" spellCheck={false} disabled={disabled || lookup.isFetching} onChange={event => { setInput(event.target.value); setReviewed(false); setReference(""); }} /></Label>
      <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={reviewed} disabled={disabled || !valid.success || lookup.isFetching} onChange={event => setReviewed(event.target.checked)} />I am authorised to review this booking in the current company.</label>
      <Button type="submit" disabled={disabled || !reviewed || !valid.success || lookup.isFetching}>Find exact booking</Button>
    </form>
    {lookup.isFetching && <p role="status">Checking booking in the current company…</p>}
    {lookup.isError && <p role="alert">No booking could be verified for this reference in the current company. Check the reference and company; no record was changed.</p>}
    {result && <section className="space-y-2" aria-label="Verified booking reference">
      <p role="status" className="break-all text-sm">Booking {result.bookingId} · {result.status} · v{result.version}</p>
      <p className="text-sm">{new Date(result.startsAt).toISOString()} – {new Date(result.endsAt).toISOString()}</p>
      {result.status === "confirmed" ? <BookingHandoff key={`${companyId}:${actorId}:${result.bookingId}:${result.version}`} scope={{ companyId, actorId }} booking={{ id: result.bookingId, status: result.status, version: result.version, startsAt: result.startsAt, endsAt: result.endsAt, serviceId: result.serviceId ?? null, serviceVersion: result.serviceVersion ?? null, staffUserId: result.staffUserId ?? null, priceCents: result.priceCents ?? null, currency: result.currency ?? null }} disabled={disabled} /> : <p className="text-sm">Only a confirmed booking can be prepared for this quote handoff.</p>}
    </section>}
  </Card>;
}
