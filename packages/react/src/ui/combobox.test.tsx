// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
} from '../index.ts';

type Status = { value: string; label: string };
const statuses: Status[] = [
  { value: 'pending', label: 'Pending' },
  { value: 'paid', label: 'Paid' },
  { value: 'shipped', label: 'Shipped' },
];

function StatusCombobox({
  onValueChange,
  showClear,
  defaultValue,
}: {
  onValueChange?: (value: Status | null) => void;
  showClear?: boolean;
  defaultValue?: Status;
}) {
  return (
    <Combobox
      items={statuses}
      itemToStringLabel={(item: Status) => item.label}
      onValueChange={onValueChange}
      defaultValue={defaultValue}
    >
      <ComboboxInput
        aria-label="Status"
        showClear={showClear}
        triggerLabel="Mostrar opciones"
        clearLabel="Borrar"
      />
      <ComboboxContent>
        <ComboboxEmpty>No status found.</ComboboxEmpty>
        <ComboboxList>
          {(item: Status) => (
            <ComboboxItem key={item.value} value={item}>
              {item.label}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}

const highlighted = () =>
  screen
    .queryAllByRole('option')
    .filter((o) => o.hasAttribute('data-highlighted'))
    .map((o) => o.textContent);

describe('Combobox keyboard', () => {
  it('opens with ArrowDown, moves the highlight with the arrows and selects with Enter', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(<StatusCombobox onValueChange={onValueChange} />);
    const input = screen.getByRole('combobox', { name: 'Status' });

    await user.click(input);
    await user.keyboard('{ArrowDown}');
    const listbox = await screen.findByRole('listbox');
    expect(within(listbox).getAllByRole('option')).toHaveLength(3);
    await waitFor(() => expect(highlighted()).toEqual(['Pending']));
    expect(input.getAttribute('aria-activedescendant')).toBe(
      within(listbox).getByRole('option', { name: 'Pending' }).id,
    );

    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(highlighted()).toEqual(['Paid']));
    await user.keyboard('{ArrowUp}');
    await waitFor(() => expect(highlighted()).toEqual(['Pending']));
    await user.keyboard('{ArrowDown}{Enter}');

    expect(onValueChange).toHaveBeenLastCalledWith(statuses[1], expect.anything());
    expect((input as HTMLInputElement).value).toBe('Paid');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
  });

  it('filters while typing, highlights the match and Escape closes without selecting', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(<StatusCombobox onValueChange={onValueChange} />);
    const input = screen.getByRole('combobox', { name: 'Status' });

    await user.type(input, 'sh');
    const listbox = await screen.findByRole('listbox');
    await waitFor(() =>
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Shipped']),
    );
    await user.keyboard('{ArrowDown}');
    await waitFor(() => expect(highlighted()).toEqual(['Shipped']));

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull());
    expect(onValueChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);
  });

  it('names the trigger and clear buttons (i18n props) and clears the value', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(<StatusCombobox showClear defaultValue={statuses[2]} onValueChange={onValueChange} />);
    expect(screen.getByRole('button', { name: 'Mostrar opciones' })).toBeTruthy();
    const input = screen.getByRole('combobox', { name: 'Status' }) as HTMLInputElement;
    expect(input.value).toBe('Shipped');

    await user.click(screen.getByRole('button', { name: 'Borrar' }));
    expect(onValueChange).toHaveBeenLastCalledWith(null, expect.anything());
    expect(input.value).toBe('');
  });

  it('names the chip remove button (removeLabel) and passes axe', async () => {
    const { container } = render(
      <Combobox multiple defaultValue={['Apple', 'Pear']}>
        <ComboboxChips>
          <ComboboxChip removeLabel="Quitar">Apple</ComboboxChip>
          <ComboboxChip>Pear</ComboboxChip>
        </ComboboxChips>
      </Combobox>,
    );
    expect(screen.getByRole('button', { name: 'Quitar' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Remove' })).toBeTruthy();
    const results = await axe.run(container as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});
