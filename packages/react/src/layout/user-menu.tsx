'use client';

import { LogOutIcon } from 'lucide-react';
import { Avatar, AvatarFallback, AvatarImage } from '../ui/avatar.tsx';
import { Button } from '../ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx';
import { userInitials } from './initials.ts';
import { useShellContext } from './shell-context.ts';
import type { ShellUser, UserMenuItem } from './types.ts';

export interface UserMenuProps {
  user: ShellUser;
  /** Extra entries (profile, settings…) shown between the user label and "Sign out". */
  items?: readonly UserMenuItem[];
  /** Shows a "Sign out" entry when set. */
  onSignOut?: () => void;
}

/** Avatar button with a dropdown: user name/email, custom items and sign out (Filament's user menu). */
export function UserMenu({ user, items = [], onSignOut }: UserMenuProps) {
  const { link: Link, labels } = useShellContext();

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="rounded-full"
            aria-label={`${labels.userMenu} (${user.name})`}
          />
        }
      >
        <Avatar size="sm" aria-hidden>
          {user.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
          <AvatarFallback className="text-xs">{userInitials(user.name)}</AvatarFallback>
        </Avatar>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex flex-col gap-0.5 font-normal">
            <span className="truncate font-medium text-fila-foreground">{user.name}</span>
            {user.email && (
              <span className="truncate text-fila-muted-foreground text-xs">{user.email}</span>
            )}
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        {items.length > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              {items.map((item, index) => (
                <DropdownMenuItem
                  key={item.key ?? item.href ?? `item-${index}`}
                  variant={item.variant}
                  onClick={item.onSelect}
                  render={item.href ? <Link href={item.href} /> : undefined}
                >
                  {item.icon}
                  {item.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuGroup>
          </>
        )}
        {onSignOut && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={onSignOut}>
              <LogOutIcon />
              {labels.signOut}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
