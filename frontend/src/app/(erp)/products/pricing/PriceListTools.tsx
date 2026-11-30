'use client';

import { useState } from 'react';
import { Trash2, Wand2 } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';

/*
 * Acciones de una lista de precios: generar sus precios en lote (desde el precio base con un %
 * o desde el costo real de importación con un margen) y eliminarla si nunca se usó.
 */

const message = (e: unknown, f: string) => (e instanceof ApiError ? e.message : f);

export function PriceListTools({ listId, listName, onChanged, onDeleted }: { listId: string; listName: string; onChanged: () => void; onDeleted: () => void }) {
  const { toast, confirm } = useFeedback();
  const [open, setOpen] = useState(false);

  async function remove() {
    if (!(await confirm({ title: `Eliminar «${listName}»`, message: 'Solo se puede si nunca se usó en ventas ni está asignada a clientes. Si no, desactívala.', confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/product-hub/price-lists/${listId}`);
      toast('Lista eliminada.', 'success');
      onDeleted();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar la lista.'), 'error');
    }
  }

  return (
    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap', marginBottom: 'var(--space-3)' }}>
      <Button variant="secondary" size="sm" icon={<Wand2 size={14} />} onClick={() => setOpen(true)}>Generar precios</Button>
      <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => void remove()}>Eliminar lista</Button>
      {open && <GenerateDialog listId={listId} onClose={() => setOpen(false)} onDone={() => { setOpen(false); onChanged(); }} />}
    </div>
  );
}

function GenerateDialog({ listId, onClose, onDone }: { listId: string; onClose: () => void; onDone: () => void }) {
  const { toast } = useFeedback();
  const categories = useApiQuery<Array<{ id: string; name: string }>>('/api/product-catalog/categories');
  const [mode, setMode] = useState<'percent' | 'margin'>('percent');
  const [value, setValue] = useState('');
  const [category, setCategory] = useState('');
  const [saving, setSaving] = useState(false);
  const n = Number(value.replace(',', '.'));

  async function run() {
    setSaving(true);
    try {
      const result = await api.post<{ updated: number }>(`/api/product-hub/price-lists/${listId}/generate`, { mode, value: n, category_id: category || null });
      toast(`${result.updated} precios generados o actualizados en la lista.`, 'success');
      onDone();
    } catch (error) {
      toast(message(error, 'No se pudieron generar los precios.'), 'error');
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Generar precios de la lista"
      description="Crea o actualiza el precio (desde 1 unidad) de cada producto activo. Los precios por volumen que ya tengas se conservan."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button loading={saving} disabled={!value.trim() || !Number.isFinite(n)} onClick={() => void run()}>Generar</Button>
        </>
      }
    >
      <div style={{ display: 'grid', gap: 'var(--space-3)' }}>
        <Field label="Cómo">
          <Select value={mode} onChange={(e) => setMode(e.target.value as 'percent' | 'margin')}>
            <option value="percent">Precio base ± porcentaje (p. ej. mayorista −10 %)</option>
            <option value="margin">Costo real de importación + margen</option>
          </Select>
        </Field>
        <Field label={mode === 'percent' ? 'Porcentaje sobre el precio base' : 'Margen sobre el precio (%)'} hint={mode === 'percent' ? 'Negativo para descuento: −10 = 10 % menos.' : 'Precio = costo ÷ (1 − margen). Solo productos con costo.'}>
          <Input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} data-autofocus />
        </Field>
        <Field label="Solo una categoría (opcional)">
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">Todos los productos</option>
            {(categories.data ?? []).map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  );
}
