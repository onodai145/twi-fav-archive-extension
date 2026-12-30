import { openArchiveDb, type ArchiveDb } from '../../src/storage/db';

/** A fresh, isolated database per call. */
export function testDb(): Promise<ArchiveDb> {
  return openArchiveDb(`test-${crypto.randomUUID()}`);
}
