/** How the window holds Hobkin's tiers. The rules are shared, since the host offers the same tiers to the paired iPhone. */
export * from '#shared/tiers/host-tiers.ts'

/** Saved routing belongs to a connection, not whichever window last opened. */
export const tierSource = (host: { home: string | null; epoch: number }) => `${host.home}\n${host.epoch}`
