import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  CartCheckoutPage,
  CustomerHomePage,
  CustomerOrdersPage,
  CustomerTrackOrderPage,
  RestaurantMenuPage,
} from './features/customer/CustomerPages';
import {
  RestaurantBoardPage,
  RestaurantHistoryPage,
  RestaurantKitchenPage,
  RestaurantMenuManagePage,
  RestaurantSettingsPage,
} from './features/restaurant/RestaurantPages';
import { RiderHistoryPage, RiderHomePage, RiderOffersPage } from './features/rider/RiderPages';
import {
  AdminDelaysPage,
  AdminDispatchPage,
  AdminOrdersPage,
  AdminOverviewPage,
  AdminPlaceholderSection,
  AdminRidersPage,
  AdminSettingsPage,
} from './features/admin/AdminPages';
import { ToastStack } from './components/ui/Primitives';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      staleTime: 15_000,
    },
  },
});

import { useAppStore } from './store/useAppStore';
import { LiveAdmin } from './features/admin/LiveAdmin';
import { resetSession } from './services/live';
import { Link, useLocation } from 'react-router-dom';

function SessionBar() {
  const mode = useAppStore((s) => s.mode);
  const path = useLocation().pathname;
  return (
    <nav className="flex items-center justify-center flex-wrap gap-x-4 gap-y-2 text-xs py-2 bg-white dark:bg-[#212121] border-b border-black/10">
      {['customer', 'restaurant', 'rider', 'admin'].map((role) => (
        <Link
          key={role}
          to={'/' + role}
          className={
            'capitalize ' + (path.startsWith('/' + role) ? 'font-semibold text-red-500' : '')
          }
        >
          {role}
        </Link>
      ))}
      <button
        className="cursor-pointer underline"
        onClick={() => useAppStore.getState().setMode(mode === 'demo' ? 'connected' : 'demo')}
      >
        {mode === 'demo' ? 'Exit demo' : 'Demo'}
      </button>
      {mode === 'connected' && (
        <button className="cursor-pointer" onClick={resetSession}>
          Reset
        </button>
      )}
    </nav>
  );
}
export default function App() {
  const live = useAppStore((s) => s.mode === 'connected');

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <SessionBar />
        <Routes>
          <Route path="/" element={<Navigate to="/customer" replace />} />

          {/* Customer */}
          <Route path="/customer" element={<CustomerHomePage />} />
          <Route path="/customer/restaurant/:id" element={<RestaurantMenuPage />} />
          <Route path="/customer/cart" element={<CartCheckoutPage />} />
          <Route path="/customer/checkout" element={<CartCheckoutPage />} />
          <Route path="/customer/orders" element={<CustomerOrdersPage />} />
          <Route path="/customer/orders/:id" element={<CustomerTrackOrderPage />} />
          <Route path="/customer/orders/:id/track" element={<CustomerTrackOrderPage />} />

          {/* Restaurant */}
          <Route path="/restaurant" element={<RestaurantBoardPage />} />
          <Route path="/restaurant/orders" element={<RestaurantBoardPage />} />
          <Route path="/restaurant/kitchen" element={<RestaurantKitchenPage />} />
          <Route path="/restaurant/menu" element={<RestaurantMenuManagePage />} />
          <Route path="/restaurant/history" element={<RestaurantHistoryPage />} />
          <Route path="/restaurant/settings" element={<RestaurantSettingsPage />} />

          {/* Rider */}
          <Route path="/rider" element={<RiderHomePage />} />
          <Route path="/rider/offers" element={<RiderOffersPage />} />
          <Route path="/rider/delivery/:id" element={<RiderHomePage />} />
          <Route path="/rider/history" element={<RiderHistoryPage />} />

          {live ? (
            <Route path="/admin/*" element={<LiveAdmin />} />
          ) : (
            <>
              <Route path="/admin" element={<AdminOverviewPage />} />
              <Route path="/admin/dispatch" element={<AdminDispatchPage />} />
              <Route path="/admin/orders" element={<AdminOrdersPage />} />
              <Route path="/admin/riders" element={<AdminRidersPage />} />
              <Route
                path="/admin/restaurants"
                element={
                  <AdminPlaceholderSection
                    title="Restaurant directory"
                    description="Partner kitchen metrics require GET /api/admin/restaurants in connected mode. Manage active restaurant orders from the Restaurant role view."
                  />
                }
              />
              <Route
                path="/admin/routes"
                element={
                  <AdminPlaceholderSection
                    title="Batched delivery routes"
                    description="View live route geometry and batched corridors inside Live dispatch. Multi-stop turn-by-turn routing connects to GET /api/routes/directions when enabled."
                  />
                }
              />
              <Route path="/admin/delays" element={<AdminDelaysPage />} />
              <Route
                path="/admin/health"
                element={
                  <AdminPlaceholderSection
                    title="System health"
                    description="PostgreSQL, Redis, BullMQ, and SSE telemetry are not exposed in the current API contract. Check /api/health on the server directly."
                  />
                }
              />
              <Route path="/admin/settings" element={<AdminSettingsPage />} />
            </>
          )}

          <Route path="*" element={<Navigate to="/customer" replace />} />
        </Routes>
        <ToastStack />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
