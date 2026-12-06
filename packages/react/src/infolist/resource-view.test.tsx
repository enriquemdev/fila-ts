// @vitest-environment jsdom
import { belongsTo, decimalString, defineResource } from '@fila-ts/core';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient, FilaPanel, FilaView, ResourceInfolist } from '../index.ts';

const API = 'http://infolist.fila.test/api/admin';

const router = vi.hoisted(() => ({ pathname: '/admin', go: vi.fn() }));
vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: router.pathname, params: {} }),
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

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({
    id: z.number().int(),
    name: z.string(),
    email: z.string(),
    active: z.boolean(),
  }),
  input: z.object({
    name: z.string(),
    email: z.email(),
    active: z.boolean().default(true),
  }),
  table: {
    columns: [
      { type: 'text', field: 'name' },
      { type: 'text', field: 'email' },
      { type: 'boolean', field: 'active' },
    ],
  },
});

const orders = defineResource('orders', {
  model: 'Order',
  recordTitle: 'reference',
  schema: z.object({
    id: z.number().int(),
    reference: z.string(),
    status: z.enum(['pending', 'paid', 'cancelled']),
    customerId: z.number().int(),
    total: decimalString(),
    notes: z.string().nullable(),
    dueDate: z.iso.date().nullable(),
    createdAt: z.iso.datetime(),
  }),
  input: z.object({
    reference: z.string(),
    status: z.enum(['pending', 'paid', 'cancelled']).default('pending'),
    customerId: customers.id.schema,
    total: decimalString(),
    notes: z.string().nullable(),
    dueDate: z.iso.date().nullable(),
  }),
  relations: {
    customer: belongsTo(() => customers, {
      foreignKey: 'customerId',
      titleAttribute: 'name',
    }),
  },
  table: {
    columns: [
      { type: 'text', field: 'reference' },
      { type: 'text', field: 'customer.name', label: 'Customer' },
      { type: 'money', field: 'total', currency: 'EUR' },
    ],
  },
  infolist: {
    schema: [
      {
        type: 'section',
        key: 'overview',
        heading: 'Order overview',
        description: 'Key order attributes',
        icon: 'shopping-cart',
        columns: { default: 1, md: 2 },
        schema: [
          {
            type: 'text',
            field: 'reference',
            copyable: true,
            helperText: 'Unique order identifier',
          },
          {
            type: 'text',
            field: 'customer.name',
            label: 'Customer',
            link: true,
          },
          {
            type: 'badge',
            field: 'status',
            colors: { pending: 'warning', paid: 'success', cancelled: 'danger' },
          },
          {
            type: 'money',
            field: 'total',
            currency: 'EUR',
          },
          {
            type: 'text',
            field: 'notes',
            hiddenLabel: true,
            placeholder: 'No notes',
            columnSpan: 'full',
          },
          {
            type: 'date',
            field: 'dueDate',
            label: 'Due date',
            visible: ({ record }) => record.dueDate !== null,
          },
        ],
      },
      {
        type: 'section',
        key: 'formatted',
        heading: 'Custom formatting',
        schema: [
          {
            type: 'text',
            field: 'reference',
            label: 'Summary',
            formatState: ({ state, record }) => `${String(state)} (${record.status})`,
          },
          {
            type: 'text',
            field: 'reference',
            label: 'Broken formatter',
            placeholder: 'Fallback',
            formatState: () => {
              throw new Error('boom');
            },
          },
          {
            type: 'text',
            field: 'reference',
            label: 'Hidden by throw',
            visible: () => {
              throw new Error('boom');
            },
          },
        ],
      },
    ],
  },
});

const resources = [customers, orders];
const server = setupServer();

beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  router.go.mockReset();
  vi.restoreAllMocks();
});
afterAll(() => server.close());

