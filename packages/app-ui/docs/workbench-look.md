# packages/app-ui — 画面の見た目の決まり (VS Code に合わせる)

エディタ・作問画面 (`/author`)・検証 Web の見た目を、**拡張機能を入れた VS Code for the Web** にそろえるための決まり (#1432)。エディタは段階を分けて移している途中で、残りは #1550 にある。色・枠・寸法を変えるとき、画面に部品を足すときに読む。独自の飾りを足さず、VS Code に同じ役の部品があれば、その場所・色・寸法に合わせる。

## 枠の並び

| 枠 | 位置・大きさ | 地の色 |
|---|---|---|
| タイトルバー | 上端、35px。下に 1px の境界線 | `--titlebar-bg` |
| アクティビティバー | 左端、48px。右に 1px の境界線 | `--activitybar-bg` |
| サイドバー | アクティビティバーの右。右に 1px の境界線 | `--sidebar-bg` |
| タブの列 | エディタの上、35px。下端の線は選ばれたタブの所だけ切れる | `--tab-bg` |
| エディタ | 中央 | `--bg-primary` |
| パネル | エディタの下・右 | `--panel-bg` |
| ステータスバー | 下端、22px。上に 1px の境界線 | `--statusbar-bg` |

タイトルバーは 3 つのアプリで同じ (#1636。[`styles/layout/_titlebar.css`](../styles/layout/_titlebar.css))。中央にファイルを探す欄 (`.command-center`)、右端に開閉のボタン (`.titlebar-actions` の中の `.layout-toggle`) を、左のサイドバー・下のパネル・右のサイドバーの順に置く。左は空ける。

- **探す欄**は、押すか Ctrl/Cmd+P で、ファイル名で開く一覧 ([`src/quickOpen.ts`](../src/quickOpen.ts)) を出す。欄の文字は、開いているフォルダの名前か、無ければ「ファイル名で開く」。Ctrl/Cmd+P は、一覧を出せない間もブラウザの印刷に渡さない
- **開閉のボタンは、パネルを開閉しても動かさない** (#1613)。今は使えないものも、隠さずに `disabled` にする。その画面に無いパネルのボタンは置かない
- **ロゴ・アプリの名前・日時は入れない** (#1554)。VS Code と同じく、名前と日時はステータスバーに出す
- **帯は、どれもタイトルバーの上に並べる** (上から beta の印・規約の通知・続いている知らせ)。ブラウザで動く VS Code と同じ順で、画面全体に掛かる知らせがアプリの操作より先に目に入る。帯が出入りすると、バーは 1 行分動く

どのアプリかは、ステータスバーの左端の項目 (`.status-remote`) が示す。VS Code がリモートの接続先を出す所で、文言は「TypedCode」(エディタ)・「TypedCode 作問」・「TypedCode 検証」。地は青で、エディタの試験だけ「TypedCode 試験」とし、赤いバーの地と文字を入れ替えた色にする (SEB の中の名前と色は下の「例外」)。押せる部品ではない。

今の日時は、エディタのステータスバーの右端に出す。全画面の試験では OS の時計が見えないため。

VS Code の「問題」パネルに当たる一覧 (教材の誤り・警告) を作問画面に置くときは、**「指摘」と呼ぶ**。作問画面で「問題」は試験の問題を指すので、同じ言葉を使わない。

## 部品

**同じ役の部品は、CSS と振る舞いを `packages/app-ui` に 1 つだけ置き、3 つのアプリが使う** (#1550)。アプリの CSS に同じクラスの見た目を書き直さない。写しを持つと、片方だけが直って見た目がずれる (#1551 の前の検証 Web のバー)。足りない見た目があれば、共通の側に足す。使う画面の無い部品は作らない。

部品を足す・移すときは、CSS、振る舞い、この文書の決まり、アプリどうしを同じ値と比べる E2E (`workbench-look.spec.ts`) を同じ PR で入れる。

### 左端のバーと設定メニュー (#1551)

CSS は [`styles/components/_activitybar.css`](../styles/components/_activitybar.css)、メニューの開閉は [`src/dropdownMenu.ts`](../src/dropdownMenu.ts)。

```html
<div class="activitybar">
  <div class="activitybar-top"><!-- ビューのボタン。今出しているものに active -->
    <button class="activitybar-item active" title="エクスプローラー"><i class="codicon codicon-files" aria-hidden="true"></i></button>
  </div>
  <div class="activitybar-bottom"><!-- 歯車だけ -->
    <div class="activitybar-menu-container">
      <button class="activitybar-item" id="settings-btn" aria-controls="settings-dropdown" title="設定"><i class="codicon codicon-settings-gear" aria-hidden="true"></i></button>
      <div class="activitybar-dropdown" id="settings-dropdown"><!-- button か a の .dropdown-item と .dropdown-divider --></div>
    </div>
  </div>
</div>
```

- **上はビュー、下は歯車 1 つ**。表示言語・テーマ・外へのリンクは、バーに並べずに歯車のメニューへ入れる。項目の間に区切り線は置かない
- エディタの「証明をダウンロード」と「問題を読み込む」はビューではないが、学生が最後に押す提出の入口なので、バーに残している
- **幅は 48px、画面の幅が 768px 以下なら 40px** (アイコンは 24px と 20px。#1570)。狭いときの寸法も共通の CSS にある。アプリの CSS で変えない
- **`title` を付ける**: ポインタを載せたときの名前の札と、支援技術に伝える名前になる
- **メニューの並びは 3 つのアプリで同じ**: 設定 (表示言語・テーマ)、アプリだけの操作、外へのリンク、バージョン情報・ライセンス。組の間に `.dropdown-divider` を置く
- 右端には、選んでいる値 (`.dropdown-item-value`) か、別のタブで開く印 (`.dropdown-external-icon`) だけを置く
- メニューの寸法と色は、右クリックのメニュー (`_context-menu.css`) と同じ。VS Code のメニューにアイコンは無いが、日本語と英語のどちらの画面でも表示言語の項目を見つけられるように、このメニューには付ける

### ボタンと入力欄 (#1558)

CSS は [`styles/components/_controls.css`](../styles/components/_controls.css)。アプリの CSS には置き場所 (余白・並び・伸び方) だけを書き、高さ・色・書体・角丸を書き直さない。

| クラス | 使う所 |
|---|---|
| `.btn .btn-primary` | その画面でいちばん使う操作。1 つの組に 1 つだけ |
| `.btn .btn-secondary` | ほかの操作と、取り消し。入と切を切り替えるものは `aria-pressed` を付ける (入のときは青い地) |
| `.btn .btn-danger` | 消すと戻せない操作を確かめるボタン。取り消しの側は `.btn-secondary` |
| `.btn .btn-on-strip` | 色の付いた帯の上。地は帯の色のまま、文字の色の枠で示す |
| `.btn-block` | 上のどれかに重ねる。置いた所の幅いっぱいにする |
| `.icon-btn` | アイコンだけのボタン (サイドバーの見出し・タブの列の端・ダイアログの閉じる印)。`title` と `aria-label` を付ける。開いている・入のものは `aria-expanded` / `aria-pressed` / `.active` |
| `.icon-btn .icon-btn-primary` | その画面でいちばん使う操作のアイコン (エディタの実行と停止)。文字の色を、開いている・入のものと同じ `--text-primary` にする |
| `.icon-btn .layout-toggle` | パネルの開閉。`<i>` を 2 つ、閉じているとき (枠だけの `layout-…-off`)・開いているとき (塗りつぶし) の順に入れ、状態は `aria-pressed` で示す |
| `.icon-btn .icon-btn-text` | 短い文字を添えるアイコンのボタン |
| `.text-input` | 1 行と複数行の入力欄・選択肢。コードを書く欄だけ `.text-input-mono` を重ねる |

- **ボタンの文字は、ブラウザの既定の書体にしない**: `button` と入力欄は本文の書体を継がないので、`_controls.css` が全部に `font-family: inherit` を付ける。書体を指定するのは等幅にするときだけ
- **フォーカスの枠を消さない**: `outline: none` を書くなら、代わりの印を同じ場所に付ける
- 押せないボタンは `disabled` か `aria-disabled="true"` で示し、薄くする (0.5)。色を別に決めない

### 見出しと下のパネル (#1561)

CSS は [`styles/components/_pane.css`](../styles/components/_pane.css)。アプリの CSS には、枠の幅・置き場所・地の色だけを書く。

| クラス | 使う所 |
|---|---|
| `.pane-header` > `.pane-title` + `.pane-actions` | サイドバーと横のパネルの見出し。右端の `.pane-actions` に `.icon-btn` を並べ、閉じる印は最後に置く |
| `.pane-title-name` | `.pane-title` に重ねる。フォルダの名前など、利用者が付けた名前を大文字にせずに出す |
| `.panel-header` > `.panel-tabs` + `.pane-actions` | 下のパネルの上端 |
| `.panel-tab` | 下のパネルのタブ (`role="tab"` と `aria-selected`)。中身が 1 つしか無いパネルでは、押せない見出しに `.active` を付ける |
| `.count-badge` | タブやボタンに添える件数 |

見出しと下のパネルのタブは、文字だけにする。アイコンや下の線を足さない。

### サイドバーの境目 (#1608)

CSS は [`styles/components/_sash.css`](../styles/components/_sash.css)、振る舞いは [`src/paneSash.ts`](../src/paneSash.ts)。使うのはエディタのエクスプローラー。作問画面の幅は固定で、検証 Web は以前からの自分の境目を使っている。

```html
<aside aria-labelledby="…"><!-- display: contents -->
  <div id="explorer">…</div>
  <hr class="sash" aria-orientation="vertical" aria-label="…">
</aside>
<main class="workbench">…</main>
```

- **帯はパネルと、残りの幅を取る要素の間に並べる**。4px の帯を境界線に重ね、並びの幅は取らない。フォーカスを受けるので、パネルと同じランドマークに入れる (外に置くと axe の `region` に掛かる)
- **`aria-controls` を付けない**: `dialogA11y.ts` は `aria-controls` の付いた要素を、メニューを開くボタンとして扱う。付けると、パネルの中から開いたダイアログを閉じたときに、フォーカスが元のボタンではなく境目へ移る
- **既定の幅 (`flex-basis`) と、狭める限度 (`min-width`) は、アプリの CSS の 2 つの要素に書く**。`PaneSash` は読むだけ。パネルは `flex-shrink: 1` にして、画面が狭くなったら縮める
- 操作は VS Code と同じ: 限度の半分より狭い所まで引くと閉じる。閉じていても、左端のバーの右を引くと開く。ダブルクリックで既定の幅に戻る。色 (`--focus-border`) は、ポインタを載せて 0.3 秒たつか、引いている間に付く
- 矢印キーで幅を変えられるのは VS Code に無い操作で、ドラッグできない人のために足している

### ダイアログ (#1563)

CSS は [`styles/components/_dialog.css`](../styles/components/_dialog.css)。操作を求める画面・知らせる画面・記録を止める画面・試験の開始の画面が、全部これを使う。

`.modal-overlay` (幕) > `.modal-dialog` (箱) > `.modal-header` (印と見出し) + `.modal-body` (中身) + `.modal-footer` (ボタン) の形にする。ボタンが無ければ `.modal-footer` は省く。

| クラス | 使う所 |
|---|---|
| `.modal-overlay.modal-blocking` | 後ろの画面を見せずに止めるもの (試験の開始・画面共有の停止・別のタブで再開した) |
| `.modal-overlay.modal-topmost` | どの画面よりも前に出すもの (起動できない・二重に開いた) |
| `.modal-dialog.modal-wide` | 一覧や長い文を持つもの (幅 600px)。ほかの幅にするときは `--dialog-width` を付ける。既定は 480px |
| `.modal-dialog.modal-warning` / `.modal-danger` | 見出しの印の色だけを変える。戻せない操作は danger |
| `.modal-hint` / `.modal-note` (`-warning` / `-danger`) | 補足の文 / 目に留めてほしい文 |
| `.modal-list` / `.modal-progress` / `.modal-steps` | 印の付いた一覧 / 進み具合の線 / 順に進む段 (`data-status`) |

- **その場で組み立てられるものは `showModal` で作る**。自分で枠を書くのは、`index.html` に置いて起動の失敗でも出すものと、中身が動き続けるもの (画像の拡大表示・試験の開始) だけ。どちらも役割とフォーカスは `dialogA11y.ts` が付ける
- **角・影・余白・見出しの大きさをアプリの CSS で書き直さない**。アプリの CSS に書くのは、そのダイアログだけが持つ中身
- **ボタンは、左から取り消し・そのほかの選択・勧める操作の順**。右端が `.btn-primary` か `.btn-danger` になる
- **長い中身は `.modal-body` の中で送る**。低い画面でも見出しとボタンの列は見えたままになる。箱や幕に `overflow` を付けない
- 開閉は幕の `.hidden` か、DOM に足す・外すだけで表す。別の印 (`.active` など) を作らない

### ファイルのタブ (#1561)

CSS は [`styles/components/_tabs.css`](../styles/components/_tabs.css)、並べ替えは `src/tabDragReorder.ts`。`.editor-tabs-container` > `.editor-tabs` > `.editor-tab` の中に、`.tab-icon`・`.tab-filename`・アプリの印 (未保存・検証の状態)・`.icon-btn .tab-close-btn` の順に置く。

- 閉じる印は、選んでいるタブと、ポインタかフォーカスのあるタブにだけ見せる。ポインタを載せられない端末では、いつも見せる
- アプリの印の見た目は、そのアプリの CSS に置く

### ターミナル (#1567)

`packages/code-runtime` の `CTerminal` が、VS Code の標準の配色 (`terminal.*`) を明暗で持ち、`<html data-theme>` の変化に従って切り替える。地はパネルの地 (`--panel-bg`) と同じ。置く側の CSS は、ターミナルの周りの余白にも同じ地を塗る。

### 知らせ (#1559)

知らせは、続いているものと、1 回きりのものを分け、同じ場所に重ねない。

- **続いているもの** (保存の失敗・試験の条件・画面共有なし) は、タイトルバーの上の **1 行の帯**に出す。いくつあっても帯は 1 本で、いちばん大事な 1 件だけを短い文で出し、残りは右端の件数から開く一覧に入れる。CSS と振る舞いはエディタの `_notice-bar.css` と `ui/components/NoticeBar.ts` にある (使うのがエディタだけなので、共通の側には置いていない)
- **1 回きりのもの** (操作を断った・保存した) は、**右下**に数秒だけ出す。VS Code の通知と同じ場所
- エディタの位置を何度も動かさない: 帯が出ると 1 行分だけ下がるが、2 件目からは動かず、一覧はエディタの上に重ねて開く

帯の枠は [`styles/components/_strip.css`](../styles/components/_strip.css) の `.strip` (#1565)。続いている知らせ・練習の規約の通知・beta の印が使う。高さ 34px・13px の文字・左詰めで、色は案内 (そのまま)・注意 (`.strip-warning`)・失敗 (`.strip-danger`) の 3 つだけ。作問画面の beta の印も同じ。

## 色

正本は [`styles/variables/_colors.css`](../styles/variables/_colors.css) で、3 つのアプリが先に読む。値は VS Code の標準テーマ **Dark Modern / Light Modern** (出典は [microsoft/vscode](https://github.com/microsoft/vscode) の `extensions/theme-defaults/themes/`。MIT License)。アプリの CSS に同じ名前の変数を書き直さない。検証 Web だけの色 (コードの色分けと行番号) は `packages/verify/src/styles/variables/_colors.css` に置く。

| 変数 | VS Code の色の名前 | 暗い | 明るい |
|---|---|---|---|
| `--bg-primary`・`--tab-bg-active` | `editor.background`・`tab.activeBackground` | `#1f1f1f` | `#ffffff` |
| `--bg-secondary`・`--sidebar-bg`・`--panel-bg`・`--titlebar-bg`・`--activitybar-bg`・`--tab-bg`・`--statusbar-bg` | `sideBar.background` ほか | `#181818` | `#f8f8f8` |
| `--border-color`・`--statusbar-border` | `sideBar.border` ほか | `#2b2b2b` | `#e5e5e5` |
| `--text-primary` | `foreground` | `#cccccc` | `#3b3b3b` |
| `--text-secondary`・`--tab-fg` | `tab.inactiveForeground` | `#9d9d9d` | `#616161` |
| `--accent-primary`・`--focus-border`・`--tab-active-indicator`・`--statusbar-remote-bg` | `button.background`・`focusBorder`・`tab.activeBorderTop`・`statusBarItem.remoteBackground` | `#0078d4` | `#005fb8` |
| `--accent-secondary` | `button.hoverBackground` | `#026ec1` | `#0258a8` |
| `--button-secondary-bg` / `--button-border` | `button.secondaryBackground` / `button.secondaryBorder` | `#313131` / `#3c3c3c` | `#e5e5e5` / `#cecece` |
| `--toolbar-hover-bg` | `toolbar.hoverBackground` | `rgba(90, 93, 94, .31)` | `rgba(184, 184, 184, .31)` |
| `--button-danger-bg` / `--button-danger-hover-bg` | (VS Code に無い。白い文字が 4.5:1 を満たす赤) | `#d13b3b` / `#b02020` | 同じ |
| `--link-text` | `textLink.foreground` | `#4daafc` | `#005fb8` |
| `--list-active-bg` / `--list-active-fg` | `list.activeSelectionBackground` / `…Foreground` | `#04395e` / `#ffffff` | `#e8e8e8` / `#000000` |
| `--bg-hover` | `list.hoverBackground` | `#2a2d2e` | `#f2f2f2` |
| `--bg-input` / `--border-input` | `input.background` / `input.border` | `#313131` / `#3c3c3c` | `#ffffff` / `#cecece` |
| `--scrollbar-thumb` | `scrollbarSlider.background` | `rgba(121, 121, 121, .4)` | `rgba(100, 100, 100, .4)` |
| `--badge-bg` / `--badge-fg` | `badge.background` / `badge.foreground` | `#616161` / `#f8f8f8` | `#cccccc` / `#3b3b3b` |

意味と種別を示す色 (#1567):

| 変数 | 使う所 |
|---|---|
| `--accent-success` / `-warning` / `-danger` / `-info` | 印・線・点。暗いテーマでは文字にも使える |
| `--text-success` / `-warning` / `-danger` | 意味を示す文字。淡い地の上でも、明暗とも 4.5:1 に届く |
| `--tint-success` / `-warning` / `-danger` / `-info` | 意味を示す淡い地。上に置く文字は `--text-primary` か、同じ意味の `--text-*` |
| `--chart-*` | 良し悪しではない種別を見分ける印 (VS Code の `charts.*`)。操作ログの左の線と、再生の印 |
| `--on-accent` / `--on-bright` | 濃い地 / 明るい地の上の文字 |
| `--backdrop` | ダイアログの後ろの幕 |

**色と書体の値を書くのは `styles/variables/` の中だけ**。アプリと部品の CSS は変数で書き、足りなければ変数を足す。`font-family` は `inherit` か `var(--font-ui)` か `var(--font-mono)` (コード・ハッシュ・鍵の指紋) にする。予備の値 (`var(--x, #fff)`) は付けない。`src/__tests__/styleVariables.test.ts` が、直接書いた色・書体と、定義の無い変数を見つける。

CSS の変数を読めない所は、同じ値を自分で持つ: Monaco (`src/monacoThemes.ts`)、ターミナル (`packages/code-runtime/src/terminal/terminalThemes.ts`)、CSS より先に出るエディタの起動中の表示 (`packages/editor/index.html`)、ブラウザの枠の色 (`theme-color`)。検証 Web のグラフの系列の色 (`packages/verify/src/charts/`) は、データの種類を見分けるもので、画面の部品の色ではない。

標準のテーマから変えた所:

- **文字は 4.5:1 を満たす値にする** (WCAG 1.4.3。`a11y-axe.spec.ts` が見る): 成功・警告・危険の色 (`--accent-success` など) は、文字や印に使うので明暗ごとに読める値を選んだ。暗いテーマの行番号は、標準の `#6E7681` も組み込みの `vs-dark` の `#858585` も届かないので `#8B8B8B` にする (#1489)。エディタと作問画面は `src/monacoThemes.ts`、検証 Web のコードの表示は `--line-number-fg` に同じ値を置く (C のターミナルは行番号を出さない)。コメントの色も明るくしてある (`src/monacoThemes.ts`)
- **暗いテーマの副のボタンは地を塗る** (`#313131`): 標準は地が透明で、枠が薄い
- **Monaco の明るいテーマ `vs` は地だけを `#FFFFFF` に定義し直す**: 組み込みの地は `#FFFFFE` で、タブ・パネルの白とそろわない

## 寸法

| 部品 | 値 |
|---|---|
| 本文 | 13px。書体は `--font-ui` (OS の標準の書体) |
| タブ | 高さ 35px。選ばれたタブの上端に 1px の線 |
| サイドバーの見出し | 高さ 35px、11px、通常の太さ |
| サイドバーの区画の見出し | 高さ 22px、11px、太字 |
| 一覧の行 | 高さ 22px。選ばれた行は地の色だけで示す (左の色の線は付けない) |
| ステータスバー | 高さ 22px、12px |
| ボタン・入力欄 | 高さ 26px、13px、角丸 4px。フォーカスは 1px の枠 (ボタンは外側に 2px 離し、入力欄は内側) |
| アイコンだけのボタン | 22px 角、角丸 4px。フォーカスは内側に 1px の枠 |
| 左端のバーの項目 | 48px 角。選ばれた項目の左端に 2px の線。フォーカスは内側に 1px の枠 |
| 右クリックのメニュー・設定メニュー | 項目の高さ 24px。選んでいる項目は `--accent-primary` の地に白い文字 |

## アイコン

3 つのアプリとも、VS Code と同じ [Codicons](https://github.com/microsoft/vscode-codicons) だけを使う (#1446 / #1556)。CSS は [`styles/icons/_codicons.css`](../styles/icons/_codicons.css)、一覧は [Codicons の一覧](https://microsoft.github.io/vscode-codicons/dist/codicon.html)。

- **大きさは 16px、アクティビティバーとダイアログの見出しは 24px**。違う大きさにするのは、案内の画面で絵として見せる所だけで、その `i` か親に `--codicon-size` を付ける (`.親 i { font-size }` は Codicons の指定に負けて効かない)
- **名前は `codicon codicon-save` のように完全な文字列で書く**。分けて組み立てると、`src/__tests__/codicons.test.ts` が実物の一覧と照合できない
- 飾りなので `aria-hidden="true"` を付け、意味は文言か `aria-label` で伝える
- 共有する部品 (`src/modal.ts`・`aboutDialog.ts`・`fileTree.ts`) が自分で出すアイコンは `src/icons.ts` から取る

同じ意味には同じアイコンを使う。

| 意味 | 名前 |
|---|---|
| エクスプローラー / 確認・テスト結果 / 書き出し・配布物 | `files` / `beaker` / `package` |
| アプリの設定 / 試験の設定を開く | `settings-gear` / `settings` |
| エディタのアプリの印 / 試験中の印 / 作問のアプリの印 / 検証のアプリの印・証明のファイル | `code` / `lock` / `edit` / `shield` |
| 下・左・右のパネルの開閉 (開いている) | `layout-panel` / `layout-sidebar-left` / `layout-sidebar-right` |
| 同じく、閉じている | `layout-panel-off` / `layout-sidebar-left-off` / `layout-sidebar-right-off` |
| 証明のダウンロード / 問題を読み込む / コードの救出 / データのリセット | `download` / `go-to-file` / `save-as` / `discard` |
| 保存 / すべて保存 / 分割 / ターミナル | `save` / `save-all` / `split-horizontal` / `terminal` |
| 実行・再生 / 一時停止 / 停止 | `play` / `debug-pause` / `debug-stop` |
| 足す / 消す / 閉じる・外す / やり直す・再検証 / 元に戻す | `add` / `trash` / `close` / `refresh` / `discard` |
| フォルダ / 開いたフォルダ・フォルダを開く | `folder` / `folder-opened` |
| 新しいファイル / 新しいフォルダ / ファイルを開く / 投入欄 | `new-file` / `new-folder` / `go-to-file` / `inbox` |
| 問題 / 本文 / コード / ヒント / 解答例 / テストケース | `notebook` / `file-text` / `file-code` / `lightbulb` / `check` / `checklist` |
| 試験 / 授業 / 持ち込み資料 / 提出物の一覧 | `mortar-board` / `book` / `attach` / `table` |
| 表示言語 / テーマ / ライセンス・利用規約 / 鍵 / 外へのリンク | `globe` / `color-mode` / `law` / `key` / `link-external` |
| 操作ログ / イベント数 / ハッシュチェーン / 保存の状態 | `output` / `list-ordered` / `link` / `database` |
| プログラムの引数 / 一緒にコンパイルするファイル / 入力の終わり / 実行環境のリセット | `symbol-parameter` / `layers` / `debug-disconnect` / `debug-restart` |
| 画面共有 / 画面共有なし / 削除したファイル / 差分 / コピー | `device-desktop` / `eye-closed` / `archive` / `diff` / `copy` |

状態:

| 状態 | 名前 |
|---|---|
| 合格・一致 / 不一致・誤り | `pass` / `error` |
| 注意・指摘 / 情報 | `warning` / `info` |
| まだ確かめていない / 判断できない | `circle-large-outline` / `question` |
| 段階の進み具合: いま進めている段階 (回さないとき) | `record` |
| 確かめている | `loading` と `codicon-modifier-spin` (動きを減らす設定では回さない) |
| 取り消した・確かめられない / 止めた | `circle-slash` / `stop-circle` |
| 前回の結果 (今の内容ではない) | `history` |
| 時間切れ / 実行時エラー | `watch` / `bug` |

`verified` (チェックの付いた印) は使わない。証明のファイルやアプリの印に付けると、検証に通ったように見える。

## 使わないもの

- **アプリごとの色の帯** (画面の上端の線、色を塗ったステータスバー): 作問 = 紫・検証 = 緑の塗り分けは #1432 でやめた
- **色の札** (アプリの名前を書いた色付きの丸い札)
- **独自のカード** (影・大きな角丸・色の付いた枠で囲んだ箱): 区切りは 1px の線と地の色で付ける。検証 Web の結果も、下のパネルと右のサイドバーの区画に並べる (#1442)

## 例外: 試験の赤と、SEB の中の青とオレンジ

エディタの試験だけは、画面の上端の線とステータスバーを赤くし、左端のアプリの名前を「TypedCode 試験」にする (#1548 / #1554 / #1565)。試験とほかを取り違えると、記録や提出の扱いが変わる。受ける人にも、離れて見る監督者にも、試験中とひと目で分かる必要がある。練習・授業・課題の区別は、画面の色にも文言にも出さない。

SEB を指定した試験を SEB の中で開いたとき (`html[data-seb-mode="inside"]`) だけは、赤の代わりに SEB のロゴの色にし、名前を「TypedCode 試験 (SEB)」にする (#1625)。ステータスバーが青、上端の線と名前の地がオレンジ。SEB の外で開いたときと、SEB を指定しない試験は赤のまま。**この色を、SEB で正しく受けたことの印として扱わない**: SEB の中かの判定は偽装でき、配ったものと違う設定の SEB でもこの色になる。確かめるのは、署名付きの記録の検証 (`--require-seb`)。

色は `_colors.css` の `:root[data-mode="exam"]` が、ステータスバーの変数を上書きして決める。ステータスバーに項目を足すときは、`--statusbar-*` の変数の色だけを使う (地が赤や青になっても読める)。

## 確かめ方

色・タブの線・左端の項目・アイコンの大きさは `packages/e2e/tests/workbench-look.spec.ts` が明暗の両方で見る (値はテストに書き写してある)。左端のバーと設定メニューは、3 つのアプリを同じ値と比べる。アイコンの名前は `src/__tests__/codicons.test.ts` が見る。見た目は `npm run shots -w @typedcode/e2e` で撮って目で見る。
