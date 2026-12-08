import { execFile } from 'node:child_process'

// The script is fixed; the prompt is a literal argv value, never executable source.
const SCRIPT = `on run argv
  set chosen to display dialog (item 1 of argv) with title "Hobkin — Confirm change" buttons {"Cancel", "Approve"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 60
  if gave up of chosen then return "Cancelled"
  return button returned of chosen
end run`

/** The host must additionally verify this is a live native desktop. No client-supplied answer. */
export function confirmNativeChange(prompt: string, signal: AbortSignal): Promise<boolean> {
  if (process.platform !== 'darwin' || signal.aborted) return Promise.resolve(false)
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', SCRIPT, '--', prompt], { signal, timeout: 62_000, maxBuffer: 1024 }, (error, stdout, stderr) => {
      if (signal.aborted || (error?.code === 1 && /-128/.test(stderr))) return resolve(false)
      if (error) return reject(Error('The native confirmation could not be shown.'))
      resolve(stdout.trim() === 'Approve')
    })
  })
}
