/**
 * C の本文から、過程を追う単位の構造 (関数・分岐・繰り返し・文・宣言など) を取り出す (#1022)。
 *
 * 構文解析は tree-sitter。書きかけの本文でも木を返すので、誤りの無い部分だけを「読めた構造」として扱う。
 * 解析するだけで、学生のコードは実行しない。
 */

import { createRequire } from 'node:module';
import { Language, Parser, type Node } from 'web-tree-sitter';

export type ConstructKind =
  | 'function'
  | 'if'
  | 'else'
  | 'for'
  | 'while'
  | 'do'
  | 'switch'
  | 'case'
  | 'return'
  | 'jump'
  | 'label'
  | 'declaration'
  | 'expression'
  | 'type'
  | 'directive';

/** 構造のうち、書き換えを追う部分 (条件式・初期化など)。中の文は入れない (それぞれ別の構造になる) */
export interface ConstructPart {
  name: 'signature' | 'initializer' | 'condition' | 'update' | 'value' | 'text';
  start: number;
  end: number;
}

export interface ParsedConstruct {
  kind: ConstructKind;
  /** 構造を見分ける文字の位置。文なら先頭のキーワード、関数と宣言なら名前の先頭 */
  anchor: number;
  /** 外側の構造から順に並べた見出し (例: `['main', 'for']`) */
  path: string[];
  parts: ConstructPart[];
  /** `parts` に構文の誤りも欠けも無いか */
  intact: boolean;
  /**
   * 構文を立て直せなかった範囲の中にあるか。その中では、`for` の初期化だけが独立した宣言に見えるなど、無い構造が
   * 現れることがある
   */
  insideError: boolean;
}

export interface ParsedSource {
  /** 本文の順 */
  constructs: ParsedConstruct[];
  /** 本文全体に構文の誤りが無いか (コンパイルできることの保証ではない) */
  complete: boolean;
}

export interface StructureParser {
  parse(source: string): ParsedSource;
}

/** `parts` に当たる子と、同じ構造の中で追う中の文に当たる子 */
interface CompoundShape {
  kind: ConstructKind;
  parts: ReadonlyArray<[field: string, name: ConstructPart['name']]>;
}

/** 中に文を持つ構造。括弧や `;` の欠けは、直接の子の欠けとして現れる */
const COMPOUND: Readonly<Record<string, CompoundShape>> = {
  if_statement: { kind: 'if', parts: [['condition', 'condition']] },
  else_clause: { kind: 'else', parts: [] },
  for_statement: {
    kind: 'for',
    parts: [
      ['initializer', 'initializer'],
      ['condition', 'condition'],
      ['update', 'update'],
    ],
  },
  while_statement: { kind: 'while', parts: [['condition', 'condition']] },
  do_statement: { kind: 'do', parts: [['condition', 'condition']] },
  switch_statement: { kind: 'switch', parts: [['condition', 'condition']] },
  case_statement: { kind: 'case', parts: [['value', 'value']] },
  labeled_statement: { kind: 'label', parts: [['label', 'text']] },
};

/** 全体を 1 つの部分として追う構造 */
const SIMPLE: Readonly<Record<string, ConstructKind>> = {
  return_statement: 'return',
  break_statement: 'jump',
  continue_statement: 'jump',
  goto_statement: 'jump',
  expression_statement: 'expression',
  declaration: 'declaration',
  type_definition: 'type',
  struct_specifier: 'type',
  union_specifier: 'type',
  enum_specifier: 'type',
  preproc_include: 'directive',
  preproc_def: 'directive',
  preproc_function_def: 'directive',
};

/** 追う構造ではないが、中に構造を持つもの。`ERROR` は閉じていない関数などの中身を拾うため */
const CONTAINERS: ReadonlySet<string> = new Set([
  'translation_unit',
  'compound_statement',
  'ERROR',
  'preproc_if',
  'preproc_ifdef',
  'preproc_else',
  'preproc_elif',
]);

/** 宣言子 (`*f(int a)`・`x = 1`・`a[3]` など) の奥にある名前 */
function nameNodeOf(node: Node): Node | null {
  let current = node.childForFieldName('declarator');
  while (current && current.type !== 'identifier' && current.type !== 'type_identifier') {
    // 括弧で包んだ宣言子 (関数へのポインタ) は field を持たない
    current = current.childForFieldName('declarator') ?? current.namedChildren[0] ?? null;
  }
  return current;
}

