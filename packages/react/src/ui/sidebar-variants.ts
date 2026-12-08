import { cva, type VariantProps } from 'class-variance-authority';

// fila-ts: kept apart from sidebar.tsx so the component module only exports components (Fast Refresh).

export const sidebarMenuButtonVariants = cva(
  'peer/menu-button group/menu-button flex w-full items-center gap-2 overflow-hidden rounded-fila-md p-2 text-left text-sm ring-fila-sidebar-ring outline-hidden transition-[width,height,padding] group-has-data-[sidebar=menu-action]/menu-item:pr-8 group-data-[collapsible=icon]:size-8! group-data-[collapsible=icon]:p-2! hover:bg-fila-sidebar-accent hover:text-fila-sidebar-accent-foreground focus-visible:ring-2 active:bg-fila-sidebar-accent active:text-fila-sidebar-accent-foreground disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 data-open:hover:bg-fila-sidebar-accent data-open:hover:text-fila-sidebar-accent-foreground data-active:bg-fila-sidebar-accent data-active:font-medium data-active:text-fila-sidebar-accent-foreground [&_svg]:size-4 [&_svg]:shrink-0 [&>span:last-child]:truncate',
  {
    variants: {
      variant: {
        default: 'hover:bg-fila-sidebar-accent hover:text-fila-sidebar-accent-foreground',
        outline:
          'bg-fila-background shadow-[0_0_0_1px_var(--fila-sidebar-border)] hover:bg-fila-sidebar-accent hover:text-fila-sidebar-accent-foreground hover:shadow-[0_0_0_1px_var(--fila-sidebar-accent)]',
      },
      size: {
        default: 'h-8 text-sm',
        sm: 'h-7 text-xs',
        lg: 'h-12 text-sm group-data-[collapsible=icon]:p-0!',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

export type SidebarMenuButtonVariantProps = VariantProps<typeof sidebarMenuButtonVariants>;
