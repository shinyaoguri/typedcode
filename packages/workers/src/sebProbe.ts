/**
 * Safe Exam Browser (SEB) の調査用 echo (#1043)。development の dev サーバでだけ応える。
 *
 * editor の dev 専用ページ `/seb-probe.html` が、SEB が付ける要求ヘッダ (`X-SafeExamBrowser-*`) と
 * 要求 URL を読み返して、Config Key / Browser Exam Key のハッシュを手元で照合するのに使う。
 * - GET: 要求 URL と、許可リストに載せたヘッダだけを JSON で返し、同じ内容を `console.log` する (Cookie・Authorization は
 *   返さない。ページとして開いたときの結果も wrangler のターミナルに残すため)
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

  // ページとして開いた (トップレベルの遷移) GET の結果は SEB の画面に出るだけで持ち出せないので、fetch の分も含めて
  // ログに残す。fetch か遷移かは `sec-fetch-mode` (cors / navigate) で分かる
  const echo = { requestUrl: request.url, headers: pickEchoHeaders(request.headers) };
  console.log('[seb-probe] echo', JSON.stringify(echo));
  return json(echo, 200);
}