/** `if` や `while` の条件は括弧ごと 1 つの節になるので、括弧の中だけにする */
function innerRangeOf(node: Node): [start: number, end: number] {
  const isClosed =
    node.type === 'parenthesized_expression' && node.lastChild?.type === ')' && !node.lastChild.isMissing;
  return isClosed ? [node.startIndex + 1, node.endIndex - 1] : [node.startIndex, node.endIndex];
}

const isBroken = (node: Node): boolean => node.isMissing || node.isError;

class Collector {
  readonly constructs: ParsedConstruct[] = [];
  readonly #source: string;
  #errorDepth = 0;

  constructor(source: string) {
    this.#source = source;
  }

  visit(node: Node, path: string[]): void {
    const compound = COMPOUND[node.type];
    const simple = SIMPLE[node.type];
    if (node.type === 'function_definition') this.#function(node, path);
    else if (compound) this.#compound(node, compound, path);
    else if (simple) this.#simple(node, simple, path);
    else if (CONTAINERS.has(node.type)) {
      if (node.isError) this.#errorDepth++;
      for (const child of node.namedChildren) this.visit(child, path);
      if (node.isError) this.#errorDepth--;
    }
  }

  #push(construct: Omit<ParsedConstruct, 'insideError'>): void {
    this.constructs.push({ ...construct, insideError: this.#errorDepth > 0 });
  }

  #function(node: Node, path: string[]): void {
    const body = node.childForFieldName('body');
    const name = nameNodeOf(node);
    const header = node.children.filter((child) => child.id !== body?.id);
    this.#push({
      kind: 'function',
      anchor: (name ?? node).startIndex,
      path,
      parts: [this.#part('signature', node.startIndex, body?.startIndex ?? node.endIndex)],
      intact: !header.some((child) => child.hasError),
    });
    if (body) this.visit(body, [...path, name?.text ?? 'function']);
  }

  #compound(node: Node, { kind, parts }: CompoundShape, path: string[]): void {
    const found = parts.flatMap(([field, name]) => {
      const part = node.childForFieldName(field);
      return part ? [{ name, node: part }] : [];
    });
    this.#push({
      kind,
      anchor: node.startIndex,
      path,
      parts: found.map(({ name, node: part }) => this.#part(name, ...innerRangeOf(part))),
      intact: !node.children.some(isBroken) && !found.some((part) => part.node.hasError),
    });
    const inner = [...path, kind];
    const headers = new Set(found.map((part) => part.node.id));
    for (const child of node.namedChildren) if (!headers.has(child.id)) this.visit(child, inner);
  }

  #simple(node: Node, kind: ConstructKind, path: string[]): void {
    const part = this.#part('text', node.startIndex, node.endIndex);
    if (part.start === part.end || this.#source.slice(part.start, part.end) === ';') return;
    const name = kind === 'declaration' || kind === 'type' ? nameNodeOf(node) : null;
    this.#push({
      kind,
      anchor: (name ?? node).startIndex,
      path,
      parts: [part],
      intact: !node.hasError,
    });
  }

  /** 前後の空白を除いた範囲 (前処理の行は、節が改行まで含む) */
  #part(name: ConstructPart['name'], start: number, end: number): ConstructPart {
    const text = this.#source.slice(start, end);
    const trimmedStart = start + (text.length - text.trimStart().length);
    return { name, start: trimmedStart, end: Math.max(trimmedStart, start + text.trimEnd().length) };
  }
}

/** C のパーサーを読み込む (Node)。読むのは npm パッケージに同梱の WASM だけで、通信はしない */
export async function loadCParser(): Promise<StructureParser> {
  await Parser.init();
  const grammar = await Language.load(createRequire(import.meta.url).resolve('tree-sitter-c/tree-sitter-c.wasm'));
  const parser = new Parser();
  parser.setLanguage(grammar);
  return {
    parse(source) {
      const tree = parser.parse(source);
      if (!tree) throw new Error('tree-sitter returned no tree');
      try {
        const collector = new Collector(source);
        collector.visit(tree.rootNode, []);
        return { constructs: collector.constructs, complete: !tree.rootNode.hasError };
      } finally {
        // WASM の側のメモリは GC が返さない
        tree.delete();
      }
    },
  };
}
