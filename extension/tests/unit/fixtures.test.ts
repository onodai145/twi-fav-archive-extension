/// <reference types="node" />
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
        // Real post ids can start with "2000", so match the exact synthetic shape (base + small n).
        const syn = new Set(text.match(/\b(?:[23]0{12}\d{6}|90{11}\d{6})\b/g) ?? []);
        expect(findLeaks(text, [], [...syn])).toEqual([]);
      });
      it('normalizes into at least one post with a synthetic id', () => {
        const nodes = extractTweetNodes(JSON.parse(text));
        const posts = nodes.map((n) => normalizeTweet(n, '2026-12-29T09:00:00Z')).filter((p) => p !== null);
        expect(posts.length).toBeGreaterThan(0);
        for (const p of posts) expect(p!.post.post_id).toMatch(/^20{12}\d{6}$/);
      });
    });
  }
});
