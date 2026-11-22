import type { Metadata } from 'next';
import { Inter, Outfit } from 'next/font/google';
import ThemeProvider from '../components/ThemeProvider';
import AuthProvider from '../components/AuthProvider';
import SessionGuard from '../components/SessionGuard';
import { FeedbackProvider } from '../components/ui';
import './globals.css';
import '../styles/tokens.css';

// next/font descarga las fuentes en el build y las sirve desde el propio
// dominio: sin petición bloqueante a Google al cargar la página.
// Se exponen como variables CSS (--font-inter / --font-outfit) que usa globals.css.
const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  display: 'swap',
});

const outfit = Outfit({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-outfit',
  display: 'swap',
});

// Se ejecuta de forma síncrona antes del primer pintado: aplica el tema
// guardado para que un usuario con modo oscuro no vea antes el claro.
const themeScript = `(function(){try{var t=localStorage.getItem("theme");if(t==="dark"||t==="light")document.documentElement.setAttribute("data-theme",t)}catch(e){}})()`;

export const metadata: Metadata = {
  title: 'Importadora ERP - Admin',
  description: 'Sistema de Gestión Administrativa y de Importaciones',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning en <html>: el script de tema cambia data-theme
    // antes de hidratar, y esa diferencia con el HTML del servidor es intencional.
    <html lang="es" className={`${inter.variable} ${outfit.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body suppressHydrationWarning>
        <AuthProvider>
          <ThemeProvider>
            <FeedbackProvider>
              <SessionGuard>{children}</SessionGuard>
            </FeedbackProvider>
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
