import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { APPS, checkApp, checkAuthor, checkEditor, checkVerify, checkWorkers } from './post-deploy-check.mjs';

const editorConfig = {
  pagesUrl: 'https://pages.test',
  verifyOrigin: 'https://verify.test',
  authorOrigin: 'https://author.test',
};
const verifyConfig = { pagesUrl: 'https://abc123.verify-pages.test' };
const authorConfig = { pagesUrl: 'https://def456.author-pages.test' };
const workersConfig = { apiUrl: 'https://api.test', origins: ['https://pages.test', 'https://alias.test'] };

/** `checkApp` に渡す、アプリごとの最小の環境変数 (そのアプリに要るものだけ) */
const APP_ENV = {
  editor: {
    CHECK_APP: 'editor',
    PAGES_URL: editorConfig.pagesUrl,
    VERIFY_ORIGIN: editorConfig.verifyOrigin,
    AUTHOR_ORIGIN: editorConfig.authorOrigin,
  },
  verify: { CHECK_APP: 'verify', PAGES_URL: verifyConfig.pagesUrl },
  author: { CHECK_APP: 'author', PAGES_URL: authorConfig.pagesUrl },
  workers: { CHECK_APP: 'workers', API_URL: workersConfig.apiUrl, CHECK_ORIGINS: workersConfig.origins.join(',') },
};
/** アプリごとに、検査が要求してよいホスト */
const APP_HOSTS = {
  editor: 'pages.test',
  verify: 'abc123.verify-pages.test',
  author: 'def456.author-pages.test',
  workers: 'api.test',
};

const ISOLATION = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'credentialless' };
/** SEB 用の入口の文書と runner のページのヘッダ (#1049) */
const REQUIRE_CORP = { ...ISOLATION, 'Cross-Origin-Embedder-Policy': 'require-corp' };
const RUNNER_HEADERS = { ...REQUIRE_CORP, 'Cross-Origin-Resource-Policy': 'cross-origin' };
const EDITOR_CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com";
const VERIFY_CSP = "default-src 'self'; script-src 'self'; frame-src 'none'";
const AUTHOR_CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; frame-src 'self'";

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
  if (url.host === 'pages.test' && ['/author', '/author.html'].includes(url.pathname)) {
    return new Response(null, { status: 302, headers: { Location: `https://author.test/${url.search}` } });
  }
  const csp = { 'pages.test': EDITOR_CSP, 'def456.author-pages.test': AUTHOR_CSP }[url.host] ?? VERIFY_CSP;
  const isolation = isSebEntry(url) ? REQUIRE_CORP : isRunner(url) ? RUNNER_HEADERS : ISOLATION;
  return new Response('page', { headers: { ...isolation, 'Content-Security-Policy': csp } });
}

/** `match(url, init)` の要求だけ `edit(res)` で書き換える fetch */
function fetchWith(match, edit) {
  return async (url, init) => {
    const res = response(url, init);
    if (match(url, init)) return (await edit(res, url, init)) ?? res;
    return res;
  };
}

/** 要求の URL と init を記録する fetch */
function recordingFetch() {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push([url.href, init]);
    return response(url, init);
  };
  return { calls, fetchImpl };
}

const isEditorRoot = (url) => url.host === 'pages.test' && url.pathname === '/';
const isSebEntry = (url) => url.host === 'pages.test' && url.pathname === '/seb/casual';
const isRunner = (url) => url.host === 'pages.test' && url.pathname === '/runner/js/';
const isVerifyRoot = (url) => url.host === 'abc123.verify-pages.test' && url.pathname === '/';
const isAuthorRoot = (url) => url.host === 'def456.author-pages.test' && url.pathname === '/';
const isLegacyVerify = (url) => url.host === 'pages.test' && url.pathname.startsWith('/verify');
const isLegacyAuthor = (url) => url.host === 'pages.test' && url.pathname.startsWith('/author');
const isLegacy = (url) => isLegacyVerify(url) || isLegacyAuthor(url);

