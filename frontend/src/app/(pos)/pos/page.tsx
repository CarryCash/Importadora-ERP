import Link from 'next/link';
import { Store } from 'lucide-react';
import styles from '../pos.module.css';

/*
 * Marcador del POS hasta la Etapa 2 (sesiones de caja en backend + pantalla de
 * cobro). Mientras tanto, el cobro sigue funcionando en el carrito de Ventas.
 * El módulo está registrado como 'in_development' y no aparece en el menú.
 */
export default function PosPage() {
  return (
    <main className={styles.placeholder}>
      <section className={styles.card}>
        <Store size={40} aria-hidden="true" style={{ margin: '0 auto' }} />
        <h1 className={styles.title}>Punto de venta</h1>
        <p className={styles.text}>
          El nuevo POS de pantalla completa, con apertura y cierre de caja, está en desarrollo.
          Mientras tanto puedes cobrar desde el módulo de Ventas.
        </p>
        <div className={styles.actions}>
          <Link className={`${styles.link} ${styles.linkPrimary}`} href="/sales">
            Ir a Ventas
          </Link>
          <Link className={styles.link} href="/dashboard">
            Volver al back-office
          </Link>
        </div>
      </section>
    </main>
  );
}
