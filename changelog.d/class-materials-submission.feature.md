授業・課題で教材のある問題を書き出すと、ZIP に教材の一覧 (`attachments.json`) と、各タブの最後の実行で `output` フォルダに書かれたファイル (`outputs/<ソースの名前>/`) が入るようになりました (#1258)。一覧には、受け取った教材の名前・大きさ・SHA-256 と、生成物を作った実行のソースの SHA-256 が入るので、実行の後にコードを直して提出した生成物は「提出したソースとは別の版のもの」と分かります。生成物は合計 5 MiB まで入れ、入り切らない分は入れずに一覧と書き出しの後の通知に残します (書き出しは止まりません)。教材の無い提出物の ZIP は今までと同じです。

採点側は `typedcode-verify <ZIP> --class-package <配布した .tcclass>` で、学生の一覧が配布物の原本と合うかを proof ごとに照合できます (`match` / `mismatch` / `unlisted` / `problem-mismatch` / `not-applicable` / `unidentified`)。結果は `--- Class materials (advisory) ---` の節と `--result-json` の `classMaterials` に出ます。一覧は学生のエディタの自己申告で、照合は参考の表示です。証明の合否も終了コードも変えません。検証は `outputs/` の中のファイルを「対応する証明の無いソース」と警告しなくなりました。

<!-- 検証 Web で .tcclass を渡す照合は #1258 の続き -->
