import type {Bucket,ActivityKind} from "./operations-review-contract";
export const bucketLabels:Record<Bucket,{title:string;detail:string}>={
 completed_unbilled:{title:"Completed jobs without invoice",detail:"Completed at least 60 minutes ago; no linked service invoice."},
 invoice_overdue:{title:"Overdue invoice records",detail:"Recorded due date passed with an outstanding recorded balance."},
 visit_past_scheduled:{title:"Past scheduled visits",detail:"Scheduled end passed while visit remains scheduled."},
 visit_unassigned:{title:"Unassigned visits",detail:"Scheduled visits with no assigned staff member."},
 open_job_no_visit:{title:"Active jobs without next visit",detail:"No active or remaining scheduled visit recorded."},
 quote_past_expiry:{title:"Sent quotes past expiry",detail:"Recorded expiry passed; current status still sent."},
 quote_expiring:{title:"Quotes expiring within 7 days",detail:"Sent quotes with a future recorded expiry."},
 invoice_draft:{title:"Draft invoices",detail:"Existing draft service invoices requiring review."}
};
export const activityLabels:Record<ActivityKind,string>={all:"All record activity",job_created:"Job created",job_completed:"Job completed",quote_created:"Quote created",quote_sent:"Quote sent",visit_arrived:"Arrival recorded",visit_completed:"Visit completed",invoice_created:"Invoice created",invoice_issued:"Invoice issued",payment_recorded:"Payment recorded"};
