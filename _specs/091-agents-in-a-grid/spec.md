---
{
  "id": "091-agents-in-a-grid",
  "title": "Up to six agents on one screen, three across and two down",
  "kind": "work",
  "status": "doing",
  "depends": ["090-agents-side-by-side"],
  "updated": "2026-12-05"
}
---
# Up to six agents on one screen, three across and two down

## Outcome

The agent screen holds up to six agents at once, never more than three across or two down: two by two, three in a row, three by two, or a shape between, such as three over two. Dropping an agent on a side of a page already sharing the screen puts it beside that page while there is room that way, and dropping it on the middle of a page puts it in that page's place. Every page keeps its own header, conversation and talk box, all live. A page's face moves it beside another page or swaps the two, the lines between pages resize them, and Separate in a page's header takes that one page off the screen while the others stay.

## Decisions

### The user's words

- 2026-12-04, after `090-agents-side-by-side` shipped: "the multi-agents screen feature is great, but only work for 2 agents now. I want a max of 4, so is a 2x2 grid", then "or a 3x1", then "actually, make it support 3x2", then "max".

### The grid

- At most three pages across and two down, so six at most. The pages stand in lines: columns side by side, each holding one page or two one over the other, or rows one over the other, each holding up to three pages side by side. Which one follows from how the pages were dropped, and a grid left with a single line stands its pages the other way, so two pages one over the other are always two rows.
- Dropped on the page of an agent alone, an agent takes the nearest side, half of the room each, as in 090.
- Dropped on a side of a page in a grid, an agent stands beside that page: a line of its own when the side is across the lines, a place in that page's line otherwise. It takes as much room as its new neighbors have on average, so even pages stay even. A side that would make four across or three down offers the page's place instead.
- Dropped on the middle of a page, the middle two fifths across and down, an agent takes that page's place and its size, and that page leaves the screen. With six pages every drop does this.
- A page of the grid dragged by its face onto a side of another page moves there. A page alone in its column or row keeps its size when it lands as a column or row of its own, so two pages trading sides each keep theirs. Dropped on the middle of another page, the two swap places and sizes. Over its own page it lands nowhere.
- An agent dragged out of another grid leaves it, which keeps its other pages, or comes apart when one is left.
- The agent dropped becomes the open agent, with the keyboard in its talk box.
- From the keyboard, answering 090's open question: in the agents list, walked from an agent's page, Shift+Enter puts the selected agent beside the page open before the walk, on its right or else below it, or beside another page of its grid when that page has no room. It never takes a page's place, and does nothing when the agent is already on that screen, the grid holds six, or the walk began on another screen.

### Leaving

- Separate stands in every page's header, left of End ⌃X, and takes that page off the screen. The others stay where they were and close the gap; the last one left shows alone. ⌃Z presses Separate on the open page. When the open page leaves, the keyboard goes to the page among the others that joined last, so ⌃Z pressed again and again takes the pages off in the reverse order they came. This changes 090, where Separate always went back to the page open before the pair formed.
- Ending an agent of the grid with End takes its page off the same way.
- A grid with an agent gone from the list keeps its page while the user is on the grid, and loses it once they leave.
- A page fades only when another takes its place on the agent screen. When the whole screen goes, the pages on it stay as they are and the slide carries them off, and none is drawn a second time (2026-12-26, `PagePresence.tsx`, `going.ts`). Until then every page faded as its screen left, so the slide had nothing in it, and Motion drew the page again beside itself just as the slide began.

### Sizes

- Every line between two pages resizes the two, by dragging, by the arrow keys once focused, and Home and End take it to either end. A double-click shares the room evenly between all the pages that line stands between. No page gets less than 300 pixels across or 220 down.

### Drawn

- The menu's agents row draws a grid as one item: a small drawing of where each page stands, then the faces in their order on screen. While the grid shows, the open page is lit in the drawing and the names show: both of two, as in 090, and the open one's of more.
- The agents list marks each agent of a grid with the same drawing, its own page lit, and lights all of them while the grid is on screen.
- While a drag is over a grid, the preview shows a card for each page letting go makes, the dragged one lit with what it does: "Left of Ana", "Below Ana", "In place of Ana", "Swap with Ana", or "Where it is".
- Grids are kept on disk, and the pairs 090 kept come back as grids of two.

## Out of scope

- More than six agents on one screen, or more than three across or two down.
- A page across the whole width under a row of columns, or the whole height beside a column of rows: the lines of one kind never cross the other.

