import React, { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  ChefHat,
  Clock,
  History,
  LayoutGrid,
  Plus,
  Search,
  Settings,
  UtensilsCrossed,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  Button,
  Drawer,
  EmptyState,
  FoodMedia,
  Modal,
  OrderStatusText,
  PaymentStatusText,
  ThemeToggle,
  TomatoLogo,
  VegIndicator,
} from '../../components/ui/Primitives';
import { RoleSwitcher } from '../../components/shared/RoleSwitcher';

import { DeliveryMap } from '../../components/maps/DeliveryMap';
import {
  canRestaurantAccept,
  formatElapsedSince,
  formatINR,
  getAssignmentLabel,
  kitchenTiming,
} from '../../utils/orderRules';
import type { Order } from '../../types/domain';

const NAV_ITEMS = [
  { to: '/restaurant', label: 'Orders', Icon: LayoutGrid },
  { to: '/restaurant/kitchen', label: 'Kitchen', Icon: ChefHat },
  { to: '/restaurant/menu', label: 'Menu', Icon: UtensilsCrossed },
  { to: '/restaurant/history', label: 'History', Icon: History },
  { to: '/restaurant/settings', label: 'Settings', Icon: Settings },
];

export function RestaurantShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const restaurants = useAppStore((s) => s.restaurants);
  const activeRestaurantId = useAppStore((s) => s.activeRestaurantId);
  const restaurant = restaurants.find((r) => r.id === activeRestaurantId) ?? restaurants[0];

  return (
    <div className="min-h-screen flex bg-[#FAFAFA] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5]">
      <aside className="hidden lg:flex flex-col w-60 shrink-0 border-r border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-[#EAEAEA] dark:border-[#353535]">
          <Link to="/restaurant">
            <TomatoLogo />
          </Link>
        </div>

        <div className="px-4 py-3 border-b border-[#EAEAEA] dark:border-[#353535]">
          <p className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">Kitchen</p>
          <p className="text-sm font-semibold text-[#171717] dark:text-[#F5F5F5] truncate mt-0.5">
            {restaurant?.name ?? 'Nizam Dum House'}
          </p>
        </div>

        <nav className="flex-1 p-3 space-y-1" aria-label="Restaurant navigation">
          {NAV_ITEMS.map(({ to, label, Icon }) => {
            const active =
              to === '/restaurant'
                ? pathname === '/restaurant' || pathname === '/restaurant/orders'
                : pathname.startsWith(to);
            return (
              <Link
                key={to}
                to={to}
                className={`flex items-center gap-2.5 px-3 py-2 rounded-[10px] text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#E53935]/10 dark:bg-[#FF6259]/14 text-[#E53935] dark:text-[#FF6259]'
                    : 'text-[#525252] dark:text-[#A3A3A3] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] hover:text-[#171717] dark:hover:text-[#F5F5F5]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                {label}
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-[#EAEAEA] dark:border-[#353535] space-y-3">
          <RoleSwitcher />
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-16 px-4 sm:px-6 border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/restaurant" className="lg:hidden">
              <TomatoLogo showWordmark={false} />
            </Link>
            <h1 className="font-display text-base sm:text-lg font-semibold truncate">
              {NAV_ITEMS.find((i) =>
                i.to === '/restaurant'
                  ? pathname === '/restaurant' || pathname === '/restaurant/orders'
                  : pathname.startsWith(i.to),
              )?.label ?? 'Restaurant'}
            </h1>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <div className="hidden sm:block lg:hidden">
              <RoleSwitcher compact />
            </div>
            <ThemeToggle />
          </div>
        </header>

        {/* Mobile sub-nav tabs */}
        <nav className="lg:hidden flex items-center gap-1 px-4 py-2 overflow-x-auto border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212]">
          {NAV_ITEMS.map(({ to, label }) => {
            const active =
              to === '/restaurant'
                ? pathname === '/restaurant' || pathname === '/restaurant/orders'
                : pathname.startsWith(to);
            return (
              <Link
                key={to}
                to={to}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium whitespace-nowrap ${
                  active
                    ? 'bg-[#E53935]/10 text-[#E53935] dark:bg-[#FF6259]/14 dark:text-[#FF6259]'
                    : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        <main className="flex-1 p-4 sm:p-6 min-w-0">{children}</main>
      </div>
    </div>
  );
}

const COLUMNS = [
  { key: 'PLACED', label: 'New Orders' },
  { key: 'ACCEPTED', label: 'Preparing' },
  { key: 'READY', label: 'Ready' },
  { key: 'PICKED_UP', label: 'Picked Up' },
] as const;

export function RestaurantBoardPage() {
  const orders = useAppStore((s) => s.orders);
  const transitionOrderStatus = useAppStore((s) => s.transitionOrderStatus);
  const payOrder = useAppStore((s) => s.payOrder);
  const [search, setSearch] = useState('');
  const [soundOn, setSoundOn] = useState(false);
  const [mobileTab, setMobileTab] = useState<(typeof COLUMNS)[number]['key']>('PLACED');
  const [selection, setSelectedOrder] = useState<Order | null>(null);
  const selectedOrder = orders.find(o => o.id === selection?.id);
  const [cancelOrder, setCancelOrder] = useState<Order | null>(null);

  const liveOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (o.status === 'DELIVERED' || o.status === 'CANCELLED') return false;
      if (
        q &&
        !o.shortCode.toLowerCase().includes(q) &&
        !o.restaurantName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [orders, search]);

  const renderCard = (order: Order) => {
    const canAccept = canRestaurantAccept(order);
    const isDelayed = Boolean(order.delayEvidence);

    return (
      <div
        key={order.id}
        className={`rounded-[12px] border bg-[#FFFFFF] dark:bg-[#212121] p-4 space-y-3 ${
          isDelayed
            ? 'border-[#B7791F]/50 dark:border-[#E0A63E]/50'
            : 'border-[#EAEAEA] dark:border-[#353535]'
        }`}
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <button
              type="button"
              onClick={() => setSelectedOrder(order)}
              className="font-display text-sm font-semibold text-[#171717] dark:text-[#F5F5F5] hover:underline cursor-pointer"
            >
              #{order.shortCode}
            </button>
            <p className="text-[11px] text-[#737373] dark:text-[#A3A3A3] mt-0.5 tabular-nums inline-flex items-center gap-1 ml-2">
              <Clock className="w-3 h-3" />
              {formatElapsedSince(order.createdAt)}
            </p>
          </div>
          <PaymentStatusText status={order.paymentStatus} />
        </div>

        <ul className="space-y-1 text-xs text-[#171717] dark:text-[#F5F5F5]">
          {order.items.map((item) => (
            <li key={item.menuItemId} className="flex items-start gap-2">
              <span className="font-semibold tabular-nums shrink-0">{item.quantity}×</span>
              <span className="min-w-0">{item.name}</span>
            </li>
          ))}
        </ul>

        {order.specialInstructions && (
          <p className="text-[11px] text-[#737373] dark:text-[#A3A3A3] bg-[#FAFAFA] dark:bg-[#2A2A2A] px-2.5 py-1.5 rounded-lg">
            Note: {order.specialInstructions}
          </p>
        )}

        {isDelayed && order.delayEvidence && (
          <p className="text-[11px] font-medium text-[#B7791F] dark:text-[#E0A63E]">
            Delayed · {order.delayEvidence.elapsedMinutes} min elapsed
          </p>
        )}

        <div className="pt-2 border-t border-[#EAEAEA] dark:border-[#353535]">
          {order.status === 'PLACED' && canAccept && (
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={() => transitionOrderStatus(order.id, 'ACCEPTED')}
              >
                Accept Order
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCancelOrder(order)}>
                Cancel
              </Button>
            </div>
          )}

          {order.status === 'PLACED' && !canAccept && (
            <div className="space-y-2">
              <p className="text-[11px] text-[#B7791F] dark:text-[#E0A63E]">
                Unpaid orders cannot be accepted.
              </p>
              <div className="flex items-center gap-2">
                {useAppStore.getState().mode === 'demo' && (
                  <Button
                    variant="secondary"
                    size="sm"
                    className="flex-1 whitespace-nowrap"
                    onClick={() => payOrder(order.id)}
                  >
                    Confirm test payment
                  </Button>
                )}
                <Button variant="ghost" size="sm" onClick={() => setCancelOrder(order)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          {order.status === 'ACCEPTED' && (
            <div className="flex items-center justify-between gap-2">
              <Button
                variant="primary"
                size="sm"
                className="flex-1"
                onClick={() => transitionOrderStatus(order.id, 'READY')}
              >
                Mark Ready
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setCancelOrder(order)}>
                Cancel
              </Button>
            </div>
          )}

          {order.status === 'READY' && (
            <div className="w-full flex items-center justify-between text-xs">
              <span className="font-medium text-[#16834B] dark:text-[#34B774]">
                {order.riderId ? kitchenTiming(order) : getAssignmentLabel(order)}
              </span>
              {order.riderName && (
                <span className="text-[#737373] dark:text-[#A3A3A3] truncate max-w-[110px]">
                  {order.riderName}
                </span>
              )}
            </div>
          )}

          {order.status === 'PICKED_UP' && (
            <div className="w-full flex items-center justify-between text-xs">
              <span className="text-[#737373] dark:text-[#A3A3A3]">
                {order.riderName ?? 'Rider'}
              </span>
              <span className="font-medium tabular-nums">
                {kitchenTiming(order)}
              </span>
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <RestaurantShell>
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by order ID"
              aria-label="Search by order ID"
              className="w-full h-9 pl-9 pr-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-sm"
            />
          </div>

          <button
            type="button"
            onClick={() => setSoundOn((v) => !v)}
            aria-pressed={soundOn}
            className="inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-xs font-medium text-[#525252] dark:text-[#A3A3A3] cursor-pointer"
          >
            {soundOn ? (
              <Volume2 className="w-3.5 h-3.5 text-[#16834B]" />
            ) : (
              <VolumeX className="w-3.5 h-3.5" />
            )}
            {soundOn ? 'Sound alerts on' : 'Sound muted'}
          </button>
        </div>

        {/* Mobile status tabs */}
        <div className="md:hidden flex p-1 rounded-[10px] bg-[#F4F4F5] dark:bg-[#2A2A2A] overflow-x-auto">
          {COLUMNS.map((col) => {
            const count = liveOrders.filter((o) => o.status === col.key).length;
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => setMobileTab(col.key)}
                className={`flex-1 px-2.5 py-1.5 text-xs font-medium rounded-[7px] whitespace-nowrap cursor-pointer ${
                  mobileTab === col.key
                    ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                    : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                {col.label} ({count})
              </button>
            );
          })}
        </div>

        <div className="md:hidden space-y-3">
          {liveOrders.filter((o) => o.status === mobileTab).length === 0 ? (
            <EmptyState
              title="No orders in this column"
              description="New incoming orders appear here automatically."
            />
          ) : (
            liveOrders.filter((o) => o.status === mobileTab).map(renderCard)
          )}
        </div>

        {/* Desktop 4-column kitchen board */}
        <div className="hidden md:grid grid-cols-2 xl:grid-cols-4 gap-4 items-start">
          {COLUMNS.map((col) => {
            const colOrders = liveOrders.filter((o) => o.status === col.key);
            return (
              <section key={col.key} className="space-y-3 min-w-0">
                <div className="flex items-center justify-between px-1">
                  <h2 className="font-display text-sm font-semibold text-[#171717] dark:text-[#F5F5F5]">
                    {col.label}
                  </h2>
                  <span className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                    {colOrders.length}
                  </span>
                </div>
                <div className="space-y-3">
                  {colOrders.length === 0 ? (
                    <div className="p-6 text-center rounded-[12px] border border-dashed border-[#EAEAEA] dark:border-[#353535] text-xs text-[#737373] dark:text-[#A3A3A3]">
                      No orders
                    </div>
                  ) : (
                    colOrders.map(renderCard)
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>

      {/* Order detail drawer with compact arrival map when rider location is available */}
      <Drawer
        open={Boolean(selectedOrder)}
        onClose={() => setSelectedOrder(null)}
        title={selectedOrder ? `Order #${selectedOrder.shortCode}` : ''}
        subtitle={
          selectedOrder ? `${selectedOrder.customerName} · ${selectedOrder.customerArea}` : ''
        }
      >
        {selectedOrder && (
          <div className="space-y-4">
            <div className="flex items-center gap-3 text-sm">
              <OrderStatusText status={selectedOrder.status} />
              <span className="text-[#A3A3A3]">·</span>
              <PaymentStatusText status={selectedOrder.paymentStatus} />
            </div>

            {selectedOrder.riderLocation && (
              <div>
                <p className="text-sm font-medium mb-2">{kitchenTiming(selectedOrder)}</p>
                <div className="h-52 rounded-[12px] overflow-hidden border border-[#EAEAEA] dark:border-[#353535]">
                <DeliveryMap
                  center={selectedOrder.riderLocation}
                  zoom={14}
                  restaurants={[
                    {
                      id: selectedOrder.restaurantId,
                      name: selectedOrder.restaurantName,
                      location: selectedOrder.restaurantLocation,
                      highlighted: true,
                    },
                  ]}
                  riders={[
                    {
                      id: selectedOrder.riderId ?? 'r',
                      name: selectedOrder.riderName ?? 'Rider',
                      phone: '',
                      vehicle: selectedOrder.riderVehicle ?? '',
                      status: 'BUSY',
                      online: true,
                      assignedOrderIds: [selectedOrder.id],
                      maxCapacity: 2,
                      location: selectedOrder.riderLocation,
                      headingDeg: selectedOrder.riderLocation.headingDeg ?? 0,
                      lastLocationUpdate: selectedOrder.riderLocation.updatedAt,
                      area: selectedOrder.restaurantArea,
                      completedToday: 0,
                    },
                  ]}
                  selectedRiderId={selectedOrder.riderId}
                  routes={[{
                    id: selectedOrder.id,
                    points: selectedOrder.routePoints,
                    isRoadGeometry: selectedOrder.isRoadGeometry,
                    highlighted: true,
                  }]}
                  fitKey={`rest-${selectedOrder.id}-${selectedOrder.status}`}
                />
                </div>
              </div>
            )}

            <div className="space-y-2 border-t border-[#EAEAEA] dark:border-[#353535] pt-3">
              {selectedOrder.items.map((i) => (
                <div key={i.menuItemId} className="flex justify-between text-sm tabular-nums">
                  <span>
                    {i.quantity}× {i.name}
                  </span>
                  <span>{formatINR(i.unitPricePaise * i.quantity)}</span>
                </div>
              ))}
              <div className="pt-2 border-t border-[#EAEAEA] dark:border-[#353535] flex justify-between text-sm font-semibold tabular-nums">
                <span>Total</span>
                <span>{formatINR(selectedOrder.totalPaise)}</span>
              </div>
            </div>
          </div>
        )}
      </Drawer>

      {/* Cancel confirmation modal */}
      <Modal open={Boolean(cancelOrder)} onClose={() => setCancelOrder(null)} title="Cancel order?">
        {cancelOrder && (
          <div className="space-y-4">
            <p className="text-sm text-[#525252] dark:text-[#A3A3A3]">
              Confirm cancelling order{' '}
              <span className="font-semibold text-[#171717] dark:text-[#F5F5F5]">
                #{cancelOrder.shortCode}
              </span>
              . This terminal action cannot be undone.
            </p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setCancelOrder(null)}>
                Keep order
              </Button>
              <Button
                variant="primary"
                onClick={() => {
                  transitionOrderStatus(cancelOrder.id, 'CANCELLED');
                  setCancelOrder(null);
                }}
              >
                Confirm cancel
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </RestaurantShell>
  );
}

export function RestaurantKitchenPage() {
  const orders = useAppStore((s) => s.orders);
  const transitionOrderStatus = useAppStore((s) => s.transitionOrderStatus);
  const preparing = orders.filter((o) => o.status === 'ACCEPTED');

  return (
    <RestaurantShell>
      <div className="space-y-4">
        <p className="text-sm text-[#737373] dark:text-[#A3A3A3]">
          Active tickets currently being prepared on the line.
        </p>
        {preparing.length === 0 ? (
          <EmptyState
            title="Kitchen queue is clear"
            description="Accepted paid orders appear here with elapsed prep timers."
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {preparing.map((order) => (
              <div
                key={order.id}
                className="p-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] space-y-4"
              >
                <div className="flex items-center justify-between">
                  <span className="font-display text-xl font-semibold">#{order.shortCode}</span>
                  <span className="text-xs font-mono text-[#B7791F] dark:text-[#E0A63E] tabular-nums">
                    {formatElapsedSince(order.prepStartedAt ?? order.createdAt)}
                  </span>
                </div>
                <ul className="space-y-1.5 text-sm">
                  {order.items.map((item) => (
                    <li key={item.menuItemId}>
                      <span className="font-semibold tabular-nums mr-2">{item.quantity}×</span>
                      {item.name}
                    </li>
                  ))}
                </ul>
                <Button
                  variant="primary"
                  className="w-full"
                  onClick={() => transitionOrderStatus(order.id, 'READY')}
                >
                  Mark Ready
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </RestaurantShell>
  );
}

export function RestaurantMenuManagePage() {
  const restaurants = useAppStore((s) => s.restaurants);
  const activeRestaurantId = useAppStore((s) => s.activeRestaurantId);
  const addMenuDish = useAppStore((s) => s.addMenuDish);
  const restaurant = restaurants.find((r) => r.id === activeRestaurantId) ?? restaurants[0];

  const [addOpen, setAddOpen] = useState(false);
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newPrice, setNewPrice] = useState('299');
  const [newCat, setNewCat] = useState('Biryani');
  const [newVeg, setNewVeg] = useState(true);

  if (!restaurant) {
    return (
      <RestaurantShell>
        <EmptyState
          title="No restaurant loaded"
          description="Switch to Demo mode or connect a restaurant account to manage menus."
        />
      </RestaurantShell>
    );
  }

  return (
    <RestaurantShell>
      <div className="space-y-5 max-w-[1040px]">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#171717] dark:text-[#F5F5F5]">
              {restaurant.name} menu
            </h2>
            <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
              Current menu and item prices
            </p>
          </div>
          <div className="flex items-center gap-2">
            {useAppStore.getState().mode === 'demo' && (
              <Button variant="primary" size="sm" onClick={() => setAddOpen(true)}>
                <Plus className="w-4 h-4" />
                Add dish
              </Button>
            )}
          </div>
        </div>

        <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535] border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
          {restaurant.menu.map((item) => (
            <div
              key={item.id}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
            >
              <div className="flex items-start gap-4 min-w-0">
                <FoodMedia
                  src={item.imageUrl}
                  alt={item.name}
                  tone={item.imageFallbackTone}
                  className="w-20 h-16 rounded-[10px] shrink-0"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <VegIndicator isVeg={item.isVeg} />
                    <h3 className="text-sm font-semibold truncate">{item.name}</h3>
                  </div>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3] mt-0.5 tabular-nums">
                    {item.category} · {formatINR(item.pricePaise)}
                  </p>
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      <Modal open={addOpen} onClose={() => setAddOpen(false)} title="Add menu item">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!newName.trim()) return;
            addMenuDish(restaurant.id, {
              name: newName.trim(),
              description: newDesc.trim() || 'Freshly prepared to order.',
              category: newCat,
              pricePaise: Math.max(100, Math.round(Number(newPrice || 0) * 100)),
              isVeg: newVeg,
              available: true,
              imageUrl: null,
              imageFallbackTone: 'amber',
            });
            setNewName('');
            setNewDesc('');
            setAddOpen(false);
          }}
          className="space-y-4"
        >
          <div>
            <label htmlFor="new-dish-name" className="block text-xs font-medium mb-1">
              Dish name
            </label>
            <input
              id="new-dish-name"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              className="w-full h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm"
            />
          </div>
          <div>
            <label htmlFor="new-dish-desc" className="block text-xs font-medium mb-1">
              Description
            </label>
            <input
              id="new-dish-desc"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              className="w-full h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm"
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-dish-price" className="block text-xs font-medium mb-1">
                Price (INR)
              </label>
              <input
                id="new-dish-price"
                type="number"
                min={10}
                value={newPrice}
                onChange={(e) => setNewPrice(e.target.value)}
                className="w-full h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm tabular-nums"
              />
            </div>
            <div>
              <label htmlFor="new-dish-cat" className="block text-xs font-medium mb-1">
                Category
              </label>
              <select
                id="new-dish-cat"
                value={newCat}
                onChange={(e) => setNewCat(e.target.value)}
                className="w-full h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm"
              >
                <option>Biryani</option>
                <option>North Indian</option>
                <option>South Indian</option>
                <option>Pizza</option>
                <option>Burgers</option>
                <option>Chinese</option>
                <option>Desserts</option>
                <option>Beverages</option>
              </select>
            </div>
          </div>
          <label className="inline-flex items-center gap-2 text-sm cursor-pointer">
            <input
              type="checkbox"
              checked={newVeg}
              onChange={(e) => setNewVeg(e.target.checked)}
              className="accent-[#16834B]"
            />
            Vegetarian item
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setAddOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary">
              Add to menu
            </Button>
          </div>
        </form>
      </Modal>
    </RestaurantShell>
  );
}

export function RestaurantHistoryPage() {
  const orders = useAppStore((s) => s.orders);
  const completed = orders.filter((o) => o.status === 'DELIVERED' || o.status === 'CANCELLED');

  return (
    <RestaurantShell>
      <div className="max-w-[960px] space-y-4">
        <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535] border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
          {completed.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#737373]">No completed orders yet.</div>
          ) : (
            completed.map((o) => (
              <div key={o.id} className="p-4 flex items-center justify-between gap-4 text-sm">
                <div>
                  <span className="font-semibold">#{o.shortCode}</span>
                  <span className="mx-2 text-[#A3A3A3]">·</span>
                  <span>{o.customerName}</span>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3] mt-0.5 tabular-nums">
                    {o.items.length} items · {formatINR(o.totalPaise)} ·{' '}
                    {formatElapsedSince(o.createdAt)}
                  </p>
                </div>
                <OrderStatusText status={o.status} />
              </div>
            ))
          )}
        </div>
      </div>
    </RestaurantShell>
  );
}

export function RestaurantSettingsPage() {
  return (
    <RestaurantShell>
      <div className="max-w-lg rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-4">
        <h2 className="font-display text-base font-semibold">Kitchen configuration</h2>
        <p className="text-sm text-[#737373] dark:text-[#A3A3A3]">
          Prep time targets and acceptance permissions are enforced by the backend API. Unpaid
          orders are blocked from acceptance automatically.
        </p>
        <RoleSwitcher />
      </div>
    </RestaurantShell>
  );
}
