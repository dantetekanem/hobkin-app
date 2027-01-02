---
{
  "id": "035-canvas-drawings",
  "title": "Canvas: drawings, one per Hobkin, and saving",
  "kind": "work",
  "status": "doing",
  "depends": ["030-canvas-panel", "034-durable-hobkins"],
  "updated": "2027-01-01"
}
---
# Canvas: drawings, one per Hobkin, and saving

## Outcome

The canvas becomes something a Hobkin draws on as well as a window onto a site. The main Hobkin and every durable Hobkin has a canvas of its own. Each one shows either a web page or a drawing: an HTML document the Hobkin wrote, which can be a whiteboard, a diagram, a Mermaid chart, a mock-up of a site or anything else HTML can hold. The main Hobkin's canvas is the panel over the screens, as before. A durable Hobkin's canvas opens on that Hobkin's own page. The user can save a drawing as an HTML file. Both kinds of Hobkin learn the canvas from one small skill and use the same commands. Since `040-canvas-board` the main Hobkin's canvas is a place on the right side, a durable Hobkin's canvas forms a split with its page, and a redraw changes the drawing in place.

## Decisions

### One canvas per Hobkin, kept under the home

- Hobkin keeps the canvases in `canvas/` under the home: `state.json` says, for `main` and for each durable Hobkin's id, whether its canvas is open, whether it shows a page or a drawing, the page's address, the title and a revision number. A drawing is the file `canvas/<owner>.html`.
- A drawing is one whole HTML document of at most 2 MiB. Drawing again replaces it and raises the revision.
- Drawings survive a restart. A browser stays open only for a surviving conversation or waiting session. A preview served from the previous host's memory expires with that host.
- Agents close only the browser or tab they used for the task as soon as navigation ends, even on a partial result. They leave it open for a requested preview, an active handoff or a required stop. After a handoff they close it when finished and permitted. This is guidance, not an automatic close on every turn.
- Ending a temporary session or resetting the main chat closes its browser. An idle turn is not an end. Recovery closes orphaned pages before the first live window update, without reopening old URLs.
- Ending a durable Hobkin closes its canvas. The drawing file stays.

### The commands

- `hobkin canvas show <url> [--title]`, `hobkin canvas draw <file> [--title]` (or `-` for standard input), `hobkin canvas read`, `hobkin canvas save [path]` and `hobkin canvas close`. Each takes `--hobkin <id>` for a durable Hobkin's canvas and acts on the main Hobkin's without it. They write the store directly and the window follows within a second.
- `read` returns the canvas's state and the path of its drawing, so a Hobkin can open what it drew and carry on from it.
- `save` copies the drawing to `path`, or to the Downloads folder under a name made from the title, never over an existing file, and returns where it went.
- The same five actions are host commands, `canvas.show`, `canvas.draw`, `canvas.read`, `canvas.save` and `canvas.close`, each with an optional `hobkin` id. The window's buttons call them, and the main Hobkin can run them through its `client` tool.
- A page's address keeps the rule of `030-canvas-panel`: http or https, with a host and no sign-in in it. The rule runs in the commands and again in the host before the window is told.

### The skill

- One short file in Hobkin, `prompts/canvas.md`, says what the canvas is for, the five commands, and how to draw: a whole HTML document that stands by itself, styles and scripts inline, a library loaded from a CDN only when the drawing needs one, light and dark both readable, and `read` before changing a drawing someone already has open.
- The main Hobkin gets it with its other prompts. A durable Hobkin gets it in its directions, with its own id for `--hobkin`, on Pi and on Claude Code alike.

### Showing a drawing

- The host serves each drawing on the loopback port it already listens on, at an address with a random key in it, and tells the window that address with the revision. The window frames it like any page.
- A drawing runs scripts and never has an origin of its own: the frame's sandbox leaves `allow-same-origin` out, and the host sends the same sandbox as a Content-Security-Policy header, so opening the address in a browser changes nothing. It cannot reach the window, the host's socket or other drawings.
- A drawing may load from the network, since a Mermaid chart or a map needs it.
- ~~When the revision changes, the frame loads the drawing again.~~ Retired on 2026-11-14: a revision changes the drawing in place, or loads fresh behind the one on screen. See 040 A10.

### The panel

- ~~The panel takes the canvas it shows: the main Hobkin's over the screens, and a durable Hobkin's on that Hobkin's page. Each keeps its own width.~~ Retired on 2026-11-14: the main canvas is a place on the right side and a durable Hobkin's forms a split with its page, both the right side's width. See 040 A1 and A5.
- ~~The bar shows the title, then Reload, Save for a drawing, Open in the browser and Close. Save writes the file and says where, with a button that opens it.~~ Retired on 2026-11-14: the same controls are the canvas group in the menu's second row. Save still says where the file went and offers to open it. See 040 A2.
- Closing the panel closes that canvas for its Hobkin too, as in `030-canvas-panel`.

## Out of scope

- Publishing a drawing to the web. That comes with premium.
- Hobkin reading the page it shows: no screenshots, no DOM access and no clicks.
- Changing a drawing in pieces. A drawing is replaced whole.
- The user drawing on the canvas, or an address bar.
- The Pages screen and block pages of `013-hobkin-access`. A drawing is HTML in a sandbox and takes their place for free-form pages.
- A choice of where the panel sits.

## Acceptance

