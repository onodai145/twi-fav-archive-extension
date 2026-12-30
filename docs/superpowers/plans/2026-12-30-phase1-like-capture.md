# フェーズ1 新規いいねの自動保存 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Firefoxで利用者自身が行ったXのいいねを検出し、投稿のJSON・画像・MP4動画をダウンロードフォルダーへ保存する拡張機能（フェーズ1）を作る。

**Architecture:** `webRequest` + `filterResponseData` で通信を観測し（detector）、投稿を正規化して `storage.session` に短時間キャッシュする。いいね成功の観測でキャッシュと突き合わせ、IndexedDB（正本）にジョブを作る。冪等な `drain()` ワーカーが `downloads` API 経由で保存し、再起動後も復元する。保存先は `ArchiveSink` インターフェースの背後に隠す。

**Tech Stack:** WXT、TypeScript（strict）、Manifest V3（Firefox）、Vitest、`idb`（IndexedDB）、`fake-indexeddb`（テスト）、`tsx`（スクリプト実行）。

**Spec:** `docs/superpowers/specs/2026-12-30-phase1-like-capture-design.md`（根拠資料：`docs/basic-design.md`、`docs/poc-findings.md`）

## Global Constraints

すべてのタスクの要件に、以下が暗黙に含まれる。値はスペックから転記したもの。

- 対象：デスクトップ版Firefox 現行安定版、1人利用。Manifest V3。`strict_min_version` は `128.0`（PoCと同じ。計画での選択）。
- 権限：`webRequest`、`webRequestBlocking`、`webRequestFilterResponse`、`downloads`、`storage`、`alarms` のみ。ホスト権限：`x.com`、`twitter.com`、`pbs.twimg.com`、`video.twimg.com`（`api.x.com` は含めない）。`incognito: "not_allowed"`。content script は使わない。
- 検出：操作名で判定（`queryId` は固定しない）。`FavoriteTweet`＝いいね、`UnfavoriteTweet`＝取り消し（無視し、保存を削除しない）。成功＝ボディが `data.favorite_tweet === "Done"` かつ `errors` なし。HTTPステータスは補助で、不明（`null`）は失敗にしない。
- レスポンス：受け取ったデータを**先にページへそのまま書き戻してから**解析する。解析上限 8 MB。Service Workerの再送で1回目のフィルターが失敗するのは正常で、同じ `requestId` の2回目を待ち、`requestId` ごとに1回だけイベントを出す。
- キャッシュ：`storage.session`、キーは `(tabId, postId)`、値は本文を含む正規化した `Post`、TTL 5分、上限500投稿、`tabs.onRemoved` で該当タブ分を削除、書き込みは直列化。
- キューと再試行：IndexedDBが正本。一時的なエラーは、初回に加えて最大3回、待機は 30秒、2分、10分。同時ダウンロード数の既定は 2。
- 保存：基底フォルダーの既定は `XArchive`（相対パスとして検証）。配置は `<基底>/posts/<投稿ID>/{post.json,result-NNNN.json,NN-photo|video|gif.<拡張子>}`。`saveAs: false`、`conflictAction: "uniquify"`。ファイル名は本文やURLから作らない。
- メディア：URLは `https` かつ配信元が `pbs.twimg.com` または `video.twimg.com` のみ。拡張子は `jpg`、`png`、`webp`、`mp4` のみ。画像は `?format=<拡張子>&name=orig`、動画は `video/mp4` の最大ビットレート、HLSのみは `unsupported`。メディア数に上限を置かず、種別はメディアごとに判定する。引用先のメディアは取得しない。
- データ：`schema_version: 1`。投稿・利用者・メディアのIDは文字列。日時はUTCのRFC 3339。値が取れなければ `null`（補完しない）。`account_id` は `null`。重複排除のスコープは `cookieStoreId`。
- 禁止：認証ヘッダー、Cookie、CSRFトークン、内部APIの生レスポンスを、保存・ログ・フィクスチャに残さない。本文はログに出さない。
- Git：実装は `feature/phase1-like-capture` ブランチで行う。コミットメッセージは**件名のみ**（本文なし）。`--no-verify`、`--no-gpg-sign` を使わない。コミットが失敗またはタイムアウトしたら、再試行せず報告する。

## ファイル構成

```text
package.json  tsconfig.json  wxt.config.ts  vitest.config.ts  .gitignore
extension/
  entrypoints/
    background.ts                 # リスナー登録（Task 12）
    popup/index.html  popup/main.ts      # Task 13
    options/index.html  options/main.ts  # Task 13
  src/
    archive/
      types.ts                    # 共通モデル（Task 1）
      paths.ts                    # パス・URL・ファイル名の検証（Task 1）
      sink.ts                     # ArchiveSink インターフェース（Task 9）
      local-sink.ts               # downloads API 実装（Task 9）
    adapters/x/
      extractor.ts                # JSONから投稿ノードを拾う（Task 2）
      normalizer.ts               # Post へ変換（Task 2）
      ops.ts                      # 操作名の対応表（Task 3）
      like-eval.ts                # ミューテーション応答の成功判定（Task 3）
      request-body.ts             # リクエストから投稿ID（Task 3）
      request-registry.ts         # requestId の試行・ステータス・重複排除（Task 3）
      response-tap.ts             # 先に書き戻すフィルター（Task 4）
      detector.ts                 # webRequest の配線（Task 4）
    cache/post-cache.ts           # storage.session のキャッシュ（Task 5）
    storage/
      kv.ts                       # KeyValueStore インターフェース（Task 5）
      db.ts                       # IndexedDB スキーマ・キー（Task 6）
      migrations.ts               # スキーマ移行（Task 6）
      settings.ts                 # storage.local の設定（Task 6）
    intake/intake.ts              # いいね観測・保留の自動解決（Task 7）
    jobs/
      retry.ts  errors.ts  status.ts   # Task 8
      worker.ts                   # drain()（Task 10）
    diagnostics/
      types.ts                    # DiagnosticEvent（Task 4）
      diagnostics.ts              # カウンター・リングバッファ（Task 11）
    app/
      summary.ts                  # ポップアップ用の集計（Task 11）
      runtime.ts                  # 組み立て（Task 12）
      messages.ts                 # UI との通信の型（Task 12）
  tests/
    helpers/                      # builders.ts、memory-store.ts、fake-sink.ts
    unit/                         # 各モジュールの単体テスト
    fixtures/                     # 匿名化したレスポンス（Task 14）
scripts/
  anonymize-lib.ts  anonymize-fixture.ts   # Task 14
docs/acceptance-phase1.md                   # Task 15
```

## Task 0: プロジェクトの土台

**Files:**
- Create: `package.json`、`tsconfig.json`、`wxt.config.ts`、`vitest.config.ts`、`.gitignore`
- Create: `extension/entrypoints/background.ts`（最小）
- Create: `extension/tests/unit/smoke.test.ts`

**Interfaces:**
- Produces：`npm test`（Vitest）、`npm run typecheck`、`npm run build`（Firefox向けMV3）が動く土台。

- [ ] **Step 1: 実装ブランチを作る**（スペック・計画を持つ `spec/phase1` から切る。`main` は存在しない）

```bash
cd /home/onodai145/repos/github.com/onodai145/twi-fav-archive-extension
git switch spec/phase1
git switch -c feature/phase1-like-capture
git branch --show-current
```
Expected: `feature/phase1-like-capture`

- [ ] **Step 2: `package.json` を作り、依存を入れる**

```bash
cat > package.json <<'EOF'
{
  "name": "x-like-archive",
  "private": true,
  "version": "0.1.0",
  "type": "module",
  "scripts": {
    "postinstall": "wxt prepare",
    "dev": "wxt -b firefox",
    "build": "wxt build -b firefox",
    "typecheck": "tsc --noEmit",
    "test": "vitest run",
    "test:watch": "vitest"
  }
}
EOF
npm install idb
npm install -D wxt typescript vitest fake-indexeddb tsx
```
Expected: `package.json` に `dependencies.idb` と `devDependencies`（wxt、typescript、vitest、fake-indexeddb、tsx）が入り、`package-lock.json` ができる。`postinstall` の `wxt prepare` で `.wxt/` が生成される。

- [ ] **Step 3: 設定ファイルを作る**

`wxt.config.ts`：
```ts
import { defineConfig } from 'wxt';

export default defineConfig({
  srcDir: 'extension',
  manifestVersion: 3,
  manifest: {
    name: 'X Like Archive',
    description: 'Archive posts you like on X (local, personal use).',
    browser_specific_settings: {
      gecko: { id: 'x-like-archive@onodai145.example', strict_min_version: '128.0' },
    },
    permissions: [
      'webRequest',
      'webRequestBlocking',
      'webRequestFilterResponse',
      'downloads',
      'storage',
      'alarms',
    ],
    host_permissions: [
      '*://x.com/*',
      '*://twitter.com/*',
      '*://pbs.twimg.com/*',
      '*://video.twimg.com/*',
    ],
    incognito: 'not_allowed',
  },
});
```

`vitest.config.ts`：
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['extension/tests/**/*.test.ts'],
    environment: 'node',
  },
});
```

`tsconfig.json`：
```json
{
  "extends": "./.wxt/tsconfig.json",
  "compilerOptions": {
    "strict": true,
    "lib": ["ES2022", "DOM", "DOM.Iterable"]
  },
  "include": ["extension/**/*.ts", "scripts/**/*.ts", "wxt.config.ts", "vitest.config.ts", ".wxt/wxt.d.ts"]
}
```

`.gitignore`：
```text
node_modules/
.output/
.wxt/
raw-captures/
*.log
```

`extension/entrypoints/background.ts`（Task 12で置き換える最小版）：
```ts
export default defineBackground(() => {
  // wired in Task 12
});
```

- [ ] **Step 4: スモークテストを書いて、動作を確認する**

`extension/tests/unit/smoke.test.ts`：
```ts
import { describe, it, expect } from 'vitest';

describe('toolchain', () => {
  it('runs vitest with ES2022 features', () => {
    expect([1, 2, 3].at(-1)).toBe(3);
    expect(new URL('https://x.com/a?b=1').searchParams.get('b')).toBe('1');
  });
});
```

Run: `npm test && npm run typecheck && npm run build`
Expected: テスト1件PASS。型チェックがエラーなし。ビルドが成功し、`.output/firefox-mv3/manifest.json` ができる。

- [ ] **Step 5: ビルド結果の manifest を確認する**

```bash
node -e "const m=JSON.parse(require('fs').readFileSync('.output/firefox-mv3/manifest.json','utf8'));console.log(m.manifest_version,m.permissions,m.host_permissions,m.incognito,JSON.stringify(m.browser_specific_settings))"
```
Expected: `3`、スペックの権限6つ、ホスト4つ、`not_allowed`、`gecko.id` が出力される。`manifest_version` が 3 でなければ、`wxt.config.ts` の `manifestVersion` と、`wxt build` の `--mv3` 指定を確認する。`incognito` や `browser_specific_settings` が WXT の型で拒否される場合は、`manifest` オブジェクトに `as any` を付けず、WXTの `manifest` フックで追加する。

- [ ] **Step 6: コミット**

```bash
git add package.json package-lock.json tsconfig.json wxt.config.ts vitest.config.ts .gitignore extension
git commit -m "Scaffold WXT project with Vitest"
```

## Task 1: 共通モデルと検証（`archive/types.ts`、`archive/paths.ts`）

**Files:**
- Create: `extension/src/archive/types.ts`
- Create: `extension/src/archive/paths.ts`
- Test: `extension/tests/unit/paths.test.ts`

**Interfaces:**
- Produces（`types.ts`）：`SCHEMA_VERSION = 1`、`PLATFORM = 'x'`、型 `MediaType`（`'photo' | 'video' | 'animated_gif' | 'unknown'`）、`MediaStatus`（`'queued' | 'downloading' | 'retry_wait' | 'completed' | 'failed' | 'unsupported'`）、`PostStatus`（`'unresolved' | 'in_progress' | 'completed' | 'partial'`）、`JobKind`（`'post' | 'media' | 'result'`）、`JobState`（`MediaStatus | 'cancelled'`）、`Author`、`PostMedia`、`Post`、`SeenPost`（`{ post: Post; favorited: boolean | null }`）、`ResultSnapshot`。
- Produces（`paths.ts`）：`ALLOWED_MEDIA_HOSTS`、`AllowedExt`、`MIME_BY_EXT`、`Validation<T>`、`validateBaseFolder(input): Validation<{ value: string }>`、`validateMediaUrl(raw: string | null): Validation<{ ext: AllowedExt; host: string; url: string }>`、`mediaFileName(position: number, type: MediaType, ext: AllowedExt): string`、`postDirectory(base: string, postId: string): string`、`POST_FILE`、`resultFileName(seq: number): string`、`basename(path: string): string`。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/paths.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import {
  validateBaseFolder, validateMediaUrl, mediaFileName, postDirectory,
  resultFileName, basename, POST_FILE,
} from '../../src/archive/paths';

describe('validateBaseFolder', () => {
  it.each(['XArchive', 'Archive/x', 'アーカイブ', 'a.b_c-d'])('accepts %s', (v) => {
    expect(validateBaseFolder(v)).toEqual({ ok: true, value: v });
  });
  it.each(['', '  ', '/abs', '\\win', 'C:\\x', '..', '.', 'a/../b', 'a//b', 'a/b/c/d', 'bad name', 'x'.repeat(65)])(
    'rejects %j', (v) => {
      expect(validateBaseFolder(v).ok).toBe(false);
    });
});

describe('validateMediaUrl', () => {
  it('accepts an orig image URL (extension from the format query)', () => {
    const r = validateMediaUrl('https://pbs.twimg.com/media/ABC?format=jpg&name=orig');
    expect(r).toMatchObject({ ok: true, ext: 'jpg', host: 'pbs.twimg.com' });
  });
  it('accepts an mp4 URL (extension from the path)', () => {
    const r = validateMediaUrl('https://video.twimg.com/ext_tw_video/1/vid/720x1280/a.mp4?tag=12');
    expect(r).toMatchObject({ ok: true, ext: 'mp4', host: 'video.twimg.com' });
  });
  it.each([
    ['http://pbs.twimg.com/media/A.jpg', 'not_https'],
    ['https://evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com.evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com@evil.example/media/A.jpg', 'host_not_allowed'],
    ['https://pbs.twimg.com/media/A.gif', 'unsupported_extension'],
    ['https://video.twimg.com/a/pl.m3u8', 'unsupported_extension'],
    ['not a url', 'invalid_url'],
    [null, 'invalid_url'],
  ])('rejects %s as %s', (url, reason) => {
    expect(validateMediaUrl(url as string | null)).toEqual({ ok: false, reason });
  });
});

describe('names', () => {
  it('builds fixed safe media file names', () => {
    expect(mediaFileName(1, 'photo', 'jpg')).toBe('01-photo.jpg');
    expect(mediaFileName(3, 'animated_gif', 'mp4')).toBe('03-gif.mp4');
    expect(mediaFileName(12, 'video', 'mp4')).toBe('12-video.mp4');
  });
  it('refuses unknown media type and bad positions', () => {
    expect(() => mediaFileName(1, 'unknown', 'jpg')).toThrow();
    expect(() => mediaFileName(0, 'photo', 'jpg')).toThrow();
  });
  it('builds the post directory and validates the post id', () => {
    expect(postDirectory('XArchive', '2000000000000000001')).toBe('XArchive/posts/2000000000000000001');
    expect(() => postDirectory('XArchive', '../etc')).toThrow();
  });
  it('builds result file names and basenames', () => {
    expect(POST_FILE).toBe('post.json');
    expect(resultFileName(1)).toBe('result-0001.json');
    expect(resultFileName(12345)).toBe('result-12345.json');
    expect(basename('/home/u/Downloads/XArchive/posts/1/01-photo.jpg')).toBe('01-photo.jpg');
    expect(basename('C:\\Downloads\\a\\b.mp4')).toBe('b.mp4');
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/paths.test.ts`
Expected: FAIL（`../../src/archive/paths` が見つからない）

- [ ] **Step 3: 実装する**

`extension/src/archive/types.ts`：
```ts
export const SCHEMA_VERSION = 1 as const;
export const PLATFORM = 'x' as const;

export type MediaType = 'photo' | 'video' | 'animated_gif' | 'unknown';
export type MediaStatus =
  | 'queued' | 'downloading' | 'retry_wait' | 'completed' | 'failed' | 'unsupported';
export type PostStatus = 'unresolved' | 'in_progress' | 'completed' | 'partial';
export type JobKind = 'post' | 'media' | 'result';
export type JobState = MediaStatus | 'cancelled';

export interface Author {
  id: string | null;
  username: string | null;
  display_name: string | null;
}

export interface PostMedia {
  media_id: string;
  position: number;
  type: MediaType;
  source_url: string | null;
  local_path: string | null;
  mime_type: string | null;
  status: MediaStatus;
  error_code: string | null;
}

export interface Post {
  schema_version: typeof SCHEMA_VERSION;
  platform: typeof PLATFORM;
  post_id: string;
  post_url: string | null;
  author: Author;
  text: string | null;
  created_at: string | null;
  captured_at: string;
  capture_source: 'like_event';
  account_id: null;
  like_observed_at: string | null;
  hashtags: string[];
  links: string[];
  quoted_post_id: string | null;
  quoted_post_url: string | null;
  tags: string[];
  media: PostMedia[];
}

/** A normalized post plus whether the viewer had already liked it (legacy.favorited). */
export interface SeenPost {
  post: Post;
  favorited: boolean | null;
}

export interface ResultSnapshot {
  schema_version: typeof SCHEMA_VERSION;
  platform: typeof PLATFORM;
  post_id: string;
  post_status: PostStatus;
  media: { media_id: string; local_path: string | null; status: MediaStatus; error_code: string | null }[];
}
```

`extension/src/archive/paths.ts`：
```ts
import type { MediaType } from './types';

export const ALLOWED_MEDIA_HOSTS = ['pbs.twimg.com', 'video.twimg.com'] as const;
export const ALLOWED_EXTS = ['jpg', 'png', 'webp', 'mp4'] as const;
export type AllowedExt = (typeof ALLOWED_EXTS)[number];
export const MIME_BY_EXT: Record<AllowedExt, string> = {
  jpg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  mp4: 'video/mp4',
};

export type Validation<T> = ({ ok: true } & T) | { ok: false; reason: string };
const fail = (reason: string): { ok: false; reason: string } => ({ ok: false, reason });

export function validateBaseFolder(input: string): Validation<{ value: string }> {
  const v = input.trim();
  if (!v) return fail('empty');
  if (v.startsWith('/') || v.startsWith('\\') || /^[A-Za-z]:/.test(v)) return fail('absolute');
  if (v.length > 64) return fail('too_long');
  const segs = v.split('/');
  if (segs.length > 3) return fail('too_deep');
  for (const s of segs) {
    if (s === '' || s === '.' || s === '..') return fail('bad_segment');
    if (!/^[\p{L}\p{N}._-]+$/u.test(s)) return fail('bad_chars');
  }
  return { ok: true, value: segs.join('/') };
}

export function validateMediaUrl(
  raw: string | null,
): Validation<{ ext: AllowedExt; host: string; url: string }> {
  if (!raw) return fail('invalid_url');
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return fail('invalid_url');
  }
  if (u.protocol !== 'https:') return fail('not_https');
  if (!(ALLOWED_MEDIA_HOSTS as readonly string[]).includes(u.hostname)) return fail('host_not_allowed');
  const fmt = u.searchParams.get('format');
  const pathExt = /\.([A-Za-z0-9]{2,5})$/.exec(u.pathname)?.[1];
  const ext = (fmt ?? pathExt ?? '').toLowerCase();
  if (!(ALLOWED_EXTS as readonly string[]).includes(ext)) return fail('unsupported_extension');
  return { ok: true, ext: ext as AllowedExt, host: u.hostname, url: u.toString() };
}

const KIND_LABEL = { photo: 'photo', video: 'video', animated_gif: 'gif' } as const;

export function mediaFileName(position: number, type: MediaType, ext: AllowedExt): string {
  if (type === 'unknown') throw new Error('unknown media type has no file name');
  if (!Number.isInteger(position) || position < 1) throw new Error('bad position');
  return `${String(position).padStart(2, '0')}-${KIND_LABEL[type]}.${ext}`;
}

const POST_ID_RE = /^\d{5,25}$/;
export const POST_FILE = 'post.json';

export function postDirectory(base: string, postId: string): string {
  if (!POST_ID_RE.test(postId)) throw new Error('bad post id');
  return `${base}/posts/${postId}`;
}

export function resultFileName(seq: number): string {
  return `result-${String(seq).padStart(4, '0')}.json`;
}

export function basename(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/paths.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/archive extension/tests/unit/paths.test.ts
git commit -m "Add shared post model and path/URL validators"
```

## Task 2: 抽出と正規化（`adapters/x/extractor.ts`、`normalizer.ts`）

**Files:**
- Create: `extension/src/adapters/x/extractor.ts`、`extension/src/adapters/x/normalizer.ts`
- Create: `extension/tests/helpers/builders.ts`
- Test: `extension/tests/unit/extractor.test.ts`、`extension/tests/unit/normalizer.test.ts`

**Interfaces:**
- Consumes：Task 1 の `Post`、`PostMedia`、`SeenPost`、`MediaType`、`SCHEMA_VERSION`、`PLATFORM`、`validateMediaUrl`、`MIME_BY_EXT`。
- Produces：`RawNode`（`Record<string, any>`）、`extractTweetNodes(json: unknown): RawNode[]`、`mayContainTweets(text: string): boolean`、`parseXDate(s: unknown): string | null`、`normalizeTweet(node: RawNode, capturedAt: string): SeenPost | null`。テスト用に `rawTweet(over?)`、`photoEntity(id, file)`、`videoEntity(id, variants)`、`seenPost(id, over?)`。

- [ ] **Step 1: テスト用のビルダーを書く**

`extension/tests/helpers/builders.ts`：
```ts
import { PLATFORM, SCHEMA_VERSION, type Post, type SeenPost } from '../../src/archive/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
export function photoEntity(id: string, file: string): Record<string, any> {
  return { id_str: id, type: 'photo', media_url_https: `https://pbs.twimg.com/media/${file}` };
}

export function videoEntity(
  id: string,
  variants: { content_type: string; url: string; bitrate?: number }[],
  type: 'video' | 'animated_gif' = 'video',
): Record<string, any> {
  return {
    id_str: id,
    type,
    media_url_https: 'https://pbs.twimg.com/amplify_video_thumb/1/img/T.jpg',
    video_info: { variants },
  };
}

/** Synthetic tweet node (hand-written guess at X's shape; not a real response). */
export function rawTweet(over: Record<string, any> = {}): Record<string, any> {
  return {
    __typename: 'Tweet',
    rest_id: '2000000000000000001',
    core: {
      user_results: {
        result: { rest_id: '900000000000000001', legacy: { screen_name: 'example_user', name: 'Example User' } },
      },
    },
    legacy: {
      full_text: 'sample text',
      created_at: 'Tue Dec 29 09:00:00 +0000 2026',
      favorited: true,
      entities: { hashtags: [{ text: 'sample' }], urls: [{ expanded_url: 'https://example.com/a' }] },
      ...(over.legacy ?? {}),
    },
    ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'legacy')),
  };
}

export function seenPost(id: string, over: Partial<Post> = {}, favorited: boolean | null = null): SeenPost {
  return {
    favorited,
    post: {
      schema_version: SCHEMA_VERSION,
      platform: PLATFORM,
      post_id: id,
      post_url: `https://x.com/example_user/status/${id}`,
      author: { id: '900000000000000001', username: 'example_user', display_name: 'Example User' },
      text: 'sample text',
      created_at: '2026-12-29T09:00:00Z',
      captured_at: '2026-12-29T09:01:00Z',
      capture_source: 'like_event',
      account_id: null,
      like_observed_at: null,
      hashtags: [],
      links: [],
      quoted_post_id: null,
      quoted_post_url: null,
      tags: [],
      media: [],
      ...over,
    },
  };
}
```

- [ ] **Step 2: 抽出の失敗するテストを書く**

`extension/tests/unit/extractor.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { extractTweetNodes, mayContainTweets } from '../../src/adapters/x/extractor';
import { rawTweet } from '../helpers/builders';

describe('extractTweetNodes', () => {
  it('finds tweets nested anywhere and dedupes by rest_id (outer first)', () => {
    const quoted = rawTweet({ rest_id: '2000000000000000002' });
    const outer = rawTweet({ quoted_status_result: { result: quoted } });
    const json = { data: { home: { entries: [{ content: { tweet_results: { result: outer } } }] } } };
    const nodes = extractTweetNodes(json);
    expect(nodes.map((n) => n.rest_id)).toEqual(['2000000000000000001', '2000000000000000002']);
  });
  it('ignores objects that only look like users (rest_id without legacy.full_text)', () => {
    const json = { user: { rest_id: '1', legacy: { screen_name: 'a' } } };
    expect(extractTweetNodes(json)).toEqual([]);
  });
  it('survives non-object input and deep nesting', () => {
    expect(extractTweetNodes(null)).toEqual([]);
    expect(extractTweetNodes('x')).toEqual([]);
    let deep: any = rawTweet();
    for (let i = 0; i < 100; i++) deep = { a: deep };
    expect(() => extractTweetNodes(deep)).not.toThrow();
  });
});

describe('mayContainTweets', () => {
  it('is a cheap pre-check on the raw text', () => {
    expect(mayContainTweets('{"legacy":{"full_text":"x"}}')).toBe(true);
    expect(mayContainTweets('{"data":{"favorite_tweet":"Done"}}')).toBe(false);
  });
});
```

- [ ] **Step 3: 失敗を確認し、実装する**

Run: `npx vitest run extension/tests/unit/extractor.test.ts`
Expected: FAIL（モジュールがない）

`extension/src/adapters/x/extractor.ts`：
```ts
/* eslint-disable @typescript-eslint/no-explicit-any */
// X's response shape is untyped and unstable; `any` is confined to adapters/x.
export type RawNode = Record<string, any>;

const MAX_DEPTH = 60;
const MAX_NODES = 300_000;

/** A tweet-like node: string rest_id + legacy.full_text. Deduped by rest_id, outer before nested. */
export function extractTweetNodes(json: unknown): RawNode[] {
  const out = new Map<string, RawNode>();
  walk(json, 0, { n: 0 }, out);
  return [...out.values()];
}

function walk(node: unknown, depth: number, budget: { n: number }, out: Map<string, RawNode>): void {
  if (!node || typeof node !== 'object' || depth > MAX_DEPTH || ++budget.n > MAX_NODES) return;
  if (Array.isArray(node)) {
    for (const v of node) walk(v, depth + 1, budget, out);
    return;
  }
  const o = node as RawNode;
  if (
    typeof o.rest_id === 'string' &&
    o.legacy && typeof o.legacy === 'object' &&
    o.legacy.full_text !== undefined &&
    !out.has(o.rest_id)
  ) {
    out.set(o.rest_id, o);
  }
  for (const k of Object.keys(o)) walk(o[k], depth + 1, budget, out);
}

export function mayContainTweets(text: string): boolean {
  return text.includes('"full_text"');
}
```

Run: `npx vitest run extension/tests/unit/extractor.test.ts`
Expected: PASS

- [ ] **Step 4: 正規化の失敗するテストを書く**

`extension/tests/unit/normalizer.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { normalizeTweet, parseXDate } from '../../src/adapters/x/normalizer';
import { rawTweet, photoEntity, videoEntity } from '../helpers/builders';

const AT = '2026-12-29T09:01:00Z';

