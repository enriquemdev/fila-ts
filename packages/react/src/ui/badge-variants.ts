import { cva, type VariantProps } from 'class-variance-authority';

// fila-ts: kept apart from badge.tsx so the component module only exports components (Fast Refresh).

export const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-fila-4xl border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-fila-ring focus-visible:ring-[3px] focus-visible:ring-fila-ring/50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-fila-destructive aria-invalid:ring-fila-destructive/20 dark:aria-invalid:ring-fila-destructive/40 [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      variant: {
        default: 'bg-fila-primary text-fila-primary-foreground [a]:hover:bg-fila-primary/80',
        secondary:
          'bg-fila-secondary text-fila-secondary-foreground [a]:hover:bg-fila-secondary/80',
        destructive:
          'bg-fila-destructive/10 text-fila-destructive focus-visible:ring-fila-destructive/20 dark:bg-fila-destructive/20 dark:focus-visible:ring-fila-destructive/40 [a]:hover:bg-fila-destructive/20',
        outline:
          'border-fila-border text-fila-foreground [a]:hover:bg-fila-muted [a]:hover:text-fila-muted-foreground',
        ghost: 'hover:bg-fila-muted hover:text-fila-muted-foreground dark:hover:bg-fila-muted/50',
        link: 'text-fila-primary underline-offset-4 hover:underline',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
);

export type BadgeVariantProps = VariantProps<typeof badgeVariants>;
