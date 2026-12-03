'use client';

import { zodResolver } from '@hookform/resolvers/zod';
import type { HttpError } from '@refinedev/core';
import { useForm } from '@refinedev/react-hook-form';
import { Loader2Icon } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useId, useRef } from 'react';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Field, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { type CustomerInput, customerSchema } from './customer.schema';
import { CUSTOMERS, type Customer } from './types';

interface CustomerFormProps {
  action: 'create' | 'edit';
  id?: string | number;
}

/**
 * Create/edit form. Client validation uses the same zod schema as the API; server errors (422
 * `errors: { field: [...] }`) are set on the fields by `@refinedev/react-hook-form`.
 */
export function CustomerForm({ action, id }: CustomerFormProps) {
  const ids = { name: useId(), email: useId(), phone: useId() };
  const {
    refineCore: { onFinish, formLoading, query },
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<Customer, HttpError, CustomerInput>({
    resolver: zodResolver(customerSchema),
    defaultValues: { name: '', email: '', phone: '' },
    warnWhenUnsavedChanges: true,
    refineCoreProps: {
      resource: CUSTOMERS,
      action,
      id,
      redirect: 'list',
      successNotification: (data) => ({
        type: 'success',
        message: action === 'create' ? 'Customer created' : 'Customer saved',
        description: data?.data.name,
      }),
      errorNotification: (error) => ({
        type: 'error',
        message: error?.statusCode === 422 ? 'Please fix the highlighted fields' : 'Could not save',
        description: error?.statusCode === 422 ? undefined : error?.message,
      }),
    },
  });

  // Next keeps this page mounted but hidden after navigating away (cacheComponents/Activity) and
  // shows the same instance when the user comes back. Effects are cleaned up on hide: drop any
  // discarded edits then, so the form reopens with the saved record (or empty, when creating).
  const record = useRef<Customer | undefined>(undefined);
  record.current = query?.data?.data;
  useEffect(
    () => () => {
      const saved = record.current;
      reset(saved ? { name: saved.name, email: saved.email, phone: saved.phone ?? '' } : undefined);
    },
    [reset],
  );

  const isLoadingRecord = action === 'edit' && query?.isLoading;
  const title = action === 'create' ? 'New customer' : 'Edit customer';

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4">
      <h1 className="font-semibold text-2xl tracking-tight">{title}</h1>
      <Card>
        <form
          noValidate
          aria-label={title}
          onSubmit={handleSubmit((values) => onFinish(values).catch(() => {}))}
        >
          <CardHeader>
            <CardTitle>{action === 'create' ? 'Details' : query?.data?.data.name}</CardTitle>
          </CardHeader>
          <CardContent className="py-4">
            {isLoadingRecord ? (
              <div className="flex flex-col gap-6" data-testid="form-skeleton">
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
                <Skeleton className="h-14" />
              </div>
            ) : (
              <FieldGroup>
                <Field data-invalid={!!errors.name || undefined}>
                  <FieldLabel htmlFor={ids.name}>Name</FieldLabel>
                  <Input
                    id={ids.name}
                    autoComplete="name"
                    aria-invalid={!!errors.name || undefined}
                    {...register('name')}
                  />
                  <FieldError errors={[errors.name]} />
                </Field>
                <Field data-invalid={!!errors.email || undefined}>
                  <FieldLabel htmlFor={ids.email}>Email</FieldLabel>
                  <Input
                    id={ids.email}
                    type="email"
                    autoComplete="email"
                    aria-invalid={!!errors.email || undefined}
                    {...register('email')}
                  />
                  <FieldError errors={[errors.email]} />
                </Field>
                <Field data-invalid={!!errors.phone || undefined}>
                  <FieldLabel htmlFor={ids.phone}>
                    Phone <span className="font-normal text-muted-foreground">(optional)</span>
                  </FieldLabel>
                  <Input
                    id={ids.phone}
                    type="tel"
                    autoComplete="tel"
                    aria-invalid={!!errors.phone || undefined}
                    {...register('phone')}
                  />
                  <FieldError errors={[errors.phone]} />
                </Field>
              </FieldGroup>
            )}
          </CardContent>
          <CardFooter className="justify-end gap-2">
            <Link href="/admin/customers" className={buttonVariants({ variant: 'outline' })}>
              Cancel
            </Link>
            <Button type="submit" disabled={formLoading || isSubmitting}>
              {(formLoading || isSubmitting) && <Loader2Icon className="animate-spin" />}
              {action === 'create' ? 'Create' : 'Save'}
            </Button>
          </CardFooter>
        </form>
      </Card>
    </div>
  );
}
