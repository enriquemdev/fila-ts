'use client';

import { cn } from 'cn';
import { isValidElement, type ReactNode, useContext } from 'react';
import { defaultNavigationIcons, type FilaIconRegistry } from '../layout/icon-registry.tsx';
import { FilaShellConfigContext } from '../panel/shell-config.ts';

const warnedSchemaIcons = new Set<string>();

/**
 * Resolves an optional schema icon key (`section.icon`, `tab.icon`, `step.icon`) from the provided
 * registry, the active `<FilaPanel>` registry, or `defaultNavigationIcons`. Returns `null` when
 * `name` is omitted or unknown (with a one-time dev warning for unknown keys).
 */
export function SchemaIcon({
  name,
  icons,
  className,
}: {
  readonly name: string | undefined;
  readonly icons?: FilaIconRegistry | undefined;
  readonly className?: string;
}): ReactNode {
  const shellConfig = useContext(FilaShellConfigContext);
  if (!name) return null;

  const entry =
    (icons && Object.hasOwn(icons, name) ? icons[name] : undefined) ??
    (shellConfig && Object.hasOwn(shellConfig.icons, name) ? shellConfig.icons[name] : undefined) ??
    (Object.hasOwn(defaultNavigationIcons, name) ? defaultNavigationIcons[name] : undefined);

  if (!entry) {
    if (process.env.NODE_ENV !== 'production' && !warnedSchemaIcons.has(name)) {
      warnedSchemaIcons.add(name);
      console.warn(
        `[fila-ts] Unknown schema icon "${name}". Register it with <FilaPanel icons={{ … }}>.`,
      );
    }
    return null;
  }

  if (isValidElement(entry)) {
    return (
      <span aria-hidden className={cn('inline-flex shrink-0 [&>svg]:size-4', className)}>
        {entry}
      </span>
    );
  }

  const Icon = entry;
  return <Icon aria-hidden className={cn('size-4 shrink-0', className)} />;
}
