/**
 * 授業・課題の問題 (`.tcclass`) を、配布物の作業スペース (#646 / ADR-0062) で開く。
 *
 * - `moveToClassWorkspace`: いまの作業を保存してから、配布物の作業スペースへ移る
 * - `storeClassMaterialsHere`: 作業スペースの中で読み込んだ配布物 (改訂版) の教材を、開く前に保存する
 * - `openClassProblems`: 作業スペースの中で問題のタブを開く (改訂版なら問題文と教材だけ差し替える)
 *
 * 教材 (`tcclass/2`。ADR-0715 / #1257) は、中身を作業スペースの IndexedDB (`ClassMaterialStore`) に先に書き終えてから、
 * 対応 (問題 ID・名前・大きさ・SHA-256) だけを受け渡しと問題キャッシュに載せる。教材の追加・読み込みは記録しない。
 */

import {
  classTemplateName,
  computeHash,
  type ClassPackage,
  type ClassPackageWithMaterials,
  type HumanAttestationEventData,
} from '@typedcode/shared';
import type { AppContext } from '../core/AppContext.js';
import type { EntryPrefix } from '../core/entryPrefix.js';
import { classWorkspacePath, type ClassWorkspace, type StorageNamespace } from '../core/workspace.js';
import { t } from '../i18n/index.js';
import { type ClassMaterialContent, type ClassProblems, splitClassPackage } from '../services/classMaterials.js';
import { ClassMaterialStore } from '../services/ClassMaterialStore.js';
import { ClassProblemStore, type StoredClassProblem } from '../services/ClassProblemStore.js';
import { PendingClassPackageStore } from '../services/PendingClassPackageStore.js';
import { problemTabFile } from './problemFiles.js';

/** 教材の中身を名前空間の IndexedDB へ書く。書けなければ reject (既定は `ClassMaterialStore.putAll`。テストで差し替える) */
export type StoreClassMaterials = (
  namespace: StorageNamespace,
  contents: readonly ClassMaterialContent[]
) => Promise<void>;

const storeInIndexedDB: StoreClassMaterials = (namespace, contents) =>
  ClassMaterialStore.putAll(contents, { namespace });

/**
 * 教材の中身を書く。書けなかったら理由を知らせて null (教材の無い配布物は書かずにそのまま返す)。
 * 教材が無いまま問題を開くと、学生のプログラムは理由の分からない `fopen` の失敗をするので、開かない (ADR-0715)
 */
async function storeMaterials(
  pkg: ClassPackage | ClassPackageWithMaterials,
  namespace: StorageNamespace,
  store: StoreClassMaterials,
  notify: (message: string, notice?: string) => void
): Promise<ClassProblems | null> {
  const { problems, contents } = splitClassPackage(pkg);
  if (contents.length === 0) return problems;
  try {
    await store(namespace, contents);
    return problems;
  } catch (error) {
    console.error('[TypedCode] Failed to save the class materials:', error);
    notify(t('notifications.classMaterialsSaveFailed'), 'class-materials-save-failed');
    return null;
  }
}

export interface MoveToWorkspaceDeps {
  navigate: (path: string) => void;
  /** いまのページの接頭辞。移る先でも引き継ぐ (#1049) */
  entryPrefix: EntryPrefix;
  notify: (message: string, notice?: string) => void;
  /** 教材の中身の書き先 (既定は作業スペースの IndexedDB) */
  storeMaterials?: StoreClassMaterials;
}

/**
 * 配布物の作業スペースへ移る。表示言語の切替と同じく、作業を保存してから離脱の確認なしで離れる (#445)。
 *
 * 教材のある配布物は、まず教材の中身を移動先の IndexedDB へ書き終える (ADR-0715)。書けなければ移らない。
 * 移動先へ配布物を書けない・いまの作業を保存できない・記録の計算の待ちを利用者がやめたときも、移らずに
 * いまのページに残る (移った後で失われる作業を作らない)。書いた教材は残してよい (中身で引くので、ほかの教材を
 * 上書きしない)。移ったら true。
 */
