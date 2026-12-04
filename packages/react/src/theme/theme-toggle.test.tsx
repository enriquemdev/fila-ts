// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { ThemeProvider } from 'next-themes';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeToggle, type ThemeToggleProps } from '../index.ts';

function App(props: ThemeToggleProps) {
  return (
    <ThemeProvider attribute="class" defaultTheme="light">
      <ThemeToggle {...props} />
    </ThemeProvider>
  );
}

describe('ThemeToggle', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = '';
  });
  afterEach(() => vi.restoreAllMocks());

  it('hydrates without a mismatch when the stored theme differs from the server render', async () => {
    // The server cannot know the stored theme: it always renders the "light" state.
    const html = renderToString(<App />);
    expect(html).toContain('Switch to dark mode');

    localStorage.setItem('theme', 'dark');
    const container = document.createElement('div');
    container.innerHTML = html;
    document.body.append(container);
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const recoverable = vi.fn();

    await act(async () => {
      hydrateRoot(container, <App />, { onRecoverableError: recoverable });
    });

    expect(recoverable).not.toHaveBeenCalled();
    expect(errors).not.toHaveBeenCalled();
    // After hydration it shows the real (stored) theme.
    expect(screen.getByRole('button', { name: 'Switch to light mode' })).toBeTruthy();
    container.remove();
  });

  it('flips between light and dark', async () => {
    const user = userEvent.setup();
    render(<App />);
    await user.click(screen.getByRole('button', { name: 'Switch to dark mode' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Switch to light mode' }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('menu mode offers light, dark and system as radio items', async () => {
    const user = userEvent.setup({ pointerEventsCheck: 0 });
    render(<App mode="menu" labels={{ menu: 'Tema' }} />);
    await user.click(screen.getByRole('button', { name: 'Tema' }));
    const light = await screen.findByRole('menuitemradio', { name: 'Light' });
    expect(light.getAttribute('aria-checked')).toBe('true');
    await user.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('theme')).toBe('dark');
  });
});