describe('parseXDate', () => {
  it('converts X dates to UTC RFC 3339', () => {
    expect(parseXDate('Tue Dec 29 09:00:00 +0000 2026')).toBe('2026-12-29T09:00:00Z');
    expect(parseXDate('Tue Dec 29 18:00:00 +0900 2026')).toBe('2026-12-29T09:00:00Z');
  });
  it('returns null for anything else', () => {
    expect(parseXDate('2026-12-29')).toBeNull();
    expect(parseXDate(undefined)).toBeNull();
  });
});

describe('normalizeTweet', () => {
  it('maps the basic fields', () => {
    const s = normalizeTweet(rawTweet(), AT)!;
    expect(s.favorited).toBe(true);
    expect(s.post).toMatchObject({
      schema_version: 1, platform: 'x', post_id: '2000000000000000001',
      post_url: 'https://x.com/example_user/status/2000000000000000001',
      author: { id: '900000000000000001', username: 'example_user', display_name: 'Example User' },
      text: 'sample text', created_at: '2026-12-29T09:00:00Z', captured_at: AT,
      capture_source: 'like_event', account_id: null, like_observed_at: null,
      hashtags: ['sample'], links: ['https://example.com/a'], media: [],
    });
  });
  it('prefers the note_tweet full text for long posts', () => {
    const n = rawTweet({ note_tweet: { note_tweet_results: { result: { text: 'long full text' } } } });
    expect(normalizeTweet(n, AT)!.post.text).toBe('long full text');
  });
  it('uses null (not a made-up value) when the author or dates are missing', () => {
    const n = rawTweet({ core: undefined, legacy: { created_at: 'garbage' } });
    const p = normalizeTweet(n, AT)!.post;
    expect(p.author).toEqual({ id: null, username: null, display_name: null });
    expect(p.post_url).toBeNull();
    expect(p.created_at).toBeNull();
  });
  it('returns null when there is no usable post id', () => {
    expect(normalizeTweet(rawTweet({ rest_id: 'abc' }), AT)).toBeNull();
  });
  it('reads the author from core.screen_name too (newer shape)', () => {
    const n = rawTweet({ core: { user_results: { result: { rest_id: '9', core: { screen_name: 'new_shape', name: 'N' } } } } });
    expect(normalizeTweet(n, AT)!.post.author.username).toBe('new_shape');
  });
  it('records the quoted post id and url', () => {
    const q = rawTweet({ rest_id: '2000000000000000002' });
    const n = rawTweet({ quoted_status_result: { result: q } });
    const p = normalizeTweet(n, AT)!.post;
    expect(p.quoted_post_id).toBe('2000000000000000002');
    expect(p.quoted_post_url).toBe('https://x.com/example_user/status/2000000000000000002');
  });
  it('maps photos to ?format=<ext>&name=orig and keeps order and ids', () => {
    const n = rawTweet({ legacy: { extended_entities: { media: [photoEntity('11', 'AAA.jpg'), photoEntity('12', 'BBB.png')] } } });
    const media = normalizeTweet(n, AT)!.post.media;
    expect(media.map((m) => [m.position, m.media_id, m.status])).toEqual([[1, '11', 'queued'], [2, '12', 'queued']]);
    expect(media[0]!.source_url).toBe('https://pbs.twimg.com/media/AAA?format=jpg&name=orig');
    expect(media[0]!.mime_type).toBe('image/jpeg');
    expect(media[1]!.source_url).toBe('https://pbs.twimg.com/media/BBB?format=png&name=orig');
  });
  it('does not cap the number of media (9 photos)', () => {
    const many = Array.from({ length: 9 }, (_, i) => photoEntity(String(100 + i), `P${i}.jpg`));
    const n = rawTweet({ legacy: { extended_entities: { media: many } } });
    expect(normalizeTweet(n, AT)!.post.media).toHaveLength(9);
  });
  it('picks the highest-bitrate mp4 for videos and ignores HLS', () => {
    const v = videoEntity('21', [
      { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a/pl.m3u8' },
      { content_type: 'video/mp4', bitrate: 632000, url: 'https://video.twimg.com/a/480.mp4' },
      { content_type: 'video/mp4', bitrate: 2176000, url: 'https://video.twimg.com/a/720.mp4' },
    ]);
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [v] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ type: 'video', source_url: 'https://video.twimg.com/a/720.mp4', mime_type: 'video/mp4', status: 'queued' });
  });
  it('keeps a GIF as mp4 (bitrate 0)', () => {
    const g = videoEntity('31', [{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/g/a.mp4' }], 'animated_gif');
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [g] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ type: 'animated_gif', status: 'queued' });
  });
  it('marks HLS-only videos as unsupported', () => {
    const v = videoEntity('22', [{ content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/a/pl.m3u8' }]);
    const m = normalizeTweet(rawTweet({ legacy: { extended_entities: { media: [v] } } }), AT)!.post.media[0]!;
    expect(m).toMatchObject({ status: 'unsupported', error_code: 'no_mp4_variant', source_url: null });
  });
  it('marks media from other hosts and unknown types as unsupported', () => {
    const evil = { id_str: '41', type: 'photo', media_url_https: 'https://evil.example/media/A.jpg' };
    const weird = { id_str: '42', type: 'hologram' };
    const n = rawTweet({ legacy: { extended_entities: { media: [evil, weird] } } });
    const [a, b] = normalizeTweet(n, AT)!.post.media;
    expect(a).toMatchObject({ status: 'unsupported', error_code: 'host_not_allowed' });
    expect(b).toMatchObject({ type: 'unknown', status: 'unsupported', error_code: 'unknown_media_type' });
  });
  it('handles a mixed photo + video post', () => {
    const v = videoEntity('51', [{ content_type: 'video/mp4', bitrate: 1, url: 'https://video.twimg.com/a/v.mp4' }]);
    const n = rawTweet({ legacy: { extended_entities: { media: [photoEntity('50', 'M.jpg'), v] } } });
    expect(normalizeTweet(n, AT)!.post.media.map((m) => m.type)).toEqual(['photo', 'video']);
  });
});
```

- [ ] **Step 5: 失敗を確認し、実装する**

Run: `npx vitest run extension/tests/unit/normalizer.test.ts`
Expected: FAIL（モジュールがない）

`extension/src/adapters/x/normalizer.ts`：
```ts
/* eslint-disable @typescript-eslint/no-explicit-any */
import { MIME_BY_EXT, validateMediaUrl } from '../../archive/paths';
import { PLATFORM, SCHEMA_VERSION, type MediaType, type Post, type PostMedia, type SeenPost } from '../../archive/types';
import type { RawNode } from './extractor';

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
};

/** "Tue Dec 29 09:00:00 +0000 2026" -> "2026-12-29T09:00:00Z" (own parser: Date.parse of this format is engine-dependent). */
export function parseXDate(s: unknown): string | null {
  if (typeof s !== 'string') return null;
  const m = /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) ([+-])(\d{2})(\d{2}) (\d{4})$/.exec(s);
  if (!m) return null;
  const mon = MONTHS[m[1]!];
  if (mon === undefined) return null;
  const offsetMin = (m[6] === '-' ? -1 : 1) * (Number(m[7]) * 60 + Number(m[8]));
  const ms = Date.UTC(Number(m[9]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5])) - offsetMin * 60_000;
  return new Date(ms).toISOString().replace('.000Z', 'Z');
}

const nonEmpty = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

function origImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const m = /^(.*)\.([A-Za-z0-9]+)$/.exec(u.pathname);
  if (!m) return null;
  return `${u.origin}${m[1]}?format=${m[2]!.toLowerCase()}&name=orig`;
}

function normalizeMedia(m: RawNode, position: number): PostMedia {
  const media_id = nonEmpty(m.id_str) ?? `pos-${position}`;
  const type: MediaType = m.type === 'photo' || m.type === 'video' || m.type === 'animated_gif' ? m.type : 'unknown';
  const base = { media_id, position, type, local_path: null, mime_type: null, error_code: null };
  const unsupported = (code: string, source_url: string | null = null): PostMedia => ({
    ...base, source_url, status: 'unsupported', error_code: code,
  });
  if (type === 'unknown') return unsupported('unknown_media_type');

  let candidate: string | null;
  if (type === 'photo') {
    candidate = origImageUrl(m.media_url_https);
  } else {
    const variants: RawNode[] = Array.isArray(m.video_info?.variants) ? m.video_info.variants : [];
    const mp4 = variants
      .filter((v) => v?.content_type === 'video/mp4' && typeof v.url === 'string')
      .sort((a, b) => (b.bitrate ?? -1) - (a.bitrate ?? -1))[0];
    if (!mp4) return unsupported('no_mp4_variant');
    candidate = mp4.url as string;
  }
  const v = validateMediaUrl(candidate);
  if (!v.ok) return unsupported(v.reason, candidate);
  return { ...base, source_url: v.url, mime_type: MIME_BY_EXT[v.ext], status: 'queued' };
}

/** Maps one raw tweet node to the shared Post model. Unknown values stay null; nothing is invented. */
export function normalizeTweet(node: RawNode, capturedAt: string): SeenPost | null {
  const id = node.rest_id;
  if (typeof id !== 'string' || !/^\d{5,25}$/.test(id)) return null;
  const l: RawNode = node.legacy ?? {};

  const user: RawNode | undefined = node.core?.user_results?.result;
  const username = nonEmpty(user?.legacy?.screen_name) ?? nonEmpty(user?.core?.screen_name);
  const display = nonEmpty(user?.legacy?.name) ?? nonEmpty(user?.core?.name);

  const note = node.note_tweet?.note_tweet_results?.result;
  const text = typeof note?.text === 'string' ? note.text : typeof l.full_text === 'string' ? l.full_text : null;

  const q: RawNode | undefined = node.quoted_status_result?.result;
  const qNode: RawNode | undefined = q?.tweet ?? q;
  const quotedId = nonEmpty(qNode?.rest_id) ?? nonEmpty(l.quoted_status_id_str);
  const qUser: RawNode | undefined = qNode?.core?.user_results?.result;
  const qName = nonEmpty(qUser?.legacy?.screen_name) ?? nonEmpty(qUser?.core?.screen_name);

  const urls = [
    ...(Array.isArray(l.entities?.urls) ? l.entities.urls : []),
    ...(Array.isArray(note?.entity_set?.urls) ? note.entity_set.urls : []),
  ]
    .map((u: RawNode) => nonEmpty(u?.expanded_url))
    .filter((u: string | null): u is string => u !== null);

  const rawMedia: RawNode[] = l.extended_entities?.media ?? l.entities?.media ?? [];

  const post: Post = {
    schema_version: SCHEMA_VERSION,
    platform: PLATFORM,
    post_id: id,
    post_url: username ? `https://x.com/${username}/status/${id}` : null,
    author: { id: nonEmpty(user?.rest_id), username, display_name: display },
    text,
    created_at: parseXDate(l.created_at),
    captured_at: capturedAt,
    capture_source: 'like_event',
    account_id: null,
    like_observed_at: null,
    hashtags: (Array.isArray(l.entities?.hashtags) ? l.entities.hashtags : [])
      .map((h: RawNode) => nonEmpty(h?.text))
      .filter((h: string | null): h is string => h !== null),
    links: [...new Set(urls)],
    quoted_post_id: quotedId,
    quoted_post_url: quotedId && qName ? `https://x.com/${qName}/status/${quotedId}` : null,
    tags: [],
    media: rawMedia.map((m, i) => normalizeMedia(m, i + 1)),
  };
  return { post, favorited: typeof l.favorited === 'boolean' ? l.favorited : null };
}
```

- [ ] **Step 6: 通過を確認する**

Run: `npx vitest run extension/tests/unit/extractor.test.ts extension/tests/unit/normalizer.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 7: コミット**

```bash
git add extension/src/adapters extension/tests
git commit -m "Add tweet extractor and post normalizer"
```

## Task 3: 検出の純粋ロジック（`ops`、`like-eval`、`request-body`、`request-registry`）

**Files:**
- Create: `extension/src/adapters/x/ops.ts`、`like-eval.ts`、`request-body.ts`、`request-registry.ts`（すべて `extension/src/adapters/x/`）
- Test: `extension/tests/unit/detector-logic.test.ts`

**Interfaces:**
- Produces（`ops.ts`）：`OPS`（`{ like: 'FavoriteTweet', unlike: 'UnfavoriteTweet' }`）、`ApiInfo`（`{ kind: 'graphql' | 'rest'; op: string; queryId: string | null }`）、`Role`（`'like' | 'unlike' | null`）、`classifyApiUrl(raw: string): ApiInfo | null`、`roleOf(info: ApiInfo, method: string): Role`、`looksLikeUnknownLikeOp(info: ApiInfo, method: string): boolean`。
- Produces（`like-eval.ts`）：`MutationEval`（`{ ok: boolean; reasons: string[]; statusUnknown: boolean }`）、`evaluateMutationBody(role: 'like' | 'unlike', json: unknown, status: number | null): MutationEval`。
- Produces（`request-body.ts`）：`RequestBodyLike`、`parseTweetId(rb): { tweetId: string | null; wasNumber: boolean }`。
- Produces（`request-registry.ts`）：`class RequestRegistry`（`begin(id): number` ＝試行番号、`setStatus(id, status)`、`status(id): number | null`、`claimEmit(id): boolean`）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/detector-logic.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { classifyApiUrl, roleOf, looksLikeUnknownLikeOp } from '../../src/adapters/x/ops';
import { evaluateMutationBody } from '../../src/adapters/x/like-eval';
import { parseTweetId } from '../../src/adapters/x/request-body';
import { RequestRegistry } from '../../src/adapters/x/request-registry';

describe('classifyApiUrl', () => {
  it('reads the operation name from graphql URLs and ignores the queryId', () => {
    expect(classifyApiUrl('https://x.com/i/api/graphql/QID123/FavoriteTweet')).toEqual({
      kind: 'graphql', op: 'FavoriteTweet', queryId: 'QID123',
    });
  });
  it('classifies other /i/api paths as rest', () => {
    expect(classifyApiUrl('https://x.com/i/api/1.1/jot/client_event.json?x=1')).toEqual({
      kind: 'rest', op: 'jot/client_event.json', queryId: null,
    });
  });
  it('rejects other hosts and non-api paths', () => {
    expect(classifyApiUrl('https://evil.example/i/api/graphql/Q/FavoriteTweet')).toBeNull();
    expect(classifyApiUrl('https://x.com/home')).toBeNull();
    expect(classifyApiUrl('nope')).toBeNull();
  });
});

describe('roleOf / looksLikeUnknownLikeOp', () => {
  const g = (op: string) => ({ kind: 'graphql' as const, op, queryId: 'q' });
  it('maps the known operations, POST only', () => {
    expect(roleOf(g('FavoriteTweet'), 'POST')).toBe('like');
    expect(roleOf(g('UnfavoriteTweet'), 'POST')).toBe('unlike');
    expect(roleOf(g('FavoriteTweet'), 'GET')).toBeNull();
    expect(roleOf(g('CreateTweet'), 'POST')).toBeNull();
  });
  it('flags like-ish POST operations that are not in the table (API rename detection)', () => {
    expect(looksLikeUnknownLikeOp(g('CreateLikeV2'), 'POST')).toBe(true);
    expect(looksLikeUnknownLikeOp(g('FavoriteTweet'), 'POST')).toBe(false);
    expect(looksLikeUnknownLikeOp(g('HomeTimeline'), 'POST')).toBe(false);
    expect(looksLikeUnknownLikeOp(g('Likes'), 'GET')).toBe(false);
  });
});

describe('evaluateMutationBody', () => {
  const done = { data: { favorite_tweet: 'Done' } };
  it('succeeds on Done without errors', () => {
    expect(evaluateMutationBody('like', done, 200)).toEqual({ ok: true, reasons: [], statusUnknown: false });
  });
  it('treats an unknown status as neutral, not as a failure', () => {
    expect(evaluateMutationBody('like', done, null)).toEqual({ ok: true, reasons: [], statusUnknown: true });
  });
  it('fails on a known non-2xx status, graphql errors, or a missing marker', () => {
    expect(evaluateMutationBody('like', done, 500).reasons).toEqual(['http_not_2xx']);
    expect(evaluateMutationBody('like', { errors: [{}], data: {} }, 200).reasons).toEqual(['graphql_errors', 'no_done_marker']);
    expect(evaluateMutationBody('like', {}, 200).ok).toBe(false);
    expect(evaluateMutationBody('like', null, 200).ok).toBe(false);
  });
  it('uses the unfavorite marker for unlike', () => {
    expect(evaluateMutationBody('unlike', { data: { unfavorite_tweet: 'Done' } }, 200).ok).toBe(true);
    expect(evaluateMutationBody('unlike', done, 200).ok).toBe(false);
  });
});

describe('parseTweetId', () => {
  const raw = (o: unknown) => ({ raw: [{ bytes: new TextEncoder().encode(JSON.stringify(o)).buffer as ArrayBuffer }] });
  it('reads tweet_id as a string', () => {
    expect(parseTweetId(raw({ variables: { tweet_id: '2000000000000000001' } }))).toEqual({
      tweetId: '2000000000000000001', wasNumber: false,
    });
  });
  it('does not trust a numeric id (precision already lost)', () => {
    const rb = { raw: [{ bytes: new TextEncoder().encode('{"variables":{"tweet_id":2000000000000000001}}').buffer as ArrayBuffer }] };
    expect(parseTweetId(rb)).toEqual({ tweetId: null, wasNumber: true });
  });
  it('returns null for missing, empty or non-JSON bodies', () => {
    expect(parseTweetId(null)).toEqual({ tweetId: null, wasNumber: false });
    expect(parseTweetId({ raw: [] })).toEqual({ tweetId: null, wasNumber: false });
    expect(parseTweetId({ raw: [{ bytes: new TextEncoder().encode('zzz').buffer as ArrayBuffer }] }).tweetId).toBeNull();
  });
});

describe('RequestRegistry', () => {
  it('counts attempts per requestId (Service Worker re-dispatch)', () => {
    const r = new RequestRegistry();
    expect(r.begin('1')).toBe(1);
    expect(r.begin('1')).toBe(2);
    expect(r.begin('2')).toBe(1);
  });
  it('remembers the last status and emits at most once per requestId', () => {
    const r = new RequestRegistry();
    r.begin('1');
    expect(r.status('1')).toBeNull();
    r.setStatus('1', 200);
    expect(r.status('1')).toBe(200);
    expect(r.claimEmit('1')).toBe(true);
    expect(r.claimEmit('1')).toBe(false);
  });
  it('evicts the oldest entries beyond its cap', () => {
    const r = new RequestRegistry(3);
    for (const id of ['a', 'b', 'c', 'd']) r.begin(id);
    expect(r.begin('a')).toBe(1); // 'a' was evicted, so it starts over
    expect(r.begin('d')).toBe(2);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/detector-logic.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/adapters/x/ops.ts`：
```ts
export const OPS = { like: 'FavoriteTweet', unlike: 'UnfavoriteTweet' } as const;

export interface ApiInfo {
  kind: 'graphql' | 'rest';
  op: string;
  queryId: string | null;
}
export type Role = 'like' | 'unlike' | null;

const HOSTS = new Set(['x.com', 'twitter.com']);

export function classifyApiUrl(raw: string): ApiInfo | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (!HOSTS.has(u.hostname)) return null;
  const segs = u.pathname.split('/').filter(Boolean);
  if (segs[0] !== 'i' || segs[1] !== 'api') return null;
  const gi = segs.indexOf('graphql');
  if (gi >= 0 && segs.length >= gi + 3) {
    return { kind: 'graphql', queryId: segs[gi + 1]!, op: segs[gi + 2]! };
  }
  return { kind: 'rest', queryId: null, op: segs.slice(-2).join('/') };
}

export function roleOf(info: ApiInfo, method: string): Role {
  if (method !== 'POST' || info.kind !== 'graphql') return null;
  if (info.op === OPS.like) return 'like';
  if (info.op === OPS.unlike) return 'unlike';
  return null;
}

/** Diagnostics only: a like-ish POST operation we do not know. Signals that X renamed something. */
export function looksLikeUnknownLikeOp(info: ApiInfo, method: string): boolean {
  return method === 'POST' && info.kind === 'graphql' && /favorit|like/i.test(info.op) && roleOf(info, method) === null;
}
```

`extension/src/adapters/x/like-eval.ts`：
```ts
export interface MutationEval {
  ok: boolean;
  reasons: string[];
  statusUnknown: boolean;
}

/** The body is the primary signal. A known non-2xx status is a failure; an unknown status is not. */
export function evaluateMutationBody(role: 'like' | 'unlike', json: unknown, status: number | null): MutationEval {
  const reasons: string[] = [];
  if (status !== null && !(status >= 200 && status < 300)) reasons.push('http_not_2xx');
  const j = (json && typeof json === 'object' ? json : {}) as { errors?: unknown; data?: Record<string, unknown> };
  if (Array.isArray(j.errors) && j.errors.length > 0) reasons.push('graphql_errors');
  const key = role === 'like' ? 'favorite_tweet' : 'unfavorite_tweet';
  if (j.data?.[key] !== 'Done') reasons.push('no_done_marker');
  return { ok: reasons.length === 0, reasons, statusUnknown: status === null };
}
```

`extension/src/adapters/x/request-body.ts`：
```ts
export interface RequestBodyLike {
  raw?: { bytes?: ArrayBuffer }[];
  formData?: Record<string, string[]>;
}

const ID_RE = /^\d{5,25}$/;
const MAX_BODY = 1024 * 1024;

/** variables.tweet_id as a string. A JSON number has already lost precision, so it is never used. */
export function parseTweetId(rb: RequestBodyLike | null | undefined): { tweetId: string | null; wasNumber: boolean } {
  const none = { tweetId: null, wasNumber: false };
  if (!rb || !Array.isArray(rb.raw)) return none;
  const parts = rb.raw.filter((p) => p && p.bytes).map((p) => new Uint8Array(p.bytes!));
  const total = parts.reduce((a, p) => a + p.length, 0);
  if (!total || total > MAX_BODY) return none;
  const all = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  let j: unknown;
  try {
    j = JSON.parse(new TextDecoder('utf-8').decode(all));
  } catch {
    return none;
  }
  const vars = (j as { variables?: Record<string, unknown> } | null)?.variables;
  const cand = vars?.tweet_id ?? vars?.tweetId;
  if (typeof cand === 'string' && ID_RE.test(cand)) return { tweetId: cand, wasNumber: false };
  if (typeof cand === 'number') return { tweetId: null, wasNumber: true };
  return none;
}
```

`extension/src/adapters/x/request-registry.ts`：
```ts
interface Entry {
  attempt: number;
  status: number | null;
  emitted: boolean;
}

/** Tracks per-requestId state across Service Worker re-dispatches. Bounded; oldest entries are dropped. */
export class RequestRegistry {
  private entries = new Map<string, Entry>();

  constructor(private max = 2000) {}

  begin(id: string): number {
    const e = this.entries.get(id) ?? { attempt: 0, status: null, emitted: false };
    e.attempt += 1;
    this.entries.delete(id);
    this.entries.set(id, e);
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
    return e.attempt;
  }

  setStatus(id: string, status: number): void {
    const e = this.entries.get(id);
    if (e) e.status = status;
  }

  status(id: string): number | null {
    return this.entries.get(id)?.status ?? null;
  }

  /** True only the first time for a requestId; guards against a double LikeObserved. */
  claimEmit(id: string): boolean {
    const e = this.entries.get(id);
    if (!e || e.emitted) return false;
    e.emitted = true;
    return true;
  }
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/detector-logic.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/adapters/x extension/tests/unit/detector-logic.test.ts
git commit -m "Add detector logic for ops, mutation evaluation and request tracking"
```

## Task 4: レスポンスの書き戻しフィルターと検出の配線（`response-tap.ts`、`detector.ts`）

**Files:**
- Create: `extension/src/diagnostics/types.ts`
- Create: `extension/src/adapters/x/response-tap.ts`、`extension/src/adapters/x/detector.ts`
- Create: `extension/tests/helpers/fake-filter.ts`
- Test: `extension/tests/unit/response-tap.test.ts`、`extension/tests/unit/detector.test.ts`

**Interfaces:**
- Consumes：Task 2 の `extractTweetNodes`、`mayContainTweets`、`RawNode`。Task 3 の `classifyApiUrl`、`roleOf`、`looksLikeUnknownLikeOp`、`evaluateMutationBody`、`parseTweetId`、`RequestBodyLike`、`RequestRegistry`。
- Produces（`diagnostics/types.ts`）：`DiagnosticKind`（`'sw_retry' | 'parse_fail' | 'oversize' | 'unknown_like_op' | 'filter_error' | 'filter_create_failed' | 'like_without_id' | 'listener_error'`）、`DiagnosticEvent`（`{ kind: DiagnosticKind; op?: string; detail?: string }`）。
- Produces（`response-tap.ts`）：`StreamFilter`、`TapOptions`、`attachResponseTap(filter: StreamFilter, opts: TapOptions): void`。
- Produces（`detector.ts`）：`MAX_BODY_BYTES`（8 MiB）、`BeforeRequestDetails`、`PostsSeenEvent`（`{ tabId; cookieStoreId: string | null; nodes: RawNode[]; seenAt: string }`）、`LikeObservedEvent`（`{ postId; tabId; cookieStoreId: string | null; requestId; observedAt: string }`）、`DetectorDeps`（`createFilter(requestId): StreamFilter`、`now(): Date`、`onPostsSeen(e)`、`onLikeObserved(e)`、`onDiagnostic(d)`）、`handleBeforeRequest(d, deps, registry): void`、`startDetector(deps, webRequest: any, registry?): void`。
- Produces（テスト用）：`FakeFilter`（`StreamFilter` を実装。`feed(text)`、`stop()`、`fail(msg)`、`writes`、`closed`、`disconnected`、`throwOnWrite`）。

- [ ] **Step 1: 診断イベントの型とテスト用のフェイクフィルターを作る**

`extension/src/diagnostics/types.ts`：
```ts
export type DiagnosticKind =
  | 'sw_retry'
  | 'parse_fail'
  | 'oversize'
  | 'unknown_like_op'
  | 'filter_error'
  | 'filter_create_failed'
  | 'like_without_id'
  | 'listener_error';

export interface DiagnosticEvent {
  kind: DiagnosticKind;
  op?: string;
  detail?: string;
}
```

`extension/tests/helpers/fake-filter.ts`：
```ts
import type { StreamFilter } from '../../src/adapters/x/response-tap';

export class FakeFilter implements StreamFilter {
  ondata: StreamFilter['ondata'] = null;
  onstop: StreamFilter['onstop'] = null;
  onerror: StreamFilter['onerror'] = null;
  error = '';
  writes: string[] = [];
  closed = false;
  disconnected = false;
  throwOnWrite = false;

  write(d: ArrayBuffer): void {
    if (this.throwOnWrite) throw new Error('boom');
    this.writes.push(new TextDecoder().decode(d));
  }
  close(): void { this.closed = true; }
  disconnect(): void { this.disconnected = true; }
  feed(text: string): void { this.ondata!({ data: new TextEncoder().encode(text).buffer as ArrayBuffer }); }
  stop(): void { this.onstop!(); }
  fail(msg: string): void { this.error = msg; this.onerror!(); }
}
```

- [ ] **Step 2: タップの失敗するテストを書く**

`extension/tests/unit/response-tap.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { attachResponseTap } from '../../src/adapters/x/response-tap';
import { FakeFilter } from '../helpers/fake-filter';

function setup(maxBytes = 1000) {
  const f = new FakeFilter();
  const result = { complete: [] as { text: string | null; bytes: number; overflow: boolean }[], errors: [] as string[] };
  attachResponseTap(f, {
    maxBytes,
    onComplete: (text, meta) => result.complete.push({ text, ...meta }),
    onFilterError: (stage, msg) => result.errors.push(`${stage}:${msg}`),
  });
  return { f, result };
}

describe('attachResponseTap', () => {
  it('writes every chunk through to the page unchanged, then reports the joined text', () => {
    const { f, result } = setup();
    f.feed('{"a":');
    f.feed('1}');
    f.stop();
    expect(f.writes).toEqual(['{"a":', '1}']);
    expect(f.closed).toBe(true);
    expect(result.complete).toEqual([{ text: '{"a":1}', bytes: 7, overflow: false }]);
  });
  it('decodes multi-byte characters split across chunks', () => {
    const { f, result } = setup();
    const bytes = new TextEncoder().encode('あ');
    f.ondata!({ data: bytes.slice(0, 1).buffer as ArrayBuffer });
    f.ondata!({ data: bytes.slice(1).buffer as ArrayBuffer });
    f.stop();
    expect(result.complete[0]!.text).toBe('あ');
  });
  it('still passes data through when the body is too large, and reports overflow without text', () => {
    const { f, result } = setup(5);
    f.feed('123');
    f.feed('45678');
    f.stop();
    expect(f.writes.join('')).toBe('12345678');
    expect(result.complete).toEqual([{ text: null, bytes: 8, overflow: true }]);
  });
  it('treats a Service Worker fallback error as an expected, reported event and never completes', () => {
    const { f, result } = setup();
    f.fail('ServiceWorker fallback redirection');
    f.stop();
    expect(f.disconnected).toBe(true);
    expect(result.errors).toEqual(['onerror:ServiceWorker fallback redirection']);
    expect(result.complete).toEqual([]);
  });
  it('disconnects and reports when writing to the page fails, without analysing', () => {
    const { f, result } = setup();
    f.throwOnWrite = true;
    f.feed('x');
    f.stop();
    expect(f.disconnected).toBe(true);
    expect(result.errors).toEqual(['write:boom']);
    expect(result.complete).toEqual([]);
  });
});
```

- [ ] **Step 3: 失敗を確認し、実装する**

Run: `npx vitest run extension/tests/unit/response-tap.test.ts`
Expected: FAIL（`response-tap` モジュールがない）

`extension/src/adapters/x/response-tap.ts`：
```ts
/** The parts of Firefox's webRequest.StreamFilter that we use. */
export interface StreamFilter {
  ondata: ((e: { data: ArrayBuffer }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
  write(data: ArrayBuffer): void;
  close(): void;
  disconnect(): void;
  error: string;
}

export interface TapOptions {
  maxBytes: number;
  onComplete(text: string | null, meta: { bytes: number; overflow: boolean }): void;
  onFilterError(stage: 'write' | 'onerror', message: string): void;
}

const messageOf = (e: unknown): string => (e instanceof Error ? e.message : String(e)).slice(0, 120);

/**
 * Passes every chunk to the page first, then keeps a copy for analysis.
 * Never alters the response. A failing filter (e.g. Service Worker fallback) is reported, not thrown.
 */
export function attachResponseTap(filter: StreamFilter, opts: TapOptions): void {
  const decoder = new TextDecoder('utf-8');
  let text = '';
  let bytes = 0;
  let overflow = false;
  let broken = false;

  filter.ondata = (ev) => {
    if (broken) return;
    try {
      filter.write(ev.data);
    } catch (e) {
      broken = true;
      try { filter.disconnect(); } catch { /* already gone */ }
      opts.onFilterError('write', messageOf(e));
      return;
    }
    bytes += ev.data.byteLength;
    if (overflow) return;
    if (bytes > opts.maxBytes) {
      overflow = true;
      text = '';
      return;
    }
    try {
      text += decoder.decode(ev.data, { stream: true });
    } catch {
      overflow = true;
      text = '';
    }
  };

  filter.onstop = () => {
    if (broken) return;
    try { filter.close(); } catch { /* already closed */ }
    if (overflow) {
      opts.onComplete(null, { bytes, overflow: true });
      return;
    }
    try { text += decoder.decode(); } catch { /* ignore trailing partial sequence */ }
    opts.onComplete(text, { bytes, overflow: false });
  };

  filter.onerror = () => {
    broken = true;
    try { filter.disconnect(); } catch { /* already gone */ }
    opts.onFilterError('onerror', filter.error);
  };
}
```

Run: `npx vitest run extension/tests/unit/response-tap.test.ts`
Expected: PASS

- [ ] **Step 4: 検出の配線の失敗するテストを書く**

`extension/tests/unit/detector.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { handleBeforeRequest, type BeforeRequestDetails, type DetectorDeps } from '../../src/adapters/x/detector';
import { RequestRegistry } from '../../src/adapters/x/request-registry';
import type { DiagnosticEvent } from '../../src/diagnostics/types';
import { FakeFilter } from '../helpers/fake-filter';
import { rawTweet } from '../helpers/builders';

const LIKE_URL = 'https://x.com/i/api/graphql/Q1/FavoriteTweet';
const body = (id: string) => ({
  raw: [{ bytes: new TextEncoder().encode(JSON.stringify({ variables: { tweet_id: id }, queryId: 'Q1' })).buffer as ArrayBuffer }],
});
const req = (over: Partial<BeforeRequestDetails> = {}): BeforeRequestDetails => ({
  requestId: 'r1', tabId: 5, method: 'POST', url: LIKE_URL, cookieStoreId: 'firefox-default',
  requestBody: body('2000000000000000001'), ...over,
});

function setup() {
  const filters: FakeFilter[] = [];
  const out = { posts: [] as unknown[], likes: [] as unknown[], diags: [] as DiagnosticEvent[] };
  const deps: DetectorDeps = {
    createFilter: () => { const f = new FakeFilter(); filters.push(f); return f; },
    now: () => new Date('2026-12-29T09:01:00Z'),
    onPostsSeen: (e) => { out.posts.push(e); },
    onLikeObserved: (e) => { out.likes.push(e); },
    onDiagnostic: (d) => { out.diags.push(d); },
  };
  return { deps, filters, out, registry: new RequestRegistry() };
}
const respond = (f: FakeFilter, text: string) => { f.feed(text); f.stop(); };
const DONE = '{"data":{"favorite_tweet":"Done"}}';

describe('handleBeforeRequest: likes', () => {
  it('emits LikeObserved once for a successful like', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    registry.setStatus('r1', 200);
    respond(filters[0]!, DONE);
    expect(out.likes).toEqual([{
      postId: '2000000000000000001', tabId: 5, cookieStoreId: 'firefox-default',
      requestId: 'r1', observedAt: '2026-12-29T09:01:00.000Z',
    }]);
  });
  it('tolerates the Service Worker fallback: first filter fails, the second succeeds, one event', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    filters[0]!.fail('ServiceWorker fallback redirection');
    handleBeforeRequest(req(), deps, registry);
    respond(filters[1]!, DONE);
    expect(out.likes).toHaveLength(1);
    expect(out.diags).toEqual([{ kind: 'sw_retry', op: 'FavoriteTweet', detail: 'ServiceWorker fallback redirection' }]);
  });
  it('emits only once even if both attempts complete', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    respond(filters[1]!, DONE);
    expect(out.likes).toHaveLength(1);
  });
  it('treats an unknown status as success when the body says Done', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    expect(out.likes).toHaveLength(1);
  });
  it.each([
    ['graphql errors', '{"errors":[{"message":"x"}],"data":{}}', 200],
    ['missing marker', '{"data":{}}', 200],
    ['non-2xx', DONE, 500],
  ])('does not emit for %s', (_n, text, status) => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req(), deps, registry);
    registry.setStatus('r1', status as number);
    respond(filters[0]!, text as string);
    expect(out.likes).toEqual([]);
  });
  it('ignores unlike (never deletes, never saves)', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req({ url: 'https://x.com/i/api/graphql/Q2/UnfavoriteTweet' }), deps, registry);
    respond(filters[0]!, '{"data":{"unfavorite_tweet":"Done"}}');
    expect(out.likes).toEqual([]);
  });
  it('reports a successful like whose request carried no usable post id', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(req({ requestBody: null }), deps, registry);
    respond(filters[0]!, DONE);
    expect(out.likes).toEqual([]);
    expect(out.diags).toContainEqual({ kind: 'like_without_id', op: 'FavoriteTweet' });
  });
  it('flags a like-ish operation it does not know', () => {
    const { deps, out, registry } = setup();
    handleBeforeRequest(req({ url: 'https://x.com/i/api/graphql/Q3/CreateLikeV2' }), deps, registry);
    expect(out.diags).toContainEqual({ kind: 'unknown_like_op', op: 'CreateLikeV2' });
  });
});

