// The detective, drawn one letter per pixel, and the string between the clues.

const COLORS: Record<string, string> = { k: '#0d0c18', n: '#7a4a2b', s: '#f2c49b', t: '#e8d9b0', w: '#ffffff', r: '#d8343a', l: '#8fc7ff' }

const DETECTIVE = [
  '...kkkkkk.......',
  '..knnnnnnk......',
  '..knnnnnnk......',
  '.kkkkkkkkkk.....',
  'knnnnnnnnnnk....',
  '.kkssssssk......',
  '..kskssksk......',
  '..kssssssk......',
  '...kssssk.......',
  '..kkttttkk......',
  '.kttkttkttk.....',
  'kttttkkttttk....',
]
export type Mood = 'idle' | 'clean' | 'busy' | 'found'
/** What he holds while checking, and what shows beside him when something is found. */
const EXTRAS: Partial<Record<Mood, [x: number, y: number, rows: string[]]>> = {
  busy: [10, 5, ['.kkkk.', 'kllllk', 'klwllk', 'kllllk', '.kkkk.', '..nk..']],
  found: [13, 2, ['rr', 'rr', 'rr', '..', 'rr']],
}

function draw(ctx: CanvasRenderingContext2D, rows: string[], left = 0, top = 0) {
  rows.forEach((row, y) =>
    [...row].forEach((letter, x) => {
      if (letter === '.') return
      ctx.fillStyle = COLORS[letter]
      ctx.fillRect(left + x, top + y, 1, 1)
    }),
  )
}

const detective = document.getElementById('detective') as HTMLCanvasElement
const glass = document.getElementById('glass') as HTMLCanvasElement

/** Shows how the check is going beside the detective. The text always says it too. */
export function setMood(mood: Mood) {
  for (const canvas of [detective, glass]) canvas.getContext('2d')!.clearRect(0, 0, canvas.width, canvas.height)
  draw(detective.getContext('2d')!, DETECTIVE)
  const extra = EXTRAS[mood]
  if (extra) draw(glass.getContext('2d')!, extra[2], extra[0], extra[1])
  glass.classList.toggle('searching', mood === 'busy')
}

const list = document.getElementById('findings')!
const string = document.getElementById('string') as unknown as SVGSVGElement

/** Runs a string from pin to pin, behind the cards. */
export function drawString() {
  const pins = list.classList.contains('cards') ? [...list.children].map((card) => card as HTMLElement) : []
  const points = pins.map((card) => `${card.offsetLeft + card.offsetWidth / 2},${card.offsetTop + 2}`)
  string.style.height = `${list.offsetHeight}px`
  string.firstElementChild!.setAttribute('points', points.length > 1 ? points.join(' ') : '')
}
new ResizeObserver(drawString).observe(list)
