import { textWidth } from '../core/entity';

/** Resolve %%c style codes and \U+XXXX escapes. */
export function decodeText(s: string): string {
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%([cdpCDP%])/g, (_, c: string) => ({ c: 'Ø', d: '°', p: '±', '%': '%' })[c.toLowerCase()]!)
    .replace(/%%[uoUO]/g, '');
}
/**
 * Break lines at the width of the text frame. Words stay whole, East Asian characters may be
 * split anywhere. Character widths are estimates, hence the small allowance.
 */
export function wrapText(text: string, height: number, width: number | undefined): string {
  if (!(width && width > 0 && height > 0)) return text;
  const limit = (width / height) * 1.05;
  return text.split('\n').flatMap((line) => {
    const out: string[] = [];
    let row = '';
    for (const part of line.match(/[\u2e80-\uffef]|[^\s\u2e80-\uffef]+|\s+/g) ?? []) {
      if (row.trim() && part.trim() && textWidth(row + part) > limit) {
        out.push(row.trimEnd());
        row = '';
      }
      // The blank at a line break is not carried over, but an indent at the start is kept.
      if (row || part.trim() || !out.length) row += part;
    }
    return [...out, row.trimEnd()];
  }).join('\n');
}

export interface DimStyle {
  /** Text height (DIMTXT), overall scale (DIMSCALE) and value factor (DIMLFAC). */
  text?: number;
  scale?: number;
  factor?: number;
}
/** Style values that a dimension overrides in its extended data. */
export function dimOverride(tags: readonly (readonly [number, unknown])[]): DimStyle {
  const out: DimStyle = {};
  const start = tags.findIndex((t) => t[0] === 1000 && String(t[1]).trim() === 'DSTYLE');
  // After the opening brace, pairs of group code (1070) and value follow.
  for (let i = start + 2; start >= 0 && tags[i]?.[0] === 1070; i += 2) {
    const value = Number(tags[i + 1]?.[1]);
    const code = Number(tags[i]![1]);
    if (code === 140) out.text = value;
    else if (code === 40) out.scale = value;
    else if (code === 144) out.factor = value;
  }
  return out;
}
/** Effective text height and value factor; the first style that has a usable value wins. */
export function dimLook(styles: readonly (DimStyle | undefined)[]): { h: number; factor?: number } {
  const first = (key: keyof DimStyle, fallback: number): number => styles.find((s) => s?.[key] !== undefined && s[key]! > 0)?.[key] ?? fallback;
  // A negative DIMLFAC applies to paper space only.
  const raw = styles.find((s) => s?.factor)?.factor ?? 1;
  const factor = raw > 0 ? raw : 1;
  return { h: first('text', 2.5) * first('scale', 1), ...(factor === 1 ? {} : { factor }) };
}

/** Reduce MTEXT markup to plain lines. */
export function plainMText(s: string): string {
  const keep: string[] = [];
  const hold = (c: string): string => `\u0000${keep.push(c) - 1}\u0000`;
  return decodeText(
    s
      .replace(/\\U\+[0-9A-Fa-f]{4}/g, (m) => hold(decodeText(m)))
      .replace(/\\([\\{}])/g, (_, c: string) => hold(c))
      .replace(/\\P/g, '\n')
      .replace(/\\~/g, ' ')
      .replace(/\\S([^;]*?)[\^/#]([^;]*?);/g, (_, a: string, b: string) => `${a}/${b}`)
      .replace(/\\[ACcFfHpQTW][^;\\]*;/g, '')
      .replace(/\\[LlOoKkNX]/g, '')
      .replace(/[{}]/g, ''),
  ).replace(/\u0000(\d+)\u0000/g, (_, i: string) => keep[Number(i)]!);
}
