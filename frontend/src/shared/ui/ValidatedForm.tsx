import { createContext, useCallback, useContext, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentPropsWithoutRef } from 'react';

const Valid = createContext(false);
export const RefreshValidity = createContext<(() => void) | null>(null);

export function ValidatedForm({ children, onSubmit, ...props }: ComponentPropsWithoutRef<'form'>) {
  const ref = useRef<HTMLFormElement>(null);
  const [valid, setValid] = useState(false);
  const refresh = useCallback(() => {
    // Reading validity avoids firing invalid events or moving focus while typing.
    if (ref.current)
      setValid(!ref.current.querySelector('input:invalid, select:invalid, textarea:invalid'));
  }, []);
  useLayoutEffect(refresh);

  return (
    <form
      {...props}
      ref={ref}
      onSubmit={(event) => {
        event.preventDefault();
        if (event.currentTarget.querySelector('button[type="submit"]:disabled')) return;
        onSubmit?.(event);
      }}
    >
      <RefreshValidity.Provider value={refresh}>
        <Valid.Provider value={valid}>{children}</Valid.Provider>
      </RefreshValidity.Provider>
    </form>
  );
}

export function useFormValid() {
  return useContext(Valid);
}

export function SubmitButton({ disabled, ...props }: ComponentPropsWithoutRef<'button'>) {
  const valid = useFormValid();
  return <button {...props} type="submit" disabled={disabled || !valid} />;
}
