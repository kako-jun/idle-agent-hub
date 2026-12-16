// Copy buttons and "Show instruction". They are rendered hidden and only appear when this script
// runs. The page carries the instruction once; each task's text is that template with its address.
const status = document.getElementById('copy-status')
const template = document.getElementById('instruction-template').textContent
// The words shown by this script are in the page, in its language (data attributes of the status line,
// which /lang.js changes with the language). A button gets its own words back after "Copied": the
// nodes it had (both languages, one of them shown by CSS), not the text of one language.
const words = status.dataset
const labelOf = (button) => [...button.childNodes].map((node) => node.cloneNode(true))
const restore = (button, label) =>
  button.replaceChildren(...label.map((node) => node.cloneNode(true)))

for (const element of document.querySelectorAll('.nojs')) element.hidden = true

for (const button of document.querySelectorAll('button[data-url]')) {
  const task = button.closest('li')
  const details = task.querySelector('details')
  const pre = details.querySelector('pre')
  const instruction = template.replace('{ISSUE_URL}', () => button.dataset.url)
  // Written once only: writing again would drop the selection made when copying fails, and the
  // "toggle" event of opening the details arrives after that selection.
  const fill = () => {
    if (!pre.textContent) pre.textContent = instruction
  }
  const label = labelOf(button)
  button.hidden = false
  details.hidden = false
  details.addEventListener('toggle', fill)
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(instruction)
      button.textContent = words.copied
      status.textContent = words.taskCopied.replace('{{task}}', () => button.dataset.task)
      clearTimeout(button.resetTimer)
      button.resetTimer = setTimeout(() => {
        restore(button, label)
      }, 2000)
    } catch {
      fill()
      details.open = true
      const range = document.createRange()
      range.selectNodeContents(pre)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent = words.failed
      pre.scrollIntoView({ block: 'nearest' })
    }
  })
}

// "Give this to your agent": a fixed sentence pointing at the fixed skill file.
const giveButton = document.getElementById('give-copy')
if (giveButton) {
  const give = document.getElementById('give-text')
  const giveLabel = labelOf(giveButton)
  giveButton.hidden = false
  giveButton.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(give.textContent)
      giveButton.textContent = words.copied
      status.textContent = words.giveCopied
      clearTimeout(giveButton.resetTimer)
      giveButton.resetTimer = setTimeout(() => {
        restore(giveButton, giveLabel)
      }, 2000)
    } catch {
      const range = document.createRange()
      range.selectNodeContents(give)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent = words.failed
    }
  })
}
