import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { parseDocument } from 'yaml';

import { REPO } from '../src/repo-root';
import { GATES } from './gates.ts';

// THE GATES WORKFLOW AND THE TWO DEPLOYS THAT CALL IT. A deploy takes a proof of its tree or runs the
// gates itself, and no job that assumes a role may start without one or the other. What the YAML
// says is checked as text; what GitHub does with it, in a model of its job scheduling.

type Step = {
  id?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  if?: unknown;
  'continue-on-error'?: unknown;
};
type Job = {
  needs?: string | string[];
  if?: string | boolean;
  uses?: string;
  secrets?: unknown;
  permissions?: Record<string, string>;
  environment?: unknown;
  outputs?: Record<string, string>;
  strategy?: { 'fail-fast'?: boolean; matrix?: { include?: { name: string; command: string }[] } };
  'continue-on-error'?: unknown;
  steps?: Step[];
};
type Workflow = {
  name?: string;
  on: Record<string, unknown>;
  concurrency?: { group?: string; 'cancel-in-progress'?: boolean };
  permissions?: Record<string, string>;
  jobs: Record<string, Job>;
};

const DIR = '.github/workflows';

// Read inside each `it`, so a missing file or job fails its own cases and not the collection.
const workflow = (file: string) =>
  parseDocument(readFileSync(join(REPO, DIR, file), 'utf8')).toJS() as Workflow;
const workflowFiles = () =>
  readdirSync(join(REPO, DIR))
    .filter((f) => /\.ya?ml$/.test(f))
    .sort();
const jobOf = (wf: Workflow, file: string, id: string): Job => {
  const job = wf.jobs[id];
  if (!job) throw new Error(`${file} has no job \`${id}\``);
  return job;
};
/** A job's own block replaces the workflow's. `write-all` grants the token without naming it, so the
 *  one-word form is refused: read as a map, it would hold nothing. */
const permissionsOf = (wf: Workflow, job: Job): Record<string, string> => {
  const own: unknown = job.permissions ?? wf.permissions ?? {};
  if (typeof own !== 'object') throw new Error(`permissions must name each scope, not ${own}`);
  return own as Record<string, string>;
};
const INSTALLS = /pnpm install/;
const installs = (job: Job) => (job.steps ?? []).some((s) => INSTALLS.test(s.run ?? ''));

describe('gates.yml', () => {
  it('runs on a push to every branch but dev and main, and when called, on nothing else', () => {
    const { on } = workflow('gates.yml');
    expect(Object.keys(on).sort()).toEqual(['push', 'workflow_call']);
    // Whole, so a `paths` filter, a `branches` list or a `tags` one is red: no push goes ungated.
    expect(on.push).toEqual({ 'branches-ignore': ['dev', 'main'] });
  });

  it('is read-only at the top level', () => {
    expect(workflow('gates.yml').permissions).toEqual({ contents: 'read' });
  });

  // `pnpm gates` and this workflow name the same gates, so a third one added to either is red here.
  it('runs every gate `pnpm gates` names, the suite apart, one matrix entry each', () => {
    const job = jobOf(workflow('gates.yml'), 'gates.yml', 'checks');
    expect(job.strategy?.['fail-fast']).toBe(false);
    expect(job.strategy?.matrix?.include).toEqual(
      GATES.filter((g) => g.name !== 'test').map(({ name, command }) => ({ name, command })),
    );
    const steps = job.steps ?? [];
    const install = steps.findIndex((s) => s.run === 'pnpm install --frozen-lockfile');
    const gate = steps.filter((s) => s.run === '${{ matrix.command }}');
    expect(install).toBeGreaterThanOrEqual(0);
    expect(gate).toHaveLength(1);
    expect(steps.indexOf(gate[0])).toBeGreaterThan(install);
  });

  it('lets no check be skipped or passed over, on the job or a step', () => {
    const job = jobOf(workflow('gates.yml'), 'gates.yml', 'checks');
    expect([job.if, job['continue-on-error']]).toEqual([undefined, undefined]);
    for (const step of job.steps ?? []) {
      expect([step.if, step['continue-on-error']]).toEqual([undefined, undefined]);
    }
  });
});

