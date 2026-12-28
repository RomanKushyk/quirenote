import type { Registration } from '../../auth/passkey';
import type { Dict } from '../../i18n/messages';

/** The offer's sentence for a passkey that was not created, on the card and in the step alike; a
 *  Google session's is the list's own note. */
export const passkeyRefusal = (
  t: Dict,
  made: Exclude<Registration, 'created' | 'reauthenticate'>,
): string =>
  ({
    exists: t.auth.addPasskey.exists,
    notCreated: t.auth.addPasskey.notCreated,
    googleSession: t.profile.passkeys.google,
    offline: t.auth.offline,
    failed: t.auth.addPasskey.failed,
  })[made];
