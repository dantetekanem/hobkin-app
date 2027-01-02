# Changelog

## 0.8.2 Beta — 2027-01-02

- Settings stays open when Pi is missing or you need to sign in. Reconnect your existing accounts without reinstalling Hobkin.
- Hobkin checks for new versions in the background, but asks before it downloads or installs one. Choose **Update** or **Not now**.

## 0.8.1 Beta — 2027-01-01

- Choose a model and effort for each specialist on your team. Setup can suggest a team, and new installations use Teams 2.10.1.
- See long-running commands beside schedules, check their output and stop one without leaving Hobkin.
- Picture previews appear sooner. Reading the file no longer holds up the rest of the window.
- Agents are told to close the browser they used when they finish browsing, even if they only got part of the answer. Requested previews, handoffs and required stops stay open. Hobkin also cleans up browsers left behind by ended sessions.
- Installed builds check for signed updates once shortly after launch, then every two hours. You can still check in Settings.

## 0.8.0 — 2027-01-01

- Use Left and Right to highlight an answer throughout setup, including whose Mac you’re using and whether to set up routines. Press Enter to choose. You can also move back and forth through routine cards without losing your place.
- Setup offers to ask macOS for notification, microphone and screen recording access together. You can skip these requests and come back in Settings → Check this Mac. Files, local network access and automation can still require approval when you use them.
- Sharing telemetry is off by default. Your usage history stays on your Mac for you to inspect, whether or not you share counts.
- Arrow keys no longer leave stray characters in text fields. GitHub sign-in now recognizes the one-time code copied by newer versions of GitHub CLI. If sign-in fails, you can retry without reinstalling it.

- If you installed Hobkin from a DMG, you can check for a signed update in Settings → Privacy & System → Check for Updates. Hobkin tells you if it couldn’t reach the release feed. QA builds stay off that feed.
- Setup can use Pi on your Mac or a command you provide. If you need a copy, you can install one for Hobkin alone. You choose whether to install Hex for dictation.
- Connect GitHub during setup. Hobkin checks the account Change Review will use before it says you’re connected.
- Browse routine templates by category. Pick one to start a draft in chat, then edit it before you send it.
- An agent that rebuilds a review no longer asks you first. Each rebuild used to open its own question, so a batch of twelve asked twelve times, and Escape only brought up the next one.
- YOLO mode gets a project ready by itself. While Work mode runs, Hobkin runs the project's own tests on the default branch and goes by what they say, so nothing hangs on an agent's word any more. It tries out the way back too. A project where both work and that deploys nothing is ready at once.
- YOLO mode raises its own ratings. Hobkin files the next improvement of each project from what holds it down: tests that fail, then a model that breaks, then the score its reviews keep marking low. It files one at a time and three a day at most, and your no ends that kind for good. This work starts among the first on its project, however much is open there. It merges by its rating while the project is still getting ready, and becomes a pull request only when what is left is yours to decide.
- A change that rates too low, or whose tests fail, goes back to its own agent with what the review said would raise it, twice at most. Before, it waited for you.
- What YOLO mode merges is the very commit the project's tests passed on. A switch you turn off, a pause or a no while those tests run stops the merge. A change that alters what the tests run by, or leaves fewer of them running, waits for you, unless your rules let a change delete tests.
- A change of tests, models or notes alone no longer loses points for monitoring it could not affect.
- The YOLO page and each project's report say what pulls its ratings down, what is being built to raise them, and whose turn it is on each change.
- While a project with YOLO mode on is still getting ready, Work also pins what it does today with tests, one area at a time, unless you said `hobkin work safety off`.
- A project's tests run apart from your Mac. They get a copy of the project, a home and a temp folder of their own, and none of your keys or passwords, and they can end no program but their own.
- Send files and videos to your agents from your iPhone, not only photos: up to 100 MB each and thirty in a message. When the connection drops or Hobkin restarts here, a file goes on from where it was. It lands in Hobkin's folder on this Mac, and the agent gets your words with a link to it. A video that would use up what the relay carries in a day is refused, since the phone could not reach this Mac any more until the next one. This needs the new iPhone app.
- Your iPhone shows every sub-agent at work again, under the agent it works for, and what each one was asked and does. It knew how many there were, but most of them were missing from the list: nearly all that Pi starts on OpenAI's models, and all but one of a swarm. Opening one needs the new iPhone app.
- Pictures in a message reach your iPhone by themselves, most of them in about a second. The Mac sends a copy as wide as the phone's screen first, and the picture itself when you stay with it. They stay on the phone when Hobkin restarts here. Two files that could not be sent no longer keep every later one from coming. This needs the new iPhone app.
- When you write to Companion from your iPhone, its last answer no longer shows a second time below your message. Each answer shows once, also while Companion is still writing it. With the new iPhone app it also stays where it is when it is finished, and what you wrote meanwhile stays below it.
- When you leave an agent's page, the list of agents under the message box goes back to its first agent. Since 0.7.7 only Escape or the Up arrow did that, and any other way out left the first agents scrolled out of sight.

## 0.7.8 — 2026-12-26

- With Northern lights on, the boxes around what an agent did, its commands, files and changes, follow the colors of the lights too. They hardly changed before. A custom theme can style them as well, as `step`.
- A voice call from your iPhone behaves like a phone call. When the connection drops for a moment the call goes on in the same conversation, and what either of you said meanwhile is said again. Hang up, and the call ends at once. This needs the new iPhone app.
- On an iPhone call Hobkin answers a fifth of a second sooner.
- When you add something while Hobkin is still thinking, it answers both. It used to say that it hit an error.
- The Mac never stops looking for the relay. It used to give up after five tries, and then your iPhone could not reach it until you restarted Hobkin.

## 0.7.7 — 2026-12-26

