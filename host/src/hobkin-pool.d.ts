declare module 'hobkin/src/cli/pool/machines.mjs' {
  type MachineLink = { kind: 'ssh'; destination: string; remoteCommand?: string } | { kind: 'local'; home: string }
  export interface PoolLink {
    call(machine: { name: string; link: MachineLink }, request: { op: 'hello' | 'pair' | 'unpair'; code?: string }): Promise<
      { ok: true; reply: object } | { ok: false; message: string }
    >
  }
  export function listMachines(root: string): Array<{
    name: string; workerId?: string; pairedAt?: string; pairingId?: string; facts?: { capabilities?: unknown }; link: MachineLink; projects?: string[]; revokedAt?: string | null; reachable: boolean | null
    occupied: number; slots: number; free: number; line?: number; waiting?: number
  }>
  export function pairMachine(root: string, machine: { name: string; link: MachineLink; code: string }, options?: { link?: PoolLink }): Promise<unknown>
  export function allowProject(root: string, name: string, key: string): unknown
  export function denyProject(root: string, name: string, key: string): unknown
  export function setLine(root: string, name: string, line: number): unknown
  export function removeMachine(root: string, name: string, options?: { link?: PoolLink }): Promise<{ unpaired: boolean }>
}

declare module 'hobkin/src/cli/pool/jobs.mjs' {
  export function storedJobs(root: string): Array<{ id: string }>
  export function readJob(root: string, id: string): {
    id: string; title: string; state: string; machine?: string | null; pin?: string | null
    contact?: { lost: boolean }; cancel?: { state: string }; line?: { ahead: number }
  } | null
}

declare module 'hobkin/src/cli/pool/source.mjs' {
  export function projectOf(cwd: string): { key: string; top: string; git: boolean }
  export function resolveRevision(top: string, rev: string): string
}
