// What a producer calls to ask the mail function for a message: one asynchronous invoke, and a
// failure that costs the caller a log line and nothing else, since its own action has succeeded.
import { LambdaClient } from '@aws-sdk/client-lambda';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ADDRESS, watchConsole } from './__fixtures__/console';
import { timeoutOf } from './__fixtures__/template-timeout';
import type { MailEvent } from './mail';
import { type Notifier, notify } from './notify';

// Built as the module loads, so the settings it was given are read off the constructor.
vi.mock('@aws-sdk/client-lambda', async (actual) => ({
  ...(await actual<typeof import('@aws-sdk/client-lambda')>()),
  LambdaClient: vi.fn(),
}));
const [settingsGiven] = vi.mocked(LambdaClient).mock.calls[0];

const FUNCTION_NAME = 'quirenote-mail-function';
const USER = '9f1e2d3c-0000-4000-8000-0000000000a1';
const USER_EMAIL = 'alice@quirenote.com';
const OWN_RESULT = { answered: true };

const event: MailEvent = { kind: 'code', userId: USER, params: {} };
const addressed: MailEvent = { ...event, to: { address: USER_EMAIL, language: 'en' } };

let watched: ReturnType<typeof watchConsole>;

/** An invoke that answers, with its calls kept. */
const recording = () => vi.fn<Notifier['invoke']>(async () => ({}));

/** What a producer does around the call: its own work, then its own answer. */
const caller = async (lambda: Notifier, about: MailEvent = event) => {
  await notify(lambda, about);
  return OWN_RESULT;
};

const throttled = (): Notifier => ({
  invoke: () =>
    Promise.reject(
      Object.assign(new Error(`Rate exceeded for ${USER_EMAIL}`), {
        name: 'TooManyRequestsException',
        $metadata: { httpStatusCode: 429 },
      }),
    ),
});

const throwing = (): Notifier => ({
  invoke: () => {
    throw new Error(`The client could not be built for ${USER_EMAIL}`);
  },
});

beforeEach(() => {
  vi.stubEnv('MAIL_FUNCTION_NAME', FUNCTION_NAME);
  watched = watchConsole();
});

afterEach(() => {
  watched.restore();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('the invoke', () => {
  it('is asynchronous, to the named function, with the event as its payload', async () => {
    const invoke = recording();
    await notify({ invoke }, event);

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith({
      FunctionName: FUNCTION_NAME,
      InvocationType: 'Event',
      Payload: JSON.stringify(event),
    });
  });

  it('carries an event with its own address whole', async () => {
    const invoke = recording();
    await notify({ invoke }, addressed);

    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ Payload: JSON.stringify(addressed) }),
    );
  });

  it('reads the function name at each call', async () => {
    const invoke = recording();
    await notify({ invoke }, event);
    vi.stubEnv('MAIL_FUNCTION_NAME', 'another-function');
    await notify({ invoke }, event);

    expect(invoke.mock.calls.map(([input]) => input.FunctionName)).toEqual([
      FUNCTION_NAME,
      'another-function',
    ]);
  });
});

describe('a failure', () => {
  it.each([
    ['an invoke that rejects', throttled],
    ['an invoke that throws', throwing],
  ])('of %s leaves the caller’s result as it was', async (_what, lambda) => {
    await expect(notify(lambda(), event)).resolves.toBeUndefined();
    await expect(caller(lambda())).resolves.toBe(OWN_RESULT);
  });

  it('of a missing function name invokes nothing and leaves the caller’s result as it was', async () => {
    vi.stubEnv('MAIL_FUNCTION_NAME', undefined);
    const invoke = recording();

    await expect(notify({ invoke }, event)).resolves.toBeUndefined();
    await expect(caller({ invoke })).resolves.toBe(OWN_RESULT);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    ['an invoke that rejects', throttled],
    ['an invoke that throws', throwing],
  ])('of %s is logged by kind and user id, with no address', async (_what, lambda) => {
    await notify(lambda(), addressed);

    const lines = watched.lines();
    expect(lines.join('\n')).toContain(addressed.kind);
    expect(lines.join('\n')).toContain(USER);
    for (const line of lines) expect(line).not.toMatch(ADDRESS);
  });

  it('of a missing function name is logged by kind and user id, with no address', async () => {
    vi.stubEnv('MAIL_FUNCTION_NAME', undefined);
    await notify({ invoke: recording() }, addressed);

    const lines = watched.lines();
    expect(lines.join('\n')).toContain(addressed.kind);
    expect(lines.join('\n')).toContain(USER);
    for (const line of lines) expect(line).not.toMatch(ADDRESS);
  });
});

// The relay has the shortest timeout of the functions with something to mail: an invoke that hangs
// past it turns an action that succeeded into an error.
describe('the Lambda client', () => {
  it('gives up inside half the relay’s timeout, its attempts together', () => {
    const { maxAttempts, requestHandler } = settingsGiven as {
      maxAttempts: number;
      requestHandler: { requestTimeout: number; throwOnRequestTimeout: boolean };
    };
    expect(requestHandler.throwOnRequestTimeout).toBe(true);
    expect(maxAttempts * requestHandler.requestTimeout).toBeLessThan(
      timeoutOf('AuthRelayFunction') / 2,
    );
  });
});

describe('a success', () => {
  it('writes no address, for an event that carries one', async () => {
    await notify({ invoke: recording() }, addressed);

    for (const line of watched.lines()) expect(line).not.toMatch(ADDRESS);
  });
});
