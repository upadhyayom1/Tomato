import React, { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import type { Order, SupportMessage } from '../../types/domain';
import { useAppStore } from '../../store/useAppStore';
import { tomatoApi } from '../../services/api';
import { Drawer, Button } from '../ui/Primitives';
import { deliveryTiming, formatElapsedSince, getStatusLabel } from '../../utils/orderRules';

const SUGGESTED_QUESTIONS = [
  'Where is my order?',
  'Why is my order late?',
  'When will my order arrive?',
];

export function OrderSupportDrawer({
  open,
  onClose,
  order,
}: {
  open: boolean;
  onClose: () => void;
  order: Order;
}) {
  const mode = useAppStore((s) => s.mode);
  const customerToken = useAppStore((s) => s.tokens.customer);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<SupportMessage[]>([]);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!open || messages.length === 0) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = justOpened || prefersReducedMotion ? 'auto' : 'smooth';
    messagesEndRef.current?.scrollIntoView({ behavior, block: 'end' });
  }, [open, messages, loading]);

  const answerFromOrderState = (question: string): SupportMessage => {
    const q = question.toLowerCase();
    let text = `Your order #${order.shortCode} is currently ${getStatusLabel(order.status)}.`;

    if (q.includes('late') || q.includes('delay')) {
      if (order.delayEvidence) {
        text = `${order.delayEvidence.summary} Elapsed time: ${order.delayEvidence.elapsedMinutes} minutes.`;
      } else {
        text = `There is no recorded operational delay on order #${order.shortCode}. Current status is ${getStatusLabel(order.status)}.`;
      }
    } else if (q.includes('when') || q.includes('eta') || q.includes('arrive')) {
      text =
        order.etaMinutes != null && order.etaMinutes > 0
          ? `Estimated arrival is approximately ${order.etaMinutes} minutes from now.`
          : order.status === 'DELIVERED'
            ? 'This order has already been delivered.'
            : 'An arrival estimate is not yet available from the dispatch service.';
    } else if (order.riderName && order.riderLocation) {
      text = `Order #${order.shortCode} is assigned to ${order.riderName}. Last location update was received ${formatElapsedSince(order.riderLocation.updatedAt)}.`;
    } else if (order.status === 'PLACED' && order.paymentStatus !== 'PAID') {
      text = `Order #${order.shortCode} is awaiting payment confirmation before the restaurant can accept it.`;
    }

    return {
      id: `asst-${Date.now()}`,
      sender: 'assistant',
      text,
      timestamp: new Date().toISOString(),
      evidence: {
        orderStatus: getStatusLabel(order.status),
        paymentStatus: order.paymentStatus,
        riderName: order.riderName,
        etaMinutes: order.etaMinutes,
        delaySummary: order.delayEvidence?.summary ?? null,
      },
    };
  };

  const ask = async (questionText: string) => {
    const trimmed = questionText.trim();
    if (!trimmed || loading) return;

    const userMsg: SupportMessage = {
      id: `usr-${Date.now()}`,
      sender: 'user',
      text: trimmed,
      timestamp: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setInput('');
    setLoading(true);

    try {
      if (mode === 'connected' && customerToken) {
        const res = await tomatoApi.askSupport(order.id, trimmed, customerToken);
        const answer = res.answer || res.message || 'Support response received.';
        setMessages((prev) => [
          ...prev,
          {
            id: `asst-${Date.now()}`,
            sender: 'assistant',
            text: answer,
            provider: res.source,
            timestamp: new Date().toISOString(),
            evidence: {
              orderStatus: res.facts.status,
              etaMinutes: res.facts.eta_seconds == null ? null : Math.ceil(res.facts.eta_seconds / 60),
            },
          },
        ]);
      } else {
        await new Promise((r) => setTimeout(r, 250));
        setMessages((prev) => [...prev, answerFromOrderState(trimmed)]);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not reach support endpoint.';
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          sender: 'assistant',
          text: `Support API error: ${message}`,
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="Order Help"
      subtitle={`Order #${order.shortCode} · ${order.restaurantName}`}
    >
      <div className="flex flex-col h-full min-h-[420px]">
        <div className="p-3.5 rounded-[12px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#262626] text-xs space-y-1.5 mb-4">
          <div className="flex justify-between">
            <span className="text-[#737373] dark:text-[#A3A3A3]">Status</span>
            <span className="font-medium text-[#171717] dark:text-[#F5F5F5]">
              {getStatusLabel(order.status)}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#737373] dark:text-[#A3A3A3]">Rider</span>
            <span className="font-medium text-[#171717] dark:text-[#F5F5F5]">
              {order.riderName ?? 'Not assigned'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#737373] dark:text-[#A3A3A3]">{order.riderId ? 'ETA' : 'Timing'}</span>
            <span className="font-medium tabular-nums text-[#171717] dark:text-[#F5F5F5]">
              {deliveryTiming(order)}
            </span>
          </div>
          {order.delayEvidence && (
            <div className="pt-1.5 border-t border-[#EAEAEA] dark:border-[#353535] text-[#B7791F] dark:text-[#E0A63E]">
              {order.delayEvidence.summary}
            </div>
          )}
        </div>

        <div className="mb-4">
          <p className="text-xs font-medium text-[#737373] dark:text-[#A3A3A3] mb-2">
            Common questions
          </p>
          <div className="flex flex-wrap gap-1.5">
            {SUGGESTED_QUESTIONS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => void ask(q)}
                className="px-3 py-1.5 rounded-lg border border-[#EAEAEA] dark:border-[#353535] text-xs font-medium text-[#171717] dark:text-[#F5F5F5] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
              >
                {q}
              </button>
            ))}
          </div>
        </div>

        <div
          className="flex-1 min-h-0 space-y-3 overflow-y-auto mb-4 pr-1"
          role="log"
          aria-live="polite"
        >
          {messages.length === 0 ? (
            <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">
              Ask a question above to inspect live status, rider assignment, ETA, and recorded delay evidence from your order.
            </p>
          ) : (
            messages.map((m) => (
              <div
                key={m.id}
                className={`p-3 rounded-[12px] text-sm ${
                  m.sender === 'user'
                    ? 'ml-8 bg-[#F4F4F5] dark:bg-[#2A2A2A] text-[#171717] dark:text-[#F5F5F5]'
                    : 'mr-4 border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#171717] dark:text-[#F5F5F5]'
                }`}
              >
                <p>{m.text}</p>
                {m.evidence && (
                  <p className="mt-2 pt-1.5 border-t border-[#EAEAEA] dark:border-[#353535] text-[11px] text-[#737373] dark:text-[#A3A3A3]">
                    {m.provider === 'groq' ? 'Groq · Verified order data' : 'Verified order data'}
                    {m.evidence.orderStatus ? ` · ${m.evidence.orderStatus}` : ''}
                    {m.evidence.etaMinutes != null ? ` · ETA ${m.evidence.etaMinutes} min` : ''}
                  </p>
                )}
              </div>
            ))
          )}
          {loading && (
            <p className="text-xs text-[#737373] dark:text-[#A3A3A3]">Checking order details…</p>
          )}
          <div ref={messagesEndRef} aria-hidden="true" />
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void ask(input);
          }}
          className="flex items-center gap-2 pt-3 border-t border-[#EAEAEA] dark:border-[#353535]"
        >
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="Ask about this order"
            aria-label="Ask about this order"
            className="flex-1 min-w-0 h-10 px-3 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FAFAFA] dark:bg-[#171717] text-sm text-[#171717] dark:text-[#F5F5F5] focus:outline-none focus:ring-2 focus:ring-[#E53935] dark:focus:ring-[#FF6259]"
          />
          <Button type="submit" variant="primary" size="md" disabled={loading || !input.trim()}>
            <Send className="w-4 h-4" />
            <span className="sr-only">Send</span>
          </Button>
        </form>
      </div>
    </Drawer>
  );
}
