import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Coffee, Cookie, Moon, Sun, UtensilsCrossed, X } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { OrderStatus, PaymentStatus } from '../../types/domain';
import { getStatusLabel } from '../../utils/orderRules';

export function TomatoLogo({
  size = 28,
  showWordmark = true,
}: {
  size?: number;
  showWordmark?: boolean;
}) {
  return (
    <span className="inline-flex items-center gap-2.5 shrink-0 whitespace-nowrap select-none">
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <rect width="32" height="32" rx="9" className="fill-[#E53935] dark:fill-[#FF6259]" />
        <path
          d="M16 10.4C11.9 10.4 8.7 13.3 8.7 17.2C8.7 21.2 11.7 24.3 16 24.3C20.3 24.3 23.3 21.2 23.3 17.2C23.3 13.3 20.1 10.4 16 10.4Z"
          fill="#FFFFFF"
        />
        <path
          d="M16 7.5C15.5 7.5 15.1 7.9 15.1 8.4V10.7C14.1 9.8 12.7 9.4 11.6 9.8C11.2 9.9 11.1 10.4 11.4 10.8C12.3 11.7 13.6 12 14.9 11.7C15.2 12.2 15.6 12.6 16 12.6C16.4 12.6 16.8 12.2 17.1 11.7C18.4 12 19.7 11.7 20.6 10.8C20.9 10.4 20.8 9.9 20.4 9.8C19.3 9.4 17.9 9.8 16.9 10.7V8.4C16.9 7.9 16.5 7.5 16 7.5Z"
          fill="#16834B"
        />
      </svg>
      {showWordmark && (
        <span className="font-display text-[17px] font-semibold tracking-tight text-[#171717] dark:text-[#F5F5F5]">
          Tomato
        </span>
      )}
    </span>
  );
}

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
}

export function Button({
  variant = 'secondary',
  size = 'md',
  className = '',
  type = 'button',
  ...rest
}: ButtonProps) {
  const base =
    'inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap shrink-0 rounded-[10px] transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#E53935] dark:focus-visible:ring-[#FF6259] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FAFAFA] dark:focus-visible:ring-offset-[#171717] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer';
  const variants = {
    primary: 'bg-[#E53935] hover:bg-[#D32F2F] dark:bg-[#FF6259] dark:hover:bg-[#F25249] text-white',
    secondary:
      'bg-[#FFFFFF] dark:bg-[#212121] text-[#171717] dark:text-[#F5F5F5] border border-[#EAEAEA] dark:border-[#353535] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]',
    ghost:
      'text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]',
    danger:
      'bg-[#FFFFFF] dark:bg-[#212121] text-[#D32F2F] dark:text-[#FF6259] border border-[#EAEAEA] dark:border-[#353535] hover:bg-[#FEF2F2] dark:hover:bg-[#2F1E1E]',
  };
  const sizes = {
    sm: 'text-xs px-3 py-1.5 min-h-[32px]',
    md: 'text-sm px-4 py-2 min-h-[40px]',
    lg: 'text-sm px-5 py-2.5 min-h-[46px]',
  };

  return (
    <button
      type={type}
      className={`${base} ${variants[variant]} ${sizes[size]} ${className}`}
      {...rest}
    />
  );
}

export function ThemeToggle() {
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
      className="inline-flex items-center justify-center w-9 h-9 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#525252] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] transition-colors cursor-pointer shrink-0"
    >
      {theme === 'dark' ? (
        <Sun className="w-4 h-4" strokeWidth={1.75} />
      ) : (
        <Moon className="w-4 h-4" strokeWidth={1.75} />
      )}
    </button>
  );
}

export function VegIndicator({ isVeg }: { isVeg: boolean }) {
  const color = isVeg ? '#16834B' : '#D32F2F';
  return (
    <span
      className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-[3px] shrink-0"
      style={{ border: `1.5px solid ${color}` }}
      title={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
      aria-label={isVeg ? 'Vegetarian' : 'Non-vegetarian'}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: color }} />
    </span>
  );
}

