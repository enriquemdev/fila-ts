'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export const DEFAULT_DEBOUNCE_MS = 300;

export interface DebouncedInputOptions {
  delay?: number;
  /**
   * What the input commits for a draft (bounded length, trimmed…). A draft that normalizes to what
   * the table already holds is not committed, and an external change that normalizes to the draft
   * leaves it alone (the draft keeps the space the user just typed). Must be stable.
   */
  normalize?: (draft: string) => string;
  /** Changing it discards the draft and any pending commit (the table was reset). */
  resetToken?: number;
}

const identity = (value: string) => value;

/**
 * A text input whose value reaches the table after a pause in typing. External changes (reset,
 * navigation) replace the draft, unless they only differ by what `normalize` drops.
 */
export function useDebouncedInput(
  value: string,
  onCommit: (value: string) => void,
  { delay = DEFAULT_DEBOUNCE_MS, normalize = identity, resetToken = 0 }: DebouncedInputOptions = {},
) {
  const [draft, setDraft] = useState(value);
  const [previous, setPrevious] = useState(value);
  const [token, setToken] = useState(resetToken);
  if (resetToken !== token) {
    // A reset drops the draft even when the table's value did not change (typed, not yet
    // committed): its pending commit is cancelled by the effect below, the draft being replaced.
    setToken(resetToken);
    setPrevious(value);
    setDraft(value);
  } else if (value !== previous) {
    setPrevious(value);
    if (normalize(draft) !== normalize(value)) setDraft(value);
  }

  const commitRef = useRef(onCommit);
  useEffect(() => {
    commitRef.current = onCommit;
  });

  const commit = useCallback(
    (raw: string) => {
      const out = normalize(raw);
      commitRef.current(out);
      // The input shows what was committed when normalizing changed more than whitespace.
      if (out.trim() !== raw.trim()) setDraft(out);
    },
    [normalize],
  );

  useEffect(() => {
    if (normalize(draft) === normalize(value)) return;
    const timer = setTimeout(() => commit(draft), delay);
    return () => clearTimeout(timer);
  }, [draft, value, delay, normalize, commit]);

  /** Commits right away (Enter, clear button). */
  const flush = useCallback(
    (next: string) => {
      setDraft(next);
      commit(next);
    },
    [commit],
  );

  return { draft, setDraft, flush };
}
