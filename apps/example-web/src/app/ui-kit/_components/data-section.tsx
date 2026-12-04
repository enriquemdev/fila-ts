'use client';

import {
  Badge,
  Breadcrumb,
  BreadcrumbEllipsis,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
  Calendar,
  Checkbox,
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
  ScrollArea,
  Separator,
  Skeleton,
  Table,
  TableBody,
  TableCaption,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@fila-ts/react';
import { useState } from 'react';
import { Demo, Section } from './section';

const orders = [
  { id: 'ORD-0042', customer: 'Ada Lovelace', status: 'paid', total: '129.90' },
  { id: 'ORD-0041', customer: 'Grace Hopper', status: 'pending', total: '54.00' },
  { id: 'ORD-0040', customer: 'Alan Turing', status: 'shipped', total: '310.25' },
  { id: 'ORD-0039', customer: 'Katherine Johnson', status: 'cancelled', total: '18.50' },
] as const;

const statusVariant = {
  paid: 'default',
  pending: 'secondary',
  shipped: 'outline',
  cancelled: 'destructive',
} as const;

const releases = Array.from({ length: 30 }, (_, index) => `v1.${30 - index}.0`);

// Fixed "today" and month: the calendar must render the same on the server and the client.
const today = new Date(2026, 11, 4, 12);

export function DataSection() {
  const [selected, setSelected] = useState<string[]>([]);
  const [day, setDay] = useState<Date | undefined>(today);
  const allSelected = selected.length === orders.length;

  return (
    <Section
      id="data"
      title="Data display"
      description="Table, pagination, breadcrumb, calendar, scroll area, skeleton and separator."
    >
      <div className="overflow-hidden rounded-lg border">
        <Table>
          <TableCaption className="sr-only">Sample orders</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10">
                <Checkbox
                  aria-label="Select all rows"
                  checked={allSelected}
                  indeterminate={selected.length > 0 && !allSelected}
                  onCheckedChange={(checked) =>
                    setSelected(checked ? orders.map((order) => order.id) : [])
                  }
                />
              </TableHead>
              <TableHead>Reference</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Total</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {orders.map((order) => {
              const isSelected = selected.includes(order.id);
              return (
                <TableRow key={order.id} data-state={isSelected ? 'selected' : undefined}>
                  <TableCell>
                    <Checkbox
                      aria-label={`Select ${order.id}`}
                      checked={isSelected}
                      onCheckedChange={(checked) =>
                        setSelected((current) =>
                          checked
                            ? [...current, order.id]
                            : current.filter((id) => id !== order.id),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell className="font-medium">{order.id}</TableCell>
                  <TableCell>{order.customer}</TableCell>
                  <TableCell>
                    <Badge variant={statusVariant[order.status]}>{order.status}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">€{order.total}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <Pagination>
        <PaginationContent>
          <PaginationItem>
            <PaginationPrevious href="#data" />
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#data">1</PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#data" isActive>
              2
            </PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationLink href="#data">3</PaginationLink>
          </PaginationItem>
          <PaginationItem>
            <PaginationEllipsis />
          </PaginationItem>
          <PaginationItem>
            <PaginationNext href="#data" />
          </PaginationItem>
        </PaginationContent>
      </Pagination>
      <Separator />
      <div className="grid gap-6 md:grid-cols-[auto_1fr]">
        <Demo label="Calendar">
          <Calendar
            mode="single"
            selected={day}
            onSelect={setDay}
            today={today}
            defaultMonth={today}
            className="rounded-lg border"
          />
        </Demo>
        <div className="flex min-w-0 flex-col gap-6">
          <Demo label="Breadcrumb">
            <Breadcrumb aria-label="Example breadcrumb">
              <BreadcrumbList>
                <BreadcrumbItem>
                  <BreadcrumbLink href="#data">Admin</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbEllipsis />
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbLink href="#data">Orders</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                  <BreadcrumbPage>ORD-0042</BreadcrumbPage>
                </BreadcrumbItem>
              </BreadcrumbList>
            </Breadcrumb>
          </Demo>
          <Demo label="Scroll area">
            <ScrollArea className="h-40 w-48 rounded-md border">
              <ul className="p-3 text-sm">
                {releases.map((release) => (
                  <li key={release} className="border-b py-1.5 last:border-0">
                    {release}
                  </li>
                ))}
              </ul>
            </ScrollArea>
          </Demo>
          <Demo label="Skeleton">
            <div className="flex w-full max-w-sm items-center gap-3">
              <Skeleton className="size-10 rounded-full" />
              <div className="flex flex-1 flex-col gap-2">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            </div>
          </Demo>
        </div>
      </div>
    </Section>
  );
}
