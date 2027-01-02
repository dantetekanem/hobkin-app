import { X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { antigravityChoices, antigravityTiersOf } from '#shared/tiers/antigravity.ts'
import { claudeChoices, claudeTiersOf } from '#shared/tiers/claude-code.ts'
import { ANIMATION_IDLE, inSoundQuietHours } from '#shared/protocol/ui-settings.ts'
import { TIER_IDS, TIER_INFO } from '#shared/tiers/tiers.ts'
import { KEY_LIST } from '@/app/key-list.ts'
import { overlayOpen } from '@/app/key-page.ts'
import { registerShortcutSheet } from '@/app/shortcut-sheet-window.ts'
import { Rise } from '@/app/Reveal.tsx'
import { PAGE_SCROLLER, SCREEN_COLUMN } from '@/app/screen-layout.ts'
import { useStill } from '@/app/still.ts'
import { originOf, setThemeChoice, useTheme, useThemeChoice, type ThemeChoice } from '@/app/theme.ts'
import { useStops } from '@/app/stops.ts'
import { useView } from '@/app/view-store.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { AgentHood } from '@/components/Mark.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { effectiveTier, followsWords } from '@/features/tiers/host-tiers.ts'
import { useModelChoices } from '@/features/tiers/models.ts'
import { modelWords } from '@/features/tiers/tier-models.ts'
import { useTiers } from '@/features/tiers/store.ts'
import { useHost, useModels } from '@/lib/host/hooks.ts'
import { BackupTile } from './BackupTile.tsx'
import { BrowserTile } from './BrowserTile.tsx'
import { CatchUpTile } from './CatchUpTile.tsx'
import { ConferenceRoomTile } from './ConferenceRoomTile.tsx'
import { DreamTile } from './DreamTile.tsx'
import { DirectionsSection } from './DirectionsTile.tsx'
import { ExternalComputeTile } from './ExternalComputeTile.tsx'
import { KeptThemesList } from './KeptThemesList.tsx'
import { registerThemeRequest } from './themes-settings-window.ts'
import { MemorySection } from './MemoryTile.tsx'
import { PetTile } from './PetTile.tsx'
import { ReviewTile } from './ReviewTile.tsx'
import { ShortReportsTile } from './ShortReportsTile.tsx'
import { AntigravityTile } from './AntigravityTile.tsx'
import { useReadAntigravity } from './antigravity-store.ts'
import { ClaudeCodeTile } from './ClaudeCodeTile.tsx'
import { useReadClaudeCode } from './claude-code-store.ts'
import { SubscriptionsTile } from './SubscriptionsTile.tsx'
import { SettingsFinder } from './SettingsFinder.tsx'
import { SettingsSidebar } from './SettingsSidebar.tsx'
import { useSettingsNav } from './settings-nav-store.ts'
import {
  SETTINGS_CATEGORIES,
  blockById,
  categoryForLabel,
  type SettingsBlockId,
  type SettingsCategory,
  type SettingsCategoryId,
} from './settings-registry.ts'
import { searchSettings, type SettingsSearchResult } from './settings-search.ts'
import { useSettingsScrollSpy } from './use-scroll-spy.ts'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { useSettingsFileStatus } from './file-status.ts'
import { useReleaseUpdate } from '@/features/update/release.ts'
import { AboutLine } from './AboutLine.tsx'
import { NotificationsLine } from '@/features/notifications/NotificationsLine.tsx'
import { NerdStats } from './NerdStats.tsx'
import { UpdateModels } from './UpdateModels.tsx'
import { SetupAgainTile } from './SetupAgainTile.tsx'
import { useChat } from '@/features/chat/chat-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { runWork, useWorkUi, useWorkView } from '@/features/work/store.ts'
import { clampAgents, hoodRow } from '@/features/work/agents-at-once.ts'
import { AgentsStepper } from '@/features/work/AgentsStepper.tsx'
import { AGENTS, BUDGET, OPACITY, OPEN_BY_DEFAULT, activeThemeLabel, budgetUse, formatTokens, stepBudget, type ActiveTheme, type BlockKind } from './rules.ts'
import { useSettings, type FontSize, type MessageReveal, type Movement, type SoundStyle, type TypeFace } from './store.ts'
import { ToolName } from './ToolName.tsx'
import { defaultToolColor, TOOL_COLORS, toolColorKey, validToolName } from './tool-colors.ts'
import { usageSwitch, useUsageUpload } from './usage-upload.ts'
import { readWorkingVerbs, verbsOf, WORKING_ACTIONS } from './working-verbs.ts'
import { WorkingVerbsSheet } from './WorkingVerbsSheet.tsx'
import { VoiceTile } from './VoiceTile.tsx'
import { previewSound } from '../sound/index.ts'
import { soundPreviewMessage } from './sound-preview.ts'

/**
 * Settings, organized by topic with a left category rail, live Finder, and continuous scrollable blocks.
 * Non-matching blocks stay mounted (CSS-hidden) during search so async tiles never re-fetch and drafts never reset.
 * This file is the entry the frame mounts. Spec: 020-settings.
 */
export function SettingsScreen() {
  const syncProblem = useSettingsFileStatus((state) => state.problem)
  const closeSettings = useView((view) => view.closeSettings)
  const still = useStill()
  const root = useRef<HTMLDivElement | null>(null)
  const scroller = useRef<HTMLDivElement | null>(null)
  const finderInput = useRef<HTMLInputElement | null>(null)
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const query = useSettingsNav((state) => state.query)
  const activeCategory = useSettingsNav((state) => state.activeCategory)
  const highlightedAnchor = useSettingsNav((state) => state.highlightedAnchor)
  const pendingJump = useSettingsNav((state) => state.pendingJump)
  const setQuery = useSettingsNav((state) => state.setQuery)
  const clearQuery = useSettingsNav((state) => state.clearQuery)
  const setActiveCategory = useSettingsNav((state) => state.setActiveCategory)
  const setExpandHints = useSettingsNav((state) => state.setExpandHints)
  const flashHighlight = useSettingsNav((state) => state.flashHighlight)
  const consumeJump = useSettingsNav((state) => state.consumeJump)

  // Already-hydrated store values indexed by Finder with zero extra host RPCs.
  const tierConfig = useTiers((state) => state.config)
  const specialists = useTiers((state) => state.specialists)
  const { providers } = useModels()
  const keptThemes = useHost((state) => state.themes)
  const customPets = useSettings((state) => state.customPets)
  const toolColors = useSettings((state) => state.toolColors)
  const releaseUpdates = useReleaseUpdate((update) => update.state !== 'disabled')

  const liveValues = useMemo(
    () => ({
      models: [
        tierConfig.lead.model,
        ...(specialists?.mode === 'specialists'
          ? specialists.roles.flatMap((role) => [role.label, ...role.models.map(({ model }) => model)])
          : TIER_IDS.map((tier) => tierConfig.tiers[tier]?.model ?? '')),
      ].filter(Boolean),
      providers: providers.filter((p) => p.connected).map((p) => p.name),
      themes: (keptThemes?.themes ?? []).map((t) => t.name).filter((name): name is string => Boolean(name)),
      pets: customPets.map((p) => p.name),
      toolColors: Object.keys(toolColors),
      releaseUpdates,
    }),
    [tierConfig, specialists, providers, keptThemes, customPets, toolColors, releaseUpdates],
  )

  const search = useMemo(() => searchSettings(query, liveValues), [query, liveValues])

  useEffect(() => {
    setExpandHints({ toolColors: search.expandToolColors, subscriptions: search.expandSubscriptions })
  }, [search.expandToolColors, search.expandSubscriptions, setExpandHints])

  useEffect(() => () => clearTimeout(highlightTimer.current), [])

  const visibleCategories = useMemo<SettingsCategoryId[]>(
    () => SETTINGS_CATEGORIES.filter((cat) => !search.active || search.categoryMatchCounts[cat.id] > 0).map((cat) => cat.id),
    [search.active, search.categoryMatchCounts],
  )

  // Keep activeCategory valid when search narrows out the current one.
  useEffect(() => {
    if (visibleCategories.length > 0 && !visibleCategories.includes(activeCategory)) {
      setActiveCategory(visibleCategories[0]!)
    }
  }, [visibleCategories, activeCategory, setActiveCategory])

  const { lockFor } = useSettingsScrollSpy({
    scrollerRef: scroller,
    visibleCategories,
    onActiveChange: setActiveCategory,
  })

  useStops(root)

  const triggerHighlight = useCallback(
    (anchor: string) => {
      clearTimeout(highlightTimer.current)
      flashHighlight(anchor)
      highlightTimer.current = setTimeout(() => flashHighlight(null), still ? 1200 : 1000)
    },
    [flashHighlight, still],
  )

  const scrollNodeIntoPane = useCallback(
    (node: HTMLElement | null, align: 'top' | 'center' = 'top') => {
      const pane = scroller.current
      if (!pane || !node) return
      const paneRect = pane.getBoundingClientRect()
      const nodeRect = node.getBoundingClientRect()
      const offset =
        align === 'center'
          ? nodeRect.top - paneRect.top - Math.max(0, (paneRect.height - nodeRect.height) / 2)
          : nodeRect.top - paneRect.top - 12
      const targetTop = Math.max(0, pane.scrollTop + offset)
      if (typeof pane.scrollTo === 'function') pane.scrollTo({ top: targetTop, behavior: still ? 'auto' : 'smooth' })
      else pane.scrollTop = targetTop
    },
    [still],
  )

  const handleSelectCategory = useCallback(
    (category: SettingsCategoryId) => {
      setActiveCategory(category)
      lockFor(550)
      const node = scroller.current?.querySelector<HTMLElement>(`[data-settings-category="${category}"]`) ?? null
      scrollNodeIntoPane(node, 'top')
    },
    [lockFor, scrollNodeIntoPane, setActiveCategory],
  )

  const findBlockTarget = useCallback((label: string, subBlockAnchor?: string): HTMLElement | null => {
    const pane = scroller.current
    if (!pane) return null
    if (subBlockAnchor) {
      const bySub = pane.querySelector<HTMLElement>(`[data-settings-subblock="${CSS.escape(subBlockAnchor)}"]`)
      if (bySub) return bySub
      const bySubSection = pane.querySelector<HTMLElement>(`section[aria-label="${CSS.escape(subBlockAnchor)}"]`)
      if (bySubSection) return bySubSection
    }
    return pane.querySelector<HTMLElement>(`section[aria-label="${CSS.escape(label)}"]`)
  }, [])

  const handleSelectBlock = useCallback(
    (category: SettingsCategoryId, label: string, subBlockAnchor?: string) => {
      setActiveCategory(category)
      lockFor(550)
      const target = findBlockTarget(label, subBlockAnchor)
      scrollNodeIntoPane(target, 'top')
      triggerHighlight(subBlockAnchor ?? label)
    },
    [findBlockTarget, lockFor, scrollNodeIntoPane, setActiveCategory, triggerHighlight],
  )

  const handleFocusContent = useCallback((category: SettingsCategoryId) => {
    const region = scroller.current?.querySelector<HTMLElement>(`[data-settings-category="${category}"]`)
    if (!region) return
    const stop = [...region.querySelectorAll<HTMLElement>('[data-stop]')].find(
      (node) => !node.hasAttribute('disabled') && !node.closest('[hidden], .hidden'),
    )
    stop?.focus({ preventScroll: true })
  }, [])

  const handleJumpToFirstMatch = useCallback(() => {
    const firstId = search.orderedBlockIds[0]
    if (!firstId) return
    const block = blockById(firstId)
    setActiveCategory(block.category)
    lockFor(550)
    const section = findBlockTarget(block.label)
    if (!section) return
    scrollNodeIntoPane(section, 'top')
    triggerHighlight(block.label)
    const stop = [...section.querySelectorAll<HTMLElement>('[data-stop]')].find(
      (node) => !node.hasAttribute('disabled') && !node.closest('[hidden], .hidden'),
    )
    ;(stop ?? section).focus({ preventScroll: true })
  }, [findBlockTarget, lockFor, scrollNodeIntoPane, search.orderedBlockIds, setActiveCategory, triggerHighlight])

  // Honor external jump requests (e.g. VoiceOverlay "Open Settings" -> Voice mode).
  useEffect(() => {
    if (!pendingJump) return
    const { label, subBlockAnchor, nonce } = pendingJump
    const frame = requestAnimationFrame(() => {
      setActiveCategory(categoryForLabel(label))
      lockFor(550)
      const target = findBlockTarget(label, subBlockAnchor)
      scrollNodeIntoPane(target, 'center')
      triggerHighlight(subBlockAnchor ?? label)
      consumeJump(nonce)
    })
    return () => cancelAnimationFrame(frame)
  }, [pendingJump, consumeJump, findBlockTarget, lockFor, scrollNodeIntoPane, setActiveCategory, triggerHighlight])

  // Cmd+F and `/` focus Settings Finder without interfering with dialogs or text inputs.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (useView.getState().screen !== 'settings') return
      if (useView.getState().spotlight || useView.getState().veil !== null || overlayOpen(document)) return
      const isCmdF = (event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f'
      const activeEl = document.activeElement
      const typing = Boolean(activeEl?.matches('input, textarea, select, [contenteditable="true"]'))
      const isSlash = !event.metaKey && !event.ctrlKey && !event.altKey && event.key === '/' && !typing
      if (!isCmdF && !isSlash) return
      event.preventDefault()
      event.stopPropagation()
      finderInput.current?.focus({ preventScroll: true })
      finderInput.current?.select()
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  const categoryVisible = (id: SettingsCategoryId) => !search.active || search.categoryMatchCounts[id] > 0

  return (
    <div
      ref={root}
      data-settings-root=""
      tabIndex={-1}
      className="flex h-full flex-col pt-(--page-top) outline-none"
    >
      <div className={`shrink-0 px-6 pb-3 ${SCREEN_COLUMN}`}>
        <SettingsFinder
          inputRef={finderInput}
          query={query}
          totalMatchedBlocks={search.totalMatchedBlocks}
          totalMatchedCategories={search.totalMatchedCategories}
          onQueryChange={setQuery}
          onClear={clearQuery}
          onJumpToFirstMatch={handleJumpToFirstMatch}
        />
      </div>

      <div
        className={`grid min-h-0 flex-1 grid-cols-[224px_minmax(0,1fr)] gap-6 px-6 @max-[860px]:grid-cols-1 @max-[860px]:grid-rows-[auto_minmax(0,1fr)] @max-[860px]:gap-3 ${SCREEN_COLUMN}`}
      >
        <SettingsSidebar
          activeCategory={activeCategory}
          search={search}
          still={still}
          onSelectCategory={handleSelectCategory}
          onSelectBlock={handleSelectBlock}
          onFocusContent={handleFocusContent}
        />

        <div
          ref={scroller}
          id="settings-content"
          data-settings-scroller=""
          className={`${PAGE_SCROLLER} scroll-quiet min-h-0 overflow-y-auto pr-1 pb-10`}
        >
          {search.active && search.totalMatchedBlocks === 0 ? (
            <div
              data-settings-empty=""
              className="flex flex-col items-center justify-center gap-3 rounded-3xl bg-background px-6 py-14 text-center"
            >
              <p className="font-heading text-[18px] font-semibold">No settings match “{search.query}”</p>
              <p className="max-w-[44ch] text-[13px] text-muted-foreground">
                Try theme, models, microphone, backup, or shortcuts. Looking for a project, routine, or report? Press <Kbd>⌘K</Kbd>.
              </p>
              <Button type="button" variant="outline" size="sm" onClick={clearQuery}>
                Clear search
              </Button>
            </div>
          ) : null}

          <div className="flex flex-col gap-8">
            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[0]!} visible={categoryVisible('appearance')}>
              <SettingBlockSlot blockId="day-and-night" search={search} highlightedAnchor={highlightedAnchor}>
                <DayAndNight />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="type" search={search} highlightedAnchor={highlightedAnchor}>
                <TypeTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="background-opacity" search={search} highlightedAnchor={highlightedAnchor}>
                <OpacityTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="pet" search={search} highlightedAnchor={highlightedAnchor}>
                <PetTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="movement" search={search} highlightedAnchor={highlightedAnchor}>
                <MovementTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="system-monitor" search={search} highlightedAnchor={highlightedAnchor}>
                <SystemMonitorTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[1]!} visible={categoryVisible('models')}>
              <SettingBlockSlot blockId="models" search={search} highlightedAnchor={highlightedAnchor}>
                <Models />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="subscriptions" search={search} highlightedAnchor={highlightedAnchor}>
                <SubscriptionsTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="agent-providers" search={search} highlightedAnchor={highlightedAnchor}>
                <Tile name="Agent providers" value="Where agents run" className="col-span-full">
                  <p className="text-[13px] text-muted-foreground">Choose where work, delegated jobs and routines run. The chat stays on Pi.</p>
                  <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,21rem),1fr))] gap-3">
                    <ClaudeCodeTile />
                    <AntigravityTile />
                  </div>
                </Tile>
              </SettingBlockSlot>
              <SettingBlockSlot blockId="daily-budget" search={search} highlightedAnchor={highlightedAnchor}>
                <DailyBudget />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[2]!} visible={categoryVisible('agents')}>
              <SettingBlockSlot blockId="agents-at-once" search={search} highlightedAnchor={highlightedAnchor}>
                <AgentsAtOnce />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="external-compute" search={search} highlightedAnchor={highlightedAnchor}>
                <ExternalComputeTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="browser" search={search} highlightedAnchor={highlightedAnchor}>
                <BrowserTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="integrations" search={search} highlightedAnchor={highlightedAnchor}>
                <IntegrationsTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[3]!} visible={categoryVisible('personalization')}>
              <SettingBlockSlot blockId="personalization" search={search} highlightedAnchor={highlightedAnchor}>
                <Tile name="Personalization" value="Directions and memory" className="col-span-full">
                  <div className="grid gap-5 @min-[820px]:grid-cols-2">
                    <DirectionsSection />
                    <MemorySection />
                  </div>
                </Tile>
              </SettingBlockSlot>
              <SettingBlockSlot blockId="dreaming" search={search} highlightedAnchor={highlightedAnchor}>
                <DreamTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[4]!} visible={categoryVisible('reports')}>
              <SettingBlockSlot blockId="reviews" search={search} highlightedAnchor={highlightedAnchor}>
                <ReviewTile />
              </SettingBlockSlot>
              <div className="grid grid-cols-1 gap-3 @min-[960px]:grid-cols-2">
                <SettingBlockSlot blockId="short-reports" search={search} highlightedAnchor={highlightedAnchor}>
                  <ShortReportsTile />
                </SettingBlockSlot>
                <SettingBlockSlot blockId="catch-up" search={search} highlightedAnchor={highlightedAnchor}>
                  <CatchUpTile />
                </SettingBlockSlot>
              </div>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[5]!} visible={categoryVisible('interface')}>
              <div className="grid grid-cols-1 gap-3 @min-[960px]:grid-cols-2">
                <SettingBlockSlot blockId="message-rendering" search={search} highlightedAnchor={highlightedAnchor}>
                  <MessageRevealTile />
                </SettingBlockSlot>
                <SettingBlockSlot blockId="working-verbs" search={search} highlightedAnchor={highlightedAnchor}>
                  <WorkingVerbsTile />
                </SettingBlockSlot>
              </div>
              <SettingBlockSlot blockId="open-by-default" search={search} highlightedAnchor={highlightedAnchor}>
                <OpenBlocksTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="keys" search={search} highlightedAnchor={highlightedAnchor}>
                <Keys />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[6]!} visible={categoryVisible('audio')}>
              <SettingBlockSlot blockId="sound" search={search} highlightedAnchor={highlightedAnchor}>
                <SoundTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="voice-mode" search={search} highlightedAnchor={highlightedAnchor}>
                <VoiceTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[7]!} visible={categoryVisible('system')}>
              <SettingBlockSlot blockId="what-leaves" search={search} highlightedAnchor={highlightedAnchor}>
                <WhatLeaves />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="backup" search={search} highlightedAnchor={highlightedAnchor}>
                <BackupTile />
              </SettingBlockSlot>
              <SettingBlockSlot blockId="setup" search={search} highlightedAnchor={highlightedAnchor}>
                <SetupAgainTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>

            <SettingsCategoryRegion category={SETTINGS_CATEGORIES[8]!} visible={categoryVisible('experimental')}>
              <SettingBlockSlot blockId="conference-room" search={search} highlightedAnchor={highlightedAnchor}>
                <ConferenceRoomTile />
              </SettingBlockSlot>
            </SettingsCategoryRegion>
          </div>

          <NotificationsLine className="mx-auto mt-6 max-w-[60ch] text-center text-[13px] text-muted-foreground" />
          {syncProblem && (
            <p role="status" className="mx-auto mt-3 max-w-[60ch] text-center text-[13px] text-muted-foreground">
              Could not sync preferences: {syncProblem}
            </p>
          )}
          <AboutLine />
        </div>
      </div>

      <section aria-label="Nerd stats" className="absolute top-5 right-16 z-10">
        <NerdStats />
      </section>
      {/* Last in the walk, and in the corner for the mouse. Escape does the same from anywhere in Settings. */}
      <Button variant="ghost" size="icon" aria-label="Close settings" data-stop="" onClick={closeSettings} className="absolute top-5 right-5 z-10">
        <X />
      </Button>
    </div>
  )
}

