import { LibreDwg, type LibreDwgEx } from '@mlightcad/libredwg-web';

/** LibreDWG loaded straight from node_modules. */
export const loadLib = (): Promise<LibreDwgEx> => LibreDwg.create('./node_modules/@mlightcad/libredwg-web/wasm');
