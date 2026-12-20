次の正式版を先に試せる beta 版を、https://beta.typedcode.dev で公開するようにしました (検証アプリは https://verify-beta.typedcode.dev、作問画面は https://author-beta.typedcode.dev)。内容は毎日更新され、About に `vYYYY.M.P-beta.N` の番号が出ます。

- 保存データ (書きかけの作業・教材フォルダの記憶・設定) は正式版とは別です。行き来しても引き継がれません
- beta 版で作った証明は、beta の検証アプリで検証してください。正式版の検証アプリでは、改ざんとは判定されませんが、サーバーの時刻署名を時刻の証拠に数えません (「アンカーなし」と理由を表示します)。`typedcode-verify` では `--allow-beta-keys` を付けると数えます
- 授業や試験の提出物は、正式版 (https://typedcode.dev) で作ってください
