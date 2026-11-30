'use client';

import { useParams } from 'next/navigation';
import ProductEditor from '../../ProductEditor';

/** Editor completo (variantes, unidades, atributos, identificadores, logística…): pestaña Avanzado de la ficha. */
export default function ProductAdvancedEditorPage() {
  const params = useParams<{ id: string }>();
  return <ProductEditor productId={params.id} />;
}
