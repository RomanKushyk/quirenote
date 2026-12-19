// @vitest-environment jsdom
// A gift is a type of the transaction form that brings units in with no price: the amount's place
// shows the value they had on the date instead (forms-and-dialogs.md § Wave 47). Driven through the
// real route and client over a fake of the user API, so what is asserted is what the page sends.
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter } from 'react-router';
import { toast } from 'sonner';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { makeFormat } from '@quirenote/core/money';
import { buildSeedBackup } from '@quirenote/core/seed';
import type { Asset, Transaction, TxType } from '@quirenote/core/types';
import { RouterProvider } from '../__fixtures__/router';
import { fakeApi, type FakeApi } from '../__fixtures__/fake-api';
import { en, uk } from '../i18n/messages';

vi.mock('sonner', () => ({
  Toaster: () => null,
  toast: Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  }),
}));

const SEED = buildSeedBackup('2026-07-28T12:00:00');
const TODAY = '2026-07-28';
// Priced from the 10th and again from the 20th: the 15th reads the first, the 5th has none.
const MIDDLE = '2026-07-15';
const EARLY = '2026-07-05';
const FUND: Asset = {
  ...(SEED.assets[0] as Asset),
  id: '5eed0000-0000-4000-8000-0000000000f1',
  name: 'Gift fund',
  code: 'GF',
  createdAt: '2026-07-20T10:00:00',
};
// No price on any day.
const BARE: Asset = {
  ...FUND,
  id: '5eed0000-0000-4000-8000-0000000000f2',
  name: 'Unpriced fund',
  code: 'UP',
  createdAt: '2026-07-21T10:00:00',
};
const STORED_GIFT = '5eed0000-0000-4000-8000-0000000000f3';
const PRICES = [
  ...SEED.prices,
  { assetId: FUND.id, asOf: '2026-07-10', price: 12.5 },
  { assetId: FUND.id, asOf: '2026-07-20', price: 13.7561 },
];

const f = makeFormat('uk');
// The format of the language the page was opened in.
let shown = f;
const NO_PRICE = 'немає ціни';
const HINT = (date: string) =>
  `На цю дату немає ціни. Збережіть подарунок, а потім запишіть котирування на ${f.date(date)}.`;

let api: FakeApi;
// The day's read is the one a test holds or fails; every other request goes to the fake as it comes.
const day = { held: undefined as Promise<void> | undefined, failing: false, asked: [] as string[] };
const answered = { failures: 0 };
vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url.includes('/view/day')) {
    day.asked.push(new URL(url, 'http://localhost').searchParams.get('date') ?? '');
    await day.held;
    if (day.failing) {
      answered.failures += 1;
      return new Response(JSON.stringify({ error: 'internal' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      });
    }
  }
  return api.fetch(input, init);
});
vi.mock('../components/charts/YieldLines', () => ({ YieldLines: () => null }));

// Set before the route graph loads: the persisted stores read `localStorage` as they load.
const kept = new Map<string, string>();
vi.stubGlobal('localStorage', {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, v),
  removeItem: (k: string) => void kept.delete(k),
});
vi.stubGlobal('__APP_VERSION__', '0.0.0');
vi.stubGlobal('scrollTo', () => {});
// jsdom lays nothing out and answers no media query.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: query.includes('min-width'),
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
  globalThis.ResizeObserver ??
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
);
afterAll(() => vi.unstubAllGlobals());

// Loaded while the file is collected, so the import counts against no test's timeout.
const { routes } = await import('../routes');
const { useDraft } = await import('../state/draft');
const { useSettings } = await import('../state/settings');

beforeEach(() => {
  // The form dates a row by the browser's clock, and the view's day is the fake's: the same one.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 6, 28, 12) });
  api = fakeApi(
    {
      assets: [...(SEED.assets as Asset[]), FUND, BARE],
      transactions: SEED.transactions as Transaction[],
      prices: PRICES,
    },
    { today: TODAY },
  );
  Object.assign(day, { held: undefined, failing: false, asked: [] });
  answered.failures = 0;
  vi.mocked(toast.success).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  useDraft.setState(useDraft.getInitialState(), true);
});

