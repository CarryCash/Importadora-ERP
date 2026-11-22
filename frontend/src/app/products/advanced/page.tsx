'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Barcode,
  Download,
  Link2,
  Plus,
  Save,
  Tags,
  Trash2,
  WandSparkles,
} from 'lucide-react';
import Navbar from '../../../components/Navbar';
import { useAuth } from '../../../components/AuthProvider';

type Product = { id: string; name: string; sku?: string | null; product_type?: string };
type Relation = {
  id: string;
  related_product_id: string;
  related_name: string;
  related_sku?: string;
  relation_type: 'kit_component' | 'substitute' | 'related';
  quantity: string | number;
};
type TagItem = { name: string; color: string };
const templateHeaders = [
  'Nombre',
  'SKU',
  'Categoría',
  'Marca',
  'Código de barras',
  'Modelo',
  'Precio',
  'Costo',
  'IVA',
  'Tipo',
];
const quote = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;

export default function AdvancedProductsPage() {
  const { token, user, isLoading } = useAuth();
  const router = useRouter();
  const [products, setProducts] = useState<Product[]>([]);
  const [productId, setProductId] = useState('');
  const [relations, setRelations] = useState<Relation[]>([]);
  const [tags, setTags] = useState<TagItem[]>([]);
  const [tagText, setTagText] = useState('');
  const [internalCode, setInternalCode] = useState('');
  const [relationType, setRelationType] = useState<Relation['relation_type']>('kit_component');
  const [relatedId, setRelatedId] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const canWrite = user?.role === 'admin' || user?.permissions?.includes('products.write');
  const selected = products.find((p) => p.id === productId);
  const candidates = useMemo(
    () => products.filter((p) => p.id !== productId),
    [products, productId],
  );
  useEffect(() => {
    if (!isLoading && !token) router.replace('/login');
  }, [isLoading, token, router]);
  useEffect(() => {
    if (!token) return;
    void fetch('/api/products', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((rows: Product[]) => {
        setProducts(rows);
        if (rows.length) setProductId(rows[0].id);
      })
      .catch(() => setError('No se pudo cargar el catálogo.'));
  }, [token]);
  const loadProductData = async (id: string) => {
    if (!token || !id) return;
    try {
      const headers = { Authorization: `Bearer ${token}` };
      const [r, t, i] = await Promise.all([
        fetch(`/api/products/${id}/relations`, { headers }),
        fetch(`/api/products/${id}/tags`, { headers }),
        fetch(`/api/products/${id}/identifiers`, { headers }),
      ]);
      const [rd, td, ids] = await Promise.all([r.json(), t.json(), i.json()]);
      if (!r.ok || !t.ok || !i.ok)
        throw new Error(
          rd.message || td.message || ids.message || 'No se pudo cargar la configuración.',
        );
      setRelations(rd);
      setTags(td);
      setTagText(td.map((x: TagItem) => x.name).join(', '));
      setInternalCode(ids.find((x: any) => x.identifier_type === 'internal')?.value || '');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar.');
    }
  };
  useEffect(() => {
    void loadProductData(productId);
  }, [productId, token]);
  const addRelation = async () => {
    if (!productId || !relatedId) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/products/${productId}/relations`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          related_product_id: relatedId,
          relation_type: relationType,
          quantity: Number(quantity),
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || 'No se pudo guardar la relación.');
      await loadProductData(productId);
      setNotice('Relación guardada.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const removeRelation = async (id: string) => {
    setBusy(true);
    try {
      const r = await fetch(`/api/products/${productId}/relations/${id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || 'No se pudo quitar.');
      await loadProductData(productId);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo quitar.');
    } finally {
      setBusy(false);
    }
  };
  const saveTags = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/products/${productId}/tags`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          tags: tagText
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean),
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || 'No se pudieron guardar las etiquetas.');
      setTags(d);
      setTagText(d.map((x: TagItem) => x.name).join(', '));
      setNotice('Etiquetas guardadas.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron guardar etiquetas.');
    } finally {
      setBusy(false);
    }
  };
  const generateSku = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/products/${selected.id}/generate-sku`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || 'No se pudo generar el SKU.');
      setProducts((rows) => rows.map((p) => (p.id === selected.id ? { ...p, sku: d.sku } : p)));
      setNotice(`SKU generado: ${d.sku}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar SKU.');
    } finally {
      setBusy(false);
    }
  };
  const generateInternalCode = async () => {
    if (!selected) return;
    setBusy(true);
    setError('');
    try {
      const r = await fetch(`/api/products/${selected.id}/generate-internal-code`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.message || 'No se pudo generar el código.');
      setInternalCode(d.code);
      setNotice(`Código interno generado: ${d.code}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo generar el código.');
    } finally {
      setBusy(false);
    }
  };
  const downloadTemplate = (xlsx: boolean) => {
    if (xlsx) {
      import('xlsx').then((XLSX) => {
        const ws = XLSX.utils.aoa_to_sheet([
          templateHeaders,
          ['', '', '', '', '', '', '', '', '15', 'physical'],
        ]);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Productos');
        XLSX.writeFile(wb, 'plantilla_productos.xlsx');
      });
      return;
    }
    const blob = new Blob(
      [
        '\uFEFF' +
          [templateHeaders, ['', '', '', '', '', '', '', '', '15', 'physical']]
            .map((row) => row.map(quote).join(','))
            .join('\r\n'),
      ],
      { type: 'text/csv;charset=utf-8' },
    );
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'plantilla_productos.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  if (isLoading)
    return (
      <div className="dashboard-layout">
        <Navbar />
        <main className="dashboard-content">Cargando herramientas…</main>
      </div>
    );
  return (
    <div className="dashboard-layout">
      <Navbar />
      <main className="dashboard-content products-page">
        <header className="settings-page-heading">
          <div>
            <p className="eyebrow">CATÁLOGO COMERCIAL</p>
            <h1>Herramientas avanzadas</h1>
            <p>
              Kits y componentes, productos sustitutos o relacionados, etiquetas y códigos internos.
            </p>
          </div>
          <button className="settings-secondary-button" onClick={() => router.push('/products')}>
            <ArrowLeft size={15} />
            Volver al catálogo
          </button>
        </header>
        {error && <p className="settings-message error">{error}</p>}
        {notice && <p className="settings-message success">{notice}</p>}
        <section className="product-phase2-panel">
          <h2>Producto</h2>
          <div className="settings-form-grid">
            <label className="settings-field">
              <span>Seleccionar producto</span>
              <select value={productId} onChange={(e) => setProductId(e.target.value)}>
                <option value="">Seleccionar…</option>
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                    {p.sku ? ` · ${p.sku}` : ''}
                  </option>
                ))}
              </select>
            </label>
            <div className="settings-field">
              <span>SKU</span>
              <div className="product-sku-control">
                <input readOnly value={selected?.sku || 'Sin SKU'} />
                <button
                  type="button"
                  className="settings-secondary-button"
                  disabled={!canWrite || busy || Boolean(selected?.sku)}
                  onClick={() => void generateSku()}
                >
                  <WandSparkles size={15} />
                  Generar SKU
                </button>
              </div>
            </div>
          </div>
        </section>
        {selected && (
          <>
            <section className="product-phase2-panel">
              <h2>
                <Barcode size={18} /> Generación de códigos
              </h2>
              <div className="settings-form-grid">
                <div className="settings-field">
                  <span>SKU</span>
                  <div className="product-sku-control">
                    <input readOnly value={selected.sku || 'Sin SKU'} />
                    <button
                      type="button"
                      className="settings-secondary-button"
                      disabled={!canWrite || busy || Boolean(selected.sku)}
                      onClick={() => void generateSku()}
                    >
                      <WandSparkles size={15} />
                      Generar SKU
                    </button>
                  </div>
                </div>
                <div className="settings-field">
                  <span>Código interno</span>
                  <div className="product-sku-control">
                    <input readOnly value={internalCode || 'Sin código interno'} />
                    <button
                      type="button"
                      className="settings-secondary-button"
                      disabled={!canWrite || busy || Boolean(internalCode)}
                      onClick={() => void generateInternalCode()}
                    >
                      <WandSparkles size={15} />
                      Generar código
                    </button>
                  </div>
                  <small>Es una referencia interna única, no sustituye EAN/UPC registrados.</small>
                </div>
              </div>
            </section>
            <section className="product-phase2-panel">
              <h2>
                <Link2 size={18} /> Kits, sustitutos y relacionados
              </h2>
              <p>
                Los componentes guardan cantidad por unidad del kit. Estas relaciones no alteran
                stock; las existencias siguen siendo responsabilidad de Inventario.
              </p>
              <div className="settings-form-grid">
                <label className="settings-field">
                  <span>Tipo</span>
                  <select
                    value={relationType}
                    onChange={(e) => setRelationType(e.target.value as Relation['relation_type'])}
                  >
                    <option value="kit_component">Componente de kit</option>
                    <option value="substitute">Sustituto</option>
                    <option value="related">Relacionado</option>
                  </select>
                </label>
                <label className="settings-field">
                  <span>Producto asociado</span>
                  <select value={relatedId} onChange={(e) => setRelatedId(e.target.value)}>
                    <option value="">Seleccionar…</option>
                    {candidates.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                        {p.sku ? ` · ${p.sku}` : ''}
                      </option>
                    ))}
                  </select>
                </label>
                {relationType === 'kit_component' && (
                  <label className="settings-field">
                    <span>Cantidad por kit</span>
                    <input
                      type="number"
                      min="0.000001"
                      step="0.000001"
                      value={quantity}
                      onChange={(e) => setQuantity(e.target.value)}
                    />
                  </label>
                )}
                <div className="settings-field">
                  <span>&nbsp;</span>
                  <button
                    type="button"
                    className="settings-primary-button"
                    disabled={
                      !canWrite ||
                      busy ||
                      !relatedId ||
                      (relationType === 'kit_component' && selected.product_type !== 'combo')
                    }
                    onClick={() => void addRelation()}
                  >
                    <Plus size={15} />
                    Añadir relación
                  </button>
                  {relationType === 'kit_component' && selected.product_type !== 'combo' && (
                    <small>Este producto debe tener tipo Combo. Actualízalo en el editor.</small>
                  )}
                </div>
              </div>
              <div className="product-phase2-list">
                {relations.map((r) => (
                  <article key={r.id}>
                    <div>
                      <strong>
                        {r.relation_type === 'kit_component'
                          ? 'Componente'
                          : r.relation_type === 'substitute'
                            ? 'Sustituto'
                            : 'Relacionado'}{' '}
                        · {r.related_name}
                      </strong>
                      <small>
                        {r.related_sku || 'Sin SKU'}
                        {r.relation_type === 'kit_component' ? ` · ${r.quantity} por kit` : ''}
                      </small>
                    </div>
                    {canWrite && (
                      <button
                        className="settings-secondary-button"
                        disabled={busy}
                        onClick={() => void removeRelation(r.id)}
                      >
                        <Trash2 size={15} />
                        Quitar
                      </button>
                    )}
                  </article>
                ))}
                {!relations.length && (
                  <p className="settings-modal-note">Aún no hay relaciones para este producto.</p>
                )}
              </div>
            </section>
            <section className="product-phase2-panel">
              <h2>
                <Tags size={18} /> Etiquetas
              </h2>
              <p>Separa etiquetas con comas para filtrar y agrupar el catálogo.</p>
              <label className="settings-field">
                <span>Etiquetas del producto</span>
                <input
                  value={tagText}
                  onChange={(e) => setTagText(e.target.value)}
                  placeholder="temporada, promoción, frágil"
                />
                <small>{tags.length} etiquetas guardadas · máximo 30</small>
              </label>
              {canWrite && (
                <button
                  className="settings-primary-button"
                  disabled={busy}
                  onClick={() => void saveTags()}
                >
                  <Save size={15} />
                  Guardar etiquetas
                </button>
              )}
            </section>
          </>
        )}
        <section className="product-phase2-panel">
          <h2>
            <Barcode size={18} /> Plantillas de importación
          </h2>
          <p>
            Descarga una plantilla CSV o Excel con columnas compatibles con la importación del
            catálogo. Para cargarla usa el botón Importar del catálogo; los registros conservan las
            validaciones y permisos existentes.
          </p>
          <div className="product-heading-actions">
            <button className="settings-secondary-button" onClick={() => downloadTemplate(false)}>
              <Download size={15} />
              Plantilla CSV
            </button>
            <button className="settings-secondary-button" onClick={() => downloadTemplate(true)}>
              <Download size={15} />
              Plantilla Excel
            </button>
            <button className="settings-primary-button" onClick={() => router.push('/products')}>
              <Plus size={15} />
              Ir a importar
            </button>
          </div>
        </section>
      </main>
    </div>
  );
}
