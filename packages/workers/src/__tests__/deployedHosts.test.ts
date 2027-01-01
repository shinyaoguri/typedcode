/**
 * 配信する設定 (`wrangler.<環境>.toml`) が、Worker をどのホストで受けるか (#1329)。
 */

import { describe, expect, it } from 'vitest';
import { deployedHosts } from './wranglerConfig.js';

describe('hosts of the deployed Workers', () => {
  it('serves beta on its custom domain as well as on workers.dev', () => {
    expect(deployedHosts('beta')).toEqual({ workersDev: 'true', customDomains: ['api-beta.typedcode.dev'] });
  });

  // `routes` があると wrangler は `workers_dev` を false とみなし、旧 URL を埋め込んだ editor の署名が止まる
  it.each(['staging', 'beta', 'production'] as const)(
    'keeps workers.dev explicitly when %s has a custom domain',
    (env) => {
      const { workersDev, customDomains } = deployedHosts(env);
      if (customDomains.length > 0) expect(workersDev).toBe('true');
      else expect(workersDev).not.toBe('false');
    }
  );
});
