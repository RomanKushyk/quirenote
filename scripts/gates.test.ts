import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { REPO } from '../src/repo-root';
import {
  facts,
  GATES,
  hashIgnored,
  reusable,
  reuseKey,
  run,
  snapshot,
  table,
  verdict,
  type Facts,
  type Snapshot,
} from './gates.ts';

const CLEAN: Snapshot = { tree: 'a'.repeat(40), status: '', ignored: '' };
const FACTS: Facts = {
  node: 'v26.4.0',
  lock: 'f'.repeat(40),
  env: { CI: '', VITEST_MAX_WORKERS: '', NODE_OPTIONS: '', TZ: '' },
  home: 'none',
  day: '2026-12-16',
};
const scripts = (
  JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8')) as {
    scripts: Record<string, string>;
  }
).scripts;

describe('pnpm gates', () => {
  it('runs the four gates and the infra typecheck', () => {
    expect(GATES.map((g) => g.name)).toEqual([
      'lint',
      'typecheck',
      'format:check',
      'test',
      'infra',
    ]);
  });

  it('caches the typechecks, never lint or prettier', () => {
    // Neither cache key holds every plugin's version, and prettier's misses the stylesheet the
    // tailwind plugin sorts by: after a bump, a pass would be served from the old one's results.
    expect(scripts.lint).not.toMatch(/--cache/);
    expect(scripts.typecheck).toMatch(/--incremental\b.*--tsBuildInfoFile node_modules\/\.cache\//);
    expect(scripts['format:check']).not.toMatch(/--cache/);
    expect(scripts.gates).toBe('tsx scripts/gates.ts');
  });

  describe('reuse key', () => {
    it('is null for a dirty tree, untracked files included', () => {
      expect(reuseKey({ ...CLEAN, status: '?? scratch.txt' }, FACTS)).toBeNull();
      expect(reuseKey({ ...CLEAN, status: ' M src/main.tsx' }, FACTS)).toBeNull();
    });

    it.each<[string, Partial<Facts> | Partial<Snapshot>]>([
      ['the tree', { tree: 'b'.repeat(40) }],
      ['an ignored file', { ignored: 'c'.repeat(40) }],
      ['the node version', { node: 'v26.5.0' }],
      ['the installed packages', { lock: 'e'.repeat(40) }],
      ['CI', { env: { ...FACTS.env, CI: 'true' } }],
      ['VITEST_MAX_WORKERS', { env: { ...FACTS.env, VITEST_MAX_WORKERS: '8' } }],
      ['NODE_OPTIONS', { env: { ...FACTS.env, NODE_OPTIONS: '--max-old-space-size=8192' } }],
      ['TZ', { env: { ...FACTS.env, TZ: 'UTC' } }],
      ["the owner's data folder", { home: 'd'.repeat(40) }],
      ['the day', { day: '2026-12-17' }],
    ])('moves with %s', (_, change) => {
      const base = reuseKey(CLEAN, FACTS);
      const moved =
        'tree' in change || 'ignored' in change
          ? reuseKey({ ...CLEAN, ...change }, FACTS)
          : reuseKey(CLEAN, { ...FACTS, ...(change as Partial<Facts>) });
      expect(base).not.toBeNull();
      expect(moved).not.toBe(base);
    });
  });

  describe('a recorded run', () => {
    const key = reuseKey(CLEAN, FACTS);

    it('is reused when green under the same key', () => {
      expect(reusable({ key, green: true, at: '12:00' }, key)).toBe(true);
    });

    it.each<[string, unknown, string | null]>([
      ['another key', { key: 'other', green: true }, key],
      ['a red run', { key, green: false }, key],
      ['a dirty tree now', { key, green: true }, null],
      ['no record', undefined, key],
      ['a malformed record', 'garbage', key],
    ])('is not reused for %s', (_, record, now) => {
      expect(reusable(record, now)).toBe(false);
    });
  });

  describe('verdict', () => {
    const all = (exit: number) => GATES.map((g) => ({ name: g.name, exit }));

    it('is green when every gate passed and the tree stood still', () => {
      expect(verdict(all(0), CLEAN, CLEAN)).toEqual({ green: true, red: [], moved: false });
    });

    it('names every red gate', () => {
      const results = all(0).map((r) =>
        r.name === 'test' || r.name === 'infra' ? { ...r, exit: 1 } : r,
      );
      expect(verdict(results, CLEAN, CLEAN)).toEqual({
        green: false,
        red: ['test', 'infra'],
        moved: false,
      });
    });

    it.each<[string, Snapshot]>([
      ['the commit', { ...CLEAN, tree: 'b'.repeat(40) }],
      ['the working tree', { ...CLEAN, status: ' M src/main.tsx' }],
      ['an ignored input', { ...CLEAN, ignored: 'c'.repeat(40) }],
    ])('is red when %s moved during the run', (_, after) => {
      expect(verdict(all(0), CLEAN, after)).toEqual({ green: false, red: [], moved: true });
    });

    it('is red, not a crash, when the tree could not be read after the run', () => {
      expect(verdict(all(0), CLEAN, null)).toEqual({ green: false, red: [], moved: true });
    });
  });

  it('prints a reused run gate by gate, as a fresh one', () => {
    const lines = table(
      GATES.map((g) => ({ name: g.name, exit: 0, seconds: 1 })),
      true,
    );
    expect(lines).toHaveLength(GATES.length);
    for (const [i, g] of GATES.entries()) {
      expect(lines[i]).toMatch(/^ok /);
      expect(lines[i]).toContain(`${g.name} `);
      expect(lines[i]).toMatch(/exit 0 .*reused/);
    }
  });

  describe('snapshot of a repository', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gates-'));
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'core.autocrlf=false', ...args], {
        cwd: dir,
        env: {
          ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))),
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@t',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@t',
        },
      });
    git('init', '-q');
    writeFileSync(join(dir, '.gitignore'), '*.local\nbuild/\n');
    writeFileSync(join(dir, 'a.txt'), 'a');
    mkdirSync(join(dir, 'sub'));
    writeFileSync(join(dir, 'sub', 't.txt'), 't');
    git('add', '.');
    git('commit', '-q', '-m', 'init');
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    it('is clean after a commit, and dirty with an untracked directory, without throwing', () => {
      expect(snapshot(dir).status).toBe('');
      mkdirSync(join(dir, 'nested'));
      writeFileSync(join(dir, 'nested', 'x.txt'), 'x');
      expect(snapshot(dir).status).not.toBe('');
      rmSync(join(dir, 'nested'), { recursive: true });
    });

    it('moves its ignored hash when an ignored file changes, a Cyrillic name included', () => {
      mkdirSync(join(dir, 'build'), { recursive: true });
      writeFileSync(join(dir, 'build', 'out.js'), '1');
      const empty = snapshot(dir).ignored;
      writeFileSync(join(dir, 'трекер.local'), '1');
      const one = snapshot(dir).ignored;
      writeFileSync(join(dir, 'трекер.local'), '2');
      const two = snapshot(dir).ignored;
      expect(new Set([empty, one, two]).size).toBe(3);
      writeFileSync(join(dir, 'build', 'out.js'), '2');
      expect(snapshot(dir).ignored).toBe(two);
    });

    it("leaves a session's .claude state out of the ignored hash, nested or at the root", () => {
      const before = snapshot(dir).ignored;
      for (const d of ['.claude', join('sub', '.claude')]) {
        mkdirSync(join(dir, d), { recursive: true });
        writeFileSync(join(dir, d, 'settings.local'), String(Math.random()));
      }
      expect(snapshot(dir).ignored).toBe(before);
    });

    it('hashes the ignored files that still exist, skipping one gone since it was listed', () => {
      writeFileSync(join(dir, 'kept.local'), 'k');
      expect(hashIgnored(dir, ['kept.local', 'gone.local'])).toBe(hashIgnored(dir, ['kept.local']));
    });

    it('reads its own repository in a process started with GIT_ variables set', () => {
      // A fresh process, so a copy of the environment taken when the module loads holds them too.
      const module = pathToFileURL(join(REPO, 'scripts/gates.ts')).href;
      const tree = execFileSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `import { snapshot } from ${JSON.stringify(module)}; process.stdout.write(snapshot(${JSON.stringify(dir)}).tree);`,
        ],
        { env: { ...process.env, GIT_DIR: 'no-such-dir', GIT_INDEX_FILE: 'no-such-index' } },
      ).toString();
      expect(tree).toMatch(/^[0-9a-f]{40}$/);
    });
  });

  describe('against this machine', () => {
    it('hashes the installed packages and reads every keyed variable', () => {
      expect(facts().lock).toMatch(/^[0-9a-f]{40}$/);
      expect(Object.keys(facts().env).sort()).toEqual(Object.keys(FACTS.env).sort());
      expect(typeof facts().home).toBe('string');
    });

    it("moves with a file replaced in the owner's data folder", () => {
      const home = mkdtempSync(join(tmpdir(), 'gates-home-'));
      const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
      process.env.HOME = process.env.USERPROFILE = home;
      try {
        expect(facts().home).toBe('none');
        mkdirSync(join(home, '.quirenote'));
        writeFileSync(join(home, '.quirenote', 'fund.xlsx'), '1');
        const one = facts().home;
        writeFileSync(join(home, '.quirenote', 'fund.xlsx'), '22');
        const two = facts().home;
        expect(new Set(['none', one, two]).size).toBe(3);
        // Excel's lock beside an open workbook, and anything not a workbook, are not inputs.
        writeFileSync(join(home, '.quirenote', '~$fund.xlsx'), 'lock');
        writeFileSync(join(home, '.quirenote', 'notes.txt'), 'n');
        expect(facts().home).toBe(two);
      } finally {
        for (const [k, v] of Object.entries(saved))
          if (v === undefined) delete process.env[k];
          else process.env[k] = v;
        rmSync(home, { recursive: true, force: true });
      }
    });

    it("keeps a gate's stdout, its stderr and its exit code", async () => {
      const ran = await run({
        name: 'probe',
        command: `node -e "process.stdout.write('out');process.stderr.write('err');process.exit(3)"`,
      });
      expect(ran.exit).toBe(3);
      expect(ran.output).toContain('out');
      expect(ran.output).toContain('err');
    });

    it('decodes a character split across chunks, with the other stream between them', async () => {
      // «з» is D0 B7 in UTF-8: its two bytes leave in two writes, stderr's line in between.
      const ran = await run({
        name: 'probe',
        command: `node -e "process.stdout.write(Buffer.from([0xd0]));setTimeout(()=>{process.stderr.write('e');setTimeout(()=>process.stdout.write(Buffer.from([0xb7])),100)},100)"`,
      });
      expect(ran.output).toContain('з');
      expect(ran.output).not.toContain('�');
    });
  });
});
