import './ui/style.css';
import type { Doc, Entity } from './core/types';
import { adopt, blockUses, explode, newDoc, spaceEntities } from './core/doc';
import { fmt } from './core/geom';
import { keep } from './core/text';
import { Store } from './ui/store';
import { Session } from './ui/session';
import { CanvasView } from './ui/canvas';
import { TOOLS, pasteTool } from './ui/tools';
import { el, message, openForm, openTable, rich } from './ui/dialog';
import { renderBlocks, renderLayers, renderProperties } from './ui/panels';
import { confirmUnit, importBlock, pdfDialog, readFile, saveDxf, stem } from './ui/files';
import * as pattern from './ui/pattern';
import { ICONS } from './ui/icons';

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const store = new Store();
const canvas = new CanvasView($('canvas'), store);
/** Copied objects with the drawing they come from, which holds their blocks and layers. */
let clipboard: { items: Entity[]; doc: Doc; drawing: number } | null = null;

const status = (text: string, problem = false): void => {
  const s = $('status');
  s.replaceChildren(...rich(text));
  s.classList.toggle('problem', problem);
};
/** Run an action and show any failure in the status bar. */
const guard = (fn: () => void | Promise<void>) => (): void => {
  const fail = (e: unknown): void => status(message(e), true);
  try {
    status('');
    Promise.resolve(fn()).catch(fail);
  } catch (e) {
    fail(e);
  }
};

// ---- files -----------------------------------------------------------------
async function open(file: File, asBlock: boolean): Promise<void> {
  status(`Reading ${keep(file.name)} ...`);
  const result = await readFile(file);
  status('');
  confirmUnit(result, file.name, ({ doc, notes }) => {
    if (asBlock) importBlock(store, canvas, doc, stem(file.name));
    else {
      canvas.cancel();
      store.load(doc, stem(file.name));
      canvas.zoomExtents();
    }
    status(`${keep(file.name)} loaded.`);
    if (notes.length) openTable(`Import Notes: ${keep(file.name)}`, ['Note'], notes.map((n) => [n]));
  });
}
function choose(asBlock: boolean): void {
  const input = el('input', { type: 'file', accept: '.dxf,.dwg' });
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) replaceCheck(asBlock, () => open(f, asBlock));
  };
  input.click();
}
/** Ask before the current drawing is thrown away. */
function replaceCheck(asBlock: boolean, run: () => void | Promise<void>): void {
  const used = store.doc.entities.length > 0 || Object.keys(store.doc.blocks).length > 0;
  if (asBlock || !used) guard(run)();
  else
    openForm({
      title: 'Replace Drawing?',
      intro: 'The current drawing will be closed. Save it as DXF first if you still need it.',
      submit: 'Replace drawing',
      fields: [],
      onSubmit: () => guard(run)(),
    });
}
const fresh = (): void => replaceCheck(false, () => {
  canvas.cancel();
  store.load(newDoc(), 'untitled');
  canvas.zoomExtents();
});

// ---- editing ---------------------------------------------------------------
const remove = (): void => {
  if (!store.selection.size) throw new Error('Select objects to delete first.');
  store.setEntities(store.entities.filter((e) => !store.selection.has(e)));
};
const explodeSelection = (): void => {
  const list = [...store.selection].filter((e) => e.type === 'insert' || e.type === 'dim' || e.type === 'hatch');
  if (!list.length) throw new Error('Select a block, dimension or filled region to explode.');
  store.replace(new Map(list.map((e) => [e, explode(store.doc, e)])));
};
const copySelection = (): void => {
  if (!store.selection.size) throw new Error('Select objects to copy first.');
  clipboard = { items: [...store.selection], doc: store.doc, drawing: store.drawing };
  status(`${clipboard.items.length} object(s) copied.`);
};
const paste = (): void => {
  if (!clipboard) throw new Error('There is nothing to paste.');
  const { doc, entities: items } = adopt(store.doc, clipboard.doc, clipboard.items, clipboard.drawing === store.drawing);
  const { space } = store;
  if (space !== null && items.some((e) => e.type === 'insert' && blockUses(doc, e.block, space)))
    throw new Error(`Block "${keep(space)}" cannot be pasted into itself.`);
  if (doc !== store.doc) store.commit(doc);
  canvas.start('paste', pasteTool(items));
};
const undo = (): void => {
  canvas.cancel();
  if (!store.undo()) status('Nothing to undo.');
};
const redo = (): void => {
  canvas.cancel();
  if (!store.redo()) status('Nothing to redo.');
};
const about = (): void => openTable(
  `About ${keep('ElectrodeDraft')}`,
  ['Component', 'License'],
  [
    [keep(`ElectrodeDraft ${__APP_VERSION__} - github.com/ToshihiroIguchi/ElectrodeDraft`), keep('GPL-3.0-or-later')],
    [keep('LibreDWG via libredwg-web - github.com/mlightcad/libredwg-web'), keep('GPL-3.0')],
    [keep('Clipper2 via clipper2-ts - github.com/countertype/clipper2-ts'), keep('BSL-1.0')],
  ],
  'Free software without any warranty. Drawings never leave this computer: all processing happens in the browser.',
);

