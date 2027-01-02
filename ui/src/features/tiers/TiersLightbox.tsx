import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, Check, ChevronRight, Search } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { focusHome } from '@/app/focus-home.ts'
import {
  EFFORTS,
  REVIEW_ROLES,
  REVIEW_ROLE_INFO,
  TIER_IDS,
  TIER_INFO,
  filterModels,
  type Effort,
  type ModelChoice,
  type ReviewRole,
  type ReviewTiers,
  type TierId,
  type TierModel,
  type TiersConfig,
} from '#shared/tiers/tiers.ts'
import {
  ANTIGRAVITY,
  antigravityChoices,
  antigravityGroup,
  antigravityTiersChange,
  antigravityTiersOf,
  changeAntigravityTiers,
  shownAntigravity,
  type AntigravityTiers,
  type AntigravityTiersChange,
} from '#shared/tiers/antigravity.ts'
import {
  CLAUDE_CODE,
  changeClaudeTiers,
  chooseLevel,
  chooseModel as chooseInDraft,
  claudeChoices,
  claudeGroup,
  claudeTiersChange,
  claudeTiersOf,
  followAgain,
  shownClaude,
  type ClaudeTiers,
  type ClaudeTiersChange,
} from '#shared/tiers/claude-code.ts'
import { SPECIALIST_LIMIT, defaultSpecialists, specialistId, type SpecialistRole, type SpecialistSettings } from '#shared/tiers/specialists.ts'
import { Rise } from '@/app/Reveal.tsx'
import { useRunningAgents } from '@/app/running-agents.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { applyAntigravityTiers, useAntigravity, useReadAntigravity } from '@/features/settings/antigravity-store.ts'
import { applyClaudeTiers, useReadClaudeCode } from '@/features/settings/claude-code-store.ts'
import { sameReadingHost } from '@/features/settings/readings-owner.ts'
import { Segmented } from '@/features/work/parts.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { spring, stagger } from '@/lib/motion.ts'
import { applyTiers as applyHostTiers } from '@/lib/host/client.ts'
import { selectMainModel, useHasHost, useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { followsWords, modelName, ownSetting, shownTier, tiersChange, type Follows, type ShownTier } from './host-tiers.ts'
import { scrollToShow } from './list-scroll.ts'
import { pillClass } from './pill.ts'
import { freeId, specialistsChange, specialtyProblem, withRole } from './specialist-picker.ts'
import { SpecialistPicker } from './SpecialistPicker.tsx'
import { MAIN_CHAT, SpecialistsOverview, TEAM_LEAD } from './SpecialistsOverview.tsx'
import { TierOffers } from './TierOffers.tsx'
import { addable, antigravityModelChoices, modelsChange, offered, tierModel, tradePlaces, type TierModelEdits } from './tier-models.ts'
import { useModelChoices } from './models.ts'
import { useTiers, type TierTarget } from './store.ts'
import { tierSource, useHostTiers } from './use-host-tiers.ts'
import { bindModelPicker, type PickerState, type PickerOwner } from './picker-window.ts'

/** The card whose own model the list is open for, or the tier it adds another model to. */
type PickerTarget = TierTarget | `${TierId}/add`

const TARGETS: TierTarget[] = ['lead', ...TIER_IDS]

/** What is open over the specialists: the name of a new one, or the models of the main chat or of one of them, as they were when it opened. */
type Layer = { at: 'name' } | { at: 'chat'; models: TierModel[] } | { at: 'role'; role: SpecialistRole }

const MODES = [{ value: 'tiers', label: 'Tiers' }, { value: 'specialists', label: 'Specialists' }] as const
/** The specialists every Hobkin has. Only one the user added can be taken away. */
const BUILT_IN: ReadonlySet<string> = new Set([TEAM_LEAD, 'coding', 'design', 'writing', 'debug', 'research', 'general'])

/**
 * The lightbox where the user picks a model and a thinking level for Hobkin and for each of the four tiers, and the
 * tier each of a change review's two roles uses. The user may give work to specialists instead of tiers, each with
 * models of its own; the tiers stay as they are for when they come back. Changes are a draft until Apply.
 * Spec: 017-model-tiers.
 */
export function TiersLightbox() {
  const open = useTiers((state) => state.open)
  const closeTiers = useTiers((state) => state.closeTiers)
  const [picking, setPicking] = useState<PickerTarget | null>(null)
  const [layer, setLayer] = useState<Layer | null>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (wasOpen.current && !open) {
      setPicking(null)
      setLayer(null)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) focusHome()
      })
    }
    wasOpen.current = open
  }, [open])

  useHostTiers()

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) return
        // Escape and a click outside close the model list first, then the lightbox.
        if (picking) setPicking(null)
        else if (layer) setLayer(null)
        else closeTiers()
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-md transition-opacity duration-[320ms] ease-[ease] data-[ending-style]:opacity-0 data-[ending-style]:duration-[200ms] data-[starting-style]:opacity-0" />
        <Dialog.Popup
          data-ui-drive-overlay="dialog"
          data-ui-tiers-picker=""
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[min(1080px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-clip rounded-[28px] bg-background shadow-float outline-none [--hb-see:100%]',
            // Clipped, never scrolled: overflow hidden still scrolls from script and on focus, which moved the whole lightbox.
            // Solid regardless of the window's background opacity, so the lightbox and its sliding model list never let what is underneath show through.
            // It rises into place with weight, and leaves quicker than it came.
            'transition-[translate,scale,opacity] duration-[440ms] ease-[var(--ease-drawer)]',
            'data-[starting-style]:-translate-y-[42%] data-[starting-style]:scale-[0.9] data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0 data-[ending-style]:duration-[200ms]',
          )}
        >
          {open ? <TiersForm picking={picking} setPicking={setPicking} layer={layer} setLayer={setLayer} /> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

interface TiersFormProps {
  picking: PickerTarget | null
  setPicking: (target: PickerTarget | null) => void
  layer: Layer | null
  setLayer: (layer: Layer | null) => void
}

function TiersForm({ picking, setPicking, layer, setLayer }: TiersFormProps) {
  const hostTiersSource = useTiers(state => state.source)
  const saved = useTiers((state) => state.config)
  const offers = useTiers((state) => state.offers)
  const form = useRef<HTMLDivElement>(null)
  const hostIdentity = useHost(tierSource)
  const slotCapabilities = useTiers((state) => state.slotCapabilities)
  const currentSlotCapabilities = hostTiersSource?.identity === hostIdentity ? slotCapabilities : undefined
  const hostCatalog = useHost(state=>state.models)
  const observedMain = useHost(state=>state.snapshot.main)
  const latestPicking = useRef<PickerTarget|null>(null)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(0)
  const [offerEdits, setOfferEdits] = useState<TierModelEdits>({})
  const hasHost = useHasHost()
  const savedReview = useTiers((state) => state.review)
  const follows = useTiers((state) => state.follows)
  const checks = useTiers((state) => state.checks)
  // The models Pi can use now, once the host has answered.
  const models = useModelChoices()
  // Which tiers run on Claude Code and Antigravity, as the host keeps them.
  const claudeCode = useReadClaudeCode()
  const agyState = useReadAntigravity()
  const agyObservation = useAntigravity((store) => store.observedStatus)
  const observedAgyStatus = useHost((host) => agyObservation && sameReadingHost(agyObservation.host, host) ? agyObservation.status : null)
  const agyModels = useMemo(() => antigravityChoices(agyState?.status.models ?? []), [agyState?.status.models])
  // Every model a card can name: Pi's, Claude Code's, and Antigravity's.
  const choices = useMemo(() => [...models, ...claudeChoices(), ...agyModels], [models, agyModels])
  const savedClaude = useMemo(() => claudeTiersOf(claudeCode?.settings) ?? {}, [claudeCode])
  const savedAntigravity = useMemo(() => antigravityTiersOf(agyState?.settings) ?? {}, [agyState])
  const focus = useTiers((state) => state.focus)
  const applyTiers = useTiers((state) => state.applyTiers)
  const [draft, setDraft] = useState<TiersConfig>(saved)
  const [review, setReview] = useState<ReviewTiers>(savedReview)
  // The user's changes over what the host keeps, so an answer that comes after a change never takes back a tier the user left alone.
  const [claudeEdits, setClaudeEdits] = useState<ClaudeTiersChange>({})
  const [agyEdits, setAgyEdits] = useState<AntigravityTiersChange>({})
  const claude = useMemo(() => changeClaudeTiers(savedClaude, claudeEdits), [savedClaude, claudeEdits])
  const antigravity = useMemo(() => changeAntigravityTiers(savedAntigravity, agyEdits), [savedAntigravity, agyEdits])
  const setClaude = (next: ClaudeTiers) => setClaudeEdits((edits) => ({ ...edits, ...claudeTiersChange(claude, next) }))
  const setAntigravity = (next: AntigravityTiers) => setAgyEdits((edits) => ({ ...edits, ...antigravityTiersChange(antigravity, next) }))
  const [touched, setTouched] = useState(false)
  const [moved, setMoved] = useState<Partial<Record<TierTarget, Effort>>>({})
  const claudeChange = claudeTiersChange(savedClaude, claude)
  const agyChange = antigravityTiersChange(savedAntigravity, antigravity)
  const settingIn = (config: TiersConfig, onClaude: ClaudeTiers, onAntigravity: AntigravityTiers) => (tier: TierId): ShownTier =>
    shownClaude(onClaude, tier) ?? shownAntigravity(onAntigravity, tier) ?? shownTier({ config, follows, checks }, tier)
  const ownSaved = settingIn(saved, savedClaude, savedAntigravity)
  const ownNow = settingIn(draft, claude, antigravity)
  const offerChange = modelsChange(offers, offerEdits, ownSaved, ownNow)
  // A model to add needs an engine that can start it by name, which asks more of Antigravity than a whole tier does.
  const nativeAgy = useMemo(() => antigravityModelChoices(currentSlotCapabilities?.agy, observedAgyStatus), [currentSlotCapabilities?.agy, observedAgyStatus])
  const savedSpecialists = useTiers((state) => state.specialists)
  // A specialist is started by name, like a tier's other models. Claude Code is offered to all of them as it is to any tier.
  const claudeForAll = claudeGroup('mid', claudeCode)?.offered === true
  const specialistAgy = useMemo(() => antigravityModelChoices(currentSlotCapabilities?.agy, observedAgyStatus, true), [currentSlotCapabilities?.agy, observedAgyStatus])
  const catalog = useMemo(() => [
    ...models, ...(claudeForAll ? claudeChoices().filter(({ id }) => id !== 'claude-code/default') : []), ...specialistAgy.models,
  ], [models, claudeForAll, specialistAgy])
  // Until Hobkin has saved any, the specialists are suggestions from the models it can use, and the tiers are in use.
  const suggested = useMemo((): SpecialistSettings => {
    const neon = specialistAgy.models.some(({ id, efforts }) => id === 'antigravity/gemini-4-neon' && efforts.includes('xhigh'))
    return { ...defaultSpecialists(models, draft.lead, { claude: claudeForAll, neon }), mode: 'tiers' }
  }, [models, specialistAgy, claudeForAll, draft.lead])
  // The suggestions are kept as they were when the user first changed something, so a list that comes later changes no card under them.
  const [specialistEdits, setSpecialistEdits] = useState<{ from: SpecialistSettings; now: SpecialistSettings } | null>(null)
  // Agents can be started by specialty only with a delegation package that knows how. Without one the switch leads back to the tiers only.
  const supported = useTiers((state) => state.specialistsSupported)
  const currentRouting = !hasHost || hostTiersSource?.identity === hostIdentity
  const canUseSpecialists = !hasHost || (currentRouting && supported === true)
  // First-run setup opens the same unsaved draft as choosing Specialists here. Until the first edit,
  // suggestions can still pick up a connected account that finished loading while the dialog opened.
  const preview = focus === 'specialists' && canUseSpecialists && !savedSpecialists && hostTiersSource?.hasLead
  const setupSource = useRef(preview ? hostTiersSource : null).current
  useLayoutEffect(() => {
    if (setupSource && (!preview || hostTiersSource !== setupSource)) useTiers.getState().closeTiers()
  }, [setupSource, preview, hostTiersSource])
  const baseline = savedSpecialists ?? specialistEdits?.from ?? suggested
  const specialists: SpecialistSettings = specialistEdits?.now ?? (preview ? { ...suggested, mode: 'specialists' } : baseline)
  const specialistChange = specialistEdits || preview ? specialistsChange(baseline, specialists) : null
  const byRole = specialists.mode === 'specialists'
  const setSpecialists = (now: SpecialistSettings) => setSpecialistEdits({ from: baseline, now })
  const changed =
    offerChange !== null ||
    specialistChange !== null ||
    JSON.stringify(draft) !== JSON.stringify(saved) ||
    REVIEW_ROLES.some((role) => review[role] !== savedReview[role]) ||
    claudeChange !== null ||
    agyChange !== null
  const [applying, setApplying] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  // Hobkin's tiers can arrive while the window is open, as when it opens just as the connection does. Until the user
  // changes something it shows them, so Apply never sends back values Hobkin no longer holds.
  useEffect(() => {
    if (touched) return
    setDraft(saved)
    setReview(savedReview)
  }, [saved, savedReview, touched])

  // The lead is Hobkin's own main model: the host saves it in Hobkin's config and the open conversation goes on with
  // it at once. The tiers and review roles that changed go to Hobkin in one write, and the tiers put on Claude Code or
  // taken off it go to the host's Claude Code settings. When the host refuses any, its reason shows here and the window
  // stays open on the draft.
  const apply = async () => {
    if (applying || picking || layer || (setupSource && useTiers.getState().source !== setupSource)) return
    observation.current = null
    setProblem(null)
    if (!hasHost) return applyTiers(draft, review, offerChange, specialistChange ?? undefined)
    const leadChanged = draft.lead.model !== saved.lead.model || draft.lead.effort !== saved.lead.effort
    const change = tiersChange({ config: saved, review: savedReview }, { config: draft, review })
    const store = useTiers.getState()
    setApplying(true)
    const completed: string[] = []
    let attempting = 'lead'
    try {
      if (leadChanged) {
        const selection = await selectMainModel(draft.lead.model, draft.lead.effort)
        // The lead is Hobkin's now, even if the tiers are refused next, so a second Apply does not send it again.
        store.receiveTiers({ config: { ...saved, lead: draft.lead }, review: savedReview, follows, checks, offers, slotCapabilities })
        completed.push(selection.applied ? 'lead saved and applied' : 'lead saved; live application unverified')
        if (!selection.applied) throw Error('The main conversation did not verify the new binding.')
      }
      attempting = 'tiers and reviews'
      if (change) { store.receiveHostTiers(await applyHostTiers(change)); completed.push(attempting) }
      attempting = 'Claude Code tier overrides'
      if (claudeChange) { await applyClaudeTiers(claudeChange); completed.push(attempting) }
      attempting = 'Antigravity tier overrides'
      if (agyChange) { await applyAntigravityTiers(agyChange); completed.push(attempting) }
      // Last, since each list starts with the tier's own model as the steps above left it.
      attempting = 'the other models of the tiers'
      if (offerChange) { store.receiveHostTiers(await applyHostTiers({ models: offerChange })); completed.push(attempting) }
      attempting = 'the specialists'
      if (specialistChange) { store.receiveHostTiers(await applyHostTiers({ specialists: specialistChange })); completed.push(attempting) }
      store.closeTiers()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      setProblem(`${completed.length ? `Already saved: ${completed.join('; ')}. ` : ''}Could not verify ${attempting}. Other changes were not attempted. ${detail} Reopen to inspect saved routing before retrying.`)
    } finally {
      setApplying(false)
    }
  }

  // Command+Enter applies from anywhere in the window: after a model is picked the list closes and the keyboard
  // rests on the window itself, outside this form.
  const applyLatest = useRef(apply)
  applyLatest.current = apply
  useEffect(() => {
    if (!changed || picking || layer) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !event.metaKey || event.defaultPrevented) return
      event.preventDefault()
      void applyLatest.current()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [changed, picking, layer])

  const view = { config: draft, follows, checks }
  const settingOf = (target: TierTarget): ShownTier => (target === 'lead' ? { ...draft.lead, follows: null } : ownNow(target))
  const offersOf = (tier: TierId) => offered(offers, offerEdits, tier, settingOf(tier))
  const modelOf = (target: TierTarget) => choices.find((model) => model.id === settingOf(target).model)
  const addingTo = picking?.endsWith('/add') ? picking.slice(0, -'/add'.length) as TierId : null
  const tierTarget = picking && !addingTo ? picking as TierTarget : null
  // The list's Claude Code and Antigravity groups for a tier's card.
  const claudeGrp = tierTarget ? claudeGroup(tierTarget, claudeCode) : null
  const agyGrp = tierTarget ? antigravityGroup(tierTarget, agyState) : null
  const pickerModels = useMemo(() => {
    const list: ModelChoice[] = [...models]
    if (claudeGrp?.offered) list.push(...claudeChoices())
    if (agyGrp?.offered) list.push(...agyModels)
    return list
  }, [models, claudeGrp?.offered, agyGrp?.offered, agyModels])
  const pickerNotes = useMemo(() => {
    const notes: { group: string; choices: ModelChoice[]; note: string }[] = []
    if (claudeGrp && !claudeGrp.offered) notes.push({ group: CLAUDE_CODE, choices: claudeChoices(), note: claudeGrp.note })
    if (agyGrp && !agyGrp.offered) notes.push({ group: ANTIGRAVITY, choices: agyModels, note: agyGrp.note })
    return notes
  }, [claudeGrp, agyGrp, agyModels])
  const choicesToAdd = (tier: TierId) =>
    addable([...models, ...(claudeGroup(tier, claudeCode)?.offered ? claudeChoices() : []), ...nativeAgy.models], offersOf(tier), settingOf(tier))
  const notesToAdd = (tier: TierId, agy = nativeAgy) => {
    const group = claudeGroup(tier, claudeCode)
    return [
      ...(group && !group.offered ? [{ group: CLAUDE_CODE, choices: claudeChoices(), note: group.note }] : []),
      ...(hasHost && agy.note ? [{ group: ANTIGRAVITY, choices: [], note: agy.note }] : []),
    ]
  }
  const setOffers = (tier: TierId, next: TierModel[]) => {
    setOfferEdits((edits) => ({ ...edits, [tier]: next }))
    setTouched(true)
  }
  const addOffer = (tier: TierId, model: ModelChoice) => {
    setOffers(tier, [...offersOf(tier), tierModel(model, settingOf(tier).effort ?? draft.lead.effort)])
    setPicking(null)
  }

  const edit = (next: TiersConfig, target: TierTarget, movedFrom: Effort | null = null) => {
    setDraft(next)
    setTouched(true)
    setMoved((notes) => ({ ...notes, [target]: movedFrom ?? undefined }))
  }

  const chooseModel = (target: TierTarget, model: ModelChoice) => {
    // Choosing Claude Code or Antigravity keeps the tier's Pi fallback and clears the other CLI; choosing Pi clears both.
    const result = chooseInDraft({ config: draft, claude, antigravity }, target, model, settingOf(target))
    const traded = target === 'lead' ? null : tradePlaces(offersOf(target), model, settingOf(target), choices)
    if (traded) setOffers(target as TierId, traded)
    setClaude(result.draft.claude)
    setAntigravity(result.draft.antigravity ?? {})
    edit(result.draft.config, target, result.effortMovedFrom)
    setPicking(null)
  }

  const chooseEffort = (target: TierTarget, effort: Effort) => {
    const next = chooseLevel({ config: draft, claude, antigravity }, target, effort, settingOf(target))
    if (next.config === draft && next.claude === claude && (next.antigravity ?? antigravity) === antigravity) return
    setClaude(next.claude)
    setAntigravity(next.antigravity ?? {})
    edit(next.config, target)
  }

  const follow = (target: TierTarget, again: boolean) => {
    if (target === 'lead') return
    if (!again) return edit({ ...draft, tiers: { ...draft.tiers, [target]: ownSetting(settingOf(target), draft.lead) } }, target)
    const next = followAgain({ config: draft, claude, antigravity }, target)
    setClaude(next.claude)
    setAntigravity(next.antigravity ?? {})
    edit(next.config, target)
  }

  const chooseRole = (role: ReviewRole, tier: TierId) => {
    setReview({ ...review, [role]: tier })
    setTouched(true)
  }

  // The lightbox keeps the height it had in the other mode, so the switch stays under the pointer.
  const [held, setHeld] = useState<number | null>(null)
  const switchable = !applying && currentRouting && (byRole || canUseSpecialists)
  const chooseMode = (mode: SpecialistSettings['mode']) => {
    if (!switchable) return
    setHeld(form.current?.offsetHeight || null)
    setPicking(null)
    setLayer(null)
    setSpecialists({ ...specialists, mode })
  }
  // A list that slides away still shows its buttons: only the layer that is open may act.
  const latestLayer = useRef<Layer | null>(null)
  useLayoutEffect(() => {
    latestLayer.current = layer
  })
  const layerId = layer?.at === 'role' ? layer.role.id : layer?.at === 'chat' ? MAIN_CHAT : null
  const closeLayer = (from: Layer, save?: () => void) => {
    if (latestLayer.current !== from) return
    latestLayer.current = null
    save?.()
    setLayer(null)
  }
  const keepModels = (from: Layer, chosen: TierModel[]) =>
    closeLayer(from, () => {
      if (from.at === 'role') setSpecialists(withRole(specialists, { ...from.role, models: chosen }))
      const main = chosen[0]
      if (from.at === 'chat' && main?.engine === 'pi' && (main.model !== draft.lead.model || main.effort !== draft.lead.effort)) edit({ ...draft, lead: { model: main.model, effort: main.effort } }, 'lead')
    })
  // The keyboard goes back to the card whose models were open, or to the first one when it is gone.
  const wasLayer = useRef<string | null>(null)
  useEffect(() => {
    const left = wasLayer.current
    wasLayer.current = layerId
    if (!left || layerId) return
    const cards = [...(form.current?.querySelectorAll<HTMLElement>('[data-specialist]') ?? [])]
    ;(cards.find((card) => card.dataset.specialist === left) ?? cards[0])?.focus()
  }, [layerId])
  const specialistNotes = byRole ? notesToAdd('mid', specialistAgy) : []

  const listed = addingTo ? choicesToAdd(addingTo) : pickerModels
  const found = filterModels(listed, search)
  const openPicker = (target: PickerTarget) => {
    setSearch('')
    const tier = target as TierTarget
    const available = target.endsWith('/add') ? [] : [...models,
      ...(claudeGroup(tier, claudeCode)?.offered ? claudeChoices() : []),
      ...(antigravityGroup(tier, agyState)?.offered ? agyModels : [])]
    setActive(Math.max(0, available.findIndex(model=>model.id===settingOf(tier).model)))
    setPicking(target)
  }
  // Only a committed render is addressable. A changed catalog, local edit, or host binding
  // invalidates old observations even when the same model's label is still on screen.
  const pickerIdentity = useRef<{draft: string; revision: number; generation: number; signature: string; catalog: unknown[] } | null>(null)
  const observation = useRef<PickerState | null>(null)
  const actionRef = useRef<PickerOwner['act']>(() => {})
  useLayoutEffect(() => {
    latestPicking.current = picking
    const catalog = [hostIdentity, hostCatalog, models, claudeCode, agyState]
    const old = pickerIdentity.current
    const generation = old && old.catalog.every((source, index) => source === catalog[index]) ? old.generation : (old?.generation ?? 0) + 1
    const bindings = (of:(target:TierTarget)=>Pick<ShownTier,'model'|'effort'>) => Object.fromEntries(TARGETS.map(target => {const {model,effort}=of(target);return [target,{model,effort}]})) as PickerState['values']
    const values = bindings(settingOf)
    const savedValues = bindings(target=>target==='lead'?saved.lead:(shownClaude(savedClaude,target)??shownAntigravity(savedAntigravity,target)??shownTier({config:saved,follows,checks},target)))
    const activeLead = observedMain ? {model:observedMain.model,effort:observedMain.effort} : null
    const base = {generation, target:tierTarget, search:tierTarget?search:'', highlight:tierTarget?found[Math.min(active, Math.max(0, found.length-1))]?.id??null:null, options:tierTarget?found.map(model=>model.id):[], values, saved:savedValues, activeLead}
    const signature = JSON.stringify([base, picking, draft, review, offerEdits, claudeEdits, agyEdits, specialists, applying, problem])
    const identity = {draft:old?.draft ?? crypto.randomUUID(), generation, revision:(old?.revision ?? 0) + Number(old?.signature !== signature), signature, catalog}
    pickerIdentity.current = identity
    // The specialists cover the cards a model control names, so nothing can be read or chosen there until the tiers are back.
    observation.current = byRole || applying || addingTo || !hostCatalog || (!hostTiersSource?.hasLead || hostTiersSource.identity !== hostIdentity) ? null : {...base,draft:identity.draft,revision:identity.revision}
    actionRef.current = action => {
      // Consume this committed revision before scheduling a new one.
      observation.current = null
      if(action.op==='status')return
      if(action.op==='cancel')return closePicker()
      if(action.op==='target')return openPicker(action.target)
      if(action.op==='back')return setPicking(null)
      if(action.op==='search'){setSearch(action.search);setActive(0);return}
      if(action.op!=='highlight'&&action.op!=='choose')return
      const index=found.findIndex(model=>model.id===action.model)
      if(index<0)return
      if(action.op==='highlight')return setActive(index)
      chooseModel(action.target,found[index]!)
    }
  })
  const closePicker = () => useTiers.getState().closeTiers()
  useLayoutEffect(() => {
    const root = form.current?.closest<HTMLElement>('[data-ui-tiers-picker]')
    if(!root)return
    const owner:PickerOwner = {state:()=>observation.current,act:action=>actionRef.current(action)}
    return bindModelPicker(root,owner)
  }, [])

  return (
    <div ref={form} className="relative flex min-h-0 flex-col" style={held ? { minHeight: `min(${held}px, calc(100vh - 48px))` } : undefined}>
      {/* While a specialist's models cover the lightbox, nothing under them takes focus. */}
      <div className="flex min-h-0 flex-1 flex-col" inert={layerId !== null}>
        <header className="flex items-start justify-between gap-6 px-8 pt-7 pb-5">
          <div>
            <Dialog.Title className="text-[24px] leading-tight font-semibold tracking-tight">Chat and agent models</Dialog.Title>
            <Dialog.Description className="mt-1.5 max-w-[84ch] text-[14px] text-muted-foreground">
              {byRole ? 'Choose who leads and which models each specialist can use. Click a card to change them.' : 'Choose a model and thinking level for each kind of work. Click a model to see the full list.'}
            </Dialog.Description>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <div className={cn('transition-opacity duration-[160ms] ease-[ease]', !switchable && 'opacity-50')}>
              <Segmented label="Give work to" name="models-mode" value={specialists.mode} options={MODES} disabled={!switchable} onChoose={chooseMode} />
            </div>
            {hasHost && currentRouting && !canUseSpecialists ? <p className="text-[11px] text-muted-foreground">Specialists need a newer pi-extended-teams.</p> : null}
          </div>
        </header>

        {/* The room between the title and the footer. The cards shrink into it and scroll there, never over the footer:
            a height in percent of this box does not resolve in WebKit, so they are a flex item instead. */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          {byRole ? (
            <motion.div
              key="specialists"
              className="scroll-quiet min-h-0 overflow-y-auto px-8 pb-2"
              initial="enter"
              animate="center"
              variants={{ enter: {}, center: { transition: { staggerChildren: stagger, delayChildren: 0.14 } } }}
            >
              <SpecialistsOverview
                settings={specialists}
                chat={{ engine: 'pi', ...draft.lead }}
                choices={choices}
                naming={layer?.at === 'name'}
                setNaming={(naming) => setLayer(naming ? { at: 'name' } : null)}
                problemWith={(label) => specialtyProblem(label, specialists.roles, SPECIALIST_LIMIT)}
                onAdd={(label) => setLayer({ at: 'role', role: { id: freeId(specialistId(label), specialists.roles), label, models: [] } })}
                onOpenChat={() => setLayer({ at: 'chat', models: [{ engine: 'pi', ...draft.lead }] })}
                onOpen={(role) => setLayer({ at: 'role', role })}
                onBalance={(balance) => setSpecialists({ ...specialists, balance })}
              />
            </motion.div>
          ) : (
            <motion.div
              key="tiers"
              className="scroll-quiet grid min-h-0 grid-cols-2 gap-3 overflow-y-auto px-8 pb-2 lg:grid-cols-5"
              initial="enter"
              animate="center"
              variants={{ enter: {}, center: { transition: { staggerChildren: stagger, delayChildren: 0.14 } } }}
              // While the model list covers the cards they take no focus.
              inert={picking !== null}
            >
              {TARGETS.map((target, index) => (
                <Rise key={target}>
                  <TierCard
                    target={target}
                    depth={index}
                    setting={settingOf(target)}
                    whom={target === 'lead' ? null : follows[target]}
                    model={modelOf(target)}
                    name={modelName(settingOf(target), choices)}
                    movedFrom={moved[target]}
                    autoFocus={held === null && target === (focus ?? 'lead')}
                    onPickModel={() => openPicker(target)}
                    onEffort={(effort) => chooseEffort(target, effort)}
                    onFollow={(again) => follow(target, again)}
                    children={target !== 'lead' && offers ? (
                      <TierOffers label={TIER_INFO[target].label} models={offersOf(target)} choices={choices} onAdd={() => openPicker(`${target}/add`)} onChange={(next) => setOffers(target, next)} />
                    ) : null}
                  />
                </Rise>
              ))}

              {REVIEW_ROLES.map((role) => {
                const runs = shownTier(view, review[role])
                return (
                  <Rise key={role} className="col-span-2 lg:col-span-5">
                    <ReviewRow role={role} tier={review[role]} name={modelName(runs, models)} effort={runs.effort} onChoose={(tier) => chooseRole(role, tier)} />
                  </Rise>
                )
              })}
            </motion.div>
          )}

          <AnimatePresence>
            {picking ? (
              <ModelList
                key={picking}
                target={addingTo ?? picking as TierTarget}
                adding={addingTo !== null}
                models={listed}
                notes={addingTo ? notesToAdd(addingTo) : pickerNotes}
                current={addingTo ? null : settingOf(picking as TierTarget).model}
                onChoose={(model) => {if(latestPicking.current===picking)addingTo ? addOffer(addingTo, model) : chooseModel(picking as TierTarget, model)}}
                onBack={() => {if(latestPicking.current===picking)setPicking(null)}}
                search={search}
                setSearch={value=>{if(latestPicking.current===picking)setSearch(value)}}
                active={active}
                setActive={value=>{if(latestPicking.current===picking)setActive(value)}}
              />
            ) : null}
          </AnimatePresence>
        </div>

        <footer className="flex items-center gap-3 px-8 pt-4 pb-6">
          {problem ? (
            <p role="alert" className="mr-auto max-w-[60ch] text-[12px] text-bad-fg">
              {problem}
            </p>
          ) : (
            <p className="mr-auto text-[12px] text-muted-foreground">
              {byRole
                ? "The main chat changes at once. Agents started after this use the specialists; running ones keep their models."
                : "Hobkin's own model changes at once. Agents and reviews started after this use the tiers; running ones keep theirs."}
            </p>
          )}
          <Dialog.Close render={<Button variant="ghost" />}>Cancel</Dialog.Close>
          <Button data-tip-use="tiers" disabled={!changed || applying || picking !== null || layer !== null} onClick={() => void apply()}>
            {applying ? 'Applying' : 'Apply'}
            <Kbd className="bg-foreground/10 text-primary-foreground">⌘↵</Kbd>
          </Button>
        </footer>
      </div>

      <AnimatePresence>
        {layer && layer.at !== 'name' ? (
          <SpecialistPicker
            key={layerId}
            label={layer.at === 'chat' ? 'Main chat' : layer.role.label}
            models={layer.at === 'chat' ? layer.models : layer.role.models}
            single={layer.at === 'chat' || layer.role.id === TEAM_LEAD}
            // Pi runs the main chat and the team lead.
            catalog={layer.at === 'chat' || layer.role.id === TEAM_LEAD ? models : catalog}
            notes={layer.at === 'chat' || layer.role.id === TEAM_LEAD ? [] : specialistNotes}
            onDone={(chosen) => keepModels(layer, chosen)}
            onCancel={() => closeLayer(layer)}
            onRemove={
              layer.at === 'role' && !BUILT_IN.has(layer.role.id) && specialists.roles.some(({ id }) => id === layer.role.id)
                ? () => closeLayer(layer, () => setSpecialists({ ...specialists, roles: specialists.roles.filter(({ id }) => id !== layer.role.id) }))
                : undefined
            }
          />
        ) : null}
      </AnimatePresence>
    </div>
  )
}

interface TierCardProps {
  target: TierTarget
  /** 0 for Hobkin, then 1 to 4 for the tiers. Drawn as the bars that fill up. */
  depth: number
  setting: ShownTier
  /** Whose model the tier follows while it has none of its own. None for the lead. */
  whom: Follows | null
  model: ModelChoice | undefined
  name: string
  movedFrom: Effort | undefined
  autoFocus: boolean
  onPickModel: () => void
  onEffort: (effort: Effort) => void
  onFollow: (again: boolean) => void
  children?: React.ReactNode
}

function TierCard({ target, depth, setting, whom, model, name, movedFrom, autoFocus, onPickModel, onEffort, onFollow, children }: TierCardProps) {
  const lead = target === 'lead'
  const info = lead ? { label: 'Hobkin', meantFor: 'The lead. It talks with you and delegates the rest.' } : TIER_INFO[target]
  const following = setting.follows !== null
  const words = whom ? followsWords(whom) : null
  const running = useRunningAgents()
  // A durable Hobkin counts only while a turn of its runs on this tier: not while it waits, and not on Claude Code or a custom model.
  const onThisTier = (agent: (typeof running)[number]) => agent.tier === target && (!agent.durable || (agent.durable.state === 'working' && agent.durable.engine.kind === 'tier'))
  const inUse = lead ? 0 : running.filter(onThisTier).length
  const efforts = EFFORTS.filter((effort) => model?.efforts.includes(effort))
  const modelButton = useRef<HTMLButtonElement | null>(null)

  useEffect(() => {
    if (autoFocus) modelButton.current?.focus()
  }, [autoFocus])

  return (
    <section aria-label={info.label} className={cn('flex h-full flex-col gap-3 rounded-3xl bg-surface p-4', following && 'bg-tone-1')}>
      <div className="flex h-9 items-end justify-between">
        <h3 className="text-[19px] leading-none font-semibold tracking-tight">{info.label}</h3>
        {lead ? <Hob mood="idle" size={36} stage="var(--hb-surface)" still /> : <DepthBars filled={depth} />}
      </div>
      <p className="min-h-[3.6em] text-[12px] leading-snug text-muted-foreground">{info.meantFor}</p>

      <button
        ref={modelButton}
        type="button"
        onClick={onPickModel}
        className={cn(
          'flex w-full items-center gap-2 rounded-2xl bg-background px-3 py-2.5 text-left outline-offset-0',
          'transition-[background-color,transform] duration-[160ms] ease-[ease] hover:bg-surface-2 active:scale-[0.98]',
        )}
      >
        <span className="min-w-0 flex-1">
          <span className="eyebrow block">{following && words ? words.follows : (model?.provider ?? 'Model')}</span>
          <span className={cn('block truncate text-[14px] font-medium', following && 'text-muted-foreground')}>{name}</span>
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </button>

      <div role="radiogroup" aria-label={`Thinking for ${info.label}`} className="flex flex-wrap gap-1">
        {efforts.map((effort) => {
          const selected = effort === setting.effort
          return (
            <button key={effort} type="button" role="radio" aria-checked={selected} onClick={() => onEffort(effort)} className={pillClass(selected, following)}>
              {effort}
            </button>
          )
        })}
      </div>

      {movedFrom ? (
        <p className="text-[11px] leading-snug text-warn-fg">
          Thinking moved from {movedFrom} to {setting.effort}. This model has no {movedFrom}.
        </p>
      ) : null}

      {children}
      <div className="mt-auto flex items-center justify-between gap-2 pt-1 text-[11px] text-muted-foreground">
        <span className="whitespace-nowrap">{lead ? 'Unset tiers follow it' : inUse === 0 ? 'Not in use' : `${inUse} running`}</span>
        {words ? (
          <button
            type="button"
            onClick={() => onFollow(!following)}
            className="rounded-full px-2 py-0.5 font-medium whitespace-nowrap text-foreground outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
          >
            {following ? 'Set its own' : words.follow}
          </button>
        ) : null}
      </div>
    </section>
  )
}

interface ReviewRowProps {
  role: ReviewRole
  tier: TierId
  /** The model the chosen tier runs with, and its thinking level when known. */
  name: string
  effort: Effort | null
  onChoose: (tier: TierId) => void
}

/** One of a change review's two roles, and the tier it uses. */
function ReviewRow({ role, tier, name, effort, onChoose }: ReviewRowProps) {
  const info = REVIEW_ROLE_INFO[role]
  return (
    <section aria-label={info.label} className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-3xl bg-surface px-4 py-3">
      <div className="min-w-[16rem] flex-1">
        <h3 className="text-[15px] leading-tight font-semibold tracking-tight">{info.label}</h3>
        <p className="mt-0.5 text-[12px] leading-snug text-muted-foreground">{info.meantFor}</p>
      </div>
      <TierChoice label={`Tier for ${info.label}`} value={tier} onChoose={onChoose} />
      <p className="w-52 truncate text-[12px]" title={effort ? `${name}, ${effort}` : name}>
        <span className="font-medium">{name}</span>
        {effort ? <span className="text-muted-foreground"> {effort}</span> : null}
      </p>
    </section>
  )
}

/** One of the four tiers. Left and Right move along them and stop at the ends; the chosen one is the group's stop for Tab. */
export function TierChoice({ label, value, onChoose }: { label: string; value: TierId; onChoose: (tier: TierId) => void }) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex gap-1"
      onKeyDown={(event) => {
        const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
        event.preventDefault()
        const next = TIER_IDS[Math.min(TIER_IDS.length - 1, Math.max(0, TIER_IDS.indexOf(value) + delta))]!
        if (next === value) return
        event.currentTarget.querySelector<HTMLElement>(`[data-value="${next}"]`)?.focus()
        onChoose(next)
      }}
    >
      {TIER_IDS.map((tier) => {
        const selected = tier === value
        return (
          <button
            key={tier}
            type="button"
            role="radio"
            aria-checked={selected}
            data-value={tier}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChoose(tier)}
            className={pillClass(selected)}
          >
            {TIER_INFO[tier].label}
          </button>
        )
      })}
    </div>
  )
}

