// @vitest-environment jsdom
import {
  ABILITIES_KEY,
  type AnyResource,
  belongsTo,
  decimalString,
  defineResource,
  hasMany,
  intId,
  uuidId,
} from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  createDefaultValues,
  createFilaDataProvider,
  createFilaQueryClient,
  FilaPanel,
  FilaView,
  listPathMeta,
  MinimalLayout,
  readCreatePrefill,
} from '../index.ts';

const API = 'http://relations.fila.test/api/admin';

const router = vi.hoisted(() => ({
  pathname: '/admin',
  params: {} as Record<string, unknown>,
  go: vi.fn(),
}));
vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: router.pathname, params: router.params }),
    go: () => router.go,
    back: () => () => undefined,
    Link: ({
      to,
      ref,
      ...props
    }: { to: string; ref?: Ref<HTMLAnchorElement> } & ComponentProps<'a'>) => (
      <a href={to} ref={ref} data-router-link {...props} />
    ),
  },
}));

const customers: AnyResource = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({ name: z.string().min(2), email: z.email() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
  form: {
    fields: [
      { type: 'text', name: 'name' },
      { type: 'email', name: 'email' },
    ],
  },
  relationManagers: {
    orders: hasMany((): AnyResource => orders, { inverse: 'customer' }),
    notes: hasMany((): AnyResource => customerNotes, {
      inverse: 'customer',
      label: 'Internal notes',
    }),
  },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    customerId: z.number().int(),
    total: decimalString(),
  }),
  input: z.object({
    reference: z.string().min(3),
    customerId: intId().schema,
    total: decimalString(),
  }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: {
    columns: [
      { type: 'text', field: 'reference', sortable: true },
      { type: 'money', field: 'total', currency: 'EUR', sortable: true },
    ],
    search: ['reference'],
    defaultPerPage: 10,
    actions: ['view', 'edit', 'delete'],
  },
  actions: ({ action }) => ({
    exportSummary: action({ kind: 'header', label: 'Export summary' }),
    markShipped: action({ kind: 'row', label: 'Mark shipped' }),
  }),
  form: {
    fields: [
      { type: 'text', name: 'reference' },
      { type: 'belongsTo', name: 'customerId', relation: 'customer' },
      { type: 'number', name: 'total' },
    ],
  },
});

/** Target registered with `controller: false` (absent from `_me` and/or `FilaPanel.resources`). */
const customerNotes = defineResource('customer-notes', {
  model: 'CustomerNote',
  recordTitle: 'body',
  schema: z.object({ id: z.number().int(), body: z.string(), customerId: z.number().int() }),
  input: z.object({ body: z.string().min(1), customerId: intId().schema }),
  relations: {
    customer: belongsTo(() => customers, { foreignKey: 'customerId', titleAttribute: 'name' }),
  },
  table: {
    columns: [{ type: 'text', field: 'body' }],
    actions: ['view', 'edit', 'delete'],
  },
  form: {
    fields: [
      { type: 'text', name: 'body' },
      { type: 'belongsTo', name: 'customerId', relation: 'customer' },
    ],
  },
});

const FULL_ABILITIES = {
  viewAny: true,
  create: true,
  deleteAny: true,
  actions: { exportSummary: true },
  fields: {},
};

const ROW_ABILITIES = {
  view: true,
  update: true,
  delete: true,
  actions: { markShipped: true },
};

const server = setupServer();
beforeAll(() => server.listen());
afterEach(() => {
  server.resetHandlers();
  router.pathname = '/admin';
  router.params = {};
  router.go.mockReset();
});
afterAll(() => server.close());

