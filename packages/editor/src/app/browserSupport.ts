/**
 * 未対応ブラウザの判定 (#596)。
 *
 * E2E は Chromium でしか回していない (ADR-0033) ので、記録させるのは Chromium 系 (Chrome・Edge・Opera・
 * Brave など) だけにする。Safari (WebKit) と Firefox (Gecko) は、IME の composition イベントや画面共有の
 * `getSettings().displaySurface` の扱いなど、確かめていない経路で証明を記録させないために起動を止める。
 * Firefox を通したくなったら、nightly に Firefox の project を足してからここを外す。
 *
 * 見るのは UA 文字列だけ。偽装への耐性ではなく、利用者を対象のブラウザへ案内するための判定。
 * iOS のブラウザは Chrome (`CriOS`)・Edge (`EdgiOS`)・Firefox (`FxiOS`) も WebKit で動き、`Chrome/` や
 * `Firefox/` を名乗らないので WebKit として止まる。
 *
 * 例外は macOS の Safe Exam Browser (SEB) だけ (ADR-0064 の Decision 1 / #1048)。SEB は WebKit で動くので、止めると
 * SEB で受験できない。WebKit で記録・export・検証が通ることは、毎晩の E2E (project `webkit-seb`) が SEB の UA で見張る。
 * UA は偽装できるので、SEB の中で受験したことの保証にはしない (それは ADR-0064 の Decision 3 の記録が受け持つ)。
 */

/** 止める理由 (エンジン)。`other` は Chromium も WebKit も Gecko も名乗らない UA */
export type UnsupportedBrowserReason = 'webkit' | 'firefox' | 'other';

/** SEB が UA に付けるトークン (`SEB/3.7.2` など)。版の数字まで求める */
const SEB_TOKEN = /\bSEB\/\d/;

/** 記録させるブラウザ (Chromium 系と、SEB の中の WebKit) なら `null`、それ以外は止める理由を返す。 */
export function detectUnsupportedBrowser(userAgent: string): UnsupportedBrowserReason | null {
  // `HeadlessChrome/` も含む。Edge (`Edg/`)・Opera (`OPR/`)・Samsung Internet なども `Chrome/` を併記する
  if (/Chrom(e|ium)\//.test(userAgent)) return null;
  if (/Firefox\//.test(userAgent)) return 'firefox';
  if (/AppleWebKit\//.test(userAgent)) return SEB_TOKEN.test(userAgent) ? null : 'webkit';
  return 'other';
}
