import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

export interface Request {
  database: string
  tables: { name: string; columns: string[]; order: string }[]
  /** The most the answer may hold, in bytes and in rows of all tables together. */
  bytes: number
  rows: number
}

const program = readFileSync(new URL('./read.py', import.meta.url), 'utf8')
/** The whole remote command. -I keeps Python away from the login folder and its environment. */
const command = `python3 -I -B -c '${program}'`

/** The alias picks the machine, the account and the key. The command line is read first, so it cannot loosen these. */
const options = [
  // The second of these is a way around the pinned key. An older ssh may not know it, and then has no such way.
  'IgnoreUnknown=NoHostAuthenticationForProxyCommand,UseKeychain', 'NoHostAuthenticationForProxyCommand=no', 'NoHostAuthenticationForLocalhost=no',
  // Only a host key the owner already trusts. No question asked, nothing learned, nothing run or kept on this machine.
  'BatchMode=yes', 'StrictHostKeyChecking=yes', 'VerifyHostKeyDNS=no', 'UpdateHostKeys=no', 'AddKeysToAgent=no', 'PermitLocalCommand=no',
  // Nothing forwarded, and no connection shared with another ssh.
  'ClearAllForwardings=yes', 'ForwardAgent=no', 'ForwardX11=no', 'GSSAPIDelegateCredentials=no', 'Tunnel=no', 'ControlMaster=no', 'ControlPath=none',
  // One command without a terminal, in the foreground, given up on when the line goes quiet.
  'RemoteCommand=none', 'RequestTTY=no', 'SessionType=default', 'StdinNull=no', 'ForkAfterAuthentication=no',
  'ConnectTimeout=10', 'ConnectionAttempts=1', 'ServerAliveInterval=5', 'ServerAliveCountMax=3',
]
export const sshArguments = (alias: string) => [...options.flatMap(option => ['-o', option]), '--', alias, command]

// What ssh needs to find the owner's keys. An alias that sends its environment along has nothing else to send.
function environment() {
  const { HOME, USER, LOGNAME, PATH, SSH_AUTH_SOCK } = process.env
  return Object.fromEntries(Object.entries({ HOME, USER, LOGNAME, PATH, SSH_AUTH_SOCK }).filter(([, value]) => value !== undefined))
}

const failed = (code: number | null) => code === 255 ? 'Could not reach the evidence host with a key this machine already trusts, or the connection was lost.'
  : code === 127 ? 'The evidence host has no python3.'
  : 'The evidence host did not finish the read.'

/** One connection, one question, one answer. What ssh or the far side has to say about a failure is never repeated. */
export function ask(ssh: string, alias: string, request: Request, limit: { ms: number; words: string }, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    // Nobody is contacted for a room that has stopped, or with a grant that ran out while the files were read.
    signal.throwIfAborted()
    if (limit.ms <= 0) throw Error(limit.words)
    const child = spawn(ssh, sshArguments(alias), { env: environment(), stdio: ['pipe', 'pipe', 'ignore'] })
    const chunks: Buffer[] = []
    let size = 0
    const end = (problem?: unknown) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      if (problem === undefined) return resolve(Buffer.concat(chunks).toString('utf8'))
      child.kill('SIGKILL')
      child.stdout.destroy()
      reject(problem)
    }
    const stop = () => end(signal.reason)
    const timer = setTimeout(() => end(Error(limit.words)), limit.ms)
    signal.addEventListener('abort', stop, { once: true })
    child.on('error', () => end(Error('Could not start ssh on this machine.')))
    // The far side may leave before it has read the question. Its exit code tells the rest.
    child.stdin.on('error', () => {})
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > request.bytes + 1024) end(Error('The evidence is larger than one read allows.'))
      else chunks.push(chunk)
    })
    child.on('close', code => end(code === 0 ? undefined : Error(failed(code))))
    child.stdin.end(JSON.stringify(request))
  })
}
