import { describe, expect, it } from 'vitest';
import { wranglerLogSettings } from './wranglerConfig.js';

describe('Workers Logs settings of the deployed environments', () => {
  // 記録の率を下げると、応答からは分からない KV の保存失敗の行も同じ率で消える (docs/runbook.md の 3)
  it.each(['staging', 'beta', 'production'] as const)(
    'keeps every console line but no per-request log on %s',
    (environment) => {
      expect(wranglerLogSettings(environment)).toEqual({
        enabled: 'true',
        head_sampling_rate: '1',
        invocation_logs: 'false',
      });
    }
  );
});
