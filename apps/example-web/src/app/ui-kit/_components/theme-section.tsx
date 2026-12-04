'use client';

import { Badge, Button, Checkbox, Input, Label, Switch } from '@fila-ts/react';
import { useEffect, useState } from 'react';
import { Demo, Section } from './section';

// Overrides written inline on <html>, like a host theme would set them in globals.css.
const primaries = [
  { label: 'Host default', value: undefined },
  { label: 'Blue', value: 'oklch(0.546 0.245 262.881)' },
  { label: 'Green', value: 'oklch(0.627 0.194 149.214)' },
  { label: 'Rose', value: 'oklch(0.586 0.253 17.585)' },
] as const;

const radii = [
  { label: '0', value: '0rem' },
  { label: 'Host default', value: undefined },
  { label: '1rem', value: '1rem' },
] as const;

function useRootVariable(name: string, value: string | undefined) {
  useEffect(() => {
    const root = document.documentElement;
    if (value === undefined) root.style.removeProperty(name);
    else root.style.setProperty(name, value);
    return () => {
      root.style.removeProperty(name);
    };
  }, [name, value]);
}

export function ThemeSection() {
  const [primary, setPrimary] = useState<string | undefined>(undefined);
  const [radius, setRadius] = useState<string | undefined>(undefined);
  useRootVariable('--primary', primary);
  useRootVariable('--radius', radius);

  return (
    <Section
      id="theme"
      title="Host theme tokens"
      description="The package defines no colors: changing --primary or --radius on the host restyles every component."
    >
      <Demo label="--primary">
        {primaries.map((option) => (
          <Button
            key={option.label}
            size="sm"
            variant={primary === option.value ? 'default' : 'outline'}
            aria-pressed={primary === option.value}
            onClick={() => setPrimary(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </Demo>
      <Demo label="--radius">
        {radii.map((option) => (
          <Button
            key={option.label}
            size="sm"
            variant={radius === option.value ? 'default' : 'outline'}
            aria-pressed={radius === option.value}
            onClick={() => setRadius(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </Demo>
      <Demo label="Preview">
        <Button data-testid="token-preview">Primary button</Button>
        <Badge>Badge</Badge>
        <Input aria-label="Preview input" placeholder="Input" className="w-48" />
        <div className="flex items-center gap-2">
          <Checkbox id="kit-theme-check" defaultChecked />
          <Label htmlFor="kit-theme-check">Checkbox</Label>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="kit-theme-switch" defaultChecked />
          <Label htmlFor="kit-theme-switch">Switch</Label>
        </div>
      </Demo>
    </Section>
  );
}
