export const CONTROL_KEYS = { m: 'message', i: 'interrupt', x: 'stop' } as const

/** A held key must not stop another agent when the selected row disappears. */
export function controlKey(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'isComposing' | 'metaKey' | 'ctrlKey' | 'altKey'>) {
  if (event.metaKey || event.ctrlKey || event.altKey || event.repeat || event.isComposing) return null
  const key = event.key.toLowerCase()
  return key === 'm' || key === 'i' || key === 'x' ? key : null
}
