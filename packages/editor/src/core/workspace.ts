/**
 * 配布物ごとの作業スペース (#646 / ADR-0062)。
 *
 * 授業・課題の配布物 (`.tcclass`) は、`classId` と方針の組ごとに 1 つの作業スペースで開く。作業スペースは
 * URL (`/w/class/<encodeURIComponent(classId)>/<方針>`) で決まり、mode・方針・保存領域の名前空間はすべて
 * URL から同期的に導く (typing-proof@1 は `mode` を root に束縛するので、タブを作る前に決まっていないといけない)。
 *
 * このモジュールは純粋関数だけを持ち、`mode.ts` を通して `entry.ts` の初期ロードにも入る (#302)。
 * エディタ側のモジュールを import しない。
 */

import { CLASS_POLICY_PRESETS, type ClassPolicy, type ClassPolicyPreset } from '@typedcode/shared';
import type { EditorMode } from './mode.js';

/** 作業スペースの URL の先頭セグメント */
export const WORKSPACE_ROUTE = 'w';

/** 配布物の種別。種別が違えば、同じ ID でも別の名前空間になる (/author は examId を classId に流用する) */
export type WorkspaceKind = 'class' | 'exam';

/**
 * 保存領域の名前空間 (各ストレージのキーに付ける接尾辞)。`''` (練習)・`-class`・`-assignment`・`-exam` は
 * 入口ごとの従来の名前、`-w:…` は配布物ごとの作業スペース。
 */
export type StorageNamespace = '' | `-${string}`;

/**
 * 配布物の作業スペースの名前空間。`-w:<種別>:<ID>[:<区分>]` で、区分は class なら方針、exam なら variant (#889)。
 * 区切りの `:` は `encodeURIComponent` が必ず符号化するので、ID に何が入っていても別の組と衝突しない。
 */
export function workspaceNamespace(kind: WorkspaceKind, id: string, qualifier?: string): StorageNamespace {
  const suffix = qualifier === undefined ? '' : `:${encodeURIComponent(qualifier)}`;
  return `-w:${kind}:${encodeURIComponent(id)}${suffix}`;
}

/** 授業・課題の配布物の作業スペース */
export interface ClassWorkspace {
  classId: string;
  /** 名前空間と URL に入れる方針の名前 (`classroom` / `take-home` / `custom-<3 ビット>`) */
  policyName: string;
  policy: ClassPolicy;
  /** proof に束縛する mode。スクリーンショットを撮る方針なら class、撮らないなら assignment */
  mode: 'class' | 'assignment';
  namespace: StorageNamespace;
}

const PRESET_NAMES = Object.keys(CLASS_POLICY_PRESETS) as ClassPolicyPreset[];

/** 方針の名前。プリセットに無い組み合わせは、スクリーンショット・全画面の記録・export 前認証の緩和の順の 3 ビット */
export function classPolicyName(policy: ClassPolicy): string {
  const preset = PRESET_NAMES.find((name) => {
    const p = CLASS_POLICY_PRESETS[name];
    return (
      p.screenshots === policy.screenshots &&
      p.fullscreenTracking === policy.fullscreenTracking &&
      p.preExportBestEffort === policy.preExportBestEffort
    );
  });
  if (preset) return preset;
  const bits = [policy.screenshots, policy.fullscreenTracking, policy.preExportBestEffort];
  return `custom-${bits.map((on) => (on ? '1' : '0')).join('')}`;
}

/**
 * 方針の名前を方針に戻す。知らない名前は null。プリセットと同じ値の `custom-…` も null にする
 * (同じ方針に 2 つの名前があると、同じ配布物の作業スペースが 2 つに割れる)。
 */
export function classPolicyFromName(name: string): ClassPolicy | null {
  const preset = PRESET_NAMES.find((p) => p === name);
  if (preset) return { ...CLASS_POLICY_PRESETS[preset] };
  const bits = /^custom-([01])([01])([01])$/.exec(name);
  if (!bits) return null;
  const policy: ClassPolicy = {
    screenshots: bits[1] === '1',
    fullscreenTracking: bits[2] === '1',
    preExportBestEffort: bits[3] === '1',
  };
  return classPolicyName(policy) === name ? policy : null;
}

function classWorkspace(classId: string, policy: ClassPolicy): ClassWorkspace {
  const policyName = classPolicyName(policy);
  return {
    classId,
    policyName,
    policy: { ...policy },
    mode: policy.screenshots ? 'class' : 'assignment',
    namespace: workspaceNamespace('class', classId, policyName),
  };
}

/**
 * URL パスから作業スペースを決める。`/w/class/<classId>/<方針>` の形でないもの・空の classId・復号できない
 * %-エスケープ・知らない方針は null (呼び出し側は not-found にし、別の作業スペースへ黙って記録しない)。
 */
export function classWorkspaceFromPath(pathname: string): ClassWorkspace | null {
  const segments = pathname.replace(/^\/+/, '').replace(/\/$/, '').split('/');
  if (segments.length !== 4) return null;
  const [route, kind, encodedId, policyName] = segments as [string, string, string, string];
  if (route.toLowerCase() !== WORKSPACE_ROUTE || kind.toLowerCase() !== 'class') return null;
  const policy = classPolicyFromName(policyName.toLowerCase());
  if (!policy) return null;
  let classId: string;
  try {
    classId = decodeURIComponent(encodedId);
  } catch {
    return null;
  }
  return classId === '' ? null : classWorkspace(classId, policy);
}

/** 作業スペースの URL パス */
export function classWorkspacePath(workspace: Pick<ClassWorkspace, 'classId' | 'policyName'>): string {
  return `/${WORKSPACE_ROUTE}/class/${encodeURIComponent(workspace.classId)}/${workspace.policyName}`;
}

/**
 * 配布物の作業スペース。URL にしたときに同じ classId へ戻らないもの (`.` と `..` は URL の正規化で消え、対に
 * ならないサロゲートは符号化できない) は null で、開けない配布物として断る。
 */
export function classWorkspaceFor(classId: string, policy: ClassPolicy): ClassWorkspace | null {
  try {
    const workspace = classWorkspace(classId, policy);
    const normalized = new URL(classWorkspacePath(workspace), 'https://typedcode.invalid').pathname;
    return classWorkspaceFromPath(normalized)?.namespace === workspace.namespace ? workspace : null;
  } catch {
    return null;
  }
}

/** 読み込む場所。作業スペースの中か、入口 (`/` `/class` `/assignment`) か */
export interface LoadOrigin {
  mode: EditorMode;
  classWorkspace: ClassWorkspace | null;
}

/**
 * 配布物に当てる方針。配布物が持っていればそれ、無ければ (#645 より前のファイル) 読み込んだ場所の方針:
 * 作業スペースの中ならその方針、`/class` は教室で実施、`/assignment` と練習 (`/`) は持ち帰り。
 */
export function policyForPackage(policy: ClassPolicy | undefined, origin: LoadOrigin): ClassPolicy {
  if (policy) return policy;
  if (origin.classWorkspace) return origin.classWorkspace.policy;
  return CLASS_POLICY_PRESETS[origin.mode === 'class' ? 'classroom' : 'take-home'];
}
