import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO } from '../src/repo-root';
import { GATES_PATH, type GatesRun, main, proofOf, type Run, runner } from './gates-proof.ts';

// A trimmed capture of `gh api repos/<repo>/actions/workflows/<file>/runs`, newest first. What a
// run is judged against is read off one of its rows, so a re-recording changes nothing below.
const RECORDED = JSON.parse(
  readFileSync(join(REPO, 'scripts/__fixtures__/gates-runs.json'), 'utf8'),
) as { total_count: number; workflow_runs: GatesRun[] };

const need = <T>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`the fixture holds no ${what}`);
  return value;
};

const recorded = need(
  RECORDED.workflow_runs.find((r) => r.event === 'push' && r.conclusion === 'success'),
  'successful push run',
);
// The rows may come from another workflow's endpoint: this one is the gates run it stands for.
const GREEN: GatesRun = { ...recorded, path: GATES_PATH };
const WANT = {
  tree: need(GREEN.head_commit, 'head commit').tree_id,
  repo: need(GREEN.head_repository, 'head repository').full_name,
  day: GREEN.created_at.slice(0, 10),
};

/** A timestamp as the API writes it. */
const at = (day: string, time: string) => `${day}T${time}Z`;
const shift = (day: string, days: number) =>
  new Date(Date.parse(at(day, '00:00:00')) + days * 86_400_000).toISOString().slice(0, 10);

describe('proofOf', () => {
  it('names the gates workflow by its file', () => {
    expect(GATES_PATH).toBe('.github/workflows/gates.yml');
  });

  it('takes the run that matches on all six counts', () => {
    expect(proofOf([GREEN], WANT)).toEqual(GREEN);
  });

  it('takes it from either end of the day', () => {
    for (const time of ['00:00:00', '23:59:59']) {
      const run = { ...GREEN, created_at: at(WANT.day, time) };
      expect(proofOf([run], WANT)).toEqual(run);
    }
  });

  // One defect each, the rest held right: a refusal cannot lean on a second one.
  const REFUSED: [what: string, patch: Partial<GatesRun>][] = [
    ['another workflow', { path: '.github/workflows/deploy-backend.yml' }],
    ['a pull request', { event: 'pull_request' }],
    ['a dispatch', { event: 'workflow_dispatch' }],
    ['a fork', { head_repository: { full_name: 'someone-else/quirenote' } }],
    ['a failure', { conclusion: 'failure' }],
    ['a cancelled run', { conclusion: 'cancelled' }],
    ['a skipped run', { conclusion: 'skipped' }],
    ['a run still going', { status: 'in_progress', conclusion: null }],
    ['another tree', { head_commit: { tree_id: 'f'.repeat(40) } }],
    ['the day before', { created_at: at(shift(WANT.day, -1), '23:59:59') }],
    ['the day after', { created_at: at(shift(WANT.day, 1), '00:00:00') }],
  ];

  it.each(REFUSED)('refuses a run that is wrong in %s alone', (_what, patch) => {
    expect(proofOf([{ ...GREEN, ...patch }], WANT)).toBeUndefined();
  });

  it('finds the run among the ones it refuses, wherever it stands', () => {
    const wrong = REFUSED.map(([, patch]) => ({ ...GREEN, ...patch }));
    expect(proofOf([...wrong, GREEN, ...wrong], WANT)).toEqual(GREEN);
  });

  // A re-run keeps its `created_at` and takes a new `run_started_at`, with the old results.
  it('reads the day off created_at, not off run_started_at', () => {
    const rerun = {
      ...GREEN,
      created_at: at(shift(WANT.day, -1), '12:00:00'),
      run_started_at: GREEN.created_at,
    };
    expect(proofOf([rerun], WANT)).toBeUndefined();
  });

  it('refuses a row with no head commit or no head repository, and does not throw', () => {
    const rows = [
      { ...GREEN, head_commit: null },
      { ...GREEN, head_repository: null },
    ];
    expect(proofOf(rows, WANT)).toBeUndefined();
    expect(proofOf([...rows, GREEN], WANT)).toEqual(GREEN);
  });
});

type Answer = { status: number; stdout: string; stderr?: string } | Error;
const ok = (stdout: string): Answer => ({ status: 0, stdout });
const failed = (stderr: string): Answer => ({ status: 1, stdout: '', stderr });

const SHA = 'a'.repeat(40);
const ENV = { GITHUB_SHA: SHA, GH_REPO: WANT.repo, GH_TOKEN: 'token-sentinel' };
const NOW = new Date(at(WANT.day, '12:00:00'));
const TREE = ok(`${WANT.tree}\n`);
const answerOf = (rows: unknown[]) =>
  ok(JSON.stringify({ total_count: rows.length, workflow_runs: rows }));

