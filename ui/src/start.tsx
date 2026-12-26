import { createRoot } from 'react-dom/client'
import '@fontsource-variable/space-grotesk'
import '@fontsource-variable/inter'
import '@fontsource-variable/geist'
import '@fontsource-variable/dm-sans'
import '@fontsource-variable/figtree'
import '@fontsource-variable/jetbrains-mono'
import './styles/globals.css'
import { App } from './app/App.tsx'
import { strictWhenAsked } from './app/strict.ts'
import { startWindowBackdrop } from './app/window-backdrop.ts'
import { startLearningCodeHosts } from './features/review/code-hosts-start.ts'
import { startFileSettings } from './features/settings/start-file-sync.ts'
import { compositorSprings } from './lib/compositor-springs.ts'
import { shell } from './lib/native.ts'

const stopSettingsFile = startFileSettings()
import.meta.hot?.dispose(stopSettingsFile)
// Slides run on the Mac's compositor, so a page busy drawing the next screen never stops one halfway.
const stopSprings = compositorSprings(Element.prototype)
import.meta.hot?.dispose(stopSprings)

// The window learns the code hosts the home names, so their pull request pages open as reviews.
startLearningCodeHosts()
// The Mac window is opaque while the page's own background is solid, and see-through below that (052, A20).
startWindowBackdrop(shell)

// StrictMode only with VITE_STRICT=1: in the development build it draws every component twice.
createRoot(document.getElementById('root')!, {
  onUncaughtError(error) {
    console.error(error)
    window.hobkinRecovery?.fail('window', error)
  },
}).render(strictWhenAsked(<App />))
