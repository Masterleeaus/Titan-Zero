/** Narrow mounted booking handler. No provider/voice engine dependency. */
import type {Router} from "express";
import {bookWidgetAppointment,type WidgetBookingDeps} from "./widget-canonical-booking.ts";
import {widgetRequestDomain} from "./domain-gate.ts";
export function registerWidgetBookingRoute(router:Pick<Router,"post">,deps:WidgetBookingDeps){
 router.post("/widget/session/:sessionId/book-appointment",async(req,res)=>{
  const body=req.body;
  if(!body||typeof body!=="object"||Array.isArray(body)||Object.keys(body).some(k=>!["sessionToken","customerName","customerPhone","customerEmail","appointmentDate","appointmentTime","notes"].includes(k))||
   !["sessionToken","customerName","customerPhone","appointmentDate","appointmentTime"].every(k=>typeof body[k]==="string"&&body[k].trim())||
   ["customerEmail","notes"].some(k=>body[k]!==undefined&&body[k]!==null&&typeof body[k]!=="string")){
   return res.status(400).json({success:false,message:"Please provide valid booking details."});
  }
  try{
   const result=await bookWidgetAppointment(deps,{sessionId:String(req.params.sessionId),sessionToken:body.sessionToken,requestDomain:widgetRequestDomain(req.headers),
    customerName:body.customerName.trim(),customerPhone:body.customerPhone.trim(),customerEmail:body.customerEmail?.trim()||null,date:body.appointmentDate.trim(),time:body.appointmentTime.trim(),notes:body.notes?.trim()||null});
   if(result.ok===false)return res.status(result.status).json({success:false,message:result.message});
   const when=new Intl.DateTimeFormat("en-AU",{timeZone:result.timezone,dateStyle:"full",timeStyle:"short"}).format(result.startsAt);
   return res.json({success:true,message:result.replayed?`Existing confirmed appointment on ${when}. No new booking was made.`:`Appointment confirmed on ${when}`,appointmentId:result.appointmentId,scheduledAt:result.startsAt.toISOString()});
  }catch{
   // No raw customer, token or request data in logs, and unknown outcome cannot
   // be reported as success or as a definite failed booking.
   return res.status(503).json({success:false,message:"The appointment could not be confirmed. Please check with the business before trying again."});
  }
 });
}