describe('handleBeforeRequest: timelines', () => {
  const GET = (over: Partial<BeforeRequestDetails> = {}) =>
    req({ method: 'GET', url: 'https://x.com/i/api/graphql/Q9/HomeTimeline', requestBody: null, ...over });
  it('emits PostsSeen with the extracted nodes', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET(), deps, registry);
    respond(filters[0]!, JSON.stringify({ data: { items: [rawTweet()] } }));
    expect(out.posts).toHaveLength(1);
    const ev = out.posts[0] as { tabId: number; nodes: { rest_id: string }[]; seenAt: string };
    expect(ev.tabId).toBe(5);
    expect(ev.nodes.map((n) => n.rest_id)).toEqual(['2000000000000000001']);
    expect(ev.seenAt).toBe('2026-12-29T09:01:00.000Z');
  });
  it('skips parsing responses that cannot contain tweets', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET({ url: 'https://x.com/i/api/graphql/Q9/ViewerBadgeCounts' }), deps, registry);
    respond(filters[0]!, '{"data":{"viewer":{}}}');
    expect(out.posts).toEqual([]);
    expect(out.diags).toEqual([]);
  });
  it('records a parse failure without throwing', () => {
    const { deps, filters, out, registry } = setup();
    handleBeforeRequest(GET(), deps, registry);
    expect(() => respond(filters[0]!, '{"full_text": ')).not.toThrow();
    expect(out.diags).toContainEqual({ kind: 'parse_fail', op: 'HomeTimeline' });
  });
});

describe('handleBeforeRequest: guards', () => {
  it('ignores requests without a tab and requests to other hosts', () => {
    const { deps, filters, registry } = setup();
    handleBeforeRequest(req({ tabId: -1 }), deps, registry);
    handleBeforeRequest(req({ url: 'https://evil.example/i/api/graphql/Q/FavoriteTweet' }), deps, registry);
    expect(filters).toHaveLength(0);
  });
  it('does not attach a filter to non-graphql API calls', () => {
    const { deps, filters, registry } = setup();
    handleBeforeRequest(req({ method: 'GET', url: 'https://x.com/i/api/1.1/jot/client_event.json', requestBody: null }), deps, registry);
    expect(filters).toHaveLength(0);
  });
  it('reports a filter that cannot be created and never throws', () => {
    const { deps, out, registry } = setup();
    deps.createFilter = () => { throw new Error('no filter'); };
    expect(() => handleBeforeRequest(req(), deps, registry)).not.toThrow();
    expect(out.diags).toContainEqual({ kind: 'filter_create_failed', op: 'FavoriteTweet' });
  });
  it('reports a throwing consumer as listener_error and keeps going', async () => {
    const { deps, filters, out, registry } = setup();
    deps.onLikeObserved = () => Promise.reject(new Error('db down'));
    handleBeforeRequest(req(), deps, registry);
    respond(filters[0]!, DONE);
    await Promise.resolve();
    await Promise.resolve();
    expect(out.diags).toContainEqual({ kind: 'listener_error' });
  });
});
```

- [ ] **Step 5: 失敗を確認し、実装する**

Run: `npx vitest run extension/tests/unit/detector.test.ts`
Expected: FAIL（`detector` モジュールがない）

`extension/src/adapters/x/detector.ts`：
```ts
import type { DiagnosticEvent } from '../../diagnostics/types';
import { extractTweetNodes, mayContainTweets, type RawNode } from './extractor';
import { evaluateMutationBody } from './like-eval';
import { classifyApiUrl, looksLikeUnknownLikeOp, roleOf } from './ops';
import { parseTweetId, type RequestBodyLike } from './request-body';
import { RequestRegistry } from './request-registry';
import { attachResponseTap, type StreamFilter } from './response-tap';

export const MAX_BODY_BYTES = 8 * 1024 * 1024;

export interface BeforeRequestDetails {
  requestId: string;
  tabId: number;
  method: string;
  url: string;
  cookieStoreId?: string;
  requestBody?: RequestBodyLike | null;
}
export interface PostsSeenEvent {
  tabId: number;
  cookieStoreId: string | null;
  nodes: RawNode[];
  seenAt: string;
}
export interface LikeObservedEvent {
  postId: string;
  tabId: number;
  cookieStoreId: string | null;
  requestId: string;
  observedAt: string;
}
export interface DetectorDeps {
  createFilter(requestId: string): StreamFilter;
  now(): Date;
  onPostsSeen(e: PostsSeenEvent): void | Promise<void>;
  onLikeObserved(e: LikeObservedEvent): void | Promise<void>;
  onDiagnostic(d: DiagnosticEvent): void;
}

function emit(deps: DetectorDeps, fn: () => void | Promise<void>): void {
  try {
    const r = fn();
    if (r && typeof (r as Promise<void>).catch === 'function') {
      (r as Promise<void>).catch(() => deps.onDiagnostic({ kind: 'listener_error' }));
    }
  } catch {
    deps.onDiagnostic({ kind: 'listener_error' });
  }
}

function parseJson(text: string): { ok: true; json: unknown } | { ok: false } {
  try {
    return { ok: true, json: JSON.parse(text) };
  } catch {
    return { ok: false };
  }
}

/** Synchronous; must never throw into the browser's request pipeline and never alter the response. */
export function handleBeforeRequest(d: BeforeRequestDetails, deps: DetectorDeps, registry: RequestRegistry): void {
  try {
    if (d.tabId < 0) return;
    const info = classifyApiUrl(d.url);
    if (!info) return;
    registry.begin(d.requestId);
    if (looksLikeUnknownLikeOp(info, d.method)) deps.onDiagnostic({ kind: 'unknown_like_op', op: info.op });
    if (info.kind !== 'graphql') return;

    const role = roleOf(info, d.method);
    const tweetId = role === 'like' ? parseTweetId(d.requestBody).tweetId : null;
    const cookieStoreId = d.cookieStoreId ?? null;

    let filter: StreamFilter;
    try {
      filter = deps.createFilter(d.requestId);
    } catch {
      deps.onDiagnostic({ kind: 'filter_create_failed', op: info.op });
      return;
    }

    attachResponseTap(filter, {
      maxBytes: MAX_BODY_BYTES,
      onFilterError: (stage, message) =>
        deps.onDiagnostic({ kind: stage === 'onerror' ? 'sw_retry' : 'filter_error', op: info.op, detail: message }),
      onComplete: (text) => {
        try {
          if (text === null) {
            deps.onDiagnostic({ kind: 'oversize', op: info.op });
            return;
          }
          if (role === 'unlike') return; // never delete, never save
          if (role === 'like') {
            const parsed = parseJson(text);
            if (!parsed.ok) {
              deps.onDiagnostic({ kind: 'parse_fail', op: info.op });
              return;
            }
            const ev = evaluateMutationBody('like', parsed.json, registry.status(d.requestId));
            if (!ev.ok) return;
            if (!tweetId) {
              deps.onDiagnostic({ kind: 'like_without_id', op: info.op });
              return;
            }
            if (!registry.claimEmit(d.requestId)) return;
            emit(deps, () =>
              deps.onLikeObserved({
                postId: tweetId, tabId: d.tabId, cookieStoreId, requestId: d.requestId,
                observedAt: deps.now().toISOString(),
              }),
            );
            return;
          }
          if (!mayContainTweets(text)) return;
          const parsed = parseJson(text);
          if (!parsed.ok) {
            deps.onDiagnostic({ kind: 'parse_fail', op: info.op });
            return;
          }
          const nodes = extractTweetNodes(parsed.json);
          if (nodes.length === 0) return;
          emit(deps, () =>
            deps.onPostsSeen({ tabId: d.tabId, cookieStoreId, nodes, seenAt: deps.now().toISOString() }),
          );
        } catch {
          deps.onDiagnostic({ kind: 'listener_error', op: info.op });
        }
      },
    });
  } catch {
    deps.onDiagnostic({ kind: 'listener_error' });
  }
}

/**
 * Registers the webRequest listeners. `webRequest` is Firefox's `browser.webRequest`;
 * it is typed loosely here because Firefox-only members (filterResponseData, cookieStoreId) are not in the shared types.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function startDetector(deps: DetectorDeps, webRequest: any, registry = new RequestRegistry()): void {
  const filter = { urls: ['*://x.com/i/api/*', '*://twitter.com/i/api/*'], types: ['xmlhttprequest'] };
  webRequest.onBeforeRequest.addListener(
    (d: BeforeRequestDetails) => {
      handleBeforeRequest(d, deps, registry);
      return {};
    },
    filter,
    ['blocking', 'requestBody'],
  );
  const remember = (d: { requestId: string; statusCode: number }) => registry.setStatus(d.requestId, d.statusCode);
  webRequest.onHeadersReceived.addListener(remember, filter);
  webRequest.onCompleted.addListener(remember, filter);
}
```

- [ ] **Step 6: 通過を確認する**

Run: `npx vitest run extension/tests/unit/response-tap.test.ts extension/tests/unit/detector.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 7: コミット**

```bash
git add extension/src/adapters/x extension/src/diagnostics extension/tests
git commit -m "Add response tap and detector wiring"
```

## Task 5: 投稿キャッシュ（`storage/kv.ts`、`cache/post-cache.ts`）

**Files:**
- Create: `extension/src/storage/kv.ts`、`extension/src/cache/post-cache.ts`
- Create: `extension/tests/helpers/memory-store.ts`
- Test: `extension/tests/unit/post-cache.test.ts`

**Interfaces:**
- Consumes：Task 1 の `SeenPost`。
- Produces（`kv.ts`）：`KeyValueStore`（`get(keys: string | string[] | null): Promise<Record<string, unknown>>`、`set(items: Record<string, unknown>): Promise<void>`、`remove(keys: string | string[]): Promise<void>`）。`browser.storage.session` と `browser.storage.local` が構造的に適合する。
- Produces（`post-cache.ts`）：`PostCacheOptions`（`{ ttlMs?: number; max?: number; now?: () => number }`、既定は 5 分、500、`Date.now`）、`class PostCache`（`constructor(store: KeyValueStore, opts?: PostCacheOptions)`、`putMany(tabId: number, posts: SeenPost[]): Promise<void>`、`get(tabId: number, postId: string): Promise<SeenPost | null>`、`removeTab(tabId: number): Promise<void>`）。
- Produces（テスト用）：`MemoryStore`（`KeyValueStore` を実装し、`structuredClone` で保存）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/helpers/memory-store.ts`：
```ts
import type { KeyValueStore } from '../../src/storage/kv';

/** In-memory KeyValueStore. structuredClone mimics the serialization of browser.storage. */
export class MemoryStore implements KeyValueStore {
  private m = new Map<string, unknown>();

  async get(keys: string | string[] | null): Promise<Record<string, unknown>> {
    const list = keys === null ? [...this.m.keys()] : Array.isArray(keys) ? keys : [keys];
    const out: Record<string, unknown> = {};
    for (const k of list) if (this.m.has(k)) out[k] = structuredClone(this.m.get(k));
    return out;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    for (const [k, v] of Object.entries(items)) this.m.set(k, structuredClone(v));
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const k of Array.isArray(keys) ? keys : [keys]) this.m.delete(k);
  }
  keys(): string[] {
    return [...this.m.keys()];
  }
}
```

`extension/tests/unit/post-cache.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { PostCache } from '../../src/cache/post-cache';
import { MemoryStore } from '../helpers/memory-store';
import { seenPost } from '../helpers/builders';

const id = (n: number) => String(2000000000000000000n + BigInt(n));

function make(opts: { ttlMs?: number; max?: number } = {}) {
  const clock = { t: 1_000_000 };
  const store = new MemoryStore();
  const cache = new PostCache(store, { ...opts, now: () => clock.t });
  return { cache, store, clock };
}

