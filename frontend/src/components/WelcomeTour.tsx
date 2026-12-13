'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, ArrowRight, ExternalLink } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { useAuth } from './AuthProvider';
import styles from './WelcomeTour.module.css';

/*
 * Recorrido inicial del ERP (D86). Se abre solo después de crear el primer administrador y se puede
 * volver a abrir desde el menú del usuario («Recorrido del sistema»). Explica qué hay que preparar y
 * en qué orden, con un botón para ir a cada pantalla. Recuerda el paso en el que quedó.
 */

export const TOUR_PENDING_KEY = 'erp_tour_pending';
export const OPEN_TOUR_EVENT = 'erp:open-tour';
const stepKey = (userId: string) => `erp_tour_step_${userId}`;

interface Step {
  title: string;
  body: React.ReactNode;
  href?: string;
  action?: string;
}

const STEPS: Step[] = [
  {
    title: 'Bienvenido al ERP',
    body: (
      <>
        <p>Este recorrido te muestra qué preparar antes de vender, en orden. Son unos minutos y puedes volver a abrirlo cuando quieras desde tu menú de usuario (arriba a la derecha) → <strong>Recorrido del sistema</strong>.</p>
        <ul>
          <li><strong>El ERP</strong> se usa en esta computadora (la de la oficina): productos, compras, inventario, reportes, contabilidad.</li>
          <li><strong>Las ventas</strong> se hacen en la aplicación <strong>Caja</strong>, instalada en cada computadora de caja.</li>
        </ul>
      </>
    ),
  },
  {
    title: 'Tipo de negocio',
    body: <p>Elige si eres importadora, distribuidora o un negocio pequeño (por ejemplo, una tienda de celulares). El ERP enciende solo las funciones que vas a usar y oculta el resto. Lo puedes cambiar después.</p>,
    href: '/setup',
    action: 'Elegir el tipo de negocio',
  },
  {
    title: 'Datos de la empresa',
    body: <p>Completa el RUC, la razón social, la dirección, las sucursales y las formas de pago que aceptas (efectivo, tarjeta, transferencia). Estos datos salen en los tickets y en las facturas.</p>,
    href: '/company',
    action: 'Abrir Empresa',
  },
  {
    title: 'Productos',
    body: (
      <>
        <p>Crea tus productos con su código, precio y tarifa de IVA. Puedes cargarlos uno por uno o desde una hoja de Excel.</p>
        <p>Si vendes equipos con número de serie (como el IMEI de un celular), actívalo en el producto: la caja lo pedirá en cada venta y quedará en la garantía.</p>
      </>
    ),
    href: '/products',
    action: 'Abrir Productos',
  },
  {
    title: 'Inventario inicial',
    body: <p>Registra cuántas unidades tienes hoy de cada producto (en una recepción o un ajuste de inventario). Sin existencias la caja no te deja vender lo que no hay.</p>,
    href: '/inventory',
    action: 'Abrir Inventario',
  },
  {
    title: 'Equipo y cajeros',
    body: <p>Crea un usuario para cada persona. A los cajeros dales el rol de caja: solo podrán entrar a la aplicación Caja, no al ERP. Nunca compartas tu usuario de administrador.</p>,
    href: '/users',
    action: 'Abrir Equipo',
  },
  {
    title: 'Cajas y la aplicación Caja',
    body: (
      <>
        <p>Crea una caja por cada computadora de venta y asígnale sus cajeros. Luego instala <strong>Caja-Setup.exe</strong> en esa computadora y escribe la dirección de esta PC cuando te la pida.</p>
        <p>El cajero abre el turno con el dinero inicial, vende, y al final cierra con el conteo (reporte Z).</p>
      </>
    ),
    href: '/cash-registers',
    action: 'Abrir Cajas y turnos',
  },
  {
    title: 'Copias en la nube',
    body: <p>Revisa que la copia diaria esté activa y que su carpeta se suba a OneDrive o Google Drive. Elige una hora cercana al cierre del local. Si la computadora se daña, con esa copia recuperas todo.</p>,
    href: '/settings?tab=backups',
    action: 'Abrir Copias y nube',
  },
  {
    title: 'Facturación electrónica (SRI)',
    body: (
      <>
        <p>Cuando tengas tu firma electrónica (.p12) del SRI, cárgala aquí y haz pruebas en el ambiente de pruebas antes de pasar a producción. Mientras tanto, la caja emite tickets internos.</p>
        <p>Listo: ya puedes empezar. Si algo no aparece en el menú, revisa el tipo de negocio y las funciones en Configuración.</p>
      </>
    ),
    href: '/sri',
    action: 'Abrir SRI',
  },
];

export function openWelcomeTour() {
  window.dispatchEvent(new Event(OPEN_TOUR_EVENT));
}

export default function WelcomeTour() {
  const { user } = useAuth();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const userId = user?.id ? String(user.id) : null;

  useEffect(() => {
    if (!userId) return;
    const show = () => {
      const saved = Number(localStorage.getItem(stepKey(userId)) || 0);
      setIndex(Number.isInteger(saved) && saved >= 0 && saved < STEPS.length ? saved : 0);
      setOpen(true);
    };
    let pending = false;
    try {
      pending = localStorage.getItem(TOUR_PENDING_KEY) === '1';
      if (pending) localStorage.removeItem(TOUR_PENDING_KEY);
    } catch {
      /* sin almacenamiento: no se abre solo */
    }
    // Primera entrada tras crear el administrador: se abre una sola vez.
    const timer = pending ? window.setTimeout(show, 300) : undefined;
    window.addEventListener(OPEN_TOUR_EVENT, show);
    return () => {
      if (timer) window.clearTimeout(timer);
      window.removeEventListener(OPEN_TOUR_EVENT, show);
    };
  }, [userId]);

  if (!open || !userId) return null;
  const step = STEPS[index];
  const last = index === STEPS.length - 1;
  const go = (next: number) => {
    setIndex(next);
    localStorage.setItem(stepKey(userId), String(next));
  };
  const visit = () => {
    if (!step.href) return;
    // Al volver a abrir el recorrido sigue en el paso siguiente.
    localStorage.setItem(stepKey(userId), String(Math.min(index + 1, STEPS.length - 1)));
    setOpen(false);
    router.push(step.href);
  };
  const finish = () => {
    localStorage.setItem(stepKey(userId), '0');
    setOpen(false);
  };

  return (
    <Dialog
      open
      size="wide"
      onClose={() => setOpen(false)}
      title={step.title}
      footer={
        <div className={styles.footer}>
          <Button variant="ghost" onClick={() => setOpen(false)}>Cerrar</Button>
          <div>
            {index > 0 && <Button variant="secondary" icon={<ArrowLeft size={16} />} onClick={() => go(index - 1)}>Anterior</Button>}
            {step.href && <Button variant="secondary" icon={<ExternalLink size={16} />} onClick={visit}>{step.action}</Button>}
            {last ? (
              <Button onClick={finish}>Terminar</Button>
            ) : (
              <Button icon={<ArrowRight size={16} />} onClick={() => go(index + 1)}>Siguiente</Button>
            )}
          </div>
        </div>
      }
    >
      <div className={styles.progress} aria-hidden="true">
        {STEPS.map((s, i) => (
          <span key={s.title} className={`${styles.dot} ${i <= index ? styles.dotDone : ''}`} />
        ))}
      </div>
      <p className={styles.step}>Paso {index + 1} de {STEPS.length}</p>
      <div className={styles.body}>{step.body}</div>
    </Dialog>
  );
}