- Northern lights is a theme of the app's own, in Settings → Appearance beside Light, Dark and Follow the Mac. Thin waves of light move along the top of the window, and everything that glows goes with them, from green over teal, blue and violet to pink and back.
- Custom themes can move. Their colors can travel through others and back, too slowly to notice a step, and a theme can bring JavaScript of its own that draws behind the window. That code runs apart from the app: it cannot reach the network or anything of yours, nothing it does slows the window down, and it shows only as strongly as your text allows. Ask Hobkin for one in words.
- See more of the agents at work. Drag the top edge of their list, under the message box, to make it taller, up to 40% of the window. The chat gives it the room, and the height stays after a restart. Double-click the edge for the usual four rows.
- Leaving an agent is smooth again. Its page now slides out whole beside the next screen. Since agents could share a screen it had gone blank at once, and the whole page was drawn a second time just as the slide began. Slides between screens also keep moving while the window is busy.
- Custom themes are now as see-through as Background opacity in Settings → Appearance says. A theme with a picture kept the window solid, and one with a gradient let much less through than you chose.
- Your iPhone shows which agents run on Claude Code, with the crab beside them, and which on Antigravity, with the star. You see it in the list and in each conversation.
- An agent can reach you on your iPhone while you are away from this Mac. It sends one short message, and only when it is stuck without you, when something is going wrong, or when you asked to be told there. A tap opens its conversation. While you use the Mac nothing goes to the phone, and what you have read here never does. Apple carries the message and cannot read it. This needs Remote on, the iPhone app, and the app's Apple push key in this Mac's keychain.
- New conversations start with about a third of what they used to send. "Hi" to a new Hobkin on Luna is about 12,000 tokens, from 35,000, and about 14,600 in the main chat, from 39,400. Routines, sessions and Work runs shrink as much. Nothing was taken away.
- Agents load a tool when the work needs it. They start with files, the shell, search and scripts, see every other tool by name, and load one by asking for it, by using it in a script or by calling it. A reopened conversation keeps the tools it had.
- On Gemini, and on any other model that reads the whole conversation again when a tool is added, agents read what a tool takes as text and run it with one tool that is always there. Loading tools no longer makes a long chat there cost more. This works in your own Pi too.
- Each skill is now listed in one short line: what it is and when to use it. Agents can also look for a skill by words.
- What agents need only now and then moved from their directions into guides they read at the right moment. Run `hobkin guide list` to see them all.
- On Claude Code and Antigravity, Hobkin's own part is about a third smaller. Those programs' own instructions stay as they are.
- Your own Pi can start this way too: name `load-skill-extension.mjs` and `tool-loading-extension.mjs`, from `packages/hobkin/src/cli`, under `extensions` in Pi's settings, together with `-builtin:tool-search`.

## 0.7.6 — 2026-12-24

- Turn on Conference Room in Settings → Experimental to invite 3–10 waiting agents to a read-only discussion. Agents can join from Home or different projects. Follow the debate in the room or each agent’s contributions in its usual chat. Conference Room starts off and keeps your history when you turn it off.
- Each agent researches independently and submits a sealed agenda before joining. The room tracks each subject, debate, exact decision, minority view and evidence gap. Everyone checks the decision brief. Hobkin then assigns a separate writer to turn it into a visual report in Reports.
- Choose isolated research to exclude prior conversations and notebooks. Choose report only to prevent follow-up work. A scoped data grant can supply full read-only database records over SSH alongside the project reference.
- Otherwise, once everyone agrees the discussion is finished, each agent can pick up a step from an approved decision in its own chat, within the work you already authorized. Agents can also stop. Cancelling a conference never starts follow-up work.

## 0.7.5 — 2026-12-24

- Reviewed integrations can invite agents from Home and different projects into the same read-only session. Open each agent’s usual chat to follow its progress and replies.
- Reports now opens directly on your newest unread report in a full-width plain-text reader with one top bar (source, time, duration, cost, How it ran, Next unread, Discuss, and Trash with inline delete confirmation). Boxes, "Useful"/"Critical" labels, the close button, and the separate Briefing screen are gone; "Verification" folds read "See more"/"See less"; short versions lead only on long reports; "How it ran" replaces the raw saved-run view with a clean step log; and "Catch me up" moved to Home.
- In Reports, choose Unread to list only what you have not read. A report you read keeps its row until you leave. One menu now picks the type of report and another the category of a routine, and the search also looks at what each report found.
- Change Review now reads all of the changed code: long functions, removed code, and lines outside functions, such as imports. It used to stop at 40 lines per function. If a change is too big to read whole, the review says what it left out.
- The Subscriptions widget on Home shows both Antigravity limits: Antigravity Gemini, which was labeled Gemini, and Antigravity others, for the Claude and GPT models it carries.

## 0.7.4 — 2026-12-23

- See CPU and memory use, free disk space and, with iSMC, CPU temperature in the top-right corner. Hover for core counts and storage details. Turn the monitor off under Settings → Appearance to stop its checks.
- Find settings by category or search. The sidebar now highlights matching sections.
- Fixed repeated retries when remote voice is unavailable and corrected how telemetry opt-out syncs.

## 0.7.3 — 2026-12-22

- Prepared macOS installers for Apple Silicon and Intel, with command-line tools for a fresh Mac.
- Work mode groups compatible dependency updates and keeps them local even when a project normally opens pull requests. Eligible changes still follow the project’s YOLO mode rules.

- Ask Voice Mode to mark all unread reports as read. It tells you how many it marked and whether any remain unread.
- Ask Voice Mode to rebuild the open or a specific change review. Voice tells you whether the rebuild is queued, running, or needs another request because nothing changed.
- Ask a durable Hobkin chat to rebuild a review at a specific commit. Confirm in the native prompt and the rebuild runs in the background without opening Work.
- Give each tier several models, from any of your subscriptions. In Models, open a tier and choose Add a model. Hobkin picks one for each job by what the work needs and what is left of each subscription, and Work runs, routines and reviews keep using the tier's first model.
- Models no longer splits a tier into Reads and Writes.
- Add the Subscriptions widget to Home to see what is left of Claude, OpenAI and Gemini, one line each: five hours on one half, seven days on the other. The colored part is what is left: green, orange under 50% and red under 20%. Or run `hobkin usage`. Run `hobkin tiers models` to see what Hobkin chooses from.
- Home stacks its half-width widgets in two columns, so a short one no longer leaves empty space beside a tall one.

## 0.7.2 — 2026-12-19

