// Loaded directly by index.html: a broken module graph must not take its own recovery controls with it.
;(() => {
  const panel = document.getElementById('window-recovery')
  const detail = document.getElementById('window-recovery-detail')
  const key = 'hobkin-window-failures'
  let starting = true
  let state = 'starting'
  panel.hidden = true
  const reload = () => location.reload()
  panel.onsubmit = (event) => {
    event.preventDefault()
    window.hobkinRecovery.reload()
  }

  function record(phase, error) {
    const message = String(error?.message ?? error).slice(0, 500)
    try {
      const previous = JSON.parse(localStorage.getItem(key) || '[]')
      const history = Array.isArray(previous) ? previous.slice(-7) : []
      const stack = typeof error?.stack === 'string' ? error.stack.slice(0, 2000) : undefined
      history.push({ at: new Date().toISOString(), phase, message, stack })
      localStorage.setItem(key, JSON.stringify(history))
    } catch { /* Storage may be unavailable; recovery must still work. */ }
    return message
  }

  function fail(phase, error) {
    starting = false
    state = 'window-error'
    clearTimeout(timer)
    panel.hidden = false
    detail.textContent = record(phase, error)
  }

  const timer = setTimeout(() => fail('startup', 'The window has not finished starting.'), 15000)
  window.hobkinRecovery = {
    record, fail, reload,
    status: () => state,
    ready() {
      starting = false
      state = 'ready'
      clearTimeout(timer)
      panel.hidden = true
    },
  }
  // Failed entry downloads have no Error object; an exception during module evaluation does.
  addEventListener('error', (event) => {
    if (starting && (event.error || (event.target?.tagName === 'SCRIPT' && event.target.type === 'module'))) {
      fail('startup', event.error || 'The window code could not load.')
    }
  }, true)
})()
