import { afterEach, describe, expect, it, vi } from 'vitest';

import { ANSWER_MS, type RelayAnswer, type RelayCall, type RelayRoute } from './relay';
import { createSession, type Locks } from './session';

/** The relay's answer to a session check: who is signed in, how long ago, and whether Google is on. */
const ME = (
  sub: string,
  {
    email = `${sub}@example.com`,
    authAge = 0,
    google,
  }: { email?: string; authAge?: number; google?: boolean } = {},
): RelayAnswer => ({
  kind: 'session',
  account: { sub, email, authAge },
  ...(google === undefined ? {} : { google }),
});
const SIGNED_IN: RelayAnswer = { kind: 'signedIn' };
const SIGNED_OUT: RelayAnswer = { kind: 'signedOut' };
const REFUSED = (reason: 'notAuthorized' | 'failed' | 'offline' | 'throttled'): RelayAnswer => ({
  kind: 'refused',
  reason,
});

afterEach(() => void vi.restoreAllMocks());

const LOCK = 'quirenote-auth';
type Mode = 'exclusive' | 'shared';
type Asked = { name: string; mode: Mode };

/** Web Locks as the spec has them, one queue per name, first come first served: an exclusive request
 *  waits for every lock held or asked for before it, a shared one for an exclusive such, and shared
 *  ones run together. `asked` records every request, as the callers name its mode. */
function webLocks(asked: Asked[] = []): Locks {
  type Waiting = { mode: Mode; grant: () => void };
  const names = new Map<string, { shared: number; exclusive: boolean; queue: Waiting[] }>();
  const stateOf = (name: string) => {
    let state = names.get(name);
    if (state === undefined) names.set(name, (state = { shared: 0, exclusive: false, queue: [] }));
    return state;
  };
  const pump = (name: string) => {
    const state = stateOf(name);
    for (let next = state.queue[0]; next; next = state.queue[0]) {
      if (next.mode === 'exclusive' ? state.exclusive || state.shared > 0 : state.exclusive) return;
      state.queue.shift();
      next.grant();
    }
  };
  const request = (name: string, first: unknown, second?: unknown) => {
    const mode: Mode =
      typeof first === 'function' ? 'exclusive' : ((first as { mode?: Mode }).mode ?? 'exclusive');
    const callback = (typeof first === 'function' ? first : second) as () => Promise<unknown>;
    asked.push({ name, mode });
    const state = stateOf(name);
    return new Promise((resolve, reject) => {
      state.queue.push({
        mode,
        grant: () => {
          if (mode === 'exclusive') state.exclusive = true;
          else state.shared += 1;
          void Promise.resolve()
            .then(callback)
            .then(resolve, reject)
            .finally(() => {
              if (mode === 'exclusive') state.exclusive = false;
              else state.shared -= 1;
              pump(name);
            });
        },
      });
      pump(name);
    });
  };
  return { request } as unknown as Locks;
}

/** The states a subscriber saw, one for each change: a repeat of the last is no new state. */
const distinct = <T>(told: T[]) =>
  told.filter((state, i) => i === 0 || JSON.stringify(state) !== JSON.stringify(told[i - 1]));

/** What the browser would do with no lock at all: run at once. */
const noLocks = {
  request: (_: string, first: unknown, second?: unknown) =>
    ((typeof first === 'function' ? first : second) as () => unknown)(),
} as unknown as Locks;

// ONE JAR EVERY TAB SHARES, and a session the relay holds for the cookie in it: a sign-in ends the
// session the request carried and opens another, in the relay, before the cookie lands in the jar. A
// request reads the jar sent and writes it landed.
function browser(latencies: number[]) {
  const jar: { session?: string } = {};
  const live = new Set<string>();
  let serial = 0;
  let inFlight = 0;
  let writing = 0;
  let peak = 0;
  let clash = false;

  const open = () => {
    const id = `session-${++serial}`;
    live.add(id);
    return id;
  };

  function reach(route: RelayRoute, sent: typeof jar): [RelayAnswer, () => void] {
    if (route === 'respond' || route === 'google/complete') {
      live.delete(sent.session ?? '');
      const id = open();
      return [SIGNED_IN, () => (jar.session = id)];
    }
    if (route === 'sign-out') {
      live.delete(sent.session ?? '');
      return [SIGNED_OUT, () => (jar.session = undefined)];
    }
    // A check writes nothing, whichever way it is answered.
    return sent.session !== undefined && live.has(sent.session)
      ? [ME('u-1'), () => undefined]
      : [REFUSED('notAuthorized'), () => undefined];
  }

  const relay: RelayCall = async (route) => {
    const [answer, land] = reach(route, { ...jar });
    const writes = route !== 'session';
    // A call that writes the cookie beside any other, or any other beside one.
    if (writing > 0 || (writes && inFlight > 0)) clash = true;
    inFlight += 1;
    if (writes) writing += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, latencies.shift() ?? 0));
    land();
    inFlight -= 1;
    if (writes) writing -= 1;
    return answer;
  };

  return {
    relay,
    get peak() {
      return peak;
    },
    get clash() {
      return clash;
    },
    signedInEarlier() {
      jar.session = open();
    },
  };
}

const verifier = { challenge: 'PASSWORD_VERIFIER', session: 's', responses: {} };
const routesOf = (relay: { mock: { calls: unknown[][] } }) =>
  relay.mock.calls.map(([route]) => route);

async function reloadIsSignedIn(relay: RelayCall, locks: Locks) {
  const reload = createSession({ relay, locks });
  await reload.restore();
  return reload.status();
}

describe('two tabs loading together', () => {
  // A check writes nothing, so the second needs no turn: both read the one cookie.
  it('are both signed in, asking at the same time, and the browser still is on the next load', async () => {
    const world = browser([20, 5]);
    world.signedInEarlier();
    const locks = webLocks();
    const [a, b] = [
      createSession({ relay: world.relay, locks }),
      createSession({ relay: world.relay, locks }),
    ];

    await Promise.all([a.restore(), b.restore()]);

    expect([a.status(), b.status()]).toEqual(['signedIn', 'signedIn']);
    expect(await reloadIsSignedIn(world.relay, locks)).toBe('signedIn');
    expect(world.peak).toBe(2);
    expect(world.clash).toBe(false);
  });
});

