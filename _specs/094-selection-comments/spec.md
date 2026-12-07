---
{
  "id": "094-selection-comments",
  "title": "Comment on any text selected in the window",
  "kind": "work",
  "status": "doing",
  "depends": ["003-chat", "034-durable-hobkins", "012-reports-actions"],
  "updated": "2026-12-06"
}
---
# Comment on any text selected in the window

## Outcome

Selecting text anywhere in hobkin's window shows a small menu beside it. Comment puts the slice above the message box it belongs to, and it goes as a quote with the user's next message there (the user, 2026-12-06: "if i do select a text in a hobkin window, it should show some options like "Comment this", which will let me reference that part in a response, almost like replying reports work, but i can slice anything"). Copy copies it.

## Decisions

- The menu (`ui/src/features/selection/SelectionMenu.tsx`) shows after a selection made with the pointer or the keyboard, outside text boxes: above it, or below when there is no room. Pressing it keeps the selection. It hides on Escape, a press elsewhere, an empty selection, or when the selection scrolls out of view. An area marked `data-no-selection-menu` never shows it.
- A slice goes to the box of the page it was picked on: a durable hobkin's page marks its box with `data-quote-box`, and everything else goes to the main conversation's box (`slice.ts`). Its chip says where it came from when that is not the box's own page: an agent's page, another screen by its name, or hobkin's main conversation.
- Slices wait above their box as chips, like a report being replied to: at most 6 a box, the same words once, each at most 3,000 characters with its spacing tidied. Drop removes one (`quotes.ts`, `QuoteChips.tsx`).
- Sending takes the box's slices and puts them before the words as Markdown quotes, each after a line saying where it came from when that is known. A send that fails puts them back, ahead of any picked meanwhile.
- Slices live in the window's memory only: they are not drafts and do not survive a reload.

## Out of scope

- More actions in the menu, and integrations adding their own.
- Comments kept on the text itself, as annotations.
- Selections inside text boxes, or inside an integration's sandboxed screen.

## Acceptance

- A1. A message with slices sends each as a Markdown quote, with where it came from, before the words.
- A2. A slice is tidied and cut to its limit.
- A3. Slices wait per box, the same words once and at most 6, and Drop removes one.
- A4. A send takes its box's slices, and one that fails gives them back ahead of any picked meanwhile.
- A5. Selecting words of a reply shows Comment and Copy beside them. Comment puts the words above the message box of that page, and the next message there sends them as a quote.

## Proof

- A1. `ui/test/selection-quotes.test.ts` › "a message with quotes sends each as a Markdown quote, with where it was picked, before the words"
- A2. `ui/test/selection-quotes.test.ts` › "a slice is kept without the space around its lines, and a long one is cut"
- A3. `ui/test/selection-quotes.test.ts` › "quotes wait per box, the same words once, the oldest going past the limit, and Drop removes one"
- A4. `ui/test/selection-quotes.test.ts` › "a send takes the quotes of its box, and one that does not go gives them back ahead of any picked meanwhile"
- A5. check: select words of a reply in the main conversation and on a durable hobkin's page. The menu shows beside them, Comment adds a chip above that page's box, and sending puts the words before the message as a quote.
