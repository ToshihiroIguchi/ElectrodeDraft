import { IDBFactory, IDBKeyRange, IDBObjectStore, IDBTransaction } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entity } from '../src/core/types';
import { newDoc } from '../src/core/doc';
import { Session } from '../src/ui/session';
import { Store } from '../src/ui/store';

const line = (x: number): Entity => ({ type: 'line', layer: 'PATTERN', p1: { x: 0, y: 0 }, p2: { x, y: 0 } });
let tabs: Session[] = [];

async function tab(store = new Store()): Promise<{ store: Store; session: Session; restored: boolean }> {
  const session = new Session(store);
  tabs.push(session);
  return { store, session, restored: await session.restore() };
}
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('IDBKeyRange', IDBKeyRange);
});
afterEach(() => {
  for (const s of tabs) s.close();
  tabs = [];
  vi.unstubAllGlobals();
});

describe('session', () => {
  it('saves after a change and restores the drawing', async () => {
    const a = await tab();
    expect(a.restored).toBe(false);
    expect(a.session.unsaved).toBe(false);
    a.store.add([line(1)]);
    expect(a.session.unsaved).toBe(true);
    await vi.waitFor(() => expect(a.session.unsaved).toBe(false), 3000);
    const b = await tab();
    expect(b.restored).toBe(true);
    expect(b.store.doc).toEqual(a.store.doc);
    expect(b.session.unsaved).toBe(false);
  });

  it('does not overwrite the drawing saved by another tab', async () => {
    const a = await tab();
    const b = await tab();
    a.store.add([line(1)]);
    await a.session.save();
    b.store.add([line(2)]);
    await b.session.save();
    expect(b.session.state).toBe('conflict');
    expect(b.session.unsaved).toBe(true);
    expect((await tab()).store.entities).toEqual([line(1)]);

    await b.session.save(true);
    expect(b.session.state).toBe('ok');
    expect((await tab()).store.entities).toEqual([line(2)]);
    await vi.waitFor(() => expect(a.session.state).toBe('conflict'));
    expect(a.session.unsaved).toBe(true);
  });

  it('warns an unedited tab without asking before it closes', async () => {
    const a = await tab();
    const b = await tab();
    a.store.add([line(1)]);
    await a.session.save();
    await vi.waitFor(() => expect(b.session.state).toBe('conflict'));
    expect(b.session.unsaved).toBe(false);
    expect(a.session.state).toBe('ok');
  });

  it('keeps the previous save when storing fails, and recovers', async () => {
    const a = await tab();
    a.store.add([line(1)]);
    await a.session.save();
    const full = vi.spyOn(IDBObjectStore.prototype, 'add').mockImplementation(() => { throw new Error('full'); });
    a.store.add([line(2)]);
    await a.session.save();
    expect(a.session.state).toBe('failed');
    expect(a.session.unsaved).toBe(true);
    full.mockRestore();
    expect((await tab()).store.entities).toEqual([line(1)]);
    await a.session.save();
    expect(a.session.state).toBe('ok');
  });

  it('treats a restored drawing as unsaved once another tab has replaced it', async () => {
    const first = await tab();
    first.store.add([line(1)]);
    await first.session.save();
    const a = await tab();
    const b = await tab();
    b.store.load(newDoc(), 'untitled');
    await b.session.save();
    expect(b.session.state).toBe('ok');
    await vi.waitFor(() => expect(a.session.state).toBe('conflict'));
    expect(a.store.entities).toEqual([line(1)]);
    expect(a.session.unsaved).toBe(true);
    await a.session.save(true);
    expect((await tab()).store.entities).toEqual([line(1)]);
  });

  it('detects a conflict several revisions later', async () => {
    const a = await tab();
    const b = await tab();
    for (const x of [1, 2, 3]) {
      a.store.add([line(x)]);
      await a.session.save();
    }
    b.store.add([line(9)]);
    // Call the write directly: this tab may not have heard from the other one.
    b.session.state = 'ok';
    await b.session.save();
    expect(b.session.state).toBe('conflict');
    expect((await tab()).store.entities).toHaveLength(3);
  });

  it('issues the whole write at once when the database is open', async () => {
    const a = await tab();
    a.store.add([line(1)]);
    const commit = vi.spyOn(IDBTransaction.prototype, 'commit');
    void a.session.save();
    // Microtasks only: no event of the database has been handled yet.
    for (let i = 0; i < 5; i++) await Promise.resolve();
    expect(commit).toHaveBeenCalledTimes(1);
    commit.mockRestore();
  });

  it('keeps a saved drawing that cannot be loaded', async () => {
    const a = await tab();
    a.store.add([line(1)]);
    await a.session.save();
    const broken = new Store();
    broken.onChange(() => {
      if (broken.fileName !== 'untitled' || broken.entities.some((e) => e.type === 'line' && e.p2.x === 1)) throw new Error('bad');
    });
    const b = await tab(broken);
    expect(b.restored).toBe(false);
    expect(b.session.state).toBe('unreadable');
    expect(b.session.unsaved).toBe(false);
    b.store.add([line(2)]);
    await b.session.save();
    expect((await tab()).store.entities).toEqual([line(1)]);
    await b.session.save(true);
    expect(b.session.state).toBe('ok');
    expect((await tab()).store.entities).toEqual([line(2)]);
  });
});
