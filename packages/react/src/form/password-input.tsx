'use client';

/**
 * Masked input of a `password` field (WP2.9, docs/protocol.md §19.2): a show/hide toggle that is a
 * `type="button"` (never submits), announced with `aria-pressed`, and `autoComplete` for password
 * managers. The value is never prefilled by the form.
 */
import { EyeIcon, EyeOffIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useHydrated } from '../theme/use-hydrated.ts';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '../ui/input-group.tsx';

export interface PasswordInputProps {
  id: string;
  name: string;
  inputRef?: React.Ref<HTMLInputElement>;
  value: unknown;
  onChange: (value: string) => void;
  onBlur?: () => void;
  autoComplete: 'new-password' | 'current-password';
  revealable?: boolean;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  required?: boolean;
  describedBy?: string;
  /** Accessible name of the toggle (its pressed state says whether the text is shown). */
  revealLabel?: string;
}

export function PasswordInput({
  id,
  name,
  inputRef,
  value,
  onChange,
  onBlur,
  autoComplete,
  revealable = true,
  placeholder,
  disabled,
  invalid,
  required,
  describedBy,
  revealLabel = 'Show password',
}: PasswordInputProps) {
  const [shown, setShown] = useState(false);
  // No `name` in the server HTML: a native submit before hydration never carries the password
  // (review WP2.9 S1). `autoComplete` is what password managers read.
  const hydrated = useHydrated();
  const text = typeof value === 'string' ? value : '';
  // Masked again once the form clears it (after a save or a reset).
  useEffect(() => {
    if (text === '') setShown(false);
  }, [text]);

  return (
    <InputGroup>
      <InputGroupInput
        id={id}
        name={hydrated ? name : undefined}
        ref={inputRef}
        type={shown ? 'text' : 'password'}
        autoComplete={autoComplete}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        aria-describedby={describedBy}
        value={text}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      />
      {revealable && (
        <InputGroupAddon align="inline-end">
          <InputGroupButton
            type="button"
            size="icon-xs"
            aria-label={revealLabel}
            aria-pressed={shown}
            aria-controls={id}
            disabled={disabled}
            onClick={() => setShown((current) => !current)}
          >
            {shown ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
          </InputGroupButton>
        </InputGroupAddon>
      )}
    </InputGroup>
  );
}