// THE GROUP, EVALUATED. In a called workflow `github.workflow` is the CALLER's name and `github.ref`
// the caller's ref, and group names are not case-sensitive.
describe('the gates run concurrency', () => {
  type Github = Record<string, string>;
  const context = (name: string, branch: string, run: number): Github => ({
    workflow: name,
    ref: `refs/heads/${branch}`,
    ref_name: branch,
    sha: String(run).padStart(40, '0'),
    run_id: String(run),
    run_number: String(run),
    event_name: 'push',
  });
  const groupOf = (wf: Workflow, github: Github) => {
    const group = wf.concurrency?.group;
    if (!group) throw new Error('the workflow has no concurrency group');
    const out = group.replace(/\$\{\{\s*github\.(\w+)\s*\}\}/g, (_m, key: string) => {
      const value = github[key];
      if (value === undefined)
        throw new Error(`the group reads github.${key}, which is not modelled`);
      return value;
    });
    if (out.includes('${{'))
      throw new Error(`the group holds an expression not evaluated: ${group}`);
    return out.toLowerCase();
  };
  // With no `name:`, `github.workflow` is the file's path.
  const GATES_NAME = '.github/workflows/gates.yml';

  it('cancels an older run of a branch when a newer push to it starts, and no other branch', () => {
    const wf = workflow('gates.yml');
    expect(wf.concurrency?.['cancel-in-progress']).toBe(true);
    const name = wf.name ?? GATES_NAME;
    const first = groupOf(wf, context(name, 'feat/a', 1));
    expect(groupOf(wf, context(name, 'feat/a', 2))).toBe(first);
    expect(groupOf(wf, context(name, 'feat/b', 1))).not.toBe(first);
  });

  it('is a group per caller, so neither deploy cancels the gates run of the other', () => {
    const gates = workflow('gates.yml');
    const names = ['deploy-frontend.yml', 'deploy-backend.yml'].map((f) => workflow(f).name ?? f);
    const groups = names.map((name) => groupOf(gates, context(name, 'dev', 1)));
    expect(new Set(groups).size).toBe(2);
    // The same deploy's next run shares it: that is what cancels the older one.
    expect(groupOf(gates, context(names[0], 'dev', 2))).toBe(groups[0]);
  });

  it("is never a deploy's own group, which would cancel or deadlock the run that called it", () => {
    const gates = workflow('gates.yml');
    const deploys = ['deploy-frontend.yml', 'deploy-backend.yml'].map((file) => {
      const wf = workflow(file);
      return { wf, name: wf.name ?? file };
    });
    for (const branch of ['dev', 'main']) {
      const own = deploys.map(({ wf, name }) => groupOf(wf, context(name, branch, 1)));
      const gatesGroups = [
        groupOf(gates, context(gates.name ?? GATES_NAME, branch, 1)),
        ...deploys.map(({ name }) => groupOf(gates, context(name, branch, 1))),
      ];
      expect(gatesGroups.filter((g) => own.includes(g))).toEqual([]);
    }
  });
});

// THE MODEL: how GitHub starts the jobs of one run. A job with no status function in its `if` gets
// an implicit `success() &&`, true only when EVERY job in its chain of `needs` succeeded: "a failure
// or skip applies to all jobs in the dependency chain from the point of failure or skip onwards".
// The `if` expressions used here are JavaScript once an optional `${{ }}` is taken off.
type Outcome = 'success' | 'failure' | 'cancelled';
type Result = Outcome | 'skipped';
type Outputs = Record<string, string>;
type ModelJob = { needs?: string | string[]; if?: string | boolean };
type Scenario = {
  results: Record<string, Result>;
  outputs: Record<string, Outputs>;
  cancelled: boolean;
};
type Needed = { result: Result | undefined; outputs: Outputs };
type Condition = (
  needs: Record<string, Needed>,
  success: () => boolean,
  failure: () => boolean,
  always: () => boolean,
  cancelled: () => boolean,
) => unknown;