function renderView(
  slug: string[],
  options: {
    resources?: readonly AnyResource[];
    abilities?: boolean;
  } = {},
) {
  const queryClient = createFilaQueryClient();
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel
        apiUrl={API}
        resources={options.resources ?? [customers, orders]}
        queryClient={queryClient}
        layout={MinimalLayout}
        abilities={options.abilities ?? true}
      >
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('data provider listPath support (WP2.5)', () => {
  it('uses listPathMeta for getList and ignores forged plain meta.listPath', async () => {
    const requested: string[] = [];
    server.use(
      http.get(`${API}/customers/1/relations/orders`, ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json({ data: [{ id: 10, reference: 'ORD-010' }], total: 1 });
      }),
      http.get(`${API}/orders`, ({ request }) => {
        requested.push(new URL(request.url).pathname);
        return HttpResponse.json({ data: [{ id: 99, reference: 'ORD-099' }], total: 1 });
      }),
    );

    const provider = createFilaDataProvider({ apiUrl: API, resources: [customers, orders] });
    const rel = await provider.getList({
      resource: 'orders',
      meta: listPathMeta('customers/1/relations/orders'),
    });
    expect(rel.total).toBe(1);
    expect(requested).toEqual(['/api/admin/customers/1/relations/orders']);

    // Plain string `meta.listPath` (as Refine merges from URL query params) is ignored.
    const forged = await provider.getList({
      resource: 'orders',
      meta: { listPath: 'customers/1/relations/orders' },
    });
    expect(forged.data[0]?.id).toBe(99);
    expect(requested).toEqual(['/api/admin/customers/1/relations/orders', '/api/admin/orders']);

    // Traversal, external origins and query strings in `listPath` are rejected.
    for (const bad of ['../users', 'https://evil.test/orders', 'orders?page=2', '']) {
      await expect(
        provider.getList({ resource: 'orders', meta: listPathMeta(bad) }),
      ).rejects.toThrow();
    }
  });
});

