// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { act, render, screen } from '@testing-library/react';
import { Activity } from 'react';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { FilaRoute } from '../routing/routes.ts';
import {
  FilaPageHeaderStoreContext,
  useFilaPageHeader,
  useFilaPageHeaderState,
} from './page-header.ts';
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
  if (!state) return <output>none</output>;
  const route = state.route ? `${state.route.page}` : 'custom';
  const crumbs = state.header.breadcrumbs?.map((b) => String(b.label)).join('/') ?? '';
  return (
    <output>
      {route}:{state.header.recordTitle ?? '-'}
      {crumbs ? `[${crumbs}]` : ''}
      {state.header.actions}
    </output>
  );
}

function View({ title, action }: { title: string; action?: string }) {
  useFilaPageHeader({
    recordTitle: title,
    ...(action ? { actions: <button type="button">{action}</button> } : {}),
  });
  return <p>{title}</p>;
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

describe('useFilaPageHeader', () => {
  it('shows the visible page only; a hidden page never overwrites it', () => {
    const store = createPageHeaderStore();
    const view = render(<Panel store={store} a="visible" b="hidden" />);
    expect(header()).toBe('show:AdaEdit Ada');

    // Navigate A → B: A is hidden (its header is withdrawn), B is shown.
    view.rerender(<Panel store={store} a="hidden" b="visible" />);
    expect(header()).toBe('edit:Grace');

    // The hidden page re-renders with new data (e.g. a refetch): nothing changes.
    view.rerender(<Panel store={store} a="hidden" b="visible" titleA="Ada (changed)" />);
    expect(header()).toBe('edit:Grace');

    // The visible page updates its title.
    view.rerender(<Panel store={store} a="hidden" b="visible" titleB="Grace Hopper" />);
    expect(header()).toBe('edit:Grace Hopper');

    // Back: A is shown again with what it has now; B is hidden.
    view.rerender(<Panel store={store} a="visible" b="hidden" titleA="Ada (changed)" />);
    expect(header()).toBe('show:Ada (changed)Edit Ada');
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
    expect(header()).toBe('show:LovelaceEdit Ada');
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
  });
});
