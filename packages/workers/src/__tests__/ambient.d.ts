/**
 * テストが直接読む editor のソース (`SignedCheckpointService`) の、環境依存の型 (#1010)。実行には関わらない。
 *
 * editor は Vite の `import.meta.env` をグローバルの型として読むが、workers の tsconfig は Vite の型を入れないので、
 * 使われる形だけをここに置く (`packages/e2e/load/ambient.d.ts` と同じ)。
 */

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
