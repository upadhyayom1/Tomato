import { classifyErrorCode, log } from '../../logger.js';
import {
  DEFAULT_CITY,
  orderUpdatesChannel,
  riderUpdatesChannel,
} from '../riders/keys.js';

export async function publishOrderUpdate(
  redis,
  { city = DEFAULT_CITY, orderId, status, riderId = null },
) {
  if (!redis) return false;
  try {
    const payload = JSON.stringify({
      order_id: orderId,
      status,
      rider_id: riderId,
      emitted_at_ms: Date.now(),
    });
    await redis.publish(orderUpdatesChannel(city), payload);
    return true;
  } catch (err) {
    log.warn('tracking.publish_failed', {
      dependency: 'redis',
      role: 'command',
      code: classifyErrorCode(err, 'REDIS_ERROR'),
    });
    return false;
  }
}

export function createTrackingHub({ subscriber, city = DEFAULT_CITY }) {
  const orderChannel = orderUpdatesChannel(city);
  const riderChannel = riderUpdatesChannel(city);
  const orderListeners = new Map();
  const riderListeners = new Map();

  let subscribedPromise = null;
  let closed = false;

  function dispatch(map, key, payload) {
    const listeners = map.get(key);
    if (!listeners || listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(payload);
      } catch {
        // Isolate listener failures so one bad stream never breaks other customers.
      }
    }
  }

  function onMessage(channel, rawMessage) {
    let parsed;
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;

    if (channel === orderChannel && typeof parsed.order_id === 'string') {
      dispatch(orderListeners, parsed.order_id, parsed);
    } else if (channel === riderChannel && typeof parsed.rider_id === 'string') {
      dispatch(riderListeners, parsed.rider_id, parsed);
    }
  }

  subscriber.on('message', onMessage);

  async function ensureSubscribed() {
    if (closed) {
      throw new Error('Tracking hub is closed');
    }
    if (!subscribedPromise) {
      subscribedPromise = subscriber.subscribe(orderChannel, riderChannel).catch(err => {
        subscribedPromise = null;
        throw err;
      });
    }
    await subscribedPromise;
  }

  function addListener(map, key, handler) {
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(handler);
    return () => {
      const current = map.get(key);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        map.delete(key);
      }
    };
  }

  return {
    async subscribeOrder(orderId, handler) {
      await ensureSubscribed();
      return addListener(orderListeners, orderId, handler);
    },
    async subscribeRider(riderId, handler) {
      await ensureSubscribed();
      return addListener(riderListeners, riderId, handler);
    },
    listenerCounts() {
      let orders = 0;
      let riders = 0;
      for (const set of orderListeners.values()) orders += set.size;
      for (const set of riderListeners.values()) riders += set.size;
      return { orders, riders };
    },
    async close() {
      if (closed) return;
      closed = true;
      orderListeners.clear();
      riderListeners.clear();
      subscriber.off('message', onMessage);
      if (subscribedPromise) {
        await subscriber.unsubscribe(orderChannel, riderChannel).catch(() => {});
      }
    },
  };
}
