// Language (docs/design.md, Languages). Every page is the same HTML, English with the Japanese beside
// it; style.css shows one of them by `html[data-lang]`. Loaded in <head> without defer, so the language
// is on <html> before the first paint and an English first frame cannot happen. The language is the
// saved choice (localStorage `lang`: en or ja) or, without one, Japanese only when the first language
// of the browser is Japanese, else English. Without JavaScript the page stays English.
// In a function of its own: theme.js, loaded before, has top-level names of the same kind (KEY, root).
;(() => {
  const KEY = 'lang'
  const html = document.documentElement
  const originals = new WeakMap()

  // The saved choice, or null ("Browser language"). When storage is blocked the choice lasts until the page closes.
  let chosen = null
  const read = () => {
    try {
      const value = localStorage.getItem(KEY)
      return value === 'en' || value === 'ja' ? value : null
    } catch {
      return chosen
    }
  }
  const write = (choice) => {
    chosen = choice === 'auto' ? null : choice
    try {
      if (chosen === null) localStorage.removeItem(KEY)
      else localStorage.setItem(KEY, chosen)
    } catch {
      // The choice then lasts only until the page is closed.
    }
  }
  const browser = () =>
    String((navigator.languages && navigator.languages[0]) || navigator.language || '')
      .toLowerCase()
      .startsWith('ja')
      ? 'ja'
      : 'en'
  const current = () => read() ?? browser()

  // Texts in attributes (alt, aria-label, title, the words app.js shows) and the page title carry their
  // Japanese in data-ja-<name>; the English is put back when the language goes back.
  function swapAttributes(lang) {
    for (const element of document.querySelectorAll('[data-i18n]')) {
      let saved = originals.get(element)
      if (!saved) originals.set(element, (saved = {}))
      for (const attribute of [...element.attributes]) {
        if (!attribute.name.startsWith('data-ja-')) continue
        const name = attribute.name.slice('data-ja-'.length)
        if (!(name in saved)) saved[name] = element.getAttribute(name)
        element.setAttribute(name, lang === 'ja' ? attribute.value : saved[name])
      }
    }
    const title = document.querySelector('title[data-ja]')
    if (title) {
      if (!originals.has(title)) originals.set(title, title.textContent)
      title.textContent = lang === 'ja' ? title.getAttribute('data-ja') : originals.get(title)
    }
  }

  function apply(lang) {
    html.dataset.lang = lang
    html.lang = lang
    if (document.readyState !== 'loading') swapAttributes(lang)
  }

  apply(current())
  document.addEventListener('DOMContentLoaded', () => swapAttributes(current()))
  window.addEventListener('storage', (event) => {
    if (event.key === KEY) apply(current())
  })

  document.addEventListener('DOMContentLoaded', () => {
    const button = document.getElementById('lang-button')
    const menu = document.getElementById('lang-menu')
    if (button && menu) {
      const items = [...menu.querySelectorAll('[role="menuitemradio"]')]
      const show = () => {
        const choice = read() ?? 'auto'
        for (const item of items)
          item.setAttribute('aria-checked', String(item.dataset.lang === choice))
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
      const choose = (choice) => {
        write(choice)
        apply(current())
        show()
        close(true)
      }

      show()
      button.hidden = false
      button.addEventListener('click', () => (menu.hidden ? open() : close(true)))
      button.addEventListener('keydown', (event) => {
        if (event.key === 'ArrowDown' && menu.hidden) {
          event.preventDefault()
          open()
        }
      })
      for (const item of items) item.addEventListener('click', () => choose(item.dataset.lang))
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
        if (!menu.hidden && !menu.contains(event.target) && !button.contains(event.target))
          close(false)
      })
    }
  })
})()