/** Four bars that fill from the left: one for fast, four for max. */
function DepthBars({ filled }: { filled: number }) {
  return (
    <span aria-hidden="true" className="flex items-end gap-[3px]">
      {[1, 2, 3, 4].map((bar) => (
        <span
          key={bar}
          className={cn('w-[5px] rounded-full', bar <= filled ? 'bg-foreground' : 'bg-border')}
          style={{ height: 8 + bar * 6 }}
        />
      ))}
    </span>
  )
}

interface ModelListProps {
  target: TierTarget
  /** The list adds another model to the tier, rather than changing the one it runs on. */
  adding: boolean
  /** Pi's models, plus Claude Code's and Antigravity's when the card can run on them. */
  models: ModelChoice[]
  /** Groups that offer nothing, with the reason in their place after Pi's providers. */
  notes: readonly { group: string; choices: ModelChoice[]; note: string }[]
  /** The model chosen now, when it is one Pi names. */
  current: string | null
  search: string
  setSearch: (search:string)=>void
  active:number
  setActive:(active:number)=>void
  onChoose: (model: ModelChoice) => void
  onBack: () => void
}

/** The model list for one card. It slides up over the cards, inside the lightbox. */
function ModelList({ target, adding, models, notes, current, onChoose, onBack, search, setSearch, active, setActive }: ModelListProps) {
  const found = useMemo(() => filterModels(models, search), [models, search])
  const at = Math.min(active, Math.max(0, found.length - 1))
  const label = target === 'lead' ? 'Hobkin' : TIER_INFO[target].label
  const providers = [...new Set(found.map((model) => model.provider))]
  const list = useRef<HTMLDivElement | null>(null)

  // Only the list moves to show the active row, before the frame is drawn. scrollIntoView would also scroll the
  // lightbox, which can scroll from script, while the list still sits below its place as it slides up.
  useLayoutEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>('[data-active="true"]')
    if (!box || !row) return
    box.scrollTop = scrollToShow({ top: row.offsetTop, height: row.offsetHeight }, { top: box.scrollTop, height: box.clientHeight })
  }, [at])

  return (
    <motion.div
      className="absolute inset-0 z-10 flex flex-col bg-background"
      initial={{ transform: 'translateY(100%)' }}
      animate={{ transform: 'translateY(0%)', transition: spring.sheet }}
      exit={{ transform: 'translateY(100%)', transition: { ...spring.sheet, duration: 0.3 } }}
    >
      <div className="flex items-center gap-3 px-8 pb-3">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to the tiers"
          className="grid size-8 shrink-0 place-items-center rounded-full outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
        </button>
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full border-[1.5px] border-input bg-surface px-4 transition-colors duration-[160ms] ease-[ease] focus-within:border-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            autoFocus
            value={search}
            onChange={(event) => {
              setSearch(event.target.value)
              setActive(0)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') setActive(Math.max(0, Math.min(found.length - 1, at + 1)))
              else if (event.key === 'ArrowUp') setActive(Math.max(0, at - 1))
              else if (event.key === 'Enter' && found[at]) onChoose(found[at])
              else return
              event.preventDefault()
            }}
            placeholder={adding ? `Another model for ${label}` : `Model for ${label}`}
            aria-label={`Search models for ${label}`}
            className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
          />
        </label>
      </div>

      <div ref={list} role="listbox" aria-label={`Models for ${label}`} className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto px-8 pb-4">
        {found.length === 0 ? <p className="px-3 py-6 text-[14px] text-muted-foreground">No model matches that.</p> : null}
        {providers.map((provider) => (
          <div key={provider}>
            <div className="eyebrow px-3 pt-3 pb-1">{provider}</div>
            {found
              .filter((model) => model.provider === provider)
              .map((model) => {
                const index = found.indexOf(model)
                return (
                  <div
                    key={model.id}
                    role="option"
                    aria-selected={model.id === current}
                    data-active={index === at}
                    onClick={() => onChoose(model)}
                    onPointerMove={() => setActive(index)}
                    className={cn(
                      'flex cursor-default items-center gap-3 rounded-2xl px-3 py-2.5 transition-colors duration-[120ms] ease-[ease]',
                      index === at && 'bg-surface-2',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{model.name}</span>
                      <span className="block truncate text-[12px] text-muted-foreground">
                        {model.efforts.length ? `Thinks at ${model.efforts.join(', ')}` : 'Answers without thinking'}
                      </span>
                    </span>
                    {model.id === current ? <Check className="size-4 shrink-0" aria-hidden="true" /> : null}
                  </div>
                )
              })}
          </div>
        ))}
        {/* Last, like the groups they stand for, so nothing above moves when the host's answer brings them. */}
        {notes.map((entry) =>
          (entry.choices.length ? filterModels(entry.choices, search).length > 0 : entry.group.toLowerCase().includes(search.trim().toLowerCase())) ? (
            <div key={entry.group}>
              <div className="eyebrow px-3 pt-3 pb-1">{entry.group}</div>
              <p className="px-3 py-2.5 text-[12px] text-muted-foreground">{entry.note}</p>
            </div>
          ) : null,
        )}
      </div>
    </motion.div>
  )
}
