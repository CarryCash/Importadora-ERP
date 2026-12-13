import type { Metadata } from 'next';
import { Inter, Outfit } from 'next/font/google';
import ThemeProvider from '@/components/ThemeProvider';
import AuthProvider from '@/components/AuthProvider';
import { FeedbackProvider } from '@/components/ui';
import '@/app/globals.css';
import '@/styles/tokens.css';
import './pos-theme.css';
import styles from './pos.module.css';

/*
 * Caja (D84): aplicación de escritorio del punto de venta. Pantalla completa, sin menú del ERP.
 * Misma sesión de cajero, permisos y datos que antes; el login está dentro de la pantalla de caja.
 */
const inter = Inter({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-inter', display: 'swap' });
const outfit = Outfit({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-outfit', display: 'swap' });

export const metadata: Metadata = {
  title: 'Caja',
  description: 'Punto de venta',
};

export default function PosRootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es" className={`${inter.variable} ${outfit.variable}`} suppressHydrationWarning>
      <body suppressHydrationWarning>
        <AuthProvider>
          <ThemeProvider>
            <FeedbackProvider>
              <div className={`pos-shell ${styles.shell}`}>{children}</div>
            </FeedbackProvider>
          </ThemeProvider>
        </AuthProvider>
      </body>
    </html>
  );
}