describe('PostCache', () => {
  it('returns a cached post, text included, for the same tab only', async () => {
    const { cache } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    expect((await cache.get(1, id(1)))?.post.text).toBe('sample text');
    expect(await cache.get(2, id(1))).toBeNull();
    expect(await cache.get(1, id(2))).toBeNull();
  });
  it('expires entries after the TTL (5 minutes by default)', async () => {
    const { cache, clock } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 5 * 60_000;
    expect(await cache.get(1, id(1))).not.toBeNull();
    clock.t += 1;
    expect(await cache.get(1, id(1))).toBeNull();
  });
  it('refreshes the time when a post is seen again', async () => {
    const { cache, clock } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 4 * 60_000;
    await cache.putMany(1, [seenPost(id(1))]);
    clock.t += 4 * 60_000;
    expect(await cache.get(1, id(1))).not.toBeNull();
  });
  it('evicts the oldest entries beyond the cap and removes their data', async () => {
    const { cache, store, clock } = make({ max: 3 });
    for (let i = 1; i <= 4; i++) {
      await cache.putMany(1, [seenPost(id(i))]);
      clock.t += 10;
    }
    expect(await cache.get(1, id(1))).toBeNull();
    expect(await cache.get(1, id(4))).not.toBeNull();
    expect(store.keys().filter((k) => k.startsWith('postcache:1:'))).toHaveLength(3);
  });
  it('removes every entry of a closed tab and leaves other tabs alone', async () => {
    const { cache } = make();
    await cache.putMany(1, [seenPost(id(1))]);
    await cache.putMany(2, [seenPost(id(1))]);
    await cache.removeTab(1);
    expect(await cache.get(1, id(1))).toBeNull();
    expect(await cache.get(2, id(1))).not.toBeNull();
  });
  it('keeps every post when several responses arrive at once (serialized writes)', async () => {
    const { cache } = make();
    await Promise.all(Array.from({ length: 20 }, (_, i) => cache.putMany(1, [seenPost(id(i))])));
    for (let i = 0; i < 20; i++) expect(await cache.get(1, id(i))).not.toBeNull();
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/post-cache.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/storage/kv.ts`：
```ts
/** The subset of browser.storage.{session,local} the app uses. Injected so logic is testable without a browser. */
export interface KeyValueStore {
  get(keys: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string | string[]): Promise<void>;
}
```

`extension/src/cache/post-cache.ts`：
```ts
import type { SeenPost } from '../archive/types';
import type { KeyValueStore } from '../storage/kv';

interface IndexEntry {
  key: string;
  tabId: number;
  ts: number;
}
export interface PostCacheOptions {
  ttlMs?: number;
  max?: number;
  now?: () => number;
}

const INDEX_KEY = 'postcache:index';

/**
 * Short-lived, per-tab cache of normalized posts (text included) in a KeyValueStore
 * (browser.storage.session in production). All operations are serialized so that
 * concurrent responses cannot corrupt the index.
 */
export class PostCache {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly ttlMs: number;
  private readonly max: number;
  private readonly now: () => number;

  constructor(private store: KeyValueStore, opts: PostCacheOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 5 * 60_000;
    this.max = opts.max ?? 500;
    this.now = opts.now ?? Date.now;
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private keyOf(tabId: number, postId: string): string {
    return `postcache:${tabId}:${postId}`;
  }

  private async loadIndex(): Promise<IndexEntry[]> {
    const v = (await this.store.get(INDEX_KEY))[INDEX_KEY];
    return Array.isArray(v) ? (v as IndexEntry[]) : [];
  }

  putMany(tabId: number, posts: SeenPost[]): Promise<void> {
    return this.serial(async () => {
      if (posts.length === 0) return;
      const now = this.now();
      let index = await this.loadIndex();
      const items: Record<string, unknown> = {};
      for (const sp of posts) {
        const key = this.keyOf(tabId, sp.post.post_id);
        index = index.filter((e) => e.key !== key);
        index.push({ key, tabId, ts: now });
        items[key] = sp;
      }
      const evicted: string[] = [];
      index = index.filter((e) => {
        if (now - e.ts > this.ttlMs) {
          evicted.push(e.key);
          return false;
        }
        return true;
      });
      while (index.length > this.max) evicted.push(index.shift()!.key);
      for (const k of evicted) delete items[k];
      items[INDEX_KEY] = index;
      await this.store.set(items);
      if (evicted.length > 0) await this.store.remove(evicted);
    });
  }

  get(tabId: number, postId: string): Promise<SeenPost | null> {
    return this.serial(async () => {
      const key = this.keyOf(tabId, postId);
      const entry = (await this.loadIndex()).find((e) => e.key === key);
      if (!entry || this.now() - entry.ts > this.ttlMs) return null;
      return ((await this.store.get(key))[key] as SeenPost | undefined) ?? null;
    });
  }

  removeTab(tabId: number): Promise<void> {
    return this.serial(async () => {
      const index = await this.loadIndex();
      const gone = index.filter((e) => e.tabId === tabId).map((e) => e.key);
      if (gone.length === 0) return;
      await this.store.set({ [INDEX_KEY]: index.filter((e) => e.tabId !== tabId) });
      await this.store.remove(gone);
    });
  }
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/post-cache.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/storage/kv.ts extension/src/cache extension/tests
git commit -m "Add per-tab post cache with TTL and size cap"
```

## Task 6: IndexedDB スキーマと設定（`storage/db.ts`、`migrations.ts`、`settings.ts`）

**Files:**
- Create: `extension/src/storage/db.ts`、`extension/src/storage/migrations.ts`、`extension/src/storage/settings.ts`
- Create: `extension/tests/helpers/setup-idb.ts`、`extension/tests/helpers/test-db.ts`
- Modify: `vitest.config.ts`（`setupFiles` を追加）
- Test: `extension/tests/unit/db.test.ts`、`extension/tests/unit/settings.test.ts`

**Interfaces:**
- Consumes：Task 1 の型と `validateBaseFolder`。Task 5 の `KeyValueStore`。
- Produces（`db.ts`）：レコード型 `PostRecord`、`MediaRecord`、`CaptureRecord`、`JobRecord`、`CounterRecord`、`EventRecord`、`ArchiveSchema`、`ArchiveDb`、`openArchiveDb(name?: string): Promise<ArchiveDb>`、キー関数 `postKey(postId)`、`mediaKey(postId, mediaId)`、`captureKey(cookieStoreId, postId)`、`jobIds`（`post(p)`、`media(p, m)`、`result(p)`）、`newJob(id, kind, postId, mediaId, nextRunAt): JobRecord`、トランザクション `intakeTx(db)`／`IntakeTx`（`posts`、`media`、`captures`、`jobs`）、`workTx(db)`／`WorkTx`（`posts`、`media`、`jobs`）。
- Produces（`settings.ts`）：`Settings`（`{ autoSave; saveImages; saveVideos; saveTextOnly: boolean; baseFolder: string; concurrency: number }`）、`DEFAULT_SETTINGS`、`SETTINGS_KEY`、`normalizeSettings(raw: unknown): Settings`、`loadSettings(store: KeyValueStore): Promise<Settings>`、`saveSettings(store: KeyValueStore, patch: Partial<Settings>): Promise<Settings>`。
- Produces（テスト用）：`testDb(): Promise<ArchiveDb>`（テストごとに一意なDB名）。

- [ ] **Step 1: IndexedDB のテスト環境を用意する**

`extension/tests/helpers/setup-idb.ts`：
```ts
import 'fake-indexeddb/auto';
```

`vitest.config.ts` を次のとおりに変更する：
```ts
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['extension/tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['extension/tests/helpers/setup-idb.ts'],
  },
});
```

`extension/tests/helpers/test-db.ts`：
```ts
import { openArchiveDb, type ArchiveDb } from '../../src/storage/db';

/** A fresh, isolated database per call. */
export function testDb(): Promise<ArchiveDb> {
  return openArchiveDb(`test-${crypto.randomUUID()}`);
}
```

- [ ] **Step 2: 失敗するテストを書く**

`extension/tests/unit/db.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { captureKey, jobIds, mediaKey, newJob, postKey } from '../../src/storage/db';
import { testDb } from '../helpers/test-db';

describe('archive db', () => {
  it('creates the stores and indexes', async () => {
    const db = await testDb();
    expect([...db.objectStoreNames].sort()).toEqual(['captures', 'counters', 'events', 'jobs', 'media', 'posts']);
    expect([...db.transaction('media').store.indexNames]).toEqual(['by-post']);
    expect([...db.transaction('jobs').store.indexNames].sort()).toEqual(['by-post', 'by-state']);
  });
  it('builds deterministic keys and job ids', () => {
    expect(postKey('1')).toBe('x:1');
    expect(mediaKey('1', '2')).toBe('x:1:2');
    expect(captureKey('firefox-default', '1')).toBe('firefox-default:x:1');
    expect(jobIds.post('1')).toBe('post:1');
    expect(jobIds.media('1', '2')).toBe('media:1:2');
    expect(jobIds.result('1')).toBe('result:1');
  });
  it('queries jobs by state and by post', async () => {
    const db = await testDb();
    await db.put('jobs', newJob('post:1', 'post', '1', null, 10));
    await db.put('jobs', { ...newJob('media:1:a', 'media', '1', 'a', 10), state: 'failed' });
    await db.put('jobs', newJob('post:2', 'post', '2', null, 10));
    expect((await db.getAllFromIndex('jobs', 'by-state', 'queued')).map((j) => j.id).sort()).toEqual(['post:1', 'post:2']);
    expect((await db.getAllFromIndex('jobs', 'by-post', '1')).map((j) => j.id).sort()).toEqual(['media:1:a', 'post:1']);
  });
  it('builds a fresh queued job', () => {
    expect(newJob('post:1', 'post', '1', null, 5)).toEqual({
      id: 'post:1', kind: 'post', post_id: '1', media_id: null, state: 'queued', attempts: 0,
      next_run_at: 5, lease_until: null, download_id: null, last_error: null, payload: null,
    });
  });
});
```

`extension/tests/unit/settings.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings } from '../../src/storage/settings';
import { MemoryStore } from '../helpers/memory-store';

describe('settings', () => {
  it('defaults match the spec', () => {
    expect(DEFAULT_SETTINGS).toEqual({
      autoSave: true, saveImages: true, saveVideos: true, saveTextOnly: true, baseFolder: 'XArchive', concurrency: 2,
    });
  });
  it('falls back to defaults for missing or invalid values', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(normalizeSettings({ baseFolder: '../x', concurrency: 'many', autoSave: 'yes' })).toEqual(DEFAULT_SETTINGS);
  });
  it('clamps concurrency to 1..4', () => {
    expect(normalizeSettings({ concurrency: 0 }).concurrency).toBe(1);
    expect(normalizeSettings({ concurrency: 99 }).concurrency).toBe(4);
    expect(normalizeSettings({ concurrency: 3.4 }).concurrency).toBe(3);
  });
  it('persists a patch and reloads it', async () => {
    const store = new MemoryStore();
    const saved = await saveSettings(store, { autoSave: false, baseFolder: 'My/Archive' });
    expect(saved).toMatchObject({ autoSave: false, baseFolder: 'My/Archive', concurrency: 2 });
    expect(await loadSettings(store)).toEqual(saved);
  });
});
```

- [ ] **Step 3: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/db.test.ts extension/tests/unit/settings.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 4: 実装する**

`extension/src/storage/migrations.ts`：
```ts
import type { IDBPDatabase } from 'idb';
import type { ArchiveSchema } from './db';

/** Applies schema changes from `oldVersion` up to the current version. Add a new `if` block per version. */
export function runMigrations(db: IDBPDatabase<ArchiveSchema>, oldVersion: number): void {
  if (oldVersion < 1) {
    db.createObjectStore('posts', { keyPath: 'key' });
    db.createObjectStore('media', { keyPath: 'key' }).createIndex('by-post', 'post_id');
    db.createObjectStore('captures', { keyPath: 'key' });
    const jobs = db.createObjectStore('jobs', { keyPath: 'id' });
    jobs.createIndex('by-state', 'state');
    jobs.createIndex('by-post', 'post_id');
    db.createObjectStore('counters', { keyPath: 'key' });
    db.createObjectStore('events', { keyPath: 'id', autoIncrement: true });
  }
}
```

`extension/src/storage/db.ts`：
```ts
import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import type { JobKind, JobState, MediaStatus, MediaType, Post, PostStatus } from '../archive/types';
import { runMigrations } from './migrations';

export interface PostRecord {
  key: string; // postKey(post_id)
  post_id: string;
  post: Post | null; // null while unresolved
  status: PostStatus;
  result_seq: number;
  last_result: string | null; // JSON of the last written result snapshot
  created_at: string;
  updated_at: string;
}
export interface MediaRecord {
  key: string; // mediaKey(post_id, media_id)
  post_id: string;
  media_id: string;
  position: number;
  type: MediaType;
  source_url: string | null;
  ext: string | null;
  status: MediaStatus;
  attempts: number;
  download_id: number | null;
  local_name: string | null; // actual file name as saved
  error_code: string | null;
  updated_at: string;
}
export interface CaptureRecord {
  key: string; // captureKey(cookie_store_id, post_id)
  cookie_store_id: string;
  post_id: string;
  source: 'like_event';
  first_detected_at: string;
  unresolved: boolean;
}
export interface JobRecord {
  id: string; // jobIds.*
  kind: JobKind;
  post_id: string;
  media_id: string | null;
  state: JobState;
  attempts: number; // failures so far
  next_run_at: number; // epoch ms
  lease_until: number | null; // epoch ms; set while downloading
  download_id: number | null;
  last_error: string | null;
  payload: { seq: number; json: string } | null; // result jobs: the snapshot being written
}
export interface CounterRecord {
  key: string;
  value: number;
}
export interface EventRecord {
  id?: number;
  at: string;
  kind: string;
  op: string | null;
  detail: string | null;
}

export interface ArchiveSchema extends DBSchema {
  posts: { key: string; value: PostRecord };
  media: { key: string; value: MediaRecord; indexes: { 'by-post': string } };
  captures: { key: string; value: CaptureRecord };
  jobs: { key: string; value: JobRecord; indexes: { 'by-state': JobState; 'by-post': string } };
  counters: { key: string; value: CounterRecord };
  events: { key: number; value: EventRecord };
}
export type ArchiveDb = IDBPDatabase<ArchiveSchema>;

export const DB_NAME = 'x-like-archive';
export const DB_VERSION = 1;

export function openArchiveDb(name: string = DB_NAME): Promise<ArchiveDb> {
  return openDB<ArchiveSchema>(name, DB_VERSION, {
    upgrade(db, oldVersion) {
      runMigrations(db, oldVersion);
    },
  });
}

export const postKey = (postId: string): string => `x:${postId}`;
export const mediaKey = (postId: string, mediaId: string): string => `x:${postId}:${mediaId}`;
export const captureKey = (cookieStoreId: string, postId: string): string => `${cookieStoreId}:x:${postId}`;
export const jobIds = {
  post: (postId: string): string => `post:${postId}`,
  media: (postId: string, mediaId: string): string => `media:${postId}:${mediaId}`,
  result: (postId: string): string => `result:${postId}`,
};

export function newJob(id: string, kind: JobKind, postId: string, mediaId: string | null, nextRunAt: number): JobRecord {
  return {
    id, kind, post_id: postId, media_id: mediaId, state: 'queued', attempts: 0,
    next_run_at: nextRunAt, lease_until: null, download_id: null, last_error: null, payload: null,
  };
}

export const intakeTx = (db: ArchiveDb) => db.transaction(['posts', 'media', 'captures', 'jobs'], 'readwrite');
export type IntakeTx = ReturnType<typeof intakeTx>;
export const workTx = (db: ArchiveDb) => db.transaction(['posts', 'media', 'jobs'], 'readwrite');
export type WorkTx = ReturnType<typeof workTx>;
```

`extension/src/storage/settings.ts`：
```ts
import { validateBaseFolder } from '../archive/paths';
import type { KeyValueStore } from './kv';

export interface Settings {
  autoSave: boolean;
  saveImages: boolean;
  saveVideos: boolean;
  saveTextOnly: boolean;
  baseFolder: string;
  concurrency: number;
}

export const DEFAULT_SETTINGS: Settings = {
  autoSave: true,
  saveImages: true,
  saveVideos: true,
  saveTextOnly: true,
  baseFolder: 'XArchive',
  concurrency: 2,
};
export const SETTINGS_KEY = 'settings';

export function normalizeSettings(raw: unknown): Settings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const bool = (k: keyof Settings, d: boolean): boolean => (typeof r[k] === 'boolean' ? (r[k] as boolean) : d);
  const folder = typeof r.baseFolder === 'string' ? validateBaseFolder(r.baseFolder) : null;
  const c = typeof r.concurrency === 'number' && Number.isFinite(r.concurrency) ? r.concurrency : DEFAULT_SETTINGS.concurrency;
  return {
    autoSave: bool('autoSave', DEFAULT_SETTINGS.autoSave),
    saveImages: bool('saveImages', DEFAULT_SETTINGS.saveImages),
    saveVideos: bool('saveVideos', DEFAULT_SETTINGS.saveVideos),
    saveTextOnly: bool('saveTextOnly', DEFAULT_SETTINGS.saveTextOnly),
    baseFolder: folder && folder.ok ? folder.value : DEFAULT_SETTINGS.baseFolder,
    concurrency: Math.min(4, Math.max(1, Math.round(c))),
  };
}

export async function loadSettings(store: KeyValueStore): Promise<Settings> {
  return normalizeSettings((await store.get(SETTINGS_KEY))[SETTINGS_KEY]);
}

export async function saveSettings(store: KeyValueStore, patch: Partial<Settings>): Promise<Settings> {
  const next = normalizeSettings({ ...(await loadSettings(store)), ...patch });
  await store.set({ [SETTINGS_KEY]: next });
  return next;
}
```

- [ ] **Step 5: 通過を確認する**

Run: `npx vitest run extension/tests/unit/db.test.ts extension/tests/unit/settings.test.ts && npm test && npm run typecheck`
Expected: すべてPASS（既存のテストも通る）、型エラーなし。

- [ ] **Step 6: コミット**

```bash
git add vitest.config.ts extension/src/storage extension/tests
git commit -m "Add IndexedDB schema and settings storage"
```

## Task 7: いいね観測の取り込み（`intake/intake.ts`）

**Files:**
- Create: `extension/src/intake/intake.ts`
- Test: `extension/tests/unit/intake.test.ts`

**Interfaces:**
- Consumes：Task 1 の `Post`、`PostMedia`、`SeenPost`、`validateMediaUrl`。Task 5 の `PostCache`。Task 6 の `ArchiveDb`、`IntakeTx`、`intakeTx`、`postKey`、`mediaKey`、`captureKey`、`jobIds`、`newJob`、`Settings`。Task 4 の `LikeObservedEvent` の形。
- Produces：`IntakeDeps`（`{ db: ArchiveDb; cache: PostCache; getSettings(): Promise<Settings>; now(): Date }`）、`IntakeOutcome`（`'disabled' | 'created' | 'unresolved' | 'already_captured' | 'resolved' | 'skipped_by_setting'`）、`handleLikeObserved(deps: IntakeDeps, ev: { postId; tabId; cookieStoreId: string | null; requestId; observedAt }): Promise<IntakeOutcome>`、`handlePostsSeen(deps: IntakeDeps, ev: { tabId: number; cookieStoreId: string | null; seen: SeenPost[] }): Promise<number>`（自動解決した件数を返す）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/intake.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { PostCache } from '../../src/cache/post-cache';
import { handleLikeObserved, handlePostsSeen, type IntakeDeps } from '../../src/intake/intake';
import { captureKey, postKey } from '../../src/storage/db';
import { DEFAULT_SETTINGS, type Settings } from '../../src/storage/settings';
import type { PostMedia } from '../../src/archive/types';
import { seenPost } from '../helpers/builders';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';
const media = (id: string, over: Partial<PostMedia> = {}): PostMedia => ({
  media_id: id, position: 1, type: 'photo', source_url: `https://pbs.twimg.com/media/${id}?format=jpg&name=orig`,
  local_path: null, mime_type: 'image/jpeg', status: 'queued', error_code: null, ...over,
});

async function setup(settings: Partial<Settings> = {}) {
  const db = await testDb();
  const cache = new PostCache(new MemoryStore());
  const deps: IntakeDeps = {
    db, cache, getSettings: async () => ({ ...DEFAULT_SETTINGS, ...settings }), now: () => new Date('2026-12-29T09:01:00Z'),
  };
  const like = (postId = ID, cookieStoreId: string | null = 'firefox-default') =>
    handleLikeObserved(deps, { postId, tabId: 1, cookieStoreId, requestId: 'r', observedAt: '2026-12-29T09:00:30Z' });
  return { db, cache, deps, like };
}
const jobIds = async (db: Awaited<ReturnType<typeof testDb>>) => (await db.getAll('jobs')).map((j) => j.id).sort();

describe('handleLikeObserved', () => {
  it('does nothing when auto-save is off', async () => {
    const { db, cache, like } = await setup({ autoSave: false });
    await cache.putMany(1, [seenPost(ID)]);
    expect(await like()).toBe('disabled');
    expect(await db.getAll('captures')).toEqual([]);
  });

  it('creates the post, media and jobs when the post is cached', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1'), media('m2', { position: 2, status: 'unsupported', error_code: 'no_mp4_variant', source_url: null })] })]);
    expect(await like()).toBe('created');

    const post = await db.get('posts', postKey(ID));
    expect(post).toMatchObject({ status: 'in_progress', result_seq: 0, last_result: null });
    expect(post!.post!.like_observed_at).toBe('2026-12-29T09:00:30Z');
    expect((await db.getAll('media')).map((m) => [m.media_id, m.status]).sort()).toEqual([['m1', 'queued'], ['m2', 'unsupported']]);
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', captureKey('firefox-default', ID))).toMatchObject({
      unresolved: false, first_detected_at: '2026-12-29T09:00:30Z', source: 'like_event',
    });
  });

  it('records an unresolved post (id only, no jobs) on a cache miss', async () => {
    const { db, like } = await setup();
    expect(await like()).toBe('unresolved');
    expect(await db.get('posts', postKey(ID))).toMatchObject({ post: null, status: 'unresolved' });
    expect(await db.getAll('jobs')).toEqual([]);
    expect((await db.get('captures', captureKey('firefox-default', ID)))!.unresolved).toBe(true);
  });

  it('does not duplicate anything on a re-like', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like();
    const before = await db.getAll('jobs');
    expect(await like()).toBe('already_captured');
    expect(await db.getAll('jobs')).toEqual(before);
  });

  it('resolves an unresolved post when it is liked again and now cached', async () => {
    const { db, cache, like } = await setup();
    await like();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    expect(await like()).toBe('resolved');
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    expect(await db.get('captures', captureKey('firefox-default', ID))).toMatchObject({ unresolved: false });
  });

  it('keeps a still-unresolved post unresolved when the cache still misses', async () => {
    const { db, like } = await setup();
    await like();
    expect(await like()).toBe('unresolved');
    expect(await db.getAll('captures')).toHaveLength(1);
  });

  it('adds only a capture row when another container likes an already saved post', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like(ID, 'firefox-default');
    const job = (await db.getAll('jobs')).find((j) => j.kind === 'post')!;
    await db.put('jobs', { ...job, state: 'completed' });
    expect(await like(ID, 'firefox-container-1')).toBe('already_captured');
    expect(await db.getAll('captures')).toHaveLength(2);
    expect((await db.get('jobs', job.id))!.state).toBe('completed');
  });

  it('marks media excluded by settings as unsupported and creates no job for them', async () => {
    const { db, cache, like } = await setup({ saveImages: false });
    await cache.putMany(1, [seenPost(ID, { media: [media('m1')] })]);
    await like();
    expect((await db.getAll('media'))[0]).toMatchObject({ status: 'unsupported', error_code: 'excluded_by_setting' });
    expect(await jobIds(db)).toEqual([`post:${ID}`]);
  });

  it('skips text-only posts when that setting is off', async () => {
    const { db, cache, like } = await setup({ saveTextOnly: false });
    await cache.putMany(1, [seenPost(ID)]);
    expect(await like()).toBe('skipped_by_setting');
    expect(await db.getAll('captures')).toEqual([]);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('treats a missing cookieStoreId as "default"', async () => {
    const { db, cache, like } = await setup();
    await cache.putMany(1, [seenPost(ID)]);
    await like(ID, null);
    expect(await db.get('captures', captureKey('default', ID))).toBeTruthy();
  });
});

describe('handlePostsSeen', () => {
  it('caches the seen posts', async () => {
    const { cache, deps } = await setup();
    await handlePostsSeen(deps, { tabId: 7, cookieStoreId: null, seen: [seenPost(ID)] });
    expect(await cache.get(7, ID)).not.toBeNull();
  });

  it('auto-resolves an unresolved post that is now seen as already liked', async () => {
    const { db, deps, like } = await setup();
    await like();
    const n = await handlePostsSeen(deps, {
      tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, { media: [media('m1')] }, true)],
    });
    expect(n).toBe(1);
    expect(await jobIds(db)).toEqual([`media:${ID}:m1`, `post:${ID}`]);
    const post = await db.get('posts', postKey(ID));
    expect(post!.post!.like_observed_at).toBe('2026-12-29T09:00:30Z'); // the original observation time
    expect((await db.get('captures', captureKey('firefox-default', ID)))!.unresolved).toBe(false);
  });

  it('never saves a post just because it was displayed', async () => {
    const { db, deps } = await setup();
    await handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, {}, true), seenPost('2000000000000000002', {}, false)] });
    expect(await db.getAll('captures')).toEqual([]);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('does not resolve when the viewer had not liked the post', async () => {
    const { db, deps, like } = await setup();
    await like();
    expect(await handlePostsSeen(deps, { tabId: 1, cookieStoreId: 'firefox-default', seen: [seenPost(ID, {}, false)] })).toBe(0);
    expect(await db.getAll('jobs')).toEqual([]);
  });

  it('does nothing extra when auto-save is off', async () => {
    const { deps } = await setup({ autoSave: false });
    expect(await handlePostsSeen(deps, { tabId: 1, cookieStoreId: null, seen: [seenPost(ID, {}, true)] })).toBe(0);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/intake.test.ts`
Expected: FAIL（`intake` モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/intake/intake.ts`：
```ts
import { validateMediaUrl } from '../archive/paths';
import type { Post, PostMedia, SeenPost } from '../archive/types';
import type { PostCache } from '../cache/post-cache';
import { captureKey, intakeTx, jobIds, mediaKey, newJob, postKey, type ArchiveDb, type IntakeTx } from '../storage/db';
import type { Settings } from '../storage/settings';

export interface IntakeDeps {
  db: ArchiveDb;
  cache: PostCache;
  getSettings(): Promise<Settings>;
  now(): Date;
}
export type IntakeOutcome = 'disabled' | 'created' | 'unresolved' | 'already_captured' | 'resolved' | 'skipped_by_setting';

export interface LikeEvent {
  postId: string;
  tabId: number;
  cookieStoreId: string | null;
  requestId: string;
  observedAt: string;
}

const isExcluded = (m: PostMedia, s: Settings): boolean => {
  if (m.status !== 'queued') return false;
  if (m.type === 'photo') return !s.saveImages;
  if (m.type === 'video' || m.type === 'animated_gif') return !s.saveVideos;
  return false;
};

const skippedBySetting = (post: Post, s: Settings): boolean => post.media.length === 0 && !s.saveTextOnly;

/** Writes the post, its media and its jobs. Job ids are deterministic, so re-running is idempotent. */
async function writePostGraph(tx: IntakeTx, post: Post, settings: Settings, nowIso: string, nowMs: number): Promise<void> {
  const media = post.media.map((m) =>
    isExcluded(m, settings) ? { ...m, status: 'unsupported' as const, error_code: 'excluded_by_setting' } : m,
  );
  const id = post.post_id;
  await tx.objectStore('posts').put({
    key: postKey(id), post_id: id, post: { ...post, media }, status: 'in_progress',
    result_seq: 0, last_result: null, created_at: nowIso, updated_at: nowIso,
  });
  for (const m of media) {
    const v = validateMediaUrl(m.source_url);
    await tx.objectStore('media').put({
      key: mediaKey(id, m.media_id), post_id: id, media_id: m.media_id, position: m.position, type: m.type,
      source_url: m.source_url, ext: v.ok ? v.ext : null, status: m.status, attempts: 0, download_id: null,
      local_name: null, error_code: m.error_code, updated_at: nowIso,
    });
  }
  const jobs = tx.objectStore('jobs');
  await jobs.put(newJob(jobIds.post(id), 'post', id, null, nowMs));
  for (const m of media) {
    if (m.status === 'queued') await jobs.put(newJob(jobIds.media(id, m.media_id), 'media', id, m.media_id, nowMs));
  }
}

export async function handleLikeObserved(deps: IntakeDeps, ev: LikeEvent): Promise<IntakeOutcome> {
  const settings = await deps.getSettings();
  if (!settings.autoSave) return 'disabled';
  const seen = await deps.cache.get(ev.tabId, ev.postId); // non-IndexedDB await: do it before opening the transaction
  const now = deps.now();
  const cookie = ev.cookieStoreId ?? 'default';
  const capKey = captureKey(cookie, ev.postId);

  const tx = intakeTx(deps.db);
  const existing = await tx.objectStore('captures').get(capKey);
  if (existing && !existing.unresolved) {
    await tx.done;
    return 'already_captured';
  }
  if (!seen) {
    if (!existing) {
      await tx.objectStore('captures').put({
        key: capKey, cookie_store_id: cookie, post_id: ev.postId, source: 'like_event',
        first_detected_at: ev.observedAt, unresolved: true,
      });
      const postRec = await tx.objectStore('posts').get(postKey(ev.postId));
      if (!postRec) {
        await tx.objectStore('posts').put({
          key: postKey(ev.postId), post_id: ev.postId, post: null, status: 'unresolved',
          result_seq: 0, last_result: null, created_at: now.toISOString(), updated_at: now.toISOString(),
        });
      }
    }
    await tx.done;
    return 'unresolved';
  }
  if (skippedBySetting(seen.post, settings)) {
    await tx.done;
    return 'skipped_by_setting';
  }
  const postRec = await tx.objectStore('posts').get(postKey(ev.postId));
  const alreadySaved = !!postRec?.post; // saved earlier from another container
  if (!alreadySaved) {
    await writePostGraph(tx, { ...seen.post, like_observed_at: ev.observedAt }, settings, now.toISOString(), now.getTime());
  }
  await tx.objectStore('captures').put({
    key: capKey, cookie_store_id: cookie, post_id: ev.postId, source: 'like_event',
    first_detected_at: existing?.first_detected_at ?? ev.observedAt, unresolved: false,
  });
  await tx.done;
  if (alreadySaved) return 'already_captured';
  return existing ? 'resolved' : 'created';
}

/**
 * Caches the seen posts, then rescues captures that were unresolved: if the viewer had already liked the post
 * (legacy.favorited), the earlier observed like is completed. A post is never saved merely because it was displayed.
 */
export async function handlePostsSeen(
  deps: IntakeDeps,
  ev: { tabId: number; cookieStoreId: string | null; seen: SeenPost[] },
): Promise<number> {
  await deps.cache.putMany(ev.tabId, ev.seen);
  const settings = await deps.getSettings();
  if (!settings.autoSave) return 0;
  const now = deps.now();
  const cookie = ev.cookieStoreId ?? 'default';
  let resolved = 0;
  for (const s of ev.seen) {
    if (s.favorited !== true || skippedBySetting(s.post, settings)) continue;
    const tx = intakeTx(deps.db);
    const capKey = captureKey(cookie, s.post.post_id);
    const cap = await tx.objectStore('captures').get(capKey);
    if (!cap || !cap.unresolved) {
      await tx.done;
      continue;
    }
    const postRec = await tx.objectStore('posts').get(postKey(s.post.post_id));
    if (!postRec?.post) {
      await writePostGraph(tx, { ...s.post, like_observed_at: cap.first_detected_at }, settings, now.toISOString(), now.getTime());
    }
    await tx.objectStore('captures').put({ ...cap, unresolved: false });
    await tx.done;
    resolved += 1;
  }
  return resolved;
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/intake.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。IndexedDBのトランザクションが「`await` の途中で終了する」と失敗する場合は、`tx` の `await` の間に IndexedDB 以外の非同期処理（`cache.get` など）が挟まっていないか確認する。

- [ ] **Step 5: コミット**

```bash
git add extension/src/intake extension/tests/unit/intake.test.ts
git commit -m "Add like intake and unresolved-post auto resolution"
```

## Task 8: 再試行・エラー分類・状態計算（`jobs/retry.ts`、`errors.ts`、`status.ts`）

**Files:**
- Create: `extension/src/jobs/retry.ts`、`extension/src/jobs/errors.ts`、`extension/src/jobs/status.ts`
- Test: `extension/tests/unit/jobs-core.test.ts`

**Interfaces:**
- Consumes：Task 1 の `PostStatus`、`ResultSnapshot`、`SCHEMA_VERSION`、`PLATFORM`。Task 6 の `PostRecord`、`MediaRecord`、`JobRecord`。
- Produces（`retry.ts`）：`MAX_RETRIES = 3`、`RETRY_DELAYS_MS = [30_000, 120_000, 600_000]`、`nextAfterFailure(failures: number): { state: 'retry_wait'; delayMs: number } | { state: 'failed' }`（`failures` は今回を含む失敗回数）。
- Produces（`errors.ts`）：`classifyDownloadError(code: string | null): 'transient' | 'permanent'`。
- Produces（`status.ts`）：`computePostStatus(post: PostRecord, media: MediaRecord[], jobs: JobRecord[]): PostStatus`、`buildResultSnapshot(post: PostRecord, media: MediaRecord[]): ResultSnapshot`。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/jobs-core.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { classifyDownloadError } from '../../src/jobs/errors';
import { MAX_RETRIES, RETRY_DELAYS_MS, nextAfterFailure } from '../../src/jobs/retry';
import { buildResultSnapshot, computePostStatus } from '../../src/jobs/status';
import { newJob, type JobRecord, type MediaRecord, type PostRecord } from '../../src/storage/db';
import { seenPost } from '../helpers/builders';

describe('nextAfterFailure', () => {
  it('retries three times after the first failure with 30s, 2min and 10min, then gives up', () => {
    expect(MAX_RETRIES).toBe(3);
    expect(RETRY_DELAYS_MS).toEqual([30_000, 120_000, 600_000]);
    expect(nextAfterFailure(1)).toEqual({ state: 'retry_wait', delayMs: 30_000 });
    expect(nextAfterFailure(2)).toEqual({ state: 'retry_wait', delayMs: 120_000 });
    expect(nextAfterFailure(3)).toEqual({ state: 'retry_wait', delayMs: 600_000 });
    expect(nextAfterFailure(4)).toEqual({ state: 'failed' });
    expect(nextAfterFailure(9)).toEqual({ state: 'failed' });
  });
});

describe('classifyDownloadError', () => {
  it.each(['NETWORK_FAILED', 'NETWORK_TIMEOUT', 'NETWORK_DISCONNECTED', 'NETWORK_SERVER_DOWN', 'SERVER_FAILED', 'SERVER_UNREACHABLE', 'SERVER_CONTENT_LENGTH_MISMATCH', 'USER_SHUTDOWN', 'CRASH'])(
    '%s is transient', (c) => expect(classifyDownloadError(c)).toBe('transient'));
  it.each(['SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'FILE_ACCESS_DENIED', 'FILE_NO_SPACE', 'FILE_NAME_TOO_LONG', 'FILE_TOO_LARGE', 'USER_CANCELED', 'start_not_allowed'])(
    '%s is permanent', (c) => expect(classifyDownloadError(c)).toBe('permanent'));
  it('treats unknown or missing codes as transient (bounded by the retry cap)', () => {
    expect(classifyDownloadError('SOMETHING_NEW')).toBe('transient');
    expect(classifyDownloadError(null)).toBe('transient');
  });
});

const postRec = (over: Partial<PostRecord> = {}): PostRecord => ({
  key: 'x:2000000000000000001', post_id: '2000000000000000001', post: seenPost('2000000000000000001').post,
  status: 'in_progress', result_seq: 0, last_result: null, created_at: 'a', updated_at: 'a', ...over,
});
const mediaRec = (id: string, position: number, status: MediaRecord['status'], over: Partial<MediaRecord> = {}): MediaRecord => ({
  key: `x:2000000000000000001:${id}`, post_id: '2000000000000000001', media_id: id, position, type: 'photo',
  source_url: 'u', ext: 'jpg', status, attempts: 0, download_id: null, local_name: null, error_code: null, updated_at: 'a', ...over,
});
const job = (id: string, kind: JobRecord['kind'], state: JobRecord['state']): JobRecord => ({
  ...newJob(id, kind, '2000000000000000001', null, 0), state,
});

describe('computePostStatus', () => {
  it('is unresolved while there is no post data', () => {
    expect(computePostStatus(postRec({ post: null }), [], [])).toBe('unresolved');
  });
  it('is in_progress while any post or media job is not finished (result jobs are ignored)', () => {
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'queued')], [job('post:1', 'post', 'completed'), job('media:1:a', 'media', 'retry_wait')])).toBe('in_progress');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'completed'), job('result:1', 'result', 'queued')])).toBe('completed');
  });
  it('is completed when the post job and every media are completed, including a text-only post', () => {
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'completed')], [job('post:1', 'post', 'completed'), job('media:1:a', 'media', 'completed')])).toBe('completed');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'completed')])).toBe('completed');
  });
  it('is partial when something failed, is unsupported, or the post job failed', () => {
    const done = [job('post:1', 'post', 'completed')];
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'completed'), mediaRec('b', 2, 'failed')], done)).toBe('partial');
    expect(computePostStatus(postRec(), [mediaRec('a', 1, 'unsupported')], done)).toBe('partial');
    expect(computePostStatus(postRec(), [], [job('post:1', 'post', 'failed')])).toBe('partial');
  });
});

describe('buildResultSnapshot', () => {
  it('lists media by position with the actual saved file name', () => {
    const snap = buildResultSnapshot(postRec({ status: 'completed' }), [
      mediaRec('b', 2, 'failed', { error_code: 'SERVER_FORBIDDEN' }),
      mediaRec('a', 1, 'completed', { local_name: '01-photo.jpg' }),
    ]);
    expect(snap).toEqual({
      schema_version: 1, platform: 'x', post_id: '2000000000000000001', post_status: 'completed',
      media: [
        { media_id: 'a', local_path: '01-photo.jpg', status: 'completed', error_code: null },
        { media_id: 'b', local_path: null, status: 'failed', error_code: 'SERVER_FORBIDDEN' },
      ],
    });
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/jobs-core.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/jobs/retry.ts`：
```ts
export const MAX_RETRIES = 3;
export const RETRY_DELAYS_MS = [30_000, 120_000, 600_000] as const;

/** `failures` counts failures so far including the one that just happened. 1st failure -> first retry. */
export function nextAfterFailure(failures: number): { state: 'retry_wait'; delayMs: number } | { state: 'failed' } {
  if (failures >= 1 && failures <= MAX_RETRIES) {
    return { state: 'retry_wait', delayMs: RETRY_DELAYS_MS[failures - 1]! };
  }
  return { state: 'failed' };
}
```

`extension/src/jobs/errors.ts`：
```ts
// Based on the downloads.DownloadError values listed in MDN. VERIFY against MDN
// (https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/downloads/InterruptReason)
// when implementing Task 12; adjust the sets if the official list differs.
const PERMANENT = new Set([
  'SERVER_FORBIDDEN', 'SERVER_UNAUTHORIZED', 'SERVER_BAD_CONTENT', 'SERVER_CERT_PROBLEM',
  'NETWORK_INVALID_REQUEST',
  'FILE_ACCESS_DENIED', 'FILE_BLOCKED', 'FILE_NAME_TOO_LONG', 'FILE_NO_SPACE', 'FILE_SECURITY_CHECK_FAILED',
  'FILE_TOO_LARGE', 'FILE_VIRUS_INFECTED',
  'USER_CANCELED',
  'start_not_allowed',
]);

/** Unknown or missing codes are transient: they are bounded by the retry cap, so they cannot loop forever. */
export function classifyDownloadError(code: string | null): 'transient' | 'permanent' {
  return code !== null && PERMANENT.has(code) ? 'permanent' : 'transient';
}
```

`extension/src/jobs/status.ts`：
```ts
import { PLATFORM, SCHEMA_VERSION, type PostStatus, type ResultSnapshot } from '../archive/types';
import type { JobRecord, MediaRecord, PostRecord } from '../storage/db';

const ACTIVE = new Set(['queued', 'downloading', 'retry_wait']);

/** Result jobs are bookkeeping and do not affect the post's status. */
export function computePostStatus(post: PostRecord, media: MediaRecord[], jobs: JobRecord[]): PostStatus {
  if (post.post === null) return 'unresolved';
  const work = jobs.filter((j) => j.kind !== 'result');
  if (work.some((j) => ACTIVE.has(j.state))) return 'in_progress';
  const postJobsOk = work.filter((j) => j.kind === 'post').every((j) => j.state === 'completed');
  const mediaOk = media.every((m) => m.status === 'completed');
  return postJobsOk && mediaOk ? 'completed' : 'partial';
}

export function buildResultSnapshot(post: PostRecord, media: MediaRecord[]): ResultSnapshot {
  return {
    schema_version: SCHEMA_VERSION,
    platform: PLATFORM,
    post_id: post.post_id,
    post_status: post.status,
    media: [...media]
      .sort((a, b) => a.position - b.position)
      .map((m) => ({ media_id: m.media_id, local_path: m.local_name, status: m.status, error_code: m.error_code })),
  };
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/jobs-core.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/jobs extension/tests/unit/jobs-core.test.ts
git commit -m "Add retry policy, download error classification and post status"
```

## Task 9: 保存インターフェースとローカル保存（`archive/sink.ts`、`archive/local-sink.ts`）

**Files:**
- Create: `extension/src/archive/sink.ts`、`extension/src/archive/local-sink.ts`
- Test: `extension/tests/unit/local-sink.test.ts`

**Interfaces:**
- Consumes：Task 1 の `Post`、`ResultSnapshot`。
- Produces（`sink.ts`）：`SaveStatus`（`{ state: 'in_progress' } | { state: 'complete'; filename: string; size: number | null } | { state: 'interrupted'; error: string | null } | { state: 'missing' }`）、`ArchiveSink`（`savePost(relativePath: string, post: Post): Promise<number>`、`saveResult(relativePath: string, snapshot: ResultSnapshot): Promise<number>`、`saveMedia(relativePath: string, url: string): Promise<number>`、`status(handle: number): Promise<SaveStatus>`、`release(handle: number): void`）。`handle` は開始した保存の識別子（ローカル保存ではダウンロードID）。
- Produces（`local-sink.ts`）：`DownloadsApi`（`download(options): Promise<number>`、`search({ id }): Promise<DownloadItemLike[]>`）、`BlobUrls`（`create(blob): string`、`revoke(url): void`）、`class LocalSink implements ArchiveSink`（`constructor(downloads: DownloadsApi, urls: BlobUrls)`）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/local-sink.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { LocalSink, type BlobUrls, type DownloadsApi } from '../../src/archive/local-sink';
import { seenPost } from '../helpers/builders';

class FakeDownloads implements DownloadsApi {
  calls: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }[] = [];
  items = new Map<number, { id: number; state: string; error?: string; filename: string; fileSize: number }>();
  failWith: Error | null = null;
  private next = 10;
  async download(o: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }): Promise<number> {
    if (this.failWith) throw this.failWith;
    this.calls.push(o);
    return this.next++;
  }
  async search(q: { id: number }) {
    const it = this.items.get(q.id);
    return it ? [it] : [];
  }
}
class FakeUrls implements BlobUrls {
  created: Blob[] = [];
  revoked: string[] = [];
  create(b: Blob): string { this.created.push(b); return `blob:fake/${this.created.length}`; }
  revoke(u: string): void { this.revoked.push(u); }
}

