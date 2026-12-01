import { useRef, useState } from 'react';

/** Texto de búsqueda con espera: `value` es lo que se escribe, `query` lo que se busca (300 ms después). */
export function useDebounced(onChange?: () => void) {
  const [value, setValue] = useState('');
  const [query, setQuery] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const set = (next: string) => {
    setValue(next);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setQuery(next.trim());
      onChange?.();
    }, 300);
  };
  return { value, query, set };
}
