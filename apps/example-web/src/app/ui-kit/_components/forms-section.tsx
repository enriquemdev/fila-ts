'use client';

import {
  Checkbox,
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  type DateOnly,
  type DateOnlyRange,
  DatePicker,
  DateRangePicker,
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
  Input,
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
  Label,
  RadioGroup,
  RadioGroupItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Textarea,
} from '@fila-ts/react';
import { MailIcon, SearchIcon } from 'lucide-react';
import { useState } from 'react';
import { Section } from './section';

const statuses = [
  { value: 'pending', label: 'Pending' },
  { value: 'paid', label: 'Paid' },
  { value: 'shipped', label: 'Shipped' },
  { value: 'cancelled', label: 'Cancelled' },
];

interface Customer {
  id: string;
  name: string;
  email: string;
}

const customers: Customer[] = [
  { id: 'c1', name: 'Ada Lovelace', email: 'ada@example.com' },
  { id: 'c2', name: 'Grace Hopper', email: 'grace@example.com' },
  { id: 'c3', name: 'Alan Turing', email: 'alan@example.com' },
  { id: 'c4', name: 'Katherine Johnson', email: 'katherine@example.com' },
  { id: 'c5', name: 'Edsger Dijkstra', email: 'edsger@example.com' },
];

// Date-only values (`YYYY-MM-DD`, whole UTC days): the same day on the server, in the browser and
// in the API, whatever the timezones.
function DateFields() {
  const [orderDate, setOrderDate] = useState<DateOnly | null>('2026-12-04');
  const [created, setCreated] = useState<DateOnlyRange | null>({
    from: '2026-12-01',
    to: '2026-12-15',
  });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field>
        <FieldLabel htmlFor="kit-date">Order date</FieldLabel>
        <DatePicker
          id="kit-date"
          name="orderDate"
          value={orderDate}
          onValueChange={setOrderDate}
          aria-describedby="kit-date-value"
        />
        <FieldDescription id="kit-date-value">
          Value: <code data-testid="kit-date-value">{orderDate ?? 'null'}</code>
        </FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="kit-range">Created between</FieldLabel>
        <DateRangePicker
          id="kit-range"
          value={created}
          onValueChange={setCreated}
          aria-describedby="kit-range-value"
        />
        <FieldDescription id="kit-range-value">
          Value:{' '}
          <code data-testid="kit-range-value">
            {created ? `${created.from} → ${created.to ?? '…'}` : 'null'}
          </code>
        </FieldDescription>
      </Field>
    </div>
  );
}

export function FormsSection() {
  return (
    <Section
      id="forms"
      title="Forms"
      description="Field layout, inputs, select, combobox (belongsTo), checkbox, switch, radio and date pickers."
    >
      <form className="grid gap-6 lg:grid-cols-2" onSubmit={(event) => event.preventDefault()}>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="kit-reference">Reference</FieldLabel>
            <Input id="kit-reference" placeholder="ORD-0001" defaultValue="ORD-0042" />
            <FieldDescription>Up to 50 characters.</FieldDescription>
          </Field>
          <Field data-invalid>
            <FieldLabel htmlFor="kit-email">Email</FieldLabel>
            <InputGroup>
              <InputGroupAddon>
                <MailIcon aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                id="kit-email"
                type="email"
                defaultValue="ada@example"
                aria-invalid
                aria-describedby="kit-email-error"
              />
            </InputGroup>
            <FieldError id="kit-email-error">The email has already been taken.</FieldError>
          </Field>
          <Field>
            <FieldLabel htmlFor="kit-amount">Amount</FieldLabel>
            <InputGroup>
              <InputGroupAddon>
                <InputGroupText>€</InputGroupText>
              </InputGroupAddon>
              <InputGroupInput id="kit-amount" inputMode="decimal" defaultValue="129.90" />
              <InputGroupAddon align="inline-end">
                <InputGroupText>EUR</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <Field>
            <FieldLabel htmlFor="kit-notes">Notes</FieldLabel>
            <Textarea id="kit-notes" placeholder="Internal notes…" />
          </Field>
        </FieldGroup>

        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="kit-status">Status</FieldLabel>
            <Select items={statuses} defaultValue="pending">
              <SelectTrigger id="kit-status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {statuses.map((status) => (
                  <SelectItem key={status.value} value={status.value}>
                    {status.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="kit-customer">Customer (searchable)</FieldLabel>
            <Combobox
              items={customers}
              itemToStringLabel={(customer: Customer) => customer.name}
              itemToStringValue={(customer: Customer) => customer.id}
            >
              <ComboboxInput id="kit-customer" placeholder="Search customers…" showClear />
              <ComboboxContent>
                <ComboboxEmpty>No customers found.</ComboboxEmpty>
                <ComboboxList>
                  {(customer: Customer) => (
                    <ComboboxItem key={customer.id} value={customer}>
                      <div className="flex flex-col">
                        <span>{customer.name}</span>
                        <span className="text-muted-foreground text-xs">{customer.email}</span>
                      </div>
                    </ComboboxItem>
                  )}
                </ComboboxList>
              </ComboboxContent>
            </Combobox>
          </Field>
          <DateFields />
          <FieldSet>
            <FieldLegend variant="label">Shipping</FieldLegend>
            <RadioGroup defaultValue="standard">
              <Field orientation="horizontal">
                <RadioGroupItem value="standard" id="kit-ship-standard" />
                <FieldLabel htmlFor="kit-ship-standard">Standard (3–5 days)</FieldLabel>
              </Field>
              <Field orientation="horizontal">
                <RadioGroupItem value="express" id="kit-ship-express" />
                <FieldLabel htmlFor="kit-ship-express">Express (24 h)</FieldLabel>
              </Field>
            </RadioGroup>
          </FieldSet>
          <Field orientation="horizontal">
            <Checkbox id="kit-gift" />
            <FieldLabel htmlFor="kit-gift">Gift wrap</FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <Switch id="kit-active" defaultChecked />
            <Label htmlFor="kit-active">Active</Label>
          </Field>
        </FieldGroup>
      </form>
      <InputGroup className="max-w-sm">
        <InputGroupAddon>
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput aria-label="Search" placeholder="Search…" type="search" />
      </InputGroup>
    </Section>
  );
}
