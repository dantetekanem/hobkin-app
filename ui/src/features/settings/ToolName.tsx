import type { ReactNode } from 'react'
import { useSettings } from './store.ts'
import { colorOfTool } from './tool-colors.ts'

/** The same tool color in a folded tally, a standalone row and the settings preview. */
export function useToolColor(name: string): string | undefined {
  return useSettings(state => colorOfTool(state.toolColors, name))
}

export function ToolName({ name, children, className }: { name: string; children?: ReactNode; className?: string }) {
  const color = useToolColor(name)
  return <span className={className} style={{ color }}>{children ?? name}</span>
}
