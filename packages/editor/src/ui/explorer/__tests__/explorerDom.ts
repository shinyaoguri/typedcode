/** エクスプローラーのユニットテストで使う DOM (`index.html` の `#explorer` と右の境目と `.workbench` のうち、`ExplorerPanel` が触る要素) と、行の読み方 */

export const EXPLORER_HTML = `
  <button id="toggle-explorer-btn"></button>
  <button id="toggle-sidebar-btn"></button>
  <aside id="explorer" data-open="false">
    <button data-action="close"></button>
    <div class="explorer-body">
      <div data-role="tree"></div>
      <p data-role="empty"></p>
      <input type="file" multiple hidden data-role="picker">
    </div>
  </aside>
  <hr id="explorer-sash">
  <main class="workbench"></main>`;

export const panel = () => document.getElementById('explorer')!;
export const region = (role: string) => panel().querySelector<HTMLElement>(`[data-role="${role}"]`)!;
export const items = (kind?: string) => [
  ...panel().querySelectorAll<HTMLElement>(kind ? `[data-explorer-item="${kind}"]` : '[data-explorer-item]'),
];
