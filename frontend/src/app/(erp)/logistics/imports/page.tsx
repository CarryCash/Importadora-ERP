import { redirect } from 'next/navigation';

/** «Embarques y aduana» se unió a cada importación (pestaña Seguimiento, D40). */
export default function ImportsTrackingRedirect() {
  redirect('/imports');
}
