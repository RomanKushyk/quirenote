import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';

import { REPO } from '../src/repo-root.ts';

// Every gate at once, each to its own log and exit code; a green run is reused only when every
// input it read is unchanged, the way Bazel and Nx reuse a result (*Review, gates, tests*).

export type Gate = { name: string; command: string };
/** From a committed, clean tree any edit shows in `status` (*Review, gates, tests*); `ignored`
 *  hashes the ignored files a test may still read, such as `.env*`. */
export type Snapshot = { tree: string; status: string; ignored: string };
/** `home` stands for `~/.quirenote`, the owner's data a local suite reads when it is there. */
export type Facts = {
  node: string;
  lock: string;
  env: { CI: string; VITEST_MAX_WORKERS: string; NODE_OPTIONS: string; TZ: string };
  home: string;
  day: string;
};
type Result = { name: string; exit: number; seconds: number };

export const GATES: readonly Gate[] = [
  { name: 'lint', command: 'pnpm lint' },
  { name: 'typecheck', command: 'pnpm typecheck' },
  { name: 'format:check', command: 'pnpm format:check' },
  { name: 'test', command: 'pnpm test' },
  {
    name: 'infra',
    command:
      'pnpm exec tsc --noEmit -p infra --incremental --tsBuildInfoFile node_modules/.cache/tsc/infra.tsbuildinfo',
  },
];

/** The inputs a run read, or null when the tree is dirty: a census test walks untracked files. */
export function reuseKey(snap: Snapshot, facts: Facts): string | null {
  if (snap.status !== '') return null;
  return JSON.stringify({ tree: snap.tree, ignored: snap.ignored, ...facts });
}

export function reusable(record: unknown, key: string | null): boolean {
  if (key === null || typeof record !== 'object' || record === null) return false;
  const r = record as { key?: unknown; green?: unknown };
  return r.green === true && r.key === key;
}

/** A tree that moved under the run was not the tree it tested, whatever the gates said. */
export function verdict(
  results: readonly { name: string; exit: number }[],
  before: Snapshot,
  after: Snapshot | null,
): { green: boolean; red: string[]; moved: boolean } {
  const red = results.filter((r) => r.exit !== 0).map((r) => r.name);
  const moved =
    after === null ||
    before.tree !== after.tree ||
    before.status !== after.status ||
    before.ignored !== after.ignored;
  return { green: red.length === 0 && !moved, red, moved };
}

export function table(results: readonly Result[], reused: boolean): string[] {
  return results.map(
    (r) =>
      `${r.exit === 0 ? 'ok  ' : 'RED '} ${r.name.padEnd(13)} exit ${r.exit}  ${reused ? 'reused' : `${r.seconds}s`}`,
  );
}

const CACHE = join(REPO, 'node_modules/.cache/gates');
const RECORD = join(CACHE, 'last-green.json');
const sha1 = (s: string | Buffer) => createHash('sha1').update(s).digest('hex');

// Only the repository named: a `GIT_DIR` or `GIT_INDEX_FILE` a hook exported would describe
// another tree than the one the gates test (as in `derivation-id.ts`). Read at each call.
const git = (repo: string, args: string[], input?: string) =>
  execFileSync('git', args, {
    cwd: repo,
    encoding: 'utf8',
    input,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/.test(k))),
  });

/** `--stdin-paths` has no command-line cap and, without `-w`, writes nothing; a file gone since
 *  it was listed is skipped rather than failing the hash. */
export function hashIgnored(repo: string, paths: string[]): string {
  const present = paths.filter((p) => existsSync(join(repo, p)));
  if (!present.length) return '';
  const hashes = git(repo, ['hash-object', '--stdin-paths'], present.join('\n'));
  return sha1(present.join('\0') + hashes);
}

// Whole ignored directories (`node_modules/`, `dist/`) are left to the lockfile and the suite's
// excludes; a `.claude/` at any depth holds session state, as eslint and vitest treat it.
const SESSION = /(^|\/)\.claude\//;

export function snapshot(repo = REPO): Snapshot {
  // NUL-separated, so a Cyrillic name is not quoted into a path no file has.
  const ignored = git(repo, [
    'ls-files',
    '-z',
    '--others',
    '--ignored',
    '--exclude-standard',
    '--directory',
  ])
    .split('\0')
    .filter((p) => p !== '' && !p.endsWith('/') && !SESSION.test(p));
  return {
    tree: git(repo, ['rev-parse', 'HEAD^{tree}']).trim(),
    status: git(repo, ['status', '--porcelain', '--untracked-files=all']).trimEnd(),
    ignored: hashIgnored(repo, ignored),
  };
}

