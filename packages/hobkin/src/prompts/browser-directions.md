<!-- main:default -->
## Chrome

Hobkin does not authorize Chrome. Use `chrome_*` tools only after the user explicitly authorizes the current browser task through Pi's `/chrome` command and consent flow. A task request alone is not browser automation permission. If automation access is missing, report the gap; do not launch a browser for automation, grant access, retry, or switch browsers to bypass it.

Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring `/chrome` or browser automation permission. Opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses private-access, sign-in, consent, or anti-automation rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- main:native -->
## Browser

For browsing, forms, file uploads, inspection and sign-ins, use Hobkin's visible Canvas browser beside the conversation, which keeps logins and opens local files: `browser_run`, or `hobkin browser <command>`, which `hobkin browser help` explains. Never ask the user to run `/chrome` or switch to an external browser for automation. Start with `read`, act on its numbered refs, and use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool.

Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring browser automation permission. Opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses automation blocks, private-access, sign-in, or consent rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- background:default -->
## Chrome

Hobkin does not authorize Chrome. Use `chrome_*` tools only after the user explicitly authorizes the current browser task through Pi's `/chrome` command and consent flow. A task request alone is not browser automation permission. If automation access is missing, report the gap; do not launch a browser for automation, grant access, retry, or switch browsers to bypass it.

Exception: when the user explicitly asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring `/chrome` or browser automation permission. Opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses private-access, sign-in, consent, or anti-automation rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- background:native -->
## Browser

Use Hobkin's built-in `browser_run` tool or `hobkin browser <command>` when a conversation's native Canvas is open, or use ordinary HTTP/web tools for headless background checks—never ask for `/chrome` authorization or switch browsers for automation. In the Canvas, start with `read` for text and clickable refs. Use screenshots only when text is not enough. Click visible controls and type at the caret; reserve `fill` for replacing a whole value and `signin` for credentials. If the site asks for human verification or blocks automation, stop and report it. Do not switch tools to continue.

Exception: when the user explicitly asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring browser automation permission. Opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses automation blocks, private-access, sign-in, or consent rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- durable:default -->
Hobkin does not authorize Chrome: for browser automation, forms, inspection, or sign-ins, use `chrome_*` tools only for the task the user authorizes after they run Pi's `/chrome` command and consent flow, or Claude in Chrome on Claude Code after their own message asks for it; if automation access is missing, report the gap and do not launch a browser for automation, grant access, retry, or switch browsers to bypass it. Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring `/chrome` or browser automation permission; opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses private-access, sign-in, consent, or anti-automation rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- durable:native -->
For browsing, forms, inspection and sign-ins, use Hobkin's visible Canvas via `browser_run`, or `hobkin browser <command>` in your shell, which `hobkin browser help` explains. Never ask the user to run `/chrome` or switch browsers for automation. Start with `read`, act on its numbered refs, and use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool. Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring browser automation permission; opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses automation blocks, private-access, sign-in, or consent rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- session-job:default -->
Hobkin does not authorize Chrome: for browser automation, forms, inspection, or sign-ins, use `chrome_*` tools only for the task the user authorizes after they run Pi's `/chrome` command and consent flow, or Claude in Chrome on Claude Code after their own message to you asks for it; if automation access is missing, report the gap and do not launch a browser for automation, grant access, retry, or switch browsers to bypass it. Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring `/chrome` or browser automation permission; opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses private-access, sign-in, consent, or anti-automation rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
<!-- session-job:native -->
For web browsing, forms, file uploads/dropzones, drag-and-drop, inspection, or sign-ins, drive Hobkin's built-in native Canvas browser directly via `browser_run`, or `hobkin browser <command>` in your shell, which `hobkin browser help` explains. Never ask the user to run `/chrome` or switch browsers for automation. Start with `read`, act on its numbered refs, and use `signin` for credentials. If the site asks for human verification, stop and leave the Canvas open for the user. Respect automation blocks; do not retry through another tool.

Exception: when the user asks to open an `http://` or `https://` page in their default browser, open it directly with the OS URL opener (such as `open` on macOS) without requiring browser automation permission. Opening a page alone grants no permission to inspect, read, sign in to, or interact with it, and never bypasses automation blocks, private-access, sign-in, or consent rules.

Close the task’s browser as soon as navigation ends, even with partial results. Leave it open only for a requested preview, active handoff or required stop. Close it after handoff when permitted. Never close unrelated windows.
