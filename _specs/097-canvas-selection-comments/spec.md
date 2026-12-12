---
{
  "id": "097-canvas-selection-comments",
  "title": "Comment on words selected on a canvas",
  "kind": "work",
  "status": "doing",
  "depends": ["094-selection-comments", "036-canvas-browser", "040-canvas-board"],
  "updated": "2026-12-12"
}
---
# Comment on words selected on a canvas

## Outcome

Selecting words on a canvas works as it does on every other screen: a small menu with Comment and Copy shows above them, and Comment puts them above the message box of the hobkin whose canvas it is, the one that drew the drawing or showed the page, to go as a quote with the next message there. It works on a drawing and on a web page in the canvas's browser. The user, 2026-12-11: "hobkin in browser/canvas mode, i want the same support as normal screens, which i select and i can comment, and this will be to connect to the agent rendering it".

## Decisions

### Whose box
- A comment on the main canvas goes to the main conversation's box, one on a durable hobkin's canvas to that hobkin's talk box, and one on a session's canvas (`session-<name>`) to the talk box on that session's page (`ui/src/features/canvas-panel/comments.ts`). The box takes the keyboard, as in `094-selection-comments`.
- A session's page takes quotes for this: its box shows them as chips and sends them first, once, and gives them back when a send fails, as a durable hobkin's page does (`RunPage.tsx`). Words selected on the session's page itself still go to the main conversation, as `094-selection-comments` has it.
- The quote says where it was picked: `On the canvas drawing “<title>”`, the title cut at 80 characters, or `On the canvas page <address>`, the address the page is on, only http or https without a sign-in, cut at 300 characters.

### A drawing
- A drawing's frame has no origin of its own, so the window cannot read its selection. The runtime the host puts in every drawing tells the window instead, in the messages of `040-canvas-board`: `selection` with the words, at most 20,000 characters, and their box in the frame's viewport; the same with `moved` as the drawing scrolls or changes size; and `text: null` once they end. The window answers `unselect` after Comment (`runtime.js`, `live-frame.ts`).
- The rules are the window's own: words selected with the pointer or the keys, never in a text field or under `data-no-selection-menu`, never only space. The menu goes on a press, when the words leave the drawing's view, on Escape and when the selection ends. A move only follows words already offered, so a menu the user dismissed never comes back.
- With words offered, the first Escape in the drawing lets them go and the menu with them; the next one closes the canvas, as before.
- Only the frame on screen offers words, each frame under a name of its own, and a frame a fresh one replaced has its words withdrawn (`LiveDrawing.tsx`, `ui/src/features/selection/framed.ts`). Letting go after Comment withdraws too, so words offered meanwhile never keep a menu over words no longer selected.
- The window's menu draws over the drawing, placed from the frame's place in the window. Copy copies from the window.

### A page in the canvas's browser
- A native view draws over everything in the window, so the window's menu cannot show over a page. The shell puts a script in WebKit's private client world of each page, where the page's scripts cannot reach it. It draws the same menu over the selected words, in the app's light and dark colors, in a closed shadow root. Copy copies in the page. Comment reaches the shell through a message handler that exists only in that world, and only from a real click. The shell takes a message only from the main frame of its browser's current view, in that world, as a JSON object no longer than a comment can make. It moves the keyboard to the window first and then sends `canvas-browser:comment` with the words and the page's address, so the window's own focusing of the box comes last (`src-tauri/src/browser/selection.rs`, `selection.js`).
- While that menu shows, the shell does not tell the window of an Escape, so the first Escape hides the menu and the next closes the canvas (`040-canvas-board` A14). A real Escape in a page with no menu says so again, so a word from a page already gone never keeps Escape from the window for more than one press.
- This part changes the shell, and the window is a `tauri dev` build that rebuilds and restarts on any change there, ending every agent running in it. So it waited as a patch beside this spec until the user's word, and went in on 2026-12-12, once the hobkins then at work had finished.
- The host reads the drawing runtime once per start, so the drawing half shows after the host's next start too.

## Out of scope
- A page framed without the shell's browser: that frame is another origin's.
- Words in a page's own frames, and in a drawing's or a page's text fields.
- A custom palette on the page's menu: it follows light and dark only.

