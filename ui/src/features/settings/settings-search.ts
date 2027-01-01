import {
  SETTINGS_BLOCKS,
  SETTINGS_CATEGORIES,
  type SettingsBlockId,
  type SettingsBlockMeta,
  type SettingsCategoryId,
} from './settings-registry.ts'

export interface SettingsLiveValues {
  readonly models?: readonly string[]
  readonly providers?: readonly string[]
  readonly themes?: readonly string[]
  readonly pets?: readonly string[]
  readonly toolColors?: readonly string[]
  readonly releaseUpdates?: boolean
}

export interface SettingsSearchResult {
  readonly active: boolean
  readonly query: string
  readonly terms: readonly string[]
  readonly matchedBlockIds: ReadonlySet<SettingsBlockId>
  readonly matchedSubBlockIds: ReadonlyMap<SettingsBlockId, readonly string[]>
  readonly matchedReasons: ReadonlyMap<SettingsBlockId, readonly string[]>
  readonly categoryMatchCounts: Readonly<Record<SettingsCategoryId, number>>
  readonly totalMatchedBlocks: number
  readonly totalMatchedCategories: number
  readonly expandToolColors: boolean
  readonly expandSubscriptions: boolean
  readonly orderedBlockIds: readonly SettingsBlockId[]
}

const MARKS = /\p{M}/gu
const LETTER = /[\p{L}\p{N}]/u

function fold(text: string): string {
  return text.normalize('NFD').replace(MARKS, '').toLowerCase()
}

function startsAWord(text: string, word: string): boolean {
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    if (at === 0 || !LETTER.test(text[at - 1]!)) return true
  }
  return false
}

function fieldScore(text: string, word: string, weights: { exact: number; prefix: number; wordStart: number; contains: number }): number {
  if (!text) return 0
  if (text === word) return weights.exact
  if (text.startsWith(word)) return weights.prefix
  if (startsAWord(text, word)) return weights.wordStart
  if (text.includes(word)) return weights.contains
  return 0
}

const TITLE_WEIGHTS = { exact: 100, prefix: 80, wordStart: 60, contains: 40 }
const KEYWORD_WEIGHTS = { exact: 70, prefix: 55, wordStart: 45, contains: 28 }
const SUMMARY_WEIGHTS = { exact: 40, prefix: 35, wordStart: 30, contains: 15 }

function liveStringsForBlock(blockId: SettingsBlockId, live?: SettingsLiveValues): readonly string[] {
  if (!live) return []
  switch (blockId) {
    case 'setup':
      return live.releaseUpdates ? ['Check for Updates', 'Hobkin updates'] : []
    case 'models':
      return live.models ?? []
    case 'subscriptions':
      return live.providers ?? []
    case 'day-and-night':
      return [...(live.themes ?? []), ...(live.toolColors ?? [])]
    case 'pet':
      return live.pets ?? []
    default:
      return []
  }
}

interface BlockMatch {
  readonly block: SettingsBlockMeta
  readonly score: number
  readonly subBlockIds: readonly string[]
  readonly reasons: readonly string[]
  readonly expandToolColors: boolean
  readonly expandSubscriptions: boolean
}

