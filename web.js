// Draws the marks, and the web of notes: a dot for each note, a line between two notes that are linked.
const svg = (tag, props = {}, ...kids) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [name, value] of Object.entries(props)) node.setAttribute(name, value);
  node.append(...kids);
  return node;
};

// Full, half, crossed or empty, so they can be told apart without their colors.
const SIGNS = { 'know it': 'M-6 0a6 6 0 1 0 12 0a6 6 0 1 0 -12 0', rusty: 'M0 -6a6 6 0 0 1 0 12z', forgot: 'M-2.5 -2.5l5 5m0 -5l-5 5' };
const sign = mark => svg('g', { 'data-mark': mark }, svg('circle', { r: 6 }), ...(SIGNS[mark] ? [svg('path', { d: SIGNS[mark] })] : []));

// `label` is for places where the mark is not written next to it.
export const dot = (mark, label) => svg('svg', { class: 'dot', viewBox: '-8 -8 16 16', ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true }) }, sign(mark));

const inLines = title => title.split(/\s+/).reduce((lines, word) => {
  if (lines.length && `${lines.at(-1)} ${word}`.length <= 16) lines.push(`${lines.pop()} ${word}`); else lines.push(word);
  return lines;
}, []);

// All dots push each other away and lines pull them together, until it settles. The same notes always give the same picture.
function place(notes, lines, width, height) {
  const dots = new Map(notes.map((note, i) => [note, { x: Math.cos(i * 2.4) * Math.sqrt(i + 1), y: Math.sin(i * 2.4) * Math.sqrt(i + 1) }]));
  const all = [...dots.values()], rounds = Math.min(300, Math.ceil(2e7 / all.length ** 2)); // shortcut: fewer rounds from about 260 notes, use a faster method if a big web looks messy
  const push = (a, b, force) => {
    const x = a.x - b.x || 0.01, y = a.y - b.y, far = Math.hypot(x, y), by = force(far) / far;
    a.dx += x * by; a.dy += y * by; b.dx -= x * by; b.dy -= y * by;
  };
  for (let round = 0; round < rounds; round++) {
    for (const d of all) { d.dx = -d.x * 0.1; d.dy = -d.y * 0.1; } // a little towards the middle, so that loose dots stay close
    all.forEach((a, i) => { for (let j = i + 1; j < all.length; j++) push(a, all[j], far => 1 / far); });
    for (const [a, b] of lines) push(dots.get(a), dots.get(b), far => -far * far);
    const most = 0.3 * (1 - round / rounds);
    for (const d of all) { const far = Math.hypot(d.dx, d.dy) || 1, step = Math.min(far, most) / far; d.x += d.dx * step; d.y += d.dy * step; }
  }
  const fit = (axis, from, to) => { // use the whole area, with room for the titles
    const values = all.map(d => d[axis]), low = Math.min(...values), size = Math.max(...values) - low;
    for (const d of all) d[axis] = Math.round(size > 0.01 ? from + (d[axis] - low) / size * (to - from) : (from + to) / 2);
  };
  fit('x', 64, width - 64); fit('y', 16, height - 56);

  notes.forEach(note => { const lines = inLines(note.title); Object.assign(dots.get(note), { wide: 6.5 * Math.max(...lines.map(line => line.length)) + 8, tall: 24 + 15 * lines.length }); });
  const keepIn = (value, low, high) => Math.max(low, Math.min(high, value));
  for (let round = 0, moved = true; moved && round < rounds; round++) { // move titles that cover each other apart
    moved = false;
    all.forEach((a, i) => { for (const b of all.slice(i + 1)) {
      const x = (a.wide + b.wide) / 2 - Math.abs(a.x - b.x), y = Math.min(a.y + a.tall, b.y + b.tall) - Math.max(a.y, b.y);
      if (x <= 0 || y <= 0) continue;
      const axis = x < y ? 'x' : 'y', by = (Math.min(x, y) + 1) / 2 * (a[axis] < b[axis] ? -1 : 1);
      a[axis] += by; b[axis] -= by; moved = true;
      for (const d of [a, b]) { d.x = keepIn(d.x, d.wide / 2, width - d.wide / 2); d.y = keepIn(d.y, 16, height - d.tall); }
    } });
  }
  return dots;
}

export function drawWeb(notes, lines, { width, height, label, here, linkTo }) {
  const dots = place(notes, lines, width, height);
  return svg('svg', { class: 'web', viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label },
    ...lines.map(pair => { const [a, b] = pair.map(note => dots.get(note)); return svg('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y }); }),
    ...notes.map(note => {
      const { x, y } = dots.get(note);
      return svg('a', { href: linkTo(note), transform: `translate(${x} ${y})`, 'aria-label': `${note.title}, ${note.mark || 'not marked'}`, ...(note === here ? { 'aria-current': 'page' } : {}) },
        svg('circle', { r: 22, class: 'press' }), sign(note.mark),
        svg('text', { y: 8 }, ...inLines(note.title).map(words => { const line = svg('tspan', { x: 0, dy: 15 }); line.textContent = words; return line; })));
    }));
}
