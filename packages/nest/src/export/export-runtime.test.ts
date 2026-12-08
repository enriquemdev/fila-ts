import { type AnyResource, ResourceDefinitionError } from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { defineResourceServer } from '../module/define-resource-server.ts';
import { buildRegistry } from '../module/registry.ts';
import { fixtureMetadata, people, teams, tickets } from '../query/test/fixtures.ts';
import type { ExportRuntime } from './export-runtime.ts';
import { formatCell, headerRow, recordRow } from './export-runtime.ts';

function registryError(run: () => unknown): ResourceDefinitionError {
  try {
    run();
  } catch (error) {
    if (error instanceof ResourceDefinitionError) return error;
    throw error;
  }
  throw new Error('expected a ResourceDefinitionError');
}

const exportOf = (options: unknown, resource: AnyResource = people): ExportRuntime => {
  const registry = buildRegistry({
    resources: [teams, people, tickets].map((candidate) =>
      candidate === resource
        ? defineResourceServer(candidate, { export: options as never })
        : candidate,
    ),
    metadata: fixtureMetadata,
  });
  const runtime = registry.runtimes.get(resource.name)?.export;
  if (!runtime) throw new Error('no export');
  return runtime;
};

describe('export resolution (startup)', () => {
  it('defineResourceServer keeps export; a resource without it has no export runtime', () => {
    expect(defineResourceServer(people, { export: true }).export).toBe(true);
    const registry = buildRegistry({ resources: [teams, people], metadata: fixtureMetadata });
    expect(registry.runtimes.get('people')?.export).toBeUndefined();
  });

  it('export: true exports the table columns with their labels, money in its currency', () => {
    const runtime = exportOf(true);
    expect(runtime.columns.map((column) => [column.path, column.label, column.kind])).toEqual([
      ['name', 'Name', 'string'],
      ['nickname', 'Nickname', 'string'],
      ['status', 'Status', 'enum'],
      ['active', 'Active', 'boolean'],
      ['score', 'Score', 'number'],
      ['big', 'Big', 'decimal'],
      ['balance', 'Balance (EUR)', 'decimal'],
      ['birthday', 'Birthday', 'date'],
      ['seenAt', 'Seen at', 'datetime'],
      ['team.name', 'Team name', 'string'],
      ['team.code', 'Team code', 'string'],
    ]);
    expect(runtime.columns.find((column) => column.path === 'balance')?.decimals).toBe(2);
    expect(runtime.filename).toBe('people');
    expect(runtime.booleans).toEqual(['true', 'false']);
    // The relation select carries what the columns and the sort keys read.
    expect(runtime.select).toMatchObject({ team: { select: { name: true, code: true } } });
  });

  it('adds relation attributes the list does not select (export only)', () => {
    const runtime = exportOf(
      { columns: [{ field: 'title' }, { field: 'assignee.status' }] },
      tickets,
    );
    expect(runtime.select).toMatchObject({
      assignee: { select: { status: true, name: true } },
    });
    const list = buildRegistry({ resources: [teams, people, tickets], metadata: fixtureMetadata })
      .runtimes.get('tickets')
      ?.whitelist.relations.get('assignee')?.select;
    expect(list).not.toContain('status');
  });

  it('reports invalid options and columns', () => {
    const error = registryError(() =>
      exportOf({
        maxRows: 0,
        bom: 'yes',
        filename: ' ',
        booleans: ['y'],
        nope: 1,
        columns: [
          { field: 'name' },
          { field: 'name' },
          { field: 'tickets' },
          { field: 'secret' },
          { field: 'team.missing' },
          { field: 'owner.name' },
          { field: 'team.name.x' },
          {
            field: 'score',
            values: 'pretty',
            decimals: 21,
            format: 'x',
            visible: true,
            formulaGuard: 'off',
          },
        ],
      }),
    );
    expect(error.issues).toEqual([
      'export.nope is not an export option',
      'export.maxRows must be an integer between 1 and 1000000',
      'export.bom must be a boolean',
      'export.filename must be a non-empty string',
      'export.booleans must be two strings ([true, false])',
      'export.columns[1]: "name" is exported twice',
      'export.columns[2]: "tickets" is not a key of the record schema',
      'export.columns[3]: "secret" is not a key of the record schema',
      'export.columns[4]: "missing" is not a key of the record schema of "teams"',
      'export.columns[5]: "owner.name" does not go through a declared belongsTo relation',
      'export.columns[6]: "team.name.x" does not go through a declared belongsTo relation',
      'export.columns[7]: values must be "raw" or "label"',
      'export.columns[7]: decimals must be an integer between 0 and 20',
      'export.columns[7]: format must be a function',
      'export.columns[7]: visible must be a function',
      'export.columns[7]: formulaGuard must be a boolean',
    ]);
    expect(registryError(() => exportOf({ columns: [] })).issues).toEqual([
      'export.columns must list at least one column',
    ]);
    expect(registryError(() => exportOf('all')).issues).toEqual([
      'export must be true or an object',
    ]);
  });

  it('policy.export without an export is a startup error', () => {
    const error = registryError(() =>
      buildRegistry({
        resources: [teams, defineResourceServer(people, { policy: { export: () => true } })],
        metadata: fixtureMetadata,
      }),
    );
    expect(error.issues).toEqual([
      'policy.export: the resource has no export (declare `export` in defineResourceServer)',
    ]);
  });
});

