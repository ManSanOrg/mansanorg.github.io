// Draws the marks, and the web: a dot for each note, or a bubble for each topic, and a line between two that are linked.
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

const inLines = (title, most) => title.split(/\s+/).map(word => ([...word].length > most + 2 ? `${[...word].slice(0, most).join('')}…` : word)).reduce((lines, word) => {
  if (lines.length && `${lines.at(-1)} ${word}`.length <= most) lines.push(`${lines.pop()} ${word}`); else lines.push(word);
  return lines;
}, []);

// An item is a note, or a topic: { key, title, notes, r, inside }. A big bubble has its name `inside`, a small one below it.
// Its room (`sizeOf`) is also where it can be pressed. No two get the same room, so a press never opens another one.
const roomIn = r => Math.floor((2 * r - 16) / 7.3); // letters
export const fitsIn = (title, r) => title.split(/\s+/).every(word => word.length <= roomIn(r)) && inLines(title, roomIn(r)).length <= 3;
function rowsOf(item) {
  const rows = inLines(item.title, item.inside ? roomIn(item.r) : item.notes ? 14 : 16);
  return item.notes && !item.inside && rows.length > 2 ? [rows[0], `${rows[1]}…`] : rows;
}
function sizeOf(item) {
  if (item.inside) return { wide: 2 * item.r + 14, up: item.r + 8, down: item.r + 8 };
  const rows = rowsOf(item), name = Math.max(44, 6.7 * Math.max(...rows.map(row => row.length)) + 8);
  return item.notes ? { wide: Math.max(2 * item.r + 16, name), up: item.r + 9, down: item.r + 14 + 15 * rows.length } : { wide: name, up: 14, down: 15 + 15 * rows.length };
}
function rowsFor(sizes, width) { // when they stand in rows
  const most = side => Math.max(...sizes.map(d => d[side]));
  return { rows: Math.ceil(sizes.length / Math.max(1, Math.floor(width / most('wide')))), up: most('up'), down: most('down') };
}
export function roomFor(items, width) { const { rows, up, down } = rowsFor(items.map(sizeOf), width); return rows * (up + down); } // the least height a web needs
export const SMALL = { r: 22, wide: 106, high: 97 }; // the most room a small bubble with its name takes

const keepIn = (value, low, high) => Math.max(low, Math.min(high, value));
const stay = (d, width, height) => { d.x = keepIn(d.x, d.wide / 2, width - d.wide / 2); d.y = keepIn(d.y, d.up, height - d.down); };

// Linked dots pull each other together and all push each other away, until it settles. The same notes always give the same picture.
function arrange(all, pairs, width, height) {
  all.forEach((d, i) => { d.x = Math.cos(i * 2.4) * Math.sqrt(i + 1); d.y = Math.sin(i * 2.4) * Math.sqrt(i + 1); });
  const rounds = Math.min(300, Math.ceil(6e6 / all.length ** 2)); // shortcut: fewer rounds from about 140 notes, use a faster method if a big web looks messy or opens slowly
  const push = (a, b, force) => {
    const x = a.x - b.x || 0.01, y = a.y - b.y, by = force(x * x + y * y); // the force divided by the distance
    a.dx += x * by; a.dy += y * by; b.dx -= x * by; b.dy -= y * by;
  };
  for (let round = 0; round < rounds; round++) {
    for (const d of all) { d.dx = -d.x * 0.1; d.dy = -d.y * 0.1; } // a little towards the middle, so that loose groups stay close
    all.forEach((a, i) => { for (let j = i + 1; j < all.length; j++) push(a, all[j], square => 1 / square); });
    for (const [a, b] of pairs) push(a, b, square => -Math.sqrt(square));
    const most = 0.3 * (1 - round / rounds);
    for (const d of all) { const far = Math.hypot(d.dx, d.dy) || 1, step = Math.min(far, most) / far; d.x += d.dx * step; d.y += d.dy * step; }
  }
  const most = side => Math.max(...all.map(d => d[side])), fit = (axis, from, to) => { // use the whole area, with room for the titles
    const values = all.map(d => d[axis]), low = Math.min(...values), size = Math.max(...values) - low;
    for (const d of all) d[axis] = size > 0.01 ? from + (d[axis] - low) / size * (to - from) : (from + to) / 2;
  };
  fit('x', most('wide') / 2, width - most('wide') / 2); fit('y', most('up'), height - most('down'));
}

