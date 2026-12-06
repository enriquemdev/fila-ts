// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { act, render, screen, within } from '@testing-library/react';
import {
  Activity,
  Component,
  createContext,
  type ReactNode,
  StrictMode,
  Suspense,
  use,
  useContext,
} from 'react';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { FilaRoute } from '../routing/routes.ts';
import {
  FilaPageHeaderStoreContext,
  useFilaPageHeader,
  useFilaPageHeaderState,
} from './page-header.ts';
import { FilaPageHeaderActions, FilaPageHeaderActionsSlot } from './page-header-actions.tsx';
import { createPageHeaderStore, type FilaPageHeaderStore } from './page-header-store.ts';
import { FilaPageScope } from './page-scope.tsx';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: { fields: [{ type: 'text', name: 'name' }] },
});
const showAda: FilaRoute = { page: 'show', resource: customers, id: 1 };
const editGrace: FilaRoute = { page: 'edit', resource: customers, id: 2 };

/** What the panel layout would show. */
function Header() {
  const state = useFilaPageHeaderState();
  const route = state?.route ? `${state.route.page}` : 'custom';
  const crumbs = state?.header.breadcrumbs?.map((b) => String(b.label)).join('/') ?? '';
  return (
    <header>
      <output>
        {state
          ? `${route}:${state.header.recordTitle ?? '-'}${crumbs ? `[${crumbs}]` : ''}`
          : 'none'}
      </output>
      <FilaPageHeaderActionsSlot />
    </header>
  );
}

function View({ title, action }: { title: string; action?: string }) {
  useFilaPageHeader({ recordTitle: title });
  return (
    <>
      {action ? (
        <FilaPageHeaderActions>
          <button type="button">{action}</button>
        </FilaPageHeaderActions>
      ) : null}
      <p>{title}</p>
    </>
  );
}

interface Pages {
  a: 'visible' | 'hidden';
  b: 'visible' | 'hidden';
  titleA?: string;
  titleB?: string;
}

/** Two page instances, as Next keeps them: one visible, the other hidden by Activity. */
function Panel({
  store,
  a,
  b,
  titleA = 'Ada',
  titleB = 'Grace',
}: Pages & { store: FilaPageHeaderStore }) {
  return (
    <FilaPageHeaderStoreContext.Provider value={store}>
      <Header />
      <Activity mode={a}>
        <FilaPageScope route={showAda}>
          <View title={titleA} action="Edit Ada" />
        </FilaPageScope>
      </Activity>
      <Activity mode={b}>
        <FilaPageScope route={editGrace}>
          <View title={titleB} />
        </FilaPageScope>
      </Activity>
    </FilaPageHeaderStoreContext.Provider>
  );
}

const header = () => screen.getByRole('status').textContent;

/** A custom page under the panel layout (not a FilaView). */
function Custom() {
  useFilaPageHeader({ recordTitle: 'Settings' });
  return null;
}

function Lonely() {
  useFilaPageHeader({ recordTitle: 'x' });
  return <Header />;
}

function ReportsToolbar({ show = true }: { show?: boolean }) {
  useFilaPageHeader(show ? { recordTitle: 'Q4' } : {});
  return null;
}

function ReportsPage({ showToolbar = true }: { showToolbar?: boolean }) {
  useFilaPageHeader({ breadcrumbs: [{ label: 'Reports' }] });
  return showToolbar ? <ReportsToolbar /> : null;
}

const FormMockContext = createContext('none');

function ContextAction() {
  const value = useContext(FormMockContext);
  return <button type="button">Save {value}</button>;
}

function CrashingAction(): ReactNode {
  throw new Error('action boom');
}

class PageErrorBoundary extends Component<{ children: ReactNode }, { caught: string | null }> {
  override state: { caught: string | null } = { caught: null };

  static getDerivedStateFromError(error: Error) {
    return { caught: error.message };
  }

  override render() {
    if (this.state.caught) return <p role="alert">{this.state.caught}</p>;
    return this.props.children;
  }
}

function SuspendedHeader({ promise }: { promise: Promise<string> }) {
  const title = use(promise);
  useFilaPageHeader({ recordTitle: title });
  return <p>{title}</p>;
}

