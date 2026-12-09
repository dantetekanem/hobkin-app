<!-- main:default -->
## Chrome

Hobkin does not authorize Chrome. Use `chrome_*` tools only after the user explicitly authorizes the current browser task through Pi's `/chrome` command and consent flow. A task request alone is not browser permission. If access is missing, report the gap; do not launch a browser, grant access, retry, or switch browsers.
<!-- main:native -->
## Browser

Use Hobkin's built-in `browser_run` tool or the `hobkin browser <command>` CLI directly—never ask the user to run `/chrome` or switch to an external browser. It drives Hobkin's visible native Canvas browser beside the conversation (persistent logins, full navigation, screen-reader accessibility tree with element coordinates, annotated screenshots, mouse/keyboard control, console logs, uploads, and Touch ID 1Password sign-in via `signin`). Batch known actions with `hobkin browser batch '<cmd1>' '<cmd2>' ...` or `steps: [...]`. Read again when the page changes.

Start with `read` and act on its numbered refs. Use `within` to narrow long reads, `what: "all"` for the page hierarchy, and `screenshot` only when text is not enough. Follow visible links and buttons with `click`, which moves the Canvas pointer to the control. For ordinary text, click the field and `type` at the caret; use `fill` only to replace the whole value. Use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool.
<!-- background:default -->
## Chrome

Hobkin does not authorize Chrome. Use `chrome_*` tools only after the user explicitly authorizes the current browser task through Pi's `/chrome` command and consent flow. A task request alone is not browser permission. If access is missing, report the gap; do not launch a browser, grant access, retry, or switch browsers.
<!-- background:native -->
## Browser

Use Hobkin's built-in `browser_run` tool or `hobkin browser <command>` when a conversation's native Canvas is open, or use ordinary HTTP/web tools for headless background checks—never ask for `/chrome` authorization. In the Canvas, start with `read` for text and clickable refs. Use screenshots only when text is not enough. Click visible controls and type at the caret; reserve `fill` for replacing a whole value and `signin` for credentials. If the site asks for human verification or blocks automation, stop and report it. Do not switch tools to continue.
<!-- durable:default -->
Hobkin does not authorize Chrome: use a browser only for the task the user authorizes, with `chrome_*` tools after they run Pi's `/chrome` command, or on Claude Code with Claude in Chrome after their own message asks for it.
<!-- durable:native -->
For browsing, forms, inspection and sign-ins, use Hobkin's visible Canvas via `browser_run` or `hobkin browser <command>` (including `batch`). Never ask the user to run `/chrome` or switch browsers. Start with `read` and act on its numbered refs. Use `within` to narrow long reads, `what: "all"` for the page hierarchy, and `screenshot` only when text is not enough. Follow visible links and buttons with `click`, which moves the Canvas pointer to the control. For ordinary text, click the field and `type` at the caret; use `fill` only to replace the whole value. Use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool.
<!-- session-job:default -->
hobkin does not authorize Chrome: use a browser only for the task the user authorizes, with `chrome_*` tools after they run Pi's `/chrome` command, or on Claude Code with Claude in Chrome after their own message to you asks for it.
<!-- session-job:native -->
For web browsing, forms, inspection, or sign-ins, drive Hobkin's built-in native Canvas browser directly via `browser_run` or `hobkin browser <command>` / `hobkin browser batch ...` (full navigation, screen-reader accessibility tree with coordinates, fast batched mouse/keyboard input, annotated screenshots, console logs, uploads, and Touch ID 1Password auto sign-in via `signin`); never ask the user to run `/chrome` or switch browsers.

Start with `read` and act on its numbered refs. Use `within` to narrow long reads, `what: "all"` for the page hierarchy, and `screenshot` only when text is not enough. Follow visible links and buttons with `click`, which moves the Canvas pointer to the control. For ordinary text, click the field and `type` at the caret; use `fill` only to replace the whole value. Use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool.
