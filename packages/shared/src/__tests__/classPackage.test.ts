import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it } from 'vitest';
import {
  EXAM_BUNDLE_SCHEMA,
  CLASS_PACKAGE_SCHEMA,
  ClassMaterialsError,
  checkClassMaterials,
  MAX_CLASS_MATERIALS_TOTAL_BYTES,
  parseClassPackage,
  parseClassPolicy,
  encodeClassPackage,
  CLASS_POLICY_PRESETS,
  readClassPackage,
} from '../exam/index.js';
import type { ClassPackage, ClassPolicy } from '../types/exam.js';

// 5 MiB の教材の Base64 化と SHA-256 は重く、カバレッジ付きで混んだマシンでは既定の 5 秒を超える (#1302)
const BOUNDARY_TEST_TIMEOUT_MS = 30_000;

function samplePackage(): ClassPackage {
  return {
    schema: CLASS_PACKAGE_SCHEMA,
    classId: '2026-algo-week3',
    allowed: { languages: ['c', 'python'] },
    bundle: {
      schema: EXAM_BUNDLE_SCHEMA,
      problems: [
        {
          problemId: 'p1',
          statement: '# 問題1\n和を出力せよ。',
          starter: { filename: 'p1.c', language: 'c', content: '/* TODO */\n' },
        },
        { problemId: 'p2', statement: '# 問題2\n積を出力せよ。' },
      ],
    },
  };
}

describe('parseClassPackage', () => {
  it('accepts a well-formed class package and preserves the bundle', () => {
    const pkg = parseClassPackage(samplePackage());
    expect(pkg?.classId).toBe('2026-algo-week3');
    expect(pkg?.bundle.problems).toHaveLength(2);
    expect(pkg?.bundle.problems[0]?.starter?.filename).toBe('p1.c');
  });

  it('rejects a payload without the class schema', () => {
    const bad = { ...samplePackage(), schema: 'tcexam-exam/1' };
    expect(parseClassPackage(bad)).toBeNull();
  });

  it('rejects a missing or empty classId', () => {
    expect(parseClassPackage({ ...samplePackage(), classId: '' })).toBeNull();
    const { classId: _omit, ...noId } = samplePackage();
    expect(parseClassPackage(noId)).toBeNull();
  });

  it('rejects empty or malformed allowed languages', () => {
    expect(parseClassPackage({ ...samplePackage(), allowed: { languages: [] } })).toBeNull();
    expect(parseClassPackage({ ...samplePackage(), allowed: { languages: [1] } })).toBeNull();
  });

  it('rejects an invalid bundle (delegates structure to parseExamBundle)', () => {
    expect(parseClassPackage({ ...samplePackage(), bundle: { schema: EXAM_BUNDLE_SCHEMA, problems: [] } })).toBeNull();
    expect(
      parseClassPackage({ ...samplePackage(), bundle: { problems: [{ problemId: 'p1', statement: 'x' }] } })
    ).toBeNull();
  });

  it('rejects a non-object input', () => {
    expect(parseClassPackage(null)).toBeNull();
    expect(parseClassPackage('tcclass')).toBeNull();
  });
});

