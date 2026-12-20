/**
 * テストが使う、環境依存の型。実行には関わらない。workers の tsconfig は Vite の型を入れないので、使う形だけをここに置く。
 *
 * - `import.meta.env`: テストが直接読む editor のソース (`SignedCheckpointService`) がグローバルの型として読む
 *   (#1010。`packages/e2e/load/ambient.d.ts` と同じ)
 * - `*.toml?raw`: wrangler の設定の値をテストで読む (#845。`wranglerConfig.ts`)
 */

declare module '*.toml?raw' {
  const text: string;
  export default text;
}

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
