/** 使い方のページの文の型。日本語と英語は `content/` にあり、節の id (`HELP_SECTIONS`) がそろっていることを型で見る */

import type { RUN_FILE_LIMITS } from '../ui/explorer/runFileLimits.js';
import type { HelpSection } from './helpLink.js';

export interface HelpContext {
  limits: typeof RUN_FILE_LIMITS;
  /** 検証ページの URL */
  verifyUrl: string;
}

export interface HelpContent {
  title: string;
  sections: Record<HelpSection, { heading: string /** Markdown */; body: string }>;
}