/** Names, sizes and times of the owner's workbooks, never their bytes; Excel's `~$` lock beside
 *  an open one is not an input, and a file gone between the listing and its stat is skipped. */
function homeData(): string {
  const dir = join(homedir(), '.quirenote');
  if (!statSync(dir, { throwIfNoEntry: false })?.isDirectory()) return 'none';
  const rows = readdirSync(dir)
    .filter((name) => name.endsWith('.xlsx') && !name.startsWith('~$'))
    .sort()
    .flatMap((name) => {
      const s = statSync(join(dir, name), { throwIfNoEntry: false });
      return s ? [`${name}\t${s.size}\t${s.mtimeMs}`] : [];
    });
  return sha1(rows.join('\n'));
}

export function facts(): Facts {
  const lockFile = join(REPO, 'node_modules/.pnpm/lock.yaml');
  const lock = existsSync(lockFile) ? sha1(readFileSync(lockFile)) : 'none';
  const env = (k: string) => process.env[k] ?? '';
  return {
    node: process.version,
    lock,
    env: {
      CI: env('CI'),
      VITEST_MAX_WORKERS: env('VITEST_MAX_WORKERS'),
      NODE_OPTIONS: env('NODE_OPTIONS'),
      TZ: env('TZ'),
    },
    home: homeData(),
    day: new Date().toLocaleDateString('sv'),
  };
}

function readRecord(): unknown {
  try {
    return JSON.parse(readFileSync(RECORD, 'utf8'));
  } catch {
    return undefined;
  }
}

type Ran = Result & { log: string; output: string };

// The output is kept as well as logged, so a red gate's tail prints without reading a file back;
// a decoder per stream, so a character split across chunks is not cut by the other stream's.
export function run(gate: Gate): Promise<Ran> {
  mkdirSync(CACHE, { recursive: true });
  const log = join(CACHE, `${gate.name.replace(':', '-')}.log`);
  const file = createWriteStream(log);
  const parts: string[] = [];
  const start = Date.now();
  return new Promise((done) => {
    const child = spawn(gate.command, {
      cwd: REPO,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const decoders = [child.stdout, child.stderr].map((stream) => {
      const decoder = new StringDecoder('utf8');
      stream.on('data', (c: Buffer) => {
        parts.push(decoder.write(c));
        file.write(c);
      });
      return decoder;
    });
    let settled = false;
    const finish = (exit: number) => {
      if (settled) return;
      settled = true;
      for (const d of decoders) parts.push(d.end());
      file.end();
      const seconds = Math.round((Date.now() - start) / 1000);
      done({ name: gate.name, exit, seconds, log, output: parts.join('') });
    };
    child.on('error', () => finish(127));
    child.on('close', (code) => finish(code ?? 1));
  });
}

async function main(): Promise<number> {
  const before = snapshot();
  const key = reuseKey(before, facts());
  const record = readRecord();
  if (reusable(record, key)) {
    const r = record as { at?: string; results?: Result[] };
    for (const line of table(r.results ?? [], true)) console.log(line);
    console.log(
      `\ngates: green, reused from ${r.at ?? '?'} (tree ${before.tree.slice(0, 10)}, nothing changed since)`,
    );
    return 0;
  }

  const results = await Promise.all(GATES.map(run));
  let after: Snapshot | null = null;
  try {
    after = snapshot();
  } catch (e) {
    console.log(`\ngates: the tree could not be read after the run: ${String(e)}`);
  }
  const v = verdict(results, before, after);

  for (const line of table(results, false)) console.log(line);
  for (const r of results.filter((x) => x.exit !== 0)) {
    const tail = r.output.trimEnd().split(/\r?\n/);
    console.log(
      `\n--- ${r.name}: last 40 of ${tail.length} lines (${r.log})\n${tail.slice(-40).join('\n')}`,
    );
  }
  if (v.moved)
    console.log('\ngates: RED, the tree moved during the run; it is not the tree that was tested');
  if (key === null)
    console.log(
      '\ngates: the tree is dirty, so this run is not recorded for reuse, and a second edit to a' +
        ' file already changed would go unseen: commit, then run it again',
    );
  if (v.green && key !== null) {
    const kept = results.map(({ name, exit, seconds }) => ({ name, exit, seconds }));
    writeFileSync(
      RECORD,
      JSON.stringify({ key, green: true, at: new Date().toISOString(), results: kept }),
    );
  }
  console.log(`\ngates: ${v.green ? 'green' : 'RED'}`);
  return v.green ? 0 : 1;
}

const entry = process.argv[1];
if (
  entry &&
  existsSync(entry) &&
  realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url))
) {
  process.exitCode = await main();
}
