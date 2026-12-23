import React from 'react';
import { Check, X } from 'lucide-react';
import type { Order } from '../../types/domain';
import { buildCustomerTimeline } from '../../utils/orderRules';

export function OrderTimeline({ order }: { order: Order }) {
  const steps = buildCustomerTimeline(order);

  return (
    <ol className="space-y-0" aria-label="Order progress timeline">
      {steps.map((step, i) => {
        const isLast = i === steps.length - 1;
        return (
          <li key={step.key} className="flex items-start gap-3">
            <div className="flex flex-col items-center shrink-0">
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center border ${
                  step.state === 'done'
                    ? 'bg-[#16834B] border-[#16834B] dark:bg-[#34B774] dark:border-[#34B774] text-white'
                    : step.state === 'active'
                      ? 'bg-[#E53935] border-[#E53935] dark:bg-[#FF6259] dark:border-[#FF6259] text-white'
                      : step.state === 'cancelled'
                        ? 'bg-[#F4F4F5] dark:bg-[#2A2A2A] border-[#D4D4D4] dark:border-[#404040] text-[#737373]'
                        : 'bg-[#FFFFFF] dark:bg-[#212121] border-[#D4D4D4] dark:border-[#404040]'
                }`}
              >
                {step.state === 'done' && <Check className="w-3 h-3" strokeWidth={2.5} />}
                {step.state === 'active' && <span className="w-1.5 h-1.5 rounded-full bg-white" />}
                {step.state === 'cancelled' && <X className="w-3 h-3" strokeWidth={2} />}
              </span>
              {!isLast && (
                <span
                  className={`w-px h-5 ${
                    step.state === 'done'
                      ? 'bg-[#16834B]/50 dark:bg-[#34B774]/50'
                      : 'bg-[#EAEAEA] dark:bg-[#353535]'
                  }`}
                />
              )}
            </div>
            <div className="pb-3 pt-0.5 min-w-0">
              <p
                className={`text-sm leading-tight ${
                  step.state === 'active'
                    ? 'font-semibold text-[#171717] dark:text-[#F5F5F5]'
                    : step.state === 'done'
                      ? 'font-medium text-[#171717] dark:text-[#F5F5F5]'
                      : 'text-[#737373] dark:text-[#A3A3A3]'
                }`}
              >
                {step.label}
              </p>
            </div>
          </li>
        );
      })}
    </ol>
  );
}
