/** WP2.0: the Fase 2 part of `deriveWhitelist`. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { metadata, people } from '../test/fixtures.ts';
import { issues, metadataF2, peopleWithIssues } from '../test/fixtures-f2.ts';
import { belongsTo, defineResource, ResourceDefinitionError } from './define-resource.ts';
import type { ModelMetadata } from './metadata.ts';
import { hasMany } from './relation-managers.ts';
import type { AnyResource } from './types.ts';
import { deriveWhitelist } from './whitelist.ts';

function whitelistIssues(resource: () => AnyResource, meta?: ModelMetadata): string {
  try {
    deriveWhitelist(resource(), meta);
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error.issues.join('\n');
    throw error;
  }
  return '';
}

describe('deriveWhitelist · Fase 2', () => {
  const whitelist = deriveWhitelist(issues, metadataF2);

  it('makes query-builder paths filterable with every operator of their type', () => {
    expect(whitelist.fields.get('priority')).toMatchObject({ filterable: true, sortable: false });
    expect(whitelist.fields.get('priority')?.operators).toContain('between');
    expect(whitelist.fields.get('assignee.email')).toMatchObject({
      filterable: true,
      relation: 'assignee',
    });
  });

  it('adds global-search fields without list flags, and embeds details and infolist paths', () => {
    expect(whitelist.fields.get('assignee.name')).toMatchObject({
      filterable: false,
      sortable: false,
      searchable: false,
    });
    expect(whitelist.search.fields).toEqual(['title']);
    expect(whitelist.globalSearch).toEqual({
      fields: ['title', 'assignee.name'],
      details: ['assignee.name'],
      limit: 3,
      titleAttribute: 'title',
    });
    expect(whitelist.relations.get('assignee')?.select).toEqual(['id', 'name', 'email']);
  });

  it('describes soft deletes and relation managers', () => {
    expect(whitelist.softDeletes).toEqual({ field: 'deletedAt' });
    expect(whitelist.relationManagers).toBeUndefined();
    expect(deriveWhitelist(peopleWithIssues, metadataF2).relationManagers).toEqual(
      new Map([
        [
          'issues',
          { name: 'issues', resource: 'issues', inverse: 'assignee', foreignKey: 'assigneeId' },
        ],
      ]),
    );
  });

  it('keeps Fase 1 whitelists unchanged', () => {
    const fase1 = deriveWhitelist(people, metadata);
    expect('softDeletes' in fase1 || 'globalSearch' in fase1 || 'relationManagers' in fase1).toBe(
      false,
    );
  });

  it('checks soft deletes against the database', () => {
    const required: ModelMetadata = {
      ...metadataF2,
      models: {
        ...metadataF2.models,
        Ticket: {
          ...metadataF2.models.Ticket,
          fields: {
            ...metadataF2.models.Ticket.fields,
            deletedAt: { ...metadataF2.models.Ticket.fields.deletedAt, isRequired: true },
          },
        },
      },
    };
    expect(whitelistIssues(() => issues, required)).toMatch(
      /"deletedAt" must be a nullable DateTime/,
    );
    const { deletedAt: _deletedAt, ...withoutColumn } = metadataF2.models.Ticket.fields;
    expect(
      whitelistIssues(() => issues, {
        ...metadataF2,
        models: {
          ...metadataF2.models,
          Ticket: { ...metadataF2.models.Ticket, fields: withoutColumn },
        },
      }),
    ).toMatch(/"deletedAt" does not exist in model Ticket/);
  });

  it('checks relation managers: inverse and the list side of the relation', () => {
    const managing = (inverse: string, model = 'Person') =>
      defineResource('people', {
        model,
        schema: z.object({ id: z.number().int(), name: z.string() }),
        input: z.object({ name: z.string() }),
        table: { columns: [] },
        relationManagers: { issues: hasMany((): AnyResource => issues, { inverse }) },
      });
    expect(whitelistIssues(() => managing('nope'))).toMatch(/"nope" is not a relation of issues/);
    const elsewhere = defineResource('teams', {
      model: 'Person',
      schema: z.object({ id: z.number().int() }),
      input: z.object({}),
      table: { columns: [] },
      relationManagers: { issues: hasMany(() => issues, { inverse: 'assignee' }) },
    });
    expect(whitelistIssues(() => elsewhere)).toMatch(
      /points to people \(different instance\), not to teams/,
    );
    // I8: a different resource instance with the same name `'people'` is also rejected.
    const twinPeople = defineResource('people', {
      model: 'Person',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [] },
      relationManagers: { issues: hasMany(() => issues, { inverse: 'assignee' }) },
    });
    expect(whitelistIssues(() => twinPeople)).toMatch(/different instance/);
    const noList: ModelMetadata = {
      ...metadataF2,
      models: {
        ...metadataF2.models,
        Person: {
          ...metadataF2.models.Person,
          fields: { ...metadataF2.models.Person.fields, tickets: undefined } as never,
        },
      },
    };
    expect(whitelistIssues(() => peopleWithIssues, JSON.parse(JSON.stringify(noList)))).toMatch(
      /model Person has no list relation to Ticket/,
    );
  });

  it('checks the field types of action forms', () => {
    const acting = defineResource('things', {
      model: 'Person',
      schema: z.object({ id: z.number().int(), name: z.string() }),
      input: z.object({ name: z.string() }),
      table: { columns: [] },
      actions: ({ action }) => ({
        rename: action({
          kind: 'row',
          form: z.object({ count: z.number(), mode: z.string() }),
          fields: [
            { type: 'toggle', name: 'count' },
            { type: 'select', name: 'mode' },
          ],
        }),
      }),
    });
    expect(whitelistIssues(() => acting)).toMatch(
      /a toggle field needs a boolean value; "count" is number[\s\S]*a select field needs options/,
    );
  });

  it('accepts string global-search paths and rejects other types', () => {
    const searching = (fields: readonly string[]) =>
      defineResource('things', {
        model: 'Person',
        recordTitle: 'name',
        schema: z.object({
          id: z.number().int(),
          name: z.string(),
          score: z.number(),
          ownerId: z.number().int(),
        }),
        input: z.object({ name: z.string() }),
        relations: { owner: belongsTo(() => people, { foreignKey: 'ownerId' }) },
        table: { columns: [] },
        globalSearch: { fields: fields as never, details: ['score'] },
      });
    expect(whitelistIssues(() => searching(['name', 'owner.name']))).toBe('');
    expect(whitelistIssues(() => searching(['score']))).toMatch(
      /globalSearch.fields\[0\]: "score" is number; only string fields are searchable/,
    );
  });

  it('validates infolist entry types and badge enum keys via checkColumn (N4)', () => {
    const badInfolist = defineResource('things', {
      model: 'Ticket',
      schema: z.object({
        id: z.number().int(),
        title: z.string(),
        status: z.enum(['open', 'pending', 'closed']),
      }),
      input: z.object({ title: z.string() }),
      table: { columns: [] },
      infolist: {
        schema: [
          { type: 'money', field: 'title', currency: 'USD' },
          { type: 'badge', field: 'status', colors: { nonexistent: 'danger' } },
        ],
      },
    });
    expect(whitelistIssues(() => badInfolist, metadataF2)).toMatch(
      /infolist entry 0: a money column needs a number field; "title" is string[\s\S]*infolist entry 1: "nonexistent" is not a value of "status"/,
    );
  });
});
