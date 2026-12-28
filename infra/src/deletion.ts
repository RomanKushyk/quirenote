// `POST /me/deletion`: the caller deletes their own account, at once or as the 30th Kyiv day after
// the press ends, behind a sign-in under five minutes old; `DELETE /me/deletion` cancels the second
// (*Auth model*, *User schema and deletes*). The deletion is `account-delete.ts`'s; a press after a
// failure goes on from where it stopped, and `purge.ts` runs the scheduled one.
import {
  AdminDeleteUserCommand,
  AdminUserGlobalSignOutCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { deletionLastDay } from '@quirenote/core/deletion';
import { settingsOf } from '@quirenote/core/settings';

import {
  type AccountIdentity,
  deleteAccount,
  signOutEverywhere,
  soleSuperAdmin,
} from './account-delete';
import {
  FORBIDDEN,
  NO_APPLICATION,
  PENDING,
  REJECTED,
  SCHEDULED,
  authorize,
  presentedIn,
} from './authorize';
import { connect } from './dsql';
import {
  CSRF,
  INSUFFICIENT_USER_AUTHENTICATION,
  INTERNAL,
  INVALID,
  NOT_AUTHORIZED,
  REAUTHENTICATED_SECONDS,
  TOO_LARGE,
  type ApiEvent,
  type ApiResult,
  type Declared,
  type EmptyResult,
  bodiless,
  derived,
  json,
  noContent,
  readJson,
  respond,
} from './http';
import { loggable } from './log';
import type { SqlClient } from './migrate';
import { type Notifier, notifier, notify } from './notify';
import { endSessionWith } from './session';

export const DELETION_ROUTE = 'POST /me/deletion';
/** RFC 9110 §9.3.5: the scheduled deletion is the resource, and deleting it cancels it. */
export const CANCEL_ROUTE = 'DELETE /me/deletion';

const DELETED = json(200, '{"status":"deleted"}');
/** RFC 9110 §15.3.3, accepted and not yet done: the day is the last one a cancel is taken. */
const SCHEDULED_FOR = derived({
  statusCode: 202,
  name: 'scheduled',
  headers: [],
  example: { status: 'scheduled', date: '2026-11-29' },
});
/** Idempotent as a DELETE is: the same answer whether a deletion waited or not. */
const CANCELLED = bodiless({ statusCode: 204, name: 'cancelled', headers: [] });
// Its own refusal: the repair is another super-admin, which no press of this one makes.
const SOLE_SUPER_ADMIN = json(409, '{"error":"sole_super_admin"}');

/** What the routes can answer, and the only list of it: `openapi.ts` builds the document from here,
 *  and `deletion.test.ts` proves it against what the routes really answer. */
export const RESPONSES: Record<string, readonly (ApiResult | Declared)[]> = {
  [DELETION_ROUTE]: [
    DELETED,
    SCHEDULED_FOR,
    INVALID,
    TOO_LARGE,
    NOT_AUTHORIZED,
    CSRF,
    INSUFFICIENT_USER_AUTHENTICATION,
    SOLE_SUPER_ADMIN,
    PENDING,
    REJECTED,
    SCHEDULED,
    FORBIDDEN,
    INTERNAL,
  ],
  [CANCEL_ROUTE]: [
    CANCELLED,
    NOT_AUTHORIZED,
    CSRF,
    PENDING,
    REJECTED,
    NO_APPLICATION,
    SCHEDULED,
    FORBIDDEN,
    INTERNAL,
  ],
};

export const REQUEST_BODY = {
  required: true,
  content: {
    'application/json': {
      schema: {
        type: 'object',
        required: ['timing'],
        additionalProperties: false,
        /** When the account goes: at once, or as the 30th Kyiv day after the press ends. */
        properties: { timing: { type: 'string', enum: ['now', 'later'] } },
      },
    },
  },
} as const;

type Timing =
  (typeof REQUEST_BODY.content)['application/json']['schema']['properties']['timing']['enum'][number];
const TIMINGS: readonly unknown[] =
  REQUEST_BODY.content['application/json'].schema.properties.timing.enum;

export interface DeletionDeps {
  user: SqlClient;
  identity: AccountIdentity;
  userPoolId: string | undefined;
  /** Milliseconds, as `Date.now`. */
  now: () => number;
  /** Asks for each notice once its write has landed; a failure is logged and changes no answer. */
  notifier: Notifier;
}

// ONLY WHILE NONE WAITS, so a second press keeps the first one's day and instant. Both writes
// return the row they changed, so a press that changed nothing sends no notice, and the day comes
// with the hold: once held, no later press is let in to send what a failed read of it lost. ONLY
// WHILE ACTIVE, as the disable is guarded on no hold, so whichever of the two commits second is
// refused: a disabled account is never held.
const HOLD = `UPDATE app_user SET deletion_due = $2, deletion_requested_at = $3
               WHERE user_id = $1 AND deletion_due IS NULL AND status = 'active'
              RETURNING deletion_due::text AS due`;
const HELD_DAY = `SELECT deletion_due::text AS due, status FROM app_user WHERE user_id = $1`;
const CANCEL = `UPDATE app_user SET deletion_due = NULL, deletion_requested_at = NULL
                 WHERE user_id = $1 AND deletion_due IS NOT NULL
                RETURNING user_id`;
const RECIPIENT = `SELECT email, settings FROM app_user WHERE user_id = $1`;

export async function deleteOwnAccount(deps: DeletionDeps, event: ApiEvent): Promise<ApiResult> {
  // THE WHOLE BODY IS INSIDE THE CATCH, THE GATE INCLUDED, as `approve.ts` says why.
  try {
    // NO TERMS ASKED, erasure waiting on no acceptance; a caller with no row is a deletion stopped
    // before its identity, which this call finishes, the function shipping no registration switch.
    // A held account is refused here as everywhere: one deletion waits already.
    const gate = await authorize(deps.user, event, { terms: 'optional', now: deps.now });
    if ('refusal' in gate && gate.refusal !== NO_APPLICATION) return gate.refusal;
    const { session } = gate;
    if (session === undefined) return NOT_AUTHORIZED;

    const read = readJson(event);
    if ('statusCode' in read) return read;
    const body = read.value;
    if (
      typeof body !== 'object' ||
      body === null ||
      Array.isArray(body) ||
      Object.keys(body).some((key) => key !== 'timing') ||
      !TIMINGS.includes((body as { timing?: unknown }).timing)
    ) {
      return INVALID;
    }
    const timing = (body as { timing: Timing }).timing;

    // `>=`, as the relay's sign-out everywhere draws the same line.
    if (deps.now() / 1000 - session.authenticatedAt >= REAUTHENTICATED_SECONDS) {
      return INSUFFICIENT_USER_AUTHENTICATION;
    }

    const UserPoolId = deps.userPoolId;
    if (!UserPoolId) {
      console.error('deletion: USER_POOL_ID is not set on this function');
      return INTERNAL;
    }

    if (timing === 'later') {
      // Only an account that holds a row can be held.
      if (!('caller' in gate)) return FORBIDDEN;
      const { userId } = gate.caller;
      if (await soleSuperAdmin(deps.user, userId)) return SOLE_SUPER_ADMIN;
      // SESSIONS FIRST, as the deletion ends them, and this one with the hold: a failure holds nothing,
      // and is asked again in a session the gate still admits.
      await signOutEverywhere(
        deps.user,
        deps.identity,
        UserPoolId,
        gate.caller,
        [session.username],
        session.id,
      );
      const pressed = new Date(deps.now());
      const requestedAt = pressed.toISOString();
      const hold = [userId, deletionLastDay(pressed), requestedAt];
      const [held] = (
        await endSessionWith(deps.user, session.id, () =>
          deps.user.query<{ due: string }>(HOLD, hold),
        )
      ).rows;
      if (held) {
        const params = { requestedAt, lastDay: held.due };
        await notify(deps.notifier, { kind: 'deletion-scheduled', userId, params });
      }
      const day =
        held ??
        (await deps.user.query<{ due: string; status: string }>(HELD_DAY, [userId])).rows[0];
      // A disable that landed after the gate: answered as the gate now answers this account.
      if ('status' in day && day.status !== 'active') return REJECTED;
      const { due } = day;
      return respond(SCHEDULED_FOR, {}, JSON.stringify({ status: 'scheduled', date: due }));
    }

    // Without a row, the session's address, and only one the provider checked: every identity under
    // it is about to go.
    if (!('caller' in gate) && !session.emailVerified) return FORBIDDEN;
    const { userId, email } = 'caller' in gate ? gate.caller : session;
    // Who the notice goes to, read before the row goes. The gate also gives no caller for a held
    // account past its last day, whose row still stands; with no row at all the session's address is
    // what is left, and the default language.
    const recipient =
      'caller' in gate
        ? gate.caller
        : ((await deps.user.query<{ email: string; settings: string | null }>(RECIPIENT, [userId]))
            .rows[0] ?? { email, settings: null });

    const done = await deleteAccount(deps.user, deps.identity, UserPoolId, {
      userId,
      email,
      username: session.username,
      session: session.id,
    });
    if (done === 'sole_super_admin') return SOLE_SUPER_ADMIN;
    // The gate refuses the demo before this, no session carrying its `sub`.
    if (done === 'demo') return FORBIDDEN;
    // Sent though nothing was left to delete: the ask before may have failed after its last delete.
    await notify(deps.notifier, {
      kind: 'account-deleted',
      userId,
      to: { address: recipient.email, language: settingsOf(recipient.settings).language },
      params: { deletedAt: new Date(deps.now()).toISOString() },
    });
    return DELETED;
  } catch (err) {
    console.error('deletion failed', loggable(err));
    return INTERNAL;
  }
}

/** The cancel takes no fresher sign-in than the one that followed the request: the gate admits
 *  only that one, and refuses an older one with the day, as every route does. */
export async function cancelDeletion(
  deps: DeletionDeps,
  event: ApiEvent,
): Promise<ApiResult | EmptyResult> {
  try {
    const gate = await authorize(deps.user, event, {
      terms: 'optional',
      held: 'cancel',
      now: deps.now,
    });
    if ('refusal' in gate) return gate.refusal;
    const { userId } = gate.caller;
    const lifted = await deps.user.query(CANCEL, [userId]);
    if (lifted.rows.length > 0) {
      const params = { cancelledAt: new Date(deps.now()).toISOString() };
      await notify(deps.notifier, { kind: 'deletion-cancelled', userId, params });
    }
    return noContent(CANCELLED, {});
  } catch (err) {
    console.error('deletion cancel failed', loggable(err));
    return INTERNAL;
  }
}

const identityClient = new CognitoIdentityProviderClient({});
const sdk: AccountIdentity = {
  adminUserGlobalSignOut: (input) => identityClient.send(new AdminUserGlobalSignOutCommand(input)),
  adminDeleteUser: (input) => identityClient.send(new AdminDeleteUserCommand(input)),
  listUsers: (input) => identityClient.send(new ListUsersCommand(input)),
};

export async function handler(event: ApiEvent): Promise<ApiResult | EmptyResult> {
  const shown = presentedIn(event);
  if ('statusCode' in shown) return shown;
  // A connection failure answers rather than throws, as the applications endpoint's does.
  const client = await connect().catch((err: unknown) => {
    console.error('deletion connect failed', err);
    return undefined;
  });
  if (client === undefined) return INTERNAL;

  try {
    const deps = {
      user: client,
      identity: sdk,
      userPoolId: process.env.USER_POOL_ID,
      now: Date.now,
      notifier,
    };
    return event.routeKey === CANCEL_ROUTE
      ? await cancelDeletion(deps, event)
      : await deleteOwnAccount(deps, event);
  } finally {
    await client.end().catch((err: unknown) => console.error('deletion disconnect failed', err));
  }
}
