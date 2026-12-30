import { Check, ChevronRight, CircleAlert, Copy } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';

import { LoneLegalLine, ScreenLegalLine } from '../app/LegalLine';
import {
  cancelPasskey,
  passkeyDeps,
  session,
  tabStorage,
  useGoogle,
  useSessionStatus,
} from '../auth/app';
import {
  arrivedPurpose,
  arrivedReauthentication,
  forgetReauthentication,
  type ReauthPurpose,
} from '../auth/google';
import { addPasskey, type PasskeyList } from '../auth/passkey';
import type { Passkey } from '../auth/relay';
import { Block, Dash, PlaceholderScreen } from '../components/loading/Placeholder';
import { Button } from '../components/ui/Button';
import { buttonVariants } from '../components/ui/button-variants';
import { Card } from '../components/ui/Card';
import { ScreenHeader } from '../components/ui/ScreenHeader';
import { useHold } from '../hooks/loading';
import { useFormat } from '../hooks/useFormat';
import { useAccount, useMe, useReadAccountAgain } from '../hooks/queries';
import { useHeldList } from '../hooks/useHeldList';
import {
  passkeysKey,
  useDropPasskey,
  usePasskeys,
  useReadPasskeysAgain,
} from '../hooks/usePasskeys';
import { accountKey, meKey } from '../lib/me-key';
import { useT } from '../i18n/useT';
import type { AccountData, MeData } from '../lib/repository';
import { usedUp } from '../auth/signed-out';
import { ChangePassword } from './profile/ChangePassword';
import { CreatePasskey } from './profile/CreatePasskey';
import { DeleteAccount } from './profile/DeleteAccount';
import { DeletePasskey } from './profile/DeletePasskey';
import { passkeyRefusal } from './profile/passkey-refusal';
import { PasskeyCard } from './profile/PasskeyCard';
import { insideWindow } from './profile/reauth-window';
import type { Ways } from './profile/Reauthentication';
import { SetPassword } from './profile/SetPassword';
import { SignOutEverywhere } from './profile/SignOutEverywhere';
import { Divider, SectionLabel, SettingRow } from './Settings';
import { PasskeyMark, StepAlert } from './sign-in/parts';

// THE OWN ACCOUNT: the caller from the load's `GET /me` and the profile's fields from
// `GET /me/account`, read on demand; the passkeys are the relay's list. Signed out, or before the
// session is known, the shell stands alone and nothing is asked, as a screen behind the view.
type Shown = MeData & AccountData;
type Arrived = ReturnType<typeof arrivedReauthentication>;
/** Back from Google: what the trip was for, and how it came back. */
type Back = { arrived: NonNullable<Arrived>; purpose: ReauthPurpose };
type Opened = { n: number; open: boolean; email: string; ways: Ways; arrived?: Arrived };
const CLOSED: Opened = {
  n: 0,
  open: false,
  email: '',
  ways: { password: true, google: false, passkey: false },
};

