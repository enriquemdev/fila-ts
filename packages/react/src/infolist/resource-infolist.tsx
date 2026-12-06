'use client';

import {
  type Ability,
  type AnyResource,
  type AnyValues,
  type FormRootNode,
  type InfolistContext,
  type InfolistEntry,
  isLayoutNode,
} from '@fila-ts/core';
import { useMemo } from 'react';
import type { FilaIconRegistry } from '../layout/icon-registry.tsx';
import { useSchemaAbilities } from '../panel/abilities.tsx';
import { closureNodeVisibility, evaluateVisible } from '../schema/form-state.ts';
import { hasSurfaceLayout, SchemaRenderer } from '../schema/schema-renderer.tsx';
import { DEFAULT_TABLE_LOCALE } from '../table/format.ts';
import { Card, CardContent } from '../ui/card.tsx';
import { InfolistEntryView } from './infolist-entry.tsx';

export interface ResourceInfolistProps {
  /** Resource whose `infolist.schema` drives the layout (defaults to table columns). */
  readonly resource: AnyResource;
  /** Record loaded from `GET /:resource/:id`. */
  readonly record: AnyValues;
  /** Locale for numbers, money and dates (`Intl`). Default `'en-US'`. */
  readonly locale?: string;
  /** Ability checker passed into infolist `visible`/`formatState` closures. Default: fail closed. */
  readonly can?: (ability: Ability) => boolean;
  /** Optional icon registry override for section/tab icons. */
  readonly icons?: FilaIconRegistry;
  readonly className?: string;
}

/**
 * Pure presentational renderer for `resource.infolist`: arranges entries with `SchemaRenderer`
 * (section, grid, fieldset, tabs) and formats values with `InfolistEntryView` (reusing table
 * column renderers). When the resource has no top-level surface layout (e.g. default column
 * entries), wraps them in a responsive 2-column card.
 */
export function ResourceInfolist({
  resource,
  record,
  locale = DEFAULT_TABLE_LOCALE,
  can,
  icons,
  className,
}: ResourceInfolistProps) {
  const panelAbilities = useSchemaAbilities(resource.name, record);
  const effectiveCan = can ?? panelAbilities.can;
  const context = useMemo<InfolistContext<AnyValues>>(
    () =>
      Object.freeze({
        record,
        can: (ability: Ability) => {
          try {
            return effectiveCan(ability) === true;
          } catch {
            return false;
          }
        },
      }),
    [effectiveCan, record],
  );

  const isEntryVisible = (entry: InfolistEntry) => evaluateVisible(entry.visible, context);

  const schema = resource.infolist.schema as readonly FormRootNode<
    InfolistEntry,
    InfolistContext<AnyValues>
  >[];

  const surfaceLayout = hasSurfaceLayout(schema);
  const hasAnyLayout = schema.some((node) => isLayoutNode(node));

  const rendered = (
    <SchemaRenderer
      nodes={schema}
      isNodeVisible={closureNodeVisibility(context, isEntryVisible)}
      columns={hasAnyLayout ? undefined : { default: 1, sm: 2 }}
      icons={icons}
      className={surfaceLayout ? className : undefined}
      getLeafKey={(entry, index) => `${entry.field}-${index}`}
      renderLeaf={(entry) =>
        isEntryVisible(entry) && (
          <InfolistEntryView
            resource={resource}
            entry={entry}
            record={record}
            context={context}
            locale={locale}
          />
        )
      }
    />
  );

  if (surfaceLayout) {
    return rendered;
  }

  return (
    <Card className={className}>
      <CardContent>{rendered}</CardContent>
    </Card>
  );
}