async function open(language: 'uk' | 'en' = 'uk') {
  shown = makeFormat(language);
  api.settings = JSON.stringify({ language });
  const client = new QueryClient();
  const router = createMemoryRouter(routes, { initialEntries: ['/transactions'] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  // The sidebar's capital is «—» until the view answers with the tag a write is sent under.
  await waitFor(() => {
    expect(
      within(document.querySelector('aside')!).getByText(
        new RegExp(`^${(language === 'en' ? en : uk).sidebar.totalCapital}`),
      ).nextSibling!.textContent,
    ).not.toBe('—');
    expect(useSettings.getState().language).toBe(language);
  });
}

const panel = () => document.querySelector<HTMLFormElement>('main form')!;
const submit = () => fireEvent.click(panel().querySelector('button[type="submit"]')!);

/** A Radix Select reports a pick through its hidden native `<select>`; the trigger then reads it. */
async function pick(value: string, label: string) {
  const native = Array.from(panel().querySelectorAll('select')).find((s) =>
    s.querySelector(`option[value="${value}"]`),
  );
  if (native === undefined) throw new Error(`no native select offers ${value}`);
  fireEvent.change(native, { target: { value } });
  // A pick that did not take fails here and not at the field under test.
  await waitFor(() =>
    expect(
      Array.from(panel().querySelectorAll('button[role="combobox"]')).map((b) => b.textContent),
    ).toContain(label),
  );
}
const pickType = (type: TxType, label = uk.transaction.types[type]) => pick(type, label);
const pickAsset = (asset: Asset = FUND) => pick(asset.id, asset.name);
const typeSelect = () =>
  Array.from(panel().querySelectorAll('select')).find((s) =>
    s.querySelector('option[value="buy"]'),
  )!;

function fill(id: string, value: string) {
  const input = panel().querySelector<HTMLInputElement>(`#${id}`);
  if (input === null) throw new Error(`no input #${id}`);
  fireEvent.change(input, { target: { value } });
}
const field = (id: string) => panel().querySelector<HTMLInputElement>(`#${id}`);

/** The date as a person sets it: the picker opened, a day of its month pressed. */
const dateButton = () =>
  panel().querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!;
async function pickDate(iso: string) {
  fireEvent.click(dateButton());
  const dialog = await screen.findByRole('dialog');
  fireEvent.click(dialog.querySelector(`td[data-day="${iso}"] button`)!);
  await waitFor(() => expect(dateButton().textContent).toBe(shown.date(iso)));
}

const valueCell = () => document.getElementById('tx-gift-value');
const valueText = () => valueCell()?.textContent;
const hintTrigger = () => valueCell()?.querySelector('button') ?? null;
const valueIs = (text: string) => waitFor(() => expect(valueText()).toBe(text));
// A leaving cell stays mounted for its exit, so one that has gone is waited for.
const amountGone = () => waitFor(() => expect(field('tx-amount')).toBeNull());
const amountBack = () => waitFor(() => expect(field('tx-amount')).not.toBeNull());

const giftForm = async (asset: Asset = FUND) => {
  await open();
  await pickType('gift');
  await pickAsset(asset);
};

const writes = () =>
  api.seen.filter((r) => r.method === 'POST' && r.path.split('?')[0].endsWith('/mutations'));
const sent = () =>
  (JSON.parse(writes()[0].body) as { ops: { op: string; transaction?: Record<string, unknown> }[] })
    .ops;

describe('the type list', () => {
  const nine: TxType[] = [
    'buy',
    'sell',
    'deposit',
    'withdrawal',
    'dividend_accrual',
    'interest_payout',
    'reinvest',
    'gift',
    'redemption',
  ];

  it('stands the gift after the reinvest and before the redemption, nine types in all', async () => {
    await open();
    const options = Array.from(typeSelect().options).filter((o) => o.value !== '');
    expect(options.map((o) => o.value)).toEqual(nine);
    expect(options.map((o) => o.textContent)).toEqual([
      ...nine.slice(0, 6).map((type) => uk.transaction.types[type]),
      'Реінвестиція',
      'Подарунок',
      'Погашення',
    ]);
  });

  it('says it in English', async () => {
    await open('en');
    const options = Array.from(typeSelect().options).filter((o) => o.value !== '');
    expect(options.map((o) => o.textContent).slice(6)).toEqual(['Reinvest', 'Gift', 'Redemption']);
  });
});

describe('a gift recorded', () => {
  it('writes one transaction.add of the asset, the date and the units, with no price', async () => {
    await giftForm();
    await pickDate(MIDDLE);
    fill('tx-quantity', '35');

    submit();

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(sent()).toEqual([
      {
        op: 'transaction.add',
        transaction: {
          id: expect.any(String),
          date: MIDDLE,
          type: 'gift',
          assetId: FUND.id,
          quantity: 35,
        },
      },
    ]);
    const { transaction } = sent()[0];
    for (const key of ['amount', 'unitPrice', 'taxWithheld', 'note']) {
      expect(Object.hasOwn(transaction!, key), key).toBe(false);
    }
  });

  it('carries the note when one is typed', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    fill('tx-note', 'Від друга');

    submit();

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(sent()[0].transaction).toEqual({
      id: expect.any(String),
      date: TODAY,
      type: 'gift',
      assetId: FUND.id,
      quantity: 35,
      note: 'Від друга',
    });
  });

  it('is recorded on a day with no price, which the form says and does not refuse', async () => {
    await giftForm();
    await pickDate(EARLY);
    fill('tx-quantity', '35');
    await valueIs(NO_PRICE);

    submit();

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(sent()[0].transaction).toMatchObject({ date: EARLY, type: 'gift', quantity: 35 });
  });

  it('keeps the type, the asset and the date and empties the units once it is saved', async () => {
    await giftForm();
    await pickDate(MIDDLE);
    fill('tx-quantity', '35');
    fill('tx-note', 'Від друга');

    submit();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(uk.transaction.recordedToast));
    expect(field('tx-quantity')!.value).toBe('');
    expect(field('tx-note')!.value).toBe('');
    expect(valueText()).toBe('—');
    expect(dateButton().textContent).toBe(shown.date(MIDDLE));
    expect(
      Array.from(panel().querySelectorAll('button[role="combobox"]')).map((b) => b.textContent),
    ).toEqual(expect.arrayContaining(['Подарунок', FUND.name]));
  });

  it('refuses a gift with no units: nothing is written, the units say so, the value reads «—»', async () => {
    await giftForm();

    submit();

    await waitFor(() => expect(document.getElementById('tx-quantity-error')).not.toBeNull());
    expect(document.getElementById('tx-quantity-error')!.textContent).toBe(
      'Введіть кількість одиниць.',
    );
    expect(valueText()).toBe('—');
    expect(writes()).toHaveLength(0);
  });
});