export async function moveToClassWorkspace(
  ctx: Pick<AppContext, 'tabManager' | 'processingDialog' | 'skipUnloadConfirm'>,
  pkg: ClassPackage | ClassPackageWithMaterials,
  workspace: ClassWorkspace,
  deps: MoveToWorkspaceDeps
): Promise<boolean> {
  const fail = (): false => {
    PendingClassPackageStore.clear(workspace.namespace);
    deps.notify(t('notifications.workspaceMoveFailed'), 'workspace-move-failed');
    return false;
  };

  const problems = await storeMaterials(pkg, workspace.namespace, deps.storeMaterials ?? storeInIndexedDB, deps.notify);
  if (!problems) return false;

  // 移動先には作業スペースの方針を持つ配布物を渡す (方針の無い旧ファイルは、ここで読み込んだ場所の方針になる)
  const delivered = { ...problems, package: { ...problems.package, policy: workspace.policy } };
  if (!PendingClassPackageStore.put(workspace.namespace, delivered)) return fail();

  const tabManager = ctx.tabManager;
  if (tabManager) {
    // 計算中の打鍵が残ったまま離れると、戻ったときに証明に載っていない編集として外される (#413) ので待つ。
    // 待ちの件数は 100ms ごとに読むので、events を走査しない getRecordingStatus で読む (#1088)
    const recorded = await ctx.processingDialog.waitForComplete(() => ({
      pendingCount: tabManager
        .getAllTabs()
        .reduce((sum, tab) => sum + tab.typingProof.getRecordingStatus().pendingCount, 0),
    }));
    if (!recorded) {
      PendingClassPackageStore.clear(workspace.namespace);
      return false;
    }
    // 戻ったときは sessionStorage の控えと IndexedDB の記録の両方から復元するので、どちらの保存も要る
    const saved = await tabManager.flushToIndexedDB();
    if (!saved.idbOk || !saved.sessionStorageOk) return fail();
  }

  ctx.skipUnloadConfirm = true;
  deps.navigate(classWorkspacePath(workspace, deps.entryPrefix));
  return true;
}

/**
 * 作業スペースの中で読み込んだ配布物 (改訂版) の教材を、いまの作業スペースの IndexedDB へ書く。書けなかったら理由を
 * 知らせて null で、呼び出し側は問題を開かない。教材の無い配布物は書かずに返す
 */
export function storeClassMaterialsHere(
  pkg: ClassPackage | ClassPackageWithMaterials,
  namespace: StorageNamespace,
  deps: Pick<MoveToWorkspaceDeps, 'notify' | 'storeMaterials'>
): Promise<ClassProblems | null> {
  return storeMaterials(pkg, namespace, deps.storeMaterials ?? storeInIndexedDB, deps.notify);
}

/** 教材の対応を問題キャッシュに書けなかった (問題を開かない。教材なしで実行させない) */
export class ClassMaterialIndexError extends Error {
  constructor() {
    super('Could not save which materials belong to which problem');
    this.name = 'ClassMaterialIndexError';
  }
}

/**
 * バンドル各問を 1 タブで開き、問題文を問題パネルに出す (封印・root 束縛なし。ADR-0014)。
 *
 * 読み込む前からあるファイル名のタブは作り直さず、問題文だけを差し替える (改訂版の読み込み。#646)。無い問題だけ
 * タブを足す。作ったタブのうち先頭の #0 を残りで共有し、Turnstile を問題の数だけ走らせない。
 * starter は templateInjection で「与えられた雛形」として記録し、`templateName='tcclass/<classId>/<problemId>'` が
 * self-asserted な problemId を proof に残す (tier ①)。
 *
 * 教材 (ADR-0715) は、タブを作る前に、読み込んだ問題の分の対応を差し替える (中身は呼び出し側が IndexedDB へ書き終えて
 * いる)。書けなければ `ClassMaterialIndexError` で、タブを作らない。開いたタブと、前からある同じファイル名のタブは、
 * ID で問題に結び付ける (改名しても同じ問題の教材を受け取る)。教材の差し替えも結び付けも記録しない。
 */
