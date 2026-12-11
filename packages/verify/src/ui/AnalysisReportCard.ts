/**
 * AnalysisReportCard - 分析層 (ADR-0009) の advisory レポートを表示するカード
 *
 * 重要: ここに出すのは「判定」ではなく「人間レビューの手掛かり」。
 * - 暗号検証 (valid/invalid) とは独立軸 — このカードの内容は検証結果に影響しない
 * - 各 signal の evidence (event index) はクリックでシークバーの当該位置へジャンプし、
 *   採点者が現場を検分できるようにする (ADR-0009 の証拠リンク必須要件)
 * - 分析器の失敗・時間切れ・不正な出力は「シグナルなし」と区別して出す (#301)。カードの
 *   `data-analysis-availability` (complete / partial / unavailable) が状態契約
 * - 分析の材料がどれだけあったか (#721) を、所見とは別の中立な節 (`.analysis-coverage` の data-*) に出す。
 *   バッジ・可用性・要確認度には反映しない。`coverage` の無いレポートでは節ごと出さない (不明であって「十分」ではない)
 */

import {
  escapeHtml,
  type AnalysisCoverage,
  type AnalysisReport,
  type AnalysisSignal,
  type AnalysisDimension,
  type AnalysisSeverity,
  type AnalyzerRunStatus,
  type EvidenceRef,
  type KeystrokeSampleStatus,
} from '@typedcode/shared';
import { t } from '../i18n/index.js';

/**
 * 分析器の実行結果から見た、レポートの可用性 (#301)。
 * - complete: 全分析器が ok (signal 0 件なら「手掛かりなし」と言える)
 * - partial: ok と非 ok が混在 (signal は ok の分析器のものだけ)
 * - unavailable: ok が 1 つも無い (signal 0 件は「分析できなかった」)。`analyzerStatus` の無い
 *   レポートも「分析できたか不明」なので、こちらに倒す
 */
export type AnalysisAvailability = 'complete' | 'partial' | 'unavailable';

export function analysisAvailability(report: AnalysisReport): AnalysisAvailability {
  const statuses = Object.values(report.analyzerStatus ?? {});
  const ok = statuses.filter((s) => s.status === 'ok').length;
  if (ok === 0) return 'unavailable';
  return ok < statuses.length ? 'partial' : 'complete';
}

export class AnalysisReportCard {
  private cardElement: HTMLElement | null = null;

  show(): void {
    this.cardElement = document.getElementById('card-analysis');
    if (this.cardElement) {
      this.cardElement.style.display = '';
    }
  }

  hide(): void {
    this.cardElement = document.getElementById('card-analysis');
    if (this.cardElement) {
      this.cardElement.style.display = 'none';
    }
  }

  render(report: AnalysisReport): void {
    this.show();
    this.cardElement = document.getElementById('card-analysis');
    if (!this.cardElement) return;

    const icon = this.cardElement.querySelector('#analysis-icon');
    const badge = this.cardElement.querySelector('#analysis-badge');
    const content = this.cardElement.querySelector('#analysis-content');

    // advisory なので error クラスは使わない: review/notice あり → warning、無し → success。
    // 分析できなかった分析器がある (#301) なら、手掛かりが無くても success にしない。
    const availability = analysisAvailability(report);
    const notable = report.signals.filter((s) => s.severity !== 'info');
    const stateClass = notable.length > 0 || availability !== 'complete' ? 'warning' : 'success';
    this.cardElement.dataset['analysisAvailability'] = availability;

    if (icon) {
      icon.className = `result-card-icon ${stateClass}`;
    }
    if (badge) {
      badge.className = `result-card-badge ${stateClass}`;
      badge.textContent = this.badgeText(report, availability, notable.length);
    }
    if (content) {
      content.innerHTML = this.renderContent(report, availability);
      this.setupEventListeners(content);
    }
  }

  private badgeText(report: AnalysisReport, availability: AnalysisAvailability, notableCount: number): string {
    if (availability === 'unavailable') return t('analysis.unavailable');
    if (notableCount > 0) return `${t('analysis.reviewPriority')} ${(report.reviewPriority * 100).toFixed(0)}%`;
    return availability === 'partial' ? t('analysis.partiallyUnavailable') : t('analysis.noSignals');
  }

