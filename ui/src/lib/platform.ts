export const isMac = globalThis.navigator?.platform?.startsWith('Mac') ?? true

/** A shortcut in this keyboard's words: off a Mac, `⌘K` is `Ctrl+K` and `⌃⌥W` is `Ctrl+Alt+W`. */
export function keyLabel(keys: string, mac = isMac): string {
  if (mac) return keys
  const control = !keys.includes('⌘') && /[⌥↵⇥]/.test(keys) ? 'Ctrl' : 'Super'
  const names: Record<string, string> = { '⌘': 'Ctrl', '⌃': control, '⌥': 'Alt', '⇧': 'Shift' }
  return keys.replace(/([⌘⌃⌥⇧])(?=(\S?))/g, (_, key: string, next: string) => names[key] + (next ? '+' : ''))
}

/**
 * Off a Mac, Control does Command's work and Super does Control's. Control stays itself with Alt, with Tab, and with
 * Enter in a text box, where it sends. No shortcut here is Command with any of those.
 */
export function swapCommand(event: KeyboardEvent | MouseEvent): void {
  const { ctrlKey, metaKey } = event
  if (!event.isTrusted || ctrlKey === metaKey || event.altKey) return
  if ('key' in event && (event.key === 'Tab' || (event.key === 'Enter' && (event.target as Element).matches('input, textarea, [contenteditable]')))) return
  Object.defineProperties(event, { ctrlKey: { value: metaKey }, metaKey: { value: ctrlKey } })
}

/** Runs before any other listener, so every shortcut in the app keeps its one Mac definition. */
export function listenForControl(): void {
  for (const type of ['keydown', 'keyup', 'click'] as const) window.addEventListener(type, swapCommand, true)
}
