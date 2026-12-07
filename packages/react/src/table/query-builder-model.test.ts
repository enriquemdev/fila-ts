import {
  belongsTo,
  type ConditionalFilter,
  decimalString,
  defineResource,
  FILTER_OPERATORS,
  type Filter,
  type FilterOperator,
  INT32_MAX,
  MAX_FILTER_DEPTH,
  MAX_FILTERS,
  MAX_FILTERS_PARAM_LENGTH,
  MAX_IN_VALUES,
  MAX_STRING_LENGTH,
  OPERATORS_BY_TYPE,
  operatorsFor,
  parseListQuery,
  serializeListQuery,
} from '@fila-ts/core';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  boundCombinedFilters,
  canNestGroup,
  compileConditionDraft,
  compileQueryBuilderDraft,
  countFilterNodes,
  countLeafConditions,
  createConditionDraft,
  createGroupDraft,
  draftFromProtocolFilter,
  fitsCombinedFilterLimits,
  getQueryBuilderFields,
  QUERY_BUILDER_OPERATOR_LABELS,
  type QueryBuilderConditionDraft,
  type QueryBuilderDraftValue,
  splitTableAndQueryBuilderFilters,
  toRefineQueryBuilderFilter,
} from './query-builder-model.ts';
import { clientWhitelist } from './use-resource-table.ts';

const customers = defineResource('customers', {
  model: 'Customer',
  recordTitle: 'name',
  schema: z.object({ id: z.number().int(), name: z.string() }),
  input: z.object({ name: z.string() }),
  table: { columns: [{ type: 'text', field: 'name' }], search: ['name'] },
  form: { fields: [] },
});

const items = defineResource('items', {
  model: 'Item',
  recordTitle: 'title',
  schema: z.object({
    id: z.number().int(),
    title: z.string(),
    notes: z.string().nullable(),
    stock: z.number().int(),
    price: decimalString(),
    rating: z.number(),
    active: z.boolean(),
    dueOn: z.iso.date(),
    createdAt: z.iso.datetime(),
    status: z.enum(['draft', 'published', 'archived']),
    customerId: z.number().int(),
  }),
  input: z.object({ title: z.string() }),
  relations: { customer: belongsTo(() => customers, { foreignKey: 'customerId' }) },
  table: {
    columns: [
      { type: 'text', field: 'title', label: 'Title' },
      { type: 'money', field: 'price', currency: 'EUR', label: 'Unit price' },
      {
        type: 'badge',
        field: 'status',
        labels: { draft: 'Draft item', published: 'Live' },
      },
      { type: 'datetime', field: 'createdAt', label: 'Created' },
    ],
    filters: [
      { type: 'ternary', field: 'active', trueLabel: 'Active', falseLabel: 'Inactive' },
      { type: 'select', field: 'stock', options: [{ value: 0, label: 'Out of stock' }] },
    ],
    queryBuilder: [
      'title',
      'notes',
      'stock',
      'price',
      'rating',
      'active',
      'dueOn',
      'createdAt',
      'status',
      'id',
      'customerId',
    ],
  },
  form: { fields: [] },
});

const whitelist = clientWhitelist(items);
const specs = getQueryBuilderFields(items, whitelist);
const specByPath = new Map(specs.map((spec) => [spec.path, spec]));

function assertPassesProtocol(filter: Filter | undefined) {
  expect(filter).toBeDefined();
  const params = serializeListQuery({ filters: filter ? [filter] : [] });
  const parsed = parseListQuery(params, whitelist);
  expect(parsed.ok, parsed.ok ? '' : JSON.stringify(parsed.error)).toBe(true);
}