  private renderContent(report: AnalysisReport, availability: AnalysisAvailability): string {
    // 「シグナルなし」と言えるのは全分析器が ok のときだけ (#301)。
    let signals = '';
    if (report.signals.length) {
      signals = `<ul class="analysis-signal-list">${report.signals.map((s) => this.renderSignal(s)).join('')}</ul>`;
    } else if (availability === 'complete') {
      signals = `<div class="analysis-no-signals">${t('analysis.noSignals')}</div>`;
    }

    let unavailableNote = '';
    if (availability !== 'complete') {
      const key = availability === 'unavailable' ? 'analysis.unavailableNote' : 'analysis.partialNote';
      unavailableNote = `
      <div class="analysis-unavailable-note">
        <i class="fas fa-triangle-exclamation"></i>
        <span>${t(key)}</span>
      </div>`;
    }

    const status = report.analyzerStatus ?? {};
    const versions = Object.entries(report.analyzerVersions)
      .map(([id, v]) => {
        const s = status[id];
        // id / version / message は外部分析器が決められる未信頼の文字列 (#301)。
        const label = `${escapeHtml(id)}@${escapeHtml(v)}`;
        if (!s || s.status === 'ok') return `<span class="analysis-analyzer" data-analyzer-status="ok">${label}</span>`;
        const detail = s.message ? `: ${escapeHtml(s.message)}` : '';
        return `<span class="analysis-analyzer unavailable" data-analyzer-status="${escapeHtml(s.status)}">${label} (${this.statusLabel(s.status)}${detail})</span>`;
      })
      .join(', ');

    return `
      <div class="analysis-advisory-note">
        <i class="fas fa-info-circle"></i>
        <span>${t('analysis.advisory')}</span>
      </div>
      ${unavailableNote}
      ${signals}
      ${report.coverage ? this.renderCoverage(report.coverage) : ''}
      <div class="analysis-versions">${t('analysis.analyzers')}: ${versions}</div>
    `;
  }

  /** 分析の材料の節 (#721)。数値の出所は shared の `summarizeAnalysisCoverage` で、ここでは数え直さない。 */
  private renderCoverage({ keystrokeSamples, editEvidence }: AnalysisCoverage): string {
    const shares: ReadonlyArray<[kind: string, label: string, chars: number]> = [
      ['keystroke', t('analysis.coverage.evidenceKeystroke'), editEvidence.keystrokeChars],
      ['editor-assist', t('analysis.coverage.evidenceEditorAssist'), editEvidence.editorAssistChars],
      ['ime', t('analysis.coverage.evidenceIme'), editEvidence.imeChars],
      ['recorded-separately', t('analysis.coverage.evidenceRecordedSeparately'), editEvidence.recordedSeparatelyChars],
      ['unattributed', t('analysis.coverage.evidenceUnattributed'), editEvidence.unattributedChars],
    ];
    const items = shares
      .map(
        ([kind, label, chars]) =>
          `<div class="analysis-coverage-share" data-edit-evidence="${kind}" data-chars="${chars}"><dt>${label}</dt><dd>${chars}</dd></div>`
      )
      .join('');
    const unattributedNote =
      editEvidence.unattributedEdits > 0
        ? `<p class="analysis-coverage-note">${t('analysis.coverage.unattributedNote', { edits: editEvidence.unattributedEdits })}</p>`
        : '';

    return `
      <section class="analysis-coverage" data-keystroke-samples="${escapeHtml(keystrokeSamples.status)}" data-dwell-samples="${keystrokeSamples.dwellSamples}" data-inserted-chars="${editEvidence.insertedChars}" data-unattributed-edits="${editEvidence.unattributedEdits}">
        <h4 class="analysis-coverage-title">${t('analysis.coverage.title')}</h4>
        <p>${t('analysis.coverage.keystrokeSamples', { count: keystrokeSamples.dwellSamples, required: keystrokeSamples.requiredDwellSamples })}</p>
        <p class="analysis-coverage-note">${this.sampleStatusNote(keystrokeSamples.status)}</p>
        <p>${t('analysis.coverage.editEvidence', { total: editEvidence.insertedChars })}</p>
        <dl class="analysis-coverage-shares">${items}</dl>
        ${unattributedNote}
        <p class="analysis-coverage-note">${t('analysis.coverage.identityNote')}</p>
      </section>`;
  }

