import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Button, buttonVariants } from '../index.ts';

describe('Button', () => {
  it('renders a <button> with the default (primary) variant', () => {
    const html = renderToStaticMarkup(<Button>Save</Button>);
    expect(html).toMatch(/^<button/);
    expect(html).toContain('data-slot="button"');
    expect(html).toContain('bg-fila-primary');
    expect(html).toContain('>Save</button>');
  });

  it('merges variants and custom classes', () => {
    const classes = buttonVariants({ variant: 'outline', size: 'sm', className: 'w-full' });
    expect(classes).toContain('border-fila-border');
    expect(classes).toContain('h-7');
    expect(classes).toContain('w-full');
    expect(classes).not.toContain('bg-fila-primary ');
  });
});
