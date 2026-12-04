'use client';

import {
  Avatar,
  AvatarFallback,
  AvatarGroup,
  AvatarGroupCount,
  Badge,
  Button,
  ButtonGroup,
  Kbd,
  KbdGroup,
  Spinner,
  ThemeToggle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@fila-ts/react';
import { ChevronDownIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { Demo, Section } from './section';

const variants = ['default', 'secondary', 'outline', 'ghost', 'destructive', 'link'] as const;

export function ButtonsSection() {
  return (
    <Section
      id="buttons"
      title="Buttons & indicators"
      description="Button, button group, badge, kbd, spinner, avatar, tooltip and theme toggle."
    >
      <Demo label="Button variants">
        {variants.map((variant) => (
          <Button key={variant} variant={variant}>
            {variant}
          </Button>
        ))}
        <Button disabled>Disabled</Button>
      </Demo>
      <Demo label="Sizes & icons">
        <Button size="xs">Extra small</Button>
        <Button size="sm">Small</Button>
        <Button>
          <PlusIcon data-icon="inline-start" />
          New order
        </Button>
        <Button size="lg">Large</Button>
        <Button size="icon" aria-label="Delete" variant="destructive">
          <Trash2Icon />
        </Button>
        <Button disabled>
          <Spinner data-icon="inline-start" aria-hidden />
          Saving…
        </Button>
      </Demo>
      <Demo label="Button group">
        <ButtonGroup>
          <Button variant="outline">Edit</Button>
          <Button variant="outline">Duplicate</Button>
          <Button variant="outline" size="icon" aria-label="More actions">
            <ChevronDownIcon />
          </Button>
        </ButtonGroup>
      </Demo>
      <Demo label="Badges">
        <Badge>Paid</Badge>
        <Badge variant="secondary">Pending</Badge>
        <Badge variant="outline">Draft</Badge>
        <Badge variant="destructive">Cancelled</Badge>
      </Demo>
      <Demo label="Kbd, spinner, avatars, tooltip, theme">
        <KbdGroup>
          <Kbd>Ctrl</Kbd>
          <Kbd>K</Kbd>
        </KbdGroup>
        <Spinner />
        <AvatarGroup>
          <Avatar>
            <AvatarFallback>AL</AvatarFallback>
          </Avatar>
          <Avatar>
            <AvatarFallback>GH</AvatarFallback>
          </Avatar>
          <AvatarGroupCount>+3</AvatarGroupCount>
        </AvatarGroup>
        <Tooltip>
          <TooltipTrigger render={<Button variant="outline" />}>Hover me</TooltipTrigger>
          <TooltipContent>Tooltips use the popover tokens</TooltipContent>
        </Tooltip>
        <ThemeToggle mode="menu" />
      </Demo>
    </Section>
  );
}