export function OrderStatusText({ status }: { status: OrderStatus }) {
  const colorMap: Record<OrderStatus, string> = {
    PLACED: 'text-[#525252] dark:text-[#D4D4D4]',
    ACCEPTED: 'text-[#B7791F] dark:text-[#E0A63E]',
    READY: 'text-[#16834B] dark:text-[#34B774]',
    PICKED_UP: 'text-[#E53935] dark:text-[#FF6259]',
    DELIVERED: 'text-[#16834B] dark:text-[#34B774]',
    CANCELLED: 'text-[#737373] dark:text-[#A3A3A3] line-through',
  };
  return (
    <span className={`text-xs font-medium whitespace-nowrap ${colorMap[status]}`}>
      {getStatusLabel(status)}
    </span>
  );
}

export function PaymentStatusText({ status }: { status: PaymentStatus }) {
  const map: Record<PaymentStatus, { label: string; cls: string }> = {
    PAID: { label: 'Paid', cls: 'text-[#16834B] dark:text-[#34B774]' },
    PENDING: { label: 'Payment pending', cls: 'text-[#B7791F] dark:text-[#E0A63E]' },
    FAILED: { label: 'Payment failed', cls: 'text-[#D32F2F] dark:text-[#FF6259]' },
    REFUNDED: { label: 'Refunded', cls: 'text-[#737373] dark:text-[#A3A3A3]' },
  };
  const info = map[status];
  return <span className={`text-xs font-medium whitespace-nowrap ${info.cls}`}>{info.label}</span>;
}

const FALLBACK_STYLES = {
  amber: {
    bg: 'bg-[#F7F1E8] dark:bg-[#2A241E]',
    iconColor: 'text-[#B7791F] dark:text-[#E0A63E]',
    Icon: UtensilsCrossed,
  },
  crimson: {
    bg: 'bg-[#F8EEEE] dark:bg-[#2A1F1F]',
    iconColor: 'text-[#E53935] dark:text-[#FF6259]',
    Icon: UtensilsCrossed,
  },
  emerald: {
    bg: 'bg-[#ECF4EE] dark:bg-[#1D2821]',
    iconColor: 'text-[#16834B] dark:text-[#34B774]',
    Icon: UtensilsCrossed,
  },
  stone: {
    bg: 'bg-[#F1F0EE] dark:bg-[#262626]',
    iconColor: 'text-[#737373] dark:text-[#A3A3A3]',
    Icon: UtensilsCrossed,
  },
  indigo: {
    bg: 'bg-[#EEF1F5] dark:bg-[#21242B]',
    iconColor: 'text-[#4B5563] dark:text-[#9CA3AF]',
    Icon: Coffee,
  },
  rose: {
    bg: 'bg-[#F7EFF1] dark:bg-[#292024]',
    iconColor: 'text-[#9F4A5B] dark:text-[#D58695]',
    Icon: Cookie,
  },
} as const;

