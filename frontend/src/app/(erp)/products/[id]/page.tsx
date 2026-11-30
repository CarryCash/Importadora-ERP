'use client';

import { useParams } from 'next/navigation';
import { ProductSheet } from '../_lib/ProductSheet';

/** Ficha del producto conectada al ERP (stock, lotes, kardex, importaciones, ventas, precios y fotos). */
export default function ProductDetailPage() {
  const params = useParams<{ id: string }>();
  return <ProductSheet productId={params.id} />;
}
