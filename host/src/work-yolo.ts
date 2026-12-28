import {
  readYoloNames,
  readYoloRules,
  type YoloAsk,
  type YoloChange,
  type YoloImproving,
  type YoloMiss,
  type YoloPart,
  type YoloProject,
  type YoloRatings,
  type YoloRules,
  type YoloState,
} from '#shared/protocol/work.ts'
import { NEED_NAMES } from '#shared/review/needs.ts'

/** What the window asks of the runtime's setter (`setYoloRules` in Hobkin's `yolo-rules.mjs`): the rules to set, and on one project, in `same`, the ones to hand back to the rest. */
export type YoloRulesChange = Record<string, unknown> & { same?: string[] }

/** Hobkin's setter of YOLO rules, when it has one. Looked up on the module, since an older Hobkin has none. */
export interface YoloRulesRuntime {
  setYoloRules?: (root: string, slug: string | null, change: YoloRulesChange) => unknown
}

export const NO_YOLO_RULES = 'This Hobkin has no YOLO rules to set yet. Update Hobkin.'

/** The rules in force as the runtime answered a change: bare, as `setYoloRules` does, or under `rules`. Empty when it sent none. */
export function rulesAnswered(answer: unknown): YoloRules {
  const inside = (answer as { rules?: unknown } | null | undefined)?.rules
  return readYoloRules(inside) ?? readYoloRules(answer) ?? {}
}

const changeOf = (change: YoloChange): YoloChange => {
  const { setting, ...rest } = change
  return typeof setting === 'string' || setting === null ? { ...rest, setting } : rest
}

const partOf = (part: YoloPart): YoloPart => {
  const { by, ...rest } = part
  return by === 'hobkin' ? { ...rest, by } : rest
}

const isWords = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0
const isNumber = (value: unknown): value is number => Number.isFinite(value)

/** The rows of a list that hold what the page shows of them, each by its known fields alone, or undefined for what is no list. */
function rowsOf<Row>(sent: unknown, rowOf: (row: Record<string, unknown>) => Row | null): Row[] | undefined {
  if (!Array.isArray(sent)) return undefined
  return sent.flatMap((row: unknown) => {
    const kept = row && typeof row === 'object' ? rowOf(row as Record<string, unknown>) : null
    return kept ? [kept] : []
  })
}

const askOf = ({ do: what, why, at, times }: Record<string, unknown>): YoloAsk | null =>
  isWords(what) && typeof why === 'string' && typeof at === 'string' && isCount(times) && times > 0 ? { do: what, why, at, times } : null

function missOf({ name, needs, missed, average, asks }: Record<string, unknown>): YoloMiss | null {
  const score = NEED_NAMES.find((known) => known === name)
  const wanted = rowsOf(asks, askOf)
  return score && isNumber(needs) && isCount(missed) && isNumber(average) && wanted ? { name: score, needs, missed, average, asks: wanted } : null
}

function improvingOf({ item, title, state, key, yours }: Record<string, unknown>): YoloImproving | null {
  if (!isWords(item) || !isWords(title) || !isWords(state) || typeof key !== 'string') return null
  return { item, title, state, key, ...(typeof yours === 'boolean' ? { yours } : {}) }
}

/** What pulls a project's ratings down as the runtime sent it: null with none rated yet, and undefined from a runtime that says nothing the page can show. */
function ratingsOf(sent: unknown): YoloRatings | null | undefined {
  if (sent === null) return null
  const { rated, clear, criteria } = (sent ?? {}) as Record<string, unknown>
  const missed = rowsOf(criteria, missOf)
  return isCount(rated) && isCount(clear) && missed ? { rated, clear, criteria: missed } : undefined
}

const projectOf = (project: YoloProject): YoloProject => {
  const { rules, overrides, holds, changes, parts, ratings, improving, ...rest } = project
  const own = readYoloRules(rules)
  const names = readYoloNames(overrides)
  const holding = readYoloNames(holds)
  const rated = ratingsOf(ratings)
  const underWay = rowsOf(improving, improvingOf)
  return {
    ...rest,
    ...(own ? { rules: own } : {}),
    ...(names ? { overrides: names } : {}),
    ...(holding ? { holds: holding } : {}),
    ...(Array.isArray(changes) ? { changes: changes.map(changeOf) } : {}),
    ...(Array.isArray(parts) ? { parts: parts.map(partOf) } : {}),
    ...(rated === undefined ? {} : { ratings: rated }),
    ...(underWay ? { improving: underWay } : {}),
  }
}

/**
 * YOLO mode as the window reads it. A runtime older than rules sends none, and then the window gets none: what it sent of
 * rules, of a project's own rules, of the setting that holds a change, of what pulls a project's ratings down, of the work
 * that raises them and of who checked a part is kept only when it is in the shape the page shows.
 */
export function yoloFrom(sent: YoloState | null | undefined): YoloState | null {
  if (!sent) return null
  const { rules, projects, ...rest } = sent
  const all = readYoloRules(rules)
  return { ...rest, ...(all ? { rules: all } : {}), projects: Array.isArray(projects) ? projects.map(projectOf) : projects }
}