function SettingsCategoryRegion({
  category,
  visible,
  children,
}: {
  category: SettingsCategory
  visible: boolean
  children: ReactNode
}) {
  return (
    <div
      data-settings-category={category.id}
      role="region"
      aria-labelledby={`settings-cat-${category.id}`}
      className={cn('flex scroll-mt-3 flex-col gap-3', !visible && 'hidden')}
    >
      <header className="flex flex-col gap-0.5 px-1">
        <h2 id={`settings-cat-${category.id}`} className="font-heading text-[15px] font-semibold tracking-[-0.015em] text-foreground">
          {category.label}
        </h2>
        <p className="text-[12.5px] text-muted-foreground">{category.subtitle}</p>
      </header>
      <div className="flex flex-col gap-3">{children}</div>
    </div>
  )
}

function SettingBlockSlot({
  blockId,
  search,
  highlightedAnchor,
  children,
}: {
  blockId: SettingsBlockId
  search: SettingsSearchResult
  highlightedAnchor: string | null
  children: ReactNode
}) {
  const block = blockById(blockId)
  const matched = !search.active || search.matchedBlockIds.has(blockId)
  const reasons = search.active ? (search.matchedReasons.get(blockId) ?? []) : []
  const highlighted =
    highlightedAnchor !== null &&
    (highlightedAnchor === block.label ||
      (block.subBlocks?.some((sub) => sub.anchor === highlightedAnchor) ?? false))

  return (
    <div
      data-settings-block={blockId}
      className={cn(
        'flex flex-col gap-1.5 rounded-3xl transition-shadow duration-300',
        !matched && 'hidden',
        highlighted && 'ring-2 ring-primary/50',
      )}
    >
      {reasons.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 px-2 pt-0.5">
          <span className="text-[11px] font-medium text-muted-foreground">Matches:</span>
          {reasons.map((reason) => (
            <span
              key={reason}
              className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-foreground"
            >
              {reason}
            </span>
          ))}
        </div>
      ) : null}
      {children}
    </div>
  )
}