describe('post-deploy checks of the editor', () => {
  it('checks the editor page, the SEB entry, a runner page and the /verify and /author redirects with bounded requests', async () => {
    const calls = [];
    const result = await checkEditor(editorConfig, async (url, init) => {
      calls.push(url.href);
      assert.equal(init.redirect, isLegacy(url) ? 'manual' : 'error', url.href);
      assert.ok(init.signal instanceof AbortSignal);
      return response(url, init);
    });
    assert.deepEqual(calls, [
      'https://pages.test/',
      'https://pages.test/seb/casual',
      'https://pages.test/runner/js/',
      'https://pages.test/verify',
      'https://pages.test/verify/?mode=fast',
      'https://pages.test/author',
      'https://pages.test/author.html',
      'https://pages.test/author?lang=en',
    ]);
    assert.deepEqual(result, {
      redirects: [
        { path: '/verify', status: 302, location: 'https://verify.test/', queryPreserved: null },
        { path: '/verify/?mode=fast', status: 302, location: 'https://verify.test/?mode=fast', queryPreserved: true },
        { path: '/author', status: 302, location: 'https://author.test/', queryPreserved: null },
        { path: '/author.html', status: 302, location: 'https://author.test/', queryPreserved: null },
        { path: '/author?lang=en', status: 302, location: 'https://author.test/?lang=en', queryPreserved: true },
      ],
      warnings: [],
    });
  });

  for (const [label, match] of [
    ['editor /', isEditorRoot],
    ['editor /seb/casual', isSebEntry],
    ['editor /runner/js/', isRunner],
  ]) {
    for (const header of ['Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Content-Security-Policy']) {
      for (const invalid of [null, 'unsafe-none']) {
        // CSP は値の中身を問わない (存在だけを見る) ので、空でない不正な値の組は飛ばす
        if (header === 'Content-Security-Policy' && invalid !== null) continue;
        it(`rejects ${label} with ${header}=${invalid}`, async () => {
          await assert.rejects(
            checkEditor(
              editorConfig,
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

  for (const [label, match, coep] of [
    ['editor /', isEditorRoot, 'require-corp'],
    ['editor /seb/casual', isSebEntry, 'credentialless'],
    ['editor /seb/casual', isSebEntry, 'credentialless, require-corp'],
    ['editor /runner/js/', isRunner, 'credentialless'],
  ]) {
    it(`rejects ${label} that answers with COEP "${coep}"`, async () => {
      await assert.rejects(
        checkEditor(
          editorConfig,
          fetchWith(match, (res) => {
            res.headers.set('Cross-Origin-Embedder-Policy', coep);
          })
        ),
        new RegExp(`^Error: ${label}: missing/invalid COEP`)
      );
    });
  }

  it('rejects a runner page without CORP cross-origin, which a require-corp document could not embed', async () => {
    for (const corp of [null, 'same-origin']) {
      await assert.rejects(
        checkEditor(
          editorConfig,
          fetchWith(isRunner, (res) => {
            if (corp === null) res.headers.delete('Cross-Origin-Resource-Policy');
            else res.headers.set('Cross-Origin-Resource-Policy', corp);
          })
        ),
        /editor \/runner\/js\/: missing\/invalid CORP/
      );
    }
  });

  for (const path of ['/verify', '/verify/']) {
    it(`rejects an editor ${path} that serves a page instead of redirecting`, async () => {
      await assert.rejects(
        checkEditor(
          editorConfig,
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
        checkEditor(
          editorConfig,
          fetchWith(
            (url) => url.host === 'pages.test' && url.pathname === path,
            () => new Response(null, { status: 302, headers: { Location: '/verify/index.html' } })
          )
        ),
        /redirects to https:\/\/pages\.test, expected https:\/\/verify\.test/
      );
    });
  }

  // author の旧入口: `/author.html` は #807 から #858 までの本番の入口 (今はどちらも author の origin へ)
  for (const path of ['/author', '/author.html']) {
    it(`rejects an editor ${path} that serves a page instead of redirecting to the author origin`, async () => {
      await assert.rejects(
        checkEditor(
          editorConfig,
          fetchWith(
            (url) => url.host === 'pages.test' && url.pathname === path,
            () => new Response('page', { headers: ISOLATION })
          )
        ),
        new RegExp(`editor ${path.replace('.', '\\.')}.*expected a redirect to https://author\\.test, got HTTP 200`)
      );
    });

    it(`rejects an editor ${path} that redirects to the verify origin instead of AUTHOR_ORIGIN`, async () => {
      await assert.rejects(
        checkEditor(
          editorConfig,
          fetchWith(
            (url) => url.host === 'pages.test' && url.pathname === path,
            () => new Response(null, { status: 302, headers: { Location: 'https://verify.test/' } })
          )
        ),
        /redirects to https:\/\/verify\.test, expected https:\/\/author\.test/
      );
    });
  }

  it('rejects a response that carries a Location to verify but is not a redirect status', async () => {
    await assert.rejects(
      checkEditor(
        editorConfig,
        fetchWith(
          isLegacyVerify,
          () => new Response('created', { status: 201, headers: { Location: 'https://verify.test/' } })
        )
      ),
      /expected a redirect to https:\/\/verify\.test, got HTTP 201/
    );
  });

  it('accepts every redirect status, and only warns when the redirect drops the query', async () => {
    for (const status of [301, 307, 308]) {
      const result = await checkEditor(
        editorConfig,
        fetchWith(isLegacy, (_res, url) => {
          const origin = isLegacyAuthor(url) ? 'https://author.test' : 'https://verify.test';
          return new Response(null, { status, headers: { Location: `${origin}/` } });
        })
      );
      assert.deepEqual(
        result.redirects.map((r) => [r.path, r.status, r.queryPreserved]),
        [
          ['/verify', status, null],
          ['/verify/?mode=fast', status, false],
          ['/author', status, null],
          ['/author.html', status, null],
          ['/author?lang=en', status, false],
        ]
      );
      assert.equal(result.warnings.length, 2);
      assert.match(result.warnings[0], /\/verify\/\?mode=fast: the redirect dropped the query/);
      assert.match(result.warnings[1], /\/author\?lang=en: the redirect dropped the query/);
    }
  });

  it('rejects HTTP failure on the editor page', async () => {
    await assert.rejects(
      checkEditor(
        editorConfig,
        fetchWith(isEditorRoot, () => new Response(null, { status: 503 }))
      ),
      /HTTP 503/
    );
  });

  it('rejects network failure and missing or malformed editor inputs', async () => {
    await assert.rejects(
      checkEditor(editorConfig, async () => {
        throw new Error('offline');
      }),
      /offline/
    );
    await assert.rejects(checkEditor({ ...editorConfig, pagesUrl: undefined }), /PAGES_URL is required/);
    await assert.rejects(checkEditor({ ...editorConfig, verifyOrigin: '' }), /VERIFY_ORIGIN is required/);
    await assert.rejects(
      checkEditor({ ...editorConfig, verifyOrigin: 'https://verify.test/' }),
      /VERIFY_ORIGIN.*exact Origin/
    );
    await assert.rejects(checkEditor({ ...editorConfig, authorOrigin: '' }), /AUTHOR_ORIGIN is required/);
    await assert.rejects(
      checkEditor({ ...editorConfig, authorOrigin: 'https://author.test/author' }),
      /AUTHOR_ORIGIN.*exact Origin/
    );
  });
});

describe('post-deploy checks of verify and author', () => {
  for (const [app, check, config, match, csp] of [
    ['verify', checkVerify, verifyConfig, isVerifyRoot, VERIFY_CSP],
    ['author', checkAuthor, authorConfig, isAuthorRoot, AUTHOR_CSP],
  ]) {
    it(`checks only the ${app} page with a bounded request that does not follow redirects`, async () => {
      const { calls, fetchImpl } = recordingFetch();
      assert.deepEqual(await check(config, fetchImpl), { redirects: [], warnings: [] });
      assert.deepEqual(
        calls.map(([url]) => url),
        [`${config.pagesUrl}/`]
      );
      assert.equal(calls[0][1].redirect, 'error');
      assert.ok(calls[0][1].signal instanceof AbortSignal);
    });

    for (const header of ['Cross-Origin-Opener-Policy', 'Cross-Origin-Embedder-Policy', 'Content-Security-Policy']) {
      for (const invalid of [null, 'unsafe-none']) {
        if (header === 'Content-Security-Policy' && invalid !== null) continue;
        it(`rejects ${app} / with ${header}=${invalid}`, async () => {
          await assert.rejects(
            check(
              config,
              fetchWith(match, (res) => {
                if (invalid === null) res.headers.delete(header);
                else res.headers.set(header, invalid);
              })
            ),
            new RegExp(`${app} /: missing.*(COOP|COEP|CSP)`)
          );
        });
      }
    }

    it(`rejects ${app} / with a CSP that allows Turnstile`, async () => {
      await assert.rejects(
        check(
          config,
          fetchWith(match, (res) => {
            res.headers.set('Content-Security-Policy', `${csp}; frame-src https://challenges.cloudflare.com`);
          })
        ),
        new RegExp(`${app} \\/: CSP allows challenges\\.cloudflare\\.com`)
      );
    });

    it(`rejects HTTP failure on ${app} /`, async () => {
      await assert.rejects(
        check(
          config,
          fetchWith(match, () => new Response(null, { status: 503 }))
        ),
        /HTTP 503/
      );
    });

    it(`rejects a missing or non-HTTP PAGES_URL for ${app}`, async () => {
      await assert.rejects(check({ pagesUrl: undefined }), /PAGES_URL is required/);
      await assert.rejects(check({ pagesUrl: 'ftp://verify-pages.test' }), /PAGES_URL must use HTTP\(S\)/);
    });
  }
});

describe('post-deploy checks of the Worker', () => {
  it('checks signing health and every Origin with bounded requests', async () => {
    const { calls, fetchImpl } = recordingFetch();
    assert.deepEqual(await checkWorkers(workersConfig, fetchImpl), { redirects: [], warnings: [] });
    assert.deepEqual(
      calls.map(([url]) => url),
      ['https://api.test/health', 'https://api.test/api/checkpoint/sign', 'https://api.test/api/checkpoint/sign']
    );
    for (const [, init] of calls) assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(
      calls.slice(1).map(([, init]) => init.headers),
      workersConfig.origins.map((origin) => ({
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'Content-Type',
      }))
    );
  });

  for (const body of [
    { status: 'ok' },
    { status: 'ok', signing: { ok: false } },
    { status: 'error', signing: { ok: true } },
  ]) {
    it(`rejects an unhealthy signing response ${JSON.stringify(body)}`, async () => {
      await assert.rejects(
        checkWorkers(
          workersConfig,
          fetchWith(
            (url) => url.pathname === '/health',
            () => Response.json(body)
          )
        ),
        /signing is not ready/
      );
    });
  }
  for (const [checkpointStore, rejected] of [
    ['kv', false],
    ['durable-object', false],
    ['misconfigured', true],
  ]) {
    it(`${rejected ? 'rejects' : 'accepts'} the checkpoint store "${checkpointStore}"`, async () => {
      const check = checkWorkers(
        workersConfig,
        fetchWith(
          (url) => url.pathname === '/health',
          () => Response.json({ status: 'ok', signing: { ok: true }, checkpointStore })
        )
      );
      await (rejected ? assert.rejects(check, /checkpoint store is misconfigured/) : check);
    });
  }
  for (const header of [
    'Access-Control-Allow-Origin',
    'Access-Control-Allow-Methods',
    'Access-Control-Allow-Headers',
  ]) {
    it(`rejects a missing ${header} on the second Origin`, async () => {
      await assert.rejects(
        checkWorkers(
          workersConfig,
          fetchWith(
            (_url, init) => init.headers?.Origin === workersConfig.origins[1],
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
      checkWorkers(
        workersConfig,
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
    ['/health', (url) => url.pathname === '/health'],
    ['/api/checkpoint/sign', (url) => url.pathname === '/api/checkpoint/sign'],
  ]) {
    it(`rejects HTTP failure on ${label}`, async () => {
      await assert.rejects(
        checkWorkers(
          workersConfig,
          fetchWith(match, () => new Response(null, { status: 503 }))
        ),
        /HTTP 503/
      );
    });
  }
  describe('with origins that the Worker must not allow (#845)', () => {
    const DENIED = 'https://other-environment.test';
    const config = { ...workersConfig, deniedOrigins: [DENIED] };
    const toDenied = (_url, init) => init.headers?.Origin === DENIED;

    it('passes when the preflight of a denied Origin carries no Access-Control-Allow-Origin', async () => {
      const denied = [];
      const result = await checkWorkers(
        config,
        fetchWith(toDenied, (res, url, init) => {
          denied.push([url.pathname, init.method]);
          res.headers.delete('Access-Control-Allow-Origin');
        })
      );

      assert.deepEqual(result, { redirects: [], warnings: [] });
      assert.deepEqual(denied, [['/api/checkpoint/sign', 'OPTIONS']]);
    });

    for (const allowed of [DENIED, '*']) {
      it(`rejects a Worker that answers a denied Origin with Access-Control-Allow-Origin: ${allowed}`, async () => {
        await assert.rejects(
          checkWorkers(
            config,
            fetchWith(toDenied, (res) => {
              res.headers.set('Access-Control-Allow-Origin', allowed);
            })
          ),
          /CORS: https:\/\/other-environment\.test must not be allowed/
        );
      });
    }

    it('does not take a failed request for a denied Origin as proof that it is denied', async () => {
      await assert.rejects(
        checkWorkers(
          config,
          fetchWith(toDenied, () => new Response(null, { status: 503 }))
        ),
        /HTTP 503/
      );
    });

    it('rejects an inexact denied Origin, which would look denied only because no browser sends it', async () => {
      await assert.rejects(checkWorkers({ ...config, deniedOrigins: [`${DENIED}/`] }), /exact Origin/);
    });
  });
  it('rejects malformed health JSON, a missing API_URL and an empty or inexact Origin list', async () => {
    await assert.rejects(
      checkWorkers(
        workersConfig,
        fetchWith(
          (url) => url.pathname === '/health',
          () => new Response('not-json')
        )
      ),
      SyntaxError
    );
    await assert.rejects(checkWorkers({ ...workersConfig, apiUrl: undefined }), /API_URL is required/);
    await assert.rejects(checkWorkers({ ...workersConfig, origins: [] }), /Origin/);
    await assert.rejects(checkWorkers({ ...workersConfig, origins: ['https://pages.test/'] }), /exact Origin/);
  });
});

describe('checkApp selects the checks by CHECK_APP', () => {
  for (const app of APPS) {
    it(`runs only the ${app} checks, given only the environment variables that ${app} needs`, async () => {
      const { calls, fetchImpl } = recordingFetch();
      const result = await checkApp(APP_ENV[app], fetchImpl);
      assert.equal(result.app, app);
      assert.ok(calls.length > 0, `${app} の検査が要求を 1 つも出していない`);
      assert.deepEqual(
        [...new Set(calls.map(([url]) => new URL(url).host))],
        [APP_HOSTS[app]],
        `${app} の検査が他のアプリの配信先へ要求した`
      );
    });
  }

  it('rejects a missing or unknown CHECK_APP without sending any request', async () => {
    for (const app of [undefined, '', 'Editor', 'pages', 'constructor']) {
      const { calls, fetchImpl } = recordingFetch();
      await assert.rejects(checkApp({ ...APP_ENV.editor, CHECK_APP: app }, fetchImpl), /CHECK_APP must be one of/);
      assert.deepEqual(calls, []);
    }
  });

  it('checks the Origins of CHECK_DENIED_ORIGINS as denied ones', async () => {
    const env = { ...APP_ENV.workers, CHECK_DENIED_ORIGINS: 'https://staging.test, https://production.test' };
    const denied = ['https://staging.test', 'https://production.test'];
    const rejecting = fetchWith(
      (_url, init) => denied.includes(init.headers?.Origin),
      (res) => res.headers.delete('Access-Control-Allow-Origin')
    );

    await assert.doesNotReject(checkApp(env, rejecting));
    // 既定の応答はどの Origin も許すので、渡した Origin を見ていれば落ちる
    await assert.rejects(checkApp(env, recordingFetch().fetchImpl), /https:\/\/staging\.test must not be allowed/);
  });

  it('sends no extra preflight when CHECK_DENIED_ORIGINS is empty, as for staging and production', async () => {
    const { calls, fetchImpl } = recordingFetch();
    await checkApp({ ...APP_ENV.workers, CHECK_DENIED_ORIGINS: '' }, fetchImpl);
    assert.deepEqual(
      calls.slice(1).map(([, init]) => init.headers.Origin),
      workersConfig.origins
    );
  });

  it('requires the variables of the selected app', async () => {
    await assert.rejects(checkApp({ CHECK_APP: 'verify' }), /PAGES_URL is required/);
    await assert.rejects(checkApp({ CHECK_APP: 'editor', PAGES_URL: editorConfig.pagesUrl }), /VERIFY_ORIGIN/);
    await assert.rejects(checkApp({ CHECK_APP: 'workers', API_URL: workersConfig.apiUrl }), /Origin/);
  });
});

/** CLI を子プロセスで起こし、終了コードと標準出力を返す */
function runCli(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/post-deploy-check.mjs'], {
      env: { PATH: process.env.PATH, GITHUB_ACTIONS: 'true', ...env },
      stdio: 'pipe',
    });
    let out = '';
    child.stdout.on('data', (chunk) => {
      out += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ exit: code, stdout: out }));
  });
}

it('CLI checks the app named by CHECK_APP, exits nonzero for each failed check of that app, and zero when it is healthy', async (t) => {
  let failure = '';
  const headers = (res, url = '/') => {
    if (failure !== 'headers') res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    const shared = url.startsWith('/runner/');
    res.setHeader(
      'Cross-Origin-Embedder-Policy',
      shared || url.startsWith('/seb/') ? 'require-corp' : 'credentialless'
    );
    if (shared) res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'");
  };
  const editor = createServer((req, res) => {
    if (req.url?.startsWith('/verify')) {
      if (failure === 'redirect') {
        headers(res);
        res.end('page');
      } else res.writeHead(302, { Location: `${verifyBase}/` }).end();
    } else if (req.url?.startsWith('/author')) {
      if (failure === 'author-redirect') {
        headers(res);
        res.end('page');
      } else res.writeHead(302, { Location: `${authorBase}/${new URL(req.url, 'http://x').search}` }).end();
    } else {
      headers(res, req.url);
      res.end('page');
    }
  });
  const verify = createServer((_req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    if (failure !== 'verify-csp') res.setHeader('Content-Security-Policy', "default-src 'self'");
    res.end('verify');
  });
  const author = createServer((_req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
    res.setHeader(
      'Content-Security-Policy',
      failure === 'author-csp'
        ? "default-src 'self'; frame-src https://challenges.cloudflare.com"
        : "default-src 'self'"
    );
    res.end('author');
  });
  const workers = createServer((req, res) => {
    if (req.url === '/health') {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ status: 'ok', signing: { ok: failure !== 'health' } }));
    } else if (req.method === 'OPTIONS') {
      if (failure !== 'cors') res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
      res.setHeader('Access-Control-Allow-Methods', 'POST');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      res.writeHead(204).end();
    } else res.writeHead(404).end();
  });
  const servers = [editor, verify, author, workers];
  t.after(() => Promise.all(servers.map((s) => new Promise((resolve) => s.close(resolve)))));
  await Promise.all(servers.map((s) => new Promise((resolve) => s.listen(0, '127.0.0.1', resolve))));
  const base = `http://127.0.0.1:${editor.address().port}`;
  const verifyBase = `http://127.0.0.1:${verify.address().port}`;
  const authorBase = `http://127.0.0.1:${author.address().port}`;
  const apiBase = `http://127.0.0.1:${workers.address().port}`;
  const env = {
    editor: { PAGES_URL: base, VERIFY_ORIGIN: verifyBase, AUTHOR_ORIGIN: authorBase },
    verify: { PAGES_URL: verifyBase },
    author: { PAGES_URL: authorBase },
    workers: { API_URL: apiBase, CHECK_ORIGINS: base },
  };
  const failures = {
    editor: ['headers', 'redirect', 'author-redirect'],
    verify: ['verify-csp'],
    author: ['author-csp'],
    workers: ['health', 'cors'],
  };
  for (const app of APPS) {
    for (failure of ['', ...failures[app]]) {
      const { exit, stdout } = await runCli({ CHECK_APP: app, ...env[app] });
      assert.equal(exit, failure ? 1 : 0, `${app}: ${failure || 'healthy'}`);
      if (!failure) assert.match(stdout, new RegExp(`Post-deploy checks passed for ${app} `));
    }
    // 他のアプリの壊れ方では、このアプリの検査は落ちない
    for (failure of Object.entries(failures).flatMap(([other, list]) => (other === app ? [] : list))) {
      const { exit } = await runCli({ CHECK_APP: app, ...env[app] });
      assert.equal(exit, 0, `${app} の検査が ${failure} で落ちた`);
    }
  }

  // editor は転送の結果と、query が落ちたことの warning (GitHub Actions の注記の形) をログに出す
  failure = '';
  const { stdout } = await runCli({ CHECK_APP: 'editor', ...env.editor });
  assert.match(stdout, /editor \/verify\/\?mode=fast -> 302 http:\/\/127\.0\.0\.1:\d+\/ \(query dropped\)/);
  assert.match(
    stdout,
    /::warning title=post-deploy-check::editor \/verify\/\?mode=fast: the redirect dropped the query/
  );
  assert.match(stdout, /editor \/author\.html -> 302 http:\/\/127\.0\.0\.1:\d+\//);
  assert.match(stdout, /editor \/author\?lang=en -> 302 http:\/\/127\.0\.0\.1:\d+\/\?lang=en \(query preserved\)/);

  // CHECK_APP が無ければ、どの検査もせずに落ちる
  const missing = await runCli(env.editor);
  assert.equal(missing.exit, 1);
});
