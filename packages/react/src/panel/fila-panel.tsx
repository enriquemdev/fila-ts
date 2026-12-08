'use client';

import type { AnyResource } from '@fila-ts/core';
import {
  type AccessControlProvider,
  type AuthProvider,
  type DataProvider,
  type IRefineOptions,
  type NotificationProvider,
  Refine,
} from '@refinedev/core';
import routerProvider from '@refinedev/nextjs-router/app';
import type { QueryClient } from '@tanstack/react-query';
import { type ComponentType, type ReactNode, Suspense, useMemo, useState } from 'react';
import { createFilaDataProvider, type FilaDataProviderOptions } from '../data/data-provider.ts';
import { createFilaQueryClient } from '../data/query-client.ts';
import { defaultNavigationIcons, type FilaIconRegistry } from '../layout/icon-registry.tsx';
import type { ShellLinkComponent } from '../layout/types.ts';
import { createFilaUrls, normalizeBasePath } from '../routing/routes.ts';
import { type FilaDensity, FilaScope } from '../theme/fila-scope.tsx';
import { FilaAbilitiesProvider } from './abilities.tsx';
import { FilaPanelContext, type FilaPanelContextValue } from './context.ts';
import { defaultViews } from './default-views.ts';
import type { FilaLayoutProps } from './minimal-layout.tsx';
import { sonnerNotificationProvider } from './notification-provider.ts';
import { FilaPageHeaderStoreContext } from './page-header.ts';
import { createPageHeaderStore } from './page-header-store.ts';
import { PanelLayout } from './panel-layout.tsx';
import { PanelLink } from './panel-link.tsx';
import { toRefineResources } from './refine-resources.ts';
import {
  type FilaPanelBrand,
  type FilaShellConfig,
  FilaShellConfigContext,
  type FilaShellOptions,
} from './shell-config.ts';
import { useFilaSidebarCookieState } from './sidebar-state-context.ts';
import type { FilaResourceViewMap, FilaViews } from './views.ts';

/**
 * Refine's `clientConfig` type. Refine's declarations may resolve react-query's CJS types while this
 * package resolves the ESM ones (TS sees two `QueryClient` classes); bundlers load one class, and
 * Refine uses the instance as is (`instanceof QueryClient`).
 */
type RefineClientConfig = NonNullable<NonNullable<IRefineOptions['reactQuery']>['clientConfig']>;

/** Refine options a panel may set. `reactQuery` is replaced by the `queryClient` prop. */
export type FilaRefineOptions = Omit<IRefineOptions, 'reactQuery'>;

/** Data provider options besides `apiUrl` and `resources` (which come from the panel). */
export type FilaPanelDataOptions = Omit<
  FilaDataProviderOptions,
  'apiUrl' | 'resources' | 'maxPerPage'
>;

