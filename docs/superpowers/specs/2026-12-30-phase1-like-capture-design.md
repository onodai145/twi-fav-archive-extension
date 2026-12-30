# フェーズ1 設計スペック：新規いいねの自動保存

| 項目 | 内容 |
|---|---|
| 作成日 | 2026-12-30 |
| 状態 | 承認済み（2026-12-30）。実装計画：`docs/superpowers/plans/2026-12-30-phase1-like-capture.md` |
| 対象 | Firefox拡張機能（デスクトップ版Firefox 現行安定版、1人利用） |
| 基にした資料 | `docs/basic-design.md`（基本設計書 v0.1）、`docs/poc-findings.md`（PoC結果、2026-12-30） |

基本設計書のフェーズ1を実装可能な粒度に具体化する。基本設計書と異なる点・PoCで確定した点は「12. 基本設計書との差分」にまとめる。

## 1. 目的とスコープ

**目的**：Firefoxで利用者自身がXのWeb画面から行った「いいね」を検出し、投稿の本文・出典URL・作者・投稿日時・画像・動画を、ローカルのダウンロードフォルダーに保存する。再起動後も履歴とリトライが機能する。

**範囲内**
- 新規いいねの自動検出と保存（画像、MP4動画、GIF相当のMP4、メディアなしの投稿）。
- 永続キュー、重複排除、再試行、再起動後の復元。
- ポップアップと設定画面（最低限）。
- 診断（カウンター、リングバッファ）。

**範囲外**（基本設計書 §2 のフェーズ2以降、および以下）
- 過去のいいねの一括取り込み、アーカイブサーバー、Web UI、タグ、検索。
- Android版Firefox、Chromium系ブラウザー、プライベートウィンドウ。
- HLS専用動画の保存、引用先メディアの再帰取得、外部リンク先の取得。
- content script による DOM 補助（フェーズ1では使わない）。

## 2. 設計判断（検討で確定したもの）

| # | 判断 | 理由 |
|---|---|---|
| D1 | キャッシュにない投稿は、**保留（`unresolved`）として記録するのみ**。Xへの追加リクエストはしない | いいねのレスポンスに投稿データがない。内部APIを自前で呼ぶ方式は認証情報を扱うため、基本設計書の方針に反する |
| D2 | 投稿の短時間キャッシュは **`storage.session`** に置く | バックグラウンドの停止・再起動をまたいで残り、ディスクには書かれない |
| D3 | テスト用フィクスチャは、**DevToolsで保存したレスポンスを匿名化スクリプトで加工**して用意する | 拡張本体に生データを扱うコードを入れない |
| D4 | **IndexedDB を正本とするイベント駆動のドレイン方式**でキューを動かす | 非永続のバックグラウンドで、再起動後の復元・重複排除・再試行を満たすため |

## 3. アーキテクチャ

```mermaid
flowchart TD
    X["Xの通信 (webRequest)"] --> D["detector：検出・成功判定"]
    D -- "PostsSeen" --> E["extractor / normalizer"]
    E --> C[("storage.session：投稿キャッシュ")]
    D -- "LikeObserved" --> I["intake：引き当て・ジョブ作成"]
    C --> I
    I --> DB[("IndexedDB：posts / media / captures / jobs")]
    DB --> W["worker：drain()"]
    W --> S["ArchiveSink"]
    S --> L["LocalSink：downloads API"]
    L --> F["ローカル：JSON・画像・動画"]
    L -- "downloads.onChanged" --> W
    A["alarms / 起動時 / 手動再試行"] --> W
    U["popup / options"] --> DB
```

**モジュールの責務と境界**：検出（`detector`）はキューや IndexedDB を知らず、イベントを出すだけ。`intake` が検出イベントとキャッシュを結び、IndexedDB に書く。`worker` はジョブだけを見て、保存先の種類（`ArchiveSink`）を知らない。

### コード構成

