/**
 * hobkin's own Action Items list, dismissal, restoration, and management, typed here because hobkin ships plain JavaScript.
 * Paths and signatures are those of `packages/hobkin` on `main`. hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/pending-read.mjs' {
  export function readActionDecisions(root: string): unknown[]
  export function readWaiting(root: string): Record<string, unknown>

  export interface ActionItemChoice {
    value: string
    label: string
  }

  /** One card as hobkin's hobkin_action_items tool lists it: its stable id, group, title, details and offered choices. */
  export interface ListedActionItem {
    id: string
    group: 'to_do' | 'question' | 'project' | 'learning'
    title: string
    from: string
    question: string
    choices: ActionItemChoice[]
    recommended: string | null
    why: string | null
    at: string | null
    answerKind: string | null
    takesWords: boolean
    canAlways: boolean
    links?: { label: string; url: string }[]
    changed?: string
  }

  /** The Action Items the user sees, less the dismissed ones (and optionally restorable dismissed ones). */
  export function listActionItems(
    root: string,
    options?: { includeDismissed?: boolean },
  ): { items: ListedActionItem[]; total: number; dismissed?: ListedActionItem[] }

  /**
   * Dismisses the listed cards it is given, as hobkin's tool does at the user's request: they leave Action Items and every count
   * without being answered. An id that is not listed now is passed over. Throws for a selector that names nothing.
   */
  export function dismissActionItems(
    root: string,
    selector: { id: string } | { ids: string[] } | { all: true },
    options?: { now?: number },
  ): { dismissed: number; remaining: number }

  /** Restores previously dismissed (unanswered) Action Items so they appear in Action Items again. */
  export function restoreActionItems(
    root: string,
    selector: { id: string } | { ids: string[] } | { all: true },
    options?: { now?: number },
  ): { restored: number; remaining: number }
}

declare module 'hobkin/src/cli/action-dismissal.mjs' {
  export function beginActionSelection(root: string, selection: { id: string; title: string; choice: string }, now: number): void
  export function finishActionSelection(root: string, id: string, outcome: string, delivery?: unknown): void
  export function actionSelection(root: string, id: string): { id: string; choice: string; outcome?: string; delivery?: unknown } | undefined
  export function actionSelectionNotices(root: string): { id: string }[]
  export function readDismissedActionIds(root: string): string[]
  export function readRestorableDismissedActionIds(root: string): string[]
  export function recordActionRestorations(root: string, ids: string[], now: number): void
}

declare module 'hobkin/src/cli/action-item-tool.mjs' {
  import type { ListedActionItem } from 'hobkin/src/cli/pending-read.mjs'

  export interface PendingReminderItem {
    id: string
    routineId: string
    on: string
    dueAt: string
    timezone: string
    deliveredAt: string
    title: string
    next: string
    status: 'pending-confirmation' | 'done' | 'dismissed'
    resolvedAt: string | null
  }

  export type ActionItemRequest =
    | { action: 'list'; includeDismissed?: boolean }
    | { action: 'done'; id?: string; ids?: string[]; evidence?: string }
    | { action: 'drop'; id?: string; ids?: string[] }
    | { action: 'answer'; id: string; value?: string; typed?: string; always?: boolean }
    | { action: 'dismiss'; id?: string; ids?: string[] }
    | { action: 'dismiss_all'; includeReminders?: boolean }
    | { action: 'restore'; id?: string; ids?: string[]; all?: boolean }

  export interface ActionItemListResult {
    items: ListedActionItem[]
    total: number
    dismissed?: ListedActionItem[]
    reminders?: PendingReminderItem[]
  }

  export function runActionItemRequest(
    root: string,
    request: ActionItemRequest,
    runtime?: {
      answerDecision?: (id: string, payload: { value?: string; typed?: string }) => Promise<unknown>
      answerGeneratedCard?: (id: string, value: string) => Promise<unknown>
      refresh?: () => Promise<unknown>
      listReminders?: () => PendingReminderItem[]
      resolveReminder?: (id: string, status: 'done' | 'dismissed') => Promise<unknown> | unknown
    },
  ): Promise<Record<string, unknown>>
}
