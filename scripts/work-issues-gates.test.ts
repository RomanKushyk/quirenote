import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { REPO } from '../src/repo-root';

type Gate = { name: string; exit: number };

// run.js is a Workflow script, which exports `meta` alone, so its two gate helpers are taken from
// its source and evaluated here.
const SOURCE = readFileSync(join(REPO, '.claude/skills/work-issues/run.js'), 'utf8');
const HELPERS = SOURCE.slice(SOURCE.indexOf('const gateKey ='), SOURCE.indexOf('const head ='));
const { gateKey, red } = new Function(`${HELPERS}\nreturn { gateKey, red };`)() as {
  gateKey: (name: string) => string;
  red: (gates: Gate[]) => string[];
};

describe('the work-issues gate check', () => {
  it.each([
    ['pnpm lint', 'lint'],
    ['lint', 'lint'],
    ['pnpm test (re-run)', 'test'],
    ['pnpm format:check (after the fix)', 'format:check'],
  ])('keys %s as %s', (name, key) => {
    expect(gateKey(name)).toBe(key);
  });

  it('calls a failed gate red when another gate passed after it', () => {
    const gates = [
      { name: 'pnpm lint', exit: 1 },
      { name: 'pnpm typecheck', exit: 0 },
      { name: 'pnpm test', exit: 0 },
      { name: 'pnpm format:check', exit: 0 },
    ];
    expect(red(gates)).toEqual(['pnpm lint']);
  });

  it('judges a gate by its last run', () => {
    const gates = [
      { name: 'pnpm test', exit: 1 },
      { name: 'pnpm lint', exit: 0 },
      { name: 'pnpm test (re-run)', exit: 0 },
    ];
    expect(red(gates)).toEqual([]);
  });
});