- Scroll up to read without losing your place as messages arrive. Choose Newest to follow the reply again.
- Press ⌘Enter to interrupt a running turn and send your draft. Enter still steers. If you press Stop, you get unread messages back above your draft when the agent confirms they were still in its queue.
- Record longer audio notes and attach multiple recordings to one message.
- Move between review steps and files without redrawing the whole graph. With Learning on, you can use earlier project decisions to guide review questions. Each finding still needs evidence from the current change.

## 0.7.1 — 2026-12-18

- Change Review starts with the PR or local change title and explains the problem before showing an example. Try different inputs, open the before and after code, and return without losing your selection.
- Reviews distinguish recorded test results from calculations and AI predictions. When there’s no example, you can ask the review agent for one.
- Press ⌃⌘A or Option-click the microphone to record an audio note of up to 30 seconds. Play it back before sending. The recording stays on your Mac.
- In split view, dictation follows the selected conversation.

## 0.7.0 — 2026-12-18

- Change Review opens with the request, what changed and what still needs checking. Follow the decisions on the graph, open the exact code or test, then return to your place. Press S to see your review actions.
- Reviews distinguish failed assertions from errors that prevented a test from checking the behavior. An older review no longer counts as ready for a newer commit.
- When a change conflicts with its base, ask its review agent to rebase locally, run checks and request another review. Updating a published PR requires confirmation and preserves its history.
- Hobkin can resume an interrupted conversation when the provider’s quota resets. You can cancel the retry during the countdown.
- In split view, Tasks and Schedules open only in the pane you chose. Claude Code keeps earlier replies when you steer a turn. Hover over the microphone to find the screen capture control.
- Background Canvas pages can keep animating. Canvas handles more controls inside dialogs and web components. On Mac, adjusting window opacity no longer reapplies the same desktop blur at every step.
- Hobkin reuses file reads and batches Git lookups when preparing reviews, checking project rules and running Work.

## 0.6.12 — 2026-12-17

- Long agent replies keep their first line in view as the text arrives. Choose Newest message to jump to the end and follow the rest of the reply.

## 0.6.11 — 2026-12-17

- Report edits send only the changed span to compatible windows instead of the full report history. Words due to appear in a streaming reply no longer wait for an extra timer.

## 0.6.10 — 2026-12-17

- Long conversations open faster. While a reply streams, Hobkin reuses finished turns and unchanged reports instead of rebuilding them for each update.
- Change Review prepares large files faster and updates the file list without rescanning the graph for every note or seen mark.
- Sessions can use Antigravity directly or through a tier, including sessions you keep.
- Canvas saves requested downloads to `~/Downloads`, even when the chat is in the background. Isolated routine browsers still block downloads.
- In Settings, you can adjust backdrop blur separately from window opacity.

## 0.6.9 — 2026-12-17

- Press ⇧⌃⌘V (or flip the composer screen-capture toggle) to capture mouse-tracked 16:9 1080p WebP screenshots and plain-text `metadata.txt` in macOS temp storage alongside local Hex dictation, with configurable rate (`0.5–2 fps`) and auto-cleanup retention (`30m–4h`) in Settings.
- Background Canvas and routine browser steps run offscreen with App Nap protection, while split-grid chats keep their Canvas panels cleanly routed.
- Dictation keeps running across screen switches, drives a live volume meter, and holds app updates/restarts until recording and transcription finish.
- Added Antigravity ACP media-budget checkpoint/recovery, native `/illustrate` launch from chat, click-to-read reports, and provider sign-in recovery from chat.

## 0.6.8 — 2026-12-15

- Work shows runnable items first and rotates between projects by priority. A shipping backlog holds new work in that project without blocking the others.
- You can approve checks for idle Work to run. Change Review reuses results for the same commit, and you can replay confirmed failures before deciding on a fix.
- Press ⌃⌘V to dictate with Hex in a local chat. Edit the draft before sending it.
- You can assign Antigravity helpers to a team while keeping Pi in charge.
- Fixed repeat prompts about routines, scrolling through changed files, and voice playback.

## 0.6.7 — 2026-12-15

- The Reports tab shows the unread count across all pages and filters. A quick glance leaves a report unread. Saved reads and catch-up marks now survive activity log rotation.
- The sidebar shows one sentence from a recent critical or blocked report, skipping known repeats from Chat, digests and Action Items. Open the source report or dismiss the summary without marking it read.

## 0.6.6 — 2026-12-14

- Updated browser directions across default and native modes, main, background, durable, session-job, and provider variants (Claude Code and Antigravity) so agents can open a user-requested `http://` or `https://` page in the user's default browser via the OS URL opener without requiring browser automation permission, while keeping no-inspection/no-interaction boundaries and all automation, private-access, sign-in, consent, and anti-bypass rules intact.

## 0.6.4 — 2026-12-13

- Backups now leave out proof runs, downloaded tools, generated review files, check scratch folders and raw agent transcripts. Proof checks also clean up temporary graph files and skip oversized graphs.
- Canvas keeps each agent’s page and unsent form entries when you switch chats. Late updates from the previous chat can’t take over the new page.
- Added Voice over for individual agents and kept track of queued notes when a connection drops before confirmation.
- Work asks before starting a job. Pi jobs can override thinking effort without changing tier settings. Reading skills and review queues from the CLI no longer changes the open window.

## 0.6.3 — 2026-12-11

- Reduced redraws as replies stream in and changed how Hobkin positions the right pane to address a one-frame jump during fast scrolling on Mac.
- Added Mac controls to pair a phone for encrypted remote voice sessions, see who is connected and revoke access.
- Improved Voice Mode interruptions so audio from a cancelled reply stops playing. Voice Brain now uses the configured model tier for the selected thinking level.
- Routine failure reports now distinguish provider limits and connection problems from interrupted replies and show which tools finished. Updated Pi to 1.9.1.

## 0.6.2 — 2026-12-11

