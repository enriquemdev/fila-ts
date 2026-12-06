// @vitest-environment jsdom
import { MAX_DATE, MIN_DATE } from '@fila-ts/core';
import { act, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { createRef, useState } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { type DateOnly, type DateOnlyRange, DatePicker, DateRangePicker } from '../index.ts';

// One timezone west of UTC and one east of it: a local-midnight `Date` serialized with
// `toISOString()` lands on the previous day in Tokyo, and `new Date('YYYY-MM-DD')` shows the
// previous day in Managua. Node applies `process.env.TZ` changes at runtime.
const TIMEZONES = [
  ['America/Managua', 360],
  ['Asia/Tokyo', -540],
] as const;

/** Runs the enclosing suite in `timeZone` and restores the previous TZ afterwards. */
function inTimeZone(timeZone: string) {
  let previous: string | undefined;
  beforeAll(() => {
    previous = process.env.TZ;
    process.env.TZ = timeZone;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  });
}

function Controlled({ initial }: { initial: DateOnly | null }) {
  const [value, setValue] = useState<DateOnly | null>(initial);
  return (
    <>
      <DatePicker aria-label="When" value={value} onValueChange={setValue} />
      <output data-testid="value">{value ?? 'none'}</output>
    </>
  );
}

describe.each(TIMEZONES)('date pickers in %s', (timeZone, offset) => {
  inTimeZone(timeZone);

  it('really runs in that timezone', () => {
    expect(new Date(2026, 11, 4).getTimezoneOffset()).toBe(offset);
  });

  describe('DatePicker', () => {
    it('shows the value’s day, opens on it, and reports the picked day as YYYY-MM-DD', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onValueChange = vi.fn();
      render(
        <DatePicker
          aria-label="Due date"
          defaultValue="2026-12-04"
          onValueChange={onValueChange}
        />,
      );
      const trigger = screen.getByRole('button', { name: 'Due date' });
      expect(trigger.textContent).toBe('Dec 4, 2026');

      await user.click(trigger);
      const selected = await screen.findByRole('button', { name: /December 4th, 2026/ });
      expect(selected.closest('[aria-selected="true"]')).not.toBeNull();
      await user.click(screen.getByRole('button', { name: /December 10th, 2026/ }));

      expect(onValueChange).toHaveBeenCalledExactlyOnceWith('2026-12-10');
      expect(trigger.textContent).toBe('Dec 10, 2026');
      // Closing is async (Base UI unmounts the popup after its exit transition): under load the
      // grid is still there right after the click, so wait for it instead of asserting at once.
      await vi.waitFor(() => expect(screen.queryByRole('grid')).toBeNull());
    });

    it('works controlled, and clicking the selected day clears it to null', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      render(<Controlled initial="2026-12-01" />);
      await user.click(screen.getByRole('button', { name: 'When' }));
      await user.click(await screen.findByRole('button', { name: /December 2nd, 2026/ }));
      expect(screen.getByTestId('value').textContent).toBe('2026-12-02');

      await user.click(screen.getByRole('button', { name: 'When' }));
      await user.click(await screen.findByRole('button', { name: /December 2nd, 2026/ }));
      expect(screen.getByTestId('value').textContent).toBe('none');
      expect(screen.getByRole('button', { name: 'When' }).textContent).toBe('Pick a date');
    });

    it('shows the placeholder for null and for invalid or out-of-range strings', () => {
      render(
        <>
          <DatePicker aria-label="a" value={null} placeholder="No date" />
          <DatePicker aria-label="b" value="2026-02-30" placeholder="No date" />
          <DatePicker aria-label="c" value="2026-12-04T00:00:00Z" placeholder="No date" />
          <DatePicker aria-label="d" value="0000-12-31" placeholder="No date" />
        </>,
      );
      for (const name of ['a', 'b', 'c', 'd']) {
        const trigger = screen.getByRole('button', { name });
        expect(trigger.textContent).toBe('No date');
        expect(trigger.hasAttribute('data-empty')).toBe(true);
      }
    });

    it('labels the protocol bounds MIN_DATE and MAX_DATE on their own day', () => {
      render(
        <>
          <DatePicker aria-label="min" value={MIN_DATE} />
          <DatePicker aria-label="max" value={MAX_DATE} />
        </>,
      );
      expect(screen.getByRole('button', { name: 'min' }).textContent).toBe('Jan 1, 1');
      expect(screen.getByRole('button', { name: 'max' }).textContent).toBe('Dec 31, 9999');
    });

    it('moves focus with the arrow keys and picks the focused day with Enter', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onValueChange = vi.fn();
      render(
        <DatePicker aria-label="Keys" defaultValue="2026-12-10" onValueChange={onValueChange} />,
      );
      await user.click(screen.getByRole('button', { name: 'Keys' }));
      const start = await screen.findByRole('button', { name: /December 10th, 2026/ });
      act(() => start.focus());
      await user.keyboard('{ArrowRight}');
      const next = screen.getByRole('button', { name: /December 11th, 2026/ });
      await vi.waitFor(() => expect(document.activeElement).toBe(next));
      await user.keyboard('{Enter}');
      expect(onValueChange).toHaveBeenCalledExactlyOnceWith('2026-12-11');
    });

    it('disables the days outside minDate/maxDate', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onValueChange = vi.fn();
      render(
        <DatePicker
          aria-label="Ship on"
          defaultValue="2026-12-10"
          minDate="2026-12-03"
          maxDate="2026-12-20"
          onValueChange={onValueChange}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Ship on' }));
      const day = (n: string) =>
        screen.getByRole('button', { name: new RegExp(`December ${n}, 2026`) });
      await screen.findByRole('grid');
      expect(day('2nd').hasAttribute('disabled')).toBe(true);
      expect(day('3rd').hasAttribute('disabled')).toBe(false);
      expect(day('20th').hasAttribute('disabled')).toBe(false);
      expect(day('21st').hasAttribute('disabled')).toBe(true);
      await user.click(day('2nd'));
      expect(onValueChange).not.toHaveBeenCalled();
    });

    it('forwards ref and onBlur to the trigger and posts the value through `name`', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const ref = createRef<HTMLButtonElement>();
      const onBlur = vi.fn();
      const { container } = render(
        <form>
          <DatePicker
            aria-label="Due"
            name="due"
            defaultValue="2026-12-04"
            ref={ref}
            onBlur={onBlur}
          />
          <input aria-label="next" />
        </form>,
      );
      expect(ref.current).toBe(screen.getByRole('button', { name: 'Due' }));
      expect(container.querySelector<HTMLInputElement>('input[name="due"]')?.value).toBe(
        '2026-12-04',
      );
      ref.current?.focus();
      await user.tab();
      expect(onBlur).toHaveBeenCalled();
    });
  });

  describe('DateRangePicker', () => {
    it('reports { from } after one click and { from, to } after two', async () => {
      const user = userEvent.setup({ pointerEventsCheck: 0 });
      const onValueChange = vi.fn<(range: DateOnlyRange | null) => void>();
      render(
        <DateRangePicker
          aria-label="Created between"
          defaultValue={{ from: '2026-12-01' }}
          numberOfMonths={1}
          onValueChange={onValueChange}
        />,
      );
      const trigger = screen.getByRole('button', { name: 'Created between' });
      expect(trigger.textContent).toBe('Dec 1, 2026');
      await user.click(trigger);
      await user.click(await screen.findByRole('button', { name: /December 8th, 2026/ }));
      expect(onValueChange).toHaveBeenLastCalledWith({ from: '2026-12-01', to: '2026-12-08' });
      expect(trigger.textContent).toBe('Dec 1, 2026 – Dec 8, 2026');
    });

    it('shows a controlled range and the placeholder for null', () => {
      render(
        <>
          <DateRangePicker aria-label="r" value={{ from: '2026-12-01', to: '2026-12-31' }} />
          <DateRangePicker aria-label="e" value={null} placeholder="Any date" />
        </>,
      );
      expect(screen.getByRole('button', { name: 'r' }).textContent).toBe(
        'Dec 1, 2026 – Dec 31, 2026',
      );
      expect(screen.getByRole('button', { name: 'e' }).textContent).toBe('Any date');
    });
  });
});

