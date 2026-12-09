/**
 * hobkin's own Action Items list and dismissal, typed here because hobkin ships plain JavaScript. Paths and signatures
 * are those of `packages/hobkin` on `main`. hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/pending-read.mjs' {
  export function readActionDecisions(root:string):unknown[]
  export function readWaiting(root:string):Record<string,unknown>

  /** One card as hobkin's hobkin_action_items tool lists it: its stable id, its group and its title. */
  export interface ListedActionItem {
    id: string
    group: 'to_do' | 'question' | 'project' | 'learning'
    title: string
  }

  /** The Action Items the user sees, less the dismissed ones. */
  export function listActionItems(root: string): { items: ListedActionItem[]; total: number }

  /**
   * Dismisses the listed cards it is given, as hobkin's tool does at the user's request: they leave Action Items and every count
   * without being answered. An id that is not listed now is passed over. Throws for a selector that names nothing.
   */
  export function dismissActionItems(
    root: string,
    selector: { id: string } | { ids: string[] } | { all: true },
    options?: { now?: number },
  ): { dismissed: number; remaining: number }
}


declare module 'hobkin/src/cli/action-dismissal.mjs' {
  export function beginActionSelection(root:string,selection:{id:string;title:string;choice:string},now:number):void
  export function finishActionSelection(root:string,id:string,outcome:string,delivery?:unknown):void
  export function actionSelection(root:string,id:string):{id:string;choice:string;outcome?:string;delivery?:unknown}|undefined
  export function actionSelectionNotices(root:string):{id:string}[]
  export function readDismissedActionIds(root:string):string[]
}
