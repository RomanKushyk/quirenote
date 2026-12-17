// The browser keeps nothing of the provider's feed: the picker reads the archive through the API
// (*External sources*). A device that still holds the payload and the parse record an earlier build
// wrote has them removed on load, so nothing stale stays in its storage (*Persistence today*).

const FEED_CACHES = ['inzhur:lastFetch', 'inzhur:lastParse'] as const;

export function forgetFeedCaches(): void {
  try {
    for (const key of FEED_CACHES) localStorage.removeItem(key);
  } catch {
    // No storage, or the browser refuses it: there is nothing it could hold.
  }
}
