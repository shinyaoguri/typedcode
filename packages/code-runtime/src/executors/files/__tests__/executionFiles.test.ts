import { RESERVED_INPUT_NAMES, RESERVED_OUTPUT_DIR } from '@typedcode/shared/input-files';
import { describe, expect, it } from 'vitest';
import { INTERNAL_WORKSPACE_FILES, OUTPUT_DIR } from '../../c/workspaceLayout.js';
import { isSafeOutputName } from '../executionFiles.js';

// 入力ファイルの規則の本体は shared (`exam/inputFiles.ts`) にあり、規則そのもののテストも shared に置く (#1256)
describe('the reserved names of the input file rules (#1256)', () => {
  it('are exactly the files the C and C++ runtimes put in the working directory', () => {
    expect([...RESERVED_INPUT_NAMES].sort()).toEqual([...INTERNAL_WORKSPACE_FILES].sort());
  });

  it('keep input files out of exactly the folder the runtime collects outputs from', () => {
    expect(RESERVED_OUTPUT_DIR).toBe(OUTPUT_DIR);
  });
});

describe('isSafeOutputName (#992)', () => {
  it('refuses names that could not be shown or saved as they are, and accepts the rest', () => {
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a\nb', 'a\u001b[31m', 'a\ud800']) {
      expect(isSafeOutputName(name), JSON.stringify(name)).toBe(false);
    }
    for (const name of ['result.txt', '日本語.txt', ' e ', '.hidden', '...']) {
      expect(isSafeOutputName(name), JSON.stringify(name)).toBe(true);
    }
  });
});
