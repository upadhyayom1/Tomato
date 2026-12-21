import {
  initialState,
  places,
  riderName,
  customerName,
  live,
  mine,
  available,
  summary,
  total,
  progress,
  eta,
  nextStep,
  changeOrder,
} from './orders.js';
import { icon, button, ib, row, metrics, esc, photo, money, status } from './ui.js';
import { cityMap } from './map.js';

const header = document.querySelector('header');
const main = document.querySelector('main');
const dialog = document.querySelector('dialog');
const toast = document.querySelector('#toast');
const roles = {
  Admin: ['layout-dashboard', 'Dispatch overview', 'Om Upadhyay'],
  Customer: ['user-round', 'My orders', customerName],
  Restaurant: ['store', 'Kitchen orders', 'Restaurant team'],
  Rider: ['motorbike', 'Rider dashboard', riderName],
};
const key = 'tomato-demo-2';
let state = JSON.parse(localStorage.getItem(key)) || initialState();
let role = 'Admin',
  shop = state.orders[0].shop,
  selected,
  filter = 'All',
  search = '';
let moving = !matchMedia('(prefers-reduced-motion: reduce)').matches;
let expanded = false,
  stopMap,
  toastId,
  cart = [],
  catalog = places,
  address = '',
  listMode = 'All';
const save = () => localStorage.setItem(key, JSON.stringify(state));
const find = (id) => state.orders.find((o) => o.id === Number(id));
const shops = () => [
  ...new Set([...state.orders.map((o) => o.shop), ...places.map((p) => p.shop)]),
];
const delivered = () => state.orders.filter((o) => o.status === 'Delivered');
const clock = () => state.elapsed;
const timeText = (o) => Math.floor((clock() - o.created) / 60000) + ' min ago';
const kitchenSelect = () =>
  `<label class="select">${icon('store')}<select id="restaurant" aria-label="Restaurant">${shops()
    .map((s) => `<option ${s === shop ? 'selected' : ''}>${esc(s)}</option>`)
    .join('')}</select>${icon('chevron-down')}</label>`;