export function FoodMedia({
  src,
  alt,
  tone = 'stone',
  label,
  className = '',
}: {
  src: string | null;
  alt: string;
  tone?: keyof typeof FALLBACK_STYLES;
  label?: string;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  // A deployment without optional local photography uses the original bundled dish sheet.
  if (src?.startsWith('/images/') && (!import.meta.env.HAS_FOOD_IMAGES || failed)) {
    const index =
      src.includes('hero') || src.includes('biryani')
        ? 2
        : src.includes('pizza')
          ? 0
          : src.includes('burger')
            ? 1
            : src.includes('south')
              ? 5
              : 6;
    return (
      <div
        role="img"
        aria-label={alt}
        className={className}
        style={{
          backgroundImage: 'url(/food.png)',
          backgroundSize: '300% 300%',
          backgroundPosition: (index % 3) * 50 + '% ' + Math.floor(index / 3) * 50 + '%',
        }}
      />
    );
  }

  if (!src || failed) {
    const style = FALLBACK_STYLES[tone] ?? FALLBACK_STYLES.stone;
    const FallbackIcon = style.Icon;
    return (
      <div
        className={`flex flex-col items-center justify-center gap-1.5 ${style.bg} ${className}`}
        role="img"
        aria-label={alt}
      >
        <FallbackIcon className={`w-6 h-6 ${style.iconColor}`} strokeWidth={1.5} />
        {label && (
          <span className="text-[11px] font-medium text-[#737373] dark:text-[#A3A3A3] px-2 text-center truncate max-w-full">
            {label}
          </span>
        )}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      className={`object-cover ${className}`}
    />
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-14 px-6 border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
      <p className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
        {title}
      </p>
      <p className="mt-1.5 text-sm text-[#737373] dark:text-[#A3A3A3] max-w-md">{description}</p>
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function ErrorState({
  title = 'Unable to load data',
  message,
  onRetry,
}: {
  title?: string;
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-12 px-6 border border-[#EAEAEA] dark:border-[#353535] rounded-[14px] bg-[#FFFFFF] dark:bg-[#212121]">
      <AlertCircle className="w-5 h-5 text-[#E53935] dark:text-[#FF6259] mb-2" strokeWidth={1.75} />
      <p className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
        {title}
      </p>
      <p className="mt-1 text-sm text-[#737373] dark:text-[#A3A3A3] max-w-md">{message}</p>
      {onRetry && (
        <div className="mt-4">
          <Button variant="secondary" size="sm" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
    </div>
  );
}

export function Modal({
  open,
  onClose,
  title,
  children,
  maxWidth = 'max-w-md',
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: React.ReactNode;
  maxWidth?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <div
        className={`w-full ${maxWidth} bg-[#FFFFFF] dark:bg-[#212121] border border-[#EAEAEA] dark:border-[#353535] rounded-[16px] shadow-lg overflow-hidden`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#EAEAEA] dark:border-[#353535]">
          <h3 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5]">
            {title}
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1.5 rounded-lg text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-5 max-h-[80vh] overflow-y-auto">{children}</div>
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/35"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
    >
      <aside
        className="w-full max-w-md h-full bg-[#FFFFFF] dark:bg-[#1E1E1E] border-l border-[#EAEAEA] dark:border-[#353535] flex flex-col shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[#EAEAEA] dark:border-[#353535] shrink-0">
          <div className="min-w-0">
            <h3 className="font-display text-base font-semibold text-[#171717] dark:text-[#F5F5F5] truncate">
              {title}
            </h3>
            {subtitle && (
              <p className="text-xs text-[#737373] dark:text-[#A3A3A3] mt-0.5 truncate">
                {subtitle}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close panel"
            className="p-1.5 rounded-lg text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A] cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>
  );
}

export function ToastStack() {
  const toasts = useAppStore((s) => s.toasts);
  const removeToast = useAppStore((s) => s.removeToast);

  if (toasts.length === 0) return null;

  return (
    <div
      aria-live="polite"
      className="fixed bottom-20 md:bottom-5 right-4 z-[60] flex flex-col gap-2 max-w-sm w-[calc(100%-2rem)] pointer-events-none"
    >
      {toasts.map((t) => (
        <div
          key={t.id}
          className="pointer-events-auto flex items-center justify-between gap-3 px-4 py-2.5 rounded-[10px] border border-[#EAEAEA] dark:border-[#353535] bg-[#FFFFFF] dark:bg-[#212121] text-[#171717] dark:text-[#F5F5F5] shadow-md text-sm"
        >
          <span className="inline-flex items-center gap-2 min-w-0">
            {t.tone === 'success' && (
              <Check className="w-4 h-4 text-[#16834B] dark:text-[#34B774] shrink-0" />
            )}
            {(t.tone === 'warning' || t.tone === 'error') && (
              <AlertCircle
                className={`w-4 h-4 shrink-0 ${
                  t.tone === 'error'
                    ? 'text-[#E53935] dark:text-[#FF6259]'
                    : 'text-[#B7791F] dark:text-[#E0A63E]'
                }`}
              />
            )}
            <span className="truncate">{t.message}</span>
          </span>
          <button
            type="button"
            onClick={() => removeToast(t.id)}
            aria-label="Dismiss notification"
            className="text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5] cursor-pointer shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