// #645: 教員が決める方針 (policy)。無い旧ファイルは従来どおり読み、ある場合は 3 つとも boolean で必須。
describe('parseClassPackage policy', () => {
  const TAKE_HOME: ClassPolicy = { screenshots: false, fullscreenTracking: false, preExportBestEffort: false };

  it('reads a package without a policy as before and leaves the policy absent', () => {
    const pkg = parseClassPackage(samplePackage());
    expect(pkg).not.toBeNull();
    expect(pkg!.policy).toBeUndefined();
    expect('policy' in pkg!).toBe(false);
  });

  it('carries an explicit policy with all three booleans', () => {
    expect(parseClassPackage({ ...samplePackage(), policy: TAKE_HOME })?.policy).toEqual(TAKE_HOME);
  });

  it.each(['screenshots', 'fullscreenTracking', 'preExportBestEffort'] as const)(
    'rejects a partial policy missing %s instead of filling it in',
    (key) => {
      const { [key]: _omit, ...partial } = TAKE_HOME;
      expect(parseClassPackage({ ...samplePackage(), policy: partial })).toBeNull();
    }
  );

  it.each([
    ['a string', 'false'],
    ['a number', 0],
    ['null', null],
  ])('rejects a policy value given as %s instead of coercing it', (_label, value) => {
    expect(parseClassPackage({ ...samplePackage(), policy: { ...TAKE_HOME, screenshots: value } })).toBeNull();
  });

  it.each([
    ['null', null],
    ['an array', [false, false, false]],
    ['a string', 'take-home'],
    ['an empty object', {}],
  ])('rejects a policy that is %s', (_label, policy) => {
    expect(parseClassPackage({ ...samplePackage(), policy })).toBeNull();
  });

  it('keeps only the three known keys of a policy', () => {
    const parsed = parseClassPackage({ ...samplePackage(), policy: { ...TAKE_HOME, extra: true } });
    expect(parsed?.policy).toEqual(TAKE_HOME);
  });
});

describe('parseClassPolicy', () => {
  it('returns the policy for three booleans and null for anything else', () => {
    const policy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    expect(parseClassPolicy(policy)).toEqual(policy);
    expect(parseClassPolicy({ screenshots: true, fullscreenTracking: true })).toBeNull();
  });
});

describe('CLASS_POLICY_PRESETS', () => {
  it('pins the policy values that /author writes into a .tcclass for each preset', () => {
    expect(CLASS_POLICY_PRESETS.classroom).toEqual({
      screenshots: true,
      fullscreenTracking: true,
      preExportBestEffort: true,
    });
    expect(CLASS_POLICY_PRESETS['take-home']).toEqual({
      screenshots: false,
      fullscreenTracking: false,
      preExportBestEffort: false,
    });
  });
});

describe('encodeClassPackage', () => {
  it('round-trips through parse preserving classId, languages, and problems', () => {
    const parsed = parseClassPackage(JSON.parse(encodeClassPackage(samplePackage())));
    expect(parsed).not.toBeNull();
    expect(parsed!.classId).toBe(samplePackage().classId);
    expect(parsed!.allowed.languages).toEqual(['c', 'python']);
    expect(parsed!.bundle.problems[0]).toEqual(samplePackage().bundle.problems[0]);
  });

  it('writes no policy key for a package without a policy (same bytes as before #645)', () => {
    expect(JSON.parse(encodeClassPackage(samplePackage()))).not.toHaveProperty('policy');
  });

  it('round-trips an explicit policy through parse', () => {
    const policy: ClassPolicy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    const parsed = parseClassPackage(JSON.parse(encodeClassPackage({ ...samplePackage(), policy })));
    expect(parsed?.policy).toEqual(policy);
  });

  it('writes the policy keys in a fixed order regardless of the input order', () => {
    const shuffled = { preExportBestEffort: false, screenshots: false, fullscreenTracking: true } as ClassPolicy;
    const encoded = JSON.parse(encodeClassPackage({ ...samplePackage(), policy: shuffled }));
    expect(Object.keys(encoded.policy)).toEqual(['screenshots', 'fullscreenTracking', 'preExportBestEffort']);
    expect(Object.keys(encoded)).toEqual(['schema', 'classId', 'allowed', 'policy', 'bundle']);
  });

  it('normalizes CRLF in the bundle to LF (stable distribution bytes)', () => {
    const crlf = samplePackage();
    crlf.bundle.problems[0]!.statement = '# 問題1\r\n和を出力せよ。';
    expect(encodeClassPackage(crlf)).toBe(encodeClassPackage(samplePackage()));
  });
});

// ============================================================================
// 教材ファイル入りの配布物 tcclass/2 (ADR-0715 / #1256)
// ============================================================================

