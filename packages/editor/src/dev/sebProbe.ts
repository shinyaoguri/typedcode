/**
 * Safe Exam Browser (SEB) の調査ページ (`/seb-probe.html`。dev サーバだけ) の DOM 配線 (#1043)。
 *
 * 判定・ハッシュ・結果の組み立ては `sebProbeCore.ts` の純関数に置き、ここは読み取りと表示だけを持つ。
 * 各節は `[data-probe-section]` の `data-probe-status` (pending / running / ok / error / skipped) で状態を出し、
 * ハッシュの照合の行は `[data-probe-hash]` の `data-probe-status` (match / mismatch / no-value) で結果を出す
 * (照合の節は、照合に使った `location.href` を `data-probe-url` に、ブラウザ機能の節は文書の COEP を `data-probe-coep` に出す)。
 * 部品 (別 origin の部品と、自分の配信物の Font Awesome・Pyodide) の行は `[data-probe-part]` の `data-probe-status` (ok / error) で、Turnstile の節はサイトキーの分類を
 * `data-probe-site-key-kind` に出す (#1046)
 * (docs/state-contract.md の「SEB 調査ページ」)。固定文言は日本語だけで、i18n は通さない (dev 専用)。
 */

import fontAwesomeCssUrl from '@typedcode/app-ui/styles/icons/_font-awesome.css?url';
import { pyodideDir } from '@typedcode/code-runtime/delivery-paths';
import { CLANG_BUNDLE_URL, PYODIDE_VERSION, PYPI_ORIGINS } from '@typedcode/code-runtime/origins';
import { TURNSTILE_ORIGIN } from '../config/deliveryHeaders.js';
import {
  applyTurnstileEvent,
  buildProbeReport,
  callUpdateKeys,
  type CoepMode,
  coepModeOf,
  coepModeUrl,
  compareSebHash,
  classifyTurnstileSiteKey,
  detectSebUserAgent,
  FONT_AWESOME_FONT,
  type HashComparison,
  initialTurnstileProbe,
  nonceOf,
  normalizeKeyInput,
  type PartCheck,
  type PartId,
  type PartResult,
  partsSectionStatus,
  PYPI_PROBE_PACKAGE,
  randomNonceHex,
  readSebJsApi,
  runTimedPart,
  type TurnstileProbeEvent,
  type TurnstileProbeState,
  type TurnstileSiteKeyKind,
  turnstileSectionStatus,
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

type SectionName = 'environment' | 'features' | 'echo' | 'hashes' | 'nonce' | 'parts' | 'turnstile' | 'report';
type SectionStatus = 'pending' | 'running' | 'ok' | 'error' | 'skipped';

interface Row {
  label: string;
  value: unknown;
  /** ハッシュの照合の行だけ: `data-probe-hash` の名前と照合の結果 */
  hash?: { id: string; status: HashComparison['status'] };
  /** 部品の行だけ: `data-probe-part` の名前と結果 */
  part?: { id: PartId; status: PartResult['status'] };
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
        if (row.part) {
          tr.dataset.probePart = row.part.id;
          tr.dataset.probeStatus = row.part.status;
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

// --- 6. 部品 (別 origin の部品と、自分の配信物の Font Awesome・Pyodide。#1046) ---

/** 部品の CSS・JS・fetch を待つ上限 */
const EXTERNAL_LOAD_TIMEOUT_MS = 15000;
/** Pyodide の本体 (約 10 MB) を読んで Python を 1 行動かすのを待つ上限 */
const PYTHON_RUN_TIMEOUT_MS = 120000;

/** Pyodide の本体。editor の runner と同じ、自分の配信物から読む (#1414) */
const PYODIDE_INDEX_URL = new URL(`/${pyodideDir(PYODIDE_VERSION)}/`, location.href).href;
const PYODIDE_SCRIPT_URL = `${PYODIDE_INDEX_URL}pyodide.js`;
/** micropip が引く PyPI の JSON API (`PYPI_ORIGINS` の先頭が API、後ろは配布物の取得元) */
const PYPI_JSON_URL = `${PYPI_ORIGINS[0]}/pypi/${PYPI_PROBE_PACKAGE}/json`;

const PART_LABELS: Record<PartId, string> = {
  fontAwesome: `Font Awesome (自分の配信物の CSS と font。${fontAwesomeCssUrl})`,
  clang: `clang の bundle (HEAD。${CLANG_BUNDLE_URL})`,
  pyodide: `Pyodide の JS (${PYODIDE_SCRIPT_URL})`,
  pypi: `PyPI の JSON (${PYPI_JSON_URL})`,
  python: 'Python を 1 行 (loadPyodide → runPython("6*7"))',
};

const partResults: Partial<Record<PartId, PartResult>> = {};

/** `promise` が `ms` までに決まらなければ reject する */
function rejectAfter<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}: ${ms} ms で時間切れ`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** `<link>` / `<script>` の load か error を待つ (要素を DOM に入れる前に呼ぶ) */
function waitForElementLoad(el: HTMLLinkElement | HTMLScriptElement, what: string): Promise<void> {
  const loaded = new Promise<void>((resolve, reject) => {
    el.addEventListener('load', () => resolve(), { once: true });
    el.addEventListener('error', () => reject(new Error(`${what}: 読み込みの失敗 (error イベント)`)), { once: true });
  });
  return rejectAfter(loaded, EXTERNAL_LOAD_TIMEOUT_MS, what);
}

function formatPart(r: PartResult): string {
  const parts = [r.status === 'ok' ? 'ok' : '失敗'];
  if (r.httpStatus !== null) parts.push(`HTTP ${r.httpStatus}`);
  if (r.detail !== null) parts.push(r.detail);
  if (r.error !== null) parts.push(r.error);
  parts.push(`${r.ms} ms`);
  return parts.join(' / ');
}

/** 部品の節を出し直す。確かめている途中は `running` のままにする (途中の ok を読んで E2E が先へ進まないため) */
function renderParts(running: boolean): void {
  const ids = (Object.keys(PART_LABELS) as PartId[]).filter((id) => partResults[id] !== undefined);
  const rows: Row[] = ids.map((id) => {
    const r = partResults[id] as PartResult;
    return { label: PART_LABELS[id], value: formatPart(r), part: { id, status: r.status } };
  });
  const status = partsSectionStatus(partResults);
  render('parts', running ? 'running' : status, rows, {
    coep: coepModeOf(location.search),
    crossOriginIsolated: globalThis.crossOriginIsolated === true,
    results: { ...partResults },
  });
}

/** editor の `main.css` が読むのと同じアイコンの CSS (自分の配信物。#1413) を入れ、Font Awesome の solid の font が読めるかを見る */
async function checkFontAwesome(): Promise<PartCheck> {
  document.getElementById('probe-fa-css')?.remove();
  const link = document.createElement('link');
  link.id = 'probe-fa-css';
  link.rel = 'stylesheet';
  link.href = fontAwesomeCssUrl;
  const loaded = waitForElementLoad(link, 'Font Awesome の CSS');
  document.head.append(link);
  await loaded;
  // check() は合う font face が 1 つも無いときも true を返すので、load() が返した face の数も見る
  const faces = await rejectAfter(document.fonts.load(FONT_AWESOME_FONT), EXTERNAL_LOAD_TIMEOUT_MS, 'font');
  const checked = document.fonts.check(FONT_AWESOME_FONT);
  return { ok: faces.length > 0 && checked, detail: `CSS: 読めた / font face: ${faces.length} 個 / check: ${checked}` };
}

async function checkClang(): Promise<PartCheck> {
  const res = await fetch(CLANG_BUNDLE_URL, {
    method: 'HEAD',
    cache: 'no-store',
    signal: AbortSignal.timeout(EXTERNAL_LOAD_TIMEOUT_MS),
  });
  return {
    ok: res.ok,
    httpStatus: res.status,
    detail: `content-length: ${res.headers.get('content-length') ?? '(読めない)'}`,
  };
}

type LoadPyodide = (options?: { indexURL?: string }) => Promise<{ runPython: (code: string) => unknown }>;

function loadPyodideFn(): unknown {
  return (window as unknown as { loadPyodide?: unknown }).loadPyodide;
}

let pyodideScript: Promise<void> | null = null;

/** pyodide.js を 1 度だけ入れる (失敗したら次の呼び出しでやり直す) */
function ensurePyodideScript(): Promise<void> {
  if (typeof loadPyodideFn() === 'function') return Promise.resolve();
  pyodideScript ??= (async () => {
    const script = document.createElement('script');
    script.src = PYODIDE_SCRIPT_URL;
    script.crossOrigin = 'anonymous';
    const loaded = waitForElementLoad(script, 'pyodide.js');
    document.head.append(script);
    await loaded;
  })().catch((err: unknown) => {
    pyodideScript = null;
    throw err;
  });
  return pyodideScript;
}

async function checkPyodide(): Promise<PartCheck> {
  await ensurePyodideScript();
  const kind = typeof loadPyodideFn();
  return { ok: kind === 'function', detail: `typeof loadPyodide: ${kind}` };
}

async function checkPypi(): Promise<PartCheck> {
  const res = await fetch(PYPI_JSON_URL, { cache: 'no-store', signal: AbortSignal.timeout(EXTERNAL_LOAD_TIMEOUT_MS) });
  void res.body?.cancel();
  return { ok: res.ok, httpStatus: res.status };
}

let pyodideInstance: ReturnType<LoadPyodide> | null = null;

/**
 * Pyodide を読み、決まった式 `6*7` だけを動かす。editor は Pyodide を opaque origin の runner の中でしか動かさないが
 * (code-runtime の罠「Python (Pyodide) は、エディタのメインスレッドでも同じ origin でも動かさない」)、ここで動かすのは
 * 利用者のコードではない固定の式で、dev サーバの調査ページだけなので、このページのメインスレッドで読む
 */
async function checkPython(): Promise<PartCheck> {
  await ensurePyodideScript();
  const load = loadPyodideFn();
  if (typeof load !== 'function') return { ok: false, detail: `typeof loadPyodide: ${typeof load}` };
  pyodideInstance ??= (load as LoadPyodide)({ indexURL: PYODIDE_INDEX_URL }).catch((err: unknown) => {
    pyodideInstance = null;
    throw err;
  });
  const py = await rejectAfter(pyodideInstance, PYTHON_RUN_TIMEOUT_MS, 'loadPyodide');
  const value = String(py.runPython('6*7'));
  return { ok: value === '42', detail: `値: ${value}` };
}

const PART_CHECKS: [Exclude<PartId, 'python'>, () => Promise<PartCheck>][] = [
  ['fontAwesome', checkFontAwesome],
  ['clang', checkClang],
  ['pyodide', checkPyodide],
  ['pypi', checkPypi],
];

/** 部品を 1 つずつ確かめる (並べると、どれが遅いか・どれが止めたかが分からなくなる) */
async function probeParts(): Promise<void> {
  for (const [id] of PART_CHECKS) delete partResults[id];
  renderParts(true);
  for (const [id, check] of PART_CHECKS) {
    partResults[id] = await runTimedPart(check);
    renderParts(true);
  }
  renderParts(false);
}

async function probePython(): Promise<void> {
  delete partResults.python;
  renderParts(true);
  partResults.python = await runTimedPart(checkPython);
  renderParts(false);
}

// --- 7. Turnstile (#1046) ---

/** editor の `TurnstileService` と同じ api.js を、明示の描画 (`render=explicit`) で読む */
const TURNSTILE_SCRIPT_URL = `${TURNSTILE_ORIGIN}/turnstile/v0/api.js?render=explicit`;
const DEFAULT_TURNSTILE_SITE_KEY = (import.meta.env.VITE_TURNSTILE_SITE_KEY as string | undefined) ?? '';

const SITE_KEY_KIND_LABEL: Record<TurnstileSiteKeyKind, string> = {
  empty: '空 (サイトキーを入れてください)',
  'test-always-pass': 'Cloudflare のテストキー (常に通る)',
  'test-always-block': 'Cloudflare のテストキー (常に弾く)',
  'test-force-interactive': 'Cloudflare のテストキー (常に対話のチャレンジ)',
  real: 'テストキーではない (本物のサイトキーとして扱う)',
};

interface ProbeTurnstileApi {
  render: (container: HTMLElement, options: Record<string, unknown>) => string | undefined;
  remove?: (widgetId: string) => void;
}

function turnstileApi(): ProbeTurnstileApi | undefined {
  return (window as unknown as { turnstile?: ProbeTurnstileApi }).turnstile;
}

let turnstileState: TurnstileProbeState | null = null;
let turnstileWidgetId: string | null = null;
let turnstileScript: Promise<void> | null = null;
/** 描き直すたびに増やす。前の widget の callback が後から来ても、今の結果に混ぜない */
let turnstileRun = 0;

function renderTurnstile(): void {
  const s = turnstileState;
  if (!s) return;
  render(
    'turnstile',
    turnstileSectionStatus(s),
    [
      { label: 'サイトキー', value: s.siteKey },
      { label: 'サイトキーの分類', value: SITE_KEY_KIND_LABEL[s.kind] },
      { label: 'api.js の読み込み', value: s.scriptError === null ? s.script : `${s.script} (${s.scriptError})` },
      { label: 'ウィジェットを描いた', value: s.renderError === null ? s.rendered : `失敗 (${s.renderError})` },
      { label: 'token が出た (文字列は出さない)', value: s.tokenIssued },
      { label: 'render から token まで (ms)', value: s.msToToken },
      { label: 'error-callback のコード', value: s.errorCode },
      { label: 'expired-callback', value: s.expired },
      { label: 'timeout-callback', value: s.timedOut },
    ],
    s
  );
  sectionEl('turnstile').dataset.probeSiteKeyKind = s.kind;
  previewReport();
}

function updateTurnstile(run: number, event: TurnstileProbeEvent): void {
  if (run !== turnstileRun || turnstileState === null) return;
  turnstileState = applyTurnstileEvent(turnstileState, event);
  renderTurnstile();
}

/** api.js を 1 度だけ入れる (失敗したら次の呼び出しでやり直す)。editor と同じく crossorigin を付けない */
function ensureTurnstileScript(): Promise<void> {
  if (turnstileApi() !== undefined) return Promise.resolve();
  turnstileScript ??= (async () => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT_URL;
    const loaded = waitForElementLoad(script, 'Turnstile の api.js');
    document.head.append(script);
    await loaded;
  })().catch((err: unknown) => {
    turnstileScript = null;
    throw err;
  });
  return turnstileScript;
}

function siteKeyInput(): HTMLInputElement | null {
  return document.getElementById('probe-turnstile-sitekey') as HTMLInputElement | null;
}

/** 入力欄のサイトキーの分類を、欄の下に出す */
function renderSiteKeyNote(): void {
  const note = document.getElementById('probe-turnstile-sitekey-note');
  if (!note) return;
  const info = classifyTurnstileSiteKey(siteKeyInput()?.value ?? '');
  const origin = DEFAULT_TURNSTILE_SITE_KEY === '' ? 'VITE_TURNSTILE_SITE_KEY は空' : '既定は VITE_TURNSTILE_SITE_KEY';
  note.textContent = `${origin}。いまの値: ${SITE_KEY_KIND_LABEL[info.kind]}`;
}

async function probeTurnstile(): Promise<void> {
  const run = ++turnstileRun;
  const api = turnstileApi();
  if (turnstileWidgetId !== null && api?.remove) {
    try {
      api.remove(turnstileWidgetId);
    } catch {
      /* 前の widget が消せなくても描き直せる */
    }
  }
  turnstileWidgetId = null;
  const container = document.getElementById('probe-turnstile-widget');
  container?.replaceChildren();
  turnstileState = initialTurnstileProbe(siteKeyInput()?.value ?? '');
  renderTurnstile();
  if (turnstileState.kind === 'empty' || !container) return;
  try {
    await ensureTurnstileScript();
  } catch (err) {
    updateTurnstile(run, { type: 'script-error', error: errorText(err) });
    return;
  }
  updateTurnstile(run, { type: 'script-loaded' });
  if (run !== turnstileRun) return;
  const loaded = turnstileApi();
  if (typeof loaded?.render !== 'function') {
    updateTurnstile(run, { type: 'render-error', error: 'window.turnstile.render がありません' });
    return;
  }
  const startedAt = performance.now();
  try {
    const widgetId = loaded.render(container, {
      sitekey: turnstileState.siteKey,
      // token を隠し input (cf-turnstile-response) として DOM に置かせない
      'response-field': false,
      // token の文字列は受け取っても使わない (画面にも送信する JSON にも出さない)
      callback: () => updateTurnstile(run, { type: 'token', elapsedMs: performance.now() - startedAt }),
      'error-callback': (code: unknown) => {
        updateTurnstile(run, { type: 'error', code: String(code) });
        return true;
      },
      'expired-callback': () => updateTurnstile(run, { type: 'expired' }),
      'timeout-callback': () => updateTurnstile(run, { type: 'timeout' }),
    });
    turnstileWidgetId = typeof widgetId === 'string' ? widgetId : null;
    updateTurnstile(run, { type: 'rendered' });
  } catch (err) {
    updateTurnstile(run, { type: 'render-error', error: errorText(err) });
  }
}

// --- 8. 結果の送信 ---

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
{
  const input = siteKeyInput();
  if (input) {
    input.value = DEFAULT_TURNSTILE_SITE_KEY;
    input.addEventListener('input', renderSiteKeyNote);
  }
  renderSiteKeyNote();
}
on('probe-rerun', runAll);
on('probe-hash-run', () => runSection('hashes', probeHashes).then(previewReport));
on('probe-nonce-push', () => runSection('nonce', pushNonce).then(previewReport));
on('probe-nonce-reload', reloadWithNonce);
on('probe-parts-run', () => runSection('parts', probeParts).then(previewReport));
on('probe-python-run', () => runSection('parts', probePython).then(previewReport));
on('probe-turnstile-run', () => runSection('turnstile', probeTurnstile).then(previewReport));
on('probe-report-send', () => runSection('report', sendReport));
void runAll();