export function Profile() {
  const signedIn = useSessionStatus() === 'signedIn';
  const location = useLocation();
  const navigate = useNavigate();
  // BACK FROM GOOGLE, read at mount and the entry used up at once, so a reload opens nothing.
  const [back, setBack] = useState<Back | undefined>(() => {
    const arrived = arrivedReauthentication(location.state);
    return arrived && { arrived, purpose: arrivedPurpose(location.state) };
  });
  useEffect(() => {
    if (arrivedReauthentication(location.state)) void navigate(...usedUp(location));
  }, [location, navigate]);
  // A page that loads here is no trip to Google: one the tab still marks was abandoned, so a later
  // callback in it is a sign-in's. The callback forgets its own before landing.
  useEffect(() => forgetReauthentication(tabStorage()), []);
  // Held here, outside the account: signing out everywhere empties the page before it leaves, and
  // the dialog stays busy meanwhile. A fresh key per open resets it while a closed one exits; they
  // are siblings, so each key names its dialog too.
  const [everywhere, setEverywhere] = useState<Opened>(CLOSED);
  const [deletion, setDeletion] = useState<Opened & { timing?: 'now' | 'later' }>(CLOSED);
  const [creation, setCreation] = useState<Opened>(CLOSED);
  const [removal, setRemoval] = useState<Opened & { passkey?: Passkey; neighbours?: string[] }>(
    CLOSED,
  );
  const [password, setPassword] = useState<Opened & { first?: boolean }>(CLOSED);
  const readAccountAgain = useReadAccountAgain();
  const readPasskeysAgain = useReadPasskeysAgain();
  const dropPasskey = useDropPasskey();
  return (
    <>
      {/* Signed out the page draws nothing, and the legal line takes its top (§ Wave 39). */}
      {!signedIn && <LoneLegalLine />}
      {signedIn && (
        <Account
          back={back}
          onSignOutEverywhere={(email, ways, from) => {
            setBack(undefined);
            setEverywhere(({ n }) => ({ n: n + 1, open: true, email, ways, arrived: from }));
          }}
          onDelete={(email, ways, from, timing) => {
            setBack(undefined);
            setDeletion(({ n }) => ({ n: n + 1, open: true, email, ways, arrived: from, timing }));
          }}
          onBackSpent={() => setBack(undefined)}
          onPassword={(email, ways, first, from) => {
            setBack(undefined);
            setPassword(({ n }) => ({ n: n + 1, open: true, email, ways, first, arrived: from }));
          }}
          onCreatePasskey={(email, ways) =>
            setCreation(({ n }) => ({ n: n + 1, open: true, email, ways }))
          }
          onPasskeyCreated={readPasskeysAgain}
          onDeletePasskey={(email, ways, passkey, neighbours) =>
            setRemoval(({ n }) => ({ n: n + 1, open: true, email, ways, passkey, neighbours }))
          }
        />
      )}
      {everywhere.n > 0 && (
        <SignOutEverywhere
          key={`everywhere-${everywhere.n}`}
          open={everywhere.open}
          email={everywhere.email}
          ways={everywhere.ways}
          arrived={everywhere.arrived}
          onClose={closeEverywhere}
        />
      )}
      {deletion.n > 0 && (
        <DeleteAccount
          key={`deletion-${deletion.n}`}
          open={deletion.open}
          email={deletion.email}
          ways={deletion.ways}
          arrived={deletion.arrived}
          timing={deletion.timing}
          onClose={() => setDeletion((was) => (was.open ? { ...was, open: false } : was))}
        />
      )}
      {password.n > 0 &&
        (password.first ? (
          <SetPassword
            key={`password-${password.n}`}
            open={password.open}
            email={password.email}
            ways={password.ways}
            arrived={password.arrived}
            onClose={closePassword}
            onSet={() => readAccountAgain({ passwordSet: true })}
            onReadAgain={readAccountAgain}
          />
        ) : (
          <ChangePassword
            key={`password-${password.n}`}
            open={password.open}
            email={password.email}
            onClose={closePassword}
          />
        ))}
      {creation.n > 0 && (
        <CreatePasskey
          key={`creation-${creation.n}`}
          open={creation.open}
          email={creation.email}
          ways={creation.ways}
          onClose={() => setCreation((was) => (was.open ? { ...was, open: false } : was))}
          onCreated={readPasskeysAgain}
        />
      )}
      {removal.passkey && (
        <DeletePasskey
          key={`removal-${removal.n}`}
          open={removal.open}
          email={removal.email}
          ways={removal.ways}
          passkey={removal.passkey}
          neighbours={removal.neighbours ?? []}
          onClose={() => setRemoval((was) => (was.open ? { ...was, open: false } : was))}
          onDeleted={dropPasskey}
        />
      )}
    </>
  );

  function closeEverywhere() {
    setEverywhere((was) => (was.open ? { ...was, open: false } : was));
  }
  function closePassword() {
    setPassword((was) => (was.open ? { ...was, open: false } : was));
  }
}

const CARD = 'p-[22px]';

