import { deriveWhitelist } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { fixtureMetadata, people, tickets } from '../query/test/fixtures.ts';
import { createRecordSerializer, toJsonValue } from './serialize.ts';

/** Minimal stand-in for Prisma's Decimal (decimal.js): `toFixed()` without arguments. */
class Decimal {
  constructor(private readonly text: string) {}
  toFixed(): string {
    return this.text;
  }
}

const serializePeople = createRecordSerializer(
  deriveWhitelist(people, fixtureMetadata),
  fixtureMetadata,
);
const serializeTickets = createRecordSerializer(
  deriveWhitelist(tickets, fixtureMetadata),
  fixtureMetadata,
);

describe('createRecordSerializer', () => {
  it('converts values by column type', () => {
    expect(
      serializePeople({
        id: 1,
        name: 'Ada',
        nickname: null,
        status: 'active',
        active: true,
        score: 1.5,
        big: 9007199254740993n,
        balance: new Decimal('12345678901234567890.0000000001'),
        birthday: new Date('1815-12-10T00:00:00.000Z'),
        seenAt: new Date('2026-03-02T10:00:00.000Z'),
        teamId: 2,
        team: { id: 2, name: 'Core', code: null },
      }),
    ).toEqual({
      id: 1,
      name: 'Ada',
      nickname: null,
      status: 'active',
      active: true,
      score: 1.5,
      big: '9007199254740993',
      balance: '12345678901234567890.0000000001',
      birthday: '1815-12-10',
      seenAt: '2026-03-02T10:00:00.000Z',
      teamId: 2,
      team: { id: 2, name: 'Core', code: null },
    });
  });

  it('returns only whitelisted keys (record schema + relation select)', () => {
    expect(
      serializeTickets({
        id: 1,
        title: 'T',
        assigneeId: 3,
        createdAt: new Date(0),
        secret: 'x',
        assignee: { id: 3, name: 'Ada', nickname: 'a', passwordHash: 'x' },
      }),
    ).toEqual({
      id: 1,
      title: 'T',
      assigneeId: 3,
      createdAt: '1970-01-01T00:00:00.000Z',
      assignee: { id: 3, name: 'Ada', nickname: 'a' },
    });
  });

  it('serializes a missing related record as null', () => {
    expect(
      serializeTickets({
        id: 1,
        title: 'T',
        assigneeId: null,
        createdAt: new Date(0),
        assignee: null,
      }),
    ).toMatchObject({
      assignee: null,
    });
  });

  it('rejects rows that are not objects and invalid dates', () => {
    expect(() => serializeTickets(null)).toThrow();
    expect(() => serializeTickets({ id: 1, createdAt: new Date(Number.NaN) })).toThrow(
      /Invalid date/,
    );
  });
});

describe('toJsonValue', () => {
  it.each([
    [10n, '10'],
    [new Date('2026-01-01T00:00:00Z'), '2026-01-01T00:00:00.000Z'],
    [new Uint8Array([1, 2, 3]), 'AQID'],
    [new Decimal('-0'), '0'],
    [new Decimal('49.9'), '49.9'],
    [{ toFixed: (): string => 'x' }, { toFixed: expect.any(Function) }],
    ['text', 'text'],
  ])('%o → %o', (value, expected) => {
    expect(toJsonValue(value)).toEqual(expected);
  });
});