describe('getQueryBuilderFields', () => {
  it('resolves labels, operators from whitelist, enum options, and belongsTo relations', () => {
    expect(specs.map((s) => s.path)).toEqual([
      'title',
      'notes',
      'stock',
      'price',
      'rating',
      'active',
      'dueOn',
      'createdAt',
      'status',
      'id',
      'customerId',
    ]);
    expect(specByPath.get('price')?.label).toBe('Unit price');
    expect(specByPath.get('createdAt')?.label).toBe('Created');
    expect(specByPath.get('dueOn')?.label).toBe('Due on');
    expect(specByPath.get('status')?.options).toEqual([
      { value: 'draft', label: 'Draft item' },
      { value: 'published', label: 'Live' },
      { value: 'archived', label: 'Archived' },
    ]);
    expect(specByPath.get('customerId')?.relation).toBe('customer');
    expect(specByPath.get('id')?.relation).toBeUndefined();
    expect(specByPath.get('notes')?.operators).toEqual(operatorsFor('string', true));
    expect(specByPath.get('title')?.operators).toEqual(operatorsFor('string', false));
  });

  it('has a human-readable label for every protocol operator', () => {
    for (const op of FILTER_OPERATORS) {
      expect(QUERY_BUILDER_OPERATOR_LABELS[op]).toBeTruthy();
    }
  });
});