const OUTCOMES: readonly Outcome[] = ['success', 'failure', 'cancelled'];
const STATUS_FUNCTION = /\b(success|failure|always|cancelled)\s*\(/;
const needsOf = (job: ModelJob): string[] => [job.needs ?? []].flat();
const URL = 'https://github.com/owner/repo/actions/runs/1';

function orderOf(jobs: Record<string, ModelJob>): string[] {
  const out: string[] = [];
  const open = new Set<string>();
  const visit = (id: string) => {
    if (out.includes(id)) return;
    if (open.has(id)) throw new Error(`\`${id}\` needs itself`);
    open.add(id);
    for (const need of needsOf(jobs[id])) {
      if (!jobs[need]) throw new Error(`\`${id}\` needs \`${need}\`, which is no job`);
      visit(need);
    }
    open.delete(id);
    out.push(id);
  };
  Object.keys(jobs).forEach(visit);
  return out;
}

function ancestorsOf(jobs: Record<string, ModelJob>, id: string, seen = new Set<string>()) {
  for (const need of needsOf(jobs[id])) {
    if (seen.has(need)) continue;
    seen.add(need);
    ancestorsOf(jobs, need, seen);
  }
  return [...seen];
}

type Starts = (
  needs: Record<string, Needed>,
  success: () => boolean,
  failure: () => boolean,
  cancelled: () => boolean,
) => boolean;

function compile(id: string, job: ModelJob): Starts {
  if (job.if === undefined) return (_needs, success) => success();
  const text = String(job.if);
  const body = text.replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, '$1');
  const explicit = STATUS_FUNCTION.test(body);
  const fn = new Function(
    'needs',
    'success',
    'failure',
    'always',
    'cancelled',
    `return (${body});`,
  ) as Condition;
  return (needs, success, failure, cancelled) => {
    let value: unknown;
    try {
      value = fn(needs, success, failure, () => true, cancelled);
    } catch (error) {
      throw new Error(
        `the \`if\` of \`${id}\` cannot be evaluated (${(error as Error).message}): ${text.trim()}`,
      );
    }
    return explicit ? Boolean(value) : success() && Boolean(value);
  };
}

/** An output a job did not set reads as the empty string. */
const lenient = (outputs: Outputs): Outputs =>
  new Proxy(outputs, { get: (t, k) => (typeof k === 'string' ? (t[k] ?? '') : undefined) });

/** Every way a run can go: each job that starts takes any outcome, with each set of outputs a
 *  success may carry; one that does not start is skipped. The run's own cancellation is a flag
 *  apart from the outcomes, as `cancelled()` reads it. */
function simulate(
  jobs: Record<string, ModelJob>,
  variants: Record<string, Outputs[]> = {},
): Scenario[] {
  const order = orderOf(jobs);
  const ancestors = Object.fromEntries(order.map((id) => [id, ancestorsOf(jobs, id)]));
  const starts = Object.fromEntries(order.map((id) => [id, compile(id, jobs[id])]));
  const scenarios: Scenario[] = [];
  for (const cancelled of [false, true]) {
    const walk = (
      i: number,
      results: Record<string, Result>,
      outputs: Record<string, Outputs>,
    ): void => {
      if (i === order.length) {
        scenarios.push({ results, outputs, cancelled });
        return;
      }
      const id = order[i];
      const needs = Object.fromEntries(
        needsOf(jobs[id]).map((n) => [n, { result: results[n], outputs: lenient(outputs[n]) }]),
      );
      const go = starts[id](
        needs,
        () => ancestors[id].every((a) => results[a] === 'success'),
        () => ancestors[id].some((a) => results[a] === 'failure'),
        () => cancelled,
      );
      if (!go) return walk(i + 1, { ...results, [id]: 'skipped' }, { ...outputs, [id]: {} });
      for (const outcome of OUTCOMES) {
        for (const set of outcome === 'success' ? (variants[id] ?? [{}]) : [{}]) {
          walk(i + 1, { ...results, [id]: outcome }, { ...outputs, [id]: set });
        }
      }
    };
    walk(0, {}, {});
  }
  return scenarios;
}

