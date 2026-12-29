import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// Looks for the green gates run that proves the commit a deploy is about to ship, so the deploy can
// skip its own (*Review, gates, tests*). Run by both deploys' `proof` job, which installs nothing, so
// it imports `node:` alone. EVERY DOUBT IS A MISS: the gates then run, which costs minutes, not trust.

const HERE = fileURLToPath(import.meta.url);

export const GATES_PATH = '.github/workflows/gates.yml';

/** One row of `GET /repos/{owner}/{repo}/actions/workflows/{file}/runs`, as far as it is read. */
export interface GatesRun {
  id: number;
  path: string;
  event: string;
  status: string;
  conclusion: string | null;
  created_at: string;
  html_url: string;
  head_commit: { tree_id: string } | null;
  head_repository: { full_name: string } | null;
}

export type Run = (
  cmd: string,
  args: string[],
) => { status: number | null; stdout: string; stderr: string };

/**
 * `path`, `event` and the repository because a fork's pull request runs stand in the same list. The day
 * because tests read the clock, and off `created_at`: a re-run moves `run_started_at` and can keep
 * jobs that passed on an earlier day.
 */
export function proofOf(
  runs: readonly GatesRun[],
  want: { tree: string; repo: string; day: string },
): GatesRun | undefined {
  return runs.find(
    (r) =>
      r.path === GATES_PATH &&
      r.event === 'push' &&
      r.head_repository?.full_name === want.repo &&
      r.status === 'completed' &&
      r.conclusion === 'success' &&
      r.head_commit?.tree_id === want.tree &&
      r.created_at.slice(0, 10) === want.day,
  );
}

const call = (run: Run, cmd: string, args: string[]) => {
  const r = run(cmd, args);
  if (r.status !== 0) throw new Error(`${cmd} ${args[0]} failed: ${r.stderr.trim()}`);
  return r.stdout;
};

export function main(
  run: Run,
  env: Record<string, string | undefined>,
  now: Date,
  write: {
    output: (line: string) => void;
    summary: (text: string) => void;
    log: (line: string) => void;
  },
): void {
  try {
    const repo = env.GH_REPO ?? '';
    const day = now.toISOString().slice(0, 10);
    const tree = call(run, 'git', ['rev-parse', `${env.GITHUB_SHA}^{tree}`]).trim();
    if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error(`git named no tree: ${tree}`);
    // The newest hundred, unfiltered: a day holds fewer, and an older run is no proof.
    const url = `repos/${repo}/actions/workflows/gates.yml/runs?per_page=100`;
    const answer = JSON.parse(call(run, 'gh', ['api', url])) as { workflow_runs: GatesRun[] };
    const proof = proofOf(answer.workflow_runs, { tree, repo, day });
    if (!proof) {
      write.log(`no green gates run of tree ${tree} begun on ${day} (UTC): the gates run here`);
      return;
    }
    write.output(`run=${proof.html_url}`);
    write.summary(
      `Gates skipped: [run ${proof.id}](${proof.html_url}) passed on tree \`${tree}\`.`,
    );
    write.log(`gates run ${proof.id} passed on tree ${tree}: ${proof.html_url}`);
  } catch (error) {
    write.log(`::warning::the gates run here, the lookup failed: ${(error as Error).message}`);
  }
}

/** A command past `timeout` ms is killed and throws, so a call that hangs is a miss like any other. */
export const runner =
  (timeout: number): Run =>
  (cmd, args) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout });
    if (r.error) throw r.error;
    return { status: r.status, stdout: r.stdout, stderr: r.stderr };
  };

const script = process.argv[1];
if (script && existsSync(script) && realpathSync(script) === realpathSync(HERE)) {
  const append = (file: string | undefined) => (text: string) => {
    if (file) appendFileSync(file, `${text}\n`);
  };
  main(runner(60_000), process.env, new Date(), {
    output: append(process.env.GITHUB_OUTPUT),
    summary: append(process.env.GITHUB_STEP_SUMMARY),
    log: (line) => process.stdout.write(`${line}\n`),
  });
}
