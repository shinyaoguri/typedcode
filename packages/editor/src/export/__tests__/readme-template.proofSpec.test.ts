/**
 * export ZIP の README を proof の仕様ごとに書き分ける (#937 / #611)。
 *
 * - legacy 1.2.0 だけの ZIP は 10,000 と書く
 * - 両方が混ざった ZIP (切り替えより前のタブを復元して続けた場合) は両方を、どの proof がどちらかと一緒に書く
 * - 仕様を渡さない呼び出しは legacy を書く
 * - typing-proof@2 だけの ZIP は PoSW に触れない (#1175)。PoSW を持つ proof と混ざれば、その proof の分だけを書く
 */

import { describe, it, expect } from 'vitest';
import { generateReadmeJa } from '../readme-template-ja.js';
import { generateReadmeEn } from '../readme-template-en.js';
import type { ReadmeTemplateParams } from '../readme-template-ja.js';

const base: ReadmeTemplateParams = {
  timestamp: '2026-12-07T00:00:00.000Z',
  totalFiles: 2,
  totalScreenshots: 0,
  sourceFiles: ['a.c', 'b.c'],
  proofFiles: ['a_proof.json', 'b_proof.json'],
};

const generators = [
  ['ja', generateReadmeJa, 'PoSW反復回数'],
  ['en', generateReadmeEn, 'PoSW Iterations'],
] as const;

describe.each(generators)('README (%s) per proof spec', (_locale, generate, poswLabel) => {
  it('writes 10,000 PoSW iterations and the legacy structure for an archive of legacy proofs only', () => {
    const readme = generate({ ...base, proofSpecs: ['legacy', 'legacy'] });

    expect(readme).toContain(`| ${poswLabel} | 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('"iterations": 10000,');
    expect(readme).not.toContain('"kind": "typing-proof"');
    expect(readme).toContain('- `b_proof.json` (legacy 1.2.0)');
  });

  it('describes both specs and labels each proof file when one archive mixes them', () => {
    const readme = generate({ ...base, proofSpecs: ['legacy', 'typing-proof@2'] });

    expect(readme).toContain(`| ${poswLabel} | 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('- `a_proof.json` (legacy 1.2.0)');
    expect(readme).toContain('- `b_proof.json` (typing-proof@2)');
    expect(readme).toContain('"kind": "typing-proof"');
    expect(readme).toContain('"version": "1.2.0"');
  });

  it('never mentions PoSW for an archive of typing-proof@2 proofs only (#1175)', () => {
    const readme = generate({ ...base, proofSpecs: ['typing-proof@2', 'typing-proof@2'] });

    expect(readme).not.toMatch(/posw|iterations/i);
    expect(readme).toContain('Hash[1] = SHA-256(Event[1] + Hash[0])');
    expect(readme).toContain('"specVersion": 2,');
    expect(readme).toContain('"edit": {');
    expect(readme).toContain('- `a_proof.json` (typing-proof@2)');
  });

  it.each([
    ['lists', ['legacy', 'typing-proof@2'], true],
    ['does not list', ['legacy'], false],
  ] as const)(
    '%s the language, search, replace, failed-capture, signature-receipt and SEB events for an archive of %j',
    (_label, specs, listed) => {
      const readme = generate({ ...base, proofSpecs: [...specs] });

      for (const type of [
        'languageSet',
        'searchPerformed',
        'replacePerformed',
        'screenshotFailed',
        'checkpointReceived',
        'sebAbsent',
        'sebAttestation',
      ]) {
        expect(readme.includes(`| \`${type}\` |`), type).toBe(listed);
      }
    }
  );

  it('describes the legacy spec when the caller does not say which specs the archive holds', () => {
    const readme = generate(base);

    expect(readme).toContain(`| ${poswLabel} | 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('- `a_proof.json`\n');
  });
});
