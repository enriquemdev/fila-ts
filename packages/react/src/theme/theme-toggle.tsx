'use client';

import { MonitorIcon, MoonIcon, SunIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { Button } from '../ui/button.tsx';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '../ui/dropdown-menu.tsx';
import { useHydrated } from './use-hydrated.ts';

export type ThemeMode = 'light' | 'dark' | 'system';

export interface ThemeToggleLabels {
  toLight: string;
  toDark: string;
  menu: string;
  light: string;
  dark: string;
  system: string;
}

export interface ThemeToggleProps {
  /**
   * `toggle` (default): one button that flips light ↔ dark.
   * `menu`: a dropdown with Light / Dark / System.
   */
  mode?: 'toggle' | 'menu';
  labels?: Partial<ThemeToggleLabels>;
  className?: string;
}

const defaultLabels: ThemeToggleLabels = {
  toLight: 'Switch to light mode',
  toDark: 'Switch to dark mode',
  menu: 'Change theme',
  light: 'Light',
  dark: 'Dark',
  system: 'System',
};

/**
 * Theme switch for next-themes (peer). The host mounts `<ThemeProvider attribute="class">`; this
 * component only consumes `useTheme()`. The stored theme is only known in the browser, so the
 * icon/label is rendered after hydration (`useHydrated`): no hydration mismatch.
 */
export function ThemeToggle({ mode = 'toggle', labels, className }: ThemeToggleProps) {
  const { theme, resolvedTheme, setTheme } = useTheme();
  const hydrated = useHydrated();
  const text = { ...defaultLabels, ...labels };
  const isDark = hydrated && resolvedTheme === 'dark';

  if (mode === 'menu') {
    const current = hydrated ? (theme ?? 'system') : undefined;
    const options: { value: ThemeMode; label: string; icon: React.ReactNode }[] = [
      { value: 'light', label: text.light, icon: <SunIcon /> },
      { value: 'dark', label: text.dark, icon: <MoonIcon /> },
      { value: 'system', label: text.system, icon: <MonitorIcon /> },
    ];
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={text.menu}
              title={text.menu}
              className={className}
            />
          }
        >
          {isDark ? <MoonIcon /> : <SunIcon />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuRadioGroup
            value={current}
            onValueChange={(value: ThemeMode) => setTheme(value)}
          >
            {options.map((option) => (
              <DropdownMenuRadioItem key={option.value} value={option.value}>
                {option.icon}
                {option.label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  const label = isDark ? text.toLight : text.toDark;
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label={label}
      title={label}
      className={className}
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
    >
      {isDark ? <SunIcon /> : <MoonIcon />}
    </Button>
  );
}