describe('the value on the date', () => {
  it('is labelled, and is the units times the price on the day, in ₴ with kopecks', async () => {
    await giftForm();
    expect(within(panel()).getByText('Вартість на дату')).toBeTruthy();

    fill('tx-quantity', '35');

    await valueIs(f.money(481.46));
    expect(valueCell()!.querySelector('button')).toBeNull();
  });

  // The price is the one recorded: 10 × 13,7561 is 137,56, where a price rounded first gives 137,60.
  it('multiplies the price as recorded, not to the kopeck', async () => {
    await giftForm();

    fill('tx-quantity', '10');

    await valueIs(f.money(137.56));
  });

  it('follows the units', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    await valueIs(f.money(481.46));

    fill('tx-quantity', '10');

    await valueIs(f.money(137.56));
  });

  it('follows the asset', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    await valueIs(f.money(481.46));

    await pickAsset(BARE);
    await valueIs(NO_PRICE);
    await pickAsset(FUND);

    await valueIs(f.money(481.46));
  });

  it('follows the date: the price carried from the day before, and none before the first', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    await valueIs(f.money(481.46));

    await pickDate(MIDDLE);
    await valueIs(f.money(437.5));
    await pickDate(EARLY);
    await valueIs(NO_PRICE);
    await pickDate(TODAY);

    await valueIs(f.money(481.46));
  });

  it('reads «немає ціни» for an asset with no price on any day', async () => {
    await giftForm(BARE);

    fill('tx-quantity', '35');

    await valueIs(NO_PRICE);
    expect(hintTrigger()).not.toBeNull();
  });

  // With no asset or no valid units there is nothing to value, price or none.
  it.each([
    ['a day with a price', TODAY],
    ['a day with no price', EARLY],
  ])('reads «—» for units missing or not positive on %s', async (_, date) => {
    await giftForm();
    await pickDate(date);
    fill('tx-quantity', '35');
    await valueIs(date === TODAY ? f.money(481.46) : NO_PRICE);

    for (const typed of ['', '0']) {
      fill('tx-quantity', typed);
      await valueIs('—');
      expect(hintTrigger(), `units «${typed}»`).toBeNull();
    }
    fill('tx-quantity', '35');
    await valueIs(date === TODAY ? f.money(481.46) : NO_PRICE);
  });

  it('is written in English the way the signed section draws it', async () => {
    await open('en');
    await pickType('gift', 'Gift');
    await pickAsset();
    fill('tx-quantity', '35');

    expect(within(panel()).getByText('Value on the date')).toBeTruthy();
    await valueIs(makeFormat('en').money(481.46));
    await pickAsset(BARE);
    await valueIs('no price');
  });
});

