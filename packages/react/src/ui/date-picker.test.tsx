// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { DatePicker, DateRangePicker } from '../index.ts';

const format = (date: Date) => date.toISOString().slice(0, 10);
// Noon, so the ISO date is the same day in any test timezone.
const day = (d: number) => new Date(2026, 11, d, 12);

function Controlled() {
  const [value, setValue] = useState<Date | undefined>(day(1));
  return (
    <>
      <DatePicker
        aria-label="When"
        value={value ?? null}
        onValueChange={setValue}
        formatDate={format}
      />
      <output data-testid="value">{value ? format(value) : 'none'}</output>
    </>
  );
}

describe('DatePicker', () => {
  it('opens a calendar, selects a day, reports it and closes', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(
      <DatePicker
        aria-label="Due date"
        defaultValue={day(4)}
        formatDate={format}
        onValueChange={onValueChange}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Due date' });
    expect(trigger.textContent).toContain('2026-12-04');

    await user.click(trigger);
    const grid = await screen.findByRole('grid');
    expect(grid).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /December 10th, 2026/ }));

    expect(onValueChange).toHaveBeenCalledOnce();
    expect(format(onValueChange.mock.calls[0]?.[0] as Date)).toBe('2026-12-10');
    expect(trigger.textContent).toContain('2026-12-10');
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('shows the placeholder when controlled with null', () => {
    render(<DatePicker aria-label="Due date" value={null} placeholder="No date" />);
    const trigger = screen.getByRole('button', { name: 'Due date' });
    expect(trigger.textContent).toContain('No date');
    expect(trigger.hasAttribute('data-empty')).toBe(true);
  });

  it('works controlled', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Controlled />);
    await user.click(screen.getByRole('button', { name: 'When' }));
    await user.click(await screen.findByRole('button', { name: /December 2nd, 2026/ }));
    expect(screen.getByTestId('value').textContent).toBe('2026-12-02');
  });
});

describe('DateRangePicker', () => {
  it('selects a range across two clicks', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(
      <DateRangePicker
        aria-label="Created between"
        defaultValue={{ from: day(1), to: undefined }}
        numberOfMonths={1}
        formatDate={format}
        onValueChange={onValueChange}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Created between' });
    await user.click(trigger);
    await user.click(await screen.findByRole('button', { name: /December 8th, 2026/ }));
    const last = onValueChange.mock.calls.at(-1)?.[0] as { from: Date; to: Date };
    expect(format(last.from)).toBe('2026-12-01');
    expect(format(last.to)).toBe('2026-12-08');
    expect(trigger.textContent).toContain('2026-12-01 – 2026-12-08');
  });
});