```text
extension/
  entrypoints/
    background.ts          # リスナー登録（起動時に必ず登録）、イベント受信
    popup/                 # 状態・再試行
    options/               # 設定・診断
  src/
    adapters/x/
      ops.ts               # 操作名の対応表（Xの改名に備え、ここだけ直す）
      detector.ts          # 通信観測・成功判定・PostsSeen / LikeObserved
      extractor.ts         # JSONから投稿ノードを拾う
      normalizer.ts        # Post（共通形式）へ変換
    cache/post-cache.ts    # storage.session のキャッシュ（TTL・上限・直列化）
    intake/intake.ts       # LikeObserved とキャッシュの突き合わせ
    archive/
      types.ts             # バージョン付き共通モデル
      sink.ts              # ArchiveSink インターフェース
      local-sink.ts
      paths.ts             # 保存パス・ファイル名・ホストの検証
    jobs/
      queue.ts             # ジョブ作成・状態遷移
      worker.ts            # drain()
      retry.ts             # バックオフ
      errors.ts            # ダウンロードエラーの分類
    storage/
      db.ts  migrations.ts
      settings.ts          # storage.local の設定
    diagnostics/           # カウンター・リングバッファ
  tests/
    fixtures/              # 匿名化したレスポンス
    unit/  integration/
  scripts/
    anonymize-fixture.ts
  wxt.config.ts
```

ツールチェーンは WXT、TypeScript、Manifest V3（Firefox）、Vitest。

## 4. 検出（`adapters/x/detector`）

**役割**：Xの通信を観測し、`PostsSeen`（タイムライン系の応答に含まれる投稿の一覧）と `LikeObserved`（いいね成功：投稿ID、観測時刻、タブ、`requestId`）だけを後段へ渡す。

**識別**
- 対象は `x.com`・`twitter.com` の `/i/api/graphql/<queryId>/<操作名>`。`queryId` は固定せず、**操作名で判定**する。
- 操作名の対応表は `ops.ts` に集約する。PoCで確認済みの対応は、`FavoriteTweet`＝いいね、`UnfavoriteTweet`＝取り消し（取り消しは保存を削除せず、無視する）。
- 投稿の抽出は操作名の許可リストにせず、JSONを走査して、文字列の `rest_id` と `legacy.full_text` を持つオブジェクトを拾う。事前に、本文に `"full_text"` が含まれない応答は解析を省く。

**成功判定**
- ボディが `data.favorite_tweet === "Done"` かつ `errors` がなければ成功。
- HTTPステータスは補助とする。2xx以外と分かっていれば失敗、取得できない（`null`）場合は失敗にしない（PoCで取得できない場合を観測）。

**レスポンスの扱い**
- `filterResponseData()` は、**受け取ったデータを先にページへそのまま書き戻してから**解析する。ページのレスポンスを改変しない。
- 解析する上限は8 MB（PoCのタイムライン応答は約0.37 MB）。超過や解析例外では解析を諦め、診断カウンターを増やすだけで、ページの通信は止めない。
- **Service Workerの再送**：1回目のフィルター生成・書き込みは必ず失敗する（`ServiceWorker fallback redirection`）。これをエラーとして扱わず、同じ `requestId` の2回目の試行を待つ。`requestId` ごとに1回だけイベントを出す（二重判定の防止）。
- 対象外：`tabId < 0` のリクエスト。プライベートウィンドウは `incognito: "not_allowed"` で除外する。

## 5. 抽出・正規化・キャッシュ

**正規化**（純粋関数）：生のノードを、基本設計書 §6 の `Post`（`schema_version: 1`）に変換する。生のレスポンスは保持しない。