const ran = (s: Scenario, id: string) => s.results[id] !== undefined && s.results[id] !== 'skipped';
const done = (s: Scenario, id: string) => s.results[id] === 'success';
const found = (s: Scenario) => (s.outputs.proof?.run ?? '') !== '';
const show = (s: Scenario) =>
  Object.entries(s.results)
    .map(([id, r]) => `${id}=${r}`)
    .join(' ') +
  ` | proof ${found(s) ? 'found one' : 'found none'}` +
  (s.outputs.deploy?.pending === undefined ? '' : ` | pending=${s.outputs.deploy.pending}`) +
  (s.cancelled ? ' | the run was cancelled' : '');
/** Distinct, and capped: a broken `if` is wrong in thousands of runs, each worth saying once. */
const report = (list: string[]) => {
  const unique = [...new Set(list)];
  return unique.length > 10
    ? [...unique.slice(0, 10), `... and ${unique.length - 10} more`]
    : unique;
};

const PROOF_OUTPUTS = { proof: [{ run: '' }, { run: URL }] };

/** A job holding the token starts only with a proof or green gates, and a green build, in a run
 *  not cancelled. */
const unsafe = (holders: readonly string[], s: Scenario) =>
  done(s, 'proof') && (found(s) || done(s, 'gates')) && done(s, 'build') && !s.cancelled
    ? []
    : holders.filter((id) => ran(s, id)).map((id) => `${id} started: ${show(s)}`);

/** The gates are called when the lookup found nothing, and not otherwise. */
const gatesRule = (s: Scenario) =>
  !s.cancelled && ran(s, 'gates') !== (done(s, 'proof') && !found(s))
    ? [`gates ${ran(s, 'gates') ? 'ran' : 'did not run'}: ${show(s)}`]
    : [];

/** The deploy starts when everything it waits for is green and the gates are proven or were run. */
const deployRule = (jobs: Record<string, ModelJob>, s: Scenario) => {
  const others = needsOf(jobs.deploy).filter((n) => !['proof', 'gates', 'build'].includes(n));
  const wanted =
    !s.cancelled &&
    done(s, 'proof') &&
    (found(s) || done(s, 'gates')) &&
    done(s, 'build') &&
    others.every((n) => done(s, n));
  return ran(s, 'deploy') === wanted
    ? []
    : [`deploy ${ran(s, 'deploy') ? 'started' : 'did not start'}: ${show(s)}`];
};

