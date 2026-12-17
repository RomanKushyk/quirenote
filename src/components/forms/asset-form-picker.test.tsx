// @vitest-environment jsdom
// The asset form's "Pick from Inzhur…" list reads the archive through the user API, never the
// provider (#846): the app's own client, session and repository over the fake of the API, its
// `/view/instruments` answered from the instruments each test sets. Opening the list is the one
// read; naming a bond fills its terms from the schedule the archive holds.
import { zodResolver } from '@hookform/resolvers/zod';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { addDays, kyivDateIso, todayIso } from '@quirenote/core/dates';
import { makeFormat } from '@quirenote/core/money';
import {
  assetFormSchema,
  type AssetFormInput,
  type AssetFormValues,
} from '@quirenote/core/schemas';
import type { YieldType } from '@quirenote/core/types';
import { fakeApi } from '../../__fixtures__/fake-api';
import { uk } from '../../i18n/messages';
import { assetFormDefaults } from './asset-form';
import type { AssetFormHandle } from './AssetForm';

// Set before the stores and the session load: they read `localStorage` as they do.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
// The date pickers ask which shell they are in; the phone one is enough here.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: false,
  media: query,
  addEventListener() {},
  removeEventListener() {},
  addListener() {},
  removeListener() {},
  dispatchEvent: () => false,
  onchange: null,
}));
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
);
// Radix's Select asks for these, which jsdom does not carry.
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.hasPointerCapture ??= () => false;
Element.prototype.releasePointerCapture ??= () => {};