| 項目 | 方針 |
|---|---|
| 本文 | `note_tweet` の全文があれば優先。なければ `legacy.full_text` |
| 日時 | Xの形式をUTCのRFC 3339に変換。`captured_at`、`like_observed_at` も同形式 |
| 画像 | `source_url` は `?format=<拡張子>&name=orig`（PoCで最大画質を確認） |
| 動画 | `video/mp4` のうち最大ビットレート。MP4候補がなければ `status: unsupported` |
| GIF | `animated_gif`、MP4のまま保存 |
| メディア数 | 上限を置かない（PoCで9枚の投稿を確認）。種別はメディアごとに判定する（画像と動画の混在あり） |
| 引用 | `quoted_post_id` と URL のみ。引用先メディアは取得しない |
| リポスト | 元の投稿として扱う（`2026-12-30-repost-like-design.md`） |
| 欠損 | `null` または欠損フラグ。補完しない。`account_id` は `null` |
| ID | すべて文字列で保持 |

**未確認で実装時に実データから確認するもの**：URLを含む投稿での `entities` の形（`urls` は無い場合にキーごと省略される）、投稿者のユーザー名・表示名の取得位置。取れない場合は `null` とし、診断に出す。

**キャッシュ（`storage.session`）**
- キーは `(tabId, postId)`。値は正規化した `Post`（本文を含む）。タブごとに分離し、タブが閉じられたら（`tabs.onRemoved`）そのタブの分を削除する。
- TTL 5分、上限500投稿。超過したら古いものから削除する。同じ投稿を再び見たら時刻を更新する。定数は設定可能にする。
- 同時に複数の応答が来ても索引が壊れないよう、書き込みは直列に行う。
- 5分のTTLの妥当性はPoCで検証できていない（参照：12、13）。

## 6. データモデルと IndexedDB

`Post` と結果JSONの形は基本設計書 §6 に従う。追加・確定事項は次のとおり。

**投稿の状態（`post_status`）**
- `unresolved`：キャッシュミスで、投稿IDだけを記録。
- `in_progress`：処理中のジョブがある。
- `completed`：すべてのメディアが保存済み（メディアなしの投稿は、`post.json` の保存で完了）。
- `partial`：確定した失敗または非対応のメディアが混じる。

**ストア**

| ストア | キー | 用途 |
|---|---|---|
| `posts` | `platform + post_id` | 正規化した投稿、`post_status`、結果スナップショットの連番 |
| `media` | `platform + post_id + media_id` | メディアの状態、ダウンロードID、試行回数、エラーコード、実ファイル名 |
| `captures` | `cookieStoreId + platform + post_id` | 収集経路、初回検出時刻、`unresolved` か否か |
| `jobs` | `job_id`（決定的：`post:<投稿ID>`、`media:<投稿ID>:<メディアID>`、`result:<投稿ID>`） | ジョブ種別（`post`、`media`、`result`）、状態、試行回数、次回実行時刻、リース |
| `counters` | カウンター名 | 診断カウンター（Service Workerの再送、解析失敗、不明ないいね系操作など） |
| `events` | 自動採番 | 診断のリングバッファ（最大500件。操作名、投稿ID、状態のみ） |

- `account_id` を安全に特定できないため、重複排除のスコープは `cookieStoreId`（Firefoxプロファイル内のコンテナー）とする。
- 認証ヘッダー、Cookie、CSRFトークン、内部APIの生データは保存しない。

## 7. いいね観測から保存まで（`intake`、`jobs`）

**いいね観測時の分岐**（1つのIndexedDBトランザクションで `captures`、`posts`、`media`、`jobs` を更新する）

| 条件 | 動作 |
|---|---|
| 自動保存がOFF | 新規ジョブを作らない（処理中のジョブは完了させる） |
| キャッシュに当たった | 投稿JSONの保存ジョブと、対応するメディアごとのダウンロードジョブを作る。非対応メディアはジョブを作らず `unsupported` で記録 |
| キャッシュにない | `post_status: unresolved` で投稿IDだけ記録。ジョブは作らない |
| すでに `captures` にある（再いいね） | 完了済みのメディアは再保存しない。`unresolved` だった投稿が、今回キャッシュに当たれば、解決してジョブを作る |

