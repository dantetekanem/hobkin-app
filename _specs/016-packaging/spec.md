---
{
  "id": "016-packaging",
  "title": "A signed, notarized Mac app",
  "kind": "work",
  "status": "doing",
  "depends": ["002-host", "004-signin", "014-continuity", "025-onboarding"],
  "updated": "2027-01-02"
}
---
# A signed, notarized Mac app

## Outcome

A production build makes an app and DMG for Apple silicon Macs on macOS 14 or newer, from one commit. Every Mach-O file is signed with a Developer ID, the hardened runtime and a secure timestamp. Both app and DMG are notarized and stapled. The updater archive is made from that same app.

## Decisions

- The app carries its host, Hobkin's runtime (`packages/hobkin`) and the official Bun pinned by `engines.bun`. Pi's coding agent and CLI are separate by default. `HOBKIN_BUNDLE_PI=1` opts a QA or release build into the full bundle.
- A release build opens `~/.hobkin`. `HOBKIN_CLIENT_HOME` points it elsewhere.
- `BUILD_CHIPS` in `scripts/package/feed.ts` selects Apple silicon only. The DMG is `hobkin-macos-arm-<version>.dmg`. The updater reads `darwin-aarch64` from `latest.json` and downloads `hobkin-<version>-aarch64.app.tar.gz`. Prior Intel artifacts may remain on disk but are not gathered or advertised.
- Builds come from commits, never from the working folder. `scripts/package/build.ts` exports the commit with `git archive`, installs its packages from frozen Bun lockfiles offline, and runs that commit's own `stage.ts`, `sign.ts`, `check.ts` and `tauri build`.
- The stage keeps only native code for its chip. A package's prebuilt modules sit in folders named for a platform (`prebuilds/darwin-x64/`), and its loader picks one by the platform it runs on, so every other platform's and the other chip's are left out. Today that leaves two Mach-O files besides the app's own executable: the carried Bun and pi-tui's clipboard helper (`darwin-platform.node`). pi-tui's Linux and Windows builds and its other Mac chip's are dropped.
- Tauri signs only the app's executable and the bundle, and copies resources as they are. Notarization rejects an app with any Mach-O file that lacks a Developer ID signature, the hardened runtime or a secure timestamp. So `sign.ts` signs the staged Mach-O files before `tauri build` seals them into the app.
- The carried Bun uses `scripts/package/bun-arm64.entitlements.plist` for JIT, executable memory and loading third-party native extensions. The app's own executable needs no entitlement.
- Tauri notarizes and staples the app inside `tauri build` when the credentials are in its environment. It then makes the DMG and the updater archive from the stapled app. `build.ts` signs the DMG, has Apple notarize it, and staples it. The credentials come from the environment: an App Store Connect API key (recommended), or an Apple ID with an app-specific password. Tauri takes the Apple ID when both are whole, so `build.ts` does too, and hands Tauri only that route's variables.
- An identity of `-` is a proof run. It signs everything ad hoc and runs every step but notarization, then stops with what notarization is missing. Nothing signed ad hoc is ever sent to Apple, and nothing of it reaches `dist/built/`, the only place `release.ts` reads.
- Until 1.0, the main Mac download and GitHub release title say **Beta**. It is a label, not a second channel: the version remains numeric, the app release is latest, and installed users get the same build.
- Each app release is `v<version>` in `dantetekanem/hobkin-app`, made at the commit it was built from. Its assets are the DMG, the update archive and `latest.json`. The feed carries the archive signature. New builds require the signed version to match the advertised version. The feed's archive links name that release: `https://github.com/dantetekanem/hobkin-app/releases/download/v<version>/<file>`.
- The updater endpoint in `scripts/package/tauri.release.conf.json` is the one setting: `https://github.com/dantetekanem/hobkin-app/releases/latest/download/latest.json`. `feed.ts` reads the repository from it. GitHub answers `/releases/latest` with the newest release that is neither a draft nor a pre-release, so each app release is marked latest (`gh release create --latest`).
- Every other release on the repository is a pre-release, so it never becomes the latest. A release that is not the app's, but is marked latest, would leave every installed app without a feed until the next app release.
- `release.ts` gathers locally by default. Only `--publish` creates a GitHub release. It requires the expected version, full commit ID and notes, checks the recorded builds and signatures, checks GitHub for the commit and conflicts, and calls `gh release create --latest` once with all assets. The publish check and the read-only `--check` mode compare the public feed, signed update archive and DMG against the exact local build without using GitHub credentials for the downloads.
- The feed and updater archive must be readable without GitHub credentials. The first-install DMG served through hobkin.dev does not by itself update any installed apps. Keep the GitHub endpoint and signing key compatible with shipped apps.
- On releases and local QA, a single worker checks metadata 15 seconds after launch and two hours after each check. It sleeps until that deadline without periodic polling. A Mac wake rechecks the deadline, never replaying missed intervals. A manual check from Settings wakes it immediately or joins its current attempt. Neither trigger downloads the app. Only the main webview can answer the current version’s offer, request a check or restart; it has no updater plugin commands. Network, signature or installation failures never mean “up to date”. A verified install ends checks until restart. A retained ready version covers late windows.
- The old download route, `https://api.hobkin.dev/downloads/`, was removed on 2026-11-26. Installed 0.1.19 apps poll `https://api.hobkin.dev/downloads/latest.json`, so they will find no update, and their users download a new DMG once. Each installed app has its endpoint compiled in, so a later move away from GitHub must keep `latest.json` answering at the GitHub endpoint, or redirect it, until the apps that poll it have updated.
- Hobkin's TLAPS setup downloads tlapm's 1.6.0-pre build, which upstream rebuilds in place. The build of 2026-11-26 is kept as a pre-release of this repository (see "TLAPS on GitHub"). `packages/hobkin/src/cli/proof/tools.mjs` keeps the upstream link until the repository is public and that release exists.