function message(text) {
  toast.textContent = text;
  toast.classList.add('shown');
  clearTimeout(toastId);
  toastId = setTimeout(() => toast.classList.remove('shown'), 3000);
}
function record(text) {
  state.events.unshift(text);
  state.events.length = Math.min(state.events.length, 25);
  state.unread = true;
  save();
  message(text);
}
function modal(title, body) {
  dialog.innerHTML = `<div class="bar"><h2 id="dialog-title">${title}</h2>${ib('close', 'x', 'Close')}</div>
    <div class="modal-body">${body}</div>`;
  if (!dialog.open) dialog.showModal();
  dialog.scrollTop = 0;
}
function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem('tomato-theme', theme);
}
setTheme(localStorage.getItem('tomato-theme') || 'dark');
function navigation() {
  const dark = document.documentElement.dataset.theme === 'dark';
  const initials = roles[role][2]
    .split(' ')
    .map((s) => s[0])
    .join('')
    .toUpperCase();
  header.innerHTML = `<div class="container top">
    <button class="brand" data-action="role:Admin"><img src="/tomato.svg" alt="">Tomato</button>
    <nav aria-label="Demo role">${Object.entries(roles)
      .map(
        ([r, [symbol]]) =>
          `<button data-action="role:${r}" aria-pressed="${role === r}">${icon(symbol)}${r}</button>`,
      )
      .join('')}</nav>
    <div class="utilities">
      ${ib('theme', dark ? 'sun' : 'moon', dark ? 'Light mode' : 'Dark mode')}
      ${ib('alerts', 'bell', 'Notifications', 'plain bell ' + (state.unread ? 'unread' : ''))}
      <button class="avatar" data-action="account" aria-label="Demo profile">${initials}</button>
    </div></div>`;
}
function heading() {
  const action =
    role === 'Restaurant'
      ? kitchenSelect()
      : role === 'Rider'
        ? button(
            'online',
            state.online ? 'Online' : 'Offline',
            'power',
            'btn ' + (state.online ? 'online' : ''),
          )
        : button('browse', role === 'Customer' ? 'Order food' : 'New order', 'plus', 'btn primary');
  return `<div class="heading"><div><h1>${roles[role][1]}</h1>
    <div class="subtitle">${icon('map-pin')} Bengaluru, India</div></div>
    <div class="actions"><button class="simulation ${moving ? '' : 'paused'}" data-action="motion" title="${moving ? 'Pause' : 'Resume'} vehicle movement">
      <i></i>${moving ? 'Live demo' : 'Paused'} ${icon(moving ? 'pause' : 'play')}</button>${action}</div></div>`;
}
function mapCard(title) {
  return `<section class="panel map-panel ${expanded ? 'expanded' : ''}">
    <div class="bar"><h2>${title}</h2><div class="tools">
    ${
      role === 'Admin'
        ? `<label class="select"><select id="fleet" aria-label="Map riders">
      ${['All riders', 'My rider', 'Hide riders'].map((v) => `<option ${state.fleet === v ? 'selected' : ''}>${v}</option>`).join('')}
      </select>${icon('chevron-down')}</label>`
        : ''
    }
    ${ib('expand', expanded ? 'minimize' : 'maximize', expanded ? 'Exit full map' : 'Full map')}</div></div>
    <div class="map" aria-label="Illustrated Bengaluru delivery map"></div></section>`;
}
function mapOrders(focus, bikes) {
  // A rider can hold two deliveries. Show one bike, prioritizing the selected trip.
  const candidates = bikes.filter((o) => o.status === 'On the way');
  const byRider = new Map(candidates.map((o) => [o.rider, o]));
  if (candidates.includes(focus)) byRider.set(focus.rider, focus);
  const movingOrders = [...byRider.values()];
  stopMap = cityMap(icon, {
    focus,
    moving,
    onSelect: details,
    bikes: movingOrders.map((o) => ({ ...o, progress: () => progress(o, clock()) })),
  });
}
function feed(title, orders) {
  const matching = orders.filter((o) => filter === 'All' || o.status === filter);
  return `<section class="panel feed"><div class="bar"><h2>${title}</h2>
    ${ib('filter', 'sliders-horizontal', 'Filter orders', 'plain ' + (filter !== 'All' ? 'chosen' : ''))}</div>
    ${filter !== 'All' ? button('filter:All', filter + ' · Clear', 'x', 'link') : ''}
    <div class="rows">${
      matching
        .slice(0, 5)
        .map((o) => row(o, clock()))
        .join('') || empty('No matching orders')
    }</div>
    ${button('all', 'View all orders ' + icon('arrow-right'), null, 'view')}</section>`;
}
const empty = (text) => `<div class="empty">${icon('inbox')}${text}</div>`;
function scoped() {
  if (role === 'Customer') return state.orders.filter((o) => o.customer === customerName);
  if (role === 'Restaurant') return state.orders.filter((o) => o.shop === shop);
  if (role === 'Rider')
    return state.orders.filter((o) => o.rider === riderName || (state.online && available(o)));
  return state.orders;
}
function admin() {
  const active = state.orders.filter(live);
  const bikes = active.filter((o) => o.status === 'On the way');
  const focus = active.find((o) => o.id === selected) || bikes[0] || active[0];
  main.innerHTML =
    heading() +
    metrics([
      ['Active orders', active.length, 'shopping-bag', 'red'],
      ['Riders online', 7 + Number(state.online), 'motorbike', 'blue'],
      ['Delivered today', 124 + delivered().length, 'package-check', 'green'],
      ['Avg. delivery time', '24 <small>min</small>', 'clock-3', 'amber'],
    ]) +
    `<div class="board">${mapCard('Live map')}${feed('Active orders', active)}</div>`;
  mapOrders(
    focus,
    state.fleet === 'Hide riders' ? [] : state.fleet === 'My rider' ? bikes.filter(mine) : bikes,
  );
}
function controls(o) {
  const step = nextStep[role]?.[o.status];
  const canCancel =
    (role === 'Admin' && live(o) && o.status !== 'On the way') ||
    (role === 'Customer' && o.status === 'New') ||
    (role === 'Restaurant' && ['New', 'Preparing'].includes(o.status));
  const full = role === 'Rider' && available(o) && state.orders.filter(mine).length >= 2;
  return `<div class="line">
    ${step ? (full ? '<small>Both delivery slots are full</small>' : button('advance:' + o.id, step[0], 'check', 'btn primary')) : ''}
    ${canCancel ? button('cancel:' + o.id, 'Cancel order', null, 'btn') : ''}
    ${role === 'Customer' && !live(o) ? button('repeat:' + o.id, 'Order again', 'rotate-ccw', 'btn primary') : ''}
    ${role === 'Customer' ? button('help:' + o.id, 'Order help', 'message-circle') : ''}</div>`;
}
function tracking(o) {
  const steps = ['New', 'Preparing', 'Ready', 'Assigned', 'On the way', 'Delivered'];
  return `<div class="tracking">
    <div class="line">${photo(o.items[0].photo)}<span class="info"><strong>${esc(o.shop)}</strong><small>#${o.id} · ${money(total(o))}</small></span>${status(o.status)}</div>
    <p>${esc(summary(o))}</p>
    ${
      live(o)
        ? `<div class="arrival"><small>Estimated arrival</small><h2 data-eta="${o.id}">${eta(o, clock())}</h2></div>
    <div class="steps">${steps.map((s, i) => `<span class="${i <= steps.indexOf(o.status) ? 'done' : ''}" title="${s}"></span>`).join('')}</div>`
        : ''
    }
    <p>${icon('map-pin')}${esc(o.address)}</p>
    <p>${icon('motorbike')}${o.rider || 'No rider assigned'}</p>
    ${controls(o)}
  </div>`;
}
function customer() {
  const own = scoped();
  const focus = own.find((o) => o.id === selected) || own.find(live) || own[0];
  main.innerHTML =
    heading() +
    `<div class="board">
    ${mapCard('Order tracking')}
    <section class="panel"><div class="bar"><h2>Order details</h2>${ib('all', 'history', 'Order history')}</div>${tracking(focus)}</section></div>
    <div class="subhead"><h2>Your orders</h2>${button('all', 'View all', 'arrow-right', 'link')}</div>
    <section class="panel">${own
      .slice(0, 4)
      .map((o) => row(o, clock()))
      .join('')}</section>`;
  mapOrders(live(focus) ? focus : null, [focus]);
}
function task(o) {
  return `<article class="task"><button data-action="order:${o.id}" class="line">${photo(o.items[0].photo)}<span class="info">
    <strong>#${o.id} · ${esc(role === 'Restaurant' ? o.customer : o.shop)}</strong><small>${esc(summary(o))}</small></span>
    ${icon('chevron-right')}</button>
    <p>${icon(role === 'Rider' ? 'map-pin' : 'clock')}${role === 'Rider' ? esc(o.address) : timeText(o) + ' · ' + money(total(o))}</p>${controls(o)}</article>`;
}
function restaurant() {
  const orders = scoped();
  const lanes = ['New', 'Preparing', 'Ready'];
  main.innerHTML =
    heading() +
    `<div class="kitchen">${lanes
      .map((name) => {
        const items = orders.filter((o) => o.status === name);
        return `<section class="panel"><div class="bar">${status(name)}<strong>${items.length}</strong></div>
      ${items.map(task).join('') || empty('No orders here')}</section>`;
      })
      .join('')}</div>
    <div class="subhead"><h2>Order history</h2>${button('all', 'All orders', 'arrow-right', 'link')}</div>
    <section class="panel">${
      orders
        .filter((o) => !lanes.includes(o.status))
        .map((o) => row(o, clock(), true))
        .join('') || empty('No past orders')
    }</section>`;
}
function rider() {
  const active = state.orders.filter(mine);
  const offers = state.orders.filter(available);
  const focus =
    scoped().find((o) => live(o) && o.id === selected) || active[0] || (state.online && offers[0]);
  main.innerHTML =
    heading() +
    `<div class="board">${mapCard('Delivery route')}
    <section class="panel"><div class="bar"><h2>My deliveries · ${active.length}/2</h2>${ib('all', 'history', 'Delivery history')}</div>
    ${active.map(task).join('') || empty('No active deliveries')}
    <div class="bar"><h2>Available offers</h2></div>
    ${state.online ? offers.map(task).join('') || empty('Waiting for new offers') : empty('Go online to see offers')}</section></div>`;
  mapOrders(focus, active);
}
function render() {
  stopMap?.();
  navigation();
  document.title = roles[role][1] + ' · Tomato';
  document.body.classList.toggle('full', expanded);
  ({ Admin: admin, Customer: customer, Restaurant: restaurant, Rider: rider })[role]();
}
function details(id) {
  const o = find(id);
  if (!o) return;
  modal(
    'Order #' + o.id,
    tracking(o) +
      `<div class="foot">
    <small>${esc(o.customer)} · ${timeText(o)} · Demo payment</small>
    ${live(o) && role !== 'Restaurant' ? button('track:' + o.id, 'Show on map', 'map') : ''}
    </div>`,
  );
}
function listOrders() {
  const matches = scoped().filter(
    (o) =>
      (listMode === 'All' || o.status === listMode) &&
      ('#' + o.id + ' ' + o.shop + ' ' + o.customer + ' ' + o.address)
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  dialog.querySelector('.results').innerHTML =
    matches.map((o) => row(o, clock())).join('') || empty('No matching orders');
}
const statuses = [
  'All',
  'New',
  'Preparing',
  'Ready',
  'Assigned',
  'On the way',
  'Delivered',
  'Cancelled',
];
function all() {
  search = '';
  listMode = 'All';
  modal(
    'All orders',
    `<div class="line search"><input id="search" placeholder="Search orders" aria-label="Search orders">
    <select id="list-filter" aria-label="Order status">${statuses.map((s) => '<option>' + s + '</option>').join('')}</select></div><div class="results"></div>`,
  );
  listOrders();
}
function help(o) {
  modal(
    'Order help',
    `<div class="padded"><p>Demo support · #${o.id}</p>
    ${button('where:' + o.id, 'Where is my order?', 'map-pin')}
    ${button('why:' + o.id, 'Why is it late?', 'clock')}
    <p id="answer" aria-live="polite"></p></div>`,
  );
}
function answer(o, why) {
  const reasons = {
    New: 'The restaurant has not yet accepted the order.',
    Preparing: 'The kitchen is still preparing your food.',
    Ready: 'Waiting for a rider to accept.',
    Assigned: 'The rider has not picked up your order yet.',
  };
  dialog.querySelector('#answer').textContent = why
    ? reasons[o.status] || 'There is no confirmed delay reason for this order.'
    : o.shop +
      ' · ' +
      o.status +
      '. ' +
      (o.rider ? 'Rider: ' + o.rider + '. ' : '') +
      (live(o) ? 'Estimated arrival in ' + eta(o, clock()) + '.' : '');
}

function browse() {
  modal(
    'Order food',
    `<div class="padded">
    <div class="line"><small>${catalog === places ? 'Demo restaurants' : 'Connected menu · demo checkout'}</small>
    ${button('catalog', 'Load menu', 'store', 'link')}</div>
    <div class="menu">${
      catalog
        .map(
          (item, i) => `<button data-action="add:${i}" class="dish">${photo(item.photo)}
      <strong>${esc(item.name)}</strong><small>${esc(item.shop)}</small><span>${money(item.price)} ${icon('plus')}</span>
    </button>`,
        )
        .join('') || empty('This restaurant has no menu items.')
    }</div>
    ${catalog !== places ? button('samples', 'Demo restaurants', 'chevron-left', 'link') : ''}
    </div>`,
  );
}
async function fetchMenu(form) {
  const id = form.elements.restaurantId.value.trim().toLowerCase();
  const feedback = form.querySelector('p');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    feedback.textContent = 'Enter a valid restaurant UUID.';
    return;
  }
  feedback.textContent = 'Loading menu…';
  try {
    const res = await fetch('/api/restaurants/' + id + '/menu', {
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw Error();
    const { items } = await res.json();
    if (!form.isConnected || !dialog.open) return;
    catalog = items.map((item) => ({
      ...item,
      shop: 'Kitchen ' + id.slice(0, 8),
      area: 'Bengaluru',
      photo: item.name.toLowerCase().includes('biryani') ? 2 : 5,
    }));
    browse();
  } catch {
    feedback.textContent = 'Menu unavailable. Check the restaurant ID and API connection.';
  }
}
function checkout() {
  const p = cart[0];
  modal(
    'Review order',
    `<form class="padded" id="checkout">
    <h3>${esc(p.shop)}</h3>
    ${cart
      .map(
        (item, i) => `<div class="line cart">${photo(item.photo)}
      <span class="info"><strong>${esc(item.name)}</strong><small>${money(item.price)}</small></span>
      ${ib('less:' + i, 'minus', 'Remove one')}${item.qty}${ib('more:' + i, 'plus', 'Add one')}</div>`,
      )
      .join('')}
    ${catalog.map((item, i) => (item.shop === p.shop && !cart.some((c) => c.name === item.name) ? button('extra:' + i, esc(item.name), 'plus', 'link') : '')).join('')}
    <label>Delivery address<input name="address" required pattern=".*\\S.*" maxlength="120" value="${esc(address)}"></label>
    <small>Demo checkout · No real payment will be taken.</small>
    <div class="line">${button('browse', 'Back', 'chevron-left', 'link')}
      <button type="submit" class="btn primary">Place order · ${money(total({ items: cart }))}</button></div></form>`,
  );
}
function submitOrder(form) {
  const p = cart[0];
  const order = {
    id: state.orders[0].id + 1,
    route: p.photo,
    shop: p.shop,
    items: cart,
    customer: customerName,
    created: clock(),
    address: form.elements.address.value.trim(),
    status: 'New',
    rider: '',
    offset: 0,
    departed: 0,
  };
  state.orders.unshift(order);
  selected = order.id;
  shop = order.shop;
  cart = [];
  dialog.close();
  record('Order #' + selected + ' placed · Open Restaurant to accept it');
  render();
}
function perform(action, id) {
  const o = find(id);
  const transition = action === 'confirm' ? 'cancel' : nextStep[role]?.[o.status]?.[1];
  if (!changeOrder(state, role, o, transition))
    return message('This action is no longer available.');
  selected = o.id;
  dialog.close();
  record('#' + o.id + ' · ' + o.status);
  render();
}
function profile() {
  modal(
    'Demo profile',
    `<div class="padded"><h3>${roles[role][2]}</h3><p>${role} · Bengaluru, India</p>
    <p>Switch roles to follow one order through the kitchen and delivery. Orders and payments are simulated in this browser.</p>
    <p>Routes illustrate Bengaluru. Today’s totals include sample history. Pausing freezes bike movement and demo time.</p>
    ${button('reset', 'Reset demo', 'rotate-ccw')}</div>`,
  );
}
function switchRole(next) {
  role = next;
  filter = 'All';
  expanded = false;
  selected = undefined;
  dialog.close();
  render();
  window.scrollTo(0, 0);
}
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  e.preventDefault();
  const [action, value] = btn.dataset.action.split(':');
  const o = find(value);
  switch (action) {
    case 'role':
      return switchRole(value);
    case 'close':
      return dialog.close();
    case 'theme':
      setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
      return navigation();
    case 'motion':
      moving = !moving;
      break;
    case 'account':
      return profile();
    case 'reset':
      return modal(
        'Reset demo?',
        `<div class="padded"><p>Restore sample orders and clear the activity log on this device?</p>${button('restore', 'Reset demo', 'rotate-ccw', 'btn primary')}</div>`,
      );
    case 'restore':
      state = initialState();
      save();
      shop = state.orders[0].shop;
      catalog = places;
      return switchRole('Admin');
    case 'alerts':
      state.unread = false;
      save();
      navigation();
      return modal(
        'Notifications',
        state.events.map((text) => `<div class="event">${icon('bell')}${esc(text)}</div>`).join(''),
      );
    case 'online':
      if (state.orders.some(mine)) return message('Complete your deliveries before going offline.');
      state.online = !state.online;
      save();
      break;
    case 'expand':
      expanded = !expanded;
      break;
    case 'order':
      return details(value);
    case 'track':
      selected = o.id;
      dialog.close();
      render();
      document.querySelector('.map-panel').scrollIntoView({ block: 'nearest' });
      return;
    case 'all':
      return all();
    case 'filter':
      if (!value)
        return modal(
          'Filter active orders',
          statuses
            .slice(0, 6)
            .map((s) => button('filter:' + s, s, s === filter ? 'check' : '', 'option'))
            .join(''),
        );
      filter = value;
      dialog.close();
      break;
    case 'cancel':
      return modal(
        'Cancel #' + o.id + '?',
        `<div class="padded"><p>This will remove the order from active deliveries.</p>${button('confirm:' + o.id, 'Confirm cancellation', null, 'btn primary')}</div>`,
      );
    case 'advance':
    case 'confirm':
      return perform(action, value);
    case 'help':
      return help(o);
    case 'where':
    case 'why':
      return answer(o, action === 'why');
    case 'repeat':
      cart = o.items.map((item) => ({ ...item }));
      address = o.address;
      return checkout();
    case 'browse':
      return browse();
    case 'samples':
      catalog = places;
      return browse();
    case 'catalog':
      return modal(
        'Load a restaurant menu',
        `<form class="padded" id="catalog"><label>Restaurant ID<input name="restaurantId" required placeholder="Paste the UUID from the API"></label><p>Fetches the menu from the Tomato API. Orders remain local.</p><button class="btn primary">Load menu</button></form>`,
      );
    case 'add':
      cart = [{ ...catalog[value], qty: 1 }];
      address = catalog[value].area + ', Bengaluru';
      return checkout();
    case 'extra':
      cart.push({ ...catalog[value], qty: 1 });
      return checkout();
    case 'less':
    case 'more':
      cart[value].qty = Math.min(99, cart[value].qty + (action === 'less' ? -1 : 1));
      cart = cart.filter((item) => item.qty);
      return cart.length ? checkout() : browse();
  }
  render();
});
document.addEventListener('change', (e) => {
  const { id, value } = e.target;
  if (id === 'restaurant') {
    shop = value;
    render();
  }
  if (id === 'fleet') {
    state.fleet = value;
    save();
    render();
  }
  if (id === 'list-filter') {
    listMode = value;
    listOrders();
  }
});
document.addEventListener('input', (e) => {
  if (e.target.id === 'search') {
    search = e.target.value;
    listOrders();
  }
  if (e.target.name === 'address') address = e.target.value;
});
document.addEventListener('submit', (e) => {
  e.preventDefault();
  if (e.target.id === 'catalog') fetchMenu(e.target);
  if (e.target.id === 'checkout') submitOrder(e.target);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && expanded && !dialog.open) {
    expanded = false;
    render();
  }
});
dialog.addEventListener('click', (e) => {
  if (e.target !== dialog) return;
  const rect = dialog.getBoundingClientRect();
  if (
    e.clientX < rect.left ||
    e.clientX > rect.right ||
    e.clientY < rect.top ||
    e.clientY > rect.bottom
  )
    dialog.close();
});
window.addEventListener('pagehide', save);
let previous = performance.now();
setInterval(() => {
  const now = performance.now();
  if (moving) state.elapsed += Math.min(now - previous, 250);
  previous = now;
}, 50);
setInterval(() => {
  document
    .querySelectorAll('[data-eta]')
    .forEach((el) => (el.textContent = eta(find(el.dataset.eta), clock())));
}, 1000);
render();
