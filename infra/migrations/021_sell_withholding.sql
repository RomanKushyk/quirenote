-- 021 — a sell may carry the tax withheld from it (#811)
--
-- APPLIED BY `infra/src/migrate.ts` through `MIGRATIONS`, which names its files rather than
-- globbing them.
--
-- HAND-WRITTEN, as `020` is: the live check is `012`'s, and `003` and `012` are frozen, the ledger
-- keying by statement content hash. `schema-generated.test.ts` names the line `003` still carries.
--
-- A WIDENING: every row already there satisfies the wider check. `IF EXISTS` closes the crash
-- window, as in `020`.
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_tax_absent_ck";
--> statement-breakpoint
-- `NOT VALID` appended by the runner (`006`), DSQL refusing a plain `ADD CONSTRAINT`
-- (`infra/docs/dsql-constraints.md`).
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_tax_absent_ck" CHECK ("transaction"."type" IN ('dividend_payout', 'interest_payout', 'sell') OR "transaction"."tax_withheld" IS NULL);
