# macOS の Safe Exam Browser で TypedCode を使う (設定・当日の流れ・制約)

Safe Exam Browser (SEB) は、試験の間ほかのアプリを使えなくするブラウザです。SEB で端末を封じ、TypedCode で書いた過程を残すと、役割を分けられます ([ADR-0008](adr/0008-exam-fullscreen-request-not-enforce.md)・[ADR-0064](adr/0064-seb-mode-with-config-key-attestation.md))。この文書は、macOS の SEB で TypedCode の試験を行う教員に向けて、設定と当日の流れをまとめたものです (#1041)。

**実機で確かめたのは 1 台だけです** (M1 の MacBook Air、macOS 27.3.1、SEB 3.7.2)。Moodle への提出はまだ確かめていません (#1070)。使う前に、試験と同じ端末・回線・設定ファイルで、解錠から提出まで一度通してください。

SEB で受けるように指定した試験ファイルを SEB の中で開くと、SEB から読んだ設定の値を、サーバが時刻つきで署名した記録が証明に残ります (#1052)。ただし、作問画面ではまだ SEB を指定できません (#1051)。設定の値を知っていれば SEB の外でも同じ記録を作れるので、SEB を使ったかどうかは、試験監督の側でも確かめてください。

## SEB の設定

SEB の設定ファイル (`.seb`) を作り、次のとおりにします。右の列は、設定ファイルの中の名前です。

| 設定 | 値 | 名前 |
|---|---|---|
| 開始 URL | TypedCode の URL のパスの前に `/seb` を付けたもの。試験は `https://<TypedCode のホスト>/seb/exam`。Moodle などから開くときも、リンク先を `/seb/exam` にする | `startURL` |
| ブラウザの種類 | Force Modern | `browserWindowWebView` = 3 |
| ダウンロード | 許可する (答案の ZIP の保存に要る) | `allowDownloads` = true |
| アップロード | 許可する (試験ファイルの選択に要る。既定は不許可) | `allowUploads` = true |
| URL フィルタの content filter | 使わない (旧式の WebView に戻る) | `URLFilterEnableContentFilter` = false |
| 画面の取得 | 許可しない (既定のまま。理由は下の「画面共有」) | `allowScreenCapture` と `browserMediaCaptureScreen` を入れない |
| 端末の封じ方 | 自動 (macOS のアセスメントモードが使われる) | `lockdownModePolicy` = 0 |
| 終了リンク | 答案の提出が済んだ後のページに置く | `quitURL` |

`/seb` を付けずに開くと、C / C++ と Python を実行できません。

### URL フィルタを使うとき

URL フィルタは使わなくても構いません。使うときは、次を許可します。

| 相手 | 用途 |
|---|---|
| TypedCode のエディタのホスト | エディタ本体、Pyodide の本体、アイコン |
| TypedCode の API のホスト | 人間確認の判定、時刻の署名 |
| `https://challenges.cloudflare.com` | 人間確認 (Turnstile) |
| `https://assets.typedcode.dev` | C / C++ のコンパイラ |
| `https://cdn.jsdelivr.net` | Python の追加ライブラリ (numpy など) |
| `https://pypi.org`、`https://files.pythonhosted.org` | Python のパッケージ |

`https://static.cloudflareinsights.com` と `https://cloudflareinsights.com` は利用状況の計測だけに使うので、止めても動作は変わりません。値の正本は [`deliveryHeaders.ts`](../packages/editor/src/config/deliveryHeaders.ts) と [`origins.ts`](../packages/code-runtime/src/origins.ts) です。

## 当日の流れ

1. 受験者は、先にほかのアプリを終えてから `.seb` を開きます。別の `.seb` で SEB を開いていたら、一度終了してから開き直します
2. 試験ファイル (`.tcexam`) を、SEB の中でダウンロードします
3. `/seb/exam` で試験ファイルを選びます
4. 画面共有を聞かれたら「画面共有なしで使用」を選びます
5. 監督コードで解錠して受験します
6. 答案の ZIP を書き出し、提出します
7. **提出が済んでから**、終了リンクで SEB を終えます

人間確認では、チェックを押すように求められることがあります。確認が通らなくても受験は始まり、そのことが記録に残ります。

## 知っておくこと

### 画面共有

SEB の中では、画面共有を使わないでください。

- 画面の取得を許す設定にすると、SEB はアセスメントモードを使わなくなり、端末の封じ方が変わります
- 許しても、撮れた画像に試験の画面は写らず、後ろのデスクトップだけが写りました
- macOS の画面収録の許可と、SEB の起動し直しが要ります

画面共有なしで受けたことは記録に残ります。SEB で受けた試験では、それ自体を不審な点として扱わないでください。

### 終了しても答案が端末に残る

SEB を終了しても、書きかけの答案と記録は端末に残ります。同じ端末で同じ試験ファイルを開くと、続きから再開できます。SEB が途中で落ちたときは、これで復旧できます。

共用の端末では、次に同じ試験ファイルを開いた人に、前の人の答案が見えるおそれがあります。起動時に Cookie を消す SEB の設定 (`examSessionClearCookiesOnStart`) では消えませんでした。共用の端末では、受験者ごとに macOS のユーザーを分けるか、試験ごとに端末を初期化してください。

### 日本語入力

確定・取り消し・再変換が、ふだんどおりに記録されます。US キーボードでの再変換は Control + Shift + R です。

### 同じ Mac で動かしているサーバ

アセスメントモードの間は、SEB 以外のアプリの通信が止まります。リハーサルで開発サーバを同じ Mac に置くと、エディタは開けますが、時刻の署名は付きません。署名まで確かめるには、公開している環境を使ってください。

## 確かめた範囲

**確かめたこと** (2026-12-29、上の実機で 1 回ずつ)

- 練習の画面での日本語入力、C・Python (`input()`)・JavaScript の実行、ZIP の書き出しと検証
- 本物の人間確認と、時刻の署名 (ベータ版)
- 試験ファイルの選択、監督コードでの解錠、C の実行、ZIP の書き出し、終了リンクでの終了、試験ファイルと突き合わせた検証 (開発サーバ)
- SEB を指定した試験ファイルで、SEB の中で受けた記録が付き、`verify-cli --require-seb` に合格すること (2026-12-30。開発サーバ、アセスメントモードなし)

**分かっている制約**

- `/seb` の無い URL では、C / C++ と Python を実行できない
- 作問画面では、SEB を使う試験だと指定できない (#1051)。指定の無い試験では、SEB の中で受けたことは証明に残らない
- SEB の中で受けた記録は、設定の値を知っていれば SEB の外でも作れる。サーバに届かなければ付かない

**まだ確かめていないこと**

- Moodle の小テストと課題への提出 (#1070)
- アセスメントモードの間に、SEB の中で受けた記録が付くこと (#1052)
- URL フィルタを使った設定
- ほかの Mac・macOS・SEB の版、多人数での同時受験、学内の回線
- Windows と iOS の SEB (対象にしていない)
