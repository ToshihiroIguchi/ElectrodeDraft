import type { Box, Entity, Pt } from '../core/types';
import { bounds, extents, findSnap, hit, touchesBox, type Snap } from '../core/entity';
import { boxInside, polar, rad, translation } from '../core/geom';
import { ensureLayers } from '../core/doc';
import { SceneRenderer, View, drawGrid } from './renderer';
import type { Store } from './store';
import type { Reply, Request, Tool, ToolContext } from './tools';
import { message } from './dialog';

export const ACCENT = '#ff9d5c';

/** Parse "x,y", "@dx,dy", "@r<angle" or a plain number. */
export function parseInput(text: string, base: Pt | undefined, cursor: Pt, number: boolean): Reply | undefined {
  const s = text.trim().replace(/\s+/g, '');
  const num = '([-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)';
  let m = new RegExp(`^(@?)${num},${num}$`).exec(s);
  const o = base ?? { x: 0, y: 0 };
  if (m) {
    const p = { x: Number(m[2]), y: Number(m[3]) };
    return m[1] ? { x: o.x + p.x, y: o.y + p.y } : p;
  }
  m = new RegExp(`^(@?)${num}<${num}$`).exec(s);
  if (m) return polar(m[1] ? o : { x: 0, y: 0 }, Number(m[2]), rad(Number(m[3])));
  m = new RegExp(`^${num}$`).exec(s);
  if (!m) return undefined;
  const v = Number(m[1]);
  if (number) return v;
  if (!base) return undefined;
  const d = Math.hypot(cursor.x - base.x, cursor.y - base.y);
  if (!d) return undefined;
  return { x: base.x + ((cursor.x - base.x) / d) * v, y: base.y + ((cursor.y - base.y) / d) * v };
}

/** Drawing area: rendering, navigation, selection, snapping and the running tool. */
export class CanvasView {
  readonly view = new View();
  snapOn = true;
  gridSnap = false;
  ortho = false;
  gridStep = 0.1;
  cursor: Pt = { x: 0, y: 0 };
  onCursor: (p: Pt) => void = () => undefined;
  onPrompt: (text: string) => void = () => undefined;
  onStatus: (text: string, problem?: boolean) => void = () => undefined;
  onTool: (name: string | null) => void = () => undefined;

  private scene: HTMLCanvasElement;
  private overlay: HTMLCanvasElement;
  private sceneDirty = true;
  private frame = 0;
  private snap: Snap | null = null;
  private tool: { name: string; run: (c: ToolContext) => Tool; gen: Tool; req: Request } | null = null;
  private last: { name: string; run: (c: ToolContext) => Tool } | null = null;
  private drag: { from: Pt; to: Pt; add: boolean } | null = null;
  private pan: Pt | null = null;
  private screen: Pt | null = null;
  private touches = new Map<number, Pt>();

  constructor(
    private readonly host: HTMLElement,
    private readonly store: Store,
  ) {
    this.scene = document.createElement('canvas');
    this.overlay = document.createElement('canvas');
    this.overlay.tabIndex = 0;
    this.overlay.setAttribute('aria-label', 'Drawing area');
    host.append(this.scene, this.overlay);
    new ResizeObserver(() => this.resize()).observe(host);
    this.bind();
    this.resize();
  }

  private resize(): void {
    const r = this.host.getBoundingClientRect();
    const d = window.devicePixelRatio || 1;
    this.view.w = Math.max(1, r.width);
    this.view.h = Math.max(1, r.height);
    for (const c of [this.scene, this.overlay]) {
      c.width = Math.round(this.view.w * d);
      c.height = Math.round(this.view.h * d);
    }
    this.redraw();
  }
  redraw(): void {
    this.sceneDirty = true;
    this.refresh();
  }
  private refresh(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  }
  zoomExtents(): void {
    this.view.fit(extents(this.store.doc, this.store.entities));
    this.redraw();
  }
  focus(): void {
    this.overlay.focus({ preventScroll: true });
  }

