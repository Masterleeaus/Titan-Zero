import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
const journey = readFileSync(new URL("../../client/src/pages/CleaningJourneyPages.tsx", import.meta.url), "utf8");
const training = readFileSync(new URL("../../client/src/pages/CleaningPages.tsx", import.meta.url), "utf8");
test("public Academy describes learning and prerequisites without promising unverified assessment outcomes", () => {
  for (const copy of [
    "Published lesson guidance and prerequisite access status for enrolled learners.",
    "Practical assessment and work eligibility require separate human verification.",
    "Learning access or prerequisite unlocking does not confer accreditation, a licence or workplace competence.",
  ]) assert.ok(journey.includes(copy));
  for (const copy of [
    "Learning access and prerequisite unlocking are not a licence or competency certification.",
    "Prerequisite status helps enrolled learners see which lessons are unlocked; it is not a completion record.",
    "Practical assessment and evidence requirements need separate qualified human review.",
    "Course material does not certify practical competence or grant work eligibility.",
  ]) assert.ok(training.includes(copy));
  for (const old of [
    "Knowledge checks, practical assessment criteria and trainer feedback.",
    "Staff competency records that inform appropriate job assignment.",
    "Knowledge checks with explanations and trainer-only answer keys.",
    "Course completion and competency records supported by clear assessment evidence and trainer feedback.",
  ]) assert.ok(!(journey + training).includes(old));
});
test("the public catalogue retains its approved 15 core and eight adjacent tracks", () => {
  assert.ok(journey.includes("15 core cleaning tracks"));
  assert.ok(journey.includes("cleaningServices.slice(0, 15)"));
  assert.ok(journey.includes("8 adjacent service tracks"));
  assert.ok(journey.includes("cleaningServices.slice(15)"));
  assert.ok(training.includes("23 course tracks: 15 core cleaning courses and eight adjacent services."));
});