export function Tile({ name, value, className, children }: { name: string; value: ReactNode; className?: string; children: ReactNode }) {
  return (
    <Rise className={className}>
      <section aria-label={name} tabIndex={-1} data-part="card" className="flex h-full flex-col gap-3 rounded-3xl bg-background p-5">
        <header>
          <h2 className="eyebrow">{name}</h2>
          <p className="mt-1 font-heading text-[20px] leading-tight font-semibold tracking-[-0.022em]">{value}</p>
        </header>
        {children}
      </section>
    </Rise>
  )
}

/** One provider's controls in the shared settings card. Long option lists wrap within their column. */
export function AgentProviderSection({ name, value, children }: { name: string; value: string; children: ReactNode }) {
  return (
    <section aria-label={name} tabIndex={-1} className="flex min-w-0 flex-col gap-3 rounded-2xl bg-surface p-4 [&_[role=radiogroup]]:max-w-full [&_[role=radiogroup]]:flex-wrap">
      <header>
        <h3 className="font-heading text-[16px] font-semibold">{name}</h3>
        <p className="text-[13px] text-muted-foreground">{value}</p>
      </header>
      {children}
    </section>
  )
}

/** A row of choices. Left and Right move between them, as in any radio group. */
export function Choice<Value extends string>({
  label,
  value,
  options,
  onChoose,
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  onChoose: (value: Value, element: HTMLElement) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex w-fit rounded-full bg-tone-1 p-0.5"
      onKeyDown={(event) => {
        // Left and Right change the choice. Up and Down are left for walking between controls.
        const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!delta) return
        const next = options[(options.findIndex((option) => option.value === value) + delta + options.length) % options.length]!
        const button = event.currentTarget.querySelector<HTMLElement>(`[data-value="${next.value}"]`)
        button?.focus()
        if (button) onChoose(next.value, button)
        event.preventDefault()
      }}
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-value={option.value}
            // The chosen one is this group's stop in the walk.
            data-stop={selected ? '' : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={(event) => onChoose(option.value, event.currentTarget)}
            className={cn(
              'relative h-8 rounded-full px-3.5 text-[13px] font-medium whitespace-nowrap outline-offset-0',
              'transition-colors duration-[160ms] ease-[ease]',
              selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {selected ? <motion.span layoutId={`choice-${label}`} className="absolute inset-0 rounded-full bg-surface-2" transition={spring.pill} /> : null}
            <span className="relative">{option.label}</span>
          </button>
        )
      })}
    </div>
  )
}

