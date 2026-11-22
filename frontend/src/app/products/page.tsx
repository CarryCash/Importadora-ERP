'use client';

import { ChangeEvent, FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Archive,
  Barcode,
  Boxes,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  Download,
  FileUp,
  Filter,
  Package,
  Plus,
  Search,
  Tag,
  X,
  Save,
} from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';

type Product = {
  id: string;
  name: string;
  commercial_name?: string;
  sku?: string;
  category?: string;
  category_name?: string;
  category_id?: string;
  brand?: string;
  brand_name?: string;
  model?: string;
  model_name?: string;
  barcode?: string;
  image_url?: string;
  price?: number;
  cost_price?: number;
  sale_price?: number;
  iva_rate?: number;
  product_type?: string;
  is_active?: boolean;
  archived_at?: string | null;
  created_at?: string;
  description?: string;
  sanitary_registration?: string;
  min_stock?: number;
  lead_time_days?: number;
};
type SortKey = 'name' | 'sku' | 'category' | 'brand' | 'sale_price' | 'created_at';
const emptyProduct = {
  name: '',
  sku: '',
  category: '',
  brand: '',
  price: '',
  cost_price: '',
  sale_price: '',
  product_type: 'physical',
  iva_rate: '15',
};
const productTabs = [
  {
    id: 'general',
    label: 'General',
    fields: [
      ['commercial_name', 'Nombre comercial'],
      ['short_description', 'Descripción corta'],
      ['long_description', 'Descripción larga'],
      ['subcategory', 'Subcategoría'],
      ['manufacturer', 'Fabricante'],
      ['model', 'Modelo'],
      ['reference', 'Referencia'],
      ['product_status', 'Estado del producto'],
    ],
  },
  {
    id: 'identification',
    label: 'Identificación',
    fields: [
      ['barcode', 'Código de barras principal'],
      ['alternate_barcodes', 'Códigos alternativos (uno por línea)'],
      ['ean8', 'EAN-8'],
      ['ean13', 'EAN-13'],
      ['upca', 'UPC-A'],
      ['gtin', 'GTIN'],
      ['internal_code', 'Código interno'],
      ['manufacturer_reference', 'Referencia del fabricante'],
      ['supplier_reference', 'Referencia del proveedor'],
      ['previous_code', 'Código anterior'],
    ],
  },
  {
    id: 'attributes',
    label: 'Atributos',
    fields: [
      ['custom_attributes', 'Atributos personalizados (clave: valor, uno por línea)'],
      ['category_attributes', 'Atributos específicos de la categoría'],
    ],
  },
  {
    id: 'variants',
    label: 'Variantes',
    fields: [
      ['variants', 'Variantes comerciales (SKU, código, imagen, peso y atributos)'],
      ['parent_sku', 'SKU del producto padre'],
    ],
  },
  {
    id: 'units',
    label: 'Unidades',
    fields: [
      ['base_unit', 'Unidad base'],
      ['purchase_unit', 'Unidad de compra'],
      ['sale_unit', 'Unidad de venta'],
      ['storage_unit', 'Unidad de almacenamiento'],
      ['unit_conversions', 'Conversiones (ej.: caja=12 unidades)'],
      ['units_per_box', 'Cantidad por caja'],
      ['units_per_package', 'Cantidad por paquete'],
      ['units_per_pallet', 'Cantidad por pallet'],
      ['commercial_unit', 'Unidad comercial'],
      ['decimal_precision', 'Precisión decimal'],
    ],
  },
  {
    id: 'logistics',
    label: 'Logística',
    fields: [
      ['net_weight', 'Peso neto'],
      ['gross_weight', 'Peso bruto'],
      ['length', 'Largo'],
      ['width', 'Ancho'],
      ['height', 'Alto'],
      ['volume', 'Volumen'],
      ['weight_unit', 'Unidad de peso'],
      ['dimension_unit', 'Unidad dimensional'],
      ['packaging_type', 'Tipo de embalaje'],
      ['stackable', 'Apilabilidad'],
      ['handling_requirements', 'Manipulación especial'],
      ['storage_conditions', 'Condiciones de almacenamiento'],
    ],
  },
  {
    id: 'media',
    label: 'Archivos',
    fields: [
      ['main_image_url', 'Fotografía principal (URL)'],
      ['gallery_urls', 'Galería (URL por línea)'],
      ['technical_sheets', 'Fichas técnicas (URL por línea)'],
      ['manuals', 'Manuales (URL por línea)'],
      ['certificates', 'Certificados (URL por línea)'],
      ['warranties', 'Garantías'],
      ['safety_sheets', 'Hojas de seguridad'],
      ['manufacturer_documents', 'Documentos del fabricante'],
    ],
  },
  {
    id: 'commercial',
    label: 'Comercial',
    fields: [
      ['retail_price', 'Precio minorista'],
      ['distributor_price', 'Precio distribuidor'],
      ['price_lists', 'Listas de precios'],
      ['allowed_discount', 'Descuento máximo (%)'],
      ['minimum_price', 'Precio mínimo autorizado'],
      ['target_margin', 'Margen objetivo (%)'],
      ['currency', 'Moneda'],
      ['price_valid_from', 'Vigencia desde'],
      ['price_valid_until', 'Vigencia hasta'],
    ],
  },
  {
    id: 'costs',
    label: 'Costos',
    fields: [
      ['reference_acquisition_cost', 'Costo de adquisición referencial'],
      ['last_purchase_cost', 'Último costo de compra'],
      ['average_cost', 'Costo promedio (consulta Inventario)'],
      ['landed_import_cost', 'Costo nacionalizado (consulta Importaciones)'],
      ['attributable_costs', 'Costos adicionales atribuibles'],
      ['cost_notes', 'Notas de costos'],
    ],
  },
  {
    id: 'import',
    label: 'Importación',
    fields: [
      ['origin_country', 'País de origen'],
      ['manufacturing_country', 'País de fabricación'],
      ['foreign_manufacturer', 'Fabricante extranjero'],
      ['tariff_heading', 'Partida arancelaria'],
      ['tariff_subheading', 'Subpartida'],
      ['customs_unit', 'Unidad comercial aduanera'],
      ['customs_weight', 'Peso documental'],
      ['import_restrictions', 'Restricciones'],
      ['required_permits', 'Permisos o certificados'],
      ['customs_notes', 'Observaciones aduaneras'],
    ],
  },
] as const;
const money = (value?: number) =>
  new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
