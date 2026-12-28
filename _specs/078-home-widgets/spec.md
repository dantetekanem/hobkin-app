---
{
  "id": "078-home-widgets",
  "title": "Home is a board of widgets hobkin builds for the user",
  "kind": "work",
  "status": "doing",
  "depends": ["031-home", "035-canvas-drawings"],
  "updated": "2026-12-22"
}
---
# Home is a board of widgets hobkin builds for the user

## Outcome

Home is made of widgets: hobkin's own sections, as they are today, and new ones the user asks hobkin for in the chat, such as a clock, this Mac's CPU, memory and disk, the weather, or any number from hobkin's own records. Each widget keeps itself fresh on its own schedule and has a Refresh button. Every agent hobkin runs knows how to add, change, move, resize and remove widgets, with recipes to follow, so the user only has to say what they want to see.

## Decisions

- The user, 2026-11-28: "the dashboard should be built of blocks, widgets, they can be refreshed, using data hobkin controls (like now) or external things. I can make a clock if I want, get my computer stats in there or even the weather. this should also be simple, with our current design and have great instructions for hobkin to customize it. it should also connect to all data hobkin owns, so anyone can ask anything in the side agent and get it done".
- The dashboard is Home. The board is one file in hobkin's home, `widgets/board.json`: the widgets in the order Home draws them. Without the file, Home pairs Today with Subscriptions below the stage. Subscriptions runs `hobkin usage --widget` every five minutes. Scripted and temporary hosts start with only the built-in sections, so they do not query personal accounts. The first change writes the whole board.
- A widget has an `id`, a `kind` and a `size`: a percentage greater than 0 through 100% of Home's width, or a preset (`full`, `half`, `third`, `sixth`). A narrow window draws preset sizes full width; explicit percentages keep their share.
- The user, 2026-12-22, about the empty space rows left under short widgets: "I'll maybe change the dashboard so it stacks vertically". So preset widgets that fill half of Home's width, one alone or a third beside a sixth, stack in two columns, and a tall one leaves no empty space beside it. Full-width widgets, rows of thirds and percentage widths keep a row of their own.
- Which column a widget goes to is chosen from the cards' heights so both columns end near each other, and a widget leaves the side its row gives it only when that saves space. It is chosen when Home opens, when the board changes and when the window gets wide or narrow, then stays, so no card jumps across while the user reads. Each column keeps the board's order from the top, and a narrow window keeps the board's order in one column.
- The kinds:
  - hobkin's own sections: `stage`, `today`, `needs`, `yolo`, `problems`, `week`, `projects`. They stay live as they are now; the board only places them. Removing one hides it.
  - `clock`: the time and date, in this Mac's time zone or the one `zone` names. It ticks in the window.
  - `computer`: this Mac's CPU, memory, disk and battery, read from the host's `system.metrics` every five seconds while Home is on screen.
  - `command`: a shell command, `run`, that the host runs every `every` (30 s to 24 h, 15 min when not given) while hobkin is open. It runs with `bash -lc` in hobkin's home, or in `cwd`, with `HOBKIN_HOME` set, so `hobkin reports`, `hobkin pending`, `hobkin wins`, `hobkin work status`, `hobkin memory list` and the home's own files reach everything hobkin keeps. Weather and anything else outside comes the same way, with `curl`.
- A command prints what its widget shows. JSON with a `view` draws in Home's own design: `stat` (one value with a label), `facts` (labels and values), `list` (rows that can open a web page), `meters` (bars of a whole, such as a disk), `gauges` (one line a row, with a bar for each column), `bars` (a small chart) and `text`. Anything that is not JSON shows as text. Lists are cut to their most, and long words to their length, so a widget can't grow without end. The format is in `packages/hobkin/src/prompts/widgets-guide.md`.
- A command runs `node` and `hobkin` on the Node hobkin itself runs on: its folder goes first on the PATH inside the command, after the login shell's profile, which would put a version manager's older Node first. The user, 2026-11-28: "hobkin should only use the latest node".
- A command gets 30 seconds and 256 KiB of output. The host runs at most three on their schedules at once, and never two of one widget; a Refresh waits for a run already going. One that fails shows why, from its last line of errors, and keeps its last good value under it.
- `hobkin widgets refresh` in a shell runs beside the host and writes the same file, so it can land between a host run's read of the file and its write, and the later write wins. The model in `_specs/tla/HomeWidgets.tla` checks that Home still shows only what the widget's current command printed, and that a failed run keeps the body it read.
- A widget's last result is `widgets/values/<id>.json`, written by whoever ran it: the host on its schedule or on Refresh, or `hobkin widgets refresh` from a shell. A result belongs to the command that made it, so a changed command shows nothing old.
- `hobkin widgets` is how agents change Home. It checks a widget before it saves it and says what is wrong, and `try` runs one once and prints what Home would show, so an agent sees its widget work before the user does. Home follows the files, as the canvas does.
- Every main and durable hobkin is told about widgets in `packages/hobkin/src/prompts/widgets.md`, a short part of its instructions: change Home only when the user asks, read the guide once first, try before adding, and never put a key or a password in the board. `hobkin widgets guide` prints the whole guide, with recipes for a clock, this Mac, the weather and numbers from hobkin's own records.
- The window changes nothing on the board by itself. A widget that failed offers "Ask hobkin", which puts a message about it in the composer, and the end of Home says it can be changed by asking hobkin, with the same button. Nothing is sent until the user sends it.
- What Home read and never drew goes: `homeCustom` and `homeLayout` in the snapshot, which nothing wrote, the custom widget cards, and the ranking of sections by urgency, whose order Home has not used since its redesign. The board replaces all of it.