export async function openClassProblems(
  ctx: Pick<AppContext, 'tabManager' | 'problemPanel'>,
  { package: pkg, materials }: ClassProblems
): Promise<void> {
  const tabManager = ctx.tabManager;
  if (!tabManager) return;
  const problemIds = pkg.bundle.problems.map(({ problemId }) => problemId);
  if (!ClassProblemStore.replaceMaterials(problemIds, materials)) throw new ClassMaterialIndexError();
  const openTabs = tabManager.getAllTabs();
  const alreadyOpen = new Set(openTabs.map((tab) => tab.filename));
  const loaded = new Map<string, StoredClassProblem>();
  let sharedAttestation: HumanAttestationEventData | null = null;
  // 結び付けは書けなくても続ける (結び付けの無いタブは、ファイル名から問題を引く)
  const bind = (tabId: string, problemId: string): void => {
    if (!ClassProblemStore.bindTab(tabId, problemId)) console.warn('[TypedCode] Could not bind a tab to its problem');
  };

  for (const problem of pkg.bundle.problems) {
    const { language, filename } = problemTabFile(problem, pkg.allowed.languages);
    const stored: StoredClassProblem = {
      problemId: problem.problemId,
      statement: problem.statement,
      ...(problem.examples ? { examples: problem.examples } : {}),
    };
    loaded.set(filename, stored);
    ClassProblemStore.save(filename, stored);
    if (alreadyOpen.has(filename)) {
      // 前からあるタブ (教材より前に開いたもの) も、まだどの問題にも結び付いていなければ結び付ける
      for (const tab of openTabs) {
        if (tab.filename === filename && !ClassProblemStore.problemIdOfTab(tab.id)) bind(tab.id, problem.problemId);
      }
      continue;
    }

    const starterContent = problem.starter?.content ?? '';
    const tab = await tabManager.createTab(
      filename,
      language,
      starterContent,
      sharedAttestation ? { sharedAttestation } : {}
    );
    if (!tab) continue;
    bind(tab.id, problem.problemId);
    sharedAttestation ??= tab.typingProof.getHumanAttestation();

    // starter は「タイプされていない雛形」なので注入イベントで明示する (純タイピング判定を汚さない)
    if (starterContent.length > 0) {
      const contentHash = await computeHash(starterContent);
      await tab.typingProof.recordTemplateInjection({
        // 提出 ZIP の教材の照合 (#1258) がこの名前から問題を引くので、shared の 1 か所で作る
        templateName: classTemplateName(pkg.classId, problem.problemId),
        templateHash: contentHash,
        filename,
        content: starterContent,
        contentHash,
        contentLength: starterContent.length,
        totalFilesInTemplate: 1,
        injectionSource: 'file_import',
      });
    }
  }

  // 書いていた問題のタブはそのまま前に残し、問題でないタブが前なら先頭の問題へ移る
  const problemOf = (filename: string | undefined): StoredClassProblem | null =>
    filename === undefined ? null : (loaded.get(filename) ?? ClassProblemStore.get(filename));
  if (!problemOf(tabManager.getActiveTab()?.filename)) {
    const [firstFilename] = loaded.keys();
    const first = tabManager.getAllTabs().find((tab) => tab.filename === firstFilename);
    if (first) await tabManager.switchTab(first.id);
  }
  const shown = problemOf(tabManager.getActiveTab()?.filename);
  ctx.problemPanel.setProblem(shown?.statement ?? '', shown?.examples);
  if (!ctx.problemPanel.isVisible) ctx.problemPanel.show();
}
