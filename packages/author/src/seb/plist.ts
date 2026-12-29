/**
 * `.seb` の中身の XML plist を、型の区別を残したまま読む (#1599)。
 *
 * Config Key の計算は値の型で書き方が変わる (`<integer>` と `<real>` など) ので、JS の素の値にはしない。
 * 読み方が 1 つに決まらないものは推し量らずに断る (違う Config Key を黙って返さないため)。
 */

export type SebValue =
  | { type: 'boolean'; value: boolean }
  /** 64 bit の符号つき整数。Number にすると大きい値が丸まる */
  | { type: 'integer'; value: bigint }
  | { type: 'real'; value: number }
  /** 前後の空白も含めて、書かれているとおりの文字列 */
  | { type: 'string'; value: string }
  /** 改行・空白を除いて正規化した標準 Base64 */
  | { type: 'data'; base64: string }
  | { type: 'array'; items: SebValue[] }
  | SebDict;

export interface SebDict {
  type: 'dict';
  entries: Map<string, SebValue>;
}

export type PlistError =
  | { kind: 'broken'; part: 'xml' | 'plist' }
  /** 形は正しいが、Config Key での書き方が決まらない値。`path` は `a.b[0]` の形 */
  | { kind: 'unsupported-value'; path: string; type: 'date' | 'integer' | 'real' };

/** これより深い入れ子は断る (SEB の設定は数段。再帰でスタックを使い切らないため) */
const MAX_DEPTH = 100;

const INTEGER = /^\s*([+-]?)(\d+)\s*$/;
const REAL = /^\s*[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?\s*$/i;
const NON_FINITE_REAL = /^\s*[+-]?(nan|inf|infinity)\s*$/i;

/** 読み取りを途中でやめる内部の例外。`parseSebPlist` の外へは出さない */
class PlistFailure extends Error {
  constructor(readonly error: PlistError) {
    super(error.kind);
  }
}

export function parseSebPlist(xml: string): { ok: true; settings: SebDict } | { ok: false; error: PlistError } {
  try {
    return { ok: true, settings: readRoot(xml) };
  } catch (error) {
    if (error instanceof PlistFailure) return { ok: false, error: error.error };
    throw error;
  }
}

function broken(part: 'xml' | 'plist' = 'plist'): PlistFailure {
  return new PlistFailure({ kind: 'broken', part });
}

/**
 * 文字列の中の CR を文字参照に直す。DOMParser は生の CRLF と CR を LF に直すが、macOS (SEB の読み手) はそのまま読むので、
 * 直さないと Config Key が変わる。文字参照が効かない CDATA の中にあれば断る。
 */
function keepCarriageReturns(xml: string): string {
  if (!xml.includes('\r')) return xml;
  if (/<!\[CDATA\[(?:(?!\]\]>)[^\r])*\r/.test(xml)) throw broken();
  return xml.replace(/<(string|key)>[^<]*<\/\1>/g, (element) => element.replaceAll('\r', '&#13;'));
}

function readRoot(xml: string): SebDict {
  const doc = new DOMParser().parseFromString(keepCarriageReturns(xml), 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) throw broken('xml');
  const root = doc.documentElement;
  if (root?.nodeName !== 'plist') throw broken();
  const [dict, ...rest] = childElements(root);
  if (dict?.nodeName !== 'dict' || rest.length > 0) throw broken();
  return readDict(dict, '', 0);
}

function readValue(element: Element, path: string, depth: number): SebValue {
  if (depth > MAX_DEPTH) throw broken();
  switch (element.nodeName) {
    case 'true':
    case 'false':
      if (childElements(element).length > 0) throw broken();
      return { type: 'boolean', value: element.nodeName === 'true' };
    case 'integer':
      return readInteger(textOf(element), path);
    case 'real':
      return readReal(textOf(element), path);
    case 'string':
      return { type: 'string', value: textOf(element) };
    case 'data':
      return readData(textOf(element));
    case 'date':
      throw new PlistFailure({ kind: 'unsupported-value', path, type: 'date' });
    case 'array':
      return {
        type: 'array',
        items: childElements(element).map((item, index) => readValue(item, `${path}[${index}]`, depth + 1)),
      };
    case 'dict':
      return readDict(element, path, depth);
    default:
      throw broken();
  }
}

function readDict(element: Element, path: string, depth: number): SebDict {
  const children = childElements(element);
  if (children.length % 2 !== 0) throw broken();
  const entries = new Map<string, SebValue>();
  for (let i = 0; i < children.length; i += 2) {
    const keyElement = children[i]!;
    if (keyElement.nodeName !== 'key') throw broken();
    const key = textOf(keyElement);
    // 同じキーが 2 つあると、どちらを使うかが読み手によって変わる
    if (entries.has(key)) throw broken();
    entries.set(key, readValue(children[i + 1]!, path === '' ? key : `${path}.${key}`, depth + 1));
  }
  return { type: 'dict', entries };
}

function readInteger(text: string, path: string): SebValue {
  const match = INTEGER.exec(text);
  if (!match) throw broken();
  const magnitude = BigInt(match[2]!);
  const value = match[1] === '-' ? -magnitude : magnitude;
  if (value !== BigInt.asIntN(64, value)) {
    throw new PlistFailure({ kind: 'unsupported-value', path, type: 'integer' });
  }
  return { type: 'integer', value };
}

function readReal(text: string, path: string): SebValue {
  const value = REAL.test(text) ? Number(text) : Number.NaN;
  if (Number.isFinite(value)) return { type: 'real', value };
  if (REAL.test(text) || NON_FINITE_REAL.test(text)) {
    throw new PlistFailure({ kind: 'unsupported-value', path, type: 'real' });
  }
  throw broken();
}

function readData(text: string): SebValue {
  try {
    // atob が空白を読み飛ばし、btoa が標準の形に直す
    return { type: 'data', base64: btoa(atob(text)) };
  } catch {
    throw broken();
  }
}

/** 子の要素。要素の間に空白以外の文字があれば壊れている */
function childElements(element: Element): Element[] {
  for (const node of element.childNodes) {
    const isText = node.nodeType === Node.TEXT_NODE || node.nodeType === Node.CDATA_SECTION_NODE;
    if (isText && (node.nodeValue ?? '').trim() !== '') throw broken();
  }
  return [...element.children];
}

/** 文字だけを持つ要素の中身 (trim しない) */
function textOf(element: Element): string {
  if (element.children.length > 0) throw broken();
  return element.textContent ?? '';
}
