/**
 * ストレージの名前空間 (ADR-0011 PR3 / ADR-0062)。
 *
 * 同一 origin で複数の入口・作業スペースのセッションが共存するので、セッション (IndexedDB / sessionStorage /
 * 問題キャッシュなど) のキーに名前空間の接尾辞を付けて混在を防ぐ。
 *
 * - 入口 (`/` `/class` `/assignment` `/exam`): 従来のモード別の名前 (`mode.ts` の `modeNamespace`)。**casual は
 *   接尾辞なし** — 既存ユーザーのセッションを移さずに開く
 * - 配布物の作業スペース: `/w/class/…` (#646) は `-w:class:<classId>:<方針>`、`/w/exam/…` (#889) は
 *   `-w:exam:<examId>[:<variant>]` (`workspace.ts` の `workspaceNamespace`)
 *
 * 使い方: main.ts の最初期に `setStorageNamespace(namespace)` を 1 回呼ぶ。以降、各ストレージ
 * 消費者は **キー literal の代わりに本モジュールの getter を使用時に呼ぶ** (モジュール
 * ロード時に評価される const にしない — NS 確定前に評価されてしまうため)。getter は引数で別の名前空間も
 * 指せる (作業スペースへ移る前に、移動先へ配布物を書くため)。
 */

import type { StorageNamespace } from './workspace.js';

let ns: StorageNamespace = '';

/** main.ts の最初期に 1 回呼ぶ (`resolveEditorLocation` が URL から決めた名前空間)。 */
export function setStorageNamespace(namespace: StorageNamespace): void {
  ns = namespace;
}

/** セッション IndexedDB 名 (tabs/events/screenshots/sessions ストアを含む)。 */
export function sessionDbName(namespace: StorageNamespace = ns): string {
  return `typedcode-session${namespace}`;
}

/** タブ状態の sessionStorage キー。 */
export function tabsKey(namespace: StorageNamespace = ns): string {
  return `typedcode-tabs${namespace}`;
}

/** リロード検出フラグの sessionStorage キー。 */
export function sessionActiveKey(namespace: StorageNamespace = ns): string {
  return `typedcode-session-active${namespace}`;
}

/** 封印問題キャッシュ (localStorage) のキー。 */
export function examPackagesKey(namespace: StorageNamespace = ns): string {
  return `typedcode-exam-packages${namespace}`;
}

/** class 問題キャッシュ (localStorage) のキー (ADR-0014、リロード再表示用)。 */
export function classProblemsKey(namespace: StorageNamespace = ns): string {
  return `typedcode-class-problems${namespace}`;
}

/**
 * 授業・課題の教材の対応 (localStorage) のキー (ADR-0715 / #1257)。`{ problems: { [problemId]: 教材[] }, tabs:
 * { [タブ ID]: problemId } }` の JSON (`services/ClassProblemStore.ts`)。教材の中身は `classMaterialsDbName` の IndexedDB。
 * 問題文のキャッシュ (`classProblemsKey`) はファイル名で引くが、教材はタブの名前によらず問題 ID で引くので分けている
 */
export function classProblemMaterialsKey(namespace: StorageNamespace = ns): string {
  return `typedcode-class-problem-materials${namespace}`;
}

/**
 * 授業・課題の教材の中身を置く IndexedDB の名前 (ADR-0715 / #1257)。セッション DB とも、起動時の容量の試験の DB とも
 * 別の DB で、中身の SHA-256 を主キーにする (`services/ClassMaterialStore.ts`)
 */
export function classMaterialsDbName(namespace: StorageNamespace = ns): string {
  return `typedcode-class-materials${namespace}`;
}

/**
 * 読み込んだ `.tcclass` の方針 (localStorage) のキー (#645)。#646 より前に `/class` `/assignment` で読み込んだ分を
 * 起動時に読むだけで、新しくは書かない (作業スペースの方針は URL が持つ)。
 */
export function classPolicyKey(namespace: StorageNamespace = ns): string {
  return `typedcode-class-policy${namespace}`;
}

/**
 * タブごとのプログラムの引数 (localStorage) のキー (#712)。`{ [tabId]: string[] }` の JSON (`services/RunArgsStore.ts`)。
 */
export function runArgsKey(namespace: StorageNamespace = ns): string {
  return `typedcode-run-args${namespace}`;
}

/**
 * 入口の C のタブごとに一緒にコンパイルするタブ (localStorage) のキー (#713)。`{ [入口のタブ ID]: タブ ID[] }` の JSON
 * (`services/ProgramSourcesStore.ts`)。
 */
export function programSourcesKey(namespace: StorageNamespace = ns): string {
  return `typedcode-program-sources${namespace}`;
}

/**
 * 作業スペースへ渡す配布物 (sessionStorage) のキー (#646)。移る前に移動先の名前空間へ書き、移動先が開いたら消す
 * (`services/PendingClassPackageStore.ts`)。
 */
export function pendingClassPackageKey(namespace: StorageNamespace = ns): string {
  return `typedcode-pending-class-package${namespace}`;
}

/**
 * 試験の作業スペースへ渡す問題パッケージ (sessionStorage) のキー (#889)。封印されたままのファイルだけを入れ、
 * 移動先が開き終えたら消す (`services/PendingExamPackageStore.ts`)。
 */
export function pendingExamPackageKey(namespace: StorageNamespace = ns): string {
  return `typedcode-pending-exam-package${namespace}`;
}

/**
 * 現在の名前空間が localStorage に持つキー (リセットの消去対象)。共通のキー (規約同意・表示言語・
 * テーマ) は含めない。新しいキーを足したらここにも追加すること (#323)。
 */
export function modeLocalStorageKeys(): readonly string[] {
  return [
    examPackagesKey(),
    classProblemsKey(),
    classProblemMaterialsKey(),
    classPolicyKey(),
    runArgsKey(),
    programSourcesKey(),
  ];
}

/** 現在の名前空間が sessionStorage に持つキー (リセットの消去対象)。足したらここにも追加する (#323)。 */
export function modeSessionStorageKeys(): readonly string[] {
  return [tabsKey(), sessionActiveKey(), pendingClassPackageKey(), pendingExamPackageKey()];
}
