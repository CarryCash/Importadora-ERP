import { redirect } from 'next/navigation';

/** «Avanzado» se unió a la ficha del producto: los enlaces antiguos llevan a la ficha. */
export default async function AdvancedRedirect({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  redirect(`/products/${id}`);
}