  private begin(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
    const ctx = canvas.getContext('2d')!;
    const d = canvas.width / this.view.w;
    ctx.setTransform(d, 0, 0, d, 0, 0);
    ctx.clearRect(0, 0, this.view.w, this.view.h);
    return ctx;
  }
  /** Draw now; used by the animation frame and by tests. */
  paint(): void {
    const { store, view } = this;
    if (this.sceneDirty) {
      this.sceneDirty = false;
      const ctx = this.begin(this.scene);
      drawGrid(ctx, view);
      if (store.ghost) {
        const style = { color: '#4cc3d9', fillAlpha: 0.3, width: 1 };
        new SceneRenderer(ctx, store.doc, view, style).draw(store.entities, translation(store.ghost.dx, store.ghost.dy));
      }
      new SceneRenderer(ctx, store.doc, view, { fillAlpha: 0.45, width: 1 }).draw(store.entities);
      if (store.selection.size)
        new SceneRenderer(ctx, store.doc, view, { color: ACCENT, fillAlpha: 0.35, width: 2 }).draw([...store.selection]);
    }
    const ctx = this.begin(this.overlay);
    const req = this.tool?.req;
    if (req?.kind === 'point') {
      if (req.base) {
        const a = view.toScreen(req.base);
        const b = view.toScreen(this.cursor);
        ctx.strokeStyle = '#6b7783';
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      if (req.preview && this.screen) {
        const doc = ensureLayers(store.doc, ['NOTES']);
        new SceneRenderer(ctx, doc, view, { color: ACCENT, fillAlpha: 0.2, width: 1.25 }).draw(req.preview(this.cursor));
      }
      if (this.screen) this.crosshair(ctx);
    }
    if (this.drag) {
      const { from, to } = this.drag;
      const crossing = to.x < from.x;
      ctx.fillStyle = crossing ? 'rgba(76,195,217,.14)' : 'rgba(255,157,92,.14)';
      ctx.strokeStyle = crossing ? '#4cc3d9' : ACCENT;
      ctx.setLineDash(crossing ? [5, 4] : []);
      ctx.fillRect(from.x, from.y, to.x - from.x, to.y - from.y);
      ctx.strokeRect(from.x + 0.5, from.y + 0.5, to.x - from.x, to.y - from.y);
      ctx.setLineDash([]);
    }
  }
  private crosshair(ctx: CanvasRenderingContext2D): void {
    const p = this.view.toScreen(this.cursor);
    ctx.strokeStyle = '#8b97a3';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(p.x - 18, p.y);
    ctx.lineTo(p.x + 18, p.y);
    ctx.moveTo(p.x, p.y - 18);
    ctx.lineTo(p.x, p.y + 18);
    ctx.stroke();
    if (!this.snap) return;
    ctx.strokeStyle = '#7ee0a1';
    ctx.lineWidth = 2;
    ctx.beginPath();
    if (this.snap.kind === 'center') ctx.arc(p.x, p.y, 6, 0, 7);
    else if (this.snap.kind === 'mid') {
      ctx.moveTo(p.x, p.y - 7);
      ctx.lineTo(p.x + 7, p.y + 5);
      ctx.lineTo(p.x - 7, p.y + 5);
      ctx.closePath();
    } else ctx.rect(p.x - 6, p.y - 6, 12, 12);
    ctx.stroke();
    ctx.lineWidth = 1;
  }

  // ---- tools -------------------------------------------------------------
  start(name: string, run: (c: ToolContext) => Tool): void {
    this.cancel();
    const gen = run({ store: this.store, status: (t) => this.onStatus(t) });
    this.last = { name, run };
    this.onTool(name);
    this.onStatus('');
    this.advance(name, run, gen, null);
  }
  private advance(name: string, run: (c: ToolContext) => Tool, gen: Tool, reply: Reply): void {
    try {
      const r = gen.next(reply);
      if (!r.done) {
        this.tool = { name, run, gen, req: r.value };
        this.onPrompt(r.value.prompt);
        this.refresh();
        return;
      }
    } catch (e) {
      this.onStatus(message(e), true);
    }
    this.end();
  }
  private end(): void {
    this.tool = null;
    this.snap = null;
    this.onTool(null);
    this.onPrompt('');
    this.refresh();
  }
  cancel(): void {
    this.tool?.gen.return();
    this.end();
  }
  get busy(): boolean {
    return this.tool !== null;
  }
  answer(reply: Reply): void {
    const t = this.tool;
    if (t) this.advance(t.name, t.run, t.gen, reply);
  }
  /** Enter key: finish the running tool step or repeat the last tool. */
  enter(): void {
    if (this.tool) this.answer(null);
    else if (this.last) this.start(this.last.name, this.last.run);
  }
  /** Returns false when the text is not valid input for the current step. */
  type(text: string): boolean {
    const req = this.tool?.req;
    if (!req || req.kind !== 'point') return false;
    const zero = req.zero && /^[-+]?0*\.?0+$/.test(text.trim());
    const r = zero ? 0 : parseInput(text, req.base, this.cursor, !!req.number);
    if (r === undefined) return false;
    this.answer(r);
    return true;
  }

  // ---- input -------------------------------------------------------------
  private locate(s: Pt): Pt {
    let p = this.view.toWorld(s);
    this.snap = null;
    const req = this.tool?.req;
    if (req?.kind !== 'point') return p;
    if (this.snapOn) {
      this.snap = findSnap(this.store.doc, this.store.entities, p, 11 / this.view.zoom);
      if (this.snap) return this.snap.p;
    }
    if (this.gridSnap && this.gridStep > 0) {
      const g = this.gridStep;
      p = { x: Number((Math.round(p.x / g) * g).toFixed(9)), y: Number((Math.round(p.y / g) * g).toFixed(9)) };
    }
    if (this.ortho && req.base) {
      const b = req.base;
      p = Math.abs(p.x - b.x) >= Math.abs(p.y - b.y) ? { x: p.x, y: b.y } : { x: b.x, y: p.y };
    }
    return p;
  }
  private pick(s: Pt, add: boolean): void {
    const { store } = this;
    const p = this.view.toWorld(s);
    const tol = 6 / this.view.zoom;
    const usable = this.usable();
    let found: Entity | undefined;
    for (let i = store.entities.length - 1; i >= 0 && !found; i--) {
      const e = store.entities[i]!;
      if (usable(e) && hit(store.doc, e, p, tol)) found = e;
    }
    const next = new Set(add ? store.selection : []);
    if (found) {
      if (add && next.has(found)) next.delete(found);
      else next.add(found);
    }
    store.selection = next;
    store.changed();
  }
  private usable(): (e: Entity) => boolean {
    const off = new Set(this.store.doc.layers.filter((l) => !l.visible || l.locked).map((l) => l.name));
    return (e) => !off.has(e.layer);
  }
  selectAll(): void {
    this.store.selection = new Set(this.store.entities.filter(this.usable()));
    this.store.changed();
  }
  private pickBox(from: Pt, to: Pt, add: boolean): void {
    const { store } = this;
    const a = this.view.toWorld(from);
    const b = this.view.toWorld(to);
    const box: Box = { x0: Math.min(a.x, b.x), y0: Math.min(a.y, b.y), x1: Math.max(a.x, b.x), y1: Math.max(a.y, b.y) };
    const crossing = to.x < from.x;
    const usable = this.usable();
    const found = store.entities.filter(
      (e) => usable(e) && (crossing ? touchesBox(store.doc, e, box) : boxInside(bounds(store.doc.blocks, e), box)),
    );
    store.selection = new Set([...(add ? store.selection : []), ...found]);
    store.changed();
  }

  private bind(): void {
    const c = this.overlay;
    const at = (e: MouseEvent): Pt => {
      const r = c.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    };
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      this.focus();
      c.setPointerCapture(e.pointerId);
      const s = at(e);
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, s);
        if (this.touches.size === 2) {
          this.drag = null;
          return;
        }
      }
      if (e.button === 1 || (e.button === 0 && e.altKey)) {
        this.pan = s;
        e.preventDefault();
        return;
      }
      if (e.button === 2) {
        this.enter();
        return;
      }
      if (e.button !== 0) return;
      this.screen = s;
      if (this.tool?.req.kind === 'point') {
        this.cursor = this.locate(s);
        this.answer(this.cursor);
      } else this.drag = { from: s, to: s, add: e.shiftKey || this.tool !== null };
    });
    c.addEventListener('pointermove', (e) => {
      const s = at(e);
      if (e.pointerType === 'touch' && this.touches.has(e.pointerId)) {
        const before = [...this.touches.values()];
        this.touches.set(e.pointerId, s);
        const after = [...this.touches.values()];
        if (after.length === 2) {
          const mid = (p: Pt[]): Pt => ({ x: (p[0]!.x + p[1]!.x) / 2, y: (p[0]!.y + p[1]!.y) / 2 });
          const len = (p: Pt[]): number => Math.hypot(p[0]!.x - p[1]!.x, p[0]!.y - p[1]!.y) || 1;
          const m0 = mid(before);
          const m1 = mid(after);
          this.view.x -= (m1.x - m0.x) / this.view.zoom;
          this.view.y += (m1.y - m0.y) / this.view.zoom;
          this.view.zoomAt(m1, len(after) / len(before));
          this.redraw();
          return;
        }
      }
      if (this.pan) {
        this.view.x -= (s.x - this.pan.x) / this.view.zoom;
        this.view.y += (s.y - this.pan.y) / this.view.zoom;
        this.pan = s;
        this.redraw();
        return;
      }
      this.screen = s;
      this.cursor = this.locate(s);
      this.onCursor(this.cursor);
      if (this.drag) this.drag.to = s;
      if (this.drag || this.tool) this.refresh();
    });
    const up = (e: PointerEvent): void => {
      this.touches.delete(e.pointerId);
      this.pan = null;
      const d = this.drag;
      this.drag = null;
      if (!d) return;
      if (e.type === 'pointercancel') {
        this.refresh();
        return;
      }
      if (Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y) < 4) this.pick(d.from, d.add);
      else this.pickBox(d.from, d.to, d.add);
      this.refresh();
    };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('pointerleave', () => {
      this.screen = null;
      this.refresh();
    });
    c.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 30 : 1;
        this.view.zoomAt(at(e), Math.exp(-Math.max(-300, Math.min(300, e.deltaY * unit)) * 0.0015));
        this.cursor = this.locate(at(e));
        this.redraw();
      },
      { passive: false },
    );
  }
}
