import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { replayableReceiptEvidence0079 } from '../../scripts/migration-0079-replay.mjs';

const journal = readFileSync(new URL('../../migrations/0079_service_invoice_payment_evidence.sql', import.meta.url), 'utf8');

test('0079 runner keeps the journal transaction, lock, evidence predicate and trigger authority', () => {
  const replay = replayableReceiptEvidence0079(journal);
  const guard = 'CREATE OR REPLACE FUNCTION public.guard_service_invoice_payment_evidence()';
  assert.equal(replay.substring(replay.indexOf(guard)), journal.substring(journal.indexOf(guard)));
  const predicate = journal.match(/ADD CONSTRAINT service_invoice_payment_evidence_complete CHECK \(([\s\S]+?)\n \);/)[1];
  assert.equal(replay.split(predicate).length, 3);
  assert.ok(replay.includes('BEGIN;\nLOCK TABLE public.service_invoice_payments IN ACCESS EXCLUSIVE MODE;'));
  for (const name of ['received_on', 'payment_reference', 'evidence_note', 'recorded_by']) {
    assert.match(replay, new RegExp(`ADD COLUMN IF NOT EXISTS ${name} (?:date|text)`));
  }
  assert.match(replay, /NOT complete_rule\.convalidated/);
  assert.match(replay, /IS DISTINCT FROM candidate_expression/);
  assert.match(replay, /DROP CONSTRAINT service_invoice_payment_evidence_0079_compare/);
});

test('0079 safe runner refuses a changed journal schema layout or broken transaction', () => {
  for (const changed of [
    journal.replace('received_on date', 'received_on text'),
    journal.replace('BEGIN;', ''),
    journal.replace('COMMIT;', ''),
  ]) {
    assert.throws(() => replayableReceiptEvidence0079(changed), /does not match the safe-runner replay contract/);
  }
});
