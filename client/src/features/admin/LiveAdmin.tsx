import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AdminShell } from './AdminPages';
import { Button } from '../../components/ui/Primitives';
import { DeliveryMap } from '../../components/maps/DeliveryMap';
import { apiRequest } from '../../services/api';
import { formatINR } from '../../utils/orderRules';
import type { LatLng } from '../../types/domain';
import { useAppStore } from '../../store/useAppStore';

type Row = { id: string; total: number; createdAt: string; status: string };
type Detail = {
  pickup: LatLng;
  dropoff: LatLng;
  status: string;
  payment_status: string;
  assigned_rider_id: string;
};
type Delay = { delay_evidence: { category: string; summary: string } };
type Log = {
  decisions: {
    created_at: string;
    reason: string;
    nearby_count: number;
    radius_meters: number;
    surge_active: boolean;
    batch_detour_seconds: number;
  }[];
};
export function LiveAdmin() {
  const [token, setToken] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, select] = useState('');
  const [detail, show] = useState<[Detail, Delay | null, Log | null] | null>(null);
  const [error, setError] = useState('');
  const [filter, search] = useState('');
  const { pathname } = useLocation();
  const rider = useAppStore((s) => s.riders[0]);
  async function load(jwt: string) {
    setError('');
    try {
      const data = await apiRequest<{ orders: Row[] }>('/admin/orders', { token: jwt });
      setRows(data.orders);
      setToken(jwt);
      if (pathname === '/admin/dispatch' && !selected) select(data.orders[0]?.id ?? '');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }
  useEffect(() => {
    if (!selected || !token) return;
    const ctrl = new AbortController();
    const opts = { token, signal: ctrl.signal };
    show(null);
    setError('');
    async function inspect() {
      const info = await apiRequest<Detail>('/orders/' + selected, opts);
      if (ctrl.signal.aborted) return;
      show([info, null, null]);
      const optional = async <T,>(path: string) => {
        try {
          return await apiRequest<T>('/admin/orders/' + selected + '/' + path, opts);
        } catch {
          if (!ctrl.signal.aborted)
            setError('Some order details are unavailable. Refresh to retry.');
          return null;
        }
      };
      const evidence = await optional<Delay>('delay-evidence');
      if (ctrl.signal.aborted) return;
      show([info, evidence, null]);
      const log = await optional<Log>('dispatch-decisions');
      if (!ctrl.signal.aborted) show([info, evidence, log]);
    }
    void inspect().catch((e) => {
      if (!ctrl.signal.aborted) setError(e.message);
    });
    return () => ctrl.abort();
  }, [selected, token, rows]);
  async function cancel() {
    if (!confirm('Cancel this order?')) return;
    try {
      await apiRequest('/orders/' + selected + '/status', {
        method: 'POST',
        body: { status: 'CANCELLED' },
        token,
      });
      await load(token);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed');
    }
  }
  const order = detail?.[0];
  return (
    <AdminShell>
      {error && (
        <p role="alert" className="text-red-500 mb-5">
          {error}
        </p>
      )}
      {!token ? (
        <form
          className="max-w-sm mx-auto mt-20 grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void load(String(new FormData(e.currentTarget).get('jwt')).trim());
          }}
        >
          <h2 className="text-xl font-semibold">Admin sign in</h2>
          <input
            required
            name="jwt"
            type="password"
            autoComplete="off"
            placeholder="Admin JWT"
            className="p-3 rounded-xl border border-neutral-400"
          />
          <Button variant="primary" type="submit">
            Open console
          </Button>
        </form>
      ) : (
        <>
          <div className="flex flex-wrap gap-3 items-center mb-5">
            <input
              placeholder="Find order or status"
              value={filter}
              onChange={(e) => search(e.target.value)}
              className="border border-neutral-400 rounded-lg px-3 py-2 text-sm"
            />
            <Button onClick={() => load(token)}>Refresh</Button>
            <Button
              onClick={() => {
                setToken('');
                select('');
                show(null);
                setRows([]);
              }}
            >
              Sign out
            </Button>
          </div>
          <div className="grid lg:grid-cols-[minmax(230px,1fr)_2fr] gap-6">
            <section>
              <h2 className="font-semibold mb-3">Latest 50 orders</h2>
              <div className="max-h-[35vh] lg:max-h-[70vh] overflow-auto">
                {rows
                  .filter((o) =>
                    (o.id + ' ' + o.status).toLowerCase().includes(filter.toLowerCase()),
                  )
                  .map((o) => (
                    <button
                      key={o.id}
                      className={
                        'flex w-full text-left justify-between text-sm p-3 cursor-pointer border-b border-neutral-400/25 ' +
                        (o.id === selected ? 'bg-red-500/10' : '')
                      }
                      onClick={() => select(o.id)}
                    >
                      <span>
                        #{o.id.slice(0, 8)}
                        <small className="block opacity-70">{o.status}</small>
                      </span>
                      {formatINR(o.total)}
                    </button>
                  ))}
              </div>
            </section>
            {order && detail ? (
              <section className="space-y-3 min-w-0 text-sm">
                <h2 className="font-semibold break-all">{selected}</h2>
                <p>
                  {order.status} · Payment {order.payment_status}
                </p>
                <div className="h-72 rounded-xl overflow-hidden">
                  <DeliveryMap
                    center={order.pickup}
                    fitKey={selected}
                    restaurants={[{ id: selected, name: 'Pickup', location: order.pickup }]}
                    customerPin={{ location: order.dropoff, label: 'Drop-off' }}
                    riders={order.assigned_rider_id === rider.id && rider.online ? [rider] : []}
                  />
                </div>
                <p className="break-all">Rider · {order.assigned_rider_id || 'Unassigned'}</p>
                <h3 className="font-semibold">{detail[1]?.delay_evidence.category}</h3>
                <p>{detail[1]?.delay_evidence.summary}</p>
                <h3 className="font-semibold">Dispatch history</h3>
                {detail[2]?.decisions.map((d, i) => (
                  <p key={i}>
                    {new Date(d.created_at).toLocaleTimeString()} · {d.reason} · {d.nearby_count}{' '}
                    nearby · {d.radius_meters} m radius · Surge {d.surge_active ? 'on' : 'off'} ·{' '}
                    {d.batch_detour_seconds ?? 0}s detour
                  </p>
                ))}
                {['READY', 'PLACED', 'ACCEPTED'].includes(order.status) && (
                  <Button onClick={cancel}>Cancel order</Button>
                )}
              </section>
            ) : (
              <p>Select an order to inspect dispatch decisions.</p>
            )}
          </div>
        </>
      )}
    </AdminShell>
  );
}
