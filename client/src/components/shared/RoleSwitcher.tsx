import React from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bike, ChefHat, ShieldCheck, ShoppingBag } from 'lucide-react';
import { useAppStore } from '../../store/useAppStore';
import type { UserRole } from '../../types/domain';

const ROLE_OPTIONS: { id: UserRole; label: string; route: string; Icon: React.FC<{ className?: string }> }[] = [
  { id: 'customer', label: 'Customer', route: '/customer', Icon: ShoppingBag },
  { id: 'restaurant', label: 'Restaurant', route: '/restaurant', Icon: ChefHat },
  { id: 'rider', label: 'Rider', route: '/rider', Icon: Bike },
  { id: 'admin', label: 'Admin', route: '/admin/dispatch', Icon: ShieldCheck },
];

export function RoleSwitcher({ compact = false }: { compact?: boolean }) {
  const storeRole = useAppStore((s) => s.role);
  const setRole = useAppStore((s) => s.setRole);
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const navigate = useNavigate();
  const { pathname } = useLocation();

  const role: UserRole = pathname.startsWith('/admin')
    ? 'admin'
    : pathname.startsWith('/restaurant')
      ? 'restaurant'
      : pathname.startsWith('/rider')
        ? 'rider'
        : pathname.startsWith('/customer')
          ? 'customer'
          : storeRole;

  const handleSwitch = (nextRole: UserRole, route: string) => {
    setRole(nextRole);
    navigate(route);
  };

  if (compact) {
    return (
      <div className="flex flex-wrap items-center gap-1 p-1 rounded-[10px] bg-[#F4F4F5] dark:bg-[#2A2A2A] border border-[#EAEAEA] dark:border-[#353535]">
        {ROLE_OPTIONS.map(({ id, label, route }) => (
          <button
            key={id}
            type="button"
            onClick={() => handleSwitch(id, route)}
            className={`px-2.5 py-1 text-xs font-medium rounded-[7px] transition-colors cursor-pointer whitespace-nowrap ${
              role === id
                ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                : 'text-[#737373] dark:text-[#A3A3A3] hover:text-[#171717] dark:hover:text-[#F5F5F5]'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div>
        <p className="text-[11px] font-medium text-[#737373] dark:text-[#A3A3A3] mb-1.5">
          Evaluation view
        </p>
        <div className="grid grid-cols-2 gap-1.5">
          {ROLE_OPTIONS.map(({ id, label, route, Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => handleSwitch(id, route)}
              className={`flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer whitespace-nowrap ${
                role === id
                  ? 'border-[#E53935] dark:border-[#FF6259] bg-[#E53935]/8 dark:bg-[#FF6259]/12 text-[#E53935] dark:text-[#FF6259]'
                  : 'border-[#EAEAEA] dark:border-[#353535] text-[#525252] dark:text-[#A3A3A3] hover:bg-[#F4F4F5] dark:hover:bg-[#2A2A2A]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="pt-2 border-t border-[#EAEAEA] dark:border-[#353535]">
        <p className="text-[11px] font-medium text-[#737373] dark:text-[#A3A3A3] mb-1.5">
          Data source
        </p>
        <div className="flex p-0.5 rounded-lg bg-[#F4F4F5] dark:bg-[#2A2A2A]">
          {(['demo', 'connected'] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setMode(m)}
              className={`flex-1 py-1 text-xs font-medium rounded-md capitalize cursor-pointer ${
                mode === m
                  ? 'bg-[#FFFFFF] dark:bg-[#171717] text-[#171717] dark:text-[#F5F5F5] shadow-xs'
                  : 'text-[#737373] dark:text-[#A3A3A3]'
              }`}
            >
              {m === 'demo' ? 'Demo' : 'Live API'}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
