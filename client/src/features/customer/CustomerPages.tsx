import { checkout } from '../../services/live';
import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  Box,
  ChevronDown,
  ChevronUp,
  Clock,
  HelpCircle,
  Home,
  Map as MapIcon,
  MapPin,
  Minus,
  Phone,
  Plus,
  Receipt,
  Search,
  ShoppingBag,
  Star,
  User,
} from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import { BENGALURU_AREAS, FOOD_CATEGORIES, HERO_BANNER_IMAGE } from '../../mocks/demoData';
import {
  Button,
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
const DeliveryScene3D = React.lazy(() =>
  import('../../components/maps/DeliveryScene3D').then((m) => ({ default: m.DeliveryScene3D })),
);
import { OrderTimeline } from '../../components/orders/OrderTimeline';
import { OrderSupportDrawer } from '../../components/support/OrderSupportDrawer';
import {
  formatElapsedSince,
  formatINR,
  getAssignmentLabel,
  deliveryTiming,
  getStatusLabel,
} from '../../utils/orderRules';
import type { LatLng, MenuItem } from '../../types/domain';

export function CustomerShell({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  const deliveryLocationName = useAppStore((s) => s.deliveryLocationName);
  const deliveryAddress = useAppStore((s) => s.deliveryAddress);
  const setDeliveryLocation = useAppStore((s) => s.setDeliveryLocation);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const cart = useAppStore((s) => s.cart);
  const mode = useAppStore((s) => s.mode);
  const [locOpen, setLocOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);

  const cartCount = cart.reduce((s, i) => s + i.quantity, 0);

  return (
    <div className="min-h-screen flex flex-col bg-[#FAFAFA] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5]">
      <header className="sticky top-0 z-30 h-16 border-b border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212]">
        <div className="max-w-[1280px] mx-auto h-full px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-4 min-w-0">
            <Link to="/customer" className="shrink-0">
              <TomatoLogo />
            </Link>
            <button
              type="button"
              onClick={() => setLocOpen(true)}
              className="hidden sm:inline-flex items-center gap-1.5 text-sm text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer max-w-[190px] truncate"
            >
              <MapPin className="w-4 h-4 text-[#E53935] dark:text-[#FF6259] shrink-0" />
              <span className="font-medium text-[#171717] dark:text-[#F5F5F5] truncate">
                {deliveryLocationName}
              </span>
              <ChevronDown className="w-3.5 h-3.5 shrink-0" />
            </button>
          </div>

          <div className="hidden md:flex flex-1 max-w-md relative">
            <Search className="w-4 h-4 text-[#737373] dark:text-[#A3A3A3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                if (window.location.pathname !== '/customer') {
                  navigate('/customer');
                }
              }}
              placeholder="Search for restaurants, dishes or cuisines"
              aria-label="Search for restaurants, dishes or cuisines"
              className="w-full h-10 pl-9 pr-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#212121] text-sm text-[#171717] dark:text-[#F5F5F5] placeholder:text-[#737373] dark:placeholder:text-[#A3A3A3] focus:outline-none focus:ring-2 focus:ring-[#E53935] dark:focus:ring-[#FF6259]"
            />
          </div>

          <nav className="flex items-center gap-2 shrink-0" aria-label="Customer navigation">
            <Link
              to="/customer/orders"
              className="hidden sm:inline-flex items-center px-3 h-9 text-sm font-medium text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] rounded-[10px] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] whitespace-nowrap"
            >
              Orders
            </Link>

            <Link
              to="/customer/cart"
              className="inline-flex items-center gap-2 px-3 h-9 text-sm font-medium rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] whitespace-nowrap tabular-nums"
              aria-label={`Cart with ${cartCount} items`}
            >
              <ShoppingBag className="w-4 h-4" strokeWidth={1.75} />
              <span className="hidden sm:inline">Cart</span>
              {cartCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-md bg-[#E53935] dark:bg-[#FF6259] text-white text-[11px] font-semibold">
                  {cartCount}
                </span>
              )}
            </Link>

            <ThemeToggle />

            <div className="relative">
              <button
                type="button"
                onClick={() => setProfileOpen((v) => !v)}
                aria-label="Account and view switcher"
                className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer"
              >
                <User className="w-4 h-4" strokeWidth={1.75} />
              </button>
              {profileOpen && (
                <div
                  className="absolute right-0 mt-2 w-64 p-4 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] shadow-lg z-40"
                  onMouseLeave={() => setProfileOpen(false)}
                >
                  <div className="pb-3 mb-3 border-b border-[#EAEAEA] dark:border-[#353535]">
                    <p className="text-sm font-semibold text-[#171717] dark:text-[#F5F5F5]">
                      {mode === 'demo' ? 'Ananya Sharma' : 'Evaluation customer'}
                    </p>
                    <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                      {mode === 'demo' ? 'Demo customer · Bengaluru' : 'Connected JWT session'}
                    </p>
                  </div>
                  <RoleSwitcher />
                </div>
              )}
            </div>
          </nav>
        </div>
      </header>

      <main className="flex-1 pb-20 md:pb-10">{children}</main>

      {/* Mobile Bottom Navigation */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-16 border-t border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#121212] grid grid-cols-5"
      >
        <Link
          to="/customer"
          className="flex flex-col items-center justify-center gap-0.5 text-[11px] text-[#525252] dark:text-[#A3A3A3]"
        >
          <Home className="w-5 h-5" strokeWidth={1.75} />
          Home
        </Link>
        <button
          type="button"
          onClick={() => {
            navigate('/customer');
            window.setTimeout(() => document.getElementById('mobile-search-input')?.focus(), 80);
          }}
          className="flex flex-col items-center justify-center gap-0.5 text-[11px] text-[#525252] dark:text-[#A3A3A3] cursor-pointer"
        >
          <Search className="w-5 h-5" strokeWidth={1.75} />
          Search
        </button>
        <Link
          to="/customer/orders"
          className="flex flex-col items-center justify-center gap-0.5 text-[11px] text-[#525252] dark:text-[#A3A3A3]"
        >
          <Receipt className="w-5 h-5" strokeWidth={1.75} />
          Orders
        </Link>
        <Link
          to="/customer/cart"
          className="relative flex flex-col items-center justify-center gap-0.5 text-[11px] text-[#525252] dark:text-[#A3A3A3]"
        >
          <ShoppingBag className="w-5 h-5" strokeWidth={1.75} />
          Cart{cartCount > 0 ? ` (${cartCount})` : ''}
        </Link>
        <button
          type="button"
          onClick={() => setProfileOpen(true)}
          className="flex flex-col items-center justify-center gap-0.5 text-[11px] text-[#525252] dark:text-[#A3A3A3] cursor-pointer"
        >
          <User className="w-5 h-5" strokeWidth={1.75} />
          Profile
        </button>
      </nav>

      {/* Delivery Address Selector Modal */}
      <Modal open={locOpen} onClose={() => setLocOpen(false)} title="Choose delivery location">
        <div className="space-y-2">
          <p className="text-xs text-[#737373] dark:text-[#A3A3A3] mb-3">
            Current: {deliveryAddress}
          </p>
          {BENGALURU_AREAS.map((area) => (
            <button
              key={area.name}
              type="button"
              onClick={() => {
                setDeliveryLocation(area.name, area.address, { lat: area.lat, lng: area.lng });
                setLocOpen(false);
              }}
              className={`w-full text-left px-3.5 py-2.5 rounded-[10px] border transition-colors cursor-pointer ${
                deliveryLocationName === area.name
                  ? 'border-[#E53935] dark:border-[#FF6259] bg-[#E53935]/6 dark:bg-[#FF6259]/12'
                  : 'border-[#EAEAEA] dark:border-[#353535] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]'
              }`}
            >
              <p className="text-sm font-medium text-[#171717] dark:text-[#F5F5F5]">{area.name}</p>
              <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">{area.address}</p>
            </button>
          ))}
        </div>
      </Modal>
    </div>
  );
}