- Added a persistent fast-tier Voice Brain (`host/src/voice/brain.ts`) behind Voice Mode running an in-process Pi `AgentSession` (on your fast tier, wired to Voice Settings thinking levels) with your standing directions, all Hobkin host tools (agents, Action Items, reminders, reviews, browser, memories, navigation, main chat), local Pi tools (`read`, `ls`, `grep`, `find`, `bash`), and active Hobkin integrations. Gemini Live now acts strictly as the fast voice interface (`think`, instant `review_step`, `end_voice`), acknowledging immediately ("One sec.", "Ok.", "Confirming.") while the host forwards the exact verbatim spoken transcript to the brain and speaks its reply in character.
- Fixed Voice Mode audio drops, mid-sentence disconnects, and self-interruptions: the upstream watchdog now defers continuously while you are speaking and waits 15 s after speech ends with bounded soft rotations; added a continuous 5 s mid-session capture stall watchdog, per-burst `GainNode` isolation, actual 24 kHz PCM output-RMS echo gating, host playback-end tracking, anti-aliased boundary resampling in `voice-worklet.js`, and calmer Gemini Live VAD (`START_SENSITIVITY_LOW`, `END_SENSITIVITY_LOW`, 900 ms silence).

## 0.6.1 — 2026-12-10

- Replaced Voice Mode's hidden background companion subprocess with direct main-chat message delegation (`[voice mode]: {message}`) and live reply watching so delegated questions appear transparently in chat, survive reconnects and barge-in, and leave main chat intact when Voice Mode closes.
- Enabled Gemini Live proactive audio (`proactivity: { proactiveAudio: true }` where supported), raised VAD `silenceDurationMs` to 500 ms, and added addressee-detection and proactive-silence rules so Voice Mode stays silent when you are talking to someone else nearby.

## 0.6.0 — 2026-12-09

- Sized the frosted Voice Mode sheet to 90% of the conversation area above the input field with a soft, lightly softened downward shadow skirt completing the remaining 10% into the composer so chat text fades out cleanly while keeping the input field and agent/sub-agent dock crisp and interactive.

## 0.5.13 — 2026-12-09

- **Voice Mode reliability, proxy support, and long-lived sessions**: Added optional local proxy and cloud-endpoint configuration (custom WebSocket URL, full cloud model resource paths shown as short names in the pill, Bearer header auth with env-first and direct non-shell token refresh, personal-key priority preserved, and automatic secret scrubbing). Voice Mode now reuses the window's live host connection with zero discovery round-trip, enables sliding-window context compression, session resumption, 25-second keepalive pings, quiet-turn `goAway` rotation, and automatic reconnection with client audio context recovery and microphone disconnect alerts.
- **Full-capability non-blocking Voice Companion & session transcripts**: Voice Companion lookups now run as full-capability, read-only-by-default Pi turns with terminal, local files, git, installed tools, skills, extensions, MCP, and connected Hobkin integrations enabled, using fast/high tiers with capped thinking effort and explicit 90s/120s timeout reporting. Lookups acknowledge immediately with a live "Verifying with companion..." pill, survive barge-in and orb-tap interrupts, and reschedule quiet delivery across mic noise and speech so verified answers never strand. Sessions now log asynchronously to private owner-only files under `voice-sessions/` (retaining the latest 50 sessions, excluded from backups).
- **Voice Mode agent routing, review awareness, non-blocking reviews, and layout**: Voice Mode can open clean zero-turn idle agents, remembers the most recently started or messaged agent, keeps focus on open reviews during background delegation by default, reads the latest 15 main-chat messages and system notices, syncs live per-review reading progress (opened state, stable step IDs, reviewed steps, seen nodes, saved notes) to pick the newest unopened review and resume at the next unreviewed step, and anchors the frosted Voice Mode sheet to at most 85% of the area above the input field so the composer and agent/sub-agent dock remain visible and clickable. Review file presentation, periodic cleanup, history archiving, clone/dependency cleanup, and model-verification repository reads now run asynchronously without stalling Voice Mode.
- **Pi 1.9.0 runtime, full desktop CLI parity, and Canvas browser controls**: Upgraded Hobkin's runtime to Pi 1.9.0, completed verifiable CLI parity across Home, Work, Agents, Reviews, Reports, Routines, Settings, Integrations, Skills, Extensions, Memory, MCP, GitHub, and Ludicrous mode, and added an explicit opt-in toggle for the native Hobkin Canvas browser.

## 0.5.12 — 2026-12-08

- Added opt-in two-way **Voice Mode** (`⌃⌘E`) powered by Gemini 4 Live with a frosted hover sheet and refractive WebGL2 orb over the left conversation pane, Settings → Voice mode setup (owner-only `~/.hobkin/voice.json`, `~/.zshrc`, or optional 1Password Touch ID), seven curated Gemini voices (defaulting to Tars), and a custom Personality field.
- Voice Mode acts as a live Mission-Control Conductor: it delegates complex tasks to parallel agents (`tier`, `gemini`/`antigravity`, `claude`, `pi`, `xhigh`, and read-only discussion mode), delivers proactive agent completions only during quiet pauses while strictly prioritizing your live speech, supports instant barge-in with in-flight command cancellation, opens and closes Hobkin pages and windows, renders raw HTML directly as interactive browser pages, and walks through PR/change reviews step by step with comments and confirmed verdicts.
- Native Canvas browser controls now reject `css:` clicks on un-interactive elements with clickable ref suggestions, and Hobkin can serve raw HTML or promote drawing canvases straight into interactive browser pages.
- Preserved pinned session engines across Claude Code and Antigravity runs, retired automatic autonomy-level promotion prompts in favor of telemetry-only clean streaks, and suppressed generic routine rebase prompts as status instead of blocking decisions.

## 0.5.11 — 2026-12-07

- The sidebar and agent dividers show a hand when you can grab them. Dragging a divider resizes the panes without selecting text or opening the Comment/Copy menu. Text inside the panes remains selectable.

## 0.5.10 — 2026-12-07

- Canvas browser reads return clickable text references without taking a screenshot. The default list now fits in 8,000 characters and says when to narrow the read. The full page hierarchy and screenshots remain available on request.
- When typing into a named field, Hobkin clicks it with the visible Canvas pointer and inserts text at the caret. If the field loses focus, typing stops instead of continuing into another field. Browser instructions now reserve `fill` for whole-field replacement and hand human-verification checks back to the user.

## 0.5.9 — 2026-12-07

