---
{
  "id": "008-review-code",
  "title": "Change Review: the code panel",
  "kind": "work",
  "status": "doing",
  "depends": ["007-review-story"],
  "updated": "2026-11-09"
}
---
# Change Review: the code panel

## Outcome

Double-clicking a node shows its code. A panel rises from the bottom to 30% of the window while the graph moves up and re-centers, so the node stays in view above its code. The panel shows the change the way GitHub does, with the surrounding lines within reach. Code is the extra: the graph stays on screen.

## Decisions

- The panel belongs to the canvas. The conversation is not covered.
- It opens with a spring, and the camera re-frames the focus in the same movement. It closes the same way in reverse.
- Highlighting uses Shiki's core build with the JavaScript regex engine, so no WebAssembly is loaded. A language grammar is loaded the first time a file of that language is shown. Unknown languages show as plain text.
- Two themes: a light theme for light mode and Dracula for dark mode. Both are applied as CSS variables, so a theme change recolors the code without highlighting it again.
- The diff is drawn by the client's own component on top of Shiki tokens and the `diff` package: one column (unified) by default, two columns as an option. `@pierre/diffs`, which pi-coder uses, was considered. It brings its own theming and a larger Shiki setup, and the panel needs this palette, these animations and note markers, so the first version draws its own.
- A row shows the old and new line numbers, a marker for added or removed, and the highlighted line. Added and removed lines are tinted. Words that changed within a line are tinted more strongly.
- Vicinity: three unchanged lines show around each group of changes. Controls between groups reveal more lines above or below, twenty at a time, and a control shows the whole file.
- The lines of the current story step have an accent bar at the left. Other changes in the same file are slightly dimmed.
- A node with ranges in several files shows them as tabs.
- Highlighting runs in a worker, and long files are drawn with a virtual list.
- The panel's height can be dragged between 20% and 70% of the window, and the height is remembered.

## Out of scope

- Editing code.
- Running or debugging.
- Image and binary diffs beyond naming the file.

## Acceptance

- A1. Double-click or Enter on a node opens the panel from the bottom to 30% of the window height in 450ms or less. During the same movement the graph re-centers, and when it settles the focus node is fully visible above the panel.
- A2. The conversation remains visible and usable while the panel is open.
- A3. The panel shows the node's change as a diff: added and removed lines tinted, old and new line numbers, and changed words within a line tinted more strongly.
- A4. Three unchanged lines surround each group of changes. "Show more" above or below a group reveals twenty more lines each time, and "Whole file" shows every line.
- A5. Code is colored with the light theme in light mode and with Dracula in dark mode. Switching the theme recolors open code with no reload and no new highlighting request.
- A6. Opening a TypeScript file downloads the TypeScript grammar and no other language. The highlighter without grammars (core, engine and both themes) is 150kB gzipped or less.
- A7. Escape closes the panel and the graph returns to the framing it had before.
- A8. Dragging the panel's top edge resizes it between 20% and 70% of the window, the graph re-frames as it moves, and the height is the same after a restart.
- A9. A 5,000 line file opens in under 300ms to first lines and scrolls at 60 frames per second.
- A10. An added file shows every line as added, a deleted file every line as removed, a renamed file its old and new paths, and a binary file a line saying it is not shown.
- A11. With reduced motion on, the panel and the graph take their new places with a fade and no travel.

## Proof

- A1. check: open the sample review in the Tauri window, double-click three nodes in different columns, and measure with the timing overlay.
- A2. check: with the panel open, type and send a message.
- A3. `ui/test/diff-rows.test.ts` › "builds rows with line numbers, markers and changed words"
- A4. `ui/test/diff-rows.test.ts` › "shows three lines of context and expands by twenty"
- A5. `ui/test/highlight.test.ts` › "emits both themes as variables in one pass"
- A6. check: `pnpm check:bundle` reports the highlighter chunk size, and the network panel shows one grammar request.
- A7. check: open, press Escape, compare the framing.
- A8. check: drag to both limits, restart.
- A9. check: open the 5,000 line sample file and read the timing overlay.
- A10. `ui/test/diff-rows.test.ts` › "handles added, deleted, renamed and binary files"
- A11. check: reduced motion on, open and close the panel.