const productTypeLabel = (value?: string) =>
  ({
    physical: 'Producto',
    product: 'Producto',
    service: 'Servicio',
    combo: 'Combo',
    bundle: 'Combo',
  })[value || ''] ||
  value ||
  'Producto';
const csvCell = (value: unknown) => `"${String(value ?? '').replaceAll('"', '""')}"`;
const toCsv = (products: Product[]) =>
  [
    [
      'Nombre',
      'SKU',
      'Categoría',
      'Marca',
      'Código de barras',
      'Modelo',
      'Precio',
      'Costo',
      'IVA',
      'Estado',
    ],
    ...products.map((p) => [
      p.name,
      p.sku,
      p.category,
      p.brand,
      p.barcode,
      p.model,
      p.sale_price ?? p.price,
      p.cost_price,
      p.iva_rate,
      p.is_active === false ? 'Inactivo' : 'Activo',
    ]),
  ]
    .map((row) => row.map(csvCell).join(','))
    .join('\r\n');

function parseCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && quoted && text[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) {
      row.push(cell.trim());
      cell = '';
    } else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = '';
    } else cell += char;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

export default function ProductsPage({ createMode = false }: { createMode?: boolean } = {}) {
  const { token, user, isLoading: authLoading } = useAuth();
  const router = useRouter();
  // Instante fijado al montar la página: Date.now() en el render daría un resultado distinto en cada render.
  const [now] = useState(() => Date.now());
  const [products, setProducts] = useState<Product[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(createMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState(emptyProduct);
  const [detailValues, setDetailValues] = useState<Record<string, string>>({});
  const [activeProductTab, setActiveProductTab] = useState('general');
  const [statusFilter, setStatusFilter] = useState('all');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({
    key: 'created_at',
    desc: true,
  });
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [view, setView] = useState<'table' | 'cards'>('table');
  const [stockByProduct, setStockByProduct] = useState<Record<string, number>>({});
  const [uploading, setUploading] = useState(false);
  const [columns, setColumns] = useState({
    sku: true,
    category: true,
    brand: true,
    type: true,
    price: true,
    status: true,
    stock: true,
  });
  const canWrite = user?.role === 'admin' || user?.permissions?.includes('products.write');
  const loadProducts = async () => {
    try {
      const response = await fetch('/api/products?include_archived=true', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('No se pudo cargar el catálogo.');
      const data = await response.json();
      setProducts(Array.isArray(data) ? data : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de conexión.');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (!authLoading && !token) router.replace('/login');
  }, [authLoading, token, router]);
  useEffect(() => {
    if (token) {
      setSearch(new URLSearchParams(window.location.search).get('search') || '');
      void loadProducts();
    }
  }, [token]);
  useEffect(() => {
    if (!token || (!user?.permissions?.includes('inventory.read') && user?.role !== 'admin'))
      return;
    let cancelled = false;
    fetch('/api/inventory/product-totals', { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => (r.ok ? r.json() : []))
      .then((rows: { product_id: string; total_stock: number }[]) => {
        if (!cancelled && Array.isArray(rows))
          setStockByProduct(
            Object.fromEntries(rows.map((row) => [row.product_id, Number(row.total_stock)])),
          );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [token, user]);

  const counts = useMemo(
    () => ({
      total: products.length,
      active: products.filter((p) => !p.archived_at && p.is_active !== false).length,
      inactive: products.filter((p) => !p.archived_at && p.is_active === false).length,
      archived: products.filter((p) => Boolean(p.archived_at)).length,
      noBarcode: products.filter((p) => !p.barcode).length,
      noCategory: products.filter((p) => !p.category_id && !p.category).length,
      incomplete: products.filter(
        (p) => !p.sku || (!p.category_id && !p.category) || (!p.brand_name && !p.brand),
      ).length,
      pending: products.filter((p) => !p.sku || (!p.category_id && !p.category)).length,
      recent: products.filter(
        (p) => p.created_at && now - new Date(p.created_at).getTime() <= 30 * 86400000,
      ).length,
    }),
    [products, now],
  );
  const categories = useMemo(() => {
    const values = new Map<string, string>();
    products.forEach((p) => {
      const label = p.category_name || p.category;
      if (label) values.set(p.category_id || label, label);
    });
    return [...values.entries()].sort((a, b) => a[1].localeCompare(b[1], 'es'));
  }, [products]);
  const visible = useMemo(() => {
    const term = search.trim().toLocaleLowerCase('es');
    return products
      .filter(
        (p) =>
          (!term ||
            `${p.name} ${p.commercial_name || ''} ${p.sku || ''} ${p.barcode || ''} ${p.brand_name || p.brand || ''} ${p.model || ''}`
              .toLocaleLowerCase('es')
              .includes(term)) &&
          (statusFilter === 'all' ||
            (statusFilter === 'active'
              ? !p.archived_at && p.is_active !== false
              : statusFilter === 'inactive'
                ? !p.archived_at && p.is_active === false
                : statusFilter === 'archived'
                  ? Boolean(p.archived_at)
                  : statusFilter === 'no-barcode'
                    ? !p.barcode
                    : statusFilter === 'incomplete'
                      ? !p.sku || (!p.category_id && !p.category) || (!p.brand_name && !p.brand)
                      : true)) &&
          (categoryFilter === 'all' ||
            (categoryFilter === '__none__'
              ? !p.category_id && !p.category
              : p.category_id === categoryFilter || p.category === categoryFilter)),
      )
      .sort((a, b) => {
        const av = (a as any)[sort.key] ?? '';
        const bv = (b as any)[sort.key] ?? '';
        const cmp =
          typeof av === 'number' && typeof bv === 'number'
            ? av - bv
            : String(av).localeCompare(String(bv), 'es', { numeric: true });
        return sort.desc ? -cmp : cmp;
      });
  }, [products, search, statusFilter, categoryFilter, sort]);
  const toggleSort = (key: SortKey) =>
    setSort((current) => ({ key, desc: current.key === key ? !current.desc : false }));
  const createProduct = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError('');
    if (!form.name.trim() || !form.sale_price) {
      setActiveProductTab('general');
      setError('Completa el nombre y el precio de venta en la pestaña General.');
      return;
    }
    setSaving(true);
    try {
      const details = { ...detailValues, created_on: new Date().toISOString() };
      const response = await fetch('/api/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ...form,
          name: form.name.trim(),
          description: detailValues.short_description || detailValues.long_description || '',
          price: Number(form.sale_price || form.price || 0),
          cost_price: Number(form.cost_price || 0),
          sale_price: Number(form.sale_price || form.price || 0),
          wholesale_price: Number(detailValues.distributor_price || 0),
          iva_rate: Number(form.iva_rate),
          image_url: detailValues.main_image_url || null,
          barcode: detailValues.barcode || '',
          details,
          min_stock: 0,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo crear el producto.');
      setShowForm(false);
      setForm(emptyProduct);
      setDetailValues({});
      setActiveProductTab('general');
      router.push('/products');
      await loadProducts();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Error de conexión.');
    } finally {
      setSaving(false);
    }
  };
  const uploadProductFiles = async (key: string, event: ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files || [])];
    if (!files.length) return;
    setUploading(true);
    setError('');
    try {
      const urls: string[] = [];
      for (const file of files) {
        const body = new FormData();
        body.append('file', file);
        const response = await fetch('/api/products/upload', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body,
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.message || `No se pudo subir ${file.name}.`);
        urls.push(result.url);
      }
      setDetailValues((current) => ({
        ...current,
        [key]:
          key === 'main_image_url' ? urls[0] : [current[key], ...urls].filter(Boolean).join('\n'),
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudieron subir los archivos.');
    } finally {
      setUploading(false);
      event.target.value = '';
    }
  };
  const exportRows = (rows: Product[]) => [
    [
      'Nombre',
      'SKU',
      'Categoría',
      'Marca',
      'Código de barras',
      'Modelo',
      'Precio',
      'Costo',
      'IVA',
      'Estado',
    ],
    ...rows.map((p) => [
      p.commercial_name || p.name,
      p.sku,
      p.category_name || p.category,
      p.brand_name || p.brand,
      p.barcode,
      p.model_name || p.model,
      p.sale_price ?? p.price,
      p.cost_price,
      p.iva_rate,
      p.archived_at ? 'Archivado' : p.is_active === false ? 'Inactivo' : 'Activo',
    ]),
  ];
  // xlsx (~140 KB gzip) se descarga solo cuando el usuario exporta a Excel, no al abrir la página.
  const download = async (kind: 'csv' | 'xlsx') => {
    const rows = exportRows(visible);
    if (kind === 'xlsx') {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.aoa_to_sheet(rows);
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, sheet, 'Productos');
      XLSX.writeFile(book, 'productos.xlsx');
      return;
    }
    const blob = new Blob([`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'productos.csv';
    link.click();
    URL.revokeObjectURL(url);
  };
  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      let rows: unknown[][];
      if (/\.xlsx?$/i.test(file.name)) {
        const XLSX = await import('xlsx');
        const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array' });
        rows = XLSX.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], {
          header: 1,
          raw: false,
        }) as unknown[][];
      } else rows = parseCsv(await file.text());
      const headers = (rows.shift() || []).map((h) =>
        String(h)
          .normalize('NFD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase()
          .trim(),
      );
      const index = (...names: string[]) => headers.findIndex((h) => names.includes(h));
      const nameCol = index('nombre', 'name');
      if (nameCol < 0) throw new Error('El archivo debe incluir una columna Nombre.');
      const batch = rows
        .map((raw) => raw.map((value) => String(value ?? '')))
        .filter((row) => row[nameCol]?.trim())
        .map((row) => {
          const price = Number(row[index('precio', 'precio de venta', 'sale_price', 'price')] || 0);
          return {
            name: row[nameCol].trim(),
            sku: row[index('sku')] || '',
            category: row[index('categoria', 'category')] || '',
            brand: row[index('marca', 'brand')] || '',
            barcode: row[index('codigo de barras', 'barcode')] || '',
            sale_price: price,
            price,
            cost_price: Number(row[index('costo', 'cost_price')] || 0),
            iva_rate: Number(row[index('iva', 'iva_rate')] || 15),
            product_type: row[index('tipo', 'product_type')] || 'physical',
            min_stock: 0,
          };
        });
      if (!batch.length) throw new Error('El archivo no contiene filas con nombre de producto.');
      const response = await fetch('/api/products/bulk-import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rows: batch }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.message || 'No se pudo importar el archivo.');
      await loadProducts();
      setNotice(
        `${result.created} producto(s) importado(s); ${result.failed} fila(s) con errores.`,
      );
      if (result.errors?.length)
        setError(
          result.errors
            .slice(0, 20)
            .map((item: any) => `Fila ${item.row} (${item.name || 'sin nombre'}): ${item.message}`)
            .join('\n') +
            (result.errors.length > 20 ? `\nY ${result.errors.length - 20} errores más.` : ''),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo importar el archivo.');
    } finally {
      setBusy(false);
      event.target.value = '';
    }
  };
  const duplicate = async (product: Product) => {
    const { id, created_at, is_active, barcode, model, archived_at, ...copy } = product;
    const skuBase = String(copy.sku || copy.name || 'PROD').slice(0, 42);
    const response = await fetch('/api/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        ...copy,
        sku: `${skuBase}-C-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
        name: `${copy.name} (copia)`,
        price: copy.sale_price ?? copy.price ?? 0,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'No se pudo duplicar.');
  };
  const runBulk = async (action: 'deactivate' | 'duplicate' | 'archive') => {
    const reason =
      action === 'archive'
        ? window.prompt('Motivo para archivar los productos seleccionados:')
        : null;
    if (action === 'archive' && !reason?.trim()) return;
    setBusy(true);
    setError('');
    try {
      const targets = products.filter((p) => selected.includes(p.id));
      for (const product of targets) {
        if (action === 'duplicate') await duplicate(product);
        else if (action === 'archive') {
          const response = await fetch(`/api/products/${product.id}/archive`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ reason }),
          });
          const data = await response.json();
          if (!response.ok)
            throw new Error(`${product.name}: ${data.message || 'no se pudo archivar.'}`);
        } else {
          const response = await fetch(`/api/products/${product.id}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify({ is_active: false }),
          });
          if (!response.ok) throw new Error(`No se pudo desactivar ${product.name}.`);
        }
      }
      setSelected([]);
      await loadProducts();
      setNotice(
        action === 'duplicate'
          ? `${targets.length} producto${targets.length === 1 ? '' : 's'} duplicado${targets.length === 1 ? '' : 's'}.`
          : `${targets.length} producto${targets.length === 1 ? '' : 's'} ${action === 'archive' ? 'archivado' : 'desactivado'}${targets.length === 1 ? '' : 's'}.`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo completar la acción.');
    } finally {
      setBusy(false);
    }
  };
  const setMetric = (filter: string) => {
    setCategoryFilter('all');
    setStatusFilter(
      ['active', 'inactive', 'incomplete', 'no-barcode', 'archived'].includes(filter)
        ? filter
        : 'all',
    );
    if (filter === 'missing-category') setCategoryFilter('__none__');
  };
  return (
    <div className="dashboard-layout">
      <Navbar />
      <main
        className={`dashboard-content products-page products-catalog-page ${showForm ? 'products-create-mode' : ''}`}
      >
        <header className="settings-page-heading">
          <div>
            <p className="eyebrow">CATÁLOGO COMERCIAL</p>
            <h1>Productos</h1>
            <p>Consulta, completa y administra todos los productos de tu catálogo.</p>
          </div>
          {canWrite && (
            <div className="product-heading-actions">
              <button
                className="settings-secondary-button"
                onClick={() => router.push('/products/catalogs')}
              >
                Categorías y marcas
              </button>
              <button
                className="settings-secondary-button"
                onClick={() => router.push('/products/pricing')}
              >
                Listas de precios
              </button>
              <button
                className="settings-secondary-button"
                onClick={() => router.push('/products/advanced')}
              >
                Herramientas avanzadas
              </button>
              <label className="settings-secondary-button product-import-button">
                <FileUp size={16} />
                Importar
                <input
                  ref={fileRef}
                  type="file"
                  accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={importCsv}
                  hidden
                />
              </label>
              <button
                className="settings-primary-button"
                onClick={() => {
                  setError('');
                  setDetailValues({});
                  setForm(emptyProduct);
                  router.push('/products/new');
                }}
              >
                <Plus size={17} />
                Nuevo producto
              </button>
            </div>
          )}
        </header>
        <section className="product-metrics" aria-label="Indicadores del catálogo">
          {[
            [Boxes, 'Total de productos', counts.total, 'all'],
            [Check, 'Activos', counts.active, 'active'],
            [Archive, 'Inactivos', counts.inactive, 'inactive'],
            [CircleAlert, 'Pendientes de completar', counts.pending, 'incomplete'],
            [Barcode, 'Sin código de barras', counts.noBarcode, 'no-barcode'],
            [Tag, 'Sin categoría', counts.noCategory, 'missing-category'],
            [CircleAlert, 'Información incompleta', counts.incomplete, 'incomplete'],
            [Package, 'Creados en 30 días', counts.recent, 'all'],
            [Archive, 'Archivados', counts.archived, 'archived'],
          ].map(([Icon, label, value, filter]: any) => (
            <button
              type="button"
              key={label}
              className="product-metric"
              onClick={() => setMetric(filter)}
            >
              <span className="product-metric-icon">
                <Icon size={16} />
              </span>
              <span>{label}</span>
              <strong>{value}</strong>
            </button>
          ))}
        </section>
        <section className="product-catalog-card">
          <div className="product-catalog-toolbar">
            <div>
              <strong>{visible.length}</strong>
              <span> de {products.length} productos</span>
            </div>
            <label className="product-search">
              <Search size={17} />
              <input
                aria-label="Buscar productos"
                placeholder="Buscar nombre, SKU, código de barras, marca o modelo…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <button aria-label="Limpiar búsqueda" onClick={() => setSearch('')}>
                  <X size={15} />
                </button>
              )}
            </label>
          </div>
          <div className="product-filter-row">
            <label>
              <Filter size={15} />
              <span>Estado / calidad</span>
              <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="all">Todos</option>
                <option value="active">Activos</option>
                <option value="inactive">Inactivos</option>
                <option value="archived">Archivados</option>
                <option value="incomplete">Información incompleta</option>
                <option value="no-barcode">Sin código de barras</option>
              </select>
            </label>
            <label>
              <Tag size={15} />
              <span>Categoría</span>
              <select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="all">Todas</option>
                <option value="__none__">Sin categoría</option>
                {categories.map(([id, label]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <div className="product-view-switch" aria-label="Forma de visualización">
              <button className={view === 'cards' ? 'active' : ''} onClick={() => setView('cards')}>
                Tarjetas
              </button>
              <button className={view === 'table' ? 'active' : ''} onClick={() => setView('table')}>
                Tabla
              </button>
            </div>
            <div className="product-export-actions">
              {view === 'table' && (
                <details className="product-columns">
                  <summary>Columnas</summary>
                  <div>
                    {Object.entries(columns).map(([key, enabled]) => (
                      <label key={key}>
                        <input
                          type="checkbox"
                          checked={enabled}
                          onChange={(e) => setColumns({ ...columns, [key]: e.target.checked })}
                        />
                        {
                          (
                            {
                              sku: 'SKU',
                              category: 'Categoría',
                              brand: 'Marca',
                              type: 'Tipo',
                              price: 'Precio',
                              status: 'Estado',
                              stock: 'Stock',
                            } as Record<string, string>
                          )[key]
                        }
                      </label>
                    ))}
                  </div>
                </details>
              )}
              <button className="settings-secondary-button" onClick={() => void download('csv')}>
                <Download size={15} />
                CSV
              </button>
              <button className="settings-secondary-button" onClick={() => void download('xlsx')}>
                <Download size={15} />
                Excel
              </button>
            </div>
          </div>
          {canWrite && selected.length > 0 && (
            <div className="product-bulk-bar">
              <strong>{selected.length} seleccionados</strong>
              <button
                className="settings-secondary-button"
                disabled={busy}
                onClick={() => void runBulk('duplicate')}
              >
                <Copy size={15} />
                Duplicar
              </button>
              <button
                className="settings-secondary-button"
                disabled={busy}
                onClick={() => void runBulk('deactivate')}
              >
                <Archive size={15} />
                Desactivar
              </button>
              <button
                className="settings-secondary-button"
                disabled={busy}
                onClick={() => void runBulk('archive')}
              >
                <Archive size={15} />
                Archivar
              </button>
              <button className="settings-text-button" onClick={() => setSelected([])}>
                Quitar selección
              </button>
            </div>
          )}
          {loading ? (
            <div className="settings-loading">Cargando catálogo…</div>
          ) : visible.length ? (
            view === 'cards' ? (
              <div className="product-card-grid">
                {visible.map((p) => (
                  <article
                    className="product-card"
                    key={p.id}
                    onDoubleClick={() => router.push(`/products/${p.id}`)}
                  >
                    <div className="product-card-photo">
                      {p.image_url ? (
                        <img src={p.image_url} alt={`Fotografía de ${p.name}`} />
                      ) : (
                        <Package size={28} />
                      )}
                      <span className={`product-status ${p.is_active === false ? 'inactive' : ''}`}>
                        {p.is_active === false ? 'Inactivo' : 'Activo'}
                      </span>
                    </div>
                    <div className="product-card-copy">
                      <p>{p.brand || 'Sin marca'}</p>
                      <h3>{p.name}</h3>
                      <small>SKU {p.sku || '—'}</small>
                      <strong>{money(p.sale_price ?? p.price)}</strong>
                      <span>
                        {p.category || 'Sin categoría'} · {productTypeLabel(p.product_type)}
                      </span>
                      <span className="product-card-stock">
                        Stock: {stockByProduct[p.id] ?? '—'}{' '}
                        <a href="/inventory">Ver en Inventario</a>
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <div className="product-table-wrap">
                <table className="product-table product-management-table">
                  <thead>
                    <tr>
                      {canWrite && (
                        <th>
                          <input
                            aria-label="Seleccionar todos"
                            type="checkbox"
                            checked={
                              visible.length > 0 && visible.every((p) => selected.includes(p.id))
                            }
                            onChange={(e) =>
                              setSelected(
                                e.target.checked
                                  ? [...new Set([...selected, ...visible.map((p) => p.id)])]
                                  : selected.filter((id) => !visible.some((p) => p.id === id)),
                              )
                            }
                          />
                        </th>
                      )}
                      <th>
                        <button onClick={() => toggleSort('name')}>
                          Producto <ChevronDown size={13} />
                        </button>
                      </th>
                      {columns.sku && (
                        <th>
                          <button onClick={() => toggleSort('sku')}>
                            SKU <ChevronDown size={13} />
                          </button>
                        </th>
                      )}
                      {columns.category && (
                        <th>
                          <button onClick={() => toggleSort('category')}>
                            Categoría <ChevronDown size={13} />
                          </button>
                        </th>
                      )}
                      {columns.brand && (
                        <th>
                          <button onClick={() => toggleSort('brand')}>
                            Marca <ChevronDown size={13} />
                          </button>
                        </th>
                      )}
                      {columns.type && <th>Tipo</th>}
                      {columns.price && (
                        <th>
                          <button onClick={() => toggleSort('sale_price')}>
                            Precio <ChevronDown size={13} />
                          </button>
                        </th>
                      )}
                      {columns.stock && <th>Stock</th>}
                      {columns.status && <th>Estado</th>}
                      {canWrite && <th>Acciones</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((p) => (
                      <tr key={p.id} onDoubleClick={() => router.push(`/products/${p.id}`)}>
                        {canWrite && (
                          <td>
                            <input
                              aria-label={`Seleccionar ${p.name}`}
                              type="checkbox"
                              checked={selected.includes(p.id)}
                              onChange={(e) =>
                                setSelected((current) =>
                                  e.target.checked
                                    ? [...current, p.id]
                                    : current.filter((id) => id !== p.id),
                                )
                              }
                            />
                          </td>
                        )}
                        <td>
                          <span className="product-table-icon">
                            {p.image_url ? <img src={p.image_url} alt="" /> : <Package size={17} />}
                          </span>
                          <strong>{p.name}</strong>
                        </td>
                        {columns.sku && <td>{p.sku || '—'}</td>}
                        {columns.category && <td>{p.category || 'Sin categoría'}</td>}
                        {columns.brand && <td>{p.brand || '—'}</td>}
                        {columns.type && <td>{productTypeLabel(p.product_type)}</td>}
                        {columns.price && <td>{money(p.sale_price ?? p.price)}</td>}
                        {columns.stock && (
                          <td>
                            {stockByProduct[p.id] ?? '—'}{' '}
                            <a className="product-stock-link" href="/inventory">
                              Inventario
                            </a>
                          </td>
                        )}
                        {columns.status && (
                          <td>
                            <span
                              className={`product-status ${p.is_active === false ? 'inactive' : ''}`}
                            >
                              {p.is_active === false ? 'Inactivo' : 'Activo'}
                            </span>
                          </td>
                        )}
                        {canWrite && (
                          <td>
                            <div className="product-row-actions">
                              <button
                                title="Duplicar"
                                aria-label={`Duplicar ${p.name}`}
                                onClick={() => {
                                  void duplicate(p)
                                    .then(loadProducts)
                                    .catch((e) => setError(e.message));
                                }}
                              >
                                <Copy size={15} />
                              </button>
                              <button
                                title={p.is_active === false ? 'Activar' : 'Desactivar'}
                                aria-label={`${p.is_active === false ? 'Activar' : 'Desactivar'} ${p.name}`}
                                onClick={() => {
                                  void fetch(`/api/products/${p.id}/status`, {
                                    method: 'PATCH',
                                    headers: {
                                      'Content-Type': 'application/json',
                                      Authorization: `Bearer ${token}`,
                                    },
                                    body: JSON.stringify({ is_active: p.is_active === false }),
                                  })
                                    .then((r) => {
                                      if (!r.ok)
                                        throw new Error('No se pudo actualizar el estado.');
                                      return loadProducts();
                                    })
                                    .catch((e) => setError(e.message));
                                }}
                              >
                                <Archive size={15} />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          ) : (
            <div className="products-empty">
              <Package size={35} />
              <strong>
                {search || statusFilter !== 'all' || categoryFilter !== 'all'
                  ? 'No hay coincidencias'
                  : 'Aún no hay productos'}
              </strong>
              <span>
                {search || statusFilter !== 'all' || categoryFilter !== 'all'
                  ? 'Ajusta la búsqueda o los filtros.'
                  : 'Crea el primer producto para empezar tu catálogo.'}
              </span>
            </div>
          )}
        </section>
        {error && <p className="settings-message error">{error}</p>}
        {notice && <p className="settings-message success">{notice}</p>}
        {busy && <p className="product-working">Procesando operación…</p>}
        {showForm && (
          <div
            className={createMode ? 'product-form-shell' : 'settings-modal-backdrop'}
            onMouseDown={
              !createMode
                ? (e) => {
                    if (e.target === e.currentTarget) setShowForm(false);
                  }
                : undefined
            }
          >
            <section
              className={createMode ? 'product-form-screen' : 'settings-modal product-form-modal'}
              aria-labelledby="new-product-title"
            >
              <header>
                <div>
                  <p className="eyebrow">CATÁLOGO · NUEVO REGISTRO</p>
                  <h2 id="new-product-title">Crear producto</h2>
                </div>
                <button
                  type="button"
                  className="settings-secondary-button"
                  onClick={() => router.push('/products')}
                >
                  Volver al catálogo
                </button>
              </header>
              <form noValidate onSubmit={createProduct}>
                <nav className="product-form-tabs" aria-label="Secciones del producto">
                  {productTabs.map((tab) => (
                    <button
                      type="button"
                      key={tab.id}
                      className={activeProductTab === tab.id ? 'active' : ''}
                      onClick={() => setActiveProductTab(tab.id)}
                    >
                      {tab.label}
                    </button>
                  ))}
                </nav>
                <div className="product-form-panel">
                  {activeProductTab === 'general' ? (
                    <div className="settings-form-grid">
                      <label className="settings-field">
                        <span>Nombre del producto *</span>
                        <input
                          required
                          maxLength={100}
                          value={form.name}
                          onChange={(e) => setForm({ ...form, name: e.target.value })}
                        />
                      </label>
                      <label className="settings-field">
                        <span>SKU interno</span>
                        <div className="product-sku-control">
                          <input
                            value={form.sku}
                            onChange={(e) => setForm({ ...form, sku: e.target.value })}
                          />
                          <button
                            type="button"
                            className="settings-secondary-button"
                            onClick={() =>
                              setForm({
                                ...form,
                                sku:
                                  (form.name
                                    .trim()
                                    .normalize('NFD')
                                    .replace(/[\u0300-\u036f]/g, '')
                                    .toUpperCase()
                                    .replace(/[^A-Z0-9]+/g, '-')
                                    .replace(/^-|-$/g, '')
                                    .slice(0, 42) || 'PROD') +
                                  '-' +
                                  Math.random().toString(36).slice(2, 6).toUpperCase(),
                              })
                            }
                          >
                            Generar
                          </button>
                        </div>
                      </label>
                      <label className="settings-field">
                        <span>Tipo de artículo</span>
                        <select
                          value={form.product_type}
                          onChange={(e) => setForm({ ...form, product_type: e.target.value })}
                        >
                          <option value="physical">Producto</option>
                          <option value="service">Servicio</option>
                          <option value="combo">Combo</option>
                          <option value="sample">Muestra</option>
                        </select>
                      </label>
                      <label className="settings-field">
                        <span>Categoría</span>
                        <input
                          value={form.category}
                          onChange={(e) => setForm({ ...form, category: e.target.value })}
                        />
                      </label>
                      <label className="settings-field">
                        <span>Marca</span>
                        <input
                          value={form.brand}
                          onChange={(e) => setForm({ ...form, brand: e.target.value })}
                        />
                      </label>
                      <label className="settings-field">
                        <span>Precio de venta *</span>
                        <input
                          required
                          type="number"
                          min="0"
                          step="0.01"
                          value={form.sale_price}
                          onChange={(e) => setForm({ ...form, sale_price: e.target.value })}
                        />
                      </label>
                      <label className="settings-field">
                        <span>Costo de referencia</span>
                        <input
                          type="number"
                          min="0"
                          step="0.01"
                          value={form.cost_price}
                          onChange={(e) => setForm({ ...form, cost_price: e.target.value })}
                        />
                      </label>
                      <label className="settings-field">
                        <span>IVA (%)</span>
                        <input
                          type="number"
                          min="0"
                          max="15"
                          step="0.01"
                          value={form.iva_rate}
                          onChange={(e) => setForm({ ...form, iva_rate: e.target.value })}
                        />
                      </label>
                    </div>
                  ) : (
                    <div className="settings-form-grid">
                      {productTabs
                        .find((tab) => tab.id === activeProductTab)
                        ?.fields.map(([key, label]) => (
                          <label className="settings-field" key={key}>
                            <span>{label}</span>
                            {key === 'main_image_url' ||
                            key === 'gallery_urls' ||
                            [
                              'technical_sheets',
                              'manuals',
                              'certificates',
                              'safety_sheets',
                              'manufacturer_documents',
                            ].includes(key) ? (
                              <>
                                <input
                                  type="file"
                                  accept={
                                    key === 'main_image_url' || key === 'gallery_urls'
                                      ? 'image/*'
                                      : '.pdf,.docx,.xlsx,.txt,image/*'
                                  }
                                  multiple={key !== 'main_image_url'}
                                  onChange={(e) => void uploadProductFiles(key, e)}
                                />
                                {uploading && <small>Subiendo archivos…</small>}
                                {detailValues[key] && (
                                  <div className="product-uploaded-list">
                                    {detailValues[key].split('\n').map((url) => (
                                      <a key={url} href={url} target="_blank" rel="noreferrer">
                                        {url.split('/').pop()}
                                      </a>
                                    ))}
                                  </div>
                                )}
                              </>
                            ) : [
                                'long_description',
                                'custom_attributes',
                                'category_attributes',
                                'alternate_barcodes',
                                'variants',
                                'unit_conversions',
                                'handling_requirements',
                                'storage_conditions',
                                'warranties',
                                'price_lists',
                                'attributable_costs',
                                'cost_notes',
                                'import_restrictions',
                                'required_permits',
                                'customs_notes',
                              ].includes(key) ? (
                              <textarea
                                rows={3}
                                value={detailValues[key] || ''}
                                onChange={(e) =>
                                  setDetailValues({ ...detailValues, [key]: e.target.value })
                                }
                              />
                            ) : (
                              <input
                                type={
                                  ['price_valid_from', 'price_valid_until'].includes(key)
                                    ? 'date'
                                    : [
                                          'units_per_box',
                                          'units_per_package',
                                          'units_per_pallet',
                                          'decimal_precision',
                                          'net_weight',
                                          'gross_weight',
                                          'length',
                                          'width',
                                          'height',
                                          'volume',
                                          'retail_price',
                                          'distributor_price',
                                          'allowed_discount',
                                          'minimum_price',
                                          'target_margin',
                                          'reference_acquisition_cost',
                                          'last_purchase_cost',
                                          'average_cost',
                                          'landed_import_cost',
                                          'customs_weight',
                                        ].includes(key)
                                      ? 'number'
                                      : 'text'
                                }
                                min="0"
                                step="any"
                                value={detailValues[key] || ''}
                                onChange={(e) =>
                                  setDetailValues({ ...detailValues, [key]: e.target.value })
                                }
                              />
                            )}
                          </label>
                        ))}
                    </div>
                  )}
                  <p className="settings-modal-note">
                    Los atributos, unidades y datos complementarios se guardan como información
                    extensible. Costos e inventario reales se consultan desde sus módulos.
                  </p>
                </div>
                {error && <p className="settings-message error product-form-error">{error}</p>}
                <footer>
                  <button
                    type="button"
                    className="settings-secondary-button"
                    onClick={() => router.push('/products')}
                  >
                    Cancelar
                  </button>
                  <button disabled={saving || uploading} className="settings-primary-button">
                    <Save size={16} />
                    {saving ? 'Guardando…' : uploading ? 'Subiendo archivos…' : 'Crear producto'}
                  </button>
                </footer>
              </form>
            </section>
          </div>
        )}
      </main>
    </div>
  );
}
