import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { BoardWidget } from 'hobkin/src/cli/widget-shapes.mjs'
import { cn } from '@/lib/utils.ts'
import { balance, unitKey, type Band, type Side } from './stacks.ts'

/** The columns' gap, `gap-y-4`. */
const GAP = 16
/** Columns that end this near each other end together: the last card of the shorter one takes the difference. */
const LEVEL = 56
/** The tops of the two columns are one row to the eye, so cards there that differ by no more than this are made equal. */
const TOP_LEVEL = 24

const SIDES: readonly Side[] = [0, 1]
/** A widget's share of its column, once Home is wide enough for two beside each other in one. */
const SHARE: Partial<Record<BoardWidget['size'], string>> = { third: '@min-[1000px]:w-2/3', sixth: '@min-[1000px]:w-1/3' }

type Columns = readonly (HTMLElement | null)[]
/** Two columns side by side. In a narrow Home they have no box of their own, and the board's order is back. */
const isWide = (columns: Columns) => columns.some((column) => column !== null && column.offsetHeight > 0)

const unitsOf = (column: HTMLElement | null) => [...(column?.children ?? [])] as HTMLElement[]

/** Gives every card its own height back, to be measured or leveled again. */
function release(columns: Columns): void {
  for (const unit of columns.flatMap(unitsOf)) Object.assign(unit.style, { flexGrow: '', minHeight: '' })
}

/** Lines up the first cards, and the ends of both columns, where they nearly do. Further apart, it would leave a card half empty. */
function level(columns: Columns): void {
  if (!isWide(columns)) return
  release(columns)
  const [left, right] = columns.map(unitsOf) as [HTMLElement[], HTMLElement[]]
  if (!left.length || !right.length) return
  const tops = [left[0]!, right[0]!]
  const heights = tops.map((unit) => unit.offsetHeight)
  const highest = Math.max(...heights)
  if (highest - Math.min(...heights) <= TOP_LEVEL) for (const unit of tops) unit.style.minHeight = `${highest}px`
  const lasts = [left.at(-1)!, right.at(-1)!]
  const [leftEnd, rightEnd] = lasts.map((unit) => unit.getBoundingClientRect().bottom) as [number, number]
  if (Math.abs(leftEnd - rightEnd) <= LEVEL) lasts[leftEnd < rightEnd ? 0 : 1]!.style.flexGrow = '1'
}

/**
 * A run of half-width widgets in two columns. Which column each one goes to is worked out from their heights when Home
 * opens, when the board changes and when Home gets wider or narrower. It then stays, so a card never jumps across while
 * the user reads: one that grows only moves what is under it.
 */
export function Stack({ band, ready, parts, piece }: {
  band: Extract<Band, { kind: 'stack' }>
  /** Whether Home has its numbers. Heights before that say nothing. */
  ready: boolean
  /** What the cards draw from: the ends are leveled again when one of these changes. */
  parts: readonly unknown[]
  piece: (widget: BoardWidget, className: string, order: number, moved: boolean) => ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const columns = useRef<(HTMLDivElement | null)[]>([null, null])
  const [wide, setWide] = useState<boolean | null>(null)
  const [chosen, setChosen] = useState<{ key: string; sides: Side[] } | null>(null)
  const key = band.units.map(unitKey).join()
  const given = band.sides.join('')
  const sides = chosen?.key === key ? chosen.sides : band.sides

  const place = useCallback(() => {
    if (!isWide(columns.current)) return
    release(columns.current)
    const heights = new Map(columns.current.flatMap(unitsOf).map((unit) => [unit.dataset.unit, unit.offsetHeight]))
    setChosen({ key, sides: balance(key.split(',').map((unit) => heights.get(unit) ?? 0), given.split('').map(Number) as Side[], GAP) })
  }, [key, given])
  useLayoutEffect(place, [place, wide, ready])
  useLayoutEffect(() => level(columns.current), [sides, wide, ...parts])
  useLayoutEffect(() => {
    const element = root.current
    if (!element || typeof ResizeObserver === 'undefined') return
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        setWide(isWide(columns.current))
        level(columns.current)
      })
    })
    // The cards too: one that shrinks beside a taller column leaves the whole no shorter.
    for (const watched of [element, ...columns.current.flatMap(unitsOf)]) observer.observe(watched)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [sides])

  let order = 0
  const units = band.units.map((unit, index) => ({ unit, side: sides[index]!, moved: sides[index] !== band.sides[index], from: (order += unit.length) - unit.length }))
  return (
    <div ref={root} className="flex flex-col gap-y-4 @min-[760px]:flex-row">
      {SIDES.map((side) => (
        <div key={side} ref={(column) => { columns.current[side] = column }} className="contents @min-[760px]:flex @min-[760px]:w-1/2 @min-[760px]:flex-col @min-[760px]:gap-y-4">
          {units.filter((unit) => unit.side === side).map(({ unit, from, moved }) => (
            <div key={unitKey(unit)} data-unit={unitKey(unit)} style={{ order: from }} className="contents @min-[760px]:grid @min-[760px]:gap-y-4 @min-[1000px]:flex">
              {unit.map((widget, at) => piece(widget, cn('w-full', SHARE[widget.size]), from + at, moved))}
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}
