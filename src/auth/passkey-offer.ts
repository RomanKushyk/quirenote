/** Which accounts have answered the passkey offer in this browser, as a JSON list of their ids. ONE
 *  KEY FOR ALL, so `/privacy` can name it. */
export const PASSKEY_OFFERED_KEY = 'quirenote-passkey-offered';

/** The list, or an empty one where the browser refuses its storage or holds anything else: the
 *  offer then shows, and the sign-in goes on. */
function answered(): unknown[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(PASSKEY_OFFERED_KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** Whether the account has answered the offer here, so it is not made again. */
export const offerAnswered = (account: string | undefined): boolean =>
  account !== undefined && answered().includes(account);

/** Keeps the account's answer past a sign-out, as an answer to this browser rather than a session. */
export function answerOffer(account: string | undefined): void {
  if (account === undefined || offerAnswered(account)) return;
  try {
    localStorage.setItem(PASSKEY_OFFERED_KEY, JSON.stringify([...answered(), account]));
  } catch {
    // Unwritable storage: the offer comes back at the next sign-in.
  }
}
