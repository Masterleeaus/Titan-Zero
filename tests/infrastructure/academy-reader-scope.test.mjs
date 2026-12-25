import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../../client/src/pages/AcademyPage.tsx', import.meta.url), 'utf8');

// These are source-contract checks, not a substitute for an authenticated browser test.
test('Academy query keys contain the current company and actor and remount on a scope change', () => {
  assert.match(page, /const prefix = \["academy", scope\.companyId, scope\.actorId\]/);
  assert.equal((page.match(/queryKey: \[\.\.\.prefix,/g) || []).length, 4);
  assert.match(page, /queryKey: \[\.\.\.prefix, "courses", courseId, "prerequisites", publication\]/);
  assert.match(page, /queryKey: \[\.\.\.prefix, "courses", courseId, "lessons", publication\]/);
  assert.match(page, /queryKey: \[\.\.\.prefix, "courses", courseId, "lessons", lessonId, publication\]/);
  assert.match(page, /<ScopedAcademy key=\{scope\.companyId \+ ":" \+ scope\.actorId\}/);
});
test('Academy request checks exact bearer scope before and after the network read', () => {
  const begin = page.indexOf('async function scopedRead');
  const end = page.indexOf('function ScopedAcademy', begin);
  const read = page.slice(begin, end);
  assert.match(read, /expectedCompanyId: scope\.companyId, expectedActorId: scope\.actorId/);
  assert.match(read, /await response\.json\(\)/);
  assert.ok(read.indexOf('checkedWorkspaceAuthorization') > read.indexOf('await response.json()'));
});
test('Academy does not render cached lesson content during revalidation or after denial', () => {
  assert.match(page, /const freshLessons=.*lessons\.isSuccess&&lessons\.isFetchedAfterMount&&!lessons\.isFetching&&!lessons\.isError.*lessons\.data\.data\.publication===publication/);
  assert.match(page, /const body = stillScoped && course && publication && lessonId && lessonIds\?\.includes\(lessonId\) && detail\.isSuccess && detail\.isFetchedAfterMount && !detail\.isFetching && !detail\.isError && detail\.data\.data\.courseId===course\.courseId && detail\.data\.data\.lessonId===lessonId && detail\.data\.data\.publication===publication/);
  assert.match(page, /staleTime: 0, gcTime: 0/);
  assert.match(page, /refetchOnWindowFocus: "always"/);
  assert.match(page, /refetchInterval: 30000/);
  assert.match(page, /detail\.error\.status === 403/);
});
test('Academy renders equipment, quality, documentation and explicit licensing notices', () => {
  for (const field of ['equipmentAndPpe', 'qualityStandard', 'documentationEvidence', 'officialReferences']) {
    assert.ok(page.includes('body.' + field), 'missing learner section: ' + field);
  }
  assert.match(page, /item\.licenceNotice === true/);
  assert.match(page, /Licence or regulatory restriction/);
});
