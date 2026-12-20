import { readFileSync } from 'node:fs';

// 0079 is already tracked in the Drizzle journal. Preserve its original bytes;
// the supported safe runner also needs to apply the same schema more than once.
const header = /^(?<lock>LOCK TABLE public\.service_invoice_payments IN ACCESS EXCLUSIVE MODE;)\n\nALTER TABLE public\.service_invoice_payments\n ADD COLUMN received_on date,\n ADD COLUMN payment_reference text,\n ADD COLUMN evidence_note text,\n ADD COLUMN recorded_by text,\n ADD CONSTRAINT service_invoice_payment_evidence_complete CHECK \((?<predicate>[\s\S]+?)\n \);$/m;

export function replayableReceiptEvidence0079(source) {
  const match = header.exec(source);
  // Require the historical one-transaction shape rather than silently
  // applying a shim to a different migration.
  if (!match || !/\nBEGIN;\nLOCK TABLE/.test(source) || !/\nCOMMIT;\s*$/.test(source)) {
    throw new Error('0079 journal SQL does not match the safe-runner replay contract');
  }

  return source.replace(header, (_, lock, predicate) => {
    const template = readFileSync(new URL('../migrations/support/0079_receipt_evidence_replay.sql', import.meta.url), 'utf8').trimEnd();
    return template.replace(/\{\{(lock|predicate)\}\}/g, (_, name) => name === 'lock' ? lock : predicate);
  });
}