describe('server render, then hydrate in another timezone', () => {
  // The SSR scenario of review I6: the server (one TZ) and the browser (another) must print the
  // same label, or React reports a hydration mismatch.
  inTimeZone('UTC');

  it.each([
    ['Asia/Tokyo', 'America/Managua'],
    ['America/Managua', 'Asia/Tokyo'],
  ])('server in %s, browser in %s: same markup, no hydration error', async (server, browser) => {
    const ui = (
      <div>
        <DatePicker aria-label="Due" value="2026-12-04" />
        <DateRangePicker aria-label="Range" value={{ from: '2026-12-01', to: '2026-12-04' }} />
      </div>
    );
    process.env.TZ = server;
    const html = renderToString(ui);
    expect(html).toContain('Dec 4, 2026');
    expect(html).toContain('Dec 1, 2026 – Dec 4, 2026');

    process.env.TZ = browser;
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const recoverable: unknown[] = [];
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const root = await act(async () =>
        hydrateRoot(container, ui, { onRecoverableError: (error) => recoverable.push(error) }),
      );
      expect(recoverable).toEqual([]);
      expect(consoleError).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Due' }).textContent).toBe('Dec 4, 2026');
      act(() => root.unmount());
    } finally {
      consoleError.mockRestore();
      container.remove();
    }
  });
});

