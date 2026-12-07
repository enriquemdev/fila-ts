// @vitest-environment jsdom
import { defineResource } from '@fila-ts/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { HttpResponse, http } from 'msw';
import { setupServer } from 'msw/node';
import { ThemeProvider } from 'next-themes';
import type { ComponentProps, Ref } from 'react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createFilaQueryClient, FilaPanel, FilaView } from '../index.ts';

const API = 'http://form-layouts.fila.test/api/admin';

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

const PRIORITIES = ['low', 'high'] as const;

const ticketSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  priority: z.enum(PRIORITIES),
  escalated: z.boolean(),
  escalationReason: z.string().nullable(),
  notes: z.string().nullable(),
});

/** Tabs + sections + reactive closures (resolved with `resolveFormState`). */
const tickets = defineResource('tickets', {
  model: 'Ticket',
  recordTitle: 'title',
  schema: ticketSchema,
  input: z.object({
    title: z.string().min(3, 'Title is too short'),
    priority: z.enum(PRIORITIES).default('low'),
    escalated: z.boolean().default(false),
    escalationReason: z.string().min(5, 'Reason is too short').nullish(),
    notes: z.string().nullish(),
  }),
  table: { columns: [{ type: 'text', field: 'title' }], search: ['title'] },
  form: {
    schema: [
      {
        type: 'tabs',
        key: 'ticket-tabs',
        tabs: [
          {
            label: 'General',
            schema: [
              {
                type: 'section',
                heading: 'Basics',
                columns: { default: 1, md: 2 },
                schema: [
                  { type: 'text', name: 'title', columnSpan: 'full' },
                  { type: 'select', name: 'priority' },
                  { type: 'toggle', name: 'escalated' },
                ],
              },
              {
                type: 'section',
                heading: 'Escalation',
                visible: ({ get }) => get('escalated') === true,
                schema: [
                  {
                    type: 'text',
                    name: 'escalationReason',
                    label: 'Escalation reason',
                    required: ({ get }) => get('priority') === 'high',
                  },
                ],
              },
            ],
          },
          {
            label: 'Notes',
            schema: [{ type: 'textarea', name: 'notes' }],
          },
        ],
      },
    ],
  },
});

/** A wizard as the single root node. */
const signups = defineResource('signups', {
  model: 'Signup',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string(), email: z.string() }),
  input: z.object({
    name: z.string().min(2, 'Name is too short'),
    team: z.string().nullish(),
    email: z.email('Enter a valid email'),
  }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: {
    schema: [
      {
        type: 'wizard',
        steps: [
          {
            label: 'Profile',
            schema: [
              { type: 'text', name: 'name' },
              // A rule (not zod) the step must check before moving on.
              { type: 'text', name: 'team', required: ({ get }) => get('name') === 'Ada' },
            ],
          },
          { label: 'Contact', schema: [{ type: 'email', name: 'email' }] },
        ],
      },
    ],
  },
});

const server = setupServer();
beforeAll(() => server.listen({ onUnhandledFrame: 'error' }));
afterEach(() => {
  server.resetHandlers();
  router.go.mockReset();
});
afterAll(() => server.close());

function renderRoute(slug: string[]) {
  router.pathname = `/admin/${slug.join('/')}`;
  return render(
    <ThemeProvider attribute="class">
      <FilaPanel apiUrl={API} resources={[tickets, signups]} queryClient={createFilaQueryClient()}>
        <FilaView slug={slug} />
      </FilaPanel>
    </ThemeProvider>,
  );
}

