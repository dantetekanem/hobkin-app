/** Appearance is one-way. A reviewed window never receives the settings store, background image, or a command port. */
const attributes: Record<string, readonly string[]> = {
  'data-type': ['space-grotesk', 'inter', 'geist', 'dm-sans', 'figtree'],
  'data-font-size': ['small', 'default', 'large', 'extra-large'],
  'data-palette': ['custom'],
  'data-motion': ['system', 'lively', 'still'],
}
const colors = ['--hb-custom-bg', '--hb-custom-surface', '--hb-custom-text', '--hb-custom-muted', '--hb-custom-accent', '--hb-custom-on-accent', '--hb-border', '--hb-border-strong']
export const appearanceAttributes = ['class', 'style', 'data-photo', ...Object.keys(attributes)]
export const appearanceMessage = 'hobkin:screen-appearance'

export function readScreenAppearance(root: HTMLElement) {
  const settings: Record<string, string> = {}
  for (const [name, options] of Object.entries(attributes)) {
    const value = root.getAttribute(name)
    if (value && options.includes(value)) settings[name] = value
  }
  const ink: Record<string, string> = {}
  for (const name of colors) {
    const value = root.style.getPropertyValue(name).trim()
    if (/^#[\da-f]{6}$/i.test(value)) ink[name] = value
  }
  const opacity = root.hasAttribute('data-photo') ? '1' : root.style.getPropertyValue('--hb-opacity').trim()
  return { type: appearanceMessage, dark: root.classList.contains('dark'), settings, ink, opacity: /^(0(\.\d+)?|1)$/.test(opacity) ? opacity : '1' }
}

/** Called only for a message from the enclosing desktop frame. Missing settings restore the stylesheet defaults. */
export function applyScreenAppearance(root: HTMLElement, value: ReturnType<typeof readScreenAppearance>) {
  root.classList.toggle('dark', value.dark)
  root.classList.toggle('light', !value.dark)
  for (const name of Object.keys(attributes)) {
    if (value.settings[name]) root.setAttribute(name, value.settings[name])
    else root.removeAttribute(name)
  }
  for (const name of colors) {
    if (value.ink[name]) root.style.setProperty(name, value.ink[name])
    else root.style.removeProperty(name)
  }
  root.style.setProperty('--hb-opacity', value.opacity)
}
