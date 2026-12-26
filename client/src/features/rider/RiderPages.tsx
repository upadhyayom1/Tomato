import { kitchenTiming } from '../../utils/orderRules';
import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Bike, Clock, History, MapPin, Navigation, Package, Power, Radar } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { Button, EmptyState, Modal, ThemeToggle, TomatoLogo } from '../../components/ui/Primitives';
import { RoleSwitcher } from '../../components/shared/RoleSwitcher';
import { DeliveryMap } from '../../components/maps/DeliveryMap';
import {
  canRiderAcceptOffer,
  formatDistance,
  formatElapsedSince,
  formatINR,
  getOfferRemainingSeconds,
} from '../../utils/orderRules';
import type { RouteStop } from '../../types/domain';

function RiderShell({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5]">
      <header className="sticky top-0 z-30 h-14 px-4 border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] flex items-center justify-between gap-3">
        <Link to="/rider">
          <TomatoLogo size={26} />
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="text-xs font-medium px-2.5 py-1.5 rounded-lg border border-[#EAEAEA] dark:border-[#353535] cursor-pointer"
          >
            Views
          </button>
          <ThemeToggle />
        </div>
      </header>

      <Modal open={menuOpen} onClose={() => setMenuOpen(false)} title="Switch evaluation view">
        <RoleSwitcher />
      </Modal>

      <main className="flex-1 pb-20">{children}</main>

      <nav
        aria-label="Rider navigation"
        className="fixed bottom-0 inset-x-0 z-30 h-16 border-t border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] grid grid-cols-3"
      >
        {[
          { to: '/rider', label: 'Map', Icon: Navigation },
          { to: '/rider/offers', label: 'Offers', Icon: Package },
          { to: '/rider/history', label: 'History', Icon: History },
        ].map(({ to, label, Icon }) => {
          const active = to === '/rider' ? pathname === '/rider' : pathname.startsWith(to);
          return (
            <Link
              key={to}
              to={to}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium ${
                active ? 'text-[#E53935] dark:text-[#FF6259]' : 'text-[#737373] dark:text-[#A3A3A3]'
              }`}
            >
              <Icon className="w-5 h-5" strokeWidth={1.75} />
              {label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function RiderHomePage() {
  const riders = useAppStore((s) => s.riders);
  const activeRiderId = useAppStore((s) => s.activeRiderId);
  const orders = useAppStore((s) => s.orders);
  const offers = useAppStore((s) => s.offers);
  const toggleRiderOnline = useAppStore((s) => s.toggleRiderOnline);
  const transitionOrderStatus = useAppStore((s) => s.transitionOrderStatus);
  const acceptOffer = useAppStore((s) => s.acceptOffer);
  const dismissOffer = useAppStore((s) => s.dismissOffer);
  const stepActiveDeliveries = useAppStore((s) => s.stepActiveDeliveries);
  const spawnDemoOffer = useAppStore((s) => s.spawnDemoOffer);

  const [simActive, setSimActive] = useState(false);
  const [confirmDeliverId, setConfirmDeliverId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(Date.now());

  const rider = riders.find((r) => r.id === activeRiderId) ?? riders[0];

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (!simActive) return;
    const id = window.setInterval(() => {
      stepActiveDeliveries();
    }, 5000);
    return () => window.clearInterval(id);
  }, [simActive, stepActiveDeliveries]);

  if (!rider) {
    return (
      <RiderShell>
        <div className="p-6 max-w-lg mx-auto">
          <EmptyState
            title="Rider session required"
            description="Sign in with a valid rider JWT in Connected mode, or use Demo mode to preview live dispatch."
          />
        </div>
      </RiderShell>
    );
  }

  const assignedOrders = orders.filter(
    (o) =>
      rider.assignedOrderIds.includes(o.id) && o.status !== 'DELIVERED' && o.status !== 'CANCELLED',
  );
  const primaryOrder = assignedOrders.find(o => o.status === 'PICKED_UP') ?? assignedOrders[0] ?? null;
  const approaching = primaryOrder?.status === 'READY' && primaryOrder.approachStartedAt != null
    && primaryOrder.pickupEtaSeconds !== 0 && rider.online && nowMs - primaryOrder.approachStartedAt < 55000;
  const activeOffer = offers[0] ?? null;
  const offerSeconds = activeOffer ? getOfferRemainingSeconds(activeOffer.expiresAt, nowMs) : 0;

  // Build ordered batched itinerary stops
  const stops: RouteStop[] = [];
  let seq = 1;
  for (const o of assignedOrders) {
    stops.push({
      orderId: o.id,
      sequence: seq++,
      type: 'PICKUP',
      label: o.restaurantName,
      area: o.restaurantArea,
      location: o.restaurantLocation,
      completed: o.status === 'PICKED_UP' || o.status === 'DELIVERED',
    });
  }
  for (const o of assignedOrders) {
    stops.push({
      orderId: o.id,
      sequence: seq++,
      type: 'DELIVER',
      label: o.customerArea,
      area: o.customerArea,
      location: o.customerLocation,
      completed: o.status === 'DELIVERED',
    });
  }

  return (
    <RiderShell>
      <div className="max-w-[1160px] mx-auto lg:p-6">
        {/* Top status bar */}
        <div className="p-4 lg:p-0 lg:mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => toggleRiderOnline(rider.id)}
              className={`inline-flex items-center gap-2 h-11 px-4 rounded-[12px] text-sm font-semibold transition-colors cursor-pointer ${
                rider.online
                  ? 'bg-[#16834B] text-white'
                  : 'bg-[#FFFFFF] dark:bg-[#212121] border border-[#EAEAEA] dark:border-[#353535] text-[#525252] dark:text-[#A3A3A3]'
              }`}
            >
              <Power className="w-4 h-4" />
              {rider.online ? 'Online' : 'Offline'}
            </button>
            <div className="text-xs">
              <p className="font-semibold text-[#171717] dark:text-[#F5F5F5]">{rider.name}</p>
              <p className="text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                Capacity: {assignedOrders.length} of {rider.maxCapacity} orders
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {useAppStore.getState().mode === 'connected' ? (
              <small>Simulated GPS · 5s</small>
            ) : (
              <button
                type="button"
                onClick={() => setSimActive((v) => !v)}
                aria-pressed={simActive}
                className={`inline-flex items-center gap-1.5 h-10 px-3 rounded-[10px] border text-xs font-medium cursor-pointer ${
                  simActive
                    ? 'border-[#E53935] text-[#E53935] dark:border-[#FF6259] dark:text-[#FF6259] bg-[#E53935]/8'
                    : 'border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#525252] dark:text-[#A3A3A3]'
                }`}
              >
                <Radar className="w-3.5 h-3.5" />
                {simActive ? 'Simulated GPS on (5s)' : 'Simulated movement'}
              </button>
            )}
            {!activeOffer && useAppStore.getState().mode === 'demo' && (
              <Button variant="secondary" size="sm" onClick={spawnDemoOffer}>
                Demo offer
              </Button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 lg:gap-5 items-stretch">
          {/* Map */}
          <div className="lg:col-span-7 h-[380px] sm:h-[460px] lg:h-[580px] lg:rounded-[16px] overflow-hidden border-y lg:border border-[#EAEAEA] dark:border-[#353535]">
            <DeliveryMap
              center={rider.location}
              zoom={14}
              riders={[rider]}
              selectedRiderId={rider.id}
              stops={primaryOrder?.status === 'READY' && primaryOrder.isRoadGeometry
                ? stops.filter(stop => stop.type === 'PICKUP' && stop.orderId === primaryOrder.id)
                : stops}
              routes={
                primaryOrder && primaryOrder.routePoints.length >= 2
                  ? [
                      {
                        id: primaryOrder.id,
                        points: primaryOrder.routePoints,
                        isRoadGeometry: primaryOrder.isRoadGeometry,
                        highlighted: true,
                      },
                    ]
                  : []
              }
              fitKey={`rider-${rider.id}-${assignedOrders.length}-${primaryOrder?.status}`}
              showApproximateNote={Boolean(primaryOrder && !primaryOrder.isRoadGeometry)}
            />
          </div>

          {/* Active delivery itinerary + offer */}
          <div className="lg:col-span-5 p-4 lg:p-5 lg:rounded-[16px] lg:border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] space-y-5">
            {activeOffer && (
              <div className="p-4 rounded-[14px] border border-[#E53935]/40 dark:border-[#FF6259]/45 bg-[#FAFAFA] dark:bg-[#2A2221] space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium text-[#E53935] dark:text-[#FF6259]">
                      Incoming delivery offer · #{activeOffer.orderShortCode}
                    </p>
                    <h2 className="font-display text-base font-semibold mt-0.5">
                      {activeOffer.restaurantName}
                    </h2>
                  </div>
                  <span className="text-xs font-mono font-semibold tabular-nums px-2 py-1 rounded-md bg-[#FFFFFF] dark:bg-[#171717] border border-[#EAEAEA] dark:border-[#353535]">
                    {offerSeconds}s
                  </span>
                </div>

                {/* Countdown progress bar */}
                <div className="h-1.5 w-full rounded-full bg-[#EAEAEA] dark:bg-[#353535] overflow-hidden">
                  <div
                    className="h-full bg-[#E53935] dark:bg-[#FF6259] transition-all duration-500"
                    style={{ width: `${Math.min(100, (offerSeconds / 30) * 100)}%` }}
                  />
                </div>

                <div className="text-xs text-[#525252] dark:text-[#A3A3A3] space-y-1 tabular-nums">
                  <p>
                    Pickup: {activeOffer.pickupArea} (
                    {formatDistance(activeOffer.pickupDistanceMeters)} away)
                  </p>
                  <p>Drop-off: {activeOffer.deliveryArea}</p>
                  {activeOffer.payoutPaise != null && (
                    <p className="font-medium text-[#171717] dark:text-[#F5F5F5]">
                      Est. payout: {formatINR(activeOffer.payoutPaise)}
                    </p>
                  )}
                </div>

                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    size="md"
                    className="flex-1"
                    disabled={
                      !canRiderAcceptOffer(
                        activeOffer,
                        assignedOrders.length,
                        rider.maxCapacity,
                        nowMs,
                      ).allowed
                    }
                    onClick={() => acceptOffer(rider.id, activeOffer.id)}
                  >
                    {offerSeconds <= 0
                      ? 'Offer expired'
                      : assignedOrders.length >= rider.maxCapacity
                        ? 'Capacity full (2/2)'
                        : 'Accept Delivery'}
                  </Button>
                  {useAppStore.getState().mode === 'demo' && (
                    <Button
                      variant="secondary"
                      size="md"
                      onClick={() => dismissOffer(activeOffer.id)}
                    >
                      Dismiss
                    </Button>
                  )}
                </div>
              </div>
            )}

            <div className="flex items-center justify-between text-xs text-[#737373] dark:text-[#A3A3A3]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5" />
                {rider.lastLocationUpdate
                  ? 'GPS updated ' + formatElapsedSince(rider.lastLocationUpdate)
                  : 'Awaiting GPS'}
              </span>
              <span className="tabular-nums font-medium">
                {assignedOrders.length}/{rider.maxCapacity} slots
              </span>
            </div>

            {stops.length === 0 ? (
              <EmptyState
                title="No active delivery"
                description="Stay online to receive nearby delivery offers."
                action={
                  useAppStore.getState().mode === 'demo' && (
                    <Button variant="secondary" size="sm" onClick={spawnDemoOffer}>
                      Simulate incoming offer
                    </Button>
                  )
                }
              />
            ) : (
              <div className="space-y-4">
                <h2 className="font-display text-base font-semibold">Route itinerary</h2>
                <ol className="space-y-2.5">
                  {stops.map((stop) => (
                    <li
                      key={`${stop.orderId}-${stop.type}`}
                      className="flex items-center gap-3 p-3 rounded-[12px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#262626]"
                    >
                      <span
                        className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold shrink-0 text-white ${
                          stop.type === 'PICKUP'
                            ? 'bg-[#E53935] dark:bg-[#FF6259]'
                            : 'bg-[#171717] dark:bg-[#525252]'
                        }`}
                      >
                        {stop.sequence}
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-semibold truncate">
                          {stop.type === 'PICKUP' ? 'Pickup' : 'Deliver'} — {stop.label}
                        </p>
                        <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                          {stop.area}
                        </p>
                      </div>
                      {stop.completed && (
                        <span className="text-xs font-medium text-[#16834B] dark:text-[#34B774]">
                          Done
                        </span>
                      )}
                    </li>
                  ))}
                </ol>

                {primaryOrder && (
                  <div className="pt-2 space-y-2">
                    {primaryOrder.status === 'READY' && (
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        disabled={approaching || primaryOrder.loadingPickup}
                        onClick={() => transitionOrderStatus(primaryOrder.id, 'PICKED_UP')}
                      >
                        {primaryOrder.loadingPickup ? 'Loading pickup route…' : approaching ? kitchenTiming(primaryOrder) : 'Confirm Pickup · #' + primaryOrder.shortCode}
                      </Button>
                    )}
                    {primaryOrder.status === 'PICKED_UP' && (
                      <Button
                        variant="primary"
                        size="lg"
                        className="w-full"
                        onClick={() => setConfirmDeliverId(primaryOrder.id)}
                      >
                        Mark as Delivered · #{primaryOrder.shortCode}
                      </Button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      <Modal
        open={Boolean(confirmDeliverId)}
        onClose={() => setConfirmDeliverId(null)}
        title="Confirm delivery completion"
      >
        <div className="space-y-4">
          <p className="text-sm text-[#525252] dark:text-[#A3A3A3]">
            Confirm you have handed the order to the customer. This marks the delivery complete.
          </p>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirmDeliverId(null)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (confirmDeliverId) transitionOrderStatus(confirmDeliverId, 'DELIVERED');
                setConfirmDeliverId(null);
              }}
            >
              Confirm delivered
            </Button>
          </div>
        </div>
      </Modal>
    </RiderShell>
  );
}

export function RiderOffersPage() {
  const offers = useAppStore((s) => s.offers);
  const riders = useAppStore((s) => s.riders);
  const activeRiderId = useAppStore((s) => s.activeRiderId);
  const acceptOffer = useAppStore((s) => s.acceptOffer);
  const dismissOffer = useAppStore((s) => s.dismissOffer);
  const spawnDemoOffer = useAppStore((s) => s.spawnDemoOffer);
  const [nowMs, setNowMs] = useState(Date.now());

  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const rider = riders.find((r) => r.id === activeRiderId) ?? riders[0];

  return (
    <RiderShell>
      <div className="max-w-xl mx-auto p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-xl font-semibold">Incoming offers</h1>
          {useAppStore.getState().mode === 'demo' && (
            <Button variant="secondary" size="sm" onClick={spawnDemoOffer}>
              Spawn offer
            </Button>
          )}
        </div>

        {offers.length === 0 ? (
          <EmptyState
            title="No pending offers"
            description="Delivery offers expire after 30 seconds if not accepted."
          />
        ) : (
          offers.map((offer) => {
            const left = getOfferRemainingSeconds(offer.expiresAt, nowMs);
            const check = rider
              ? canRiderAcceptOffer(offer, rider.assignedOrderIds.length, rider.maxCapacity, nowMs)
              : { allowed: false, reason: 'No active rider' };
            return (
              <div
                key={offer.id}
                className="p-4 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] space-y-3"
              >
                <div className="flex justify-between items-start">
                  <div>
                    <p className="font-display font-semibold">{offer.restaurantName}</p>
                    <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
                      {offer.pickupArea} → {offer.deliveryArea}
                    </p>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-mono font-semibold tabular-nums">
                    <Clock className="w-3.5 h-3.5" />
                    {left}s
                  </span>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    className="flex-1"
                    disabled={!check.allowed}
                    onClick={() => rider && acceptOffer(rider.id, offer.id)}
                  >
                    {left <= 0 ? 'Expired' : 'Accept Delivery'}
                  </Button>
                  {useAppStore.getState().mode === 'demo' && (
                    <Button variant="secondary" size="sm" onClick={() => dismissOffer(offer.id)}>
                      Skip
                    </Button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </RiderShell>
  );
}

export function RiderHistoryPage() {
  const orders = useAppStore((s) => s.orders);
  const delivered = orders.filter((o) => o.status === 'DELIVERED');

  return (
    <RiderShell>
      <div className="max-w-xl mx-auto p-4 space-y-4">
        <h1 className="font-display text-xl font-semibold">Completed deliveries</h1>
        {delivered.length === 0 ? (
          <EmptyState
            title="No completed trips yet"
            description="Completed deliveries appear here with timestamps and areas."
          />
        ) : (
          <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535] border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
            {delivered.map((o) => (
              <div key={o.id} className="p-4 flex items-center justify-between text-sm">
                <div className="flex items-center gap-3">
                  <Bike className="w-4 h-4 text-[#16834B] dark:text-[#34B774]" />
                  <div>
                    <p className="font-semibold">
                      #{o.shortCode} · {o.restaurantName}
                    </p>
                    <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
                      {o.restaurantArea} → {o.customerArea}
                    </p>
                  </div>
                </div>
                <span className="text-xs text-[#737373] dark:text-[#A3A3A3]">
                  {formatElapsedSince(o.deliveredAt ?? o.updatedAt)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </RiderShell>
  );
}