const make = () => {
  const dl = new FakeDownloads();
  const urls = new FakeUrls();
  return { dl, urls, sink: new LocalSink(dl, urls) };
};

describe('LocalSink', () => {
  it('saves a post as pretty JSON through a blob URL, never prompting and never overwriting', async () => {
    const { dl, urls, sink } = make();
    const post = seenPost('2000000000000000001').post;
    const handle = await sink.savePost('XArchive/posts/2000000000000000001/post.json', post);
    expect(handle).toBe(10);
    expect(dl.calls).toEqual([{
      url: 'blob:fake/1', filename: 'XArchive/posts/2000000000000000001/post.json', saveAs: false, conflictAction: 'uniquify',
    }]);
    expect(JSON.parse(await urls.created[0]!.text())).toEqual(post);
  });
  it('saves a result snapshot the same way', async () => {
    const { dl, urls, sink } = make();
    const snap = { schema_version: 1 as const, platform: 'x' as const, post_id: '1', post_status: 'completed' as const, media: [] };
    await sink.saveResult('XArchive/posts/1/result-0001.json', snap);
    expect(dl.calls[0]!.filename).toBe('XArchive/posts/1/result-0001.json');
    expect(JSON.parse(await urls.created[0]!.text())).toEqual(snap);
  });
  it('passes a media URL straight to the downloads API', async () => {
    const { dl, urls, sink } = make();
    await sink.saveMedia('XArchive/posts/1/01-photo.jpg', 'https://pbs.twimg.com/media/A?format=jpg&name=orig');
    expect(dl.calls[0]).toMatchObject({ url: 'https://pbs.twimg.com/media/A?format=jpg&name=orig', filename: 'XArchive/posts/1/01-photo.jpg' });
    expect(urls.created).toEqual([]);
  });
  it('revokes the blob URL when the download cannot start, and rethrows', async () => {
    const { dl, urls, sink } = make();
    dl.failWith = new Error('denied');
    await expect(sink.savePost('XArchive/posts/1/post.json', seenPost('2000000000000000001').post)).rejects.toThrow('denied');
    expect(urls.revoked).toEqual(['blob:fake/1']);
  });
  it('releases (revokes) the blob URL of a finished JSON save, and ignores media handles', async () => {
    const { urls, sink } = make();
    const h = await sink.savePost('XArchive/posts/1/post.json', seenPost('2000000000000000001').post);
    const m = await sink.saveMedia('XArchive/posts/1/01-photo.jpg', 'https://pbs.twimg.com/media/A?format=jpg&name=orig');
    sink.release(m);
    expect(urls.revoked).toEqual([]);
    sink.release(h);
    expect(urls.revoked).toEqual(['blob:fake/1']);
    sink.release(h);
    expect(urls.revoked).toEqual(['blob:fake/1']);
  });
  it('maps download items to statuses', async () => {
    const { dl, sink } = make();
    expect(await sink.status(99)).toEqual({ state: 'missing' });
    dl.items.set(1, { id: 1, state: 'in_progress', filename: '/d/a', fileSize: 0 });
    dl.items.set(2, { id: 2, state: 'complete', filename: '/d/a(1).jpg', fileSize: 123 });
    dl.items.set(3, { id: 3, state: 'interrupted', error: 'NETWORK_FAILED', filename: '/d/a', fileSize: 0 });
    dl.items.set(4, { id: 4, state: 'interrupted', filename: '/d/a', fileSize: 0 });
    expect(await sink.status(1)).toEqual({ state: 'in_progress' });
    expect(await sink.status(2)).toEqual({ state: 'complete', filename: '/d/a(1).jpg', size: 123 });
    expect(await sink.status(3)).toEqual({ state: 'interrupted', error: 'NETWORK_FAILED' });
    expect(await sink.status(4)).toEqual({ state: 'interrupted', error: null });
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/local-sink.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/archive/sink.ts`：
```ts
import type { Post, ResultSnapshot } from './types';

export type SaveStatus =
  | { state: 'in_progress' }
  | { state: 'complete'; filename: string; size: number | null }
  | { state: 'interrupted'; error: string | null }
  | { state: 'missing' };

/**
 * Where archived data goes. Phase 1 has one implementation (LocalSink); a remote sink can implement the
 * same interface later. `relativePath` is relative to the sink's root; `handle` identifies a started save.
 */
export interface ArchiveSink {
  savePost(relativePath: string, post: Post): Promise<number>;
  saveResult(relativePath: string, snapshot: ResultSnapshot): Promise<number>;
  saveMedia(relativePath: string, url: string): Promise<number>;
  status(handle: number): Promise<SaveStatus>;
  release(handle: number): void;
}
```

`extension/src/archive/local-sink.ts`：
```ts
import type { ArchiveSink, SaveStatus } from './sink';
import type { Post, ResultSnapshot } from './types';

export interface DownloadItemLike {
  id: number;
  state: string;
  error?: string;
  filename: string;
  fileSize: number;
}
export interface DownloadsApi {
  download(options: { url: string; filename: string; saveAs: false; conflictAction: 'uniquify' }): Promise<number>;
  search(query: { id: number }): Promise<DownloadItemLike[]>;
}
export interface BlobUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

/** Saves into Firefox's download folder through the downloads API. Never prompts, never overwrites (uniquify). */
export class LocalSink implements ArchiveSink {
  private blobUrls = new Map<number, string>();

  constructor(private downloads: DownloadsApi, private urls: BlobUrls) {}

  savePost(relativePath: string, post: Post): Promise<number> {
    return this.saveJson(relativePath, post);
  }

  saveResult(relativePath: string, snapshot: ResultSnapshot): Promise<number> {
    return this.saveJson(relativePath, snapshot);
  }

  saveMedia(relativePath: string, url: string): Promise<number> {
    return this.start(url, relativePath);
  }

  async status(handle: number): Promise<SaveStatus> {
    const [item] = await this.downloads.search({ id: handle });
    if (!item) return { state: 'missing' };
    if (item.state === 'complete') return { state: 'complete', filename: item.filename, size: item.fileSize ?? null };
    if (item.state === 'interrupted') return { state: 'interrupted', error: item.error ?? null };
    return { state: 'in_progress' };
  }

  release(handle: number): void {
    const url = this.blobUrls.get(handle);
    if (url === undefined) return;
    this.urls.revoke(url);
    this.blobUrls.delete(handle);
  }

  private async saveJson(relativePath: string, data: unknown): Promise<number> {
    const url = this.urls.create(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    try {
      const handle = await this.start(url, relativePath);
      this.blobUrls.set(handle, url);
      return handle;
    } catch (e) {
      this.urls.revoke(url);
      throw e;
    }
  }

  private start(url: string, filename: string): Promise<number> {
    return this.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });
  }
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/local-sink.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/archive/sink.ts extension/src/archive/local-sink.ts extension/tests/unit/local-sink.test.ts
git commit -m "Add archive sink interface and local downloads sink"
```

## Task 10: ワーカー（`jobs/worker.ts`）

**Files:**
- Create: `extension/src/jobs/worker.ts`
- Create: `extension/tests/helpers/fake-sink.ts`
- Test: `extension/tests/unit/worker.test.ts`

**Interfaces:**
- Consumes：Task 1 の `JobState`、`MediaStatus`、`POST_FILE`、`basename`、`mediaFileName`、`postDirectory`、`resultFileName`、`validateMediaUrl`。Task 6 の `ArchiveDb`、`JobRecord`、`WorkTx`、`workTx`、`jobIds`、`mediaKey`、`postKey`、`newJob`、`Settings`。Task 8 の `classifyDownloadError`、`nextAfterFailure`、`buildResultSnapshot`、`computePostStatus`。Task 9 の `ArchiveSink`、`SaveStatus`。
- Produces：`WorkerDeps`（`{ db: ArchiveDb; sink: ArchiveSink; getSettings(): Promise<Settings>; now(): number; leaseMs?: number }`、`now` はエポックミリ秒）、`Worker`（`drain(): Promise<void>`、`retryFailed(): Promise<number>`、`hasPendingWork(): Promise<boolean>`）、`createWorker(deps: WorkerDeps): Worker`。
- Produces（テスト用）：`FakeSink`（`ArchiveSink` を実装。`calls`、`statuses`、`released`、`failNext`、`complete(handle, filename)`、`interrupt(handle, error)`、`handleOf(kind)`）。

- [ ] **Step 1: テスト用のフェイクシンクを作る**

`extension/tests/helpers/fake-sink.ts`：
```ts
import type { ArchiveSink, SaveStatus } from '../../src/archive/sink';

export interface SinkCall {
  kind: 'post' | 'media' | 'result';
  path: string;
  handle: number;
  url?: string;
  payload?: unknown;
}

export class FakeSink implements ArchiveSink {
  calls: SinkCall[] = [];
  statuses = new Map<number, SaveStatus>();
  released: number[] = [];
  failNext: Error | null = null;
  private next = 1;

  private start(kind: SinkCall['kind'], path: string, extra: Partial<SinkCall>): number {
    if (this.failNext) {
      const e = this.failNext;
      this.failNext = null;
      throw e;
    }
    const handle = this.next++;
    this.calls.push({ kind, path, handle, ...extra });
    return handle;
  }
  async savePost(path: string, post: unknown): Promise<number> { return this.start('post', path, { payload: post }); }
  async saveResult(path: string, snapshot: unknown): Promise<number> { return this.start('result', path, { payload: snapshot }); }
  async saveMedia(path: string, url: string): Promise<number> { return this.start('media', path, { url }); }
  async status(handle: number): Promise<SaveStatus> { return this.statuses.get(handle) ?? { state: 'in_progress' }; }
  release(handle: number): void { this.released.push(handle); }

  complete(handle: number, filename: string): void { this.statuses.set(handle, { state: 'complete', filename, size: 1 }); }
  interrupt(handle: number, error: string | null): void { this.statuses.set(handle, { state: 'interrupted', error }); }
  /** Handle of the nth call of a kind (default: the last one). */
  handleOf(kind: SinkCall['kind'], nth = -1): number {
    const list = this.calls.filter((c) => c.kind === kind);
    return list.at(nth)!.handle;
  }
}
```

- [ ] **Step 2: 失敗するテストを書く**

`extension/tests/unit/worker.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import type { PostMedia } from '../../src/archive/types';
import { PostCache } from '../../src/cache/post-cache';
import { handleLikeObserved, type IntakeDeps } from '../../src/intake/intake';
import { createWorker } from '../../src/jobs/worker';
import { mediaKey, newJob, postKey, jobIds } from '../../src/storage/db';
import { DEFAULT_SETTINGS, type Settings } from '../../src/storage/settings';
import { seenPost } from '../helpers/builders';
import { FakeSink } from '../helpers/fake-sink';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';
const DIR = `XArchive/posts/${ID}`;
const photo = (id: string, position = 1): PostMedia => ({
  media_id: id, position, type: 'photo', source_url: `https://pbs.twimg.com/media/${id}?format=jpg&name=orig`,
  local_path: null, mime_type: 'image/jpeg', status: 'queued', error_code: null,
});

async function setup(settings: Partial<Settings> = {}) {
  const db = await testDb();
  const cache = new PostCache(new MemoryStore());
  const sink = new FakeSink();
  const clock = { t: 1_000_000 };
  const full = { ...DEFAULT_SETTINGS, ...settings };
  const getSettings = async () => full;
  const intake: IntakeDeps = { db, cache, getSettings, now: () => new Date(clock.t) };
  const worker = createWorker({ db, sink, getSettings, now: () => clock.t });
  const like = async (media: PostMedia[] = [photo('m1')]) => {
    await cache.putMany(1, [seenPost(ID, { media })]);
    return handleLikeObserved(intake, { postId: ID, tabId: 1, cookieStoreId: 'c', requestId: 'r', observedAt: '2026-12-29T09:00:30Z' });
  };
  const job = (id: string) => db.get('jobs', id);
  return { db, sink, clock, worker, like, job, getSettings };
}
const summary = (sink: FakeSink) => sink.calls.map((c) => `${c.kind}:${c.path}`).sort();

describe('drain: happy path', () => {
  it('saves the post and media, then writes one result snapshot, and is idempotent afterwards', async () => {
    const { db, sink, worker, like } = await setup();
    await like();
    await worker.drain();
    expect(summary(sink)).toEqual([`media:${DIR}/01-photo.jpg`, `post:${DIR}/post.json`]);

    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    sink.complete(sink.handleOf('media'), `/dl/${DIR}/01-photo(1).jpg`); // uniquify renamed it
    await worker.drain();
    expect(sink.calls.at(-1)).toMatchObject({ kind: 'result', path: `${DIR}/result-0001.json` });
    expect(sink.calls.at(-1)!.payload).toEqual({
      schema_version: 1, platform: 'x', post_id: ID, post_status: 'completed',
      media: [{ media_id: 'm1', local_path: '01-photo(1).jpg', status: 'completed', error_code: null }],
    });

    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    const post = await db.get('posts', postKey(ID));
    expect(post).toMatchObject({ status: 'completed', result_seq: 1 });
    expect(post!.last_result).toBe(JSON.stringify(sink.calls.at(-1)!.payload));
    expect((await db.get('media', mediaKey(ID, 'm1')))).toMatchObject({ status: 'completed', local_name: '01-photo(1).jpg' });

    const callCount = sink.calls.length;
    await worker.drain();
    await worker.drain();
    expect(sink.calls).toHaveLength(callCount);
    expect(await worker.hasPendingWork()).toBe(false);
    expect(sink.released.length).toBe(3);
  });

  it('saves a text-only post as post.json alone', async () => {
    const { sink, worker, like } = await setup();
    await like([]);
    await worker.drain();
    expect(summary(sink)).toEqual([`post:${DIR}/post.json`]);
  });

  it('honours the concurrency setting', async () => {
    const { sink, worker, like } = await setup({ concurrency: 1 });
    await like([photo('m1'), photo('m2', 2)]);
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });

  it('saves under the configured base folder', async () => {
    const { sink, worker, like } = await setup({ baseFolder: 'My/Archive' });
    await like([]);
    await worker.drain();
    expect(sink.calls[0]!.path).toBe(`My/Archive/posts/${ID}/post.json`);
  });
});

describe('drain: failures and retries', () => {
  it('retries a transient failure with 30s, 2min, 10min backoff and then fails the media', async () => {
    const { db, sink, clock, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);

    const delays = [30_000, 120_000, 600_000];
    for (const delay of delays) {
      sink.interrupt(sink.handleOf('media'), 'NETWORK_FAILED');
      await worker.drain();
      const j = (await job(jobIds.media(ID, 'm1')))!;
      expect(j.state).toBe('retry_wait');
      expect(j.next_run_at).toBe(clock.t + delay);
      expect((await db.get('media', mediaKey(ID, 'm1')))!.status).toBe('retry_wait');

      const before = sink.calls.length;
      await worker.drain(); // not due yet
      expect(sink.calls).toHaveLength(before);
      clock.t += delay;
      await worker.drain();
      expect(sink.calls).toHaveLength(before + 1);
    }
    sink.interrupt(sink.handleOf('media'), 'NETWORK_FAILED');
    await worker.drain();
    expect((await job(jobIds.media(ID, 'm1')))!.state).toBe('failed');
    expect(await db.get('media', mediaKey(ID, 'm1'))).toMatchObject({ status: 'failed', error_code: 'NETWORK_FAILED' });
    expect((await db.get('posts', postKey(ID)))!.status).toBe('partial');
  });

  it('does not retry a permanent failure', async () => {
    const { db, sink, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    expect((await job(jobIds.media(ID, 'm1')))!).toMatchObject({ state: 'failed', attempts: 1, last_error: 'SERVER_FORBIDDEN' });
    expect((await db.get('media', mediaKey(ID, 'm1')))!.error_code).toBe('SERVER_FORBIDDEN');
  });

  it('turns a failed start into a retry', async () => {
    const { sink, worker, like, job } = await setup();
    await like([]);
    sink.failNext = new Error('cannot start');
    await worker.drain();
    expect(await job(jobIds.post(ID))).toMatchObject({ state: 'retry_wait', last_error: 'start_failed', attempts: 1 });
  });

  it('marks media with a disallowed URL unsupported without calling the sink', async () => {
    const { db, sink, worker, like, job } = await setup();
    await like();
    const m = (await db.get('media', mediaKey(ID, 'm1')))!;
    await db.put('media', { ...m, source_url: 'https://evil.example/a.jpg' });
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'media')).toEqual([]);
    expect(await job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'unsupported', last_error: 'host_not_allowed' });
    expect(await db.get('media', mediaKey(ID, 'm1'))).toMatchObject({ status: 'unsupported', error_code: 'host_not_allowed' });
  });

  it('retryFailed requeues failed jobs with a fresh attempt count', async () => {
    const { sink, worker, like, job } = await setup();
    await like();
    await worker.drain();
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    expect(await worker.retryFailed()).toBe(1);
    expect(await job(jobIds.media(ID, 'm1'))).toMatchObject({ state: 'queued', attempts: 0, last_error: null });
    const before = sink.calls.length;
    await worker.drain();
    expect(sink.calls).toHaveLength(before + 1);
  });
});

describe('drain: recovery after the background restarts', () => {
  it('finalizes a download that completed while the worker was gone, without re-issuing it', async () => {
    const { db, sink, clock, like, getSettings } = await setup();
    await like([]);
    const first = createWorker({ db, sink, getSettings, now: () => clock.t });
    await first.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);

    const second = createWorker({ db, sink, getSettings, now: () => clock.t }); // "restart"
    await second.drain();
    expect(sink.calls.filter((c) => c.kind === 'post')).toHaveLength(1);
    expect((await db.get('jobs', jobIds.post(ID)))!.state).toBe('completed');
  });

  it('requeues a job whose download is missing from the history', async () => {
    const { sink, worker, like, job } = await setup();
    await like([]);
    await worker.drain();
    sink.statuses.set(sink.handleOf('post'), { state: 'missing' });
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'post')).toHaveLength(2);
    expect((await job(jobIds.post(ID)))!.state).toBe('downloading');
  });

  it('requeues a job that was marked downloading but never got a download id once its lease expired', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like([]);
    const j = (await db.get('jobs', jobIds.post(ID)))!;
    await db.put('jobs', { ...j, state: 'downloading', lease_until: clock.t + 1000, download_id: null });
    await worker.drain();
    expect(sink.calls).toHaveLength(0); // lease still valid: leave it alone
    clock.t += 2000;
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });

  it('leaves an in-progress download alone', async () => {
    const { sink, worker, like } = await setup();
    await like([]);
    await worker.drain();
    await worker.drain();
    expect(sink.calls).toHaveLength(1);
  });
});

