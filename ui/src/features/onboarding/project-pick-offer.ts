import type { ProjectFolder } from '#shared/protocol/setup.ts'

// Bindings belong to the actual mounted input/setup root; no generic form or story dispatch.
const stages = new WeakMap<HTMLElement, (path:string) => void>()
const cancels = new WeakMap<HTMLElement, () => void>()
export const bindProjectFolderStage = (node:HTMLElement, stage:(path:string)=>void) => { stages.set(node, stage); return () => { if(stages.get(node)===stage) stages.delete(node) } }
export const bindProjectQuestionCancel = (node:HTMLElement, cancel:()=>void) => { cancels.set(node,cancel); return () => { if(cancels.get(node)===cancel) cancels.delete(node) } }
export const projectFolderStageFor = (node:HTMLElement) => stages.get(node)
export const projectQuestionCancelFor = (node:HTMLElement) => cancels.get(node)

/** Restoring a previous answer is also path-bound; a replacement parent with
 * the same visible names must not silently become selected. */
export function retainedProjectNames(kept:readonly ProjectFolder[], offered:readonly ProjectFolder[]):string[] {
  return kept.flatMap(one=>{
    const matches=offered.filter(folder=>folder.name===one.name)
    return matches.length===1&&matches[0]!.path===one.path?[one.name]:[]
  })
}

/** Only the currently drawn offer of children can resolve a local pick. Names
 * are UI labels, not identities: never remap a pick to a replacement offer. */
export function exactProjectPicks<T extends { folder: string; projects: readonly ProjectFolder[] }>(
  offered: T, current: T | null, folder: string, names: readonly string[],
): ProjectFolder[] | null {
  if (current !== offered || current.folder !== folder || new Set(names).size !== names.length) return null
  const paths = new Set<string>()
  const picked: ProjectFolder[] = []
  for (const name of names) {
    const matches = current.projects.filter(project => project.name === name)
    if (matches.length !== 1 || paths.has(matches[0]!.path)) return null
    paths.add(matches[0]!.path)
    picked.push(matches[0]!)
  }
  return picked
}
