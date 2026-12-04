/**
 * `prismaErrorToFilaError` with the errors Prisma 7 + the pg driver adapter really throws, against
 * the integration fixture (src/query/integration). Cleans up after itself: the compiler suite
 * counts rows.
 */
import type { ModelMetadata } from '@fila-ts/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type FixtureClient, generatedMetadata } from '../query/integration/db.ts';
import { prismaErrorToFilaError, UNIQUE_MESSAGE } from './errors.ts';

let prisma: FixtureClient;
let metadata: ModelMetadata;
const cleanup: (() => Promise<unknown>)[] = [];

beforeAll(async () => {
  ({ prisma } = await connect());
  metadata = await generatedMetadata();
});

afterAll(async () => {
  for (const step of cleanup.reverse()) await step();
  await prisma?.$disconnect();
});

async function caught(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected the operation to fail');
}

describe('real Prisma errors', () => {
  it('P2002 on a single-column unique → 422 on that field', async () => {
    const customer = await prisma.customer.create({
      data: { name: 'Dup', email: 'dup@example.com' },
    });
    cleanup.push(() => prisma.customer.delete({ where: { id: customer.id } }));
    const error = await caught(() =>
      prisma.customer.create({ data: { name: 'Dup 2', email: 'dup@example.com' } }),
    );
    expect(prismaErrorToFilaError(error, metadata)).toEqual({
      statusCode: 422,
      code: 'unique',
      message: 'Validation failed',
      errors: { email: [UNIQUE_MESSAGE] },
    });
  });

  it('P2002 on a compound unique → every field of the constraint', async () => {
    const team = await prisma.team.create({ data: { name: 'Errors' } });
    const person = await prisma.person.create({ data: { name: 'Err', teamId: team.id } });
    const ticket = await prisma.ticket.create({ data: { title: 'Same', assigneeId: person.id } });
    cleanup.push(
      () => prisma.team.delete({ where: { id: team.id } }),
      () => prisma.person.delete({ where: { id: person.id } }),
      () => prisma.ticket.delete({ where: { id: ticket.id } }),
    );
    const error = await caught(() =>
      prisma.ticket.create({ data: { title: 'Same', assigneeId: person.id } }),
    );
    expect(prismaErrorToFilaError(error, metadata)?.errors).toEqual({
      title: [UNIQUE_MESSAGE],
      assigneeId: [UNIQUE_MESSAGE],
    });

    // P2003: deleting a team that still has members.
    const conflict = await caught(() => prisma.team.delete({ where: { id: team.id } }));
    expect(prismaErrorToFilaError(conflict, metadata)).toMatchObject({
      statusCode: 409,
      code: 'conflict',
    });
  });

  it('P2025 (update/delete of a missing record) → 404', async () => {
    for (const run of [
      () => prisma.customer.update({ where: { id: 2_000_000_000 }, data: { name: 'x' } }),
      () => prisma.customer.delete({ where: { id: 2_000_000_000 } }),
    ]) {
      expect(prismaErrorToFilaError(await caught(run), metadata)).toEqual({
        statusCode: 404,
        code: 'not_found',
        message: 'Record not found',
      });
    }
  });

  it('a validation error (a bad query) → 500, without the Prisma message', async () => {
    const error = await caught(() => prisma.customer.findMany({ where: { secret: 1 } }));
    expect((error as Error).message).toMatch(/secret/);
    const body = prismaErrorToFilaError(error, metadata);
    expect(body).toEqual({ statusCode: 500, code: 'internal', message: 'Internal server error' });
  });
});