// ---- commands --------------------------------------------------------------
interface Command {
  label: string;
  alias?: string;
  key?: string;
  run: () => void | Promise<void>;
}
const COMMANDS: Record<string, Command> = {
  new: { label: 'New', alias: 'NEW', run: fresh },
  open: { label: 'Open', alias: 'OPEN', key: 'Ctrl+O', run: () => choose(false) },
  import: { label: 'Import as block', alias: 'IMPORT', run: () => choose(true) },
  save: { label: 'Save DXF', alias: 'SAVE', key: 'Ctrl+S', run: () => saveDxf(store, 'R2000') },
  saveR12: { label: 'DXF R12', alias: 'R12', run: () => saveDxf(store, 'R12') },
  pdf: { label: 'Export PDF', alias: 'PDF', key: 'Ctrl+P', run: () => pdfDialog(store) },
  electrode: { label: 'Electrode', alias: 'EL', run: () => pattern.electrodeDialog(store, canvas) },
  step: { label: 'Step & Repeat', alias: 'AR', run: () => pattern.stepDialog(store, canvas) },
  cylinder: { label: 'Cylinder Layout', alias: 'CYL', run: () => pattern.cylinderDialog(store, canvas) },
  cells: { label: 'Gravure Cells', alias: 'CELLS', run: () => pattern.cellsDialog(store) },
  bias: { label: 'Line Width Bias', alias: 'O', run: () => pattern.biasDialog(store) },
  compensate: { label: 'Compensation', alias: 'COMP', run: () => pattern.compensateDialog(store) },
  shift: { label: 'Layer Shift', alias: 'SHIFT', run: () => pattern.shiftDialog(store) },
  report: { label: 'Report', alias: 'REPORT', run: () => pattern.reportDialog(store) },
  delete: { label: 'Delete', alias: 'E', key: 'Del', run: remove },
  explode: { label: 'Explode', alias: 'X', run: explodeSelection },
  block: { label: 'Make block', alias: 'B', run: () => pattern.makeBlockDialog(store) },
  unite: { label: 'Unite', alias: 'UNI', run: () => pattern.combine(store, 'unite') },
  subtract: { label: 'Subtract', alias: 'SU', run: () => pattern.combine(store, 'subtract') },
  undo: { label: 'Undo', alias: 'U', key: 'Ctrl+Z', run: undo },
  redo: { label: 'Redo', alias: 'REDO', key: 'Ctrl+Y', run: redo },
  zoom: { label: 'Zoom extents', alias: 'Z', key: 'Home', run: () => canvas.zoomExtents() },
  about: { label: 'About', alias: 'ABOUT', run: about },
};
for (const [name, t] of Object.entries(TOOLS)) COMMANDS[name] = { label: t.label, alias: t.alias, run: () => canvas.start(name, t.run) };
const ALIASES = new Map(Object.entries(COMMANDS).flatMap(([name, c]) => [[name.toUpperCase(), name], [c.alias!, name]] as [string, string][]));