describe('result snapshots', () => {
  it('does not write a snapshot when nothing changed', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like([]);
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    await worker.drain();
    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    const writes = sink.calls.filter((c) => c.kind === 'result').length;
    await db.put('jobs', newJob(jobIds.result(ID), 'result', ID, null, clock.t));
    await worker.drain();
    expect(sink.calls.filter((c) => c.kind === 'result')).toHaveLength(writes);
    expect((await db.get('jobs', jobIds.result(ID)))!.state).toBe('completed');
  });

  it('writes a new numbered snapshot when the state changed after the last one', async () => {
    const { db, sink, clock, worker, like } = await setup();
    await like();
    await worker.drain();
    sink.complete(sink.handleOf('post'), `/dl/${DIR}/post.json`);
    sink.interrupt(sink.handleOf('media'), 'SERVER_FORBIDDEN');
    await worker.drain();
    sink.complete(sink.handleOf('result'), `/dl/${DIR}/result-0001.json`);
    await worker.drain();
    expect((await db.get('posts', postKey(ID)))!.result_seq).toBe(1);

    await worker.retryFailed();
    await worker.drain();
    sink.complete(sink.handleOf('media'), `/dl/${DIR}/01-photo.jpg`);
    clock.t += 1;
    await worker.drain();
    expect(sink.calls.at(-1)).toMatchObject({ kind: 'result', path: `${DIR}/result-0002.json` });
  });
});

describe('hasPendingWork', () => {
  it('is true while jobs are queued and false when everything is finished', async () => {
    const { worker, like } = await setup();
    expect(await worker.hasPendingWork()).toBe(false);
    await like([]);
    expect(await worker.hasPendingWork()).toBe(true);
  });
});
```

- [ ] **Step 3: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/worker.test.ts`
Expected: FAIL（`worker` モジュールがない）

- [ ] **Step 4: 実装する**

`extension/src/jobs/worker.ts`：
```ts
import { POST_FILE, basename, mediaFileName, postDirectory, resultFileName, validateMediaUrl } from '../archive/paths';
import type { ArchiveSink } from '../archive/sink';
import type { JobState, MediaStatus } from '../archive/types';
import { jobIds, mediaKey, newJob, postKey, workTx, type ArchiveDb, type JobRecord, type WorkTx } from '../storage/db';
import type { Settings } from '../storage/settings';
import { classifyDownloadError } from './errors';
import { nextAfterFailure } from './retry';
import { buildResultSnapshot, computePostStatus } from './status';

export interface WorkerDeps {
  db: ArchiveDb;
  sink: ArchiveSink;
  getSettings(): Promise<Settings>;
  now(): number; // epoch ms
  leaseMs?: number;
}
export interface Worker {
  drain(): Promise<void>;
  retryFailed(): Promise<number>;
  hasPendingWork(): Promise<boolean>;
}

const MIRROR: Partial<Record<JobState, MediaStatus>> = {
  queued: 'queued', downloading: 'downloading', retry_wait: 'retry_wait',
  completed: 'completed', failed: 'failed', unsupported: 'unsupported',
};
const PENDING: JobState[] = ['queued', 'downloading', 'retry_wait'];

/**
 * IndexedDB is the source of truth. drain() is idempotent and single-flight: it first reconciles jobs that are
 * 'downloading' with the download history (so a restart never re-issues a finished download), then starts due jobs
 * up to the concurrency limit.
 */
export function createWorker(deps: WorkerDeps): Worker {
  const { db, sink } = deps;
  const leaseMs = deps.leaseMs ?? 120_000;
  const iso = (): string => new Date(deps.now()).toISOString();

  async function refreshPost(tx: WorkTx, postId: string): Promise<void> {
    const rec = await tx.objectStore('posts').get(postKey(postId));
    if (!rec) return;
    const media = await tx.objectStore('media').index('by-post').getAll(postId);
    const jobs = await tx.objectStore('jobs').index('by-post').getAll(postId);
    const status = computePostStatus(rec, media, jobs);
    if (status !== rec.status) await tx.objectStore('posts').put({ ...rec, status, updated_at: iso() });
  }

  /** Writes the job and mirrors its state onto the media record. */
  async function putJob(tx: WorkTx, job: JobRecord): Promise<void> {
    await tx.objectStore('jobs').put(job);
    const mirrored = MIRROR[job.state];
    if (job.kind === 'media' && job.media_id && mirrored) {
      const m = await tx.objectStore('media').get(mediaKey(job.post_id, job.media_id));
      if (m) {
        const clean = job.state === 'completed' || job.state === 'queued';
        await tx.objectStore('media').put({
          ...m, status: mirrored, attempts: job.attempts, download_id: job.download_id,
          error_code: clean ? null : job.last_error ?? m.error_code, updated_at: iso(),
        });
      }
    }
  }

  /** (Re)queue the post's result job. If one is mid-write it will re-check itself when it finishes. */
  async function enqueueResult(tx: WorkTx, postId: string): Promise<void> {
    const cur = await tx.objectStore('jobs').get(jobIds.result(postId));
    if (cur && (cur.state === 'queued' || cur.state === 'downloading')) return;
    await tx.objectStore('jobs').put(newJob(jobIds.result(postId), 'result', postId, null, deps.now()));
  }

  async function mutate(id: string, fn: (j: JobRecord) => JobRecord): Promise<JobRecord | null> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(id);
    if (!cur) {
      await tx.done;
      return null;
    }
    const next = fn(cur);
    await putJob(tx, next);
    await refreshPost(tx, next.post_id);
    await tx.done;
    return next;
  }

  async function finalizeComplete(job: JobRecord, filename: string): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur || cur.state !== 'downloading') {
      await tx.done;
      return;
    }
    await putJob(tx, { ...cur, state: 'completed', lease_until: null, last_error: null });
    if (cur.kind === 'media' && cur.media_id) {
      const m = await tx.objectStore('media').get(mediaKey(cur.post_id, cur.media_id));
      if (m) await tx.objectStore('media').put({ ...m, local_name: basename(filename) });
    }
    if (cur.kind === 'result') {
      const rec = await tx.objectStore('posts').get(postKey(cur.post_id));
      if (rec && cur.payload) {
        await tx.objectStore('posts').put({ ...rec, result_seq: cur.payload.seq, last_result: cur.payload.json, updated_at: iso() });
        await refreshPost(tx, cur.post_id);
        const fresh = (await tx.objectStore('posts').get(postKey(cur.post_id)))!;
        const media = await tx.objectStore('media').index('by-post').getAll(cur.post_id);
        // state may have moved on while this snapshot was being written
        if (JSON.stringify(buildResultSnapshot(fresh, media)) !== cur.payload.json) await enqueueResult(tx, cur.post_id);
      }
    } else {
      await enqueueResult(tx, cur.post_id);
      await refreshPost(tx, cur.post_id);
    }
    await tx.done;
    if (cur.download_id !== null) sink.release(cur.download_id);
  }

  async function failJob(job: JobRecord, code: string | null): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur) {
      await tx.done;
      return;
    }
    const attempts = cur.attempts + 1;
    const next = classifyDownloadError(code) === 'permanent' ? ({ state: 'failed' } as const) : nextAfterFailure(attempts);
    await putJob(tx, {
      ...cur, attempts, last_error: code ?? 'unknown', download_id: null, lease_until: null, payload: null,
      state: next.state, next_run_at: next.state === 'retry_wait' ? deps.now() + next.delayMs : cur.next_run_at,
    });
    if (next.state === 'failed' && cur.kind !== 'result') await enqueueResult(tx, cur.post_id);
    await refreshPost(tx, cur.post_id);
    await tx.done;
    if (cur.download_id !== null) sink.release(cur.download_id);
  }

  async function markUnsupported(job: JobRecord, reason: string): Promise<void> {
    const tx = workTx(db);
    const cur = await tx.objectStore('jobs').get(job.id);
    if (!cur) {
      await tx.done;
      return;
    }
    await putJob(tx, { ...cur, state: 'unsupported', last_error: reason, lease_until: null, download_id: null });
    await enqueueResult(tx, cur.post_id);
    await refreshPost(tx, cur.post_id);
    await tx.done;
  }

  async function startJob(job: JobRecord): Promise<void> {
    const settings = await deps.getSettings();
    const marked = await mutate(job.id, (j) => ({ ...j, state: 'downloading', lease_until: deps.now() + leaseMs, download_id: null }));
    if (!marked) return;
    try {
      const dir = postDirectory(settings.baseFolder, job.post_id);
      let handle: number;
      let payload: JobRecord['payload'] = null;
      if (job.kind === 'post') {
        const rec = await db.get('posts', postKey(job.post_id));
        if (!rec?.post) return await failJob(marked, 'missing_post');
        handle = await sink.savePost(`${dir}/${POST_FILE}`, rec.post);
      } else if (job.kind === 'media') {
        const m = await db.get('media', mediaKey(job.post_id, job.media_id!));
        if (!m) return await failJob(marked, 'missing_media');
        const v = validateMediaUrl(m.source_url);
        if (!v.ok) return await markUnsupported(marked, v.reason);
        handle = await sink.saveMedia(`${dir}/${mediaFileName(m.position, m.type, v.ext)}`, v.url);
      } else {
        const rec = await db.get('posts', postKey(job.post_id));
        if (!rec) return await failJob(marked, 'missing_post');
        const media = await db.getAllFromIndex('media', 'by-post', job.post_id);
        const snapshot = buildResultSnapshot(rec, media);
        const json = JSON.stringify(snapshot);
        if (json === rec.last_result) {
          await mutate(job.id, (j) => ({ ...j, state: 'completed', lease_until: null }));
          return;
        }
        const seq = rec.result_seq + 1;
        handle = await sink.saveResult(`${dir}/${resultFileName(seq)}`, snapshot);
        payload = { seq, json };
      }
      await mutate(job.id, (j) => ({ ...j, download_id: handle, payload }));
    } catch {
      await failJob(marked, 'start_failed');
    }
  }

  async function requeue(id: string): Promise<void> {
    await mutate(id, (j) => ({ ...j, state: 'queued', download_id: null, lease_until: null }));
  }

  /** Reconcile 'downloading' jobs with the download history. */
  async function syncDownloading(): Promise<void> {
    for (const job of await db.getAllFromIndex('jobs', 'by-state', 'downloading')) {
      if (job.download_id === null) {
        if ((job.lease_until ?? 0) <= deps.now()) await requeue(job.id);
        continue;
      }
      const st = await sink.status(job.download_id);
      if (st.state === 'complete') await finalizeComplete(job, st.filename);
      else if (st.state === 'interrupted') await failJob(job, st.error);
      else if (st.state === 'missing') await requeue(job.id);
    }
  }

  async function startEligible(): Promise<number> {
    const settings = await deps.getSettings();
    const active = await db.countFromIndex('jobs', 'by-state', 'downloading');
    const slots = settings.concurrency - active;
    if (slots <= 0) return 0;
    const now = deps.now();
    const pool = [
      ...(await db.getAllFromIndex('jobs', 'by-state', 'queued')),
      ...(await db.getAllFromIndex('jobs', 'by-state', 'retry_wait')),
    ]
      .filter((j) => j.next_run_at <= now)
      .sort((a, b) => a.next_run_at - b.next_run_at)
      .slice(0, slots);
    for (const j of pool) await startJob(j);
    return pool.length;
  }

  let running: Promise<void> | null = null;
  let again = false;

  async function run(): Promise<void> {
    let guard = 0;
    do {
      again = false;
      await syncDownloading();
      const started = await startEligible();
      if (started > 0) again = true;
    } while (again && ++guard < 20);
  }

  return {
    drain(): Promise<void> {
      if (running) {
        again = true;
        return running;
      }
      running = run().finally(() => {
        running = null;
      });
      return running;
    },

    async retryFailed(): Promise<number> {
      const tx = workTx(db);
      const failed = await tx.objectStore('jobs').index('by-state').getAll('failed');
      for (const j of failed) {
        await putJob(tx, {
          ...j, state: 'queued', attempts: 0, next_run_at: deps.now(), last_error: null,
          lease_until: null, download_id: null, payload: null,
        });
      }
      for (const postId of new Set(failed.map((j) => j.post_id))) await refreshPost(tx, postId);
      await tx.done;
      return failed.length;
    },

    async hasPendingWork(): Promise<boolean> {
      for (const s of PENDING) if ((await db.countFromIndex('jobs', 'by-state', s)) > 0) return true;
      return false;
    },
  };
}
```

- [ ] **Step 5: 通過を確認する**

Run: `npx vitest run extension/tests/unit/worker.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

失敗した場合の確認箇所：
- 「同時実行数」「バックオフ」のテストが失敗する場合は、`startEligible` の `next_run_at <= now` と、`failJob` の `next_run_at` の計算を確認する。
- トランザクションが途中で閉じるエラー（`TransactionInactiveError`）が出る場合は、`tx` を開いた後に IndexedDB 以外の `await`（`sink.*`、`deps.getSettings()` など）が挟まっていないか確認する。`startJob` は、`mutate`（独立したトランザクション）→ `sink` 呼び出し → `mutate` の順で、トランザクションをまたいで使わない構造になっている。

- [ ] **Step 6: コミット**

```bash
git add extension/src/jobs/worker.ts extension/tests
git commit -m "Add idempotent drain worker with recovery and retries"
```

## Task 11: 診断（カウンター・リングバッファ）とポップアップ用の集計（`diagnostics/diagnostics.ts`、`app/summary.ts`）

**Files:**
- Create: `extension/src/diagnostics/diagnostics.ts`、`extension/src/app/summary.ts`
- Test: `extension/tests/unit/diagnostics.test.ts`、`extension/tests/unit/summary.test.ts`

**Interfaces:**
- Consumes：Task 4 の `DiagnosticEvent`。Task 6 の `ArchiveDb`、`EventRecord`、`PostRecord`、`JobRecord`。Task 1 の `PostStatus`、`JobState`。
- Produces（`diagnostics.ts`）：`class Diagnostics`（`constructor(db: ArchiveDb, now: () => Date, maxEvents = 500)`、`record(d: DiagnosticEvent): Promise<void>`＝カウンターを +1 し、リングバッファに追加して上限まで古いものを削除、`counters(): Promise<Record<string, number>>`、`recent(limit?: number): Promise<EventRecord[]>`＝新しい順）。カウンター名は `diag:<kind>`。`detail` は 120 文字で切り詰める。**本文・URL・トークンは渡さない**（呼び出し側の責任。ここでは長さだけ制限する）。
- Produces（`summary.ts`）：`Summary`（`{ posts: Record<PostStatus, number>; jobs: Record<JobState, number>; unresolved: number; unresolvedIds: string[]; failedJobs: number; pendingJobs: number; recent: { post_id: string; status: PostStatus; updated_at: string }[]; counters: Record<string, number> }`）、`buildSummary(db: ArchiveDb, diagnostics: Diagnostics): Promise<Summary>`。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/diagnostics.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { Diagnostics } from '../../src/diagnostics/diagnostics';
import { testDb } from '../helpers/test-db';

const clock = () => new Date('2026-12-29T09:00:00Z');

describe('Diagnostics', () => {
  it('counts events per kind', async () => {
    const d = new Diagnostics(await testDb(), clock);
    await d.record({ kind: 'sw_retry', op: 'FavoriteTweet' });
    await d.record({ kind: 'sw_retry', op: 'HomeTimeline' });
    await d.record({ kind: 'parse_fail', op: 'HomeTimeline' });
    expect(await d.counters()).toEqual({ 'diag:sw_retry': 2, 'diag:parse_fail': 1 });
  });
  it('returns the most recent events first and keeps only the newest maxEvents', async () => {
    const d = new Diagnostics(await testDb(), clock, 3);
    for (const op of ['a', 'b', 'c', 'd', 'e']) await d.record({ kind: 'oversize', op });
    expect((await d.recent()).map((e) => e.op)).toEqual(['e', 'd', 'c']);
    expect((await d.recent(2)).map((e) => e.op)).toEqual(['e', 'd']);
  });
  it('truncates detail to 120 characters and stores a timestamp', async () => {
    const d = new Diagnostics(await testDb(), clock);
    await d.record({ kind: 'filter_error', detail: 'x'.repeat(500) });
    const [e] = await d.recent();
    expect(e!.detail).toHaveLength(120);
    expect(e!.at).toBe('2026-12-29T09:00:00.000Z');
    expect(e!.op).toBeNull();
  });
  it('keeps counting even after events are trimmed', async () => {
    const d = new Diagnostics(await testDb(), clock, 2);
    for (let i = 0; i < 5; i++) await d.record({ kind: 'listener_error' });
    expect((await d.counters())['diag:listener_error']).toBe(5);
  });
});
```

`extension/tests/unit/summary.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { buildSummary } from '../../src/app/summary';
import { Diagnostics } from '../../src/diagnostics/diagnostics';
import { newJob, postKey } from '../../src/storage/db';
import { testDb } from '../helpers/test-db';

describe('buildSummary', () => {
  it('counts posts by status and jobs by state, and lists recent posts newest first', async () => {
    const db = await testDb();
    const base = { post: null, result_seq: 0, last_result: null, created_at: 'a' };
    await db.put('posts', { ...base, key: postKey('1'), post_id: '1', status: 'completed', updated_at: '2026-12-29T09:00:00Z' });
    await db.put('posts', { ...base, key: postKey('2'), post_id: '2', status: 'unresolved', updated_at: '2026-12-29T10:00:00Z' });
    await db.put('posts', { ...base, key: postKey('3'), post_id: '3', status: 'partial', updated_at: '2026-12-29T11:00:00Z' });
    await db.put('jobs', { ...newJob('post:1', 'post', '1', null, 0), state: 'completed' });
    await db.put('jobs', { ...newJob('media:3:a', 'media', '3', 'a', 0), state: 'failed' });
    await db.put('jobs', newJob('media:3:b', 'media', '3', 'b', 0));
    await db.put('jobs', { ...newJob('media:3:c', 'media', '3', 'c', 0), state: 'retry_wait' });

    const diag = new Diagnostics(db, () => new Date());
    await diag.record({ kind: 'sw_retry' });
    const s = await buildSummary(db, diag);

    expect(s.posts).toEqual({ unresolved: 1, in_progress: 0, completed: 1, partial: 1 });
    expect(s.jobs).toMatchObject({ completed: 1, failed: 1, queued: 1, retry_wait: 1, downloading: 0, unsupported: 0 });
    expect(s.unresolved).toBe(1);
    expect(s.unresolvedIds).toEqual(['2']);
    expect(s.failedJobs).toBe(1);
    expect(s.pendingJobs).toBe(2);
    expect(s.recent.map((r) => r.post_id)).toEqual(['3', '2', '1']);
    expect(s.counters).toEqual({ 'diag:sw_retry': 1 });
  });
  it('is all zeros for an empty database', async () => {
    const db = await testDb();
    const s = await buildSummary(db, new Diagnostics(db, () => new Date()));
    expect(s.posts).toEqual({ unresolved: 0, in_progress: 0, completed: 0, partial: 0 });
    expect(s.recent).toEqual([]);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/diagnostics.test.ts extension/tests/unit/summary.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: 実装する**

`extension/src/diagnostics/diagnostics.ts`：
```ts
import type { ArchiveDb, EventRecord } from '../storage/db';
import type { DiagnosticEvent } from './types';

const DETAIL_MAX = 120;

/** Counters plus a bounded ring buffer of events. Holds no post text, URLs or tokens. */
export class Diagnostics {
  constructor(private db: ArchiveDb, private now: () => Date, private maxEvents = 500) {}

  async record(d: DiagnosticEvent): Promise<void> {
    const tx = this.db.transaction(['counters', 'events'], 'readwrite');
    const key = `diag:${d.kind}`;
    const counters = tx.objectStore('counters');
    const cur = await counters.get(key);
    await counters.put({ key, value: (cur?.value ?? 0) + 1 });

    const events = tx.objectStore('events');
    await events.add({
      at: this.now().toISOString(),
      kind: d.kind,
      op: d.op ?? null,
      detail: d.detail ? d.detail.slice(0, DETAIL_MAX) : null,
    });
    let excess = (await events.count()) - this.maxEvents;
    let cursor = excess > 0 ? await events.openCursor() : null;
    while (cursor && excess > 0) {
      await cursor.delete();
      excess -= 1;
      cursor = await cursor.continue();
    }
    await tx.done;
  }

  async counters(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const c of await this.db.getAll('counters')) out[c.key] = c.value;
    return out;
  }

  /** Newest first. */
  async recent(limit = 50): Promise<EventRecord[]> {
    const out: EventRecord[] = [];
    let cursor = await this.db.transaction('events').store.openCursor(null, 'prev');
    while (cursor && out.length < limit) {
      out.push(cursor.value);
      cursor = await cursor.continue();
    }
    return out;
  }
}
```

`extension/src/app/summary.ts`：
```ts
import type { JobState, PostStatus } from '../archive/types';
import type { Diagnostics } from '../diagnostics/diagnostics';
import type { ArchiveDb } from '../storage/db';

export interface Summary {
  posts: Record<PostStatus, number>;
  jobs: Record<JobState, number>;
  unresolved: number;
  unresolvedIds: string[]; // up to 50, for the settings page's list of pending-resolution posts
  failedJobs: number;
  pendingJobs: number;
  recent: { post_id: string; status: PostStatus; updated_at: string }[];
  counters: Record<string, number>;
}

const POST_STATUSES: PostStatus[] = ['unresolved', 'in_progress', 'completed', 'partial'];
const JOB_STATES: JobState[] = ['queued', 'downloading', 'retry_wait', 'completed', 'failed', 'unsupported', 'cancelled'];

export async function buildSummary(db: ArchiveDb, diagnostics: Diagnostics): Promise<Summary> {
  const posts = Object.fromEntries(POST_STATUSES.map((s) => [s, 0])) as Record<PostStatus, number>;
  const jobs = Object.fromEntries(JOB_STATES.map((s) => [s, 0])) as Record<JobState, number>;
  const allPosts = await db.getAll('posts');
  for (const p of allPosts) posts[p.status] += 1;
  for (const j of await db.getAll('jobs')) jobs[j.state] += 1;
  const recent = [...allPosts]
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 10)
    .map((p) => ({ post_id: p.post_id, status: p.status, updated_at: p.updated_at }));
  return {
    posts,
    jobs,
    unresolved: posts.unresolved,
    unresolvedIds: allPosts.filter((p) => p.status === 'unresolved').map((p) => p.post_id).slice(0, 50),
    failedJobs: jobs.failed,
    pendingJobs: jobs.queued + jobs.downloading + jobs.retry_wait,
    recent,
    counters: await diagnostics.counters(),
  };
}
```

- [ ] **Step 4: 通過を確認する**

Run: `npx vitest run extension/tests/unit/diagnostics.test.ts extension/tests/unit/summary.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: コミット**

```bash
git add extension/src/diagnostics/diagnostics.ts extension/src/app/summary.ts extension/tests/unit/diagnostics.test.ts extension/tests/unit/summary.test.ts
git commit -m "Add diagnostics counters, event ring buffer and summary"
```

## Task 12: 組み立て（`app/runtime.ts`、`app/messages.ts`、`entrypoints/background.ts`）

**Files:**
- Create: `extension/src/app/messages.ts`、`extension/src/app/runtime.ts`
- Modify: `extension/entrypoints/background.ts`（Task 0 の最小版を置き換える）
- Test: `extension/tests/unit/runtime.test.ts`

**Interfaces:**
- Consumes：Task 2 の `normalizeTweet`。Task 4 の `startDetector`、`DetectorDeps`、`PostsSeenEvent`、`LikeObservedEvent`、`StreamFilter`。Task 5 の `PostCache`、`KeyValueStore`。Task 6 の `openArchiveDb`、`loadSettings`、`saveSettings`、`Settings`。Task 7 の `handleLikeObserved`、`handlePostsSeen`。Task 9 の `LocalSink`、`DownloadsApi`、`BlobUrls`。Task 10 の `createWorker`、`Worker`。Task 11 の `Diagnostics`、`buildSummary`、`Summary`。
- Produces（`messages.ts`）：`UiRequest`（`{ type: 'getSummary' } | { type: 'getSettings' } | { type: 'saveSettings'; patch: Partial<Settings> } | { type: 'retryFailed' } | { type: 'drainNow' } | { type: 'getEvents'; limit?: number }`）、`UiResponse`（`{ ok: true; data: unknown } | { ok: false; error: string }`）、`isUiRequest(x: unknown): x is UiRequest`。
- Produces（`runtime.ts`）：`AppDeps`（`{ db: ArchiveDb; session: KeyValueStore; local: KeyValueStore; sink: ArchiveSink; now(): Date }`）、`App`（`consumers(): Consumers`、`detectorDeps(createFilter): DetectorDeps`、`worker: Worker`、`handleUiRequest(req: UiRequest): Promise<UiResponse>`、`onTabRemoved(tabId: number): Promise<void>`、`onStartup(): Promise<void>`、`onAlarm(): Promise<void>`、`onDownloadChanged(): Promise<void>`、`syncAlarm(alarms: AlarmsLike): Promise<void>`）、`Consumers`（`Pick<DetectorDeps, 'onPostsSeen' | 'onLikeObserved' | 'onDiagnostic'>`）、`createApp(deps: AppDeps): App`、`AlarmsLike`（`create(name, info)`、`clear(name): Promise<boolean>`）、`ALARM_NAME = 'drain'`。

**設計メモ（実装者向け）**
- `background.ts` ではすべてのリスナーを**同期的に**トップレベルで登録する。IndexedDB を開く処理（`getApp()`）は最初のイベントで遅延初期化し、Promise を使い回す。非永続イベントページは再起動されるたびにこのファイルを再実行するため、リスナー登録を `await` の後に置かない。
- `webRequest` のリスナーは同期で `filterResponseData` を呼ぶ必要がある。`getApp()` が済むまで待つと最初のレスポンスを取り逃がすので、**検出器の配線（`startDetector`）に渡す `DetectorDeps` は、IndexedDB に依存しない部分（フィルター生成、`now`）を同期で組み立て、`onPostsSeen`／`onLikeObserved`／`onDiagnostic` だけが `getApp()` を `await` する**。
- アラームは「保留ジョブがあるときだけ」1分間隔で動かす（`syncAlarm`）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/runtime.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { ALARM_NAME, createApp, type AlarmsLike } from '../../src/app/runtime';
import { isUiRequest } from '../../src/app/messages';
import { DEFAULT_SETTINGS } from '../../src/storage/settings';
import { photoEntity, rawTweet } from '../helpers/builders';
import { FakeFilter } from '../helpers/fake-filter';
import { FakeSink } from '../helpers/fake-sink';
import { MemoryStore } from '../helpers/memory-store';
import { testDb } from '../helpers/test-db';

const ID = '2000000000000000001';

async function setup() {
  const db = await testDb();
  const sink = new FakeSink();
  const session = new MemoryStore();
  const local = new MemoryStore();
  const clock = { t: Date.parse('2026-12-29T09:00:00Z') };
  const app = createApp({ db, session, local, sink, now: () => new Date(clock.t) });
  const filters: FakeFilter[] = [];
  const deps = app.detectorDeps(() => { const f = new FakeFilter(); filters.push(f); return f; });
  return { db, sink, app, deps, filters, clock };
}