### Formal panel selection model

`_specs/tla/review/ReviewCodeSelection.tla` and `_specs/tla/review/ReviewCodeSelection.cfg` model the graph panel's selection ownership. `Navigate` abstracts opening and following a different code target (session.ts `openCode` and `apply`); `Pick` abstracts UI selection of a line on that target (`selectLines`); `Close` abstracts closing (`closeCode`). `InitialSelection` and `PreserveSelection` establish that selection is empty or belongs to the displayed target, including on close (A7, part of A1). The two abstract targets stand for distinct graph nodes, not every tab or file. The UI must supply a selection for the displayed target; the store setter alone does not enforce this assumption. The model assumes a fresh session and does not cover restore, tab changes or arbitrary setter calls.

The story movement boundary with [007-review-story](../007-review-story/spec.md) (A3) uses `_specs/tla/review/ReviewStoryPanelFit.tla` and `_specs/tla/review/ReviewStoryPanelFit.cfg`. The module extends `ReviewStory` and instantiates `ReviewPanelShare`: `Move` follows story navigation, `Toggle` opens or closes the code panel, and `Cover` follows resize or restore. `FrameFits`, `Initial` and `Preserve` prove valid seen steps, saved-share agreement and joint containment for two representative square focus extents and the existing finite share requests. Zoom is in quarter units; positive available room, known node rectangles, atomic settled updates and no manual pan are assumed. All focus nodes take precedence over preferred reading size. `StoryLayer.tsx` calls `frameStep` on movement or panel-height changes; `ui/test/review-camera.test.ts` › "story and panel changes preserve the settled ReviewStoryPanelFit containment trace" checks projected real rectangles over six settled states and rejects stale framing. `ui/test/review-code-toggle.test.ts` › "story visits and panel changes preserve the joint navigation, share and frame invariant" exercises actual session navigation, persisted share and projected camera geometry together, rejecting an incompatible saved share. Animation and actual mounted coverage are not established by this model. The installed React Flow programmatic `setViewport` forwards the transform to D3 without an explicit minimum-zoom clamp; this source inspection does not establish native behavior. `ui/test/review-code-toggle.test.ts` › "graph code selection follows ReviewCodeSelection traces" compares the real store's open, pick, move, pick and close states against the model's allowed trace and rejects a deliberately stale selection on the move. A2, A3–A6 and A8–A11 are outside this selection model; rendering, timing, grammar requests, bundle size, persistence and reduced motion require separate evidence. The existing manual checks remain necessary.

### Formal diff expansion model (A4)

`_specs/tla/review/ReviewDiffGap.tla` and `_specs/tla/review/ReviewDiffGap.cfg` model the remaining hidden rows of a single complete-file middle gap. `Expand` and `Whole` map to `expandGap` and `showWholeFile`; the projection is the visible gap count from `unifiedRows` (`gapsOf` and `shown`). `InitialBounds` and `RevealSafety` prove that revealing a gap never increases its hidden count and never exceeds its original size. The sample starts with 53 hidden rows after the initial three lines of context; it assumes one fixed complete diff, a visible middle gap, no target change and no partial patch. Both directions have the same count effect; row identity and the initial three-line placement are checked separately by `ui/test/diff-rows.test.ts`. The test "the middle gap follows ReviewDiffGap reveal traces" compares the real count trace with the model and checks the whole-file transition. This local projection does not change story or camera state.

### Formal panel share model (A8)