**保留の自動解決**：`unresolved` の投稿が後で `PostsSeen` に現れ、**いいね済み（`favorited` が真）**なら、自動で解決してジョブを作る。すでに観測したいいねの救済に限り、単なる表示を新規保存のトリガーにはしない。`favorited` の存在はPoCで確認済み。値の意味は実機で確認する。

**状態遷移**

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> downloading
    downloading --> completed
    downloading --> retry_wait: 一時的なエラー
    retry_wait --> queued: 再試行時刻
    downloading --> failed: 恒久的エラー / 上限到達
    failed --> queued: 手動再試行
    downloading --> unsupported: 非対応形式
```

**再試行**
- 一時的なエラーは、初回に加えて最大3回、指数バックオフで再試行する。既定の待機は、1回目の再試行まで30秒、2回目まで2分、3回目まで10分。値は定数として1か所にまとめ、設定可能にする。
- エラー分類は `downloads` のエラーコードによる：ネットワーク系・サーバー側の一時的なものは再試行、`SERVER_FORBIDDEN`、404相当、ファイル系、`USER_CANCELED` は恒久的として再試行しない。**分類表はMDNの `DownloadError` 一覧に基づいて実装時に作成し、MDNで再確認する**（本スペックの作成時には未確認）。
- 手動再試行は、`failed` を `queued` に戻し、試行回数をリセットする。

**ドレイン（`worker`）**
- 冪等な `drain()` が、`next_run_at` が到来したジョブを、同時実行数（設定、初期値2）だけ実行する。同時に2つの `drain()` が走らない（単一実行）。
- きっかけ：ジョブ追加、起動時、`alarms`（`retry_wait` または `queued` のジョブがあるときだけ1分周期）、`downloads.onChanged`、手動再試行。
- **復元**：最初の `drain()` で、`downloading` のジョブを `downloads.search()` でダウンロードIDと照合する。完了済みなら再発行せず完了にする。履歴にない場合は、リース切れとして `queued` に戻す。
- ダウンロード開始とIDの記録は原子的にできない。この間にクラッシュすると、同名ファイルに `(1)` が付いた重複が残る可能性がある。**厳密なexactly-onceは保証せず**、決定的なファイル名と履歴の照合で最小化し、不明な状態は診断・手動再試行の対象にする。
- ユーザーが削除したジョブには「削除済み」の印を残し、自動で復活させない。ローカルファイルを手動で削除しても、自動収集では復元しない。
- ダウンロードの遅延で、Xの操作や通信解析をブロックしない（検出と保存は分離されている）。

**実装メモ**
- ブラウザーを再起動すると、記録したダウンロードIDが別のダウンロードを指すことがある。そのため、IDは、ファイル名が `posts/<投稿ID>/<ファイル名>`（`uniquify` による `(n)` 付きも可）と一致することを確認してから信用する。
- 履歴にない、またはファイル名が一致しないダウンロードは「失われた」とみなし、失敗回数に数えて再試行する。回数には上限があり、無制限に再ダウンロードしない。
- `result-NNNN.json` は、その投稿の `post.json` とメディアのジョブがすべて終わる（完了・失敗・非対応）まで書かない。`result` も含めたすべてのジョブに、同時実行数の上限が適用される。

## 8. 保存（`archive/sink`、`local-sink`）

**`ArchiveSink`**：`savePost`、`saveMedia`、`saveResult` と、それぞれの完了状態の照会を持つ。フェーズ1は `LocalSink` のみ。リモート保存（フェーズ3）は同じインターフェースの別実装とし、今回は設計しない。

**配置**

```text
<ダウンロード先>/<基底フォルダー>/posts/<投稿ID>/
  post.json
  result-0001.json
  01-photo.jpg
  02-video.mp4
  03-gif.mp4
