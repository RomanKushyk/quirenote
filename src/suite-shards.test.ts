import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';
import { REPO } from './repo-root';

// The suite runs as four shards in a job of its own, and every job that assumes a role waits on
// that job: a shard that fails, or never ran, must stop the deploy.

type Step = { run?: string };
type Job = {
  needs?: string | string[];
  if?: string;
  'continue-on-error'?: boolean;
  strategy?: unknown;
  permissions?: Record<string, string>;
  environment?: unknown;
  steps?: Step[];
};
type Workflow = { permissions?: Record<string, string>; jobs: Record<string, Job> };

// The jobs holding `id-token: write`: a new one has to be added here, so it is checked too.
const WORKFLOWS = [
  ['deploy-frontend.yml', ['deploy']],
  ['deploy-backend.yml', ['deploy', 'migrate']],
] as const;

const STRATEGY = { 'fail-fast': false, matrix: { shardIndex: [1, 2, 3, 4], shardTotal: [4] } };
const SHARD = { run: 'pnpm test --shard=${{ matrix.shardIndex }}/${{ matrix.shardTotal }}' };

const workflow = (file: string) =>
  parseDocument(readFileSync(join(REPO, '.github/workflows', file), 'utf8')).toJS() as Workflow;

// Inside the `it`, so a workflow with no `test` job fails its cases and not the collection.
const shards = (wf: Workflow) => {
  const job = wf.jobs.test;
  if (!job) throw new Error('the workflow has no `test` job');
  return job;
};

/** A job's own block replaces the workflow's. */
const permissionsOf = (wf: Workflow, job: Job) => job.permissions ?? wf.permissions ?? {};

const runsSuite = (step: Step) => /\b(pnpm\s+(run\s+)?test|vitest)\b/.test(step.run ?? '');

/** A job keeps a failure of what it needs from starting it, unless it asks to run past one. */
const holdsBack = (job: Job) => !/\b(always|failure|cancelled|success)\s*\(/i.test(job.if ?? '');

const gatedOnShards = (wf: Workflow, id: string): boolean => {
  const job = wf.jobs[id];
  if (!job || !holdsBack(job) || job['continue-on-error']) return false;
  return id === 'test' || [job.needs ?? []].flat().some((need) => gatedOnShards(wf, need));
};

describe.each(WORKFLOWS)('%s', (file, roles) => {
  const wf = workflow(file);

  // `fail-fast` off, so one red shard does not hide what the others found.
  it('runs the suite as a matrix of four shards, each index once', () => {
    expect(shards(wf).strategy).toEqual(STRATEGY);
  });

  // The step is compared whole, so a path, a filter, an `if` or a `continue-on-error` fails it.
  it('runs the suite in exactly one step, the shard command alone', () => {
    const steps = Object.entries(wf.jobs).flatMap(([id, job]) =>
      (job.steps ?? []).filter(runsSuite).map((step) => [id, step]),
    );
    expect(steps).toEqual([['test', SHARD]]);
  });

  it('holds contents: read alone, with no id-token and no environment', () => {
    expect(permissionsOf(wf, shards(wf))).toEqual({ contents: 'read' });
    expect(shards(wf).environment).toBeUndefined();
  });

  it('has no `if` and no `continue-on-error`, so a red shard stays red', () => {
    expect(shards(wf).if).toBeUndefined();
    expect(shards(wf)['continue-on-error']).toBeUndefined();
  });

  it('holds the OIDC token in the jobs expected and in no other', () => {
    const holders = Object.entries(wf.jobs)
      .filter(([, job]) => permissionsOf(wf, job)['id-token'] === 'write')
      .map(([id]) => id);
    expect(holders).toEqual(roles);
  });

  it.each(roles)('%s cannot start unless every shard succeeded', (id) => {
    expect([id, gatedOnShards(wf, id)]).toEqual([id, true]);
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
