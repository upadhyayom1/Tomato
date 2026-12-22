import { request, streamOrder } from './api.js';
import { cityMap } from './map.js';
import { esc, icon, button, ib, photo, money, status } from './ui.js';
import './live.css';

const $ = (s) => document.querySelector(s);
const main = $('main'),
  dialog = $('dialog'),
  header = $('header');
const key = 'tomato-eval-v1';
const roles = {
  Customer: 'user-round',
  Restaurant: 'store',
  Rider: 'motorbike',
  Admin: 'layout-dashboard',
};
const steps = {
  PLACED: 'New',
  ACCEPTED: 'Preparing',
  READY: 'Ready',
  PICKED_UP: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};
const spots = ['Ulsoor', 'Richmond Town', 'Vasanth Nagar'];
const routes = [0, 1, 2];
const distance = [
  { lat: 0.008, lng: 0.013 },
  { lat: -0.009, lng: 0.006 },
  { lat: 0.011, lng: -0.009 },
];
const name = (o) => o?.items.map((i) => i.quantity + ' × ' + i.name).join(', ');
const label = (o) => (o.status === 'READY' && o.assigned_rider_id ? 'Assigned' : steps[o.status]);
const active = (o) => o && !['DELIVERED', 'CANCELLED'].includes(o.status);
const thumb = (item) => (item.name.toLowerCase().includes('biryani') ? 2 : 5);
const ref = (o) => '#' + o.id.slice(0, 8).toUpperCase();
const primary = (a, t, i) => button(a, t, i, 'btn primary');
let session = JSON.parse(sessionStorage.getItem(key) || 'null'),
  role = 'Customer',
  admin = '',
  adminRows = [],
  offer;
let online = false,
  stream,
  stopMap,
  expanded = false,
  busy = false,
  refreshing = false,
  trackingId,
  toastTimer;
let menu = [],
  qty = [],
  place = 0,
  checkoutKey,
  revision = 0;