## Out of scope

- Arranging widgets by dragging them, and editing a widget in the window. hobkin does both on the user's word.
- Widgets made of HTML or scripts. Drawings stay on the canvas.
- Widgets on screens other than Home.

## Acceptance

- A1. With no board file, Home shows the stage, Today, Subscriptions, Needs you, YOLO mode, Problems, This week and Projects, in that order. The halves stack in two columns with no empty space between them.
- A2. A widget added with `hobkin widgets add` shows on Home in the place and at the size asked. A clock shows the time in its zone and keeps ticking. A widget that is not right is refused with what is wrong, and the board stays as it was.
- A3. `hobkin widgets change`, `move`, `remove` and `reset` change Home to match: a new size or title, a new place, a widget gone, or the board back to its defaults, including Subscriptions.
- A4. A command widget runs when it is added and then on its schedule, in hobkin's home with `HOBKIN_HOME` set, and Home draws what it printed: each of the seven views, and plain output as text.
- A5. A command that fails, takes over 30 seconds or prints too much shows why in its widget and keeps its last good value. Its "Ask hobkin" puts a message naming the widget and the error in the composer, and sends nothing.
- A6. Refresh on a command widget runs it now, as `hobkin widgets refresh <id>` does from a shell, and the widget says how long ago it was updated.
- A7. A computer widget shows this Mac's CPU, memory and disk, and the battery when there is one.
- A8. `hobkin widgets try` runs a widget by its id, or the one on standard input, once, and prints what Home would show or why it failed, and the board and Home stay as they were.
- A9. The main hobkin and every durable hobkin are told when and how to change Home's widgets, and `hobkin widgets guide` prints the guide with its recipes.
- A10. A board file that can't be read leaves Home as hobkin's own sections, with a line saying the widgets file has a problem and an "Ask hobkin" to fix it.

## Proof

- A1. `ui/test/home-board.test.ts` › "with no board Home is hobkin's own sections at their sizes"; `ui/test/home-stacks.test.ts` › "halves stack in two columns, and what does not part in the middle keeps its row"; `ui/test/home-stacks.test.ts` › "the columns end as near each other as they can, and a widget changes side only when that saves space"
- A2. `packages/hobkin/test/cli-widgets.test.mjs` › "a widget is added where it is asked and a wrong one is refused with the board unchanged"; `ui/test/home-board.test.ts` › "a clock tells the time in its zone"; check: a clock added with `hobkin widgets add` shows on Home and ticks.
- A3. `packages/hobkin/test/cli-widgets.test.mjs` › "change, move, remove and reset change the board"
- A4. `packages/hobkin/test/cli-widgets.test.mjs` › "a command's output becomes its widget's view"; `packages/hobkin/test/cli-widgets.test.mjs` › "a command runs in hobkin's home on the Node hobkin runs on, without hobkin's tokens"; `host/test/home-widgets.test.ts` › "the host runs a command widget on its schedule and tells the window"; check: a weather widget added from the chat shows on Home.
- A5. `packages/hobkin/test/cli-widgets.test.mjs` › "a command that fails, runs too long or says too much keeps its last good value"; `ui/test/home-board.test.ts` › "a failed widget asks hobkin in the composer"; check: `hobkin proof check _specs/tla/HomeWidgets.tla` holds, every action finding states of its own.
- A6. `host/test/home-widgets.test.ts` › "Refresh runs a widget now and a refresh from a shell reaches the window"; check: `hobkin proof check _specs/tla/HomeWidgets.tla` holds, with ScheduledWithinCap and OneRunAWidget among its rules.
- A7. `ui/test/home-board.test.ts` › "this Mac's widget shows CPU, memory, disk and battery"; check: the widget on Home moves with the Mac's load.
- A8. `packages/hobkin/test/cli-widgets.test.mjs` › "try prints what Home would show and changes nothing"
- A9. `packages/hobkin/test/cli-widgets.test.mjs` › "every main and durable hobkin is told about widgets, and the guide prints"
- A10. `packages/hobkin/test/cli-widgets.test.mjs` › "a board that can't be read is hobkin's own sections, with its problem"; `ui/test/home-board.test.ts` › "a board with a problem says so on Home"

## Steps

- [ ] S1 (A2, A3, A4, A5, A8, A10). The board, its checks and `hobkin widgets` in the runtime, with running a command widget. `cli-widgets.test.mjs` 8 of 8 on Node 26.13.1, through the real `hobkin` command on a home `hobkin init` made. Not yet seen: a widget added from the chat on Home.
- [x] S2 (A9). The widgets part of every main and durable hobkin's instructions, and the guide. `cli-widgets.test.mjs` › "every main and durable hobkin is told about widgets, and the guide prints", and the resource catalog lists `widgets.md` for both. The weather recipe ran against Open-Meteo.
- [ ] S3 (A4, A5, A6). The host runs command widgets on their schedules and on Refresh, follows the files, and tells the window. `home-widgets.test.ts` 3 of 3 on Node 26.13.1, one through a real host and its socket. Seen in the live host on 2026-11-28: it ran the London, ON weather widget on its own 15-minute schedule at 23:40, with no error in its log. Not yet seen: the window drawing it.
- [ ] S4 (A1, A2, A5, A6, A7, A10). Home draws the board, the clock and this Mac, and the views; the old custom widgets and ranking go. `home-board.test.ts` 5 of 5 and the Home tests around it on Node 26.13.1; a still of Home with a clock, the weather, unread reports, merges by day and this Mac, rendered from the real components with real runs. Not yet seen in the window.