- A1. `hobkin canvas draw` with an HTML file opens that Hobkin's canvas on a drawing with the title given, and drawing again replaces it and raises the revision. A file over 2 MiB, or one that is not text, is refused and the canvas stays as it was.
- A2. `hobkin canvas show` opens the canvas on an http or https page and refuses any other address. `close` closes it. `--hobkin <id>` acts on that Hobkin's canvas and leaves the main one alone.
- A3. `hobkin canvas read` gives the state and the drawing's path. `hobkin canvas save` writes the drawing to the path given, or to Downloads under a name from the title, and never replaces a file.
- A4. On restart, keep drawings and pages with a live owner and source. Close orphaned browsers, including hidden ones that missed the opening update.
- A5. The host tells the window each canvas, the main one and each durable Hobkin's, when it changes and with every reset. A change made by the `hobkin canvas` command reaches the window within a second.
- A6. A drawing is served only at its keyed address, as HTML that is never cached, with a sandbox header that leaves out its own origin. A wrong key, another path or another method gets nothing.
- A7. The main Hobkin's `client` tool lists and runs `canvas.show`, `canvas.draw`, `canvas.read`, `canvas.save` and `canvas.close`.
- ~~A8. The frame for a drawing allows scripts and never its own origin, and it loads again when the revision changes. A page on this Mac keeps the rule of `030-canvas-panel`.~~ Retired on 2026-11-14: the sandbox rule holds, and a revision changes the drawing in place. See 040 A9 and A10.
- ~~A9. The main Hobkin's canvas shows over the screens and a durable Hobkin's on its own page. Closing one leaves the other.~~ Retired on 2026-11-14. See 040 A1 and A5.
- A10. Save, on a drawing, writes the file, says where it went and offers to open it. A page has no Save.
- A11. The main Hobkin's prompts and a durable Hobkin's directions both hold the canvas skill, and the durable Hobkin's name its id.

## Proof

Formal store model: [CanvasDrawings.tla](../tla/canvas/CanvasDrawings.tla) and [CanvasDrawings.cfg](../tla/canvas/CanvasDrawings.cfg). A1/A2 map to Draw, Show, Close and Reject; InitSafe, StepSafe and DrawIsolation cover display consistency and draw ownership. The model assumes serialized successful writes, validated inputs and bounded revisions. It abstracts file contents, titles and keys. Joint invariants with 030-canvas-panel, 034-durable-hobkins and 040-canvas-board remain to be modeled. A3, A5–A7, A10 and A11 have implementation checks below but are not formally proved here; live timing and Save presentation require separate empirical evidence.

- A1. `hobkin/test/cli-canvas.test.mjs` › "a drawing opens the canvas, replaces the last one and stays within its size"
- A2. `hobkin/test/cli-canvas.test.mjs` › "a page opens, only http and https, and each Hobkin has its own canvas"
- A3. `hobkin/test/cli-canvas.test.mjs` › "read gives the drawing's path and save never replaces a file"
- A4. `packages/hobkin/test/cli-jobs-live-until-done.test.mjs`, `packages/hobkin/test/cli-run-waits.test.mjs`, `host/test/canvas.test.ts`, `ui/test/browser-sessions.test.ts` and `integrations/browser/test/background-routing.test.ts` cover recovery, end and window cleanup. [BrowserOwnership](../tla/canvas/BrowserOwnership.tla) models one page through recovery and retirement, assuming successful store writes, message delivery and eventual completion of native work.
- A5. `host/test/canvases.test.ts` › "the window is told each canvas, and a change on disk reaches it". The bounded [CanvasFolderWatch model](../tla/host/CanvasFolderWatch.tla) and [TLC configuration](../tla/host/CanvasFolderWatch.cfg) check attachment and stop safety across two homes. They do not prove filesystem event delivery or refresh timing.
- A6. `host/test/canvases.test.ts` › "a drawing is served only at its keyed address, sandboxed and uncached"
- A7. `host/test/canvases.test.ts` › "Hobkin draws, reads, saves and closes through the client tool"
- ~~A8. `ui/test/canvas-panel.test.ts` › "a drawing runs scripts without an origin and reloads on a new revision"~~ Retired with A8.
- ~~A9. `ui/test/canvas-panel.test.ts` › "each Hobkin's panel follows its own canvas"; check: draw on the main canvas and on a durable Hobkin's, and close one.~~ Retired with A9.
- A10. `ui/test/canvas-panel.test.ts` › "Save shows for a drawing only and says where the file went"; check: save a drawing and open it from the note.
- A11. `hobkin/test/cli-canvas.test.mjs` › "the main prompts and a durable Hobkin's directions hold the canvas skill"

## Steps

- [x] S1 (A1, A2, A3, A4, A11). Hobkin: the canvas store, the `hobkin canvas` command and the skill.
- [x] S2 (A5, A6, A7). Host: canvases read from the store, the drawing's address, and the five commands.
- [ ] S3 (A8, A9, A10). The panel per Hobkin, drawings and Save.
- [ ] S4 (A9). The window's frame rule: a packaged app's Content-Security-Policy has no `frame-src`, so it refuses every framed page, drawings included. Adding `frame-src http: https:` to `src-tauri/tauri.conf.json` restarts the running app, so it waits for the user's word.

## Open questions

- A drawing can load from the network and send what is on it anywhere. That is what makes a Mermaid chart or a live page possible. Should drawings be offline unless the user allows the network for one?
- Save goes to Downloads without asking where. A save dialog needs Tauri's dialog plugin, which is an install and an app restart.
