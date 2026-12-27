// The scoresheet, start card and result card. Player names are only ever written as text.
import { scoresheet, currentTotal, position } from './scoring.js';

export const $ = (id) => document.getElementById(id);

function el(tag, text, cls) {
  const e = document.createElement(tag);
  if (text !== undefined) e.textContent = text;
  if (cls) e.className = cls;
  return e;
}

export function drawSheet(players, turn, standing) {
  const p = players[turn];
  const pos = position(p.rolls);
  document.documentElement.style.setProperty('--player', p.color);
  $('player').textContent = p.name;
  $('turn').textContent = pos.over ? 'Finished' : `Frame ${pos.frame + 1}, ball ${pos.ball + 1}`;
  const frames = scoresheet(p.rolls);
  const now = (i) => (!pos.over && i === pos.frame ? 'now' : '');
  $('nums').replaceChildren(...frames.map((_, i) => el('th', i + 1)));
  $('marks').replaceChildren(...frames.map((f, i) => el('td', f.marks.join(' ') || '\u00a0', now(i))));
  $('totals').replaceChildren(...frames.map((f, i) => el('td', f.total ?? '\u00a0', now(i))));
  $('others').replaceChildren(...players.flatMap((o, i) => {
    if (i === turn) return [];
    const li = el('li', `${o.name} ${currentTotal(o.rolls)}`);
    li.style.setProperty('--c', o.color);
    return [li];
  }));
  document.body.classList.toggle('many', players.length > 1);
  drawPins(standing);
}

export function drawPins(standing) {
  const ns = 'http://www.w3.org/2000/svg';
  const dots = [];
  for (let row = 3, n = 0; row >= 0; row--) {
    for (let i = 0; i <= row; i++, n++) {
      const number = (row * (row + 1)) / 2 + i + 1;
      const c = document.createElementNS(ns, 'circle');
      c.setAttribute('cx', 22 + (i - row / 2) * 11);
      c.setAttribute('cy', 5 + (3 - row) * 9.4);
      c.setAttribute('r', 3.7);
      if (standing.includes(number)) c.setAttribute('class', 'up');
      dots.push(c);
    }
  }
  $('pins').replaceChildren(...dots);
  $('pins').setAttribute('aria-label', `Pins standing: ${standing.join(', ') || 'none'}`);
}

let hide;
export function shout(text) {
  const c = $('call');
  clearTimeout(hide);
  c.classList.remove('show');
  c.textContent = text;
  void c.offsetWidth; // restart the pop
  c.classList.add('show');
  hide = setTimeout(() => c.classList.remove('show'), 1700);
}

/** What to do next, in one line, with an optional quieter second one. */
export function hint(text, more = '') {
  if ($('hint').dataset.text === text + more) return;
  $('hint').dataset.text = text + more;
  $('hint').replaceChildren(...(text ? [el('b', text), ...(more ? [el('span', more)] : [])] : []));
}

export function drawNames(count, names, colors) {
  $('names').replaceChildren(...Array.from({ length: count }, (_, i) => {
    const input = el('input');
    input.id = `name${i}`;
    input.maxLength = 14;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', `Name of player ${i + 1}`);
    input.placeholder = count === 1 ? 'Your name' : `Player ${i + 1}`;
    input.value = names[i] ?? '';
    input.style.setProperty('--c', colors[i]);
    return input;
  }));
}

export function drawResult(players, best, isNew) {
  const order = [...players].sort((a, b) => currentTotal(b.rolls) - currentTotal(a.rolls));
  $('ranking').replaceChildren(...order.map((p) => {
    const li = el('li');
    li.style.setProperty('--c', p.color);
    li.append(el('span', p.name), el('b', currentTotal(p.rolls)));
    return li;
  }));
  $('best').textContent = isNew ? `New house record: ${best}` : `House record: ${best}`;
}
