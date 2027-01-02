// 一時的な設定 (#717)。main には入れない。本番ビルドの E2E を、実物の Chrome で画面を出して回す
import { defineConfig } from '@playwright/test';
import base from './playwright.build.config.js';

export default defineConfig({
  ...base,
  projects: [{ name: 'chrome', use: { ...base.projects?.[0]?.use, userAgent: undefined, channel: 'chrome', headless: false, video: 'off' } }],
});