// Finds a free place for one more dot: near the ones it is linked with, otherwise near the middle.
function addTo(there, d, friends, width, height) {
  let best = -Infinity, x = width / 2, y = height / 2;
  const apart = (px, py, o) => Math.max(Math.abs(px - o.x) / ((d.wide + o.wide) / 2), Math.abs(py - o.y) / ((d.up + d.down + o.up + o.down) / 2));
  for (let i = 0; i < 400; i++) { // from the middle outwards
    const far = Math.sqrt(i / 400) * 0.72, px = width * (0.5 + far * Math.cos(i * 2.4)), py = height * (0.5 + far * Math.sin(i * 2.4));
    if (px < d.wide / 2 || px > width - d.wide / 2 || py < d.up || py > height - d.down) continue;
    const free = Math.min(1.3, ...there.map(o => apart(px, py, o))), away = friends.reduce((sum, o) => sum + apart(px, py, o), 0) / (friends.length || 1);
    if (free * 4 - away * 0.4 > best + 1e-9) { best = free * 4 - away * 0.4; [x, y] = [px, py]; }
  }
  Object.assign(d, { x, y }); there.push(d);
}

// Moves titles and bubbles that cover each other apart.
function settle(all, width, height) {
  const rounds = Math.min(300, Math.ceil(2e7 / all.length ** 2));
  let moved = true;
  for (let round = 0; moved && round < rounds; round++) {
    const forced = round % 60 > 40 && (round % 120 > 60 ? 'x' : 'y'); // the short way does not always have room, so now and then all go the same way
    moved = false;
    for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
      const a = all[i], b = all[j], x = (a.wide + b.wide) / 2 - Math.abs(a.x - b.x), y = Math.min(a.y + a.down, b.y + b.down) - Math.max(a.y - a.up, b.y - b.up);
      if (x <= 0 || y <= 0) continue;
      const axis = forced || (x < y ? 'x' : 'y'), by = ((axis === 'x' ? x : y) + 1) / 2 * (a[axis] < b[axis] ? -1 : 1);
      a[axis] += by; b[axis] -= by; moved = true;
      stay(a, width, height); stay(b, width, height);
    }
  }
  if (moved) inRows(all, width, height);
}

// When that finds no way: in rows, each as near as possible to where it was. `roomFor` made sure that they fit.
function inRows(all, width, height) {
  const { rows, up, down } = rowsFor(all, width), sorted = [...all].sort((a, b) => a.y - b.y);
  for (let row = 0; row < rows; row++) sorted.splice(0, Math.ceil(sorted.length / (rows - row))).sort((a, b) => a.x - b.x)
    .forEach((d, i, some) => { d.x = width * (i + 0.5) / some.length; d.y = height * (row + 0.5) / rows + (up - down) / 2; });
}

// A line that would run behind another dot or bubble bends around it. If there is no way around, it is drawn faintly.
function path(a, b, all, width, height) {
  const x = b.x - a.x, y = b.y - a.y, far = Math.hypot(x, y) || 1;
  const near = all.filter(o => o !== a && o !== b).map(o => ({ round: o.round, along: ((o.x - a.x) * x + (o.y - a.y) * y) / far, off: ((o.y - a.y) * x - (o.x - a.x) * y) / far })) // seen from the line: how far along it, and how far off
    .filter(o => Math.abs(o.off) < 140 + o.round && o.along > -o.round && o.along < far + o.round);
  let least = Infinity, best;
  for (const aside of [0, 20, -20, 40, -40, 60, -60, 80, -80, 110, -110, 140, -140]) {
    const bend = t => 4 * t * (1 - t) * aside;
    let hits = near.filter(o => {
      for (let at = Math.max(0, o.along - o.round); at < Math.min(far, o.along + o.round); at += 4) if (Math.hypot(at - o.along, bend(at / far) - o.off) < o.round) return true;
      return false;
    }).length;
    for (let t = 0.05; t < 1; t += 0.05) {
      const px = a.x + x * t - y / far * bend(t), py = a.y + y * t + x / far * bend(t);
      if (px < 4 || px > width - 4 || py < 4 || py > height - 4) hits++;
    }
    if (hits < least) { least = hits; best = [(a.x + b.x) / 2 - y / far * aside * 2, (a.y + b.y) / 2 + x / far * aside * 2]; }
    if (!hits) break;
  }
  return svg('path', { d: `M${a.x} ${a.y}Q${best.map(n => n.toFixed(1)).join(' ')} ${b.x} ${b.y}`, class: least ? 'line faint' : 'line' });
}

// Around a topic: an arc for each mark, as long as its share of the notes, but never too short for its sign.
function ring({ notes, r }) {
  const shares = new Map(['know it', 'rusty', 'forgot', ''].map(mark => [mark, notes.filter(note => note.mark === mark).length / notes.length]).filter(([, share]) => share).map(([mark, share]) => [mark, Math.max(share, 18 / (2 * Math.PI * r))]));
  const total = [...shares.values()].reduce((a, b) => a + b), at = share => [r * Math.sin(2 * Math.PI * share), -r * Math.cos(2 * Math.PI * share)].map(n => n.toFixed(1)).join(' ');
  let from = 0;
  return [...shares].flatMap(([mark, part]) => {
    const share = part / total, start = from, end = from += share, gap = 1.5 / (2 * Math.PI * r) + 0.004;
    const arc = share === 1 ? svg('circle', { r, class: 'arc', 'data-mark': mark }) : svg('path', { d: `M${at(start + gap)}A${r} ${r} 0 ${share > 0.5 ? 1 : 0} 1 ${at(end - gap)}`, class: 'arc', 'data-mark': mark });
    return [arc, svg('g', { transform: `translate(${at(share === 1 ? 0 : (start + end) / 2)})` }, svg('circle', { r: 8, class: 'gap' }), sign(mark))];
  });
}