## Out of scope

- Intel releases and universal macOS binaries.
- Windows and Linux (073-windows-linux).
- Automatic publication on commit or push, updating the website and replacing the first-install DMG on the download host.

## Acceptance

- A1. `bun scripts/package/build.ts --chip aarch64 --commit <sha>` builds the app and DMG from an exported commit, with that commit's scripts and packages. Staging, signing and building accept only supported targets.
- A2. A stage carries native code only for its chip: what sits in another platform's folder is left out, every Mach-O file left is built for the chip, and every package with native modules keeps one for it.
- A3. The carried Bun is the pinned official Apple silicon executable. The stage checks its architecture, version and developer signature before re-signing it.
- A4. Every Mach-O file in `hobkin.app` is signed with `APPLE_SIGNING_IDENTITY` and the hardened runtime, and a Developer ID one has a secure timestamp. The app passes `codesign --verify --deep --strict`.
- A5. The signed Bun runs the host. The signed stage passes `check.ts`. The built app starts its host on the Bun inside it. For this check a temporary user has its own `HOME/.hobkin`, not a separate development home: only a normal signed-out desktop can confirm the mounted setup via the authenticated status request. The probe uses no personal home or credentials. It requires the first greeting at line zero. On a locked console only, the builder gives its child a fresh challenge. A matching authenticated status request may confirm the sole connected, laid-out welcome dialog through its bound owner even while WebKit reports the window hidden. This response is not a visible view, contains no controls or user data and cannot perform actions. Ordinary hidden requests still receive “unavailable”. A missing window, invalidated startup or generic unavailable response never passes. The host stops when the app quits.
- A6. With a Developer ID and notary credentials, the app and the DMG are notarized and stapled. `spctl -a -t exec` accepts the app and `spctl -a -t open --context context:primary-signature` accepts the DMG, and `xcrun stapler validate` passes on both.
- A7. The updater archive holds the signed, stapled app (the same CDHash, and a stapled ticket), and its `.sig` verifies against the release config's public key.
- A8. A missing identity, credential or tool stops the build before anything is built and names the variables, never their values. An ad hoc identity runs every step but notarization and then stops with what is missing.
- A9. The carried Bun has only the entitlements it needs on its chip.
- A10. The updater endpoint is the one setting: the feed, every archive link and the publish command take the repository from it.
- A11. `release.ts` gathers only notarized builds for enabled targets, of one version and one commit. The recorded chip must match its folder.
- A12. Gathering never uploads. Only the explicit publish command may create a latest release, and only for the named signed build. A failed or uncertain upload is never automatically retried. Success requires reading back the exact public release assets.
- A13. No release on the repository but an app's is ever marked latest: every other one is a pre-release.
- A14. The default app contains neither the Pi CLI nor `@earendil-works/pi-coding-agent` or `@earendil-works/pi-agent-core`. It starts on a fresh home without Pi. Both variants carry the original runtime `package.json` and `bun.lock`. The full bundle must load the pinned agent and find its CLI inside the copy.
- A15. Both automatic discovery and **Check for Updates** show “New version released, update?” and the version. **Not now** suppresses further automatic prompts for that version; a manual check can offer it again. Only **Update** authorizes downloading and installing that exact signed version once. A stale choice, a different version or a failed attempt cannot authorize an installation. Restart needs a separate user action.

