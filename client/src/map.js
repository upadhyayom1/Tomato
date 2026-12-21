// An illustrative street plan, with the same coordinate system for roads and trips.
export const routes = [
  'M252 337 L329 302 L380 297 L412 251 L529 231 L566 179 L646 166 L688 135',
  'M173 79 L197 131 L239 156 L255 201 L307 233 L380 297 L397 344 L456 398 L484 473',
  'M769 364 L728 329 L665 332 L615 301 L529 231 L471 178 L388 140 L375 61',
  'M199 444 L272 404 L339 402 L397 344 L442 341 L492 380 L589 395 L648 436 L754 429',
  'M778 77 L714 100 L688 135 L700 190 L780 245 L775 298 L821 333 L806 440',
  'M179 255 L255 201 L313 177 L388 140 L452 107 L524 96 L591 50',
  'M535 457 L589 395 L615 301 L700 190 L688 135',
  'M327 90 L388 140 L471 178 L529 231 L615 301 L665 332 L648 436',
  'M289 390 L329 302 L307 233 L313 177 L327 90',
];
const streets = [
  'M-50 77 Q107 46 173 79 L270 102 L327 90 L375 61 L431 46 L591 50 L618 -20',
  'M-20 380 L119 349 L179 255 L167 174 L197 131 L270 102 L313 177',
  'M96 -30 L110 58 L167 174 L78 210 L-60 220',
  'M452 107 L471 178 L412 251 L397 344 L339 402 L264 540',
  'M-10 470 L137 411 L199 444 L228 567 M-10 290 L92 297 L119 349 L137 411 L120 560',
  'M492 380 L529 231 L520 91 M580 590 L535 457 L484 473 L425 535 M648 436 L685 570',
  'M-10 535 L159 502 L340 502 L484 473 L515 521 L809 498 L921 553',
  'M806 440 L754 429 L769 364 L775 298 L700 190 L646 166 L641 65 L600 -30',
  'M688 135 L620 108 L524 96 L509 -50 M780 245 L890 206 L976 200',
  'M714 100 L745 -30 M778 77 L848 82 L964 17 M821 333 L973 270 M768 364 L842 407 L981 375',
  'M806 440 L809 498 L761 560 M901 -50 L848 82 L890 206 L872 314 L938 562',
  'M179 255 L176 319 L252 337 L272 404 M239 156 L247 106 L219 -15 M255 201 L198 441',
  'M339 402 L383 488 L354 559 M307 233 L266 252 L252 337 L289 390 L339 402',
  'M566 179 L612 219 L615 301 L568 355 L492 380 M692 550 L754 429 L806 440 L982 453',
];
const labels = [
  [90, 125, 'Gandhi Nagar'],
  [304, 58, 'Vasanth Nagar'],
  [535, 64, 'Shivaji Nagar'],
  [831, 126, 'Ulsoor'],
  [308, 227, 'Cubbon Park'],
  [553, 321, 'Ashok Nagar'],
  [132, 398, 'Chickpet'],
  [356, 453, 'Richmond Town'],
  [729, 475, 'Neelasandra'],
  [866, 315, 'Domlur'],
  [110, 254, 'Majestic'],
  [665, 262, 'MG Road'],
];
function baseMap() {
  // Districts use different street angles, clipped where their boundaries meet.
  const districts = [
    ['0,0 375,0 388,140 255,201 0,249', -19],
    ['375,0 641,0 646,166 471,178 388,140', 14],
    ['641,0 960,0 960,200 780,245 700,190 646,166', -13],
    ['0,249 255,201 252,337 199,444 0,520', 21],
    ['255,201 388,140 471,178 529,231 492,380 397,344 252,337', -12],
    ['471,178 646,166 700,190 780,245 775,298 665,332 615,301 529,231', 31],
    ['199,444 252,337 397,344 492,380 589,395 535,540 0,540 0,520', -5],
    ['492,380 529,231 615,301 665,332 775,298 821,333 754,540 535,540 589,395', 10],
    ['780,245 960,200 960,540 754,540 821,333 775,298', -22],
  ];
  const blocks = districts
    .map(
      ([points, angle], i) => `
    <pattern id="grid${i}" width="105" height="86" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle}) scale(${0.82 + (i % 3) * 0.13})">
      <path d="M0 0H105V86H0Z M24 0V86 M68 0V86 M0 38H105 M24 17H68 M68 62H105 M45 38V86 M0 70H24" fill="none" stroke="var(--lane)" stroke-width="2"/>
      <path d="M6 4H18V32H6Z M74 5h24v12H74Z M29 21h34v11H29Z M49 44h14v37H49Z M4 42h14v23H4Z" fill="var(--block)"/>
    </pattern><polygon points="${points}" fill="url(#grid${i})"/>`,
    )
    .join('');
  const roads = [...routes, ...streets].join(' ');
  return `<svg class="streets" viewBox="0 0 960 540" preserveAspectRatio="none" aria-hidden="true">
    ${blocks}
    <g fill="var(--park)">
      <path d="M258 203L311 181L336 162L382 145L406 160L394 193L361 215L369 253L335 276L305 228Z"/>
      <path d="M60 95L123 76L157 139L96 169L78 144Z M22 470L98 444L114 521L75 550L0 546Z M426 2L497 13L510 74L463 85L448 59L404 63Z M867 239L932 216L956 264L883 290Z M691 351L725 346L746 380L703 390Z M257 488L288 453L312 478L285 517Z M488 283L509 269L497 329L474 311Z M164 325L192 316L201 367L161 382Z M787 137L843 118L874 190L791 203L764 172Z M565 448L601 418L647 449L621 477Z"/>
    </g>
    <g fill="var(--water)"><path d="M766 102Q787 87 804 98L832 91L824 132L850 156L839 191L789 214L764 200L773 166L751 146Z"/>
      <path d="M109 257L142 239L158 265L114 285Z M873 445Q873 415 930 416L923 447L950 491L905 510L895 479Z"/>
    </g>
    <g stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="${roads}" stroke="var(--road)" stroke-width="5"/>
      <path d="${routes.slice(0, 4).join(' ')}" stroke="var(--artery)" stroke-width="7"/>
      <path d="${routes.slice(0, 4).join(' ')}" stroke="var(--road)" stroke-width="3"/>
    </g>
    ${routes.map((d, i) => `<path id="trip${i}" fill="none" d="${d}"/>`).join('')}
  </svg>
  ${labels.map(([x, y, name]) => `<span class="district" style="left:${x / 9.6}%;top:${y / 5.4}%">${name}</span>`).join('')}`;
}
const background = baseMap();

