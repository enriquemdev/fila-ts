'use client';

import { ChevronRightIcon } from 'lucide-react';
import * as React from 'react';
import { Badge } from '../ui/badge.tsx';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../ui/collapsible.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx';
import {
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
} from '../ui/sidebar.tsx';
import { useSidebar } from '../ui/sidebar-context.ts';
import {
  hasActiveChild,
  isNavItemActive,
  navGroupKey,
  navItemKey,
  normalizeBadge,
  resolveActiveHref,
} from './navigation.ts';
import { useShellContext } from './shell-context.ts';
import type { NavBadge, NavGroup, NavItem } from './types.ts';

export interface AdminNavProps {
  groups: readonly NavGroup[];
  /** Current pathname (e.g. Next's `usePathname()`), used to compute the active item. */
  currentPath?: string;
}

/** The sidebar navigation: groups → items → (optional) one level of children. */
export function AdminNav({ groups, currentPath }: AdminNavProps) {
  const { labels } = useShellContext();
  const activeHref = resolveActiveHref(groups, currentPath);

  return (
    <nav aria-label={labels.navigation} className="flex flex-col">
      {groups.map((group, index) => (
        <AdminNavGroup key={navGroupKey(group, index)} group={group} activeHref={activeHref} />
      ))}
    </nav>
  );
}

function AdminNavGroup({ group, activeHref }: { group: NavGroup; activeHref: string | undefined }) {
  const { isMobile, state } = useSidebar();
  const [open, setOpen] = React.useState(group.defaultOpen ?? true);
  // Collapsed to icons the group labels are hidden, so every group stays open.
  const iconMode = state === 'collapsed' && !isMobile;
  const menu = (
    <SidebarMenu>
      {group.items.map((item) => (
        <AdminNavItem key={navItemKey(item)} item={item} activeHref={activeHref} />
      ))}
    </SidebarMenu>
  );

  if (!group.label) {
    return (
      <SidebarGroup>
        <SidebarGroupContent>{menu}</SidebarGroupContent>
      </SidebarGroup>
    );
  }

  if (group.collapsible === false) {
    return (
      <SidebarGroup>
        <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
        <SidebarGroupContent>{menu}</SidebarGroupContent>
      </SidebarGroup>
    );
  }

  return (
    <Collapsible open={open || iconMode} onOpenChange={setOpen} render={<SidebarGroup />}>
      <SidebarGroupLabel
        render={<CollapsibleTrigger tabIndex={iconMode ? -1 : undefined} />}
        className="w-full cursor-pointer hover:bg-fila-sidebar-accent hover:text-fila-sidebar-accent-foreground"
      >
        {group.label}
        <ChevronRightIcon
          aria-hidden
          className="ml-auto transition-transform in-data-panel-open:rotate-90"
        />
      </SidebarGroupLabel>
      <CollapsibleContent>
        <SidebarGroupContent>{menu}</SidebarGroupContent>
      </CollapsibleContent>
    </Collapsible>
  );
}

function NavItemBadge({ badge }: { badge: NavBadge }) {
  return (
    <SidebarMenuBadge aria-hidden className="px-0">
      <Badge variant={badge.variant ?? 'secondary'} className="tabular-nums">
        {badge.content}
      </Badge>
    </SidebarMenuBadge>
  );
}

function AdminNavItem({ item, activeHref }: { item: NavItem; activeHref: string | undefined }) {
  const { link: Link } = useShellContext();
  const { isMobile, setOpenMobile, state } = useSidebar();
  const active = isNavItemActive(item, activeHref);
  const badge = normalizeBadge(item.badge);
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };

  if (!item.items?.length) {
    return (
      <SidebarMenuItem>
        <SidebarMenuButton
          isActive={active}
          tooltip={item.label}
          render={
            <Link
              href={item.href}
              aria-current={active ? 'page' : undefined}
              onClick={closeMobile}
            />
          }
        >
          {item.icon}
          <span>{item.label}</span>
          {badge?.label && <span className="sr-only">({badge.label})</span>}
        </SidebarMenuButton>
        {badge && <NavItemBadge badge={badge} />}
      </SidebarMenuItem>
    );
  }

  const childActive = hasActiveChild(item, activeHref);

  // Collapsed to icons (desktop): the children open in a dropdown next to the icon.
  if (state === 'collapsed' && !isMobile) {
    return (
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<SidebarMenuButton isActive={active || childActive} tooltip={item.label} />}
          >
            {item.icon}
            <span>{item.label}</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent side="right" align="start" sideOffset={4}>
            <DropdownMenuGroup>
              <DropdownMenuLabel>{item.label}</DropdownMenuLabel>
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
            {item.items.map((child) => (
              <DropdownMenuItem
                key={navItemKey(child)}
                render={<Link href={child.href} />}
                aria-current={isNavItemActive(child, activeHref) ? 'page' : undefined}
              >
                {child.icon}
                {child.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    );
  }

  return (
    <Collapsible defaultOpen={childActive || active} render={<SidebarMenuItem />}>
      <SidebarMenuButton
        isActive={active && !childActive}
        tooltip={item.label}
        render={<CollapsibleTrigger />}
      >
        {item.icon}
        <span>{item.label}</span>
        <ChevronRightIcon
          aria-hidden
          className="ml-auto transition-transform in-data-panel-open:rotate-90"
        />
      </SidebarMenuButton>
      <CollapsibleContent>
        <SidebarMenuSub>
          {item.items.map((child) => {
            const childIsActive = isNavItemActive(child, activeHref);
            return (
              <SidebarMenuSubItem key={navItemKey(child)}>
                <SidebarMenuSubButton
                  isActive={childIsActive}
                  render={
                    <Link
                      href={child.href}
                      aria-current={childIsActive ? 'page' : undefined}
                      onClick={closeMobile}
                    />
                  }
                >
                  {child.icon}
                  <span>{child.label}</span>
                </SidebarMenuSubButton>
              </SidebarMenuSubItem>
            );
          })}
        </SidebarMenuSub>
      </CollapsibleContent>
    </Collapsible>
  );
}
