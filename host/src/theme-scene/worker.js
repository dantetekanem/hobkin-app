/**
 * Where a theme's own code runs (084-theme-styles): a worker, in a page with no origin, no network and no way to the
 * window. What a drawing has no use for is taken away first. The page adds the theme's code under this, as a function
 * that is given a canvas and answers with the one that draws a picture. This calls it at the pace the window asks for.
 */
const themeScene = (() => {
  const own = {
    say: self.postMessage.bind(self),
    listen: self.addEventListener.bind(self),
    later: self.setTimeout.bind(self),
    never: self.clearTimeout.bind(self),
    now: performance.now.bind(performance),
  }
  const GONE = [
    'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'WebTransport', 'importScripts', 'Worker', 'SharedWorker', 'BroadcastChannel', 'MessageChannel',
    'caches', 'indexedDB', 'navigator', 'postMessage', 'close', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame',
  ]
  for (const name of GONE) {
    for (let holder = self; holder; holder = Object.getPrototypeOf(holder)) {
      // One that cannot be taken away stays behind the page's policy, which lets nothing out.
      if (Object.hasOwn(holder, name)) Reflect.defineProperty(holder, name, { value: undefined, writable: false, configurable: false })
    }
  }

  /** The most of its thread, and of the graphics chip, a scene may keep busy. */
  const BUSY = 1 / 3
  /** How often a picture is looked at: how bright it is, and how long it took until the graphics chip had finished it. */
  const LOOK_EVERY = 48
  /** The window learns the colors of a picture from a copy this many pixels square, as it does an image's. */
  const SEEN = 64
  /** Seconds a color takes to get most of the way to the theme's next one. */
  const EASE = 1.2
  /** The longest step the clock of a scene takes, in seconds: one held for an hour goes on from where it stood. */
  const LONGEST_STEP = 0.25

  const seen = new OffscreenCanvas(SEEN, SEEN).getContext('2d', { willReadFrequently: true })
  seen.imageSmoothingQuality = 'high'

  let canvas = null
  let draw = null
  let size = { width: 1, height: 1, sharpness: 1 }
  let pace = 0
  let timer = 0
  let last = 0
  let time = 0
  let pictures = 0
  let cost = 0
  /** The colors now and the ones they are on their way to: red, green and blue from 0 to 1, by name. */
  let colors = {}
  let next = {}

  const channels = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
  const read = (hexes) => Object.fromEntries(Object.entries(hexes).map(([name, hex]) => [name, channels(hex)]))
  const fail = (error) => {
    draw = null
    own.never(timer)
    own.say({ scene: 'failed', words: String(error?.message ?? error), line: error?.line })
  }

  function fit() {
    canvas.width = Math.max(1, Math.round(size.width * size.sharpness))
    canvas.height = Math.max(1, Math.round(size.height * size.sharpness))
  }

  /** Tells the window what the picture just drawn looks like, so it is held back when words over it would not read. */
  function look() {
    seen.clearRect(0, 0, SEEN, SEEN)
    seen.drawImage(canvas, 0, 0, SEEN, SEEN)
    own.say({ scene: 'seen', pixels: seen.getImageData(0, 0, SEEN, SEEN).data })
  }

  function picture() {
    if (!draw) return
    const began = own.now()
    const step = pace ? Math.min((began - last) / 1000, LONGEST_STEP) : 0
    const share = pace ? 1 - Math.exp(-step / EASE) : 1
    last = began
    time += step
    for (const [name, to] of Object.entries(next)) {
      const from = colors[name] ?? to
      colors[name] = to.map((channel, at) => from[at] + (channel - from[at]) * share)
    }
    const looks = pictures % LOOK_EVERY === 0
    try {
      draw({ ...size, time, colors })
      if (looks) look()
    } catch (error) {
      return fail(error)
    }
    const spent = own.now() - began
    cost = looks ? spent : Math.max(cost, spent)
    if (pictures++ === 0) own.say({ scene: 'picture' })
    if (!pace) return
    own.never(timer)
    timer = own.later(picture, Math.max(1000 / pace, cost / BUSY) - spent)
  }

  /** Goes on, or holds on the picture it shows. */
  function move(to) {
    const held = !pace
    pace = to
    if (!pace) return own.never(timer)
    if (held) last = own.now()
    picture()
  }

  return (scene) => {
    own.listen('message', ({ data }) => {
      if (data.canvas) {
        canvas = data.canvas
        size = data.size
        next = read(data.colors)
        fit()
        canvas.addEventListener('webglcontextlost', () => own.say({ scene: 'lost' }))
        try {
          draw = scene(canvas)
          if (typeof draw !== 'function') throw Error('The code must return the function that draws one picture.')
        } catch (error) {
          return fail(error)
        }
        if (data.pace) move(data.pace)
        else picture()
      } else if (data.colors) {
        next = read(data.colors)
        if (!pace) picture()
      } else if (data.size) {
        size = data.size
        fit()
        picture()
      } else if ('move' in data) move(data.move)
      else if (data.ask) own.say({ scene: 'answer', pictures, cost: Math.round(cost * 100) / 100 })
    })
  }
})()
