/**
 * 測定が直接読む editor / workers のソースの、環境依存の型 (#1013)。実行には関わらない。
 *
 * editor は Vite の `import.meta.env` を、workers は `@cloudflare/workers-types` の `KVNamespace` をグローバルの型として
 * 読む。e2e の tsconfig はどちらの型も入れないので、使われる形だけをここに置く。
 */

interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly VITE_API_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

interface KVNamespace {
  get<T = unknown>(key: string, type: 'json'): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

/** 要求頻度の上限の binding (#1328)。測定では渡さない (binding が無ければ数えない) */
interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}
