// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import axe from 'axe-core';
import { ThemeProvider } from 'next-themes';
import { toast } from 'sonner';
import { describe, expect, it, vi } from 'vitest';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Checkbox,
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FilaToaster,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '../index.ts';

const statuses = [
  { value: 'pending', label: 'Pending' },
  { value: 'paid', label: 'Paid' },
  { value: 'shipped', label: 'Shipped' },
];

function Form() {
  return (
    <form>
      <FieldGroup>
        <Field data-invalid>
          <FieldLabel htmlFor="ref">Reference</FieldLabel>
          <Input id="ref" aria-invalid aria-describedby="ref-error" defaultValue="" />
          <FieldError id="ref-error" errors={[{ message: 'Required' }, { message: 'Required' }]} />
        </Field>
        <Field>
          <FieldLabel htmlFor="notes">Notes</FieldLabel>
          <Textarea id="notes" aria-describedby="notes-help" />
          <FieldDescription id="notes-help">Visible to the customer.</FieldDescription>
        </Field>
        <Field orientation="horizontal">
          <Checkbox id="gift" />
          <FieldLabel htmlFor="gift">Gift wrap</FieldLabel>
        </Field>
        <Field orientation="horizontal">
          <Switch id="active" defaultChecked />
          <FieldLabel htmlFor="active">Active</FieldLabel>
        </Field>
        <RadioGroup defaultValue="card" aria-label="Payment">
          <Field orientation="horizontal">
            <RadioGroupItem value="card" id="pay-card" />
            <FieldLabel htmlFor="pay-card">Card</FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <RadioGroupItem value="cash" id="pay-cash" />
            <FieldLabel htmlFor="pay-cash">Cash</FieldLabel>
          </Field>
        </RadioGroup>
        <Field>
          <FieldLabel htmlFor="status">Status</FieldLabel>
          <Select items={statuses} defaultValue="pending">
            <SelectTrigger id="status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {statuses.map((s) => (
                <SelectItem key={s.value} value={s.value}>
                  {s.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      </FieldGroup>
    </form>
  );
}

describe('form primitives', () => {
  it('labels every control and shows de-duplicated errors as an alert', () => {
    render(<Form />);
    expect(screen.getByRole('textbox', { name: 'Reference' }).getAttribute('aria-invalid')).toBe(
      'true',
    );
    expect(screen.getByRole('alert').textContent).toBe('Required');
    expect(screen.getByRole('textbox', { name: 'Notes' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Gift wrap' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Active' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    expect(screen.getByRole('radio', { name: 'Card' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('combobox', { name: 'Status' }).textContent).toContain('Pending');
  });

  it('checkbox, switch and radio respond to clicks and keyboard', async () => {
    const user = userEvent.setup();
    render(<Form />);
    const gift = screen.getByRole('checkbox', { name: 'Gift wrap' });
    await user.click(gift);
    expect(gift.getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByText('Active'));
    expect(screen.getByRole('switch', { name: 'Active' }).getAttribute('aria-checked')).toBe(
      'false',
    );
    await user.click(screen.getByRole('radio', { name: 'Cash' }));
    expect(screen.getByRole('radio', { name: 'Cash' }).getAttribute('aria-checked')).toBe('true');
  });

  it('select picks an option', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<Form />);
    const trigger = screen.getByRole('combobox', { name: 'Status' });
    await user.click(trigger);
    await user.click(await screen.findByRole('option', { name: 'Shipped' }));
    await waitFor(() => expect(trigger.textContent).toContain('Shipped'));
  });

  it('has no axe violations', async () => {
    const { container } = render(<Form />);
    const results = await axe.run(container as unknown as axe.ElementContext, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
  });
});

describe('Combobox', () => {
  it('filters items as the user types and selects one', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onValueChange = vi.fn();
    render(
      <Combobox
        items={statuses}
        itemToStringLabel={(item: (typeof statuses)[number]) => item.label}
        onValueChange={onValueChange}
      >
        <ComboboxInput placeholder="Search status" aria-label="Status" />
        <ComboboxContent>
          <ComboboxEmpty>No status found.</ComboboxEmpty>
          <ComboboxList>
            {(item: (typeof statuses)[number]) => (
              <ComboboxItem key={item.value} value={item}>
                {item.label}
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>,
    );
    const input = screen.getByRole('combobox', { name: 'Status' });
    await user.type(input, 'pa');
    const listbox = await screen.findByRole('listbox');
    await waitFor(() =>
      expect(
        within(listbox)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Paid']),
    );
    await user.click(within(listbox).getByRole('option', { name: 'Paid' }));
    expect(onValueChange).toHaveBeenCalled();
    expect(onValueChange.mock.calls.at(-1)?.[0]).toEqual({ value: 'paid', label: 'Paid' });
    expect((input as HTMLInputElement).value).toBe('Paid');

    await user.clear(input);
    await user.type(input, 'zzz');
    expect(await screen.findByText('No status found.')).toBeTruthy();
  });
});

describe('dialogs', () => {
  it('Dialog traps focus, closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(
      <Dialog>
        <DialogTrigger render={<Button />}>Edit</DialogTrigger>
        <DialogContent>
          <DialogTitle>Edit customer</DialogTitle>
          <DialogDescription>Change the name.</DialogDescription>
          <Input aria-label="Name" />
        </DialogContent>
      </Dialog>,
    );
    const trigger = screen.getByRole('button', { name: 'Edit' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Edit customer' });
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeTruthy();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it('AlertDialog confirms or cancels a destructive action', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    const onConfirm = vi.fn();
    render(
      <AlertDialog>
        <AlertDialogTrigger render={<Button variant="destructive" />}>Delete</AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete order?</AlertDialogTitle>
            <AlertDialogDescription>This cannot be undone.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={onConfirm}>Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>,
    );
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete order?' });
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(onConfirm).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }),
    );
    expect(onConfirm).toHaveBeenCalledOnce();
  });
});

describe('FilaToaster', () => {
  it('renders toasts fired with sonner’s toast()', async () => {
    render(
      <ThemeProvider attribute="class">
        <FilaToaster />
      </ThemeProvider>,
    );
    act(() => {
      toast.success('Customer saved');
    });
    expect(await screen.findByText('Customer saved')).toBeTruthy();
  });
});