const utf8 = (text: string) => new TextEncoder().encode(text);
const sha256Hex = (bytes: Uint8Array) => bytesToHex(sha256(bytes));
/** Node の Buffer で標準の Base64 にする (被検体の符号化と独立に作る) */
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

/** 教材を 1 件以上持つ配布物の JSON を、被検体の書き手を通さずに組み立てる */
function withMaterials(materials: unknown[], overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const { schema: _schema, ...rest } = samplePackage();
  return { schema: 'tcclass/2', ...rest, materials, ...overrides };
}

function material(problemId: string, path: string, bytes: Uint8Array) {
  return { problemId, path, base64: toBase64(bytes), sha256: sha256Hex(bytes) };
}

/** 読み手が断った理由を `コード:問題:パス` の形で返す */
function rejected(input: unknown): string[] | string {
  const result = readClassPackage(input);
  if (result.ok) return 'accepted';
  if (result.reason !== 'invalid-materials') return result.reason;
  return result.issues.map(({ code, problemId, path }) => `${code}:${problemId}:${path ?? ''}`);
}

describe('encodeClassPackage without materials (#1256)', () => {
  // 教材を足す前 (8f777c5) の書き手の出力をそのまま固定する。教材の無い配布物は 1 バイトも変えない (受け入れ条件 2)
  const BEFORE_1256 = [
    '{',
    '  "schema": "tcclass/1",',
    '  "classId": "2026-algo-week3",',
    '  "allowed": {',
    '    "languages": [',
    '      "c",',
    '      "python"',
    '    ]',
    '  },',
    '  "policy": {',
    '    "screenshots": false,',
    '    "fullscreenTracking": false,',
    '    "preExportBestEffort": false',
    '  },',
    '  "bundle": {',
    '    "problems": [',
    '      {',
    '        "examples": [',
    '          {',
    '            "name": "例1",',
    '            "stdin": "3 5\\n",',
    '            "stdout": "8\\n"',
    '          }',
    '        ],',
    '        "problemId": "p1",',
    '        "starter": {',
    '          "content": "/* TODO */\\n",',
    '          "filename": "p1.c",',
    '          "language": "c"',
    '        },',
    '        "statement": "# 問題1\\n和を出力せよ。"',
    '      },',
    '      {',
    '        "problemId": "p2",',
    '        "statement": "# 問題2\\n積を出力せよ。"',
    '      }',
    '    ],',
    '    "schema": "tcexam-exam/1"',
    '  }',
    '}',
  ].join('\n');

  function pinnedInput(): ClassPackage {
    const pkg = samplePackage();
    pkg.policy = { screenshots: false, fullscreenTracking: false, preExportBestEffort: false };
    pkg.bundle.problems[0]!.statement = '# 問題1\r\n和を出力せよ。';
    pkg.bundle.problems[0]!.examples = [{ name: '例1', stdin: '3 5\n', stdout: '8\n' }];
    return pkg;
  }

  it('writes exactly the bytes it wrote before materials existed', () => {
    expect(encodeClassPackage(pinnedInput())).toBe(BEFORE_1256);
  });

  it('writes the same tcclass/1 bytes when given an empty list of materials', () => {
    expect(encodeClassPackage({ ...pinnedInput(), materials: [] })).toBe(BEFORE_1256);
  });
});

