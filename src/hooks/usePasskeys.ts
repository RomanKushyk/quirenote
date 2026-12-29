import { useQuery, useQueryClient } from '@tanstack/react-query';

import { passkeyDeps } from '../auth/app';
import { listPasskeys, type PasskeyList } from '../auth/passkey';

export const passkeysKey = ['passkeys'] as const;

/** The account's passkeys, with no window: read at every mount and every focus, since a passkey
 *  registered on another device or in another tab is news this tab cannot otherwise learn. A Google
 *  session's answer is data; a failed read is `failed` while no list is held, and never thrown,
 *  since the account stays. */
export function usePasskeys(): PasskeyList | undefined {
  const { data, error } = useQuery({
    queryKey: passkeysKey,
    queryFn: async () => {
      const list = await listPasskeys(passkeyDeps);
      if (list.kind === 'failed') throw new Error('the relay did not list the passkeys');
      return list;
    },
    staleTime: 0,
    retry: false,
    networkMode: 'always',
  });
  if (data !== undefined) return data;
  return error === null ? undefined : { kind: 'failed' };
}

/** Drops a passkey this page has deleted, then reads the list again: the drop stands if that read
 *  fails, and the read cancels one already out, whose older answer would bring the card back. */
export function useDropPasskey(): (id: string) => void {
  const client = useQueryClient();
  return (id) => {
    client.setQueryData<PasskeyList>(passkeysKey, (list) =>
      list?.kind === 'passkeys'
        ? { ...list, passkeys: list.passkeys.filter((p) => p.id !== id) }
        : list,
    );
    void client.invalidateQueries({ queryKey: passkeysKey });
  };
}

/** Reads the list again, once this page has created a passkey. */
export function useReadPasskeysAgain(): () => void {
  const client = useQueryClient();
  return () => void client.invalidateQueries({ queryKey: passkeysKey });
}
