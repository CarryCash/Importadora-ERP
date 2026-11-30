import { redirect } from 'next/navigation';

/** El alta de productos se hace con «Nuevo producto» en la lista (el editor «Avanzado» se unió a la ficha). */
export default function NewProductRedirect() {
  redirect('/products');
}
