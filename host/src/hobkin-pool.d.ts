declare module 'hobkin/src/cli/pool/machines.mjs' {
  export function listMachines(root: string): Array<{
    name: string; projects?: string[]; revokedAt?: string | null; reachable: boolean | null
    occupied: number; slots: number; free: number
  }>
}

declare module 'hobkin/src/cli/pool/jobs.mjs' {
  export function storedJobs(root: string): Array<{ id: string }>
  export function readJob(root: string, id: string): {
    id: string; title: string; state: string; machine?: string | null; pin?: string | null
    contact?: { lost: boolean }; cancel?: { state: string }
  } | null
}

declare module 'hobkin/src/cli/pool/source.mjs' {
  export function projectOf(cwd: string): { key: string }
}
