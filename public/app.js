// Copy buttons and "Show instruction". They are rendered hidden and only appear when this script
// runs. The page carries the instruction once; each task's text is that template with its address.
const status = document.getElementById('copy-status')
const template = document.getElementById('instruction-template').textContent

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
  button.hidden = false
  details.hidden = false
  details.addEventListener('toggle', fill)
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(instruction)
      button.textContent = 'Copied'
      status.textContent = `Instruction for ${button.dataset.task} copied.`
      clearTimeout(button.resetTimer)
      button.resetTimer = setTimeout(() => {
        button.textContent = 'Copy instruction'
      }, 2000)
    } catch {
      fill()
      details.open = true
      const range = document.createRange()
      range.selectNodeContents(pre)
      const selection = window.getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      status.textContent =
        'Copy failed. The text is selected: press Ctrl+C, or long-press and choose Copy.'
      pre.scrollIntoView({ block: 'nearest' })
    }
  })
}
