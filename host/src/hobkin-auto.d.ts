declare module 'hobkin/src/cli/auto-route.mjs' {
  export function classifyFirstPrompt(request: { root: string; text: string; projects: { id: string; label: string }[]; signal?: AbortSignal }): Promise<import('#shared/protocol/auto.ts').FirstIntent>
}

declare module 'hobkin/src/cli/pool/chat.mjs' {
  export function availableWorkspace(root: string, request: { machine: import('#shared/protocol/pool.ts').PoolTarget; project: string; revision: string; testing: boolean }): Promise<{ name: string; source: 'existing'; testing: boolean } | null>
}

declare module 'hobkin/src/cli/pool/profile-wire.mjs' {
  export function fingerprint(value: unknown): string
}
