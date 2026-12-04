---
{
  "id": "090-agents-side-by-side",
  "title": "Two agents on one screen, by dragging one onto another's page",
  "kind": "work",
  "status": "done",
  "depends": ["034-durable-hobkins", "021-agent-rendering", "019-keyboard"],
  "updated": "2026-12-04"
}
---
# Two agents on one screen, by dragging one onto another's page

## Outcome

On an agent's page, the user drags any other agent, a durable hobkin or one hobkin started, from the agents row of the screen menu (or the agents list under the chat) onto the page. While they drag, the page shows where the agent will land: the half it takes, left, right, top or bottom, with its face and name, and where the agent already there goes. Letting go puts both on the screen, side by side or one over the other, each with its own header, conversation and talk box, both live. The menu's row draws the two as one joined item, and the agents list marks both. Separate, beside End ⌃X in each header, or ⌃Z, goes back to the page that was open before. Dragging a page's face to another side rearranges the two, and the line between them resizes them.

## Decisions

### The user's words

- 2026-12-04: "this is for durable or spawned agents in hobkin. basically, i can drag any of them from the small menu into the main screen and combine the screen. vertical / horizontal. so it will adapt to the screen, the list one will also adapt for combined and i can see both running. should have a fantastic interface on dragging, showing the area to drop, which side favors is done, and more importantly, a clear button (near End ^X) to undo that, and go back to previous state, also resort the screen dragging".
- 2026-12-04, after trying it in the live window: "this looks great, lets push (all commits) and bump 1 version".

### What forms a pair

- ~~Two agents at most share the screen ("i can see both running"). A third dragged onto a pair takes the place of the page it is dropped on.~~ Changed on 2026-12-04, on the user's word ("make it support 3x2"): up to six share it, three across and two down, and one dropped on a side of a page joins beside it (`091-agents-in-a-grid`).
- Dropped on an agent's page shown alone, an agent takes the half of the screen nearest the pointer: left or right puts the two side by side, top or bottom one over the other. Each starts with half of the room.
- An agent dragged onto its own page lands nowhere.
- An agent is in at most one pair. Dragged from one pair into another, it leaves the first, which comes apart.
- The agent dragged in becomes the open agent: its talk box takes the keyboard, End ⌃X ends it, and the menu marks it.

### While two share the screen

- Each page is the agent's own, as on its page alone: header with End, its lines, its conversation, its talk box and its agents under the box.
- The open agent is the one the user last clicked, typed in or opened from the menu or the list. Clicking an agent of the pair in the menu or the list makes it the open one without leaving the pair.
- Opening an agent outside the pair shows that agent alone. The pair stays as it was, and opening either of its agents shows both again.
- The pair is kept on disk, so a reload or a new launch shows it again. A pair one of whose agents has left the list stays on screen while the user is on it, and comes apart once they leave it.
- A durable hobkin's own canvas does not open its split while it shares the screen.

### Coming apart

- Separate stands in each page's header, left of End ⌃X, and ⌃Z presses it. ~~It goes back to the page that was open before the pair formed, alone. When that agent has gone, to the other one.~~ Changed on 2026-12-04 with `091-agents-in-a-grid`: Separate takes its own page off the screen, ⌃Z the open one's, and the others stay.
- Ending an agent of the pair with End leaves the other one alone on the screen.

### Dragging

- A drag starts once the pointer moves 5 pixels with the button held, so a click still opens the agent. Escape, letting go over the menu or off the page cancels it, and the dragged face flies back.
- While dragging, the page dims under a preview of what letting go makes: one card for each page, at its place, the dragged one in its own color with its face, its name and the side it takes.
- Dragging a page's face, in its header, onto another side of the screen rearranges the two. Each keeps its size.
- The line between the two pages resizes them by dragging, by the arrow keys once focused, and evenly again by a double-click. Neither gets less than 300 pixels across or 220 down.
- Under Still, the dragged face follows the pointer without a spring or a tilt, and the preview moves at once.

## Out of scope

- ~~More than two agents on one screen.~~ In scope since 2026-12-04: `091-agents-in-a-grid`.
- The main chat, hobkin's mind and any screen other than an agent's page as one side of a pair.
- Dragging an agent between windows.

## Acceptance

