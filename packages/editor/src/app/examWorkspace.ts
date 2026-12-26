/**
 * 試験の問題パッケージ (`.tcexam`) を、試験ごとの作業スペース (#889 / ADR-0063) で開く。
 *
 * - `moveToExamWorkspace`: 出題者の署名を確かめてから、封印されたままのファイルを渡して作業スペースへ移る
 * - `receivedExamPackage`: 作業スペースの側で、渡されたファイルを受け取る
 * - `resumedInputConditions`: 再開した試験の入力条件を、開いたときに保存したファイルから読む
 * - `hasExamLeftAtEntry`: 作業スペースより前からある `/exam` の保存領域に、続きを開ける試験が残っているか
 *
 * **封印解除・監督コードの入力・root の束縛はどれも作業スペースのゲートで行う**。ここを通るのは封印されたファイルだけ。
 */

import type { ExamAuthorityKey } from '@typedcode/shared';
import { TYPING_PROOF_V2_SPEC, type TabProofSpec } from '../config/proofSpec.js';
import type { AppContext } from '../core/AppContext.js';
import type { EntryPrefix } from '../core/entryPrefix.js';
import type { InputConditions } from '../core/inputConditions.js';
import { tabsKey } from '../core/storageKeys.js';
import { examWorkspaceFor, examWorkspacePath, type ExamWorkspace } from '../core/workspace.js';
import { ExamPackageStore } from '../services/ExamPackageStore.js';
import { PendingExamPackageStore, type PickedExamPackage } from '../services/PendingExamPackageStore.js';
import {
  parseSealedExamPackage,
  sealedExamPackageHash,
  sealedExamPackageInput,
  sealedExamPackageRequiresSeb,
  verifySealedExamPackage,
  type SealedExamPackage,
} from '../services/sealedExamPackage.js';
import type { SessionStorageService } from '../services/SessionStorageService.js';
import { readSealedExamPackage, type ExamPackageAcceptance } from '../ui/components/examPackageIntake.js';
import { examPackageHashOf, examProblemIdOf, type ExamBoundProof } from './examBinding.js';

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
  const signature = await verifySealedExamPackage(picked.file, registry);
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

/**
 * この試験の作業スペースで開く問題パッケージが、SEB の中での受験を求めるか (#1054)。起動時に 1 回だけ呼び、SEB モードの
 * 能力・警告・`sebAbsent` の記録はこの値から決める (`core/mode.ts` の `decideSebMode`)。
 *
 * 見るのは、入口から届いたファイル (解錠の前。ゲートが開くもの)、無ければ前に開いたファイル (`ExamPackageStore`。再開)。
 * どちらもゲートと同じ判定 (`readSealedExamPackage`) で開けるものだけを数える。ゲートでこれと指定の違うファイルを選んだら、
 * 呼び出し側がページを読み込み直して決め直す (起動後に能力を切り替えない)。
 */
export function examRequiresSeb(
  workspace: ExamWorkspace | null,
  accepts: Pick<ExamPackageAcceptance, 'acceptsV2'>
): boolean {
  if (!workspace) return false;
  const file = receivedExamPackage(workspace)?.file ?? storedExamPackage();
  if (!file) return false;
  const read = readSealedExamPackage(file, accepts);
  return (
    !('rejected' in read) && read.workspace.namespace === workspace.namespace && sealedExamPackageRequiresSeb(file)
  );
}

/** 前に開いた新仕様の問題パッケージ (同じ作業スペースの問題はどれも同じファイルを持つ)。無い・読めないときは null */
function storedExamPackage(): SealedExamPackage | null {
  const stored = ExamPackageStore.getAny();
  if (!stored) return null;
  const parsed = parseSealedExamPackage(stored.manifest);
  return parsed.ok ? parsed.file : null;
}

/**
 * 再開した試験の入力条件 (#1322 / ADR-1017 の決定 4)。解錠のときに保存した問題パッケージのうち、証明が束縛している
 * `packageHash` と同じ内容のものから読む。同じ内容なら、解錠のときに出題者の署名を確かめてある。保存領域のファイルが
 * 消えた・壊れた・書き換えられたときは `'unknown'` (止めずに、指定が無いときと同じに続ける)。
 */
export function resumedInputConditions(
  proofs: readonly (ExamBoundProof & { readonly spec: TabProofSpec })[]
): InputConditions {
  // 条件を持てるのは exam-package@2 だけで、それを開いたタブは typing-proof@2 で記録する
  const bound = proofs.filter((proof) => proof.spec === TYPING_PROOF_V2_SPEC && examPackageHashOf(proof) !== undefined);
  for (const proof of bound) {
    const parsed = parseSealedExamPackage(ExamPackageStore.get(examProblemIdOf(proof) ?? '')?.manifest);
    if (parsed.ok && sealedExamPackageHash(parsed.file) === examPackageHashOf(proof)) {
      return sealedExamPackageInput(parsed.file);
    }
  }
  return bound.length > 0 ? 'unknown' : null;
}

/** 記録中の試験が、`picked` とは違う内容の問題パッケージに束縛されているか (束縛を読めなければ false) */
export function isBoundToAnotherPackage(proof: ExamBoundProof | null | undefined, picked: PickedExamPackage): boolean {
  const bound = examPackageHashOf(proof);
  return bound !== undefined && bound !== sealedExamPackageHash(picked.file);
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
