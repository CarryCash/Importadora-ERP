'use client';

import { FormEvent, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  ArrowLeft,
  Factory,
  FolderTree,
  Layers3,
  Package,
  Plus,
  Save,
  Tag,
  Upload,
  X,
} from 'lucide-react';
import Navbar from '../../../components/Navbar';
import { useAuth } from '../../../components/AuthProvider';

type CatalogType = 'categories' | 'brands' | 'manufacturers' | 'models' | 'families';
type CatalogItem = {
  id: string;
  name: string;
  parent_id?: string | null;
  manufacturer_id?: string | null;
  brand_id?: string | null;
  related_name?: string;
  description?: string;
  image_url?: string;
  logo_url?: string;
  origin_country?: string;
  country?: string;
  website?: string;
  attributes?: Record<string, unknown>;
  is_active: boolean;
  sort_order?: number;
};
type AttributeDefinition = {
  id: string;
  code: string;
  name: string;
  data_type: string;
  unit?: string | null;
  is_required: boolean;
  options: string[];
  is_active: boolean;
};
const sections: { id: CatalogType; label: string; icon: typeof Tag }[] = [
  { id: 'categories', label: 'Categorías', icon: FolderTree },
  { id: 'brands', label: 'Marcas', icon: Tag },
  { id: 'manufacturers', label: 'Fabricantes', icon: Factory },
  { id: 'models', label: 'Modelos', icon: Package },
  { id: 'families', label: 'Familias', icon: Layers3 },
];
const labels: Record<CatalogType, string> = {
  categories: 'Categoría',
  brands: 'Marca',
  manufacturers: 'Fabricante',
  models: 'Modelo',
  families: 'Familia',
};
const pluralLabels: Record<CatalogType, string> = {
  categories: 'Categorías',
  brands: 'Marcas',
  manufacturers: 'Fabricantes',
  models: 'Modelos',
  families: 'Familias',
};
const blank = (): Record<string, string> => ({
  name: '',
  parent_id: '',
  description: '',
  image_url: '',
  attributes: '{}',
  sort_order: '0',
  manufacturer_id: '',
  logo_url: '',
  origin_country: '',
  country: '',
  website: '',
  brand_id: '',
});

