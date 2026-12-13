import * as React from 'react';
import { Progress as BaseProgress } from '@base-ui-components/react/progress';
import { cn } from '@/lib/utils';

function Progress({ className, value, ...props }: React.ComponentProps<typeof BaseProgress.Root>) {
  return (
    <BaseProgress.Root data-slot="progress" value={value} className={cn('relative w-full', className)} {...props}>
      <BaseProgress.Track className="bg-primary/20 relative h-1.5 w-full overflow-hidden rounded-full">
        <BaseProgress.Indicator
          className="bg-primary h-full transition-all"
          style={{ width: `${Math.min(100, Math.max(0, value ?? 0))}%` }}
        />
      </BaseProgress.Track>
    </BaseProgress.Root>
  );
}

export { Progress };