function Account({
  back,
  onSignOutEverywhere,
  onDelete,
  onBackSpent,
  onPassword,
  onCreatePasskey,
  onPasskeyCreated,
  onDeletePasskey,
}: {
  back: Back | undefined;
  onSignOutEverywhere: (email: string, ways: Ways, arrived?: Arrived) => void;
  onDelete: (email: string, ways: Ways, arrived?: Arrived, timing?: 'now' | 'later') => void;
  onBackSpent: () => void;
  /** The password's block: changing it, or the `first` one. */
  onPassword: (email: string, ways: Ways, first: boolean, arrived?: Arrived) => void;
  /** «Створити ключ доступу» behind a sign-in too old for it. */
  onCreatePasskey: (email: string, ways: Ways) => void;
  onPasskeyCreated: () => void;
  onDeletePasskey: (email: string, ways: Ways, passkey: Passkey, neighbours: string[]) => void;
}) {
  const t = useT();
  // The caller is the load's `/me`, the rest the profile's own read: shown once both have answered.
  const caller = useMe();
  const account = useAccount();
  const answered: Shown | undefined = caller && account && { ...caller, ...account };
  const passkeys = usePasskeys();
  const google = useGoogle();
  // A list Google's session cannot read counts as no passkey: Google is a proof the account holds.
  const ways = (me: Shown): Ways => ({
    password: me.passwordSet,
    google: google === true && me.googleLinked,
    passkey: passkeys?.kind === 'passkeys' && passkeys.passkeys.length > 0,
  });
  // The dialog reopens once the account and its list have landed, which its first state reads.
  useEffect(() => {
    if (back === undefined || answered === undefined || passkeys === undefined) return;
    const { arrived, purpose } = back;
    if (purpose === 'signOutEverywhere')
      onSignOutEverywhere(answered.email, ways(answered), arrived);
    else if (purpose === 'setPassword') {
      // One set meanwhile, in another tab, leaves no first one to set.
      if (answered.passwordSet) onBackSpent();
      else onPassword(answered.email, ways(answered), true, arrived);
    }
    // The only super-admin's card offers no deletion, so a return from Google opens none, and is
    // spent so a later read that no longer names them opens none either.
    else if (answered.soleSuperAdmin) onBackSpent();
    else
      onDelete(answered.email, ways(answered), arrived, purpose === 'delete:now' ? 'now' : 'later');
  });
  // Nothing new for a second, then every box held, and held for a while once shown: a page that
  // flashes reads slower than it is.
  const held = useHold(answered === undefined, [meKey, accountKey]);
  if (answered === undefined && !held) return null;
  const me = held ? undefined : answered;

  const page = (
    <div>
      <ScreenHeader title={t.profile.title} subtitle={t.profile.subtitle} />
      <div className="flex flex-col gap-3.5">
        <Card radius={24} className={CARD}>
          <AccountCard me={me} />
        </Card>
        <Card radius={24} className={CARD}>
          <DataCard me={me} />
        </Card>
        <Card radius={24} className={CARD}>
          <SectionLabel>{t.profile.sections.sessions}</SectionLabel>
          <SettingRow
            title={t.profile.signOutEverywhere.title}
            helper={t.profile.signOutEverywhere.helper}
          >
            {me ? (
              <Button variant="outline" onClick={() => onSignOutEverywhere(me.email, ways(me))}>
                {t.profile.signOutEverywhere.open}
              </Button>
            ) : (
              <Block
                kind="link"
                className="h-10 w-[128px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
              />
            )}
          </SettingRow>
        </Card>
        {/* Last, since its list is a read of its own: a list that lands moves nothing below it. */}
        <Card radius={24} className={CARD}>
          <SectionLabel>{t.profile.sections.signIn}</SectionLabel>
          {google === true && (
            <>
              <Facts>
                <Fact name="google" label={t.profile.google}>
                  {me && (me.googleLinked ? t.profile.linked : t.profile.notLinked)}
                </Fact>
              </Facts>
              <Divider />
            </>
          )}
          {/* By what the account has, never by how this session signed in (§ Wave 57). One button for
              both cases, so a first password renames it with focus on it. */}
          <div data-password-block>
            <SettingRow
              title={t.profile.password.title}
              helper={me?.passwordSet === false ? t.profile.password.none : undefined}
            >
              {me ? (
                <Button
                  variant="outline"
                  data-password-open
                  onClick={() => onPassword(me.email, ways(me), !me.passwordSet)}
                >
                  {me.passwordSet ? t.profile.password.openChange : t.profile.password.openFirst}
                </Button>
              ) : (
                <Block
                  kind="link"
                  className="h-10 w-[176px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
                />
              )}
            </SettingRow>
          </div>
          <Divider />
          {/* Held until the account lands, whatever the list has answered. */}
          <Passkeys
            list={me === undefined ? undefined : passkeys}
            held={me === undefined}
            onReauthenticate={() => me && onCreatePasskey(me.email, ways(me))}
            onCreated={onPasskeyCreated}
            onDelete={(passkey, neighbours) =>
              me && onDeletePasskey(me.email, ways(me), passkey, neighbours)
            }
          />
        </Card>
        {/* Fifth and last. The list above it may still move it, which is accepted
            (`docs/superpowers/specs/2026-11-05-layout-refresh/rail-and-account-foot.md`
            § Перенесено). */}
        <Card radius={24} className={CARD}>
          <SectionLabel>{t.profile.sections.delete}</SectionLabel>
          {/* The only super-admin is refused before any press, in the helper's place. */}
          <SettingRow
            title={t.profile.deleteAccount.title}
            helper={
              me?.soleSuperAdmin
                ? t.profile.deleteAccount.superAdmin
                : t.profile.deleteAccount.helper
            }
          >
            {me === undefined ? (
              <Block
                kind="link"
                className="h-10 w-[225px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
              />
            ) : (
              !me.soleSuperAdmin && (
                <Button variant="outlineDanger" onClick={() => onDelete(me.email, ways(me))}>
                  {t.profile.deleteAccount.open}
                </Button>
              )
            )}
          </SettingRow>
        </Card>
      </div>
      {/* With the page, never under its placeholder: it arrives with the content. */}
      {me !== undefined && <ScreenLegalLine />}
    </div>
  );
  return me === undefined ? <PlaceholderScreen>{page}</PlaceholderScreen> : page;
}

