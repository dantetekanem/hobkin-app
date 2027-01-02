import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { DEFAULT_REVIEW_TIERS, TIER_IDS, type HostTiers, type ModelChoice, type ReviewTiers, type TierId, type TiersConfig } from '#shared/tiers/tiers.ts'
import { LEAD_FOLLOWS, fromHost, migrateSavedTiers, type TiersView } from './host-tiers.ts'
import { sampleModels, sampleOffers, sampleTiers } from './sample.ts'
import type { TierModelEdits, TierModels } from './tier-models.ts'

export type TierTarget = TierId | 'lead'

interface TiersState extends TiersView {
  models: ModelChoice[]
  open: boolean
  /** The card the lightbox opens on, when it was opened from one tier's label. */
  focus: TierTarget | 'specialists' | null

  openTiers: (focus?: TierTarget | 'specialists') => void
  closeTiers: () => void
  /** Keeps tiers in the window only, as without a host, and closes the lightbox. */
  applyTiers: (config: TiersConfig, review?: ReviewTiers, edits?: TierModelEdits | null, specialists?: HostTiers['specialists']) => void
  /** Shows Hobkin's tiers as its host answered them, from `tiers.read` or `tiers.apply`. */
  receiveHostTiers: (host: HostTiers, source?: string) => void
  /** Never persisted. Until the current connection has a saved lead, the stored config may be illustrative. */
  source: { identity: string; hasLead: boolean } | null
  /** Shows what Hobkin holds once part of an Apply went through, such as the lead it took before its tiers were refused. */
  receiveTiers: (view: TiersView) => void
}

const withEdits = (offers: TierModels | undefined, edits: TierModelEdits): TierModels =>
  Object.fromEntries(TIER_IDS.map((tier) => [tier, edits[tier]?.map((model) => ({ ...model, name: model.model })) ?? offers?.[tier] ?? []])) as TierModels

/**
 * The tiers and whether their lightbox is open. With a host they are Hobkin's own, read when the connection opens
 * (see TiersLightbox). Without one they are sample values, and applied ones are kept in the app's storage
 * (017-model-tiers, S3), so the ones the first-run setup proposes hold.
 */
export const useTiers = create<TiersState>()(
  persist(
    (set) => ({
      config: sampleTiers,
      review: DEFAULT_REVIEW_TIERS,
      follows: LEAD_FOLLOWS,
      checks: null,
      offers: sampleOffers,
      models: sampleModels,
      open: false,
      focus: null,
      source: null,

      openTiers: (focus) => set({ open: true, focus: focus ?? null }),
      closeTiers: () => set({ open: false }),
      applyTiers: (config, review, edits, specialists) => set((state) => ({
        config, ...(review ? { review } : {}), ...(edits ? { offers: withEdits(state.offers, edits) } : {}),
        ...(specialists ? { specialists } : {}), open: false,
      })),
      receiveHostTiers: (host, source) => set((state) => ({
        ...fromHost(host, state),
        source: source ? { identity: source, hasLead: host.lead.model !== null } : state.source,
      })),
      receiveTiers: (view) => set(view),
    }),
    {
      name: 'hobkin-client-tiers',
      // Version 2 adds the review roles. Whom each tier follows comes from the host each time, so it is not kept.
      version: 2,
      partialize: ({ config, review, offers, specialists, source }) => ({ config, review, offers, ...(!source && specialists ? { specialists } : {}) }),
      migrate: (saved) => migrateSavedTiers(saved, sampleTiers),
    },
  ),
)
