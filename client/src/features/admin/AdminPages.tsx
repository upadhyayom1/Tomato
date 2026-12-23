import React, { useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  Bike,
  Box,
  LayoutDashboard,
  Map as MapIcon,
  Radar,
  Receipt,
  Route,
  Search,
  Settings,
  Store,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import {
  Button,
  Drawer,
  EmptyState,
  OrderStatusText,
  PaymentStatusText,
  ThemeToggle,
  TomatoLogo,
} from '../../components/ui/Primitives';
import { RoleSwitcher } from '../../components/shared/RoleSwitcher';
import { DeliveryMap } from '../../components/maps/DeliveryMap';
const DeliveryScene3D = React.lazy(() =>
  import('../../components/maps/DeliveryScene3D').then((m) => ({ default: m.DeliveryScene3D })),
);
import {
  formatDistance,
  formatElapsedSince,
  formatINR,
  getAssignmentLabel,
} from '../../utils/orderRules';
import type { Order } from '../../types/domain';

const ADMIN_NAV =
  useAppStore.getState().mode === 'connected'
    ? [
        { to: '/admin', label: 'Latest orders', Icon: Receipt },
        { to: '/admin/dispatch', label: 'Dispatch history', Icon: Radar },
      ]
    : [
        { to: '/admin', label: 'Overview', Icon: LayoutDashboard },
        { to: '/admin/dispatch', label: 'Live dispatch', Icon: Radar },
        { to: '/admin/orders', label: 'Orders', Icon: Receipt },
        { to: '/admin/riders', label: 'Riders', Icon: Bike },
        { to: '/admin/restaurants', label: 'Restaurants', Icon: Store },
        { to: '/admin/routes', label: 'Delivery routes', Icon: Route },
        { to: '/admin/delays', label: 'Delays', Icon: AlertTriangle },
        { to: '/admin/health', label: 'System health', Icon: Activity },
        { to: '/admin/settings', label: 'Settings', Icon: Settings },
      ];

export function AdminShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();

  return (
    <div className="min-h-screen flex bg-[#FAFAFA] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5]">
      <aside className="hidden lg:flex flex-col w-60 shrink-0 border-r border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] sticky top-0 h-screen">
        <div className="h-16 px-5 flex items-center border-b border-[#EAEAEA] dark:border-[#353535]">
          <Link to="/admin/dispatch">
            <TomatoLogo />
          </Link>
        </div>

        <nav className="flex-1 p-3 space-y-0.5 overflow-y-auto" aria-label="Admin navigation">
          {ADMIN_NAV.map(({ to, label, Icon }) => {
            const active = to === '/admin' ? pathname === '/admin' : pathname.startsWith(to);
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

        <div className="p-4 border-t border-[#EAEAEA] dark:border-[#353535]">
          <RoleSwitcher />
        </div>
      </aside>

      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-20 h-16 px-4 sm:px-6 border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <Link to="/admin/dispatch" className="lg:hidden">
              <TomatoLogo showWordmark={false} />
            </Link>
            <h1 className="font-display text-base sm:text-lg font-semibold truncate">
              {ADMIN_NAV.find((i) =>
                i.to === '/admin' ? pathname === '/admin' : pathname.startsWith(i.to),
              )?.label ?? 'Admin'}
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <div className="hidden sm:block lg:hidden">
              <RoleSwitcher compact />
            </div>
            <ThemeToggle />
          </div>
        </header>

        <nav className="lg:hidden flex items-center gap-1 px-4 py-2 overflow-x-auto border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212]">
          {ADMIN_NAV.slice(0, 6).map(({ to, label }) => {
            const active = to === '/admin' ? pathname === '/admin' : pathname.startsWith(to);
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

function DispatchInspectorTimeline({ order }: { order: Order }) {
  if (order.dispatchDecisions.length === 0) {
    return (
      <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
        No dispatch decision records recorded yet for this order.
      </p>
    );
  }
  return (
    <ol className="space-y-3">
      {order.dispatchDecisions.map((ev) => (
        <li
          key={ev.id}
          className="p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#262626] space-y-1"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-xs font-semibold text-[#171717] dark:text-[#F5F5F5]">{ev.title}</p>
            <span className="text-[11px] font-mono text-[#737373] dark:text-[#A3A3A3] shrink-0">
              {formatElapsedSince(ev.timestamp)}
            </span>
          </div>
          <p className="text-xs text-[#525252] dark:text-[#A3A3A3]">{ev.detail}</p>
          {(ev.radiusMeters != null ||
            ev.selectedDistanceMeters != null ||
            ev.detourMinutes != null) && (
            <p className="text-[11px] font-mono text-[#737373] dark:text-[#A3A3A3] tabular-nums pt-1">
              {ev.radiusMeters != null ? `Radius ${formatDistance(ev.radiusMeters)}` : ''}
              {ev.selectedDistanceMeters != null
                ? ` · Dist ${formatDistance(ev.selectedDistanceMeters)}`
                : ''}
              {ev.detourMinutes != null ? ` · Detour +${ev.detourMinutes}m` : ''}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}

export function AdminOverviewPage() {
  const orders = useAppStore((s) => s.orders);
  const riders = useAppStore((s) => s.riders);

  const metrics = [
    {
      label: 'Active orders',
      value: orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED').length,
    },
    { label: 'Available riders', value: riders.filter((r) => r.status === 'AVAILABLE').length },
    {
      label: 'Deliveries in progress',
      value: orders.filter((o) => o.status === 'PICKED_UP').length,
    },
    {
      label: 'Unassigned orders',
      value: orders.filter(
        (o) => !o.riderId && o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
      ).length,
    },
    { label: 'Delayed orders', value: orders.filter((o) => Boolean(o.delayEvidence)).length },
    { label: 'Completed deliveries', value: orders.filter((o) => o.status === 'DELIVERED').length },
  ];

  return (
    <AdminShell>
      <div className="space-y-6 max-w-[1200px]">
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {metrics.map((m) => (
            <div
              key={m.label}
              className="p-4 rounded-[12px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121]"
            >
              <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">{m.label}</p>
              <p className="mt-1 font-display text-2xl font-semibold tabular-nums text-[#171717] dark:text-[#F5F5F5]">
                {m.value}
              </p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="p-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] flex flex-col justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold">Live dispatch board</h2>
              <p className="text-sm text-[#737373] dark:text-[#A3A3A3] mt-1">
                Inspect active riders, restaurant pickups, surge corridors, and decision timelines
                across Bengaluru.
              </p>
            </div>
            <Link to="/admin/dispatch">
              <Button variant="primary" size="sm">
                Open live dispatch
              </Button>
            </Link>
          </div>
          <div className="p-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] flex flex-col justify-between gap-4">
            <div>
              <h2 className="font-display text-base font-semibold">Delay analysis</h2>
              <p className="text-sm text-[#737373] dark:text-[#A3A3A3] mt-1">
                Review evidence-backed prep, assignment, and pickup delays without synthetic
                estimates.
              </p>
            </div>
            <Link to="/admin/delays">
              <Button variant="secondary" size="sm">
                View delays
              </Button>
            </Link>
          </div>
        </div>
      </div>
    </AdminShell>
  );
}

export function AdminDispatchPage() {
  const orders = useAppStore((s) => s.orders);
  const restaurants = useAppStore((s) => s.restaurants);
  const riders = useAppStore((s) => s.riders);
  const surgeZones = useAppStore((s) => s.surgeZones);
  const selectedOrderId = useAppStore((s) => s.selectedAdminOrderId);
  const setSelectedOrderId = useAppStore((s) => s.setSelectedAdminOrderId);
  const selectedRiderId = useAppStore((s) => s.selectedAdminRiderId);
  const setSelectedRiderId = useAppStore((s) => s.setSelectedAdminRiderId);

  const [mapMode, setMapMode] = useState<'2d' | '3d'>('2d');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const activeOrders = orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
  const selectedOrder = activeOrders.find((o) => o.id === selectedOrderId) ?? null;
  const selectedRider = riders.find((r) => r.id === selectedRiderId) ?? null;

  const routes = activeOrders
    .filter((o) => o.routePoints.length >= 2)
    .map((o) => ({
      id: o.id,
      points: o.routePoints,
      isRoadGeometry: o.isRoadGeometry,
      highlighted: selectedOrderId === o.id,
      dimmed: Boolean(selectedOrderId && selectedOrderId !== o.id),
    }));

  return (
    <AdminShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-[#737373] dark:text-[#A3A3A3]">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#16834B]" /> Available rider
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E53935]" /> Active delivery
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#9CA3AF]" /> Offline
            </span>
          </div>

          <div className="flex p-0.5 rounded-[10px] bg-[#F4F4F5] dark:bg-[#2A2A2A] border border-[#EAEAEA] dark:border-[#353535]">
            <button
              type="button"
              onClick={() => setMapMode('2d')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-[7px] cursor-pointer ${
                mapMode === '2d'
                  ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                  : 'text-[#737373] dark:text-[#A3A3A3]'
              }`}
            >
              <MapIcon className="w-3.5 h-3.5" />
              2D Map
            </button>
            <button
              type="button"
              onClick={() => setMapMode('3d')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-[7px] cursor-pointer ${
                mapMode === '3d'
                  ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                  : 'text-[#737373] dark:text-[#A3A3A3]'
              }`}
            >
              <Box className="w-3.5 h-3.5" />
              3D View
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-stretch">
          {/* City dispatch map */}
          <div className="xl:col-span-8 h-[460px] xl:h-[calc(100vh-180px)] xl:min-h-[540px] rounded-[16px] overflow-hidden border border-[#EAEAEA] dark:border-[#353535]">
            {mapMode === '2d' ? (
              <DeliveryMap
                zoom={13}
                restaurants={restaurants.map((r) => ({
                  id: r.id,
                  name: r.name,
                  location: r.location,
                  highlighted: selectedOrder?.restaurantId === r.id,
                }))}
                riders={riders}
                selectedRiderId={selectedOrder?.riderId ?? selectedRiderId}
                routes={routes}
                surgeZones={surgeZones}
                onSelectRider={(rid) => {
                  setSelectedRiderId(rid);
                  setSelectedOrderId(null);
                  setDrawerOpen(true);
                }}
                fitKey="admin-fleet"
                showApproximateNote={routes.length > 0}
                showRestaurantLabels={false}
              />
            ) : (
              <DeliveryScene3D
                orderLabel={selectedOrder?.shortCode ?? 'Fleet'}
                restaurantLabel={selectedOrder?.restaurantName ?? 'Bengaluru Hub'}
                destinationLabel={selectedOrder?.customerArea ?? 'Indiranagar'}
              />
            )}
          </div>

          {/* Live orders side list */}
          <aside className="xl:col-span-4 xl:h-[calc(100vh-180px)] xl:min-h-[540px] flex flex-col rounded-[16px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#EAEAEA] dark:border-[#353535] flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold">
                Live orders ({activeOrders.length})
              </h2>
              {selectedOrderId && (
                <button
                  type="button"
                  onClick={() => setSelectedOrderId(null)}
                  className="text-xs text-[#E53935] dark:text-[#FF6259] hover:underline cursor-pointer"
                >
                  Clear focus
                </button>
              )}
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-[#EAEAEA] dark:divide-[#353535]">
              {activeOrders.map((o) => {
                const selected = o.id === selectedOrderId;
                return (
                  <button
                    key={o.id}
                    type="button"
                    onClick={() => {
                      setSelectedOrderId(o.id);
                      setSelectedRiderId(null);
                      setDrawerOpen(true);
                    }}
                    className={`w-full text-left p-4 transition-colors cursor-pointer ${
                      selected
                        ? 'bg-[#E53935]/6 dark:bg-[#FF6259]/12'
                        : 'hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-display text-sm font-semibold">#{o.shortCode}</span>
                      <OrderStatusText status={o.status} />
                    </div>
                    <p className="text-xs text-[#525252] dark:text-[#A3A3A3] mt-0.5 truncate">
                      {o.restaurantName} → {o.customerArea}
                    </p>
                    <div className="mt-1.5 flex items-center justify-between text-[11px] text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                      <span>{o.riderName ?? getAssignmentLabel(o)}</span>
                      <span>{o.etaMinutes != null ? `${o.etaMinutes} min ETA` : '—'}</span>
                    </div>
                    {o.delayEvidence && (
                      <p className="mt-1 text-[11px] font-medium text-[#B7791F] dark:text-[#E0A63E]">
                        Delay flagged · {o.delayEvidence.elapsedMinutes} min
                      </p>
                    )}
                  </button>
                );
              })}
            </div>
          </aside>
        </div>
      </div>

      {/* Dispatch Inspector & Rider Inspector Drawer */}
      <Drawer
        open={drawerOpen && (Boolean(selectedOrder) || Boolean(selectedRider))}
        onClose={() => setDrawerOpen(false)}
        title={
          selectedOrder
            ? `Dispatch Inspector · #${selectedOrder.shortCode}`
            : selectedRider
              ? `Rider · ${selectedRider.name}`
              : 'Inspector'
        }
        subtitle={
          selectedOrder
            ? `${selectedOrder.restaurantName} → ${selectedOrder.customerArea}`
            : selectedRider?.vehicle
        }
      >
        {selectedOrder && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535]">
                <p className="text-[#737373] dark:text-[#A3A3A3]">Status</p>
                <div className="mt-1">
                  <OrderStatusText status={selectedOrder.status} />
                </div>
              </div>
              <div className="p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535]">
                <p className="text-[#737373] dark:text-[#A3A3A3]">Payment</p>
                <div className="mt-1">
                  <PaymentStatusText status={selectedOrder.paymentStatus} />
                </div>
              </div>
            </div>

            {selectedOrder.delayEvidence && (
              <div className="p-3.5 rounded-[12px] border border-[#B7791F]/40 bg-[#B7791F]/8 text-xs space-y-1">
                <p className="font-semibold text-[#B7791F] dark:text-[#E0A63E]">
                  {selectedOrder.delayEvidence.category.replace(/_/g, ' ')}
                </p>
                <p className="text-[#171717] dark:text-[#F5F5F5]">
                  {selectedOrder.delayEvidence.summary}
                </p>
              </div>
            )}

            <div className="space-y-2">
              <h3 className="font-display text-sm font-semibold">Dispatch decision timeline</h3>
              <DispatchInspectorTimeline order={selectedOrder} />
            </div>
          </div>
        )}

        {!selectedOrder && selectedRider && (
          <div className="space-y-4 text-sm">
            <div className="grid grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535]">
                <p className="text-[#737373] dark:text-[#A3A3A3]">Availability</p>
                <p className="mt-1 font-semibold">{selectedRider.status}</p>
              </div>
              <div className="p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535]">
                <p className="text-[#737373] dark:text-[#A3A3A3]">Capacity</p>
                <p className="mt-1 font-semibold tabular-nums">
                  {selectedRider.assignedOrderIds.length} of {selectedRider.maxCapacity} orders
                </p>
              </div>
            </div>
            <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
              Last location update: {formatElapsedSince(selectedRider.lastLocationUpdate)} ·
              Completed today: {selectedRider.completedToday}
            </p>
          </div>
        )}
      </Drawer>
    </AdminShell>
  );
}

export function AdminOrdersPage() {
  const orders = useAppStore((s) => s.orders);
  const transitionOrderStatus = useAppStore((s) => s.transitionOrderStatus);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [inspectOrder, setInspectOrder] = useState<Order | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (statusFilter !== 'ALL' && o.status !== statusFilter) return false;
      if (
        q &&
        !o.shortCode.toLowerCase().includes(q) &&
        !o.restaurantName.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [orders, search, statusFilter]);

  return (
    <AdminShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px] max-w-xs">
            <Search className="w-4 h-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search orders"
              aria-label="Search orders"
              className="w-full h-9 pl-9 pr-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-sm"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by status"
            className="h-9 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-sm"
          >
            <option value="ALL">All statuses</option>
            <option value="PLACED">Placed</option>
            <option value="ACCEPTED">Preparing</option>
            <option value="READY">Ready</option>
            <option value="PICKED_UP">On the way</option>
            <option value="DELIVERED">Delivered</option>
            <option value="CANCELLED">Cancelled</option>
          </select>
        </div>

        <div className="overflow-x-auto border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="border-b border-[#EAEAEA] dark:border-[#353535] text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">
                <th className="py-3 px-4">Order ID</th>
                <th className="py-3 px-4">Restaurant</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Payment</th>
                <th className="py-3 px-4">Rider</th>
                <th className="py-3 px-4 text-right">Total</th>
                <th className="py-3 px-4">ETA</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EAEAEA] dark:divide-[#353535]">
              {filtered.map((o) => (
                <tr key={o.id} className="hover:bg-[#FAFAFA] dark:hover:bg-[#262626]">
                  <td className="py-3 px-4 font-semibold font-mono text-xs">#{o.shortCode}</td>
                  <td className="py-3 px-4 truncate max-w-[180px]">{o.restaurantName}</td>
                  <td className="py-3 px-4">
                    <OrderStatusText status={o.status} />
                  </td>
                  <td className="py-3 px-4">
                    <PaymentStatusText status={o.paymentStatus} />
                  </td>
                  <td className="py-3 px-4 text-xs text-[#525252] dark:text-[#A3A3A3]">
                    {o.riderName ?? '—'}
                  </td>
                  <td className="py-3 px-4 text-right tabular-nums">{formatINR(o.totalPaise)}</td>
                  <td className="py-3 px-4 tabular-nums text-xs">
                    {o.etaMinutes != null ? `${o.etaMinutes}m` : '—'}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                    <button
                      type="button"
                      onClick={() => setInspectOrder(o)}
                      className="text-xs font-medium text-[#E53935] dark:text-[#FF6259] hover:underline cursor-pointer"
                    >
                      Inspect
                    </button>
                    {o.status !== 'DELIVERED' && o.status !== 'CANCELLED' && (
                      <button
                        type="button"
                        onClick={() => transitionOrderStatus(o.id, 'CANCELLED')}
                        className="text-xs font-medium text-[#737373] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer"
                      >
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <Drawer
        open={Boolean(inspectOrder)}
        onClose={() => setInspectOrder(null)}
        title={inspectOrder ? `Dispatch History · #${inspectOrder.shortCode}` : ''}
      >
        {inspectOrder && <DispatchInspectorTimeline order={inspectOrder} />}
      </Drawer>
    </AdminShell>
  );
}

export function AdminRidersPage() {
  const riders = useAppStore((s) => s.riders);
  return (
    <AdminShell>
      <div className="overflow-x-auto border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
        <table className="w-full text-left border-collapse text-sm">
          <thead>
            <tr className="border-b border-[#EAEAEA] dark:border-[#353535] text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">
              <th className="py-3 px-4">Rider</th>
              <th className="py-3 px-4">Status</th>
              <th className="py-3 px-4">Area</th>
              <th className="py-3 px-4">Capacity</th>
              <th className="py-3 px-4">Completed today</th>
              <th className="py-3 px-4">Last update</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EAEAEA] dark:divide-[#353535]">
            {riders.map((r) => (
              <tr key={r.id}>
                <td className="py-3 px-4">
                  <p className="font-semibold">{r.name}</p>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">{r.vehicle}</p>
                </td>
                <td className="py-3 px-4 text-xs font-medium">{r.status}</td>
                <td className="py-3 px-4 text-xs">{r.area}</td>
                <td className="py-3 px-4 tabular-nums text-xs">
                  {r.assignedOrderIds.length} / {r.maxCapacity}
                </td>
                <td className="py-3 px-4 tabular-nums text-xs">{r.completedToday}</td>
                <td className="py-3 px-4 text-xs text-[#737373] dark:text-[#A3A3A3]">
                  {formatElapsedSince(r.lastLocationUpdate)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AdminShell>
  );
}

export function AdminDelaysPage() {
  const orders = useAppStore((s) => s.orders);
  const delayed = orders.filter((o) => Boolean(o.delayEvidence));

  return (
    <AdminShell>
      <div className="max-w-[960px] space-y-4">
        <p className="text-sm text-[#737373] dark:text-[#A3A3A3]">
          Operational delay evidence sourced directly from order transition timestamps and dispatch
          logs.
        </p>
        {delayed.length === 0 ? (
          <EmptyState
            title="No active delays"
            description="Orders exceeding preparation, assignment, or pickup targets appear here with recorded evidence."
          />
        ) : (
          <div className="space-y-3">
            {delayed.map((o) => {
              const ev = o.delayEvidence!;
              return (
                <div
                  key={o.id}
                  className="p-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-[#B7791F] dark:text-[#E0A63E]" />
                      <h2 className="font-display text-sm font-semibold">
                        #{o.shortCode} · {ev.category.replace(/_/g, ' ')}
                      </h2>
                    </div>
                    <span className="text-xs font-mono text-[#B7791F] dark:text-[#E0A63E] tabular-nums">
                      {ev.elapsedMinutes} min elapsed
                    </span>
                  </div>
                  <p className="text-sm text-[#171717] dark:text-[#F5F5F5]">{ev.summary}</p>
                  <ul className="text-xs text-[#737373] dark:text-[#A3A3A3] list-disc pl-5 space-y-0.5">
                    {ev.details.map((d, i) => (
                      <li key={i}>{d}</li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </AdminShell>
  );
}

export function AdminPlaceholderSection({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  return (
    <AdminShell>
      <div className="max-w-xl">
        <EmptyState title={title} description={description} />
      </div>
    </AdminShell>
  );
}

export function AdminSettingsPage() {
  return (
    <AdminShell>
      <div className="max-w-lg rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-4">
        <h2 className="font-display text-base font-semibold">Operations environment</h2>
        <p className="text-sm text-[#737373] dark:text-[#A3A3A3]">
          Admin routes require a valid admin JWT in connected mode. Visual role switching never
          elevates backend permissions.
        </p>
        <RoleSwitcher />
      </div>
    </AdminShell>
  );
}
