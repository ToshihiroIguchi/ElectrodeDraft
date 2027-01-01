const svg = (body: string): string =>
  `<svg viewBox="0 0 18 18" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

/** Inline icons for the tool column. */
export const ICONS: Record<string, string> = {
  line: svg('<path d="M3 15 15 3"/>'),
  polyline: svg('<path d="M2 14 6 5l5 7 5-9"/>'),
  rect: svg('<path d="M2.5 4.5h13v9h-13z"/>'),
  circle: svg('<circle cx="9" cy="9" r="6.2"/>'),
  arc: svg('<path d="M3 14A11 11 0 0 1 14 3"/>'),
  text: svg('<path d="M4 5V3.5h10V5M9 3.5v11M7 14.5h4"/>'),
  dim: svg('<path d="M3 4v10M15 4v10M3 9h12M5.5 7 3 9l2.5 2M12.5 7 15 9l-2.5 2"/>'),
  measure: svg('<path d="M2 12 12 2l4 4L6 16zM5 9l1.5 1.5M8 6l1.5 1.5"/>'),
  move: svg('<path d="M9 2v14M2 9h14M7 4l2-2 2 2M7 14l2 2 2-2M4 7 2 9l2 2M14 7l2 2-2 2"/>'),
  copy: svg('<path d="M2.5 2.5h8v8h-8zM7.5 13v2.5h8v-8H13"/>'),
  rotate: svg('<path d="M14.5 9A5.5 5.5 0 1 1 12 4.400M12 1.500v3.200H8.800"/>'),
  scale: svg('<path d="M2.500 9.500h6v6h-6zM2.500 6.500v-4h13v13h-4M9 9l4-4M10 5h3v3"/>'),
  mirror: svg('<path d="M9 2v14M6.500 5 2 13h4.500zM11.500 5 16 13h-4.500z"/>'),
  delete: svg('<path d="m4 4 10 10M14 4 4 14"/>'),
  block: svg('<path d="M2.500 2.500h13v13h-13zM5.500 6h3v6h-3zM10.500 6h2v2h-2z"/>'),
  explode: svg('<path d="M7 7 3 3M11 7l4-4M7 11l-4 4M11 11l4 4M3 6V3h3M12 3h3v3M3 12v3h3M15 12v3h-3"/>'),
  unite: svg('<path d="M2.500 2.500h8v5h5v8h-8v-5h-5z"/>'),
  subtract: svg('<path d="M2.500 2.500h8v5h-3v3h-5z"/><path d="M10.500 7.500h5v8h-8v-5" stroke-dasharray="2 2"/>'),
};