interface FilaPanelBaseProps {
  /** The panel's resources (`defineResource`). Define the array outside render: it is a dependency. */
  resources: readonly AnyResource[];
  /** Where the catch-all page lives (`app/{basePath}/[[...slug]]/page.tsx`). Default `/admin`. */
  basePath?: string;
  /** The page (`<FilaPage>`), passed by the Next layout. */
  children?: ReactNode;
  /**
   * Shell around every page. Default: `PanelLayout` (`AdminShell` with the resources' navigation,
   * page breadcrumbs and the `authProvider`'s user). `MinimalLayout` is a bare alternative.
   */
  layout?: ComponentType<FilaLayoutProps>;
  /** Brand of the default layout (name, description, logo); it links to the panel home. */
  brand?: FilaPanelBrand;
  /** Icons for `navigation.icon` keys, merged over `defaultNavigationIcons` (yours win). */
  icons?: FilaIconRegistry;
  /**
   * Link of the default layout (navigation, breadcrumbs, brand, user menu), e.g. Next's `Link`.
   * Default: `PanelLink` (Refine's router link, which is Next's `Link` in a Next host).
   */
  linkComponent?: ShellLinkComponent;
  /**
   * Initial desktop sidebar state. Default: the cookie read on the server by `<FilaSidebarState>`
   * around the panel, else open.
   */
  defaultSidebarOpen?: boolean;
  /** Other options of the default layout: theme toggle, header actions, user menu, labels… */
  shell?: FilaShellOptions;
  /** Views for every resource (`list`, `create`, `show`, `edit`) and the `home`/`notFound` pages. */
  views?: FilaViews;
  /** Views for one resource, by name; they win over `views`. */
  resourceViews?: FilaResourceViewMap;
  authProvider?: AuthProvider;
  accessControlProvider?: AccessControlProvider;
  /** Default: sonner (`toast()`); the host mounts the single `<Toaster>`. */
  notificationProvider?: NotificationProvider;
  /**
   * A client shared with the host; create it once (`useState`) with `createFilaQueryClient()` to
   * keep the panel's retry policy. Default: one `createFilaQueryClient()` per panel (no 4xx retries).
   */
  queryClient?: QueryClient;
  /** Refine options, merged over the panel defaults (`syncWithLocation`, pessimistic mutations…). */
  options?: FilaRefineOptions;
  /** Shown while Refine's router reads the URL (the `<Suspense>` boundary `cacheComponents` needs). */
  fallback?: ReactNode;
  /**
   * Load the user's abilities from `GET {api}/_me` (`useAbilities`): the navigation hides the
   * resources the user may not list, and the list/create/edit pages the user may not open show
   * "Not allowed". Default `true`; `false` for a server without `_me` (everything is offered and
   * the server's 403s are the only check).
   */
  abilities?: boolean;
  /**
   * The page cap of the panel (docs/protocol.md §20.10): set it to the `maxPerPage` of the server's
   * `FilaModule` when it is not the default `MAX_PER_PAGE` (100). A resource's `table.maxPerPage`
   * wins. Tables, unpaginated lists and `getMany` stay within it; the server answers 400 above it.
   */
  maxPerPage?: number;
  /**
   * Size of the interactive targets: `comfortable` (default) or `touch` (every target ≥ 44×44 px,
   * form controls at 16 px; for tablets and phones). Applied as `data-fila-density` on the panel
   * root (`FilaScope`), so dialogs and menus follow it too.
   */
  density?: FilaDensity;
  /** Classes of the panel root (`FilaScope`), e.g. to set `--fila-*` tokens for this panel only. */
  className?: string;
}

export type FilaPanelProps = FilaPanelBaseProps &
  (
    | {
        /** Admin API base URL, e.g. `http://localhost:4000/api/admin`. */
        apiUrl: string;
        /** Headers, credentials, `fetch`… of the built-in data provider. */
        dataProviderOptions?: FilaPanelDataOptions;
        dataProvider?: never;
      }
    | {
        /** A data provider of your own (it must speak the fila-ts protocol). */
        dataProvider: DataProvider;
        apiUrl?: never;
        dataProviderOptions?: never;
      }
  );

const DEFAULT_OPTIONS: FilaRefineOptions = {
  syncWithLocation: true,
  warnWhenUnsavedChanges: true,
  mutationMode: 'pessimistic',
  disableTelemetry: true,
};

/**
 * Configures Refine for a set of fila-ts resources and provides the panel context to `FilaPage`.
 * Mount it in the layout of the panel's route (`app/{basePath}/layout.tsx`, from a client module:
 * resources hold zod schemas and functions, which cannot cross the server/client boundary).
 */