`_specs/tla/review/ReviewPanelShare.tla` and `_specs/tla/review/ReviewPanelShare.cfg` model the default, clamped resize and restoration of the saved share in integer percentage units. `Resize` corresponds to `CodePanel.tsx`'s `resize` calling `clampShare` and `setPanelShare`; `Restore` corresponds to `memory.ts`'s persisted-state merge and `ReviewScreen.tsx`'s default share. `InitialShare` and `PreserveShare` prove the bounds and saved-share agreement for finite inputs in the sample. The model assumes a fresh store, a successful synchronous write and no arbitrary writes bypassing the resize handler. The check "the saved panel share survives a fresh review memory store" in `ui/test/review-mode.test.ts` exercises the storage half with already-clamped inputs. It does not exercise the mounted resize handler, real disk persistence or the camera's re-framing during drag; those still need native evidence. The story-camera boundary remains as described above.

### Formal grammar request cache (A6)

`_specs/tla/review/ReviewGrammarCache.tla` and `_specs/tla/review/ReviewGrammarCache.cfg` model the promise cache in `languages.ts` (`loadGrammar`). `First`, `Repeat` and `Unknown` represent first requests, repeated requests and requests for null or ordinary unsupported language names. `InitialCache` and `PreserveCache` show that only requested supported keys are recorded and these keys are retained. The model abstracts two supported languages and the request cache, not asynchronous worker delivery, promise failure, inherited object property names, grammar-internal dependencies or actual network traffic. The focused highlighting tests check promise identity, distinct requests, unknown-language fallback and the loaded-language list. A5's existing token test checks both theme colors in one pass; mounted theme switching, network and bundle size remain empirical checks. This cache belongs to the code display and does not change story state.

### Formal highlight delivery (A9)

`_specs/tla/review/ReviewHighlightChunks.tla` and `_specs/tla/review/ReviewHighlightChunks.cfg` model the contiguous prefix delivered by `highlightWith` in `highlight-core.ts`. `NextChunk` corresponds to the generator's loop and `Plain` to its no-grammar branch. `InitialPrefix` and `PreservePrefix` prove bounds and monotonic delivery for a five-line file with two-line chunks. Assume a successfully completed request, positive chunk size, and that the tokenizer returns one output line per source line. The check "highlight delivery follows ReviewHighlightChunks prefix traces" compares both paths against real output offsets and lengths. It does not prove virtual-list behavior or performance.

### Coverage map

| Criterion | Logical evidence | Separate empirical evidence still needed |
| --- | --- | --- |
| A1 | `ReviewCodeSelection.Navigate`, `PreserveSelection`; Enter test | Double-click, spring timing and camera containment |
| A2 | Conversation is outside the panel's modeled state | Mounted conversation interaction |
| A3 | Pure diff-row test: line numbers, markers and changed words; no transition | Rendered tint and emphasis |
| A4 | `ReviewDiffGap.Expand`, `Whole`, `RevealSafety`; context and trace tests | Mounted controls |
| A5 | Pure token test: both theme colors from one pass; no transition modeled | Mounted theme switch without a request |
| A6 | `ReviewGrammarCache.First`, `Repeat`, `Unknown`, `PreserveCache` | Network and gzipped bundle size |
| A7 | `ReviewCodeSelection.Close`, `PreserveSelection`; Escape test | Restored camera framing |
| A8 | `ReviewPanelShare.Resize`, `Restore`, `PreserveShare` | Drag, camera movement and actual restart |
| A9 | `ReviewHighlightChunks.NextChunk`, `Plain`, `PreservePrefix` | First paint and frame rate |
| A10 | Pure diff-row classification test; no transition | Rendered added/deleted/renamed/binary states |
| A11 | No transition modeled | Reduced-motion fade and absence of travel |

No model proves the rendering requirements. The passive tests establish logical output, bounded history and settled framing only; mounted camera and panel behavior still need separate evidence.

## Steps

- [ ] S1 (A5, A6). The highlighter: core build, JavaScript engine, lazy grammars, both themes as variables, in a worker.
- [ ] S2 (A3, A4, A10). Diff rows from two file sides: line numbers, markers, changed words, context and expansion.
- [ ] S3 (A1, A2, A7, A8, A11). The panel: opening and closing with the camera, resizing, tabs for several files.
- [ ] S4 (A9). The virtual list and timing for long files.
