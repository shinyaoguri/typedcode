// @vitest-environment happy-dom
/**
 * Markdown のプレビュー (`documentViews.ts` の `mountMarkdownPreview`) のテスト (#1082)。
 *
 * 本物の `AuthorWorkspace` を fake のフォルダ (`fakeDirectoryHandle.ts`) で回し、`EditorArea` と同じく
 * 文書・索引のどの変更でも `update` を呼ぶ。描き直したかは、レンダラの呼び出し (本物の `renderMarkdown` を
 * 数える包みで渡す) と、表示領域の子要素の置き換え (MutationObserver の childList) で見る。
 */

import { renderMarkdown } from '@typedcode/app-ui/markdown';
import { describe, expect, it, vi } from 'vitest';
import { AuthorWorkspace } from '../../workspace/authorWorkspace.js';
import { MaterialFolder } from '../../workspace/materialFolder.js';
import { FakeFileSystem } from '../../workspace/__tests__/fakeDirectoryHandle.js';
import { documentKindFor, mountMarkdownPreview, resolveView } from '../documentViews.js';

const P1 = '# 最大値\n\n数列の最大値を**出力**する。\n\n- 1 行目\n- 2 行目\n';
const FILES: Record<string, string> = {
  'p1.problem.yaml': 'format: tc-problem/1\nid: p1\ntitle: 最大値\nstatement: p1.md\n',
  'p1.md': P1,
  'p2.problem.yaml': 'format: tc-problem/1\nid: p2\ntitle: 合計\nstatement: p2.md\n',
  'p2.md': '# 合計\n',
};

async function openWorkspace(files: Record<string, string> = FILES) {
  const fs = new FakeFileSystem('教材', files);
  const folder = new MaterialFolder(fs.root());
  const workspace = new AuthorWorkspace(folder);
  await workspace.refresh();
  for (const path of ['p1.md', 'p2.md']) {
    if (path in files) await workspace.open(path);
  }
  return { fs, folder, workspace };
}

/** p1.md のプレビューを描き、`EditorArea` と同じくどの変更でも `update` を呼ぶ */
function mountP1Preview(workspace: AuthorWorkspace, host: HTMLElement = document.createElement('div')) {
  const renders: string[] = [];
  const instance = mountMarkdownPreview(
    {
      path: 'p1.md',
      host,
      workspace,
      setView: () => undefined,
      openExport: () => undefined,
      importFile: async () => null,
    },
    (markdown) => {
      renders.push(markdown);
      return renderMarkdown(markdown);
    }
  );
  const unsubscribe = workspace.onChange(() => instance.update());
  // 記録は microtask で callback へ渡るので、callback で受けた数と、まだ渡っていない数 (takeRecords) を足す
  let delivered = 0;
  const observer = new MutationObserver((records) => {
    delivered += records.length;
  });
  observer.observe(host, { childList: true });
  return {
    host,
    instance,
    renders,
    /** マウントした後の、表示領域の直下の子要素の置き換えの回数 */
    replacements: () => {
      delivered += observer.takeRecords().length;
      return delivered;
    },
    dispose: () => {
      unsubscribe();
      observer.disconnect();
      instance.dispose();
    },
  };
}

/** 共通のレンダラの HTML を表示領域に入れたときの innerHTML (従来の描き方の結果) */
function expectedHtml(markdown: string): string {
  const reference = document.createElement('div');
  reference.innerHTML = renderMarkdown(markdown);
  return reference.innerHTML;
}

function typeTenTimesInto(workspace: AuthorWorkspace, path: string): void {
  for (let i = 0; i < 10; i++) workspace.setText(path, `${workspace.document(path)!.text}x`);
}