/** The day the fake API answers for. */
const api = fakeApi({}, { today: todayIso() });
// The provider is never reached: any request to it is recorded and refused.
const provider: string[] = [];
const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = urlOf(input);
  if (url.includes('inzhur.reit')) {
    provider.push(url);
    throw new TypeError('Failed to fetch');
  }
  return api.fetch(input, init);
});
afterAll(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const { queryClient, repo } = await import('../../lib/api');
const { session } = await import('../../auth/app');
const { useSettings } = await import('../../state/settings');
const { AssetFormFields } = await import('./AssetForm');

// Invented refs: the archive's own are a holding's, and none belongs in a test.
const SEMIANNUAL = 'UA0000000001';
const QUARTERLY = 'UA0000000002';
const FUND_A = 'fund-alpha';
const FUND_B = 'fund-beta';

// Every date is counted from today, so the bonds never age out of the picker. Semiannual: three
// ₴78.40 coupons 182 days apart, the last on the maturity, where the ₴1000 principal also falls.
// Quarterly: four ₴24.60 coupons 91 days apart, the same way.
const TODAY = kyivDateIso(new Date());
const FIRST_SEMI = addDays(TODAY, 30);
const MATURITY_SEMI = addDays(FIRST_SEMI, 364);
const FIRST_QUARTER = addDays(TODAY, 20);
const MATURITY_QUARTER = addDays(FIRST_QUARTER, 273);
const schedule = (first: string, every: number, count: number, coupon: number) => {
  const dates = Array.from({ length: count }, (_, i) => addDays(first, i * every));
  return [
    ...dates.map((date) => ({ date, amount: coupon })),
    { date: dates[count - 1], amount: 1000 },
  ];
};

const SERVED = {
  day: TODAY,
  seen: [
    { ref: FUND_A, kind: 'fund' as const },
    { ref: FUND_B, kind: 'fund' as const },
    { ref: SEMIANNUAL, kind: 'bond' as const },
    { ref: QUARTERLY, kind: 'bond' as const },
  ],
  terms: [
    {
      ref: SEMIANNUAL,
      maturity: MATURITY_SEMI,
      paymentSchedule: schedule(FIRST_SEMI, 182, 3, 78.4),
    },
    {
      ref: QUARTERLY,
      maturity: MATURITY_QUARTER,
      paymentSchedule: schedule(FIRST_QUARTER, 91, 4, 24.6),
    },
  ],
};

const reads = () => api.seen.filter((r) => r.path === '/view/instruments');
/** Lets whatever the open started settle before anything is counted. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 30));

let form: AssetFormHandle | undefined;

function Harness({ yieldType }: { yieldType: YieldType }) {
  const handle = useForm<AssetFormInput, unknown, AssetFormValues>({
    resolver: zodResolver(assetFormSchema('create', 'uk')),
    defaultValues: {
      ...assetFormDefaults(makeFormat('uk')),
      yieldType,
      // Not the cadence a pick will write, so a fill that never happens cannot look like one.
      payoutSchedule: 'monthly',
      inzhur: { kind: yieldType === 'fixed_coupon' ? 'bond' : 'fund', ref: '' },
    },
  });
  useEffect(() => {
    form = handle;
  });
  return <AssetFormFields form={handle} mode="create" layout="dialog" avatarColorKey="c1" />;
}

/** The picker as a person meets it: the form linked, the list still shut. */
function mount(yieldType: YieldType) {
  render(
    <QueryClientProvider client={queryClient}>
      <Harness yieldType={yieldType} />
    </QueryClientProvider>,
  );
  const label = yieldType === 'fixed_coupon' ? uk.asset.picker.bond : uk.asset.picker.fund;
  return screen.getByText(label).closest('label')!.querySelector('button[role="combobox"]')!;
}

const open = (trigger: Element) => fireEvent.keyDown(trigger, { key: 'ArrowDown' });
/** The rows the open list shows, each as its text. */
const rows = () => screen.queryAllByRole('option').map((o) => o.textContent);
const value = <K extends keyof AssetFormInput>(name: K) => form!.getValues(name);

beforeEach(async () => {
  kept.clear();
  api.instruments = structuredClone(SERVED);
  api.role = 'user';
  api.signedIn = true;
  api.seen.length = 0;
  api.notModified = 0;
  provider.length = 0;
  form = undefined;
  queryClient.clear();
  repo.forget();
  await session.respond({});
  useSettings.setState({ language: 'uk' });
  // The transport's retries wait a random share of their window: none, here.
  vi.spyOn(Math, 'random').mockReturnValue(0);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('opening the list', () => {
  it('sends no request to inzhur.reit', async () => {
    const trigger = mount('fixed_coupon');
    open(trigger);
    await flush();

    expect(provider).toEqual([]);
  });

  it('reads the instruments once, on opening and not before', async () => {
    const trigger = mount('fixed_coupon');
    await flush();
    expect(reads(), 'the form read the list before it was opened').toHaveLength(0);

    open(trigger);
    await waitFor(() => expect(reads()).toHaveLength(1));
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    await flush();

    expect(reads()).toHaveLength(1);
    expect(provider).toEqual([]);
  });

  it('sends no second request when the list is closed and opened again while fresh', async () => {
    const trigger = mount('fixed_coupon');
    open(trigger);
    await waitFor(() => expect(rows()).not.toHaveLength(0));

    fireEvent.keyDown(screen.getByRole('listbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    open(trigger);
    await waitFor(() => expect(rows()).not.toHaveLength(0));
    await flush();

    expect(reads()).toHaveLength(1);
  });

  it('lists the served bonds of a fixed coupon form, and none of the funds', async () => {
    open(mount('fixed_coupon'));

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows().map((r) => r!.split(' · ')[0])).toEqual([SEMIANNUAL, QUARTERLY]);
  });

  it('lists the served funds of a fund form, each labelled by its ref and nothing else', async () => {
    open(mount('dividends'));

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()).toEqual([FUND_A, FUND_B]);
  });
});

describe('the list’s day', () => {
  // The archive answers the last capture's list when today's has not run or failed, so a list from
  // an earlier day says so rather than passing for today's.
  it('dates a list the archive captured before today', async () => {
    api.instruments = { ...structuredClone(SERVED), day: addDays(TODAY, -3) };
    open(mount('fixed_coupon'));
    await waitFor(() => expect(rows()).toHaveLength(2));

    expect(screen.getByRole('listbox').parentElement!.textContent).toMatch(/станом на/);
  });

  it('says nothing of a list captured today', async () => {
    open(mount('fixed_coupon'));
    await waitFor(() => expect(rows()).toHaveLength(2));

    expect(document.body.textContent).not.toMatch(/станом на/);
  });
});

describe('naming a bond', () => {
  const pick = (ref: string) =>
    fireEvent.click(screen.getAllByRole('option').find((o) => o.textContent!.startsWith(ref))!);

  it('fills its maturity, next coupon, rate and cadence from the archive’s schedule', async () => {
    open(mount('fixed_coupon'));
    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(value('payoutSchedule')).toBe('monthly');

    pick(SEMIANNUAL);

    // ₴78.40 twice a year on ₴1000: 15.68 %, written as the Ukrainian field holds it.
    await waitFor(() => expect(value('couponRatePct')).toBe('15,68'));
    expect(value('maturity')).toBe(MATURITY_SEMI);
    expect(value('nextCoupon')).toBe(FIRST_SEMI);
    expect(value('payoutSchedule')).toBe('semiannual');
    expect(value('inzhur')).toEqual({ kind: 'bond', ref: SEMIANNUAL });
  });

  it('fills a bond that pays quarterly with its own cadence and rate', async () => {
    open(mount('fixed_coupon'));
    await waitFor(() => expect(rows()).toHaveLength(2));

    pick(QUARTERLY);

    // ₴24.60 four times a year on ₴1000: 9.84 %.
    await waitFor(() => expect(value('couponRatePct')).toBe('9,84'));
    expect(value('maturity')).toBe(MATURITY_QUARTER);
    expect(value('nextCoupon')).toBe(FIRST_QUARTER);
    expect(value('payoutSchedule')).toBe('quarterly');
  });

  it('leaves a fund’s form with no terms to fill', async () => {
    open(mount('dividends'));
    await waitFor(() => expect(rows()).toHaveLength(2));

    fireEvent.click(screen.getAllByRole('option')[0]);

    await waitFor(() => expect(value('inzhur')).toEqual({ kind: 'fund', ref: FUND_A }));
    expect(value('maturity')).toBe('');
    expect(value('couponRatePct')).toBe('');
    expect(value('payoutSchedule')).toBe('monthly');
  });
});
