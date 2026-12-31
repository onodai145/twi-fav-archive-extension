# 署名してインストールする手順

release版のFirefoxに通常インストールするには、Mozillaの署名が必要。ここでは非公開（unlisted）で署名する。AMOには掲載されない。

Mozillaにアップロードされるのは、ビルド結果と、ビルドに必要なソース（`extension/` のテスト以外、`package.json`、`package-lock.json`、`tsconfig.json`、`wxt.config.ts`、`BUILD.md`）。保存した投稿、ログ、`docs/` は含まれない。

## 1. 初回の準備

1. Mozillaアカウントで [addons.mozilla.org](https://addons.mozilla.org/developers/) にログインし、[アドオンのポリシー](https://extensionworkshop.com/documentation/publish/add-on-policies/)と開発者向けの規約を確認する。
2. [API キー管理ページ](https://addons.mozilla.org/developers/addon/api/key/)で、key（JWT issuer）とsecretを発行する。
3. secretはパスワードマネージャーに保存する。リポジトリ、`.env`、チャットには書かない（[公式の注意](https://mozilla.github.io/addons-server/topics/api/auth.html)）。

## 2. 署名

コミットしていない変更がない状態で、**自分の端末**（zsh）で実行する。キーはシェルの履歴に残らないように入力する。

```zsh
read -rs "WEB_EXT_API_KEY?API key: "; echo
read -rs "WEB_EXT_API_SECRET?API secret: "; echo
export WEB_EXT_API_KEY WEB_EXT_API_SECRET
npm run sign
unset WEB_EXT_API_KEY WEB_EXT_API_SECRET
```

`npm run sign` は、ビルド、マニフェストの確認、ソースのZIP作成（`dist/`）、アップロードと署名を行い、署名済みの `.xpi` を `dist/` に保存する。

- 承認待ちで時間切れになった場合は、開発者ページの自分のアドオンから `.xpi` をダウンロードする。
- **提出のたびに `package.json` の `version` を上げる。** 同じ番号の再提出は拒否されると考えられる（未確認）。

### 開発者ページから手動で提出する場合

通常は `npm run sign` でよい（2026-12-31に、初回の提出がこれで通ることを確認した）。APIキーを使わずに提出する場合は、次の2つのZIPを作る。同じバージョンを `npm run sign` でも提出しないこと。

```sh
npm run build
mkdir -p dist
(cd .output/firefox-mv3 && zip -r ../../dist/x-like-archive-extension.zip . -x '.*')
git archive --format=zip -o dist/x-like-archive-source.zip HEAD -- extension ':(exclude)extension/tests' package.json package-lock.json tsconfig.json wxt.config.ts BUILD.md
```

開発者ページの「Submit a New Add-on」（2回目以降は自分のアドオンの新しいバージョンのアップロード）で「ご自身で行ってください」（On your own）を選び、次のようにアップロードする。`update_url` は指定しない（自動更新を使わないため）。

- 拡張機能：`dist/x-like-archive-extension.zip`
- 対応プラットフォーム：Firefox（デスクトップ）のみ
- ソース：`dist/x-like-archive-source.zip`（ソースコードの提出を尋ねられたら「はい」）

## 3. 一時的なアドオンからの移行

一時的なアドオンを削除すると、標準の設定では拡張機能内の記録（重複防止、保留、件数）が消える。次の2つの設定を有効にすると、同じIDの署名版へ引き継げる（2027-01-01にFirefox 162.0.2で確認）。引き継がなくても保存済みのファイルは残る。過去のいいねを取り込む予定がある場合は、重複を防ぐために引き継ぐ。設定の説明は [Testing persistent and restart features](https://extensionworkshop.com/documentation/develop/testing-persistent-and-restart-features/)。

1. ポップアップで「待機」「処理中」「保留」「失敗」が0であることを確認し、「成功」の件数を控える。保留が残っていれば、自分の「いいね」一覧を開いて解決する。
2. `about:config` で次の2つを `true` にする。**この後、手順4が終わるまでFirefoxを終了しない**（終了すると一時的なアドオンが消える）。
   - `extensions.webextensions.keepStorageOnUninstall`
   - `extensions.webextensions.keepUuidOnUninstall`
3. `about:debugging#/runtime/this-firefox` で、一時的なアドオンを削除する。
4. `about:addons` の歯車アイコン →「ファイルからアドオンをインストール」で `dist/` の `.xpi` を選ぶ。
5. ポップアップの「成功」の件数が、手順1と同じであることを確認する。
6. `about:config` で、手順2の2つを元に戻す。
7. 拡張機能の「権限」で、4つのホストがオンになっていることを確認し、開いているXのタブを再読み込みする。

手順5で件数が0になった場合、記録は引き継げていない。保存済みのファイルは残る。その場合、保存済みの投稿へいいねし直すと、`(1)` の付いたファイルができる。

## 4. インストール後の確認

1. 画像の投稿にいいねして、保存されることを確認する。
2. Firefoxを再起動し、拡張機能が残っていることと、ポップアップの件数が保たれていることを確認する。
3. 再起動後にもう一度いいねして、保存されることを確認する。

## 5. 更新

`version` を上げてコミットし、`npm run sign` を実行して、新しい `.xpi` を同じ手順でインストールする。上書きインストールでは記録が保たれる想定（未確認）。自動更新は設定していない。
