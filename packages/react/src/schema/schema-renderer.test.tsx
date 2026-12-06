// @vitest-environment jsdom
import type { AnyValues, FormContext, FormField, FormRootNode } from '@fila-ts/core';
import { render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { closureNodeVisibility, formNodeVisibility, resolveClientFormState } from './form-state.ts';
import { SchemaRenderer } from './schema-renderer.tsx';

interface DemoLeaf {
  readonly type: 'leaf';
  readonly name: string;
  readonly label: string;
  readonly columnSpan?:
    | number
    | 'full'
    | Readonly<Partial<Record<'default' | 'md', number | 'full'>>>;
}

interface DemoContext {
  readonly flags: Record<string, boolean>;
}

const leaf = (name: string, label = name, columnSpan?: DemoLeaf['columnSpan']): DemoLeaf => ({
  type: 'leaf',
  name,
  label,
  ...(columnSpan !== undefined ? { columnSpan } : {}),
});

const renderDemoLeaf = (item: DemoLeaf) => (
  <label className="flex flex-col gap-1">
    <span>{item.label}</span>
    <input name={item.name} defaultValue="" />
  </label>
);

describe('SchemaRenderer', () => {
  it('renders sections: titled, plain card, aside, and collapsible/collapsed with auto-reveal', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'section',
        key: 'titled',
        heading: 'General',
        description: 'Basic details',
        icon: 'shopping-cart',
        columns: { default: 1, md: 2 },
        schema: [leaf('a', 'Field A'), leaf('b', 'Field B', 'full')],
      },
      {
        type: 'section',
        key: 'plain',
        schema: [leaf('plainField', 'Plain field')],
      },
      {
        type: 'section',
        key: 'asideSec',
        heading: 'Aside section',
        description: 'Side description',
        aside: true,
        schema: [leaf('asideField', 'Aside field')],
      },
      {
        type: 'section',
        key: 'collapsedSec',
        heading: 'Advanced',
        collapsed: true,
        schema: [leaf('secret', 'Secret field')],
      },
    ];

    const { rerender, container } = render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        keepMounted
      />,
    );

    expect(screen.getByText('General')).toBeTruthy();
    expect(screen.getByText('Basic details')).toBeTruthy();
    expect(screen.getByLabelText('Field A')).toBeTruthy();
    expect(screen.getByLabelText('Field B').closest('.col-span-full')).toBeTruthy();
    expect(screen.getByLabelText('Plain field')).toBeTruthy();

    // Aside section renders with data-aside
    expect(container.querySelector('[data-slot="schema-section"][data-aside="true"]')).toBeTruthy();
    expect(screen.getByText('Aside section')).toBeTruthy();
    expect(screen.getByText('Side description')).toBeTruthy();

    // Collapsed section starts closed, keeps field mounted in DOM (hidden), and opens on click
    const secretInput = container.querySelector('input[name="secret"]');
    expect(secretInput).toBeTruthy();
    expect(secretInput?.closest('[hidden]')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await waitFor(() => {
      expect(container.querySelector('input[name="secret"]')?.closest('[hidden]')).toBeNull();
    });

    // Collapse again, then trigger auto-reveal for `secret`
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await waitFor(() => {
      expect(container.querySelector('input[name="secret"]')?.closest('[hidden]')).toBeTruthy();
    });

    rerender(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        revealLeaf={{ id: 'secret', seq: 1 }}
        keepMounted
      />,
    );
    await waitFor(() => {
      expect(container.querySelector('input[name="secret"]')?.closest('[hidden]')).toBeNull();
    });

    const a11y = await axe.run(container);
    expect(a11y.violations).toEqual([]);
  });

  it('renders responsive grid and semantic fieldset with columnSpan', async () => {
    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'grid',
        key: 'top-grid',
        columns: { default: 1, md: 3 },
        schema: [
          leaf('first', 'First', 1),
          leaf('wide', 'Wide', { default: 'full', md: 2 }),
          {
            type: 'fieldset',
            key: 'address',
            label: 'Shipping address',
            columns: 2,
            columnSpan: 'full',
            schema: [leaf('city', 'City'), leaf('zip', 'Postal code')],
          },
        ],
      },
    ];

    const { container } = render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
      />,
    );

    const grid = container.querySelector('[data-slot="schema-grid"]');
    expect(grid?.className).toContain('grid-cols-1');
    expect(grid?.className).toContain('md:grid-cols-3');

    const wideWrap = screen.getByLabelText('Wide').closest('.md\\:col-span-2');
    expect(wideWrap?.className).toContain('col-span-full');

    const group = screen.getByRole('group', { name: 'Shipping address' });
    expect(group.tagName).toBe('FIELDSET');
    expect(group.closest('.col-span-full')).toBeTruthy();

    const a11y = await axe.run(container);
    expect(a11y.violations).toEqual([]);
  });

  it('renders tabs with keepMounted, error counts, dynamic visibility, and auto-reveal', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'tabs',
        key: 'main-tabs',
        tabs: [
          {
            key: 'general',
            label: 'General',
            icon: 'receipt',
            schema: [leaf('title', 'Title')],
          },
          {
            key: 'notes',
            label: 'Notes',
            visible: (ctx) => ctx.flags.showNotes !== false,
            schema: [leaf('notes', 'Notes field')],
          },
        ],
      },
    ];

    const { rerender, container } = render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: { showNotes: true } })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        errorLeafIds={new Set(['notes'])}
        keepMounted
      />,
    );

    // Tab 1 active; Tab 2 still mounted (hidden) and shows 1 error badge
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');
    const notesTab = screen.getByRole('tab', { name: /Notes/ });
    expect(notesTab.getAttribute('aria-selected')).toBe('false');
    expect(notesTab.textContent).toContain('1');
    const notesInput = container.querySelector('input[name="notes"]') as HTMLInputElement;
    expect(notesInput).toBeTruthy();
    expect(notesInput.closest('[hidden]')).toBeTruthy();

    // Switch to Notes tab, edit input, switch back — value stays mounted
    await user.click(notesTab);
    expect(notesTab.getAttribute('aria-selected')).toBe('true');
    await user.type(notesInput, 'Keep me');
    await user.click(screen.getByRole('tab', { name: 'General' }));
    expect((container.querySelector('input[name="notes"]') as HTMLInputElement).value).toBe(
      'Keep me',
    );

    // revealLeaf switches back to Notes tab
    rerender(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: { showNotes: true } })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        errorLeafIds={new Set(['notes'])}
        revealLeaf={{ id: 'notes', seq: 1 }}
        keepMounted
      />,
    );
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Notes/ }).getAttribute('aria-selected')).toBe('true');
    });

    // Hiding the currently active tab falls back to the first visible tab
    rerender(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: { showNotes: false } })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        keepMounted
      />,
    );
    expect(screen.queryByRole('tab', { name: /Notes/ })).toBeNull();
    expect(screen.getByRole('tab', { name: 'General' }).getAttribute('aria-selected')).toBe('true');

    const a11y = await axe.run(container);
    expect(a11y.violations).toEqual([]);
  });

  it('renders wizard with per-step validation, back navigation, skippable, and keepMounted', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const validateStep = vi.fn(async (leaves: readonly DemoLeaf[]) => {
      return !leaves.some((l) => l.name === 'step1Field' && blockStep1);
    });
    let blockStep1 = true;

    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'wizard',
        key: 'checkout',
        steps: [
          {
            key: 'step1',
            label: 'Customer',
            description: 'Who is ordering',
            schema: [leaf('step1Field', 'Customer name')],
          },
          {
            key: 'step2',
            label: 'Payment',
            schema: [leaf('step2Field', 'Amount')],
          },
          {
            key: 'step3',
            label: 'Confirm',
            schema: [leaf('step3Field', 'Reference')],
          },
        ],
      },
    ];

    const { container } = render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        getLeafId={(l) => l.name}
        keepMounted
        wizard={{
          validateStep,
          submitAction: <button type="submit">Finish</button>,
          cancelAction: <button type="button">Cancel</button>,
        }}
      />,
    );

    // Step 1 active, Step 3 stepper button disabled when not skippable
    expect(screen.getByRole('button', { name: /Customer/ }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect((screen.getByRole('button', { name: /Confirm/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finish' })).toBeNull();

    // Clicking Next while step 1 is invalid keeps user on Step 1
    await user.click(screen.getByRole('button', { name: 'Next' }));
    expect(validateStep).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: /Customer/ }).getAttribute('aria-current')).toBe(
      'step',
    );

    // Type value in Step 1, make step 1 valid, advance to Step 2
    await user.type(screen.getByLabelText('Customer name'), 'Ada');
    blockStep1 = false;
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Payment/ }).getAttribute('aria-current')).toBe(
        'step',
      );
    });

    // Step 1 value stays mounted in DOM
    expect((container.querySelector('input[name="step1Field"]') as HTMLInputElement).value).toBe(
      'Ada',
    );

    // Advance to Step 3: submitAction appears instead of Next
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Confirm/ }).getAttribute('aria-current')).toBe(
        'step',
      );
    });
    expect(screen.getByRole('button', { name: 'Finish' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();

    // Clicking Previous goes back without validating
    const callsBeforeBack = validateStep.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Previous' }));
    expect(screen.getByRole('button', { name: /Payment/ }).getAttribute('aria-current')).toBe(
      'step',
    );
    expect(validateStep).toHaveBeenCalledTimes(callsBeforeBack);

    const a11y = await axe.run(container);
    expect(a11y.violations).toEqual([]);
  });

  it('allows jumping directly to any step when skippable is true', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const validateStep = vi.fn(() => false);
    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'wizard',
        skippable: true,
        steps: [
          { key: 's1', label: 'One', schema: [leaf('a', 'A')] },
          { key: 's2', label: 'Two', schema: [leaf('b', 'B')] },
          { key: 's3', label: 'Three', schema: [leaf('c', 'C')] },
        ],
      },
    ];

    render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
        wizard={{ validateStep, submitAction: <button type="submit">Done</button> }}
      />,
    );

    await user.click(screen.getByRole('button', { name: /Three/ }));
    expect(screen.getByRole('button', { name: /Three/ }).getAttribute('aria-current')).toBe('step');
    expect(screen.getByRole('button', { name: 'Done' })).toBeTruthy();
    expect(validateStep).not.toHaveBeenCalled();
  });

  it('hides layout nodes when visible returns false or throws (fail closed)', () => {
    const nodes: FormRootNode<DemoLeaf, DemoContext>[] = [
      {
        type: 'section',
        heading: 'Visible section',
        visible: true,
        schema: [leaf('ok', 'OK')],
      },
      {
        type: 'section',
        heading: 'Hidden section',
        visible: false,
        schema: [leaf('no', 'No')],
      },
      {
        type: 'section',
        heading: 'Throwing section',
        visible: () => {
          throw new Error('boom');
        },
        schema: [leaf('boom', 'Boom')],
      },
    ];

    render(
      <SchemaRenderer
        nodes={nodes}
        isNodeVisible={closureNodeVisibility({ flags: {} })}
        renderLeaf={renderDemoLeaf}
        getLeafKey={(l) => l.name}
      />,
    );

    expect(screen.getByText('Visible section')).toBeTruthy();
    expect(screen.queryByText('Hidden section')).toBeNull();
    expect(screen.queryByText('Throwing section')).toBeNull();
  });
});