// A SIGN-IN ENDS THE SESSION THE COOKIE NAMES before the new cookie reaches the browser, so a check
// made in between is refused for a session the browser has left: the tab would read itself signed out.
describe('a sign-in finishing while another tab checks', () => {
  const orders = [
    { order: 'the check reached the relay first', checkFirst: true, latencies: [20, 5, 0] },
    { order: 'the sign-in reached the relay first', checkFirst: false, latencies: [20, 0, 0] },
  ];

  it.each(orders)('is signed in in both tabs when $order', async ({ checkFirst, latencies }) => {
    const world = browser([...latencies]);
    world.signedInEarlier();
    const locks = webLocks();
    const [x, y] = [
      createSession({ relay: world.relay, locks }),
      createSession({ relay: world.relay, locks }),
    ];

    await Promise.all(
      checkFirst ? [x.restore(), y.respond(verifier)] : [y.respond(verifier), x.restore()],
    );

    expect([x.status(), y.status()]).toEqual(['signedIn', 'signedIn']);
    expect(await reloadIsSignedIn(world.relay, locks)).toBe('signedIn');
    expect(world.clash).toBe(false);
  });

  it('reads the tab signed out with no lock, when the sign-in reached the relay first, which is why the check takes one', async () => {
    const world = browser([20, 0, 0]);
    world.signedInEarlier();
    const [x, y] = [
      createSession({ relay: world.relay, locks: noLocks }),
      createSession({ relay: world.relay, locks: noLocks }),
    ];

    await Promise.all([y.respond(verifier), x.restore()]);

    expect(y.status()).toBe('signedIn');
    expect(x.status()).toBe('signedOut');
    expect(await reloadIsSignedIn(world.relay, noLocks)).toBe('signedIn');
  });

  it('takes a turn for a Google sign-in too', async () => {
    const world = browser([20, 0, 0]);
    world.signedInEarlier();
    const locks = webLocks();
    const [x, y] = [
      createSession({ relay: world.relay, locks }),
      createSession({ relay: world.relay, locks }),
    ];

    await Promise.all([y.complete({ code: 'c', state: 's' }), x.restore()]);

    expect([x.status(), y.status()]).toEqual(['signedIn', 'signedIn']);
    expect(world.clash).toBe(false);
  });

  it('takes a turn for sign-out too, in either order', async () => {
    for (const checkFirst of [true, false]) {
      const world = browser([20, 5]);
      world.signedInEarlier();
      const locks = webLocks();
      const [x, y] = [
        createSession({ relay: world.relay, locks }),
        createSession({ relay: world.relay, locks }),
      ];

      await Promise.all(checkFirst ? [x.restore(), y.signOut()] : [y.signOut(), x.restore()]);

      const order = checkFirst ? 'check first' : 'sign-out first';
      expect(world.clash, order).toBe(false);
      // The check that waited reads the browser after the sign-out, and says so.
      expect([x.status(), x.unanswered()], order).toEqual([
        checkFirst ? 'signedIn' : 'signedOut',
        false,
      ]);
    }
  });

  // The turn is the whole of the sign-in: its session read is inside the hold, so a tab that checks
  // next finds the new cookie and the session the cookie names.
  it('holds the lock through the session read that follows it, so no other tab checks between', async () => {
    const reads: ((answer: RelayAnswer) => void)[] = [];
    const relay = vi.fn<RelayCall>((route) =>
      route === 'respond'
        ? Promise.resolve(SIGNED_IN)
        : new Promise<RelayAnswer>((resolve) => reads.push(resolve)),
    );
    const locks = webLocks();
    const [x, y] = [createSession({ relay, locks }), createSession({ relay, locks })];

    const signing = y.respond(verifier);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const checking = x.check();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The sign-in and its own read, and the other tab's check waiting for them.
    expect(routesOf(relay)).toEqual(['respond', 'session']);

    reads[0](ME('u-1'));
    await signing;
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1](ME('u-1'));
    expect(await checking).toBe(true);
    expect(routesOf(relay)).toEqual(['respond', 'session', 'session']);
  });
});

