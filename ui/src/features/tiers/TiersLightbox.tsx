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
  type SlotRole,
  type SlotReport,
  type SlotBinding,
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
import { Rise } from '@/app/Reveal.tsx'
import { useRunningAgents } from '@/app/running-agents.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { applyAntigravityTiers, useAntigravity, useReadAntigravity } from '@/features/settings/antigravity-store.ts'
import { applyClaudeTiers, useReadClaudeCode } from '@/features/settings/claude-code-store.ts'
import { sameReadingHost } from '@/features/settings/readings-owner.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { spring, stagger } from '@/lib/motion.ts'
import { applyTiers as applyHostTiers, readTiers } from '@/lib/host/client.ts'
import { isLive, selectMainModel, useHasHost, useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { SLOT_ROLES, agySlotChoices, chooseSlot, shownSlot, slotModelId, slotName, type SlotEdits, followsWords, modelName, ownSetting, shownTier, tiersChange, type Follows, type ShownTier } from './host-tiers.ts'
import { scrollToShow } from './list-scroll.ts'
import { useModelChoices } from './models.ts'
import { useTiers, type TierTarget } from './store.ts'
import { bindModelPicker, type PickerState, type PickerOwner } from './picker-window.ts'

type PickerTarget = TierTarget | `${TierId}/${SlotRole}`
type HostTiersSource = { identity: string; hasLead: boolean }

const TARGETS: TierTarget[] = ['lead', ...TIER_IDS]

/**
 * The lightbox where the user picks a model and a thinking level for hobkin and for each of the four tiers, and the
 * tier each of a change review's two roles uses. Changes are a draft until Apply. Spec: 017-model-tiers.
 */
export function TiersLightbox() {
  const open = useTiers((state) => state.open)
  const closeTiers = useTiers((state) => state.closeTiers)
  const [picking, setPicking] = useState<PickerTarget | null>(null)
  const wasOpen = useRef(false)

  useEffect(() => {
    if (wasOpen.current && !open) {
      setPicking(null)
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) focusHome()
      })
    }
    wasOpen.current = open
  }, [open])

  const hostTiersSource = useHostTiers()

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (next) return
        // Escape and a click outside close the model list first, then the lightbox.
        if (picking) setPicking(null)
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
          {open ? <TiersForm picking={picking} setPicking={setPicking} hostTiersSource={hostTiersSource} /> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/**
 * Reads hobkin's tiers each time the connection opens, and again once hobkin is running in it, so the window and the
 * Models tile show hobkin's and not the ones this window kept. The lightbox lives as long as the window, so this does too.
 */
function useHostTiers() {
  const hasHost = useHasHost()
  const link = useHost((state) => state.link)
  const live = useHost(isLive)
  const source = useHost((state) => `${state.home}\n${state.epoch}`)
  const [readSource, setReadSource] = useState<HostTiersSource | null>(null)

  useEffect(() => {
    if (!hasHost || link !== 'open') return
    let current = true
    setReadSource(null)
    readTiers().then(
      (host) => {
        if (current) {
          useTiers.getState().receiveHostTiers(host)
          // An unset lead leaves the native UI on its illustrative fallback; it is not a saved choice.
          setReadSource({ identity: source, hasLead: host.lead.model !== null })
        }
      },
      // A host from before tiers.read leaves the window as it was. Apply then says what fixes it.
      () => {},
    )
    return () => {
      current = false
    }
  }, [hasHost, link, live, source])
  return readSource
}

function TiersForm({ picking, setPicking, hostTiersSource }: { picking: PickerTarget | null; setPicking: (target: PickerTarget | null) => void; hostTiersSource: HostTiersSource | null }) {
  const saved = useTiers((state) => state.config)
  const slots = useTiers((state) => state.slots)
  const form = useRef<HTMLDivElement>(null)
  const hostIdentity = useHost(state=>`${state.home}\n${state.epoch}`)
  const slotCapabilities = useTiers((state) => state.slotCapabilities)
  const currentSlotCapabilities = hostTiersSource?.identity === hostIdentity ? slotCapabilities : undefined
  const hostCatalog = useHost(state=>state.models)
  const observedMain = useHost(state=>state.snapshot.main)
  const latestPicking = useRef<PickerTarget|null>(null)
  const [search, setSearch] = useState('')
  const [active, setActive] = useState(0)
  const [slotEdits, setSlotEdits] = useState<SlotEdits>({})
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
  const changed =
    Object.keys(slotEdits).length > 0 ||
    JSON.stringify(draft) !== JSON.stringify(saved) ||
    REVIEW_ROLES.some((role) => review[role] !== savedReview[role]) ||
    claudeChange !== null ||
    agyChange !== null
  const hasHost = useHasHost()
  const [applying, setApplying] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  // hobkin's tiers can arrive while the window is open, as when it opens just as the connection does. Until the user
  // changes something it shows them, so Apply never sends back values hobkin no longer holds.
  useEffect(() => {
    if (touched) return
    setDraft(saved)
    setReview(savedReview)
  }, [saved, savedReview, touched])

  // The lead is hobkin's own main model: the host saves it in hobkin's config and the open conversation goes on with
  // it at once. The tiers and review roles that changed go to hobkin in one write, and the tiers put on Claude Code or
  // taken off it go to the host's Claude Code settings. When the host refuses any, its reason shows here and the window
  // stays open on the draft.
  const apply = async () => {
    if (applying || picking) return
    observation.current = null
    setProblem(null)
    if (!hasHost) return applyTiers(draft, review, slotEdits)
    const leadChanged = draft.lead.model !== saved.lead.model || draft.lead.effort !== saved.lead.effort
    const tierChange = tiersChange({ config: saved, review: savedReview }, { config: draft, review })
    const change = Object.keys(slotEdits).length ? { ...tierChange, slots: slotEdits } : tierChange
    const store = useTiers.getState()
    setApplying(true)
    const completed: string[] = []
    let attempting = 'lead'
    try {
      if (leadChanged) {
        const selection = await selectMainModel(draft.lead.model, draft.lead.effort)
        // The lead is hobkin's now, even if the tiers are refused next, so a second Apply does not send it again.
        store.receiveTiers({ config: { ...saved, lead: draft.lead }, review: savedReview, follows, checks, slots, slotCapabilities })
        completed.push(selection.applied ? 'lead saved and applied' : 'lead saved; live application unverified')
        if (!selection.applied) throw Error('The main conversation did not verify the new binding.')
      }
      attempting = 'tiers, slots and reviews'
      if (change) {
        const result = await applyHostTiers(change)
        store.receiveHostTiers(result)
        completed.push(attempting)
        attempting = 'Antigravity child routing'
        for (const tier of TIER_IDS) for (const role of SLOT_ROLES) {
          const selected = slotEdits[tier]?.[role]
          if (selected?.engine !== 'agy') continue
          const routed = result.slots?.[tier][role]
          if (routed?.engine !== 'agy' || !routed.runs || routed.model !== selected.model || routed.effort !== selected.effort) {
            throw Error(`${TIER_INFO[tier].label} ${role === 'read' ? 'Reads' : 'Writes'} did not verify its native Teams profile.`)
          }
        }
      }
      attempting = 'Claude Code tier overrides'
      if (claudeChange) { await applyClaudeTiers(claudeChange); completed.push(attempting) }
      attempting = 'Antigravity tier overrides'
      if (agyChange) { await applyAntigravityTiers(agyChange); completed.push(attempting) }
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
    if (!changed || picking) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Enter' || !event.metaKey || event.defaultPrevented) return
      event.preventDefault()
      void applyLatest.current()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [changed, picking])

  const view = { config: draft, follows, checks, slots, slotCapabilities: currentSlotCapabilities }
  const settingOf = (target: TierTarget): ShownTier =>
    target === 'lead'
      ? { ...draft.lead, follows: null }
      : (shownClaude(claude, target) ?? shownAntigravity(antigravity, target) ?? shownTier(view, target))
  const modelOf = (target: TierTarget) => choices.find((model) => model.id === settingOf(target).model)
  // The card the list is open on: a tier, or one of a tier's subagent slots, written `tier/role`.
  const slotTarget = picking?.includes('/') ? picking.split('/') as [TierId, SlotRole] : null
  const tierTarget = picking && !slotTarget ? picking as TierTarget : null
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
  // Native AGY slot choices are independent of whole-tier Antigravity and require both kinds of evidence.
  const nativeAgy = useMemo(() => agySlotChoices(currentSlotCapabilities?.agy, observedAgyStatus), [currentSlotCapabilities?.agy, observedAgyStatus])
  const slotChoices = useMemo(() => [...models, ...claudeChoices(), ...nativeAgy.models], [models, nativeAgy.models])
  const slotOf = (tier: TierId, role: SlotRole) => shownSlot(view, slotEdits, tier, role, saved)
  const editSlot = (tier: TierId, role: SlotRole, binding: SlotBinding | null) => {
    setSlotEdits((edits) => ({ ...edits, [tier]: { ...edits[tier], [role]: binding } }))
  }
  const pickSlot = (tier: TierId, role: SlotRole, model: ModelChoice) => {
    const result = chooseSlot(model, slotOf(tier, role).effort ?? draft.lead.effort)
    editSlot(tier, role, result.binding)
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

  const offered = slotTarget ? slotChoices : pickerModels
  const found = filterModels(offered, search)
  const openPicker = (target: PickerTarget) => {
    setSearch('')
    const parts = target.includes('/') ? target.split('/') as [TierId, SlotRole] : null
    const tier = target as TierTarget
    const available = parts ? slotChoices : [...models,
      ...(claudeGroup(tier, claudeCode)?.offered ? claudeChoices() : []),
      ...(antigravityGroup(tier, agyState)?.offered ? agyModels : [])]
    const current = parts ? slotModelId(slotOf(...parts)) : settingOf(tier).model
    setActive(Math.max(0, available.findIndex(model=>model.id===current)))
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
    const signature = JSON.stringify([base, picking, draft, review, slotEdits, claudeEdits, agyEdits, applying, problem])
    const identity = {draft:old?.draft ?? crypto.randomUUID(), generation, revision:(old?.revision ?? 0) + Number(old?.signature !== signature), signature, catalog}
    pickerIdentity.current = identity
    observation.current = applying || slotTarget || !hostCatalog || (!hostTiersSource?.hasLead || hostTiersSource.identity !== hostIdentity) ? null : {...base,draft:identity.draft,revision:identity.revision}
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
    <div ref={form} className="flex min-h-0 flex-col">
      <header className="px-8 pt-7 pb-5">
        <Dialog.Title className="text-[24px] leading-tight font-semibold tracking-tight">Models for delegated work</Dialog.Title>
        <Dialog.Description className="mt-1.5 max-w-[60ch] text-[14px] text-muted-foreground">
          hobkin names a tier when it starts an agent, never a model. Each tier is a model and how hard it thinks. pi-extended-teams uses these tiers too.
        </Dialog.Description>
      </header>

      {/* The room between the title and the footer. The cards shrink into it and scroll there, never over the footer:
          a height in percent of this box does not resolve in WebKit, so they are a flex item instead. */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <motion.div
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
                autoFocus={target === (focus ?? 'lead')}
                onPickModel={() => openPicker(target)}
                onEffort={(effort) => chooseEffort(target, effort)}
                onFollow={(again) => follow(target, again)}
                children={target !== 'lead' ? <div className="space-y-2 border-t border-border pt-2">
                  {SLOT_ROLES.every((role) => slotOf(target, role).follows === 'tier') && <p className="text-[11px] text-muted-foreground">Both follow this tier.</p>}
                  {SLOT_ROLES.map((role) => <SlotRow key={role} tier={target} role={role} slot={slotOf(target, role)} models={slotChoices}
                    onPick={() => openPicker(`${target}/${role}`)} onFollow={() => editSlot(target, role, null)}
                    onEffort={(model, effort) => editSlot(target, role, chooseSlot(model, effort).binding)} />)}
                  {SLOT_ROLES.some((role) => slotOf(target, role).engine === 'external') && <p className="text-[11px] text-muted-foreground">Choosing a model moves that slot off its profile; the profile is kept.</p>}
                </div> : null}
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

        <AnimatePresence>
          {picking ? (
            <ModelList
              key={picking}
              target={slotTarget ? slotTarget[0] : picking as TierTarget}
              role={slotTarget?.[1]}
              models={slotTarget ? slotChoices : pickerModels}
              notes={slotTarget ? (hasHost && nativeAgy.note ? [{ group: ANTIGRAVITY, choices: [], note: nativeAgy.note }] : []) : pickerNotes}
              current={slotTarget ? slotModelId(slotOf(...slotTarget)) : settingOf(picking as TierTarget).model}
              onChoose={(model) => {if(latestPicking.current===picking)slotTarget ? pickSlot(...slotTarget, model) : chooseModel(picking as TierTarget, model)}}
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
            hobkin's own model changes at once. Agents and reviews started after this use the tiers; running ones keep theirs.
          </p>
        )}
        <Dialog.Close render={<Button variant="ghost" />}>Cancel</Dialog.Close>
        <Button data-tip-use="tiers" disabled={!changed || applying || picking !== null} onClick={() => void apply()}>
          {applying ? 'Applying' : 'Apply'}
          <Kbd className="bg-foreground/10 text-primary-foreground">⌘↵</Kbd>
        </Button>
      </footer>
    </div>
  )
}

/** A small round choice, as the thinking levels and the review roles' tiers are. `quiet` marks a tier that follows. */
function pillClass(selected: boolean, quiet = false) {
  return cn(
    'h-6 rounded-full px-2 text-[11px] font-medium outline-offset-0',
    'transition-[background-color,color,transform] duration-[160ms] ease-[ease] active:scale-[0.96]',
    selected ? (quiet ? 'bg-surface-2 text-foreground' : 'bg-primary text-primary-foreground') : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
  )
}

interface TierCardProps {
  target: TierTarget
  /** 0 for hobkin, then 1 to 4 for the tiers. Drawn as the bars that fill up. */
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
  const info = lead ? { label: 'hobkin', meantFor: 'The lead. It talks with you and delegates the rest.' } : TIER_INFO[target]
  const following = setting.follows !== null
  const words = whom ? followsWords(whom) : null
  const running = useRunningAgents()
  // A durable hobkin counts only while a turn of its runs on this tier: not while it waits, and not on Claude Code or a custom model.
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

function SlotRow({ tier, role, slot, models, onPick, onFollow, onEffort }: { tier: TierId; role: SlotRole; slot: SlotReport; models: ModelChoice[]; onPick: () => void; onFollow: () => void; onEffort: (model: ModelChoice, effort: Effort) => void }) {
  const label = role === 'read' ? 'Reads' : 'Writes'
  const model = models.find((choice) => choice.id === slotModelId(slot))
  return <section aria-label={`${TIER_INFO[tier].label} ${label}`} className="space-y-1">
    <button type="button" onClick={onPick} className="w-full rounded-xl bg-background p-2 text-left outline-offset-0 hover:bg-surface-2">
      <span className="eyebrow block">{label}</span>
      <span className="flex items-center justify-between gap-1 text-[12px] font-medium"><span className="min-w-0 break-words">{slotName(slot, models)}</span><ChevronRight className="size-3 shrink-0" /></span>
      <span className="block text-[11px] text-muted-foreground">{slot.effort ?? 'Thinking not reported'}{slot.follows ? ` · Follows ${slot.follows === 'read' ? 'Reads' : 'tier'}` : ''}</span>
    </button>
    {model && <div role="radiogroup" aria-label={`Thinking for ${TIER_INFO[tier].label} ${label}`} className="flex flex-wrap gap-1">
      {model.efforts.map((effort) => <button key={effort} type="button" role="radio" aria-checked={slot.effort === effort} className={pillClass(slot.effort === effort, slot.follows !== null)} onClick={() => onEffort(model, effort)}>{effort}</button>)}
    </div>}
    {slot.follows === null && slot.engine !== 'external' && <button type="button" onClick={onFollow} className="text-[11px] text-muted-foreground hover:text-foreground">Follow {role === 'read' ? 'tier' : 'Reads or tier'}</button>}
    {!slot.runs && <p className="text-[11px] leading-snug text-muted-foreground">{slot.needs}</p>}
  </section>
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
  role?: SlotRole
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
function ModelList({ target, role, models, notes, current, onChoose, onBack, search, setSearch, active, setActive }: ModelListProps) {
  const found = useMemo(() => filterModels(models, search), [models, search])
  const at = Math.min(active, Math.max(0, found.length - 1))
  const label = target === 'lead' ? 'hobkin' : `${TIER_INFO[target].label}${role ? role === 'read' ? ' Reads' : ' Writes' : ''}`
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
            placeholder={`Model for ${label}`}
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