describe('Markdown preview (documentViews)', () => {
  it('renders the open document through the shared renderer when mounted', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    expect(preview.host.innerHTML).toBe(expectedHtml(P1));
  });

  it('does not run the renderer again while another document is edited ten times', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    preview.renders.length = 0;
    typeTenTimesInto(workspace, 'p2.md');
    expect(preview.renders).toEqual([]);
  });

  it('keeps its child nodes while another document is edited ten times', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    typeTenTimesInto(workspace, 'p2.md');
    expect(preview.replacements()).toBe(0);
  });

  it('keeps its child nodes when another document is saved and the index is refreshed', async () => {
    const { workspace } = await openWorkspace();
    workspace.setText('p2.md', '# 合計を出す\n');
    const preview = mountP1Preview(workspace);
    await workspace.save('p2.md');
    await workspace.refresh();
    expect(preview.replacements()).toBe(0);
  });

  it('shows text appended to the same document right away', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    workspace.setText('p1.md', `${P1}\n追記した段落\n`);
    expect(preview.host.innerHTML).toBe(expectedHtml(`${P1}\n追記した段落\n`));
  });

  it('becomes empty when the same document is emptied', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    workspace.setText('p1.md', '');
    expect(preview.host.innerHTML).toBe('');
  });

  it('shows the earlier text again when an edit to the same document is undone', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    workspace.setText('p1.md', '');
    workspace.setText('p1.md', P1);
    expect(preview.host.innerHTML).toBe(expectedHtml(P1));
  });

  it('shows the file contents after the same document is reloaded from the folder', async () => {
    const { fs, workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    fs.writeExternally('p1.md', '# 外部で書き換えた\n');
    await workspace.reload('p1.md');
    expect(preview.host.innerHTML).toBe(expectedHtml('# 外部で書き換えた\n'));
  });

  it('renders on mount even when the previous preview on the same host rendered the same text', async () => {
    const { workspace } = await openWorkspace();
    const host = document.createElement('div');
    mountP1Preview(workspace, host).dispose();
    mountP1Preview(workspace, host);
    expect(host.innerHTML).toBe(expectedHtml(P1));
  });

  it('renders on mount for a newly opened folder whose file has the same text', async () => {
    const host = document.createElement('div');
    mountP1Preview((await openWorkspace()).workspace, host).dispose();
    mountP1Preview((await openWorkspace()).workspace, host);
    expect(host.innerHTML).toBe(expectedHtml(P1));
  });

  it('leaves the host empty when disposed', async () => {
    const { workspace } = await openWorkspace();
    const preview = mountP1Preview(workspace);
    preview.dispose();
    expect(preview.host.innerHTML).toBe('');
  });

  it('does not read the open document from the folder while it re-renders', async () => {
    const { folder, workspace } = await openWorkspace();
    const readText = vi.spyOn(folder, 'readText');
    mountP1Preview(workspace);
    workspace.setText('p1.md', `${P1}\n追記\n`);
    workspace.setText('p1.md', '');
    workspace.setText('p1.md', P1);
    expect(readText).not.toHaveBeenCalled();
  });
});

describe('Markdown preview registered for .md files', () => {
  /**
   * 危険な属性・要素を含む本文。happy-dom (21) では DOMPurify が実ブラウザと同じには sanitize しない (見出しの
   * タグを落とし、onerror を残す) ので、ここでは「共通のレンダラ (marked + DOMPurify) の出力と同じになる」ことだけを
   * 見る。DOMPurify を通さずに marked だけで描くと見出しのタグが残って一致しない。危険な属性が残らないことは
   * 実ブラウザの E2E (`author-workspace.spec.ts`) が見る。
   */
  const DANGEROUS =
    '# 問題\n\n<img src="x.png" onerror="alert(1)">\n\n<a href="javascript:alert(1)" onclick="alert(2)">リンク</a>\n\n<script>alert(3)</script>\n';

  it('renders exactly the HTML of the shared renderer', async () => {
    const { workspace } = await openWorkspace({ ...FILES, 'p1.md': DANGEROUS });
    const view = resolveView(documentKindFor('p1.md'), 'preview');
    const host = document.createElement('div');
    view.mount!({
      path: 'p1.md',
      host,
      workspace,
      setView: () => undefined,
      openExport: () => undefined,
      importFile: async () => null,
    });
    expect(host.innerHTML).toBe(expectedHtml(DANGEROUS));
  });
});