/** A fake `git` and `gh`, recording every call; an `Error` answers by throwing, as `spawnSync` does. */
function go(git: Answer, gh: Answer, now = NOW) {
  const calls: string[][] = [];
  const run: Run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const answer = cmd === 'git' ? git : gh;
    if (answer instanceof Error) throw answer;
    return { status: answer.status, stdout: answer.stdout, stderr: answer.stderr ?? '' };
  };
  const outputs: string[] = [];
  const summaries: string[] = [];
  const logs: string[] = [];
  // A throw out of `main` fails the test that called it, with its own message.
  main(run, ENV, now, {
    output: (line) => void outputs.push(line),
    summary: (text) => void summaries.push(text),
    log: (line) => void logs.push(line),
  });
  const everything = [...outputs, ...summaries, ...logs].join('\n');
  expect(everything).not.toContain(ENV.GH_TOKEN);
  return { calls, outputs, summaries, logs };
}

// A call that never answers would hold the job to its own timeout, and a killed lookup stops the deploy.
describe('runner', () => {
  it('throws when a command outlives its limit, which the lookup takes for a miss', () => {
    expect(() => runner(300)(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'])).toThrow(
      /ETIMEDOUT/,
    );
  });

  it('hands back what a command that ends in time said', () => {
    const r = runner(20_000)(process.execPath, ['-e', 'console.log(1); process.exit(3)']);
    expect([r.status, r.stdout.trim()]).toEqual([3, '1']);
  });
});

describe('main', () => {
  it('writes the run as an output and links it in the summary', () => {
    const r = go(TREE, answerOf([GREEN]));
    expect(r.outputs).toEqual([`run=${GREEN.html_url}`]);
    expect(r.summaries.join('\n')).toContain(GREEN.html_url);
  });

  it("asks git for the commit's tree and gh for the gates workflow's newest hundred runs", () => {
    const r = go(TREE, answerOf([GREEN]));
    expect(r.calls).toContainEqual(['git', 'rev-parse', `${SHA}^{tree}`]);
    const gh = r.calls.find((c) => c[0] === 'gh') ?? [];
    expect(gh[1]).toBe('api');
    expect(gh).toContain(`repos/${WANT.repo}/actions/workflows/gates.yml/runs?per_page=100`);
  });

  it('finds its run in the recorded answer, whole', () => {
    const rows = RECORDED.workflow_runs.map((r) => ({ ...r, path: GATES_PATH }));
    const r = go(TREE, ok(JSON.stringify({ ...RECORDED, workflow_runs: rows })));
    const mine = rows
      .filter(
        (w) =>
          w.event === 'push' &&
          w.conclusion === 'success' &&
          w.head_commit?.tree_id === WANT.tree &&
          w.head_repository?.full_name === WANT.repo &&
          w.created_at.startsWith(WANT.day),
      )
      .map((w) => `run=${w.html_url}`);
    expect(r.outputs).toHaveLength(1);
    expect(mine).toContain(r.outputs[0]);
  });

  // `now` is read in UTC: a run late in the day counts, the first second of the next does not.
  it('takes today from now, in UTC', () => {
    const late = go(TREE, answerOf([GREEN]), new Date(at(WANT.day, '23:59:59')));
    expect(late.outputs).toEqual([`run=${GREEN.html_url}`]);
    const next = go(TREE, answerOf([GREEN]), new Date(at(shift(WANT.day, 1), '00:00:00')));
    expect(next.outputs).toEqual([]);
  });

  // Each one is a lookup that found nothing, or could not look: the deploy runs the gates itself.
  const MISSES: [what: string, git: Answer, gh: Answer][] = [
    ['no run at all', TREE, answerOf([])],
    [
      'only a run of another tree',
      TREE,
      answerOf([{ ...GREEN, head_commit: { tree_id: 'f'.repeat(40) } }]),
    ],
    ['gh failing', TREE, failed('HTTP 502')],
    ['git failing', failed('fatal: bad object'), answerOf([GREEN])],
    ['gh throwing', TREE, new Error('spawn gh ENOENT')],
    ['git throwing', new Error('spawn git ENOENT'), answerOf([GREEN])],
    ['an answer that is not JSON', TREE, ok('<html>502 Bad Gateway</html>')],
    ['an empty answer', TREE, ok('')],
    ['an object with no runs', TREE, ok('{}')],
    ['runs that are null', TREE, ok('{"workflow_runs":null}')],
    ['runs that are an object', TREE, ok('{"workflow_runs":{}}')],
    ['an array', TREE, ok('[]')],
    ['null', TREE, ok('null')],
    ['a row with no head commit', TREE, answerOf([{ ...GREEN, head_commit: null }])],
    ['a row with no head repository', TREE, answerOf([{ ...GREEN, head_repository: null }])],
  ];

  it.each(MISSES)('writes no output when it meets %s, and says why', (_what, git, gh) => {
    const r = go(git, gh);
    expect(r.outputs).toEqual([]);
    expect(r.logs.join('').trim()).not.toBe('');
  });

  // A bad tree that a run row also carries would match, were it not refused first.
  it.each(['', 'HEAD', 'z'.repeat(40), WANT.tree.slice(1), `${WANT.tree}0`])(
    'refuses %j as a tree, and writes no output',
    (tree) => {
      const r = go(ok(`${tree}\n`), answerOf([{ ...GREEN, head_commit: { tree_id: tree } }]));
      expect(r.outputs).toEqual([]);
      expect(r.logs.join('').trim()).not.toBe('');
    },
  );
});
