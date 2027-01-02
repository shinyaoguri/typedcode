/**
 * 作問画面の書き出しの配線 (ADR-1445)。どの試験定義を選んでいるか・書き出せない理由・押したときの書き出しを持ち、配布のビュー
 * (`ExportView`) に渡す。`AuthorPage` は、フォルダの切り替えと、ファイルやサイドバーの口だけを渡す。
 *
 * - 理由は、開いている試験定義なら打っている途中の内容から出す (`workspace/exportReasons.ts`)。押したときは `AuthorWorkspace.buildExamBundle` が
 *   保存済みの内容で判定し直し、入力の条件・実施のしかた・区分も保存済みの試験定義から読む (`exportConditions`)
 * - 試験定義は、エディタで開いたものを選ぶ。選んだものが無ければ最初のもの
 */

import { canonicalizeStartToken, isNoProctorCodeStartToken } from '@typedcode/shared';
import { CAN_SET_INPUT_CONDITIONS, type ExamPackageFormat, resolvePackageFormat } from '../config/packageSpec.js';
import { examKeyTrust } from '../authorityKeyTrust.js';
import { createDistribution, exportConditions, omitsProctorCode } from '../distribution.js';
import { createExamLinks } from '../examLinks.js';
import { t } from '../i18n/index.js';
import type { Finding } from '../verification/problemFindings.js';
import { type AuthorWorkspace, type IndexedExam, problemName } from '../workspace/authorWorkspace.js';
import { examSeb } from '../workspace/examSeb.js';
import { exportReasons, type FixTarget } from '../workspace/exportReasons.js';
import { workspaceBasename } from '../workspace/paths.js';
import { downloadFile } from './download.js';
import { showExportResult } from './exportResult.js';
import { ExportView, gapText } from './ExportView.js';

export interface ExportCenterHost {
  /** 書き出した後の画面を足す場所 */
  readonly root: HTMLElement;
  /** その試験の採用した問題を配布できない理由 (`WorkspaceChecks.examFindings`) */
  examFindings(examPath: string): readonly Finding[];
  /** 直す場所を開く。試験定義なら試験の設定を開く */
  openTarget(target: FixTarget): void;
  saveAll(): void;
  newExam(): void;
  /** 選んでいる試験定義か、その内容が変わった */
  onTargetChange(exam: IndexedExam | undefined): void;
}

/** 選んだ `.seb` の警告の数。SEB を持てない形式 (legacy の試験) では、指定を使わないので 0 */
function sebWarningCount(exam: IndexedExam, workspace: AuthorWorkspace, format: ExamPackageFormat): number {
  if (exam.status !== 'ok') return 0;
  if (exam.definition.kind === 'exam' && !CAN_SET_INPUT_CONDITIONS[format]) return 0;
  const seb = examSeb(exam.path, exam.definition, workspace.index, import.meta.env.VITE_EDITOR_URL);
  return seb.state === 'ok' ? seb.warnings.length : 0;
}

export class ExportCenter {
  readonly view: ExportView;
  private workspace: AuthorWorkspace | null = null;
  private unsubscribe: (() => void) | null = null;
  private selected: string | null = null;
  private building = false;
  private wasDirty = false;

  constructor(private readonly host: ExportCenterHost) {
    this.view = new ExportView({
      onSelect: (path) => this.select(path),
      onOpenExam: (path) => host.openTarget({ path, section: 'basic' }),
      onFix: (target) => host.openTarget(target),
      onSaveAll: () => host.saveAll(),
      onNewExam: () => host.newExam(),
      onBuild: () => void this.build(),
    });
    // 直しながら、前に押したときの誤りを出し続けない
    this.view.secrets.element.addEventListener('input', () => this.view.clearError());
  }

  /** 教材フォルダを開いた */
  setWorkspace(workspace: AuthorWorkspace): void {
    this.unsubscribe?.();
    this.workspace = workspace;
    this.selected = null;
    this.view.clearError();
    this.unsubscribe = workspace.onChange((change) => {
      const { kind } = change;
      if (change.kind === 'moved' && change.from === this.selected) this.selected = change.to;
      const dirty = workspace.dirtyCount() > 0;
      if (kind === 'document' && (dirty || this.wasDirty)) this.view.clearError();
      this.wasDirty = dirty;
      this.refresh();
    });
    this.refresh();
  }