  private sampleStatusNote(status: KeystrokeSampleStatus): string {
    switch (status) {
      case 'sufficient':
        return t('analysis.coverage.samplesSufficient');
      case 'insufficient':
        return t('analysis.coverage.samplesInsufficient');
      case 'not-evaluated':
        return t('analysis.coverage.samplesNotEvaluated');
    }
  }

  private statusLabel(status: AnalyzerRunStatus): string {
    switch (status) {
      case 'failed':
        return t('analysis.statusFailed');
      case 'timeout':
        return t('analysis.statusTimeout');
      case 'invalid-output':
        return t('analysis.statusInvalidOutput');
      default:
        return escapeHtml(String(status));
    }
  }

  private renderSignal(signal: AnalysisSignal): string {
    const sevClass = signal.severity === 'info' ? 'info' : 'warning';
    const evidence = signal.evidence.map((ev) => this.renderEvidence(ev)).join('');
    return `
      <li class="analysis-signal ${sevClass}">
        <div class="analysis-signal-header">
          <span class="analysis-severity ${sevClass}">${this.severityLabel(signal.severity)}</span>
          <span class="analysis-dimension">${this.dimensionLabel(signal.dimension)}</span>
          <span class="analysis-scores">
            ${t('analysis.score')} ${(signal.score * 100).toFixed(0)} ·
            ${t('analysis.confidence')} ${(signal.confidence * 100).toFixed(0)}%
          </span>
        </div>
        <div class="analysis-summary">${escapeHtml(this.summaryText(signal))}</div>
        ${evidence ? `<div class="analysis-evidence-row"><span class="analysis-evidence-label">${t('analysis.evidence')}:</span>${evidence}</div>` : ''}
      </li>
    `;
  }

  /** summaryKey があればローカライズし、無ければ summary をそのまま使う。 */
  private summaryText(signal: AnalysisSignal): string {
    if (signal.summaryKey) {
      const localized = t(signal.summaryKey, signal.summaryParams);
      // t() はキー未登録だとキー文字列をそのまま返すので、その場合は summary にフォールバック。
      if (localized && localized !== signal.summaryKey) return localized;
    }
    return signal.summary;
  }

  private renderEvidence(ev: EvidenceRef): string {
    const label =
      ev.toEventIndex !== undefined && ev.toEventIndex !== ev.fromEventIndex
        ? `#${ev.fromEventIndex}–${ev.toEventIndex}`
        : `#${ev.fromEventIndex}`;
    const note = ev.note ? ` title="${escapeHtml(ev.note)}"` : '';
    return `<button type="button" class="analysis-evidence-link" data-event-index="${ev.fromEventIndex}"${note}>${label}</button>`;
  }

  private setupEventListeners(container: Element): void {
    for (const button of container.querySelectorAll<HTMLButtonElement>('.analysis-evidence-link')) {
      button.addEventListener('click', () => {
        const eventIndex = Number(button.dataset['eventIndex']);
        if (!Number.isFinite(eventIndex)) return;
        // ChartController が listen し、シークバーを当該イベントへ移動する。
        document.dispatchEvent(new CustomEvent('verify:seek-to-event', { detail: { eventIndex } }));
      });
    }
  }

  private severityLabel(severity: AnalysisSeverity): string {
    switch (severity) {
      case 'review':
        return t('analysis.severityReview');
      case 'notice':
        return t('analysis.severityNotice');
      default:
        return t('analysis.severityInfo');
    }
  }

  private dimensionLabel(dimension: AnalysisDimension): string {
    switch (dimension) {
      case 'automation':
        return t('analysis.dimensionAutomation');
      case 'keystroke-content-consistency':
        return t('analysis.dimensionKeystrokeContent');
      case 'transcription-topology':
        return t('analysis.dimensionTranscriptionTopology');
      case 'focus-burst-correlation':
        return t('analysis.dimensionFocusBurst');
    }
  }
}