describe('one tab', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));

  it('reads a session as signed in, a refused check as signed out, and one never answered as neither', async () => {
    for (const [answer, status, unanswered] of [
      [ME('u-1'), 'signedIn', false],
      [REFUSED('notAuthorized'), 'signedOut', false],
      [REFUSED('offline'), 'signedOut', true],
      [REFUSED('failed'), 'signedOut', true],
      [REFUSED('throttled'), 'signedOut', true],
    ] as const) {
      const session = createSession({ relay: scripted(answer), locks: webLocks() });
      expect(session.status()).toBe('unknown');
      await session.restore();
      expect([session.status(), session.unanswered()], JSON.stringify(answer)).toEqual([
        status,
        unanswered,
      ]);
    }
  });

  it('signs in on a respond that carries a sign-in, and not on one that carries a challenge', async () => {
    const challenge: RelayAnswer = {
      kind: 'challenge',
      challenge: { challenge: 'NEW_PASSWORD_REQUIRED', session: 's', parameters: {} },
    };
    const relay = scripted(challenge, SIGNED_IN, ME('u-1'));
    const session = createSession({ relay, locks: webLocks() });

    // A step still to answer asks nothing of the session.
    expect(await session.respond(verifier)).toEqual(challenge);
    expect(session.status()).toBe('unknown');
    expect(routesOf(relay)).toEqual(['respond']);

    expect(await session.respond(verifier)).toEqual({ kind: 'signedIn' });
    expect(session.status()).toBe('signedIn');
    expect(session.account()).toBe('u-1');
    expect(routesOf(relay)).toEqual(['respond', 'respond', 'session']);
  });

  it('tells its subscribers when the status moves', async () => {
    const session = createSession({ relay: scripted(ME('u-1')), locks: webLocks() });
    const heard: string[] = [];
    session.subscribe(() => heard.push(session.status()));
    await session.restore();
    expect(distinct(heard)).toEqual(['signedIn']);
  });

  it('keeps the session when the relay cannot confirm a sign-out', async () => {
    const session = createSession({
      relay: scripted(ME('u-1'), REFUSED('failed'), SIGNED_OUT),
      locks: webLocks(),
    });
    await session.restore();
    expect(await session.signOut()).toBe(false);
    expect(session.status()).toBe('signedIn');
    expect(session.account()).toBe('u-1');
    expect(await session.signOut()).toEqual({});
    expect(session.status()).toBe('signedOut');
    expect(session.account()).toBeUndefined();
  });

  // THE ACCOUNT A CALL BEGINS UNDER: read at once, with no relay call, from the last session answer.
  it('names the account the load answered, from then to a sign-out, and none before or after', async () => {
    const relay = scripted(ME('user-1'), SIGNED_OUT);
    const session = createSession({ relay, locks: webLocks() });
    expect(session.account()).toBeUndefined();
    await session.restore();
    expect(session.account()).toBe('user-1');
    expect(relay).toHaveBeenCalledTimes(1);
    await session.signOut();
    expect(session.account()).toBeUndefined();
  });

  it('names the account a sign-in landed', async () => {
    const session = createSession({
      relay: scripted(SIGNED_IN, ME('user-3')),
      locks: webLocks(),
    });
    expect(session.account()).toBeUndefined();
    await session.respond(verifier);
    expect(session.account()).toBe('user-3');
  });

  it('names the other account after a check that answered for it', async () => {
    const session = createSession({
      relay: scripted(ME('user-1'), ME('user-2')),
      locks: webLocks(),
    });
    await session.restore();
    expect(session.account()).toBe('user-1');

    await session.check();
    expect(session.account()).toBe('user-2');
    expect(session.status()).toBe('signedIn');
  });

  it('names none after a check the relay refused', async () => {
    const session = createSession({
      relay: scripted(ME('user-1'), REFUSED('notAuthorized')),
      locks: webLocks(),
    });
    await session.restore();

    await session.check();
    expect(session.status()).toBe('signedOut');
    expect(session.account()).toBeUndefined();
  });

  // A COOKIE ANOTHER TAB REPLACED: this tab learns of it only when its next check answers for the
  // other account. No sign-out happened here, so the count of them is no tell.
  it('counts an account change: a check that answers another account than the one held', async () => {
    const session = createSession({
      relay: scripted(ME('user-1'), ME('user-2'), ME('user-2')),
      locks: webLocks(),
    });
    await session.restore();
    expect(session.accountChanges()).toBe(0);

    await session.check();
    expect(session.accountChanges()).toBe(1);

    await session.check();
    expect(session.accountChanges()).toBe(1);
  });

  it('counts the change as the answer lands, before its subscribers are told', async () => {
    const session = createSession({
      relay: scripted(ME('user-1'), ME('user-2')),
      locks: webLocks(),
    });
    await session.restore();
    const seen: [number, string | undefined][] = [];
    session.subscribe(() => seen.push([session.accountChanges(), session.account()]));

    await session.check();

    expect(seen.at(-1)).toEqual([1, 'user-2']);
  });

  it('counts no change for the same account checked again', async () => {
    const relay = scripted(ME('user-1'), ME('user-1'), ME('user-1', { email: 'new@example.com' }));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    await session.check();
    await session.check();

    expect(relay).toHaveBeenCalledTimes(3);
    expect(session.accountChanges()).toBe(0);
  });

  it('counts no change when someone signs in after a sign-out: that one emptied the page', async () => {
    const relay = scripted(ME('user-1'), SIGNED_OUT, SIGNED_IN, ME('user-2'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    await session.signOut();
    await session.respond({});

    expect(session.status()).toBe('signedIn');
    expect(session.account()).toBe('user-2');
    expect(session.accountChanges()).toBe(0);
  });

  it('asks the relay once however often the page restores it', async () => {
    const relay = scripted(ME('u-1'));
    const session = createSession({ relay, locks: webLocks() });
    await Promise.all([session.restore(), session.restore()]);
    await session.restore();
    expect(relay).toHaveBeenCalledTimes(1);
  });

  it('asks nothing more once a sign-in, a sign-out or a refused check has settled it', async () => {
    const relay = scripted(SIGNED_IN, ME('u-1'), SIGNED_OUT);
    const session = createSession({ relay, locks: webLocks() });
    await session.respond(verifier);
    await session.restore();
    await session.signOut();
    await session.restore();
    expect(routesOf(relay)).toEqual(['respond', 'session', 'sign-out']);

    const refused = scripted(REFUSED('notAuthorized'));
    const signedOut = createSession({ relay: refused, locks: webLocks() });
    await signedOut.restore();
    await signedOut.restore();
    expect(refused).toHaveBeenCalledTimes(1);
  });

  // Offline says nothing about the session, so the load reads signed out and the next reader —
  // the shell on the next route, or `/sign-in` — asks again and can still find it.
  it('asks again after a load the relay never answered', async () => {
    const relay = scripted(REFUSED('offline'), ME('u-1'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect([session.status(), session.unanswered()]).toEqual(['signedOut', true]);
    await session.restore();
    expect([session.status(), session.unanswered()]).toEqual(['signedIn', false]);
    await session.restore();
    expect(relay).toHaveBeenCalledTimes(2);
  });

  it('reads the address the session names, past ASCII too, and forgets it on sign-out', async () => {
    for (const email of ['name@example.com', 'ôwner@приклад.укр']) {
      const session = createSession({
        relay: scripted(ME('s', { email }), SIGNED_OUT),
        locks: webLocks(),
      });
      expect(session.address()).toBeUndefined();
      await session.restore();
      expect(session.address()).toBe(email);
      await session.signOut();
      expect(session.address()).toBeUndefined();
    }
  });

  // Where re-authentication's window starts: the sign-in's age as the relay counts it, set back from
  // when the answer arrived on THIS DEVICE'S CLOCK, so no skew between the two moves the window.
  it('names the sign-in time by the age, on this device’s clock, whatever it says', async () => {
    for (const [now, authAge] of [
      [1_000_000_000_000, 100],
      [1_000_000_000_000, 0],
      [2_000_000_000_000, 86_399],
      // A device whose clock is a year slow, or a day fast, is no different.
      [1_000_000_000_000 - 365 * 86_400_000, 100],
      [1_000_000_000_000 + 86_400_000, 100],
    ]) {
      const session = createSession({
        relay: scripted(ME('s', { authAge }), SIGNED_OUT),
        locks: webLocks(),
        now: () => now,
      });
      expect(session.authTime()).toBeUndefined();
      await session.restore();
      expect(session.authTime()).toBe(now / 1000 - authAge);
      await session.signOut();
      expect(session.authTime()).toBeUndefined();
    }
  });

  it('fixes the sign-in time where the answer arrived, and moves it with the next answer', async () => {
    let now = 1_000_000_000_000;
    const session = createSession({
      relay: scripted(ME('s', { authAge: 100 }), ME('s', { authAge: 3_800 })),
      locks: webLocks(),
      now: () => now,
    });
    await session.restore();
    expect(session.authTime()).toBe(1_000_000_000 - 100);

    now += 3_600_000;
    expect(session.authTime()).toBe(1_000_000_000 - 100);
    await session.check();
    expect(session.authTime()).toBe(1_000_000_000 + 3_600 - 3_800);
  });

  it('sends one sign-out however often it is asked while one runs', async () => {
    const relay = scripted(ME('u-1'), SIGNED_OUT);
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await Promise.all([session.signOut(), session.signOut()])).toEqual([{}, {}]);
    expect(routesOf(relay)).toEqual(['session', 'sign-out']);
  });

  it('counts a sign-out from the moment it begins, not from the relay answering', async () => {
    let answer: (answered: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>((route) =>
      route === 'sign-out'
        ? new Promise<RelayAnswer>((resolve) => (answer = resolve))
        : Promise.resolve(ME('u-1')),
    );
    const session = createSession({ relay, locks: noLocks });
    await session.restore();
    expect(session.signOuts()).toBe(0);

    const leaving = session.signOut();
    expect(session.signOuts()).toBe(1);
    expect(session.status()).toBe('signedIn');

    answer(SIGNED_OUT);
    await leaving;
    expect(session.signOuts()).toBe(1);
  });

  it('says a sign-out is running from the moment it begins until the relay answers', async () => {
    let answer: (answered: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>((route) =>
      route === 'sign-out'
        ? new Promise<RelayAnswer>((resolve) => (answer = resolve))
        : Promise.resolve(ME('u-1')),
    );
    const session = createSession({ relay, locks: noLocks });
    await session.restore();
    expect(session.signingOut()).toBe(false);

    const leaving = session.signOut();
    expect(session.signingOut()).toBe(true);
    expect(session.status()).toBe('signedIn');

    answer(SIGNED_OUT);
    await leaving;
    expect(session.signingOut()).toBe(false);
  });

  it('is signing out no longer once a sign-out the relay could not complete has answered', async () => {
    const session = createSession({
      relay: scripted(ME('u-1'), REFUSED('failed')),
      locks: webLocks(),
    });
    await session.restore();
    expect(await session.signOut()).toBe(false);
    expect(session.signingOut()).toBe(false);
  });

  // A control mounted mid-run reads the store, so the store says when a sign-out begins, and when
  // the relay answers it — a failed one too, which changes no status.
  it('tells its subscribers when a sign-out begins and when the relay answers it', async () => {
    let answer: (answered: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>((route) =>
      route === 'sign-out'
        ? new Promise<RelayAnswer>((resolve) => (answer = resolve))
        : Promise.resolve(ME('u-1')),
    );
    const session = createSession({ relay, locks: noLocks });
    await session.restore();
    const told: boolean[] = [];
    session.subscribe(() => told.push(session.signingOut()));

    const leaving = session.signOut();
    expect(told, 'nobody was told the sign-out began').toEqual([true]);

    answer(REFUSED('failed'));
    await leaving;
    expect(told.at(-1), 'nobody was told the failed sign-out ended').toBe(false);
  });

  it('counts one sign-out however often it is asked while one runs, and a failed one too', async () => {
    const session = createSession({
      relay: scripted(ME('u-1'), REFUSED('failed'), SIGNED_OUT),
      locks: webLocks(),
    });
    await session.restore();
    await Promise.all([session.signOut(), session.signOut()]);
    expect(session.signOuts()).toBe(1);
    await session.signOut();
    expect(session.signOuts()).toBe(2);
  });
});

// THE CHECK IS THE ONE QUESTION THE PAGE ASKS ABOUT THE SESSION: at the load, and again after a call
// the API refused. It says whether the relay answered, and what it answered it takes in.
describe('a check', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));

  it.each([
    ['a session', ME('u-1'), true],
    ['a refusal of the session', REFUSED('notAuthorized'), true],
    ['no connection', REFUSED('offline'), false],
    ['a fault', REFUSED('failed'), false],
    ['a throttle', REFUSED('throttled'), false],
  ])('resolves to whether the relay answered: %s', async (_, answer, answered) => {
    const relay = scripted(ME('u-0'), answer);
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.check()).toBe(answered);
    expect(routesOf(relay)).toEqual(['session', 'session']);
  });

  it('is one question for the callers that ask while it is out', async () => {
    let land: (answer: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>(() => new Promise<RelayAnswer>((resolve) => (land = resolve)));
    const session = createSession({ relay, locks: webLocks() });

    const asking = Promise.all([session.check(), session.check(), session.restore()]);
    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(1));
    land(ME('u-1'));

    expect(await asking).toEqual([true, true, undefined]);
    expect(relay).toHaveBeenCalledTimes(1);
    expect(session.status()).toBe('signedIn');
  });

  it('asks again each time it is asked once the last answer is in', async () => {
    const relay = scripted(ME('u-1'), ME('u-1'), ME('u-1'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    await session.check();
    await session.check();
    expect(relay).toHaveBeenCalledTimes(3);
  });

  // THE LOCK, SHARED: a check waits for a sign-in in another tab, which writes the cookie, and for
  // nothing else; every call that writes it keeps the exclusive lock.
  it('holds the lock in shared mode, and every call that writes the cookie in the exclusive one', async () => {
    const asked: Asked[] = [];
    const relay = scripted(
      ME('u-1'),
      ME('u-1'),
      SIGNED_IN,
      ME('u-1'),
      SIGNED_OUT,
      SIGNED_IN,
      ME('u-1'),
    );
    const session = createSession({ relay, locks: webLocks(asked) });

    await session.restore();
    await session.check();
    await session.respond(verifier);
    await session.signOut();
    await session.complete({ code: 'c', state: 's' });

    expect(asked).toEqual([
      { name: LOCK, mode: 'shared' },
      { name: LOCK, mode: 'shared' },
      { name: LOCK, mode: 'exclusive' },
      { name: LOCK, mode: 'exclusive' },
      { name: LOCK, mode: 'exclusive' },
    ]);
  });

  it('leaves a signed-in page signed in, with its account, when it cannot be answered', async () => {
    const session = createSession({
      relay: scripted(ME('u-1', { email: 'a@b.cd' }), REFUSED('offline')),
      locks: webLocks(),
    });
    await session.restore();

    expect(await session.check()).toBe(false);

    expect(session.status()).toBe('signedIn');
    expect(session.unanswered()).toBe(false);
    expect(session.ended()).toBe(false);
    expect(session.account()).toBe('u-1');
    expect(session.address()).toBe('a@b.cd');
  });

  it('turns a page that held a session signed out when the relay refuses it, and forgets what it held', async () => {
    const session = createSession({
      relay: scripted(ME('u-1', { email: 'a@b.cd', authAge: 5 }), REFUSED('notAuthorized')),
      locks: webLocks(),
    });
    await session.restore();
    expect(session.ended()).toBe(false);

    expect(await session.check()).toBe(true);

    expect(session.status()).toBe('signedOut');
    expect(session.unanswered()).toBe(false);
    expect(session.ended()).toBe(true);
    expect(session.account()).toBeUndefined();
    expect(session.address()).toBeUndefined();
    expect(session.authTime()).toBeUndefined();
  });

  // ANSWERED BEFORE ANYONE IS TOLD: a subscriber reads the flags along with the status.
  it('tells its subscribers the status with its flags already set', async () => {
    const session = createSession({
      relay: scripted(ME('u-1', { google: true }), {
        kind: 'refused',
        reason: 'notAuthorized',
        google: false,
      }),
      locks: webLocks(),
    });
    const told: [string, boolean, boolean, boolean | undefined][] = [];
    session.subscribe(() =>
      told.push([session.status(), session.unanswered(), session.ended(), session.google()]),
    );

    await session.restore();
    await session.check();

    expect(distinct(told)).toEqual([
      ['signedIn', false, false, true],
      ['signedOut', false, true, false],
    ]);
  });

  it('tells its subscribers a load the relay never answered as unanswered', async () => {
    const session = createSession({ relay: scripted(REFUSED('offline')), locks: webLocks() });
    const told: [string, boolean][] = [];
    session.subscribe(() => told.push([session.status(), session.unanswered()]));

    await session.restore();

    expect(distinct(told)).toEqual([['signedOut', true]]);
  });
});

describe('Google', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));

  // THE ANSWER EVERY LOAD ALREADY ASKS FOR SAYS IT; an answer that does not say leaves it unknown.
  it('knows whether Google is on from the session answer that says so, and from nothing else', async () => {
    const cases: [RelayAnswer, boolean | undefined][] = [
      [ME('u-1', { google: true }), true],
      [ME('u-1', { google: false }), false],
      [{ kind: 'refused', reason: 'notAuthorized', google: false }, false],
      [{ kind: 'refused', reason: 'notAuthorized', google: true }, true],
      [ME('u-1'), undefined],
      [REFUSED('notAuthorized'), undefined],
      [REFUSED('offline'), undefined],
    ];
    for (const [answer, google] of cases) {
      const session = createSession({ relay: scripted(answer), locks: webLocks() });
      expect(session.google()).toBeUndefined();
      await session.restore();
      expect([answer, session.google()]).toEqual([answer, google]);
    }
  });

  it('takes the flag from a later check as well', async () => {
    const session = createSession({
      relay: scripted(ME('u-1', { google: false }), ME('u-1', { google: true })),
      locks: webLocks(),
    });
    await session.restore();
    expect(session.google()).toBe(false);
    await session.check();
    expect(session.google()).toBe(true);
  });

  // THE SESSION ANSWER SAYS IT, never the code: a sign-in's own answer says nothing of Google.
  it('completes a Google sign-in inside the lock, and is signed in once the session has said so', async () => {
    const relay = scripted(REFUSED('notAuthorized'), SIGNED_IN, ME('u-1', { google: true }));
    const asked: Asked[] = [];
    const session = createSession({ relay, locks: webLocks(asked) });
    await session.restore();
    expect(await session.complete({ code: 'c', state: 's' })).toEqual({ kind: 'signedIn' });
    expect(relay.mock.calls.at(-2)).toEqual(['google/complete', { code: 'c', state: 's' }]);
    expect(routesOf(relay)).toEqual(['session', 'google/complete', 'session']);
    expect(asked).toEqual([
      { name: LOCK, mode: 'shared' },
      { name: LOCK, mode: 'exclusive' },
    ]);
    expect(session.status()).toBe('signedIn');
    expect(session.account()).toBe('u-1');
    expect(session.google()).toBe(true);
  });

  it('does not take a redeemed code for Google being on: the session answer says it', async () => {
    for (const [google, expected] of [
      [undefined, undefined],
      [false, false],
    ] as const) {
      const session = createSession({
        relay: scripted(SIGNED_IN, ME('u-1', { google })),
        locks: webLocks(),
      });
      await session.complete({ code: 'c', state: 's' });
      expect(session.status()).toBe('signedIn');
      expect(session.google()).toBe(expected);
    }
  });

  it('stays signed out when the relay refuses the code, and asks the session nothing', async () => {
    const relay = scripted(REFUSED('notAuthorized'), REFUSED('notAuthorized'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.complete({ code: 'c', state: 's' })).toEqual(REFUSED('notAuthorized'));
    expect(session.status()).toBe('signedOut');
    expect(routesOf(relay)).toEqual(['session', 'google/complete']);
  });

  it('hands a sign-out’s logout endpoint back to whoever signed out', async () => {
    const logout = 'https://auth.test/logout?client_id=c';
    const session = createSession({
      relay: scripted(ME('u-1'), { kind: 'signedOut', logout }),
      locks: webLocks(),
    });
    await session.restore();
    expect(await session.signOut()).toEqual({ logout });
    expect(session.status()).toBe('signedOut');
  });
});