```

- 基底フォルダー名（初期値 `XArchive`）は相対パスとして検証する。絶対パス、`..`、使えない文字は拒否する。
- ファイル名は固定の安全な形（`NN-photo|video|gif.<拡張子>`）で、本文やURLから作らない。拡張子は確認済みの `jpg`、`png`、`webp`、`mp4` のみ許可し、それ以外は `unsupported`。
- メディアURLは、`https` かつ配信元が `pbs.twimg.com` または `video.twimg.com` の場合だけ取得する。他は `unsupported`（`host_not_allowed`）として記録し、取得しない。
- `downloads.download()` は `saveAs: false`、`conflictAction: "uniquify"`。完了後に `downloads.search()` で実ファイル名を取得し、IndexedDBと結果JSONに記録する。既存ファイルを上書きしない。

**JSONの書き出し**
- `post.json`：正規化した `Post`（メディアは初期状態）を、1投稿につき1回書く。
- `result-NNNN.json`：投稿とメディアの状態に変化があったときだけ、新しい連番で書く。直前と同じ内容なら書かない。内容は投稿の状態と、メディアごとの実ファイル名・状態・エラーコード。
- JSONは Blob URL でダウンロードする（PoCのログ出力で動作を確認済み）。バックグラウンドの停止でBlob URLが失効したら、一時的なエラーとして再試行し、JSONを作り直す。`data:` URL は未検証のため採用しない。
- 復元：最初の `post.json` と最新の `result-NNNN.json` でアーカイブを復元できる。最新状態の正本はIndexedDB。

## 9. UI と設定

**ポップアップ**：自動保存のON/OFF、状態（稼働中・停止）、件数（待機、処理中、成功、失敗、保留、未対応）、「失敗分を再試行」、設定へのリンク。件数はIndexedDBから集計する。

**設定画面**（`storage.local`）：自動保存、保存対象（画像、動画、メディアのない投稿）、基底フォルダー名、同時ダウンロード数（初期値2）、診断表示、失敗分の再試行、保留の一覧。

- 自動保存を無効化しても、処理中のキューは完了させる。ユーザーが明示的に削除したキューは復活させない。

**実装メモ**：ポップアップの「状態」は、自動保存がONなら「稼働中」、OFFなら「停止」と表示する。

## 10. 診断・セキュリティ・権限

**診断**（本文、Cookie、ヘッダー、生のレスポンスは記録しない）
- カウンター：Service Workerの再送、解析失敗、保留。
- API改名の検出：POSTの操作名のうち、「いいね」らしい名前（`favorit`、`like`）なのに `ops.ts` にないものを記録する。Xが操作名を変えても、黙って保存が止まらず、気づけるようにする。
- リングバッファ：最大500件。操作名、投稿ID、状態のみ。

**実装メモ**：リングバッファに入れるのは、時刻、操作名、種類、短い固定の `detail`（`filter_error` だけは、ブラウザーのエラー文を120文字まで）だけである。投稿IDは記録しない（§6の `events` の説明も同様）。

**セキュリティ**
- 認証を回避せず、認証情報を外部に転送しない。Xのセッション情報を永続化しない。
- 無関係な投稿データは長期保存しない（キャッシュは `storage.session`、TTLあり）。
- 公開配布前に、Xの利用条件、Firefox Add-onsのポリシー、取得対象の権利・プライバシー条件を確認する（基本設計書 §9）。

**権限**（実際に必要なものだけ）：`webRequest`、`webRequestBlocking`、`webRequestFilterResponse`、`downloads`、`storage`、`alarms`。ホストは `x.com`、`twitter.com`、`pbs.twimg.com`、`video.twimg.com`。`api.x.com` はPoCで観測されなかったため含めない。メディアのホスト権限が実際に必要かは、実装時に確認して最小化する。`incognito: "not_allowed"`。イベントリスナーは、非永続のバックグラウンドの起動のたびに登録する。

## 11. テスト方針と受入試験

**テスト**
- 単体：抽出・正規化、成功判定、状態遷移、バックオフ、パス・ホストの検証、エラー分類。
- 結合：WebExtensions APIのモックを使い、いいね観測からジョブ作成・再開までを検証する。
- フィクスチャ：DevToolsで保存した実レスポンスを `scripts/anonymize-fixture.ts` で加工して `tests/fixtures/` に置く。スクリプトは、ID、本文、ユーザー名、URLを決定的に置換し、元の値が残っていないか検査してから出力する。
- 実機：基本設計書 §11 の受入試験を、実際のFirefoxで手動で行う。

**受入試験**：基本設計書 §11 のチェックリストに加え、次のPoCで未確認だった項目を含める。
- [ ] 同名ファイルがある場合に別名で保存され、既存ファイルを上書きしない（`uniquify`）。
- [ ] GIF相当（`animated_gif`）のMP4が保存できる。
- [ ] URLを含む投稿で、`links` を取得できる、または取得できないことを診断に出せる。
- [ ] キャッシュのTTL切れで保留になった投稿が、再表示時に自動で解決される。
- [ ] GraphQLエラーを返すいいねで保存が発生しない。
- [ ] Service Workerの再送があっても、1回のいいねで1つのジョブしか作られない。
- [ ] 通信を遮断したいいねで保存が発生しない。
- [ ] 引用先をいいねしたとき、外側の投稿と取り違えない。
- [ ] Xの表示・操作が拡張なしの場合と変わらない（体感で確認）。

## 12. 基本設計書との差分

| 項目 | 基本設計書 | 本スペック | 理由 |
|---|---|---|---|
| キャッシュミス | 追加取得をPoCで検証 | 保留として記録のみ | 追加取得はPoCでは検証していない。内部APIを自前で呼ぶ方式は認証情報を扱うため、基本設計書の方針に反するので採用しない（D1） |
| キャッシュの置き場所 | 未指定 | `storage.session` | D2 |
| 重複排除のスコープ | `account_scope` | `cookieStoreId` | `account_id` を特定できない |
| レート制限の待機指示 | 尊重する | バックオフのみ | `downloads` API は HTTP ヘッダーを返さない |
| 操作名の識別 | アダプター内に閉じ込める | `ops.ts` に集約、改名検出を追加 | PoCでXの内部名が確認できた |
| メディア数 | 複数 | 上限なし、種別は個別 | 9枚、画像と動画の混在を観測 |
| `api.x.com` | 検討 | 対象外 | PoCで観測されなかった |
| content script | 必要な場合のみ | 使わない | PoCで不要と確認 |
| エラー分類 | 403・404は恒久 | `DownloadError` で分類 | `downloads` API で観測できる情報のため |
| 画質・動画の版の選択（§11「設定どおりに」） | 設定に従う | 設定なし（実装メモ） | フェーズ1は、§5のとおり画像を `orig`、動画を最大ビットレートに固定する |

## 13. リスクと実装時に確認すること

- **Xの内部APIの変更**：操作名、`queryId`、レスポンス構造は変わりうる。`ops.ts`、API改名の検出、解析失敗のカウンターで気づけるようにする。変更は、Xの利用条件と合わせて継続的に確認する。
- **キャッシュのTTL**：5分が適切かは未検証。保留が多い場合は、TTLと上限を見直す。
- **`filterResponseData` とService Worker**：再送の挙動はPoCで確認した範囲に限る。Firefoxの更新で変わる可能性がある。
- **ステータス不明**：取得できない原因は未特定。ボディ判定を主にすることで影響を避けている。
- **実機で確認するもの**：投稿者名の取得位置、`entities.urls` の形、`favorited` の意味、メディアのホスト権限の要否、`DownloadError` の分類。
- **保存の重複**：クラッシュ直後の `(1)` 付き重複は許容し、診断で見えるようにする。
