# フェーズ1 受け入れ手順

目的：実際のFirefox・実際のXで、フェーズ1の受け入れ条件（スペック §11、基本設計書 §11）を確認する。自動テストでは確認できない項目を扱う。手動で再現しない項目は、H に自動テストの根拠を示す。

## 準備

1. `npm run build` を実行する。
2. Firefoxで `about:debugging#/runtime/this-firefox` を開き、「一時的なアドオンを読み込む」で `.output/firefox-mv3/manifest.json` を選ぶ。
3. 拡張機能のコンソール（「調査」）を開いておく。
4. ダウンロードの保存先は、Firefoxの設定の「毎回ファイルの保存場所を指定する」をオフにする（`saveAs: false` の動作確認のため）。
5. `docs/` と同じ階層の `raw-captures/`、ダウンロードフォルダー内の `XArchive/` は**コミットしない**。

## A. 基本の保存

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| A1 | タイムラインを読み込んでから、画像1枚の投稿にいいねする | `XArchive/posts/<ID>/` に `post.json`、`01-photo.jpg`、`result-0001.json` ができる。`result-0001.json` の `post_status` が `completed` | |
| A2 | 画像が複数（4枚以上）の投稿にいいねする | すべての画像が `NN-photo.jpg` で保存される | |
| A3 | 動画の投稿にいいねする | `01-video.mp4` が保存され、最大ビットレートの版である | |
| A4 | GIFの投稿にいいねする | `01-gif.mp4` が保存される | |
| A5 | 写真と動画が混在した投稿にいいねする | それぞれ別ファイルで保存される | |
| A6 | 本文のみの投稿にいいねする | `post.json` と `result-0001.json` だけができる | |
| A7 | 引用投稿にいいねする | 外側の投稿だけが保存され、引用先は `quoted_post_id` のみ | |
| A8 | `post.json` を開く | `schema_version: 1`、IDが文字列、日時がUTC、取れない値が `null` | |
| A9 | 投稿の `post.json` を、Xの表示と見比べる（長文の投稿も1件含める） | `post_url`、`text`（長文も全文）、`author.id`・`username`・`display_name`、`created_at`、`media` が投稿と一致する。投稿者名の取得位置は実機で確認する項目（スペック §5、§13）。取れない値は `null` になるので、その場合は記録する（診断への出力は未実装） | |
| A10 | 本文にURLを含む投稿にいいねする | `post.json` の `links` に展開後のURL（`t.co` でないもの）が入る。空の場合は記録する（「取得できないことを診断に出す」は未実装） | |
| A11 | A1の `post.json` の `media[].source_url` と、保存した画像の大きさを確認する（`file` コマンドなど） | `source_url` が `name=orig` で、保存した画像が、そのURLをブラウザーで直接開いた画像と同じ大きさである。動画の版はA3で確認する。品質を選ぶ設定は未実装（画像は `orig`、動画は最大ビットレートに固定） | |
| A12 | 外側の投稿をまだ保存していない引用投稿（A7とは別のもの）を選び、引用先のカードを押して詳細ページを開き、**引用先の投稿**にいいねする | 引用先の投稿IDのフォルダーだけができる（外側の投稿のフォルダーはできない）。`post.json` の本文・作者・メディアが引用先のもの | |
| A13 | 検索結果でいいねする。別の投稿には詳細ページ（返信があれば、返信の1つ）でいいねする。通常のタイムラインはA1で確認する | どちらも、いいねした投稿IDのフォルダーだけができ、内容がその投稿と一致する | |

## B. 取り消しと重複

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| B1 | A1の投稿のいいねを取り消す | ファイルは削除されない。新しいジョブも作られない | |
| B2 | 同じ投稿にもう一度いいねする | ジョブが重複せず、再ダウンロードされない（ポップアップの件数が増えない） | |
| B3 | まだいいねしていない画像1枚の投稿を選ぶ。URLの `/status/` の後の数字が投稿ID。ダウンロードフォルダーに `XArchive/posts/<ID>/01-photo.jpg` と `01-photo.png` をダミーの内容で作り、`sha256sum` を控えてから、その投稿の詳細ページを開いていいねする | ダミーは上書きされない（ハッシュが同じ）。画像は `01-photo(1).jpg`（PNGなら `01-photo(1).png`）として保存され、`result-0001.json` の `local_path` がその名前になる。2分待っても `(2)` はできず、「失敗したジョブ」は増えない | |

