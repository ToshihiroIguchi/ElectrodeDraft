# ElectrodeDraft

A browser-based 2D CAD for the printing plates of multilayer electronic components such as MLCCs
and multilayer inductors. It covers screen plate drawings and gravure plate drawings for internal
electrode patterns.

ElectrodeDraft is a static web page. There is no server part, and drawings never leave your computer.

## Features

**Patterns**

- Electrode generator: rectangle, body with one or two leads, open coil turn, rounded corners
- Step & Repeat by quantity or by area, with staggered rows or columns and 180° alternation
- Copies are linked block arrays (DXF `MINSERT`). Editing the block changes every copy, and a
  drawing with 100,000 electrodes stays small and fast.
- Line width bias, X/Y dimensional compensation, unite and subtract
- Layer shift preview of the next sheet in the stack
- Report of quantity, printed area and coverage

**Plates**

- Screen plate: frame, print area, alignment marks, mesh opening calculation, specification list
- Gravure plate: developed cylinder, register marks, specification list
- Cylinder layout whose pitch always closes at the seam
- Gravure cells (square, hexagon, stripe) with wall width, angle and outline wall

**Files**

| Format | Read | Write |
| --- | --- | --- |
| DXF | ASCII and binary, R12 and later, including Shift_JIS files | R2000 and R12 (ASCII) |
| DWG | R11 to 2018, through LibreDWG | No |
| PDF | No | Drawing sheet with title block, or 1:1 artwork film (positive, negative, mirrored) |

**Drawing**: lines, polylines, rectangles, circles, arcs, text, dimensions, move, copy, rotate,
scale, mirror, explode, object snap, ortho, grid snap, typed coordinates, layers, undo and redo.

## Quick start

Requires Node.js 22 or later.

```sh
npm install
npm run dev
```

`npm run build` writes the static site to `dist/`. Copy that folder to any static web host; it also
works in a subfolder. The server should send `.wasm` files as `application/wasm`.

To publish on GitHub Pages, set *Settings > Pages > Source* to *GitHub Actions* and run the
*Deploy to GitHub Pages* workflow.

## Typical workflow

1. **Electrode**: enter the size. The electrode becomes a block.
2. **Step & Repeat** for a screen plate, or **Cylinder Layout** for a gravure plate.
3. **Screen Plate** or **Gravure Plate**: add frame, marks and specifications.
4. Optional: **Line Width Bias**, **Compensation**, **Gravure Cells**.
5. **Report** to check quantity and printed area, then **Save DXF** or **Export PDF**.

To start from an existing drawing, use **Import as block** and repeat that block.

### Input

| Input | Meaning |
| --- | --- |
| `10,5` | Absolute point in mm |
| `@10,5` | Relative to the last point |
| `@10<45` | Length and angle |
| `10` | Distance in the direction of the cursor |
| Enter or right click | Finish, or repeat the last tool |
| Wheel, middle button (or Alt + drag) | Zoom, pan |
| Drag right / drag left | Select enclosed objects / touched objects |
| F3, F8, F9 | Object snap, ortho, grid snap |

Commands can be typed, for example `L`, `PL`, `REC`, `C`, `CO`, `AR`. Tooltips show every command.

## Conventions

- All lengths are in millimetres. Files in other units are converted on import. Unless the file states
  millimetres, a dialog shows the resulting size and lets you choose the unit, because some programs
  write a wrong one.
- Closed shapes on a layer with **Fill** represent printed area. Overlapping shapes on the same
  layer follow the even-odd rule, so an overlap appears as a hole. Use **Unite** to merge them.
  A solid hatch is always filled, also when an outline is drawn around it.
- The film output contains only closed outlines and text on layers with **Fill**. The export dialog lists
  the layers it prints and everything it leaves out.
- The screen plate is drawn as seen from the print side.

## Limitations

- Check the first plate of every new workflow with your plate maker. The DXF output is validated
  with ezdxf, but it has not been tested with every CAD or CAM system.
- On import, splines become polylines, line types are kept per layer only, and polylines with a
  width become centre lines. Pattern hatches become outlines without their pattern lines, and meshes
  are skipped. The import notes list all of these.
- Flat regions become closed outlines. Regions that are tilted or have spline edges are skipped, and the
  import notes name them.
- Paper space layouts and external references are not imported, and the import notes name them. If
  model space is empty, the current layout is imported instead.
- Splines stored with fit points only are interpolated, so they can differ slightly from the source
  program.
- Damaged or incomplete files are rejected, or opened with a warning if objects could be read.
- Japanese text in PDFs uses a standard font that is not embedded, so the viewer supplies it.
- Bias, unite, subtract and cells replace arcs by polygons with a tolerance of 0.05 µm.
- The browser saves the drawing automatically and restores it on the next visit, without the undo
  history. It keeps one drawing for all tabs: when another tab has saved, a warning lets you choose
  which one to keep. Clearing the browser data deletes it, so save a DXF file to keep your work.

## Development

```sh
npm run typecheck
npm test
```

| Folder | Content |
| --- | --- |
| `src/core` | Immutable document model and geometry |
| `src/pattern` | Electrodes, arrays, plates, polygons, gravure cells |
| `src/io` | DXF, DWG and PDF |
| `src/ui` | Canvas, tools, panels and dialogs |

The application is purpose-built instead of forked from a general CAD program. This keeps linked
arrays and plate data at the centre of the model, and the code small enough to maintain.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). The DWG reader is LibreDWG, which requires the GPL. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for the components in the build.
