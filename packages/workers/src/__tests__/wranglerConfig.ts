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

/** 記録の保存先 (ADR-1416): `CHECKPOINT_STORE`、Durable Object の binding、`[exports.*]` の class の宣言。無いものは undefined */
export function checkpointStoreConfig(environment: DeployedEnvironment): {
  store: string | undefined;
  binding: { name: string; className: string } | undefined;
  exports: Record<string, Record<string, string>>;
} {
  const toml = CONFIGS[environment];
  const binding = /^\[\[durable_objects\.bindings\]\]\nname = "([^"]+)"\nclass_name = "([^"]+)"$/m.exec(toml);
  // 宣言があるのに読み取れない書式に変わったら落とす (「無い」と取り違えない)
  if (!binding && /durable_objects/.test(toml)) throw new Error(`wrangler.${environment}.toml の binding を読めない`);
  const classes = [...toml.matchAll(/^\[exports\.(\w+)\]\n((?:[a-z_]+ = .+\n)*)/gm)];
  return {
    store: /^CHECKPOINT_STORE = "([^"]*)"$/m.exec(toml)?.[1],
    binding: binding ? { name: binding[1]!, className: binding[2]! } : undefined,
    exports: Object.fromEntries(
      classes.map(([, name, body]) => [
        name,
        Object.fromEntries([...body!.matchAll(/^([a-z_]+) = (.+)$/gm)].map(([, key, value]) => [key, value])),
      ])
    ),
  };
}

/** Worker が受けるホスト: `workers_dev` (行が無ければ undefined) と、カスタムドメインの一覧 (#1329) */
export function deployedHosts(environment: DeployedEnvironment): {
  workersDev: string | undefined;
  customDomains: string[];
} {
  const toml = CONFIGS[environment];
  const customDomains = [...toml.matchAll(/\{ pattern = "([^"]+)", custom_domain = true \}/g)].map(([, host]) => host!);
  // 宣言があるのに読み取れない書式に変わったら落とす (「無い」と取り違えない)
  if (/^\s*(?:routes?\s*=|\[\[routes\]\])/m.test(toml) && customDomains.length === 0) {
    throw new Error(`wrangler.${environment}.toml の routes を読めない`);
  }
  return { workersDev: /^workers_dev = (\w+)$/m.exec(toml)?.[1], customDomains };
}