describe('createApp: end to end through the detector callbacks', () => {
  it('turns a timeline response followed by a like into saved files', async () => {
    const { app, deps, sink } = await setup();
    const node = rawTweet({ legacy: { full_text: 'hello', favorited: false, extended_entities: { media: [photoEntity('11', 'A.jpg')] } } });
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [node], seenAt: '2026-12-29T09:00:00Z' });
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls.map((c) => c.kind).sort()).toEqual(['media', 'post']);
    expect(sink.calls.find((c) => c.kind === 'post')!.path).toBe(`XArchive/posts/${ID}/post.json`);
  });

  it('records an unresolved post when the like arrives without a cached post', async () => {
    const { app, deps, sink } = await setup();
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls).toEqual([]);
    const res = await app.handleUiRequest({ type: 'getSummary' });
    expect(res).toMatchObject({ ok: true, data: { unresolved: 1 } });
  });

  it('forgets a tab\'s cached posts when the tab closes', async () => {
    const { app, deps, sink } = await setup();
    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [rawTweet({ legacy: { favorited: false } })], seenAt: '2026-12-29T09:00:00Z' });
    await app.onTabRemoved(3);
    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r1', observedAt: '2026-12-29T09:00:05Z' });
    await app.worker.drain();
    expect(sink.calls).toEqual([]);
  });

  it('records diagnostics sent by the detector', async () => {
    const { app, deps } = await setup();
    deps.onDiagnostic({ kind: 'sw_retry', op: 'FavoriteTweet' });
    await new Promise((r) => setTimeout(r, 20));
    const res = await app.handleUiRequest({ type: 'getEvents' });
    expect(res).toMatchObject({ ok: true });
    expect((res as { ok: true; data: { kind: string }[] }).data[0]!.kind).toBe('sw_retry');
  });
});

describe('createApp: UI requests', () => {
  it('reads and saves settings, validating through normalizeSettings', async () => {
    const { app } = await setup();
    expect(await app.handleUiRequest({ type: 'getSettings' })).toEqual({ ok: true, data: DEFAULT_SETTINGS });
    const res = await app.handleUiRequest({ type: 'saveSettings', patch: { autoSave: false, baseFolder: '../evil' } });
    expect(res).toEqual({ ok: true, data: { ...DEFAULT_SETTINGS, autoSave: false } });
  });
  it('retries failed jobs and reports how many', async () => {
    const { app } = await setup();
    expect(await app.handleUiRequest({ type: 'retryFailed' })).toEqual({ ok: true, data: { requeued: 0 } });
  });
  it('exposes the detector consumers without needing a filter factory', async () => {
    const { app, sink } = await setup();
    const c = app.consumers();
    await c.onLikeObserved({ postId: ID, tabId: 1, cookieStoreId: null, requestId: 'r', observedAt: '2026-12-29T09:00:05Z' });
    expect(sink.calls).toEqual([]);
    expect(typeof c.onDiagnostic).toBe('function');
    expect(typeof c.onPostsSeen).toBe('function');
  });
  it('rejects malformed requests', () => {
    expect(isUiRequest({ type: 'getSummary' })).toBe(true);
    expect(isUiRequest({ type: 'saveSettings', patch: { autoSave: false } })).toBe(true);
    expect(isUiRequest({ type: 'nope' })).toBe(false);
    expect(isUiRequest({ type: 'saveSettings' })).toBe(false);
    expect(isUiRequest(null)).toBe(false);
    expect(isUiRequest('getSummary')).toBe(false);
  });
});

describe('createApp: alarm', () => {
  const fakeAlarms = () => {
    const calls: string[] = [];
    const alarms: AlarmsLike = {
      create: (name, info) => { calls.push(`create:${name}:${info.periodInMinutes}`); },
      clear: async (name) => { calls.push(`clear:${name}`); return true; },
    };
    return { alarms, calls };
  };
  it('runs the alarm only while there is pending work', async () => {
    const { app, deps, clock } = await setup();
    const { alarms, calls } = fakeAlarms();
    await app.syncAlarm(alarms);
    expect(calls).toEqual([`clear:${ALARM_NAME}`]);

    await deps.onLikeObserved({ postId: ID, tabId: 3, cookieStoreId: 'c1', requestId: 'r', observedAt: new Date(clock.t).toISOString() });
    // unresolved posts create no jobs, so there is still nothing to run
    await app.syncAlarm(alarms);
    expect(calls.at(-1)).toBe(`clear:${ALARM_NAME}`);

    await deps.onPostsSeen({ tabId: 3, cookieStoreId: 'c1', nodes: [rawTweet({ legacy: { favorited: true } })], seenAt: new Date(clock.t).toISOString() });
    await app.syncAlarm(alarms);
    expect(calls.at(-1)).toBe(`create:${ALARM_NAME}:1`);
  });
});
```

- [ ] **Step 2: 失敗を確認する**

Run: `npx vitest run extension/tests/unit/runtime.test.ts`
Expected: FAIL（モジュールがない）

- [ ] **Step 3: UIとの通信の型を実装する**

`extension/src/app/messages.ts`：
```ts
import type { Settings } from '../storage/settings';

export type UiRequest =
  | { type: 'getSummary' }
  | { type: 'getSettings' }
  | { type: 'saveSettings'; patch: Partial<Settings> }
  | { type: 'retryFailed' }
  | { type: 'drainNow' }
  | { type: 'getEvents'; limit?: number };

export type UiResponse = { ok: true; data: unknown } | { ok: false; error: string };

const SIMPLE = new Set(['getSummary', 'getSettings', 'retryFailed', 'drainNow']);

/** Runtime check for messages arriving over runtime.onMessage. Anything else is ignored. */
export function isUiRequest(x: unknown): x is UiRequest {
  if (!x || typeof x !== 'object') return false;
  const r = x as { type?: unknown; patch?: unknown; limit?: unknown };
  if (typeof r.type !== 'string') return false;
  if (SIMPLE.has(r.type)) return true;
  if (r.type === 'saveSettings') return !!r.patch && typeof r.patch === 'object';
  if (r.type === 'getEvents') return r.limit === undefined || typeof r.limit === 'number';
  return false;
}
```

- [ ] **Step 4: 組み立てを実装する**

`extension/src/app/runtime.ts`：
```ts
import type { ArchiveSink } from '../archive/sink';
import { normalizeTweet } from '../adapters/x/normalizer';
import type { DetectorDeps } from '../adapters/x/detector';
import type { StreamFilter } from '../adapters/x/response-tap';
import type { SeenPost } from '../archive/types';
import { PostCache } from '../cache/post-cache';
import { Diagnostics } from '../diagnostics/diagnostics';
import { handleLikeObserved, handlePostsSeen, type IntakeDeps } from '../intake/intake';
import { createWorker, type Worker } from '../jobs/worker';
import type { ArchiveDb } from '../storage/db';
import type { KeyValueStore } from '../storage/kv';
import { loadSettings, saveSettings } from '../storage/settings';
import type { UiRequest, UiResponse } from './messages';
import { buildSummary } from './summary';

export const ALARM_NAME = 'drain';

export interface AlarmsLike {
  create(name: string, info: { periodInMinutes: number; delayInMinutes?: number }): void | Promise<void>;
  clear(name: string): Promise<boolean>;
}

export interface AppDeps {
  db: ArchiveDb;
  session: KeyValueStore; // browser.storage.session
  local: KeyValueStore; // browser.storage.local
  sink: ArchiveSink;
  now(): Date;
}

export type Consumers = Pick<DetectorDeps, 'onPostsSeen' | 'onLikeObserved' | 'onDiagnostic'>;

export interface App {
  worker: Worker;
  consumers(): Consumers;
  detectorDeps(createFilter: (requestId: string) => StreamFilter): DetectorDeps;
  handleUiRequest(req: UiRequest): Promise<UiResponse>;
  onTabRemoved(tabId: number): Promise<void>;
  onStartup(): Promise<void>;
  onAlarm(): Promise<void>;
  onDownloadChanged(): Promise<void>;
  syncAlarm(alarms: AlarmsLike): Promise<void>;
}

export function createApp(deps: AppDeps): App {
  const { db } = deps;
  const getSettings = () => loadSettings(deps.local);
  const cache = new PostCache(deps.session);
  const diagnostics = new Diagnostics(db, deps.now);
  const intake: IntakeDeps = { db, cache, getSettings, now: deps.now };
  const worker = createWorker({ db, sink: deps.sink, getSettings, now: () => deps.now().getTime() });

  const safe = (p: Promise<unknown>): void => {
    p.catch(() => undefined);
  };

  const consumers: Consumers = {
    onDiagnostic: (d) => safe(diagnostics.record(d)),
    async onPostsSeen(e) {
      const seen: SeenPost[] = [];
      for (const n of e.nodes) {
        const sp = normalizeTweet(n, e.seenAt);
        if (sp) seen.push(sp);
      }
      if (seen.length === 0) return;
      const resolved = await handlePostsSeen(intake, { tabId: e.tabId, cookieStoreId: e.cookieStoreId, seen });
      if (resolved > 0) safe(worker.drain());
    },
    async onLikeObserved(e) {
      const outcome = await handleLikeObserved(intake, e);
      if (outcome === 'created' || outcome === 'resolved') safe(worker.drain());
    },
  };

  return {
    worker,
    consumers: () => consumers,
    detectorDeps: (createFilter) => ({ createFilter, now: deps.now, ...consumers }),

    async handleUiRequest(req): Promise<UiResponse> {
      try {
        switch (req.type) {
          case 'getSummary':
            return { ok: true, data: await buildSummary(db, diagnostics) };
          case 'getSettings':
            return { ok: true, data: await getSettings() };
          case 'saveSettings':
            return { ok: true, data: await saveSettings(deps.local, req.patch) };
          case 'retryFailed': {
            const requeued = await worker.retryFailed();
            safe(worker.drain());
            return { ok: true, data: { requeued } };
          }
          case 'drainNow':
            await worker.drain();
            return { ok: true, data: null };
          case 'getEvents':
            return { ok: true, data: await diagnostics.recent(req.limit ?? 50) };
        }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : 'error' };
      }
    },

    onTabRemoved: (tabId) => cache.removeTab(tabId),
    onStartup: () => worker.drain(),
    onAlarm: () => worker.drain(),
    onDownloadChanged: () => worker.drain(),

    async syncAlarm(alarms) {
      if (await worker.hasPendingWork()) await alarms.create(ALARM_NAME, { periodInMinutes: 1, delayInMinutes: 1 });
      else await alarms.clear(ALARM_NAME);
    },
  };
}
```

- [ ] **Step 5: 通過を確認する**

Run: `npx vitest run extension/tests/unit/runtime.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。`saveSettings` の結果が `baseFolder: '../evil'` を無効として既定値に戻していること（テストで確認済み）。

- [ ] **Step 6: `background.ts` を実装する**

`extension/entrypoints/background.ts`（置き換える）：
```ts
import { startDetector } from '../src/adapters/x/detector';
import type { StreamFilter } from '../src/adapters/x/response-tap';
import { createApp, type App } from '../src/app/runtime';
import { isUiRequest } from '../src/app/messages';
import { LocalSink } from '../src/archive/local-sink';
import { openArchiveDb } from '../src/storage/db';

export default defineBackground(() => {
  // Event-page rule: every listener is registered synchronously, at the top level, on every start.
  let appPromise: Promise<App> | null = null;
  const getApp = (): Promise<App> => {
    appPromise ??= openArchiveDb().then((db) =>
      createApp({
        db,
        session: browser.storage.session,
        local: browser.storage.local,
        sink: new LocalSink(
          {
            download: (o) => browser.downloads.download(o),
            search: (q) => browser.downloads.search(q),
          },
          { create: (b) => URL.createObjectURL(b), revoke: (u) => URL.revokeObjectURL(u) },
        ),
        now: () => new Date(),
      }),
    );
    return appPromise;
  };

  // The filter must be created synchronously inside onBeforeRequest, so it cannot wait for IndexedDB.
  // Only the consumers (onPostsSeen / onLikeObserved / onDiagnostic) await the app.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const wr = browser.webRequest as any;
  startDetector(
    {
      createFilter: (requestId) => wr.filterResponseData(requestId) as StreamFilter,
      now: () => new Date(),
      onPostsSeen: async (e) => (await getApp()).consumers().onPostsSeen(e),
      onLikeObserved: async (e) => (await getApp()).consumers().onLikeObserved(e),
      onDiagnostic: (d) => {
        void getApp().then((a) => a.consumers().onDiagnostic(d)).catch(() => undefined);
      },
    },
    wr,
  );

  const afterWork = async (a: App): Promise<void> => {
    await a.syncAlarm(browser.alarms);
  };

  browser.runtime.onStartup.addListener(() => {
    void getApp().then(async (a) => { await a.onStartup(); await afterWork(a); });
  });
  browser.runtime.onInstalled.addListener(() => {
    void getApp().then(async (a) => { await a.onStartup(); await afterWork(a); });
  });
  browser.tabs.onRemoved.addListener((tabId) => {
    void getApp().then((a) => a.onTabRemoved(tabId));
  });
  browser.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name !== 'drain') return;
    void getApp().then(async (a) => { await a.onAlarm(); await afterWork(a); });
  });
  browser.downloads.onChanged.addListener((delta) => {
    if (!delta.state && !delta.error) return;
    void getApp().then(async (a) => { await a.onDownloadChanged(); await afterWork(a); });
  });
  browser.runtime.onMessage.addListener((msg: unknown) => {
    if (!isUiRequest(msg)) return undefined;
    return getApp().then(async (a) => {
      const res = await a.handleUiRequest(msg);
      await afterWork(a);
      return res;
    });
  });
});
```

- [ ] **Step 7: ビルドして確認する**

Run: `npm run typecheck && npm test && npm run build`
Expected: 型エラーなし、全テストPASS、ビルド成功（`.output/firefox-mv3/background.js` ができる）。

- [ ] **Step 8: コミット**

```bash
git add extension/src/app extension/entrypoints/background.ts extension/tests/unit/runtime.test.ts
git commit -m "Wire app runtime and background listeners"
```

## Task 13: ポップアップとオプション画面（`app/ui-model.ts`、`app/client.ts`、`entrypoints/popup`、`entrypoints/options`）

**Files:**
- Create: `extension/src/app/ui-model.ts`、`extension/src/app/client.ts`
- Create: `extension/entrypoints/popup/index.html`、`extension/entrypoints/popup/main.ts`
- Create: `extension/entrypoints/options/index.html`、`extension/entrypoints/options/main.ts`
- Test: `extension/tests/unit/ui-model.test.ts`

**Interfaces:**
- Consumes：Task 11 の `Summary`。Task 12 の `UiRequest`、`UiResponse`。Task 6 の `Settings`。
- Produces（`ui-model.ts`）：`SummaryRow`（`{ label: string; value: string; tone: 'normal' | 'warn' }`）、`summaryRows(s: Summary): SummaryRow[]`、`eventLine(e: { at: string; kind: string; op: string | null; detail: string | null }): string`。DOM に依存しない純粋関数で、画面の文言をここに集める。
- Produces（`client.ts`）：`request<T>(req: UiRequest): Promise<T>`（`browser.runtime.sendMessage` を呼び、`ok: false` なら例外を投げる）。

**セキュリティ規則：** 画面への挿入は `textContent`／`value`／`checked` のみ。`innerHTML` を使わない。投稿本文は画面に出さない（ID・状態・件数だけ）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/ui-model.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import type { Summary } from '../../src/app/summary';
import { eventLine, summaryRows } from '../../src/app/ui-model';

const base = (): Summary => ({
  posts: { unresolved: 0, in_progress: 0, completed: 0, partial: 0 },
  jobs: { queued: 0, downloading: 0, retry_wait: 0, completed: 0, failed: 0, unsupported: 0, cancelled: 0 },
  unresolved: 0, unresolvedIds: [], failedJobs: 0, pendingJobs: 0, recent: [], counters: {},
});

describe('summaryRows', () => {
  it('shows waiting, running, succeeded, failed, unresolved and unsupported counts', () => {
    const s = base();
    s.posts = { unresolved: 2, in_progress: 1, completed: 5, partial: 3 };
    s.jobs = { ...s.jobs, queued: 3, retry_wait: 1, downloading: 2, failed: 1, unsupported: 4 };
    const rows = summaryRows(s);
    const get = (label: string) => rows.find((r) => r.label === label)!;
    expect(get('保存済み')).toEqual({ label: '保存済み', value: '5', tone: 'normal' });
    expect(get('待機')).toEqual({ label: '待機', value: '4', tone: 'normal' });
    expect(get('処理中')).toEqual({ label: '処理中', value: '2', tone: 'normal' });
    expect(get('失敗したジョブ')).toEqual({ label: '失敗したジョブ', value: '1', tone: 'warn' });
    expect(get('一部のみ保存').tone).toBe('warn');
    expect(get('保留（本文を取得できなかった）')).toEqual({ label: '保留（本文を取得できなかった）', value: '2', tone: 'warn' });
    expect(get('未対応（HLSのみ・設定で除外など）')).toEqual({ label: '未対応（HLSのみ・設定で除外など）', value: '4', tone: 'normal' });
  });
  it('does not warn when everything is zero', () => {
    expect(summaryRows(base()).every((r) => r.tone === 'normal')).toBe(true);
  });
});

describe('eventLine', () => {
  it('formats an event without post text', () => {
    expect(eventLine({ at: '2026-12-29T09:00:00.000Z', kind: 'sw_retry', op: 'FavoriteTweet', detail: 'ServiceWorker fallback redirection' }))
      .toBe('2026-12-29T09:00:00.000Z sw_retry FavoriteTweet ServiceWorker fallback redirection');
    expect(eventLine({ at: 'T', kind: 'oversize', op: null, detail: null })).toBe('T oversize');
  });
});
```

- [ ] **Step 2: 失敗を確認し、純粋ロジックを実装する**

Run: `npx vitest run extension/tests/unit/ui-model.test.ts`
Expected: FAIL（モジュールがない）

`extension/src/app/ui-model.ts`：
```ts
import type { Summary } from './summary';

export interface SummaryRow {
  label: string;
  value: string;
  tone: 'normal' | 'warn';
}

export function summaryRows(s: Summary): SummaryRow[] {
  const row = (label: string, n: number, warnIfPositive = false): SummaryRow => ({
    label, value: String(n), tone: warnIfPositive && n > 0 ? 'warn' : 'normal',
  });
  return [
    row('保存済み', s.posts.completed),
    row('保存中', s.posts.in_progress),
    row('一部のみ保存', s.posts.partial, true),
    row('保留（本文を取得できなかった）', s.posts.unresolved, true),
    row('待機', s.jobs.queued + s.jobs.retry_wait),
    row('処理中', s.jobs.downloading),
    row('失敗したジョブ', s.failedJobs, true),
    row('未対応（HLSのみ・設定で除外など）', s.jobs.unsupported),
  ];
}

export function eventLine(e: { at: string; kind: string; op: string | null; detail: string | null }): string {
  return [e.at, e.kind, e.op, e.detail].filter((x): x is string => !!x).join(' ');
}
```

Run: `npx vitest run extension/tests/unit/ui-model.test.ts && npm run typecheck`
Expected: PASS

- [ ] **Step 3: 通信クライアントを実装する**

`extension/src/app/client.ts`：
```ts
import type { UiRequest, UiResponse } from './messages';