describe('hardening (WP1.4c review)', () => {
  inTimeZone('UTC');
  const rangeLabel = (name: string) => screen.getByRole('button', { name }).textContent;

  it('I1: prints a range from the strings, so a day a timezone skipped keeps its label', async () => {
    const ui = (
      <DateRangePicker aria-label="Range" value={{ from: '1994-12-31', to: '1995-01-05' }} />
    );
    process.env.TZ = 'UTC';
    const html = renderToString(ui);
    expect(html).toContain('Dec 31, 1994 – Jan 5, 1995');

    process.env.TZ = 'Pacific/Kiritimati';
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const recoverable: unknown[] = [];
    try {
      const root = await act(async () =>
        hydrateRoot(container, ui, { onRecoverableError: (error) => recoverable.push(error) }),
      );
      expect(recoverable).toEqual([]);
      expect(rangeLabel('Range')).toBe('Dec 31, 1994 – Jan 5, 1995');
      act(() => root.unmount());
    } finally {
      container.remove();
      process.env.TZ = 'UTC';
    }
  });

  it('I2: an empty or malformed minDate/maxDate does not list ten thousand years', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const { baseElement } = render(
      <DatePicker
        aria-label="Bad bounds"
        defaultValue="2026-12-04"
        minDate=""
        maxDate="not-a-date"
        calendarProps={{ captionLayout: 'dropdown' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Bad bounds' }));
    await screen.findByRole('grid');
    const years = baseElement.querySelector('select.rdp-years_dropdown');
    expect(years === null || years.querySelectorAll('option').length < 500).toBe(true);
  });

  it('I3: the open popups are named dialogs without axe violations', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <>
        <DatePicker aria-label="Due" id="dp1" calendarLabel="Elegir fecha" />
        <DateRangePicker aria-label="Between" id="drp1" numberOfMonths={1} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Due' }));
    expect(await screen.findByRole('dialog', { name: 'Elegir fecha' })).toBeTruthy();
    const audit = async () =>
      (
        await axe.run(document.body, {
          rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
        })
      ).violations.map((v) => `${v.id}: ${v.help}`);
    expect(await audit()).toEqual([]);
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Between' }));
    expect(await screen.findByRole('dialog', { name: 'Choose date range' })).toBeTruthy();
    expect(await audit()).toEqual([]);
  });

  it('I4: opening the calendar is not a blur; leaving the control is', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onBlur = vi.fn();
    render(
      <>
        <DatePicker aria-label="Due" onBlur={onBlur} />
        <input aria-label="next" />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Due' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByRole('grid');
    expect(onBlur).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(onBlur).not.toHaveBeenCalled();

    await user.click(screen.getByRole('textbox', { name: 'next' }));
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it('I4: clicking away from the open popup counts as a blur', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onBlur = vi.fn();
    render(
      <>
        <DatePicker aria-label="Due" onBlur={onBlur} />
        <input aria-label="next" />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Due' }));
    await screen.findByRole('grid');
    await user.click(screen.getByRole('textbox', { name: 'next' }));
    expect(onBlur).toHaveBeenCalled();
  });

  it('I5: a range with from > to or an invalid to shows as empty; bounds reject picks', async () => {
    render(
      <>
        <DateRangePicker aria-label="inverted" value={{ from: '2026-12-15', to: '2026-12-01' }} />
        <DateRangePicker aria-label="bad to" value={{ from: '2026-12-01', to: 'not-a-date' }} />
        <DateRangePicker aria-label="open" value={{ from: '2026-12-01' }} />
      </>,
    );
    expect(rangeLabel('inverted')).toBe('Pick a date range');
    expect(rangeLabel('bad to')).toBe('Pick a date range');
    expect(rangeLabel('open')).toBe('Dec 1, 2026');
  });

  it('I5: a DateRangePicker never reports a day outside minDate/maxDate', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(
      <DateRangePicker
        aria-label="Bounded"
        defaultValue={{ from: '2026-12-05' }}
        minDate="2026-12-03"
        maxDate="2026-12-20"
        numberOfMonths={1}
        onValueChange={onValueChange}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Bounded' }));
    const late = await screen.findByRole('button', { name: /December 25th, 2026/ });
    expect(late.hasAttribute('disabled')).toBe(true);
    await user.click(late);
    expect(onValueChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /December 18th, 2026/ }));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith({ from: '2026-12-05', to: '2026-12-18' });
  });
});
