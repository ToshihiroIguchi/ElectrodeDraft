import { LibreDwg, createModule, type LibreDwgEx } from '@mlightcad/libredwg-web';
import wasmUrl from '../../node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm?url';

let pending: Promise<LibreDwgEx> | undefined;

/** Load LibreDWG (WebAssembly) once, from the same static host as the application. */
export function loadDwgLibrary(): Promise<LibreDwgEx> {
  pending ??= createModule({ locateFile: () => new URL(wasmUrl, document.baseURI).href })
    .then((m: Parameters<typeof LibreDwg.createByWasmInstance>[0]) => LibreDwg.createByWasmInstance(m))
    .catch((e: unknown) => {
      pending = undefined;
      throw e;
    });
  return pending!;
}