describe('switching the type', () => {
  it('Buy → gift takes the amount and its Σ / 1 away and keeps what both types share', async () => {
    await open();
    await pickAsset();
    await pickDate(MIDDLE);
    fill('tx-quantity', '35');
    fill('tx-amount', '1000');
    fill('tx-note', 'Від друга');
    expect(within(panel()).getByRole('radiogroup')).toBeTruthy();

    await pickType('gift');
    await amountGone();

    expect(within(panel()).queryByRole('radiogroup')).toBeNull();
    expect(field('tx-quantity')!.value).toBe('35');
    expect(field('tx-note')!.value).toBe('Від друга');
    expect(dateButton().textContent).toBe(shown.date(MIDDLE));
    expect(
      Array.from(panel().querySelectorAll('button[role="combobox"]')).map((b) => b.textContent),
    ).toEqual(expect.arrayContaining(['Подарунок', FUND.name]));
    await valueIs(f.money(437.5));
  });

  it('Sell → gift takes the withholding away too', async () => {
    await open();
    await pickType('sell');
    await pickAsset();
    await waitFor(() => expect(field('tx-withholding')).not.toBeNull());
    fill('tx-quantity', '10');
    fill('tx-amount', '1100');
    fill('tx-withholding', '20');

    await pickType('gift');

    await waitFor(() => expect(field('tx-withholding')).toBeNull());
    await amountGone();
    expect(field('tx-quantity')!.value).toBe('10');
  });

  it('gift → Buy brings the amount back empty, the units staying and the value leaving', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    await valueIs(f.money(481.46));

    await pickType('buy');
    await amountBack();

    expect(field('tx-amount')!.value).toBe('');
    expect(field('tx-quantity')!.value).toBe('35');
    await waitFor(() => expect(valueCell()).toBeNull());
  });

  it('gift → Buy brings back no amount typed before, nor the «1» it was typed in', async () => {
    await open();
    await pickAsset();
    fill('tx-quantity', '4');
    fireEvent.click(
      within(panel()).getByRole('radio', { name: new RegExp(uk.transaction.priceUnit) }),
    );
    fill('tx-amount', '250');
    expect(document.getElementById('tx-amount-label')!.textContent).toBe(uk.transaction.amountUnit);

    await pickType('gift');
    await amountGone();
    await pickType('buy');
    await amountBack();

    expect(field('tx-amount')!.value).toBe('');
    expect(document.getElementById('tx-amount-label')!.textContent).toBe(uk.transaction.amount);
    expect(
      within(panel())
        .getByRole('radio', { name: new RegExp(uk.transaction.priceTotal) })
        .getAttribute('aria-checked'),
    ).toBe('true');
    expect(field('tx-quantity')!.value).toBe('4');
  });

  // The units are cleared at once, so a leaving value read from them would blank mid-fade.
  it('gift → Deposit takes the value away with the units, its figure held as it leaves', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    await valueIs(f.money(481.46));
    const leaving: (string | undefined)[] = [];
    const seen = new MutationObserver(() => leaving.push(valueText() ?? undefined));
    seen.observe(panel(), { childList: true, subtree: true, characterData: true });

    await pickType('deposit');
    await waitFor(() => expect(field('tx-quantity')).toBeNull());
    seen.disconnect();
    expect(leaving).toContain(f.money(481.46));
    expect(leaving).not.toContain('—');

    await waitFor(() => expect(valueCell()).toBeNull());
    await waitFor(() => expect(field('tx-quantity')).toBeNull());
  });

  it('keeps no refusal of a product on the units, a gift having no price to multiply', async () => {
    await open();
    await pickAsset();
    fill('tx-quantity', '0,0001');
    fireEvent.click(
      within(panel()).getByRole('radio', { name: new RegExp(uk.transaction.priceUnit) }),
    );
    fill('tx-amount', '0,01');
    submit();
    await waitFor(() =>
      expect(document.getElementById('tx-quantity-error')?.textContent).toBe(
        uk.transaction.productTooSmall,
      ),
    );

    await pickType('gift');

    await waitFor(() => expect(document.getElementById('tx-quantity-error')).toBeNull());
    expect(screen.queryByText(uk.transaction.invalid)).toBeNull();
    expect(field('tx-quantity')!.value).toBe('0,0001');
  });

  it('keeps no error summary for an amount a failed submit left invalid once the type is a gift', async () => {
    await open();
    await pickAsset();
    fill('tx-quantity', '35');
    submit();
    await waitFor(() => expect(document.getElementById('tx-amount-error')).not.toBeNull());
    expect(screen.getByText(uk.transaction.invalid)).toBeTruthy();

    await pickType('gift');

    await waitFor(() => expect(screen.queryByText(uk.transaction.invalid)).toBeNull());
    expect(document.getElementById('tx-amount-error')).toBeNull();
    expect(writes()).toHaveLength(0);
  });
});

