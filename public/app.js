// Copy buttons. They are rendered hidden and only appear when this script runs.
const status = document.getElementById('copy-status')

for (const button of document.querySelectorAll('button[data-copy]')) {
  button.hidden = false
  button.addEventListener('click', async () => {
    const pre = document.getElementById(button.dataset.copy)
    try {
      await navigator.clipboard.writeText(pre.textContent)
      button.textContent = 'Copied'
      status.textContent = `Instruction for ${button.dataset.task} copied.`
      clearTimeout(button.resetTimer)
      button.resetTimer = setTimeout(() => {
        button.textContent = 'Copy instruction'
      }, 2000)
    } catch {
      pre.closest('details').open = true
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
