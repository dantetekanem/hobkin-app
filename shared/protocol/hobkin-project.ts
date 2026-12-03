import type { PoolTarget } from './pool.ts'

export const PROJECT_SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/
export const PROJECT_TASK_MAX = 8192
export interface ProjectSuggestion { project: string; task: string }
export interface ProjectOffer extends ProjectSuggestion {
  cwd: string
  revision: string
  machine?: PoolTarget
  autoresearch?: true
}

/** Only a unique, standalone terminal block is a suggestion; its contents are data. */
export function projectSuggestion(text: string): ProjectSuggestion | null {
  if (text.length > 262144 || (text.match(/```hobkin-project\b/g) ?? []).length !== 1) return null
  const match = /(?:^|\n)```hobkin-project\r?\n([^\r\n]+)\r?\n```[ \t]*(?:\r?\n[ \t]*)*$/.exec(text)
  if (!match || match[1].length > PROJECT_TASK_MAX * 6) return null
  // Do not interpret an example nested inside another Markdown fence.
  if ((text.slice(0, match.index).match(/^\s*```[^\n]*$/gm) ?? []).length % 2 !== 0) return null
  const object = /^\s*\{\s*"(project|task)"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*"(project|task)"\s*:\s*"(?:[^"\\]|\\.)*"\s*\}\s*$/.exec(match[1])
  if (!object || object[1] === object[2]) return null
  try {
    const value = JSON.parse(match[1])
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 2
      || typeof value.project !== 'string' || !PROJECT_SLUG.test(value.project)
      || typeof value.task !== 'string' || !value.task.trim() || value.task.length > PROJECT_TASK_MAX) return null
    // A confirmation must show the exact ordinary text that will reach the new session.
    if (value.task.trimStart().startsWith('/') || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(value.task)) return null
    return { project: value.project, task: value.task }
  } catch { return null }
}
