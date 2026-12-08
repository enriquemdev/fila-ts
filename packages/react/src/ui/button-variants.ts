import { cva, type VariantProps } from 'class-variance-authority';

// fila-ts: kept apart from button.tsx so the component module only exports components (Fast Refresh).
// Classes from shadcn 4.24 `base-nova` (resolved by `shadcn init`).
export const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-fila-lg border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-fila-ring focus-visible:ring-3 focus-visible:ring-fila-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-fila-destructive aria-invalid:ring-3 aria-invalid:ring-fila-destructive/20 dark:aria-invalid:border-fila-destructive/50 dark:aria-invalid:ring-fila-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-fila-primary text-fila-primary-foreground hover:bg-fila-primary/80',
        outline:
          'border-fila-border bg-fila-background hover:bg-fila-muted hover:text-fila-foreground aria-expanded:bg-fila-muted aria-expanded:text-fila-foreground dark:border-fila-input dark:bg-fila-input/30 dark:hover:bg-fila-input/50',
        secondary:
          'bg-fila-secondary text-fila-secondary-foreground hover:bg-[color-mix(in_oklch,var(--fila-secondary),var(--fila-foreground)_5%)] aria-expanded:bg-fila-secondary aria-expanded:text-fila-secondary-foreground',
        ghost:
          'hover:bg-fila-muted hover:text-fila-foreground aria-expanded:bg-fila-muted aria-expanded:text-fila-foreground dark:hover:bg-fila-muted/50',
        destructive:
          'bg-fila-destructive/10 text-fila-destructive hover:bg-fila-destructive/20 focus-visible:border-fila-destructive/40 focus-visible:ring-fila-destructive/20 dark:bg-fila-destructive/20 dark:hover:bg-fila-destructive/30 dark:focus-visible:ring-fila-destructive/40',
        link: 'text-fila-primary underline-offset-4 hover:underline',
      },
      size: {
        default:
          'h-8 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        xs: "h-6 gap-1 rounded-[min(calc(var(--fila-radius)*0.8),10px)] px-2 text-xs in-data-[slot=button-group]:rounded-fila-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 rounded-[min(calc(var(--fila-radius)*0.8),12px)] px-2.5 text-[0.8rem] in-data-[slot=button-group]:rounded-fila-lg has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        icon: 'size-8',
        'icon-xs':
          "size-6 rounded-[min(calc(var(--fila-radius)*0.8),10px)] in-data-[slot=button-group]:rounded-fila-lg [&_svg:not([class*='size-'])]:size-3",
        'icon-sm':
          'size-7 rounded-[min(calc(var(--fila-radius)*0.8),12px)] in-data-[slot=button-group]:rounded-fila-lg',
        'icon-lg': 'size-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export type ButtonVariantProps = VariantProps<typeof buttonVariants>;