const THEMES: readonly { value: ThemeChoice; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'Follow the Mac' },
  { value: 'northern-lights', label: 'Northern lights' },
  { value: 'custom', label: 'Custom' },
]

function DayAndNight() {
  const choice = useThemeChoice()
  const theme = useTheme()
  const themeName = useSettings((state) => state.themeName)
  const dark = theme === 'dark'
  const active: ActiveTheme = choice === 'custom' ? { kind: 'custom', name: themeName } : { kind: choice }

  return (
    <Tile
      name="Day and night"
      value={activeThemeLabel(active, theme)}
      className="col-span-4 row-span-2 @max-[820px]:col-span-2"
    >
      <div className="relative min-h-[150px] flex-1 overflow-hidden rounded-2xl bg-tone-2">
        <svg viewBox="0 0 560 220" preserveAspectRatio="xMidYMax slice" className="absolute inset-0 size-full" aria-hidden="true">
          {/* The sun sets behind the hills and the moon rises, on the same arc. */}
          <motion.circle r="26" fill="var(--hb-sun)" initial={false} animate={{ cx: dark ? 520 : 400, cy: dark ? 250 : 64 }} transition={spring.screen} />
          <motion.g initial={false} animate={{ opacity: dark ? 1 : 0, y: dark ? 0 : 90 }} transition={spring.screen}>
            <path d="M178 40 a30 30 0 1 0 26 44 a24 24 0 0 1 -26 -44 Z" fill="var(--hb-text)" />
            {[
              [70, 52, 2.4],
              [118, 96, 1.8],
              [282, 34, 2.2],
              [344, 88, 1.6],
              [452, 46, 2],
              [506, 104, 1.6],
            ].map(([cx, cy, r]) => (
              <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} fill="var(--hb-text)" opacity="0.7" />
            ))}
          </motion.g>
          <path d="M0 150 Q90 96 180 132 T360 120 T560 138 V220 H0 Z" fill="var(--hb-ridge-0)" />
          <path d="M0 172 Q120 122 230 158 T430 146 T560 164 V220 H0 Z" fill="var(--hb-ridge-1)" />
          <path d="M0 190 Q100 158 210 182 T420 176 T560 190 V220 H0 Z" fill="var(--hb-ridge-2)" />
          <path d="M0 206 Q140 184 280 202 T560 204 V220 H0 Z" fill="var(--hb-ridge-3)" />
        </svg>
        <div className="absolute right-6 bottom-1">
          <Hob mood={dark ? 'sleepy' : 'idle'} size={84} stage="var(--hb-ridge-3)" />
        </div>
      </div>
      <Choice label="Theme" value={choice} options={THEMES} onChoose={(value, element) => setThemeChoice(value, originOf(element))} />
      {choice === 'custom' ? <CustomColors /> : null}
      <ToolColorSettings />
    </Tile>
  )
}