function DishQtyButton({ item }: { item: MenuItem }) {
  const cart = useAppStore((s) => s.cart);
  const addToCart = useAppStore((s) => s.addToCart);
  const updateCartQty = useAppStore((s) => s.updateCartQty);

  const entry = cart.find((c) => c.menuItem.id === item.id);
  const qty = entry?.quantity ?? 0;

  if (qty === 0) {
    return (
      <Button
        size="sm"
        variant="secondary"
        onClick={() => addToCart(item)}
        aria-label={`Add ${item.name} to cart`}
        className="border-[#E53935]/35 dark:border-[#FF6259]/45 text-[#E53935] dark:text-[#FF6259] hover:bg-[#E53935]/8"
      >
        <Plus className="w-3.5 h-3.5" />
        Add
      </Button>
    );
  }

  return (
    <div className="inline-flex items-center rounded-[10px] bg-[#E53935] dark:bg-[#FF6259] text-white h-8 overflow-hidden">
      <button
        type="button"
        onClick={() => updateCartQty(item.id, -1)}
        aria-label={`Remove one ${item.name}`}
        className="px-2 h-full hover:bg-black/10 cursor-pointer"
      >
        <Minus className="w-3.5 h-3.5" />
      </button>
      <span className="px-2 text-xs font-semibold tabular-nums">{qty}</span>
      <button
        type="button"
        onClick={() => updateCartQty(item.id, 1)}
        aria-label={`Add another ${item.name}`}
        className="px-2 h-full hover:bg-black/10 cursor-pointer"
      >
        <Plus className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export function CustomerHomePage() {
  const restaurants = useAppStore((s) => s.restaurants);
  const orders = useAppStore((s) => s.orders);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const searchQuery = useAppStore((s) => s.searchQuery);
  const setSearchQuery = useAppStore((s) => s.setSearchQuery);
  const selectedCategory = useAppStore((s) => s.selectedCategory);
  const setSelectedCategory = useAppStore((s) => s.setSelectedCategory);
  const deliveryLocationName = useAppStore((s) => s.deliveryLocationName);
  const navigate = useNavigate();

  const activeOrder = orders.find((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');

  const filteredRestaurants = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return restaurants.filter((r) => {
      const matchesCat =
        !selectedCategory ||
        r.cuisine.toLowerCase().includes(selectedCategory.toLowerCase()) ||
        r.menu.some((m) => m.category.toLowerCase() === selectedCategory.toLowerCase());
      const matchesQ =
        !q ||
        r.name.toLowerCase().includes(q) ||
        r.cuisine.toLowerCase().includes(q) ||
        r.area.toLowerCase().includes(q) ||
        r.menu.some((m) => m.name.toLowerCase().includes(q));
      return matchesCat && matchesQ;
    });
  }, [restaurants, searchQuery, selectedCategory]);

  const popularDishes = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const all = restaurants.flatMap((r) =>
      r.menu.map((m) => ({ dish: m, restaurantName: r.name, area: r.area })),
    );
    return all
      .filter(({ dish, restaurantName }) => {
        const matchesCat = !selectedCategory || dish.category === selectedCategory;
        const matchesQ =
          !q ||
          dish.name.toLowerCase().includes(q) ||
          restaurantName.toLowerCase().includes(q) ||
          dish.category.toLowerCase().includes(q);
        return matchesCat && matchesQ;
      })
      .filter((entry) => (q || selectedCategory ? true : entry.dish.isPopular))
      .slice(0, 8);
  }, [restaurants, searchQuery, selectedCategory]);

  if (mode === 'connected' && restaurants.length === 0) {
    return (
      <CustomerShell>
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-10">
          <EmptyState
            title="Connected mode active"
            description="The restaurant discovery list endpoint (GET /api/restaurants) is not configured yet in the backend contract. Switch to Demo mode to browse the Bengaluru catalog, or open a known restaurant ID directly."
            action={
              <Button variant="primary" onClick={() => setMode('demo')}>
                Preview in Demo mode
              </Button>
            }
          />
        </div>
      </CustomerShell>
    );
  }

  return (
    <CustomerShell>
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 py-6 space-y-8">
        {/* Mobile search input */}
        <div className="md:hidden relative">
          <Search className="w-4 h-4 text-[#737373] dark:text-[#A3A3A3] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            id="mobile-search-input"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search for restaurants, dishes or cuisines"
            className="w-full h-11 pl-9 pr-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-sm"
          />
        </div>

        {/* Active order tracking bar */}
        {activeOrder && (
          <div className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121]">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-2.5 h-2.5 rounded-full bg-[#E53935] dark:bg-[#FF6259] shrink-0" />
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[#171717] dark:text-[#F5F5F5] truncate">
                  Order #{activeOrder.shortCode} · {getStatusLabel(activeOrder.status)}
                </p>
                <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                  {activeOrder.restaurantName}
                  {" · " + deliveryTiming(activeOrder)}
                </p>
              </div>
            </div>
            <Button
              variant="primary"
              size="sm"
              onClick={() => navigate(`/customer/orders/${activeOrder.id}/track`)}
            >
              Track Order
              <ArrowRight className="w-3.5 h-3.5" />
            </Button>
          </div>
        )}

        {/* Compact editorial featured banner inspired by Reference Image 1 */}
        <section className="relative overflow-hidden rounded-[16px] border border-[#EAEAEA] dark:border-[#353535] bg-[#F5F2EC] dark:bg-[#212121]">
          <div className="grid grid-cols-1 md:grid-cols-12 items-stretch min-h-[210px] sm:min-h-[240px]">
            <div className="md:col-span-6 p-6 sm:p-8 flex flex-col justify-center">
              <p className="text-xs font-medium text-[#E53935] dark:text-[#FF6259] mb-2">
                Delivering to {deliveryLocationName}
              </p>
              <h1 className="font-display text-[26px] sm:text-[32px] font-semibold leading-tight tracking-tight text-[#171717] dark:text-[#F5F5F5] text-balance">
                Fresh food, tracked live to your door
              </h1>
              <p className="mt-2 text-sm text-[#525252] dark:text-[#A3A3A3] max-w-md">
                Choose a dish from Tomato Kitchen and follow your delivery across Bengaluru.
              </p>
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <Button
                  variant="primary"
                  onClick={() => {
                    if (restaurants[0]) navigate(`/customer/restaurant/${restaurants[0].id}`);
                  }}
                >
                  Browse menus
                </Button>
                {activeOrder && (
                  <Button
                    variant="secondary"
                    onClick={() => navigate(`/customer/orders/${activeOrder.id}/track`)}
                  >
                    Live tracking
                  </Button>
                )}
              </div>
            </div>
            <div className="md:col-span-6 relative min-h-[180px] md:min-h-0 overflow-hidden">
              <FoodMedia
                src={HERO_BANNER_IMAGE}
                alt="Freshly prepared biryani, Margherita pizza, and butter paneer with garlic naan"
                className="absolute inset-0 w-full h-full object-cover object-right"
              />
              <div
                aria-hidden="true"
                className="hidden md:block pointer-events-none absolute inset-y-0 left-0 w-28 bg-gradient-to-r from-[#F5F2EC] via-[#F5F2EC]/65 to-transparent dark:from-[#212121] dark:via-[#212121]/65"
              />
            </div>
          </div>
        </section>

        {/* Food Categories */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-[19px] font-semibold text-[#171717] dark:text-[#F5F5F5]">
              Categories
            </h2>
            {selectedCategory && (
              <button
                type="button"
                onClick={() => setSelectedCategory(null)}
                className="text-xs font-medium text-[#E53935] dark:text-[#FF6259] hover:underline cursor-pointer"
              >
                Show all
              </button>
            )}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-3">
            {FOOD_CATEGORIES.filter(
              (cat) =>
                mode === 'demo' ||
                restaurants.some((r) => r.menu.some((d) => d.category === cat.label)),
            ).map((cat) => {
              const active = selectedCategory === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => setSelectedCategory(active ? null : cat.id)}
                  className={`flex flex-col items-center p-2.5 rounded-[12px] border text-center transition-colors cursor-pointer ${
                    active
                      ? 'border-[#E53935] dark:border-[#FF6259] bg-[#E53935]/6 dark:bg-[#FF6259]/12'
                      : 'border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]'
                  }`}
                >
                  <FoodMedia
                    src={cat.imageUrl}
                    alt={cat.label}
                    tone={cat.tone}
                    className="w-full aspect-[4/3] rounded-[8px]"
                  />
                  <span className="mt-2 text-xs font-medium text-[#171717] dark:text-[#F5F5F5] truncate max-w-full">
                    {cat.label}
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Restaurants near you */}
        <section hidden={mode === 'connected'}>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-[19px] font-semibold text-[#171717] dark:text-[#F5F5F5]">
              Restaurants near you
            </h2>
            <span className="text-xs text-[#737373] dark:text-[#A3A3A3] tabular-nums">
              {filteredRestaurants.length} {filteredRestaurants.length === 1 ? 'place' : 'places'}
            </span>
          </div>
          {filteredRestaurants.length === 0 ? (
            <EmptyState
              title="No matching restaurants"
              description="Try clearing your search or choosing another category."
              action={
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategory(null);
                  }}
                >
                  Reset filters
                </Button>
              }
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredRestaurants.map((rest) => (
                <Link
                  key={rest.id}
                  to={`/customer/restaurant/${rest.id}`}
                  className="group rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] overflow-hidden hover:border-[#D4D4D4] dark:hover:border-[#4A4A4A] transition-colors flex flex-col"
                >
                  <div className="overflow-hidden aspect-[4/3] bg-[#F4F4F5] dark:bg-[#2A2A2A]">
                    <FoodMedia
                      src={rest.imageUrl}
                      alt={rest.name}
                      tone={rest.imageFallbackTone}
                      label={rest.name}
                      className="w-full h-full group-hover:scale-[1.02] transition-transform duration-200"
                    />
                  </div>
                  <div className="p-4 flex flex-col gap-1 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-display text-[16px] font-semibold text-[#171717] dark:text-[#F5F5F5] truncate">
                        {rest.name}
                      </h3>
                      {rest.rating != null && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#16834B] dark:text-[#34B774] tabular-nums shrink-0">
                          <Star className="w-3.5 h-3.5 fill-current" />
                          {rest.rating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                      {rest.cuisine}
                    </p>
                    <p className="mt-1.5 text-xs text-[#525252] dark:text-[#A3A3A3] tabular-nums">
                      {mode === 'demo' && (
                        <>
                          {rest.etaMinutes} min · {rest.distanceKm.toFixed(1)} km ·{' '}
                        </>
                      )}
                      {rest.area}
                    </p>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </section>

        {/* Popular Dishes */}
        <section>
          <div className="flex items-center justify-between mb-4">
            <h2 className="font-display text-[19px] font-semibold text-[#171717] dark:text-[#F5F5F5]">
              {mode === 'connected' ? 'Tomato Kitchen' : 'Popular dishes'}
            </h2>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">
            {popularDishes.length === 0 && <p>No dishes match your search.</p>}
            {popularDishes.map(({ dish, restaurantName }) => (
              <div
                key={dish.id}
                className="rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] overflow-hidden flex flex-col"
              >
                <div className="aspect-[4/3] bg-[#F4F4F5] dark:bg-[#2A2A2A]">
                  <FoodMedia
                    src={dish.imageUrl}
                    alt={dish.name}
                    tone={dish.imageFallbackTone}
                    label={dish.category}
                    className="w-full h-full"
                  />
                </div>
                <div className="p-4 flex flex-col flex-1">
                  <div className="flex items-start gap-2">
                    <div className="mt-1">
                      <VegIndicator isVeg={dish.isVeg} />
                    </div>
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-[#171717] dark:text-[#F5F5F5] leading-snug line-clamp-2">
                        {dish.name}
                      </h3>
                      <p className="text-xs text-[#737373] dark:text-[#A3A3A3] mt-0.5 truncate">
                        {restaurantName}
                      </p>
                    </div>
                  </div>
                  <div className="mt-auto pt-4 flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold tabular-nums text-[#171717] dark:text-[#F5F5F5]">
                      {formatINR(dish.pricePaise)}
                    </span>
                    <DishQtyButton item={dish} />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      </div>
    </CustomerShell>
  );
}

export function RestaurantMenuPage() {
  const { id } = useParams<{ id: string }>();
  const restaurants = useAppStore((s) => s.restaurants);
  const cart = useAppStore((s) => s.cart);
  const navigate = useNavigate();

  const restaurant = restaurants.find((r) => r.id === id);
  const [menuSearch, setMenuSearch] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [catFilter, setCatFilter] = useState<string>('All');

  if (!restaurant) {
    return (
      <CustomerShell>
        <div className="max-w-[960px] mx-auto px-4 sm:px-6 py-10">
          <EmptyState
            title="Restaurant not found"
            description="Return to the homepage to choose a restaurant."
            action={
              <Button variant="primary" onClick={() => navigate('/customer')}>
                Back to Home
              </Button>
            }
          />
        </div>
      </CustomerShell>
    );
  }

  const categories = ['All', ...Array.from(new Set(restaurant.menu.map((m) => m.category)))];
  const filteredMenu = restaurant.menu.filter((m) => {
    if (vegOnly && !m.isVeg) return false;
    if (catFilter !== 'All' && m.category !== catFilter) return false;
    if (menuSearch.trim() && !m.name.toLowerCase().includes(menuSearch.trim().toLowerCase())) {
      return false;
    }
    return true;
  });

  const cartCount = cart.reduce((s, c) => s + c.quantity, 0);
  const cartSubtotal = cart.reduce((s, c) => s + c.menuItem.pricePaise * c.quantity, 0);

  return (
    <CustomerShell>
      <div className="max-w-[1040px] mx-auto px-4 sm:px-6 py-6 space-y-6">
        <button
          type="button"
          onClick={() => navigate('/customer')}
          className="inline-flex items-center gap-1.5 text-sm text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to restaurants
        </button>

        {/* Restaurant header */}
        <div className="rounded-[16px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 sm:p-6 flex flex-col sm:flex-row gap-5 items-start sm:items-center justify-between">
          <div className="flex items-start gap-4 min-w-0">
            <FoodMedia
              src={restaurant.imageUrl}
              alt={restaurant.name}
              tone={restaurant.imageFallbackTone}
              className="w-20 h-20 rounded-[12px] shrink-0"
            />
            <div className="min-w-0">
              <h1 className="font-display text-2xl font-semibold text-[#171717] dark:text-[#F5F5F5]">
                {restaurant.name}
              </h1>
              <p className="text-sm text-[#737373] dark:text-[#A3A3A3] mt-0.5">
                {restaurant.cuisine}
              </p>
              <p className="text-xs text-[#525252] dark:text-[#A3A3A3] mt-1 tabular-nums">
                {restaurant.address}
                {restaurant.etaMinutes > 0 && (
                  <>
                    {' '}
                    · {restaurant.etaMinutes} min · {restaurant.distanceKm.toFixed(1)} km
                  </>
                )}
              </p>
            </div>
          </div>
          {restaurant.rating != null && (
            <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] text-sm font-semibold text-[#16834B] dark:text-[#34B774] tabular-nums shrink-0">
              <Star className="w-4 h-4 fill-current" />
              {restaurant.rating.toFixed(1)}
            </div>
          )}
        </div>

        {/* Search + filters */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 rounded-[10px] bg-[#F4F4F5] dark:bg-[#2A2A2A] overflow-x-auto max-w-full">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCatFilter(cat)}
                className={`px-3 py-1.5 text-xs font-medium rounded-[7px] whitespace-nowrap cursor-pointer ${
                  catFilter === cat
                    ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                    : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[#737373] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={menuSearch}
                onChange={(e) => setMenuSearch(e.target.value)}
                placeholder="Search menu"
                aria-label="Search within menu"
                className="h-9 pl-8 pr-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => setVegOnly((v) => !v)}
              aria-pressed={vegOnly}
              className={`inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border text-xs font-medium cursor-pointer whitespace-nowrap ${
                vegOnly
                  ? 'border-[#16834B] dark:border-[#34B774] bg-[#16834B]/10 text-[#16834B] dark:text-[#34B774]'
                  : 'border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#525252] dark:text-[#A3A3A3]'
              }`}
            >
              <VegIndicator isVeg />
              Veg only
            </button>
          </div>
        </div>

        {/* Menu list */}
        <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535] border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121] overflow-hidden">
          {filteredMenu.length === 0 ? (
            <div className="p-10 text-center text-sm text-[#737373] dark:text-[#A3A3A3]">
              No dishes match your filter.
            </div>
          ) : (
            filteredMenu.map((item) => (
              <div key={item.id} className="p-4 sm:p-5 flex items-start justify-between gap-4">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <div className="flex items-center gap-2">
                    <VegIndicator isVeg={item.isVeg} />
                    <h3 className="font-display text-[15px] font-semibold text-[#171717] dark:text-[#F5F5F5]">
                      {item.name}
                    </h3>
                  </div>
                  <p className="text-sm font-medium tabular-nums text-[#171717] dark:text-[#F5F5F5]">
                    {formatINR(item.pricePaise)}
                  </p>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3] max-w-xl leading-relaxed">
                    {item.description}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-2 shrink-0">
                  <FoodMedia
                    src={item.imageUrl}
                    alt={item.name}
                    tone={item.imageFallbackTone}
                    className="w-24 h-20 rounded-[10px]"
                  />
                  <DishQtyButton item={item} />
                </div>
              </div>
            ))
          )}
        </div>

        {/* Sticky cart summary */}
        {cartCount > 0 && (
          <div className="sticky bottom-20 md:bottom-5 z-20 flex items-center justify-between gap-4 px-5 py-3.5 rounded-[14px] bg-[#171717] dark:bg-[#F5F5F5] text-[#FFFFFF] dark:text-[#171717] shadow-lg">
            <div className="text-sm tabular-nums">
              <span className="font-semibold">
                {cartCount} {cartCount === 1 ? 'item' : 'items'}
              </span>
              <span className="mx-2 opacity-50">·</span>
              <span>{formatINR(cartSubtotal)}</span>
            </div>
            <Button variant="primary" size="sm" onClick={() => navigate('/customer/cart')}>
              View cart
              <ArrowRight className="w-4 h-4" />
            </Button>
          </div>
        )}
      </div>
    </CustomerShell>
  );
}

export function CartCheckoutPage() {
  const navigate = useNavigate();
  const cart = useAppStore((s) => s.cart);
  const cartRestaurantId = useAppStore((s) => s.cartRestaurantId);
  const restaurants = useAppStore((s) => s.restaurants);
  const deliveryLocationName = useAppStore((s) => s.deliveryLocationName);
  const deliveryAddress = useAppStore((s) => s.deliveryAddress);
  const deliveryCoords = useAppStore((s) => s.deliveryCoords);
  const setDeliveryLocation = useAppStore((s) => s.setDeliveryLocation);
  const updateCartQty = useAppStore((s) => s.updateCartQty);
  const placeDemoOrder = useAppStore((s) => s.placeDemoOrder);
  const idempotencyKey = useAppStore((s) => s.checkoutIdempotencyKey);
  const mode = useAppStore((s) => s.mode);

  const [instructions, setInstructions] = useState('');
  const [paymentChoice, setPaymentChoice] = useState<'test_paid' | 'test_pending'>('test_paid');
  const [mapModalOpen, setMapModalOpen] = useState(false);

  const restaurant = restaurants.find((r) => r.id === cartRestaurantId);
  const subtotalPaise = cart.reduce((s, c) => s + c.menuItem.pricePaise * c.quantity, 0);
  const demoDeliveryFee = mode === 'demo' && cart.length > 0 ? 3500 : null;
  const demoTaxes = mode === 'demo' && cart.length > 0 ? Math.round(subtotalPaise * 0.05) : null;
  const finalTotal =
    demoDeliveryFee != null && demoTaxes != null
      ? subtotalPaise + demoDeliveryFee + demoTaxes
      : subtotalPaise;

  const handlePlaceOrder = async () => {
    if (mode === 'connected') {
      const result = await checkout(paymentChoice === 'test_paid');
      if (result) navigate('/customer/orders/' + result.id + '/track');
      return;
    }
    const order = placeDemoOrder({
      specialInstructions: instructions,
      paymentStatus: paymentChoice === 'test_paid' ? 'PAID' : 'PENDING',
    });
    if (order) {
      navigate(`/customer/orders/${order.id}/track`);
    }
  };

  if (cart.length === 0) {
    return (
      <CustomerShell>
        <div className="max-w-[820px] mx-auto px-4 sm:px-6 py-10">
          <EmptyState
            title="Your cart is empty"
            description="Add dishes from any restaurant menu to review your order and check out."
            action={
              <Button variant="primary" onClick={() => navigate('/customer')}>
                Browse restaurants
              </Button>
            }
          />
        </div>
      </CustomerShell>
    );
  }

  return (
    <CustomerShell>
      <div className="max-w-[1040px] mx-auto px-4 sm:px-6 py-6 space-y-6">
        <div className="flex items-center justify-between">
          <h1 className="font-display text-2xl font-semibold text-[#171717] dark:text-[#F5F5F5]">
            Cart & Checkout
          </h1>
          {idempotencyKey && (
            <span className="hidden sm:inline text-[11px] font-mono text-[#737373] dark:text-[#A3A3A3]">
              Idempotency-Key: {idempotencyKey.slice(0, 18)}…
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Items + delivery details */}
          <div className="lg:col-span-7 space-y-5">
            <section className="rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
                  {restaurant?.name ?? 'Selected items'}
                </h2>
                <span className="text-xs text-[#737373] dark:text-[#A3A3A3]">
                  {restaurant?.area}
                </span>
              </div>
              <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535]">
                {cart.map(({ menuItem, quantity }) => (
                  <div key={menuItem.id} className="py-3 flex items-center justify-between gap-4">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <VegIndicator isVeg={menuItem.isVeg} />
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[#171717] dark:text-[#F5F5F5] truncate">
                          {menuItem.name}
                        </p>
                        <p className="text-xs text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                          {formatINR(menuItem.pricePaise)} each
                        </p>
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="inline-flex items-center rounded-[8px] border border-[#EAEAEA] dark:border-[#353535] h-8">
                        <button
                          type="button"
                          onClick={() => updateCartQty(menuItem.id, -1)}
                          aria-label={`Decrease quantity of ${menuItem.name}`}
                          className="px-2 h-full hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                        <span className="px-2 text-xs font-semibold tabular-nums">{quantity}</span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(menuItem.id, 1)}
                          aria-label={`Increase quantity of ${menuItem.name}`}
                          className="px-2 h-full hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
                        >
                          <Plus className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <span className="text-sm font-semibold tabular-nums w-16 text-right">
                        {formatINR(menuItem.pricePaise * quantity)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              <div hidden={mode === 'connected'}>
                <label
                  htmlFor="order-notes"
                  className="block text-xs font-medium text-[#737373] dark:text-[#A3A3A3] mb-1.5"
                >
                  Delivery or kitchen instructions
                </label>
                <input
                  id="order-notes"
                  type="text"
                  value={instructions}
                  onChange={(e) => setInstructions(e.target.value)}
                  placeholder="E.g., leave at lobby desk, less spicy"
                  className="w-full h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm"
                />
              </div>
            </section>

            <section className="rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
                  Delivery address
                </h2>
                <Button variant="secondary" size="sm" onClick={() => setMapModalOpen(true)}>
                  <MapPin className="w-3.5 h-3.5" />
                  Adjust on map
                </Button>
              </div>
              <p className="text-sm font-medium text-[#171717] dark:text-[#F5F5F5]">
                {deliveryLocationName}
              </p>
              <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">{deliveryAddress}</p>
            </section>
          </div>

          {/* Summary & Test payment */}
          <div className="lg:col-span-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-5 lg:sticky lg:top-24">
            <h2 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
              Order summary
            </h2>

            <div className="space-y-2 text-sm tabular-nums">
              <div className="flex justify-between">
                <span className="text-[#737373] dark:text-[#A3A3A3]">Item subtotal</span>
                <span>{formatINR(subtotalPaise)}</span>
              </div>
              {demoDeliveryFee != null && (
                <div className="flex justify-between">
                  <span className="text-[#737373] dark:text-[#A3A3A3]">Delivery fee (demo)</span>
                  <span>{formatINR(demoDeliveryFee)}</span>
                </div>
              )}
              {demoTaxes != null && (
                <div className="flex justify-between">
                  <span className="text-[#737373] dark:text-[#A3A3A3]">Taxes (demo 5%)</span>
                  <span>{formatINR(demoTaxes)}</span>
                </div>
              )}
              <div className="pt-3 border-t border-[#EAEAEA] dark:border-[#353535] flex justify-between font-semibold text-base">
                <span>Total amount</span>
                <span>{formatINR(finalTotal)}</span>
              </div>
            </div>

            <div className="space-y-2 pt-2 border-t border-[#EAEAEA] dark:border-[#353535]">
              <p className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">
                Evaluation payment method
              </p>
              <label className="flex items-start gap-2.5 p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] cursor-pointer">
                <input
                  type="radio"
                  name="pay-method"
                  checked={paymentChoice === 'test_paid'}
                  onChange={() => setPaymentChoice('test_paid')}
                  className="mt-1 accent-[#E53935]"
                />
                <div className="text-xs">
                  <p className="font-semibold text-[#171717] dark:text-[#F5F5F5]">
                    Test payment (confirm immediately)
                  </p>
                  <p className="text-[#737373] dark:text-[#A3A3A3]">
                    Use the test provider. No money will be charged.
                  </p>
                </div>
              </label>
              <label className="flex items-start gap-2.5 p-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] cursor-pointer">
                <input
                  type="radio"
                  name="pay-method"
                  checked={paymentChoice === 'test_pending'}
                  onChange={() => setPaymentChoice('test_pending')}
                  className="mt-1 accent-[#E53935]"
                />
                <div className="text-xs">
                  <p className="font-semibold text-[#171717] dark:text-[#F5F5F5]">
                    Leave payment pending
                  </p>
                  <p className="text-[#737373] dark:text-[#A3A3A3]">
                    Verify that unpaid orders are blocked from restaurant acceptance.
                  </p>
                </div>
              </label>
            </div>

            <Button variant="primary" size="lg" className="w-full" onClick={handlePlaceOrder}>
              Place Order · {formatINR(finalTotal)}
            </Button>
          </div>
        </div>
      </div>

      <Modal
        open={mapModalOpen}
        onClose={() => setMapModalOpen(false)}
        title="Pin delivery location"
        maxWidth="max-w-xl"
      >
        <div className="space-y-3">
          <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
            Click anywhere on the map to adjust your exact delivery drop-off pin.
          </p>
          <div className="h-[340px] rounded-[12px] overflow-hidden border border-[#EAEAEA] dark:border-[#353535]">
            <DeliveryMap
              center={deliveryCoords}
              zoom={14}
              customerPin={{ location: deliveryCoords, label: 'Drop-off' }}
              onPickLocation={(coords: LatLng) => {
                setDeliveryLocation(
                  deliveryLocationName,
                  `Pinned at ${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)} (${deliveryLocationName})`,
                  coords,
                );
              }}
              fitKey="checkout-pin"
            />
          </div>
          <div className="flex justify-end">
            <Button variant="primary" size="sm" onClick={() => setMapModalOpen(false)}>
              Confirm pin
            </Button>
          </div>
        </div>
      </Modal>
    </CustomerShell>
  );
}

export function CustomerOrdersPage() {
  const orders = useAppStore((s) => s.orders);
  const payOrder = useAppStore((s) => s.payOrder);
  const transitionOrderStatus = useAppStore((s) => s.transitionOrderStatus);
  const navigate = useNavigate();

  const currentOrders = orders.filter((o) => o.status !== 'DELIVERED' && o.status !== 'CANCELLED');
  const pastOrders = orders.filter((o) => o.status === 'DELIVERED' || o.status === 'CANCELLED');

  return (
    <CustomerShell>
      <div className="max-w-[960px] mx-auto px-4 sm:px-6 py-6 space-y-8">
        <h1 className="font-display text-2xl font-semibold text-[#171717] dark:text-[#F5F5F5]">
          Your orders
        </h1>

        <section className="space-y-3">
          <h2 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
            Current orders ({currentOrders.length})
          </h2>
          {currentOrders.length === 0 ? (
            <EmptyState
              title="No active orders"
              description="Orders you place will show live progress and delivery tracking here."
              action={
                <Button variant="primary" size="sm" onClick={() => navigate('/customer')}>
                  Order food
                </Button>
              }
            />
          ) : (
            <div className="space-y-3">
              {currentOrders.map((order) => (
                <div
                  key={order.id}
                  className="p-5 rounded-[14px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-display font-semibold text-[#171717] dark:text-[#F5F5F5]">
                        #{order.shortCode}
                      </span>
                      <span className="text-[#A3A3A3]">·</span>
                      <OrderStatusText status={order.status} />
                      <span className="text-[#A3A3A3]">·</span>
                      <PaymentStatusText status={order.paymentStatus} />
                    </div>
                    <p className="text-sm text-[#171717] dark:text-[#F5F5F5] truncate">
                      {order.restaurantName}
                    </p>
                    <p className="text-xs text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                      {order.items.map((i) => `${i.quantity}× ${i.name}`).join(', ')} ·{' '}
                      {formatINR(order.totalPaise)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {order.status === 'PLACED' && order.paymentStatus === 'PENDING' && (
                      <Button variant="primary" size="sm" onClick={() => payOrder(order.id)}>
                        Pay test order
                      </Button>
                    )}
                    <Button
                      variant={order.paymentStatus === 'PAID' ? 'primary' : 'secondary'}
                      size="sm"
                      onClick={() => navigate(`/customer/orders/${order.id}/track`)}
                    >
                      Track order
                    </Button>
                    {order.status === 'PLACED' && (
                      <Button
                        variant="danger"
                        size="sm"
                        onClick={() => transitionOrderStatus(order.id, 'CANCELLED')}
                      >
                        Cancel
                      </Button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="space-y-3">
          <h2 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
            Previous orders ({pastOrders.length})
          </h2>
          <div className="divide-y divide-[#EAEAEA] dark:divide-[#353535] border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
            {pastOrders.map((order) => (
              <div
                key={order.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2 text-sm">
                    <span className="font-semibold">#{order.shortCode}</span>
                    <span className="text-[#A3A3A3]">·</span>
                    <span>{order.restaurantName}</span>
                  </div>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3] tabular-nums">
                    {formatINR(order.totalPaise)} · <OrderStatusText status={order.status} /> ·{' '}
                    {formatElapsedSince(order.createdAt)}
                  </p>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => navigate(`/customer/orders/${order.id}/track`)}
                >
                  View details
                </Button>
              </div>
            ))}
          </div>
        </section>
      </div>
    </CustomerShell>
  );
}

export function CustomerTrackOrderPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const orders = useAppStore((s) => s.orders);
  const riders = useAppStore((s) => s.riders);
  const payOrder = useAppStore((s) => s.payOrder);
  const stepActiveDeliveries = useAppStore((s) => s.stepActiveDeliveries);
  const mode = useAppStore((s) => s.mode);

  const [mapViewMode, setMapViewMode] = useState<'2d' | '3d'>('2d');
  const [supportOpen, setSupportOpen] = useState(false);
  const [mobileSheetExpanded, setMobileSheetExpanded] = useState(false);

  const order = orders.find((o) => o.id === id);

  if (!order) {
    return (
      <CustomerShell>
        <div className="max-w-[960px] mx-auto px-4 py-10">
          <EmptyState
            title="Order not found"
            description="Select an order from your order history to track its delivery."
            action={
              <Button variant="primary" onClick={() => navigate('/customer/orders')}>
                Go to orders
              </Button>
            }
          />
        </div>
      </CustomerShell>
    );
  }

  const assignedRider = riders.find((r) => r.id === order.riderId) ?? null;

  return (
    <CustomerShell>
      <div className="max-w-[1440px] mx-auto px-0 sm:px-6 sm:py-5">
        {/* Top contextual bar */}
        <div className="px-4 sm:px-0 py-3 sm:py-0 sm:mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => navigate('/customer/orders')}
              aria-label="Back to orders"
              className="p-2 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <h1 className="font-display text-lg sm:text-xl font-semibold text-[#171717] dark:text-[#F5F5F5] truncate">
                Order #{order.shortCode}
              </h1>
              <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                {order.restaurantName} · {getStatusLabel(order.status)} ·{' '}
                {getAssignmentLabel(order)}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* 2D Map / 3D Route preview switch */}
            <div className="flex p-0.5 rounded-[10px] bg-[#F4F4F5] dark:bg-[#2A2A2A] border border-[#EAEAEA] dark:border-[#353535]">
              <button
                type="button"
                onClick={() => setMapViewMode('2d')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[7px] cursor-pointer ${
                  mapViewMode === '2d'
                    ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                    : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                <MapIcon className="w-3.5 h-3.5" />
                Map
              </button>
              <button
                hidden={mode === 'connected'}
                style={{ display: mode === 'connected' ? 'none' : undefined }}
                type="button"
                onClick={() => setMapViewMode('3d')}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[7px] cursor-pointer ${
                  mapViewMode === '3d'
                    ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                    : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                <Box className="w-3.5 h-3.5" />
                3D Route
              </button>
            </div>

            {mode === 'demo' && order.id === 'ord-1024' && order.status === 'PICKED_UP' && (
              <Button variant="secondary" size="sm" onClick={stepActiveDeliveries}>
                Move bike
              </Button>
            )}

            <Button variant="secondary" size="sm" onClick={() => setSupportOpen(true)}>
              <HelpCircle className="w-4 h-4" />
              Order Help
            </Button>
          </div>
        </div>

        {/* Split tracking layout: 68% map / 32% details on desktop */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-0 lg:gap-5 items-stretch">
          <div className="lg:col-span-8 h-[420px] sm:h-[520px] lg:h-[calc(100vh-165px)] lg:min-h-[560px] sm:rounded-[16px] overflow-hidden border-y sm:border border-[#EAEAEA] dark:border-[#353535]">
            {mapViewMode === '2d' ? (
              <DeliveryMap
                center={order.riderLocation ?? order.restaurantLocation}
                zoom={14}
                restaurants={[
                  {
                    id: order.restaurantId,
                    name: order.restaurantName,
                    location: order.restaurantLocation,
                    highlighted: true,
                  },
                ]}
                customerPin={order.status === 'READY' && order.riderId && order.isRoadGeometry
                  ? null : { location: order.customerLocation, label: order.customerArea }}
                riders={
                  assignedRider && (mode === 'demo' || order.riderLocation)
                    ? [
                        {
                          ...assignedRider,
                          location: order.riderLocation ?? assignedRider.location,
                          headingDeg: order.riderLocation?.headingDeg ?? assignedRider.headingDeg,
                        },
                      ]
                    : []
                }
                selectedRiderId={assignedRider?.id ?? null}
                routes={
                  order.routePoints.length >= 2
                    ? [
                        {
                          id: order.id,
                          points: order.routePoints,
                          completedIndex: order.isRoadGeometry ? 0 : (order.status === 'PICKED_UP' ? 2 : 0),
                          isRoadGeometry: order.isRoadGeometry,
                          highlighted: true,
                        },
                      ]
                    : []
                }
                fitKey={order.id + order.status + order.riderId}
                showApproximateNote={!order.isRoadGeometry && order.routePoints.length >= 2}
              />
            ) : (
              <DeliveryScene3D
                orderLabel={order.shortCode}
                restaurantLabel={order.restaurantName}
                destinationLabel={order.customerArea}
              />
            )}
          </div>

          {/* Right tracking column on desktop / collapsible sheet on mobile */}
          <aside className="lg:col-span-4 lg:h-[calc(100vh-165px)] lg:min-h-[560px] lg:overflow-y-auto rounded-t-[20px] lg:rounded-[16px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] p-5 space-y-5 -mt-4 lg:mt-0 relative z-10 shadow-lg lg:shadow-none">
            <button
              type="button"
              onClick={() => setMobileSheetExpanded((v) => !v)}
              className="lg:hidden w-full flex flex-col items-center pb-1 cursor-pointer"
              aria-expanded={mobileSheetExpanded}
              aria-label={mobileSheetExpanded ? 'Collapse tracking sheet' : 'Expand tracking sheet'}
            >
              <span className="w-10 h-1 rounded-full bg-[#D4D4D4] dark:bg-[#404040] mb-2" />
              <span className="text-[11px] text-[#737373] dark:text-[#A3A3A3] inline-flex items-center gap-1">
                {mobileSheetExpanded ? (
                  <ChevronDown className="w-3 h-3" />
                ) : (
                  <ChevronUp className="w-3 h-3" />
                )}
                {mobileSheetExpanded ? 'Hide details' : 'Show full timeline'}
              </span>
            </button>

            <div className="space-y-1">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="font-display text-[22px] font-semibold text-[#171717] dark:text-[#F5F5F5] tabular-nums">
                  {deliveryTiming(order)}
                </h2>
                <PaymentStatusText status={order.paymentStatus} />
              </div>
              {!order.riderId && ['PLACED','ACCEPTED','READY'].includes(order.status) && (
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {order.status === 'PLACED'
                    ? order.paymentStatus === 'PAID' ? 'Waiting for restaurant acceptance.' : 'Waiting for payment confirmation.'
                    : order.status === 'ACCEPTED' ? 'The kitchen is preparing your food.' : 'Finding an available rider.'}
                  {' '}Live ETA starts with the assigned rider’s GPS.
                </p>
              )}
              {order.riderLocation && (
                <p className="text-xs text-[#737373] dark:text-[#A3A3A3] inline-flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" />
                  Last location update {formatElapsedSince(order.riderLocation.updatedAt)}
                </p>
              )}
              {order.status === 'PLACED' && order.paymentStatus === 'PENDING' && (
                <div className="pt-2">
                  <Button variant="primary" size="sm" onClick={() => payOrder(order.id)}>
                    Confirm test payment
                  </Button>
                </div>
              )}
            </div>

            {order.riderName && (
              <div className="p-3.5 rounded-[12px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#262626] flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#171717] dark:text-[#F5F5F5] truncate">
                    {order.riderName}
                  </p>
                  <p className="text-xs text-[#737373] dark:text-[#A3A3A3] truncate">
                    {order.riderVehicle ?? 'Delivery partner'}
                  </p>
                </div>
                {assignedRider?.phone && (
                  <a
                    href={`tel:${assignedRider.phone}`}
                    aria-label={`Call ${assignedRider.name}`}
                    className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#171717] dark:text-[#F5F5F5] shrink-0"
                  >
                    <Phone className="w-4 h-4" />
                  </a>
                )}
              </div>
            )}

            <div className={`${mobileSheetExpanded ? 'block' : 'hidden lg:block'} space-y-5`}>
              <div className="pt-2 border-t border-[#EAEAEA] dark:border-[#353535]">
                <h3 className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3] mb-3">
                  Order progress
                </h3>
                <OrderTimeline order={order} />
              </div>

              <div className="pt-3 border-t border-[#EAEAEA] dark:border-[#353535] space-y-1">
                <h3 className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">
                  Delivery address
                </h3>
                <p className="text-sm text-[#171717] dark:text-[#F5F5F5]">
                  {order.customerAddress}
                </p>
              </div>

              <div className="pt-3 border-t border-[#EAEAEA] dark:border-[#353535] space-y-2">
                <h3 className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3]">
                  Order summary
                </h3>
                {order.items.map((item) => (
                  <div key={item.menuItemId} className="flex justify-between text-sm tabular-nums">
                    <span className="text-[#525252] dark:text-[#A3A3A3]">
                      {item.quantity}× {item.name}
                    </span>
                    <span className="text-[#171717] dark:text-[#F5F5F5]">
                      {formatINR(item.unitPricePaise * item.quantity)}
                    </span>
                  </div>
                ))}
                <div className="pt-2 border-t border-[#EAEAEA] dark:border-[#353535] flex justify-between text-sm font-semibold tabular-nums">
                  <span>Total</span>
                  <span>{formatINR(order.totalPaise)}</span>
                </div>
              </div>
            </div>
          </aside>
        </div>
      </div>

      <OrderSupportDrawer open={supportOpen} onClose={() => setSupportOpen(false)} order={order} />
    </CustomerShell>
  );
}