describe('cell formatting (§20.4)', () => {
  const runtime = exportOf({
    columns: [
      { field: 'name' },
      { field: 'status', values: 'label' },
      { field: 'active' },
      { field: 'score', decimals: 1 },
      { field: 'big' },
      { field: 'balance' },
      { field: 'birthday' },
      { field: 'seenAt' },
      { field: 'team.code', label: 'Code' },
      { field: 'nickname', format: (value: unknown) => (value ? `@${String(value)}` : null) },
    ],
    booleans: ['Yes', 'No'],
  });
  const column = (path: string) => {
    const found = runtime.columns.find((candidate) => candidate.path === path);
    if (!found) throw new Error(path);
    return found;
  };
  const cell = (path: string, record: Record<string, unknown>) =>
    formatCell(column(path), record, runtime.booleans);

  it('writes each type', () => {
    expect(cell('status', { status: 'blocked' })).toBe('Blocked');
    expect(cell('status', { status: null })).toBe('');
    expect(cell('active', { active: false })).toBe('No');
    expect(cell('score', { score: 2.25 })).toBe('2.3');
    expect(cell('score', { score: -2.25 })).toBe('-2.3');
    expect(cell('score', { score: 1e-7 })).toBe('0.0');
    expect(cell('big', { big: '9007199254740993' })).toBe('9007199254740993');
    expect(cell('balance', { balance: '12345678901234567890.005' })).toBe(
      '12345678901234567890.01',
    );
    // Never a negative zero.
    expect(cell('balance', { balance: '-0.004' })).toBe('0.00');
    expect(cell('birthday', { birthday: '1815-12-10' })).toBe('1815-12-10');
    expect(cell('seenAt', { seenAt: '2026-03-02T10:00:00.000Z' })).toBe('2026-03-02T10:00:00.000Z');
    expect(cell('team.code', { team: { code: 'a' } })).toBe('a');
    expect(cell('team.code', { team: null })).toBe('');
    expect(cell('nickname', { nickname: 'ada' })).toBe('@ada');
    expect(cell('nickname', { nickname: null })).toBe('');
  });

  it('encodes rows: header, BOM, neutralized formulas, negative numbers kept numeric', () => {
    expect(headerRow(runtime.columns.slice(0, 2), true)).toBe('\uFEFFName,Status\r\n');
    expect(headerRow(runtime.columns.slice(8, 9), false)).toBe('Code\r\n');
    const row = recordRow(
      [column('name'), column('score'), column('balance'), column('nickname')],
      { name: '=SUM(A1)', score: -1, balance: '-3.5', nickname: '-x' },
      runtime.booleans,
    );
    expect(row).toBe(`'=SUM(A1),-1.0,-3.50,'@-x\r\n`);
    expect(recordRow([column('name')], { name: '-1+2' }, runtime.booleans)).toBe(`'-1+2\r\n`);
    expect(recordRow([column('name')], { name: 'a,"b"\nc' }, runtime.booleans)).toBe(
      '"a,""b""\nc"\r\n',
    );
  });

  it('formulaGuard: false writes that column as is, still quoted (review WP2.10 M2)', () => {
    const raw = exportOf({
      columns: [{ field: 'name', formulaGuard: false }, { field: 'nickname' }],
    }).columns;
    expect(raw.map((entry) => entry.formulaGuard)).toEqual([false, true]);
    expect(recordRow(raw, { name: '+1 801', nickname: '+1 801' }, runtime.booleans)).toBe(
      `+1 801,'+1 801\r\n`,
    );
    expect(recordRow(raw, { name: '=a,b', nickname: null }, runtime.booleans)).toBe(`"=a,b",\r\n`);
  });
});
