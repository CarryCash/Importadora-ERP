import { useState } from 'react';

/**
 * Ejecuta `apply` cuando `value` cambia respecto del render anterior (no en el primero).
 * Es el patrón que recomienda React para ajustar estado cuando cambia una prop o la URL,
 * sin un efecto: lo usan las pantallas que el buscador abre con ?open=, ?tab=… (D66).
 */
export function useOnChange<T>(value: T, apply: (value: T) => void) {
  const [previous, setPrevious] = useState(value);
  if (!Object.is(previous, value)) {
    setPrevious(value);
    apply(value);
  }
}