function AccountCard({ me }: { me: Shown | undefined }) {
  const t = useT();
  const f = useFormat();
  return (
    <>
      <SectionLabel>{t.profile.sections.account}</SectionLabel>
      <Facts>
        <Fact name="email" label={t.profile.email}>
          {me?.email}
        </Fact>
        {/* A role is shown where it names a privilege: the super-admin's alone (the owner's ruling). */}
        {me?.role === 'super_admin' && (
          <Fact name="role" label={t.profile.role}>
            {t.profile.superAdmin}
          </Fact>
        )}
        <Fact name="since" label={t.profile.since}>
          {me && <span className="font-mono">{f.date(me.memberSince)}</span>}
        </Fact>
      </Facts>
      <Divider />
      <Facts>
        <Fact name="id" label={t.profile.id}>
          {me ? (
            <AccountId id={me.userId} />
          ) : (
            <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <Dash className="min-w-[36ch] font-mono text-small" />
              <Block kind="copy" className="h-[30px] w-[114px] rounded-[8px]" />
            </span>
          )}
        </Fact>
      </Facts>
    </>
  );
}

function DataCard({ me }: { me: Shown | undefined }) {
  const t = useT();
  const f = useFormat();
  return (
    <>
      <SectionLabel>{t.profile.sections.data}</SectionLabel>
      <Facts>
        <Fact name="assets" label={t.profile.assets}>
          {me && <span className="font-mono">{String(me.assets)}</span>}
        </Fact>
        <Fact name="transactions" label={t.profile.transactions}>
          {me && <span className="font-mono">{String(me.transactions)}</span>}
        </Fact>
        {/* None yet reads «—» in the value's own ink: an answer, not a box held. */}
        <Fact name="firstActivity" label={t.profile.firstActivity}>
          {me && (
            <span className="font-mono">
              {me.firstTransaction === undefined ? '—' : f.date(me.firstTransaction)}
            </span>
          )}
        </Fact>
      </Facts>
      <Divider />
      <SettingRow title={t.profile.copyData.title} helper={t.profile.copyData.helper}>
        {me ? (
          <Link to="/settings" className={buttonVariants({ variant: 'outline' })}>
            {t.profile.copyData.open}
            <ChevronRight size={16} aria-hidden />
          </Link>
        ) : (
          <Block
            kind="link"
            className="h-10 w-[175px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
          />
        )}
      </SettingRow>
      <Divider />
      <SettingRow title={t.profile.privacy.title} helper={t.profile.privacy.helper}>
        {me ? (
          <Link to="/privacy" className={buttonVariants({ variant: 'outline' })}>
            {t.profile.privacy.open}
            <ChevronRight size={16} aria-hidden />
          </Link>
        ) : (
          <Block
            kind="link"
            className="h-10 w-[183px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
          />
        )}
      </SettingRow>
      <Divider />
      <SettingRow title={t.profile.terms.title} helper={t.profile.terms.helper}>
        {me ? (
          <Link to="/terms" className={buttonVariants({ variant: 'outline' })}>
            {t.profile.terms.open}
            <ChevronRight size={16} aria-hidden />
          </Link>
        ) : (
          <Block
            kind="link"
            className="h-10 w-[107px] rounded-[10px] max-md:h-11 max-md:rounded-[11px]"
          />
        )}
      </SettingRow>
    </>
  );
}

