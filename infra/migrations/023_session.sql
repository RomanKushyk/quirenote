-- 023 — the sessions the auth relay will keep, one row per signed-in browser (#919, #921)
--
-- APPLIED BY `infra/src/migrate.ts`, which names its files rather than globbing
-- them, so this one is enlisted by `MIGRATIONS` and by nothing else.
--
-- THE EXPAND HALF: nothing writes the table yet; the sweep and the account's deletion delete from
-- it already, and fail until it is here (*User schema and deletes*).
--
-- `id_hash` is the SHA-256 of the id the browser holds, in hex, so the database signs nobody in. It
-- leads the key: a request brings the id alone, and a random key spreads the writes. `access_token`
-- is Cognito's, sealed by its writer. `authenticated_at` is the sign-in Cognito dates, which a
-- deletion and its cancel compare; `created_at` is this row's. `expires_at` is the absolute end,
-- fixed at sign-in; idleness is read from `last_used_at` and never moves it.
--
-- NO KEY TO `app_user`: a sign-in can come before the account's row, and an approval rekeys a
-- pending one. The index is for ending every session of one account; the sweep reads by
-- `expires_at` once a day, which is not worth a write per sign-in.
--
-- EVERY RULE IS HERE: DSQL takes a NOT NULL only at create time, and a later CHECK only
-- `NOT VALID`.
--
-- HAND-WRITTEN, as `010` is: `003` is generated and frozen. The index line is spelt as `003`'s are,
-- for the runner to rewrite.
CREATE TABLE "session" (
	"id_hash" text NOT NULL,
	"user_id" uuid NOT NULL,
	"email" text NOT NULL,
	"username" text NOT NULL,
	"email_verified" boolean NOT NULL,
	"google" boolean NOT NULL,
	"authenticated_at" timestamp with time zone NOT NULL,
	"access_token" text NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"last_used_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "session_id_hash_pk" PRIMARY KEY("id_hash"),
	CONSTRAINT "session_id_hash_ck" CHECK ("session"."id_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "session_window_ck" CHECK ("session"."created_at" < "session"."expires_at")
);
--> statement-breakpoint
CREATE INDEX "session_user_id" ON "session" USING btree ("user_id");