export function cityMap(icon, { bikes, focus, moving, onSelect }) {
  const panel = document.querySelector('.map-panel');
  const frame = panel.querySelector('.map');
  frame.innerHTML = `<div class="world">${background}</div>
    <div class="zoom"><button aria-label="Zoom in">${icon('plus')}</button><button aria-label="Zoom out">${icon('minus')}</button></div>
    <button class="center" aria-label="Reset map">${icon('locate-fixed')}</button>
    <div class="key"><span><i></i>Rider</span><span><i></i>Restaurant</span><span><i></i>Drop-off</span></div>`;
  const world = frame.querySelector('.world');
  const streets = world.querySelector('svg');
  const getRoute = (n) => streets.querySelector('#trip' + n);
  let scale = 1,
    x = 0,
    y = 0,
    start;
  function position() {
    const bound = (value, size) =>
      Math.max((-size * (scale - 1)) / 2, Math.min(value, (size * (scale - 1)) / 2));
    x = bound(x, frame.clientWidth);
    y = bound(y, frame.clientHeight);
    world.style.transform = `translate(${x}px,${y}px) scale(${scale})`;
    world.style.setProperty('--marker-scale', 1 / scale);
  }
  frame.querySelectorAll('.zoom button').forEach(
    (button, i) =>
      (button.onclick = () => {
        scale = Math.min(3, Math.max(1, scale + (i ? -0.4 : 0.4)));
        position();
      }),
  );
  frame.querySelector('.center').onclick = () => {
    scale = 1;
    x = y = 0;
    position();
  };
  frame.onpointerdown = (e) => {
    if (e.target.closest('button') || scale === 1) return;
    start = [e.clientX - x, e.clientY - y];
    frame.setPointerCapture(e.pointerId);
  };
  frame.onpointermove = (e) => {
    if (!start) return;
    x = e.clientX - start[0];
    y = e.clientY - start[1];
    position();
  };
  frame.onlostpointercapture = () => {
    start = null;
  };
  function place(el, p) {
    el.style.left = p.x / 9.6 + '%';
    el.style.top = p.y / 5.4 + '%';
  }
  function marker(kind, label, p, id) {
    const btn = document.createElement('button');
    btn.className = 'marker ' + kind;
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.innerHTML = icon(kind);
    btn.onclick = () => onSelect(id);
    world.append(btn);
    place(btn, p);
    return btn;
  }
  if (focus) {
    const path = getRoute(focus.route);
    const highlight = path.cloneNode();
    highlight.removeAttribute('id');
    highlight.classList.add('highlight');
    streets.append(highlight);
    marker('store', focus.shop, path.getPointAtLength(0), focus.id);
    marker('house', focus.address, path.getPointAtLength(path.getTotalLength()), focus.id);
  }
  const riders = bikes.map((order) => {
    const path = getRoute(order.route);
    const btn = marker(
      'motorbike',
      order.rider + ' · #' + order.id,
      path.getPointAtLength(0),
      order.id,
    );
    if (order.id === focus?.id) btn.classList.add('selected');
    return { order, path, btn, length: path.getTotalLength() };
  });
  let animation,
    previous = 0;
  function draw(time) {
    if (time - previous > 45 || !previous) {
      for (const { order, path, btn, length } of riders) {
        place(btn, path.getPointAtLength(length * order.progress()));
      }
      previous = time;
    }
    if (moving && riders.length) animation = requestAnimationFrame(draw);
  }
  draw(0);
  return () => cancelAnimationFrame(animation);
}