describe('the model of GitHub scheduling', () => {
  const TRAP = { a: { if: 'false' }, b: { needs: 'a', if: 'always()' }, c: { needs: 'b' } };

  it('skips every job below a skipped one, past an always() job, as the documentation says', () => {
    const scenarios = simulate(TRAP);
    expect(scenarios.every((s) => s.results.a === 'skipped' && ran(s, 'b'))).toBe(true);
    expect(scenarios.some((s) => done(s, 'b'))).toBe(true);
    expect(scenarios.filter((s) => ran(s, 'c'))).toEqual([]);
  });

  it('keeps that skip under a condition that names no status function, and lifts it under one that does', () => {
    const named = { ...TRAP, c: { needs: 'b', if: "needs.b.result == 'success'" } };
    expect(simulate(named).filter((s) => ran(s, 'c'))).toEqual([]);
    const lifted = {
      ...TRAP,
      c: { needs: 'b', if: "${{ !cancelled() && needs.b.result == 'success' }}" },
    };
    for (const s of simulate(lifted)) expect(ran(s, 'c')).toBe(done(s, 'b') && !s.cancelled);
  });

  // The plan's pipeline, in five jobs; each defect below must be found, or a green test proves nothing.
  const GOOD =
    "!cancelled() && needs.proof.result == 'success' && needs.build.result == 'success' && (needs.proof.outputs.run != '' || needs.gates.result == 'success')";
  const pipeline = (deployIf: string, gatesIf = "needs.proof.outputs.run == ''") => ({
    proof: {},
    gates: { needs: 'proof', if: gatesIf },
    build: {},
    deploy: { needs: ['proof', 'gates', 'build'], if: deployIf },
  });
  const problems = (jobs: Record<string, ModelJob>) =>
    report(
      simulate(jobs, PROOF_OUTPUTS).flatMap((s) => [
        ...unsafe(['deploy'], s),
        ...gatesRule(s),
        ...deployRule(jobs, s),
      ]),
    );

  it('finds nothing in a pipeline that is right', () => {
    expect(problems(pipeline(GOOD))).toEqual([]);
  });

  it.each([
    ['a deploy that ignores a cancelled run', GOOD.replace('!cancelled()', 'always()')],
    [
      'a deploy that takes a cancelled gate for a green one',
      "!cancelled() && needs.proof.result == 'success' && needs.build.result == 'success' && needs.gates.result != 'failure'",
    ],
    [
      'a deploy that follows a failed lookup',
      "!cancelled() && needs.build.result == 'success' && needs.gates.result != 'failure'",
    ],
    [
      'a deploy that does not wait for the build',
      GOOD.replace(" && needs.build.result == 'success'", ''),
    ],
    ['a deploy left under the implicit success()', GOOD.replace('!cancelled() && ', '')],
  ])('finds %s', (_what, deployIf) => {
    expect(problems(pipeline(deployIf)).length).toBeGreaterThan(0);
  });

  it('finds gates that run beside a proof', () => {
    expect(problems(pipeline(GOOD, 'true')).length).toBeGreaterThan(0);
  });
});

/** The jobs of a workflow as the model takes them, and those holding the token. */
function modelOf(file: string, names: readonly string[]) {
  const wf = workflow(file);
  for (const id of ['proof', 'gates', 'build', 'deploy', ...names]) jobOf(wf, file, id);
  const holders = Object.keys(wf.jobs).filter(
    (id) => permissionsOf(wf, wf.jobs[id])['id-token'] === 'write',
  );
  return { wf, jobs: wf.jobs, holders };
}

const frontendTail = (s: Scenario) => [
  ...(ran(s, 'verify') && !done(s, 'deploy') ? [`verify started: ${show(s)}`] : []),
  ...(!s.cancelled && done(s, 'deploy') && !ran(s, 'verify')
    ? [`verify did not start after the deploy: ${show(s)}`]
    : []),
];

// `migrate` waits for a pending schema; `notify` is the signal that a deployed stack's schema did
// not follow, and is raised by a migrate that failed or was cancelled, however the gates went.
const backendTail = (s: Scenario) => {
  if (s.cancelled) return [];
  const migrates = done(s, 'deploy') && s.outputs.deploy?.pending !== '0';
  const notifies = done(s, 'deploy') && ['failure', 'cancelled'].includes(s.results.migrate);
  return [
    ...(ran(s, 'migrate') === migrates
      ? []
      : [`migrate ${ran(s, 'migrate') ? 'started' : 'did not start'}: ${show(s)}`]),
    ...(ran(s, 'notify') === notifies
      ? []
      : [`notify ${ran(s, 'notify') ? 'started' : 'did not start'}: ${show(s)}`]),
  ];
};

