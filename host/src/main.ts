import 'hobkin/src/cli/bun-runtime.mjs'
import { existsSync, statSync } from 'node:fs'
import { piCliPath } from 'hobkin/src/cli/pi-installation.mjs'
import { localErrorGroup } from './local-error-group.ts'
import { CLIENT_PRODUCER_VERSION } from './producer-version.ts'
import { homedir } from 'node:os'
import { DEV_PORT } from './access.ts'
import { originsFor, parseArguments, USAGE, type HostArguments } from './arguments.ts'
import { actual, resolveHome, type ResolvedHome } from './home.ts'
import { startHost } from './host.ts'
import { chooseFolder } from './folder-pick.ts'
import { openFileInSystem, openHtmlInBrowser, openInSystem } from './open.ts'
import { watchParent } from './parent-watch.ts'
import { installPackage, piAgentFolder } from './pi/install.ts'
import { DesktopPi, findDesktopPi } from './pi/desktop.ts'
import { privatePiInstaller, privatePiProject } from './pi/private.ts'
import { refreshPath } from './pi/login-path.ts'
import { setupProofTools } from './setup-proof.ts'
import { openInBrowser } from './signin.ts'
import { findGh, spawnGh } from './review/gh.ts'
import { findClaude } from './claude-code/install.ts'
import { addOwnGh, installGh } from './setup/gh.ts'
import { defaultHobkinMain, defaultPiCli, ensureCliShims } from './setup/cli-shims.ts'
import { CLAUDE_INSTALLER_SHA256, installClaude, installCommandLineTools, installQmd } from './setup/programs.ts'
import { ProgramSignIns } from './setup/sign-in.ts'
import { ApplePush, readAppleKey } from './remote/apple-push.ts'
import { readMacUse } from './remote/mac-use.ts'
import { hasAwakeWork, manageStayAwake } from 'hobkin/src/cli/stay-awake.mjs'

declare module 'hobkin/src/cli/stay-awake.mjs' {
  export function hasAwakeWork(root: string, options?: { env?: NodeJS.ProcessEnv }): boolean
  export function manageStayAwake(options: {
    shouldKeepAwake: () => boolean
    platform?: NodeJS.Platform
    pid?: number
    pollMs?: number
  }): { sync: () => boolean; stop: () => void; isHolding: () => boolean }
}

const isFolder = (path: string) => {
  try {
    return statSync(path).isDirectory()
  } catch {
    return false
  }
}

/**
 * Why this host may not also talk to the page `--origin` names, or null when it may. A scripted host may. A live host
 * signs in for real and runs a real model, so it may only on a throwaway home and a throwaway Pi folder: then a page
 * beyond the app's own can never reach the user's Hobkin, or the accounts in Pi's real folder.
 */
export function whyNotOrigin({ home: named, live, origin }: Pick<HostArguments, 'home' | 'live' | 'origin'>, home: Pick<ResolvedHome, 'root' | 'real'>, env: NodeJS.ProcessEnv, userHome: string): string | null {
  if (!origin || !live) return null
  const words = `A live host talks to ${origin} only on a throwaway home with a throwaway Pi folder`
  if (named === null) return `${words}. Name a new folder with --home.`
  if (home.real) return `${words}, and ${home.root} is the real Hobkin home.`
  // Pi's own rule finds both folders, so the one compared is the one Pi will use.
  if (!env.PI_CODING_AGENT_DIR) return `${words}. Set PI_CODING_AGENT_DIR to a new folder, so a sign-in never reaches Pi's real one.`
  const piFolder = piAgentFolder(env, userHome)
  if (!isFolder(piFolder)) return `${words}, and PI_CODING_AGENT_DIR names ${piFolder}, which is not a folder. Create it first.`
  const realPiFolder = piAgentFolder({}, userHome)
  if (actual(piFolder) === actual(realPiFolder)) return `${words}, and PI_CODING_AGENT_DIR names Pi's real folder, ${realPiFolder}.`
  return null
}

/**
 * Whether this host should hold the Mac awake right now. A scripted host or a throwaway home never does; on the real
 * live home, it holds the Mac awake only when explicitly requested (`HOBKIN_STAY_AWAKE=1`) or when enabled routines,
 * live schedules, or Work mode actually need it — letting a fresh idle Mac sleep normally.
 */
export function keepsMacAwake(
  options: Pick<HostArguments, 'live'>,
  home: Pick<ResolvedHome, 'real'> & { root?: string },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (!options.live || !home.real) return false
  if (env.HOBKIN_STAY_AWAKE === '0') return false
  if (env.HOBKIN_STAY_AWAKE === '1') return true
  if (!home.root) return false
  return hasAwakeWork(home.root, { env })
}

