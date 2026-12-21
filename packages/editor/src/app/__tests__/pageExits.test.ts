// @vitest-environment happy-dom
/**
 * 別のページへ移る導線を止める (#1054)。SEB には戻るボタンが無いので、リンクを押しても移らない。保存のための
 * `a[download]` (証明・救出の ZIP) は止めない。見た目と移るだけの項目を隠すのは CSS (`styles/components/_seb.css`)。
 */

import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { blockPageExits } from '../pageExits.js';

/** 押したときに既定の動作 (移る・保存する) が止められたか */
function pressed(element: Element, type: 'click' | 'auxclick' = 'click'): boolean {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true });
  element.dispatchEvent(event);
  return event.defaultPrevented;
}

beforeAll(() => blockPageExits(document));

beforeEach(() => {
  document.body.innerHTML = `
    <p>See <a id="link" href="https://example.test/"><i id="icon"></i>the page</a>.</p>
    <a id="download" href="blob:proof" download="proof.zip">Download</a>
    <a id="no-href">Not a link</a>
    <button id="button" type="button">Button</button>
  `;
});

describe('blockPageExits', () => {
  it('stops a click on a link from leaving the page, also when the click lands on an element inside it', () => {
    expect([pressed(document.getElementById('link')!), pressed(document.getElementById('icon')!)]).toEqual([
      true,
      true,
    ]);
  });

  it('stops a middle click on a link from opening the page elsewhere', () => {
    expect(pressed(document.getElementById('link')!, 'auxclick')).toBe(true);
  });

  it('keeps a download link working, because saving the proof leaves no page', () => {
    expect(pressed(document.getElementById('download')!)).toBe(false);
  });

  it('leaves clicks on anything that is not a link alone', () => {
    expect([pressed(document.getElementById('no-href')!), pressed(document.getElementById('button')!)]).toEqual([
      false,
      false,
    ]);
  });
});
