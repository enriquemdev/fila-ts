import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import {
  applyFormRules,
  defineResource,
  deriveWhitelist,
  type FileField,
  findFileField,
  findFileFields,
  isValidMimePattern,
  matchesMimeType,
  normalizeMimeType,
  ResourceDefinitionError,
  type UploadResponse,
  uploadPath,
  uploadResponseSchema,
  uploadUrlResponseSchema,
} from '../index.ts';

describe('file upload field contract (WP2.7)', () => {
  const baseSchema = z.object({
    id: z.number().int(),
    name: z.string(),
    avatar: z.string().nullable(),
    attachments: z.array(z.string()),
  });

  const baseInput = z.object({
    name: z.string().min(1),
    avatar: z.string().nullable().optional(),
    attachments: z.array(z.string()).default([]),
  });

  it('defines a resource with single and multiple file fields', () => {
    const resource = defineResource('profiles', {
      model: 'Profile',
      recordTitle: 'name',
      schema: baseSchema,
      input: baseInput,
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          {
            type: 'file',
            name: 'avatar',
            accept: ['image/png', 'image/jpeg', 'image/webp'],
            maxSize: 2 * 1024 * 1024,
          },
          {
            type: 'file',
            name: 'attachments',
            accept: ['application/pdf', 'image/*'],
            maxSize: 5 * 1024 * 1024,
            multiple: true,
          },
        ],
      },
    });

    expect(findFileFields(resource).map((f) => f.name)).toEqual(['avatar', 'attachments']);
    expect(findFileField(resource, 'avatar')?.maxSize).toBe(2 * 1024 * 1024);
    expect(findFileField(resource, 'name')).toBeUndefined();
    expect(findFileField(resource, 'missing')).toBeUndefined();

    const whitelist = deriveWhitelist(resource);
    expect(whitelist.select).toContain('avatar');
    expectTypeOf(findFileField(resource, 'avatar')).toEqualTypeOf<FileField | undefined>();
  });

  it('rejects invalid accept patterns, non-positive maxSize, and non-boolean multiple', () => {
    expect(() =>
      defineResource('profiles', {
        model: 'Profile',
        schema: baseSchema,
        input: baseInput,
        table: { columns: [{ type: 'text', field: 'name' }] },
        form: {
          fields: [
            { type: 'file', name: 'avatar', accept: [], maxSize: 0 },
            {
              type: 'file',
              name: 'attachments',
              accept: ['*/*', 'not-a-mime', 'image/png; charset=utf-8'],
              maxSize: -5,
              multiple: 'yes' as unknown as boolean,
            },
          ],
        },
      }),
    ).toThrow(ResourceDefinitionError);
  });

  it('rejects mismatched input types in deriveWhitelist', () => {
    const singleOnNumber = defineResource('items', {
      model: 'Item',
      schema: z.object({ id: z.number().int(), count: z.number().int() }),
      input: z.object({ count: z.number().int() }),
      table: { columns: [{ type: 'number', field: 'count' }] },
      form: {
        fields: [{ type: 'file', name: 'count', accept: ['image/png'], maxSize: 1024 }],
      },
    });
    expect(() => deriveWhitelist(singleOnNumber)).toThrow(/file field needs a string input/);

    const multipleOnString = defineResource('items', {
      model: 'Item',
      schema: z.object({ id: z.number().int(), avatar: z.string().nullable() }),
      input: z.object({ avatar: z.string().nullable() }),
      table: { columns: [{ type: 'text', field: 'avatar' }] },
      form: {
        fields: [
          {
            type: 'file',
            name: 'avatar',
            accept: ['image/png'],
            maxSize: 1024,
            multiple: true,
          },
        ],
      },
    });
    expect(() => deriveWhitelist(multipleOnString)).toThrow(
      /multiple file field needs a string array input/,
    );
  });

  it('rejects file fields inside custom action forms', () => {
    expect(() =>
      defineResource('profiles', {
        model: 'Profile',
        schema: baseSchema,
        input: baseInput,
        table: { columns: [{ type: 'text', field: 'name' }] },
        actions: ({ action }) => ({
          upload: action({
            kind: 'row',
            form: z.object({ doc: z.string() }),
            fields: [
              {
                type: 'file',
                name: 'doc',
                accept: ['application/pdf'],
                maxSize: 1024,
              } as unknown as { type: 'text'; name: 'doc' },
            ],
          }),
        }),
      }),
    ).toThrow(/file fields are not supported in actions/);
  });

  it('participates in reactive form rules (visible, disabled, required, field policy)', () => {
    const resource = defineResource('profiles', {
      model: 'Profile',
      schema: baseSchema,
      input: baseInput,
      table: { columns: [{ type: 'text', field: 'name' }] },
      form: {
        fields: [
          { type: 'text', name: 'name' },
          {
            type: 'file',
            name: 'avatar',
            accept: ['image/png'],
            maxSize: 1024,
            required: ({ get }) => get('name') === 'VIP',
          },
        ],
      },
    });

    const missing = applyFormRules(
      resource.form.schema,
      { name: 'VIP', avatar: null },
      { operation: 'create', values: { name: 'VIP', avatar: null }, schema: resource.input },
    );
    expect(missing.errors).toEqual({ avatar: ['Required'] });

    const denied = applyFormRules(
      resource.form.schema,
      { name: 'Ada', avatar: 'secret-key' },
      {
        operation: 'create',
        values: { name: 'Ada', avatar: 'secret-key' },
        schema: resource.input,
        canWriteField: (name) => name !== 'avatar',
      },
    );
    expect(denied.data).toEqual({ name: 'Ada' });
    expect(denied.dropped).toEqual(['avatar']);
  });

  it('validates and matches MIME types and upload contracts', () => {
    expect(isValidMimePattern('image/png')).toBe(true);
    expect(isValidMimePattern('image/*')).toBe(true);
    expect(isValidMimePattern('application/vnd.ms-excel')).toBe(true);
    expect(isValidMimePattern('*/*')).toBe(false);
    expect(isValidMimePattern('')).toBe(false);
    expect(isValidMimePattern('image/png; charset=utf-8')).toBe(false);

    expect(normalizeMimeType('IMAGE/PNG; charset=utf-8')).toBe('image/png');
    expect(normalizeMimeType('image/*')).toBeUndefined();
    expect(normalizeMimeType('invalid')).toBeUndefined();

    expect(matchesMimeType('image/png', ['image/png', 'image/jpeg'])).toBe(true);
    expect(matchesMimeType('IMAGE/WEBP; foo=bar', ['image/*'])).toBe(true);
    expect(matchesMimeType('application/pdf', ['image/*'])).toBe(false);
    expect(matchesMimeType('image/svg+xml', ['image/png', 'image/jpeg'])).toBe(false);

    expect(uploadPath('users', 'avatar')).toBe('users/uploads/avatar');
    const parsed = uploadResponseSchema.parse({
      key: 'abc123',
      name: 'avatar.png',
      size: 128,
      type: 'image/png',
    });
    expectTypeOf(parsed).toEqualTypeOf<UploadResponse>();
    expect(uploadUrlResponseSchema.parse({ url: '/api/uploads/abc123' })).toEqual({
      url: '/api/uploads/abc123',
    });
  });
});