describe('a day that is read, and cannot be yet or at all', () => {
  it('reads «—», never «немає ціни», while the day is read, and keeps what was typed', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    fill('tx-note', 'Від друга');
    await valueIs(f.money(481.46));
    let release = () => {};
    day.held = new Promise<void>((resolve) => (release = resolve));

    await pickDate(MIDDLE);
    await waitFor(() => expect(day.asked).toContain(MIDDLE));

    expect(valueText()).toBe('—');
    expect(hintTrigger()).toBeNull();
    expect(field('tx-quantity')!.value).toBe('35');
    expect(field('tx-note')!.value).toBe('Від друга');
    release();
    await valueIs(f.money(437.5));
  });

  it('leaves the form standing, the value «—» and the gift savable when the read fails', async () => {
    await giftForm();
    fill('tx-quantity', '35');
    fill('tx-note', 'Від друга');
    await valueIs(f.money(481.46));
    day.failing = true;

    await pickDate(MIDDLE);
    await waitFor(() => expect(answered.failures).toBeGreaterThan(0));
    // The refusal lands in the query, and a screen that rethrows it has gone by now.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(valueText()).toBe('—');
    expect(hintTrigger()).toBeNull();
    expect(field('tx-quantity')!.value).toBe('35');
    expect(field('tx-note')!.value).toBe('Від друга');
    expect(dateButton().textContent).toBe(shown.date(MIDDLE));

    submit();

    await waitFor(() => expect(writes()).toHaveLength(1));
    expect(sent()[0].transaction).toMatchObject({ date: MIDDLE, type: 'gift', quantity: 35 });
  });
});

// The app and the API deploy apart, so for a while a page may read a body without the new fields.
describe('an API older than the prices and the values', () => {
  it('leaves the form and the ledger standing, the value «—» in both', async () => {
    api = fakeApi(
      {
        assets: [...(SEED.assets as Asset[]), FUND],
        transactions: [
          ...(SEED.transactions as Transaction[]),
          { id: STORED_GIFT, date: MIDDLE, type: 'gift', assetId: FUND.id, quantity: 35 },
        ],
        prices: PRICES,
      },
      { today: TODAY },
    );
    const served = api.fetch;
    api.fetch = async (input, init) => {
      const res = await served(input, init);
      const url = input instanceof Request ? input.url : String(input);
      if (!res.ok || !/\/view(\/day)?(\?|$)/.test(url)) return res;
      const body = JSON.parse(await res.text());
      delete body.giftValues;
      delete body.prices;
      delete body.today?.prices;
      return new Response(JSON.stringify(body), { status: res.status, headers: res.headers });
    };
    await giftForm();
    fill('tx-quantity', '35');

    expect(valueText()).toBe('—');
    const row = document.querySelector(`[data-delete-row="${STORED_GIFT}"]`)!.closest('tbody')!;
    expect(row.querySelectorAll('td')[2].textContent).toBe('—');
    await pickDate(MIDDLE);
    await waitFor(() => expect(day.asked).toContain(MIDDLE));
    expect(valueText()).toBe('—');
  });
});

