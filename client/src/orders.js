// Demo fixtures and business rules shared by the four views. Prices are paise.
export const places = [
  ['Pizza Bakery', 'Margherita pizza', 39900, 'Ulsoor'],
  ['Burger King', 'Classic cheeseburger', 24900, 'Richmond Town'],
  ['Meghana Foods', 'Veg biryani', 25000, 'Vasanth Nagar'],
  ['Daily Sushi', 'Salmon maki', 45900, 'Neelasandra'],
  ['Green Theory', 'Avocado salad', 33900, 'Domlur'],
  ['Faasos', 'Paneer roll', 12500, 'Shivaji Nagar'],
  ['Punjab Grill', 'Butter chicken', 42900, 'Ulsoor'],
  ['Chowman', 'Chilli noodles', 25900, 'Richmond Town'],
  ['Corner House', 'Fudge sundae', 19900, 'Vasanth Nagar'],
].map(([shop, name, price, area], photo) => ({ shop, name, price, area, photo }));

export const riderName = 'Arjun Mehta';
export const customerName = 'Aanya Rao';
export const live = (o) => !['Delivered', 'Cancelled'].includes(o.status);
export const available = (o) => o.status === 'Ready' && !o.rider;
export const mine = (o) => live(o) && o.rider === riderName;
export const total = (o) => o.items.reduce((sum, i) => sum + i.price * i.qty, 0);
export const summary = (o) => o.items.map((i) => i.qty + ' × ' + i.name).join(', ');

export function initialState() {
  const seed = [
    [0, 'On the way', riderName, 0.45, 13],
    [1, 'Preparing', '', 0, 7],
    [2, 'Ready', '', 0, 14],
    [3, 'On the way', 'Karan Shah', 0.18, 16],
    [4, 'New', '', 0, 1],
    [1, 'On the way', 'Ravi Kumar', 0.12, 17],
    [4, 'On the way', 'Dev Nair', 0.5, 19],
    [5, 'On the way', 'Rahul Roy', 0.67, 24],
    [6, 'On the way', 'Aditya Jain', 0.15, 13],
    [2, 'On the way', 'Kabir Ali', 0.15, 11],
    [0, 'Preparing', '', 0, 9],
    [0, 'New', '', 0, 2],
    [8, 'Delivered', 'Dev Nair', 1, 38],
    [0, 'Delivered', riderName, 1, 49],
    [0, 'Ready', '', 0, 16],
  ];
  const customers = [customerName, 'Sam Roy', 'Diya Das', 'Anil Desai', 'Neha Rao', 'Leena Shah'];
  const orders = seed.map(([route, status, rider, offset, minutes], i) => {
    const p = places[route];
    return {
      id: 1048 - i,
      route,
      shop: p.shop,
      status,
      rider,
      offset,
      items: [{ ...p, qty: 1 }],
      address: p.area,
      created: -minutes * 60000,
      customer: i === 12 ? customerName : customers[i === 0 ? 0 : (i % 5) + 1],
      departed: 0,
    };
  });
  return {
    orders,
    online: true,
    elapsed: 0,
    events: ['#1048 picked up by Arjun Mehta', '#1046 is ready for pickup'],
    unread: true,
  };
}

export function progress(o, clock) {
  if (o.status === 'Delivered') return 1;
  if (o.status !== 'On the way') return 0;
  // Slow near the destination until the rider confirms hand-off.
  return 1 - (1 - o.offset) * Math.exp(-Math.max(0, clock - o.departed) / 90000);
}
export function eta(o, clock) {
  if (o.status === 'On the way') return Math.ceil((1 - progress(o, clock)) * 21) + ' min';
  if (o.status === 'Delivered' || o.status === 'Cancelled') return o.status;
  return { New: '35–45 min', Preparing: '25–35 min', Ready: '20–25 min', Assigned: '18–22 min' }[
    o.status
  ];
}
export const nextStep = {
  Restaurant: { New: ['Accept order', 'Preparing'], Preparing: ['Mark ready', 'Ready'] },
  Rider: {
    Ready: ['Accept offer', 'Assigned'],
    Assigned: ['Pick up order', 'On the way'],
    'On the way': ['Mark delivered', 'Delivered'],
  },
};

export function changeOrder(state, role, order, action) {
  if (!live(order) || !['Admin', 'Customer', 'Rider', 'Restaurant'].includes(role)) return false;
  if (action === 'cancel') {
    if (role === 'Customer' && (order.customer !== customerName || order.status !== 'New'))
      return false;
    if (role === 'Restaurant' && !['New', 'Preparing'].includes(order.status)) return false;
    if (role === 'Rider' || order.status === 'On the way') return false;
    order.status = 'Cancelled';
    return true;
  }
  const step = nextStep[role]?.[order.status];
  if (!step || step[1] !== action) return false;
  if (role === 'Rider') {
    if (!state.online || (order.status === 'Ready' && !available(order))) return false;
    if (available(order)) {
      if (state.orders.filter(mine).length >= 2) return false;
      order.rider = riderName;
    } else if (!mine(order)) return false;
  }
  order.status = action;
  if (action === 'On the way') order.departed = state.elapsed;
  return true;
}
