import type { Doc } from '../core/types';
import { newDoc } from '../core/doc';
import type { Store } from './store';

const DB = 'electrodedraft.autosave';
/** Saved drawings by revision number. The highest one counts; a save deletes the older ones. */
const TABLE = 'drawings';
const DELAY = 400;

interface Saved {
  fileName: string;
  doc: Doc;
}
type State =
  | 'ok'
  /** The browser could not store the drawing. */
  | 'failed'
  /** Another tab has saved a different drawing, so this tab has stopped saving. */
  | 'conflict'
  /** The saved drawing could not be loaded. It is kept until the user replaces it. */
  | 'unreadable';

const hasContent = (doc: Doc | null): boolean => doc !== null && (doc.entities.length > 0 || Object.keys(doc.blocks).length > 0);

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(TABLE);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Keeps the drawing in browser storage. All tabs share one saved drawing. */
export class Session {
  state: State = 'ok';
  /** Document held by the browser storage, or null when another tab has replaced it. */
  private stored: Doc | null;
  /** Revision this tab has read or written last; 0 if none. */
  private revision = 0;
  private writing = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Kept open, so that a save while the page is closing can start at once. */
  private db: IDBDatabase | null = null;
  private channel = new BroadcastChannel(DB);

  constructor(private store: Store, private onState: () => void = () => {}) {
    this.stored = store.doc;
    store.onChange(() => this.schedule());
    this.channel.onmessage = () => void this.check();
  }
  /** True while closing the tab would lose the drawing or changes to it. */
  get unsaved(): boolean {
    return this.store.doc !== this.stored;
  }
  /** Saving would destroy a drawing that this tab does not hold. */
  private get blocked(): boolean {
    return this.state === 'conflict' || this.state === 'unreadable';
  }
  private setState(state: State): void {
    if (state === this.state) return;
    this.state = state;
    this.onState();
  }
  private setConflict(): void {
    // The drawing this tab had loaded or saved is no longer in the storage.
    if (hasContent(this.stored)) this.stored = null;
    clearTimeout(this.timer);
    this.setState('conflict');
  }
  private schedule(): void {
    if (!this.unsaved || this.blocked) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.save(), DELAY);
  }

  // ---- database ------------------------------------------------------------
  /** Starts synchronously when the database is already open. */
  private async begin(mode: IDBTransactionMode): Promise<IDBTransaction> {
    if (this.db) {
      try {
        return this.db.transaction(TABLE, mode);
      } catch {
        this.db = null; // The browser has closed the connection.
      }
    }
    const db = await openDb();
    db.onclose = db.onversionchange = () => {
      db.close();
      if (this.db === db) this.db = null;
    };
    this.db = db;
    return db.transaction(TABLE, mode);
  }
  private async latest(): Promise<{ revision: number; saved: Saved | null }> {
    const tx = await this.begin('readonly');
    return new Promise((resolve, reject) => {
      const r = tx.objectStore(TABLE).openCursor(null, 'prev');
      r.onsuccess = () => resolve(r.result ? { revision: r.result.key as number, saved: r.result.value as Saved } : { revision: 0, saved: null });
      r.onerror = () => reject(r.error);
    });
  }
  private async latestRevision(): Promise<number> {
    const tx = await this.begin('readonly');
    return new Promise((resolve, reject) => {
      const r = tx.objectStore(TABLE).openKeyCursor(null, 'prev');
      r.onsuccess = () => resolve((r.result?.key as number | undefined) ?? 0);
      r.onerror = () => reject(r.error);
    });
  }
  /**
   * Store the drawing as `revision`. Returns false if another tab has stored that revision or a
   * later one. All requests are issued at once, because a closing page gets no more callbacks.
   */
  private async write(saved: Saved, revision: number): Promise<boolean> {
    const tx = await this.begin('readwrite');
    return new Promise((resolve, reject) => {
      const table = tx.objectStore(TABLE);
      table.add(saved, revision);
      table.delete(IDBKeyRange.upperBound(revision, true));
      const last = table.openKeyCursor(null, 'prev');
      let latest = true;
      last.onsuccess = () => (latest = last.result?.key === revision);
      tx.oncomplete = () => resolve(latest);
      tx.onabort = () => {
        if (tx.error?.name === 'ConstraintError') resolve(false);
        else reject(tx.error);
      };
      tx.commit();
    });
  }

  // ---- saving and loading --------------------------------------------------
  /** Save now. `force` replaces the drawing that blocks saving. */
  async save(force = false): Promise<void> {
    clearTimeout(this.timer);
    if (this.writing || (!force && (!this.unsaved || this.blocked))) return;
    this.writing = true;
    const { doc, fileName } = this.store;
    try {
      const revision = (force ? await this.latestRevision() : this.revision) + 1;
      if (await this.write({ fileName, doc }, revision)) {
        this.stored = doc;
        this.revision = revision;
        this.channel.postMessage(revision);
        this.setState('ok');
      } else this.setConflict();
    } catch {
      // Storage is full or blocked. The previous save is kept; the next change tries again.
      this.setState('failed');
    } finally {
      this.writing = false;
    }
    // The drawing may have changed while it was being written.
    if (this.store.doc !== doc) this.schedule();
  }
  /** Another tab has saved: find out whether it replaced what this tab knows. */
  private async check(): Promise<void> {
    try {
      const revision = await this.latestRevision();
      if (revision !== 0 && revision !== this.revision) this.setConflict();
    } catch {
      /* the next save reports it */
    }
  }

  /** Load the saved drawing. Returns false if there is none or it cannot be loaded. */
  async restore(): Promise<boolean> {
    const { store } = this;
    const before = store.doc;
    let revision = 0;
    let saved: Saved | null = null;
    try {
      ({ revision, saved } = await this.latest());
    } catch {
      /* storage unavailable: the first save reports it */
    }
    // Something was drawn in the meantime. The saved drawing then shows up as a conflict.
    if (!saved || store.doc !== before) return false;
    try {
      if (hasContent(saved.doc)) store.load(saved.doc, saved.fileName);
    } catch {
      store.load(newDoc(), 'untitled');
      this.stored = store.doc;
      this.setState('unreadable');
      return false;
    }
    this.revision = revision;
    if (store.doc === before) return false;
    this.stored = store.doc;
    return true;
  }
  close(): void {
    clearTimeout(this.timer);
    this.channel.close();
    this.db?.close();
  }
}