describe('encodeClassPackage with materials (#1256)', () => {
  const INPUT = utf8('10\n20\n30\n');

  it('writes tcclass/2 for a problem with input.txt and reads the same bytes back', () => {
    const encoded = encodeClassPackage({
      ...samplePackage(),
      materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }],
    });
    const result = readClassPackage(JSON.parse(encoded));
    if (!result.ok || result.package.schema !== 'tcclass/2')
      throw new Error(`not read back: ${JSON.stringify(result)}`);
    expect([JSON.parse(encoded).schema, result.package.materials]).toEqual([
      'tcclass/2',
      [{ problemId: 'p1', path: 'input.txt', bytes: INPUT, sha256: sha256Hex(INPUT) }],
    ]);
  });

  it('writes the materials after the bundle, each as problemId, path, base64 and sha256', () => {
    const encoded = JSON.parse(
      encodeClassPackage({ ...samplePackage(), materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }] })
    );
    expect([Object.keys(encoded), encoded.materials]).toEqual([
      ['schema', 'classId', 'allowed', 'bundle', 'materials'],
      [{ problemId: 'p1', path: 'input.txt', base64: 'MTAKMjAKMzAK', sha256: sha256Hex(INPUT) }],
    ]);
  });

  it('orders the materials by the problem order of the bundle, then by path in UTF-16 code unit order', () => {
    const bytes = utf8('x');
    const encoded = JSON.parse(
      encodeClassPackage({
        ...samplePackage(),
        materials: [
          { problemId: 'p2', path: 'a.txt', bytes },
          { problemId: 'p1', path: 'b.txt', bytes },
          { problemId: 'p1', path: 'Z.txt', bytes: utf8('y') },
          { problemId: 'p1', path: 'a.txt', bytes },
        ],
      })
    ) as { materials: { problemId: string; path: string }[] };
    expect(encoded.materials.map(({ problemId, path }) => `${problemId}/${path}`)).toEqual([
      'p1/Z.txt',
      'p1/a.txt',
      'p1/b.txt',
      'p2/a.txt',
    ]);
  });

  it('round-trips a Japanese name, binary bytes and an empty file unchanged', () => {
    const binary = Uint8Array.from({ length: 256 }, (_, i) => i);
    // 書き手の並び (問題の順 → path の昇順) のとおりに渡す
    const materials = [
      { problemId: 'p1', path: 'image.bin', bytes: binary },
      { problemId: 'p1', path: 'データ.txt', bytes: utf8('日本語\n') },
      { problemId: 'p2', path: 'empty.txt', bytes: new Uint8Array(0) },
    ];
    const result = readClassPackage(JSON.parse(encodeClassPackage({ ...samplePackage(), materials })));
    if (!result.ok || result.package.schema !== 'tcclass/2') throw new Error('not read back');
    expect(result.package.materials.map(({ problemId, path, bytes }) => ({ problemId, path, bytes }))).toEqual(
      materials
    );
  });

  it(
    'accepts materials that total exactly 5 MiB and refuses to write one byte more',
    () => {
      const exact = [
        { problemId: 'p1', path: 'a.bin', bytes: new Uint8Array(MAX_CLASS_MATERIALS_TOTAL_BYTES - 1) },
        { problemId: 'p2', path: 'b.bin', bytes: new Uint8Array(1) },
      ];
      const over = [...exact, { problemId: 'p2', path: 'c.bin', bytes: new Uint8Array(1) }];
      const read = readClassPackage(JSON.parse(encodeClassPackage({ ...samplePackage(), materials: exact })));
      expect([MAX_CLASS_MATERIALS_TOTAL_BYTES, read.ok]).toEqual([5_242_880, true]);
      expect(() => encodeClassPackage({ ...samplePackage(), materials: over })).toThrow(ClassMaterialsError);
    },
    BOUNDARY_TEST_TIMEOUT_MS
  );

  it('refuses to write a material that breaks the rules instead of dropping it', () => {
    const write = () =>
      encodeClassPackage({ ...samplePackage(), materials: [{ problemId: 'p1', path: 'main.c', bytes: INPUT }] });
    expect(write).toThrow(ClassMaterialsError);
    try {
      write();
    } catch (error) {
      expect((error as ClassMaterialsError).issues).toEqual([
        { code: 'reserved-name', problemId: 'p1', path: 'main.c' },
      ]);
    }
  });
});