function ToolColorSettings() {
  const theme = useTheme()
  const colors = useSettings(state => state.toolColors)
  const setColor = useSettings(state => state.setToolColor)
  const resetColor = useSettings(state => state.resetToolColor)
  const resetAll = useSettings(state => state.resetToolColors)
  const autoExpand = useSettingsNav((state) => state.expandToolColors)
  const detailsRef = useRef<HTMLDetailsElement | null>(null)
  const [name, setName] = useState('')
  const key = toolColorKey(name)
  const names = Array.from(new Set([...Object.keys(TOOL_COLORS), ...Object.keys(colors)]))

  useEffect(() => {
    if (autoExpand && detailsRef.current) detailsRef.current.open = true
  }, [autoExpand])

  return (
    <details ref={detailsRef} data-color-verbs-editor="" data-settings-subblock="tool-colors" className="rounded-2xl bg-tone-1 px-3 py-2">
      <summary data-stop="" className="cursor-pointer text-[13px] font-medium">Tool name colors</summary>
      <p className="mt-2 text-[12px] text-muted-foreground">Choose how tool names appear in activity. Defaults follow the light or dark theme; your overrides stay across themes.</p>
      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 @max-[520px]:grid-cols-1">
        {names.map(tool => {
          const custom = Object.hasOwn(colors, tool)
          return (
            <div key={tool} className="flex min-w-0 items-center gap-2 text-[12px]">
              <label className="flex min-w-0 flex-1 items-center gap-2">
                <input type="color" data-stop="" data-color-verbs-control="tool-color" data-color-verbs-tool={tool} aria-label={`Color for ${tool}`} value={custom ? colors[tool] : defaultToolColor(tool, theme)} onChange={event => setColor(tool, event.target.value)} className="h-7 w-9 shrink-0 cursor-pointer rounded-md" />
                <ToolName name={tool} className="truncate font-medium" />
              </label>
              {custom && <Button type="button" variant="ghost" size="sm" data-stop="" data-color-verbs-control="tool-reset" data-color-verbs-tool={tool} aria-label={`Reset color for ${tool}`} onClick={() => resetColor(tool)}>Reset</Button>}
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input data-stop="" data-color-verbs-control="tool-name" aria-label="Other tool name" placeholder="Other tool name" value={name} onChange={event => setName(event.target.value)} className="min-w-0 flex-1 rounded-lg bg-background px-2 py-1.5 text-[13px]" />
        <Button type="button" size="sm" variant="outline" data-stop="" disabled={!validToolName(key) || names.includes(key)} onClick={() => { setColor(key, defaultToolColor(key, theme)); setName('') }}>Add tool</Button>
        <Button type="button" size="sm" variant="ghost" data-stop="" data-color-verbs-control="tool-reset-all" disabled={!Object.keys(colors).length} onClick={resetAll}>Reset all colors</Button>
      </div>
    </details>
  )
}

/**
 * The themes Hobkin made, to put one back on, and a request for a new one. The request goes to main Hobkin as a chat
 * message the user sent. The composer's draft stays as it is.
 */
function CustomColors() {
  const sending = useSettings((state) => state.themeSending)
  const note = useSettings((state) => state.themeNote)
  const [text, setText] = useState('')
  const request = useRef<HTMLInputElement>(null)
  const draft = useRef(text)
  useLayoutEffect(() => { draft.current = text }, [text])
  useLayoutEffect(() => {
    const node = request.current
    if (!node) return
    return registerThemeRequest(node, value => {
      if (draft.current || node.value || useSettings.getState().themeSending) return false
      draft.current = value
      setText(value)
      return true
    })
  }, [])

  const send = async () => {
    const asked = text
    const sent = await useSettings.getState().ask(asked, useChat, hostStore)

    // Once Hobkin has it the field empties, unless something new was typed meanwhile.
    if (sent) setText((current) => (current === asked ? '' : current))
  }

  return (
    <div className="flex flex-col gap-4">
      <KeptThemesList />
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        <label htmlFor="custom-theme-request" className="text-[12px] font-medium">Ask Hobkin for a new theme</label>
        <div className="flex gap-2">
          <input
            id="custom-theme-request"
            ref={request}
            aria-describedby="custom-theme-status"
            data-stop=""
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
            placeholder="An old green terminal, square and glowing"
            className="min-w-0 flex-1 rounded-xl border border-border-strong bg-tone-1 px-3 py-2 text-[13px]"
          />
          <Button type="submit" disabled={sending || !text.trim()}>{sending ? 'Sending…' : 'Send'}</Button>
        </div>
        <p id="custom-theme-status" role="status" className="text-[12px] text-muted-foreground">
          {note ?? 'Describe the look: colors, fonts, corners, borders, buttons, a backdrop image. Hobkin keeps the text readable.'}
        </p>
      </form>
    </div>
  )
}

function OpacityTile() {
  const opacity = useSettings((state) => state.backgroundOpacity)
  const setOpacity = useSettings((state) => state.setBackgroundOpacity)
  const changeOpacity = useSettings((state) => state.changeBackgroundOpacity)
  const track = useRef<HTMLDivElement | null>(null)
  const words = opacity >= OPACITY.max ? 'Solid' : `${Math.round(opacity * 100)}%`
  const share = (opacity - OPACITY.min) / (OPACITY.max - OPACITY.min)

  const setFromPointer = (clientX: number) => {
    const box = track.current?.getBoundingClientRect()
    if (box) setOpacity(OPACITY.min + ((clientX - box.left) / box.width) * (OPACITY.max - OPACITY.min))
  }

  return (
    <Tile name="Background opacity" value={words} className="col-span-6 @max-[820px]:col-span-2">
      <div className="flex flex-1 items-center gap-5 @max-[560px]:flex-col @max-[560px]:items-stretch">
        {/* Hills behind a card: the card lets them through, and its lines of text stay solid. */}
        <div aria-hidden="true" className="relative h-[84px] w-[200px] shrink-0 overflow-hidden rounded-2xl">
          <svg viewBox="0 0 200 84" preserveAspectRatio="none" className="absolute inset-0 size-full">
            <path d="M0 34 Q50 12 100 30 T200 26 V84 H0 Z" fill="var(--hb-ridge-1)" />
            <path d="M0 58 Q60 38 120 54 T200 52 V84 H0 Z" fill="var(--hb-ridge-3)" />
          </svg>
          <div className="absolute inset-x-5 inset-y-3.5 flex flex-col justify-center gap-1.5 rounded-xl bg-surface px-3">
            <span className="h-1.5 w-3/4 rounded-full bg-foreground" />
            <span className="h-1.5 w-1/2 rounded-full bg-muted-foreground" />
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div
            ref={track}
            role="slider"
            aria-label="Background opacity"
            aria-valuemin={OPACITY.min}
            aria-valuemax={OPACITY.max}
            aria-valuenow={opacity}
            aria-valuetext={words}
            tabIndex={0}
            data-stop=""
            className="relative h-9 cursor-ew-resize touch-none rounded-full bg-tone-1 outline-offset-2"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              setFromPointer(event.clientX)
            }}
            onPointerMove={(event) => {
              if (event.buttons === 1) setFromPointer(event.clientX)
            }}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') changeOpacity(1)
              else if (event.key === 'ArrowLeft') changeOpacity(-1)
              else return
              event.preventDefault()
            }}
          >
            <div className="absolute inset-0 overflow-hidden rounded-full">
              <motion.div
                className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-primary"
                initial={false}
                animate={{ transform: `scaleX(${0.06 + share * 0.94})` }}
                transition={spring.follow}
              />
            </div>
          </div>
          <p className="text-[12px] text-muted-foreground">Backgrounds and cards fade to this. Text, icons and the focus ring stay solid.</p>
        </div>
      </div>
    </Tile>
  )
}

const HUES = [262, 200, 86, 20, 320, 150, 40, 290]

/** A hood, and the count past eight, rise into the row and sink out of it. */
const IN_THE_ROW = {
  initial: { opacity: 0, transform: 'translateY(18px) scale(0.5)' },
  animate: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive },
  exit: { opacity: 0, transform: 'translateY(14px) scale(0.6)', transition: { duration: 0.16 } },
}

/**
 * Work mode's agents at once. With a host it is Hobkin's own number, saved through `work.agents` as the Work screen
 * saves it, with Hobkin's reason when it runs fewer. With none it is the window's number, which the sample agents follow.
 */
function AgentsAtOnce() {
  const { work, live } = useWorkView()
  const localAgents = useSettings((state) => state.agents)
  const setLocalAgents = useSettings((state) => state.setAgents)
  const said = useWorkUi((state) => state.said['agents'])
  const [draft, setDraft] = useState<number | null>(null)
  const most = work?.maxAgents ?? AGENTS.max
  const agents = clampAgents(live && work ? work.agentsAllowed : localAgents, most)
  const shown = draft ?? agents
  const { hoods, more } = hoodRow(shown)
  const refused = said?.tone === 'refused' ? said.text : null
  const held = live ? (work?.agentsHeld ?? null) : null
  const line = refused ?? held

  const save = (next: number) => {
    setLocalAgents(next)
    if (work) return runWork({ do: 'agents', agents: next }, { live, place: 'agents' })
  }

  return (
    <Tile name="Agents at once" value={shown === 1 ? '1 agent' : `${shown} agents`} className="col-span-2">
      <div className="flex min-h-[44px] flex-1 flex-wrap items-end gap-1">
        <AnimatePresence initial={false} mode="popLayout">
          {HUES.slice(0, hoods).map((hue) => (
            <motion.span key={hue} layout {...IN_THE_ROW}>
              <AgentHood hue={hue} size={30} working />
            </motion.span>
          ))}
          {more ? (
            <motion.span
              key="more"
              layout
              {...IN_THE_ROW}
              className="grid size-[30px] place-items-center rounded-full bg-tone-1 text-[11px] font-semibold tabular-nums text-muted-foreground"
              aria-label={`${more} more`}
            >
              +{more}
            </motion.span>
          ) : null}
        </AnimatePresence>
      </div>
      <div className="flex items-center gap-3">
        <AgentsStepper label="Agents at once" value={agents} most={most} onSave={save} onDraft={setDraft} />
        {line ? (
          <p title={line} className={cn('line-clamp-2 min-w-0 text-[12px] leading-[15px]', refused ? 'text-destructive' : 'text-muted-foreground')}>
            {line}
          </p>
        ) : null}
      </div>
    </Tile>
  )
}

