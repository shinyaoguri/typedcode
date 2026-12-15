/**
 * Safe Exam Browser (SEB) の調査ページ (`/seb-probe.html`。dev サーバだけ) の DOM 配線 (#1043)。
 *
 * 判定・ハッシュ・結果の組み立ては `sebProbeCore.ts` の純関数に置き、ここは読み取りと表示だけを持つ。
 * 各節は `[data-probe-section]` の `data-probe-status` (pending / running / ok / error / skipped) で状態を出し、
 * ハッシュの照合の行は `[data-probe-hash]` の `data-probe-status` (match / mismatch / no-value) で結果を出す
 * (照合の節は、照合に使った `location.href` を `data-probe-url` に、ブラウザ機能の節は文書の COEP を `data-probe-coep` に出す)
 * (docs/state-contract.md の「SEB 調査ページ」)。固定文言は日本語だけで、i18n は通さない (dev 専用)。
 */

import {
  buildProbeReport,
  callUpdateKeys,
  type CoepMode,
  coepModeOf,
  coepModeUrl,
  compareSebHash,
  detectSebUserAgent,
  type HashComparison,
  nonceOf,
  normalizeKeyInput,
  randomNonceHex,
  readSebJsApi,
  withNonce,
} from './sebProbeCore.js';

/** `updateKeys` の callback を待つ上限 */
const UPDATE_KEYS_TIMEOUT_MS = 2000;
/** Worker の起動・IndexedDB の open を待つ上限 */
const FEATURE_TIMEOUT_MS = 2000;
/** 鍵の入力欄を、nonce を付けた読み込み直しの後も残すための sessionStorage のキー */
const KEY_INPUTS_STORAGE_KEY = 'typedcode-seb-probe-keys';

const apiBase = (import.meta.env.VITE_API_URL ?? '').replace(/\/+$/, '');
const echoUrl = apiBase === '' ? null : `${apiBase}/api/dev/seb-probe`;

type SectionName = 'environment' | 'features' | 'echo' | 'hashes' | 'nonce' | 'report';
type SectionStatus = 'pending' | 'running' | 'ok' | 'error' | 'skipped';

interface Row {
  label: string;
  value: unknown;
  /** ハッシュの照合の行だけ: `data-probe-hash` の名前と照合の結果 */
  hash?: { id: string; status: HashComparison['status'] };
}

/** 送信する結果。節ごとの生の JSON (report 自身は入れない) */
const results: Partial<Record<Exclude<SectionName, 'report'>, unknown>> = {};

/** 最後に読んだ echo の本文 (ハッシュの照合で使う) */
let lastEcho: { requestUrl?: unknown; headers?: Record<string, unknown> } | null = null;

function sebObject(): unknown {
  return (window as unknown as { SafeExamBrowser?: unknown }).SafeExamBrowser;
}