## Acceptance

- A1. Dropping an agent on the left, right, top or bottom of a page in a grid puts it there, beside that page, when the grid then stays within three across and two down, and even pages stay even.
- A2. Over a grid, the middle of a page offers its place, and so does a side with no room that way: four across or three down are never made, and six pages leave only places to take.
- A3. Dropping an agent on the middle of a page in a grid puts it in that page's place with its size. The agent dropped leaves any grid it was in, which keeps its other pages, or comes apart when one is left.
- A4. Dragging a page of the grid by its face onto a side of another page moves it there; onto the middle of another, the two swap places and sizes. Dropping it where it already is changes nothing.
- A5. While a drag is over a grid, the page shows a card for each page the drop would make, at its place, and the dragged agent's card says where it goes and beside or instead of whom.
- A6. Separate in a page's header, and ⌃Z on the open page, take that page off the screen and leave the others, closing the gap; with one left, it shows alone. The keyboard goes to the last of the others to join.
- A7. Every line between two pages resizes them within 300 pixels across and 220 down for each, and a double-click evens all the pages it stands between.
- A8. The menu draws a grid as one item with all its faces and a drawing of where each page stands, and the agents list marks each agent of a grid and lights all of them while it is on screen.
- A9. Grids survive a reload, and a pair 090 saved comes back as a grid of two. Ending an agent of a grid leaves the others on the screen.
- A10. Shift+Enter on an agent in the agents list, walked from an agent's page, puts it beside that page, or beside another page of its grid with room, and opens it; it never replaces a page, and does nothing past six pages, for an agent already there, or when the walk began elsewhere.

## Proof

- A1. `ui/test/agent-grids.test.ts` › "an agent dropped on a side of a page in a grid joins it there, up to three across and two down"; check: in the live window, build two by two, three in a row and three by two by dropping agents on the sides of pages.
- A2. `ui/test/agent-grids.test.ts` › "over a grid, the middle of a page takes its place and its sides join beside it while there is room"
- A3. `ui/test/agent-grids.test.ts` › "an agent dropped in the middle of a page takes its place and leaves its own grid"
- A4. `ui/test/agent-grids.test.ts` › "a page of the grid dragged beside another moves there keeping its size, and onto the middle of another swaps with it"
- A5. check: in the live window, the preview follows the pointer over each page of a grid of three or more, saying beside whom or in whose place.
- A6. `ui/test/agent-grids.test.ts` › "Separate takes a page off the screen, the others stay, and the keyboard goes to the last of them to join"; `ui/test/keys.test.ts` › "Control+Z takes the open agent off a shared agent screen, and does nothing elsewhere"
- A7. `ui/test/agent-grids.test.ts` › "a divider shares the room between the pages beside it, each keeping its smallest size"; `ui/test/agent-grids.test.ts` › "the dividers stand in the gaps between the pages"
- A8. `ui/test/agent-grids.test.ts` › "the menu draws a grid as one item where its first agent stands"; `ui/test/menu-agents.test.ts` › "an item wider than an agent's own, as a grid's is, moves the items after it by its width"; check: the menu's row and the agents list in the live window with a grid of four.
- A9. `ui/test/agent-grids.test.ts` › "only well-formed grids are read back from disk, and pairs saved before come back as grids"; `ui/test/agent-grids.test.ts` › "an agent that ends leaves the others on the screen"
- A10. `ui/test/agent-grids.test.ts` › "keyboard add uses the committed page, fills available grid space and never replaces a page"; `ui/test/agent-return.test.ts` › "adding a dock preview commits the original screen and rejects invalid additions"

## Steps

- [x] S1 (A1, A2, A3, A4, A6, A7, A9). The grid rules, pure, in `ui/src/app/grids.ts`, in place of 090's `pairs.ts`.
- [x] S2 (A6, A9). The grid store, Separate, End and the pruning, in `ui/src/app/grid-store.ts`, in place of `pair-store.ts`.
- [ ] S3 (A5). The drag and its preview over a grid.
- [ ] S4 (A1, A4, A6, A7). The pages of a grid, their headers and the lines between them, in `ui/src/features/hobkins/GridPages.tsx`.
- [ ] S5 (A8). The menu's item and the agents list draw a grid.
- [ ] S6 (A1, A5, A8). Check the drops, the grids, the row and the list in the live window with the user.
