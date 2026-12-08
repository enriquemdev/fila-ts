'use client';

import { EllipsisVerticalIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { PanelLink } from '../panel/panel-link.tsx';
import { Button } from '../ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx';

/** One row action as a menu item: a link (`href`) or a command (`onSelect`). */
export interface RowMenuEntry {
  readonly key: string;
  readonly label: string;
  readonly icon?: ReactNode;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly href?: string;
  readonly onSelect?: () => void;
}

/**
 * A row's actions collapsed into one "⋮" menu (WP2.11): the table uses it when a row has more than
 * one action and the table is narrower than `ROW_ACTIONS_INLINE_MIN_WIDTH`, so the actions column
 * stays one button wide on tablets and phones.
 */
export function RowActionsMenu({
  title,
  entries,
}: {
  /** The record's title: the trigger is "Actions for {title}". */
  readonly title: string;
  readonly entries: readonly RowMenuEntry[];
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`Actions for ${title}`}
            data-slot="row-actions-trigger"
          />
        }
      >
        <EllipsisVerticalIcon aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-40">
        {entries.map((entry) => (
          <DropdownMenuItem
            key={entry.key}
            variant={entry.destructive ? 'destructive' : 'default'}
            disabled={entry.disabled}
            render={entry.href !== undefined ? <PanelLink href={entry.href} /> : undefined}
            onClick={entry.onSelect}
          >
            {entry.icon}
            {entry.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
