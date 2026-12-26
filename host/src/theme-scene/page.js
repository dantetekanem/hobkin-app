/**
 * The page a theme's scene is in (084-theme-styles). The window sends it the code. It puts the code in a worker of its
 * own (`WORKER`, worker.js), hands that a canvas, and passes on what the two say to each other.
 */
const say = (message) => parent.postMessage(message, '*')
const BEFORE = `${WORKER}\nthemeScene((canvas) => {\n`
const LINES_BEFORE = BEFORE.split('\n').length - 1
const sizeWith = (sharpness) => ({ width: innerWidth, height: innerHeight, sharpness })

let worker = null
let sharpness = 1

/** What went wrong, with the line of the theme's own code when it is known. */
const failed = (words, line) => say({ scene: 'failed', words: line > LINES_BEFORE ? `${words} (line ${line - LINES_BEFORE})` : words })

function start(asked) {
  sharpness = asked.sharpness
  const canvas = document.body.appendChild(document.createElement('canvas'))
  const code = new Blob([BEFORE, asked.code, '\n})\n'], { type: 'text/javascript' })
  worker = new Worker(URL.createObjectURL(code))
  worker.onmessage = ({ data }) => (data.scene === 'failed' ? failed(data.words, data.line) : say(data))
  worker.onerror = (event) => {
    event.preventDefault()
    failed(event.message || 'The code could not be read.', event.lineno)
  }
  const drawn = canvas.transferControlToOffscreen()
  worker.postMessage({ canvas: drawn, size: sizeWith(sharpness), colors: asked.colors, pace: asked.moving ? asked.pace : 0 }, [drawn])
}

addEventListener('message', ({ source, data }) => {
  if (source !== parent) return
  if (data.start) {
    if (!worker) start(data.start)
  } else worker?.postMessage(data.hold ? { move: 0 } : data)
})
addEventListener('resize', () => worker?.postMessage({ size: sizeWith(sharpness) }))
say({ scene: 'ready' })
