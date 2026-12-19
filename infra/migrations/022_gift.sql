-- 022 — a gift: units that came in with no price (#894)
--
-- APPLIED BY `infra/src/migrate.ts` through `MIGRATIONS`, which names its files rather than
-- globbing them.
--
-- HAND-WRITTEN, as `020` and `021` are: the live checks are `012`'s, and `003` and `012` are frozen,
-- the ledger keying by statement content hash. `schema-generated.test.ts` names the lines `003`
-- still carries.
--
-- A WIDENING: every row already there satisfies every check below. `IF EXISTS` closes the crash
-- window, as in `020`. `NOT VALID` is appended by the runner (`006`), DSQL refusing a plain
-- `ADD CONSTRAINT` (`infra/docs/dsql-constraints.md`).
--
-- THE TYPE CHECK COMES LAST, so wherever a run stops no gift is admitted before the checks that
-- bind one stand. `transaction_unit_price_absent_ck` and `transaction_tax_absent_ck` are left as
-- they are: both name the types that may carry the field, and a gift may carry neither.
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_amount_ck";
--> statement-breakpoint
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_amount_ck" CHECK (("transaction"."type" = 'gift' AND "transaction"."amount" IS NULL) OR ("transaction"."type" <> 'gift' AND "transaction"."amount" IS NOT NULL AND "transaction"."amount" > 0));
--> statement-breakpoint
-- After the check above, which holds an amount on every other type from here on.
ALTER TABLE "transaction" ALTER COLUMN "amount" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_quantity_absent_ck";
--> statement-breakpoint
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_quantity_absent_ck" CHECK ("transaction"."type" IN ('buy', 'sell', 'reinvest', 'redemption', 'gift') OR "transaction"."quantity" IS NULL);
--> statement-breakpoint
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_quantity_required_ck";
--> statement-breakpoint
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_quantity_required_ck" CHECK ("transaction"."type" NOT IN ('buy', 'sell', 'reinvest', 'redemption', 'gift') OR "transaction"."quantity" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_asset_present_ck";
--> statement-breakpoint
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_asset_present_ck" CHECK ("transaction"."type" NOT IN ('buy', 'sell', 'reinvest', 'redemption', 'dividend_payout', 'interest_payout', 'gift') OR "transaction"."asset_id" IS NOT NULL);
--> statement-breakpoint
ALTER TABLE "transaction" DROP CONSTRAINT IF EXISTS "transaction_type_ck";
--> statement-breakpoint
ALTER TABLE "transaction" ADD CONSTRAINT "transaction_type_ck" CHECK ("transaction"."type" IN ('deposit', 'withdrawal', 'buy', 'sell', 'dividend_payout', 'interest_payout', 'reinvest', 'redemption', 'gift'));
