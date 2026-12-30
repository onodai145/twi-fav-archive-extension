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
  it('counts sw_retry without letting it push other events out of the buffer', async () => {
    const d = new Diagnostics(await testDb(), clock);
    await d.record({ kind: 'unknown_like_op', op: 'CreateLikeV2' });
    for (let i = 0; i < 600; i++) await d.record({ kind: 'sw_retry', op: 'HomeTimeline' });
    expect((await d.recent()).map((e) => e.kind)).toEqual(['unknown_like_op']);
    expect(await d.counters()).toEqual({ 'diag:unknown_like_op': 1, 'diag:sw_retry': 600 });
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