## C. 取りこぼしと保留

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| C1 | 拡張機能を読み込む**前**に表示していたタブで、画面を再読み込みせずにいいねする | 保留（`unresolved`）として記録される。ポップアップの「保留」が増える | |
| C2 | C1の投稿をタイムラインなどで再表示する（いいね済みとして表示される） | 自動で解決し、保存が始まる | |
| C3 | 投稿の詳細ページを開き、操作も再読み込みもせず6分以上待ってから、いいねする。保留になったら、同じページをF5で再読み込みする | いいねの直後は「保留」が1増え、設定画面の「保留中の投稿」にIDが出て、`posts/<ID>/` はできない。再読み込み後は「保留」が1減り、自動で保存される。いいねの直後に保存された場合は、待機中にXが投稿を再取得してキャッシュが更新された可能性があるので、別の投稿でやり直す | |

## D. 再起動と失敗

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| D1 | 大きい動画のダウンロード中に、拡張機能を「再読み込み」する | 再開後、重複せずに完了する（`downloads.search` による復元） | |
| D2 | 下の「D2の手順」を参照 | `post.json` は保存される。動画のジョブは、30秒・2分・10分の待ちで3回再試行した後、4回目の失敗で `failed` になる（実行は1分周期のアラーム頼みなので、合計で約13〜16分）。「失敗したジョブ」と「一部のみ保存」が1増え、`result-0001.json` の `post_status` が `partial`、`error_code` が `NETWORK_FAILED`（Firefoxの実装からの予想。違う場合は記録する）。遮断を解除して「失敗を再試行」を押すと動画が保存され、`result-0002.json` が `completed` になる（`(1)` が付いた場合は記録する） | |
| D3 | 拡張機能の「調査」でバックグラウンドを停止し、すぐいいねする | イベントページが起動し、通常どおり保存される | |
| D4 | 投稿を表示してから、ネットワークモニターのリクエストブロックで `FavoriteTweet` をブロックし、いいねする。終わったら解除する | いいねが失敗し（再読み込み後もいいね状態でない）、保存が発生しない（ファイルもジョブも増えない）。いいねが成功してしまう場合は、OSのネットワークを切ってからいいねする | |
| D5 | 複数のダウンロードを待機させた状態で、自動保存をオフにする | 処理中のキューは最後まで完了する。オフの間の新しいいいねは保存されない | |
| D6 | Xがエラーを返すいいね。自分のテスト用投稿の詳細ページをタブAで開き、タブBでその投稿を削除してから、5分以内にタブAでいいねする。タブAのネットワークモニターで `FavoriteTweet` の応答を見る | 応答に `errors` があり、保存が発生しない（`posts/<ID>/` ができず、件数が変わらない。`sw_retry` は出ることがある。いいねの失敗を示す診断は未実装（基本設計書 §5.3））。Xが `errors` を返さなかった場合は、手動では再現できないと記録する（H を参照） | |

### D2の手順

OSのネットワークを切ると、Firefoxがダウンロードを取り消して再試行にならないことがある（G6）。そのため、回線は切らずに `video.twimg.com` だけを遮断する。

1. ダウンロード中のものがない状態で、`/etc/hosts` に `0.0.0.0 video.twimg.com` と `:: video.twimg.com` を追加する（ファイアウォールで接続を拒否してもよい）。
2. `about:networking#dns` でDNSキャッシュを消去し、「ファイル」→「オフライン作業」を一度オンにしてからオフに戻す（接続済みの通信を切るため）。
3. 新しいタブで `https://video.twimg.com/` を開き、接続エラーになることを確認する。開ける場合は、ファイアウォールで遮断する。
4. まだ保存していない動画の投稿の詳細ページを開き（ページ上の動画は再生できなくてよい）、いいねする。
5. `failed` になるまで待つ。結果を確認したら、1の行を削除し、DNSキャッシュを消去してから「失敗を再試行」を押す。