export default function ProductCatalogsPage() {
  const { token, user, isLoading } = useAuth();
  const router = useRouter();
  const [type, setType] = useState<CatalogType>('categories');
  const [items, setItems] = useState<CatalogItem[]>([]);
  const [all, setAll] = useState<Record<CatalogType, CatalogItem[]>>({
    categories: [],
    brands: [],
    manufacturers: [],
    models: [],
    families: [],
  });
  const [form, setForm] = useState<Record<string, string>>(blank());
  const [editing, setEditing] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [attributeCategory, setAttributeCategory] = useState<CatalogItem | null>(null);
  const [definitions, setDefinitions] = useState<AttributeDefinition[]>([]);
  const [attributeForm, setAttributeForm] = useState({
    name: '',
    code: '',
    data_type: 'text',
    unit: '',
    is_required: false,
    options: '',
  });
  const canWrite = user?.role === 'admin' || user?.permissions?.includes('products.write');
  useEffect(() => {
    if (!isLoading && !token) router.replace('/login');
  }, [isLoading, token, router]);
  const load = async () => {
    if (!token) return;
    try {
      const types = sections.map((s) => s.id);
      const results = await Promise.all(
        types.map(async (key) => {
          const response = await fetch(`/api/product-catalog/${key}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!response.ok) throw new Error('No se pudieron cargar los catálogos.');
          return [key, await response.json()] as const;
        }),
      );
      const next = Object.fromEntries(results) as Record<CatalogType, CatalogItem[]>;
      setAll(next);
      setItems(next[type] || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error al cargar catálogos.');
    }
  };
  useEffect(() => {
    void load();
  }, [token]);
  useEffect(() => {
    setItems(all[type] || []);
  }, [type, all]);
  const parents = useMemo(
    () =>
      type === 'categories'
        ? all.categories.filter((x) => x.id !== editing)
        : type === 'families'
          ? all.families.filter((x) => x.id !== editing)
          : type === 'brands'
            ? all.manufacturers
            : type === 'models'
              ? all.brands
              : [],
    [type, all, editing],
  );
  const beginCreate = () => {
    setForm(blank());
    setEditing(null);
    setError('');
    setShowForm(true);
  };
  const beginEdit = (item: CatalogItem) => {
    setForm({
      ...blank(),
      ...Object.fromEntries(
        Object.entries(item).map(([k, v]) => [
          k,
          k === 'attributes' ? JSON.stringify(v || {}, null, 2) : String(v ?? ''),
        ]),
      ),
    });
    setEditing(item.id);
    setError('');
    setShowForm(true);
  };
  const upload = async (key: 'image_url' | 'logo_url', file?: File) => {
    if (!file) return;
    setUploading(true);
    setError('');
    try {
      const body = new FormData();
      body.append('file', file);
      const response = await fetch('/api/products/upload', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo subir la imagen.');
      setForm((current) => ({ ...current, [key]: data.url }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo subir.');
    } finally {
      setUploading(false);
    }
  };
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        description: form.description || null,
      };
      if (type === 'categories' || type === 'families') {
        payload.parent_id = form.parent_id || null;
        payload.sort_order = Number(form.sort_order || 0);
      }
      if (type === 'categories') {
        try {
          payload.attributes = JSON.parse(form.attributes || '{}');
        } catch {
          throw new Error('Los atributos deben tener formato JSON válido.');
        }
        payload.image_url = form.image_url || null;
      }
      if (type === 'brands') {
        payload.manufacturer_id = form.manufacturer_id || null;
        payload.logo_url = form.logo_url || null;
        payload.origin_country = form.origin_country || null;
        payload.website = form.website || null;
      }
      if (type === 'manufacturers') {
        payload.country = form.country || null;
        payload.website = form.website || null;
      }
      if (type === 'models') payload.brand_id = form.brand_id || null;
      const response = await fetch(
        editing ? `/api/product-catalog/${type}/${editing}` : `/api/product-catalog/${type}`,
        {
          method: editing ? 'PATCH' : 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar.');
      setShowForm(false);
      setNotice(`${labels[type]} guardada.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar.');
    } finally {
      setBusy(false);
    }
  };
  const toggle = async (item: CatalogItem) => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/product-catalog/${type}/${item.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ is_active: !item.is_active }),
      });
      if (!response.ok) throw new Error('No se pudo cambiar el estado.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo actualizar.');
    } finally {
      setBusy(false);
    }
  };
  const openAttributes = async (item: CatalogItem) => {
    setAttributeCategory(item);
    setError('');
    try {
      const response = await fetch(`/api/product-catalog/categories/${item.id}/attributes`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudieron cargar atributos.');
      setDefinitions(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron cargar atributos.');
    }
  };
  const saveAttribute = async (e: FormEvent) => {
    e.preventDefault();
    if (!attributeCategory) return;
    setBusy(true);
    setError('');
    try {
      const payload = {
        ...attributeForm,
        options: ['select', 'multiselect'].includes(attributeForm.data_type)
          ? attributeForm.options
              .split(',')
              .map((v) => v.trim())
              .filter(Boolean)
          : [],
        code:
          attributeForm.code ||
          attributeForm.name
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '_')
            .replace(/^_|_$/g, ''),
      };
      const response = await fetch(
        `/api/product-catalog/categories/${attributeCategory.id}/attributes`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar atributo.');
      setDefinitions((current) => [...current, data]);
      setAttributeForm({
        name: '',
        code: '',
        data_type: 'text',
        unit: '',
        is_required: false,
        options: '',
      });
      setNotice('Atributo creado.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'No se pudo guardar atributo.');
    } finally {
      setBusy(false);
    }
  };
  const toggleAttribute = async (definition: AttributeDefinition) => {
    if (!attributeCategory) return;
    setBusy(true);
    try {
      const response = await fetch(
        `/api/product-catalog/categories/${attributeCategory.id}/attributes/${definition.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ is_active: !definition.is_active }),
        },
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo actualizar.');
      setDefinitions((current) => current.map((item) => (item.id === data.id ? data : item)));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo actualizar.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="dashboard-layout">
      <Navbar />
      <main className="dashboard-content products-page product-catalog-admin">
        <header className="settings-page-heading">
          <div>
            <p className="eyebrow">CONFIGURACIÓN DEL CATÁLOGO</p>
            <h1>Categorías, marcas y familias</h1>
            <p>Administra las clasificaciones y referencias compartidas por los productos.</p>
          </div>
          <button className="settings-secondary-button" onClick={() => router.push('/products')}>
            <ArrowLeft size={15} />
            Volver a productos
          </button>
        </header>
        <nav className="product-admin-tabs">
          {sections.map((section) => {
            const Icon = section.icon;
            return (
              <button
                key={section.id}
                className={type === section.id ? 'active' : ''}
                onClick={() => {
                  setType(section.id);
                  setShowForm(false);
                  setNotice('');
                }}
              >
                <Icon size={16} />
                {section.label}
                <span>{all[section.id].length}</span>
              </button>
            );
          })}
        </nav>
        <section className="product-admin-panel">
          <header className="product-admin-heading">
            <div>
              <h2>{pluralLabels[type]}</h2>
              <p>
                {type === 'categories'
                  ? 'Organiza categorías y subcategorías, atributos y orden visual.'
                  : type === 'brands'
                    ? 'Mantén marcas, logotipos y sus fabricantes.'
                    : type === 'manufacturers'
                      ? 'Registra fabricantes y su información de origen.'
                      : type === 'models'
                        ? 'Relaciona modelos con las marcas correspondientes.'
                        : 'Agrupa productos en familias con jerarquía.'}
              </p>
            </div>
            {canWrite && (
              <button className="settings-primary-button" onClick={beginCreate}>
                <Plus size={16} />
                Nuevo {labels[type].toLowerCase()}
              </button>
            )}
          </header>
          {showForm && (
            <form className="product-admin-form" onSubmit={save}>
              <div className="settings-form-grid">
                <label className="settings-field">
                  <span>Nombre *</span>
                  <input
                    required
                    maxLength={160}
                    value={form.name}
                    onChange={(e) => setForm({ ...form, name: e.target.value })}
                  />
                </label>
                {(type === 'categories' || type === 'families') && (
                  <label className="settings-field">
                    <span>{type === 'categories' ? 'Categoría superior' : 'Familia superior'}</span>
                    <select
                      value={form.parent_id}
                      onChange={(e) => setForm({ ...form, parent_id: e.target.value })}
                    >
                      <option value="">Sin superior</option>
                      {parents.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {type === 'brands' && (
                  <>
                    <label className="settings-field">
                      <span>Fabricante</span>
                      <select
                        value={form.manufacturer_id}
                        onChange={(e) => setForm({ ...form, manufacturer_id: e.target.value })}
                      >
                        <option value="">Sin asignar</option>
                        {parents.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="settings-field">
                      <span>País de origen</span>
                      <input
                        value={form.origin_country}
                        onChange={(e) => setForm({ ...form, origin_country: e.target.value })}
                      />
                    </label>
                    <label className="settings-field">
                      <span>Sitio web</span>
                      <input
                        type="url"
                        value={form.website}
                        onChange={(e) => setForm({ ...form, website: e.target.value })}
                      />
                    </label>
                    <label className="settings-field">
                      <span>Logotipo</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => void upload('logo_url', e.target.files?.[0])}
                      />
                      {form.logo_url && (
                        <img
                          className="product-admin-preview"
                          src={form.logo_url}
                          alt="Vista previa del logotipo"
                        />
                      )}
                    </label>
                  </>
                )}
                {type === 'manufacturers' && (
                  <>
                    <label className="settings-field">
                      <span>País de origen</span>
                      <input
                        value={form.country}
                        onChange={(e) => setForm({ ...form, country: e.target.value })}
                      />
                    </label>
                    <label className="settings-field">
                      <span>Sitio web</span>
                      <input
                        type="url"
                        value={form.website}
                        onChange={(e) => setForm({ ...form, website: e.target.value })}
                      />
                    </label>
                  </>
                )}
                {type === 'models' && (
                  <label className="settings-field">
                    <span>Marca</span>
                    <select
                      value={form.brand_id}
                      onChange={(e) => setForm({ ...form, brand_id: e.target.value })}
                    >
                      <option value="">Sin asignar</option>
                      {parents.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {(type === 'categories' || type === 'families') && (
                  <label className="settings-field">
                    <span>Orden de visualización</span>
                    <input
                      type="number"
                      value={form.sort_order}
                      onChange={(e) => setForm({ ...form, sort_order: e.target.value })}
                    />
                  </label>
                )}
                {type === 'categories' && (
                  <>
                    <label className="settings-field">
                      <span>Imagen de categoría</span>
                      <input
                        type="file"
                        accept="image/*"
                        onChange={(e) => void upload('image_url', e.target.files?.[0])}
                      />
                      {form.image_url && (
                        <img
                          className="product-admin-preview"
                          src={form.image_url}
                          alt="Vista previa de categoría"
                        />
                      )}
                    </label>
                    <label className="settings-field">
                      <span>Atributos asociados (JSON)</span>
                      <textarea
                        rows={5}
                        value={form.attributes}
                        onChange={(e) => setForm({ ...form, attributes: e.target.value })}
                        placeholder={'{"color":"texto","talla":"lista"}'}
                      />
                    </label>
                  </>
                )}
                <label className="settings-field product-admin-description">
                  <span>Descripción</span>
                  <textarea
                    rows={3}
                    value={form.description}
                    onChange={(e) => setForm({ ...form, description: e.target.value })}
                  />
                </label>
              </div>
              {error && <p className="settings-message error">{error}</p>}
              <footer>
                <button
                  type="button"
                  className="settings-secondary-button"
                  onClick={() => setShowForm(false)}
                >
                  <X size={15} />
                  Cancelar
                </button>
                <button className="settings-primary-button" disabled={busy || uploading}>
                  <Save size={15} />
                  {busy
                    ? 'Guardando…'
                    : uploading
                      ? 'Subiendo…'
                      : editing
                        ? 'Guardar cambios'
                        : 'Crear'}
                </button>
              </footer>
            </form>
          )}
          {items.length ? (
            <div className="product-admin-list">
              {items.map((item) => (
                <article key={item.id}>
                  <div className="product-admin-avatar">
                    {item.image_url || item.logo_url ? (
                      <img src={item.image_url || item.logo_url} alt="" />
                    ) : (
                      <Package size={18} />
                    )}
                  </div>
                  <div className="product-admin-copy">
                    <strong>{item.name}</strong>
                    <small>
                      {item.related_name ? `${item.related_name} · ` : ''}
                      {item.description || 'Sin descripción'}
                      {item.country || item.origin_country
                        ? ` · ${item.country || item.origin_country}`
                        : ''}
                    </small>
                  </div>
                  <span className={`product-status ${item.is_active ? '' : 'inactive'}`}>
                    {item.is_active ? 'Activo' : 'Inactivo'}
                  </span>
                  {canWrite && (
                    <div className="product-row-actions">
                      {type === 'categories' && (
                        <button
                          onClick={() => void openAttributes(item)}
                          title="Configurar atributos"
                        >
                          Atributos
                        </button>
                      )}
                      <button onClick={() => beginEdit(item)} title="Editar">
                        Editar
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => void toggle(item)}
                        title={item.is_active ? 'Desactivar' : 'Activar'}
                      >
                        {item.is_active ? 'Desactivar' : 'Activar'}
                      </button>
                    </div>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <div className="products-empty">
              <Package size={30} />
              <strong>Sin registros de {labels[type].toLowerCase()}</strong>
              <span>Crea el primero para empezar a organizar el catálogo.</span>
            </div>
          )}
          {attributeCategory && type === 'categories' && (
            <section className="product-admin-attribute-panel">
              <header className="product-admin-heading">
                <div>
                  <h3>Atributos de {attributeCategory.name}</h3>
                  <p>
                    Los productos de subcategorías también reciben estos atributos, salvo que una
                    subcategoría defina el mismo código.
                  </p>
                </div>
                <button
                  className="settings-secondary-button"
                  onClick={() => setAttributeCategory(null)}
                >
                  Cerrar
                </button>
              </header>
              <form className="product-admin-form" onSubmit={saveAttribute}>
                <div className="settings-form-grid">
                  <label className="settings-field">
                    <span>Nombre *</span>
                    <input
                      required
                      value={attributeForm.name}
                      onChange={(e) => setAttributeForm({ ...attributeForm, name: e.target.value })}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Código (opcional)</span>
                    <input
                      value={attributeForm.code}
                      onChange={(e) => setAttributeForm({ ...attributeForm, code: e.target.value })}
                    />
                  </label>
                  <label className="settings-field">
                    <span>Tipo</span>
                    <select
                      value={attributeForm.data_type}
                      onChange={(e) =>
                        setAttributeForm({ ...attributeForm, data_type: e.target.value })
                      }
                    >
                      <option value="text">Texto</option>
                      <option value="number">Número entero</option>
                      <option value="decimal">Decimal</option>
                      <option value="boolean">Sí / No</option>
                      <option value="date">Fecha</option>
                      <option value="select">Selección</option>
                      <option value="multiselect">Selección múltiple</option>
                    </select>
                  </label>
                  <label className="settings-field">
                    <span>Unidad</span>
                    <input
                      value={attributeForm.unit}
                      onChange={(e) => setAttributeForm({ ...attributeForm, unit: e.target.value })}
                    />
                  </label>
                  {['select', 'multiselect'].includes(attributeForm.data_type) && (
                    <label className="settings-field">
                      <span>Opciones separadas por coma *</span>
                      <input
                        required
                        value={attributeForm.options}
                        onChange={(e) =>
                          setAttributeForm({ ...attributeForm, options: e.target.value })
                        }
                      />
                    </label>
                  )}
                  <label className="settings-field">
                    <span>
                      <input
                        type="checkbox"
                        checked={attributeForm.is_required}
                        onChange={(e) =>
                          setAttributeForm({ ...attributeForm, is_required: e.target.checked })
                        }
                      />{' '}
                      Obligatorio
                    </span>
                  </label>
                </div>
                <button className="settings-primary-button" disabled={busy}>
                  <Plus size={15} />
                  Agregar atributo
                </button>
              </form>
              {definitions.length ? (
                <div className="product-admin-list">
                  {definitions.map((definition) => (
                    <article key={definition.id}>
                      <div className="product-admin-copy">
                        <strong>
                          {definition.name}
                          {definition.is_required ? ' · obligatorio' : ''}
                        </strong>
                        <small>
                          {definition.code} · {definition.data_type}
                          {definition.unit ? ` · ${definition.unit}` : ''}
                          {definition.options?.length ? ` · ${definition.options.join(', ')}` : ''}
                        </small>
                      </div>
                      <span className={`product-status ${definition.is_active ? '' : 'inactive'}`}>
                        {definition.is_active ? 'Activo' : 'Inactivo'}
                      </span>
                      <button
                        className="settings-secondary-button"
                        disabled={busy}
                        onClick={() => void toggleAttribute(definition)}
                      >
                        {definition.is_active ? 'Desactivar' : 'Activar'}
                      </button>
                    </article>
                  ))}
                </div>
              ) : (
                <p>Aún no hay atributos configurados para esta categoría.</p>
              )}
            </section>
          )}
          {notice && <p className="settings-message success">{notice}</p>}
          {error && !showForm && <p className="settings-message error">{error}</p>}
        </section>
      </main>
    </div>
  );
}
