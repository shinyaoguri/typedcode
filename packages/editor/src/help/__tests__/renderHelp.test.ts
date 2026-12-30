// @vitest-environment happy-dom
/** 使い方のページの本文 (#1621): 節がそろっていて、上限はエディタが使う値から出る */

import {
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  MAX_OUTPUT_FILES,
} from '@typedcode/code-runtime/files';
import { describe, expect, it } from 'vitest';
import { RUN_FILE_LIMITS } from '../../ui/explorer/runFileLimits.js';
import { en } from '../content/en.js';
import { ja } from '../content/ja.js';
import { HELP_SECTIONS, helpHref } from '../helpLink.js';
import { renderHelp } from '../renderHelp.js';

const VERIFY_URL = 'https://verify.example/';
const mib = (bytes: number) => `${bytes / (1024 * 1024)} MiB`;

function render(content: typeof ja) {
  const nav = document.createElement('nav');
  const main = document.createElement('main');
  renderHelp(content({ limits: RUN_FILE_LIMITS, verifyUrl: VERIFY_URL }), nav, main);
  return { nav, main };
}

describe.each([
  ['ja', ja],
  ['en', en],
] as const)('the help page in %s', (_locale, content) => {
  it('has every section, and the contents list links to each of them', () => {
    const { nav, main } = render(content);
    const sections = [...main.querySelectorAll('section')];
    expect(sections.map(({ id }) => id)).toEqual([...HELP_SECTIONS]);
    expect([...nav.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual(
      sections.map((section) => [`#${section.id}`, section.querySelector('h2')?.textContent])
    );
    for (const section of sections) expect(section.querySelector('p')?.textContent).not.toBe('');
    expect(main.textContent).not.toMatch(/\$\{|undefined/);
  });

  it('shows the limits the editor enforces', () => {
    const rows = [...render(content).main.querySelectorAll('#files tbody tr')].map((row) =>
      [...row.querySelectorAll('td')].slice(1).map((cell) => cell.textContent)
    );
    const sizes = [mib(MAX_EXECUTION_FILE_BYTES), mib(MAX_EXECUTION_TOTAL_BYTES)];
    expect(rows.map(([count, ...rest]) => [Number.parseInt(count!, 10), ...rest])).toEqual([
      [MAX_INPUT_FILES, ...sizes],
      [MAX_OUTPUT_FILES, ...sizes],
    ]);
  });

  it('links to the verification page of the same build', () => {
    expect(render(content).main.querySelector('#submit a')?.getAttribute('href')).toBe(VERIFY_URL);
  });
});

it('a link to a section keeps the trailing slash the server needs', () => {
  expect([helpHref(), helpHref('files')]).toEqual(['/help/', '/help/#files']);
});