## Proof

[WelcomeProbe.tla](../tla/packaging/WelcomeProbe.tla) models the signed-out status check, including a window or generation change before its reply. The proof assumes the mounted owner and the OS console observation are accurate; the signed launch checks those in the app.

The release-record gate is modeled in [Packaging.tla](../tla/packaging/Packaging.tla) with [Packaging.cfg](../tla/packaging/Packaging.cfg). `RecordBuild` and `ProofBuild` represent A8 and A11; `Gather` and `Reject` represent A11. `InitialSafety` and `StepSafety` establish that a gathered snapshot contains only enabled, verified records from one revision (a version/commit pair). This assumes trusted `build.json` records, complete files, serialized invocations and successful filesystem writes. It does not prove the underlying signatures, notarization or archive contents.

A2's per-Mach-O classification is modeled by [NativeClassification.tla](../tla/packaging/NativeClassification.tla) and [NativeClassification.cfg](../tla/packaging/NativeClassification.cfg). `Observe`, `InitialSafety` and `StepSafety` cover representative folders and slice lists for both chips, assuming correct format detection and lipo output. `host/test/package-native-traces.test.ts` compares the pure implementation rules with all 30 bounded observations and checks an incompatible classification. Package-owner completeness and actual staged files remain unverified by this model.

[ReleasePublication.tla](../tla/host/ReleasePublication.tla) covers A12 under serialized publication, accurate GitHub lookups and unmodified build files. It distinguishes a failed upload with unknown outcome from a confirmed read-back. [NativeInstalledUpdate.tla](../tla/host/NativeInstalledUpdate.tla) covers scheduled and manual checks, coalescing, version-bound consent, retries, retained readiness and restart eligibility. See also `src-tauri/src/updates.rs` tests and `ui/test/release-updates.test.ts`.

The remaining A1–A10 and A13 criteria need separate checks or model extensions. In particular, host startup/shutdown (002-host), home selection (014-continuity), and bundled runtime setup (025-onboarding) cross model boundaries; joint invariants are not yet proved. Developer ID, Gatekeeper, Apple silicon hardware and public-feed access need empirical evidence. A4–A7 cannot be established by an ad hoc build alone.

