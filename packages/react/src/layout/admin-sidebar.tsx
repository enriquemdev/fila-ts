'use client';

import { LayoutDashboardIcon } from 'lucide-react';
import type * as React from 'react';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
} from '../ui/sidebar.tsx';
import { AdminNav } from './admin-nav.tsx';
import { useShellContext } from './shell-context.ts';
import type { NavGroup, ShellBrand } from './types.ts';

export interface AdminSidebarProps {
  brand: ShellBrand;
  navigation: readonly NavGroup[];
  currentPath?: string;
  /** Content pinned to the bottom of the sidebar (e.g. a tenant switcher or version). */
  footer?: React.ReactNode;
  /** `icon` (default) collapses to an icon rail; `offcanvas` hides it completely. */
  collapsible?: 'icon' | 'offcanvas';
}

function BrandBlock({ brand }: { brand: ShellBrand }) {
  return (
    <>
      <div className="flex aspect-square size-8 shrink-0 items-center justify-center rounded-fila-lg bg-fila-sidebar-primary text-fila-sidebar-primary-foreground [&_svg]:size-4">
        {brand.logo ?? <LayoutDashboardIcon aria-hidden />}
      </div>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-semibold">{brand.name}</span>
        {brand.description && (
          <span className="truncate text-fila-muted-foreground text-xs">{brand.description}</span>
        )}
      </div>
    </>
  );
}

/** Collapsible sidebar: brand, grouped navigation, optional footer. A sheet on mobile. */
export function AdminSidebar({
  brand,
  navigation,
  currentPath,
  footer,
  collapsible = 'icon',
}: AdminSidebarProps) {
  const { link: Link, labels } = useShellContext();
  const brandLabel = typeof brand.name === 'string' ? brand.name : undefined;

  return (
    <Sidebar collapsible={collapsible}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            {brand.href ? (
              <SidebarMenuButton size="lg" tooltip={brandLabel} render={<Link href={brand.href} />}>
                <BrandBlock brand={brand} />
              </SidebarMenuButton>
            ) : (
              <div className="flex items-center gap-2 p-2 group-data-[collapsible=icon]:p-0">
                <BrandBlock brand={brand} />
              </div>
            )}
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <AdminNav groups={navigation} currentPath={currentPath} />
      </SidebarContent>
      {footer && <SidebarFooter>{footer}</SidebarFooter>}
      <SidebarRail aria-label={labels.toggleSidebar} />
    </Sidebar>
  );
}
