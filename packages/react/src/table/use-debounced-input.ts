'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export const DEFAULT_DEBOUNCE_MS = 300;

/**
 * A text input whose value reaches the table after a pause in typing. External changes (reset,
 * navigation) replace the draft, unless they only differ by surrounding spaces (the table trims
 * what it sends, so the draft keeps the space the user just typed).
 */
export function useDebouncedInput(
  value: string,
  onCommit: (value: string) => void,
  delay: number = DEFAULT_DEBOUNCE_MS,
) {
  const [draft, setDraft] = useState(value);
  const [previous, setPrevious] = useState(value);
  if (value !== previous) {
    setPrevious(value);
    if (draft.trim() !== value.trim()) setDraft(value);
  }

  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  });

  useEffect(() => {
    if (draft.trim() === value.trim()) return;
    const timer = setTimeout(() => commitRef.current(draft), delay);
    return () => clearTimeout(timer);
  }, [draft, value, delay]);

  /** Commits right away (Enter, clear button). */
  const flush = useCallback((next: string) => {
    setDraft(next);
    commitRef.current(next);
  }, []);

  return { draft, setDraft, flush };
}