// A SIGN-IN IS DONE WHEN THE SESSION SAYS WHO SIGNED IN, and not before: the call that answers it
// holds one lock from the sign-in to that answer, so the page learns the account from one place.
describe('a sign-in', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));

  it.each(['respond', 'complete'] as const)(
    'by %s is answered once the session has landed, in one exclusive hold',
    async (way) => {
      let land: (answer: RelayAnswer) => void = () => undefined;
      const asked: Asked[] = [];
      const relay = vi.fn<RelayCall>((route) =>
        route === 'session'
          ? new Promise<RelayAnswer>((resolve) => (land = resolve))
          : Promise.resolve(SIGNED_IN),
      );
      const session = createSession({ relay, locks: webLocks(asked) });
      const settled = vi.fn();

      const signing = (
        way === 'respond' ? session.respond(verifier) : session.complete({ code: 'c' })
      ).then(settled);
      await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(2));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(settled).not.toHaveBeenCalled();
      expect(session.status()).not.toBe('signedIn');

      land(ME('u-1'));
      await signing;
      expect(settled).toHaveBeenCalledWith({ kind: 'signedIn' });
      expect(session.status()).toBe('signedIn');
      expect(session.account()).toBe('u-1');
      expect(asked).toEqual([{ name: LOCK, mode: 'exclusive' }]);
    },
  );

  it.each(['respond', 'complete'] as const)(
    'by %s is no wrong password when the session refuses it: it failed',
    async (way) => {
      const session = createSession({
        relay: scripted(SIGNED_IN, REFUSED('notAuthorized')),
        locks: webLocks(),
      });
      const answer = await (way === 'respond'
        ? session.respond(verifier)
        : session.complete({ code: 'c' }));

      expect(answer).toEqual({ kind: 'refused', reason: 'failed' });
      expect(session.status()).toBe('signedOut');
      expect(session.unanswered()).toBe(false);
      expect(session.account()).toBeUndefined();
    },
  );

  // THE SIGN-IN STANDS ALREADY and its challenge is spent, so a lost check is asked again: read as a
  // refusal, it would send a first sign-in back to a temporary password that no longer works.
  it.each(['respond', 'complete'] as const)(
    'by %s asks again for a check that was lost, under the same hold, and is signed in',
    async (way) => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const asked: Asked[] = [];
      const relay = scripted(SIGNED_IN, REFUSED('offline'), REFUSED('throttled'), ME('u-1'));
      const session = createSession({ relay, locks: webLocks(asked) });

      const answer = await (way === 'respond'
        ? session.respond(verifier)
        : session.complete({ code: 'c' }));

      expect(answer).toEqual({ kind: 'signedIn' });
      expect([session.status(), session.unanswered()]).toEqual(['signedIn', false]);
      expect(routesOf(relay).slice(1)).toEqual(['session', 'session', 'session']);
      expect(asked).toEqual([{ name: LOCK, mode: 'exclusive' }]);
    },
  );

  it.each(['offline', 'throttled', 'failed'] as const)(
    'is refused for its own reason, %s, when the session still cannot be asked, and the page is then unanswered',
    async (reason) => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const relay = vi.fn<RelayCall>(async (route) =>
        route === 'session' ? REFUSED(reason) : SIGNED_IN,
      );
      const session = createSession({ relay, locks: webLocks() });

      expect(await session.respond(verifier)).toEqual({ kind: 'refused', reason });
      expect(session.status()).toBe('signedOut');
      expect(session.unanswered()).toBe(true);
      // The sign-in, the check and its four retries.
      expect(relay).toHaveBeenCalledTimes(6);
    },
  );

  // The hold keeps every other tab's check waiting, so one that hung is not asked again.
  it('asks no more once a check has taken as long as an answer may', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let now = 1_000_000;
    const relay = vi.fn<RelayCall>(async (route) => {
      if (route !== 'session') return SIGNED_IN;
      now += ANSWER_MS;
      return REFUSED('offline');
    });
    const session = createSession({ relay, locks: webLocks(), now: () => now });

    expect(await session.respond(verifier)).toEqual({ kind: 'refused', reason: 'offline' });
    expect(routesOf(relay)).toEqual(['respond', 'session']);
  });

  it('leaves a page that held a session signed in, when the session cannot be asked', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    let signedIn = false;
    const relay = vi.fn<RelayCall>(async (route) => {
      if (route === 'session') return signedIn ? REFUSED('offline') : ME('u-1');
      signedIn = true;
      return SIGNED_IN;
    });
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();

    expect(await session.respond(verifier)).toEqual({ kind: 'refused', reason: 'offline' });
    expect(session.status()).toBe('signedIn');
    expect(session.account()).toBe('u-1');
  });

  it('asks the session nothing for a challenge or a refusal', async () => {
    const relay = scripted(
      { kind: 'challenge', challenge: { challenge: 'WEB_AUTHN', session: 's', parameters: {} } },
      REFUSED('notAuthorized'),
      { kind: 'refused', reason: 'invalidPassword' },
      { kind: 'refused', reason: 'throttled' },
    );
    const session = createSession({ relay, locks: webLocks() });
    for (let i = 0; i < 4; i += 1) await session.respond(verifier);
    expect(routesOf(relay)).toEqual(['respond', 'respond', 'respond', 'respond']);
    expect(session.status()).toBe('unknown');
  });

  it('returns a refusal as the relay gave it', async () => {
    for (const answer of [
      REFUSED('notAuthorized'),
      { kind: 'refused', reason: 'invalidPassword' },
      { kind: 'refused', reason: 'botCheck' },
    ] as RelayAnswer[]) {
      const session = createSession({ relay: scripted(answer), locks: webLocks() });
      expect(await session.respond(verifier)).toEqual(answer);
      expect(session.status()).toBe('unknown');
    }
  });
});

