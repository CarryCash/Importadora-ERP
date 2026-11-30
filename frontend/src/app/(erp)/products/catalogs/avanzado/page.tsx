import { redirect } from 'next/navigation';

/** Atributos, modelos y familias están ahora en Categorías y marcas. */
export default function CatalogsAdvancedRedirect() {
  redirect('/products/catalogs');
}
