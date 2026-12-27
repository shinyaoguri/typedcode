// 一時的な調査 (#1499)。merge しない
import http from 'node:http';
import { test } from '@playwright/test';
import { EditorApp } from './helpers/app.js';
import { runAndWait, terminalText } from './helpers/cExecution.js';

const P = 8123;
const O = `http://localhost:${P}`;
const csp = (s: string) => `default-src 'none'; script-src ${s} 'wasm-unsafe-eval' blob:; worker-src blob:; connect-src ${s}`;
const V: Record<string, string | null> = { self: csp("'self'"), origin: csp(O), both: csp(`'self' ${O}`), none: null };

const WORKER = `
onmessage = async (e) => { const o = {}; const b = e.data.base;
  const t = async (n, f) => { try { o[n] = 'ok ' + (await f()); } catch (x) { o[n] = x.name + ': ' + x.message; } };
  await t('importScripts own', () => { importScripts(b + 'lib.js?w'); return self.LIB; });
  await t('importScripts blob', () => { importScripts(URL.createObjectURL(new Blob(['self.LIB2=2'], { type: 'text/javascript' }))); return self.LIB2; });
  await t('fetch own', () => Promise.race([fetch(b + 'lib.js?wf').then((r) => r.status), new Promise((r) => setTimeout(() => r('HANG'), 3000))]));
  await t('buffer', () => e.data.buf && e.data.buf.byteLength);
  o.coi = self.crossOriginIsolated; postMessage(o); };`;
const DOC = (v: string) => `
const out = {}; const base = new URL('.', location.href).href;
addEventListener('securitypolicyviolation', (e) => { (out.csp ||= []).push(e.effectiveDirective + ' ' + e.blockedURI); });
const t = async (n, f) => { try { out[n] = 'ok ' + (await Promise.race([f(), new Promise((r) => setTimeout(() => r('HANG'), 3000))])); } catch (x) { out[n] = x.name + ': ' + x.message; } };
onmessage = async (ev) => {
  await t('doc fetch cors', () => fetch(base + 'lib.js?d').then((r) => r.status));
  await t('doc fetch omit', () => fetch(base + 'lib.js?o', { credentials: 'omit' }).then((r) => r.status));
  await t('doc fetch no-cors', () => fetch(base + 'lib.js?n', { mode: 'no-cors' }).then((r) => r.type));
  await t('doc fetch bare file', () => fetch(base + 'bare.js').then((r) => r.status));
  await t('doc script', () => new Promise((ok, ng) => { const s = document.createElement('script'); s.src = base + 'lib.js?s'; s.onload = () => ok(1); s.onerror = () => ng(new Error('script')); document.head.append(s); }));
  const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}], { type: 'text/javascript' })));
  out.worker = await new Promise((r) => { w.onmessage = (e) => r(e.data); w.onerror = (e) => r('error ' + e.message); setTimeout(() => r('HANG'), 9000); w.postMessage({ base, buf: ev.data }, [ev.data]); });
  parent.postMessage({ ['${v}']: out }, '*');
};
parent.postMessage({ ready: '${v}' }, '*');`;

for (const coep of [true, false]) {
  test(`調査: coep=${coep}`, async ({ page }) => {
    test.setTimeout(90_000);
    const iso: Record<string, string> = coep
      ? { 'Cross-Origin-Embedder-Policy': 'require-corp', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'cross-origin' }
      : {};
    const srv = http.createServer((q, r) => {
      const u = new URL(q.url ?? '/', O);
      const send = (type: string, body: string, h: Record<string, string>) => { r.writeHead(200, { 'Content-Type': type, ...h }); r.end(body); };
      if (q.url !== '/') console.log(`  [srv] ${q.method} ${q.url} origin=${q.headers.origin} dest=${q.headers['sec-fetch-dest']}`);
      if (u.pathname === '/')
        return send('text/html', `<script>window.R={};onmessage=(e)=>{if(e.data.ready){const b=new ArrayBuffer(8);e.source.postMessage(b,'*',[b]);}else Object.assign(R,e.data)}</script>${Object.keys(V).map((v) => `<iframe sandbox="allow-scripts" allow="cross-origin-isolated" src="/r/${v}/"></iframe>`).join('')}`, iso);
      const m = /^\/r\/(\w+)\/(.*)$/.exec(u.pathname);
      if (!m) return void r.writeHead(404).end();
      const policy = V[m[1] ?? ''];
      const h = { ...iso, ...(policy ? { 'Content-Security-Policy': policy } : {}) };
      if (m[2] === '') return send('text/html', '<!doctype html><script src="./r.js"></script>', h);
      if (m[2] === 'r.js') return send('text/javascript', DOC(m[1] ?? ''), h);
      if (m[2] === 'lib.js') return send('text/javascript', 'self.LIB=1', { ...h, 'Access-Control-Allow-Origin': '*' });
      if (m[2] === 'bare.js') return send('text/javascript', '1', { 'Access-Control-Allow-Origin': '*', 'Cross-Origin-Resource-Policy': 'cross-origin' });
      r.writeHead(404).end();
    });
    await new Promise<void>((ok) => srv.listen(P, ok));
    page.on('console', (m) => console.log(`  [console] ${m.text()}`));
    page.on('requestfailed', (q) => console.log(`  [failed] ${q.url()} ${q.failure()?.errorText}`));
    await page.goto(`${O}/`);
    await page.waitForFunction((n) => Object.keys((window as unknown as { R: object }).R).length >= n, 4, { timeout: 40_000 }).catch(() => {});
    console.log(`RESULT coep=${coep} ${JSON.stringify(await page.evaluate(() => (window as unknown as { R: object }).R), null, 1)}`);
    srv.closeAllConnections();
    srv.close();
  });
}

test('調査: 実物', async ({ page }) => {
  test.setTimeout(120_000);
  page.on('console', (m) => console.log(`  [console] ${m.text()}`));
  page.on('requestfailed', (q) => console.log(`  [failed] ${q.url()} ${q.failure()?.errorText}`));
  page.on('response', (r) => r.url().includes('/runner/') && console.log(`  [res] ${r.status()} ${r.url()} ${JSON.stringify(r.headers())}`));
  const app = new EditorApp(page);
  await page.goto('/seb/casual');
  await app.waitReady();
  await app.setLanguage('python');
  console.log('RESULT real', await runAndWait(page).catch(String), await terminalText(page));
});
