import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { checkDeployment } from './post-deploy-check.mjs';

const config = {
  pagesUrl: 'https://pages.test',
  verifyPagesUrl: 'https://abc123.verify-pages.test',
  verifyOrigin: 'https://verify.test',
  apiUrl: 'https://api.test',
  origins: ['https://pages.test', 'https://alias.test'],
};
const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };
const EDITOR_CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com";
const VERIFY_CSP = "default-src 'self'; script-src 'self'; frame-src 'none'";

function response(url, init) {
  if (url.pathname === '/health') return Response.json({ status: 'ok', signing: { ok: true } });
  if (init.method === 'OPTIONS')
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': init.headers.Origin,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      },
    });
  if (url.host === 'pages.test' && (url.pathname === '/verify' || url.pathname.startsWith('/verify/'))) {
    return new Response(null, {
      status: 302,
      headers: { Location: `https://verify.test/${url.pathname.slice('/verify/'.length)}${url.search}` },
    });
  }
  const csp = url.host === 'pages.test' ? EDITOR_CSP : VERIFY_CSP;
  return new Response('page', { headers: { ...ISOLATION, 'Content-Security-Policy': csp } });
}

/** `match(url, init)` の要求だけ `edit(res)` で書き換える fetch */
function fetchWith(match, edit) {
  return async (url, init) => {
    const res = response(url, init);
    if (match(url, init)) return (await edit(res, url, init)) ?? res;
    return res;
  };
}

const isEditorRoot = (url) => url.host === 'pages.test' && url.pathname === '/';
const isVerifyRoot = (url) => url.host === 'abc123.verify-pages.test' && url.pathname === '/';
const isLegacy = (url) => url.host === 'pages.test' && url.pathname.startsWith('/verify');

describe('post-deploy checks', () => {
  it('checks the editor page, the /verify redirects, the verify page, signing health and every Origin with bounded requests', async () => {
    const calls = [];
    const result = await checkDeployment(config, async (url, init) => {
      calls.push([url.href, init]);
      assert.equal(init.redirect, isLegacy(url) ? 'manual' : 'error', url.href);
      assert.ok(init.signal instanceof AbortSignal);
      return response(url, init);
    });
    assert.deepEqual(
      calls.map(([url]) => url),
      [
        'https://pages.test/',
        'https://pages.test/verify',
        'https://pages.test/verify/?mode=fast',
        'https://abc123.verify-pages.test/',
        'https://api.test/health',
        'https://api.test/api/checkpoint/sign',
        'https://api.test/api/checkpoint/sign',
      ]
    );
    assert.deepEqual(
      calls.slice(5).map(([, init]) => init.headers),
      config.origins.map((origin) => ({
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      }))
    );
    assert.deepEqual(result, {
      redirects: [
        { path: '/verify', status: 302, location: 'https://verify.test/', queryPreserved: null },
        { path: '/verify/?mode=fast', status: 302, location: 'https://verify.test/?mode=fast', queryPreserved: true },
      ],
      warnings: [],
    });
  });

  for (const [label, match] of [
    ['editor /', isEditorRoot],
    ['verify /', isVerifyRoot],
  ]) {
    for (const header of ['Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Content-Security-Policy']) {
      for (const invalid of [null, 'unsafe-none']) {
        // CSP は値の中身を問わない (存在だけを見る) ので、空でない不正な値の組は飛ばす
        if (header === 'Content-Security-Policy' && invalid !== null) continue;
        it(`rejects ${label} with ${header}=${invalid}`, async () => {
          await assert.rejects(
            checkDeployment(
              config,
              fetchWith(match, (res) => {
                if (invalid === null) res.headers.delete(header);
                else res.headers.set(header, invalid);
              })
            ),
            new RegExp(`${label}: missing.*(COOP|COEP|CSP)`)
          );
        });
      }
    }
  }

  it('rejects a verify CSP that allows Turnstile', async () => {
    await assert.rejects(
      checkDeployment(
        config,
        fetchWith(isVerifyRoot, (res) => {
          res.headers.set('Content-Security-Policy', `${VERIFY_CSP}; frame-src https://challenges.cloudflare.com`);
        })
      ),
      /verify \/: CSP allows challenges\.cloudflare\.com/
    );
  });

  for (const path of ['/verify', '/verify/']) {
    it(`rejects an editor ${path} that serves a page instead of redirecting`, async () => {
      await assert.rejects(
        checkDeployment(
          config,
          fetchWith(
            (url) => url.host === 'pages.test' && url.pathname === path,
            () => new Response('page', { headers: ISOLATION })
          )
        ),
        new RegExp(`editor ${path.replace('/', '\\/')}.*expected a redirect to https://verify\\.test, got HTTP 200`)
      );
    });

    it(`rejects an editor ${path} that redirects to another origin than VERIFY_ORIGIN`, async () => {
      await assert.rejects(
        checkDeployment(
          config,
          fetchWith(
            (url) => url.host === 'pages.test' && url.pathname === path,
            () => new Response(null, { status: 302, headers: { Location: '/verify/index.html' } })
          )
        ),
        /redirects to https:\/\/pages\.test, expected https:\/\/verify\.test/
      );
    });
  }

  it('rejects a response that carries a Location to verify but is not a redirect status', async () => {
    await assert.rejects(
      checkDeployment(
        config,
        fetchWith(
          isLegacy,
          () => new Response('created', { status: 201, headers: { Location: 'https://verify.test/' } })
        )
      ),
      /expected a redirect to https:\/\/verify\.test, got HTTP 201/
    );
  });

  it('accepts every redirect status, and only warns when the redirect drops the query', async () => {
    for (const status of [301, 307, 308]) {
      const result = await checkDeployment(
        config,
        fetchWith(isLegacy, () => new Response(null, { status, headers: { Location: 'https://verify.test/' } }))
      );
      assert.deepEqual(
        result.redirects.map((r) => [r.status, r.queryPreserved]),
        [
          [status, null],
          [status, false],
        ]
      );
      assert.equal(result.warnings.length, 1);
      assert.match(result.warnings[0], /\/verify\/\?mode=fast: the redirect dropped the query/);
    }
  });

  for (const body of [
    { status: 'ok' },
    { status: 'ok', signing: { ok: false } },
    { status: 'error', signing: { ok: true } },
  ]) {
    it(`rejects an unhealthy signing response ${JSON.stringify(body)}`, async () => {
      await assert.rejects(
        checkDeployment(
          config,
          fetchWith(
            (url) => url.pathname === '/health',
            () => Response.json(body)
          )
        ),
        /signing is not ready/
      );
    });
  }
  for (const header of [
    'Access-Control-Allow-Origin',
    'Access-Control-Allow-Methods',
    'Access-Control-Allow-Headers',
  ]) {
    it(`rejects a missing ${header} on the second Origin`, async () => {
      await assert.rejects(
        checkDeployment(
          config,
          fetchWith(
            (_url, init) => init.headers?.Origin === config.origins[1],
            (res) => {
              res.headers.delete(header);
            }
          )
        ),
        /CORS/
      );
    });
  }
  it('rejects wildcard CORS', async () => {
    await assert.rejects(
      checkDeployment(
        config,
        fetchWith(
          (_url, init) => init.method === 'OPTIONS',
          (res) => {
            res.headers.set('Access-Control-Allow-Origin', '*');
          }
        )
      ),
      /CORS/
    );
  });
  for (const [label, match] of [
    ['editor /', isEditorRoot],
    ['verify /', isVerifyRoot],
    ['/health', (url) => url.pathname === '/health'],
    ['/api/checkpoint/sign', (url) => url.pathname === '/api/checkpoint/sign'],
  ]) {
    it(`rejects HTTP failure on ${label}`, async () => {
      await assert.rejects(
        checkDeployment(
          config,
          fetchWith(match, () => new Response(null, { status: 503 }))
        ),
        /HTTP 503/
      );
    });
  }
  it('rejects network failure, malformed health JSON, an empty Origin list and missing or malformed verify inputs', async () => {
    await assert.rejects(
      checkDeployment(config, async () => {
        throw new Error('offline');
      }),
      /offline/
    );
    await assert.rejects(
      checkDeployment(
        config,
        fetchWith(
          (url) => url.pathname === '/health',
          () => new Response('not-json')
        )
      ),
      SyntaxError
    );
    await assert.rejects(checkDeployment({ ...config, origins: [] }), /Origin/);
    await assert.rejects(checkDeployment({ ...config, verifyPagesUrl: undefined }), /VERIFY_PAGES_URL is required/);
    await assert.rejects(checkDeployment({ ...config, verifyOrigin: '' }), /VERIFY_ORIGIN is required/);
    await assert.rejects(checkDeployment({ ...config, verifyOrigin: 'https://verify.test/' }), /exact Origin/);
  });
});

