import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // mode / storageKeys は純関数 (DOM 非依存) なので node 環境で十分。
    environment: 'node',
    include: ['src/**/*.test.ts'],
    globals: true,
    // PoSW の計算がカバレッジの計測で約 9 倍遅くなるのを防ぐ (#1352)
    execArgv: [`--import=${new URL('../../scripts/vitest-warm-hash.mjs', import.meta.url).href}`],
    // カバレッジは `npm run test:coverage` で計測する (ADR-0034)。thresholds は実測値を切り捨てた床で、
    // 下回ると CI (test job) が落ちる。上げたら `npm run coverage:ratchet` (ルート) で床を引き上げる。
    coverage: {
      provider: 'v8',
      reporter: ['text-summary', 'json-summary'],
      include: ['src/**/*.ts'],
      // main.ts は DOM を組み立て、起動の各段階の中身を渡すエントリ (E2E が担う)。
      // 段階の順序と再開の判断は src/app/ にあり、カバレッジの対象
      exclude: ['src/**/__tests__/**', 'src/**/*.test.ts', 'src/**/*.d.ts', 'src/main.ts'],
      thresholds: {
        // 普段のテストで config が書き換わらないよう、ラチェット時 (COVERAGE_RATCHET=1) だけ有効にする
        autoUpdate: process.env.COVERAGE_RATCHET === '1' ? (value: number) => Math.floor(value) : false,
        // #928 / #807 で一時的に下げた床は #931 で戻した。今の値は main の CI の実測の切り捨て (#910)
        lines: 78,
        functions: 77,
        branches: 70,
        statements: 76,
      },
    },
  },
});
