/**
 * 授業・課題の教材 (`tcclass/2`。ADR-0715 / #1257) を editor の中で扱う形と、その純粋関数。
 *
 * 配布物を読み込むと、教材の中身 (`ClassMaterialContent`) と、問題と教材の対応 (`ClassMaterialRef`) に分ける。
 * 中身は作業スペースごとの IndexedDB (`ClassMaterialStore.ts`) に SHA-256 で引く形で置き、対応は問題キャッシュ
 * (`ClassProblemStore.ts`) と作業スペースへの受け渡し (`PendingClassPackageStore.ts`) に載せる。sessionStorage には
 * 中身を載せない (5 MiB の教材は Base64 で約 6.7 MiB になり、入らない)。
 *
 * 教材の中身も対応も、ハッシュチェーンには記録しない (ADR-0715 の「証明が保証すること・しないこと」)。
 */

import { checkClassMaterials, type ClassPackage, type AnyClassPackage, CLASS_PACKAGE_SCHEMA } from '@typedcode/shared';

/** 教材 1 件の、中身を除いた対応。`sha256` は中身の SHA-256 (小文字の hex 64 桁) */
export interface ClassMaterialRef {
  problemId: string;
  /** プログラムから見える名前 (`fopen("input.txt")`) */
  path: string;
  /** 大きさ (バイト) */
  size: number;
  sha256: string;
}

/** 教材の中身 1 つ。同じ中身の教材は 1 つにまとめる */
export interface ClassMaterialContent {
  sha256: string;
  bytes: Uint8Array;
}

/**
 * 作業スペースで開く問題。`package` は教材を持たない形 (`tcclass/1` の形) で、教材は `materials` の対応だけを持つ
 * (中身は IndexedDB)。教材の無い配布物では `materials` は空
 */
export interface ClassProblems {
  package: ClassPackage;
  materials: readonly ClassMaterialRef[];
}

/**
 * 読み込んだ配布物を、開く問題 (対応だけ) と、IndexedDB へ書く中身に分ける。教材の無い配布物では中身は空。
 * 中身は SHA-256 ごとに 1 つだけ返す (2 つの問題で同じファイルを配っても 1 回だけ書く)
 */
export function splitClassPackage(pkg: AnyClassPackage): {
  problems: ClassProblems;
  contents: ClassMaterialContent[];
} {
  if (pkg.schema === CLASS_PACKAGE_SCHEMA) return { problems: { package: pkg, materials: [] }, contents: [] };
  // 補助の指定は、作業スペースの URL が持つ (`core/workspace.ts`)
  const { classId, allowed, policy, bundle, materials = [] } = pkg;
  const contents = new Map<string, Uint8Array>();
  for (const { sha256, bytes } of materials) contents.set(sha256, bytes);
  return {
    problems: {
      package: { schema: CLASS_PACKAGE_SCHEMA, classId, allowed, ...(policy ? { policy } : {}), bundle },
      materials: materials.map(({ problemId, path, bytes, sha256 }) => ({
        problemId,
        path,
        size: bytes.byteLength,
        sha256,
      })),
    },
    contents: [...contents].map(([sha256, bytes]) => ({ sha256, bytes })),
  };
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

/**
 * untrusted な対応の一覧 (sessionStorage から読んだもの) を確かめる。形が違う・配布物の規則 (`checkClassMaterials`) に
 * 合わないものが 1 つでもあれば null (一部だけを受け取らない)。`problemIds` は配布物の問題
 */
export function parseClassMaterialRefs(raw: unknown, problemIds: readonly string[]): ClassMaterialRef[] | null {
  if (!Array.isArray(raw)) return null;
  const refs: ClassMaterialRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') return null;
    const { problemId, path, size, sha256 } = item as Record<string, unknown>;
    if (typeof problemId !== 'string' || problemId.length === 0 || typeof path !== 'string') return null;
    if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 0) return null;
    if (typeof sha256 !== 'string' || !SHA256_HEX.test(sha256)) return null;
    refs.push({ problemId, path, size, sha256 });
  }
  return checkClassMaterials(refs, problemIds).length === 0 ? refs : null;
}

/** 教材の組を比べるための文字列 (並びによらない)。同じ問題の教材が変わったかを見る */
export function materialsSignature(materials: readonly Pick<ClassMaterialRef, 'path' | 'sha256'>[]): string {
  return materials
    .map(({ path, sha256 }) => `${sha256}:${path}`)
    .sort()
    .join('\n');
}
