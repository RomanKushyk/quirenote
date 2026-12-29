import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

import { GATES } from '../scripts/gates.ts';
import { REPO } from './repo-root';

// The suite runs as four shards in the `test` job of `gates.yml`, which a branch push runs and both
// deploys call, and nowhere else: its command is `pnpm gates`' own with the shard suffix added.
// What lets a deploy start, with the shards or without them, is `gates-workflow.test.ts`'s.

type Step = { run?: string; if?: unknown; 'continue-on-error'?: unknown };
type Job = {
  if?: unknown;
  'continue-on-error'?: unknown;
  strategy?: unknown;
  steps?: Step[];
};
type Workflow = { jobs: Record<string, Job> };

const STRATEGY = { 'fail-fast': false, matrix: { shardIndex: [1, 2, 3, 4], shardTotal: [4] } };
const SUFFIX = ' --shard=${{ matrix.shardIndex }}/${{ matrix.shardTotal }}';

const DIR = join(REPO, '.github/workflows');

// Read inside each `it`, so a workflow with no `test` job fails its cases and not the collection.
const workflow = (file: string) =>
  parseDocument(readFileSync(join(DIR, file), 'utf8')).toJS() as Workflow;
const workflows = () =>
  readdirSync(DIR)
    .filter((f) => /\.ya?ml$/.test(f))
    .sort()
    .map((file): [string, Workflow] => [file, workflow(file)]);

const shards = () => {
  const job = workflow('gates.yml').jobs.test;
  if (!job) throw new Error('gates.yml has no `test` job');
  return job;
};

/** The `test` gate of `pnpm gates`, sharded. */
const shardStep = (): Step => {
  const gate = GATES.find((g) => g.name === 'test');
  if (!gate) throw new Error('`pnpm gates` has no `test` gate');
  return { run: gate.command + SUFFIX };
};

const runsSuite = (step: Step) => /\b(pnpm\s+(run\s+)?test|vitest)\b/.test(step.run ?? '');

describe('the suite', () => {
  // The step is compared whole, so a path, a filter, an `if` or a `continue-on-error` fails it.
  it('runs in exactly one step in every workflow: the shard command of the `test` gate, alone', () => {
    const steps = workflows().flatMap(([file, wf]) =>
      Object.entries(wf.jobs).flatMap(([id, job]) =>
        (job.steps ?? []).filter(runsSuite).map((step) => [file, id, step]),
      ),
    );
    expect(steps).toEqual([['gates.yml', 'test', shardStep()]]);
  });

  // `fail-fast` off, so one red shard does not hide what the others found.
  it('runs as a matrix of four shards, each index once', () => {
    expect(shards().strategy).toEqual(STRATEGY);
  });

  it('has no `if` and no `continue-on-error`, on the job or a step, so a red shard stays red', () => {
    const job = shards();
    expect([job.if, job['continue-on-error']]).toEqual([undefined, undefined]);
    for (const step of job.steps ?? []) {
      expect([step.if, step['continue-on-error']]).toEqual([undefined, undefined]);
    }
  });
});

describe('the root test script', () => {
  it('stays `vitest run`, which `--shard` is forwarded to', () => {
    const { scripts } = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
      scripts: Record<string, string>;
    };
    expect(scripts.test).toBe('vitest run');
  });
});
