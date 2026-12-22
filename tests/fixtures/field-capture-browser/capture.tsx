import { act } from "react";
import { createRoot } from "react-dom/client";
import { CaptureForm } from "@/components/field-capture/CaptureForm";
import { AuthStorage } from "@/lib/auth-storage";

const scope = { companyId: "c1f89f1d-0e03-4e7d-8223-3ff51f6de7fa", actorId: "synthetic-reviewer", jobId: "cc7e2684-95bf-41db-8fa2-302244bb4232" };
const payload = btoa(JSON.stringify({ companyId: scope.companyId, userId: scope.actorId, exp: Math.floor(Date.now() / 1000) + 3600 })).replace(/=+$/, "");
const requests: string[] = [];
let saved = 0;

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}
function by<T extends HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Missing control: ${  selector}`);
  return element;
}
async function change(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  check(native, "missing native value setter");
  await act(async () => {
    native.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const click = (element: HTMLElement) => act(async () => {
  element.click();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
});

async function run() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  check(AuthStorage.setToken(`test.${  payload  }.fixture`), "fixture token was not stored");
  AuthStorage.setTokenExpiry(3600);

  window.fetch = async (url, init) => {
    check(url === `/api/desk/business/field-capture/jobs/${  scope.jobId}` && init?.method === "POST", "unexpected outbound request");
    check(typeof init.body === "string", "capture did not send a JSON body");
    requests.push(init.body);
    if (requests.length === 1) {
      return Response.json({ error: "Invalid capture request" }, { status: 400 });
    }
    if (requests.length === 2 || requests.length === 4) {
      return Response.json({ error: "Invalid capture visit" }, { status: 422 });
    }
    if (requests.length === 3) throw new TypeError("synthetic network interruption");
    if (requests.length === 5 || requests.length === 7) {
      return Response.json({ error: "Capture changed or conflicts. Reload and review." }, { status: 409 });
    }
    check(requests.length === 6 || requests.length === 8, "unexpected additional capture attempt");
    return Response.json({ data: { ...JSON.parse(init.body), ...scope, createdAt: "2026-01-01T00:00:00.000Z" } });
  };

  const root = createRoot(by("#capture-test"));
  await act(async () => root.render(<CaptureForm scope={scope} disabled={false} onSaved={() => { saved += 1; }} />));
  const fieldset = by<HTMLFieldSetElement>("fieldset");
  const visit = by<HTMLInputElement>("input[type=text],input:not([type])");
  const submit = by<HTMLButtonElement>("button[type=submit]");
  await change(by<HTMLTextAreaElement>("textarea"), "Synthetic field note");
  await change(visit, "invalid visit");
  await click(by<HTMLInputElement>("input[type=checkbox]"));
  await click(submit);

  check(!fieldset.disabled, "first definitive rejection must unlock the form");
  check(by("[role=alert]").textContent?.includes("Capture was not saved"), "editable validation notice absent");
  check(Number(requests.length) === 1 && Number(saved) === 0, "first rejection must not automatically replay or save");

  await change(visit, "bb6b4fe8-d716-4a23-9bbc-69bcc4669a26");
  await click(submit);
  check(!fieldset.disabled, "first scoped invalid-visit rejection must unlock the form");
  check(by("[role=alert]").textContent?.includes("Capture was not saved"), "editable invalid-visit notice absent");
  check(Number(requests.length) === 2 && Number(saved) === 0, "invalid visit must not automatically replay or save");
  check(JSON.parse(requests[0]).id !== JSON.parse(requests[1]).id, "first corrected request must have a new ID");

  await change(visit, "");
  await click(submit);
  check(fieldset.disabled, "uncertain response must lock the editable request");
  check(Number(requests.length) === 3 && Number(saved) === 0, "uncertain response must not automatically replay");
  check(JSON.parse(requests[1]).id !== JSON.parse(requests[2]).id, "correcting the invalid visit must use a new ID");
  const retry = () => by<HTMLButtonElement>("form > div button[type=button]");

  await click(retry());
  check(Number(requests.length) === 4 && requests[3] === requests[2], "invalid-visit retry must preserve exact original JSON");
  check(fieldset.disabled, "invalid visit after an uncertain attempt must leave the original request pending");
  check(by("[role=alert]").textContent?.includes("Save not confirmed"), "uncertain retry notice must remain");

  await click(retry());
  check(Number(requests.length) === 5 && requests[4] === requests[2], "generic conflict retry must preserve exact original JSON");
  check(fieldset.disabled && Number(saved) === 0, "generic conflict remains uncertain and must not save");

  await click(retry());
  check(Number(requests.length) === 6 && requests[5] === requests[2], "final retry must still send the exact original JSON");
  check(Number(saved) === 1 && !fieldset.disabled, "matching receipt must confirm exactly one save and unlock the form");
  check(!document.querySelector("[role=alert]"), "matching receipt must clear alerts");
  await change(by<HTMLTextAreaElement>("textarea"), "Another synthetic note");
  await click(by<HTMLInputElement>("input[type=checkbox]"));
  await click(submit);
  check(Number(requests.length) === 7 && Number(saved) === 1, "a generic conflict cannot confirm or automatically replay a fresh save");
  check(fieldset.disabled && by("[role=alert]").textContent?.includes("Save not confirmed"), "a generic first-attempt conflict must not be treated as definitive validation");
  // Reopen after unresolved generic conflict and verify a distinct confirmed save with failed refresh.
  await act(async () => root.render(<CaptureForm key="reopen" scope={scope} disabled={false} onSaved={() => { saved += 1; throw new Error("synthetic refresh failure"); }} />));
  await change(by<HTMLTextAreaElement>("textarea"), "Confirmed note");
  await click(by<HTMLInputElement>("input[type=checkbox]"));
  await click(by<HTMLButtonElement>("button[type=submit]"));
  check(Number(requests.length) === 8 && Number(saved) === 2, "confirmed refresh-failed save must occur once");
  check(by<HTMLFieldSetElement>("fieldset").disabled && by("[role=alert]").textContent?.includes("Save confirmed"), "stale view must stay locked after verified receipt");
  check(!document.querySelector("form > div button[type=button]"), "confirmed save must not offer a write retry");
  await click(by<HTMLButtonElement>("button[type=submit]"));
  check(Number(requests.length) === 8, "stale view must not send another write");
  AuthStorage.clearAuth();
}

void run().then(() => {
  console.log("CAPTURE_BROWSER_PASS");
}, (error: unknown) => {
  console.error(`CAPTURE_BROWSER_FAIL: ${  error instanceof Error ? error.message : String(error)}`);
});
