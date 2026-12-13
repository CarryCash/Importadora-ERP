'use client';

import type { ReactNode } from 'react';
import {
  ArrowDownUp,
  Calculator,
  Archive,
  ClipboardList,
  FileInput,
  FileText,
  HandCoins,
  History,
  Keyboard,
  MonitorSmartphone,
  RotateCcw,
  ShieldCheck,
  Vault,
  Wallet,
  Wrench,
} from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import styles from '../register.module.css';
import { DEFAULT_SHORTCUTS, keyLabel, type ShortcutMap } from '../shortcuts';

/*
 * Menú «Más» (nivel 3 del diseño, D57): todo lo que no se usa en cada venta, agrupado por tema.
 * «Cerrar caja» va aparte, al final, y pide confirmación antes del arqueo.
 */

export type MoreAction =
  | 'quote'
  | 'repairs'
  | 'advance'
  | 'warranty'
  | 'collect'
  | 'return'
  | 'movement'
  | 'count'
  | 'history'
  | 'report'
  | 'incident'
  | 'drawer'
  | 'close'
  | 'display'
  | 'help';

type Item = { action: MoreAction; label: string; icon: ReactNode; hint?: string };

export function MoreDialog({
  creditSales,
  repairs = false,
  drawer = false,
  onPick,
  onClose,
}: {
  creditSales: boolean;
  /** La función «Servicio técnico» está encendida (D89). */
  repairs?: boolean;
  /** La caja tiene cajón conectado al agente (D62). */
  drawer?: boolean;
  onPick: (action: MoreAction) => void;
  onClose: () => void;
}) {
  const groups: Array<{ title: string; items: Item[] }> = [
    {
      title: 'Ventas',
      items: [
        { action: 'quote', label: 'Cotizaciones', icon: <FileInput size={18} />, hint: 'Cobrar una cotización' },
        { action: 'advance', label: 'Anticipos', icon: <Wallet size={18} /> },
        { action: 'warranty', label: 'Garantías', icon: <ShieldCheck size={18} /> },
        ...(creditSales ? [{ action: 'collect' as const, label: 'Cobrar deuda', icon: <HandCoins size={18} /> }] : []),
      ],
    },
    {
      title: 'Posventa',
      items: [
        { action: 'return', label: 'Devoluciones', icon: <RotateCcw size={18} />, hint: 'F10' },
        ...(repairs ? [{ action: 'repairs' as const, label: 'Servicio técnico', icon: <Wrench size={18} />, hint: 'Recibir y entregar equipos' }] : []),
      ],
    },
    {
      title: 'Control de caja',
      items: [
        { action: 'movement', label: 'Movimientos', icon: <ArrowDownUp size={18} /> },
        { action: 'count', label: 'Arqueo', icon: <Calculator size={18} /> },
        { action: 'history', label: 'Ventas del turno', icon: <History size={18} /> },
        { action: 'report', label: 'Reporte X', icon: <FileText size={18} /> },
        { action: 'incident', label: 'Incidencias', icon: <ClipboardList size={18} /> },
        ...(drawer ? [{ action: 'drawer' as const, label: 'Abrir cajón', icon: <Archive size={18} />, hint: 'con motivo' }] : []),
      ],
    },
    {
      title: 'Equipo',
      items: [
        { action: 'display', label: 'Pantalla del cliente', icon: <MonitorSmartphone size={18} />, hint: 'segundo monitor' },
        { action: 'help', label: 'Ayuda y atajos', icon: <Keyboard size={18} />, hint: 'F1' },
      ],
    },
  ];

  return (
    <Dialog open size="wide" onClose={onClose} title="Más operaciones" description="Esc para volver a la venta." footer={<Button variant="ghost" onClick={onClose}>Volver a la venta</Button>}>
      <div className={styles.moreGroups}>
        {groups.map((group) => (
          <section key={group.title} className={styles.moreGroup} aria-label={group.title}>
            <h3 className={styles.moreTitle}>{group.title}</h3>
            <div className={styles.moreItems}>
              {group.items.map((item) => (
                <button key={item.action} type="button" className={styles.moreItem} onClick={() => onPick(item.action)}>
                  {item.icon}
                  <span>{item.label}</span>
                  {item.hint && <small>{item.hint}</small>}
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
      <div className={styles.moreDanger}>
        <span>
          <strong>Cerrar caja</strong>
          <small>Termina tu turno: cuentas el efectivo y se imprime la Z. No es lo mismo que «Salir».</small>
        </span>
        <Button variant="secondary" icon={<Vault size={16} />} onClick={() => onPick('close')}>
          Cerrar caja…
        </Button>
      </div>
    </Dialog>
  );
}

/** Ayuda de atajos (D79: con las teclas configuradas para esta caja). */
function shortcutHelp(keys: ShortcutMap): Array<[string, string]> {
  const k = (a: keyof ShortcutMap) => keyLabel(keys[a]);
  return [
    [k('help'), 'Esta ayuda'],
    [k('search'), 'Ir al buscador'],
    ['5*código · 2,5*código', 'Agregar varias unidades o una fracción (metros, kilos)'],
    ['↑ ↓', 'Elegir línea del carrito (o resultado de la búsqueda)'],
    ['+ −', 'Subir o bajar la cantidad de la línea elegida (buscador vacío)'],
    ['Supr', 'Quitar la línea elegida'],
    ['Doble clic · Enter', 'Cambiar la cantidad de la línea (Enter con el buscador vacío)'],
    [k('product'), 'Ficha del producto: stock, ubicaciones, otras sucursales'],
    [`${k('hold')} · ${k('held')}`, 'Dejar en espera · Retomar'],
    [k('customer'), 'Cliente'],
    [`${k('line_discount')} · ${k('general_discount')}`, 'Descuento de línea · Descuento general'],
    [k('charge'), 'Cobrar'],
    [k('return'), 'Devolución'],
    [k('more'), 'Más operaciones'],
    [`${k('advanced')} · ${k('duplicate')}`, 'Búsqueda avanzada · Duplicar línea'],
    ['Esc', 'Cerrar la ventana o limpiar la búsqueda'],
  ];
}

export function HelpDialog({ onClose, keys = DEFAULT_SHORTCUTS }: { onClose: () => void; keys?: ShortcutMap }) {
  return (
    <Dialog open onClose={onClose} title="Atajos de teclado" footer={<Button onClick={onClose}>Entendido</Button>}>
      <dl className={styles.helpList}>
        {shortcutHelp(keys).map(([combo, text]) => (
          <div key={text}>
            <dt>
              <kbd>{combo}</kbd>
            </dt>
            <dd>{text}</dd>
          </div>
        ))}
      </dl>
      <p className={styles.note}>El lector de códigos funciona como teclado: escanea con el cursor en el buscador.</p>
    </Dialog>
  );
}
