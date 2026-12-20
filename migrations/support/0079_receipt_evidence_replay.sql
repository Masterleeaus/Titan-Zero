{{lock}}

ALTER TABLE public.service_invoice_payments
 ADD COLUMN IF NOT EXISTS received_on date,
 ADD COLUMN IF NOT EXISTS payment_reference text,
 ADD COLUMN IF NOT EXISTS evidence_note text,
 ADD COLUMN IF NOT EXISTS recorded_by text;

DO $receipt_schema$
DECLARE
 target_table regclass := 'public.service_invoice_payments'::regclass;
 complete_rule pg_constraint%ROWTYPE;
 candidate_expression text;
BEGIN
 IF EXISTS (
  SELECT 1 FROM (
   VALUES ('received_on', 'date'::regtype), ('payment_reference', 'text'::regtype),
          ('evidence_note', 'text'::regtype), ('recorded_by', 'text'::regtype)
  ) AS expected(name, type_id)
  LEFT JOIN pg_attribute AS column_info
   ON column_info.attrelid = target_table AND column_info.attname = expected.name
   AND column_info.attnum > 0 AND NOT column_info.attisdropped
  WHERE column_info.atttypid IS DISTINCT FROM expected.type_id
   OR column_info.atttypmod <> -1 OR column_info.attnotnull
   OR column_info.atthasdef OR column_info.attidentity <> '' OR column_info.attgenerated <> ''
 ) THEN
  RAISE EXCEPTION '0079: unexpected payment evidence columns; no schema changes applied';
 END IF;

 SELECT * INTO complete_rule FROM pg_constraint
 WHERE conrelid = target_table AND conname = 'service_invoice_payment_evidence_complete';
 IF NOT FOUND THEN
  ALTER TABLE public.service_invoice_payments
   ADD CONSTRAINT service_invoice_payment_evidence_complete CHECK ({{predicate}}
   );
 ELSE
  -- The existing rule must be identical and validated; NOT VALID is only
  -- used for the temporary comparison, never for the permanent check.
  ALTER TABLE public.service_invoice_payments
   ADD CONSTRAINT service_invoice_payment_evidence_0079_compare CHECK ({{predicate}}
   ) NOT VALID;
  SELECT pg_get_expr(conbin, conrelid) INTO STRICT candidate_expression
   FROM pg_constraint
   WHERE conrelid = target_table AND conname = 'service_invoice_payment_evidence_0079_compare';
  IF complete_rule.contype <> 'c' OR NOT complete_rule.convalidated
    OR complete_rule.connoinherit
    OR pg_get_expr(complete_rule.conbin, target_table) IS DISTINCT FROM candidate_expression THEN
   RAISE EXCEPTION '0079: unexpected payment evidence check; no schema changes applied';
  END IF;
  ALTER TABLE public.service_invoice_payments
   DROP CONSTRAINT service_invoice_payment_evidence_0079_compare;
 END IF;
END $receipt_schema$;
