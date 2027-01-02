# ElectrodeDraft

A browser-based 2D CAD for the printing plates of multilayer electronic components such as MLCCs
and multilayer inductors. It covers screen plate drawings and gravure plate drawings for internal
electrode patterns.

ElectrodeDraft is a static web page. A web server only delivers the page: drawings are processed in
the browser and never leave your computer, also when the page comes from another computer.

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

## Quick start (Windows, Python only)

Requires Python 3.8 or later from [python.org](https://www.python.org/downloads/windows/) or the
Microsoft Store. Node.js and Python packages are not needed, because the repository contains the
built site in `dist/`.

1. Get the repository: **Code > Download ZIP** on GitHub and extract it, or use `git clone`.
2. Open the folder in File Explorer, type `powershell` in the address bar and press Enter.
3. Start the server:

   ```powershell
   python serve.py
   ```

4. Open <http://localhost:8000/> in a browser.

Keep the window open while you use the page, and press Ctrl+C to stop the server. If `python` is not
found, use `py serve.py`. Opening `dist/index.html` by double-click does not work, because browsers
block the scripts of pages opened as files.

| Option | Meaning | Default |
| --- | --- | --- |
| `-p`, `--port` | Port, 1 to 65535 | `8000` |
| `--lan` | Accept connections from other computers | Off: this computer only |
| `--host` | Listen on one IPv4 address only. Cannot be combined with `--lan` | `127.0.0.1` |

### Choose the port

Add `--port` and a number, and use the same number in the browser:

```powershell
python serve.py --port 8080
```

The address is then <http://localhost:8080/>. It can be combined with `--lan`:

```powershell
python serve.py --lan --port 8080
```

- Use a number from 1024 to 49151. Windows uses higher ones for outgoing connections.
- With port 80 the address needs no number (`http://localhost/`), but other software often uses it.
- If the server reports that the port is in use or reserved, choose another one. To see which
  process uses a port:

  ```powershell
  Get-NetTCPConnection -LocalPort 8080 -State Listen | Select-Object LocalAddress, OwningProcess
  ```

  If nothing is listed, Windows may have reserved the port. This lists the reserved ranges:

  ```powershell
  netsh interface ipv4 show excludedportrange protocol=tcp
  ```

- The browser keeps the automatically saved drawing separately for each address and port. Save a DXF
  file before you change either of them.

### Publish on the local network (LAN)

Anyone who can reach the port can open the page, without a password and without encryption. Use this
on a trusted network only, and do not forward the port to the internet. Visitors get the application
only: the server has no upload function, and each browser keeps its own drawings.

**1. Start the server with `--lan`**

```powershell
python serve.py --lan
```

It prints the addresses to use, for example:

```text
This computer:   http://localhost:8000/
Other computers: http://192.168.1.20:8000/
Press Ctrl+C to stop.
```

If there are several addresses, try the first one first. The others often belong to virtual adapters
such as WSL, Hyper-V or a VPN.

**2. Check the network profile**

```powershell
Get-NetConnectionProfile | Select-Object Name, InterfaceAlias, NetworkCategory
```

The firewall rule below applies to `Private` and `DomainAuthenticated` networks. If your own trusted
network is shown as `Public`, change it in *Settings > Network & internet*, in the properties of the
connection, to *Private network*. Leave networks in cafes, hotels and similar places on public.

**3. Allow the port in Windows Firewall**

Open PowerShell with *Run as administrator* and add a rule. Use your port number if you changed it:

```powershell
New-NetFirewallRule -DisplayName "ElectrodeDraft" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8000 -Profile Private,Domain -RemoteAddress LocalSubnet
```

`LocalSubnet` admits only computers in the same subnet. If the other computers are in a different
one, for example in another department, replace it with their range, such as `192.168.2.0/24`.

Windows may also ask on the first start whether Python may communicate on the network. Allowing it
there opens all ports for Python, so the rule above is narrower. Cancelling creates rules that
*block* Python, and these override the rule above (see the table below).

**4. Open the page on the other computer**

Enter the address marked *Other computers*, including `http://` and the port. `localhost` always
means the computer on which it is typed, so it does not work there.

**If the other computer cannot connect**

| Check | What to do |
| --- | --- |
| Does the address work on the server itself? | If not, check that the server is running and was started with `--lan` |
| Is the port reachable? | On the other computer run `Test-NetConnection 192.168.1.20 -Port 8000`. `TcpTestSucceeded` must be `True` |
| Does the firewall block Python? | Open `wf.msc` > *Inbound Rules* and disable or delete the blocking rules for Python |
| Are the port in the rule and the network profile right? | Repeat steps 2 and 3 |
| Are both computers in the same network? | Guest Wi-Fi and access points with client isolation separate devices |
| Is there other security software or a company policy? | Ask your administrator to open the port |
| Did it work before? | The address may have changed. Read it again from the server window, or reserve a fixed address in the router |

The server stops when its window is closed, when you sign out, or when the computer sleeps.

**Stop publishing**: press Ctrl+C, then remove the rule in PowerShell as administrator:

```powershell
Remove-NetFirewallRule -DisplayName "ElectrodeDraft"
```

### Other web servers

`dist/` can be copied to any static web host and also works in a subfolder. The server should send
`.wasm` files as `application/wasm`.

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

Changing the source requires Node.js 22 or later.

```sh
npm install
npm run dev
npm run typecheck
npm test
npm run build
```

`npm run build` updates `dist/`. Commit it together with the source: users without Node.js run this
copy, and CI fails if it does not match.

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