describe('readClassPackage (#1256)', () => {
  const INPUT = utf8('10\n20\n30\n');

  it('reads a tcclass/1 package as before, without materials', () => {
    const result = readClassPackage(samplePackage());
    expect(result).toEqual({ ok: true, package: samplePackage() });
  });

  it('reports tcclass/5 as a newer version, naming the schema it claims', () => {
    expect(readClassPackage(withMaterials([material('p1', 'input.txt', INPUT)], { schema: 'tcclass/5' }))).toEqual({
      ok: false,
      reason: 'newer-version',
      schema: 'tcclass/5',
    });
  });

  it.each([
    ['a tcclass/1 package with materials', { ...samplePackage(), materials: [material('p1', 'input.txt', INPUT)] }],
    ['a tcclass/1 package with an empty materials list', { ...samplePackage(), materials: [] }],
    ['a tcclass/2 package without materials', withMaterials([], { materials: undefined })],
    ['a tcclass/2 package with an empty materials list', withMaterials([])],
    ['a tcclass/2 package whose materials is not a list', withMaterials([], { materials: {} })],
    ['a material without base64', withMaterials([{ problemId: 'p1', path: 'a.txt', sha256: sha256Hex(INPUT) }])],
    ['a material whose sha256 is not a string', withMaterials([{ ...material('p1', 'a.txt', INPUT), sha256: 1 }])],
    ['a material with an empty problemId', withMaterials([material('', 'a.txt', INPUT)])],
    ['an unknown schema', { ...samplePackage(), schema: 'tcclass/0' }],
    ['a tcclass/2 package with a broken bundle', withMaterials([material('p1', 'a.txt', INPUT)], { bundle: {} })],
  ])('reports %s as an invalid structure', (_label, input) => {
    const json = JSON.parse(JSON.stringify(input));
    expect(readClassPackage(json)).toEqual({ ok: false, reason: 'invalid-structure' });
  });

  it.each([
    ['/etc/input.txt', 'absolute-path'],
    ['../input.txt', 'dot-segment'],
    ['data\\input.txt', 'backslash'],
    ['main.c', 'reserved-name'],
    ['.typedcode-clang', 'reserved-name'],
    ['output/input.txt', 'output-conflict'],
    ['output', 'output-conflict'],
    ['', 'empty-path'],
    ['a\u0007.txt', 'invalid-character'],
  ])('refuses the material path %j as %s', (path, code) => {
    expect(rejected(withMaterials([material('p1', path, INPUT)]))).toEqual([`${code}:p1:${path}`]);
  });

  it('refuses a second material of the same problem whose path differs only in case', () => {
    expect(rejected(withMaterials([material('p1', 'input.txt', INPUT), material('p1', 'INPUT.txt', INPUT)]))).toEqual([
      'duplicate-path:p1:INPUT.txt',
    ]);
  });

  it('accepts the same path in two different problems', () => {
    expect(rejected(withMaterials([material('p1', 'input.txt', INPUT), material('p2', 'input.txt', INPUT)]))).toBe(
      'accepted'
    );
  });

  it('refuses a path that is not written in NFC', () => {
    const nfd = 'データ.txt'.normalize('NFD');
    expect(rejected(withMaterials([material('p1', nfd, INPUT)]))).toEqual([`path-not-normalized:p1:${nfd}`]);
  });

  it('refuses a material for a problem that is not in the bundle', () => {
    expect(rejected(withMaterials([material('p9', 'input.txt', INPUT)]))).toEqual(['unknown-problem:p9:input.txt']);
  });

  it('refuses more than 32 materials for one problem', () => {
    const many = Array.from({ length: 33 }, (_, i) => material('p1', `f${i}.txt`, INPUT));
    expect([rejected(withMaterials(many.slice(0, 32))), rejected(withMaterials(many))]).toEqual([
      'accepted',
      ['too-many-files:p1:'],
    ]);
  });

  it('refuses a material whose sha256 does not match its bytes', () => {
    const tampered = { ...material('p1', 'input.txt', INPUT), sha256: sha256Hex(utf8('10\n20\n31\n')) };
    expect(rejected(withMaterials([tampered]))).toEqual(['sha256-mismatch:p1:input.txt']);
  });

  it('refuses a sha256 written in upper case hex', () => {
    const upper = { ...material('p1', 'input.txt', INPUT), sha256: sha256Hex(INPUT).toUpperCase() };
    expect(rejected(withMaterials([upper]))).toEqual(['sha256-mismatch:p1:input.txt']);
  });

  it.each([
    ['characters outside the alphabet', 'MTAK*jAKMzAK'],
    ['a missing padding', 'MTAKMjAKMzA'],
    ['a line break', 'MTAK\nMjAKMzAK'],
    ['a URL-safe alphabet', '-_-_'],
    ['non-zero leftover bits', 'MTB='],
  ])('refuses base64 with %s', (_label, base64) => {
    const broken = { ...material('p1', 'input.txt', INPUT), base64 };
    expect(rejected(withMaterials([broken]))).toEqual(['invalid-base64:p1:input.txt']);
  });

  it('reports every broken material, not only the first', () => {
    expect(
      rejected(
        withMaterials([material('p1', '../a', INPUT), material('p9', 'b', INPUT), material('p2', 'main.cpp', INPUT)])
      )
    ).toEqual(['unknown-problem:p9:b', 'dot-segment:p1:../a', 'reserved-name:p2:main.cpp']);
  });

  it(
    'accepts materials totalling exactly 5 MiB and refuses one byte more',
    () => {
      const exact = withMaterials([material('p1', 'a.bin', new Uint8Array(MAX_CLASS_MATERIALS_TOTAL_BYTES))]);
      const over = withMaterials([
        material('p1', 'a.bin', new Uint8Array(MAX_CLASS_MATERIALS_TOTAL_BYTES)),
        material('p2', 'b.bin', new Uint8Array(1)),
      ]);
      expect([rejected(exact), rejected(over)]).toEqual(['accepted', ['materials-too-large:p1:a.bin']]);
    },
    BOUNDARY_TEST_TIMEOUT_MS
  );

  it('checks the total size from the Base64 length before decoding anything', () => {
    // 文字数は 5 MiB + 3 バイト分で、中身は Base64 として読めない。復号していたら invalid-base64 になる
    const length = ((MAX_CLASS_MATERIALS_TOTAL_BYTES + 3) / 3) * 4;
    const huge = { problemId: 'p1', path: 'a.bin', base64: '*'.repeat(length), sha256: '0'.repeat(64) };
    expect(rejected(withMaterials([huge]))).toEqual(['materials-too-large:p1:a.bin']);
  });
});

