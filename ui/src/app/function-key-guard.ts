/** AppKit's arrow and function key codes are not typed text. A paste or drop is the user's own. */
const FUNCTION_KEY = /[\uF700-\uF747]/
const TYPED = new Set(['insertText', 'insertCompositionText', 'insertReplacementText'])

export function typesFunctionKey({ inputType, data }: Pick<InputEvent, 'inputType' | 'data'>): boolean {
  return (!inputType || TYPED.has(inputType)) && !!data && /^[\uF700-\uF747]+$/.test(data)
}

function field(target: EventTarget | null): target is HTMLInputElement | HTMLTextAreaElement {
  return !!target && 'tagName' in target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')
}

/** After the control has had its turn, stop only a plain arrow with nowhere left to move. */
function atEdge(event: KeyboardEvent): boolean {
  const { key, target } = event
  if (key !== 'ArrowLeft' && key !== 'ArrowRight') return false
  if (event.defaultPrevented || event.isComposing || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return false
  if (!field(target) || target.readOnly) return false
  const caret = target.selectionStart
  if (caret === null || caret !== target.selectionEnd || (caret !== 0 && caret !== target.value.length)) return false
  const towardStart = (key === 'ArrowLeft') !== target.matches(':dir(rtl)')
  return caret === (towardStart ? 0 : target.value.length)
}

/**
 * WebKit can skip beforeinput or make it non-cancellable. Repair just the insertion before React reads
 * the field. With no payload, inspect only the run at the caret, not pasted characters elsewhere.
 * setRangeText keeps the caret in place and bypasses React's value setter, so real edits still reach it.
 */
function repair({ target, inputType, data }: InputEvent) {
  if (inputType && !TYPED.has(inputType)) return
  if (data && !FUNCTION_KEY.test(data)) return
  if (!field(target)) return
  const end = target.selectionEnd
  if (end === null) {
    // Email fields have no caret API. Use the native setter, not React's per-instance value tracker.
    if (target.type === 'email' && FUNCTION_KEY.test(target.value)) {
      Reflect.set(Object.getPrototypeOf(target), 'value', target.value.replace(/[\uF700-\uF747]/g, ''), target)
    }
    return
  }
  if (end !== target.selectionStart) return
  const value = target.value
  let start = end
  if (data && value.endsWith(data, end)) {
    start -= data.length
  } else {
    while (start > 0 && FUNCTION_KEY.test(value.charAt(start - 1))) start--
  }
  if (start === end) return
  target.setRangeText(value.slice(start, end).replace(/[\uF700-\uF747]/g, ''), start, end, 'end')
}

const events = [['keydown', false], ['beforeinput', true], ['input', true]] as const
interface Listens {
  addEventListener(name: string, listener: (event: Event) => void, capture: boolean): void
  removeEventListener(name: string, listener: (event: Event) => void, capture: boolean): void
}

/** One page-wide guard, including portals and fields mounted later. Replace the previous copy on hot reload. */
const SLOT = Symbol.for('hobkin.function-key-guard')
type Installed = { target: Listens; listener: (event: Event) => void }
const slots = globalThis as Record<symbol, Installed | undefined>

export function installFunctionKeyGuard(target: Listens): void {
  const before = slots[SLOT]
  const listener = (event: Event) => {
    if (event.type === 'input') return repair(event as InputEvent)
    if (event.type === 'keydown') {
      if (atEdge(event as KeyboardEvent)) event.preventDefault()
      return
    }
    // Keep real letters in a mixed composition; input capture will remove only the key codes.
    if (typesFunctionKey(event as InputEvent)) event.preventDefault()
  }
  for (const [name, capture] of events) {
    before?.target.removeEventListener(name, before.listener, capture)
    target.addEventListener(name, listener, capture)
  }
  slots[SLOT] = { target, listener }
}