const buttons = new Map<string, HTMLButtonElement>();
function bar(host: HTMLElement, names: string[], icons: boolean): void {
  for (const n of names) {
    if (n === '|') {
      host.append(el('span', { class: 'sep' }));
      continue;
    }
    const c = COMMANDS[n]!;
    const b = el('button', { type: 'button', title: `${c.label} (${c.alias}${c.key ? `, ${c.key}` : ''})`, onclick: guard(c.run) });
    if (icons) {
      const i = el('span', { class: 'icon', ariaHidden: 'true' });
      i.innerHTML = ICONS[n] ?? '';
      b.append(i);
    }
    b.append(c.label);
    buttons.set(n, b);
    host.append(b);
  }
}
const patternMenu = $('pattern');
const patternButton = el('button', { type: 'button', class: 'menu' }, 'Pattern');
patternButton.popoverTargetElement = patternMenu;
bar($('files'), ['new', 'open', 'import', '|', 'save', 'saveR12', 'pdf', '|'], false);
$('files').append(patternButton);
bar($('files'), ['|', 'undo', 'redo', 'zoom', '|', 'about'], false);
bar(patternMenu, ['electrode', 'step', 'cylinder', '|', 'cells', 'bias', 'compensate', '|', 'shift', 'report'], false);
bar($('tools'), ['line', 'polyline', 'rect', 'circle', 'arc', 'text', 'dim', 'measure', '|', 'move', 'copy', 'rotate', 'scale', 'mirror', 'delete', '|', 'block', 'explode', 'unite', 'subtract'], true);
patternMenu.addEventListener('beforetoggle', (e) => {
  if (e.newState !== 'open') return;
  const r = patternButton.getBoundingClientRect();
  patternMenu.style.left = `${Math.max(4, Math.min(r.left, innerWidth - 190))}px`;
  patternMenu.style.top = `${r.bottom + 2}px`;
  patternMenu.style.maxHeight = `${innerHeight - r.bottom - 6}px`;
});
// Close before the command runs, so that focus does not leave the dialog it opens.
patternMenu.addEventListener('click', (e) => {
  if ((e.target as HTMLElement).closest('button')) patternMenu.hidePopover();
}, true);

// ---- status bar and command line ---------------------------------------------
const input = $<HTMLInputElement>('command');
const IDLE = 'Click or drag to select. Type a command, or Enter to repeat the last tool.';
canvas.onPrompt = (t) => {
  $('prompt').replaceChildren(...rich(t || IDLE));
  input.placeholder = t ? 'x,y  @dx,dy  @length<angle' : 'Command';
  input.translate = !t;
};
canvas.onPrompt('');
canvas.onStatus = status;
canvas.onCursor = (p) => {
  $('coords').textContent = `${fmt(p.x, 4)}, ${fmt(p.y, 4)} mm`;
};
canvas.onTool = (name) => {
  for (const [n, b] of buttons) b.classList.toggle('active', n === name);
};
function submit(): void {
  patternMenu.hidePopover();
  const text = input.value.trim();
  input.value = '';
  if (!text) {
    canvas.enter();
    return;
  }
  if (canvas.busy && canvas.type(text)) return;
  const name = ALIASES.get(text.toUpperCase());
  if (name) guard(COMMANDS[name]!.run)();
  else status(`"${keep(text)}" is not ${canvas.busy ? 'valid input here' : 'a known command'}.`, true);
}
const toggles: [string, () => boolean, (v: boolean) => void][] = [
  ['snap', () => canvas.snapOn, (v) => (canvas.snapOn = v)],
  ['ortho', () => canvas.ortho, (v) => (canvas.ortho = v)],
  ['grid', () => canvas.gridSnap, (v) => (canvas.gridSnap = v)],
];
const flip = (id: string): void => {
  const t = toggles.find(([n]) => n === id)!;
  t[2](!t[1]());
  $(id).setAttribute('aria-pressed', String(t[1]()));
};
for (const [id] of toggles) $(id).onclick = () => flip(id);
$<HTMLInputElement>('grid-step').onchange = (e) => {
  const field = e.target as HTMLInputElement;
  const v = Number(field.value);
  if (v > 0) canvas.gridStep = v;
  else field.value = String(canvas.gridStep);
};