it('CLI exits nonzero for each failed deployment check, and zero for a healthy deployment', async (t) => {
  let failure = '';
  const headers = (res) => {
    if (failure !== 'headers') res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.setHeader('Content-Security-Policy', "default-src 'self'");
  };
  const editor = createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', signing: { ok: failure !== 'health' } }));
    } else if (req.method === 'OPTIONS') {
      if (failure !== 'cors') res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204).end();
    } else if (req.url?.startsWith('/verify')) {
      if (failure === 'redirect') {
        headers(res);
        res.end('page');
      } else res.writeHead(302, { Location: `${verifyBase}/` }).end();
    } else {
      headers(res);
      res.end('page');
    }
  });
  const verify = createServer((_req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    if (failure !== 'verify-csp') res.setHeader('Content-Security-Policy', "default-src 'self'");
    res.end('verify');
  });
  t.after(() => Promise.all([editor, verify].map((s) => new Promise((resolve) => s.close(resolve)))));
  await Promise.all([editor, verify].map((s) => new Promise((resolve) => s.listen(0, '127.0.0.1', resolve))));
  const base = `http://127.0.0.1:${editor.address().port}`;
  const verifyBase = `http://127.0.0.1:${verify.address().port}`;
  for (failure of ['', 'headers', 'redirect', 'verify-csp', 'health', 'cors']) {
    const { exit, stdout } = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['scripts/post-deploy-check.mjs'], {
        env: {
          ...process.env,
          PAGES_URL: base,
          VERIFY_PAGES_URL: verifyBase,
          VERIFY_ORIGIN: verifyBase,
          API_URL: base,
          CHECK_ORIGINS: base,
          GITHUB_ACTIONS: 'true',
        },
        stdio: 'pipe',
      });
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk;
      });
      child.on('error', reject);
      child.on('close', (code) => resolve({ exit: code, stdout: out }));
    });
    assert.equal(exit, failure ? 1 : 0, failure || 'healthy');
    if (!failure) {
      // 転送の結果と、query が落ちたことの warning (GitHub Actions の注記の形) をログに出す
      assert.match(stdout, /editor \/verify\/\?mode=fast -> 302 http:\/\/127\.0\.0\.1:\d+\/ \(query dropped\)/);
      assert.match(
        stdout,
        /::warning title=post-deploy-check::editor \/verify\/\?mode=fast: the redirect dropped the query/
      );
    }
  }
});
