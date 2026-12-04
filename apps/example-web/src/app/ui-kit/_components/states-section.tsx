'use client';

import { Button, EmptyState, ErrorState, LoadingState } from '@fila-ts/react';
import { PlusIcon, UsersIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Section } from './section';

export function StatesSection() {
  return (
    <Section
      id="states"
      title="Page states"
      description="Reusable empty, error and loading states for tables, forms and pages."
    >
      <div className="grid gap-4 lg:grid-cols-3">
        <EmptyState
          icon={<UsersIcon aria-hidden />}
          title="No customers yet"
          description="Customers you create will show up here."
          action={
            <Button size="sm">
              <PlusIcon data-icon="inline-start" />
              New customer
            </Button>
          }
        />
        <ErrorState
          title="Could not load orders"
          description="The server did not answer. Check your connection and try again."
          onRetry={() => toast('Retrying… (demo)')}
        />
        <div className="flex flex-col gap-4 rounded-xl border p-4">
          <LoadingState label="Loading orders…" />
          <LoadingState variant="skeleton" rows={3} label="Loading rows…" />
        </div>
      </div>
    </Section>
  );
}
