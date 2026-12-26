/**
 * Node のテストで `cloudflare:workers` の代わりに読ませる、最小の基底クラス (`vitest.config.ts` の alias)。
 * 本物の実行環境での振る舞い (割り込み・追い出し・アラーム) は `checkpointSession.workerd.test.ts` が見る。
 */
export class DurableObject<Env = unknown> {
  constructor(
    protected readonly ctx: unknown,
    protected readonly env: Env
  ) {}
}
