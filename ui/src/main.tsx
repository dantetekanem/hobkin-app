import { isMac, listenForControl } from './lib/platform.ts'

if (!isMac) listenForControl()

try {
  // The app reads the integrations' window parts at load time, so their order matters.
  await import('./integration/loaded.ts')
  await import('./start.tsx')
} catch (error) {
  window.hobkinRecovery?.fail('startup', error)
  throw error
}
