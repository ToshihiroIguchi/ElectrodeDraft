import type { Doc, Entity } from '../core/types';
import { ensureLayers, newDoc, spaceEntities, withEntities } from '../core/doc';

interface Snapshot {
  doc: Doc;
  space: string | null;
}
const LIMIT = 200;
const KEY = 'electrodedraft.session.v1';

/** Application state. The document is immutable, so undo only keeps references. */
export class Store {
  doc: Doc = newDoc();
  /** Block being edited, or null for model space. */
  space: string | null = null;
  selection = new Set<Entity>();
  layer = 'PATTERN';
  fileName = 'untitled';
  /** Number of the loaded drawing; changes whenever another one is opened. */
  drawing = 0;
  /** Ghost copy of the pattern shifted like the next printed sheet, or null. */
  ghost: { dx: number; dy: number } | null = null;
  private past: Snapshot[] = [];
  private future: Snapshot[] = [];
  private listeners: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** False once a change could not be stored in the browser. */
  saved = true;

  get entities(): Entity[] {
    return spaceEntities(this.doc, this.space);
  }
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }
  changed(): void {
    for (const fn of this.listeners) fn();
  }

  commit(doc: Doc, selection: Iterable<Entity> = []): void {
    this.past.push({ doc: this.doc, space: this.space });
    if (this.past.length > LIMIT) this.past.shift();
    this.future = [];
    this.doc = doc;
    this.settle(selection);
  }
  private settle(selection: Iterable<Entity> = []): void {
    if (this.space !== null && !this.doc.blocks[this.space]) this.space = null;
    if (!this.doc.layers.some((l) => l.name === this.layer)) this.layer = this.doc.layers[0]!.name;
    const have = new Set(this.entities);
    this.selection = new Set([...selection].filter((e) => have.has(e)));
    this.autosave();
    this.changed();
  }
  /** Replace the entities of the current space. */
  setEntities(entities: Entity[], selection: Iterable<Entity> = [], doc = this.doc): void {
    this.commit(withEntities(doc, this.space, entities), selection);
  }
  add(entities: Entity[], select = true, doc = this.doc): void {
    const ready = ensureLayers(doc, entities.map((e) => e.layer));
    this.setEntities([...spaceEntities(ready, this.space), ...entities], select ? entities : [], ready);
  }
  /** Swap entities in place, keeping the drawing order. */
  replace(map: Map<Entity, Entity[]>, doc = this.doc): void {
    const next = spaceEntities(doc, this.space).flatMap((e) => map.get(e) ?? [e]);
    this.setEntities(next, [...map.values()].flat(), doc);
  }

  load(doc: Doc, fileName: string): void {
    this.space = null;
    this.ghost = null;
    this.past = [];
    this.future = [];
    this.fileName = fileName;
    this.drawing++;
    this.doc = doc;
    this.layer = doc.layers.some((l) => l.name === 'PATTERN') ? 'PATTERN' : doc.layers[0]!.name;
    this.settle();
  }
  enter(space: string | null): void {
    this.space = space;
    this.selection = new Set();
    this.changed();
  }
  private step(from: Snapshot[], to: Snapshot[]): boolean {
    const s = from.pop();
    if (!s) return false;
    to.push({ doc: this.doc, space: this.space });
    this.doc = s.doc;
    this.space = s.space;
    this.settle();
    return true;
  }
  undo(): boolean {
    return this.step(this.past, this.future);
  }
  redo(): boolean {
    return this.step(this.future, this.past);
  }
  get canUndo(): boolean {
    return this.past.length > 0;
  }
  get canRedo(): boolean {
    return this.future.length > 0;
  }

  private autosave(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 400);
  }
  flush(): void {
    clearTimeout(this.timer);
    try {
      localStorage.setItem(KEY, JSON.stringify({ fileName: this.fileName, doc: this.doc }));
      this.saved = true;
    } catch {
      // Too large for browser storage, or storage is blocked.
      this.saved = false;
      try {
        localStorage.removeItem(KEY);
      } catch {
        /* storage unavailable */
      }
    }
  }
  restore(): boolean {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { fileName: string; doc: Doc } | null;
      if (!s || !Array.isArray(s.doc.layers) || !s.doc.layers.length || !Array.isArray(s.doc.entities) || !s.doc.blocks) return false;
      if (!s.doc.entities.length && !Object.keys(s.doc.blocks).length) return false;
      this.load(s.doc, s.fileName);
      return true;
    } catch {
      return false;
    }
  }
}