describe('resolveClientFormState', () => {
  it('uses fixed-point resolveFormState so forged values on non-writable fields do not unlock dependent sections or fields', () => {
    const schema = z.object({
      role: z.enum(['editor', 'admin']).default('editor'),
      secret: z.string().optional(),
    });
    const nodes: FormRootNode<FormField, FormContext<AnyValues, AnyValues>>[] = [
      {
        type: 'select',
        name: 'role',
        disabled: true,
      },
      {
        type: 'section',
        key: 'admin-only',
        heading: 'Admin only',
        visible: ({ get }) => get('role') === 'admin',
        schema: [{ type: 'text', name: 'secret' }],
      },
    ];

    // Client tries to pass `role: 'admin'`, but `role` is disabled (non-writable).
    // Fixed point reverts `role` to its schema default ('editor') on create, so the dependent
    // section AND its field stay hidden (matches server `applyFormRules`).
    const resolved = resolveClientFormState(nodes, {
      operation: 'create',
      values: { role: 'admin', secret: 'leaked' },
      schema,
    });

    expect(resolved.byName.get('role')?.writable).toBe(false);
    expect(resolved.byName.get('secret')?.visible).toBe(false);
    const adminSection = nodes[1];
    if (adminSection === undefined || !('schema' in adminSection)) throw new Error('fixture');
    const visibility = formNodeVisibility(resolved);
    expect(visibility(adminSection, [{ type: 'text', name: 'secret' }])).toBe(false);

    // On edit, the fixed point reverts `role` to the stored `record.role`.
    const onEdit = resolveClientFormState(nodes, {
      operation: 'edit',
      values: { role: 'admin', secret: 'x' },
      record: { role: 'editor', secret: null },
    });
    expect(onEdit.byName.get('secret')?.visible).toBe(false);

    // A real admin value (writable role) opens the section.
    const writable = resolveClientFormState([{ type: 'select', name: 'role' }, ...nodes.slice(1)], {
      operation: 'create',
      values: { role: 'admin' },
      schema,
    });
    expect(formNodeVisibility(writable)(adminSection, [{ type: 'text', name: 'secret' }])).toBe(
      true,
    );
  });
});
