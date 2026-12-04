import { cn } from 'cn';
// fila-ts: lucide icons in place of the registry's IconPlaceholder (what `shadcn add` emits for
// iconLibrary lucide).
import { Loader2Icon } from 'lucide-react';

function Spinner({ className, ...props }: React.ComponentProps<'svg'>) {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label="Loading"
      className={cn('size-4 animate-spin', className)}
      {...props}
    />
  );
}

export { Spinner };
