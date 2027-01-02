/*
 * Messages mix words that a page translator should translate with names and coordinates that it
 * must leave alone. `keep` marks the latter inside a plain string, so that messages can pass
 * through errors and callbacks. The user interface turns the marks into elements; see `rich`.
 * The marks are Unicode noncharacters, which cannot occur in a drawing.
 */
const OPEN = '\uFDD0';
const CLOSE = '\uFDD1';

/** Mark text that must not be translated. */
export const keep = (text: string): string => OPEN + text + CLOSE;

/** Split a message into translatable and marked parts. */
export const parts = (message: string): { text: string; kept: boolean }[] =>
  message
    .split(/(\uFDD0[^\uFDD1]*\uFDD1)/)
    .filter((s) => s)
    .map((s) => (s.startsWith(OPEN) ? { text: s.slice(1, -1), kept: true } : { text: s, kept: false }));
