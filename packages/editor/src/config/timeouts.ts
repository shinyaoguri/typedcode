/**
 * Workers (Cloudflare) 呼び出しのタイムアウト定数 (#324)。末尾に通知の表示時間も置く。
 *
 * 教室の不安定網や Workers の応答遅延で fetch が無応答のまま張り付くと、署名キューの
 * `flushing` が解除されず、session/start を待つタブ作成や best-effort のはずの export 前
 * 認証が無限に待たされる。応答が無いときは上限で諦め、既存の失敗経路 (リトライ・失敗
 * attestation) に合流させる。
 */

/** Workers への 1 回の fetch (verify-captcha / session/start / checkpoint/sign) の上限。 */
export const WORKERS_FETCH_TIMEOUT_MS = 10_000;

/**
 * best-effort モード (`capabilities.preExportBestEffort`: exam / class。assignment は casual と同じくブロックし、`.tcclass` の方針が上書きする) での
 * export 前認証全体 (Turnstile スクリプト読込 + チャレンジ + 検証) の予算。
 * 超過したら失敗 attestation を記録して ZIP を出す。casual (best-effort でない) には適用しない。
 */
export const PRE_EXPORT_VERIFICATION_BUDGET_MS = 15_000;

/**
 * export で署名 cp の到着を待つ上限 (`SignedCheckpointService.waitForFlush`)。全タブを同時に待つので、タブの数に
 * よらず 1 回の export でこの時間まで (#1186)。応答待ちの送信が残っていてもこの時間で書き出しに戻る (#1009)。
 * 署名は時刻の証拠で、届かなくても export は続ける (ADR-0027 の劣化モード)。
 * 待つ間に署名が付いたら、最後に付いてからこの時間まで延ばす。延ばしても `SIGNING_FLUSH_MAX_MS` は超えない (#1058)。
 */
export const SIGNING_FLUSH_TIMEOUT_MS = 5_000;

/**
 * 署名が付き続ける間に延ばした待ちの、始まりからの上限 (#1058)。溜めた cp は 1 つずつ順に送るので、片付く時間は
 * 「溜めた数 × 往復」になる。往復約 450 ms (`packages/workers/docs/load.md` の測定) なら、5 分の断で溜まる
 * 30 個と最終 cp の 31 個で 13.95 秒、再送の繰り上げのばらつき (`SIGNING_FLUSH_RESEND_JITTER_MS`) を足して 14.45 秒で、
 * ここに収まる。余裕は 1 個分しか無く、これより長い断や遅い往復では、残りが未署名のまま書き出しに進む。
 */
export const SIGNING_FLUSH_MAX_MS = 15_000;

/**
 * 提出の待ちが、応答の無かった cp の再送を繰り上げるときに散らす窓 (#1058)。教室の通信が戻って一斉に提出しても、
 * 同じ瞬間に送らない (#1008)。待ちの上限に対して十分短く取る。
 */
export const SIGNING_FLUSH_RESEND_JITTER_MS = 500;

/**
 * casual/class/assignment のタブ作成時の認証 (Turnstile スクリプト読込 + チャレンジ + session/start)
 * の予算 (#375)。値は `PRE_EXPORT_VERIFICATION_BUDGET_MS` と同じ 15 秒だが、使う場所と打ち切った後の
 * 扱いが違うので名前を分ける。
 *
 * 超過したら表示中のチャレンジも打ち切り、失敗 attestation (`failureReason: 'timeout'`) を #0 に
 * 記録して非アンカー (`TypingProof.initialize`、`rootAnchored: false`) で編集を始める。token を得た後の
 * session/start は止めずに裏で待ち、遅れて届いた token は root にも proof にも入れず、署名専用 token
 * (`TabManager.signingOnlyToken`) として署名 cp の送信だけに使う (ADR-0017 / ADR-0027)。
 */
export const TAB_CREATE_VERIFICATION_BUDGET_MS = PRE_EXPORT_VERIFICATION_BUDGET_MS;

/**
 * 署名専用 token (ADR-0027) の再取得のバックオフ (#236。`services/SigningTokenRetry.ts`)。
 * 失敗 n 回目の後は `min(MAX, BASE·2^(n-1))` を上限とする `[上限/2, 上限]` の乱数だけ待つ
 * (5 → 10 → 20 → … → 300 秒で頭打ち)。上限の 5 分は「弱回線で大人数が同時に叩かない間隔」として
 * #236 で決めた値。
 */
export const SIGNING_TOKEN_RETRY_BASE_MS = 5_000;
export const SIGNING_TOKEN_RETRY_MAX_MS = 5 * 60_000;

/**
 * `online` イベントで再取得を早めるときに散らす窓 (#236)。教室の端末が同じ瞬間に online へ戻っても、
 * Turnstile + session/start をこの幅に一様に散らす (100 台で 1 秒あたり 7 本ほど)。
 */
export const SIGNING_TOKEN_ONLINE_JITTER_MS = 15_000;

/**
 * SEB の記録 (#1052) で、URL を変えてから SEB の鍵のハッシュが変わるのを待つ上限と、見直す間隔。macOS の SEB 3.7.2 は
 * `updateKeys` の callback を呼ばないので、値が変わったことで計算し直しの終わりを知る (`services/SebAttestationRecorder.ts`)。
 */
export const SEB_KEY_CHANGE_TIMEOUT_MS = 2_000;
export const SEB_KEY_POLL_MS = 50;

/**
 * 通知 (`showNotification`) を出しておく時間 (#1229)。文の長さ ÷ 読む速さ (全角の文字 / 秒) で決め、下限と上限で
 * 挟む。計算は `app/notificationDuration.ts`。
 */
export const NOTIFICATION_CHARS_PER_SECOND = 8;
export const NOTIFICATION_MIN_MS = 2_000;
export const NOTIFICATION_MAX_MS = 8_000;

/** 通知の読み上げの領域を空にしてから文を入れるまでの間 (#1232)。間を置かないと、同じ文の 2 回目が変化として伝わらない */
export const NOTIFICATION_ANNOUNCE_DELAY_MS = 100;
