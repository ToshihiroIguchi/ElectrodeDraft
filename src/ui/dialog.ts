import { parts } from '../core/text';

export type Value = string | number | boolean;
export type Values = Record<string, Value>;

export interface Field {
  key: string;
  label: string;
  type: 'number' | 'int' | 'text' | 'select' | 'check' | 'date' | 'heading';
  value?: Value;
  unit?: string;
  options?: [string, string][];
  showIf?: (v: Values) => boolean;
  hint?: string;
  /** Belongs to one drawing: remembered only while the form's `subject` stays the same. */
  own?: boolean;
}
export interface FormSpec {
  title: string;
  intro?: string;
  fields: Field[];
  submit: string;
  /** Live text under the fields. Thrown errors are shown as problems and block submission. */
  summary?: (v: Values) => string;
  /** Throw to keep the dialog open with a message. */
  onSubmit: (v: Values) => void | Promise<void>;
  /** Reuse the last entered values the next time. */
  remember?: boolean;
  subject?: number;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<Omit<HTMLElementTagNameMap[K], 'style'>> & { class?: string } = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (cls) node.className = cls;
  Object.assign(node, rest);
  node.append(...children);
  return node;
}
/** Text for the screen: parts marked with `keep` are shielded from page translators. */
export const rich = (text: string): (Node | string)[] => parts(text).map((p) => (p.kept ? el('span', { translate: false }, p.text) : p.text));
/** An option holds plain text only, so one that contains a name is shielded as a whole. */
export function option(value: string, label: string): HTMLOptionElement {
  const p = parts(label);
  return el('option', { value, translate: !p.some((x) => x.kept) }, p.map((x) => x.text).join(''));
}
export const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const memory = new Map<string, { values: Values; subject?: number }>();
let counter = 0;

export function openForm(spec: FormSpec): void {
  const id = `f${++counter}`;
  const last = spec.remember ? memory.get(spec.title) : undefined;
  const dialog = el('dialog', { class: 'form' });
  const form = el('form', { method: 'dialog', noValidate: true });
  const problem = el('p', { class: 'problem' });
  problem.setAttribute('role', 'alert');
  const summary = el('output', { class: 'summary' });
  const submit = el('button', { class: 'primary', type: 'submit' }, spec.submit);
  const rows: { field: Field; row: HTMLElement; input?: HTMLInputElement | HTMLSelectElement }[] = [];

  for (const f of spec.fields) {
    if (f.type === 'heading') {
      const row = el('h3', {}, f.label);
      rows.push({ field: f, row });
      continue;
    }
    const initial = (f.own && last?.subject !== spec.subject ? undefined : last?.values[f.key]) ?? f.value ?? '';
    let input: HTMLInputElement | HTMLSelectElement;
    if (f.type === 'select') {
      input = el('select', { id: `${id}-${f.key}` }, ...f.options!.map(([v, t]) => option(v, t)));
      input.value = f.options!.some(([v]) => v === initial) ? String(initial) : String(f.value ?? f.options![0]?.[0] ?? '');
    } else if (f.type === 'check') {
      input = el('input', { id: `${id}-${f.key}`, type: 'checkbox', checked: Boolean(initial) });
    } else {
      input = el('input', { id: `${id}-${f.key}`, type: f.type === 'date' ? 'date' : 'text', value: String(initial), autocomplete: 'off', spellcheck: false });
      if (f.type === 'number' || f.type === 'int') {
        input.inputMode = f.type === 'int' ? 'numeric' : 'decimal';
        input.classList.add('num');
      }
    }
    const label = el('label', { htmlFor: input.id }, f.label);
    const cell = el('span', { class: 'cell' }, input, ...(f.unit ? [el('span', { class: 'unit', translate: false }, f.unit)] : []));
    const row = el('div', { class: `row ${f.type}` }, label, cell, ...(f.hint ? [el('small', {}, f.hint)] : []));
    rows.push({ field: f, row, input });
  }
  /** Raw values; numbers that cannot be parsed become NaN. */
  const read = (): Values => {
    const v: Values = {};
    for (const { field, input } of rows) {
      if (!input) continue;
      if (field.type === 'check') v[field.key] = (input as HTMLInputElement).checked;
      else if (field.type === 'number' || field.type === 'int') v[field.key] = input.value.trim() === '' ? NaN : Number(input.value);
      else v[field.key] = input.value;
    }
    return v;
  };
  const check = (v: Values): void => {
    for (const { field, row } of rows) {
      if (row.hidden || (field.type !== 'number' && field.type !== 'int')) continue;
      const n = v[field.key] as number;
      if (!Number.isFinite(n)) throw new Error(`Enter a number for "${field.label}".`);
      if (field.type === 'int' && !Number.isInteger(n)) throw new Error(`"${field.label}" must be a whole number.`);
    }
  };
  const update = (): void => {
    const v = read();
    for (const { field, row } of rows) row.hidden = field.showIf ? !field.showIf(v) : false;
    problem.textContent = '';
    summary.textContent = '';
    submit.disabled = false;
    try {
      check(v);
      summary.replaceChildren(...rich(spec.summary?.(v) ?? ''));
    } catch (e) {
      problem.replaceChildren(...rich(message(e)));
      submit.disabled = true;
    }
  };
  const cancel = el('button', { type: 'button' }, 'Cancel');
  cancel.onclick = () => dialog.close();
  form.append(
    el('h2', {}, spec.title),
    ...(spec.intro ? [el('p', { class: 'intro' }, ...rich(spec.intro))] : []),
    el('div', { class: 'fields' }, ...rows.map((r) => r.row)),
    summary,
    problem,
    el('div', { class: 'actions' }, cancel, submit),
  );
  form.oninput = update;
  form.onsubmit = async (ev) => {
    ev.preventDefault();
    const v = read();
    submit.disabled = true;
    try {
      check(v);
      await spec.onSubmit(v);
      if (spec.remember) memory.set(spec.title, { values: v, subject: spec.subject });
      dialog.close();
    } catch (e) {
      problem.replaceChildren(...rich(message(e)));
      submit.disabled = false;
    }
  };
  dialog.append(form);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  update();
  dialog.showModal();
  const first = rows.find((r) => r.input && !r.row.hidden)?.input;
  first?.focus();
  if (first instanceof HTMLInputElement && first.type === 'text') first.select();
}

/** Read-only dialog with a table. */
export function openTable(title: string, head: string[], rows: string[][], note = ''): void {
  const close = el('button', { class: 'primary', type: 'button' }, 'Close');
  const dialog = el(
    'dialog',
    { class: 'form wide' },
    el('h2', {}, ...rich(title)),
    el(
      'table',
      {},
      el('thead', {}, el('tr', {}, ...head.map((h) => el('th', {}, h)))),
      el('tbody', {}, ...rows.map((r) => el('tr', {}, ...r.map((c) => el('td', {}, ...rich(c)))))),
    ),
    ...(note ? [el('p', { class: 'intro' }, ...rich(note))] : []),
    el('div', { class: 'actions' }, close),
  );
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
}
