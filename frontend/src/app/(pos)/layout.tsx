import styles from './pos.module.css';
import './pos-theme.css';

/**
 * Shell del punto de venta (decisión D9).
 *
 * Pantalla completa, sin menú lateral ni barra del back-office: el cajero solo
 * ve lo que necesita para cobrar. Comparte con el back-office la sesión, los
 * permisos y los datos (mismo login, mismo SessionGuard del layout raíz).
 *
 * Como es otro grupo de rutas, Next genera su JavaScript por separado: el POS
 * no descarga el código del back-office y viceversa.
 */
export default function PosLayout({ children }: { children: React.ReactNode }) {
  return <div className={`pos-shell ${styles.shell}`}>{children}</div>;
}
