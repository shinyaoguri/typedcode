/** 実行で使うファイル (#705) の上限を、文言に入れる値にしたもの。エクスプローラーの理由と、使い方のページが同じ値を出す */

import {
  MAX_EXECUTION_FILE_BYTES,
  MAX_EXECUTION_TOTAL_BYTES,
  MAX_INPUT_FILES,
  MAX_OUTPUT_DEPTH,
  MAX_OUTPUT_ENTRIES,
  MAX_OUTPUT_FILES,
} from '@typedcode/code-runtime/files';
import { formatBytes } from './fileDisplay.js';

export const RUN_FILE_LIMITS = {
  maxInputs: MAX_INPUT_FILES,
  maxOutputs: MAX_OUTPUT_FILES,
  maxFile: formatBytes(MAX_EXECUTION_FILE_BYTES),
  maxTotal: formatBytes(MAX_EXECUTION_TOTAL_BYTES),
  maxDepth: MAX_OUTPUT_DEPTH,
  maxEntries: MAX_OUTPUT_ENTRIES,
};