function Models() {
  const config = useTiers((state) => state.config)
  const follows = useTiers((state) => state.follows)
  const checks = useTiers((state) => state.checks)
  const specialists = useTiers((state) => state.specialists)
  const models = useModelChoices()
  const openTiers = useTiers((state) => state.openTiers)
  // The tiers that run on Claude Code or Antigravity, once the host has said.
  const claude = claudeTiersOf(useReadClaudeCode()?.settings) ?? {}
  const agy = useReadAntigravity()
  const antigravity = antigravityTiersOf(agy?.settings) ?? {}
  const antigravityModels = agy?.status.models ?? []
  const roles = specialists?.mode === 'specialists' ? specialists.roles : null
  const named = roles ? [...models, ...claudeChoices(), ...antigravityChoices(antigravityModels)] : models
  const main = { model: models.find(({ id }) => id === config.lead.model)?.name ?? config.lead.model, effort: config.lead.effort, follows: null }
  // A specialist shows the model it prefers, and how many others it can use.
  const rows = roles ? [
    { id: 'main', label: 'Main chat', ...main },
    ...roles.flatMap(({ id, label, models: [first, ...others] }) => first
      ? [{ id: `role-${id}`, label, model: `${modelWords(first, named).name}${others.length ? ` +${others.length}` : ''}`, effort: first.effort === 'default' ? null : first.effort, follows: null }]
      : []),
  ] : [
    { id: 'main', label: 'Hobkin', ...main },
    ...TIER_IDS.map((tier) => ({ id: tier, label: TIER_INFO[tier].label, ...effectiveTier({ config, follows, checks }, tier, claude, models, antigravity, antigravityModels) })),
  ]

  return (
    <Tile name="Models" value={roles ? 'The main chat and your specialists' : 'The lead and four tiers'} className="col-span-2">
      <ul className="flex flex-1 flex-col gap-1.5 text-[12px]">
        {rows.map((row) => (
          <li key={row.id} className="flex items-center gap-2">
            <span className={cn('shrink-0 font-semibold', roles ? 'w-28 truncate' : 'w-11')} title={roles ? row.label : undefined}>{row.label}</span>
            <span className={cn('min-w-0 flex-1 truncate', row.follows && 'text-muted-foreground')}>{row.follows ? followsWords(row.follows).follows : row.model}</span>
            <span className="shrink-0 text-muted-foreground">{row.effort}</span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-start gap-2">
        <Button variant="outline" data-stop="" onClick={() => openTiers()}>
          Change models
        </Button>
        <UpdateModels />
      </div>
    </Tile>
  )
}

/**
 * Work mode's day, from Hobkin's own status: the limit it keeps, what it has spent, and the stop when the day is used up.
 * Moving the bar saves the limit where work mode reads it, as `hobkin work tokens` does.
 */
function DailyBudget() {
  const { work, live } = useWorkView()
  const localTokens = useSettings((state) => state.dailyTokens)
  const setLocalTokens = useSettings((state) => state.setDailyTokens)
  const [draft, setDraft] = useState<number | null>(null)
  const track = useRef<HTMLDivElement | null>(null)
  const said = useWorkUi((state) => state.said['tokens'])
  const dailyTokens = draft ?? work?.dailyTokens ?? localTokens
  const use = budgetUse(work?.tokensToday ?? null, dailyTokens)
  const onScale = (tokens: number) => `${Math.min(100, Math.max(0, (tokens / BUDGET.max) * 100))}%`

  const save = (tokens: number) => {
    setLocalTokens(tokens)
    if (!work) return setDraft(null)
    void runWork({ do: 'tokens', tokens }, { live, place: 'tokens' }).finally(() => setDraft(null))
  }
  const fromPointer = (clientX: number) => {
    const box = track.current?.getBoundingClientRect()
    return box ? stepBudget(((clientX - box.left) / box.width) * BUDGET.max, 0) : null
  }

  return (
    <Tile name="Daily budget" value={`${formatTokens(dailyTokens)} tokens a day`} className="col-span-6 @max-[820px]:col-span-2">
      <div
        ref={track}
        role="slider"
        aria-label="Daily budget in tokens"
        aria-valuemin={BUDGET.min}
        aria-valuemax={BUDGET.max}
        aria-valuenow={dailyTokens}
        aria-valuetext={`${formatTokens(dailyTokens)} tokens a day`}
        tabIndex={0}
        data-stop=""
        className="relative mt-auto h-9 cursor-ew-resize touch-none rounded-full bg-tone-1 outline-offset-2"
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId)
          setDraft(fromPointer(event.clientX))
        }}
        onPointerMove={(event) => {
          if (event.buttons === 1) setDraft(fromPointer(event.clientX))
        }}
        onPointerUp={(event) => {
          const tokens = fromPointer(event.clientX)
          if (tokens !== null) save(tokens)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowRight') save(stepBudget(dailyTokens, 1))
          else if (event.key === 'ArrowLeft') save(stepBudget(dailyTokens, -1))
          else return
          event.preventDefault()
        }}
      >
        <div className="absolute inset-0 overflow-hidden rounded-full">
          {/* The budget, and over it what the day has used on the same scale: where they meet, the day is used up. */}
          <motion.div
            className="absolute inset-y-0 left-0 w-full origin-left rounded-full bg-primary"
            initial={false}
            animate={{ transform: `scaleX(${Math.min(1, dailyTokens / BUDGET.max)})` }}
            transition={spring.follow}
          />
          {use && (
            <div
              className={cn('absolute inset-y-0 left-0 rounded-full', use.reached ? 'bg-destructive/60' : 'bg-foreground/25')}
              style={{ width: onScale(Math.min(work?.tokensToday ?? 0, dailyTokens)) }}
            />
          )}
        </div>
      </div>
      <p className="text-[12px] text-muted-foreground">{use ? use.line : 'Usage unavailable: Hobkin has not reported today yet.'}</p>
      {said?.tone === 'refused' ? <p className="text-[12px] text-destructive">{said.text}</p> : null}
    </Tile>
  )
}

/** The way into Integrations. The services themselves live on their own screen (023-integrations). */
function IntegrationsTile() {
  const toggleIntegrations = useView((view) => view.toggleIntegrations)
  // Pi's skills and extensions have pages of their own beside it, under Settings (039-skills-and-extensions).
  const togglePage = useView((view) => view.togglePage)

  return (
    <Tile name="Integrations" value="What Hobkin can reach" className="col-span-6 @max-[820px]:col-span-2">
      <div className="flex flex-1 items-center justify-between gap-4 @max-[820px]:flex-col @max-[820px]:items-start">
        <p className="max-w-[60ch] text-[13px] text-muted-foreground">
          GitHub and the MCP servers in Pi's configuration. Routines and agents use them through Pi.
        </p>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button variant="outline" className="shrink-0" data-stop="" data-opens="integrations" onClick={toggleIntegrations}>
            Open integrations
            <Kbd>⌘I</Kbd>
          </Button>
          <Button variant="outline" className="shrink-0" data-stop="" data-opens="skills" onClick={() => togglePage('skills')}>
            Skills
          </Button>
          <Button variant="outline" className="shrink-0" data-stop="" data-opens="extensions" onClick={() => togglePage('extensions')}>
            Pi extensions
          </Button>
        </div>
      </div>
    </Tile>
  )
}

const FACES: readonly { value: TypeFace; label: string }[] = [
  { value: 'space-grotesk', label: 'Space Grotesk' },
  { value: 'inter', label: 'Inter' },
  { value: 'geist', label: 'Geist' },
  { value: 'dm-sans', label: 'DM Sans' },
  { value: 'figtree', label: 'Figtree' },
]

const FONT_SIZES: readonly { value: FontSize; label: string }[] = [
  { value: 'small', label: 'Small' },
  { value: 'default', label: 'Default' },
  { value: 'large', label: 'Large' },
  { value: 'extra-large', label: 'Extra large' },
]

function TypeTile() {
  const typeFace = useSettings((state) => state.typeFace)
  const fontSize = useSettings((state) => state.fontSize)
  const setFontSize = useSettings((state) => state.setFontSize)
  const setTypeFace = useSettings((state) => state.setTypeFace)
  // A custom theme with fonts of its own shows them instead while it is on (084-theme-styles).
  const themeSetsFonts = useSettings((state) => {
    const type = state.themeStyle?.type
    return state.customTheme && Boolean(type?.font || type?.headingFont)
  })

  return (
    <Tile name="Type" value={FACES.find((face) => face.value === typeFace)!.label} className="col-span-6 @max-[820px]:col-span-2">
      <div className="flex flex-1 flex-col gap-1">
        <p className="text-[15px] leading-relaxed">
          Two things finished overnight. The login redirect fix is on its branch with 14 passing tests, ready for you to review.
        </p>
        <p className="text-[12px] text-muted-foreground">Yesterday · 42 messages · storefront · 4 queued, 2 waiting on you</p>
      </div>
      <p className="text-[12px] text-muted-foreground">
        {themeSetsFonts
          ? 'The custom theme on now sets its own fonts. This face comes back with Light, Dark or Follow the Mac.'
          : 'This is the face for reading. Headings, the menu and the wordmark stay in Space Grotesk.'}
      </p>
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
        <div className="flex flex-col items-start gap-2">
          <span className="text-[12px] text-muted-foreground">Font face</span>
          <Choice label="Text face" value={typeFace} options={FACES} onChoose={setTypeFace} />
        </div>
        <div className="flex flex-col items-start gap-2">
          <span className="text-[12px] text-muted-foreground">Font size</span>
          <Choice label="Font size" value={fontSize} options={FONT_SIZES} onChoose={setFontSize} />
        </div>
      </div>
    </Tile>
  )
}

