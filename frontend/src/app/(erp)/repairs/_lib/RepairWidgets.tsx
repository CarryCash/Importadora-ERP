'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import { fetchBlob } from './repairs';
import styles from './repairs.module.css';

/* Piezas reutilizables del servicio técnico: fotos guardadas, fotos por subir y firma en pantalla. */

/** Foto guardada en el sistema; se pide con la sesión y se amplía al hacer clic. */
export function SavedPhoto({ id, label }: { id: string; label: string }) {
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

/** Firma del cliente con el mouse, un lápiz o el dedo. Devuelve un PNG (data URL) o null si está vacía. */
export function SignaturePad({ onChange }: { onChange: (dataUrl: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drawing = useRef(false);
  const dirty = useRef(false);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    c.width = c.clientWidth * ratio;
    c.height = c.clientHeight * ratio;
    const ctx = c.getContext('2d')!;
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0F172A';
  }, []);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };
  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const ctx = e.currentTarget.getContext('2d')!;
    const { x, y } = point(e);
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    ctx.beginPath();
    ctx.moveTo(x, y);
  };
  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = e.currentTarget.getContext('2d')!;
    const { x, y } = point(e);
    ctx.lineTo(x, y);
    ctx.stroke();
    dirty.current = true;
  };
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    if (dirty.current && canvas.current) onChange(canvas.current.toDataURL('image/png'));
  };
  const clear = () => {
    const c = canvas.current;
    if (!c) return;
    c.getContext('2d')!.clearRect(0, 0, c.width, c.height);
    dirty.current = false;
    onChange(null);
  };

  return (
    <div className={styles.signature}>
      <canvas ref={canvas} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerLeave={up} aria-label="Espacio para la firma del cliente" />
      <div>
        <Button variant="ghost" size="sm" onClick={clear}>
          Borrar firma
        </Button>
      </div>
    </div>
  );
}
