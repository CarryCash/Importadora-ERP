import { notFound } from 'next/navigation';
import Showcase from './Showcase';

// Catálogo interno de componentes: solo existe en desarrollo.
export default function DesignSystemPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return <Showcase />;
}