const MOVEMENTS: readonly { value: Movement; label: string }[] = [
  { value: 'lively', label: 'Lively' },
  { value: 'system', label: 'Follow the Mac' },
  { value: 'still', label: 'Still' },
]

const MOVEMENT_SAYS: Record<Movement, string> = {
  lively: 'Faces keep moving all the time, even when the Mac asks for less. Uses more power.',
  system: 'Faces move when their mood changes, then rest. Less if the Mac asks.',
  still: 'Screens fade, and nothing travels.',
}

function MovementTile() {
  const movement = useSettings((state) => state.movement)
  const setMovement = useSettings((state) => state.setMovement)
  const idleSeconds = useSettings((state) => state.animationIdleSeconds)
  const setIdleSeconds = useSettings((state) => state.setAnimationIdleSeconds)

  return (
    <Tile name="Movement" value={MOVEMENTS.find((option) => option.value === movement)!.label} className="col-span-3 @max-[820px]:col-span-2">
      <div className="flex flex-1 items-end justify-between gap-3">
        <p className="max-w-[26ch] text-[12px] text-muted-foreground">{MOVEMENT_SAYS[movement]}</p>
        <Hob mood={movement === 'lively' ? 'happy' : 'idle'} size={72} still={movement === 'still'} />
      </div>
      <Choice label="Movement" value={movement} options={MOVEMENTS} onChoose={(value) => setMovement(value)} />
      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        <span>Rest animations after {idleSeconds} seconds without input</span>
        <input
          data-stop=""
          type="range"
          aria-label="Animation idle delay"
          aria-valuetext={`${idleSeconds} seconds`}
          min={ANIMATION_IDLE.min}
          max={ANIMATION_IDLE.max}
          step={1}
          value={idleSeconds}
          onChange={event => setIdleSeconds(event.currentTarget.valueAsNumber)}
          className="w-full accent-current"
        />
      </label>
    </Tile>
  )
}

const REVEALS = [
  { value: 'natural', label: 'Natural', says: 'Prose appears as it’s written. Code and tool results wait until they’re complete.' },
  { value: 'blocks', label: 'Blocks', says: 'Each block appears when it’s complete.' },
] as const

function MessageRevealTile() {
  const mode = useSettings((state) => state.messageReveal)
  const choose = useSettings((state) => state.setMessageReveal)
  const current = REVEALS.find((option) => option.value === mode)!
  return (
    <Tile name="Message rendering" value={current.label} className="col-span-2">
      <p className="text-[12px] text-muted-foreground">{current.says}</p>
      <Choice<MessageReveal> label="Message rendering" value={mode} options={REVEALS} onChoose={choose} />
    </Tile>
  )
}

/**
 * The verbs the working line over a talk box says, one list for each thing an agent does. The tile says how many there
 * are, and its button opens them side by side in a sheet (WorkingVerbsSheet.tsx), as the Workload sheet opens.
 */
function WorkingVerbsTile() {
  const lists = readWorkingVerbs(useSettings((state) => state.workingVerbs as unknown))
  const [open, setOpen] = useState(false)
  const count = WORKING_ACTIONS.reduce((sum, action) => sum + verbsOf(lists[action]).length, 0)
  return (
    <Tile name="Working verbs" value={count === 1 ? '1 verb' : `${count} verbs`} className="col-span-2">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12px] text-muted-foreground">What the line over a talk box says while an agent thinks, runs a command or works.</p>
        <Button type="button" variant="outline" size="sm" data-stop="" data-color-verbs-control="working-verbs-open" onClick={() => setOpen(true)}>Edit verbs</Button>
      </div>
      <WorkingVerbsSheet open={open} onClose={() => setOpen(false)} />
    </Tile>
  )
}

function SystemMonitorTile() {
  const on = useSettings(state => state.systemMonitor)
  const set = useSettings(state => state.setSystemMonitor)
  return (
    <Tile name="System monitor" value={on ? 'On' : 'Off'}>
      <p className="text-[12px] text-muted-foreground">
        Show CPU and memory use, free disk space and, when available, CPU temperature in the top-right corner.
        Hover for details. Turning this off stops the monitor’s background checks.
      </p>
      <Choice label="System monitor" value={on ? 'on' : 'off'} options={ON_OFF_CHOICES} onChoose={value => set(value === 'on')} />
    </Tile>
  )
}

const SOUND_STYLES = [{ value: 'basic', label: 'Basic' }, { value: 'lively', label: 'Lively' }] as const
const ON_OFF_CHOICES: readonly { value: 'on' | 'off'; label: string }[] = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
]

/** Hobkin's little sounds (features/sound). Preview is explicit and respects the current choice. */
function SoundTile() {
  const sound = useSettings((state) => state.sound)
  const setSound = useSettings((state) => state.setSound)
  const style = useSettings((state) => state.soundStyle)
  const setStyle = useSettings((state) => state.setSoundStyle)
  const quietHours = useSettings((state) => state.soundQuietHours)
  const setQuietHours = useSettings((state) => state.setSoundQuietHours)
  const mutedNow = sound && inSoundQuietHours(quietHours)
  const [previewMessage, setPreviewMessage] = useState('')

  return (
    <Rise className="col-span-3 @max-[820px]:col-span-2">
      <section aria-label="Sound" tabIndex={-1} data-part="card" className="flex h-full flex-col gap-4 rounded-3xl bg-background p-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="eyebrow">Sound</h2>
          <Choice label="Sound" value={sound ? 'on' : 'off'} options={ON_OFF_CHOICES} onChoose={value => setSound(value === 'on')} />
        </header>
        <div className="flex items-center justify-between gap-3 border-t border-border pt-3">
          <div className="flex min-w-0 flex-col items-start gap-2">
            {sound && <>
              <span className="text-[13px] font-medium">Sound style</span>
              <Choice<SoundStyle> label="Sound style" value={style} options={SOUND_STYLES} onChoose={setStyle} />
            </>}
            <p className="max-w-[34ch] text-[12px] text-muted-foreground">{!sound ? 'Hobkin makes no sound.' : style === 'basic' ? 'Chimes for notifications and questions.' : 'Chimes and Hobkin’s reactions. Typing and navigation stay quiet.'}</p>
          </div>
          <Hob mood={mutedNow ? 'sleepy' : sound ? 'listening' : 'idle'} size={56} />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" variant="outline" size="sm" data-stop="" data-sound-preview="" onClick={event => {
            if (event.isTrusted) setPreviewMessage(soundPreviewMessage(previewSound(true)))
          }}>Preview sound</Button>
          <span role="status" className="text-[12px] text-muted-foreground">{previewMessage}</span>
        </div>
        {sound && (
          <div className="flex flex-col gap-2.5 border-t border-border pt-3">
            <label className="flex items-center justify-between gap-3 text-[13px] font-medium">
              Quiet hours
              <Switch
                data-stop=""
                aria-label="Quiet hours for sound"
                checked={quietHours.enabled}
                onCheckedChange={(enabled) => setQuietHours({ enabled })}
              />
            </label>
            {quietHours.enabled ? (
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted-foreground">
                <label className="flex items-center gap-1.5">
                  <span>From</span>
                  <input
                    type="time"
                    data-stop=""
                    aria-label="Quiet hours start"
                    value={quietHours.start}
                    onChange={(event) => { if (event.target.value) setQuietHours({ start: event.target.value }) }}
                    className="h-8 rounded-full border border-input bg-surface px-2.5 text-[12.5px] text-foreground tabular-nums outline-none focus-visible:border-ring"
                  />
                </label>
                <label className="flex items-center gap-1.5">
                  <span>to</span>
                  <input
                    type="time"
                    data-stop=""
                    aria-label="Quiet hours end"
                    value={quietHours.end}
                    onChange={(event) => { if (event.target.value) setQuietHours({ end: event.target.value }) }}
                    className="h-8 rounded-full border border-input bg-surface px-2.5 text-[12.5px] text-foreground tabular-nums outline-none focus-visible:border-ring"
                  />
                </label>
              </div>
            ) : null}
            <p className="text-[12px] text-muted-foreground">
              {!quietHours.enabled
                ? 'Mute chimes and sounds automatically during a local time window.'
                : mutedNow
                  ? `Quiet hours active now — muted until ${quietHours.end}.`
                  : `All sounds stay silent from ${quietHours.start} to ${quietHours.end}.`}
            </p>
          </div>
        )}
      </section>
    </Rise>
  )
}

