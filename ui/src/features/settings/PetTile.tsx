import { X } from 'lucide-react'
import { motion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Hob } from '@/avatar/Hob.tsx'
import { PET_CHOICES, PET_CHOICE_LABEL, type PetChoice } from '@/avatar/pets.ts'
import { usePetChoice } from '@/avatar/use-pet.ts'
import { petKey, type PetDesign } from '@/avatar/custom-pet.ts'
import type { PetsAction } from 'hobkin/src/cli/pets-settings-contract.mjs'
import { paintedPetPreviews, registerPetControls } from './pets-settings-window.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useHost } from '@/lib/host/index.ts'
import { Button } from '@/components/ui/button.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { Tile } from './SettingsScreen.tsx'
import { useSettings } from './store.ts'

/**
 * Built-in pets, saved designs and No Pet. The one picked cheers, and every hobkin in the
 * window changes with it. Left and Right move between them, as in any radio group.
 */
export function PetTile() {
  const pet = usePetChoice()
  const library = useSettings(state => state.customPets)
  const choices = [...PET_CHOICES, ...library.map(petKey)]
  const labels: Record<PetChoice, string> = { ...PET_CHOICE_LABEL, ...Object.fromEntries(library.map(p => [petKey(p), p.name])) }
  const setPet = useSettings((state) => state.setPet)
  const bridge = useRef<HTMLDivElement>(null)
  const requestInput = useRef<HTMLInputElement>(null)
  const [request, setRequest] = useState('')
  const [preview, setPreview] = useState<{action:Extract<PetsAction,{kind:'pets-preview'}>;design?:PetDesign}|null>(null)
  const previewNode = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    const node = previewNode.current
    if (!node || !preview) return
    paintedPetPreviews.set(node,preview.action)
    return () => { paintedPetPreviews.delete(node) }
  }, [preview])
  useLayoutEffect(() => {
    if (!bridge.current) return
    return registerPetControls(bridge.current, action => {
      if (action.kind === 'pets-preview') {
        const design = useSettings.getState().customPets.find(p => petKey(p) === action.ref)
        setPreview({action,design})
        return true
      }
      const input = requestInput.current
      if (!input || input.value || input.disabled || !input.isConnected || !input.getClientRects().length || input.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert]')) return false
      input.scrollIntoView({block:'nearest',inline:'nearest'})
      input.focus({preventScroll:true})
      if (input.ownerDocument.activeElement !== input) return false
      setRequest(action.text)
      return true
    })
  }, [])
  const [cheering, setCheering] = useState<PetChoice | null>(null)

  useEffect(() => {
    if (!cheering) return
    const done = setTimeout(() => setCheering(null), 1600)
    return () => clearTimeout(done)
  }, [cheering])

  const choose = (next: PetChoice) => {
    if (next === pet) return
    setPet(next)
    setCheering(next)
  }

  return (
    <Tile name="Pet" value={labels[pet]} className="col-span-6 @max-[820px]:col-span-2">
      <div ref={bridge}>
        <div
          role="radiogroup"
          aria-label="Pet"
          className="grid grid-cols-5 gap-2 @max-[820px]:grid-cols-2"
          onKeyDown={(event) => {
            const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
            if (step === 0 || !(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'radio') return

            const next = choices[(choices.indexOf(pet) + step + choices.length) % choices.length]!
            event.currentTarget.querySelector<HTMLElement>(`[data-value="${next}"]`)?.focus()
            choose(next)
            event.preventDefault()
          }}
        >
          {choices.map((option) => {
            const selected = option === pet
            const saved = library.find(design => petKey(design) === option)
            return (
              <div key={option} className="relative">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={labels[option]}
                  data-value={option}
                  // The chosen one is this group's stop in the walk.
                  data-stop={selected ? '' : undefined}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => choose(option)}
                  className={cn(
                    'relative flex w-full flex-col items-center gap-1 rounded-2xl pt-3 pb-2 outline-offset-0',
                    'transition-colors duration-[160ms] ease-[ease]',
                    selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {selected ? <motion.span layoutId="choice-pet" className="absolute inset-0 rounded-2xl bg-tone-1" transition={spring.pill} /> : null}
                  <Hob
                    pet={option}
                    mood={cheering === option ? 'happy' : 'idle'}
                    size={92}
                    still={!selected}
                    title={labels[option]}
                    className="relative"
                  />
                  <span className="relative text-[13px] font-medium">{labels[option]}</span>
                </button>
                {saved && (
                  <button
                    type="button"
                    aria-label={`Remove ${saved.name} from my pets`}
                    title={`Remove ${saved.name}`}
                    onClick={() => useSettings.getState().removePet(saved.id)}
                    className="absolute top-2 left-1/2 ml-5 grid size-6 place-items-center rounded-full border border-border bg-background text-muted-foreground hover:text-foreground focus-visible:outline-2"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
        </div>
        {preview && <section ref={previewNode} data-pet-mood-preview aria-label="Pet mood preview" className="mt-3 flex items-center gap-3">
          <Hob pet={preview.action.ref} design={preview.design} mood={preview.action.mood} size={84} title={preview.design?.name ?? labels[preview.action.ref]} />
          <span>{preview.design?.name ?? labels[preview.action.ref]} · {preview.action.mood} · preview only</span>
          <Button type="button" onClick={() => setPreview(null)}>Close preview</Button>
        </section>}
        <OrderPet inputRef={requestInput} request={request} setRequest={setRequest} />
      </div>
    </Tile>
  )
}

function OrderPet({ inputRef, request, setRequest }: { inputRef: RefObject<HTMLInputElement | null>; request: string; setRequest: (text: string) => void }) {
  const connected = useHost(state => state.link === 'open')
  const [sending, setSending] = useState(false)
  const [note, setNote] = useState('')
  const send = async () => {
    if (!connected || sending || !request.trim()) return
    setSending(true)
    try {
      const sent = await useChat.getState().send(`Design a custom Hobkin pet: ${request.trim()}\nReply with a hobkin-pet JSON fence: id (lowercase slug), name, color and eyes (#rrggbb), body, left and right (closed absolute M/L/Q/C/Z paths). Draw around eyes at 84,138 and 116,138, feet at y=190, and appendages pivoting at 74,90 and 126,90. Do not change files.`)
      setNote(sent ? 'Look in chat to preview your pet and choose Use.' : useChat.getState().problem ?? 'Not sent. Try again.')
      if (sent) setRequest('')
    } catch {
      setNote('Not sent. Try again.')
    } finally {
      setSending(false)
    }
  }
  return (
    <form onSubmit={e => { e.preventDefault(); void send() }} className="mt-3 grid gap-2 border-t border-border pt-4">
      <label htmlFor="pet-request" className="text-sm font-medium">Design a custom pet</label>
      <div className="flex gap-2">
        <input ref={inputRef} id="pet-request" data-stop="" className="min-w-0 flex-1 rounded-xl border border-border-strong bg-tone-1 px-3 py-2 text-sm" value={request} disabled={sending} onChange={e => setRequest(e.target.value)} placeholder="A copper fox with long, crooked ears" maxLength={800} />
        <Button type="submit" disabled={!connected || sending || !request.trim()}>{sending ? 'Sending…' : 'Ask hobkin'}</Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">{!connected ? 'Connect to hobkin to design a pet.' : note || 'Describe its shape and colors. Preview all 18 moods in chat before choosing it.'}</p>
    </form>
  )
}
