import * as React from 'react';
import { Switch as BaseSwitch } from '@base-ui-components/react/switch';
import { cn } from '@/lib/utils';

function Switch({ className, ...props }: React.ComponentProps<typeof BaseSwitch.Root>) {
  return (
    <BaseSwitch.Root
      data-slot="switch"
      className={cn(
        'peer inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border border-transparent shadow-xs transition-colors outline-none sm:h-5 sm:w-9',
        'bg-input data-[checked]:bg-primary',
        'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50',
        className,
      )}
      {...props}
    >
      <BaseSwitch.Thumb
        data-slot="switch-thumb"
        className="bg-background pointer-events-none block size-5 translate-x-[2px] rounded-full shadow-lg ring-0 transition-transform data-[checked]:translate-x-[22px] sm:size-4 sm:translate-x-0 sm:data-[checked]:translate-x-4"
      />
    </BaseSwitch.Root>
  );
}

export { Switch };
