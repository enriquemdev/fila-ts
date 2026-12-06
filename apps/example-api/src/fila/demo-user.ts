/**
 * The demo user of the example API. There is no authentication yet: every request is the demo
 * user, and its role is **synthetic** — chosen per request by the `x-fila-demo-role` header or the
 * `fila_demo_role` cookie (`admin` by default), so the panel and the tests can switch to the
 * read-only `viewer` without a migration (the Prisma `Role` enum only has `admin | editor`).
 *
 * A real app resolves the user from its session and returns `null` when there is none (401). Never
 * let a client pick its own role like this outside a demo.
 */
import type { ExecutionContext } from '@nestjs/common';

export const DEMO_ROLES = ['admin', 'viewer'] as const;
export type DemoRole = (typeof DEMO_ROLES)[number];

export interface DemoUser {
  readonly id: string;
  readonly role: DemoRole;
}

export const DEMO_ROLE_HEADER = 'x-fila-demo-role';
export const DEMO_ROLE_COOKIE = 'fila_demo_role';

export const DEMO_USER: DemoUser = Object.freeze({ id: 'demo', role: 'admin' });

const USERS: Readonly<Record<DemoRole, DemoUser>> = {
  admin: DEMO_USER,
  viewer: Object.freeze({ id: 'demo', role: 'viewer' }),
};

interface RequestLike {
  readonly headers?: Readonly<Record<string, string | readonly string[] | undefined>>;
}

function first(value: string | readonly string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : value?.[0];
}

/** The value of one cookie of a `Cookie` header (no cookie parser in the demo). */
export function readCookie(header: string | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function isRole(value: string | undefined): value is DemoRole {
  return (DEMO_ROLES as readonly (string | undefined)[]).includes(value);
}

/** The demo user of a request: the header wins over the cookie; anything unknown is `admin`. */
export function demoUserOf(request: RequestLike): DemoUser {
  const header = first(request.headers?.[DEMO_ROLE_HEADER]);
  const cookie = readCookie(first(request.headers?.cookie), DEMO_ROLE_COOKIE);
  const role = isRole(header) ? header : isRole(cookie) ? cookie : 'admin';
  return USERS[role];
}

/** `getUser` of the example API. */
export function getDemoUser(context: ExecutionContext): DemoUser {
  return demoUserOf(context.switchToHttp().getRequest<RequestLike>());
}
