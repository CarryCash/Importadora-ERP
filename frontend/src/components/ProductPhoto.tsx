'use client';

import { useEffect, useState } from 'react';
import { Package } from 'lucide-react';
import { getSessionToken } from '@/lib/api/session';

/*
 * Foto de producto guardada en la base de datos (GET /api/product-hub/photos/:id).
 * La API exige el token, así que la imagen se descarga como blob y se muestra con una URL local.
 * Las fotos ya cargadas se reutilizan (caché en memoria por id).
 */

const cache = new Map<string, Promise<string | null>>();

function load(photoId: string) {
  let pending = cache.get(photoId);
  if (!pending) {
    pending = fetch(`/api/product-hub/photos/${photoId}`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } })
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null))
      .catch(() => null);
    cache.set(photoId, pending);
  }
  return pending;
}

/** Olvida una foto (tras eliminarla o reemplazarla). */
export function forgetPhoto(photoId: string) {
  cache.delete(photoId);
}

export function ProductPhoto({ photoId, alt, size = 40, rounded = 8, className }: { photoId: string | null | undefined; alt: string; size?: number | string; rounded?: number; className?: string }) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    if (photoId) void load(photoId).then((url) => alive && setSrc(url));
    return () => {
      alive = false;
    };
  }, [photoId]);

  const box: React.CSSProperties = {
    width: size,
    height: size,
    flex: `0 0 ${typeof size === 'number' ? `${size}px` : size}`,
    borderRadius: rounded,
    objectFit: 'cover',
    background: 'var(--surface-sunken)',
    display: 'grid',
    placeItems: 'center',
    color: 'var(--text-muted)',
    overflow: 'hidden',
  };
  if (!photoId || !src) {
    return (
      <span className={className} style={box} aria-hidden={!photoId} role={photoId ? 'img' : undefined} aria-label={photoId ? alt : undefined}>
        <Package size={typeof size === 'number' ? Math.max(14, size * 0.4) : 24} />
      </span>
    );
  }
  // eslint-disable-next-line @next/next/no-img-element -- blob local de la BD: next/image no aplica
  return <img className={className} src={src} alt={alt} style={box} />;
}
