'use client';

import { Link } from '@refinedev/core';
import type { ComponentProps } from 'react';

type AnchorProps = Omit<ComponentProps<'a'>, 'href'>;

export interface PanelLinkProps extends AnchorProps {
  href: string;
}

/**
 * Client-side link for panel pages. Goes through Refine's router provider (Next's `<Link>` in a
 * Next host), so the package does not import `next/link` itself. `data-slot="panel-link"` (unless
 * given) puts it under the host-CSS guard of styles.css (WP2.11).
 */
export function PanelLink({ href, ...props }: PanelLinkProps) {
  return <Link<AnchorProps> to={href} data-slot="panel-link" {...props} />;
}