const words = (rows, props) => svg('text', props, ...rows.map((text, i) => { const row = svg('tspan', { x: 0, ...(i ? { dy: 15 } : {}) }); row.textContent = text; return row; }));

const across = width => Math.max(1, Math.floor(width / SMALL.wide));
export function belowHeight(count, width) { let rows = 0; for (let left = count; left > 0; rows++) left -= Math.max(1, across(width) - rows % 2); return rows * SMALL.high; } // every second row has one less, so that lines find a way between

const kept = new Map(); // where everything was, as parts of the width and height: one new note must not move all the others

// `below` are topics in rows under the web. `keep` names a web that stays as it was when it is drawn again.
export function drawWeb(items, lines, { width, height, label, here, linkTo, below = [], keep }) {
  const inside = height - belowHeight(below.length, width), was = kept.get(keep) ?? new Map(), idOf = item => item.key ?? item.slug;
  const dots = new Map([...items, ...below].map(item => [item, { ...sizeOf(item), round: item.notes ? item.r + 5 : 9 }])), all = [...dots.values()], free = items.map(item => dots.get(item));
  const pairs = lines.map(pair => pair.map(item => dots.get(item))), near = pairs.filter(pair => pair.every(d => free.includes(d)));
  const known = items.filter(item => was.has(idOf(item))), start = known.length > items.length / 2 ? known.map(item => dots.get(item)) : free.filter(d => near.some(pair => pair.includes(d)));
  if (known.length > items.length / 2) for (const item of known) { const d = dots.get(item), [x, y] = was.get(idOf(item)); Object.assign(d, { x: x * width, y: y * inside }); stay(d, width, inside); }
  else if (start.length) arrange(start, near, width, inside);
  const there = [...start];
  for (const d of free) if (!start.includes(d)) addTo(there, d, near.filter(pair => pair.includes(d)).flat().filter(o => o !== d && there.includes(o)), width, inside);
  settle(free, width, inside);
  if (keep) kept.set(keep, new Map(items.map(item => { const d = dots.get(item); return [idOf(item), [d.x / width, d.y / inside]]; })));

  const middle = item => { const xs = lines.filter(pair => pair.includes(item)).map(pair => dots.get(pair.find(other => other !== item)).x); return xs.reduce((a, b) => a + b, 0) / xs.length; };
  const sorted = below.map(item => [item, middle(item)]).sort((a, b) => a[1] - b[1]).map(([item]) => item);
  for (let row = 0; sorted.length; row++) {
    const some = sorted.splice(0, Math.max(1, across(width) - row % 2));
    some.forEach((item, i) => Object.assign(dots.get(item), { x: width * (i + 0.5) / some.length, y: inside + row * SMALL.high + dots.get(item).up }));
  }
  for (const d of all) { d.x = Math.round(d.x); d.y = Math.round(d.y); }

  return svg('svg', { class: 'web', viewBox: `0 0 ${width} ${height}`, role: 'group', 'aria-label': label },
    ...pairs.map(([a, b]) => path(a, b, all, width, height)),
    ...[...dots].map(([item, { x, y, wide, up, down }]) => {
      const rows = rowsOf(item), count = item.notes?.length, notes = `${count} ${count === 1 ? 'note' : 'notes'}`;
      const marks = item.notes && ['know it', 'rusty', 'forgot', ''].map(mark => [item.notes.filter(note => note.mark === mark).length, mark || 'not marked']).filter(([n]) => n).map(pair => pair.join(' ')).join(', ');
      return svg('a', { href: linkTo(item), transform: `translate(${x} ${y})`, 'aria-label': item.notes ? `${item.title}, ${notes}: ${marks}` : `${item.title}, ${item.mark || 'not marked'}`, ...(item === here ? { 'aria-current': 'page' } : {}) },
        svg('rect', { x: -wide / 2, y: -up, width: wide, height: up + down, class: 'press' }),
        ...(!item.notes ? [sign(item.mark), words(rows, { y: 23 })]
          : [svg('circle', { r: item.r, class: 'topic' }), ...ring(item), ...(item.inside ? [words([...rows, notes], { y: 5 - 7.5 * rows.length, class: 'name' })] : [words([String(count)], { y: 5 }), words(rows, { y: item.r + 21 })])]));
    }));
}
