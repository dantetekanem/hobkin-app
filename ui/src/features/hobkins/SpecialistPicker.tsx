import { Beaker, Bug, ChevronDown, CodeXml, Compass, Feather, MessageCircle, NotebookPen, Palette, Search, SlidersHorizontal, Sparkles, Workflow, type LucideIcon } from 'lucide-react'
import { useId } from 'react'
import { cn } from '@/lib/utils.ts'
import type { EngineOffer } from './rules.ts'
import { moveIn } from './sheet-keyboard.ts'
import { isLead, sheetKey, type SheetChoice, type SheetOffer, type SpecialistOffer } from '#shared/hobkins/specialists.ts'

/** A glyph for the kind of work, never for the model behind it. A specialty the user added gets the compass. */
const WORK_GLYPHS: Record<string, LucideIcon> = { coding: CodeXml, design: Palette, writing: Feather, debug: Bug, research: Search, general: MessageCircle }
const MODE_GLYPHS: Record<EngineOffer['kind'], LucideIcon> = { tier: Workflow, claude: NotebookPen, antigravity: Sparkles, pi: SlidersHorizontal, autoresearch: Beaker }

const runsOn = ({ model, effort }: SpecialistOffer) => (effort ? `${model} · ${effort}` : model)

interface Props {
  offers: readonly SheetOffer[]
  /** The selected row, or null while what was chosen last cannot be offered and the user has to choose again. */
  choice: SheetChoice | null
  /** The other modes are shown, not only named. */
  more: boolean
  onMore: (more: boolean) => void
  /** What another mode would start on, in a few words. */
  detail: (offer: EngineOffer) => string
  onPick: (offer: SheetOffer) => void
  /** A specialist was clicked, so the keyboard can go back to Start. */
  onClicked: () => void
}

/** The lead, then a specialist to start directly, then the other modes, folded away until one is wanted. One radio group. */
export function SpecialistPicker({ offers, choice, more, onMore, detail, onPick, onClicked }: Props) {
  const modesId = useId()
  const selectedKey = choice && sheetKey(choice)
  const specialists = offers.filter((offer) => offer.kind === 'specialist')
  const modes = offers.filter((offer) => offer.kind !== 'specialist')
  const mode = modes.find((offer) => sheetKey(offer) === selectedKey)
  const shown: readonly SheetOffer[] = more ? offers : specialists
  // One row is always in the page's Tab order, even when the selected one is folded away.
  const stop = sheetKey(shown.find((offer) => sheetKey(offer) === selectedKey) ?? offers[0]!)

  const row = (offer: SheetOffer) => {
    const key = sheetKey(offer)
    return { role: 'radio', type: 'button', 'aria-checked': key === selectedKey, tabIndex: key === stop ? 0 : -1 } as const
  }
  const pick = (offer: SpecialistOffer) => () => {
    onPick(offer)
    onClicked()
  }

  return (
    <div
      role="radiogroup"
      aria-label="Specialist or mode"
      className="flex min-w-0 flex-col"
      onKeyDown={(event) => {
        if ((event.target as HTMLElement).getAttribute('role') !== 'radio') return
        moveIn(event, offers.length, offers.findIndex((offer) => sheetKey(offer) === selectedKey), (index) => onPick(offers[index]!))
      }}
    >
      {specialists.filter(isLead).map((offer) => (
        <button
          key={offer.id}
          {...row(offer)}
          title={offer.fullModel}
          onClick={pick(offer)}
          className={cn(
            'flex min-w-0 items-center gap-3.5 rounded-2xl px-4 py-3.5 text-left ring-1 transition-colors duration-[160ms] ease-[ease] ring-inset',
            'bg-tone-1 ring-transparent hover:bg-surface-2 aria-checked:bg-ok/15 aria-checked:ring-ok/60',
          )}
        >
          <Workflow aria-hidden className="size-6 shrink-0 text-ok-fg" />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-heading text-[15px] font-semibold tracking-[-0.01em]">Let {offer.model} lead</span>
              <span className={cn('rounded-md bg-ok/15 px-1.5 text-[11px] leading-[17px] font-medium', offer.problem ? 'text-warn-fg' : 'text-ok-fg')}>
                {offer.problem ? 'Unavailable' : runsOn(offer)}
              </span>
            </span>
            <span className="mt-0.5 block text-[12.5px] leading-snug text-muted-foreground">Starts one agent. It brings in specialists as needed and checks their work.</span>
          </span>
        </button>
      ))}

      <span className="eyebrow mt-4 mb-1.5">Or start a specialist directly</span>
      <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
        {specialists.filter((offer) => !isLead(offer)).map((offer) => (
          <Card key={offer.id} row={row(offer)} glyph={WORK_GLYPHS[offer.id] ?? Compass} label={offer.label} title={offer.fullModel} onClick={pick(offer)}
            detail={offer.problem ? `${offer.model} · unavailable` : runsOn(offer)} />
        ))}
      </div>

      <div className="mt-3 border-t border-border pt-2">
        <button
          type="button"
          aria-expanded={more}
          aria-controls={modesId}
          onClick={() => onMore(!more)}
          className="flex min-h-8 w-full min-w-0 items-center gap-2.5 rounded-lg text-left text-[13px]"
        >
          <span className="shrink-0 font-medium">Other modes</span>
          <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground">
            {mode ? `${mode.label} · ${detail(mode)}` : modes.map(({ label }) => label).join(', ')}
          </span>
          <ChevronDown aria-hidden className={cn('size-4 shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[ease]', more && 'rotate-180')} />
        </button>
        <div id={modesId} hidden={!more} className={cn('mt-1.5 grid-cols-2 gap-1', more && 'grid')}>
          {more ? modes.map((offer) => (
            <Card key={offer.kind} row={row(offer)} glyph={MODE_GLYPHS[offer.kind]} label={offer.label} detail={detail(offer)} onClick={() => onPick(offer)} />
          )) : null}
        </div>
      </div>
    </div>
  )
}

function Card({ row, glyph: Glyph, label, detail, title, onClick }: {
  row: { role: 'radio'; type: 'button'; 'aria-checked': boolean; tabIndex: number }
  glyph: LucideIcon
  label: string
  detail: string
  title?: string
  onClick: () => void
}) {
  return (
    <button
      {...row}
      title={title}
      onClick={onClick}
      className={cn(
        'group flex min-w-0 items-center gap-2.5 rounded-2xl px-2.5 py-2.5 text-left ring-1 transition-colors duration-[160ms] ease-[ease] ring-inset',
        'text-muted-foreground ring-transparent hover:bg-tone-1 hover:text-foreground aria-checked:bg-surface-2 aria-checked:text-foreground aria-checked:ring-ok/60',
      )}
    >
      <Glyph aria-hidden className="size-[18px] shrink-0 group-aria-checked:text-ok-fg" />
      <span className="min-w-0 flex-1">
        <span className="block font-heading text-[13.5px] leading-snug font-semibold tracking-[-0.01em] wrap-anywhere">{label}</span>
        <span className="block truncate text-[12px] text-muted-foreground">{detail}</span>
      </span>
    </button>
  )
}