function Facts({ children }: { children: ReactNode }) {
  return <dl className="flex flex-col gap-2.5">{children}</dl>;
}

/** A key with its value beside it, and under it below the breakpoint. Held, the value is «—». */
function Fact({ name, label, children }: { name: string; label: string; children: ReactNode }) {
  return (
    <div
      data-fact={name}
      className="grid items-baseline gap-x-4 gap-y-0.5 md:grid-cols-[220px_minmax(0,1fr)]"
    >
      <dt className="text-small text-muted">{label}</dt>
      <dd className="min-w-0 text-body font-semibold">{children ?? <Dash />}</dd>
    </div>
  );
}

// «Скопійовано» once the write resolves, never on the click (Primer's copy pattern); a refusal
// says so on the button and leaves the ID selected, to copy by hand. Both last 2 s and are spoken.
const SHOWN_MS = 2000;

function AccountId({ id }: { id: string }) {
  const t = useT();
  const value = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState<{ state: 'copied' | 'failed'; at: number }>();
  useEffect(() => {
    if (shown === undefined) return;
    const timer = setTimeout(() => setShown(undefined), SHOWN_MS);
    return () => clearTimeout(timer);
  }, [shown]);

  const copy = () => {
    // Called in the press itself, where the browser counts the gesture; a throw is a refusal too.
    let written: Promise<void>;
    try {
      written = navigator.clipboard.writeText(id);
    } catch (err) {
      written = Promise.reject(err);
    }
    void written.then(
      () => setShown({ state: 'copied', at: Date.now() }),
      () => {
        const selection = document.getSelection();
        if (value.current !== null && selection !== null) {
          const range = document.createRange();
          range.selectNodeContents(value.current);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        setShown({ state: 'failed', at: Date.now() });
      },
    );
  };

  const [Icon, label, status] =
    shown?.state === 'copied'
      ? [Check, t.profile.copied, t.profile.copiedStatus]
      : shown?.state === 'failed'
        ? [CircleAlert, t.profile.copyFailed, t.profile.copyFailedStatus]
        : [Copy, t.profile.copy, ''];
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span ref={value} className="font-mono text-small font-normal">
        {id}
      </span>
      <Button variant="outline" size="sm" weight="semibold" onClick={copy}>
        <Icon
          size={14}
          aria-hidden
          className={shown?.state === 'failed' ? 'text-neg' : undefined}
        />
        {label}
      </Button>
      {/* The line stays; its words are a new node each time, so a second press is said again. */}
      <span data-copy-status role="status" className="sr-only">
        <span key={shown?.at}>{status}</span>
      </span>
    </span>
  );
}

const NONE: Passkey[] = [];

/** The passkeys, each with its «Видалити…», and «Створити ключ доступу», which opens the OS sheet
 *  itself behind a sign-in inside re-authentication's window and asks for the step otherwise, or when
 *  the relay does. */
