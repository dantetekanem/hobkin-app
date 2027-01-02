import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { Unavailable, type HostHandlers } from './commands.ts'

/**
 * The system's own folder chooser, for New project's Open button. The app's shell has none, so the host shows it with
 * `osascript`, or with `zenity` or `kdialog` on Linux, run with execFile and never through a shell. It stays open as
 * long as the user takes: no command in the host or the window has a time limit, so none is added here.
 */

/** What the chooser runs: execFile's shape, which a test replaces with a fake. */
export type PickRun = (file: string, args: string[], done: (error: (Error & { code?: unknown }) | null, stdout: string, stderr: string) => void) => unknown

const SCRIPT = 'POSIX path of (choose folder with prompt "Choose the project\'s folder")'

/** GNOME brings the first and KDE the second. Both exit 1 when closed. */
const LINUX: [string, string[]][] = [
  ['zenity', ['--file-selection', '--directory', "--title=Choose the project's folder"]],
  ['kdialog', ['--title', "Choose the project's folder", '--getexistingdirectory', homedir()]],
]

async function chooseOnLinux(run: PickRun): Promise<string | null> {
  for (const [file, args] of LINUX) {
    const answer = await new Promise<{ code: unknown; picked: string }>((resolve) => run(file, args, (error, stdout) => resolve({ code: error && error.code, picked: stdout.trim() })))
    if (answer.code === 'ENOENT') continue
    if (answer.code === 1) return null
    if (!answer.code && answer.picked) return answer.picked
    break
  }
  throw new Unavailable("Hobkin could not show the folder chooser. Type the folder's path instead.")
}

/** The folder picked, or null when the user closed the chooser (osascript exits 1 with -128). */
export function chooseFolder(run: PickRun = execFile as PickRun, platform: NodeJS.Platform = process.platform): Promise<string | null> {
  if (platform === 'linux') return chooseOnLinux(run)
  if (platform !== 'darwin') return Promise.reject(new Unavailable("The folder chooser is only on a Mac. Type the folder's path instead."))
  return new Promise((resolve, reject) => {
    run('osascript', ['-e', SCRIPT], (error, stdout, stderr) => {
      if (error) {
        if (error.code === 1 && /-128/.test(stderr)) return resolve(null)
        return reject(new Unavailable("Hobkin could not show the folder chooser. Type the folder's path instead."))
      }
      const picked = stdout.trim().replace(/(?<=.)\/+$/, '')
      if (!picked) return reject(new Unavailable('The chooser answered with no folder. Type the folder\'s path instead.'))
      resolve(picked)
    })
  })
}

export interface FolderPickSeat {
  /** Shows the chooser. The host passes the real one only from its entry; a test or a scripted host shows none. */
  pick: () => Promise<string | null>
}

/** `work.folder.pick`. A press while a chooser is open gets that chooser's answer, so two never show at once. */
export function folderPickHandlers({ pick }: FolderPickSeat): Pick<HostHandlers, 'work.folder.pick'> {
  let open: Promise<{ folder: string | null }> | null = null
  return {
    'work.folder.pick': () => {
      open ??= pick()
        .then((folder) => ({ folder }))
        .finally(() => {
          open = null
        })
      return open
    },
  }
}
