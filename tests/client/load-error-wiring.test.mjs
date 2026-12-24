import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const read = path => readFileSync(new URL("../../" + path, import.meta.url), "utf8");

test("load error panel: announces the failure and offers one retry at a time", () => {
  const source = read("client/src/components/ui/load-error.tsx");
  assert.match(source, /role="alert"/);
  assert.match(source, /We couldn't load your \{what\}/);
  assert.match(source, /disabled=\{retrying\}/);
  assert.match(source, /onClick=\{onRetry\}/);
});

// A failed list load must not look like an empty list or a row of zeros (#1404).
const pages = [
  ["client/src/pages/Calls.tsx", /\{callsError \? \(\s*<LoadError what="calls"/],
  ["client/src/pages/Campaigns.tsx", /\) : campaignsError \? \(\s*<LoadError what="campaigns"[\s\S]*?\) : campaigns\.length === 0 \?/],
  ["client/src/pages/Agents.tsx", /\) : agentsError \? \(\s*<LoadError what="agents"[\s\S]*?\) : filteredAgents\.length === 0 \?/],
  ["client/src/pages/FlowsPage.tsx", /\{flowsError \? \(\s*<LoadError what="flows"[\s\S]*?\) : !flows \|\| flows\.length === 0 \?/],
];
for (const [path, pattern] of pages) {
  test(`load error panel: ${path.split("/").pop()} shows the error before its empty state`, () => {
    const source = read(path);
    assert.match(source, /import \{ LoadError \} from "@\/components\/ui\/load-error";/);
    assert.match(source, pattern);
    assert.match(source, /refetch/);
  });
}

test("retired call analytics never pretends to load records; canonical reports retain explicit error state", () => {
  const source=read("client/src/pages/Analytics.tsx");
  assert.doesNotMatch(source,/\bCallAnalytics\b|\/api\/analytics|export-pdf/);
  assert.match(source,/Return to dashboard/);
  const report=read("client/src/components/business-reporting/NativeBusinessReports.tsx");
  assert.match(report,/<ReportError error=\{q.error\} onRetry=\{\(\)=>void q.refetch\(\)\}\/>/);
});
