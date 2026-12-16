/**
 * 試験の問題パッケージ (`.tcexam`) を、試験ごとの作業スペース (#889 / ADR-0063) で開く。
 *
 * - `moveToExamWorkspace`: 出題者の署名を確かめてから、封印されたままのファイルを渡して作業スペースへ移る
 * - `receivedExamPackage`: 作業スペースの側で、渡されたファイルを受け取る
 * - `hasExamLeftAtEntry`: 作業スペースより前からある `/exam` の保存領域に、続きを開ける試験が残っているか
 *
 * **封印解除・監督コードの入力・root の束縛はどれも作業スペースのゲートで行う**。ここを通るのは封印されたファイルだけ。
 */

import {
  examPackageCoreOfV1,
  typingProofV1,
  verifyExamPackageFileV1WithRegistry,
  type ExamAuthorityKey,
} from '@typedcode/shared';
import type { AppContext } from '../core/AppContext.js';
import type { EntryPrefix } from '../core/entryPrefix.js';
import { tabsKey } from '../core/storageKeys.js';
import { examWorkspaceFor, examWorkspacePath, type ExamWorkspace } from '../core/workspace.js';
import { PendingExamPackageStore, type PickedExamPackage } from '../services/PendingExamPackageStore.js';
import type { SessionStorageService } from '../services/SessionStorageService.js';
import { examPackageHashOf, type ExamBoundProof } from './examBinding.js';

/** 移った (`moved`)。移らなかった理由は、出題者の署名を確かめられない (`untrusted`)・渡せない (`move-failed`) */
export type ExamMoveResult = 'moved' | 'untrusted' | 'move-failed';

export interface MoveToExamWorkspaceDeps {
  navigate: (path: string) => void;
  /** いまのページの接頭辞。移る先でも引き継ぐ (#1049) */
  entryPrefix: EntryPrefix;
  /** 出題者鍵の一覧。省略するとアプリの registry (テストで差し替える) */
  registry?: readonly ExamAuthorityKey[];
}

/**
 * 試験の作業スペースへ移る。信頼できる出題者の署名が無いファイルと、移動先へ書けないときは移らない。
 * まだタブの無いところ (`/exam` の入口と、解錠前のゲート) からだけ呼ぶので、いまの作業の保存は要らない。
 */
export async function moveToExamWorkspace(
  ctx: Pick<AppContext, 'skipUnloadConfirm'>,
  picked: PickedExamPackage,
  workspace: ExamWorkspace,
  { navigate, entryPrefix, registry }: MoveToExamWorkspaceDeps
): Promise<ExamMoveResult> {
  const signature = await verifyExamPackageFileV1WithRegistry(picked.file, registry);
  if (!signature.valid) return 'untrusted';
  if (!PendingExamPackageStore.put(workspace.namespace, picked)) return 'move-failed';
  ctx.skipUnloadConfirm = true;
  navigate(examWorkspacePath(workspace, entryPrefix));
  return 'moved';
}

/** この作業スペースに渡された問題パッケージ。無い・読めない・別の試験のファイルなら null (ゲートで選ばせる) */
export function receivedExamPackage(workspace: ExamWorkspace | null): PickedExamPackage | null {
  const picked = workspace && PendingExamPackageStore.get();
  if (!picked) return null;
  const { examId, variant } = picked.file;
  return examWorkspaceFor(examId, variant)?.namespace === workspace.namespace ? picked : null;
}

/** 記録中の試験が、`picked` とは違う内容の問題パッケージに束縛されているか (束縛を読めなければ false) */
export function isBoundToAnotherPackage(proof: ExamBoundProof | null | undefined, picked: PickedExamPackage): boolean {
  const bound = examPackageHashOf(proof);
  return bound !== undefined && bound !== typingProofV1.computeExamPackageHashV1(examPackageCoreOfV1(picked.file));
}

/**
 * `/exam` の保存領域 (`-exam`) に、続きを開ける試験が残っているか。作業スペースより前の版で始めた試験と、dev の
 * 上書きで開いた legacy の試験がここにある。IndexedDB に保存できなかったタブは sessionStorage の控えだけにある。
 */
export async function hasExamLeftAtEntry(service: Pick<SessionStorageService, 'hasExistingSession'>): Promise<boolean> {
  if (await service.hasExistingSession()) return true;
  try {
    const saved = JSON.parse(sessionStorage.getItem(tabsKey()) ?? 'null') as { tabs?: object } | null;
    return Object.keys(saved?.tabs ?? {}).length > 0;
  } catch {
    return false;
  }
}