const DEPLOYS = [
  {
    file: 'deploy-frontend.yml',
    after: ['backend', 'verify'],
    variants: PROOF_OUTPUTS,
    tail: frontendTail,
  },
  {
    file: 'deploy-backend.yml',
    after: ['migrate', 'notify'],
    variants: { ...PROOF_OUTPUTS, deploy: [{ pending: '0' }, { pending: '3' }] },
    tail: backendTail,
  },
];

describe.each(DEPLOYS)('$file', ({ file, after, variants, tail }) => {
  let cache: (ReturnType<typeof modelOf> & { scenarios: Scenario[] }) | undefined;
  const model = () => {
    if (!cache) {
      const m = modelOf(file, after);
      cache = { ...m, scenarios: simulate(m.jobs, variants) };
    }
    return cache;
  };

  it('looks for a proof with actions: read and contents: read alone, no environment, no secret', () => {
    const { wf } = model();
    const job = jobOf(wf, file, 'proof');
    expect(permissionsOf(wf, job)).toEqual({ actions: 'read', contents: 'read' });
    expect(job.environment).toBeUndefined();
    const text = JSON.stringify(job);
    expect(text.match(/\b(secrets|vars)\.[\w.]+/g) ?? []).toEqual([]);
    expect(text.match(/\$\{\{\s*github\.token\s*\}\}/g)).toHaveLength(1);
  });

  it('runs the lookup script and nothing else, and hands its answer on as the output `run`', () => {
    const { wf } = model();
    const job = jobOf(wf, file, 'proof');
    const steps = job.steps ?? [];
    expect(steps.map((s) => s.uses?.split('@')[0] ?? s.run)).toEqual([
      'actions/checkout',
      'actions/setup-node',
      'node scripts/gates-proof.ts',
    ]);
    const lookup = steps[2];
    expect(lookup.env).toMatchObject({
      GH_TOKEN: '${{ github.token }}',
      GH_REPO: '${{ github.repository }}',
    });
    expect(lookup.id).toEqual(expect.any(String));
    expect(job.outputs).toEqual({ run: `\${{ steps.${lookup.id}.outputs.run }}` });
  });

  it('calls gates.yml with contents: read alone, and passes it no secret', () => {
    const job = jobOf(model().wf, file, 'gates');
    expect(job.uses).toBe('./.github/workflows/gates.yml');
    expect(job.permissions).toEqual({ contents: 'read' });
    expect([job.secrets, job.environment, job.steps]).toEqual([undefined, undefined, undefined]);
  });

  it('starts no job that assumes a role without a proof or green gates, a green build, or in a cancelled run', () => {
    const { scenarios, holders } = model();
    expect(holders.length).toBeGreaterThan(0);
    expect(report(scenarios.flatMap((s) => unsafe(holders, s)))).toEqual([]);
  });

  it('runs the gates when the lookup found nothing, and only then', () => {
    expect(report(model().scenarios.flatMap(gatesRule))).toEqual([]);
  });

  it('still deploys, and runs what follows, when a proof or green gates allow it', () => {
    const { scenarios, jobs } = model();
    expect(report(scenarios.flatMap((s) => [...deployRule(jobs, s), ...tail(s)]))).toEqual([]);
  });
});

// EVERY JOB THAT RUNS DEPENDENCY CODE holds `contents: read` alone: the install, the suite, the lint
// plugins and the build all run code from the dependency tree, which can read what the job holds.
describe('the jobs that run dependency code', () => {
  const installers = () =>
    workflowFiles().flatMap((file) => {
      const wf = workflow(file);
      return Object.entries(wf.jobs)
        .filter(([, job]) => installs(job))
        .map(([id, job]) => ({ key: `${file} ${id}`, wf, job }));
    });
  const KEYS = [
    'deploy-backend.yml build',
    'deploy-frontend.yml build',
    'gates.yml checks',
    'gates.yml test',
  ];

  it('are these four, and no job outside the list installs a dependency', () => {
    expect(
      installers()
        .map((i) => i.key)
        .sort(),
    ).toEqual(KEYS);
  });

  it('hold contents: read alone, with no environment and no secret', () => {
    const SAFE = { permissions: { contents: 'read' }, environment: null, secrets: false };
    const facts = installers().map(({ key, wf, job }) => [
      key,
      {
        permissions: permissionsOf(wf, job),
        environment: job.environment ?? null,
        secrets: /\bsecrets\./.test(JSON.stringify(job)),
      },
    ]);
    expect(Object.fromEntries(facts)).toEqual(Object.fromEntries(facts.map(([k]) => [k, SAFE])));
  });
});

