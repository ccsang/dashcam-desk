import * as React from 'react';

import { cn } from '@/lib/utils';

export interface StatusIndicatorProps
  extends Omit<React.ComponentPropsWithoutRef<'span'>, 'aria-label' | 'children'> {
  /** Accessible status label announced to assistive technologies. */
  label: string;
  [key: `data-${string}`]: string | number | boolean | undefined;
}

function StatusIndicator({ label, className, ...props }: StatusIndicatorProps) {
  return (
    <span
      data-slot="status-indicator"
      className="inline-flex shrink-0 items-center"
    >
      <span
        aria-hidden="true"
        className={cn('inline-block shrink-0 rounded-full', className)}
        {...props}
      />
      <span className="sr-only">{label}</span>
    </span>
  );
}

export { StatusIndicator };
