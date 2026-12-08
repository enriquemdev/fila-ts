import AxeBuilder from '@axe-core/playwright';
import { expect, type Page } from '@playwright/test';

/** What a touch-density page must satisfy (WP2.11), checked on what is on screen right now. */
export async function auditTouch(page: Page, where: string): Promise<void> {
  // 1. No page-level horizontal scroll (inner scroll containers, e.g. a wide table, are fine).
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({
    scrollWidth: document.scrollingElement?.scrollWidth ?? 0,
    innerWidth: window.innerWidth,
  }));
  expect(scrollWidth, `${where}: the page scrolls sideways`).toBeLessThanOrEqual(innerWidth);

  const { small, tinyText } = await page.evaluate(() => {
    const TARGETS = [
      'button',
      'a[href]',
      'input:not([type="hidden"])',
      'select',
      'textarea',
      '[role="button"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="menuitemcheckbox"]',
      '[role="menuitemradio"]',
      '[role="option"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="combobox"]',
    ].join(',');
    const TOGGLES = new Set(['checkbox', 'radio', 'switch']);
    const label = (el: Element) =>
      `${el.tagName.toLowerCase()}[${el.getAttribute('data-slot') ?? el.getAttribute('role') ?? ''}] "${(
        el.getAttribute('aria-label') ??
        el.textContent ??
        ''
      )
        .trim()
        .slice(0, 40)}"`;
    const small: string[] = [];
    const tinyText: string[] = [];
    const scopes = document.querySelectorAll('[data-fila-scope]');
    for (const scope of scopes) {
      for (const el of scope.querySelectorAll(TARGETS)) {
        // Skipped: not perceivable (aria-hidden native inputs of Base UI, content behind an open
        // modal, which Base UI marks inert/aria-hidden; screen-reader-only skip link).
        if (el.closest('[aria-hidden="true"], [inert], .sr-only')) continue;
        const style = getComputedStyle(el);
        if (style.visibility === 'hidden' || style.display === 'none') continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        let width = rect.width;
        let height = rect.height;
        // Small toggles: the 44×44 hit area is their ::after.
        if (TOGGLES.has(el.getAttribute('role') ?? '')) {
          const after = getComputedStyle(el, '::after');
          width = Math.max(width, Number.parseFloat(after.width) || 0);
          height = Math.max(height, Number.parseFloat(after.height) || 0);
        }
        if (width < 43.5 || height < 43.5) {
          small.push(`${label(el)} ${Math.round(width)}×${Math.round(height)}`);
        }
        if (
          el.matches(
            'input:not([type="checkbox"], [type="radio"], [type="file"]), textarea, select',
          ) &&
          Number.parseFloat(style.fontSize) < 16
        ) {
          tinyText.push(`${label(el)} ${style.fontSize}`);
        }
      }
    }
    return { small, tinyText };
  });
  expect(small, `${where}: interactive targets smaller than 44×44`).toEqual([]);
  expect(tinyText, `${where}: form controls under 16px (iOS zooms on focus)`).toEqual([]);

  // 3. axe: no serious or critical violation (WCAG 2.1 A/AA).
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const blocking = results.violations
    .filter((violation) => violation.impact === 'serious' || violation.impact === 'critical')
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes
          .slice(0, 3)
          .map((node) => node.target.join(' '))
          .join(' | ')}`,
    );
  expect(blocking, `${where}: axe`).toEqual([]);
}