- A1. Dropping an agent on the left, right, top or bottom of another agent's page shows both on that page, the dropped one on that side, each with half of the room. Dropping it on its own page, off the page or over the menu changes nothing.
- ~~A2. Dropping a third agent on one page of a pair replaces that page and keeps the other. The agent dropped leaves any pair it was in, and that pair comes apart.~~ Retired 2026-12-04: a third agent dropped on a side of a page joins beside it, and on its middle takes its place (`091-agents-in-a-grid` A1, A3).
- A3. Dragging a page of the pair by its face onto another side rearranges the two, each keeping its size. Dropping it where it already is changes nothing.
- ~~A4. Separate in either header, and ⌃Z on the pair's screen, show the page that was open before the pair formed, alone, or the other agent when that one has gone. ⌃Z does nothing on any other screen or on an agent shown alone.~~ Retired 2026-12-04: Separate takes its own page off the screen (`091-agents-in-a-grid` A6).
- A5. While a drag is over the page, the page shows a card for each page the drop would make, at its place, and the dragged agent's card says the side it takes or whose place it takes.
- A6. The menu's agents row draws the pair as one item with both faces, marked while it is on screen, each face opening its agent. The agents list under the chat highlights both agents while the pair is on screen and marks each paired agent.
- A7. The line between the pages resizes them within 300 pixels across and 220 down for each, and a double-click shares the room evenly again.
- A8. A pair survives a reload. A pair with an agent that left the list comes apart when the user leaves it, never while it is on screen.
- A9. Ending one agent of the pair shows the other alone.

## Proof

- A1. `ui/test/agent-grids.test.ts` › "an agent dropped on a side of a page alone joins it there, with half of the room"; check: in the live window, drag an agent from the menu's row onto each side of an agent's page. The user tried it in the live window on 2026-12-04: "this looks great".
- ~~A2. `ui/test/agent-pairs.test.ts` › "an agent dropped on one page of a pair takes its place and leaves its own pair".~~ Retired with A2.
- A3. `ui/test/agent-grids.test.ts` › "a page of the grid dragged beside another moves there keeping its size, and onto the middle of another swaps with it".
- ~~A4. `ui/test/agent-pairs.test.ts` › "Separate goes back to the page open before the pair formed"; `ui/test/keys.test.ts` › "Control+Z separates the two agents on an agent's screen, and nowhere else".~~ Retired with A4.
- A5. check: in the live window, the preview follows the pointer between the four sides and over each page of a pair. The user tried it in the live window on 2026-12-04: "this looks great".
- A6. `ui/test/agent-grids.test.ts` › "the menu draws a grid as one item where its first agent stands"; check: the menu's row and the agents list in the live window. The user tried it in the live window on 2026-12-04: "this looks great".
- A7. `ui/test/agent-grids.test.ts` › "a divider shares the room between the pages beside it, each keeping its smallest size".
- A8. `ui/test/agent-grids.test.ts` › "a grid whose agent left the list loses it once the user leaves it" and › "only well-formed grids are read back from disk, and pairs saved before come back as grids".
- A9. `ui/test/agent-grids.test.ts` › "an agent that ends leaves the others on the screen".

## Steps

- [x] S1 (A1, A2, A3, A4, A7, A8, A9). The pair rules, pure, in `ui/src/app/pairs.ts`.
- [x] S2 (A1, A4, A8, A9). The pair store, Separate, the end of an agent and the pruning, in `ui/src/app/pair-store.ts`.
- [x] S3 (A1, A2, A3, A5). The drag and its preview: `ui/src/app/agent-drag.ts`, `ui/src/app/AgentDragLayer.tsx`.
- [x] S4 (A1, A3, A4, A7). The two pages on the agent screen, their headers with Separate and the line between them.
- [x] S5 (A6). The menu's row and the agents list draw the pair.
- [x] S6 (A4). ⌃Z.
- [x] S7 (A5, A6). Check every drag and the row in the live window with the user.

## Open questions

- A way to put two agents side by side without a mouse. The frame's rule is that everything can be done from the keyboard; today Separate (⌃Z) and resizing (the arrow keys on the line) can, forming and rearranging a pair cannot. One option: in the agents list, a key on an agent puts it beside the page open before the walk.