// The jobs holding the grant are the ones that run no dependency code: a new one is named here.
describe('the OIDC token', () => {
  it('cannot be held unseen under `write-all`', () => {
    const job = { permissions: 'write-all' } as unknown as Job;
    expect(() => permissionsOf({ on: {}, jobs: {} }, job)).toThrow(/write-all/);
  });

  it('is held by the jobs expected and by no other', () => {
    const holders = workflowFiles().flatMap((file) => {
      const wf = workflow(file);
      return Object.keys(wf.jobs)
        .filter((id) => permissionsOf(wf, wf.jobs[id])['id-token'] === 'write')
        .map((id) => `${file} ${id}`);
    });
    expect(holders).toEqual([
      'deploy-backend.yml deploy',
      'deploy-backend.yml migrate',
      'deploy-frontend.yml deploy',
      'migrate.yml migrate',
    ]);
  });
});

// THE JOBS THAT INSTALL NOTHING run node on a script of this repository, so that script must pull in
// nothing the install would have fetched: `node:` modules alone, by a static import, an `import()`
// or a `require`.
const modulesOf = (source: ts.SourceFile): string[] => {
  const modules: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      modules.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require'))
    ) {
      const [arg] = node.arguments;
      modules.push(arg && ts.isStringLiteral(arg) ? arg.text : '<computed>');
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return modules;
};

describe('the scripts run by a job that installs nothing', () => {
  const SCRIPT = /\bnode\s+(scripts\/[\w./-]+\.ts)\b/g;
  const scripts = () =>
    [
      ...new Set(
        workflowFiles().flatMap((file) =>
          Object.values(workflow(file).jobs)
            .filter((job) => !installs(job))
            .flatMap((job) =>
              (job.steps ?? []).flatMap((s) =>
                [...(s.run ?? '').matchAll(SCRIPT)].map((m) => m[1]),
              ),
            ),
        ),
      ),
    ].sort();

  it('reads every import form, and tells a package from node:', () => {
    const text = [
      "import a from 'node:fs';",
      "import { b } from 'yaml';",
      "export { c } from './c.ts';",
      "const d = await import('typescript');",
      "const e = require('zod');",
      'const f = await import(name);',
    ].join('\n');
    expect(modulesOf(ts.createSourceFile('x.ts', text, ts.ScriptTarget.Latest))).toEqual([
      'node:fs',
      'yaml',
      './c.ts',
      'typescript',
      'zod',
      '<computed>',
    ]);
  });

  it('include the lookup, the wait, the header check and the advisory audit', () => {
    const want = [
      'scripts/advisories.ts',
      'scripts/await-backend.ts',
      'scripts/check-headers.ts',
      'scripts/gates-proof.ts',
    ];
    expect(want.filter((s) => !scripts().includes(s))).toEqual([]);
  });

  it('import node: modules alone', () => {
    const outside = scripts().flatMap((rel) =>
      modulesOf(
        ts.createSourceFile(rel, readFileSync(join(REPO, rel), 'utf8'), ts.ScriptTarget.Latest),
      )
        .filter((m) => !m.startsWith('node:'))
        .map((m) => `${rel} imports ${m}`),
    );
    expect(outside).toEqual([]);
  });
});
