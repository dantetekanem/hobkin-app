# Hobkin

The proactive layer for your coding agents.

Your coding agent waits for you. Hobkin doesn't. It's a Mac app that runs on top of the agents you already use. It keeps an eye on your projects and your day, does what's safe to do on a branch, and brings you the rest to decide.

You talk to Hobkin on the left side of the window. The right side shows its work: the projects it's moving forward, the changes waiting for your review, the reports it wrote while you were away, and anything it wants to show you. One Hobkin hands work to many agents, and you can watch each of them at work.

Hobkin's main chat runs on the [Pi](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) coding agent using the models available to your Pi, a ChatGPT subscription or an API key. Its other agents (Work, delegated jobs, and routines) can also run on Claude Code or Antigravity once you turn them on in Settings. Everything it keeps lives in one folder on your Mac, `~/.hobkin`.

Hobkin requires an Apple silicon Mac running macOS 14 or newer. New builds and updates are not available for Intel Macs, Windows or Linux.

## Install

### Download for macOS

[Download Hobkin 0.8.1 Beta for Apple silicon](https://github.com/dantetekanem/hobkin-app/releases/download/v0.8.1/hobkin-macos-arm-0.8.1.dmg)

Hobkin is in beta until 1.0. The download and in-app update check use the same release.

Open the `.dmg`, drag **Hobkin** into **Applications**, and launch it.

Choose **Ask for permissions** during setup to review microphone, notification and screen recording access. You can skip this and return in **Settings → Check this Mac**. The [microphone check](_specs/025-onboarding/mac-permissions.md) briefly activates the mic without recording anything. macOS may still ask about a file, local network or another app when you use it.

**What you need:**
- **Main chat (required):** Pi with access to a model. Setup checks your saved command first, then looks for `pi` on your PATH. You can also enter a custom command. If you need Pi, setup can install a copy just for Hobkin with your permission. Bun is included; you don't need a global Pi or Node installation.
- **Other agents (optional):** Claude Code (`claude`) or Antigravity (`agy`) CLI installed on your Mac. Turn either one on in **Settings › Models & Providers › Agent providers** to run Work, delegated jobs, or routines on it while the main chat stays on Pi.

### Build from source

You can also let a coding agent such as Claude Code or Codex build Hobkin from source. Paste this into it:

```text
Install Hobkin from https://github.com/dantetekanem/hobkin-app on this Mac and start it.
1. Check for Apple's Command Line Tools with `xcode-select -p`. If missing, run `xcode-select --install`
   and wait for me to finish the installer. Clone the repository and enter the checkout.
2. Read the required Bun version from `engines.bun` in package.json.
   Check `bun --version`, `rustc -V` and `cargo -V` in this shell. Use the tools already on PATH
   if they match. For anything missing or the wrong version, use an approved installer or ask me for
   the managed package. Don't install a version manager. Once the checks pass, run `bun run bootstrap`.
3. Run `bun run tauri dev` in the foreground in the current shell. The first build takes a few minutes. UI saves reload once speech and unsaved drafts are clear. Native changes take effect the next time you build and open the app; the native dev watcher cannot safely restart a recording window.
   Don't open or copy Terminal, add anything to the Dock, create a launcher, or run Hobkin in the background.
   If you can't keep a foreground command attached, stop and give me the command to run myself.
4. When the Hobkin window opens, tell me to follow its setup there. Don't sign in to anything for me.
If a step fails, stop and show me its last lines of output.
```

Or do it yourself:

1. Check for Apple's Command Line Tools with `xcode-select -p`. If missing, run `xcode-select --install` and finish the installer. Then get the code:

   ```sh
   git clone https://github.com/dantetekanem/hobkin-app.git
   cd hobkin-app
   ```

2. Check the tools in the shell you'll use to start Hobkin. The checkout's `package.json` pins Bun (`engines.bun` and `packageManager`). If the versions match, skip installation. On a managed Mac, use your company's software catalog or ask IT for the pinned versions. The commands below use the tools on your `PATH`.

   | Tool | Check | If you install it yourself |
   | --- | --- | --- |
   | Bun | `bun --version` | Use the matching macOS release from https://github.com/oven-sh/bun/releases. |
   | Rust and Cargo | `rustc -V` and `cargo -V` | Follow https://rustup.rs and open a new shell in the checkout. |

   Once `bun --version` matches `engines.bun` and both Rust commands work, run `bun run bootstrap`.

   `bootstrap` installs Hobkin's runtime in `packages/hobkin` first, then the app, each from its lockfile.

3. Start the app in the foreground from that same shell:

   ```sh
   bun run tauri dev
   ```

   The first start builds the Mac shell, which takes a few minutes.

4. Follow the setup. The development checkout includes Pi and runs it with Bun; you don't need Node or a global Pi installation. The setup screen lists any additional tools and Pi packages you can install. The TLA+ tools can be installed on demand in setup or later in Settings › Check this Mac. Then you connect a model: an OpenAI (ChatGPT) subscription or an API key. Hobkin picks its first models from that account, and Settings changes them. Settings › Check this Mac runs the same check at any time.

### Rehearse installation on a test Mac

Run `bun run qa` on an Apple silicon Mac with Xcode, the pinned official Bun, Rust and cached Bun/Cargo dependencies. Shut down the prepared virtual Mac at `~/Virtual Machines/Hobkin QA/Test Mac.bundle` first.

The command builds committed HEAD, checks the locally signed installer, and opens that guest with **Hobkin QA** mounted read-only. Open the DMG there and drag **Hobkin** into **Applications**. Installation and sign-in are manual. The command never resets the guest, opens Hobkin on the host, notarizes or publishes. The DMG and build details stay under `dist/qa.noindex/`.

### Updates

**Official releases and local QA:** Hobkin checks GitHub for a version number about 15 seconds after launch, then two hours after each completed check. It sleeps between checks. When a newer version is available, Hobkin asks **New version released, update?** Only **Update** downloads, verifies and installs that version. Choose **Restart** when you’re ready.

**Not now** dismisses that version. To reconsider, use **Settings → Privacy & System → Check for Updates**. This checks right away or joins a check in progress. Checking never authorizes installation.

**Older copies:** The published 0.8.0 and 0.8.1 apps still install updates in the background. The prompt applies only once you’re running a build that includes it.

**Local QA** can upgrade in place to a newer official release. It does not create or publish an update.

**Running from Git:** When the window says “New version available”, press **Update**. An agent updates your checkout and installs its packages. Hobkin restarts once nothing is running. If your copy is on another branch or has changes of its own, the agent asks before touching them.

### Reconnect after an upgrade

In builds with Pi recovery, open **Settings → Models & Providers → Models → Check Pi**. Choose **Look again** if Pi is already on your Mac. If Hobkin can’t find it, **Install Pi for Hobkin** adds a private copy and checks your existing accounts. You don’t need to reinstall Hobkin.

## Edit window preferences as JSON

Edit `ui-settings.json` in Hobkin’s active data folder (normally `~/.hobkin/ui-settings.json`, beside `config.json`). A development host uses its own home. You can edit the file in any text editor, with Hobkin open or closed. Use a JSON object, without comments. For example, to set the three lists of working verbs, **merge this field** into the existing file; `\n` separates the words:

```json
{
  "workingVerbs": {
    "thinking": "Marinating\nConsulting the council of ducks",
    "running": "Scampering\nChasing semicolons",
    "working": "Whittling\nAssembling tiny miracles"
  }
}
```

The first connected window copies its existing preferences into missing fields, keeping values already in the file. UI changes save back there. Refocus or reopen the window to pick up manual edits. After migration, removing a field restores its default. A malformed file is left untouched: correct it and refocus to retry. Changes made without a host are cached in the window until it reconnects. The file must be an owned, ordinary file (not a link), not writable by other users, at most 1 MiB; Hobkin writes it with mode `0600`.

* **Window:** `themeChoice` (built-in base), `movement`, `systemMonitor` (on by default; Settings › Appearance › System monitor checks CPU, memory, free disk and, with iSMC, CPU temperature every 30 seconds), `animationIdleSeconds` (whole seconds from 1 to 300, default 30; also available in Settings › Movement), `sound`, `soundStyle`, `messageReveal`, `typeFace`, `fontSize`, `backgroundOpacity`, `conversationWidth`, `screensOutOfMenu`, `pet`, `customPets`, `openByDefault`, `toolColors`, `workingVerbs`.
* **Review and workflow:** `reviewOrder`, `reviewView`, `reviewGraphFlow`, `reviewPanel`, `routines` (list view and open groups), `newHobkin` (next launch defaults), `lastCompute` (per-project form defaults for this home; not permission to run).
* **Local fallback choices:** `agents`, `dailyTokens`, `usageEvents` and `feedback`. Where a live host owns the setting, its own configuration and consent controls still apply.

This is not an export of Hobkin’s home. Model tiers and other host settings keep their existing files; custom themes live in `client/themes.json`, with the active colors and style in `client/custom.css` and `client/custom-style.json`. Credentials, notification approvals, prompts, drafts, browsing history and running jobs are not copied into window preferences.

## A tour

### Talk to it

Write to Hobkin the way you'd write to a colleague. A small pet sits beside the input, and its face follows Hobkin's mood. You can pick its look in Settings: Round, Ears, Antenna or Sprout. You can paste images, and open a full Markdown editor for long prompts. When Hobkin drafts an email or a message for you, the draft comes as a block with a Copy button on top.

### A Hobkin of your own

Press Command+N to start a Hobkin of your own, one that you direct yourself. It keeps its whole conversation and is still there after a restart. Only you can end it. You can run it on one of your four model tiers, on Claude Code, on Antigravity, or on any model Pi can reach. Choose Autoresearch to give it a goal and run [pi-autoresearch](https://github.com/davebcn87/pi-autoresearch)'s loop on a tier: it tries an idea, measures it, keeps what helps and reverts what doesn't, and its page shows the loop's dashboard as Pi does. Type `/` to use Pi's commands, such as switching the model in the middle of a conversation.

Your Hobkins can start helper agents, keep their own task lists, and set timers for themselves. Ask one to watch a pull request, and it sets a timer that wakes it only when the checks fail or finish. Each timer shows near the input with the time it fires next, and you can run it now, pause it or cancel it. As in other agent tools, you can stop an agent, let it keep going, or send it a message in the middle of its turn. Ctrl+Tab moves between agents.

### Twenty side projects, all moving

Turn on Work, Hobkin's work mode, and point it at a folder. Hobkin finds the repositories in it and proposes projects. It starts nothing until you take one. Agents study each project you take and put what they find into one queue, graded P0 to P3. Every change happens on its own branch, so git can always undo it. Agents never commit to your default branch, and deploying stays with you.

A project doesn't have to be code. Give Hobkin a folder and a goal, and it lists the steps toward that goal and works through them. A code project gets a run guide: how to start it on your Mac, set up its database and try a change. An agent writes the guide from the project's own docs and scripts, then follows it to make sure it works.

Finished work comes back to you in one list, and each change shows its grades. You can merge a change, ask for changes in your own words, or say no. Hobkin learns from each no. If a change grew too big to read, "Make it a stack" has an agent split it into small layers that land in order.

### Read a change like a story

Change Review turns a finished change into something you can follow. It draws the change as a graph of specs, tests and code, then walks you through it step by step, in an order that makes sense. For each part, you see what runs it (the request, job or command that reaches it), which tests covered it before, and which tests the change added, edited or removed.

Every review rates the change from 1 to 10 on five questions: coverage, proof, safety, visibility and rollback. Each score comes with a line of evidence, and together they give one overall rate. A change that could break something is marked "Risky to deploy", with the reason. If you'd rather read the diff, open the same review as code.

Reviews work on GitHub pull requests too: your own, and the ones waiting for your review. When ten or more are waiting, Hobkin offers to take you through them one after another, so you never have to pick the next one from a long list.

### YOLO mode, when you want it

In YOLO mode, Hobkin merges a change without asking you when the change passes rules you set. YOLO mode is off until you turn it on. You set the lowest rate you'll accept and the rules that matter to you: tests pass on the default branch, there's a known way to undo the change, the change is small enough, and certain paths always ask you first. Hobkin merges only what passes every rule. Everything else still waits for you.

### Proofs for the tricky parts

When an agent changes a state machine, it writes a TLA+ model of it. Hobkin checks the model with TLC. When the model comes with a written proof, Hobkin also checks the proof with TLAPS. You can read the result as math, in plain words, or as a state graph you step through node by node, including any counterexamples.

### Reports, routines, and the things you'd forget

Tell Hobkin what to watch and when, such as a morning brief, your review queue or a deadline coming up. Each of these is a routine: a check that runs on its schedule and writes a short report. It only alerts you when something changed. When reports pile up, Hobkin writes one catch-up with what you missed and what's worth opening.

When Hobkin has a question for you, nothing else stops to wait for your answer. The question waits in Action Items until you get to it. If something needs you while the Hobkin window is in the background, your Mac notifies you once.

### Home, the way you want it

Home is made of widgets: Hobkin's own, such as what needs you and how your week went, and any you ask Hobkin for. Ask for a clock in another city, your Mac's CPU, memory and disk, the weather, or a number from Hobkin's own records, and Hobkin builds the widget, tries it and puts it on Home. Each widget keeps itself fresh, and Refresh updates it now. When one stops working, it says why and offers to ask Hobkin to fix it.

### A canvas to show you things

The right side of the window is a canvas, for when a picture explains something better. It holds pages Hobkin draws, a whiteboard, a real browser for web pages, and previews of the files and images you click in a report or a chat.

### One memory for every agent

Hobkin remembers what matters about you and your work, and every agent it runs knows it: the chat, your own Hobkins, Work runs and routines, on Pi, Claude Code, and Antigravity. One page lists everything it remembers and where each memory came from. There you can add a memory, correct one, or make Hobkin forget one.

### Your models, your tools

When Hobkin hands work to other agents, that work runs on one of four tiers: fast, mid, high and max. For each tier, you pick a model and a thinking level, and you can add others from any subscription: Claude, OpenAI or Antigravity. Hobkin picks one for each job by what the work needs and by what is left of each subscription, and Home shows you what is left. It keeps one line about how each choice went, without names or text, on your Mac only. Settings lists every Pi skill and extension, so you can read them, switch them off or update them in one place.

### Keyboard first

You can do everything from the keyboard. Tab moves between screens, the arrows move between agents and rows, Enter opens, and Escape goes back. The mouse works too, but you never need it.

## What stays yours

- Your chats, reports, memory and reviews live in `~/.hobkin` on your Mac.
- Agents work on branches. They never commit to your default branch. Deploying, publishing and deleting anything git can't bring back stay with you.
- Nothing merges unless you say yes. The one exception is YOLO mode: once you turn it on, a change that passes your rules merges by itself.

Some data does leave your Mac:

- Your messages, and what your agents read while they work, go to your AI model provider.
- A tool you connect, such as GitHub, gets what your agents send it.
- Telemetry sharing is off by default. You can inspect your local history with `hobkin telemetry`. If you opt in during setup or in Settings, Hobkin sends counts and fixed labels to its server, never your messages, names or file paths.
- Feedback goes to Hobkin's server only when you send it.
- Hobkin looks on GitHub for a new version of itself.

The runtime's README has the details, in [what leaves your machine](packages/hobkin/README.md#what-leaves-your-machine).

## How it's built

Hobkin has three parts: a Tauri 2 window, a React 19 interface, and a Bun host that runs Hobkin's runtime from `packages/hobkin`. Every feature has a spec in [`_specs/`](_specs) that says what it must do and which tests prove it.

Run the tests with `bun run test` and check the types with `bun run typecheck`.

## License

MIT. See [LICENSE](LICENSE).
