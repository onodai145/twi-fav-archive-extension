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