function sectionEl(name: SectionName): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-probe-section="${name}"]`);
  if (!el) throw new Error(`seb-probe: section ${name} not found`);
  return el;
}

function formatValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(なし)';
  if (typeof value === 'boolean') return value ? 'はい' : 'いいえ';
  if (typeof value === 'string') return value;
  return JSON.stringify(value);
}

function setStatus(name: SectionName, status: SectionStatus): void {
  sectionEl(name).dataset.probeStatus = status;
}

function render(name: SectionName, status: SectionStatus, rows: Row[], raw: unknown): void {
  const section = sectionEl(name);
  section.dataset.probeStatus = status;
  const tbody = section.querySelector('.probe-rows');
  if (tbody) {
    tbody.replaceChildren(
      ...rows.map((row) => {
        const tr = document.createElement('tr');
        const th = document.createElement('th');
        th.textContent = row.label;
        const td = document.createElement('td');
        td.textContent = formatValue(row.value);
        if (row.hash) {
          tr.dataset.probeHash = row.hash.id;
          tr.dataset.probeStatus = row.hash.status;
          td.classList.add('verdict');
        }
        tr.append(th, td);
        return tr;
      })
    );
  }
  const pre = section.querySelector('.probe-json');
  if (pre) pre.textContent = JSON.stringify(raw, null, 2);
  if (name !== 'report') results[name] = raw;
}

function errorText(err: unknown): string {
  return err instanceof Error ? `${err.name}: ${err.message}` : String(err);
}

/** 節の処理を走らせ、throw したら error として表示する */
async function runSection(name: SectionName, fn: () => Promise<void>): Promise<void> {
  setStatus(name, 'running');
  try {
    await fn();
  } catch (err) {
    render(name, 'error', [{ label: 'エラー', value: errorText(err) }], { error: errorText(err) });
  }
}

// --- 1. 環境 ---

async function probeEnvironment(): Promise<void> {
  const seb = sebObject();
  const updateKeys = await callUpdateKeys(seb, UPDATE_KEYS_TIMEOUT_MS);
  const api = readSebJsApi(seb);
  const ua = detectSebUserAgent(navigator.userAgent);
  const raw = {
    userAgent: navigator.userAgent,
    userAgentSeb: ua,
    updateKeys,
    safeExamBrowser: api,
    href: location.href,
  };
  render(
    'environment',
    'ok',
    [
      { label: 'navigator.userAgent', value: navigator.userAgent },
      { label: 'UA の SEB トークン', value: ua.isSeb ? `あり (SEB/${ua.version})` : 'なし' },
      { label: 'window.SafeExamBrowser', value: api.present },
      { label: 'SafeExamBrowser.version', value: api.version },
      { label: 'security.updateKeys の呼び出し', value: updateKeys },
      { label: 'security.configKey', value: api.configKey },
      { label: 'security.browserExamKey', value: api.browserExamKey },
      { label: 'security.appVersion', value: api.appVersion },
      { label: 'location.href', value: location.href },
    ],
    raw
  );
}

// --- 2. ブラウザ機能 ---

function withTimeout<T>(promise: Promise<T>, ms: number, onTimeout: T): Promise<T> {
  return Promise.race([promise, new Promise<T>((resolve) => setTimeout(() => resolve(onTimeout), ms))]);
}

/** blob の Worker を起こし、postMessage が返ってくるかを見る */
function probeWorker(): Promise<string> {
  let worker: Worker | null = null;
  let url: string | null = null;
  const attempt = new Promise<string>((resolve) => {
    try {
      url = URL.createObjectURL(new Blob(['self.postMessage("ok");'], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = (e) => resolve(e.data === 'ok' ? 'ok' : `unexpected: ${String(e.data)}`);
      worker.onerror = (e) => resolve(`error: ${e.message || 'worker error'}`);
    } catch (err) {
      resolve(`error: ${errorText(err)}`);
    }
  });
  return withTimeout(attempt, FEATURE_TIMEOUT_MS, 'timeout').finally(() => {
    (worker as Worker | null)?.terminate();
    if (url !== null) URL.revokeObjectURL(url);
  });
}

/** 使い捨ての IndexedDB を開けるかを見て、開けたら消す */
function probeIndexedDb(): Promise<string> {
  if (typeof indexedDB === 'undefined') return Promise.resolve('unavailable');
  const name = `typedcode-seb-probe-${randomNonceHex(4)}`;
  const attempt = new Promise<string>((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onsuccess = () => {
        req.result.close();
        indexedDB.deleteDatabase(name);
        resolve('ok');
      };
      req.onerror = () => resolve(`error: ${req.error?.name ?? 'unknown'}`);
      req.onblocked = () => resolve('blocked');
    } catch (err) {
      resolve(`error: ${errorText(err)}`);
    }
  });
  return withTimeout(attempt, FEATURE_TIMEOUT_MS, 'timeout');
}

const COEP_LABEL: Record<CoepMode, string> = {
  credentialless: 'credentialless (既定)',
  'require-corp': 'require-corp',
};

/** 今の COEP を節に出し、もう一方の COEP で開き直すリンク (nonce は外す) を置く */
function renderCoepLink(mode: CoepMode): void {
  sectionEl('features').dataset.probeCoep = mode;
  const slot = document.getElementById('probe-coep-link');
  if (!slot) return;
  const other: CoepMode = mode === 'require-corp' ? 'credentialless' : 'require-corp';
  const a = document.createElement('a');
  a.id = 'probe-coep-switch';
  a.href = coepModeUrl(location.href, other);
  a.textContent = `COEP を ${COEP_LABEL[other]} にして開き直す`;
  slot.replaceChildren(a);
}

async function probeFeatures(): Promise<void> {
  const coep = coepModeOf(location.search);
  renderCoepLink(coep);
  const [worker, indexedDb] = await Promise.all([probeWorker(), probeIndexedDb()]);
  const raw = {
    coep,
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    sharedArrayBuffer: typeof SharedArrayBuffer,
    webAssembly: typeof WebAssembly,
    worker,
    indexedDb,
    getDisplayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
    fullscreenEnabled: document.fullscreenEnabled === true,
    isSecureContext: globalThis.isSecureContext === true,
  };
  render(
    'features',
    'ok',
    [
      { label: 'COEP (このページ。?coep で切り替え)', value: COEP_LABEL[raw.coep] },
      { label: 'crossOriginIsolated', value: raw.crossOriginIsolated },
      { label: 'typeof SharedArrayBuffer', value: raw.sharedArrayBuffer },
      { label: 'typeof WebAssembly', value: raw.webAssembly },
      { label: 'Worker の起動 (blob)', value: raw.worker },
      { label: 'IndexedDB の open (使い捨て)', value: raw.indexedDb },
      { label: 'mediaDevices.getDisplayMedia', value: raw.getDisplayMedia },
      { label: 'document.fullscreenEnabled', value: raw.fullscreenEnabled },
      { label: 'isSecureContext', value: raw.isSecureContext },
    ],
    raw
  );
}

// --- 3. ヘッダの echo ---

/**
 * 遷移 (navigate) として echo を要求するボタンを置く。fetch (`sec-fetch-mode: cors`) と、遷移でのヘッダの付き方の違いを
 * 見るため。SEB には戻るボタンが無く、トップレベルで echo へ移ると調査ページへ戻れない (実機で詰まった) ので、
 * 見えない iframe に読ませる。workers の CSP (`frame-ancestors 'none'`) で表示は止まるが、要求は届いてログに残る
 * (`sec-fetch-mode: navigate`・`sec-fetch-dest: iframe`)
 */
function renderEchoLink(): void {
  const slot = document.getElementById('probe-echo-link');
  if (!slot) return;
  if (echoUrl === null) {
    slot.replaceChildren();
    return;
  }
  const url = echoUrl;
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = '遷移として echo を送る (ページは移らない。結果は workers のログ)';
  button.addEventListener('click', () => {
    const frame = document.createElement('iframe');
    frame.hidden = true;
    frame.src = url;
    document.body.append(frame);
    setTimeout(() => frame.remove(), 5000);
  });
  slot.replaceChildren(button);
}

async function probeEcho(): Promise<void> {
  renderEchoLink();
  if (echoUrl === null) {
    lastEcho = null;
    const message = 'VITE_API_URL が空です。npm run dev (workers と一緒) で起動してください';
    render('echo', 'skipped', [{ label: '状態', value: message }], { skipped: message });
    return;
  }
  try {
    const res = await fetch(echoUrl, { cache: 'no-store' });
    const body = (await res.json()) as { requestUrl?: unknown; headers?: Record<string, unknown> };
    lastEcho = res.ok ? body : null;
    const headers = body.headers ?? {};
    render(
      'echo',
      res.ok ? 'ok' : 'error',
      [
        { label: 'HTTP status', value: res.status },
        { label: 'requestUrl', value: body.requestUrl },
        ...Object.entries(headers).map(([name, value]) => ({ label: name, value })),
      ],
      { url: echoUrl, status: res.status, body }
    );
  } catch (err) {
    lastEcho = null;
    render('echo', 'error', [{ label: 'fetch の失敗', value: errorText(err) }], {
      url: echoUrl,
      error: errorText(err),
    });
  }
}

// --- 4. ハッシュの照合 ---

function keyInputs(): { configKey: HTMLInputElement | null; bek: HTMLInputElement | null } {
  return {
    configKey: document.getElementById('probe-config-key') as HTMLInputElement | null,
    bek: document.getElementById('probe-bek') as HTMLInputElement | null,
  };
}

function restoreKeyInputs(): void {
  const { configKey, bek } = keyInputs();
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY_INPUTS_STORAGE_KEY) ?? '{}') as Record<string, unknown>;
    if (configKey && typeof saved.configKey === 'string') configKey.value = saved.configKey;
    if (bek && typeof saved.bek === 'string') bek.value = saved.bek;
  } catch {
    /* 保存が読めなくても照合はできる */
  }
}

function saveKeyInputs(configKey: string, bek: string): void {
  try {
    sessionStorage.setItem(KEY_INPUTS_STORAGE_KEY, JSON.stringify({ configKey, bek }));
  } catch {
    /* 保存できなくても照合はできる */
  }
}

const NO_ECHO: HashComparison = { status: 'no-value', url: '', expected: null, actual: null };

function echoHeader(name: string): string | null {
  const value = lastEcho?.headers?.[name];
  return typeof value === 'string' ? value : null;
}

async function probeHashes(): Promise<void> {
  const inputs = keyInputs();
  const configKey = normalizeKeyInput(inputs.configKey?.value ?? '');
  const bek = normalizeKeyInput(inputs.bek?.value ?? '');
  saveKeyInputs(configKey, bek);
  const api = readSebJsApi(sebObject());
  const requestUrl = typeof lastEcho?.requestUrl === 'string' ? lastEcho.requestUrl : null;
  const comparisons = {
    headerConfigKeyHash:
      requestUrl === null
        ? NO_ECHO
        : await compareSebHash(requestUrl, configKey, echoHeader('x-safeexambrowser-configkeyhash')),
    headerRequestHash:
      requestUrl === null
        ? NO_ECHO
        : await compareSebHash(requestUrl, bek, echoHeader('x-safeexambrowser-requesthash')),
    jsConfigKey: await compareSebHash(location.href, configKey, api.configKey),
    jsBrowserExamKey: await compareSebHash(location.href, bek, api.browserExamKey),
  };
  const labels: Record<keyof typeof comparisons, string> = {
    headerConfigKeyHash: 'ヘッダ ConfigKeyHash ↔ SHA-256(echo の requestUrl + Config Key)',
    headerRequestHash: 'ヘッダ RequestHash ↔ SHA-256(echo の requestUrl + Browser Exam Key)',
    jsConfigKey: 'JS security.configKey ↔ SHA-256(location.href + Config Key)',
    jsBrowserExamKey: 'JS security.browserExamKey ↔ SHA-256(location.href + Browser Exam Key)',
  };
  const verdict = { match: '一致', mismatch: '不一致', 'no-value': '値なし' } as const;
  const rows: Row[] = (Object.keys(comparisons) as (keyof typeof comparisons)[]).map((id) => {
    const c = comparisons[id];
    return {
      label: labels[id],
      value: `${verdict[c.status]} (計算: ${c.expected ?? 'なし'} / SEB: ${c.actual ?? 'なし'})`,
      hash: { id, status: c.status },
    };
  });
  render('hashes', 'ok', rows, { href: location.href, comparisons });
  // どの URL で照合したか (pushState の後に照合し直したかを E2E が見分ける)
  sectionEl('hashes').dataset.probeUrl = location.href;
}

// --- 5. URL の nonce ---

let lastNonceAction: { action: 'pushState'; updateKeys: string; configKey: string | null; bek: string | null } | null =
  null;

function renderNonce(): void {
  const raw = { href: location.href, nonce: nonceOf(location.href), lastAction: lastNonceAction };
  render(
    'nonce',
    'ok',
    [
      { label: '現在の nonce', value: raw.nonce },
      { label: 'location.href', value: raw.href },
      { label: '直前の pushState 後の updateKeys', value: lastNonceAction?.updateKeys ?? null },
      { label: '直前の pushState 後の security.configKey', value: lastNonceAction?.configKey ?? null },
      { label: '直前の pushState 後の security.browserExamKey', value: lastNonceAction?.bek ?? null },
    ],
    raw
  );
}

async function pushNonce(): Promise<void> {
  history.pushState(null, '', withNonce(location.href, randomNonceHex()));
  const updateKeys = await callUpdateKeys(sebObject(), UPDATE_KEYS_TIMEOUT_MS);
  const api = readSebJsApi(sebObject());
  lastNonceAction = { action: 'pushState', updateKeys, configKey: api.configKey, bek: api.browserExamKey };
  renderNonce();
  await runSection('hashes', probeHashes);
}

function reloadWithNonce(): void {
  location.assign(withNonce(location.href, randomNonceHex()));
}

// --- 6. 結果の送信 ---

function currentReport(): ReturnType<typeof buildProbeReport> {
  return buildProbeReport({ ...results }, location.href, new Date());
}

function previewReport(): void {
  const pre = sectionEl('report').querySelector('.probe-json');
  if (pre) pre.textContent = JSON.stringify(currentReport(), null, 2);
}

async function sendReport(): Promise<void> {
  const report = currentReport();
  if (echoUrl === null) {
    render('report', 'skipped', [{ label: '状態', value: 'VITE_API_URL が空なので送信先がありません' }], report);
    return;
  }
  try {
    const res = await fetch(echoUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(report),
    });
    const text = await res.text();
    render(
      'report',
      res.ok ? 'ok' : 'error',
      [
        { label: 'HTTP status', value: res.status },
        { label: '応答', value: text },
      ],
      report
    );
  } catch (err) {
    render('report', 'error', [{ label: 'fetch の失敗', value: errorText(err) }], report);
  }
}

// --- 起動 ---

async function runAll(): Promise<void> {
  await runSection('environment', probeEnvironment);
  await runSection('features', probeFeatures);
  await runSection('echo', probeEcho);
  await runSection('hashes', probeHashes);
  renderNonce();
  previewReport();
}

function on(id: string, handler: () => void | Promise<void>): void {
  document.getElementById(id)?.addEventListener('click', () => void handler());
}

restoreKeyInputs();
on('probe-rerun', runAll);
on('probe-hash-run', () => runSection('hashes', probeHashes).then(previewReport));
on('probe-nonce-push', () => runSection('nonce', pushNonce).then(previewReport));
on('probe-nonce-reload', reloadWithNonce);
on('probe-report-send', () => runSection('report', sendReport));
void runAll();
