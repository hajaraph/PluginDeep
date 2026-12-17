const $ = selector => document.querySelector(selector)
const main = $('main')
const nav = $('nav')
const files = [...main.querySelectorAll('details')]
const narrow = matchMedia('(max-width:940px)')

function showList(show) {
  nav.hidden = !show
  $('#list').setAttribute('aria-expanded', String(show))
  $('#list').setAttribute('aria-pressed', String(show))
}
function layout(inline) {
  const block = [...main.querySelectorAll('.hunk')].find(el => el.offsetHeight && el.getBoundingClientRect().bottom > main.offsetTop + 42)
  document.body.classList.toggle('inline', inline)
  $('#inline').setAttribute('aria-pressed', String(inline))
  $('#split').setAttribute('aria-pressed', String(!inline))
  if (block && main.scrollTop) block.scrollIntoView()
}

function activeFile() {
  const current = files.findIndex(file => file.getBoundingClientRect().bottom > main.offsetTop + 10)
  for (const button of nav.children) button.setAttribute('aria-current', String(Number(button.dataset.file) === current))
  $('#fold').hidden = !files.some(file => file.open)
  $('#unfold').hidden = !$('#fold').hidden
}

function move(direction) {
  const blocks = [...main.querySelectorAll('.hunk')].filter(el => el.offsetHeight)
  if (!blocks.length) return
  const offset = el => el.getBoundingClientRect().top - main.offsetTop - 48
  const end = main.scrollTop + main.clientHeight >= main.scrollHeight - 2
  const block = direction > 0 ? (!end && blocks.find(el => offset(el) > 2)) || blocks[0] :
    blocks.reverse().find(el => offset(el) < -2) || blocks[0]
  block.scrollIntoView()
}

$('#list').onclick = () => showList(nav.hidden)
$('#split').onclick = () => layout(false)
$('#inline').onclick = () => layout(true)
$('#next').onclick = () => move(1)
$('#prev').onclick = () => move(-1)
$('#fold').onclick = () => files.forEach(file => { file.open = false })
$('#unfold').onclick = () => files.forEach(file => { file.open = true })
nav.onclick = event => {
  const button = event.target.closest('button')
  if (!button) return
  const file = files[button.dataset.file]
  file.open = true
  file.scrollIntoView()
  if (narrow.matches) showList(false)
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !nav.hidden) {
    showList(false)
    $('#list').focus()
  }
})
main.addEventListener('pointerdown', () => { if (narrow.matches) showList(false) })
main.addEventListener('scroll', activeFile)
main.addEventListener('toggle', activeFile, true)
narrow.onchange = () => showList(!narrow.matches)
showList(!narrow.matches)
layout(matchMedia('(max-width:680px)').matches)
const selected = Number(main.dataset.selected)
if (selected > 0) files[selected]?.scrollIntoView()
activeFile()
