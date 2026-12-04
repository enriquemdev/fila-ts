import { describe, expect, it } from 'vitest';
import { defaultIdentityToUser } from './identity.ts';

describe('defaultIdentityToUser', () => {
  it('follows the fallback chain: name → fullName → email → id', () => {
    expect(
      defaultIdentityToUser({
        name: 'Ada Lovelace',
        fullName: 'Augusta Ada',
        email: 'ada@example.com',
        id: 1,
      }),
    ).toEqual({ name: 'Ada Lovelace', email: 'ada@example.com' });

    expect(
      defaultIdentityToUser({ fullName: 'Grace Hopper', email: 'grace@example.com', id: 2 }),
    ).toEqual({ name: 'Grace Hopper', email: 'grace@example.com' });

    expect(defaultIdentityToUser({ email: 'linus@example.com', id: 3 })).toEqual({
      name: 'linus@example.com',
      email: 'linus@example.com',
    });

    expect(defaultIdentityToUser({ id: 42 })).toEqual({ name: '42' });
    expect(defaultIdentityToUser({ id: 'usr_9' })).toEqual({ name: 'usr_9' });
  });

  it('prefers avatarUrl over avatar and omits missing optional fields', () => {
    expect(
      defaultIdentityToUser({
        name: 'Ada',
        avatarUrl: 'https://cdn.example/a.png',
        avatar: 'https://cdn.example/b.png',
      }),
    ).toEqual({ name: 'Ada', avatarUrl: 'https://cdn.example/a.png' });

    expect(defaultIdentityToUser({ name: 'Ada', avatar: 'https://cdn.example/b.png' })).toEqual({
      name: 'Ada',
      avatarUrl: 'https://cdn.example/b.png',
    });
  });

  it('trims values and rejects blank strings and non-finite numbers', () => {
    expect(
      defaultIdentityToUser({
        name: '   ',
        fullName: '  Ada  ',
        email: '  ',
        avatarUrl: '\t\n',
        avatar: ' https://cdn.example/c.png ',
      }),
    ).toEqual({ name: 'Ada', avatarUrl: 'https://cdn.example/c.png' });

    expect(defaultIdentityToUser({ id: Number.NaN })).toBeUndefined();
    expect(defaultIdentityToUser({ id: Number.POSITIVE_INFINITY })).toBeUndefined();
    expect(defaultIdentityToUser({ name: '   ', email: '' })).toBeUndefined();
  });

  it('returns undefined for non-objects and empty objects', () => {
    for (const value of [null, undefined, 'ada', 123, true, [], {}]) {
      expect(defaultIdentityToUser(value)).toBeUndefined();
    }
  });
});
