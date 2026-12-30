import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { toast } from 'sonner';

import { session } from '../../auth/app';
import { changePassword } from '../../auth/password';
import { Button } from '../../components/ui/Button';
import {
  AlertDialog,
  AlertDialogCancel,
  DialogActions,
  DialogFooter,
} from '../../components/ui/Dialog';
import { useT } from '../../i18n/useT';
import { Field, PasswordInput, RuleField, StepAlert } from '../sign-in/parts';
import { Body, Header, Primary, Title, Username } from './Reauthentication';

// «ЗМІНИТИ ПАРОЛЬ»: the current password and the new one. The current one is the proof, so no
// re-authentication comes first (*Auth model*).

/** A refusal, where it is said, and a count that re-inserts it so a repeat is announced again. */
type Said = { on: 'current' | 'next' | 'step'; sentence: string; n: number };

export function ChangePassword({
  open,
  email,
  onClose,
}: {
  open: boolean;
  email: string;
  onClose: () => void;
}) {
  const t = useT();
  const p = t.profile.password;
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  // Sent: nothing can recall it, so both buttons are busy and nothing closes the dialog.
  const [saving, setSaving] = useState(false);
  const [said, setSaid] = useState<Said>();
  const presses = useRef(0);
  const currentRef = useRef<HTMLInputElement>(null);
  const nextRef = useRef<HTMLInputElement>(null);

  // The passwords are this account's: another one in the tab ends the dialog.
  const changes = useSyncExternalStore(session.subscribe, session.accountChanges);
  const [opened] = useState(changes);
  const leave = useEffectEvent(onClose);
  useEffect(() => {
    if (changes !== opened) leave();
  }, [changes, opened]);
  // After the commit, so the field already carries `aria-invalid` and its sentence when focused.
  useEffect(() => {
    if (said?.on === 'current') currentRef.current?.focus();
    if (said?.on === 'next') nextRef.current?.focus();
  }, [said]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    const n = ++presses.current;
    const say = (on: Said['on'], sentence: string) => setSaid({ on, sentence, n });
    if (!current) return say('current', t.auth.password.missing);
    if (!next) return say('next', t.auth.setPassword.rule);
    setSaid(undefined);
    setSaving(true);
    const done = await changePassword(session, next, current);
    // Another account in the tab has closed this dialog: the page and the toast are its now.
    if (session.accountChanges() !== opened) return;
    setSaving(false);
    if (done === 'set') {
      toast.success(p.change.toast);
      onClose();
    } else if (done === 'wrongCurrent') say('current', t.reauth.password.wrong);
    else if (done === 'rule') say('next', t.auth.setPassword.rule);
    else if (done === 'reused') say('next', p.change.reused);
    else if (done === 'tooMany') say('step', t.auth.tooMany);
    else if (done === 'offline') say('step', t.auth.offline);
    else say('step', p.change.failed);
  }

  const onNext = said?.on === 'next' ? said : undefined;
  return (
    <AlertDialog
      open={open}
      anchor="top"
      onOpenChange={(to) => !to && !saving && onClose()}
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        currentRef.current?.focus();
      }}
    >
      <form noValidate onSubmit={(event) => void submit(event)}>
        <Header title={<Title>{p.change.title}</Title>} lead={p.others} />
        <Body>
          <Username email={email} />
          <div className="flex flex-col gap-2">
            <Field label={p.current} error={said?.on === 'current' ? said.sentence : undefined}>
              {(id, describedBy) => (
                <PasswordInput
                  id={id}
                  inputRef={currentRef}
                  autoComplete="current-password"
                  autoFocus={false}
                  value={current}
                  busy={saving}
                  invalid={said?.on === 'current'}
                  describedBy={describedBy}
                  onChange={setCurrent}
                />
              )}
            </Field>
            <RuleField
              label={t.auth.setPassword.label}
              rule={t.auth.setPassword.rule}
              refusal={onNext}
            >
              {(id, describedBy) => (
                <PasswordInput
                  id={id}
                  inputRef={nextRef}
                  autoComplete="new-password"
                  autoFocus={false}
                  value={next}
                  busy={saving}
                  invalid={onNext !== undefined}
                  describedBy={describedBy}
                  onChange={setNext}
                />
              )}
            </RuleField>
          </div>
        </Body>
        <DialogFooter>
          <DialogActions
            cancel={
              <AlertDialogCancel asChild>
                {/* Busy without `disabled`, which would drop focus to the page. */}
                <Button
                  variant="outline"
                  className="aria-disabled:pointer-events-none aria-disabled:opacity-70 max-md:w-full"
                  aria-disabled={saving || undefined}
                >
                  {t.profile.signOutEverywhere.confirm.cancel}
                </Button>
              </AlertDialogCancel>
            }
          >
            <Primary busy={saving}>{saving ? t.auth.setPassword.busy : p.change.action}</Primary>
          </DialogActions>
          {said?.on === 'step' && <StepAlert n={said.n}>{said.sentence}</StepAlert>}
        </DialogFooter>
      </form>
    </AlertDialog>
  );
}