// ---- keyboard ----------------------------------------------------------------
document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const target = e.target as HTMLElement;
  const typing = target !== input && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName);
  const key = e.key.toLowerCase();
  const empty = target !== input || input.value === '';
  const run = (fn: () => void | Promise<void>): void => {
    e.preventDefault();
    guard(fn)();
  };
  if (e.ctrlKey || e.metaKey) {
    if (key === 's') run(COMMANDS['save']!.run);
    else if (key === 'o') run(COMMANDS['open']!.run);
    else if (key === 'p') run(COMMANDS['pdf']!.run);
    else if (typing || !empty) return;
    else if (key === 'z') run(e.shiftKey ? redo : undo);
    else if (key === 'y') run(redo);
    else if (key === 'a') run(() => canvas.selectAll());
    else if (key === 'c' && !getSelection()?.toString()) run(copySelection);
    else if (key === 'v') run(paste);
    return;
  }
  if (e.key === 'F3' || e.key === 'F8' || e.key === 'F9') {
    e.preventDefault();
    flip({ F3: 'snap', F8: 'ortho', F9: 'grid' }[e.key]);
    return;
  }
  if (typing) return;
  if (e.key === 'Escape') {
    if (patternMenu.matches(':popover-open')) return; // The browser closes the menu.
    input.value = '';
    if (canvas.busy) canvas.cancel();
    else if (store.selection.size) {
      store.selection = new Set();
      store.changed();
    }
    status('');
  } else if (e.key === 'Enter') {
    if (target.tagName === 'BUTTON') return;
    e.preventDefault();
    submit();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && empty) {
    if (e.key === 'Delete') run(remove);
  } else if (e.key === 'Home' && empty) run(() => canvas.zoomExtents());
  else if (e.key.length === 1 && e.key !== ' ' && !e.altKey && target !== input) {
    patternMenu.hidePopover();
    input.focus();
  } else if (e.key === ' ' && target !== input && target.tagName !== 'BUTTON') {
    e.preventDefault();
    submit();
  }
});

// ---- drag and drop -------------------------------------------------------------
document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files[0];
  if (f) replaceCheck(false, () => open(f, false));
});

// ---- state to screen -------------------------------------------------------------
function render(): void {
  renderProperties($('properties'), store, guard);
  renderLayers($('layers'), store, guard);
  renderBlocks($('blocks'), store, canvas, guard);
  $('file-name').textContent = store.fileName;
  document.title = `${store.fileName} - ElectrodeDraft`;
  $('space').hidden = store.space === null;
  if (store.space !== null) $('space-name').replaceChildren(...rich(`Editing block "${keep(store.space)}" (${spaceEntities(store.doc, store.space).length} objects). Changes apply to every copy.`));
  buttons.get('undo')!.disabled = !store.canUndo;
  buttons.get('redo')!.disabled = !store.canRedo;
  for (const b of [buttons.get('shift')!, patternButton]) b.classList.toggle('active', store.ghost !== null);
  $('ghost').hidden = store.ghost === null;
  $('selection').textContent = store.selection.size ? `${store.selection.size} selected` : '';
  canvas.redraw();
}
store.onChange(render);
$('space-done').onclick = () => {
  canvas.cancel();
  store.enter(null);
  canvas.zoomExtents();
};
// ---- browser storage ---------------------------------------------------------------
const SESSION_TEXT = {
  ok: '',
  failed: 'The browser cannot store this drawing. Save it as DXF to keep your work.',
  conflict: 'Another tab has saved a different drawing. This tab is no longer saved automatically.',
  unreadable: 'The saved drawing could not be loaded. It is kept, and this tab is not saved automatically.',
};
const session = new Session(store, () => {
  const { state } = session;
  $('session').hidden = state === 'ok';
  $('session-text').textContent = SESSION_TEXT[state];
  $('session-load').hidden = state !== 'conflict';
  $('session-keep').hidden = state !== 'conflict' && state !== 'unreadable';
  $('session-dxf').hidden = state !== 'failed';
});
// Reloading asks first if this tab holds a drawing that is not saved.
$('session-load').onclick = () => location.reload();
$('session-keep').onclick = () => void session.save(true);
$('session-dxf').onclick = guard(() => saveDxf(store, 'R2000'));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void session.save();
});
window.addEventListener('pagehide', () => void session.save());
window.addEventListener('beforeunload', (e) => {
  if (!session.unsaved) return;
  void session.save();
  e.preventDefault();
});
render();
// Handle for automated checks and the developer console.
Object.assign(window, { electrodeDraft: { store, canvas, session } });
if (await session.restore()) status('Restored the last session.');
canvas.zoomExtents();
