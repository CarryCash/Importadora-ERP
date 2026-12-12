'use client';

import { useEffect, useRef, useState } from 'react';
import styles from '../register.module.css';

/*
 * Menú clásico del POS (D63): Archivo, Edición, Ver, Operaciones, Ayuda.
 * No agrega funciones: cada opción llama a una acción que ya existe (atajo, botón o menú «Más»).
 */

export type MenuItem = { label: string; hint?: string; onSelect: () => void; disabled?: boolean } | 'separator';
export type Menu = { label: string; items: MenuItem[] };

export function MenuBar({ menus }: { menus: Menu[] }) {
  const [open, setOpen] = useState<number | null>(null);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (open === null) return;
    const onDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <nav ref={ref} className={styles.menubar} aria-label="Menú">
      {menus.map((menu, index) => (
        <div key={menu.label} className={styles.menu}>
          <button
            type="button"
            className={[styles.menuButton, open === index && styles.menuButtonOpen].filter(Boolean).join(' ')}
            aria-haspopup="menu"
            aria-expanded={open === index}
            onClick={() => setOpen(open === index ? null : index)}
            onMouseEnter={() => open !== null && setOpen(index)}
          >
            {menu.label}
          </button>
          {open === index && (
            <ul className={styles.menuList} role="menu">
              {menu.items.map((item, i) =>
                item === 'separator' ? (
                  <li key={`sep-${i}`} className={styles.menuSeparator} role="separator" />
                ) : (
                  <li key={item.label} role="none">
                    <button
                      type="button"
                      role="menuitem"
                      className={styles.menuItem}
                      disabled={item.disabled}
                      onClick={() => {
                        setOpen(null);
                        item.onSelect();
                      }}
                    >
                      <span>{item.label}</span>
                      {item.hint && <kbd>{item.hint}</kbd>}
                    </button>
                  </li>
                ),
              )}
            </ul>
          )}
        </div>
      ))}
    </nav>
  );
}
