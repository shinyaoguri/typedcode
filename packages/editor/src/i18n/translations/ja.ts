import type { TranslationKeys } from '../types';

export const ja: TranslationKeys = {
  common: {
    cancel: 'キャンセル',
    close: '閉じる',
    save: '保存',
    error: 'エラー',
    retry: 'リトライ',
    retrying: '再試行中...',
  },

  app: {
    description: 'シンプルなコードエディタ',
    preparing: '準備中...',
    initializing: '初期化中...',
  },

  feature: {
    casual: '練習',
    class: '授業',
    assignment: '課題',
    exam: '試験',
  },

  beta: {
    badge: 'BETA',
    message: '試用版です。授業の提出には安定版を使ってください。',
    openStable: '安定版を開く',
  },

  notFound: {
    title: 'このページはありません',
    body: 'URL が正しいか確かめてください。授業・課題・試験は、先生から配られたリンクから開いてください。',
    openEditor: '練習用のエディタを開く',
  },

  termsNotice: {
    text: '利用を開始すると、利用規約に同意したものとみなします。',
    link: '利用規約',
    ok: 'OK',
  },

  scopeNote: {
    text: '手元の画面からの書き写しや外部の支援の有無は証明しません。',
  },

  settings: {
    help: '使い方',
    verifyProof: '証明を検証',
    github: 'GitHub',
    toggleTheme: 'テーマを切り替え',
    language: '言語',
    about: 'バージョン情報',
    rescue: 'コードを救出 (証明なし)',
    resetAll: 'このモードをリセット',
  },

  quickOpen: {
    label: 'ファイル名で開く',
    placeholder: 'ファイル名の一部を入力',
    empty: '一致するファイルはありません。',
  },
  activityBar: {
    toggleTerminal: 'ターミナルの表示切替',
    toggleLogPanel: 'ログパネルの表示切替',
    runCode: 'コードを実行 (Ctrl+Enter)',
    stopExecution: '実行を停止',
    download: '証明をダウンロード (ZIP)',
    settings: '設定',
    newTab: '新しいタブ',
    loadProblem: '問題を読み込む',
    toggleExplorer: 'エクスプローラーの表示切替',
  },

  explorer: {
    title: 'エクスプローラー',
    newFile: '新規ファイル',
    moreActions: 'その他のアクション',
    importTemplate: 'テンプレート読込',
    deletedFiles: '削除したファイル',
    resize: 'エクスプローラーの幅を変える',
    empty: 'ファイルはありません。',
    closed: '閉じています',
    delete: '「${name}」を削除',
  },

  resetDialog: {
    title: 'このモードのデータをリセット',
    warning: 'この操作は取り消せません！',
    scope: '「${mode}」モード（${count} タブ）の以下のデータが完全に削除されます。ほかのモードのデータは残ります。',
    scopeWorkspace:
      '配布物「${packageId}」の作業スペース（${mode}、${count} タブ）の以下のデータが完全に削除されます。ほかの配布物やモードのデータは残ります。',
    itemTabs: 'このモードのタブとコード',
    itemLogs: 'このモードの操作ログ',
    itemProofs: 'このモードのタイピング証明',
    itemData: 'このモードの保存データ',
    confirmButton: 'このモードをリセット',
    failed:
      'リセットに失敗しました。同じモードを別のタブで開いている場合は閉じて、ページを再読み込みしてからやり直してください。',
  },

  deleteFileDialog: {
    title: 'ファイルを削除',
    warning: '「${name}」を一覧と提出から外します。',
    kept: 'コードと記録はこのブラウザに残ります。エクスプローラーの「…」にある「削除したファイル」から戻せます。',
    confirm: '削除する',
  },

  noOpenFile: {
    title: '開いているファイルはありません',
    description: '書いたファイルは残っていて、提出にも入ります。一覧から選ぶと、続きから記録されます。',
    openList: 'ファイルの一覧を開く',
  },

  processingDialog: {
    title: 'ハッシュチェーン生成中...',
    description: 'PoSW（Proof of Sequential Work）の計算が完了するまでお待ちください。',
    status: '処理中: ${count} 件待機中',
    statusWithProgress: '処理中: ${count} 件待機中 (${processed}/${total} 完了)',
  },

  clangDialog: {
    title: 'Cコンパイラを準備中...',
    description: '初回のみ、コンパイラのダウンロードが必要です。',
    preparing: '実行環境を起動しています...',
    downloading: 'コンパイラをダウンロードしています...',
    loading: 'コンパイラを読み込んでいます...',
    checking: 'コンパイラの動作を確認しています...',
    stepDownload: 'ダウンロードと展開',
    stepLoad: '読み込み',
    stepCheck: '動作確認',
    downloadProgress: '約 ${size} MB のうち ${percent}%',
    downloadReceived: '${received} MB を受信 (展開後。総量は不明)',
    failedTitle: 'コンパイラを取得できませんでした',
    failedHttp: '配信元が応答しませんでした (HTTP ${status})。',
    failedNetwork: '通信できませんでした。ネットワークの接続を確かめてください。',
    failedInterrupted: 'ダウンロードが途中で切れました。',
    failedHint:
      '入力したコードと記録はそのまま残っています。再試行するか、編集に戻って後で「実行」を押し直してください。',
    retry: '再試行',
    back: '編集に戻る',
  },

  verification: {
    title: '人間検証',
    stepPrepare: '認証システムの準備',
    stepChallenge: '人間であることを確認',
    stepVerify: 'サーバーで検証',
    networkError: 'ネットワークエラー',
    retryAttempt: 'リトライ ${current}/${max}',
    retryCountdown: '${seconds}秒後に再試行...',
  },

  terms: {
    title: '利用規約',
    intro: 'TypedCodeをご利用いただく前に、以下の内容をご確認ください。',

    // 操作ログの記録
    operationLogTitle: '操作ログの記録',
    operationLogDesc: 'タイピング証明を生成するため、以下の操作を詳細に記録します。',
    operationLogDetailHeading: '記録される情報：',
    operationLogKeystrokes:
      'キー入力：押下・離上のタイミング、キーコード、修飾キーの状態（Shift、Ctrl、Alt、Meta）、押下時間（ドウェルタイム）',
    operationLogCursor: 'カーソル操作：カーソル位置の移動、テキスト選択範囲の変更、選択方向（左右）',
    operationLogMouse: 'マウス操作：マウスカーソルの座標（100ミリ秒ごとにサンプリング）',
    operationLogContent: 'コンテンツ変更：文字の挿入・削除、変更位置、変更内容',
    operationLogClipboard: '外部入力：ペースト操作、ドラッグ＆ドロップ、入力された文字数',
    operationLogSearch: '検索と置換：検索と置換に使った検索語と置換の文字列、検索の条件、一致した数',
    operationLogWindow: 'ウィンドウ状態：ウィンドウサイズ、フォーカス状態、タブのアクティブ状態、ネットワーク接続状態',
    operationLogNote:
      'これらの操作はタイムスタンプとともに記録され、SHA-256ハッシュチェーンで連結されます。各イベントは前のイベントのハッシュを含むため、改ざんを検知できる構造になっています。',

    // ハッシュチェーンと証明
    hashChainTitle: 'ハッシュチェーンと証明',
    hashChainDesc: 'TypedCodeは、操作ログの整合性と順序を証明するため、暗号学的なハッシュチェーンを構築します。',
    hashChainDetailHeading: '証明の仕組み：',
    hashChainSha256:
      'SHA-256ハッシュ：各操作イベントは直前のイベントのハッシュを含めてハッシュ化され、連鎖的につながります',
    hashChainCheckpoint:
      'チェックポイント：一定間隔でチェックポイントを作成し、証明の区切りを設けます。サーバーの署名を受け取ると、受け取ったことも記録します',
    hashChainPosw:
      'Proof of Sequential Work (PoSW)：以前の形式で記録を始めたタブでは、操作イベントごとに順番どおりの計算を行い、結果を証明に含めます。この計算はWeb Workerでバックグラウンド実行されます。それ以外のタブでは行いません',
    hashChainFingerprint:
      'ブラウザフィンガープリント：証明ファイルには次のブラウザ環境情報が含まれます — ユーザーエージェント、言語設定（優先言語の一覧）、プラットフォーム、CPU コア数、メモリ量、画面（解像度・色深度・表示倍率）、タイムゾーン（UTC との時差）、GPU のベンダー名とレンダラー名、Cookie の有効・無効、Do Not Track の設定、タッチ点数。描画結果（canvas）やインストール済みフォントの一覧は収集しません',
    hashChainSeb:
      'Safe Exam Browser（SEB）の記録：SEB を使う指定のある試験・授業・課題を SEB の中で開くと、ページの URL と、その URL と SEB の設定から計算したハッシュに、サーバーが時刻つきで署名した記録を証明に含めます。SEB の外で開くと、外で開いたことを証明に含めます',
    hashChainNote: 'この仕組みにより、記録された編集の列が後から書き換えられていないことを第三者が検証できます。',

    // Bot検出
    botDetectionTitle: 'Bot検出',
    botDetectionDesc:
      '自動化ツールやボットによる不正な証明生成を抑止するため、<a href="https://www.cloudflare.com/ja-jp/products/turnstile/" target="_blank" rel="noopener noreferrer">Cloudflare Turnstile</a>を使用して人間であることを確認します。',
    botDetectionDetailHeading: '検証タイミング：',
    botDetectionInit: 'ファイル作成時：新しいタブを作成する際に人間検証を実施',
    botDetectionExport: '証明エクスポート時：ファイル出力の直前に最終確認を実施',
    botDetectionNote:
      'Turnstileの検証結果はサーバーでトークンの有効性を確認し、成功した場合のみ証明ファイルに「人間認証済み」として記録されます。',

    // データ保存
    dataStorageTitle: 'データ保存',
    dataStorageDesc:
      '<strong>コード・打鍵内容・個人情報は送信せず、データはブラウザのローカルストレージ（IndexedDB）にのみ保存されます。TypedCode のサーバーへ送るのは、人間確認のための Turnstile トークンと、時刻証明のためのセッション ID・端末 fingerprint のハッシュ・ハッシュチェーンの値と時刻、Safe Exam Browser（SEB）を使う指定のある試験・授業・課題での SEB の記録のためのページの URL と、その URL と SEB の設定から計算したハッシュだけです。</strong>ほかに、アクセス解析のための情報を Cloudflare が集計します（「プライバシーと注意事項」に書いています）。',
    dataStorageDetailHeading: '保存されるデータ：',
    dataStorageCode: 'エディタの内容：作成したコードのソースファイル',
    dataStorageEvents: '操作ログ：すべてのキーストローク、カーソル移動、外部入力のイベントデータ',
    dataStorageHash: 'ハッシュチェーン：証明用の暗号学的ハッシュデータ',
    dataStorageScreenshots: 'スクリーンショット：定期的に撮影された画面キャプチャ画像',
    dataStorageSettings: '設定情報：言語設定、テーマ設定、利用規約への同意状態',
    dataStorageNote:
      'これらのデータはブラウザを閉じても保持されますが、ブラウザのデータ消去や「このモードをリセット」機能で完全に削除できます。証明データを保存したい場合は、必ずエクスポート機能でファイルをダウンロードしてください。',

    // 画面キャプチャ
    screenCaptureTitle: '画面キャプチャ',
    screenCaptureDesc:
      'タイピング証明の信頼性を高めるため、Screen Capture APIを使用して定期的に画面のスクリーンショットを撮影します。',
    screenCaptureDetailHeading: '撮影について：',
    screenCapturePermission:
      '画面共有の許可：初回起動時にブラウザの画面共有ダイアログが表示されます。「画面全体」を選択してください',
    screenCaptureInterval: '定期撮影：30秒ごとに自動的にスクリーンショットを撮影します',
    screenCaptureFocus:
      '離脱と復帰：エディタからフォーカスが外れた直後と、外れている間は5秒ごとに撮影します。編集画面に戻ったときにも撮影します',
    screenCaptureHash: 'ハッシュ化：撮影した画像はSHA-256でハッシュ化され、証明データと紐づけられます',
    screenCaptureStorage:
      '<strong>ローカル保存</strong>：画像データはブラウザ内にのみ保存され、サーバーには送信されません',
    screenCaptureNote:
      '画面共有を停止すると、エディタでの作業を継続できなくなります。再開するには画面共有を再度許可する必要があります。',

    // 証明ファイルのエクスポート
    exportTitle: '証明ファイルのエクスポート',
    exportDesc: '作成した証明データは、JSON形式またはZIP形式でダウンロードできます。',
    exportDetailHeading: 'エクスポート内容：',
    exportJson:
      '証明ファイル（.json）：操作ログ、ハッシュチェーン、PoSWデータ（PoSWを行うタブのみ）、ブラウザフィンガープリント、人間認証結果を含む完全な証明データ',
    exportScreenshots: 'スクリーンショット（.jpg）：撮影された画面キャプチャ画像',
    exportManifest: 'マニフェスト：スクリーンショットのハッシュ値と証明データとの対応情報',
    exportReadme: '説明ファイル（README）：証明の検証方法についての説明',
    exportNote:
      'エクスポートされたファイルは、TypedCode Verifyアプリケーションで検証できます。証明データのみのJSON出力か、スクリーンショットを含むZIP出力かを選択できます。',

    // プライバシーと注意事項
    privacyTitle: 'プライバシーと注意事項',
    privacyDesc: 'TypedCodeが取得する情報と、証明データの取り扱いについてご確認ください。',
    privacyDetailHeading: '取得する情報について：',
    privacyBrowserInfo:
      'ブラウザから一般的に取得可能な環境情報（「ハッシュチェーンと証明」の「ブラウザフィンガープリント」に挙げた項目）のみを使用しており、氏名やメールアドレスなどの個人情報は収集しません',
    privacyTypedContent:
      'ただし、エディタに入力したコードの内容はすべて記録されます。コードの検索と置換に使った検索語と置換の文字列も記録されます',
    privacyScreenshots:
      '画面共有中は画面全体がスクリーンショットとして保存されるため、画面に表示されている他のアプリケーションやウィンドウの内容も記録される可能性があります',
    privacyLocalOnly:
      '<strong>これらのデータはすべてお使いのブラウザ内にのみ保存され、外部サーバーには送信されません</strong>',
    privacyAnalytics:
      'アクセス解析と接続情報：ページの表示の速さと利用状況を知るため、Cloudflare Web Analytics を使います。開いたページの URL、参照元、国、ブラウザ・OS・端末の種類、表示にかかった時間を Cloudflare が集計します。また、通信の性質上、接続元の IP アドレスは Cloudflare に伝わります。コードと操作の記録は含みません',
    privacyExportWarning:
      '証明データをエクスポートして第三者に提出する場合は、ご自身の責任において行ってください。提出先でのデータの取り扱いについては、提出先の規約やプライバシーポリシーをご確認ください',
    privacyNote:
      'エクスポートされた証明データには、タイピング内容やスクリーンショットが含まれます。提出前に内容を確認し、機密情報が含まれていないかご注意ください。',

    agreeCheckbox: '上記の内容を理解し、同意します',
    agreeButton: '同意して開始',
  },

  // 画面の上端の 1 行の帯 (#1559)
  notices: {
    more: 'ほか ${count} 件',
    details: '詳細',
    brief: {
      saveFailed: '答案を保存できていません。この画面を閉じずに、コードをファイルに残してください。',
      sebOutside: 'Safe Exam Browser の外で開いています。このまま続けられます。',
      externalTextInserted: '外からの文字列が答案に入りました。取り消し (Ctrl / Cmd + Z) で元に戻せます。',
      externalTextRefused: '外からの貼り付けとドロップはできません。困っているときは、監督者に知らせてください。',
      inputConditionsUnknown: 'この試験の入力条件を確かめられません。編集と提出はこのまま続けられます。',
    },
  },
  screenCapture: {
    requesting: '画面共有の許可を要求中...',
    permissionDenied: '画面共有の許可が拒否されました',
    notSupported: 'このブラウザでは画面キャプチャがサポートされていません',
    captured: 'スクリーンショットを撮影しました',
    capturedPeriodic: '定期スクリーンショットを撮影しました',
    capturedFocusLost: 'フォーカス喪失後にスクリーンショットを撮影しました',
    capturedFocusRegained: '編集画面に戻ったときにスクリーンショットを撮影しました',
    capturedManual: '手動でスクリーンショットを撮影しました',
    lockTitle: '画面共有が停止されました',
    lockDescription: 'TypedCodeを使用するには画面全体の共有が必要です。',
    resumeButton: '画面共有を再開',
    guideText: '下に表示されているダイアログの<br><strong>「非表示」</strong>をクリックしてください',
    guideHint: 'クリックで閉じる',
    // Error dialog
    errorTitle: '画面共有エラー',
    errorUnknown: '不明なエラーが発生しました',
    errorNotAllowed: '画面共有が許可されませんでした',
    errorNotAllowedDesc: 'ユーザーが画面共有を拒否したか、ブラウザの設定でブロックされています。',
    errorNotSupported: 'Screen Capture API がサポートされていません',
    errorNotSupportedDesc: 'お使いのブラウザは画面キャプチャ機能をサポートしていません。',
    errorNotReadable: '画面を読み取れませんでした',
    errorNotReadableDesc: 'ハードウェアまたはOSレベルで画面のキャプチャに失敗しました。',
    errorOverconstrained: '指定された条件を満たせません',
    errorOverconstrainedDesc: '要求された画面共有の設定がサポートされていません。',
    errorAborted: '画面共有が中断されました',
    errorAbortedDesc: '画面共有の処理中に予期せぬエラーが発生しました。',
    errorSecurityError: 'セキュリティエラー',
    errorSecurityErrorDesc:
      'セキュリティポリシーにより画面共有がブロックされました。HTTPSで接続しているか確認してください。',
    errorOutOfMemory: 'メモリ不足',
    errorOutOfMemoryDesc: 'ブラウザのメモリが不足しているため、画面共有を開始できませんでした。',
    errorMonitorRequired: '画面全体を選択してください',
    errorMonitorRequiredDesc:
      'TypedCodeでは「画面全体」の共有が必要です。ウィンドウやタブではなく、画面全体を選択してください。',
    errorStorageInitFailed: 'ストレージの初期化に失敗しました',
    errorStorageInitFailedDesc:
      'スクリーンショットの保存領域を準備できませんでした。ブラウザのストレージ容量を確認してください。',
    // Error solutions
    solutionTitle: '解決方法',
    solutionRefresh: 'ページを再読み込みしてください',
    solutionCloseOtherTabs: '他のタブやウィンドウを閉じてメモリを解放してください',
    solutionCheckPermissions: 'ブラウザの設定で画面共有の許可を確認してください',
    solutionUseChrome: 'Chrome または Edge ブラウザを使用してください',
    solutionSelectMonitor: '画面共有ダイアログで「画面全体」タブから選択してください',
    solutionClearBrowserData: 'ブラウザのキャッシュとデータをクリアしてください',
    solutionRestartBrowser: 'ブラウザを再起動してください',
    solutionCheckHttps: 'HTTPS接続であることを確認してください',
    solutionFreeMemory: '使用していないアプリケーションを閉じてメモリを解放してください',
    // Screen share choice dialog
    choiceTitle: '画面共有の設定',
    choiceDescription: 'TypedCodeは画面キャプチャを使用して証明の信頼性を高めます。',
    startScreenShare: '画面共有を開始',
    startScreenShareDesc: '推奨：最高の信頼度を確保',
    useWithoutScreenShare: '画面共有なしで使用',
    useWithoutScreenShareDesc: '警告：証明の信頼度が低下します',
    // Opt-out confirmation dialog
    optOutConfirmTitle: '画面共有なしで続行',
    optOutConfirmDescription: '画面共有なしで使用すると：',
    optOutWarning1: '証明の信頼度が低下します（検証時に警告が表示されます）',
    optOutWarning2: '画面共有なしであることがハッシュチェーンに記録されます',
    optOutWarning3: '後から画面共有を有効にすることも可能です',
    optOutConfirm: '理解しました',
    // Opt-out banner
    optedOutBanner: '画面共有なしモードで動作中',
    enableScreenShare: '画面共有を有効にする',
    // Continue without screen share (lock overlay)
    continueWithoutButton: '画面共有なしで継続',
  },

  statusBar: {
    recording: 'Recording',
    events: 'events',
    line: '行',
    column: '列',
    synced: '同期済み',
    syncing: '同期中...',
    pending: '保存待ち',
    degraded: '一部のみ保存',
    failed: '保存失敗',
    selectLanguage: 'プログラミング言語を選択',
    proofStatusTitle: 'タイピング証明の状態',
    eventCountTitle: '記録したイベントの総数',
    clockTitle: '現在の日時',
    hashTitle: '現在のハッシュチェーン',
    syncTitle: 'IndexedDB への同期状態',
    cursorPositionTitle: 'カーソル位置',
  },

  tabs: {
    verifiedTooltip: '認証済み',
    failedTooltip: '認証失敗',
    failureTimeout: 'タイムアウト',
    failureNetworkError: 'ネットワークエラー',
    failureChallengeFailed: 'チャレンジ失敗',
    failureTokenFailed: 'トークン検証失敗',
    failureUnknown: '不明なエラー',
  },

  notifications: {
    authRunning: '人間検証を実行中...',
    authFailed: '認証に失敗しました。もう一度お試しください。',
    authFailedReload: '認証に失敗しました。ページをリロードしてください。',
    newTabCreated: '新しいタブを作成しました',
    defaultLanguageUnavailable:
      'リンクで指定されたプログラミング言語は使えません。新しいファイルは ${language} で作ります。',
    pasteDetected: '外部ペースト（${length}文字）',
    internalPasteDetected: '内部ペースト（${length}文字）',
    dropDetected: 'ドロップ（${length}文字）',
    copyDetected: 'コピー（${length}文字）',
    gettingDeviceInfo: 'デバイス情報を取得中...',
    initializingEditor: 'エディタを初期化中...',
    noActiveTab: 'アクティブなタブがありません',
    alreadyRunning: '既にコードを実行中です',
    languageNotExecutable: '${language} は実行できません',
    languageNotAllowed: 'この試験では ${language} を使えません',
    languageNotSelectable: '${language} は新しく選べない言語です (既存のファイルは開けます)',
    workspaceMoveFailed:
      'いまの作業を保存できなかったため、問題を開きませんでした。作業はこのページに残っています。ブラウザの空き容量を確かめて、もう一度読み込んでください。',
    classMaterialsSaveFailed:
      '配布された教材を保存できなかったため、問題を開きませんでした。作業はこのページに残っています。ブラウザの空き容量を確かめて、もう一度読み込んでください。',
    classMaterialsUnavailable: {
      unreadable: '教材 ${name} をこのブラウザから読めないため、実行しませんでした。',
      'sha256-mismatch': '教材 ${name} の中身が配られたときと違うため、実行しませんでした。',
      others: 'ほかに ${count} 個の教材も渡せません。',
      reload:
        '配られた問題ファイル (.tcclass) を「問題を読み込む」から読み込み直してください。コードと記録は変わりません。',
    },
    examPackageChanged:
      '前の記録を再開しました。選んだ問題パッケージは、この記録の試験とは内容が違います。記録は元の問題のまま続きます。',
    runtimeNotFound: '${language} の実行環境が見つかりません',
    executionFailed: 'コードの実行に失敗しました',
    compilationStarted: 'コンパイル中...',
    executionStarted: '実行中...',
    codeExecution: 'コード実行: ${filename}',
    storageVersionChange:
      '新しいバージョンが別のタブで開かれました。保存を続けるにはこのタブを再読み込みしてください。',
    storageConnectionLost:
      '保存先 (IndexedDB) に接続できなくなりました。再読み込みするか、「コードを救出」でコードを保存してください。',
    storageFull:
      '保存できませんでした。ディスクの空き容量が不足している可能性があります。「コードを救出」でコードを保存し、空き容量を増やしてください。',
  },

  selfReview: {
    title: '提出前の振り返り',
    lead: 'あなたの制作過程の要約です。提出物には全編集履歴が含まれ、採点者も同じ要約を見ます。',
    duration: '作業時間',
    edits: '編集 (挿入/削除)',
    runs: '実行',
    pauses: '長い停止',
    files: 'ZIP に入るファイル (${count} 件)',
    fileClosed: 'タブを閉じています',
    noteLabel: '振り返りノート (任意)',
    notePlaceholder: '工夫した点・詰まった所・参考にしたもの など',
    noteHint: 'ノートは編集履歴と同じく改ざん検出つきで記録され、採点者に表示されます。空欄のままでも提出できます。',
    cancel: 'キャンセル',
    proceed: '書き出しへ進む',
    recorded: '振り返りノートを記録しました',
  },

  export: {
    preAuthFailed: 'エクスポート前の認証に失敗しました',
    cancelled: 'エクスポートがキャンセルされました',
    zipSuccessVerified:
      'ZIPをダウンロードしました。証明${count}件の検証はOKです（ソースや画像との照合は行っていません）',
    verifyFailed: '警告: 証明の検証に通りませんでした（ZIPのダウンロードは済んでいます）',
    verifyUnavailable: 'ZIPをダウンロードしました。エラーのため、証明の検証は行えませんでした',
    classOutputsOmitted:
      '${message}。生成物が合計 5 MiB を超えるため、${files} の生成物は ZIP に入れていません（名前と大きさは attachments.json に残しています）',
    zipFailed: 'ZIPエクスポートに失敗しました',
    noTabs: 'ダウンロードするタブがありません',
    rescueSuccess: 'コードを救出しました（${count}タブ。証明ではありません）',
    rescueJsonFallback: 'ZIPを作れなかったため、コードを1つのJSONファイルで救出しました（証明ではありません）',
    rescueFailed: '救出ファイルを作れませんでした。読み出せたコードはファイルごとのダウンロードを試みました',
    progressTitle: 'ファイルを準備中...',
    phaseVerification: '人間認証',
    phasePreparing: 'データを準備中',
    phaseScreenshots: 'スクリーンショットを取得中',
    phaseGenerating: 'ZIPファイルを生成中',
    statusVerification: '人間であることを確認しています...',
    statusPreparing: 'データを準備しています...',
    statusScreenshots: 'スクリーンショットを取得しています...',
    statusGenerating: 'ZIPファイルを生成しています...',
    statusComplete: '完了',
    statusDraining: '打鍵の記録を処理しています...（残り${count}件）',
    queueNotDrained:
      '打鍵の記録が完了していないため、エクスポートを中止しました（未処理の打鍵を含む証明は検証できなくなるため）。コードはそのまま残っています。数秒待ってから、もう一度ダウンロードしてください。',
  },

  terminal: {
    title: 'TypedCode Terminal',
    cRuntime:
      'C 実行環境 (Clang/WASM)\nWebAssembly上で動作するClangコンパイラを使用。\n標準ライブラリの一部機能に制限があります。',
    cppRuntime:
      'C++ 実行環境 (Clang/WASM)\nWebAssembly上で動作するClangコンパイラを使用。\nC++17準拠。一部のSTL機能に制限があります。',
    jsRuntime: 'JavaScript 実行環境\nブラウザのJavaScriptエンジンで直接実行。\nWeb API（DOM等）は使用できません。',
    tsRuntime:
      'TypeScript 実行環境\nTypeScriptをリアルタイムでトランスパイルして実行。\nブラウザのJavaScriptエンジンで動作。',
    pythonRuntime:
      'Python 実行環境 (Pyodide)\nWebAssembly上で動作するPythonインタプリタ。\nNumPy等の主要パッケージが利用可能。',
    p5Runtime:
      'p5.js 実行環境\nターミナルの隣に描画します。停止するまで動き続けます。\nエクスプローラーの「入力ファイル」に追加した画像と JSON を、loadImage と loadJSON で読めます。\n音の読み込みと、外部との通信は使用できません。',
    notAvailable: 'この言語のターミナルは利用できません。\n対応言語: C, C++, JavaScript, TypeScript, Python',
    runHint: 'Ctrl+Enter または Run ボタンでコードを実行',
    resetRuntime: 'ランタイムをリセット',
    runtimeResetComplete: 'ランタイムのリセットが完了しました。',
    runtimeResetting: 'ランタイムをリセット中...',
    endInput: '入力終了',
    endInputTitle: '入力を終える (EOF を送る。空の行で Ctrl+D と同じ)',
    drawing: '描画',
    closeDrawing: '停止して描画を閉じる',
  },

  shell: {
    hint: '下の $ に続けて、コマンドを打てます。例: gcc ${file} -o main のあとに ./main (help で一覧)',
    help: `使えるコマンド
  gcc main.c           コンパイルする (a.out ができる)
  gcc main.c -o main   できるファイルの名前を main にする
  gcc -c add.c         リンクせずに add.o を作る
  ./main               できたプログラムを動かす
  ./main < in.txt      キーボードの代わりに in.txt を読ませる
  ./main > out.txt     画面の代わりに out.txt に書かせる
  ls, cat, rm          ファイルの一覧、中身、削除
  pwd, echo, clear     今のフォルダ、文字の表示、画面の消去
キー: ↑ で前のコマンド、Tab で名前の補完、Ctrl+C で停止、Ctrl+D で入力の終わり`,
    unsupportedCommand: '${name}: このターミナルでは使えません。使えるコマンドは help で見られます',
    unsupportedSyntax: '「${token}」は、このターミナルでは使えません',
    redirectOnlyPrograms: '< と > は、./main のように自分のプログラムを動かすときだけ使えます',
    cplusplusUnsupported: 'C++ はコマンドではコンパイルできません。C++ のタブで「実行」を押してください',
    singleFolder: 'フォルダは /workspace の 1 つだけで、移動できません',
    sourceProtected:
      '${name}: エディタで開くソースなので、コマンドでは書き換えたり消したりできません。別の名前にするか、エディタで操作してください',
    materialProtected: '${name}: 配られたファイルと実行の結果は、コマンドでは消せません',
    needsDotSlash: '今のフォルダのプログラムは、./${name} と打つと動きます',
  },

  drawing: {
    saveImage: '画像を保存',
    noCanvas: '保存できる絵がまだありません。スケッチが描き始めてから「画像を保存」を押してください。',
    saveTimeout:
      '画像を保存できませんでした。スケッチが応答しません。終わらない繰り返しがないか確かめてください。スケッチは動いたままです。',
    saveFailed: '画像を保存できませんでした。canvas が大きすぎないか確かめてください。スケッチは動いたままです。',
    saveUnsupported:
      '$ save() と saveCanvas() ではファイルを保存できません。描いた絵は、描画の上の「画像を保存」ボタンで保存できます。',
  },

  logViewer: {
    position: '位置: L${line}:C${column}',
    rangeLength: '範囲長: ${length}',
    deleted: '削除: ${count}文字',
    inserted: '挿入: ${count}文字',
    direction: '方向: ${direction}',
    multiLine: '複数行',
    contentChange: '内容変更',
    cursorMove: 'カーソル移動',
    selectionChange: '選択範囲変更',
    externalInput: '外部入力',
    editorInit: 'エディタ初期化',
    snapshot: 'スナップショット',
    mouseOperation: 'マウス操作',
    rangeSelection: '範囲選択',
    characterInput: '文字入力',
    codeExecStart: 'コード実行 (開始)',
    codeExecResult: 'コード実行: ${outcome}',
    outcomeSuccess: '成功',
    outcomeFailure: '失敗',
    outcomeError: 'エラー',
    outcomeAborted: '中止',
    outcomeTimeout: 'タイムアウト',
    codeExecFile: 'ファイル: ${file}',
    codeExecExit: 'exit: ${code}',
    codeExecElapsed: '所要: ${ms}ms',
    reflectionNote: '振り返りノート',
    languageSet: '言語: ${language}',
  },

  events: {
    keyDown: 'キー押下: ${key}',
    keyUp: 'キー離上: ${key}',
    dwellTime: '押下時間: ${time}ms',
    tabActive: 'タブがアクティブになりました',
    tabInactive: 'タブが非アクティブになりました',
    windowFocused: 'ウィンドウがフォーカスされました',
    windowBlurred: 'ウィンドウがフォーカスを失いました',
    windowResize: 'ウィンドウリサイズ: ${width}x${height}',
    initialWindowSize: '初期ウィンドウサイズ: ${width}x${height}',
    networkOnline: 'ネットワーク状態変更: オンライン',
    networkOffline: 'ネットワーク状態変更: オフライン',
    initialNetworkState: '初期ネットワーク状態: ${state}',
    environmentProbe: '環境プローブ (webdriver: ${webdriver})',
    online: 'オンライン',
    offline: 'オフライン',
    mousePosition: 'マウス位置: (${x}, ${y})',
    paste: '外部ペースト: ${length}文字',
    drop: 'ドロップ: ${length}文字',
    selectionClear: '選択解除',
    selectionCount: '${count}文字選択',
    terminalInput: 'ターミナル入力',
    screenShareStart: '画面共有を開始しました',
    screenShareStop: '画面共有が停止されました',
    screenShareResumed: '画面共有を再開しました',
    screenShareOptOut: '画面共有なしモードを選択しました',
    screenshotFailed: 'スクリーンショットを撮れませんでした',
    sebAbsent: 'Safe Exam Browser の外で開きました',
    sebAttestation: 'Safe Exam Browser から読んだ設定の値に、サーバが署名しました',
    sessionResumed: 'セッションを再開しました（リロード後）',
  },

  operations: {
    input: '入力',
    enter: '改行',
    delete: '削除',
    multiCharDelete: '複数文字削除',
    tab: 'タブ',
    imeInput: 'IME入力',
    multiLineChange: '複数行変更',
    paste: 'ペースト',
    drop: 'ドロップ',
    bulkDelete: '一括削除',
    undo: '元に戻す',
    redo: 'やり直し',
    replace: '置換',
    internalPaste: '内部ペースト',
  },

  about: {
    appVersion: 'アプリバージョン',
    proofVersion: '証明フォーマット',
    storageVersion: 'ストレージフォーマット',
    commit: 'コミット',
    lastUpdate: '最終更新',
    buildDate: 'ビルド日時',
    viewOnGithub: 'GitHub で見る',
    licenses: 'オープンソースライセンス',
  },

  duplicateInstance: {
    title: 'TypedCode は既に起動中です',
    description:
      'TypedCode は画面共有を使用するため、複数のタブやウィンドウで同時に使用することはできません。既に別のタブまたはウィンドウで TypedCode が起動しています。',
    hint: '既存のタブに戻るか、このタブを閉じてください。',
    closeThisTab: 'このタブを閉じる',
  },
  instanceConflict: {
    title: 'このタブは別のタブで再開されました',
    description:
      '同じ記録を別のタブまたはウィンドウが続けています。記録が食い違わないよう、このタブでの記録と保存を止めました。ここで編集しても保存されません。',
    hint: 'このタブにしか無いコードがあれば救出してから、このタブを閉じて、もう一方のタブで続けてください。',
    rescue: 'このタブのコードを救出',
    closeThisTab: 'このタブを閉じる',
  },

  bootFailure: {
    title: 'TypedCode を起動できませんでした',
    description: '起動中にエラーが発生しました。保存済みのデータは消えていません。ページを再読み込みしてください。',
    blockedHint:
      '別のタブで TypedCode の古いバージョンが開いています。他の TypedCode のタブを閉じてから再読み込みしてください。',
    reload: '再読み込み',
    detail: 'エラーの詳細',
  },

  storageLow: {
    title: 'ディスクの空き容量が不足している可能性があります',
    description:
      'TypedCode は作業の記録をこの PC に保存します。約 ${size}MB を書き込めるか試しましたが、書き込めませんでした。空き容量が足りない可能性があります。このまま使うと、途中で保存できなくなるおそれがあります。',
    hint: '不要なファイルを削除して空き容量を増やしてから「もう一度確かめる」を押してください。',
    continue: 'このまま続ける',
    retry: 'もう一度確かめる',
  },

  unsupportedBrowser: {
    title: 'サポートされていないブラウザです',
    description: 'TypedCode は Chrome や Edge などの Chromium 系ブラウザでのみ動作します。',
    untestedNote:
      'Safari や Firefox など、それ以外のブラウザでは記録の動作（画面キャプチャや日本語入力など）を確かめていないため、証明を記録できません。',
    hint: '以下のブラウザでアクセスしてください：',
  },

  welcome: {
    title: 'TypedCode',
    tagline: 'タイピング証明エディタ',
    startSection: 'スタート',
    newFile: '新規ファイル',
    importTemplate: 'テンプレート読込',
  },

  idleTimeout: {
    warningTitle: '作業を継続しますか？',
    warningMessage: '長時間フォーカスが外れています。応答がない場合、記録を一時停止します。',
    countdownLabel: '後に記録を停止',
    continueButton: '作業を継続',
    suspendedTitle: '記録を一時停止中',
    suspendedMessage: '長時間の非アクティブ状態により、キーストロークとスクリーンショットの記録を一時停止しました。',
    suspendedHint: '作業を再開するには下のボタンをクリックしてください。',
    resumeButton: '記録を再開',
    titleFlash: '⚠️ 確認が必要です',
  },

  template: {
    confirmTitle: 'テンプレートの読み込み',
    templateName: 'テンプレート名',
    fileCount: 'ファイル数',
    author: '作成者',
    description: '説明',
    filesToCreate: '作成されるファイル',
    warningExistingTabs:
      '今あるファイルは、閉じているものも含めてすべて一覧と提出から外れます。エクスプローラーの「…」にある「削除したファイル」から戻せます。',
    import: '読み込む',
    importing: 'テンプレートを読み込み中...',
    success: '${count}個のファイルを作成しました',
    partialSuccess: '${count}個のファイルを作成しました（一部エラーあり）',
    error: 'テンプレートの読み込みに失敗しました',
    readError: 'ファイルの読み取りに失敗しました',
    invalidFormat: '無効なテンプレート形式です',
    unnamedTemplate: '名称未設定のテンプレート',
    dropTitle: 'テンプレートをドロップ',
    dropHint: 'YAMLファイルをここにドロップして読み込み',
  },

  sessionRecovery: {
    title: '前回のセッションが見つかりました',
    message: '前回のセッションのデータが保存されています。続きから再開しますか？',
    lastActive: '最終アクティブ',
    tabs: 'ファイル',
    eventCount: '${count}件のイベント',
    warning: '「新規セッション」を選択すると、前回のセッションのすべてのデータが削除されます。',
    resume: '再開する',
    startFresh: '新規セッション',
    resuming: 'セッションを再開中...',
    clearing: 'データをクリア中...',
    warningKeep: '「新規セッション」を選ぶと、前回のファイルを残すか、完全に削除するかを選べます。',
    freshMessage: '前回のセッションのファイルをどうしますか？',
    keepHint:
      '「前回のファイルを残す」を選ぶと、前回のファイルと記録はこのブラウザに残り、エクスプローラーの「…」にある「削除したファイル」から開き直せます。',
    deleteHint:
      '「完全に削除する」を選ぶと、前回のセッションのコード・記録・スクリーンショットがすべて削除され、元に戻せません。共有のコンピュータでは、こちらを選んでください。',
    keepPrevious: '前回のファイルを残す',
    deleteAll: '完全に削除する',
    back: '戻る',
    starting: '新しいセッションを開始中...',
  },

  closedTabs: {
    title: '削除したファイル',
    description:
      '削除したファイルと、テンプレートの読み込みや「新規」で外れたファイルです。コードと記録はこのブラウザに残っていて、提出には入りません。開き直すと、提出に戻り、続きから記録されます。',
    empty: '削除したファイルはありません。',
    itemMeta: '${language} ・ ${count}件のイベント ・ ${time}に外しました',
    reopen: '開き直す',
    close: '閉じる',
    loadFailed: '削除したファイルの一覧を読み込めませんでした。',
    reopenFailed: 'ファイルを開き直せませんでした。',
  },

  // 復元時に証明と食い違った元のコードの通知 (#413)
  unprovenContent: {
    title: '証明に記録されなかった編集があります',
    message:
      '前回の終了時に処理待ちだった編集は証明に記録されていないため、エディタには証明に記録されている版を表示しています。元のコードは消さずに保存してあり、差分を確かめたりダウンロードしたりできます。',
    messageSequenceGap:
      '保存されていた記録の途中に欠けている部分があったため、記録を欠けた所の手前までに切り詰め、エディタにはその時点の版を表示しています。その後に書いたコードは消さずに保存してあり、差分を確かめたりダウンロードしたりできます。このタブはこのまま続けて書けます（以降の入力は切り詰めた記録の続きとして記録します）。',
    messageRetiredSpec:
      'このタブは、対応を終えた形式で記録されていたため、記録の続きを書けません。エディタは新しい記録で空の状態から始めています。それまでに書いたコードは消さずに保存してあり、確かめたりダウンロードしたりできます。',
    tabSummary: '${filename}: 元のコード ${original} 文字 → 証明 ${chain} 文字',
    showDiff: '差分を表示',
    download: '元のコードをダウンロード',
    diffLabel: '左: 証明に記録されている版（エディタの内容）／右: 元のコード（読み取り専用）',
    note: '元のコードは救出ファイル（証明なし）にも入ります。必要な部分はエディタに打ち直してください。',
    close: '閉じる',
  },

  // 試験モード (ADR-0006 / ADR-0008)
  exam: {
    problemPlaceholder: '試験モードです。問題はこの欄に表示されます（問題の配布は今後実装予定）。',
    problemUnavailable:
      '問題文を読み込めませんでした。答案の編集と提出はこのまま続けられます。問題文は監督者に確認してください。',
    fullscreenWarning: 'フルスクリーン外で受験中です。記録は継続されますが、この状態は試験ログに残ります。',
    sebOutsideWarning:
      'Safe Exam Browser で開く指定の問題を、その外で開いています。解答と記録は続けられますが、Safe Exam Browser の外で開いたことが記録に残ります。',
    inputConditions: {
      sebRequired: 'この試験は Safe Exam Browser で受けます。',
      externalTextDenied:
        'この試験では、外からの貼り付けとドロップはできません。答案の中のコピーと貼り付けは使えます。',
      externalTextAllowed: 'この試験では、外からの貼り付けとドロップが許可されています。貼った文字列は証明に残ります。',
      assistOff: '次の入力の補助を切ってあります: ${items}',
      assist: { completion: '補完', brackets: '括弧の自動閉じ', indent: '自動インデント', separator: '、' },
      unknown:
        'この試験の入力条件（貼り付けや入力補助の指定）を確かめられません。指定が無い試験と同じ動作で続けます。編集・保存・提出はそのまま行えます。',
    },
    // 試験中に条件と合わない状態が続くとき (#1326 / ADR-1027)
    consultation: {
      externalTextRefused:
        'この試験では、外からの貼り付けとドロップはできません。音声入力などの補助ソフトを使っていて困っているときは、監督者に知らせてください。編集はこのまま続けられます。',
      externalTextInserted:
        '外からの文字列が答案に入りました。元に戻す場合は、取り消し (Ctrl / Cmd + Z) を使ってください。編集はこのまま続けられます。',
      saveFailed:
        '答案の保存に失敗しています。この画面を閉じずに「コードを救出」でファイルに残し、監督者に知らせてください。編集はこのまま続けられます。',
      savedHere: '答案はこの端末に保存されています。',
      recheck: 'もう一度確かめる',
      unchanged: '${time} に確かめ直しました。まだ続いています。',
      details: '監督者に見せる内容',
      dismiss: '閉じる',
      whatHappened: '起きたこと',
      reasons: {
        'seb-outside': 'Safe Exam Browser で受ける試験を、その外で開いている',
        'external-text-inserted': '外からの文字列が答案に入った',
        'external-text-refused': '外からの貼り付けかドロップが、続けて受け付けられなかった',
      },
      when: '時刻',
      lastSaved: '最後に保存できた時刻',
      notSavedYet: 'この画面を開いてからは、まだありません',
      examName: '試験の名前',
      copy: 'コピー',
      copied: 'コピーしました。',
      copyFailed: 'コピーできませんでした。この画面を監督者に見せてください。',
    },
    enterFullscreen: 'フルスクリーンで受験',
    fsEntered: 'フルスクリーン開始',
    fsExited: 'フルスクリーン解除',
    fsDenied: 'フルスクリーン要求が拒否されました',
    fsUnavailable: 'フルスクリーン非対応',
    submitNote: '解答が終わったら ① 下のボタンでログ（ZIP）をダウンロード → ② Moodle に提出してください。',
    downloadButton: 'ログをダウンロード',
    rescueButton: 'コードを救出 (証明なし)',
    toggleProblem: '問題パネルの表示切替',
    gate: {
      title: '試験を開始',
      description: '配布された問題パッケージ（.tcexam）を読み込み、監督が知らせる監督コードを入力してください。',
      descriptionWithoutCode: 'この試験に、監督コードは要りません。準備ができたら「開始」を押してください。',
      fileStepTitle: '受ける試験を選択',
      fileStepDescription:
        '配布された問題パッケージ（.tcexam）を選んでください。監督コードが要る試験では、次の画面で入力します。',
      packageLabel: '問題パッケージ（.tcexam）',
      dropHint: 'ファイルを選択、またはここにドロップ',
      codeLabel: '監督コード',
      startButton: '開始',
      unlocking: '解錠中…',
      errorNoFile: '問題パッケージを選択してください。',
      errorNoCode: '監督コードを入力してください。',
      errorInvalidFile: '問題パッケージの形式が不正です（.tcexam を選択してください）。',
      errorNewerFormat:
        'この問題パッケージはこのエディタが対応するより新しい形式です。最新版のエディタを開いてください。',
      errorUnsupportedFormat:
        'この問題パッケージの形式はもう対応していません。出題者に新しいパッケージを依頼してください。',
      errorLegacyFormat:
        'この問題パッケージは旧い形式です。出題者に、作問画面で書き出し直したパッケージを依頼してください。',
      errorUnusableId:
        'この問題パッケージは、試験の ID か variant が使えない文字のため開けません。出題者に新しいパッケージを依頼してください。',
      errorMoveFailed:
        '問題パッケージをブラウザに保存できなかったため、試験を開けませんでした。ブラウザの空き容量を確かめて、もう一度選んでください。',
      errorInvalidLink:
        'リンクから試験を読み込めませんでした。配布された問題パッケージ（.tcexam）を選ぶか、リンクを開き直してください。',
      errorUntrusted: 'この問題パッケージは信頼できる出題者の署名で検証できませんでした。',
      errorWrongCode: '監督コードが違います。もう一度入力してください。',
      errorUnlockFailed: '解錠に失敗しました。パッケージとコードを確認してください。',
      attestationPending: '人であることを確認しています。確認を待たずに開始できます。',
      attestationVerified: '人であることを確認しました。',
      attestationFailed: '人であることを確認できませんでした。このまま開始できます。',
      environment: {
        sebOutside:
          'この試験は Safe Exam Browser で受ける指定です。いまは別のブラウザで開いています。監督者から渡された .seb ファイルで開き直してください。',
        automationSigns: '自動操作の設定が有効なブラウザのようです。心当たりが無ければ、ブラウザを開き直してください。',
        notChecked: 'このブラウザの状態を確かめられませんでした。もう一度確かめてください。',
        notCheckedAgain:
          'もう一度試しても、このブラウザの状態を確かめられませんでした。そのまま始めて、監督者に知らせてください。',
        canStart: 'このまま始めることもできます。迷ったら監督者に知らせてください。',
        recheck: 'もう一度確かめる',
        checking: '確かめています…',
        cleared: '確かめ直しました。気になる点はありません。',
      },
    },
  },

  runArgs: {
    button: '引数',
    buttonTitle: 'プログラムの引数 (argv) を設定する',
    unsupportedTitle: 'プログラムの引数は C / C++ でだけ使えます',
    dialogTitle: 'プログラムの引数',
    description:
      'このタブのプログラムを実行するときに渡す引数です。1 つの欄が 1 つの引数 (argv[1] から順) で、空白や引用符もそのまま渡します (シェルの解釈はしません)。空の欄は空文字列の引数になります。引数は証明には記録しません。',
    limits: '最大 ${maxCount} 個、1 つ ${maxLength} 文字まで。',
    empty: '引数はありません (argc = 1)。',
    add: '引数を追加',
    remove: '引数 ${index} を削除',
    argLabel: '引数 ${index}',
    errorTooMany: '引数は ${max} 個までです。保存していません。',
    errorTooLong: '引数 ${index} が長すぎます (${max} 文字まで)。保存していません。',
    errorNul: '引数 ${index} に NUL 文字は使えません。保存していません。',
    errorStorage: 'ブラウザの保存領域に書き込めず、引数を保存できませんでした。',
  },

  runFiles: {
    unsupported:
      'いまのタブの言語では、ここのファイルは使われません。ファイルを読めるのは C / C++ と p5.js の実行だけです。',
    inputsHeading: '入力ファイル',
    add: 'ファイルを追加',
    remove: '${name} を一覧から外す',
    notAdded: '追加していません。',
    outputsOwner: '${name} の実行で作られたファイル',
    help: '読み方と上限を見る',
    download: '${name} をダウンロード',
    notCollected: '次のものは取り出せませんでした (プログラムの終了コードとは別です)。',
    notCarried: '次のものは一覧にありますが、次の実行には渡しません。',
    storage:
      'ファイルはこのページの中だけに置きます。再読み込みすると消え、証明にも書き出す ZIP にも入りません。必要なものはダウンロードしてください。',
    terminalFiles:
      'プログラムが書いたファイルが ${count} 個あります。左のバーのエクスプローラーからダウンロードできます。',
    terminalIssues: '取り出せなかったファイルが ${count} 件あります。理由は左のバーのエクスプローラーで確認できます。',
    inputIssues: {
      'empty-path': '名前が空です。',
      'absolute-path': '/ で始まる名前は使えません。',
      'empty-segment': '/ が続く名前や / で終わる名前は使えません。',
      'dot-segment': '. や .. は名前に使えません。',
      backslash: '\\ を含む名前は使えません。',
      'invalid-character': '制御文字など、使えない文字が名前に含まれています。',
      'duplicate-path':
        '同じ名前のファイルがあります (大文字と小文字は区別しません)。入れ替えるには、先に一覧から外してください。',
      'path-conflict': '同じ名前のフォルダがあります。',
      'reserved-name': '実行環境が使う名前です。別の名前に変えてください。',
      'output-conflict': 'output は生成物を置くフォルダの名前です。別の名前に変えてください。',
      'too-many-files': '入力ファイルは ${maxInputs} 個までです。',
      'file-too-large': '1 つのファイルは ${maxFile} までです。',
      'total-too-large': '入力ファイルの合計は ${maxTotal} までです。',
      'read-failed': 'ブラウザがファイルを読み込めませんでした。',
    },
    outputIssues: {
      'output-dir-unavailable': 'output フォルダがありません (プログラムが消したか、置き換えました)。',
      unreadable: '読み出せませんでした (シンボリックリンクなど、通常のファイルでないもの)。',
      'unsafe-name': '名前に \\ か制御文字が含まれています。',
      'file-too-large': '1 つのファイルは ${maxFile} までです。',
      'total-too-large': '生成物の合計が ${maxTotal} を超えます。',
      'too-many-files': '生成物が ${maxOutputs} 個を超えました。残りは取り出していません。',
      'too-many-entries': 'ファイルとフォルダが ${maxEntries} 個を超えました。残りは取り出していません。',
      'too-deep': 'フォルダが ${maxDepth} 段より深いので、中は取り出していません。',
    },
    materials: {
      inputsHeading: '配られた教材',
      readOnly: '${name} (配られた教材。読み取り専用)',
      notRead: '次の教材を読めませんでした。',
      storage:
        '教材はこのブラウザに保存してあり、再読み込みしても残ります。生成されたファイルはこのページの中だけに置き、次の実行や再読み込みで消えます。どちらも証明には入りません。必要なものはダウンロードしてください。',
      issues: {
        unreadable:
          'このブラウザから読めません。配られた問題ファイル (.tcclass) を「問題を読み込む」から読み込み直してください。',
        'sha256-mismatch':
          '中身が配られたときと違います。配られた問題ファイル (.tcclass) を「問題を読み込む」から読み込み直してください。',
      },
    },
  },

  programSources: {
    button: 'ソース',
    buttonTitle: 'このタブと一緒にコンパイルするファイルを選ぶ',
    unsupportedTitle: '一緒にコンパイルするファイルは C のタブでだけ選べます',
    headerTitle:
      'ヘッダ (.h) のタブでは、一緒にコンパイルするファイルを選べません。実行するとこのタブだけを実行します。.c のタブで選んでください',
    dialogTitle: '一緒にコンパイルするファイル',
    entry: '実行するタブ: ${name}',
    description:
      'このタブを実行するときに一緒にコンパイルするファイルを選びます。.c は一緒にコンパイル・リンクし、.h は #include で読めるように置きます。選ばなければこのタブだけを実行します。実行の記録はこのタブの証明にだけ残ります。',
    candidatesHeading: 'ほかの C のタブ',
    noCandidates:
      'ほかに C のタブがありません。新しいタブを作って言語を C にし、名前を add.c や add.h のように付けると、ここに出ます。',
    errorTooMany: '一緒にコンパイルできるファイルは ${max} 個までです。保存していません。',
    errorStorage: 'ブラウザの保存領域に書き込めず、選んだファイルを保存できませんでした。',
    issues: {
      'invalid-name': '「${name}」はファイル名に使えない名前なので、実行しませんでした。タブの名前を変えてください。',
      'entry-not-source':
        '「${name}」は .c ではないので、選んだファイルと一緒には実行できません。実行する .c のタブで実行してください。',
      'bad-extension':
        '「${name}」は .c でも .h でもないので、一緒にコンパイルできません。タブの名前を変えてください。',
      'reserved-name': '「${name}」は実行環境が使う名前なので、実行しませんでした。タブの名前を変えてください。',
      'duplicate-path':
        '「${name}」と同じ名前のファイルがほかにもあるので、実行しませんでした (大文字と小文字は区別しません)。タブの名前を変えてください。',
      'input-conflict':
        '「${name}」が入力ファイルの名前と重なるので、実行しませんでした。タブの名前か入力ファイルを変えてください。',
      'too-many-files':
        '一緒にコンパイルできるのは、実行するタブを含めて ${max} 個までです。選ぶファイルを減らしてください。',
    },
  },

  problemExamples: {
    heading: '動作確認の例',
    instructions: '▶ 実行してから、入力例をターミナルに打つか貼り、出力が同じになるか見比べてください。',
    input: '入力',
    output: '出力',
    noInput: '入力なし',
    copy: '入力をコピー',
    copied: 'コピーしました',
  },

  class: {
    loader: {
      title: '問題を読み込む',
      description:
        '配布された問題ファイル（.tcclass）を、その配布物専用の作業スペースで開きます。いまのタブは保存され、元のページに戻ると続きから書けます。',
      packageLabel: '問題ファイル（.tcclass）',
      dropHint: 'ファイルを選択、またはここにドロップ',
      loadButton: '読み込む',
      skipButton: 'スキップ',
      errorInvalidFile: '問題ファイルの形式が不正です（.tcclass を選択してください）。',
      errorNewerVersion:
        'この問題ファイルは、いまの TypedCode より新しい版で作られています。配布した人に、使う TypedCode の版を確かめてください。',
      errorInvalidMaterials: '問題ファイルの教材に誤りがあるため、読み込みませんでした。配布した人に知らせてください。',
      materialIssues: {
        'empty-path': '名前が空です。',
        'absolute-path': '/ で始まる名前は使えません。',
        'empty-segment': '/ が続く名前や / で終わる名前は使えません。',
        'dot-segment': '. や .. は名前に使えません。',
        backslash: '\\ を含む名前は使えません。',
        'invalid-character': '制御文字など、使えない文字が名前に含まれています。',
        'duplicate-path': '同じ問題に同じ名前の教材があります (大文字と小文字は区別しません)。',
        'path-conflict': '同じ名前のフォルダがあります。',
        'reserved-name': '実行環境が使う名前です。',
        'output-conflict': 'output は生成物を置くフォルダの名前なので使えません。',
        'too-many-files': '1 つの問題の教材は ${maxFiles} 個までです。',
        'file-too-large': '1 つの教材は ${maxFile} までです。',
        'total-too-large': '1 つの問題の教材の合計は ${maxTotal} までです。',
        'unknown-problem': '問題ファイルに無い問題の教材です。',
        'path-not-normalized': '名前が NFC で書かれていません。',
        'materials-too-large': '教材の合計が ${maxMaterials} を超えています。',
        'invalid-base64': '中身の符号化 (Base64) が正しくありません。',
        'sha256-mismatch': '中身が SHA-256 の値と一致しません (壊れています)。',
      },
    },
  },
};
