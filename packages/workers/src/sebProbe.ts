/**
 * Safe Exam Browser (SEB) の調査用 echo (#1043)。development の dev サーバでだけ応える。
 *
 * editor の dev 専用ページ `/seb-probe.html` が、SEB が付ける要求ヘッダ (`X-SafeExamBrowser-*`) と
 * 要求 URL を読み返して、Config Key / Browser Exam Key のハッシュを手元で照合するのに使う。
 * - GET: 要求 URL と、許可リストに載せたヘッダだけを JSON で返す (Cookie・Authorization は返さない)
 * - POST: 調査結果の JSON を受け取り、wrangler のターミナルへ `console.log` する (SEB の中のクリップボードは
 *   SEB の外へ出ないので、結果の持ち出し口にする)
 *
 * `ENVIRONMENT !== 'development'` (staging・production・未設定・未知の値) では、未知の経路と同じ 404 を返し、
 * 経路があること自体を見せない。
 */

import { bodyErrorMessage, readJsonBodyLimited } from './body.js';

/** echo するヘッダ (小文字)。これ以外は返さない */
export const SEB_PROBE_ECHO_HEADERS = [
  'x-safeexambrowser-configkeyhash',
  'x-safeexambrowser-requesthash',
  'user-agent',
  'origin',
  'referer',
  'sec-fetch-mode',
  'sec-fetch-dest',
  'sec-fetch-site',
] as const;

/** 許可リストのヘッダのうち、要求にあるものだけを集める */
function pickEchoHeaders(headers: Headers): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of SEB_PROBE_ECHO_HEADERS) {
    const value = headers.get(name);
    if (value !== null) picked[name] = value;
  }
  return picked;
}

/**
 * `GET|POST /api/dev/seb-probe` を処理する。`cors` は呼び出し側 (index.ts の corsHeaders) が作った CORS ヘッダ。
 */
export async function handleSebProbe(
  request: Request,
  environment: string | undefined,
  cors: HeadersInit
): Promise<Response> {
  if (environment !== 'development') {
    return new Response('Not Found', { status: 404 });
  }

  const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
    });

  if (request.method === 'POST') {
    const read = await readJsonBodyLimited(request);
    if (!read.ok) {
      return json({ ok: false, message: bodyErrorMessage(read.kind) }, 400);
    }
    console.log('[seb-probe] report', JSON.stringify(read.value));
    return json({ ok: true }, 200);
  }

  return json({ requestUrl: request.url, headers: pickEchoHeaders(request.headers) }, 200);
}
