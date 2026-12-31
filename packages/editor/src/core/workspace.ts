/**
 * 配布物ごとの作業スペース (#646 / ADR-0062、試験は #889 / ADR-0063)。
 *
 * 授業・課題の配布物 (`.tcclass`) は `classId`・方針・入力の補助の指定 (#1315)・SEB の指定の有無 (#1051) の組ごとに、試験の問題パッケージ (`.tcexam`) は `examId` と
 * `variant` の組ごとに、1 つの作業スペースで開く。作業スペースは URL
 * (`/w/class/<encodeURIComponent(classId)>/<方針>[-assist-<3 ビット>][-seb]`・`/w/exam/<encodeURIComponent(examId)>[/<variant>]`) で決まり、
 * mode・方針・保存領域の名前空間はすべて URL から同期的に導く (typing-proof@2 は `mode` を root に束縛するので、
 * タブを作る前に決まっていないといけない)。
 *
 * SEB 用の入口 (`/seb/…`。#1049) では、この URL の前に接頭辞が付く。読むとき (`…FromPath`) は `mode.ts` が外したパスを
 * 受け取り、移る先の URL を作るとき (`…Path`) はいまの接頭辞を渡す。接頭辞は作業スペースの名前空間に入らない。
 *
 * このモジュールは純粋関数だけを持ち、`mode.ts` を通して `entry.ts` の初期ロードにも入る (#302)。
 * エディタ側のモジュールを import しない。
 */

