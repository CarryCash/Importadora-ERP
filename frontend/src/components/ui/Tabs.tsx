'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import styles from './Tabs.module.css';

export interface TabItem {
  id: string;
  label: ReactNode;
}

interface TabsProps {
  items: TabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Nombre del grupo para lectores de pantalla. */
  label: string;
  children: ReactNode;
}

/**
 * Pestañas según el patrón WAI-ARIA: solo la pestaña activa está en el orden
 * de tabulación y las flechas izquierda/derecha (más Inicio/Fin) cambian de
 * pestaña. El contenido activo se pasa como `children`.
 */
export function Tabs({ items, value, onChange, label, children }: TabsProps) {
  const baseId = useId();
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const listRef = useRef<HTMLDivElement>(null);
  // Sin barra de desplazamiento: si las pestañas no caben, aparecen flechas y un degradado en el borde.
  const [overflow, setOverflow] = useState({ left: false, right: false });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const update = () => {
      const left = list.scrollLeft > 2;
      const right = list.scrollLeft + list.clientWidth < list.scrollWidth - 2;
      setOverflow((c) => (c.left === left && c.right === right ? c : { left, right }));
    };
    // La rueda del ratón desplaza las pestañas en horizontal.
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
      event.preventDefault();
      list.scrollLeft += event.deltaY;
    };
    update();
    list.addEventListener('scroll', update, { passive: true });
    list.addEventListener('wheel', onWheel, { passive: false });
    const observer = new ResizeObserver(update);
    observer.observe(list);
    return () => {
      list.removeEventListener('scroll', update);
      list.removeEventListener('wheel', onWheel);
      observer.disconnect();
    };
  }, [items.length]);

  // La pestaña activa siempre queda a la vista.
  useEffect(() => {
    const index = items.findIndex((item) => item.id === value);
    refs.current[index]?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  }, [value, items]);

  const scrollBy = (direction: 1 | -1) => {
    const list = listRef.current;
    if (list) list.scrollBy({ left: direction * Math.max(160, list.clientWidth * 0.6), behavior: 'smooth' });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = items.length - 1;
    const next =
      event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    onChange(items[next].id);
    refs.current[next]?.focus();
  };

  return (
    <div>
      <div className={[styles.bar, overflow.left && styles.fadeLeft, overflow.right && styles.fadeRight].filter(Boolean).join(' ')}>
      {overflow.left && (
        <button type="button" className={`${styles.arrow} ${styles.arrowLeft}`} aria-label="Ver pestañas anteriores" tabIndex={-1} onClick={() => scrollBy(-1)}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
      )}
      <div role="tablist" aria-label={label} className={styles.list} ref={listRef}>
        {items.map((item, index) => {
          const selected = item.id === value;
          return (
            <button
              key={item.id}
              ref={(element) => {
                refs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`${baseId}-tab-${item.id}`}
              aria-selected={selected}
              aria-controls={`${baseId}-panel`}
              tabIndex={selected ? 0 : -1}
              className={styles.tab}
              onClick={() => onChange(item.id)}
              onKeyDown={(event) => onKeyDown(event, index)}
            >
              {item.label}
            </button>
          );
        })}
      </div>
      {overflow.right && (
        <button type="button" className={`${styles.arrow} ${styles.arrowRight}`} aria-label="Ver más pestañas" tabIndex={-1} onClick={() => scrollBy(1)}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      )}
      </div>
      <div role="tabpanel" id={`${baseId}-panel`} aria-labelledby={`${baseId}-tab-${value}`}>
        {children}
      </div>
    </div>
  );
}
