// Language switch (docs/design.md, Languages). The choice is the cookie `lang` (en or ja); no cookie
// means "Browser language", which the server answers from Accept-Language. Loaded with `defer`, as a
// file of its own: the page has no inline script. Without this script the footer links do the job.
// In a function of its own: theme.js, loaded before, has top-level names of the same kind (KEY, root).
;(() => {
  const KEY = 'lang'
  const YEAR = 60 * 60 * 24 * 365

  function saved() {
    const pair = document.cookie.split(';').find((part) => part.trim().startsWith(`${KEY}=`))
    const value = pair ? pair.split('=')[1].trim() : ''
    return value === 'en' || value === 'ja' ? value : 'auto'
  }

  function save(choice) {
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    document.cookie =
      choice === 'auto'
        ? `${KEY}=; Path=/; Max-Age=0; SameSite=Lax${secure}`
        : `${KEY}=${choice}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure}`
  }

  const root = document.getElementById('lang-switch')
  const button = document.getElementById('lang-button')
  const menu = document.getElementById('lang-menu')
  if (root && button && menu) {
    const items = [...menu.querySelectorAll('[role="menuitemradio"]')]
    const show = () => {
      const choice = saved()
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
      save(choice)
      // "Browser language" goes to the English address: the server sends a Japanese browser on from there.
      const target = choice === 'ja' ? root.dataset.ja : root.dataset.en
      // "Browser language" always asks the server again: from the English address it may lead to /ja/.
      if (choice !== 'auto' && target === location.pathname) {
        show()
        close(true)
      } else {
        location.assign(target)
      }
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
})()