## E. 検出の健全性

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| E1 | 診断（オプション画面）を開く | `sw_retry` が出ていても、いいね1回につき保存は1回だけ | |
| E2 | プライベートウィンドウでいいねする | 何も保存されない（`incognito: not_allowed`） | |
| E3 | ページの表示・スクロール・動画再生・画像表示が壊れていない | 通常と同じように動く（フィルターの書き戻しが機能している） | |
| E4 | 別のコンテナタブ（Multi-Account Containers）で同じ投稿にいいねする | 重複して保存されず、`captures` 側の記録だけが増える | |

## F. 権限とプライバシー

| # | 確認 | 期待結果 | 結果 |
|---|------|----------|------|
| F1 | `npm run verify:manifest` | `manifest OK` | |
| F2 | `about:addons` の権限表示 | `x.com`、`twitter.com`、`pbs.twimg.com`、`video.twimg.com` と、ダウンロード・ストレージなどだけ | |
| F3 | `post.json`、ログ、診断に認証情報・Cookie・CSRFトークンが含まれない | 含まれない | |
| F4 | ここまでの項目の後で、IndexedDBの `posts`・`media`・`captures`・`jobs`、ダウンロードフォルダーの `XArchive/posts/`、`storage.local` を確認する | 投稿IDがあるのは、いいねした投稿だけ（表示しただけの投稿はない。`post.json` と `posts` の `quoted_post_id`・`quoted_post_url` は除く）。どこにもCookie・トークンが含まれない。`storage.local` は設定だけ。表示した投稿のキャッシュは `storage.session`（メモリー上）にだけある | |

## 結果の扱い

- 不合格の項目は、再現手順と診断（本文を含まない）を記録し、`docs/poc-findings.md` の「未確認事項」に追記するか、修正タスクを起こす。
- PoCで未確認だった項目：`uniquify` の挙動（B3）、GIF保存（A4）、URLを含む投稿の `entities`（A10）、キャッシュ期限切れ（C3）、GraphQLエラー本文（D6）、HLSのみの動画（H）、ページの破損確認（E3）、再起動後の復元（D1、G3）、`favorited` の意味（C2）。

## G. 追加の確認（実装中に見つかった項目）

