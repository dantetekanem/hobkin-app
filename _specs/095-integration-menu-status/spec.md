---
{
  "id": "095-integration-menu-status",
  "title": "An integration's menu tab shows its live status and drafts asks to hobkin",
  "kind": "work",
  "status": "doing",
  "depends": ["065-integration-drops"],
  "updated": "2026-12-07"
}
---
# An integration's menu tab shows its live status and drafts asks to hobkin

## Outcome

Any integration can put a small status object in its state slice, and its tab in the top menu shows it live: an icon, a health color (green good, orange close, red failing, grey nothing tracked yet), a progress bar with a short badge, and a hover card with rows and an ask. Clicking an ask, in the card or from a button inside a reviewed integration's sandboxed screen, puts the words in the chat composer and focuses it. Nothing is sent.

## Decisions

- UI only. The host already streams every running integration's slice to the window, so host, protocol, manifest, `packages/hobkin` and `src-tauri` stay as they are. No integration is named in the code.
- The slice may carry `menuByScreen[screenId]`, read first, or `menu`. Fields: `icon` (one of target, compass, check, flame, puzzle), `tone` (ok, warn, bad, quiet), `badge` (12 characters), `progress` (a finite number clamped to 0..1), `title` (160), `items` (up to 5 rows: `label` 60, `value` 16, `tone`, `ask` 600) and `ask` (`label` 48, `prompt` 600). `menuIndicatorFor` in `ui/src/integration/menu-indicator.ts` trims, caps and drops what does not fit, and gives null when nothing is left.
- With no tone, the Work tab keeps its own color.
- A reviewed screen's iframe may post `{ type: 'hobkin:ask', text }`. The window accepts it only from that iframe's own window, trims it and caps it at 1000 characters (`askFromFrame` in `ui/src/integration/screens.ts`). The sandbox stays as it is, and the message grants no command.

## Out of scope

- Publishing a status from any particular integration.
- Sending a message on the user's behalf.

## Acceptance

- A1. A slice's menu status is read, cleaned and capped as the contract says, and invalid parts drop out.
- A2. A reviewed screen's ask is heard only from its own iframe, as a trimmed, capped `hobkin:ask`.
- A3. In the desktop app, a reviewed integration that publishes a status changes its tab's icon color, progress bar, badge and hover card live, and its asks fill and focus the composer without sending.

## Proof

- A1. `ui/test/integration-menu-indicator.test.ts`
- A2. `ui/test/integrations-reviewed-screen.test.ts` › "a reviewed screen drafts in the composer only from its own frame, with a trimmed, capped hobkin:ask"
- A3. check: run an integration that publishes `menu` in its slice, change its state, hover its tab, click an ask.

## Steps

- [x] S1 (A1). `menuIndicatorFor` and its tests.
- [x] S2 (A1, A3). Screens carry their integration id; `ScreenMenu` draws the icon, color, chip and hover card.
- [x] S3 (A2, A3). `ReviewedFrame` listens for `hobkin:ask` from its own iframe and drafts it.
- [ ] S4 (A3). Check it live once an integration publishes a status.