describe('signing out everywhere', () => {
  const logout = 'https://auth.test/logout?client_id=c';
  const signedIn = ME('u-1', { email: 'a@b.cd' });
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));

  // THE RELAY ACTS ONLY FOR THE ACCOUNT THIS TAB SHOWS, as every passkey call names it, read at the
  // press from the last session answer; it writes the cookie, so it takes the lock.
  it('names the account it holds, with no call before it, inside the lock, and is signed out by the answer', async () => {
    const relay = scripted(signedIn, { kind: 'signedOut', logout });
    const asked: Asked[] = [];
    const session = createSession({ relay, locks: webLocks(asked) });
    await session.restore();

    expect(await session.signOutEverywhere()).toEqual({ kind: 'signedOut', logout });
    expect(relay.mock.calls.at(-1)).toEqual(['sign-out/global', { sub: 'u-1' }]);
    expect(routesOf(relay)).toEqual(['session', 'sign-out/global']);
    expect(asked).toEqual([
      { name: LOCK, mode: 'shared' },
      { name: LOCK, mode: 'exclusive' },
    ]);
    expect(session.status()).toBe('signedOut');
    expect(session.account()).toBeUndefined();
  });

  // A SESSION ALREADY OVER HERE is a 401 that says whether Google is on, its cookie cleared: an
  // answer the network lost, retried. Anything else ended nothing, and the session stays.
  it.each<[string, RelayAnswer, unknown, 'signedIn' | 'signedOut']>([
    [
      'a session already over here, Google on',
      { kind: 'refused', reason: 'notAuthorized', google: true, logout },
      { kind: 'signedOut', logout },
      'signedOut',
    ],
    [
      'a session already over here, Google off',
      { kind: 'refused', reason: 'notAuthorized', google: false },
      { kind: 'signedOut' },
      'signedOut',
    ],
    [
      'a sign-in too old',
      { kind: 'refused', reason: 'reauthenticate' },
      { kind: 'reauthenticate' },
      'signedIn',
    ],
    ['a failure', REFUSED('failed'), { kind: 'failed' }, 'signedIn'],
    ['no connection', REFUSED('offline'), { kind: 'failed' }, 'signedIn'],
    ['throttled', { kind: 'refused', reason: 'throttled' }, { kind: 'failed' }, 'signedIn'],
  ])('reads %s', async (_, answer, outcome, status) => {
    const relay = scripted(signedIn, answer);
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual(outcome);
    expect(session.status()).toBe(status);
    // Only a plain refusal is checked after; each of these says what it is.
    expect(routesOf(relay)).toEqual(['session', 'sign-out/global']);
  });

  // A SESSION ENDED WHILE THE DIALOG WAITED, by another device or the idle limit: the page learned
  // it from a call the API refused, so it is signed out already, and nothing is sent.
  it('reads a session the page learned was over as signed out, sending nothing', async () => {
    const relay = scripted(signedIn, REFUSED('notAuthorized'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    await session.check();
    expect(session.status()).toBe('signedOut');

    expect(await session.signOutEverywhere()).toEqual({ kind: 'signedOut' });
    expect(routesOf(relay)).toEqual(['session', 'session']);
  });

  // THE SAME TAB TWICE: a failed press leaves the session, and so the account, where it was.
  it('names the same account at the next press after a failed one', async () => {
    const relay = scripted(signedIn, REFUSED('failed'), { kind: 'signedOut' });
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual({ kind: 'failed' });
    expect(await session.signOutEverywhere()).toEqual({ kind: 'signedOut' });
    expect(relay.mock.calls.filter(([route]) => route === 'sign-out/global')).toEqual([
      ['sign-out/global', { sub: 'u-1' }],
      ['sign-out/global', { sub: 'u-1' }],
    ]);
  });

  // A REFUSAL WITH THE COOKIE GONE, a sign-out in another tab, while this tab holds its account:
  // one check, after the lock is let go, says whether this browser is still signed in.
  it.each<[string, RelayAnswer, unknown, 'signedIn' | 'signedOut']>([
    ['signed out', REFUSED('notAuthorized'), { kind: 'signedOut' }, 'signedOut'],
    ['still signed in', signedIn, { kind: 'failed' }, 'signedIn'],
  ])('asks once after a plain refusal: %s', async (_, checked, outcome, status) => {
    const relay = scripted(signedIn, REFUSED('notAuthorized'), checked);
    const asked: Asked[] = [];
    const session = createSession({ relay, locks: webLocks(asked) });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual(outcome);
    expect(session.status()).toBe(status);
    expect(routesOf(relay)).toEqual(['session', 'sign-out/global', 'session']);
    expect(asked.map(({ mode }) => mode)).toEqual(['shared', 'exclusive', 'shared']);
  });

  // The cookie is another account's: the check brings it, and nothing is sent for it.
  it('sends nothing more when the check after a plain refusal brings another account', async () => {
    const another = ME('u-2', { email: 'b@b.cd' });
    const relay = scripted(signedIn, REFUSED('notAuthorized'), another);
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual({ kind: 'failed' });
    expect(session.accountChanges()).toBe(1);
    expect(session.account()).toBe('u-2');
    expect(routesOf(relay)).toEqual(['session', 'sign-out/global', 'session']);
  });

  it('is failed, not signed out, when the check after a plain refusal cannot be answered', async () => {
    const relay = scripted(signedIn, REFUSED('notAuthorized'), REFUSED('offline'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual({ kind: 'failed' });
    expect(session.status()).toBe('signedIn');
  });

  it('sends nothing for a tab that holds no account, signed out by the relay', async () => {
    const relay = scripted(REFUSED('notAuthorized'), REFUSED('notAuthorized'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual({ kind: 'signedOut' });
    expect(routesOf(relay)).toEqual(['session']);
  });

  it('sends nothing for a tab whose load the relay never answered, and says it failed', async () => {
    const relay = scripted(REFUSED('offline'), REFUSED('offline'));
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await session.signOutEverywhere()).toEqual({ kind: 'failed' });
    expect(routesOf(relay)).not.toContain('sign-out/global');
  });

  // IT IS A SIGN-OUT to every reader: an answer from before it is the leaving account's.
  it('counts as a sign-out from when it begins, running until the relay answers', async () => {
    let answer: (answered: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>((route) =>
      route === 'sign-out/global'
        ? new Promise<RelayAnswer>((resolve) => (answer = resolve))
        : Promise.resolve(signedIn),
    );
    const session = createSession({ relay, locks: noLocks });
    await session.restore();
    const told: boolean[] = [];
    session.subscribe(() => told.push(session.signingOut()));

    const leaving = session.signOutEverywhere();
    expect(session.signOuts()).toBe(1);
    expect(session.signingOut()).toBe(true);
    expect(told).toEqual([true]);

    await vi.waitFor(() => expect(relay).toHaveBeenCalledTimes(2));
    answer(REFUSED('failed'));
    await leaving;
    expect(session.signingOut()).toBe(false);
    expect(told.at(-1)).toBe(false);
    expect(session.status()).toBe('signedIn');
  });

  it('sends one however often it is asked while one runs', async () => {
    const relay = scripted(signedIn, { kind: 'signedOut' });
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();
    expect(await Promise.all([session.signOutEverywhere(), session.signOutEverywhere()])).toEqual([
      { kind: 'signedOut' },
      { kind: 'signedOut' },
    ]);
    expect(routesOf(relay)).toEqual(['session', 'sign-out/global']);
    expect(session.signOuts()).toBe(1);
  });
});

// A PASSWORD CHANGE'S ANSWER REPLACES THE SESSION'S COOKIE, so it takes the lock as a sign-in does,
// and what became of the session is the caller's to ask.
describe('changing the password', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));
  const signedIn = ME('u-1', { email: 'a@b.cd' });
  const body = { sub: 'u-1', password: 'Brand-new-1!', current: 'Old-pass-1!' };

  it('sends the body it is given to the relay, inside the exclusive lock, and returns the answer', async () => {
    const relay = scripted(signedIn, { kind: 'passwordSet' });
    const asked: Asked[] = [];
    const session = createSession({ relay, locks: webLocks(asked) });
    await session.restore();

    expect(await session.changePassword(body)).toEqual({ kind: 'passwordSet' });
    expect(relay.mock.calls.at(-1)).toEqual(['password/change', body]);
    expect(routesOf(relay)).toEqual(['session', 'password/change']);
    expect(asked).toEqual([
      { name: LOCK, mode: 'shared' },
      { name: LOCK, mode: 'exclusive' },
    ]);
  });

  it('keeps a check out until the answer has landed', async () => {
    let land: (answer: RelayAnswer) => void = () => undefined;
    const relay = vi.fn<RelayCall>((route) =>
      route === 'password/change'
        ? new Promise<RelayAnswer>((resolve) => (land = resolve))
        : Promise.resolve(signedIn),
    );
    const session = createSession({ relay, locks: webLocks() });
    await session.restore();

    const changing = session.changePassword(body);
    await vi.waitFor(() => expect(routesOf(relay)).toEqual(['session', 'password/change']));
    const checking = session.check();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(routesOf(relay)).toEqual(['session', 'password/change']);

    land({ kind: 'passwordSet' });
    await Promise.all([changing, checking]);
    expect(routesOf(relay)).toEqual(['session', 'password/change', 'session']);
  });

  // A plain refusal names no cause, and the caller's one check says which: the session asks none.
  it.each<[string, RelayAnswer]>([
    ['a password set', { kind: 'passwordSet' }],
    ['a plain refusal', REFUSED('notAuthorized')],
    ['a sign-in too old', { kind: 'refused', reason: 'reauthenticate' }],
    ['a wrong current password', { kind: 'refused', reason: 'currentInvalid' }],
    ['no connection', REFUSED('offline')],
  ])(
    'returns %s as the relay gave it, asking nothing and changing no status',
    async (_, answer) => {
      const relay = scripted(signedIn, answer);
      const session = createSession({ relay, locks: webLocks() });
      await session.restore();

      expect(await session.changePassword(body)).toEqual(answer);
      expect(routesOf(relay)).toEqual(['session', 'password/change']);
      expect(session.status()).toBe('signedIn');
      expect(session.account()).toBe('u-1');
    },
  );
});

// A SESSION THAT ENDED WHILE THE PAGE HELD IT, which `/sign-in` says, apart from a load that never
// had one and from a sign-out, whose landing says its own line.
describe('a session that ended', () => {
  const scripted = (...answers: RelayAnswer[]) =>
    vi.fn<RelayCall>(async () => answers.shift() ?? REFUSED('failed'));
  const signedIn = ME('u-1');

  it('ended when a check finds the relay refusing the session the page held', async () => {
    const session = createSession({
      relay: scripted(signedIn, REFUSED('notAuthorized')),
      locks: webLocks(),
    });
    await session.restore();
    expect(session.ended()).toBe(false);
    await session.check();
    expect(session.status()).toBe('signedOut');
    expect(session.ended()).toBe(true);
  });

  it('did not end on a load that never had one, or one the relay never answered', async () => {
    for (const answer of [REFUSED('notAuthorized'), REFUSED('offline'), REFUSED('failed')]) {
      const session = createSession({ relay: scripted(answer), locks: webLocks() });
      await session.restore();
      expect(session.ended()).toBe(false);
    }
  });

  it('did not end at a check the network lost', async () => {
    const session = createSession({
      relay: scripted(signedIn, REFUSED('offline')),
      locks: webLocks(),
    });
    await session.restore();
    await session.check();
    expect(session.ended()).toBe(false);
  });

  it('did not end at a sign-out, or at signing out everywhere and its own check', async () => {
    const out = createSession({
      relay: scripted(signedIn, SIGNED_OUT),
      locks: webLocks(),
    });
    await out.restore();
    await out.signOut();
    expect(out.status()).toBe('signedOut');
    expect(out.ended()).toBe(false);

    // A plain refusal asks one check, which the relay refuses: the press ended it.
    const everywhere = createSession({
      relay: scripted(
        signedIn,
        { kind: 'refused', reason: 'notAuthorized' },
        REFUSED('notAuthorized'),
      ),
      locks: webLocks(),
    });
    await everywhere.restore();
    expect(await everywhere.signOutEverywhere()).toEqual({ kind: 'signedOut' });
    expect(everywhere.ended()).toBe(false);
  });

  it('is forgotten at the next sign-in', async () => {
    const session = createSession({
      relay: scripted(signedIn, REFUSED('notAuthorized'), SIGNED_IN, signedIn),
      locks: webLocks(),
    });
    await session.restore();
    await session.check();
    expect(session.ended()).toBe(true);
    await session.respond({});
    expect(session.ended()).toBe(false);
  });
});
