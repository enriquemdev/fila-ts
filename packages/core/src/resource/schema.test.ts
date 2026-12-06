import { describe, expect, it } from 'vitest';
import {
  checkSchemaLayout,
  type FormRootNode,
  flattenSchema,
  isLayoutNode,
  walkSchema,
} from './schema.ts';

type Leaf = { readonly type: 'text'; readonly name: string };
type Node = FormRootNode<Leaf, unknown>;

const text = (name: string): Leaf => ({ type: 'text', name });

const tree: readonly Node[] = [
  text('a'),
  {
    type: 'section',
    heading: 'Main',
    columns: 2,
    schema: [
      text('b'),
      { type: 'grid', columns: { default: 1, md: 3 }, schema: [text('c')] },
      {
        type: 'tabs',
        key: 'details',
        tabs: [
          { label: 'One', schema: [text('d')] },
          { label: 'Two', key: 'two', visible: false, schema: [text('e')] },
        ],
      },
    ],
  },
  { type: 'fieldset', label: 'Address', schema: [text('f')] },
];

describe('walkSchema / flattenSchema', () => {
  it('lists the leaves in document order', () => {
    expect(flattenSchema(tree).map((leaf) => leaf.name)).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
  });

  it('records the containers around each leaf, tabs included', () => {
    const leaves = walkSchema(tree);
    const containers = (name: string) =>
      leaves
        .find((leaf) => leaf.leaf.name === name)
        ?.containers.map((c) => `${c.type}:${c.key}${c.visible === false ? ':hidden' : ''}`);
    expect(containers('a')).toEqual([]);
    expect(containers('c')).toEqual(['section:1', 'grid:1.1']);
    expect(containers('d')).toEqual(['section:1', 'tabs:details', 'tab:details.tabs.0']);
    expect(containers('e')).toEqual(['section:1', 'tabs:details', 'tab:two:hidden']);
  });

  it('walks wizard steps', () => {
    const wizard: Node = {
      type: 'wizard',
      steps: [
        { label: 'Customer', schema: [text('a')] },
        { label: 'Items', key: 'items', schema: [text('b')] },
      ],
    };
    const leaves = walkSchema([wizard]);
    expect(leaves.map((leaf) => leaf.containers.map((c) => c.key))).toEqual([
      ['0', '0.steps.0'],
      ['0', 'items'],
    ]);
  });

  it('tells layout nodes from leaves', () => {
    expect(isLayoutNode(text('a') as Node)).toBe(false);
    expect(isLayoutNode(tree[1] as Node)).toBe(true);
  });
});

describe('checkSchemaLayout', () => {
  const check = (nodes: readonly unknown[], allowWizard = true) =>
    checkSchemaLayout('form.schema', nodes as readonly Node[], { allowWizard });

  it('accepts a valid tree', () => {
    expect(check(tree)).toEqual([]);
  });

  it('allows a wizard only as the single root node of a form', () => {
    const wizard = { type: 'wizard', steps: [{ label: 'One', schema: [text('a')] }] };
    expect(check([wizard])).toEqual([]);
    expect(check([wizard, text('b')]).join()).toMatch(/only root node/);
    expect(check([{ type: 'section', schema: [wizard] }]).join()).toMatch(/only root node/);
    expect(check([wizard], false).join()).toMatch(/only allowed in forms/);
  });

  it('rejects bad grids, empty tabs and steps, duplicate keys and non-nodes', () => {
    const issues = check([
      { type: 'grid', columns: 13, schema: [] },
      { type: 'section', columns: { md: 0 }, schema: [] },
      { type: 'tabs', tabs: [] },
      { type: 'section', key: 'x', schema: [] },
      { type: 'fieldset', key: 'x', label: 'X', schema: [] },
      null,
    ]);
    expect(issues).toEqual([
      'form.schema[0]: columns must be integers between 1 and 12',
      'form.schema[1]: columns must be integers between 1 and 12',
      'form.schema[2]: tabs need at least one tab',
      'form.schema[4]: key "x" is used twice',
      'form.schema[5]: not a schema node',
    ]);
    expect(check([{ type: 'wizard', steps: [] }]).join()).toMatch(/at least one step/);
  });

  it('validates columns null/breakpoints and columnSpan, and walks malformed trees without throwing (N3)', () => {
    const malformed = [
      { type: 'section', columns: null, schema: [null] },
      { type: 'grid', columns: { tablet: 2 }, schema: [] },
      { type: 'text', name: 'a', columnSpan: 13 },
      { type: 'text', name: 'b', columnSpan: { giant: 'full' } },
      { type: 'section', columnSpan: 'half', schema: null },
      { type: 'tabs', tabs: [null] },
      { type: 'wizard', steps: [null] },
    ];
    const issues = check(malformed);
    expect(issues.join('\n')).toMatch(/columns must be integers between 1 and 12/);
    expect(issues.join('\n')).toMatch(/unknown breakpoint "tablet" in columns/);
    expect(issues.join('\n')).toMatch(/columnSpan must be "full"/);
    expect(issues.join('\n')).toMatch(/unknown breakpoint "giant" in columnSpan/);
    expect(issues.join('\n')).toMatch(/not a tab/);
    expect(issues.join('\n')).toMatch(/not a wizard step/);
    // walkSchema / flattenSchema skip malformed nodes without throwing TypeError.
    expect(() => walkSchema(malformed as readonly Node[])).not.toThrow();
    expect(flattenSchema(malformed as readonly Node[]).map((leaf) => leaf.name)).toEqual([
      'a',
      'b',
    ]);
  });
});
