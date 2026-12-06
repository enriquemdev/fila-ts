/** WP2.0 protocol: action envelopes and responses, `_me`, global search, `trashed`. */
import { describe, expect, it } from 'vitest';
import { deriveWhitelist } from '../resource/whitelist.ts';
import { people } from '../test/fixtures.ts';
import { issues, metadataF2 } from '../test/fixtures-f2.ts';
import {
  actionEnvelopeSchema,
  actionPath,
  actionResponseSchema,
  builtinActionKind,
  prefixErrors,
  splitActionErrors,
} from './actions.ts';
import { issuesToFieldErrors } from './errors.ts';
import { parseGlobalSearchQuery, serializeGlobalSearchQuery } from './global-search.ts';
import { intId, uuidId } from './ids.ts';
import { MAX_ACTION_IDS } from './limits.ts';
import { meResponseSchema } from './me.ts';
import { parseListQuery, serializeListQuery } from './query-string.ts';

describe('action envelopes', () => {
  const errorsOf = (kind: 'header' | 'row' | 'bulk', body: unknown) => {
    const result = actionEnvelopeSchema(kind, intId()).safeParse(body);
    return result.success ? {} : issuesToFieldErrors(result.error.issues);
  };

  it('parses each kind, defaulting data to {}', () => {
    expect(actionEnvelopeSchema('header', intId()).parse({})).toEqual({ kind: 'header', data: {} });
    expect(actionEnvelopeSchema('row', intId()).parse({ id: 3, data: { reason: 'x' } })).toEqual({
      kind: 'row',
      id: 3,
      data: { reason: 'x' },
    });
    expect(
      actionEnvelopeSchema('bulk', uuidId()).parse({
        ids: ['0b3c1f9e-8a5d-4c3e-9f1a-2b4c6d8e0f12', '0b3c1f9e-8a5d-4c3e-9f1a-2b4c6d8e0f12'],
      }),
    ).toEqual({ kind: 'bulk', ids: ['0b3c1f9e-8a5d-4c3e-9f1a-2b4c6d8e0f12'], data: {} });
  });

  it('rejects unknown keys, bad ids and non-object data', () => {
    expect(Object.keys(errorsOf('header', { id: 1 }))).toEqual(['_form']);
    expect(Object.keys(errorsOf('row', {}))).toEqual(['id']);
    expect(Object.keys(errorsOf('row', { id: '1' }))).toEqual(['id']);
    expect(Object.keys(errorsOf('row', { id: 1, data: [] }))).toEqual(['data']);
    expect(Object.keys(errorsOf('bulk', { ids: [] }))).toEqual(['ids']);
    expect(
      Object.keys(
        errorsOf('bulk', { ids: Array.from({ length: MAX_ACTION_IDS + 1 }, (_, i) => i + 1) }),
      ),
    ).toEqual(['ids']);
  });

  it('tells the kind of a built-in request by its ids', () => {
    expect(builtinActionKind({ id: 1 })).toBe('row');
    expect(builtinActionKind({ ids: [1] })).toBe('bulk');
    expect(builtinActionKind({ id: 1, ids: [1] })).toBeUndefined();
    expect(builtinActionKind({})).toBeUndefined();
    expect(builtinActionKind(null)).toBeUndefined();
  });

  it('prefixes form errors with data. and splits them back', () => {
    const errors = prefixErrors({ reason: ['Too short'], _form: ['Bad'] }, 'data');
    expect(errors).toEqual({ 'data.reason': ['Too short'], data: ['Bad'] });
    expect(splitActionErrors({ ...errors, id: ['Not found'] })).toEqual({
      data: { reason: ['Too short'], _form: ['Bad'] },
      request: { id: ['Not found'] },
    });
    expect(prefixErrors(JSON.parse('{"__proto__": ["x"]}'), 'data')).toEqual({
      'data.__proto__': ['x'],
    });
  });

  it('validates responses: plain-text notifications, panel redirects only', () => {
    const ok = {
      count: 1,
      skipped: 0,
      notification: { status: 'success', title: 'Closed' },
      redirect: { resource: 'issues', view: 'view', id: 3 },
    };
    expect(actionResponseSchema.safeParse(ok).success).toBe(true);
    expect(
      actionResponseSchema.safeParse({
        ...ok,
        redirect: { resource: 'https://evil', view: 'list' },
      }).success,
    ).toBe(false);
    expect(
      actionResponseSchema.safeParse({ ...ok, redirect: { resource: 'issues', view: 'edit' } })
        .success,
    ).toBe(false);
    expect(
      actionResponseSchema.safeParse({ ...ok, notification: { status: 'html', title: 'x' } })
        .success,
    ).toBe(false);
  });

  it('builds the endpoint path', () => {
    expect(actionPath('issues', 'close')).toBe('issues/actions/close');
  });
});