describe('ResourceForm with form.schema layouts', () => {
  it('submits fields of an inactive tab and reveals the tab of a client error', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/tickets`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 1, ...(posted as object) }, { status: 201 });
      }),
    );
    renderRoute(['tickets', 'create']);

    await user.click(await screen.findByRole('tab', { name: 'Notes' }));
    await user.type(screen.getByRole('textbox', { name: 'Notes' }), 'Call back tomorrow');
    // Submitting from the Notes tab: the invalid title lives in the inactive General tab.
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const generalTab = screen.getByRole('tab', { name: /General/ });
    await waitFor(() => expect(generalTab.getAttribute('aria-selected')).toBe('true'));
    expect(await screen.findByText('Title is too short')).toBeTruthy();
    expect(within(generalTab).getByLabelText('1 error')).toBeTruthy();

    await user.type(screen.getByLabelText('Title'), 'Printer on fire');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() => expect(posted).toBeDefined());
    expect(posted).toEqual({
      title: 'Printer on fire',
      priority: 'low',
      escalated: false,
      // Not writable (hidden): not sent, as the server would drop it (§14.2).
      notes: 'Call back tomorrow',
    });
  });

  it('keeps the fields of an inactive tab mounted (registered and validated)', async () => {
    const { container } = renderRoute(['tickets', 'create']);
    await screen.findByRole('tab', { name: 'Notes' });
    expect(container.querySelector('textarea[name="notes"]')).not.toBeNull();
  });

  it('a field hidden after an invalid value does not block Create (WP2.3 review I3)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/tickets`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 4, ...(posted as object) }, { status: 201 });
      }),
    );
    renderRoute(['tickets', 'create']);

    await user.type(await screen.findByLabelText('Title'), 'Leaky roof');
    await user.click(screen.getByRole('switch', { name: 'Escalated' }));
    await user.type(await screen.findByLabelText(/Escalation reason/), 'ab');
    await user.click(screen.getByRole('switch', { name: 'Escalated' }));
    expect(screen.queryByLabelText(/Escalation reason/)).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(posted).toEqual({
        title: 'Leaky roof',
        priority: 'low',
        escalated: false,
        notes: null,
      }),
    );
    expect(screen.queryByText('Reason is too short')).toBeNull();
  });

  it('shows a server error of a hidden field in the banner, not as a highlighted field', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    server.use(
      http.post(`${API}/tickets`, () =>
        HttpResponse.json(
          {
            statusCode: 422,
            code: 'validation',
            message: 'Validation failed',
            errors: { escalationReason: ['Needed by the server'] },
          },
          { status: 422 },
        ),
      ),
    );
    renderRoute(['tickets', 'create']);

    await user.type(await screen.findByLabelText('Title'), 'Broken window');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    const banner = await screen.findByRole('alert');
    expect(banner.textContent).toContain('Escalation reason: Needed by the server');
    expect(screen.queryByLabelText(/Escalation reason/)).toBeNull();
  });

  it('PATCHes a dirty field of an inactive tab in edit', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let patched: unknown;
    const record = {
      id: 7,
      title: 'Broken chair',
      priority: 'low',
      escalated: false,
      escalationReason: null,
      notes: null,
    };
    server.use(
      http.get(`${API}/tickets/7`, () => HttpResponse.json(record)),
      http.patch(`${API}/tickets/7`, async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...record, ...(patched as object) });
      }),
    );
    renderRoute(['tickets', '7', 'edit']);

    await user.click(await screen.findByRole('tab', { name: 'Notes' }));
    await user.type(await screen.findByRole('textbox', { name: 'Notes' }), 'Replaced the leg');
    await user.click(screen.getByRole('tab', { name: 'General' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual({ notes: 'Replaced the leg' }));
  });

  it('shows sections and required state from closures resolved at the fixed point', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/tickets`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 2, ...(posted as object) }, { status: 201 });
      }),
    );
    renderRoute(['tickets', 'create']);

    expect(await screen.findByRole('region', { name: 'Basics' })).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'Escalation' })).toBeNull();
    expect(screen.queryByLabelText(/Escalation reason/)).toBeNull();

    await user.click(screen.getByRole('switch', { name: 'Escalated' }));
    expect(await screen.findByRole('region', { name: 'Escalation' })).toBeTruthy();

    // `required` closure: high priority makes the reason mandatory (client-side check).
    await user.type(screen.getByLabelText('Title'), 'Server down');
    await user.click(screen.getByRole('combobox', { name: 'Priority' }));
    await user.click(await screen.findByRole('option', { name: 'High' }));
    await user.click(screen.getByRole('button', { name: 'Create' }));
    expect(await screen.findByText('Required')).toBeTruthy();
    expect(posted).toBeUndefined();

    await user.type(screen.getByLabelText(/Escalation reason/), 'Customer facing');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(posted).toEqual({
        title: 'Server down',
        priority: 'high',
        escalated: true,
        escalationReason: 'Customer facing',
        notes: null,
      }),
    );
  });

  it('does not advance a wizard past an invalid step and submits the whole form at the end', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let posted: unknown;
    server.use(
      http.post(`${API}/signups`, async ({ request }) => {
        posted = await request.json();
        return HttpResponse.json({ id: 3, ...(posted as object) }, { status: 201 });
      }),
    );
    const { container } = renderRoute(['signups', 'create']);

    const steps = await screen.findByRole('navigation', { name: 'Steps' });
    const profileStep = within(steps).getByRole('button', { name: /Profile/ });
    expect(profileStep.getAttribute('aria-current')).toBe('step');
    expect(screen.queryByRole('button', { name: 'Create' })).toBeNull();
    // Inactive wizard steps stay mounted (`keepMounted`) so RHF retains every step's value (N4).
    expect(container.querySelector('input[name="email"]')).not.toBeNull();

    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Name is too short')).toBeTruthy();
    expect(profileStep.getAttribute('aria-current')).toBe('step');
    expect(screen.queryByRole('textbox', { name: 'Email' })).toBeNull();

    await user.type(screen.getByLabelText('Name'), 'Grace');
    // Enter on a non-final step advances instead of submitting.
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(
        within(steps)
          .getByRole('button', { name: /Contact/ })
          .getAttribute('aria-current'),
      ).toBe('step'),
    );
    // Advanced without validating the whole form: the next step starts clean (WP2.3 review N4).
    expect(screen.getByRole('textbox', { name: 'Email' }).getAttribute('aria-invalid')).toBeNull();
    expect(posted).toBeUndefined();

    await user.type(screen.getByLabelText('Email'), 'grace@example.org');
    await user.click(screen.getByRole('button', { name: 'Create' }));
    await waitFor(() =>
      expect(posted).toEqual({ name: 'Grace', team: null, email: 'grace@example.org' }),
    );
  });

  it('checks a dynamic required rule of the step before moving on', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    renderRoute(['signups', 'create']);
    const steps = await screen.findByRole('navigation', { name: 'Steps' });

    await user.type(screen.getByLabelText('Name'), 'Ada');
    const team = screen.getByRole('textbox', { name: 'Team' });
    expect(team.getAttribute('aria-required')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Required')).toBeTruthy();
    expect(
      within(steps)
        .getByRole('button', { name: /Profile/ })
        .getAttribute('aria-current'),
    ).toBe('step');

    await user.type(team, 'Analytical engines');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() =>
      expect(
        within(steps)
          .getByRole('button', { name: /Contact/ })
          .getAttribute('aria-current'),
      ).toBe('step'),
    );
  });

  it('in edit, Enter on any step saves (Next is not the default button, WP2.3 review N3)', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let patched: unknown;
    const record = { id: 6, name: 'Grace', team: null, email: 'grace@example.org' };
    server.use(
      http.get(`${API}/signups/6`, () => HttpResponse.json(record)),
      http.patch(`${API}/signups/6`, async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...record, ...(patched as object) });
      }),
    );
    renderRoute(['signups', '6', 'edit']);

    const name = await screen.findByDisplayValue('Grace');
    await user.clear(name);
    await user.type(name, 'Grace Hopper{Enter}');
    await waitFor(() => expect(patched).toEqual({ name: 'Grace Hopper' }));
  });

  it('in edit, every wizard step is reachable and Save is available on each step', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    let patched: unknown;
    const record = { id: 5, name: 'Grace', team: null, email: 'grace@example.org' };
    server.use(
      http.get(`${API}/signups/5`, () => HttpResponse.json(record)),
      http.patch(`${API}/signups/5`, async ({ request }) => {
        patched = await request.json();
        return HttpResponse.json({ ...record, ...(patched as object) });
      }),
    );
    renderRoute(['signups', '5', 'edit']);

    const steps = await screen.findByRole('navigation', { name: 'Steps' });
    await screen.findByDisplayValue('Grace');
    expect(screen.getByRole('button', { name: 'Save' })).toBeTruthy();
    await user.click(within(steps).getByRole('button', { name: /Contact/ }));
    const email = await screen.findByRole('textbox', { name: 'Email' });
    await user.clear(email);
    await user.type(email, 'grace@navy.mil');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patched).toEqual({ email: 'grace@navy.mil' }));
  });
});