describe('parseClassPackage for a package with materials (#1256)', () => {
  it('refuses a valid tcclass/2 package, so that a reader that cannot keep materials never drops them silently', () => {
    const encoded = encodeClassPackage({
      ...samplePackage(),
      materials: [{ problemId: 'p1', path: 'input.txt', bytes: utf8('10\n') }],
    });
    expect([readClassPackage(JSON.parse(encoded)).ok, parseClassPackage(JSON.parse(encoded))]).toEqual([true, null]);
  });
});

describe('checkClassMaterials (#1256)', () => {
  it('names the largest material when the total is over the limit', () => {
    expect(
      checkClassMaterials(
        [
          { problemId: 'p1', path: 'small', size: 1 },
          { problemId: 'p2', path: 'large', size: MAX_CLASS_MATERIALS_TOTAL_BYTES },
        ],
        ['p1', 'p2']
      )
    ).toEqual([{ code: 'materials-too-large', problemId: 'p2', path: 'large' }]);
  });

  it('returns no issue for an empty list', () => {
    expect(checkClassMaterials([], ['p1'])).toEqual([]);
  });
});

// ============================================================================
// 入力の補助の指定を持つ配布物 tcclass/3 (ADR-1315 / #1315)
// ============================================================================

describe('typing aids in a class package (#1315)', () => {
  const ASSIST = { completion: false, brackets: true, indent: false };
  const INPUT = utf8('10\n');

  /** 指定を持つ配布物の JSON を、被検体の書き手を通さずに組み立てる */
  const withAssist = (overrides: Record<string, unknown> = {}) => ({
    ...samplePackage(),
    schema: 'tcclass/3',
    assist: ASSIST,
    ...overrides,
  });

  it('writes a setting as tcclass/3 after the policy, with a fixed key order, and reads it back', () => {
    const policy: ClassPolicy = { screenshots: false, fullscreenTracking: false, preExportBestEffort: false };
    const encoded = encodeClassPackage({
      ...samplePackage(),
      policy,
      assist: { indent: false, completion: false, brackets: true },
    });
    const json = JSON.parse(encoded);
    expect([Object.keys(json), Object.keys(json.assist)]).toEqual([
      ['schema', 'classId', 'allowed', 'policy', 'assist', 'bundle'],
      ['completion', 'brackets', 'indent'],
    ]);
    expect(readClassPackage(json)).toEqual({
      ok: true,
      package: { ...samplePackage(), schema: 'tcclass/3', policy, assist: ASSIST },
    });
  });

  it('carries the setting and the materials together', () => {
    const encoded = encodeClassPackage({
      ...samplePackage(),
      assist: ASSIST,
      materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }],
    });
    expect(readClassPackage(JSON.parse(encoded))).toEqual({
      ok: true,
      package: {
        ...samplePackage(),
        schema: 'tcclass/3',
        assist: ASSIST,
        materials: [{ problemId: 'p1', path: 'input.txt', bytes: INPUT, sha256: sha256Hex(INPUT) }],
      },
    });
  });

  it('checks the materials of a tcclass/3 package by the same rules', () => {
    expect(rejected(withAssist({ materials: [material('p1', '../a.txt', INPUT)] }))).toEqual([
      'dot-segment:p1:../a.txt',
    ]);
  });

  it.each([
    ['without the setting', { assist: undefined }],
    ['whose setting is null', { assist: null }],
    ['whose setting is a list', { assist: [false, true, false] }],
    ['whose setting lacks completion', { assist: { brackets: true, indent: true } }],
    ['whose setting lacks brackets', { assist: { completion: true, indent: true } }],
    ['whose setting lacks indent', { assist: { completion: true, brackets: true } }],
    ['with a string instead of a boolean', { assist: { ...ASSIST, completion: 'false' } }],
    ['with a number instead of a boolean', { assist: { ...ASSIST, brackets: 0 } }],
    ['with null instead of a boolean', { assist: { ...ASSIST, indent: null } }],
    ['with an empty list of materials', { materials: [] }],
  ])('refuses a tcclass/3 package %s', (_label, overrides) => {
    expect(rejected(JSON.parse(JSON.stringify(withAssist(overrides))))).toBe('invalid-structure');
  });

  it.each([
    ['tcclass/1', { schema: 'tcclass/1' }],
    ['tcclass/2', { schema: 'tcclass/2', materials: [material('p1', 'input.txt', INPUT)] }],
  ])('refuses a setting in a %s package instead of ignoring it', (_label, overrides) => {
    expect(rejected(withAssist(overrides))).toBe('invalid-structure');
  });

  it('is not opened by a reader that only knows tcclass/1', () => {
    expect(parseClassPackage(withAssist())).toBeNull();
  });
});