- Integrations can show live status on their menu tab: an icon, a health color (green good, orange close, red failing, grey nothing tracked yet), a progress bar with a short badge, and a hover card whose rows and Ask Hobkin button fill the chat composer without sending. An integration sets this by adding `menu`, or `menuByScreen` for one screen, to its state.
- A reviewed integration's sandboxed screen can post `{ type: 'hobkin:ask', text }` to draft a prompt in the chat composer. Only its own frame is heard, the text is capped at 1,000 characters, and nothing is sent.

## 0.5.8 — 2026-12-07

- Waking your Mac no longer triggers an offline warning. Hobkin checks the connection when an agent reports a failed request and shows the warning only if neither of its two test sites responds. It retries automatically, then offers Retry if the connection is still down.

## 0.5.7 — 2026-12-06

- Native Canvas browser actions no longer steal focus from your chat input: you can keep typing messages while an agent clicks, fills, types, drags, or navigates in the canvas, and clicking inside the canvas still focuses it normally.
- Removed the external `agent-browser` / Chrome for Testing installer, Settings install card, Home install warning, and `isolated` / `eval` paths so Hobkin uses only its built-in native Canvas browser.

## 0.5.6 — 2026-12-06

- Integrations can change how replies read: a `replies` hook glosses words of agents' finished replies in Chat, on durable Hobkins' pages and in History, drawn with a dotted underline, with the original words and Play a hover away. In your own messages an integration can mark a fix with a wavy underline, whose card gives the better words and why. The agents' words never change, and integration questions run on the Fast tier at low thinking.
- Select any text in a Hobkin window for a small menu: **Comment this** quotes the selection into your next message, the way replying to a report does, and **Copy** copies it.

## 0.5.5 — 2026-12-06

- Native Canvas browser control across Pi, Antigravity CLI, and Claude Code: agents can inspect pages via a full screen-reader accessibility tree with coordinates, take PNG screenshots (including annotated ref overlays), read console logs, scroll/drag/click by ref or coordinates, hold keys and simultaneous chords (e.g. `ArrowLeft+Space`), upload files, and keep persistent cookies with a Safari user agent directly beside the chat.
- Secret-free 1Password Touch ID autofill inside the Canvas browser (`signin` tool step, `hobkin browser signin`, and toolbar button): matches logins for the active HTTPS/loopback site, prompts macOS Touch ID via the `op` CLI, and fills username, password, and OTP straight into the page without exposing secrets to the model or logs.
- Live visual feedback and fast batching: added the `hobkin browser` CLI and native `browser_canvas_batch` IPC, animated Hobkin pointer glide with click ripples, realistic incremental typing, named **Hobkin Browser** activity rows, and a steady GPU-composited "Being controlled by Hobkin" top aurora glow backed by turn-scoped host session tracking.
- Transcript scroll and Antigravity steering fixes: eliminated WebKit scroll repaint glitches and collapsed file-read/shell gaps, expanded user bubbles cleanly in split view, and kept Antigravity mid-turn steering receipts aligned with transcript admission and active tool completion.

## 0.5.4 — 2026-12-06

- Dreaming Engine and four-tier Stratified Routine Memory (`cursor`, `hot`, `warm`, `dream`): scheduled nightly and Foundation Dream passes compile routine experience, consolidate durable memories with an isolated opt-in private pass, and run step-3 micro-dreams after routine runs.
- Unified Hot Memory Tree injects compact shared memory and routine experience across Chat, durable Hobkins, and background runs, with `hobkin_recall` / `hobkin memory` supporting `hot`, `tree`, and `routine` lookups while keeping private memories isolated.
- Signal-first Reports, Digest, and Catch-Up: quiet runs (`hobkin_quiet` / `Nothing new.`) skip empty reports, routines auto-fit into categories, Sound Settings adds Quiet Hours, and Action Items lead with the decision and its stakes while reusing `Keep` answers across harmless routine changes.
- Report links match Chat: external links stand out with an external-link cue, standalone URLs render as clickable chips, `<details>` folds match Chat styling, fold-only links surface automatically in both collapsed short reports and full reports, and routines/humanizer/short reports keep actionable links and `hobkin link` cards visible.

## 0.5.3 — 2026-12-05

- The New Hobkin dialog remembers your model choice across refreshes. Press Enter to start while settings load; if the tier now uses a different provider, the dialog asks you to try again rather than starting it there.
- Command rows now center the terminal icon, label, command, exit status and chevron on the same line.

## 0.5.2 — 2026-12-05

- Subagents can run on models from different providers, so a tier can read on one subscription's quota and write on another's, and every finished run records the model that ran it.
- Every review score under 10 now carries its path to 10 in the engine: what to change, why, and the points it adds, including items Hobkin's own rules add for gaps the review measured. The scorecard in the window comes next.
- Work discovery and change review can propose property-based tests, with Hegel bundled for them.
- An agent can be put on the screen from the keyboard, and switching between agents does less work.
- Hobkin's runtime moves to Pi 1.8.0, pi-autoresearch 2.3 and 2.4's renamed tools are drawn (setup installs 2.4.0), and Tauri moves to 2.13, Babel to 8.1.5, and Lucide, shadcn and the React Vite plugin to their latest.
- Every pull request now runs the tests and the type check on GitHub.
- A host started from an agent's shell no longer passes that agent's turn and schedule tokens to its own runs. The Change models lightbox stays opaque whatever the window's opacity, the animation idle delay is configurable, and local skills load by path.

## 0.5.1 — 2026-12-05

- Security: the app's lockfile no longer carries a vulnerable minimatch, and Hobkin's runtime moves to patched cross-spawn, minimatch and ws. `bun audit` is clean for both.
- Nerd stats loads its readings only when you open the panel, so the app starts with less code to read.
- Markdown links file paths without copying every node list, so long messages with paths render about three times faster.
- Work reuses its look rules between a forecast's two windows, so planning many projects takes a fraction of the time.
- Backups now keep the window's settings file, and Claude Code's subagents were checked live in the panel under the input.
- Work's control and queue tests fail with a message instead of hanging, and the repository's spec and runtime tests pass again on main.

## 0.5.0 — 2026-12-05

