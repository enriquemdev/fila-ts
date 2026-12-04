'use client';

import {
  AdminShell,
  Badge,
  Button,
  Kbd,
  KbdGroup,
  type NavGroup,
  PageHeader,
} from '@fila-ts/react';
import {
  BoxesIcon,
  CircleUserIcon,
  ExternalLinkIcon,
  FormInputIcon,
  LayersIcon,
  LayoutGridIcon,
  MousePointerClickIcon,
  PaletteIcon,
  SettingsIcon,
  ShieldIcon,
  ShoppingCartIcon,
  TableIcon,
  TagIcon,
  UsersIcon,
} from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { toast } from 'sonner';
import { ButtonsSection } from './buttons-section';
import { DataSection } from './data-section';
import { FormsSection } from './forms-section';
import { OverlaysSection } from './overlays-section';
import { StatesSection } from './states-section';
import { ThemeSection } from './theme-section';

// Sample data: the panel (WP1.3) will build this from the registered resources.
const navigation: NavGroup[] = [
  {
    items: [
      { label: 'Kitchen sink', href: '/ui-kit', icon: <LayoutGridIcon /> },
      { label: 'Admin (WP0.2)', href: '/admin', icon: <ExternalLinkIcon /> },
    ],
  },
  {
    label: 'Components',
    items: [
      { label: 'Buttons', href: '#buttons', icon: <MousePointerClickIcon /> },
      { label: 'Forms', href: '#forms', icon: <FormInputIcon />, badge: 'new' },
      { label: 'Overlays', href: '#overlays', icon: <LayersIcon /> },
      { label: 'Data', href: '#data', icon: <TableIcon /> },
      { label: 'States', href: '#states', icon: <BoxesIcon /> },
      { label: 'Theme', href: '#theme', icon: <PaletteIcon /> },
    ],
  },
  {
    label: 'Shop (sample)',
    items: [
      {
        key: 'orders',
        label: 'Orders',
        href: '#data',
        icon: <ShoppingCartIcon />,
        badge: { content: 12, variant: 'destructive', label: '12 pending orders' },
      },
      {
        key: 'catalog',
        label: 'Catalog',
        href: '#catalog',
        icon: <TagIcon />,
        items: [
          { key: 'products', label: 'Products', href: '#data' },
          { key: 'categories', label: 'Categories', href: '#data' },
        ],
      },
    ],
  },
  {
    label: 'Settings (collapsed)',
    defaultOpen: false,
    items: [
      { key: 'users', label: 'Users', href: '#settings-users', icon: <UsersIcon /> },
      { key: 'roles', label: 'Roles', href: '#settings-roles', icon: <ShieldIcon /> },
    ],
  },
];

export function UiKit() {
  const pathname = usePathname();

  return (
    <AdminShell
      brand={{ name: 'fila-ts', description: 'UI kit', href: '/ui-kit' }}
      navigation={navigation}
      currentPath={pathname}
      linkComponent={Link}
      breadcrumbs={[
        { label: 'Home', href: '/' },
        { label: 'Design system', href: '/ui-kit' },
        { label: 'Kitchen sink' },
      ]}
      headerActions={
        <KbdGroup className="mr-2 hidden sm:inline-flex" aria-label="Toggle sidebar shortcut">
          <Kbd>⌘</Kbd>
          <Kbd>B</Kbd>
        </KbdGroup>
      }
      user={{ name: 'Ada Lovelace', email: 'ada@example.com' }}
      userMenuItems={[
        { key: 'profile', label: 'Profile', icon: <CircleUserIcon />, href: '#profile' },
        {
          key: 'settings',
          label: 'Settings',
          icon: <SettingsIcon />,
          onSelect: () => toast('Settings (demo)'),
        },
      ]}
      onSignOut={() => toast.success('Signed out (demo)')}
      sidebarFooter={
        <p className="px-2 text-muted-foreground text-xs group-data-[collapsible=icon]:hidden">
          @fila-ts/react · WP1.4
        </p>
      }
    >
      <PageHeader
        title="UI kit"
        description="Every primitive of @fila-ts/react, styled only with the host's shadcn tokens."
        actions={
          <>
            <Badge variant="outline">Base UI</Badge>
            <Button variant="outline" render={<Link href="/admin" />} nativeButton={false}>
              Open admin
            </Button>
            <Button onClick={() => toast.success('Saved', { description: 'Just a demo toast.' })}>
              Show toast
            </Button>
          </>
        }
      />
      <ButtonsSection />
      <FormsSection />
      <OverlaysSection />
      <DataSection />
      <StatesSection />
      <ThemeSection />
    </AdminShell>
  );
}
