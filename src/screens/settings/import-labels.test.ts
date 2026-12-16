import { describe, expect, it } from 'vitest';

import { en, uk } from '../../i18n/messages';

import { formatReasonSentence } from './import-labels';

// A reader narrowing bumps the version as well as a model change (`core/backup/json.ts`),
// so the sentence states only what every bump shares: an older build wrote the file.
describe('the older-format refusal', () => {
  it('says the file was written by an older version of the app, with its version', () => {
    expect(formatReasonSentence('older-format', 9, en)).toBe(
      'This backup was written by an older version of the app (format 9). It can no longer be imported.',
    );
    expect(formatReasonSentence('older-format', 9, uk)).toBe(
      'Цю копію створила старіша версія застосунку (формат 9). Імпортувати її вже не можна.',
    );
  });

  it('names no cause, whatever the version', () => {
    for (const version of [1, 2]) {
      for (const [t, word] of [
        [en, 'format'],
        [uk, 'формат'],
      ] as const) {
        const sentence = formatReasonSentence('older-format', version, t);
        expect(sentence).toContain(`(${word} ${version})`);
        expect(sentence).not.toMatch(/data model|моделі даних/u);
      }
    }
  });
});

// The backup is the person's to decline, so the copy calls it by the box's own term, «резервна копія»
// / "backup", and never says it downloads on its own.
describe('the safety backup copy', () => {
  it('calls the backup by the box’s term in the failure toast, in both languages', () => {
    expect(uk.importing.toast.safetyFailed).toMatch(/резервн/u);
    expect(uk.importing.toast.safetyFailed).not.toMatch(/страхувальн/u);
    expect(en.importing.toast.safetyFailed).toMatch(/backup/);
    expect(en.importing.toast.safetyFailed).not.toMatch(/safety/i);
  });

  it('has the row’s helper name the box and say it can be cleared, in both languages', () => {
    expect(uk.importing.row.helper).not.toMatch(/автоматично/u);
    expect(uk.importing.row.helper).toMatch(/прапорець/u);
    expect(en.importing.row.helper).not.toMatch(/automatically/);
    expect(en.importing.row.helper).toMatch(/checkbox/);
  });
});