function renderRoute(slug: string[]) {
  router.pathname = `/admin/${slug.join('/')}`;
  const queryClient = createFilaQueryClient();
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel basePath="/admin" apiUrl={API} resources={resources} queryClient={queryClient}>
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('ResourceView & ResourceInfolist', () => {
  it('renders a custom infolist with sections, reused column renderers, copyable, relation link, formatState and visibility', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    server.use(
      http.get(`${API}/orders/7`, () =>
        HttpResponse.json({
          id: 7,
          reference: 'ORD-2026-007',
          status: 'paid',
          customerId: 12,
          customer: { id: 12, name: 'Ada Lovelace' },
          total: '199.50',
          notes: null,
          dueDate: '2026-12-20',
          createdAt: '2026-12-01T10:00:00.000Z',
        }),
      ),
    );

    const { container } = renderRoute(['orders', '7']);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'ORD-2026-007' })).toBeTruthy();
    });

    // Section heading + description
    expect(screen.getByText('Order overview')).toBeTruthy();
    expect(screen.getByText('Key order attributes')).toBeTruthy();

    // Column renderers reused: money (€), badge (Paid), date (Dec 20, 2026)
    expect(screen.getByText('€199.50')).toBeTruthy();
    expect(screen.getByText('Paid')).toBeTruthy();
    expect(screen.getByText('Dec 20, 2026')).toBeTruthy();
    expect(screen.getByText('No notes')).toBeTruthy();
    expect(screen.getByText('Unique order identifier')).toBeTruthy();

    // `formatState` renders plain text; throwing `formatState` falls back to placeholder;
    // throwing `visible` fails closed (omitted).
    expect(screen.getByText('ORD-2026-007 (paid)')).toBeTruthy();
    expect(screen.getByText('Fallback')).toBeTruthy();
    expect(screen.queryByText('Hidden by throw')).toBeNull();

    // `link: true` links customer.name to `/admin/customers/12`
    const customerLink = screen.getByRole('link', { name: 'Ada Lovelace' });
    expect(customerLink.getAttribute('href')).toBe('/admin/customers/12');

    // `copyable: true` copies reference to clipboard and updates button state
    const copyButton = screen.getByRole('button', { name: 'Copy Reference' });
    await user.click(copyButton);
    expect(writeText).toHaveBeenCalledWith('ORD-2026-007');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Copied Reference' })).toBeTruthy();
    });

    // Edit link and Back link
    const editLink = screen.getByRole('link', { name: 'Edit' });
    expect(editLink.getAttribute('href')).toBe('/admin/orders/7/edit');
    const backLink = screen.getByRole('link', { name: 'Back to orders' });
    expect(backLink.getAttribute('href')).toBe('/admin/orders');

    // Breadcrumbs published with recordTitle
    const breadcrumbNav = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumbNav.textContent).toContain('Orders');
    expect(breadcrumbNav.textContent).toContain('ORD-2026-007');

    const a11y = await axe.run(container);
    expect(a11y.violations).toEqual([]);
  });

  it('derives default infolist entries from table columns when resource.infolist is omitted', async () => {
    server.use(
      http.get(`${API}/customers/12`, () =>
        HttpResponse.json({
          id: 12,
          name: 'Ada Lovelace',
          email: 'ada@example.org',
          active: true,
        }),
      ),
    );

    renderRoute(['customers', '12']);

    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Ada Lovelace' })).toBeTruthy();
    });
    expect(screen.getByText('ada@example.org')).toBeTruthy();
    expect(screen.getByText('Yes')).toBeTruthy();
  });

  it('hides Edit when the record denies update and feeds can() from $abilities (WP2.3 review I1, I2)', async () => {
    server.use(
      http.get(`${API}/customers/13`, () =>
        HttpResponse.json({
          id: 13,
          name: 'Grace Hopper',
          email: 'grace@example.org',
          active: true,
          $abilities: { view: true, update: false, delete: false, actions: {} },
        }),
      ),
    );
    renderRoute(['customers', '13']);
    await waitFor(() => {
      expect(screen.getByRole('heading', { level: 1, name: 'Grace Hopper' })).toBeTruthy();
    });
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
  });

  it('the header comes from resolveActions(view): Edit and Delete as $abilities allow (WP2.2)', async () => {
    server.use(
      http.get(`${API}/customers/14`, () =>
        HttpResponse.json({
          id: 14,
          name: 'Katherine Johnson',
          email: 'kj@example.org',
          active: true,
          $abilities: { view: true, update: true, delete: true, actions: {} },
        }),
      ),
    );
    renderRoute(['customers', '14']);
    expect(await screen.findByRole('link', { name: 'Edit' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Edit' }).getAttribute('href')).toBe(
      '/admin/customers/14/edit',
    );
    expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
  });

  it('shows Not allowed when the policy denies view (403, WP2.1 review N5)', async () => {
    let calls = 0;
    server.use(
      http.get(`${API}/customers/15`, () => {
        calls++;
        return HttpResponse.json(
          {
            statusCode: 403,
            code: 'forbidden',
            message: 'You are not allowed to view this customer',
          },
          { status: 403 },
        );
      }),
    );
    renderRoute(['customers', '15']);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Not allowed');
    });
    expect(screen.getByRole('alert').textContent).toContain(
      'You do not have permission to view this customer.',
    );
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    expect(calls).toBe(1);
  });

  it('shows not-found state on 404 without Edit link and without retrying', async () => {
    let calls = 0;
    server.use(
      http.get(`${API}/customers/999`, () => {
        calls++;
        return HttpResponse.json(
          { statusCode: 404, code: 'not_found', message: 'Customer not found' },
          { status: 404 },
        );
      }),
    );

    renderRoute(['customers', '999']);

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Customer not found');
    });
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to customers' })).toBeTruthy();
    expect(calls).toBe(1);
  });

  it('hides conditional entries based on record values in standalone ResourceInfolist', () => {
    render(
      <ResourceInfolist
        resource={orders}
        record={{
          id: 8,
          reference: 'ORD-8',
          status: 'pending',
          customerId: 12,
          customer: { id: 12, name: 'Ada Lovelace' },
          total: '10.00',
          notes: 'Test note',
          dueDate: null,
          createdAt: '2026-12-01T10:00:00.000Z',
        }}
      />,
    );

    expect(screen.queryByText('Due date')).toBeNull();
    expect(screen.getByText('Test note')).toBeTruthy();
    // Outside <FilaPanel>, `link: true` degrades gracefully to plain text (no broken link)
    expect(screen.queryByRole('link', { name: 'Ada Lovelace' })).toBeNull();
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
  });
});
