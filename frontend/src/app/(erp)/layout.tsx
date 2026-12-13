import SidebarNav from '@/components/SidebarNav';
import RetiredRouteGuard from '@/components/RetiredRouteGuard';
import WelcomeTour from '@/components/WelcomeTour';

/**
 * Shell del back-office (decisión D1).
 *
 * Todo lo que está en app/(erp)/ comparte este layout. Un layout de Next se
 * conserva al navegar entre sus páginas: el menú lateral y la barra superior
 * se montan UNA vez y mantienen su estado (submenús, menú contraído), en
 * lugar de destruirse y recrearse en cada pantalla como cuando cada página
 * incluía su propio <Navbar/>.
 *
 * Los paréntesis de "(erp)" no forman parte de la URL: /sales sigue siendo /sales.
 * La protección de sesión la aplica SessionGuard en el layout raíz.
 */
export default function ErpLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <SidebarNav />
      <RetiredRouteGuard>{children}</RetiredRouteGuard>
      <WelcomeTour />
    </>
  );
}