- A1. `host/test/package-build.test.ts` checks target selection. Test the locally signed DMG on Apple silicon.
- A2. `host/test/package-binaries.test.ts` › "drops a native binary only from a folder named for another platform or the other Mac chip", "a Mach-O file runs on a chip when lipo lists its architecture", "tells Mach-O files ... from everything else"; check: the stage's list of kept and dropped files.
- A3. `host/test/package-stage.test.ts` › "accepts only a standalone official Bun for the stage's chip"; check: the stage's Bun verification.
- A4. `host/test/package-sign.test.ts` › "a signature passes with the hardened runtime ...", "signs with the hardened runtime and a secure timestamp ..."; check: the build's list of Mach-O files and its `codesign --verify` output.
- A5. `host/test/package-build.test.ts` checks the isolated profile against the host’s home rules. Run `check.ts` and the build's signed app launch check on a throwaway home.
- A6. check: the build's `spctl` and `stapler` output, once there is a Developer ID.
- A7. `host/test/package-sign.test.ts` › "an updater archive passes only with a signature the release's public key made ..."; check: the build's archive line, and the verifier against the published 0.1.19 archives.
- A8. `host/test/package-sign.test.ts` › "says which variables are missing ...", "an ad hoc identity is a proof run ..."; check: the build with nothing set, and the ad hoc run's last words.
- A9. check: a hardened, ad hoc signed Node with each set of entitlements, running JIT code, WebAssembly and pi-tui's helper.
- A10. `host/test/package-release.test.ts` › "the updater's one endpoint names the GitHub repository whose latest release carries the feed", "the feed names the version and, for each chip built, where its archive is ..."
- A11. check: read `release.ts`.
- A12. `host/test/package-release.test.ts` and `host/test/package-publish.test.ts` exercise the CLI with disposable builds, a stand-in GitHub CLI and simulated public downloads. These do not prove a real release has been published.
- A13. check: the TLAPS command below has `--prerelease --latest=false`.
- A14. `host/test/package-pi.test.ts` and `host/test/package-stage.test.ts` check the build switch, runtime install inputs, artifact exclusions and stage record. Run `check.ts` on each signed stage with the same build switch.
- A15. `src-tauri/src/updates.rs` › `automatic_discovery_waits_for_consent_and_decline_allows_only_a_fresh_offer`; `ui/test/release-updates.test.ts` › “automatic discovery asks before downloading, decline consumes the offer, a manual retry needs fresh consent”. The signed download and restart still need the test Mac check below.

## Steps

- [x] S1 (A2, A3). Stage for a chip. d5bfb5c, 2406237. `package-stage.test.ts` 11 of 11, `package-binaries.test.ts` 3 of 3. Seen in the ad hoc runs on 2026-11-26: the Apple silicon stage kept `node/bin/node` and pi-tui's `darwin-arm64` helper and left out the other five builds of it; the Intel stage kept the `darwin-x64` one. Node 26.3.1 matched SHASUMS256.txt for both chips.
- [x] S2 (A4, A9). Sign the staged Mach-O files. 70dc714. Seen on a copy of Node 26.3.1 signed ad hoc with the hardened runtime. On Apple silicon, `allow-jit` alone runs JIT code and WebAssembly. Without `disable-library-validation`, pi-tui's helper is refused ("mapping process and mapped file (non-platform) have different Team IDs"). On Intel under Rosetta, `allow-jit` alone stops V8 at start ("Check failed: 12 == (*__error())"), and `allow-unsigned-executable-memory` lets it run. Not checked on an Intel Mac.
- [x] S3 (A1, A4, A5, A7, A8). One build command per chip, proved ad hoc. 70dc714. `package-sign.test.ts` 8 of 8. On 2026-11-26 both chips were built ad hoc from a commit holding these scripts. In each app, all three Mach-O files show `flags=0x10002(adhoc,runtime)`. `codesign --verify --deep --strict` says valid on disk, and `check.ts` passes on the signed stage, with the helper loaded. The archive's app has the app's CDHash, and its `.sig` verifies against the config's key. Opened on a throwaway home, each app ran its host on the Node inside it (Intel under Rosetta), and the host stopped when the app quit. Each run then stopped with the missing-credentials error. With nothing set, the build stops before it starts and names the variables. The signature verifier also accepts the published 0.1.19 archives and refuses a changed byte. Not checked: a Developer ID signature's `Authority=` and `Timestamp=` lines, since there is no certificate yet.
- [ ] S4 (A6). Notarize and staple, once the user has a Developer ID and notary credentials. The DMG work is paused by the user's call of 2026-11-26. As expected for an ad hoc build, `spctl` rejects the app and the DMG ("no usable signature"), and `stapler validate` finds no ticket on either. Nothing was sent to Apple.
- [x] S5 (A10, A11). One download setting, and releases only from notarized builds. 318e7bd, 70dc714.
- [x] S6 (A10, A12). Releases on GitHub. 48fb547. `package-release.test.ts` 5 of 5. Seen in a scratch copy: `release.ts` on stand-in files for both chips wrote a feed whose links name release v0.2.2, and printed the `gh release create v0.2.2 ... --latest` command. Nothing was published. Not checked: an app reading the feed, which waits for a public repository and a first release.
- [ ] S7 (A13). The TLAPS pre-release, once the user runs the command below. Then `tools.mjs` links to it, after the repository is public.
- [x] S8 (A15). Ask before downloading or installing a release on Mac. Checked with fake releases and the model, not a live update.

