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