describe('useFilaPageHeader', () => {
  it('shows the visible page only; a hidden page never overwrites it', () => {
    const store = createPageHeaderStore();
    const view = render(<Panel store={store} a="visible" b="hidden" />);
    const banner = screen.getByRole('banner');
    expect(header()).toBe('show:Ada');
    expect(within(banner).getByRole('button', { name: 'Edit Ada' })).toBeTruthy();

    // Navigate A → B: A is hidden (its header is withdrawn and portaled action is hidden), B is shown.
    view.rerender(<Panel store={store} a="hidden" b="visible" />);
    expect(header()).toBe('edit:Grace');
    expect(within(banner).queryByRole('button', { name: 'Edit Ada' })).toBeNull();

    // The hidden page re-renders with new data (e.g. a refetch): nothing changes.
    view.rerender(<Panel store={store} a="hidden" b="visible" titleA="Ada (changed)" />);
    expect(header()).toBe('edit:Grace');
    expect(within(banner).queryByRole('button', { name: 'Edit Ada' })).toBeNull();

    // The visible page updates its title.
    view.rerender(<Panel store={store} a="hidden" b="visible" titleB="Grace Hopper" />);
    expect(header()).toBe('edit:Grace Hopper');

    // Back: A is shown again with what it has now; B is hidden.
    view.rerender(<Panel store={store} a="visible" b="hidden" titleA="Ada (changed)" />);
    expect(header()).toBe('show:Ada (changed)');
    expect(within(banner).getByRole('button', { name: 'Edit Ada' })).toBeTruthy();
  });

  it('withdraws everything on unmount', () => {
    const store = createPageHeaderStore();
    const view = render(<Panel store={store} a="visible" b="hidden" />);
    view.unmount();
    expect(store.getSnapshot()).toBeNull();
  });

  it('outside a FilaPage, the component registers itself as the page', () => {
    const store = createPageHeaderStore();
    render(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <Custom />
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:Settings');
  });

  it('is a no-op outside FilaPanel', () => {
    render(<Lonely />);
    expect(header()).toBe('none');
  });

  it('re-publishes when a page is shown again after its header changed while hidden', () => {
    const store = createPageHeaderStore();
    const view = render(<Panel store={store} a="hidden" b="visible" />);
    expect(header()).toBe('edit:Grace');
    act(() => {
      view.rerender(<Panel store={store} a="visible" b="hidden" titleA="Lovelace" />);
    });
    expect(header()).toBe('show:Lovelace');
    expect(
      within(screen.getByRole('banner')).getByRole('button', { name: 'Edit Ada' }),
    ).toBeTruthy();
  });

  it('merges multiple unscoped useFilaPageHeader calls on a custom page and withdraws under Activity', () => {
    const store = createPageHeaderStore();
    const view = render(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <Activity mode="visible">
          <ReportsPage />
        </Activity>
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:Q4[Reports]');

    // Unmounting one unscoped caller keeps the other's fields.
    view.rerender(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <Activity mode="visible">
          <ReportsPage showToolbar={false} />
        </Activity>
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:-[Reports]');

    // Hiding via Activity tears down all unscoped holders; another page can take over cleanly.
    view.rerender(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <Activity mode="hidden">
          <ReportsPage />
        </Activity>
        <Activity mode="visible">
          <FilaPageScope>
            <Custom />
          </FilaPageScope>
        </Activity>
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:Settings');

    // Returning to the unscoped page restores both merged fields.
    view.rerender(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <Activity mode="visible">
          <ReportsPage />
        </Activity>
        <Activity mode="hidden">
          <FilaPageScope>
            <Custom />
          </FilaPageScope>
        </Activity>
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:Q4[Reports]');
  });

  it('exports FilaPageScope with optional route for custom page isolation', async () => {
    const { FilaPageScope: PublicScope } = await import('../index.ts');
    expect(PublicScope).toBe(FilaPageScope);
    const store = createPageHeaderStore();
    const view = render(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <PublicScope>
          <Custom />
        </PublicScope>
      </FilaPageHeaderStoreContext.Provider>,
    );
    expect(header()).toBe('custom:Settings');
    view.unmount();
    expect(store.getSnapshot()).toBeNull();
  }, 20_000); // cold import of the whole package barrel under a loaded turbo run (WP2.3 review)

  it('keeps the visible page header under StrictMode and when a hidden Suspense resolves late', async () => {
    let resolveHidden!: (title: string) => void;
    const hiddenPromise = new Promise<string>((resolve) => {
      resolveHidden = resolve;
    });

    const store = createPageHeaderStore();
    let view!: ReturnType<typeof render>;
    await act(async () => {
      view = render(
        <StrictMode>
          <FilaPageHeaderStoreContext.Provider value={store}>
            <Header />
            <Activity mode="hidden">
              <FilaPageScope route={showAda}>
                <Suspense fallback={null}>
                  <SuspendedHeader promise={hiddenPromise} />
                </Suspense>
              </FilaPageScope>
            </Activity>
            <Activity mode="visible">
              <FilaPageScope route={editGrace}>
                <View title="Grace" />
              </FilaPageScope>
            </Activity>
          </FilaPageHeaderStoreContext.Provider>
        </StrictMode>,
      );
    });
    expect(header()).toBe('edit:Grace');

    // Hidden Suspense finishes resolving while its Activity is still hidden: visible header stays intact.
    await act(async () => {
      resolveHidden('Late Ada');
      await hiddenPromise;
    });
    expect(header()).toBe('edit:Grace');

    // Showing the previously hidden page publishes its resolved title.
    view.rerender(
      <StrictMode>
        <FilaPageHeaderStoreContext.Provider value={store}>
          <Header />
          <Activity mode="visible">
            <FilaPageScope route={showAda}>
              <Suspense fallback={null}>
                <SuspendedHeader promise={hiddenPromise} />
              </Suspense>
            </FilaPageScope>
          </Activity>
          <Activity mode="hidden">
            <FilaPageScope route={editGrace}>
              <View title="Grace" />
            </FilaPageScope>
          </Activity>
        </FilaPageHeaderStoreContext.Provider>
      </StrictMode>,
    );
    expect(header()).toBe('show:Late Ada');
  });
});

describe('FilaPageHeaderActions (portal)', () => {
  it('preserves page-local React context and composes multiple action blocks', () => {
    const store = createPageHeaderStore();
    render(
      <FilaPageHeaderStoreContext.Provider value={store}>
        <Header />
        <FormMockContext.Provider value="order-42">
          <FilaPageHeaderActions>
            <ContextAction />
          </FilaPageHeaderActions>
          <FilaPageHeaderActions>
            <button type="button">Duplicate</button>
          </FilaPageHeaderActions>
        </FormMockContext.Provider>
      </FilaPageHeaderStoreContext.Provider>,
    );
    const banner = screen.getByRole('banner');
    expect(within(banner).getByRole('button', { name: 'Save order-42' })).toBeTruthy();
    expect(within(banner).getByRole('button', { name: 'Duplicate' })).toBeTruthy();
  });

  it('isolates errors inside the page ErrorBoundary without crashing the shell header', () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const store = createPageHeaderStore();
      render(
        <FilaPageHeaderStoreContext.Provider value={store}>
          <Header />
          <PageErrorBoundary>
            <FilaPageHeaderActions>
              <CrashingAction />
            </FilaPageHeaderActions>
          </PageErrorBoundary>
        </FilaPageHeaderStoreContext.Provider>,
      );
      expect(screen.getByRole('banner')).toBeTruthy();
      expect(screen.getByRole('alert').textContent).toBe('action boom');
    } finally {
      errorSpy.mockRestore();
    }
  });

  it('hides portaled actions under Activity and restores them under StrictMode', () => {
    const store = createPageHeaderStore();
    const view = render(
      <StrictMode>
        <Panel store={store} a="visible" b="hidden" />
      </StrictMode>,
    );
    const banner = screen.getByRole('banner');
    expect(within(banner).getByRole('button', { name: 'Edit Ada' })).toBeTruthy();

    view.rerender(
      <StrictMode>
        <Panel store={store} a="hidden" b="visible" />
      </StrictMode>,
    );
    expect(within(banner).queryByRole('button', { name: 'Edit Ada' })).toBeNull();

    view.rerender(
      <StrictMode>
        <Panel store={store} a="visible" b="hidden" />
      </StrictMode>,
    );
    expect(within(banner).getByRole('button', { name: 'Edit Ada' })).toBeTruthy();
  });

  it('is a no-op outside FilaPanel or when no slot is mounted', () => {
    const { container } = render(
      <FilaPageHeaderActions>
        <button type="button">Orphan</button>
      </FilaPageHeaderActions>,
    );
    expect(container.innerHTML).toBe('');
  });
});