## Sunrise installer

Both QA and release builds need a logged-in Mac with Finder automation available. Tauri must lay out the DMG even in noninteractive mode. The 660 × 348 point window uses the 1× and 2× representations in `scripts/package/sunrise.tiff`. Only the artwork, instruction and dotted arrow are printed. Finder places the real app at (160, 172) and the Applications link at (500, 172).

Before distributing, check the mounted image on another Mac. Finder can save the builder's local path in the background bookmark, so use a nonpersonal build account and inspect the resulting metadata.

## Bundled prerequisites

Both installer builds check the committed Pi family against npm's stable `latest` tag once, before frozen installation. A stale pin or failed registry lookup stops packaging. Run `bun scripts/package/pi.ts` to check without building.

### Optional Pi coding agent

Leave `HOBKIN_BUNDLE_PI` unset or set it to `0` for the default app. Set it to `1` for a full build. Other values stop packaging. The stage records `bundledPi`; the builder and isolated check reject a missing or mismatched choice. The build switch never selects a runtime installation.

Only the temporary install manifest drops the agent. Bun reduces the lockfile offline, and every remaining package entry, including its integrity, must match the committed lock before frozen installation. The app keeps `pi-durable`, `chord`, `pi-ai` and `pi-tui` for storage, model support and the native clipboard helper. It omits the standalone `pi-ai` CLI. A private Pi install requested later uses copies of Hobkin's original manifest and lockfile outside the app.

`check.ts` starts the default host with `--live` on a throwaway home and Pi folder with only system tools on PATH. It checks that no agent or CLI is available. The full build runs the scripted host and probes the SDK, model resolver, MCP and CLI. Both checks load Hobkin's application, model support and the native clipboard helper from a read-only copy.

### Separate Hex installation

Hex is optional. Only a press of Install Hex or Retry during setup or in Settings starts a download in the installed Apple silicon app. Launch, upgrades, opening the panels, checking the Mac and using the microphone never install it. A source checkout, simulated Mac, test home or package check never installs it. The builder needs neither Hex nor speech files. Neither travels in the app or DMG.

Reuse verified parts in the system or user Applications folder and the user's Hex model folder. Download only missing parts into `~/Library/Application Support/Hobkin/Hex/3.7.0`. Pin the upstream archive, executable and model revisions by size and SHA-256; verify the app's signed developer identity before publishing it. Do not launch the GUI, install a driver, switch models or write to a separate Hex profile. Model notices are in `scripts/package/hex-licenses.txt`. Each clip keeps its own temporary support directory and receipts.

One background attempt serves both panels. Progress counts received bytes against the pinned sizes of missing files only. Publish each whole percentage at most once per attempt and show verification, not success, at the last byte. A failed or interrupted download leaves completed parts ready for a manual retry, never an automatic restart. Chat remains usable. See [HexInstall](../tla/setup/HexInstall.tla) and `host/test/bundled-hex.test.ts`.

## Local QA

`bun run qa` builds committed HEAD for a prepared Apple silicon test Mac. It needs no developer credentials or private signing key. QA keeps the release endpoint, public key and signed-version requirement. It runs the same automatic and manual updater as a release but produces no updater archive. After approval, a newer signed release replaces the installed QA build in place. QA checks the stage, UI assets, local signatures, architecture and DMG contents without opening Hobkin on the host. Only the DMG goes onto the guest's read-only media. The viewer uses a fixed test bundle and never restores or boots the clean snapshot. It uses a USB pointer for mouse wheels rather than presenting a multi-touch trackpad. View → Enter Full Screen lets the user hide host window chrome. Hobkin uses the same window settings in QA and release builds. The viewer's full-screen command affects only the viewer.

