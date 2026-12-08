/**
 * Where keyboard focus goes after an action (WP2.2 review M3). An action often removes its own
 * button (a row action that no longer applies, a record that left the list), and a busy button is
 * disabled while it runs; either way the browser drops focus to `<body>`. The host remembers the
 * trigger and its surroundings when the action is requested and, once it finished (or its dialog
 * closed), focuses the first of: the trigger, the first link (else focusable element) of its row,
 * of its table or region.
 */

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), ' +
  'textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export interface FocusReturn {
  readonly trigger: HTMLElement;
  readonly row: HTMLElement | null;
  readonly region: HTMLElement | null;
}

/** The focused element and its surroundings, when an action is requested. */
export function captureFocusReturn(): FocusReturn | null {
  if (typeof document === 'undefined') return null;
  const trigger = document.activeElement;
  if (!(trigger instanceof HTMLElement) || trigger === document.body) return null;
  return {
    trigger,
    row: trigger.closest<HTMLElement>('tr, [role="row"]'),
    region: trigger.closest<HTMLElement>('table, [role="grid"], [role="region"], main'),
  };
}

function isFocusable(element: HTMLElement): boolean {
  return element.isConnected && element.matches(FOCUSABLE);
}

/** The element focus should go to, or `null` when nothing around the trigger is left. */
export function focusReturnTarget(focus: FocusReturn | null): HTMLElement | null {
  if (!focus) return null;
  if (isFocusable(focus.trigger)) return focus.trigger;
  for (const container of [focus.row, focus.region]) {
    if (!container?.isConnected) continue;
    // The record's link first (a row's title), then anything focusable (a selection checkbox).
    const target =
      container.querySelector<HTMLElement>('a[href]') ??
      container.querySelector<HTMLElement>(FOCUSABLE);
    if (target) return target;
  }
  return null;
}

/** Focus was lost (on `<body>`, or on an element that left the document). */
function focusLost(): boolean {
  const active = document.activeElement;
  return active === null || active === document.body || !active.isConnected;
}

/**
 * After the action (and React's re-render): moves focus back when it was lost. Never steals focus
 * the user already moved elsewhere.
 */
export function restoreFocusSoon(focus: FocusReturn | null): void {
  if (!focus || typeof window === 'undefined') return;
  window.requestAnimationFrame(() => {
    if (!focusLost()) return;
    focusReturnTarget(focus)?.focus();
  });
}
