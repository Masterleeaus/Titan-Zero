import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ThemeProvider, useTheme } from "@/components/ThemeProvider";
import { BrandingProvider, useBranding } from "@/components/BrandingProvider";

const key = ["/api/branding"];
const cacheKey = "agentlabs-branding:v3";
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
function check(value: unknown, message: string): asserts value {
  if (!value) throw Error(message);
}
async function waitFor(fn: () => unknown, message: string) {
  for (let i = 0; i < 100; i++) {
    if (fn()) return;
    await act(async () => { await delay(30); });
  }
  throw Error(message);
}
function Consumer() {
  const { theme, setTheme } = useTheme();
  const { branding, currentLogo } = useBranding();
  return <div id="shell-alive" data-theme={theme} data-logo={currentLogo ?? ""}>
    <span id="name">{branding.app_name}</span><span id="tagline">{branding.app_tagline}</span>
    <button onClick={() => setTheme("dark")}>Dark</button>
  </div>;
}
async function run() {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.getElementById("shell-branding-test")!;
  const originalGet = Storage.prototype.getItem;
  const originalSet = Storage.prototype.setItem;
  let payload: unknown = { app_name: "Supercharged", theme_primary: 32, app_tagline: { broken: true }, logo_url: [] };
  let reads = 0;
  function mount() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, queryFn: async ({ queryKey }) => {
      check(queryKey[0] === key[0], "unexpected query");
      reads++;
      return payload;
    } } } });
    const root = createRoot(host);
    return { client, root, render: () => root.render(<QueryClientProvider client={client}><ThemeProvider><BrandingProvider><Consumer/></BrandingProvider></ThemeProvider></QueryClientProvider>) };
  }
  function assertDefault() {
    check(document.querySelector('#shell-alive[data-theme="light"][data-logo=""]'), "default shell missing");
    check(document.getElementById("name")?.textContent === "Titan Zero", "wrong default name");
    check(document.getElementById("tagline")?.textContent === "", "wrong default tagline");
    check(document.documentElement.style.getPropertyValue("--primary") === "", "invalid primary retained");
  }
  Storage.prototype.getItem = function () { throw Error("fixture storage denied"); };
  Storage.prototype.setItem = function () { throw Error("fixture storage denied"); };
  try {
    const { client, root, render } = mount();
    await act(async () => render());
    await waitFor(() => reads >= 1 && document.getElementById("shell-alive"), "storage denial crashed shell");
    assertDefault();
    await act(async () => { host.querySelector("button")!.click(); });
    check(document.querySelector('#shell-alive[data-theme="dark"]') && document.documentElement.classList.contains("dark"), "blocked storage prevented in-memory theme");
    await act(async () => root.unmount()); client.clear();
  } finally {
    Storage.prototype.getItem = originalGet;
    Storage.prototype.setItem = originalSet;
  }
  localStorage.setItem("theme", "bad theme");
  localStorage.setItem(cacheKey, JSON.stringify({ timestamp: Date.now(), data: payload }));
  const { client, root, render } = mount();
  await act(async () => render());
  await waitFor(() => reads >= 2 && document.getElementById("shell-alive"), "corrupt cache crashed shell");
  assertDefault();
  payload = { app_name: "Fixture Name", app_tagline: "Fixture tagline", logo_url: "/fixture.svg", theme_primary: "#123456", theme_website_accent: "#112233" };
  await act(async () => { await client.invalidateQueries({ queryKey: key }); });
  await waitFor(() => document.getElementById("name")?.textContent === "Fixture Name" && document.documentElement.style.getPropertyValue("--brand-light"), "valid branding failed to recover");
  check(document.querySelector('#shell-alive[data-logo="/fixture.svg"]'), "valid logo missing");
  check(document.getElementById("tagline")?.textContent === "Fixture tagline", "valid tagline missing");
  await act(async () => { client.setQueryData(key, { app_name: "Fixture updated", theme_primary: "#invalid", theme_website_accent: "#invalid", app_tagline: [] }); await delay(0); });
  await waitFor(() => document.getElementById("name")?.textContent === "Fixture updated", "bad refresh not sanitized");
  for (const variable of ["--primary", "--brand", "--brand-light", "--brand-dark"]) {
    check(document.documentElement.style.getPropertyValue(variable) === "", "stale color: " + variable);
  }
  check(document.getElementById("tagline")?.textContent === "", "malformed refreshed tagline displayed");
  await act(async () => root.unmount()); client.clear();
}
void run().then(() => console.log("SHELL_BRANDING_BROWSER_PASS"), e => console.error("SHELL_BRANDING_BROWSER_FAIL: " + String(e)));