describe('GET /_me', () => {
  it('accepts the abilities of each resource and a described user', () => {
    const body = {
      user: { id: 1, name: 'Ada', avatarUrl: 'https://example.com/a.png' },
      resources: {
        issues: { viewAny: true, create: false, deleteAny: false, actions: {}, fields: {} },
      },
    };
    expect(meResponseSchema.safeParse(body).success).toBe(true);
    expect(
      meResponseSchema.safeParse({ ...body, user: { avatarUrl: 'javascript:alert(1)' } }).success,
    ).toBe(false);
    expect(meResponseSchema.safeParse({ ...body, user: { password: 'x' } }).success).toBe(false);
  });
});

describe('GET /_search', () => {
  it('parses q and splits it into terms', () => {
    expect(parseGlobalSearchQuery(new URLSearchParams('q=%20ada%20%20love%20'))).toEqual({
      ok: true,
      value: { q: 'ada  love', terms: ['ada', 'love'] },
    });
    expect(serializeGlobalSearchQuery('  ada ').toString()).toBe('q=ada');
  });

  it('rejects a missing, repeated, oversized or unknown parameter', () => {
    const fails = (query: string | Record<string, unknown>) =>
      !parseGlobalSearchQuery(typeof query === 'string' ? new URLSearchParams(query) : query).ok;
    expect(fails('')).toBe(true);
    expect(fails('q=')).toBe(true);
    expect(fails('q=a&q=b')).toBe(true);
    expect(fails('q=a&limit=5')).toBe(true);
    expect(fails({ q: 'x'.repeat(256) })).toBe(true);
    expect(fails({ q: 'a b c d e f g h i' })).toBe(true);
    expect(fails({ q: 'a\u0000' })).toBe(true);
    expect(fails({ q: ['a'] })).toBe(false);
  });
});

describe('trashed (soft deletes)', () => {
  const softWhitelist = deriveWhitelist(issues, metadataF2);
  const hardWhitelist = deriveWhitelist(people);

  it('defaults to without on soft-delete resources only', () => {
    const soft = parseListQuery(new URLSearchParams(''), softWhitelist);
    expect(soft.ok && soft.value.trashed).toBe('without');
    const hard = parseListQuery(new URLSearchParams(''), hardWhitelist);
    expect(hard.ok && 'trashed' in hard.value).toBe(false);
  });

  it('accepts with/only and rejects anything else', () => {
    const only = parseListQuery(new URLSearchParams('trashed=only'), softWhitelist);
    expect(only.ok && only.value.trashed).toBe('only');
    const bad = parseListQuery(new URLSearchParams('trashed=all'), softWhitelist);
    expect(bad.ok ? undefined : bad.error.errors).toEqual({
      trashed: ['Must be one of without, with, only'],
    });
    const hard = parseListQuery(new URLSearchParams('trashed=with'), hardWhitelist);
    expect(hard.ok ? undefined : hard.error.errors).toEqual({
      trashed: ['This resource has no soft deletes'],
    });
  });

  it('serializes only a non-default mode', () => {
    expect(serializeListQuery({ trashed: 'without' }).toString()).toBe('');
    expect(serializeListQuery({ page: 2, trashed: 'with' }).toString()).toBe('page=2&trashed=with');
  });
});
