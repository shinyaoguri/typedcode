// scripts/app-origins.mjs の型のうち、アプリの src が読む分 (src は allowJs を持たないので、ここから型を読む)。
// 実装の JSDoc と同じ形に保つ

export type AppName = 'verify' | 'editor' | 'author';

export interface AppOriginSpec {
  envVar: string;
  portVar: string;
  defaultPort: number;
  production: string;
  beta: string;
  pagesHost: string;
}

export const APP_ORIGINS: Readonly<Record<AppName, AppOriginSpec>>;

export function revisionOrigin(app: AppName, commit: string): string;
