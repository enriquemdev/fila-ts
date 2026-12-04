// Shared test setup. A no-op in node tests; in DOM tests (`@vitest-environment jsdom`) it adds
// the browser APIs jsdom lacks and unmounts Testing Library trees after each test.
import { afterEach } from 'vitest';

if (typeof window !== 'undefined') {
  const { cleanup } = await import('@testing-library/react');
  afterEach(() => cleanup());

  // Base UI / the sidebar read these; jsdom does not implement them.
  if (!window.matchMedia) {
    window.matchMedia = (query: string): MediaQueryList => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }
  if (!('ResizeObserver' in window)) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  // axe probes canvas (icon ligatures); jsdom only logs "not implemented".
  HTMLCanvasElement.prototype.getContext = () => null;
  // Animations never run in jsdom: let Base UI unmount popups right away.
  if (!Element.prototype.getAnimations) Element.prototype.getAnimations = () => [];
}