import {
  CLASS_POLICY_PRESETS,
  type AnyClassPackage,
  type ClassPolicy,
  type ClassPolicyPreset,
  type TypingAssistSetting,
} from '@typedcode/shared';
import type { EntryPrefix } from './entryPrefix.js';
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
 * 配布物の作業スペースの名前空間。`-w:<種別>:<ID>[:<区分>]` で、区分は class なら方針、exam なら variant (無ければ省く。#889)。
 * 区切りの `:` は `encodeURIComponent` が必ず符号化するので、ID に何が入っていても別の組と衝突しない。
 */
export function workspaceNamespace(kind: WorkspaceKind, id: string, qualifier?: string): StorageNamespace {
  const suffix = qualifier === undefined ? '' : `:${encodeURIComponent(qualifier)}`;
  return `-w:${kind}:${encodeURIComponent(id)}${suffix}`;
}

/** 授業・課題の配布物の作業スペース */
export interface ClassWorkspace {
  classId: string;
  /**
   * 名前空間と URL に入れる設定の名前。方針 (`classroom` / `take-home` / `custom-<3 ビット>`) に、切る補助があれば
   * `-assist-<3 ビット>` を、SEB で開く指定があれば最後に `-seb` を足す (#1315・#1051)
   */
  settingsName: string;
  policy: ClassPolicy;
  /** 入力の補助の指定。何も切らなければ null */
  assist: TypingAssistSetting | null;
  /** SEB で開く指定があるか (#1051)。Config Key は入れない (照合は答案の検証で行い、エディタは使わない) */
  seb: boolean;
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

/** 切る補助があるときに、方針の名前の後ろに付けるもの。ビットは補完・括弧・字下げの順で、`0` が切る */
const ASSIST_SUFFIX = /-assist-([01])([01])([01])$/;

/** 何も切らない指定は、指定が無いのと同じ作業スペースにする (同じ動きの作業スペースを 2 つに割らない) */
function assistSuffix(assist: TypingAssistSetting | null): string {
  if (!assist || (assist.completion && assist.brackets && assist.indent)) return '';
  return `-assist-${[assist.completion, assist.brackets, assist.indent].map((on) => (on ? '1' : '0')).join('')}`;
}

/** SEB で開く指定があるときに、設定の名前の最後に付けるもの (ADR-1051) */
const SEB_SUFFIX = '-seb';

/** 作業スペースを分ける設定 */
type ClassSettings = Pick<ClassWorkspace, 'policy' | 'assist' | 'seb'>;

/** 設定の名前を方針・補助・SEB の指定の有無に戻す。知らない名前と、同じ設定の別の名前 (`-assist-111`) は null */
function classSettingsFromName(settingsName: string): ClassSettings | null {
  const seb = settingsName.endsWith(SEB_SUFFIX);
  const name = seb ? settingsName.slice(0, -SEB_SUFFIX.length) : settingsName;
  const bits = ASSIST_SUFFIX.exec(name);
  const assist = bits && { completion: bits[1] === '1', brackets: bits[2] === '1', indent: bits[3] === '1' };
  const suffix = assistSuffix(assist);
  if (bits && suffix === '') return null;
  const policy = classPolicyFromName(name.slice(0, name.length - suffix.length));
  return policy && { policy, assist, seb };
}

function classWorkspace(classId: string, { policy, assist, seb }: ClassSettings): ClassWorkspace {
  const suffix = assistSuffix(assist);
  const settingsName = classPolicyName(policy) + suffix + (seb ? SEB_SUFFIX : '');
  return {
    classId,
    settingsName,
    policy: { ...policy },
    assist: assist && suffix !== '' ? { ...assist } : null,
    seb,
    mode: policy.screenshots ? 'class' : 'assignment',
    namespace: workspaceNamespace('class', classId, settingsName),
  };
}

/**
 * URL パスから作業スペースを決める。`/w/class/<classId>/<設定>` の形でないもの・空の classId・復号できない
 * %-エスケープ・知らない設定は null (呼び出し側は not-found にし、別の作業スペースへ黙って記録しない)。
 */
export function classWorkspaceFromPath(pathname: string): ClassWorkspace | null {
  const segments = workspaceSegments(pathname, 'class');
  if (segments?.length !== 2) return null;
  const [encodedId, settingsName] = segments as [string, string];
  const settings = classSettingsFromName(settingsName.toLowerCase());
  const classId = decodeSegment(encodedId);
  return settings && classId !== null ? classWorkspace(classId, settings) : null;
}

/** 作業スペースの URL パスのうち、種別より後の部分 (末尾の `/` は 1 つまで無視する)。その種別の URL でなければ null */
function workspaceSegments(pathname: string, kind: WorkspaceKind): string[] | null {
  const [route, urlKind, ...rest] = pathname.replace(/^\/+/, '').replace(/\/$/, '').split('/');
  return route?.toLowerCase() === WORKSPACE_ROUTE && urlKind?.toLowerCase() === kind ? rest : null;
}

/** URL の 1 区切りを復号する。空・復号できない %-エスケープは null */
function decodeSegment(encoded: string): string | null {
  try {
    return decodeURIComponent(encoded) || null;
  } catch {
    return null;
  }
}

/** 作業スペースの URL パス。`entryPrefix` は、いま開いている場所の接頭辞 (`EditorLocation.entryPrefix`) */
export function classWorkspacePath(
  workspace: Pick<ClassWorkspace, 'classId' | 'settingsName'>,
  entryPrefix: EntryPrefix
): string {
  return `${entryPrefix}/${WORKSPACE_ROUTE}/class/${encodeURIComponent(workspace.classId)}/${workspace.settingsName}`;
}

/**
 * 配布物の作業スペース。URL にしたときに同じ classId へ戻らないもの (`.` と `..` は URL の正規化で消え、対に
 * ならないサロゲートは符号化できない) は null で、開けない配布物として断る。
 */
export function classWorkspaceFor(
  classId: string,
  policy: ClassPolicy,
  { assist = null, seb = false }: Partial<Omit<ClassSettings, 'policy'>> = {}
): ClassWorkspace | null {
  return ifUrlReturns(
    () => classWorkspace(classId, { policy, assist, seb }),
    (w) => classWorkspacePath(w, ''),
    classWorkspaceFromPath
  );
}

/** 作った作業スペースの URL を、ブラウザが正規化した後に読み戻しても同じ作業スペースになるときだけ返す */
function ifUrlReturns<W extends { namespace: StorageNamespace }>(
  create: () => W,
  toPath: (workspace: W) => string,
  fromPath: (pathname: string) => W | null
): W | null {
  try {
    const workspace = create();
    const normalized = new URL(toPath(workspace), 'https://typedcode.invalid').pathname;
    return fromPath(normalized)?.namespace === workspace.namespace ? workspace : null;
  } catch {
    return null;
  }
}

/** 試験の問題パッケージの作業スペース (#889) */
export interface ExamWorkspace {
  examId: string;
  /** 無ければ null (exam-package@2 と同じ。空文字は exam-package@2 の検査が拒否するので、別の作業スペースにならない) */
  variant: string | null;
  namespace: StorageNamespace;
}

function examWorkspace(examId: string, variant: string | null): ExamWorkspace {
  return { examId, variant, namespace: workspaceNamespace('exam', examId, variant ?? undefined) };
}

/**
 * URL パスから試験の作業スペースを決める。`/w/exam/<examId>` か `/w/exam/<examId>/<variant>` の形でないもの・空の
 * examId や variant・復号できない %-エスケープは null (授業・課題と同じく、呼び出し側は not-found にする)。
 */
export function examWorkspaceFromPath(pathname: string): ExamWorkspace | null {
  const segments = workspaceSegments(pathname, 'exam');
  if (!segments || segments.length < 1 || segments.length > 2) return null;
  const [examId, variant = null] = segments.map(decodeSegment);
  if (!examId || (segments.length === 2 && variant === null)) return null;
  return examWorkspace(examId, variant);
}

/** 試験の作業スペースの URL パス。`entryPrefix` は `classWorkspacePath` と同じ */
export function examWorkspacePath(
  { examId, variant }: Pick<ExamWorkspace, 'examId' | 'variant'>,
  entryPrefix: EntryPrefix
): string {
  const suffix = variant === null ? '' : `/${encodeURIComponent(variant)}`;
  return `${entryPrefix}/${WORKSPACE_ROUTE}/exam/${encodeURIComponent(examId)}${suffix}`;
}

/**
 * 試験の作業スペース。URL にしたときに同じ examId・variant へ戻らないもの (`.`・`..`・空文字・対にならない
 * サロゲート) は null で、開けない問題パッケージとして断る (`classWorkspaceFor` と同じ)。
 */
export function examWorkspaceFor(examId: string, variant: string | null): ExamWorkspace | null {
  return ifUrlReturns(
    () => examWorkspace(examId, variant),
    (w) => examWorkspacePath(w, ''),
    examWorkspaceFromPath
  );
}

/**
 * 配布物の補助の指定と、SEB で開く指定の有無 (`classWorkspaceFor` に渡す分)。方針と違い、読み込んだ場所の指定は引き継がない
 * (指定の無い配布物は今と同じに動く)
 */
export function settingsOfPackage(pkg: AnyClassPackage): Pick<ClassWorkspace, 'assist' | 'seb'> {
  return { assist: ('assist' in pkg && pkg.assist) || null, seb: 'seb' in pkg };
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