// ============================================================================
// SEB の指定を持つ配布物 tcclass/4 (ADR-1051 / #1051)
// ============================================================================

describe('Safe Exam Browser in a class package (#1051)', () => {
  const KEY_A = 'a'.repeat(64);
  const KEY_B = '0123456789abcdef'.repeat(4);
  const ASSIST = { completion: false, brackets: true, indent: false };
  const INPUT = utf8('10\n');

  /** 指定を持つ配布物の JSON を、被検体の書き手を通さずに組み立てる */
  const withSeb = (overrides: Record<string, unknown> = {}) => ({
    ...samplePackage(),
    schema: 'tcclass/4',
    seb: { configKeys: [KEY_A] },
    ...overrides,
  });

  it('writes the Config Keys as tcclass/4 after the typing aids, in the given order, and reads them back', () => {
    const policy: ClassPolicy = { screenshots: true, fullscreenTracking: true, preExportBestEffort: true };
    const seb = { configKeys: [KEY_B, KEY_A] };
    const materials = [{ problemId: 'p1', path: 'input.txt', bytes: INPUT }];
    const json = JSON.parse(encodeClassPackage({ ...samplePackage(), policy, seb, assist: ASSIST, materials }));
    expect(Object.keys(json)).toEqual([
      'schema',
      'classId',
      'allowed',
      'policy',
      'assist',
      'seb',
      'bundle',
      'materials',
    ]);
    expect(readClassPackage(json)).toEqual({
      ok: true,
      package: {
        ...samplePackage(),
        schema: 'tcclass/4',
        policy,
        assist: ASSIST,
        seb,
        materials: [{ ...materials[0], sha256: sha256Hex(INPUT) }],
      },
    });
  });

  it('needs neither the typing aids nor the materials', () => {
    const encoded = encodeClassPackage({ ...samplePackage(), seb: { configKeys: [KEY_A] } });
    expect(readClassPackage(JSON.parse(encoded))).toEqual({
      ok: true,
      package: { ...samplePackage(), schema: 'tcclass/4', seb: { configKeys: [KEY_A] } },
    });
  });

  it('checks the materials of a tcclass/4 package by the same rules', () => {
    expect(rejected(withSeb({ materials: [material('p1', '../a.txt', INPUT)] }))).toEqual(['dot-segment:p1:../a.txt']);
  });

  const nineKeys = Array.from({ length: 9 }, (_, i) => String(i).repeat(64));
  const badSettings: [string, unknown][] = [
    ['is missing', undefined],
    ['is null', null],
    ['is a list', [KEY_A]],
    ['has no Config Keys', {}],
    ['has an empty list of Config Keys', { configKeys: [] }],
    ['has more than 8 Config Keys', { configKeys: nineKeys }],
    ['has an uppercase Config Key', { configKeys: ['A'.repeat(64)] }],
    ['has a short Config Key', { configKeys: ['a'.repeat(63)] }],
    ['has a Config Key that is not a string', { configKeys: [KEY_A, 1] }],
    ['repeats a Config Key', { configKeys: [KEY_A, KEY_A] }],
  ];

  it.each(badSettings)('refuses a tcclass/4 package whose setting %s', (_label, seb) => {
    expect(rejected(JSON.parse(JSON.stringify(withSeb({ seb }))))).toBe('invalid-structure');
  });

  it('accepts 8 Config Keys', () => {
    expect(readClassPackage(withSeb({ seb: { configKeys: nineKeys.slice(0, 8) } })).ok).toBe(true);
  });

  it.each([
    ['broken typing aids', { assist: { completion: false } }],
    ['an empty list of materials', { materials: [] }],
  ])('refuses a tcclass/4 package with %s', (_label, overrides) => {
    expect(rejected(withSeb(overrides))).toBe('invalid-structure');
  });

  it.each([
    ['tcclass/1', { schema: 'tcclass/1' }],
    ['tcclass/2', { schema: 'tcclass/2', materials: [material('p1', 'input.txt', INPUT)] }],
    ['tcclass/3', { schema: 'tcclass/3', assist: ASSIST }],
  ])('refuses a setting in a %s package instead of ignoring it', (_label, overrides) => {
    expect(rejected(withSeb(overrides))).toBe('invalid-structure');
  });

  it('refuses to write Config Keys that no reader accepts', () => {
    expect(() => encodeClassPackage({ ...samplePackage(), seb: { configKeys: ['A'.repeat(64)] } })).toThrow();
  });

  it('is not opened by a reader that only knows tcclass/1', () => {
    expect(parseClassPackage(withSeb())).toBeNull();
  });
});
