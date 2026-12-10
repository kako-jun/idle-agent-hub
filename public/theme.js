// Colour mode (docs/design.md 7.3). Loaded in <head> without defer, so the saved choice is on <html>
// before the first paint. The CSS follows the system by itself when the mode is "auto" or missing.
const MODES = ['auto', 'light', 'dark']
const KEY = 'color-mode'
const root = document.documentElement

function saved() {
  try {
    const value = localStorage.getItem(KEY)
    return MODES.includes(value) ? value : 'auto'
  } catch {
    return 'auto'
  }
}

root.dataset.colorMode = saved()

document.addEventListener('DOMContentLoaded', () => {
  const button = document.getElementById('theme-button')
  const menu = document.getElementById('theme-menu')
  if (!button || !menu) return
  const items = [...menu.querySelectorAll('[role="menuitemradio"]')]
  const isDark = () =>
    root.dataset.colorMode === 'dark' ||
    (root.dataset.colorMode !== 'light' && !matchMedia('(prefers-color-scheme: light)').matches)

  const show = () => {
    const mode = root.dataset.colorMode
    for (const item of items) item.setAttribute('aria-checked', String(item.dataset.mode === mode))
    button.dataset.shown = isDark() ? 'dark' : 'light'
  }
  const close = (focusButton) => {
    menu.hidden = true
    button.setAttribute('aria-expanded', 'false')
    if (focusButton) button.focus()
  }
  const open = () => {
    show()
    menu.hidden = false
    button.setAttribute('aria-expanded', 'true')
    ;(items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0]).focus()
  }
  const choose = (mode) => {
    root.dataset.colorMode = mode
    try {
      localStorage.setItem(KEY, mode)
    } catch {
      // The choice then lasts only until the page is closed.
    }
    show()
    close(true)
  }

  show()
  matchMedia('(prefers-color-scheme: light)').addEventListener('change', show)
  button.hidden = false
  button.addEventListener('click', () => (menu.hidden ? open() : close(true)))
  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' && menu.hidden) {
      event.preventDefault()
      open()
    }
  })
  for (const item of items) item.addEventListener('click', () => choose(item.dataset.mode))
  menu.addEventListener('keydown', (event) => {
    const at = items.indexOf(document.activeElement)
    const move = { ArrowDown: 1, ArrowUp: -1 }[event.key]
    if (move) {
      event.preventDefault()
      items[(at + move + items.length) % items.length].focus()
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      items[event.key === 'Home' ? 0 : items.length - 1].focus()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close(true)
    } else if (event.key === 'Tab') {
      close(false)
    }
  })
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target)) close(false)
  })
})
