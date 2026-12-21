/**
 * export ZIP の README を proof の仕様ごとに書き分ける (#937 / #611)。
 *
 * - typing-proof@1 だけの ZIP は PoSW の反復回数を 1,000 と書き、10,000 を書かない (legacy の値を新しい proof に当てない)
 * - legacy 1.2.0 だけの ZIP は 10,000 と書く
 * - 両方が混ざった ZIP (切り替えより前のタブを復元して続けた場合) は両方を、どの proof がどちらかと一緒に書く
 * - 仕様を渡さない呼び出しは両方を書く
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
  it('writes 1,000 PoSW iterations and the typing-proof@1 structure for an archive of typing-proof@1 proofs only', () => {
    const readme = generate({ ...base, proofSpecs: ['typing-proof@1', 'typing-proof@1'] });

    expect(readme).toContain(`| ${poswLabel} | 1,000 (typing-proof@1) |`);
    expect(readme).not.toContain('10,000');
    expect(readme).not.toContain('"iterations": 10000');
    expect(readme).toContain('"iterations": 1000,');
    expect(readme).toContain('"kind": "typing-proof"');
    expect(readme).not.toContain('"version": "1.2.0"');
    expect(readme).toContain('- `a_proof.json` (typing-proof@1)');
  });

  it('writes 10,000 PoSW iterations and the legacy structure for an archive of legacy proofs only', () => {
    const readme = generate({ ...base, proofSpecs: ['legacy', 'legacy'] });

    expect(readme).toContain(`| ${poswLabel} | 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('"iterations": 10000,');
    expect(readme).not.toContain('"kind": "typing-proof"');
    expect(readme).toContain('- `b_proof.json` (legacy 1.2.0)');
  });

  it('describes both specs and labels each proof file when one archive mixes them', () => {
    const readme = generate({ ...base, proofSpecs: ['legacy', 'typing-proof@1'] });

    expect(readme).toContain(`| ${poswLabel} | 1,000 (typing-proof@1) / 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('- `a_proof.json` (legacy 1.2.0)');
    expect(readme).toContain('- `b_proof.json` (typing-proof@1)');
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

  it('gives the PoSW iterations of the other proofs when typing-proof@2 is mixed with them (#1175)', () => {
    const readme = generate({ ...base, proofSpecs: ['typing-proof@1', 'typing-proof@2'] });

    expect(readme).toContain(`| ${poswLabel} | 1,000 (typing-proof@1) |`);
    expect(readme).toContain('"specVersion": 1,');
    expect(readme).toContain('"specVersion": 2,');
    expect(readme).toContain('- `b_proof.json` (typing-proof@2)');
  });

  it.each([
    ['lists', ['typing-proof@1', 'typing-proof@2'], true],
    ['does not list', ['legacy', 'typing-proof@1'], false],
  ] as const)(
    '%s the search, replace, failed-capture, signature-receipt and outside-SEB events for an archive of %j',
    (_label, specs, listed) => {
      const readme = generate({ ...base, proofSpecs: [...specs] });

      for (const type of [
        'searchPerformed',
        'replacePerformed',
        'screenshotFailed',
        'checkpointReceived',
        'sebAbsent',
      ]) {
        expect(readme.includes(`| \`${type}\` |`), type).toBe(listed);
      }
    }
  );

  it('describes both specs when the caller does not say which specs the archive holds', () => {
    const readme = generate(base);

    expect(readme).toContain(`| ${poswLabel} | 1,000 (typing-proof@1) / 10,000 (legacy 1.2.0) |`);
    expect(readme).toContain('- `a_proof.json`\n');
  });
});