[QAHandoff.tla](../tla/packaging/QAHandoff.tla) models two local runs competing for the viewer's exclusive guest lock after verification and media creation. It assumes a working filesystem lock and trusted local workspace. It does not establish what the guest displays, that login succeeds, or that a production download passes Gatekeeper.

## How to release

With the Developer ID Application certificate in the login keychain and an App Store Connect API key:

```
. "$HOME/.cargo/env"
export APPLE_SIGNING_IDENTITY="Developer ID Application: <name> (<team id>)"
export APPLE_API_KEY=<key id> APPLE_API_ISSUER=<issuer id> APPLE_API_KEY_PATH=<path to AuthKey_<key id>.p8>
export TAURI_SIGNING_PRIVATE_KEY=<path to the updater key>
bun scripts/package/build.ts --chip aarch64 --commit <sha>
bun scripts/package/release.ts "What changed."
```

The commands above stop at local files. Keep `dist/built/` unchanged. To publish an approved version, make sure its commit is already on GitHub, then run the printed command from the repository root:

```
bun scripts/package/release.ts --publish --version <x.y.z> --commit <full-sha> --notes "What changed."
```

A conflicting tag, draft or release, a newer stable release, or a failed lookup stops publication. If the upload result is uncertain, inspect GitHub for an existing release or draft before acting. If the release exists but verification fails, **do not publish again**. Recheck without writing or uploading:

```
bun scripts/package/release.ts --check --version <x.y.z> --commit <full-sha>
```

The check uses the same unauthenticated endpoint as installed copies. A missing or stale feed, invalid metadata or signature, wrong URL, or different archive or DMG is a failure. On the test Mac, start from a release or QA build that includes the consent prompt. Confirm that automatic discovery offers a newer version without downloading the archive. Choose **Not now**, confirm the installed app is unchanged, then use **Check for Updates** to ask again. Choose **Update** and confirm only the named version installs and the app waits for an explicit restart. Older apps built before this change may still install from their compiled feed without asking.

The Apple ID route takes `APPLE_ID`, `APPLE_PASSWORD` (an app-specific password) and `APPLE_TEAM_ID` in place of the three `APPLE_API_*` variables.

## TLAPS on GitHub

The file is `tlapm-1.6.0-pre-arm64-darwin.tar.gz`, 40986905 bytes, sha256 `c82b5edf853359bf20fb0d7c177ac89b040939f9f829d4eaaf923f79c81a3826`, the build upstream published on 2026-11-26. Upstream rebuilds that pre-release in place, so publish only a download that matches:

```
curl -fLO https://github.com/tlaplus/tlapm/releases/download/1.6.0-pre/tlapm-1.6.0-pre-arm64-darwin.tar.gz
shasum -a 256 tlapm-1.6.0-pre-arm64-darwin.tar.gz   # c82b5edf853359bf20fb0d7c177ac89b040939f9f829d4eaaf923f79c81a3826
stat -f %z tlapm-1.6.0-pre-arm64-darwin.tar.gz        # 40986905
gh release create tlaps-1.6.0-pre-2026-11-26 --repo dantetekanem/hobkin-app --prerelease --latest=false --title 'TLAPS 1.6.0-pre, build of 2026-11-26' --notes 'tlapm 1.6.0-pre for Apple silicon, as https://github.com/tlaplus/tlapm/releases/tag/1.6.0-pre published it on 2026-11-26. Hobkin checks its sha256 before it installs it.' tlapm-1.6.0-pre-arm64-darwin.tar.gz
```

Its link is then `https://github.com/dantetekanem/hobkin-app/releases/download/tlaps-1.6.0-pre-2026-11-26/tlapm-1.6.0-pre-arm64-darwin.tar.gz`.

## Open questions

- Tauri passes no `--timestamp` when it signs the app's executable and the DMG. codesign timestamps a Developer ID signature by default, and `build.ts` checks for `Timestamp=` on every Mach-O file and signs the DMG itself with `--timestamp`. The first real build shows whether the app's executable has one.
- `allow-unsigned-executable-memory` on Intel was proved under Rosetta, not on an Intel Mac.
