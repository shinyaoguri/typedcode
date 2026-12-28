/**
 * DeleteFileDialog - ファイルの削除の確認 (#1311。エクスプローラーの「削除」)
 *
 * 削除は一覧と提出から外す操作で、コードと記録は「閉じたタブ」に残る (ADR-1311)。Escape・外側のクリックは取り消し。
 *
 * 状態契約 (packages/editor/docs/state-contract.md): overlay に `data-dialog="delete-file"`、ボタンは
 * `data-action="cancel"` / `"delete"`。
 */

import { escapeHtml } from '@typedcode/shared';
import { t } from '../../i18n/index.js';
import { showModal } from '../components/Modal.js';

/** 確認する。「削除」を押したら true */
export async function confirmDeleteFile(filename: string): Promise<boolean> {
  let confirmed = false;
  await showModal({
    title: t('deleteFileDialog.title'),
    icon: 'codicon codicon-warning',
    variant: 'danger',
    dialogName: 'delete-file',
    closeOnOverlayClick: true,
    content: `
      <p>${escapeHtml(t('deleteFileDialog.warning', { name: filename }))}</p>
      <p>${escapeHtml(t('deleteFileDialog.kept'))}</p>
    `,
    buttons: [
      { text: t('common.cancel'), type: 'cancel', action: 'cancel' },
      {
        text: t('deleteFileDialog.confirm'),
        type: 'danger',
        icon: 'codicon codicon-trash',
        action: 'delete',
        onClick: () => {
          confirmed = true;
          return true;
        },
      },
    ],
  });
  return confirmed;
}
