'use client';

import { Checkbox as CheckboxPrimitive } from '@base-ui/react/checkbox';
import { cn } from 'cn';
// fila-ts: lucide icons in place of the registry's IconPlaceholder (what `shadcn add` emits for
// iconLibrary lucide).
import { CheckIcon } from 'lucide-react';

function Checkbox({ className, ...props }: CheckboxPrimitive.Root.Props) {
  return (
    <CheckboxPrimitive.Root
      data-slot="checkbox"
      className={cn(
        'peer relative flex size-4 shrink-0 items-center justify-center rounded-[4px] border border-fila-input transition-colors outline-none group-has-disabled/field:opacity-50 group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-fila-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-fila-ring focus-visible:ring-3 focus-visible:ring-fila-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-fila-destructive aria-invalid:ring-3 aria-invalid:ring-fila-destructive/20 aria-invalid:aria-checked:border-fila-primary dark:bg-fila-input/30 dark:aria-invalid:border-fila-destructive/50 dark:aria-invalid:ring-fila-destructive/40 data-checked:border-fila-primary data-checked:bg-fila-primary data-checked:text-fila-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-fila-primary dark:data-checked:bg-fila-primary',
        className,
      )}
      {...props}
    >
      <CheckboxPrimitive.Indicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current transition-none [&>svg]:size-3.5"
      >
        <CheckIcon />
      </CheckboxPrimitive.Indicator>
    </CheckboxPrimitive.Root>
  );
}

export { Checkbox };