  /** 書き出す試験定義を選ぶ */
  select(path: string): void {
    if (path !== this.target) this.view.clearError();
    this.selected = path;
    this.refresh();
  }

  /** 今の内容から描き直す */
  refresh(): void {
    const { workspace } = this;
    if (!workspace) return;
    const format = resolvePackageFormat();
    const inputs = {
      unsaved: workspace.dirtyPaths(),
      format,
      exists: (path: string) => workspace.listedPath(path) !== undefined,
    };
    const entries = workspace.index.examDefinitions.map(({ path }) => {
      const exam = workspace.currentExam(path)!;
      return {
        exam,
        reasons: exportReasons(exam, { ...inputs, findings: this.host.examFindings(path) }),
        sebWarnings: sebWarningCount(exam, workspace, format),
      };
    });
    const { target } = this;
    this.view.render({
      entries,
      target,
      format,
      problemName: (path) => {
        const problem = workspace.problem(path);
        return problem ? problemName(problem) : workspaceBasename(path);
      },
    });
    this.host.onTargetChange(entries.find(({ exam }) => exam.path === target)?.exam);
  }

  /** 選んでいる試験定義 (選んだものが無ければ最初のもの)。試験定義が無ければ null */
  private get target(): string | null {
    const exams = this.workspace?.index.exams ?? [];
    return this.selected !== null && exams.includes(this.selected) ? this.selected : (exams[0] ?? null);
  }

  /** 選んでいる試験定義の採用した問題 (保存済みの内容) を、種類に応じた配布物にしてダウンロードさせる */
  private async build(): Promise<void> {
    const { workspace, target } = this;
    if (!workspace || target === null || this.building) return;
    this.building = true;
    this.view.clearError();
    this.view.setBusy(true);
    try {
      await this.exportTo(workspace, target);
    } catch (error) {
      this.view.showError('failed', error instanceof Error ? error.message : t('author.export.errorGeneric'));
    } finally {
      this.building = false;
      this.view.setBusy(false);
    }
  }

  private async exportTo(workspace: AuthorWorkspace, target: string): Promise<void> {
    const { view } = this;
    const result = await workspace.buildExamBundle(target);
    switch (result.status) {
      case 'dirty':
        return view.showError('dirty', t('author.export.errorDirty', { paths: result.paths.join(', ') }));
      case 'unknown-exam':
        return view.showError('unknown-exam', t('author.export.errorUnknownExam', { path: result.path }));
      case 'invalid':
        return view.showError('invalid', t('author.issues.heading'), result.issues);
      case 'empty':
      case 'no-languages':
        return view.showError(result.status, gapText(result.status));
      case 'ok':
        break;
    }
    const format = resolvePackageFormat();
    const conditions = exportConditions(result.exam, format);
    if (!conditions.ok) return view.showError(conditions.reason, gapText(conditions.reason));
    const secrets = result.exam.kind === 'exam' ? view.secrets.read() : undefined;
    if (secrets === null) {
      view.showError('no-key', t('author.export.errorNoKey'));
      view.secrets.focusMissing();
      return;
    }
    const usesCode = secrets && !omitsProctorCode(result.exam, format);
    if (usesCode && isNoProctorCodeStartToken(canonicalizeStartToken(secrets.proctorToken))) {
      view.showError('reserved-code', t('author.export.errorReservedCode'));
      view.secrets.focusToken();
      return;
    }
    const distribution = await createDistribution(result.exam, result.problems, {
      ...conditions.options,
      secrets,
      materials: result.materials,
      sebConfigKey: result.sebConfigKey,
      now: new Date(),
      format,
    });
    const { filename } = distribution;
    if (distribution.kind === 'class') return downloadFile(filename, distribution.content, 'application/json');
    const links = await createExamLinks(distribution.created.manifest, import.meta.env.VITE_EDITOR_URL);
    const keyTrust = await examKeyTrust(distribution.created.manifest);
    downloadFile(filename, distribution.content, 'application/json');
    showExportResult(this.host.root, distribution.created, filename, links, keyTrust);
  }
}
