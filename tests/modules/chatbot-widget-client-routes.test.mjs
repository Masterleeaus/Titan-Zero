// The embeddable chat widget (client/src/widget) must call the routes the server mounts (#788 step 2a).
// It used to call /api/v2/widget/:id and POST /messages, which nothing served.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createWidgetApi, WIDGET_API_PREFIX } from "../../client/src/widget/api.ts";
import { WIRING_PREFIXES } from "../../server/modules/chatbot/wiring/mount.ts";

const PUBLIC_ID = "3f2b1c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const root = new URL("../../", import.meta.url);

function mountedWidgetRoutes() {
  const source = readFileSync(new URL("server/modules/chatbot/wiring/mount.ts", root), "utf8");
  const routes = new Set();
  for (const m of source.matchAll(/router\.(get|post)\("\/:publicId\/([a-z]+)"/g)) routes.add(`${m[1].toUpperCase()} /${m[2]}`);
  return routes;
}

function clientCalls() {
  const calls = [];
  const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  const api = createWidgetApi({
    baseUrl: "https://titanzero.pro",
    publicId: PUBLIC_ID,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      if (String(url).endsWith("/stream")) return new Response("", { status: 200 });
      if (String(url).endsWith("/session")) return reply({ token: "t", expiresAt: 1 });
      if (init?.method === "POST") return reply({ message: { id: "m1", text: "hi" } });
      if (String(url).includes("/messages")) return reply({ messages: [] });
      return reply({});
    },
  });
  return { api, calls };
}

test("the widget uses the mounted public prefix", () => {
  assert.equal(WIDGET_API_PREFIX, WIRING_PREFIXES.widget);
});

test("every call the widget makes is a route the server mounts", async () => {
  const { api, calls } = clientCalls();
  await api.loadConfig();
  await api.createSession("visitor-1");
  await api.sendMessage("t", "hello");
  await api.listMessages("t", "m1");
  await api.openStream("t", new AbortController().signal).catch(() => {});
  const mounted = mountedWidgetRoutes();
  assert.ok(mounted.size >= 5, "router lines found in mount.ts");
  const base = `https://titanzero.pro${WIRING_PREFIXES.widget}/${PUBLIC_ID}`;
  for (const call of calls) {
    assert.ok(call.url.startsWith(base + "/"), call.url);
    const action = new URL(call.url).pathname.slice(new URL(base).pathname.length);
    assert.ok(mounted.has(`${call.method} ${action}`), `${call.method} ${action} is not mounted`);
  }
  assert.deepEqual(calls.map((c) => `${c.method} ${new URL(c.url).pathname.split("/").pop()}`), [
    "GET config", "POST session", "POST message", "GET messages", "GET stream",
  ]);
});

test("the widget script is built and served", () => {
  const pkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
  assert.match(pkg.scripts.build, /npm run build:widget/);
  const server = readFileSync(new URL("server/index.ts", root), "utf8");
  assert.match(server, /express\.static\(path\.join\(process\.cwd\(\), 'dist', 'widget'\)\)/);
});
