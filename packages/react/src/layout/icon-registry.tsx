/**
 * Icon registry for `navigation.icon` (WP1.4 review I3). Core keeps icons as string keys (it has no
 * React); the UI resolves them here. Keys are short kebab-case names (`shopping-cart`, `bar-chart`,
 * `dashboard`) mapped to lucide icons.
 */
import {
  BellIcon,
  BookOpenIcon,
  BoxesIcon,
  BoxIcon,
  BriefcaseIcon,
  Building2Icon,
  CalendarIcon,
  ChartColumnIcon,
  CreditCardIcon,
  DatabaseIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  HomeIcon,
  ImageIcon,
  KeyRoundIcon,
  LayoutDashboardIcon,
  LayoutListIcon,
  ListIcon,
  LockIcon,
  MailIcon,
  MapPinIcon,
  MessageSquareIcon,
  PackageIcon,
  ReceiptIcon,
  SettingsIcon,
  ShieldIcon,
  ShoppingBagIcon,
  ShoppingCartIcon,
  StarIcon,
  TagIcon,
  TagsIcon,
  TruckIcon,
  UserIcon,
  UsersIcon,
  WalletIcon,
} from 'lucide-react';
import { type ComponentType, isValidElement, type ReactElement, type ReactNode } from 'react';

/** Props the registry passes to an icon component (lucide icons accept them). */
export interface FilaIconProps {
  className?: string;
  'aria-hidden'?: boolean | 'true' | 'false';
}

/** A registry entry: an icon component (`UsersIcon`) or a ready element (`<svg>…</svg>`). */
export type FilaIcon = ComponentType<FilaIconProps> | ReactElement;

/** Icon key (`navigation.icon`) → icon. */
export type FilaIconRegistry = Readonly<Record<string, FilaIcon>>;

/** A small default set of lucide icons, keyed by short kebab-case names. Extend it with `icons`. */
export const defaultNavigationIcons: FilaIconRegistry = {
  'bar-chart': ChartColumnIcon,
  bell: BellIcon,
  book: BookOpenIcon,
  box: BoxIcon,
  boxes: BoxesIcon,
  briefcase: BriefcaseIcon,
  building: Building2Icon,
  calendar: CalendarIcon,
  'credit-card': CreditCardIcon,
  dashboard: LayoutDashboardIcon,
  database: DatabaseIcon,
  'file-text': FileTextIcon,
  folder: FolderIcon,
  globe: GlobeIcon,
  home: HomeIcon,
  image: ImageIcon,
  key: KeyRoundIcon,
  list: ListIcon,
  lock: LockIcon,
  mail: MailIcon,
  'map-pin': MapPinIcon,
  message: MessageSquareIcon,
  package: PackageIcon,
  receipt: ReceiptIcon,
  settings: SettingsIcon,
  shield: ShieldIcon,
  'shopping-bag': ShoppingBagIcon,
  'shopping-cart': ShoppingCartIcon,
  star: StarIcon,
  tag: TagIcon,
  tags: TagsIcon,
  truck: TruckIcon,
  user: UserIcon,
  users: UsersIcon,
  wallet: WalletIcon,
};

/** Used for a resource without `navigation.icon`, and for an unknown key. */
export const fallbackNavigationIcon: FilaIcon = LayoutListIcon;

const warned = new Set<string>();

/** Dev aid: one `console.warn` per unknown key (silent in production). */
function warnUnknownIcon(key: string, owner: string | undefined): void {
  if (process.env.NODE_ENV === 'production' || warned.has(key)) return;
  warned.add(key);
  console.warn(
    `[fila-ts] Unknown navigation icon "${key}"${owner ? ` (resource "${owner}")` : ''}; ` +
      'using the generic icon. Register it with <FilaPanel icons={{ … }}>.',
  );
}

/** For tests: forget which keys were already reported. */
export function resetIconWarnings(): void {
  warned.clear();
}

/** Renders a registry entry (components get `aria-hidden`; elements are used as they are). */
export function renderIcon(icon: FilaIcon): ReactNode {
  if (isValidElement(icon)) return icon;
  const Icon = icon;
  return <Icon aria-hidden />;
}

/**
 * The icon for a key: the registry's entry, else the generic icon (with a dev warning for an
 * unknown key). `undefined` key → the generic icon, silently.
 */
export function resolveNavigationIcon(
  key: string | undefined,
  registry: FilaIconRegistry = defaultNavigationIcons,
  owner?: string,
): ReactNode {
  if (key === undefined) return renderIcon(fallbackNavigationIcon);
  const icon = Object.hasOwn(registry, key) ? registry[key] : undefined;
  if (icon === undefined) {
    warnUnknownIcon(key, owner);
    return renderIcon(fallbackNavigationIcon);
  }
  return renderIcon(icon);
}