export function FilaPanel(props: FilaPanelProps) {
  const {
    resources,
    basePath = '/admin',
    children,
    layout: Layout = PanelLayout,
    brand = 'Admin',
    icons,
    linkComponent = PanelLink,
    shell,
    views,
    resourceViews,
    authProvider,
    accessControlProvider,
    notificationProvider = sonnerNotificationProvider,
    options,
    fallback = null,
    abilities = true,
    density = 'comfortable',
    className,
    maxPerPage,
  } = props;

  // One instance per panel, created once (state survives re-renders; a config object would make
  // <Refine> build the client itself, without our control over its lifetime).
  const [ownQueryClient] = useState(() =>
    props.queryClient ? undefined : createFilaQueryClient(),
  );
  const queryClient = props.queryClient ?? ownQueryClient;

  const { apiUrl, dataProviderOptions } = props;
  const { fetch, headers, credentials, validateQueries, exportMode } = dataProviderOptions ?? {};
  const ownDataProvider = useMemo(
    () =>
      apiUrl === undefined
        ? undefined
        : createFilaDataProvider({
            apiUrl,
            resources,
            fetch,
            headers,
            credentials,
            validateQueries,
            maxPerPage,
            exportMode,
          }),
    [apiUrl, resources, fetch, headers, credentials, validateQueries, maxPerPage, exportMode],
  );
  const dataProvider = props.dataProvider ?? ownDataProvider;

  const panel = useMemo<FilaPanelContextValue>(() => {
    const base = normalizeBasePath(basePath);
    return {
      basePath: base,
      resources,
      resourcesByName: new Map(resources.map((resource) => [resource.name, resource])),
      urls: createFilaUrls(base),
      views: { ...defaultViews, ...definedViews(views) },
      resourceViews: resourceViews ?? {},
      ...(maxPerPage !== undefined ? { maxPerPage } : {}),
    };
  }, [basePath, resources, views, resourceViews, maxPerPage]);

  const cookieSidebarOpen = useFilaSidebarCookieState();
  const defaultSidebarOpen = props.defaultSidebarOpen ?? cookieSidebarOpen;
  const hasAuthProvider = authProvider !== undefined;
  // Separate from the panel context: inline `brand`/`shell` objects only re-render the layout.
  const shellConfig = useMemo<FilaShellConfig>(
    () => ({
      brand: typeof brand === 'string' ? { name: brand } : brand,
      icons: icons ? { ...defaultNavigationIcons, ...icons } : defaultNavigationIcons,
      linkComponent,
      defaultSidebarOpen,
      hasAuthProvider,
      options: shell ?? {},
    }),
    [brand, icons, linkComponent, defaultSidebarOpen, hasAuthProvider, shell],
  );
  const [pageHeaderStore] = useState(createPageHeaderStore);

  const refineResources = useMemo(
    () => toRefineResources(panel.basePath, resources),
    [panel.basePath, resources],
  );
  const refineOptions = useMemo<IRefineOptions>(
    () => ({
      ...DEFAULT_OPTIONS,
      ...options,
      ...(queryClient ? { reactQuery: { clientConfig: queryClient as RefineClientConfig } } : {}),
    }),
    [options, queryClient],
  );

  return (
    <FilaScope density={density} className={className}>
      <FilaPanelContext.Provider value={panel}>
        <FilaShellConfigContext.Provider value={shellConfig}>
          <FilaPageHeaderStoreContext.Provider value={pageHeaderStore}>
            {/* Required with cacheComponents: Refine's router reads usePathname()/useSearchParams(). */}
            <Suspense fallback={fallback}>
              <Refine
                dataProvider={dataProvider}
                routerProvider={routerProvider}
                notificationProvider={notificationProvider}
                resources={refineResources}
                options={refineOptions}
                {...(authProvider ? { authProvider } : {})}
                {...(accessControlProvider ? { accessControlProvider } : {})}
              >
                <FilaAbilitiesProvider enabled={abilities}>
                  <Layout>{children}</Layout>
                </FilaAbilitiesProvider>
              </Refine>
            </Suspense>
          </FilaPageHeaderStoreContext.Provider>
        </FilaShellConfigContext.Provider>
      </FilaPanelContext.Provider>
    </FilaScope>
  );
}

/** Drops `undefined` entries so they do not override the defaults. */
function definedViews(views: FilaViews | undefined): FilaViews {
  return Object.fromEntries(
    Object.entries(views ?? {}).filter(([, view]) => view !== undefined),
  ) as FilaViews;
}
