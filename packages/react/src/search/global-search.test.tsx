// @vitest-environment jsdom
import { type AnyResource, defineResource } from '@fila-ts/core';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FilaPanel, GlobalSearch, MinimalLayout } from '../index.ts';

const goSpy = vi.hoisted(() => vi.fn());

vi.mock('@refinedev/nextjs-router/app', () => ({
  default: {
    parse: () => () => ({ pathname: '/admin', params: {} }),
    go: () => goSpy,
    back: () => () => undefined,
    Link: ({
      to,
      ref,
      ...props
    }: { to: string; ref?: Ref<HTMLAnchorElement> } & ComponentProps<'a'>) => (
      <a href={to} ref={ref} {...props} />
    ),
  },
}));

const API = 'http://api.test/admin';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({ name: z.string(), email: z.string() }),
  globalSearch: { details: ['email'] },
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name', 'email'] },
});

const productsNoSearch = defineResource('products', {
  model: 'Product',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }] },
});

const searchQueries: string[] = [];

const server = setupServer(
  http.get(`${API}/_me`, () =>
    HttpResponse.json({
      user: { id: 'demo', name: 'Demo' },
      resources: {
        customers: { viewAny: true, create: true, deleteAny: true, actions: {}, fields: {} },
      },
    }),
  ),
  http.get(`${API}/_search`, ({ request }) => {
    const q = new URL(request.url).searchParams.get('q') ?? '';
    searchQueries.push(q);
    if (q.toLowerCase().includes('ada')) {
      return HttpResponse.json({
        data: [
          {
            resource: 'customers',
            label: 'Customers',
            results: [
              { id: 42, title: 'Ada Lovelace', details: { Email: 'ada@example.test' } },
              { id: 43, title: 'Adam Smith', details: { Email: 'adam@example.test' } },
            ],
          },
        ],
      });
    }
    return HttpResponse.json({ data: [] });
  }),
);

beforeAll(() => server.listen());
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

beforeEach(() => {
  searchQueries.length = 0;
  goSpy.mockReset();
});

function renderSearch(resources: readonly AnyResource[] = [customers]) {
  return render(
    <ThemeProvider attribute="class" defaultTheme="light" enableSystem={false}>
      <FilaPanel apiUrl={API} basePath="/admin" resources={resources} layout={MinimalLayout}>
        <GlobalSearch />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('GlobalSearch (§17)', () => {
  it('renders nothing when no resource opts into globalSearch', () => {
    renderSearch([productsNoSearch]);
    expect(screen.queryByRole('button', { name: /Search/i })).toBeNull();
  });

  it('opens with Cmd+K, skips <2 chars, displays grouped results and navigates with Enter', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();

    await screen.findByRole('button', { name: 'Search' });
    await user.keyboard('{Meta>}k{/Meta}');

    const input = await screen.findByRole('combobox', { name: 'Global search' });
    expect(screen.getByText(/at least 2 characters/i)).toBeDefined();

    // 1 char does not trigger a network call.
    await user.type(input, 'a');
    await new Promise((resolve) => setTimeout(resolve, 250));
    expect(searchQueries).toEqual([]);

    // 2+ chars fetches /_search and renders grouped results.
    await user.type(input, 'da');
    await screen.findByRole('option', { name: /Ada Lovelace/i });
    expect(screen.getByText('Email: ada@example.test')).toBeDefined();
    expect(searchQueries).toContain('ada');

    // ArrowDown selects second item, Enter navigates to its show page.
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => {
      expect(goSpy).toHaveBeenCalledWith({ to: '/admin/customers/43', type: 'push' });
    });
  });

  it('shows each state and passes axe on the dialog itself (it renders in a portal, not in `container`)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();

    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    const dialog = screen.getByRole('dialog');
    expect(dialog.contains(input)).toBe(true);
    // "Type at least…" state.
    expect((await axe.run(dialog)).violations.map((v) => v.id)).toEqual([]);

    await user.type(input, 'zzzz');
    await screen.findByText('No results found.');
    expect(input.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('listbox')).toBeNull();
    expect((await axe.run(dialog)).violations.map((v) => v.id)).toEqual([]);

    await user.clear(input);
    await user.type(input, 'ada');
    await screen.findByRole('option', { name: /Ada Lovelace/i });
    expect(input.getAttribute('aria-expanded')).toBe('true');
    expect((await axe.run(dialog)).violations.map((v) => v.id)).toEqual([]);
  });

  it('keeps focus on the input: options are not tabbable and clicking one opens it (review WP2.6 M2)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'ada');
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.tabIndex)).toEqual([-1, -1]);
    expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id);
    await user.keyboard('{ArrowDown}');
    expect(input.getAttribute('aria-activedescendant')).toBe(options[1]?.id);
    expect(document.activeElement).toBe(input);
    await user.click(options[0] as HTMLElement);
    await waitFor(() =>
      expect(goSpy).toHaveBeenCalledWith({ to: '/admin/customers/42', type: 'push' }),
    );
  });

  it('Enter while the term is debouncing searches it now; the next Enter opens its result (review WP2.6 M3)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderSearch();
    await user.click(await screen.findByRole('button', { name: 'Search' }));
    const input = await screen.findByRole('combobox', { name: 'Global search' });
    await user.type(input, 'xyz');
    await screen.findByText('No results found.');
    // Typed and Enter before the debounce: nothing opens yet, and "ada" is searched at once.
    await user.clear(input);
    await user.type(input, 'ada{Enter}');
    expect(goSpy).not.toHaveBeenCalled();
    await screen.findByRole('option', { name: /Ada Lovelace/i });
    expect(searchQueries).toContain('ada');
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(goSpy).toHaveBeenCalledWith({ to: '/admin/customers/42', type: 'push' }),
    );
  });
});
