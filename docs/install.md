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

### 初回が `npm run sign` で通らない場合（未確認のため）

開発者ページの「Submit a New Add-on」で「On your own」を選び、次の2つをアップロードする。ソースのZIPは `npm run sign` が作成済みのものを使う。

```sh
(cd .output/firefox-mv3 && zip -r ../../dist/x-like-archive-extension.zip .)
```

- 拡張機能：`dist/x-like-archive-extension.zip`
- ソース：`dist/x-like-archive-<version>-source.zip`（ソースコードの提出を尋ねられたら「はい」）

## 3. 一時的なアドオンからの移行

**一時的なアドオン内の記録（重複防止、保留）は引き継げない可能性がある。** 保存済みのファイルは残る。移行後に保存済みの投稿へいいねし直すと、`(1)` の付いたファイルができる。

1. ポップアップで「待機」「処理中」「保留」が0であることを確認する。保留が残っていれば、自分の「いいね」一覧を開いて解決する。
2. `about:debugging#/runtime/this-firefox` で、一時的なアドオンを削除する。
3. `about:addons` の歯車アイコン →「ファイルからアドオンをインストール」で `dist/` の `.xpi` を選ぶ。
4. 拡張機能の「権限」で、4つのホストがオンになっていることを確認する。
5. 開いているXのタブを再読み込みする。

## 4. インストール後の確認

1. 画像の投稿にいいねして、保存されることを確認する。
2. Firefoxを再起動し、拡張機能が残っていることと、ポップアップの件数が保たれていることを確認する。
3. 再起動後にもう一度いいねして、保存されることを確認する。

## 5. 更新

`version` を上げてコミットし、`npm run sign` を実行して、新しい `.xpi` を同じ手順でインストールする。上書きインストールでは記録が保たれる想定（未確認）。自動更新は設定していない。
