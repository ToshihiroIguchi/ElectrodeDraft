/** Resolve %%c style codes and \U+XXXX escapes. */
export function decodeText(s: string): string {
  return s
    .replace(/\\U\+([0-9A-Fa-f]{4})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)))
    .replace(/%%([cdpCDP%])/g, (_, c: string) => ({ c: 'Ø', d: '°', p: '±', '%': '%' })[c.toLowerCase()]!)
    .replace(/%%[uoUO]/g, '');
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