## Acceptance
- A1. A drawing tells the window of words selected in it, with their box, only when the menu can act on them: never only space, never out of its view, and cut at 20,000 characters.
- A2. The window takes a drawing's word on its selection only as the contract has it, and places the words where the frame is in the window.
- A3. A comment on a canvas goes to the box of the hobkin whose canvas it is, with where it was picked.
- A4. The menu shows the newest selection. A drawing's move or end changes only its own words' menu, and a move never brings a menu back.
- A5. Once the window has heard all a drawing said, its menu shows that drawing's words only while they are still selected there, and only for the frame on screen or one leaving it.
- A6. Selecting words in a drawing on the main canvas and on a durable hobkin's canvas shows Comment and Copy above them. Comment adds a chip above that hobkin's box with where they were picked, and the next message there sends them as a quote. The first Escape in the drawing hides the menu, the next closes the canvas.
- A7. Selecting words in a page in the canvas's browser shows the same menu. Comment adds the chip above the box of the hobkin whose canvas it is, and the box takes the keyboard. The first Escape hides the menu, the next closes the canvas.
- A8. The page's script and its message handler are out of the page's reach, and the shell takes a comment only from the page's main frame, in the private world.

## Proof

Formal model: [CanvasSelection.tla](../tla/canvas/CanvasSelection.tla), [TLC configuration](../tla/canvas/CanvasSelection.cfg). `Select`, `Move`, `OutOfView`, `Collapse` and `Unselect` are the runtime's words; `Deliver` is `LiveDrawing`'s `select` with `afterFramed`; `Dismiss` and `Comment` are the menu's; `Swap` and `Settle` are a fresh frame taking the screen and the window withdrawing the old one's words. A frame's messages on their way are kept as their count and the last one's kind, the head of a longer queue being any kind, which covers every order. `letGo` is history only: without it every state an unselect reaches is also reached by a dismissal and a collapse. With two frames and two messages on their way, TLC (run `20261212-034551-canvasselection-owh3`) found 4,840 distinct states at depth 18, every action finding new ones, and every invariant held. TLAPS proved `InitInv`, `StepInv`, `AlwaysInv` and `QuietNoStale` for any number of frames, all 60 obligations under `--strict`. A copy in which the frame let go without withdrawing broke `NoStaleMenu` in 9 steps. The model covers the order of messages, not the browser's selection itself, its geometry or the native half.

- A1. `host/test/canvas-runtime.test.ts` › "the window is told of words selected in the drawing, where they sit, and never of space or words out of view"
- A2. `ui/test/canvas-selection-comments.test.ts` › "words selected in a drawing reach the window only as the contract has them" and › "words in a drawing sit in the window where its frame is, and nowhere once out of its view"
- A3. `ui/test/canvas-selection-comments.test.ts` › "a comment on a canvas goes to the box of the hobkin whose canvas it is, saying where it was picked"
- A4. `ui/test/canvas-selection-comments.test.ts` › "a drawing offers its words to the menu, moves and withdraws only its own, and never another’s"
- A5. `CanvasSelection.tla` › `NoStaleMenu` and `MenuOnScreen` (TLC), and `QuietNoStale` from the inductive `Inv` (TLAPS).
- A6. check: after the host's next start, ask the main hobkin and a durable hobkin each to draw something with words, select words in each drawing, press Comment, send. Then select again and press Escape twice.
- A7. `ui/test/canvas-page-selection.test.ts` › "the menu takes words selected in the page, never words being typed, only space, or its own" and › "Escape tells the shell the menu is gone, and a page cannot press it for the user"; `src-tauri/src/browser/selection.rs` › `escape_is_the_menus_while_it_shows_and_the_windows_once_it_goes`. check: show `https://example.com` on the main canvas, select words, press Comment, send; then select again and press Escape twice.
- A8. `src-tauri/src/browser/selection.rs` › `anything_else_the_page_says_is_refused`, `a_message_longer_than_any_comment_can_make_is_refused_unread`, `the_page_says_that_the_menu_showed_or_went_and_what_the_user_commented_on` and `a_long_comment_is_cut_to_its_limit_without_cutting_a_character_in_two` (`cargo test --lib browser::`). check: in the page's inspector, `window.webkit?.messageHandlers?.hobkinSelection` is undefined.

## Steps
- [x] S1 (A1, A2, A3, A4). The drawing's runtime, the window's menu for a drawing's words, the canvas's comment rules, and the window's side of a page's comment, with tests.
- [x] S2 (A5). The model and its proof.
- [x] S3 (A7, A8). The shell's side: the page's menu in the private world, the message handler, Escape and the keyboard. Built and tested against this tree in a copy first (the browser module's 28 Rust tests and the page script's 6 pass), and applied on the user's word on 2026-12-12.
- [ ] S4 (A6, A7). Check in the window after the restart. Checked on 2026-12-12 on a durable hobkin's canvas: words selected in a drawing, and in a post on a live blog reached through its home page, each came to that hobkin as a quote saying where it was picked, with the next message. Not yet tried: Escape twice, and the main canvas.

## Open questions
- Words selected on a session's page go to the main conversation (094), while a comment on its canvas goes to the session. Marking the session page's box with `data-quote-box` would send both to the session.
- The page's menu follows the Mac's light or dark appearance. If the app's theme differs from the Mac's, the menu can be the other one. Following the app's theme needs the window to tell the shell its colors.