describe('readCreatePrefill & createDefaultValues (WP2.5)', () => {
  it('parses only belongsTo foreign keys with the target id codec and ignores invalid/unknown params', () => {
    const projects = defineResource('projects', {
      model: 'Project',
      id: uuidId(),
      schema: z.object({ id: z.uuid(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: { fields: [{ type: 'text', name: 'name' }] },
    });
    const tasks = defineResource('tasks', {
      model: 'Task',
      schema: z.object({ id: z.number().int(), title: z.string(), projectId: z.uuid() }),
      input: z.object({ title: z.string(), projectId: projects.id.schema }),
      relations: {
        project: belongsTo(() => projects, { foreignKey: 'projectId', titleAttribute: 'name' }),
      },
      table: { columns: [{ type: 'text', field: 'title' }] },
      form: {
        fields: [
          { type: 'text', name: 'title' },
          { type: 'belongsTo', name: 'projectId', relation: 'project' },
        ],
      },
    });

    expect(
      readCreatePrefill(orders, { customerId: '42', reference: 'INJECTED', total: '0' }),
    ).toEqual({ customerId: 42 });
    expect(readCreatePrefill(orders, { customerId: '007' })).toEqual({});
    expect(readCreatePrefill(orders, { customerId: 'abc' })).toEqual({});
    expect(
      readCreatePrefill(tasks, {
        projectId: '550E8400-E29B-41D4-A716-446655440000',
        title: 'Ignored',
      }),
    ).toEqual({ projectId: '550e8400-e29b-41d4-a716-446655440000' });

    expect(createDefaultValues(orders, { prefill: { customerId: 42 } })).toMatchObject({
      customerId: 42,
      reference: '',
    });
  });
});

describe('Relation managers on View, Edit and Create prefill (WP2.5, §16)', () => {
  function mockCustomerHandlers(
    options: {
      me?: Record<string, unknown>;
      orderRows?: Record<string, unknown>[];
      noteRows?: Record<string, unknown>[];
      onOrdersRequest?: (url: URL) => void;
    } = {},
  ) {
    const orderRows = options.orderRows ?? [
      {
        id: 10,
        reference: 'ORD-010',
        customerId: 1,
        total: '45.00',
        [ABILITIES_KEY]: ROW_ABILITIES,
      },
    ];
    const noteRows = options.noteRows ?? [
      {
        id: 1,
        body: 'VIP customer',
        customerId: 1,
        [ABILITIES_KEY]: { view: false, update: false, delete: false, actions: {} },
      },
    ];
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo', name: 'Admin' },
          resources: options.me ?? { customers: FULL_ABILITIES, orders: FULL_ABILITIES },
        }),
      ),
      http.get(`${API}/customers/1`, () =>
        HttpResponse.json({
          id: 1,
          name: 'Ada Lovelace',
          email: 'ada@example.org',
          [ABILITIES_KEY]: { view: true, update: true, delete: true, actions: {}, fields: {} },
        }),
      ),
      http.get(`${API}/customers/1/relations/orders`, ({ request }) => {
        const url = new URL(request.url);
        options.onOrdersRequest?.(url);
        const search = (url.searchParams.get('search') ?? '').toLowerCase();
        const filtered = search
          ? orderRows.filter((row) => String(row.reference).toLowerCase().includes(search))
          : orderRows;
        return HttpResponse.json({ data: filtered, total: filtered.length });
      }),
      http.get(`${API}/customers/1/relations/notes`, () =>
        HttpResponse.json({ data: noteRows, total: noteRows.length }),
      ),
    );
  }

  it('mounts read-only on View (readOnlyOnView: true) and strictly read-only for controller: false targets', async () => {
    mockCustomerHandlers();
    renderView(['customers', '1']);

    await screen.findByText('ORD-010');
    const ordersSection = screen.getByRole('region', { name: 'Orders' });
    // Read-only on view: no New, no Export summary, no checkboxes, no Edit/Delete/Mark shipped.
    expect(within(ordersSection).queryByRole('link', { name: /New order/i })).toBeNull();
    expect(within(ordersSection).queryByRole('button', { name: /Export summary/i })).toBeNull();
    expect(within(ordersSection).queryByRole('checkbox')).toBeNull();
    expect(within(ordersSection).queryByRole('link', { name: /Edit ORD-010/i })).toBeNull();
    expect(within(ordersSection).queryByRole('button', { name: /Delete ORD-010/i })).toBeNull();
    expect(
      within(ordersSection).queryByRole('button', { name: /Mark shipped ORD-010/i }),
    ).toBeNull();
    // View links stay available because `orders` has a controller.
    expect(within(ordersSection).getByRole('link', { name: 'ORD-010' }).getAttribute('href')).toBe(
      '/admin/orders/10',
    );
    expect(
      within(ordersSection).getByRole('link', { name: 'View ORD-010' }).getAttribute('href'),
    ).toBe('/admin/orders/10');

    // `notes` (`controller: false`, omitted from `_me` and `FilaPanel.resources`): no links or actions.
    const notesSection = screen.getByRole('region', { name: 'Internal notes' });
    const notesTable = within(notesSection).getByRole('table', { name: 'Internal notes' });
    await within(notesTable).findByText('VIP customer');
    expect(within(notesSection).queryByRole('link')).toBeNull();
    expect(within(notesTable).queryByRole('button')).toBeNull();
    expect(within(notesSection).queryByRole('checkbox')).toBeNull();
  });

  it('mounts editable on Edit with ?<foreignKey>=<id> on create, and keeps controller: false read-only', async () => {
    const requestedUrls: URL[] = [];
    mockCustomerHandlers({ onOrdersRequest: (url) => requestedUrls.push(url) });
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderView(['customers', '1', 'edit']);

    await screen.findByText('ORD-010');
    const ordersSection = screen.getByRole('region', { name: 'Orders' });
    const newOrder = within(ordersSection).getByRole('link', { name: /New order/i });
    // Saving the new order comes back to this edit page (review WP2.5 M1).
    expect(newOrder.getAttribute('href')).toBe(
      '/admin/orders/create?customerId=1&returnTo=%2Fadmin%2Fcustomers%2F1%2Fedit',
    );
    expect(within(ordersSection).getByRole('button', { name: /Export summary/i })).toBeTruthy();
    expect(within(ordersSection).getByRole('link', { name: 'Edit ORD-010' })).toBeTruthy();
    expect(within(ordersSection).getByRole('button', { name: 'Delete ORD-010' })).toBeTruthy();
    expect(
      within(ordersSection).getByRole('button', { name: 'Mark shipped ORD-010' }),
    ).toBeTruthy();

    // Searching inside the relation manager hits the relation endpoint and never touches window.location.
    const searchBox = within(ordersSection).getByRole('searchbox', { name: 'Search orders' });
    await user.type(searchBox, 'ORD-010{Enter}');
    await waitFor(() =>
      expect(requestedUrls.some((url) => url.searchParams.get('search') === 'ORD-010')).toBe(true),
    );

    // `notes` stays strictly read-only on Edit too (target `controller: false`).
    const notesSection = screen.getByRole('region', { name: 'Internal notes' });
    await within(notesSection).findByText('VIP customer');
    expect(within(notesSection).queryByRole('link')).toBeNull();
    expect(within(notesSection).queryByRole('checkbox')).toBeNull();
  });

  it('hides relation managers when _me denies viewAny on the target', async () => {
    let ordersCalled = false;
    mockCustomerHandlers({
      me: {
        customers: FULL_ABILITIES,
        orders: { ...FULL_ABILITIES, viewAny: false },
      },
      onOrdersRequest: () => {
        ordersCalled = true;
      },
    });
    renderView(['customers', '1']);
    await screen.findByText('VIP customer');
    expect(screen.queryByRole('region', { name: 'Orders' })).toBeNull();
    expect(ordersCalled).toBe(false);
  });

  it('respects `pages` and `readOnlyOnView: false` configuration', async () => {
    const viewOnlyParent: AnyResource = defineResource('view-parent', {
      model: 'Customer',
      recordTitle: 'name',
      schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
      input: z.object({ name: z.string().min(2), email: z.email() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          { type: 'email', name: 'email' },
        ],
      },
      relationManagers: {
        orders: hasMany((): AnyResource => viewOnlyOrders, {
          inverse: 'customer',
          pages: ['view'],
          readOnlyOnView: false,
        }),
      },
    });
    const viewOnlyOrders = defineResource('orders', {
      model: 'Order',
      recordTitle: 'reference',
      schema: orders.schema,
      input: orders.input,
      relations: {
        customer: belongsTo(() => viewOnlyParent, {
          foreignKey: 'customerId',
          titleAttribute: 'name',
        }),
      },
      table: {
        columns: [
          { type: 'text', field: 'reference', sortable: true },
          { type: 'money', field: 'total', currency: 'EUR', sortable: true },
        ],
        actions: ['view', 'edit', 'delete'],
      },
      form: {
        fields: [
          { type: 'text', name: 'reference' },
          { type: 'belongsTo', name: 'customerId', relation: 'customer' },
          { type: 'number', name: 'total' },
        ],
      },
    });
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo' },
          resources: { 'view-parent': FULL_ABILITIES, orders: FULL_ABILITIES },
        }),
      ),
      http.get(`${API}/view-parent/1`, () =>
        HttpResponse.json({
          id: 1,
          name: 'Ada Lovelace',
          email: 'ada@example.org',
          [ABILITIES_KEY]: { view: true, update: true, delete: true, actions: {}, fields: {} },
        }),
      ),
      http.get(`${API}/view-parent/1/relations/orders`, () =>
        HttpResponse.json({
          data: [{ id: 10, reference: 'ORD-010', customerId: 1, total: '12.00' }],
          total: 1,
        }),
      ),
    );

    const view = renderView(['view-parent', '1'], { resources: [viewOnlyParent, viewOnlyOrders] });
    await screen.findByText('ORD-010');
    expect(screen.getByRole('link', { name: /New order/i }).getAttribute('href')).toBe(
      '/admin/orders/create?customerId=1&returnTo=%2Fadmin%2Fview-parent%2F1',
    );
    view.unmount();

    renderView(['view-parent', '1', 'edit'], { resources: [viewOnlyParent, viewOnlyOrders] });
    await screen.findByDisplayValue('Ada Lovelace');
    expect(screen.queryByRole('region', { name: 'Orders' })).toBeNull();
  });

  it('makes every manager of a trashed parent read-only and closes its edit page (review WP2.5 M2)', async () => {
    const trashable: AnyResource = defineResource('trashable', {
      model: 'Customer',
      recordTitle: 'name',
      softDeletes: true,
      schema: z.object({
        id: z.number().int(),
        name: z.string(),
        email: z.string(),
        deletedAt: z.iso.datetime().nullable(),
      }),
      input: z.object({ name: z.string().min(2), email: z.email() }),
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          { type: 'email', name: 'email' },
        ],
      },
      relationManagers: {
        orders: hasMany((): AnyResource => trashableOrders, {
          inverse: 'customer',
          readOnlyOnView: false,
        }),
      },
    });
    const trashableOrders = defineResource('orders', {
      model: 'Order',
      recordTitle: 'reference',
      schema: orders.schema,
      input: orders.input,
      relations: {
        customer: belongsTo(() => trashable, { foreignKey: 'customerId', titleAttribute: 'name' }),
      },
      table: {
        columns: [{ type: 'text', field: 'reference' }],
        actions: ['view', 'edit', 'delete'],
      },
      form: {
        fields: [
          { type: 'text', name: 'reference' },
          { type: 'belongsTo', name: 'customerId', relation: 'customer' },
        ],
      },
    });
    // An older server may still report `update: true` for a trashed record: the panel does not
    // trust it for the trash.
    const parent = {
      id: 1,
      name: 'Ada Lovelace',
      email: 'ada@example.org',
      deletedAt: '2026-12-01T00:00:00.000Z',
      [ABILITIES_KEY]: {
        view: true,
        update: true,
        delete: true,
        restore: true,
        forceDelete: true,
        actions: {},
        fields: {},
      },
    };
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo' },
          resources: {
            trashable: { ...FULL_ABILITIES, restoreAny: true, forceDeleteAny: true },
            orders: FULL_ABILITIES,
          },
        }),
      ),
      http.get(`${API}/trashable/1`, () => HttpResponse.json(parent)),
      http.get(`${API}/trashable/1/relations/orders`, () =>
        HttpResponse.json({
          data: [
            {
              id: 10,
              reference: 'ORD-010',
              customerId: 1,
              total: '12.00',
              [ABILITIES_KEY]: ROW_ABILITIES,
            },
          ],
          total: 1,
        }),
      ),
    );
    const resources = [trashable, trashableOrders];

    const view = renderView(['trashable', '1'], { resources });
    await screen.findByText('ORD-010');
    const section = screen.getByRole('region', { name: 'Orders' });
    expect(within(section).queryByRole('link', { name: /New order/i })).toBeNull();
    expect(within(section).queryByRole('link', { name: /Edit ORD-010/i })).toBeNull();
    expect(within(section).queryByRole('button', { name: /Delete ORD-010/i })).toBeNull();
    // Reading stays possible.
    expect(within(section).getByRole('link', { name: 'ORD-010' })).toBeTruthy();
    view.unmount();

    renderView(['trashable', '1', 'edit'], { resources });
    expect(await screen.findByText('Not allowed')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
  });

  it('returns to the parent page after creating from a relation manager (review WP2.5 M1)', async () => {
    router.pathname = '/admin/orders/create';
    router.params = { customerId: '1', returnTo: '/admin/customers/1/edit' };
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo' },
          resources: { customers: FULL_ABILITIES, orders: FULL_ABILITIES },
        }),
      ),
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 1, label: 'Ada Lovelace' }] }),
      ),
      http.post(`${API}/orders`, async ({ request }) => {
        const body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 56, ...body }, { status: 201 });
      }),
    );
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderView(['orders', 'create']);
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Customer' }) as HTMLInputElement).value).toBe(
        'Ada Lovelace',
      ),
    );
    // Cancel goes back to the parent too.
    expect(screen.getByRole('link', { name: 'Cancel' }).getAttribute('href')).toBe(
      '/admin/customers/1/edit',
    );
    await user.type(screen.getByLabelText('Reference'), 'ORD-NEW-2');
    await user.type(screen.getByLabelText('Total'), '10.00');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(router.go).toHaveBeenCalledWith(
        expect.objectContaining({ to: '/admin/customers/1/edit', type: 'push' }),
      ),
    );
    // Never the target's list.
    expect(router.go).not.toHaveBeenCalledWith(expect.objectContaining({ to: '/admin/orders' }));
  });

  it('ignores a forged returnTo and falls back to the list', async () => {
    router.pathname = '/admin/orders/create';
    router.params = { customerId: '1', returnTo: 'https://evil.test/admin/customers/1' };
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo' },
          resources: { customers: FULL_ABILITIES, orders: FULL_ABILITIES },
        }),
      ),
      http.get(`${API}/orders/options/customer`, () =>
        HttpResponse.json({ data: [{ value: 1, label: 'Ada Lovelace' }] }),
      ),
    );
    renderView(['orders', 'create']);
    await screen.findByLabelText('Reference');
    expect(screen.getByRole('link', { name: 'Cancel' }).getAttribute('href')).toBe('/admin/orders');
  });

  it('prefills belongsTo on create from ?<foreignKey>=<id> and submits it', async () => {
    router.pathname = '/admin/orders/create';
    router.params = { customerId: '1' };
    let posted: Record<string, unknown> | undefined;
    server.use(
      http.get(`${API}/_me`, () =>
        HttpResponse.json({
          user: { id: 'demo' },
          resources: { customers: FULL_ABILITIES, orders: FULL_ABILITIES },
        }),
      ),
      http.get(`${API}/orders/options/customer`, ({ request }) => {
        const ids = new URL(request.url).searchParams.getAll('ids');
        if (ids.includes('1')) {
          return HttpResponse.json({ data: [{ value: 1, label: 'Ada Lovelace' }] });
        }
        return HttpResponse.json({ data: [] });
      }),
      http.post(`${API}/orders`, async ({ request }) => {
        posted = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ id: 55, ...posted }, { status: 201 });
      }),
    );

    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderView(['orders', 'create']);

    // Customer combobox resolves the prefilled id=1 to "Ada Lovelace".
    await waitFor(() =>
      expect((screen.getByRole('combobox', { name: 'Customer' }) as HTMLInputElement).value).toBe(
        'Ada Lovelace',
      ),
    );

    await user.type(screen.getByLabelText('Reference'), 'ORD-NEW-1');
    await user.type(screen.getByLabelText('Total'), '25.50');
    await user.click(screen.getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(posted).toEqual({ reference: 'ORD-NEW-1', customerId: 1, total: '25.50' }),
    );
  });
});
