import { eta, total, live } from './orders.js';

export const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
export const money = (value) =>
  '₹' + (value / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });
export const icon = (name) =>
  `<svg class="icon" aria-hidden="true"><use href="/icons.svg#${name}"/></svg>`;
export const button = (action, label, symbol, cls = 'btn') =>
  `<button type="button" class="${cls}" data-action="${action}">${symbol ? icon(symbol) : ''}${label}</button>`;
export const ib = (action, symbol, title, cls = 'plain') =>
  `<button type="button" class="${cls}" data-action="${action}" title="${title}" aria-label="${title}">${icon(symbol)}</button>`;
export const photo = (i) =>
  `<div class="photo" style="background-position:${(i % 3) * 50}% ${Math.floor(i / 3) * 50}%"></div>`;
export const status = (value) => {
  const color = {
    'On the way': 'blue',
    Ready: 'green',
    New: 'red',
    Preparing: 'amber',
    Delivered: 'green',
    Assigned: 'purple',
    Cancelled: 'gray',
  }[value];
  return `<span class="status ${color}">${value}</span>`;
};
export function row(o, clock, details = false) {
  const caption = details
    ? esc(o.customer) + ' · ' + money(total(o))
    : '#' +
      o.id +
      ' <b>·</b> ' +
      (live(o) ? `<span data-eta="${o.id}">${eta(o, clock)}</span>` : money(total(o)));
  return `<button class="row" data-action="order:${o.id}">${photo(o.items[0].photo)}
    <span class="info"><strong>${esc(o.shop)}</strong><small>${caption}</small></span>
    ${status(o.status)}${icon('chevron-right')}</button>`;
}

// Decorative trends from the sample day. The headline counts come from the shared demo.
const series = [
  [9, 13, 12, 22, 18, 23, 17, 16, 25, 22, 28, 24, 33],
  [8, 12, 11, 17, 22, 15, 18, 13, 20, 25, 22, 30, 32],
  [7, 10, 16, 12, 17, 13, 22, 24, 20, 28, 26, 32, 34],
  [28, 20, 23, 15, 17, 27, 22, 25, 13, 18, 12, 16, 9],
];
function spark(i) {
  const line = series[i].map((y, x) => [x * 8, 40 - y]);
  let d = 'M' + line[0];
  for (let k = 1; k < line.length; k++) {
    const [x, y] = line[k];
    d += ' C' + (x - 4) + ' ' + line[k - 1][1] + ' ' + (x - 4) + ' ' + y + ' ' + x + ' ' + y;
  }
  return `<svg class="spark" viewBox="-2 0 100 45" aria-hidden="true">
    <defs><linearGradient id="fade${i}" x1="0" x2="0" y1="0" y2="1">
    <stop stop-color="currentColor" stop-opacity=".3"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <path d="${d} V45 H0 Z" fill="url(#fade${i})"/>
    <path d="${d}" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="2.2"/></svg>`;
}
export function metrics(items) {
  return (
    '<section class="metrics">' +
    items
      .map(
        ([name, value, symbol, color], i) => `
    <article class="metric ${color}">
      <div><span class="tile">${icon(symbol)}</span>${name}</div>
      <strong>${value}</strong>${spark(i)}
    </article>`,
      )
      .join('') +
    '</section>'
  );
}