const BLOCK_KINDS: readonly { value: BlockKind; label: string; says: string }[] = [
  { value: 'change', label: 'Code changes', says: 'The diff of each file an agent changes.' },
  { value: 'shell', label: 'Commands', says: 'What each command printed.' },
  { value: 'looks', label: 'Reads and searches', says: 'What a read gave back, and the list of what was looked for.' },
  { value: 'other', label: 'Other tools', says: 'What any other tool gave back.' },
]

/** The kinds that arrive open, in a few words: "Code changes", "Code changes and commands", "Every kind". */
function kindsOpen(on: readonly { label: string }[]): string {
  if (on.length === 0) return 'Headers only'
  if (on.length === BLOCK_KINDS.length) return 'Every kind'
  if (on.length === 1) return on[0]!.label
  if (on.length === 2) return `${on[0]!.label} and ${on[1]!.label.toLowerCase()}`
  return `${on.length} kinds`
}

/** Which kinds of an agent's blocks arrive open. Blocks not opened or closed by hand follow a change at once (blocks.ts). */
function OpenBlocksTile() {
  const openByDefault = useSettings((state) => state.openByDefault) ?? OPEN_BY_DEFAULT
  const setOpenByDefault = useSettings((state) => state.setOpenByDefault)
  const on = BLOCK_KINDS.filter((kind) => openByDefault[kind.value])

  return (
    <Tile name="Open by default" value={kindsOpen(on)} className="col-span-6 @max-[820px]:col-span-2">
      <div className="grid flex-1 grid-cols-2 items-start gap-x-8 gap-y-3 @max-[820px]:grid-cols-1">
        {BLOCK_KINDS.map((kind) => (
          <SwitchRow key={kind.value} label={kind.label} says={kind.says} checked={openByDefault[kind.value]} onChange={(open) => setOpenByDefault(kind.value, open)} />
        ))}
      </div>
      <p className="flex flex-wrap items-center gap-1.5 text-[12px] text-muted-foreground">
        The rest show their one-line header. A block opened or closed by hand stays that way, and <Kbd>⌃O</Kbd> opens or closes every one.
      </p>
    </Tile>
  )
}

function WhatLeaves() {
  const usageEvents = useSettings((state) => state.usageEvents)
  const feedback = useSettings((state) => state.feedback)
  const setUsageEvents = useSettings((state) => state.setUsageEvents)
  const setFeedback = useSettings((state) => state.setFeedback)
  // On the real home the switch is Hobkin's own upload setting; elsewhere it stays the window's and says so.
  const upload = useUsageUpload()
  const usage = usageSwitch(upload.host, usageEvents)

  return (
    <Tile name="What leaves this Mac" value="Separate permissions" className="col-span-6 @max-[820px]:col-span-2">
      <div className="grid flex-1 grid-cols-2 items-start gap-x-8 gap-y-3 @max-[820px]:grid-cols-1">
        <SwitchRow
          label="Share telemetry with Hobkin’s developers"
          checked={usage.checked}
          onChange={(on) => (usage.onHost ? void upload.apply(on) : setUsageEvents(on))}
          says={upload.trouble ?? usage.says}
        />
        <SwitchRow
          label="Feedback"
          checked={feedback}
          onChange={setFeedback}
          says="This is a saved window preference only. The separate feedback outbox has its own sending policy; reports require approval of their exact contents before sending. The CLI’s settings get feedback shows its policy without exposing report contents."
        />
      </div>
      <p className="text-[12px] text-muted-foreground">Your model provider and the tools you connect also see what agents work on.</p>
    </Tile>
  )
}

function SwitchRow({ label, says, checked, onChange }: { label: string; says: string; checked: boolean; onChange: (on: boolean) => void }) {
  return (
    <label className="flex items-start gap-3">
      <Switch checked={checked} onCheckedChange={(next) => onChange(next)} data-stop="" className="mt-0.5" />
      <span className="min-w-0 flex-1">
        <span className="block text-[14px] font-medium">{label}</span>
        <span className="block text-[12px] leading-snug text-muted-foreground">{says}</span>
      </span>
    </label>
  )
}

function Keys() {
  const [open,setOpen]=useState(false)
  const trigger=useRef<HTMLButtonElement>(null),panel=useRef<HTMLDivElement>(null),prior=useRef<HTMLElement|null>(null)
  const opened=useRef(false)
  const change=(next:boolean)=>{
    if(opened.current===next)return false
    if(next){
      const active=trigger.current?.ownerDocument.activeElement
      prior.current=active instanceof HTMLElement && active!==document.body ? active : trigger.current
    }
    opened.current=next
    setOpen(next)
    return true
  }
  // Base UI normally returns to the first tabbable child of a non-tabbable section. The reviewed
  // keyboard tile itself is a valid programmatic focus target, so finish restoring that exact origin.
  function restoreExactFocus(next:boolean) {
    if(next)return
    const button=trigger.current,target=prior.current
    requestAnimationFrame(()=>{
      if(opened.current||!button?.isConnected||button!==trigger.current||!target?.isConnected||target!==prior.current||useView.getState().screen!=='settings'||target.closest('[inert], [hidden], [aria-hidden="true"], [data-base-ui-inert]'))return
      const active=button.ownerDocument.activeElement
      if(active===target)return
      if(active===button||active===button.ownerDocument.body||target.contains(active))target.focus({preventScroll:true})
    })
  }
  useLayoutEffect(()=>{
    if(!trigger.current)return
    return registerShortcutSheet(trigger.current,{panel:()=>panel.current,prior:()=>prior.current,open:()=>change(true),close:()=>change(false)})
  },[])
  return (
    <Tile name="Keys" value="Everything from the keyboard" className="col-span-2">
      <Dialog open={open} onOpenChange={change} onOpenChangeComplete={restoreExactFocus}>
        <DialogTrigger ref={trigger} data-ui-shortcuts-trigger="" render={<Button variant="outline" data-stop="" className="w-fit" />}>
          All Shortcuts
        </DialogTrigger>
        <DialogContent ref={panel} data-settings-shortcut-sheet="" finalFocus={()=>prior.current?.isConnected ? prior.current : trigger.current} className="max-h-[85vh] grid-rows-[auto_minmax(0,1fr)] sm:max-w-2xl">
          <DialogHeader className="pr-8">
            <DialogTitle>All Shortcuts</DialogTitle>
          </DialogHeader>
          <div data-ui-shortcut-list="" tabIndex={0} role="region" aria-label="Shortcut list" className="min-h-0 overflow-y-auto rounded-sm">
            <ul className="divide-y divide-border">
              {KEY_LIST.map(({ keys, does, where }) => (
                <li key={`${keys}-${does}-${where}`} className="flex items-start gap-3 py-2">
                  <Kbd className="shrink-0">{keys}</Kbd>
                  <div>
                    <div>{does}</div>
                    <div className="text-xs text-muted-foreground">{where}</div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </DialogContent>
      </Dialog>
    </Tile>
  )
}
