/**
 * `GET /_me` (docs/protocol.md §12.3): who the user is (as the host chooses to describe them) and
 * their abilities on every registered resource, for the navigation and the list/create buttons.
 * Loaded once per panel session and after login changes; record abilities travel with the records
 * (`$abilities`, §12.4). Never a source of truth: the server checks the policy on every request.
 */
import { z } from 'zod';
import { type ResourceAbilities, resourceAbilitiesSchema } from '../policy/abilities.ts';

/**
 * The user as shown by the panel (avatar menu). Produced by the host's `describeUser` (only what it
 * returns is sent; default `{}`), never the raw user object.
 */
export interface MeUser {
  readonly id?: string | number;
  readonly name?: string;
  readonly email?: string;
  /** `https:` URL or a data URL of an image. */
  readonly avatarUrl?: string;
}

/** `200` body of `GET /_me`. */
export interface MeResponse {
  readonly user: MeUser;
  /** By resource name, every resource with a generated controller. */
  readonly resources: Readonly<Record<string, ResourceAbilities>>;
}

export const ME_PATH = '_me';

const SHORT = 255;

export const meUserSchema: z.ZodType<MeUser> = z.strictObject({
  id: z.union([z.string().max(SHORT), z.number()]).optional(),
  name: z.string().max(SHORT).optional(),
  email: z.string().max(SHORT).optional(),
  avatarUrl: z
    .string()
    .max(100_000)
    .refine((url) => url.startsWith('https://') || url.startsWith('data:image/'), {
      error: 'avatarUrl must be an https: or data:image/ URL',
    })
    .optional(),
});

/** Validates `GET /_me` on the client and in contract tests. */
export const meResponseSchema: z.ZodType<MeResponse> = z.strictObject({
  user: meUserSchema,
  resources: z.record(z.string(), resourceAbilitiesSchema),
});