describe('an asset made in the form', () => {
  it('reads «немає ціни» with no Inzhur link, «—» with one: the archive may price it', async () => {
    await open();
    await pickType('gift');
    await pick('new', uk.transaction.newAssetOption);
    fill('tx-quantity', '35');
    await valueIs(NO_PRICE);

    const link = await screen.findByRole('switch', { name: uk.asset.field.linkToInzhur });
    fireEvent.click(link);
    fireEvent.click(await screen.findByRole('button', { name: uk.asset.picker.toManual }));
    fireEvent.change(await screen.findByPlaceholderText(uk.asset.placeholder.bondRef), {
      target: { value: 'UA4000241234' },
    });
    await valueIs('—');

    fireEvent.click(link);
    await valueIs(NO_PRICE);
  });
});

describe('the hint a day with no price carries', () => {
  async function noPrice() {
    await giftForm();
    await pickDate(EARLY);
    fill('tx-quantity', '35');
    await valueIs(NO_PRICE);
    return hintTrigger()!;
  }
  const tip = () => screen.queryByRole('tooltip');
  /** A press as a finger delivers it. */
  const tap = (el: Element) => {
    fireEvent.pointerDown(el, { pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.pointerUp(el, { pointerType: 'touch', pointerId: 1, isPrimary: true, button: 0 });
    fireEvent.click(el, { pointerType: 'touch', detail: 1 });
  };

  it('is one button inside the value, and a day with a price has none', async () => {
    const trigger = await noPrice();
    expect(valueCell()!.querySelectorAll('button')).toHaveLength(1);
    expect(trigger.tagName).toBe('BUTTON');
    await pickDate(MIDDLE);
    await valueIs(f.money(437.5));
    expect(valueCell()!.querySelectorAll('button')).toHaveLength(0);
  });

  it('opens on keyboard focus with the gift’s own date, read as the trigger’s description', async () => {
    const trigger = await noPrice();
    expect(tip()).toBeNull();

    act(() => trigger.focus());

    const open = await screen.findByRole('tooltip');
    expect(open.textContent).toBe(HINT(EARLY));
    expect(document.getElementById(trigger.getAttribute('aria-describedby')!)).toBe(open);
  });

  it('closes on Escape', async () => {
    const trigger = await noPrice();
    act(() => trigger.focus());
    await screen.findByRole('tooltip');

    fireEvent.keyDown(trigger, { key: 'Escape' });

    await waitFor(() => expect(tip()).toBeNull());
  });

  it('opens on a press, where there is no hover, and a second press closes it', async () => {
    const trigger = await noPrice();

    tap(trigger);
    expect((await screen.findByRole('tooltip')).textContent).toBe(HINT(EARLY));

    tap(trigger);
    await waitFor(() => expect(tip()).toBeNull());
  });

  // Dragged off before its release, a press sends no click, and the next key is not its answer.
  it('answers the first key after a press that was let go elsewhere', async () => {
    const trigger = await noPrice();
    act(() => trigger.focus());
    await screen.findByRole('tooltip');
    fireEvent.pointerDown(trigger, { pointerType: 'mouse', pointerId: 1, button: 0 });
    fireEvent.pointerUp(document.body, { pointerType: 'mouse', pointerId: 1, button: 0 });
    await waitFor(() => expect(tip()).toBeNull());

    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(trigger, { detail: 0 });

    expect((await screen.findByRole('tooltip')).textContent).toBe(HINT(EARLY));
  });

  it('opens on hover', async () => {
    const trigger = await noPrice();

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' });

    expect((await screen.findByRole('tooltip', {}, { timeout: 3_000 })).textContent).toBe(
      HINT(EARLY),
    );
  });

  it('says it in English, with the gift’s date', async () => {
    await open('en');
    await pickType('gift', 'Gift');
    await pickAsset();
    await pickDate(EARLY);
    fill('tx-quantity', '35');
    await valueIs('no price');

    act(() => hintTrigger()!.focus());

    const english = makeFormat('en')
      .date(EARLY)
      .replace(/\u00a0/g, ' ');
    expect((await screen.findByRole('tooltip')).textContent?.replace(/\u00a0/g, ' ')).toBe(
      `No price by this date. Save the gift, then record a quote for ${english}.`,
    );
  });
});