function scoreBlock(block: SettingsBlockMeta, categoryLabel: string, words: readonly string[], live?: SettingsLiveValues): BlockMatch | null {
  const foldedLabel = fold(block.label)
  const foldedSummary = fold(block.summary)
  const foldedCategory = fold(categoryLabel)
  const foldedKeywords = block.keywords.map((raw) => ({ raw, folded: fold(raw) }))
  const liveStrings = liveStringsForBlock(block.id, live).map((raw) => ({ raw, folded: fold(raw) }))
  const subBlocks = (block.subBlocks ?? []).map((sub) => ({
    sub,
    label: fold(sub.label),
    summary: fold(sub.summary),
    keywords: sub.keywords.map((raw) => ({ raw, folded: fold(raw) })),
  }))

  let total = 0
  const matchedSubs = new Set<string>()
  const reasons = new Set<string>()
  let expandToolColors = false
  let expandSubscriptions = false

  for (const word of words) {
    let best = Math.max(
      fieldScore(foldedLabel, word, TITLE_WEIGHTS),
      fieldScore(foldedSummary, word, SUMMARY_WEIGHTS),
      fieldScore(foldedCategory, word, { exact: 35, prefix: 30, wordStart: 25, contains: 12 }),
    )

    let matchedKeyword: string | null = null
    let bestKeywordScore = 0
    for (const kw of foldedKeywords) {
      const score = fieldScore(kw.folded, word, KEYWORD_WEIGHTS)
      if (score > bestKeywordScore) {
        bestKeywordScore = score
        matchedKeyword = kw.raw
      }
    }
    if (bestKeywordScore > best) best = bestKeywordScore

    for (const item of liveStrings) {
      const score = fieldScore(item.folded, word, KEYWORD_WEIGHTS)
      if (score > 0) {
        if (score > best) best = score
        reasons.add(item.raw)
        if (block.id === 'day-and-night' && (live?.toolColors ?? []).includes(item.raw)) expandToolColors = true
        if (block.id === 'subscriptions') expandSubscriptions = true
      }
    }

    for (const entry of subBlocks) {
      const subLabelScore = fieldScore(entry.label, word, { exact: 90, prefix: 75, wordStart: 58, contains: 38 })
      const subSummaryScore = fieldScore(entry.summary, word, SUMMARY_WEIGHTS)
      let subKwScore = 0
      for (const kw of entry.keywords) {
        const score = fieldScore(kw.folded, word, KEYWORD_WEIGHTS)
        if (score > subKwScore) subKwScore = score
      }
      const subBest = Math.max(subLabelScore, subSummaryScore, subKwScore)
      if (subBest > 0) {
        if (subBest > best) best = subBest
        matchedSubs.add(entry.sub.id)
        reasons.add(entry.sub.label)
        if (entry.sub.autoExpand === 'tool-colors') expandToolColors = true
        if (entry.sub.autoExpand === 'subscriptions') expandSubscriptions = true
      }
    }

    if (best === 0) return null
    if (best === bestKeywordScore && matchedKeyword && !foldedLabel.includes(word)) {
      reasons.add(matchedKeyword)
    }
    total += best
  }

  return {
    block,
    score: total,
    subBlockIds: [...matchedSubs],
    reasons: [...reasons].slice(0, 3),
    expandToolColors,
    expandSubscriptions,
  }
}

const CATEGORY_LABELS = new Map<SettingsCategoryId, string>(SETTINGS_CATEGORIES.map((c) => [c.id, c.label]))

function emptyCounts(): Record<SettingsCategoryId, number> {
  return {
    appearance: 0,
    models: 0,
    agents: 0,
    personalization: 0,
    reports: 0,
    interface: 0,
    audio: 0,
    system: 0,
    experimental: 0,
  }
}

/**
 * Pure, deterministic Settings search across categories, blocks, curated synonyms, sub-blocks,
 * and already-hydrated live values (zero extra RPCs).
 */
export function searchSettings(query: string, live?: SettingsLiveValues): SettingsSearchResult {
  const trimmed = query.trim()
  const terms = fold(trimmed).split(/\s+/).filter(Boolean)

  if (terms.length === 0) {
    const counts = emptyCounts()
    for (const block of SETTINGS_BLOCKS) counts[block.category] += 1
    return {
      active: false,
      query: trimmed,
      terms: [],
      matchedBlockIds: new Set(SETTINGS_BLOCKS.map((b) => b.id)),
      matchedSubBlockIds: new Map(),
      matchedReasons: new Map(),
      categoryMatchCounts: counts,
      totalMatchedBlocks: SETTINGS_BLOCKS.length,
      totalMatchedCategories: SETTINGS_CATEGORIES.length,
      expandToolColors: false,
      expandSubscriptions: false,
      orderedBlockIds: SETTINGS_BLOCKS.map((b) => b.id),
    }
  }

  const matchedBlockIds = new Set<SettingsBlockId>()
  const matchedSubBlockIds = new Map<SettingsBlockId, readonly string[]>()
  const matchedReasons = new Map<SettingsBlockId, readonly string[]>()
  const counts = emptyCounts()
  const ranked: { id: SettingsBlockId; score: number; order: number }[] = []
  let expandToolColors = false
  let expandSubscriptions = false

  SETTINGS_BLOCKS.forEach((block, order) => {
    const match = scoreBlock(block, CATEGORY_LABELS.get(block.category) ?? '', terms, live)
    if (!match) return
    matchedBlockIds.add(block.id)
    counts[block.category] += 1
    if (match.subBlockIds.length) matchedSubBlockIds.set(block.id, match.subBlockIds)
    if (match.reasons.length) matchedReasons.set(block.id, match.reasons)
    if (match.expandToolColors) expandToolColors = true
    if (match.expandSubscriptions) expandSubscriptions = true
    ranked.push({ id: block.id, score: match.score, order })
  })

  ranked.sort((a, b) => b.score - a.score || a.order - b.order)
  const totalMatchedCategories = SETTINGS_CATEGORIES.filter((c) => counts[c.id] > 0).length

  return {
    active: true,
    query: trimmed,
    terms,
    matchedBlockIds,
    matchedSubBlockIds,
    matchedReasons,
    categoryMatchCounts: counts,
    totalMatchedBlocks: matchedBlockIds.size,
    totalMatchedCategories,
    expandToolColors,
    expandSubscriptions,
    orderedBlockIds: ranked.map((r) => r.id),
  }
}
