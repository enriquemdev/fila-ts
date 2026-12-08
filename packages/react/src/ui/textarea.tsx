import { cn } from 'cn';
import type * as React from 'react';

function Textarea({ className, ...props }: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        'flex field-sizing-content min-h-16 w-full rounded-fila-lg border border-fila-input bg-transparent px-2.5 py-2 text-base transition-colors outline-none placeholder:text-fila-muted-foreground focus-visible:border-fila-ring focus-visible:ring-3 focus-visible:ring-fila-ring/50 disabled:cursor-not-allowed disabled:bg-fila-input/50 disabled:opacity-50 aria-invalid:border-fila-destructive aria-invalid:ring-3 aria-invalid:ring-fila-destructive/20 md:text-sm dark:bg-fila-input/30 dark:disabled:bg-fila-input/80 dark:aria-invalid:border-fila-destructive/50 dark:aria-invalid:ring-fila-destructive/40',
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