/** The host's entry. The shell starts it, reads `client/host.json` in the home for the port and the token, and stops it with a signal. */
async function main(args: readonly string[]): Promise<void> {
  const options = parseArguments(args)
  if (options.help) {
    console.log(USAGE)
    return
  }

  const home = resolveHome({ home: options.home })
  // Before anything opens: a host that may not talk to the page never starts.
  const refusal = whyNotOrigin(options, home, process.env, homedir())
  if (refusal) throw Error(`${refusal}\n${USAGE}`)
  if (home.notice) console.log(home.notice)
  if (home.real && !options.live) {
    console.log('The model is scripted: a message sent here gets a scripted reply, and both stay in the real conversation.')
  }

  // Pin runtime lookup to this host's home, including the child processes it starts. Never borrow
  // a different home's Pi when setup runs on a throwaway Mac or the optional download is absent.
  const project = privatePiProject(home.root)
  if (defaultPiCli(defaultHobkinMain()) && !existsSync(project)) delete process.env.HOBKIN_PI_HOME
  else process.env.HOBKIN_PI_HOME = project
  if (options.live) {
    try {
      ensureCliShims(home.root, { piCli: null })
    } catch {
      // Non-fatal: continue starting host even if home is read-only.
    }
    addOwnGh(home.root)
  }

  // A scripted sign-in has no page to approve on, so nothing is ever opened in the browser for it.
  // Only a live host, started on purpose, opens pages in the browser: a real provider's sign-in page.
  // A simulated new Mac answers the setup in place of this one: nothing installs, nothing is signed in, no page opens.
  const simulated = options.simulateNewMac ? (await import('./simulate-new-mac.ts')).simulatedNewMac({ root: home.root, real: home.real }) : {}
  const scripted = options.live
    ? { openUrl: openInBrowser }
    : { openUrl: () => {}, ...(options.signedOut ? { access: async () => (await import('./scripted-access.ts')).scriptedModelAccess({ connected: [] }) } : {}), ...simulated }
  const host = await startHost({
    root: home.root,
    real: home.real,
    live: options.live,
    dev: options.dev,
    port: options.port ?? (options.dev ? DEV_PORT : 0),
    // Only --origin changes the pages a host talks to. Without it the host keeps its usual ones.
    origins: originsFor(options),
    log: (line) => console.log(line),
    // A link or a file the user clicked opens in the Mac's default app, in the scripted host too.
    openSystem: openInSystem,
    openFile: openFileInSystem,
    openHtml: openHtmlInBrowser,
    pickFolder: () => chooseFolder(),
    ...scripted,
    // Installing Pi or a Pi package changes the Mac outside the app: only a live host may, on the user's word in the window.
    ...(options.live
      ? {
          desktopPi: new DesktopPi({
            root: home.root,
            // A development checkout deliberately tests its pin, never the developer's login command.
            find: () => options.dev ? null : findDesktopPi(home.root),
            local: () => !piCliPath() ? null : process.env.HOBKIN_PI_HOME ? 'private' : 'bundled',
            activate: () => ensureCliShims(home.root, { piCli: piCliPath() }),
          }),
          installPi: privatePiInstaller(home.root),
          installPiPackage: (name: string) => installPackage(name, { agentDir: piAgentFolder }),
          refreshPath: home.real ? () => refreshPath() : undefined,
          // The first-run setup sets up the TLA+ tools by default, through Hobkin's own proof setup (050-tla-proofs).
          installProofTools: (root: string) => setupProofTools(root),
          // The setup's review installs these and runs their sign-ins on the user's press, so no one needs Terminal.
          installPrograms: {
            git: () => installCommandLineTools(),
            gh: async () => {
              await installGh({ root: home.root })
              return { finished: true }
            },
            ...(CLAUDE_INSTALLER_SHA256 ? { claude: () => installClaude() } : {}),
            qmd: () => installQmd(),
          },
          programSignIns: new ProgramSignIns({ find: (name) => (name === 'gh' ? findGh() : findClaude()) }),
          // Only a live host reads the developer's key and talks to Apple (104-phone-notifications).
          phoneNotices: {
            apple: async () => {
              const key = await readAppleKey()
              return key && new ApplePush({ key })
            },
            use: readMacUse,
          },
        }
      : {}),
    // A live host runs gh: Change Review reads pull requests through it, and only a live host posts a verdict the user
    // confirmed. The integrations get it too (`context.gh`). A scripted host runs it only when started with --github.
    ...(options.live || options.github ? { reviewGh: spawnGh() } : {}),
  })
  if (options.github && !options.live) console.log('The GitHub page reads the real GitHub through gh, read only.')
  if (options.simulateNewMac) console.log('The setup sees a new Mac with nothing installed. Its installs and sign-ins only pretend.')
  if (options.origin) console.log(`It also talks to the page at ${options.origin}.`)
  // The token is never printed. It is in the home, readable by the user only.
  console.log(`Hobkin host listening on 127.0.0.1:${host.port} for ${home.root} with the ${options.live ? 'live' : 'scripted'} model`)
  // Hold caffeinate -i -s only while this real live home has enabled routines, live schedules, or Work mode active
  // (or HOBKIN_STAY_AWAKE=1), releasing it automatically when idle so a fresh MacBook still sleeps normally.
  const awake = options.live && home.real
    ? manageStayAwake({ shouldKeepAwake: () => keepsMacAwake(options, home) })
    : null

  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    awake?.stop()
    void host.close().finally(() => process.exit(0))
  }
  // These stay registered for good. Hobkin's lock ends the process on a signal as soon as nobody else listens
  // for it, and a listener that removed itself would let that happen before Hobkin had closed.
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  // The app that started this host passes its own process id: a host it left behind would hold the home and the port.
  if (options.parent) watchParent(options.parent, stop)
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`Hobkin host: ${error instanceof Error ? error.message : String(error)}`)
    console.error('Hobkin host error group:', JSON.stringify(localErrorGroup(error, CLIENT_PRODUCER_VERSION)))
    process.exitCode = 1
  })
}