const order = () => session?.orders.find((o) => o.id === session.selected);
const remember = () => sessionStorage.setItem(key, JSON.stringify(session));
const locationAt = (o, f) => ({
  lat: session.near.lat + (o.dropoff.lat - session.near.lat) * f,
  lng: session.near.lng + (o.dropoff.lng - session.near.lng) * f,
});
function notify(text) {
  const t = $('#toast');
  t.textContent = text;
  t.classList.add('shown');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('shown'), 4000);
}
function modal(title, body) {
  dialog.innerHTML = `<div class="bar"><h2 id="dialog-title">${title}</h2>${ib('close', 'x', 'Close')}</div><div class="padded">${body}</div>`;
  if (!dialog.open) dialog.showModal();
}
async function initialize() {
  if (!session) {
    // Separate nearby demo cohorts so another browser's bike is less likely to receive this trip.
    const near = {
      lat: 12.97 + (Math.random() - 0.5) * 0.12,
      lng: 77.59 + (Math.random() - 0.5) * 0.12,
    };
    const people = await request('/eval/actors', null, {
      customers: 1,
      riders: 1,
      restaurants: 1,
      near,
      rider_capacity: 2,
    });
    session = {
      c: people.customers[0],
      k: people.restaurants[0],
      r: people.riders[0],
      orders: [],
      near,
    };
    remember();
  }
  if (!menu.length) menu = (await request('/restaurants/' + session.k.id + '/menu')).items;
}
async function ping() {
  const trip = session.orders.find(
    (o) => o.status === 'PICKED_UP' && o.assigned_rider_id === session.r.id,
  );
  const position = trip
    ? locationAt(trip, Math.min(1, (Date.now() - trip.start) / 90000))
    : session.near;
  await request('/riders/' + session.r.id + '/location', session.r.token, position);
  online = true;
}
function watch() {
  const o = order();
  if (trackingId === o?.id && active(o)) return;
  stream?.abort();
  trackingId = null;
  if (!active(o)) return;
  const controller = (stream = new AbortController());
  trackingId = o.id;
  const reconnect = () => {
    if (controller.signal.aborted) return;
    setTimeout(() => {
      if (!controller.signal.aborted) {
        trackingId = null;
        watch();
      }
    }, 4500);
  };
  streamOrder(o.id, session.c.token, controller.signal, (data) => {
    if (controller.signal.aborted) return;
    const current = order();
    if (data.status && data.status !== current.status)
      void sync().catch((err) => notify(err.message));
    if (data.observed_at) {
      const span = current.dropoff.lng - session.near.lng;
      current.fraction = Math.min(1, Math.max(0, (data.lng - session.near.lng) / span));
      current.eta = data.eta_seconds;
      current.observed = data.observed_at;
      remember();
      updateEta();
    }
  }).then(reconnect, reconnect);
}
function updateEta() {
  const o = order();
  if (!o) return;
  const fresh = Date.now() - Date.parse(o.observed) < 60000;
  if ($('#eta')) $('#eta').textContent = fresh ? Math.ceil(o.eta / 60) + ' min' : 'Awaiting ping';
  if ($('#seen'))
    $('#seen').textContent = fresh
      ? 'GPS update · ' + new Date(o.observed).toLocaleTimeString()
      : 'Location pending';
}
async function sync(force = false) {
  if (!session || refreshing || (!force && busy)) return;
  const current = order(),
    stamp = revision;
  if (!current) return;
  refreshing = true;
  try {
    const [data, inbox] = await Promise.all([
      request('/orders/' + current.id, session.c.token),
      current.status === 'READY' && !current.assigned_rider_id
        ? request('/riders/' + session.r.id + '/offers', session.r.token)
        : null,
    ]);
    if (stamp !== revision || order() !== current) return;
    const next = inbox?.offers.find((f) => f.order_id === data.id);
    const changed =
      label(data) !== label(current) ||
      offer?.offer_id !== next?.offer_id ||
      data.payment_status !== current.payment_status;
    Object.assign(current, data);
    offer = next;
    remember();
    if (changed || force) render();
  } finally {
    refreshing = false;
  }
}
function top() {
  const dark = document.documentElement.dataset.theme === 'dark';
  header.innerHTML = `<div class="container top"><button class="brand" data-action="role:Customer"><img src="/tomato.svg" alt="">Tomato</button>
 <nav aria-label="Evaluation role">${Object.entries(roles)
   .map(
     ([r, i]) =>
       `<button data-action="role:${r}" aria-pressed="${role === r}">${icon(i)}${r}</button>`,
   )
   .join('')}</nav>
 <div class="utilities">${ib('theme', dark ? 'sun' : 'moon', dark ? 'Light mode' : 'Dark mode')}${ib('info', 'circle-help', 'How to test')}
 <button class="avatar" data-action="info" aria-label="Test session">${role[0]}</button></div></div>`;
}
function board(o) {
  const card = `<section class="panel map-panel ${expanded ? 'expanded' : ''}"><div class="bar"><h2>${active(o) ? 'Delivery route' : 'City overview'}</h2>
 <div class="tools"><small id="seen">${active(o) ? 'Tracking order' : 'Map preview'} </small>${ib('expand', expanded ? 'minimize' : 'maximize', 'Toggle full map')}</div></div><div class="map"></div></section>`;
  const guide = `<section class="panel guide"><div class="bar"><h2>${{ Restaurant: 'Waiting for a paid order', Rider: 'Waiting for a delivery' }[role] || 'Start a delivery'}</h2>${icon('route')}</div>
 <div class="padded">${[
   ['shopping-bag', 'Customer', 'Choose a dish and pay with the test provider.'],
   ['chef-hat', 'Restaurant', 'Accept the paid order and mark it ready.'],
   ['motorbike', 'Rider', 'Accept the offer, pick up and deliver.'],
 ]
   .map(
     ([i, title, desc]) =>
       `<div class="line"><span class="tile red">${icon(i)}</span><div><strong>${title}</strong><p>${desc}</p></div></div>`,
   )
   .join(
     '',
   )}${primary('menu', 'Start a test order', 'plus')}<a href="?preview">Explore the sample fleet ${icon('arrow-right')}</a></div></section>`;
  return '<div class="board">' + card + (o ? detail(o) : guide) + '</div>';
}
function next(o) {
  const current = label(o);
  if (!active(o)) return primary('menu', 'New order', 'plus');
  if (role === 'Customer') {
    if (o.payment_status !== 'SUCCEEDED')
      return primary('pay', 'Pay ' + money(o.total) + ' · Test', 'wallet');
    return button(
      'role:' + (current === 'New' || current === 'Preparing' ? 'Restaurant' : 'Rider'),
      current === 'New' || current === 'Preparing' ? 'Open kitchen' : 'Open rider view',
      'arrow-right',
    );
  }
  if (role === 'Restaurant') {
    if (current === 'New')
      return o.payment_status === 'SUCCEEDED'
        ? primary('ACCEPTED', 'Accept order', 'check')
        : button('role:Customer', 'Awaiting payment', 'wallet');
    if (current === 'Preparing') return primary('READY', 'Mark ready', 'package-check');
    return button('role:Rider', 'Open rider view', 'motorbike');
  }
  if (role === 'Rider') {
    if (current === 'Ready')
      return offer
        ? primary('accept', 'Accept offer', 'check')
        : '<small>Looking for an offer for this rider…</small>';
    if (!['Assigned', 'On the way'].includes(current))
      return button('role:Restaurant', 'Open kitchen', 'store');
    if (o.assigned_rider_id !== session.r.id) return '<small>Assigned to another rider</small>';
    return current === 'Assigned'
      ? primary('PICKED_UP', 'Pick up order', 'package')
      : primary('DELIVERED', 'Mark delivered', 'check');
  }
  return '';
}
function detail(o) {
  const s = label(o);
  const canCancel =
    (role === 'Customer' && s === 'New') ||
    (role === 'Restaurant' && ['Preparing', 'New'].includes(s));
  return `<section class="panel"><div class="bar"><h2>Order ${ref(o)}</h2>${status(s)}</div>
 <div class="tracking"><div class="line">${photo(thumb(o.items[0]))}<div class="info"><strong>${esc(name(o))}</strong><small>${money(o.total)} · ${o.payment_status === 'SUCCEEDED' ? 'Paid' : 'Payment pending'}</small></div></div>
 <p>${icon('map-pin')}Tomato Kitchen → ${spots[o.place]}</p>
 ${active(o) ? `<div class="arrival"><small>Delivery ETA</small><h2 id="eta">Awaiting ping</h2></div>` : ''}
 <div class="timeline">${['New', 'Preparing', 'Ready', 'Assigned', 'On the way', 'Delivered'].map((step, i, a) => `<span class="${i <= a.indexOf(s) ? 'reached' : ''}">${step}</span>`).join('')}</div>
 <div class="line">${next(o)}${canCancel ? button('cancel', 'Cancel') : ''}${role === 'Customer' ? button('support', 'Order help', 'message-circle') : ''}</div></div></section>`;
}
function dishes() {
  return (
    '<section class="dishes" aria-label="Quick order">' +
    [
      ['roll', 'Paneer Roll', 5, 12500],
      ['rice', 'Veg Biryani', 2, 25000],
      ['both', 'Roll + Biryani', 2, 37500],
    ]
      .map(
        ([id, title, index, price]) =>
          `<button class="panel" data-action="menu:${id}"><span class="dish-photo">${photo(index)}${id === 'both' ? photo(5) : ''}</span><span class="info"><strong>${title}</strong><small>${money(price)} · ${id === 'both' ? 'Combo' : 'Single'}</small></span>${icon('plus')}</button>`,
      )
      .join('') +
    '</section>'
  );
}
function render() {
  stopMap?.();
  top();
  watch();
  const o = order();
  document.body.classList.toggle('full', expanded);
  const headings = {
    Customer: 'Your delivery',
    Restaurant: 'Kitchen orders',
    Rider: 'Rider dashboard',
    Admin: 'Dispatch operations',
  };
  document.title = headings[role] + ' · Tomato Live';
  main.innerHTML =
    `<div class="heading"><div><h1>${headings[role]}</h1><div class="subtitle">${icon('map-pin')} Bengaluru, India · Test environment</div></div>
 <div class="actions">${role === 'Rider' && session ? button('online', online ? 'Sending pings' : 'Go online', 'power', online ? 'btn online' : 'btn') : role === 'Admin' ? button(admin ? 'logout' : 'login', admin ? 'Sign out' : 'Admin sign in', 'user-round') : primary('menu', 'New order', 'plus')}</div></div>` +
    (role === 'Admin'
      ? adminView()
      : (role === 'Customer' && !active(o) ? dishes() : '') + board(o) + historyView());
  if (role === 'Admin') return;
  const preview = !active(o);
  const focus = preview
    ? { route: 0, id: 'demo', shop: 'Tomato Kitchen', address: 'Ulsoor' }
    : { route: routes[o.place], id: o.id, shop: 'Tomato Kitchen', address: spots[o.place] };
  const bikes = preview
    ? [0, 1, 2, 3, 4, 5].map((route, i) => ({
        route,
        id: i || 'demo',
        rider: 'Sample rider',
        progress: () => 0.08 + 0.8 * ((performance.now() / 90000 + i * 0.27 + 0.4) % 1),
      }))
    : o.assigned_rider_id
      ? [{ ...focus, rider: 'Assigned rider', progress: () => o.fraction || 0 }]
      : [];
  stopMap = cityMap(icon, {
    focus,
    bikes,
    moving: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    onSelect: () => (preview ? info() : notify(ref(o) + ' · ' + label(o))),
  });
  if (!preview) updateEta();
}
function historyView() {
  if (!session?.orders.length) return '';
  return `<div class="subhead"><h2>Session orders</h2>${button('sync', 'Refresh', 'rotate-ccw', 'link')}</div><section class="panel">${session.orders.map((o) => `<button class="row" data-action="select:${o.id}">${photo(thumb(o.items[0]))}<span class="info"><strong>${esc(name(o))}</strong><small>${ref(o)} · ${money(o.total)} · ${spots[o.place]}</small></span>${status(label(o))}${icon('chevron-right')}</button>`).join('')}</section>`;
}
function menuView() {
  const cost = menu.reduce((sum, i, n) => sum + qty[n] * i.price, 0);
  modal(
    'Tomato Kitchen',
    `<small>Choose items · Bengaluru</small>
 ${menu.map((i, n) => `<div class="line cart">${photo(thumb(i))}<div class="info"><strong>${esc(i.name)}</strong><small>${money(i.price)}</small></div>${ib('minus:' + n, 'minus', 'Remove ' + esc(i.name))}${qty[n]}${ib('plus:' + n, 'plus', 'Add ' + esc(i.name))}</div>`).join('')}
 <label>Drop-off area<select id="spot">${spots.map((s, n) => `<option value="${n}" ${n === place ? 'selected' : ''}>${s}</option>`).join('')}</select></label>
 <small>Creates a test order on the server. No real payments or deliveries.</small>
 ${cost ? primary('checkout', 'Place order · ' + money(cost), 'shopping-bag') : 'Choose an item to continue.'}`,
  );
}
function info() {
  modal(
    'Test a delivery',
    `<p>Use the same tab for each role. This session sends real requests to the evaluation API using test accounts. The map is illustrative and rider GPS is simulated.</p>
 <p>Create and pay as Customer, accept and prepare as Restaurant, then accept the 30-second offer as Rider. Keep this tab open to send five-second location updates.</p>
 <p>Admin operations require a separate admin token. Session tokens expire in one hour.</p>
 <a href="/docs" target="_blank" rel="noopener">Open API reference ↗</a><a href="/?preview">View offline sample tour →</a>${button('reset', 'End this test session', 'rotate-ccw')}`,
  );
}
function adminView() {
  if (!admin)
    return `<section class="panel admin-lock"><span class="tile red">${icon('layout-dashboard')}</span><h2>Operations console</h2><p>Sign in with a provisioned admin token to review orders, dispatch decisions and delay evidence.</p>${primary('login', 'Admin sign in', 'user-round')}<a href="/?preview">Preview with sample data →</a></section>`;
  const count = (s) => adminRows.filter((o) => o.status === s).length;
  return `<section class="metrics">${[
    ['Recent orders', adminRows.length],
    ['In kitchen', count('ACCEPTED')],
    ['On the way', count('PICKED_UP')],
    ['Delivered', count('DELIVERED')],
  ]
    .map(
      ([name, n]) =>
        `<article class="metric"><small>${name}</small><strong>${n}</strong></article>`,
    )
    .join('')}</section>
 <div class="subhead"><h2>Latest 50 orders</h2>${button('reload', 'Refresh', 'rotate-ccw', 'link')}</div>
 <section class="panel">${adminRows.map((o) => `<button class="row" data-action="ops:${o.id}"><span class="info"><strong>${ref(o)} · ${money(o.total)}</strong><small>${new Date(o.createdAt).toLocaleString()}</small></span>${status(steps[o.status])}${icon('chevron-right')}</button>`).join('') || '<div class="empty">No orders yet</div>'}</section>`;
}
async function operations(id) {
  const [delay, log] = await Promise.all(
    ['delay-evidence', 'dispatch-decisions'].map((path) =>
      request('/admin/orders/' + id + '/' + path, admin),
    ),
  );
  modal(
    'Order ' + ref({ id }),
    `<small class="uuid">${esc(id)}</small><strong>${esc(delay.delay_evidence.category)}</strong><p>${esc(delay.delay_evidence.summary)}</p>
 <h3>Dispatch history</h3>${log.decisions.map((d) => `<div class="decision"><strong>${esc(d.reason)}</strong><p>${d.nearby_count} nearby · ${d.radius_meters} m radius · Surge ${d.surge_active ? 'on' : 'off'}</p><small>${new Date(d.created_at).toLocaleString()} · Added detour ${d.batch_detour_seconds ?? 0}s</small></div>`).join('') || '<small>No dispatch attempt yet.</small>'}
 ${['READY', 'ACCEPTED', 'PLACED'].includes(delay.order_status) ? button('adminCancel:' + id, 'Cancel order') : ''}`,
  );
}
async function action(a, v) {
  const o = order();
  switch (a) {
    case 'theme':
      document.documentElement.dataset.theme =
        document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      localStorage.setItem('tomato-theme', document.documentElement.dataset.theme);
      return top();
    case 'role':
      role = v;
      expanded = false;
      render();
      window.scrollTo(0, 0);
      return;
    case 'info':
      return info();
    case 'close':
      return dialog.close();
    case 'reset':
      if (confirm('Forget this tab’s accounts? Existing test orders will remain on the server.')) {
        sessionStorage.removeItem(key);
        location.reload();
      }
      return;
    case 'expand':
      expanded = !expanded;
      return render();
    case 'sync':
      return sync(true);
    case 'select':
      session.selected = v;
      offer = null;
      remember();
      render();
      window.scrollTo(0, 0);
      return sync(true);
    case 'menu':
      await initialize();
      qty = menu.map((item) => Number(v === 'both' || v === (thumb(item) === 2 ? 'rice' : 'roll')));
      checkoutKey = crypto.randomUUID();
      return menuView();
    case 'plus':
    case 'minus':
      qty[v] = Math.max(0, Math.min(50, qty[v] + (a === 'plus' ? 1 : -1)));
      return menuView();
    case 'checkout': {
      const delta = distance[place];
      const created = await request(
        '/orders',
        session.c.token,
        {
          restaurant_id: session.k.id,
          items: menu
            .map((i, n) => ({ menu_item_id: i.id, quantity: qty[n] }))
            .filter((i) => i.quantity),
          dropoff: { lat: session.near.lat + delta.lat, lng: session.near.lng + delta.lng },
        },
        { 'Idempotency-Key': checkoutKey },
      );
      if (!session.orders.some((i) => i.id === created.id))
        session.orders.unshift({ ...created, place });
      session.selected = created.id;
      role = 'Customer';
      offer = null;
      dialog.close();
      break;
    }
    case 'pay':
      await request('/eval/orders/' + o.id + '/pay', session.c.token, {});
      o.payment_status = 'SUCCEEDED';
      notify('Test payment confirmed');
      break;
    case 'online':
      if (online) {
        online = false;
        notify('Pings stopped. Offline after 60 seconds.');
      } else await ping();
      break;
    case 'cancel':
      if (!confirm('Cancel this order?')) return;
    case 'ACCEPTED':
    case 'READY':
    case 'PICKED_UP':
    case 'DELIVERED': {
      if (a === 'READY') await ping();
      const actor = role === 'Rider' ? session.r : role === 'Restaurant' ? session.k : session.c;
      const data = await request('/orders/' + o.id + '/status', actor.token, {
        status: a === 'cancel' ? 'CANCELLED' : a,
      });
      o.status = data.status;
      if (a === 'PICKED_UP') o.start = Date.now();
      if (a === 'READY') {
        role = 'Rider';
        notify('Food ready · Waiting for dispatch');
      }
      if (!session.orders.some(active)) online = false;
      break;
    }
    case 'accept': {
      const receipt = await request(
        '/riders/' + session.r.id + '/offers/' + offer.offer_id + '/accept',
        session.r.token,
        {},
      );
      o.assigned_rider_id = receipt.rider_id;
      offer = null;
      notify(receipt.batched ? 'Batched route accepted' : 'Delivery accepted');
      break;
    }
    case 'support':
      return modal(
        'Order help',
        `${button('ask:where', 'Where is my order?', 'map-pin')}${button('ask:why', 'Why is it late?', 'clock')}<p id="reply" aria-live="polite"></p>`,
      );
    case 'ask': {
      const data = await request('/support/ask', session.c.token, {
        order_id: o.id,
        question: v === 'where' ? 'Where is my order?' : 'Why is it late?',
      });
      if ($('#reply')) $('#reply').textContent = data.answer;
      return;
    }
    case 'login':
      return modal(
        'Admin access',
        `<label>Admin JWT<input type="password" autocomplete="off" id="token" placeholder="Paste token"></label><small>Kept in memory until sign-out or reload.</small>${primary('signIn', 'Open console')}`,
      );
    case 'logout':
      admin = '';
      adminRows = [];
      return render();
    case 'signIn':
    case 'reload': {
      const token = a === 'signIn' ? $('#token').value.trim() : admin;
      adminRows = (await request('/admin/orders', token)).orders;
      admin = token;
      dialog.close();
      return render();
    }
    case 'ops':
      return operations(v);
    case 'adminCancel':
      if (confirm('Cancel this server order?')) {
        await request('/orders/' + v + '/status', admin, { status: 'CANCELLED' });
        dialog.close();
        await action('reload');
      }
      return;
  }
  remember();
  render();
}
document.addEventListener('click', async (e) => {
  const target = e.target.closest('[data-action]');
  if (!target) return;
  if (busy) return notify('Waiting for the previous request…');
  const [a, v] = target.dataset.action.split(':');
  busy = true;
  revision++;
  target.setAttribute('aria-busy', 'true');
  try {
    await action(a, v);
  } catch (err) {
    if (dialog.open) {
      dialog.querySelector('.feedback')?.remove();
      const feedback = document.createElement('p');
      feedback.className = 'feedback';
      feedback.textContent = err.message;
      dialog.querySelector('.padded').append(feedback);
    } else notify(err.message);
    if (a === 'accept') {
      offer = null;
      render();
    }
  } finally {
    busy = false;
    target.removeAttribute('aria-busy');
  }
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'spot') place = Number(e.target.value);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && expanded && !dialog.open) {
    expanded = false;
    render();
  }
});
let pinging = false;
setInterval(async () => {
  if (!online || pinging) return;
  pinging = true;
  try {
    await ping();
  } catch {
    online = false;
    render();
    notify('Location interrupted. Go online to retry.');
  } finally {
    pinging = false;
  }
}, 5000);
setInterval(() => {
  const o = order();
  if (o?.status === 'READY' && !o.assigned_rider_id) sync().catch((err) => notify(err.message));
  updateEta();
}, 2500);
document.documentElement.dataset.theme = localStorage.getItem('tomato-theme') || 'dark';
render();
if (order()) sync(true).catch((err) => notify(err.message));
