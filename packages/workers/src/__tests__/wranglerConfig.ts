/**
 * 配信する環境の wrangler の設定 (`wrangler.<環境>.toml`) から、テストが使う `[vars]` を読む (#845)。値をテストへ書き写すと、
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
