'use client';

import { useEffect, useState } from 'react';
import { Camera } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { fetchBlob, type RepairPhoto } from './repairs';
import styles from './repairs.module.css';

/* Piezas reutilizables del servicio técnico: fotos guardadas (con su constancia) y fotos por subir. */

/** Foto guardada en el sistema; se pide con la sesión y se amplía al hacer clic. */
export function SavedPhoto({ id, label, photo }: { id: string; label: string; photo?: RepairPhoto }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let active = true;
    let created: string | null = null;
    fetchBlob(`/api/repairs/photos/${id}`)
      .then((blob) => {
        if (!active) return;
        created = URL.createObjectURL(blob);
        setUrl(created);
      })
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
      if (created) URL.revokeObjectURL(created);
    };
  }, [id]);

  return (
    <>
      <button type="button" className={styles.thumb} onClick={() => url && setOpen(true)} aria-label={`Ampliar ${label}`}>
        {url ? <img src={url} alt={label} /> : <span className={styles.muted}>{failed ? 'No disponible' : 'Cargando…'}</span>}
      </button>
      <Dialog open={open} onClose={() => setOpen(false)} title={label} size="wide">
        {url && <img className={styles.bigPhoto} src={url} alt={label} />}
        {photo && (
          <p className={styles.muted}>
            Subida el {new Date(photo.created_at).toLocaleString('es-EC')} por {photo.created_by_name ?? '—'} (hora del servidor).
            {photo.sha256 && <><br /><span className={styles.hash}>Huella SHA-256: {photo.sha256}</span></>}
          </p>
        )}
      </Dialog>
    </>
  );
}

export interface PendingPhoto {
  key: string;
  file: File;
  preview: string;
}

/** Fotos elegidas antes de guardar. En una PC con cámara, «Tomar foto» abre la cámara. */
export function PhotoPicker({ photos, onChange, max = 12 }: { photos: PendingPhoto[]; onChange: (next: PendingPhoto[]) => void; max?: number }) {
  const add = (files: FileList | null) => {
    if (!files) return;
    const next = [...photos];
    for (const file of Array.from(files)) {
      if (next.length >= max) break;
      if (!/^image\/(jpeg|png|webp|heic|heif)$/i.test(file.type) && !/\.(jpe?g|png|webp|heic)$/i.test(file.name)) continue;
      next.push({ key: `${file.name}-${file.size}-${Math.random()}`, file, preview: URL.createObjectURL(file) });
    }
    onChange(next);
  };
  const remove = (key: string) => {
    const p = photos.find((x) => x.key === key);
    if (p) URL.revokeObjectURL(p.preview);
    onChange(photos.filter((x) => x.key !== key));
  };
  return (
    <div className={styles.photos}>
      {photos.map((p) => (
        <div key={p.key} className={styles.thumb}>
          <img src={p.preview} alt="Foto por guardar" />
          <button type="button" className={styles.remove} onClick={() => remove(p.key)} aria-label="Quitar foto">
            ✕
          </button>
        </div>
      ))}
      {photos.length < max && (
        <label className={styles.addPhoto}>
          <Camera size={20} aria-hidden />
          Tomar o elegir fotos
          <input type="file" accept="image/*" capture="environment" multiple onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
        </label>
      )}
    </div>
  );
}