A〜Fに加えて実施する。この文書の「Firefoxの実装」は、Firefoxの `main` ブランチの [ext-downloads.js](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/extensions/parent/ext-downloads.js) と、オフライン・スリープ時の取り消しについては [DownloadIntegration.sys.mjs](https://github.com/mozilla-firefox/firefox/blob/main/toolkit/components/downloads/DownloadIntegration.sys.mjs) を2026-12-30に読んだ内容で、公式ドキュメントの記載ではない。使用中のリリース版で同じとは限らない。

失敗したジョブのエラーコードは、拡張機能の「調査」の「ストレージ」→ Indexed DB → `jobs` の `last_error` で確認する。

### G の準備（再起動を含む項目）

一時的なアドオンはFirefoxを終了すると削除される。G3では、`about:config` で次の2つを `true` にしてから拡張機能を読み込み、再起動後に同じ `manifest.json` を読み込み直す（[Testing persistent and restart features](https://extensionworkshop.com/documentation/develop/testing-persistent-and-restart-features/)）。確認が終わったら元に戻す。

- `extensions.webextensions.keepStorageOnUninstall`
- `extensions.webextensions.keepUuidOnUninstall`

この方法でIndexedDBの内容が残らない場合は、同じページの手順（署名不要の版のFirefoxにZIPをインストールする）を使う。

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| G1 | 画像と動画の投稿を通常どおり保存し、2分以上待つ | `(1)` の付いたファイルができない（再ダウンロードされない）。ファイルがあるのにジョブが `failed` になることがない。「失敗したジョブ」が0のまま | |
| G2 | 大きい動画のダウンロード中に、Firefoxのダウンロードパネルで一時停止し、その後再開する | 既知の制限：Firefoxの実装では一時停止が `interrupted`／`USER_CANCELED` になるため、再開してもジョブは `failed` のまま。続けて「失敗を再試行」すると `(1)` の付いた重複ができうる。実際の `last_error` と状態を記録する | |
| G3 | 大きい動画のダウンロード中にFirefoxを終了し、起動し直す（準備を参照） | 次のどちらになるかを記録する：(a) ジョブが `failed`（`USER_CANCELED` など）になり、手動再試行で完了する。(b) 自動で再ダウンロードされて完了する（`(1)` が付く場合がある）。`last_error` も記録する | |
| G4 | 複数枚の画像の投稿にいいねした直後（`result` のJSON保存が終わる前）に、`about:debugging` でバックグラウンドを停止する | 次の起動で、`post.json` と `result-NNNN.json` が欠けずにそろう。Blob URLが失効した場合は、作り直して再試行される。失敗した場合は `last_error` を記録する（このときFirefoxが返すコードは未確認で、`FILE_FAILED` は恒久的エラー扱い） | |
| G5 | 大きい動画のダウンロード中に、`about:debugging` でバックグラウンドを停止する | ダウンロードは続き、次の起動後にジョブが完了になる。再ダウンロードされない | |
| G6 | 大きい動画のダウンロード中にOSのネットワークを切り、30秒ほどで接続を戻す。その後、ジョブが `failed` なら「失敗を再試行」を押す | 状態と `last_error` が記録され、最後は完了する。Firefoxの実装では、オフラインを検知するとダウンロードが取り消され、`USER_CANCELED` となって自動再試行せず `failed` になる（既知の制限。スペック §7の「ネットワーク系は再試行」と異なる。スリープでも同様）。検知されなければ `NETWORK_FAILED` で再試行待ちになる。接続を戻すとFirefox側が元のダウンロードを再開することがあり、再試行で `(1)` が付きうる。どちらになったかを記録する | |
| G7 | ポップアップで自動保存のチェックを切り替える | 「設定を保存しました」が出て、「状態」が「稼働中」と「停止」で切り替わる。閉じて開き直しても保たれる | |
| G8 | 設定画面を開く。F5で再読み込みする | どちらも、設定が表示された後に「保存」が押せる状態になる | |
| G9 | 設定画面のタブで開発者ツール（F12）のコンソールから `document.getElementById('save').disabled = true` を実行し、保存先フォルダーの欄でEnterを押す | フォームが送信されず、「保存しました」が出ない（読み込み完了前は「保存」が無効なので、Enterでも上書きされないことの確認） | |
| G10 | `about:addons` の拡張機能の権限とデータの表示を確認する（Firefox 140以降） | データを収集しない旨が表示される | |

## H. 手動で再現しない項目（自動テストのみ）

`npm test` で確認する。結果の欄には、テストの合否と、実機で遭遇した場合の観察を記入する。

| # | 項目 | 根拠にする自動テスト（`extension/tests/unit/`） | 結果 |
|---|------|------------------------------------------------|------|
| H1 | HLSのみの動画（MP4候補なし）は未対応として記録する。実機で遭遇した場合は、そのメディアをダウンロードせず、`post_status` が `partial`、ポップアップの「未対応」が増えることを確認する | `normalizer.test.ts` の "marks HLS-only videos as unsupported"、`jobs-core.test.ts` の "is partial when something failed, is unsupported, or the post job failed" | |
| H2 | X内部APIの未知の形式は安全に失敗し、ページの通信を壊さない（実機で確認できる範囲はE3） | `detector.test.ts` の "records a parse failure without throwing"・"flags a like-ish operation it does not know"、`response-tap.test.ts` の "writes every chunk through to the page unchanged, then reports the joined text"、`normalizer.test.ts` の "does not throw on malformed media containers" | |
| H3 | GraphQLエラーを含む応答は成功と扱わない（D6を再現できない場合の根拠） | `detector-logic.test.ts` の "fails on a known non-2xx status, graphql errors, or a missing marker" | |