describe('every operator in docs/protocol.md §5.5 passes parseListQuery', () => {
  const sampleValue = (field: string, operator: FilterOperator): QueryBuilderDraftValue => {
    if (operator === 'null' || operator === 'nnull') return undefined;
    switch (field) {
      case 'title':
      case 'notes':
        return operator === 'in' || operator === 'nin' ? ['Alpha', '100% _test'] : 'Widget 100%';
      case 'stock':
        if (operator === 'between') return ['1', '50'];
        if (operator === 'in' || operator === 'nin') return ['0', '10', '25'];
        return '10';
      case 'price':
        if (operator === 'between') return ['9.99', '100.50'];
        if (operator === 'in' || operator === 'nin') return ['9.90', '20.00'];
        return '19.90';
      case 'rating':
        if (operator === 'between') return ['1.5', '4.75'];
        if (operator === 'in' || operator === 'nin') return ['2.5', '5'];
        return '4.25';
      case 'active':
        return 'true';
      case 'dueOn':
        return operator === 'between' ? ['2026-01-01', '2026-12-31'] : '2026-06-15';
      case 'createdAt':
        return operator === 'between' ? ['2026-01-01', '2026-12-31'] : '2026-06-15';
      case 'status':
        return operator === 'in' || operator === 'nin' ? ['draft', 'published'] : 'published';
      case 'id':
      case 'customerId':
        return operator === 'in' || operator === 'nin' ? ['1', '42'] : '7';
      default:
        throw new Error(`No sample for ${field}`);
    }
  };

  const cases: [string, FilterOperator][] = [
    ...OPERATORS_BY_TYPE.string.map((op): [string, FilterOperator] => ['title', op]),
    ['notes', 'null'],
    ['notes', 'nnull'],
    ...OPERATORS_BY_TYPE.number.map((op): [string, FilterOperator] => ['stock', op]),
    ...OPERATORS_BY_TYPE.number.map((op): [string, FilterOperator] => ['price', op]),
    ...OPERATORS_BY_TYPE.number.map((op): [string, FilterOperator] => ['rating', op]),
    ...OPERATORS_BY_TYPE.boolean.map((op): [string, FilterOperator] => ['active', op]),
    ...OPERATORS_BY_TYPE.date.map((op): [string, FilterOperator] => ['dueOn', op]),
    ...OPERATORS_BY_TYPE.datetime.map((op): [string, FilterOperator] => ['createdAt', op]),
    ...OPERATORS_BY_TYPE.enum.map((op): [string, FilterOperator] => ['status', op]),
    ...OPERATORS_BY_TYPE.id.map((op): [string, FilterOperator] => ['id', op]),
    ...OPERATORS_BY_TYPE.id.map((op): [string, FilterOperator] => ['customerId', op]),
  ];

  it.each(cases)('%s %s compiles and passes parseListQuery', (field, operator) => {
    const spec = specByPath.get(field);
    expect(spec).toBeDefined();
    const draft: QueryBuilderConditionDraft = {
      id: `c-${field}-${operator}`,
      kind: 'condition',
      field,
      operator,
      value: sampleValue(field, operator),
    };
    const compiled = compileConditionDraft(draft, spec);
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    assertPassesProtocol(compiled.filter);

    // Decimal values stay canonical strings (never floats).
    if (field === 'price' && operator === 'eq') {
      expect(compiled.filter?.value).toBe('19.9');
    }
    if (field === 'stock' && operator === 'eq') {
      expect(compiled.filter?.value).toBe(10);
    }
    if (field === 'active' && operator === 'eq') {
      expect(compiled.filter?.value).toBe(true);
    }
  });

  it('supports open-ended between bounds and ISO datetime instants', () => {
    const openEnd = compileConditionDraft(
      { id: 'c1', kind: 'condition', field: 'price', operator: 'between', value: ['10.00', ''] },
      specByPath.get('price'),
    );
    expect(openEnd).toEqual({
      ok: true,
      filter: { field: 'price', operator: 'between', value: ['10', null] },
    });
    if (openEnd.ok) assertPassesProtocol(openEnd.filter);

    const openStart = compileConditionDraft(
      {
        id: 'c2',
        kind: 'condition',
        field: 'createdAt',
        operator: 'between',
        value: ['', '2026-12-01'],
      },
      specByPath.get('createdAt'),
    );
    expect(openStart).toEqual({
      ok: true,
      filter: { field: 'createdAt', operator: 'between', value: [null, '2026-12-01'] },
    });
    if (openStart.ok) assertPassesProtocol(openStart.filter);

    const instant = compileConditionDraft(
      {
        id: 'c3',
        kind: 'condition',
        field: 'createdAt',
        operator: 'gte',
        value: '2026-12-01T10:30:00+02:00',
      },
      specByPath.get('createdAt'),
    );
    expect(instant).toEqual({
      ok: true,
      filter: { field: 'createdAt', operator: 'gte', value: '2026-12-01T08:30:00.000Z' },
    });
    if (instant.ok) assertPassesProtocol(instant.filter);
  });

  it('rejects invalid field values cleanly instead of emitting broken protocol queries', () => {
    expect(
      compileConditionDraft(
        { id: 'bad-int', kind: 'condition', field: 'stock', operator: 'eq', value: '1.5' },
        specByPath.get('stock'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        {
          id: 'huge-int',
          kind: 'condition',
          field: 'stock',
          operator: 'eq',
          value: String(INT32_MAX + 1),
        },
        specByPath.get('stock'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        { id: 'bad-dec', kind: 'condition', field: 'price', operator: 'gte', value: '1e5' },
        specByPath.get('price'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        { id: 'bad-date', kind: 'condition', field: 'dueOn', operator: 'eq', value: '2026-02-30' },
        specByPath.get('dueOn'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        {
          id: 'bad-dt',
          kind: 'condition',
          field: 'createdAt',
          operator: 'eq',
          value: '2026-12-01T10:00:00',
        },
        specByPath.get('createdAt'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        { id: 'bad-enum', kind: 'condition', field: 'status', operator: 'eq', value: 'unknown' },
        specByPath.get('status'),
      ).ok,
    ).toBe(false);
    expect(
      compileConditionDraft(
        { id: 'bad-id', kind: 'condition', field: 'id', operator: 'eq', value: '007' },
        specByPath.get('id'),
      ).ok,
    ).toBe(false);
  });

  it('strips NUL and caps string values at MAX_STRING_LENGTH code points', () => {
    const compiled = compileConditionDraft(
      {
        id: 'long-str',
        kind: 'condition',
        field: 'title',
        operator: 'contains',
        value: `${'😀'.repeat(MAX_STRING_LENGTH + 20)}\u0000`,
      },
      specByPath.get('title'),
    );
    expect(compiled.ok).toBe(true);
    if (!compiled.ok) return;
    expect(Array.from(compiled.filter?.value as string)).toHaveLength(MAX_STRING_LENGTH);
    assertPassesProtocol(compiled.filter);
  });
});

describe('nested groups and MAX_FILTER_DEPTH', () => {
  it('allows nesting up to MAX_FILTER_DEPTH and blocks deeper groups', () => {
    expect(MAX_FILTER_DEPTH).toBe(3);
    expect(canNestGroup(1)).toBe(true);
    expect(canNestGroup(2)).toBe(false);

    const root = createGroupDraft('and', [
      { id: 'c1', kind: 'condition', field: 'active', operator: 'eq', value: 'true' },
      createGroupDraft('or', [
        { id: 'c2', kind: 'condition', field: 'price', operator: 'gte', value: '20.00' },
        { id: 'c3', kind: 'condition', field: 'stock', operator: 'eq', value: '0' },
        // Depth 3 subgroup whose children would sit at depth 4 must be pruned.
        createGroupDraft('and', [
          { id: 'c4', kind: 'condition', field: 'title', operator: 'contains', value: 'too-deep' },
        ]),
      ]),
    ]);

    const compiled = compileQueryBuilderDraft(root, specs, whitelist);
    expect(compiled.errors).toEqual({});
    expect(compiled.activeConditionCount).toBe(3);
    expect(compiled.filter).toEqual({
      operator: 'and',
      value: [
        { field: 'active', operator: 'eq', value: true },
        {
          operator: 'or',
          value: [
            { field: 'price', operator: 'gte', value: '20' },
            { field: 'stock', operator: 'eq', value: 0 },
          ],
        },
      ],
    });
    assertPassesProtocol(compiled.filter);

    // Round-trip through draftFromProtocolFilter keeps the exact nested tree.
    const rehydrated = draftFromProtocolFilter(compiled.filter);
    const recompiled = compileQueryBuilderDraft(rehydrated, specs, whitelist);
    expect(recompiled.filter).toEqual(compiled.filter);
  });
});

/** `title` is filterable (its quick filter) but not in `queryBuilder`: the server accepts it, the builder must not. */
const narrowItems = defineResource('narrow-items', {
  model: 'Item',
  recordTitle: 'title',
  schema: z.object({
    id: z.number().int(),
    title: z.string(),
    stock: z.number().int(),
    price: decimalString(),
    active: z.boolean(),
  }),
  input: z.object({ title: z.string() }),
  table: {
    columns: [
      { type: 'text', field: 'title' },
      { type: 'money', field: 'price', currency: 'EUR' },
      { type: 'number', field: 'stock' },
    ],
    filters: [{ type: 'select', field: 'title', options: [{ value: 'X', label: 'X' }] }],
    queryBuilder: ['price', 'stock', 'active'],
  },
  form: { fields: [] },
});
const narrowWhitelist = clientWhitelist(narrowItems);

describe('URL trees are kept or dropped whole per top-level entry (WP2.8 review N1)', () => {
  it('drops a group with a filterable field outside table.queryBuilder instead of trimming it', () => {
    const incoming: Filter[] = [
      {
        operator: 'or',
        value: [
          { field: 'price', operator: 'gt', value: '1' },
          { field: 'title', operator: 'eq', value: 'X' },
        ],
      },
    ];
    // The link is valid for the server…
    const parsed = parseListQuery(serializeListQuery({ filters: incoming }), narrowWhitelist);
    expect(parsed.ok).toBe(true);
    // …but `or:[price>1]` alone would return fewer rows than the link asked for.
    const split = splitTableAndQueryBuilderFilters(narrowItems, narrowWhitelist, incoming);
    expect(split.queryBuilder).toBeUndefined();
  });

  it('drops a flat condition on a filterable field outside table.queryBuilder', () => {
    const split = splitTableAndQueryBuilderFilters(narrowItems, narrowWhitelist, [
      { field: 'title', operator: 'ne', value: 'X' },
      { field: 'stock', operator: 'lt', value: 2 },
    ]);
    expect(split.filters).toEqual({});
    expect(split.queryBuilder).toEqual({
      operator: 'and',
      value: [{ field: 'stock', operator: 'lt', value: 2 }],
    });
  });

  it('drops a whole entry whose leaves would pass MAX_FILTER_DEPTH once wrapped in the root and', () => {
    const first: Filter = {
      operator: 'or',
      value: [
        { field: 'price', operator: 'gt', value: '1' },
        { field: 'stock', operator: 'lt', value: 2 },
      ],
    };
    const second: Filter = {
      operator: 'or',
      value: [
        { field: 'stock', operator: 'eq', value: 3 },
        {
          operator: 'and',
          value: [
            { field: 'price', operator: 'lt', value: '9' },
            { field: 'active', operator: 'eq', value: true },
          ],
        },
      ],
    };
    const parsed = parseListQuery(serializeListQuery({ filters: [first, second] }), whitelist);
    expect(parsed.ok).toBe(true);
    const split = splitTableAndQueryBuilderFilters(items, whitelist, [first, second]);
    // Not `or:[stock=3]`: the second entry is dropped whole, the first one kept as is.
    expect(split.queryBuilder).toEqual({ operator: 'and', value: [first] });
  });

  it('keeps a single valid root group untouched', () => {
    const tree: ConditionalFilter = {
      operator: 'or',
      value: [
        { field: 'stock', operator: 'eq', value: 3 },
        {
          operator: 'and',
          value: [
            { field: 'price', operator: 'lt', value: '9' },
            { field: 'active', operator: 'eq', value: true },
          ],
        },
      ],
    };
    expect(splitTableAndQueryBuilderFilters(items, whitelist, [tree]).queryBuilder).toEqual(tree);
  });
});

describe('protocol limits and coexistence with quick filters (Gate F1 Gemini I4)', () => {
  it('keeps quick filters and queryBuilder separate without collision', () => {
    const incoming: Filter[] = [
      { field: 'active', operator: 'eq', value: false },
      {
        operator: 'and',
        value: [
          { field: 'active', operator: 'eq', value: true },
          { field: 'stock', operator: 'eq', value: 0 },
        ],
      },
    ];
    const split = splitTableAndQueryBuilderFilters(items, whitelist, incoming);
    expect(split.filters).toEqual({ active: false });
    expect(split.queryBuilder).toEqual({
      operator: 'and',
      value: [
        { field: 'active', operator: 'eq', value: true },
        { field: 'stock', operator: 'eq', value: 0 },
      ],
    });
  });

  it('hydrates unclaimed flat conditions for queryBuilder fields into a root AND group', () => {
    const split = splitTableAndQueryBuilderFilters(items, whitelist, [
      { field: 'price', operator: 'gte', value: '15' },
    ]);
    expect(split.filters).toEqual({});
    expect(split.queryBuilder).toEqual({
      operator: 'and',
      value: [{ field: 'price', operator: 'gte', value: '15' }],
    });
  });

  it('enforces MAX_FILTERS across quick filters + query builder combined', () => {
    // 1 quick filter + 1 root group + 50 conditions = 52 nodes (> MAX_FILTERS = 50).
    const fiftyConditions: Filter[] = Array.from({ length: MAX_FILTERS }, (_, i) => ({
      field: 'stock',
      operator: 'eq',
      value: i,
    }));
    const oversized: ConditionalFilter = { operator: 'or', value: fiftyConditions };
    expect(fitsCombinedFilterLimits(items.table.filters, { active: true }, oversized)).toBe(false);

    const bounded = boundCombinedFilters(items.table.filters, { active: true }, oversized);
    expect(bounded.filters).toEqual({ active: true });
    expect(bounded.queryBuilder).toBeDefined();
    // 1 quick filter + 1 root group + 48 leaf conditions = 50 total nodes.
    const combined: Filter[] = [
      { field: 'active', operator: 'eq', value: true },
      ...(bounded.queryBuilder ? [bounded.queryBuilder] : []),
    ];
    expect(countFilterNodes(combined)).toBe(MAX_FILTERS);
    expect(countLeafConditions(combined)).toBe(MAX_FILTERS - 1);
    const parsed = parseListQuery(serializeListQuery({ filters: combined }), whitelist);
    expect(parsed.ok).toBe(true);
  });

  it('enforces MAX_IN_VALUES and MAX_FILTERS_PARAM_LENGTH', () => {
    const tooMany: ConditionalFilter = {
      operator: 'and',
      value: [
        {
          field: 'stock',
          operator: 'in',
          value: Array.from({ length: MAX_IN_VALUES + 5 }, (_, i) => i),
        },
      ],
    };
    expect(fitsCombinedFilterLimits(items.table.filters, {}, tooMany)).toBe(false);
    const boundedIn = boundCombinedFilters(items.table.filters, {}, tooMany);
    const first = boundedIn.queryBuilder?.value[0];
    expect(first && 'value' in first && Array.isArray(first.value) ? first.value.length : 0).toBe(
      MAX_IN_VALUES,
    );

    const hugeStrings: ConditionalFilter = {
      operator: 'or',
      value: Array.from({ length: 45 }, () => ({
        field: 'title',
        operator: 'contains',
        value: 'a'.repeat(MAX_STRING_LENGTH),
      })),
    };
    expect(JSON.stringify([hugeStrings]).length).toBeGreaterThan(MAX_FILTERS_PARAM_LENGTH);
    expect(fitsCombinedFilterLimits(items.table.filters, {}, hugeStrings)).toBe(false);

    const boundedHuge = boundCombinedFilters(items.table.filters, {}, hugeStrings);
    expect(boundedHuge.queryBuilder).toBeDefined();
    const json = JSON.stringify([boundedHuge.queryBuilder]);
    expect(json.length).toBeLessThanOrEqual(MAX_FILTERS_PARAM_LENGTH);
    assertPassesProtocol(boundedHuge.queryBuilder);
  });

  it('adds Refine dummy value for null/nnull inside groups and strips it on serialize', () => {
    const group: ConditionalFilter = {
      operator: 'or',
      value: [
        { field: 'notes', operator: 'null' },
        { field: 'notes', operator: 'nnull' },
      ],
    };
    const refineFilter = toRefineQueryBuilderFilter(group);
    expect(refineFilter).toEqual({
      operator: 'or',
      key: '$queryBuilder',
      value: [
        { field: 'notes', operator: 'null', value: true },
        { field: 'notes', operator: 'nnull', value: true },
      ],
    });
    assertPassesProtocol(refineFilter);
    const serialized = serializeListQuery({ filters: [refineFilter] }).get('filters');
    expect(JSON.parse(serialized ?? '[]')).toEqual([group]);
  });

  it('creates condition drafts with valid defaults', () => {
    const priceSpec = specByPath.get('price');
    expect(priceSpec).toBeDefined();
    if (!priceSpec) return;
    const cond = createConditionDraft(priceSpec);
    expect(cond.field).toBe('price');
    expect(cond.operator).toBe('eq');
    expect(cond.value).toBe('');
  });
});

describe('compileQueryBuilderDraft checks the result against the protocol (WP2.8 review N5c)', () => {
  it('rejects a tree whose ?filters= would pass MAX_FILTERS_PARAM_LENGTH', () => {
    const conditions: QueryBuilderConditionDraft[] = Array.from({ length: 45 }, (_, i) => ({
      id: `c${i}`,
      kind: 'condition',
      field: 'title',
      operator: 'contains',
      value: 'a'.repeat(MAX_STRING_LENGTH),
    }));
    const compiled = compileQueryBuilderDraft(
      createGroupDraft('and', conditions),
      specs,
      whitelist,
    );
    expect(compiled.errors).toEqual({});
    expect(compiled.rejected).toBeDefined();
    expect(compiled.filter).toBeUndefined();
  });
});