export async function request<T>(req: UiRequest): Promise<T> {
  const res = (await browser.runtime.sendMessage(req)) as UiResponse | undefined;
  if (!res) throw new Error('no response from background');
  if (!res.ok) throw new Error(res.error);
  return res.data as T;
}
```

- [ ] **Step 4: ポップアップを実装する**

`extension/entrypoints/popup/index.html`：
```html
<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>X Like Archive</title>
    <style>
      body { font: 13px system-ui, sans-serif; min-width: 280px; margin: 0; padding: 12px; }
      h1 { font-size: 14px; margin: 0 0 8px; }
      dl { display: grid; grid-template-columns: 1fr auto; gap: 4px 12px; margin: 8px 0; }
      dd { margin: 0; text-align: right; font-variant-numeric: tabular-nums; }
      .warn { color: #b45309; font-weight: 600; }
      .row { display: flex; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
      #msg { margin-top: 8px; min-height: 1.2em; color: #555; }
    </style>
  </head>
  <body>
    <h1>X Like Archive</h1>
    <label><input type="checkbox" id="autoSave" /> 新しいいいねを自動保存する</label>
    <dl id="summary"></dl>
    <div class="row">
      <button id="retry" type="button">失敗を再試行</button>
      <button id="drain" type="button">今すぐ実行</button>
      <button id="options" type="button">設定・診断</button>
    </div>
    <div id="msg" role="status"></div>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`extension/entrypoints/popup/main.ts`：
```ts
import { request } from '../../src/app/client';
import type { Summary } from '../../src/app/summary';
import { summaryRows } from '../../src/app/ui-model';
import type { Settings } from '../../src/storage/settings';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const msg = (t: string): void => {
  $('msg').textContent = t;
};

async function refresh(): Promise<void> {
  const [summary, settings] = await Promise.all([
    request<Summary>({ type: 'getSummary' }),
    request<Settings>({ type: 'getSettings' }),
  ]);
  $<HTMLInputElement>('autoSave').checked = settings.autoSave;
  const dl = $('summary');
  dl.replaceChildren();
  for (const r of summaryRows(summary)) {
    const dt = document.createElement('dt');
    dt.textContent = r.label;
    const dd = document.createElement('dd');
    dd.textContent = r.value;
    if (r.tone === 'warn') dd.className = 'warn';
    dl.append(dt, dd);
  }
}

const guard = (fn: () => Promise<void>) => () => {
  fn().catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
};

$('autoSave').addEventListener('change', guard(async () => {
  await request({ type: 'saveSettings', patch: { autoSave: $<HTMLInputElement>('autoSave').checked } });
  msg('設定を保存しました');
}));
$('retry').addEventListener('click', guard(async () => {
  const r = await request<{ requeued: number }>({ type: 'retryFailed' });
  msg(`${r.requeued} 件を再試行に回しました`);
  await refresh();
}));
$('drain').addEventListener('click', guard(async () => {
  await request({ type: 'drainNow' });
  msg('実行しました');
  await refresh();
}));
$('options').addEventListener('click', () => {
  void browser.runtime.openOptionsPage();
});

guard(refresh)();
```

- [ ] **Step 5: オプション画面を実装する**

`extension/entrypoints/options/index.html`：
```html
<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <title>X Like Archive 設定</title>
    <meta name="manifest.open_in_tab" content="true" />
    <style>
      body { font: 14px system-ui, sans-serif; max-width: 640px; margin: 24px auto; padding: 0 16px; }
      fieldset { margin: 16px 0; }
      label { display: block; margin: 6px 0; }
      pre { background: #f4f4f4; padding: 8px; overflow: auto; max-height: 280px; font-size: 12px; }
      #msg { min-height: 1.2em; color: #555; }
    </style>
  </head>
  <body>
    <h1>X Like Archive 設定</h1>
    <form id="form">
      <fieldset>
        <legend>保存</legend>
        <label><input type="checkbox" id="autoSave" /> 新しいいいねを自動保存する</label>
        <label><input type="checkbox" id="saveImages" /> 画像を保存する</label>
        <label><input type="checkbox" id="saveVideos" /> 動画・GIFを保存する</label>
        <label><input type="checkbox" id="saveTextOnly" /> メディアのない投稿も保存する</label>
      </fieldset>
      <fieldset>
        <legend>保存先と同時実行</legend>
        <label>保存先フォルダー（ダウンロードフォルダーからの相対パス）
          <input type="text" id="baseFolder" />
        </label>
        <label>同時ダウンロード数（1〜4）
          <input type="number" id="concurrency" min="1" max="4" />
        </label>
      </fieldset>
      <button type="submit">保存</button>
    </form>
    <div id="msg" role="status"></div>
    <h2>保留中の投稿</h2>
    <p>いいねは観測できたが、本文を取得できなかった投稿のID。タイムラインなどで再表示されると自動で保存されます。</p>
    <pre id="unresolved"></pre>
    <button id="retry" type="button">失敗したジョブを再試行</button>
    <h2>診断</h2>
    <p>通信の観測で起きたイベント（本文は含まない）。</p>
    <button id="reload" type="button">更新</button>
    <pre id="events"></pre>
    <script type="module" src="./main.ts"></script>
  </body>
</html>
```

`extension/entrypoints/options/main.ts`：
```ts
import { request } from '../../src/app/client';
import type { Summary } from '../../src/app/summary';
import { eventLine } from '../../src/app/ui-model';
import type { EventRecord } from '../../src/storage/db';
import type { Settings } from '../../src/storage/settings';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const msg = (t: string): void => {
  $('msg').textContent = t;
};
const BOOLS = ['autoSave', 'saveImages', 'saveVideos', 'saveTextOnly'] as const;

function fill(s: Settings): void {
  for (const k of BOOLS) $<HTMLInputElement>(k).checked = s[k];
  $<HTMLInputElement>('baseFolder').value = s.baseFolder;
  $<HTMLInputElement>('concurrency').value = String(s.concurrency);
}

async function loadUnresolved(): Promise<void> {
  const s = await request<Summary>({ type: 'getSummary' });
  $('unresolved').textContent = s.unresolvedIds.length > 0 ? s.unresolvedIds.join('\n') : '（なし）';
}

async function loadEvents(): Promise<void> {
  const events = await request<EventRecord[]>({ type: 'getEvents', limit: 100 });
  $('events').textContent = events.map(eventLine).join('\n');
}

$('form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  const patch: Partial<Settings> = {
    baseFolder: $<HTMLInputElement>('baseFolder').value,
    concurrency: Number($<HTMLInputElement>('concurrency').value),
  };
  for (const k of BOOLS) patch[k] = $<HTMLInputElement>(k).checked;
  request<Settings>({ type: 'saveSettings', patch })
    .then((saved) => {
      fill(saved); // shows what was actually accepted (invalid values fall back to defaults)
      msg('保存しました');
    })
    .catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});
$('reload').addEventListener('click', () => {
  Promise.all([loadEvents(), loadUnresolved()]).catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});
$('retry').addEventListener('click', () => {
  request<{ requeued: number }>({ type: 'retryFailed' })
    .then((r) => msg(`${r.requeued} 件を再試行に回しました`))
    .catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
});

request<Settings>({ type: 'getSettings' }).then(fill).catch((e: unknown) => msg(e instanceof Error ? e.message : 'error'));
loadEvents().catch(() => undefined);
loadUnresolved().catch(() => undefined);
```

- [ ] **Step 6: 確認する**

Run: `npm run typecheck && npm test && npm run build`
Expected: 型エラーなし、全テストPASS。ビルド成功し、`.output/firefox-mv3/manifest.json` に `action.default_popup` と `options_ui`（`open_in_tab: true`）が入る。

```bash
node -e "const m=JSON.parse(require('fs').readFileSync('.output/firefox-mv3/manifest.json','utf8'));console.log(JSON.stringify(m.action),JSON.stringify(m.options_ui))"
```
Expected: ポップアップとオプションのパスが出力される。

- [ ] **Step 7: コミット**

```bash
git add extension/src/app/ui-model.ts extension/src/app/client.ts extension/entrypoints extension/tests/unit/ui-model.test.ts
git commit -m "Add popup and options pages"
```

## Task 14: フィクスチャの匿名化（`scripts/anonymize-lib.ts`、`scripts/anonymize-fixture.ts`）

**目的：** 実際のXのレスポンス（DevToolsで保存したJSON）から、構造だけを残した匿名フィクスチャを作り、`normalizer` を実データの形で検証する。生データは `raw-captures/`（`.gitignore` 済み）に置き、コミットしない。

**Files:**
- Create: `scripts/anonymize-lib.ts`、`scripts/anonymize-fixture.ts`
- Create: `extension/tests/fixtures/.gitkeep`
- Test: `extension/tests/unit/anonymize.test.ts`、`extension/tests/unit/fixtures.test.ts`
- Modify: `package.json`（`anonymize` スクリプトを追加）

**Interfaces:**
- Consumes：Task 2 の `extractTweetNodes`、`normalizeTweet`、`RawNode`。
- Produces（`anonymize-lib.ts`）：`AnonymizeResult`（`{ output: { data: { fixture_nodes: RawNode[] } }; originals: string[]; syntheticIds: string[] }`）、`anonymizeResponse(json: unknown): AnonymizeResult`、`findLeaks(outputText: string, originals: string[], syntheticIds: string[]): string[]`（見つかった漏えいの**種類**を返す。値そのものは返さない）。
- 方針：許可リスト（allowlist）方式。投稿ノードごとに、必要な項目だけを新しいオブジェクトへ写し、ID・名前・本文・URLは決定的な合成値に置き換える。許可リストにない項目（認証情報、`user_id_str`、`source`、`views` など）は**落ちる**。入れ子の `TweetWithVisibilityResults` などの構造は保持しないため、その形は Task 2 の合成テストで担保する。
- 合成値：ハッシュタグは `topic<n>`（元の値と偶然一致して漏えい判定を誤らせないよう、短い接頭辞にしない）、投稿ID `2000000000000000001+n`、利用者ID `900000000000000001+n`、メディアID `3000000000000000001+n`、`screen_name` は `user_<n>`、`name` は `User <n>`、本文は `sample text <n>`、リンクは `https://example.com/<n>`、画像は `https://pbs.twimg.com/media/MEDIA<n>.jpg`、動画は `https://video.twimg.com/ext_tw_video/<n>/vid/avc1/1280x720/V<n>.mp4`。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/anonymize.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { anonymizeResponse, findLeaks } from '../../../scripts/anonymize-lib';
import { extractTweetNodes } from '../../src/adapters/x/extractor';
import { normalizeTweet } from '../../src/adapters/x/normalizer';
import { photoEntity, rawTweet, videoEntity } from '../helpers/builders';

const REAL = {
  id: '1876543210987654321',
  user: '1234509876543210',
  screen: 'real_person_x',
  name: 'Real Person',
  text: 'a very private sentence',
  url: 'https://private.example.org/secret/path',
  mediaFile: 'RealMediaFileAbC123.jpg',
};

const realTweet = () =>
  rawTweet({
    rest_id: REAL.id,
    core: { user_results: { result: { rest_id: REAL.user, legacy: { screen_name: REAL.screen, name: REAL.name, location: 'Tokyo' } } } },
    legacy: {
      full_text: REAL.text,
      created_at: 'Tue Dec 29 09:00:00 +0000 2026',
      favorited: true,
      user_id_str: REAL.user,
      entities: { hashtags: [{ text: 'tag1' }], urls: [{ expanded_url: REAL.url }] },
      extended_entities: {
        media: [
          photoEntity('5550001112223334445', REAL.mediaFile),
          videoEntity('5550001112223334446', [
            { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/9/pl/real.m3u8' },
            { content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/9/vid/avc1/1280x720/realvideo.mp4', bitrate: 950000 },
          ]),
        ],
      },
    },
    auth_token: 'SECRET_TOKEN_VALUE',
    source: '<a href="https://x.com">Twitter Web App</a>',
  });
const wrap = () => ({ data: { home: { items: [{ content: { itemContent: { tweet_results: { result: realTweet() } } } }] } } });

describe('anonymizeResponse', () => {
  it('removes every identifying value and every non-allowlisted field', () => {
    const { output, originals, syntheticIds } = anonymizeResponse(wrap());
    const text = JSON.stringify(output);
    for (const v of [REAL.id, REAL.user, REAL.screen, REAL.name, REAL.text, 'private.example.org', REAL.mediaFile, 'realvideo', 'Tokyo', 'SECRET_TOKEN_VALUE', 'Twitter Web App', 'user_id_str']) {
      expect(text).not.toContain(v);
    }
    expect(findLeaks(text, originals, syntheticIds)).toEqual([]);
  });
  it('keeps a shape that the normalizer still understands', () => {
    const { output } = anonymizeResponse(wrap());
    const nodes = extractTweetNodes(output);
    expect(nodes).toHaveLength(1);
    const sp = normalizeTweet(nodes[0]!, '2026-12-29T09:01:00Z')!;
    expect(sp.post.post_id).toBe('2000000000000000001');
    expect(sp.post.author.username).toBe('user_1');
    expect(sp.post.text).toBe('sample text 1');
    expect(sp.favorited).toBe(true);
    expect(sp.post.media.map((m) => m.type)).toEqual(['photo', 'video']);
    expect(sp.post.media[0]!.source_url).toContain('https://pbs.twimg.com/media/MEDIA1.jpg');
    expect(sp.post.media[1]!.source_url).toMatch(/^https:\/\/video\.twimg\.com\/ext_tw_video\/\d+\/vid\/avc1\/1280x720\/V\d+\.mp4$/);
  });
  it('is deterministic and maps one real id to one synthetic id', () => {
    const a = anonymizeResponse(wrap());
    const b = anonymizeResponse(wrap());
    expect(JSON.stringify(a.output)).toBe(JSON.stringify(b.output));
  });
  it('returns nothing but an empty list for a response without tweets', () => {
    expect(anonymizeResponse({ data: { viewer: {} } }).output.data.fixture_nodes).toEqual([]);
  });
});

describe('findLeaks', () => {
  it('flags an original value that survived, without echoing it', () => {
    const leaks = findLeaks('{"x":"real_person_x"}', ['real_person_x'], []);
    expect(leaks).toEqual(['original_value']);
  });
  it('flags a long digit run that is not a synthetic id', () => {
    expect(findLeaks('{"id":"1876543210987654321"}', [], ['2000000000000000001'])).toEqual(['unknown_long_number']);
    expect(findLeaks('{"id":"2000000000000000001"}', [], ['2000000000000000001'])).toEqual([]);
  });
  it('flags credential-looking strings', () => {
    expect(findLeaks('{"h":"Bearer abc"}', [], [])).toEqual(['credential_marker']);
    expect(findLeaks('{"h":"ct0=abc"}', [], [])).toEqual(['credential_marker']);
    expect(findLeaks('{"h":"auth_token"}', [], [])).toEqual(['credential_marker']);
  });
  it('ignores very short originals that would match by chance', () => {
    expect(findLeaks('{"a":"ab"}', ['ab'], [])).toEqual([]);
  });
});
```

`extension/tests/unit/fixtures.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractTweetNodes } from '../../src/adapters/x/extractor';
import { normalizeTweet } from '../../src/adapters/x/normalizer';
import { findLeaks } from '../../../scripts/anonymize-lib';

const DIR = join(__dirname, '..', 'fixtures');
const files = readdirSync(DIR).filter((f) => f.endsWith('.json'));

describe('anonymized fixtures', () => {
  it('scans the fixtures directory', () => {
    expect(Array.isArray(files)).toBe(true);
  });
  for (const f of files) {
    describe(f, () => {
      const text = readFileSync(join(DIR, f), 'utf8');
      it('contains no long non-synthetic numbers or credential markers', () => {
        const syn = new Set(text.match(/\b(2000|9000|3000)\d{12,}\b/g) ?? []);
        expect(findLeaks(text, [], [...syn])).toEqual([]);
      });
      it('normalizes into at least one post with a synthetic id', () => {
        const nodes = extractTweetNodes(JSON.parse(text));
        const posts = nodes.map((n) => normalizeTweet(n, '2026-12-29T09:00:00Z')).filter((p) => p !== null);
        expect(posts.length).toBeGreaterThan(0);
        for (const p of posts) expect(p!.post.post_id).toMatch(/^2000\d{15}$/);
      });
    });
  }
});
```

- [ ] **Step 2: フィクスチャ置き場を作り、失敗を確認する**

```bash
mkdir -p extension/tests/fixtures && touch extension/tests/fixtures/.gitkeep
npx vitest run extension/tests/unit/anonymize.test.ts extension/tests/unit/fixtures.test.ts
```
Expected: FAIL（`scripts/anonymize-lib` がない）

- [ ] **Step 3: ライブラリを実装する**

`scripts/anonymize-lib.ts`：
```ts
import { extractTweetNodes, type RawNode } from '../extension/src/adapters/x/extractor';

export interface AnonymizeResult {
  output: { data: { fixture_nodes: RawNode[] } };
  originals: string[]; // real values seen in the input (for the leak check only; never written)
  syntheticIds: string[];
}

const POST_BASE = 2000000000000000000n;
const USER_BASE = 900000000000000000n;
const MEDIA_BASE = 3000000000000000000n;

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Hands out stable synthetic values: the same real value always maps to the same synthetic one. */
class Alias {
  private m = new Map<string, number>();
  constructor(private originals: Set<string>) {}
  n(real: string): number {
    this.originals.add(real);
    if (!this.m.has(real)) this.m.set(real, this.m.size + 1);
    return this.m.get(real)!;
  }
}

export function anonymizeResponse(json: unknown): AnonymizeResult {
  const originals = new Set<string>();
  const synthetic = new Set<string>();
  const posts = new Alias(originals);
  const users = new Alias(originals);
  const medias = new Alias(originals);
  const names = new Alias(originals);
  const texts = new Alias(originals);
  const links = new Alias(originals);
  const files = new Alias(originals);
  const tags = new Alias(originals);

  const postId = (r: string): string => {
    const v = String(POST_BASE + BigInt(posts.n(r)));
    synthetic.add(v);
    return v;
  };
  const userId = (r: string): string => {
    const v = String(USER_BASE + BigInt(users.n(r)));
    synthetic.add(v);
    return v;
  };
  const mediaId = (r: string): string => {
    const v = String(MEDIA_BASE + BigInt(medias.n(r)));
    synthetic.add(v);
    return v;
  };

  function project(node: RawNode, depth = 0): RawNode {
    const out: RawNode = {};
    const id = str(node.rest_id);
    if (id) out.rest_id = postId(id);

    const u: RawNode | undefined = node.core?.user_results?.result;
    if (u) {
      const sn = str(u.legacy?.screen_name) ?? str(u.core?.screen_name);
      const nm = str(u.legacy?.name) ?? str(u.core?.name);
      out.core = {
        user_results: {
          result: {
            ...(str(u.rest_id) ? { rest_id: userId(u.rest_id) } : {}),
            legacy: {
              ...(sn ? { screen_name: `user_${names.n(sn)}` } : {}),
              ...(nm ? { name: `User ${names.n(nm)}` } : {}),
            },
          },
        },
      };
    }

    const l: RawNode = node.legacy ?? {};
    const legacy: RawNode = {};
    const ft = str(l.full_text);
    if (ft) legacy.full_text = `sample text ${texts.n(ft)}`;
    if (str(l.created_at)) legacy.created_at = l.created_at;
    if (typeof l.favorited === 'boolean') legacy.favorited = l.favorited;
    const qid = str(l.quoted_status_id_str);
    if (qid) legacy.quoted_status_id_str = postId(qid);

    const entities: RawNode = {};
    if (Array.isArray(l.entities?.hashtags)) {
      entities.hashtags = l.entities.hashtags
        .map((h: RawNode) => str(h?.text))
        .filter((t: string | null): t is string => t !== null)
        .map((t: string) => ({ text: `topic${tags.n(t)}` }));
    }
    if (Array.isArray(l.entities?.urls)) {
      entities.urls = l.entities.urls
        .map((x: RawNode) => str(x?.expanded_url))
        .filter((x: string | null): x is string => x !== null)
        .map((x: string) => ({ expanded_url: `https://example.com/${links.n(x)}` }));
    }
    if (Object.keys(entities).length > 0) legacy.entities = entities;

    const rawMedia: RawNode[] | undefined = Array.isArray(l.extended_entities?.media)
      ? l.extended_entities.media
      : Array.isArray(l.entities?.media)
        ? l.entities.media
        : undefined;
    if (rawMedia) {
      legacy.extended_entities = {
        media: rawMedia
          .filter((m) => m && typeof m === 'object')
          .map((m) => {
            const mid = str(m.id_str);
            const synId = mid ? mediaId(mid) : undefined;
            const n = mid ? medias.n(mid) : 0;
            const o: RawNode = { ...(synId ? { id_str: synId } : {}), type: m.type };
            const thumb = str(m.media_url_https);
            if (thumb) o.media_url_https = `https://pbs.twimg.com/media/MEDIA${files.n(thumb)}.jpg`;
            if (Array.isArray(m.video_info?.variants)) {
              o.video_info = {
                variants: m.video_info.variants.map((v: RawNode) => {
                  const url = str(v?.url);
                  const ct = str(v?.content_type);
                  const synUrl =
                    ct === 'video/mp4'
                      ? `https://video.twimg.com/ext_tw_video/${n}/vid/avc1/1280x720/V${files.n(url ?? '')}.mp4`
                      : `https://video.twimg.com/ext_tw_video/${n}/pl/P${files.n(url ?? '')}.m3u8`;
                  return { content_type: ct, url: synUrl, ...(typeof v.bitrate === 'number' ? { bitrate: v.bitrate } : {}) };
                }),
              };
            }
            return o;
          }),
      };
    }
    if (Object.keys(legacy).length > 0) out.legacy = legacy;

    const note = node.note_tweet?.note_tweet_results?.result;
    if (str(note?.text)) out.note_tweet = { note_tweet_results: { result: { text: `sample long text ${texts.n(note.text)}` } } };

    const q: RawNode | undefined = node.quoted_status_result?.result;
    const qNode: RawNode | undefined = q?.tweet ?? q;
    if (qNode && depth < 1) out.quoted_status_result = { result: project(qNode, depth + 1) };

    return out;
  }

  const nodes = extractTweetNodes(json).map((n) => project(n));
  return {
    output: { data: { fixture_nodes: nodes } },
    originals: [...originals].filter((o) => o.length >= 4),
    syntheticIds: [...synthetic],
  };
}

const CREDENTIAL = /(bearer\s|ct0=|auth_token|x-csrf|authorization|cookie)/i;

/** Returns the kinds of leak found (never the leaked value itself). */
export function findLeaks(outputText: string, originals: string[], syntheticIds: string[]): string[] {
  const found = new Set<string>();
  for (const o of originals) {
    if (o.length >= 4 && outputText.includes(o)) found.add('original_value');
  }
  const allowed = new Set(syntheticIds);
  for (const m of outputText.match(/\d{15,}/g) ?? []) {
    if (!allowed.has(m)) found.add('unknown_long_number');
  }
  if (CREDENTIAL.test(outputText)) found.add('credential_marker');
  return [...found];
}
```

注意：`quoted_status_id_str` と引用先ノードの `rest_id` は同じ実IDなので、`Alias` により同じ合成IDになる（引用関係が保たれる）。

- [ ] **Step 4: CLI を実装し、通ることを確認する**

`scripts/anonymize-fixture.ts`：
```ts
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { anonymizeResponse, findLeaks } from './anonymize-lib';

const FIXTURE_DIR = resolve('extension', 'tests', 'fixtures');

function main(): number {
  const [input, name] = process.argv.slice(2);
  if (!input || !name) {
    console.error('usage: npm run anonymize -- <raw-captures/response.json> <fixture-name>');
    return 2;
  }
  const out = resolve(FIXTURE_DIR, `${basename(name, '.json')}.json`);
  if (!out.startsWith(FIXTURE_DIR + sep)) {
    console.error('refusing to write outside the fixtures directory');
    return 2;
  }
  const { output, originals, syntheticIds } = anonymizeResponse(JSON.parse(readFileSync(resolve(input), 'utf8')));
  const text = JSON.stringify(output, null, 2);
  const leaks = findLeaks(text, originals, syntheticIds);
  if (leaks.length > 0) {
    console.error(`leak check failed: ${leaks.join(', ')}. Nothing was written.`);
    return 1;
  }
  if (output.data.fixture_nodes.length === 0) {
    console.error('no tweet nodes found in the input. Nothing was written.');
    return 1;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, text + '\n');
  console.log(`wrote ${out} (${output.data.fixture_nodes.length} nodes)`); // counts only, no content
  return 0;
}

process.exit(main());
```

`package.json` の `scripts` に `"anonymize": "tsx scripts/anonymize-fixture.ts"` を追加する。

Run: `npx vitest run extension/tests/unit/anonymize.test.ts extension/tests/unit/fixtures.test.ts && npm run typecheck`
Expected: すべてPASS、型エラーなし。

- [ ] **Step 5: 実データのフィクスチャを作る（手作業）**

1. Firefox の DevTools（ネットワーク）で、`HomeTimeline`、`TweetDetail`、メディア付き投稿を含むレスポンスを選び、「レスポンスを保存」で `raw-captures/<名前>.json` に保存する（`raw-captures/` は `.gitignore` 済み。**コミットしない**）。
2. 実行：`npm run anonymize -- raw-captures/<名前>.json <フィクスチャ名>`
3. `leak check failed` が出た場合はファイルは書かれない。原因（許可リストの漏れではなく、実値が残っている箇所）を調べ、`anonymize-lib.ts` を直してテストを足してからやり直す。
4. 生成した `extension/tests/fixtures/<フィクスチャ名>.json` を目視で確認し（実在のアカウント名・本文が無いこと）、`npm test` を通す。

Run: `npm test`
Expected: フィクスチャ用のテストが追加され、すべてPASS。

- [ ] **Step 6: コミット**

```bash
git status --short   # raw-captures/ が出ていないこと
git add scripts extension/tests/unit/anonymize.test.ts extension/tests/unit/fixtures.test.ts extension/tests/fixtures package.json
git commit -m "Add fixture anonymizer with allowlist projection and leak check"
```

## Task 15: マニフェストの検証、DownloadError の照合、受け入れ手順（`scripts/manifest-check.ts`、`docs/acceptance-phase1.md`）

**Files:**
- Create: `scripts/manifest-check.ts`、`scripts/verify-manifest.ts`
- Create: `docs/acceptance-phase1.md`
- Modify: `package.json`（`verify:manifest` を追加）、`extension/src/jobs/errors.ts`（MDNとの照合結果で必要なら）
- Test: `extension/tests/unit/manifest.test.ts`

**Interfaces:**
- Produces（`manifest-check.ts`）：`EXPECTED_PERMISSIONS`、`EXPECTED_HOSTS`、`checkManifest(m: Record<string, unknown>): string[]`（違反の説明の配列。空なら適合）。

- [ ] **Step 1: 失敗するテストを書く**

`extension/tests/unit/manifest.test.ts`：
```ts
import { describe, it, expect } from 'vitest';
import { checkManifest } from '../../../scripts/manifest-check';

const good = () => ({
  manifest_version: 3,
  permissions: ['webRequest', 'webRequestBlocking', 'webRequestFilterResponse', 'downloads', 'storage', 'alarms'],
  host_permissions: ['*://x.com/*', '*://twitter.com/*', '*://pbs.twimg.com/*', '*://video.twimg.com/*'],
  incognito: 'not_allowed',
  browser_specific_settings: { gecko: { id: 'x-like-archive@onodai145.example', strict_min_version: '128.0' } },
});

describe('checkManifest', () => {
  it('accepts the expected manifest', () => {
    expect(checkManifest(good())).toEqual([]);
  });
  it('rejects extra or missing permissions', () => {
    expect(checkManifest({ ...good(), permissions: [...good().permissions, 'tabs'] })).toEqual([expect.stringContaining('permissions')]);
    expect(checkManifest({ ...good(), permissions: ['storage'] })).toEqual([expect.stringContaining('permissions')]);
  });
  it('rejects broad or extra host permissions', () => {
    expect(checkManifest({ ...good(), host_permissions: ['<all_urls>'] })).toEqual([expect.stringContaining('host_permissions')]);
    expect(checkManifest({ ...good(), host_permissions: [...good().host_permissions, '*://api.x.com/*'] })).toEqual([expect.stringContaining('host_permissions')]);
  });
  it('requires incognito to be not_allowed and forbids content scripts', () => {
    expect(checkManifest({ ...good(), incognito: undefined })).toEqual([expect.stringContaining('incognito')]);
    expect(checkManifest({ ...good(), content_scripts: [{}] })).toEqual([expect.stringContaining('content_scripts')]);
  });
  it('requires manifest v3 and a gecko id', () => {
    expect(checkManifest({ ...good(), manifest_version: 2 })).toEqual([expect.stringContaining('manifest_version')]);
    expect(checkManifest({ ...good(), browser_specific_settings: {} })).toEqual([expect.stringContaining('gecko')]);
  });
});
```

- [ ] **Step 2: 失敗を確認し、実装する**

Run: `npx vitest run extension/tests/unit/manifest.test.ts`
Expected: FAIL（モジュールがない）

`scripts/manifest-check.ts`：
```ts
export const EXPECTED_PERMISSIONS = ['alarms', 'downloads', 'storage', 'webRequest', 'webRequestBlocking', 'webRequestFilterResponse'];
export const EXPECTED_HOSTS = ['*://pbs.twimg.com/*', '*://twitter.com/*', '*://video.twimg.com/*', '*://x.com/*'];

const sameSet = (a: unknown, b: string[]): boolean =>
  Array.isArray(a) && JSON.stringify([...a].map(String).sort()) === JSON.stringify([...b].sort());

export function checkManifest(m: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (m.manifest_version !== 3) problems.push('manifest_version must be 3');
  if (!sameSet(m.permissions, EXPECTED_PERMISSIONS)) {
    problems.push(`permissions must be exactly: ${EXPECTED_PERMISSIONS.join(', ')}`);
  }
  if (!sameSet(m.host_permissions, EXPECTED_HOSTS)) {
    problems.push(`host_permissions must be exactly: ${EXPECTED_HOSTS.join(', ')}`);
  }
  if (m.incognito !== 'not_allowed') problems.push('incognito must be "not_allowed"');
  if (m.content_scripts !== undefined) problems.push('content_scripts must not be declared');
  const gecko = (m.browser_specific_settings as { gecko?: { id?: unknown } } | undefined)?.gecko;
  if (typeof gecko?.id !== 'string') problems.push('browser_specific_settings.gecko.id is required');
  return problems;
}
```

`scripts/verify-manifest.ts`：
```ts
import { readFileSync } from 'node:fs';
import { checkManifest } from './manifest-check';

const path = process.argv[2] ?? '.output/firefox-mv3/manifest.json';
const problems = checkManifest(JSON.parse(readFileSync(path, 'utf8')));
if (problems.length > 0) {
  console.error(problems.map((p) => `- ${p}`).join('\n'));
  process.exit(1);
}
console.log('manifest OK');
```

`package.json` の `scripts` に `"verify:manifest": "tsx scripts/verify-manifest.ts"` を追加する。

Run: `npx vitest run extension/tests/unit/manifest.test.ts && npm run typecheck && npm run build && npm run verify:manifest`
Expected: テストPASS、`manifest OK`。

- [ ] **Step 3: `DownloadError` の一覧を公式ドキュメントと照合する**

`extension/src/jobs/errors.ts` のコメントにあるMDNのページ（`downloads` の `InterruptReason`）を開き、公式に載っている値を一覧にする。次を確認する：
1. `PERMANENT` に入れた値がすべて公式に存在するか（存在しない値は削除する）。
2. 公式の値のうち、再試行しても直らないもの（権限・サーバー拒否・ディスク・ファイル名・ユーザーによる取消）が `PERMANENT` に入っているか。ネットワーク系・サーバー側の一時障害・クラッシュ系は入れない（一時的として再試行する）。
3. 変更した場合は `extension/tests/unit/jobs-core.test.ts` の `it.each` の一覧も同じ内容に更新する。公式の一覧を確認できなかった値は、確認できなかったことをコミット前に利用者へ報告し、`transient`（再試行上限で止まる側）のままにする。

Run: `npx vitest run extension/tests/unit/jobs-core.test.ts`
Expected: PASS

- [ ] **Step 4: 受け入れ手順を書く**

`docs/acceptance-phase1.md`：
````markdown
# フェーズ1 受け入れ手順

目的：実際のFirefox・実際のXで、フェーズ1の受け入れ条件（スペック §11）を確認する。自動テストでは確認できない項目だけを扱う。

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

## B. 取り消しと重複

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| B1 | A1の投稿のいいねを取り消す | ファイルは削除されない。新しいジョブも作られない | |
| B2 | 同じ投稿にもう一度いいねする | ジョブが重複せず、再ダウンロードされない（ポップアップの件数が増えない） | |
| B3 | 同じファイル名が既に存在する状態で保存される場合（B2の前にジョブを再実行するなど） | `conflictAction: uniquify` により上書きされず `(1)` が付く。`result` 側の `local_path` が実際の名前になる | |

## C. 取りこぼしと保留

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| C1 | 拡張機能を読み込む**前**に表示していたタブで、画面を再読み込みせずにいいねする | 保留（`unresolved`）として記録される。ポップアップの「保留」が増える | |
| C2 | C1の投稿をタイムラインなどで再表示する（いいね済みとして表示される） | 自動で解決し、保存が始まる | |
| C3 | 5分以上前に読み込んだ投稿にいいねする | キャッシュ期限切れで保留になる場合がある。保留になったら診断に `seenBefore` 相当の情報が残らないことも確認する | |

## D. 再起動と失敗

| # | 手順 | 期待結果 | 結果 |
|---|------|----------|------|
| D1 | 大きい動画のダウンロード中に、拡張機能を「再読み込み」する | 再開後、重複せずに完了する（`downloads.search` による復元） | |
| D2 | ネットワークを切ってから動画にいいねする | 再試行待ちになり、30秒・2分・10分の間隔で再試行し、上限後は `failed`。接続を戻して「失敗を再試行」で完了する | |
| D3 | 拡張機能の「調査」でバックグラウンドを停止し、すぐいいねする | イベントページが起動し、通常どおり保存される | |
| D4 | 通信を遮断した状態でいいねする（Xがエラーを返す） | 保存が発生しない | |
| D5 | 複数のダウンロードを待機させた状態で、自動保存をオフにする | 処理中のキューは最後まで完了する。オフの間の新しいいいねは保存されない | |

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

## 結果の扱い

- 不合格の項目は、再現手順と診断（本文を含まない）を記録し、`docs/poc-findings.md` の「未確認事項」に追記するか、修正タスクを起こす。
- PoCで未確認だった項目：`uniquify` の挙動（B3）、GIF保存（A4）、URLを含む投稿の `entities`（A8）、キャッシュ期限切れ（C3）、GraphQLエラー本文、HLSのみの動画、ページの破損確認（E3）、再起動後の復元（D1）、`favorited` の意味（C2）。
````

- [ ] **Step 5: 全体を確認してコミットする**

Run: `npm run typecheck && npm test && npm run build && npm run verify:manifest`
Expected: 型エラーなし、全テストPASS、ビルド成功、`manifest OK`。

```bash
git add scripts/manifest-check.ts scripts/verify-manifest.ts extension/tests/unit/manifest.test.ts extension/src/jobs docs/acceptance-phase1.md package.json
git commit -m "Add manifest verification and phase 1 acceptance checklist"
```

## 完了後

- 受け入れ手順（`docs/acceptance-phase1.md`）を実機で実施し、結果を記録する。
- `superpowers:finishing-a-development-branch` で統合方法を決める。**リモートへのプッシュは、利用者が明示的に指示するまで行わない。**