function Passkeys({
  list,
  held,
  onReauthenticate,
  onCreated,
  onDelete,
}: {
  list: PasskeyList | undefined;
  held: boolean;
  onReauthenticate: () => void;
  onCreated: () => void;
  /** One card's press, and the other passkeys' IDs: those after it, then those before, nearest first. */
  onDelete: (passkey: Passkey, neighbours: string[]) => void;
}) {
  const t = useT();
  // Held until the first answer, since a Google session has no button; a failed list being read
  // again takes it from no one.
  const [answered, setAnswered] = useState(false);
  if (list !== undefined && !answered) setAnswered(true);
  const [creating, setCreating] = useState(false);
  const [said, setSaid] = useState<{ sentence: string; n: number }>();
  // Each press is a new run, and leaving ends it: its sheet goes, and a late answer lands nowhere.
  const run = useRef(0);
  useEffect(
    () => () => {
      run.current++;
      cancelPasskey();
    },
    [],
  );

  async function create() {
    if (creating) return;
    setSaid(undefined);
    if (!insideWindow(session.authTime())) return onReauthenticate();
    const mine = ++run.current;
    const current = () => mine === run.current;
    setCreating(true);
    const made = await addPasskey(passkeyDeps, current);
    if (!current()) return;
    setCreating(false);
    if (made === 'created') onCreated();
    else if (made === 'reauthenticate') onReauthenticate();
    else setSaid({ sentence: passkeyRefusal(t, made), n: mine });
  }

  function remove(passkey: Passkey) {
    setSaid(undefined);
    const ids = listed.map((p) => p.id);
    const at = ids.indexOf(passkey.id);
    onDelete(passkey, [...ids.slice(at + 1), ...ids.slice(0, at).reverse()]);
  }

  // Laid out unseen while a list that answers soon is out, so landing moves nothing it showed.
  const shown = useHold(list === undefined, [passkeysKey]) || held;
  const note =
    list?.kind === 'google'
      ? t.profile.passkeys.google
      : list?.kind === 'failed'
        ? t.profile.passkeys.failed
        : '';
  const listed = list?.kind === 'passkeys' ? list.passkeys : NONE;
  // A card that leaves is held for its fold (*Interaction rules*).
  const cards = useHeldList(listed, (passkey) => passkey.id, 300);
  return (
    <>
      <SettingRow title={t.profile.passkeys.title} helper={t.profile.passkeys.helper}>
        {held || !answered ? (
          <Block
            kind="link"
            className={`h-10 w-[226px] rounded-[10px] max-md:h-11 max-md:rounded-[11px] ${shown ? '' : 'invisible'}`}
          />
        ) : (
          list?.kind !== 'google' && (
            // Busy without `disabled`, which would drop focus to the page.
            <Button
              variant="outline"
              data-passkey-create
              className="aria-disabled:pointer-events-none aria-disabled:opacity-70"
              aria-disabled={creating || undefined}
              onClick={() => void create()}
            >
              <PasskeyMark />
              {t.auth.addPasskey.create}
            </Button>
          )
        )}
      </SettingRow>
      {list === undefined ? (
        <div className={`mt-2.5 flex flex-col gap-2 ${shown ? '' : 'invisible'}`}>
          {[0, 1, 2].map((i) => (
            <Block key={i} kind="passkey" className="h-[58px] w-full rounded-[15px]" />
          ))}
        </div>
      ) : (
        cards.length > 0 && (
          // The gap folds with a leaving card, and the list's own margin with the only one.
          <ul
            className={`flex flex-col gap-2 transition-[margin] duration-300 ease-soft ${
              listed.length > 0 ? 'mt-2.5' : 'mt-0'
            }`}
          >
            {cards.map(({ key, item: passkey, leaving }) => (
              <li
                key={key}
                inert={leaving || undefined}
                className={`grid grid-cols-[minmax(0,1fr)] transition-[grid-template-rows,margin] duration-300 ease-soft ${
                  leaving ? '-mb-2 grid-rows-[0fr]' : 'grid-rows-[1fr]'
                }`}
              >
                <div
                  className={
                    leaving
                      ? 'min-h-0 animate-out overflow-hidden duration-300 fill-mode-forwards fade-out'
                      : 'min-h-0'
                  }
                >
                  <PasskeyCard passkey={passkey}>
                    <Button
                      variant="outlineDanger"
                      size="sm"
                      className="flex-none"
                      data-passkey-delete={passkey.id}
                      aria-label={t.profile.passkeys.remove.aria(passkey.name)}
                      onClick={() => remove(passkey)}
                    >
                      {t.profile.passkeys.remove.open}
                    </Button>
                  </PasskeyCard>
                </div>
              </li>
            ))}
          </ul>
        )
      )}
      {/* In place before the list lands, so a note that arrives after the page is announced. */}
      <div
        data-passkeys-note
        role="status"
        className={`text-small text-muted ${note ? 'mt-2.5' : ''}`}
      >
        {note}
      </div>
      {said && <StepAlert n={said.n}>{said.sentence}</StepAlert>}
    </>
  );
}
