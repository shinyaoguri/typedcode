/**
 * 配信する環境の wrangler の設定 (`wrangler.<環境>.toml`) から、テストが使う `[vars]` と binding を読む (#845)。値をテストへ書き写すと、
 * 設定だけが変わったときに気付けない。
 */

import betaToml from '../../wrangler.beta.toml?raw';
import productionToml from '../../wrangler.production.toml?raw';
import stagingToml from '../../wrangler.staging.toml?raw';

const CONFIGS = { production: productionToml, staging: stagingToml, beta: betaToml };

export type DeployedEnvironment = keyof typeof CONFIGS;

/** `[vars]` の文字列の値。書式が変わって読めなくなったら落とす (undefined のまま緑にしない) */
export function wranglerVar(environment: DeployedEnvironment, name: 'ENVIRONMENT' | 'ALLOWED_ORIGINS'): string {
  const value = new RegExp(`^${name} = "([^"]+)"$`, 'm').exec(CONFIGS[environment])?.[1];
  if (value === undefined) throw new Error(`wrangler.${environment}.toml に ${name} の行が無い`);
  return value;
}

/** `[observability.logs]` の節の値 (書かれたままの文字列)。節が無ければ空 (#1412) */
export function wranglerLogSettings(environment: DeployedEnvironment): Record<string, string> {
  const section = /^\[observability\.logs\]\n((?:[a-z_]+ = .+\n)*)/m.exec(CONFIGS[environment])?.[1] ?? '';
  return Object.fromEntries([...section.matchAll(/^([a-z_]+) = (.+)$/gm)].map(([, key, value]) => [key, value]));
}

/** `CHECKPOINT_SIGN_RATE_LIMITER` の `[[ratelimits]]` (#1328)。無いか、書式が変わって読めなくなったら落とす */
export function signRateLimit(environment: DeployedEnvironment): {
  namespaceId: string;
  limit: number;
  period: number;
} {
  const entry =
    /^\[\[ratelimits\]\]\nname = "CHECKPOINT_SIGN_RATE_LIMITER"\nnamespace_id = "(\d+)"\nsimple = \{ limit = (\d+), period = (\d+) \}$/m.exec(
      CONFIGS[environment]
    );
  if (!entry) throw new Error(`wrangler.${environment}.toml に CHECKPOINT_SIGN_RATE_LIMITER の [[ratelimits]] が無い`);
  return { namespaceId: entry[1]!, limit: Number(entry[2]), period: Number(entry[3]) };
}