- First-class Antigravity CLI (`agy`) support across Hobkin. Start durable Antigravity Hobkins from Command+N, or route Work, delegated jobs, routines, and individual tiers to Antigravity in Settings → Subscriptions and Models. Settings shows your Google AI plan and rolling quota, lists clean base models with each model's supported thinking levels, and excludes the legacy `pi-antigravity` extension.
- Durable Antigravity Hobkins keep warm ACP session continuity between turns and resume without changing the system prompt, keeping prompt caches warm. Mid-turn steering, follow-ups, take-back, and interrupts confirm delivery, `/model` and `/effort` switch live, and context usage and automatic or manual compactions drive the context meter.
- Antigravity's native tools render in Hobkin's UI: `invoke_subagent` and `swarm` appear live in the shared subagents panel under the input (alongside Claude Code's subagents and `pi-extended-teams`), `update_steps` projects into the pinned task bar, `ask_question` opens Hobkin's Question Sheet, and Antigravity sessions get their own Gemini sparkle pal.
- Antigravity agents inherit Hobkin's memories, directions, Hobkin and enabled Pi skills, `hobkin` CLI commands (`memory`, `tell`, `schedule`, `canvas`, `widgets`, `link`, `review`, `reports`, `work`), and Hobkin's drop-in MCP integrations.
- Claude Code's subagents also appear live under the agent's input in the shared subagents panel.
- Reviews now appear under Work with pull request references, Work startup failures explain what went wrong more clearly, Action Items show project, change and creation time, and confirmation questions offer quick replies.
- Internet outages show with bounded retries, local file cards render in Chat, chat screenshots restore after restart, active thinking verbs stay animated, Ctrl+W works alongside Ctrl+X to end an agent, and cache miss notices drop their surrounding box.

## 0.4.15 — 2026-12-04

- Up to six agents can share the screen, never more than three across or two down: two by two, three in a row, three by two, or a shape in between. Drop an agent on the edge of a page to put it beside that page, or on its middle to take its place. Drag a page by its face onto another page to move it there or swap the two, and drag any line between pages to resize them.
- Separate, and ⌃Z, now take just that page off the screen while the others stay. Press ⌃Z again to take the next one off, newest first. The agents row shows the group as one item with a small map of where each page stands.
- When a review's change merges, its "review is ready" line in Chat turns into "Merged: …" with View merged review.

## 0.4.14 — 2026-12-04

- Window preferences now live in an editable `ui-settings.json` file. Settings shows its location. Existing preferences are carried over, manual edits appear when the window regains focus, and malformed files are never silently replaced.

## 0.4.13 — 2026-12-04

- Reviews search the affected folders for references to deleted or renamed files instead of scanning an entire monorepo. Each Git search gets two workers and a 20-second deadline. When a search finds no references, the review tells you what it didn’t check.

## 0.4.12 — 2026-12-04

- Two agents can share the screen. On an agent's page, drag another agent from the agents row at the top, or from the list under the chat, onto a side of the page. Both stay live, side by side or one over the other, each with its own talk box. While you drag, the page shows where each one will go.
- Separate, beside End in each header, or ⌃Z, goes back to the page you had before. Drag a page by its face to move it to another side, and drag the line between the two to resize them. The agents row shows the two as one item, and the list under the chat lights both.

## 0.4.11 — 2026-12-04

- While nobody touches the window, the working line rests too: its light stops and its verb stays put. When the agent moves on to something else, such as running a command, the new word shows at once. In 0.4.10 the line could keep saying what the agent had stopped doing until you touched the window.

## 0.4.10 — 2026-12-04

- A window rests while an agent writes in it, too. In 0.4.9 the chat scrolling to each new line under a still pointer counted as you moving it, so a window with a busy agent stayed awake.

## 0.4.9 — 2026-12-04

- A window nobody touches for ten seconds rests: every endless animation holds still where it is, and comes back the moment you move the pointer, click, scroll or type. What runs once still runs, an animation that starts meanwhile plays for two seconds so you still see an agent start or a question arrive, and a clock's seconds change without their roll. On a 120 to 180 Hz display, any loop on screen kept macOS redrawing at that rate.
- The window draws what the host sends at most 30 times a second instead of once per display frame, so a streaming reply costs the same at 180 Hz as at 60 Hz. The first word still shows at once. An open window picks this up when it reloads.
- Home's weather picture, its second walker and the Work map's weather move on the graphics card instead of being redrawn every frame.

## 0.4.8 — 2026-12-04

- In the code panel, Shift+← and Shift+→ move between the blocks of code it draws, and on into the next file it shows. With one block they do nothing, and they never move the graph. In 0.4.7 they only switched between a step's parts and otherwise followed a wire.
- A comment moves onto the line it is about, in tidied words, a few seconds after you keep it. A comment you change before then keeps your change, and one Hobkin cannot place stays as written for publishing to place.

## 0.4.7 — 2026-12-04

- Comments published from a review land on lines of the pull request. A comment written on a step, a part or a wire goes on the line it is about, placed and worded by Hobkin, and Submit's preview shows each one there before anything is posted. GitHub no longer refuses a whole review because one comment sat outside its diff, and the comments the review's agent kept are posted with yours.
- A request for changes whose comments are all on lines gets a one-line body, so GitHub takes it.
- Questions handed to the review's agent leave the review once it has them, and the review's map no longer lists answered ones.
- In the code panel, Shift+← and Shift+→ move between the code blocks of a step that shows several. With one block they still follow a wire.
- A line where the code shown calls or uses a part it is wired to gets a darker band and a yellow label naming that part, in the code panel and the Code view.

## 0.4.6 — 2026-12-04

Hobkin reuses calendar calculations, stored chat history and report classifications. Local benchmarks for the retained changes in [PR #25](https://github.com/dantetekanem/hobkin-app/pull/25):

| Workload | Before | After | Result |
| --- | ---: | ---: | ---: |
| Routine calendar, first preparation | 22.370 ms | 2.752 ms | 87.7% less time |
| Routine calendar, next refresh | 19.889 ms | 0.493 ms | 97.5% less time |
| Streamed chat update, 47 stored messages | 0.236 ms | 0.055 ms | 4.33× faster |
| Home model preparation | 0.650 ms | 0.403 ms | 38.0% less time |
| Performance snapshot preparation | 0.0592 ms | 0.0417 ms | 29.6% less time |
| Sample proof summaries, cold load | 3.001 ms | 1.885 ms | 37.2% less time |

With 1,803 reports, the first live Home commit took 8.8% less time on both tested board layouts in paired runs. With one report, the change ranged from 0% to 2.7% less time. These measurements cover scripting in synthetic workloads, not native desktop launch or visible paint.

## 0.4.5 — 2026-12-03

- The main chat's bubble says what Hobkin is doing, so the row beside it keeps only "esc esc stops": no second Working… line, time or tokens. Spawned agents' pages get the same working line as durable Hobkins, and it no longer crashes a page when the verbs setting holds an older or broken shape.
- Nothing moves while the window is behind another app: its clocks and every animation rest, and catch up when it comes back.
- Settings → All Shortcuts lists every keyboard shortcut and where it works, Tips teach them, and rendering, verbs and keys sit together in Settings.
- Command-G opens the question an agent is waiting on, even from a message box holding a draft.
- A review's agent can approve, merge, comment, request changes or close a pull request when you ask, after you confirm the exact effect. A merge the host already queued still closes the review when its status can't be read.
- Make it a stack is in every unmerged change's menu, and requests that arrive together start one stack agent.
- Images in a pull request's description are fetched only from public addresses, never from this Mac, its network or a cloud metadata address.
- A paired machine keeps a line of jobs and starts each one itself (Work while asleep).
- A host that stops on an error prints one line naming its release and an error key.
- 33 specs gained TLA+ models, checked and proved, with tests that hold the code to them.

## 0.4.4 — 2026-12-03

- Agent pages show work as it happens again. A command, an edit or a codemode script appears the moment it starts, as a closed row with a live status, and finishes in place. Code streams into a closed Code row that names its language and counts its lines, words arrive a few at a time with no raw Markdown, and a row's time no longer loses its first digit.
- Each step says what it does in the present, the same while it runs and after: "Run tests: bun test a.test.ts", "Edit a.ts", "Write b.ts", "Search for x", "Run codemode". The line over a talk box says Thinking, Running or Working, then the verbs you set for each in Settings → Working verbs, one at a time and turning letter by letter.
- A Claude Code session starts from the context window its model last reported, so its gauge shows a size from the first turn.
- Tool names have colors: one green for reads, searches, edits and writes, purple for codemode, and none for commands. Settings → Day and night → Tool name colors changes them. Replies draw collapsible details sections.
- New Hobkin brings back the Folder picker, and agents start in the folder you choose. Use external compute is one choice beside its box, so the sheet keeps its height. The Folder is what a worker gets, and the footer says what leaves this Mac before Start.
- Settings → External compute lists your machines, Online or Offline and Ready or not, and adds one by its SSH address alone: the worker there makes the pairing code. Folder access lists are gone, and any paired machine takes any project you send it. A machine that needs a worker update gets one from there, over SSH.
- Claude Code's background agents show on the agent's page while they work, then as a report with their summary, time and tokens, as pi-extended-teams helpers do.
- The list under Stop works: Stop, Steer, Send after the turn and Stop and send now each do what their key does.
- Autoresearch is an explicit choice on each launch. It starts in a chosen project folder, or from a Home conversation through Start experiment. The "This Mac" handoff card is gone.
- A review keeps its own agent beside it (⌘D), tucks the outline behind the panel, asks once in Submit, sends a large change to scouts, opens a pull request's description beside the panel, and says "Passed in CI" or "Failed in CI" for tests that ran only there.
- Routines can raise alerts you opt into, task corrections and work results stay out of personal memory, and typing makes no sound.
- Hobkin runs on Bun alone. The Bun version lives in package.json, so `.tool-versions` and mise are no longer needed, and offline installs no longer fall back to Node and pnpm.

## 0.4.3 — 2026-12-03

- Each agent reads your Pi AGENTS.md once. Hobkin no longer copies its rules into its own AGENTS.md: the main chat reads Pi's file as Pi does, and a Claude Code run gets it from your Claude Code memory or, when that does not import it, from Hobkin.
- Backups take your skill picks and leave out the compute pool's pairings, so a restore pairs machines again rather than carry their tokens.
- Command+N names this Mac when a task runs locally.

## 0.4.2 — 2026-12-03

- Agents load only Hobkin's built-in skills and the ones you link, one folder each, in `~/.hobkin/skills/`, instead of Pi's whole catalog. A durable Hobkin went from 79 skills to 5.
- A review advises and never blocks your verdict. Approve and Approve and merge work when Hobkin could not run the tests, and a merge whose rules Hobkin could not read goes to GitHub, which applies its own. Run again re-runs a review that gave no deployment verdict on the first press.
- Before you press anything, a pull request's review shows whether it conflicts with its base or is behind it, and whether its CI is running, passed or failed.
- The "No deployment verdict" badge stays short, with its reason underneath, inside the review sidebar.
- Change Review reports missing evidence as missing: nothing is rated high for what it could not see, CI that passed on the exact commit counts as tests that ran but never as safe, and the card and the map agree.
- Each turn sends less. Rare guides moved behind `hobkin guide`, AGENTS.md is sent once, and editing it no longer resets the main chat's prompt cache. Under a launcher, `launcherExcludeTools` leaves out tools per agent kind.
- Agent pages and the chat column stay on the newest message while you are at the end.
- Compute pool, first version: pair machines you own and send a hobkin session to one with `hobkin session --machine`. Command+N, the Agents dock and Settings → External compute show them.
- Routine learning suggestions can be declined for good, an agent's page shows the model its Claude run reports, and Hobkin offers to turn on a skill it cannot load.
- Nerd stats show recent usage by model and harness, and an agent's reply shows the files it changed as a card.

## 0.4.1 — 2026-12-01

- Sidebar agents and top-level sessions now use the built-in Presidential Brief for replies, reports and pull-request descriptions. Reports and pull requests keep their existing formats. Nested helpers do not receive the brief automatically.
- Align the conversation rail, refine Work filters and queue controls, and keep tips visible while typing.

## 0.4.0 — 2026-12-01

- The Mac app carries Bun 1.4.5 and Pi. Contributors use the same Bun version to install dependencies, run the tests, and build the app. Existing homes keep their SQLite data.
- Chat digests open beside the conversation. When Hobkin has several questions, you can answer them in one sheet.
- Deploy approval applies only to the revision shown on the card.
- New Mac builds target Apple silicon; Intel builds are paused.

## 0.3.4 — 2026-12-01

- Telemetry no longer counts earlier turns again when a session continues. Historical reports use per-run estimates and flag missing or partial costs without rewriting the logs.
- Use `hobkin telemetry models` to compare model response times and `hobkin telemetry tasks` to see task outcomes.
- When you review someone else's pull request, Approve is the primary action. Approve and merge stays hidden.
- The install guides now show how to use company-approved Node and pnpm versions without mise.

## 0.3.3 — 2026-11-30

- When a review action fails, the sidebar agent receives the request and the reason. Once it accepts the handoff, the review closes and focus returns.
- An explicit merge now distinguishes a branch with no required checks from one whose checks cannot be verified. It still checks the confirmed commit and refuses to merge when required evidence is missing.
- Tool calls show their target and running status without opening their output. Expand a command group to read its commands in one card.
- The context meter shows a segmented usage bar on hover, with a marker for automatic compaction and short counts such as `643.7k / 1M`.
- Agent pages show the tier, model and thinking effort. Finished replies list changed files and line counts.
- Themes can customize fonts, spacing, corners, buttons and images as well as colors.

## 0.3.2 — 2026-11-30

- A durable Hobkin's page, and the page of any agent Hobkin started, show how full its context is beside End, as Pi's footer does: `45.2%/272k (auto)`. It turns amber past 70% and red past 90%, and its card says when and how that agent compacts by itself.
- ⌘↵ sends the draft in the message input or an agent's message box, and steers the turn when one is under way. Anywhere else it still goes to the message input.
- On a Hobkin's page, select a running subagent to message it (M), interrupt its tool (I) or stop it (X).
- Ending a Hobkin from its page opens the next agent in the list instead of going home.
- An integration you have reviewed can add its own screens to the window, and integrations can start, stop and list Change Reviews.
- Change Review checks the TLA+ models a change adds or edits with TLC.
- Home widgets can keep a width you choose, and a Tip stays on screen while you use the canvas.
- The agents list puts each agent's title beside its pet.

## 0.3.1 — 2026-11-30

- The Mac install instructions tell agents to run `pnpm tauri dev` directly in the current shell.

## 0.3.0 — 2026-11-30

- Press ⌘Y to search agent conversations alongside your main chat history.
- The desktop host can load commands from an external integration folder after you review its contents. If those contents change, the folder needs a new review.

## 0.2.9 — 2026-11-29

- Hobkin shows a **Tip** above the message input when one fits what you are doing, from 30 so far. A Tip stays for 30 seconds, and ⌘K search finds it again.
- Keep birthdays, holidays and other annual occasions in one routine. Choose how many days before each occasion to get a reminder, and edit the dates in Routines.
- The chat is easier to read. Its words, the input, the agents and the key hints stand on the same two edges, and the empty band over the input is gone. Times read 1:58 PM, and each reply has a Copy button.
- An agent's page keeps its thinking line just above the message box, under what waits for the turn.
- Home's clock, weather and timeline can share one compact row.
- Command+W no longer closes the window on macOS.
- Work says a job is done only once every required check has passed.
- Proof work lands by itself on Hobkin's own checks of the exact commit, and readiness work can merge by its rating.
- Reviews follow a pull request's published head, and a merge preview stays pinned to it.
- Reports are written in everyday language for a reader who does not know the project.
- The CLI, the host and the package tools run on the pinned stable Node.

## 0.2.8 — 2026-11-29

- Command+N can start **Autoresearch**: give it a goal and a tier, and it runs [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch)'s loop in that folder, trying an idea, measuring it, keeping what helps and reverting what doesn't. Its page shows the loop's dashboard and each experiment as pi-autoresearch draws them in Pi. The setup installs pi-autoresearch 2.0.0.
- A durable Hobkin's message can be one of Pi's extension commands, such as `/autoresearch help`, and an extension that stops its own run no longer marks the turn as cut off.
- Backups include your goals, and a backup's check keeps files with accented names.
- Home's widget recipes fill their rows, show only what you asked for, and never print -0°.

## 0.2.7 — 2026-11-28

- Ask Hobkin to add a clock, Mac usage stats or the output of a command to your Home board.
- On a Work project, write a goal and choose **Plan it**. Once you agree on the plan, Hobkin files its tasks and tracks their progress.
- Claude Code agents can use their own slash commands. You can switch a durable Hobkin's tier from the keyboard.
- Stopping a teammate no longer leaves its job waiting for a report that will never arrive.
- Work retries once if an item's first turn uses no tools. When it publishes a PR, it respects the project's draft or published setting.
- Automatic native reviews run only for eligible YOLO changes. Proof-only changes can follow the existing merge rules when the proof covers the spec and tests confirm the implementation matches it.

## 0.2.6 — 2026-11-28

### Ludicrous mode

- New, beside YOLO mode: a conductor plans the work with five planners, then runs teams of agents at once. Each team has a leader that checks only committed work, and workers land their changes by compare-and-swap.
- Its page shows the path, two controls and a live map of every team. Stop ends every agent at once.
- A used-up subscription waits for its reset instead of failing the run.
- Ludicrous agents reach no MCP server unless the plan names one the project needs.

### Fixes

- A Stop during Pi's preflight no longer sends the message anyway.
- Work no longer reads its own folder hand-back as the user moving the folder.
- A session's wake is no longer lost when the parent turn fails, and a failed session comes back with its brief and tier.
- Marking work done or declining it ends the work filed to describe its branch.
- Chat says a Stop in plain words again, and Work's help fits one screen.
- Routines and reminders due at the same time all start then.
- Queued work is dropped once GitHub confirms its issue closed.
- Each agent keeps its unsent draft when you switch conversations.
- Agent transcripts no longer flash when you scroll.
- Control+Enter forces a message into a Claude Code agent's turn.

### Also

- Bundled Pi is 1.6.0, which keeps the Codex prompt cache.
- Claude in Chrome is on for Claude Code durable Hobkins and sessions. Hobkin's own agents drive their canvas browser, never Chrome.
- The main agent hears which folder each session and durable Hobkin works in.
- Pi cache misses show in chat.
- Every test passes again.
