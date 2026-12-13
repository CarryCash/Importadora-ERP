'use client';

import { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Blocks,
  CheckCircle2,
  Compass,
  FileText,
  Landmark,
  Package,
  Plug,
  Plus,
  Puzzle,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Truck,
  Upload,
  XCircle,
  type LucideIcon,
} from 'lucide-react';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  Field,
  Input,
  KpiCard,
  Select,
  Skeleton,
  Textarea,
  useFeedback,
  type Tone,
} from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { getSessionToken } from '@/lib/api/session';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import {
  PLUGIN_CATEGORY_LABELS,
  PLUGIN_HISTORY_LABELS,
  PLUGIN_SCAN_STATUS_LABELS,
  PLUGIN_SEVERITY_LABELS,
  PLUGIN_STATUS_LABELS,
  type PluginCatalogItem,
  type PluginCategory,
  type PluginDetail,
  type PluginScanStatus,
  type PluginStatus,
  type PluginSubmissionItem,
  type PluginsOverviewResponse,
} from '@/plugins/types';
import shared from '../_bodega/bodega.module.css';
import styles from './PluginsSection.module.css';

const ICON_MAP: Record<string, LucideIcon> = {
  Puzzle,
  Blocks,
  Plug,
  ShoppingBag,
  Package,
  Landmark,
  FileText,
  Truck,
  BarChart3,
  Settings2,
};

function PluginIcon({ name }: { name: string }) {
  const Icon = ICON_MAP[name] ?? Puzzle;
  return <Icon size={20} aria-hidden="true" />;
}

function statusTone(status: PluginStatus): Tone {
  if (status === 'active') return 'success';
  if (status === 'installed') return 'info';
  if (status === 'disabled') return 'warning';
  return 'neutral';
}

function scanTone(status: PluginScanStatus): Tone {
  if (status === 'accepted') return 'success';
  if (status === 'quarantined') return 'danger';
  return 'warning';
}

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof ApiError ? error.message : fallback;

function bytesToBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function PluginsSection({ canManage }: { canManage: boolean }) {
  const { toast, confirm } = useFeedback();
  const catalogRef = useRef<HTMLElement>(null);

  const overview = useApiQuery<PluginsOverviewResponse>('/api/plugins', { staleTime: 0 });
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [installCandidate, setInstallCandidate] = useState<PluginCatalogItem | null>(null);
  const [permsAccepted, setPermsAccepted] = useState(false);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detailInitialTab, setDetailInitialTab] = useState<'info' | 'config'>('info');

  const [showAddDialog, setShowAddDialog] = useState(false);
  const [selectedSubmission, setSelectedSubmission] = useState<PluginSubmissionItem | null>(null);

  const data = overview.data;
  const installed = useMemo(() => data?.installed ?? [], [data]);
  const catalog = useMemo(() => data?.catalog ?? [], [data]);
  const submissions = useMemo(() => data?.submissions ?? [], [data]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (categoryFilter && item.category !== categoryFilter) return false;
      if (statusFilter && item.status !== statusFilter) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.developer.toLowerCase().includes(q) ||
        item.key.toLowerCase().includes(q)
      );
    });
  }, [catalog, search, categoryFilter, statusFilter]);

  function exploreCatalog() {
    catalogRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function openDetail(key: string, tab: 'info' | 'config' = 'info') {
    setDetailInitialTab(tab);
    setSelectedKey(key);
  }

  function startInstall(plugin: PluginCatalogItem) {
    setPermsAccepted(plugin.required_permissions.length === 0);
    setInstallCandidate(plugin);
  }

  async function confirmInstall() {
    if (!installCandidate) return;
    setBusyKey(installCandidate.key);
    try {
      await api.post(`/api/plugins/${installCandidate.key}/install`, {
        accepted_permissions: installCandidate.required_permissions.map((p) => p.permissionKey),
      });
      toast(`Plugin "${installCandidate.name}" instalado.`, 'success');
      setInstallCandidate(null);
      await overview.refresh();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo instalar el plugin.'), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleStatus(plugin: PluginCatalogItem, nextActive: boolean) {
    setBusyKey(plugin.key);
    try {
      await api.post(`/api/plugins/${plugin.key}/${nextActive ? 'activate' : 'deactivate'}`);
      toast(
        nextActive ? `Plugin "${plugin.name}" activado.` : `Plugin "${plugin.name}" desactivado.`,
        'success',
      );
      await overview.refresh();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo actualizar el estado del plugin.'), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function uninstallPlugin(plugin: PluginCatalogItem) {
    const ok = await confirm({
      title: `Desinstalar ${plugin.name}`,
      message:
        'Se quitará este plugin de la empresa y se registrará en el historial de auditoría. Los módulos centrales del ERP seguirán funcionando normalmente.',
      confirmLabel: 'Desinstalar',
      danger: true,
    });
    if (!ok) return;

    setBusyKey(plugin.key);
    try {
      await api.delete(`/api/plugins/${plugin.key}?confirm=true`);
      toast(`Plugin "${plugin.name}" desinstalado.`, 'success');
      if (selectedKey === plugin.key) setSelectedKey(null);
      await overview.refresh();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo desinstalar el plugin.'), 'error');
    } finally {
      setBusyKey(null);
    }
  }

  async function removeSubmission(item: PluginSubmissionItem) {
    try {
      await api.delete(`/api/plugins/submissions/${item.id}`);
      toast('Registro de verificación eliminado.', 'success');
      if (selectedSubmission?.id === item.id) setSelectedSubmission(null);
      await overview.refresh();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo eliminar el registro.'), 'error');
    }
  }

  return (
    <div className={styles.wrap}>
      {/* A. Encabezado e indicadores */}
      <div className={styles.headerBar}>
        <div className={styles.headerTitle}>
          <h2>Plugins</h2>
          <p>Administra las funcionalidades adicionales de tu ERP.</p>
        </div>
        <div className={styles.headerActions}>
          <Button variant="secondary" icon={<Compass size={16} />} onClick={exploreCatalog}>
            Explorar plugins
          </Button>
          {canManage && (
            <Button icon={<Plus size={16} />} onClick={() => setShowAddDialog(true)}>
              Agregar plugin
            </Button>
          )}
        </div>
      </div>

      <div className={styles.kpis}>
        <KpiCard
          label="Plugins instalados"
          value={overview.loading ? '—' : data?.summary.installed_count ?? 0}
          hint="En esta empresa"
        />
        <KpiCard
          label="Plugins activos"
          value={overview.loading ? '—' : data?.summary.active_count ?? 0}
          hint="En ejecución controlada"
        />
        <KpiCard
          label="Núcleo del ERP"
          value={data?.erp_version ? `v${data.erp_version}` : 'v1.0.0'}
          hint="Control de compatibilidad"
        />
      </div>

      {overview.error && <p className={shared.error}>{overview.error.message}</p>}
      {overview.loading && <Skeleton height={180} />}

      {/* C. Plugins instalados */}
      {!overview.loading && (
        <section className={styles.sectionCard} aria-label="Plugins instalados">
          <div className={styles.sectionHead}>
            <div>
              <h3>Plugins instalados</h3>
              <p className={styles.sectionSub}>
                Activa, desactiva, configura o desinstala las extensiones incorporadas en esta empresa.
              </p>
            </div>
            <Badge tone="neutral">{installed.length} instalados</Badge>
          </div>

          {installed.length === 0 ? (
            <EmptyState
              icon={<Blocks size={28} aria-hidden="true" />}
              title="No hay plugins instalados"
              description="Cuando instales funcionalidades adicionales desde el catálogo oficial o agregues un paquete verificado, aparecerán aquí para activarlas, configurarlas y revisar sus permisos."
              action={
                <Button size="sm" variant="secondary" icon={<Compass size={14} />} onClick={exploreCatalog}>
                  Ir al catálogo
                </Button>
              }
            />
          ) : (
            <div className={styles.pluginGrid}>
              {installed.map((plugin) => (
                <article key={plugin.key} className={styles.pluginCard}>
                  <div className={styles.cardTop}>
                    <div className={styles.cardIdentity}>
                      <span className={styles.iconBox}>
                        <PluginIcon name={plugin.icon} />
                      </span>
                      <div>
                        <h4 className={styles.cardTitle}>{plugin.name}</h4>
                        <p className={styles.cardMeta}>
                          v{plugin.installed_version || plugin.version} · {plugin.developer}
                          {plugin.runs_code === false && ' · Solo registrado'}
                        </p>
                      </div>
                    </div>
                    <Badge tone={statusTone(plugin.status)}>{PLUGIN_STATUS_LABELS[plugin.status]}</Badge>
                  </div>

                  <p className={styles.cardDesc}>{plugin.description}</p>

                  <div className={styles.metaRow}>
                    <span>{PLUGIN_CATEGORY_LABELS[plugin.category] ?? plugin.category}</span>
                    <span>· Compatibilidad {plugin.erp_compatibility}</span>
                    {plugin.dependencies.length > 0 && <span>· {plugin.dependencies.length} dep.</span>}
                    <span>· {plugin.required_permissions.length} permisos</span>
                  </div>

                  <div className={styles.cardActions}>
                    <Button size="sm" variant="secondary" onClick={() => openDetail(plugin.key, 'info')}>
                      Detalle
                    </Button>
                    {canManage && plugin.status !== 'active' && (
                      <Button
                        size="sm"
                        loading={busyKey === plugin.key}
                        onClick={() => void toggleStatus(plugin, true)}
                      >
                        Activar
                      </Button>
                    )}
                    {canManage && plugin.status === 'active' && (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={busyKey === plugin.key}
                        onClick={() => void toggleStatus(plugin, false)}
                      >
                        Desactivar
                      </Button>
                    )}
                    {canManage && plugin.has_config && (
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<Settings2 size={14} />}
                        onClick={() => openDetail(plugin.key, 'config')}
                      >
                        Configurar
                      </Button>
                    )}
                    {canManage && (
                      <Button
                        size="sm"
                        variant="danger"
                        icon={<Trash2 size={14} />}
                        loading={busyKey === plugin.key}
                        onClick={() => void uninstallPlugin(plugin)}
                      >
                        Desinstalar
                      </Button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* B. Catálogo de plugins */}
      {!overview.loading && (
        <section ref={catalogRef} className={styles.sectionCard} aria-label="Catálogo de plugins">
          <div className={styles.sectionHead}>
            <div>
              <h3>Catálogo de plugins</h3>
              <p className={styles.sectionSub}>
                Módulos desacoplados con manifiesto verificado, dependencias declaradas y control de compatibilidad.
              </p>
            </div>
            <Badge tone="neutral">{catalog.length} disponibles en registro</Badge>
          </div>

          <div className={shared.filters}>
            <Field label="Buscar en el catálogo">
              <Input
                value={search}
                placeholder="Nombre, categoría o desarrollador"
                onChange={(e) => setSearch(e.target.value)}
              />
            </Field>
            <Field label="Categoría">
              <Select value={categoryFilter} onChange={(e) => setCategoryFilter(e.target.value)}>
                <option value="">Todas</option>
                {(Object.keys(PLUGIN_CATEGORY_LABELS) as PluginCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {PLUGIN_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Estado">
              <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                <option value="">Todos</option>
                {(Object.keys(PLUGIN_STATUS_LABELS) as PluginStatus[]).map((st) => (
                  <option key={st} value={st}>
                    {PLUGIN_STATUS_LABELS[st]}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          {catalog.length === 0 ? (
            <EmptyState
              icon={<Puzzle size={28} aria-hidden="true" />}
              title="El catálogo de plugins aún no tiene complementos publicados"
              description="La arquitectura central de plugins, verificación de seguridad y compatibilidad ya está lista. Usa «Agregar plugin» para validar un paquete o espera a que se publiquen módulos oficiales en el repositorio."
              action={
                canManage ? (
                  <Button size="sm" icon={<Plus size={14} />} onClick={() => setShowAddDialog(true)}>
                    Agregar plugin
                  </Button>
                ) : undefined
              }
            />
          ) : filteredCatalog.length === 0 ? (
            <EmptyState
              icon={<Puzzle size={24} aria-hidden="true" />}
              title="Sin coincidencias en el catálogo"
              description="Prueba ajustando el texto de búsqueda o los filtros de categoría y estado."
            />
          ) : (
            <div className={styles.pluginGrid}>
              {filteredCatalog.map((plugin) => (
                <article key={plugin.key} className={styles.pluginCard}>
                  <div className={styles.cardTop}>
                    <div className={styles.cardIdentity}>
                      <span className={styles.iconBox}>
                        <PluginIcon name={plugin.icon} />
                      </span>
                      <div>
                        <h4 className={styles.cardTitle}>{plugin.name}</h4>
                        <p className={styles.cardMeta}>
                          v{plugin.version} · {plugin.developer}
                          {plugin.runs_code === false && ' · Solo registrado'}
                        </p>
                      </div>
                    </div>
                    <Badge tone={statusTone(plugin.status)}>{PLUGIN_STATUS_LABELS[plugin.status]}</Badge>
                  </div>

                  <p className={styles.cardDesc}>{plugin.description}</p>

                  <div className={styles.metaRow}>
                    <Badge tone={plugin.compatible ? 'success' : 'danger'}>
                      {plugin.compatible
                        ? `Compatible (${plugin.erp_compatibility})`
                        : `Requiere ERP ${plugin.erp_compatibility}`}
                    </Badge>
                    <span>{PLUGIN_CATEGORY_LABELS[plugin.category] ?? plugin.category}</span>
                    {plugin.dependencies.length > 0 && (
                      <span>
                        Dependencias: {plugin.dependencies.map((d) => d.pluginKey).join(', ')}
                      </span>
                    )}
                  </div>

                  <div className={styles.cardActions}>
                    <Button size="sm" variant="secondary" onClick={() => openDetail(plugin.key, 'info')}>
                      Ver detalle
                    </Button>
                    {canManage && plugin.status === 'available' && (
                      <Button
                        size="sm"
                        disabled={!plugin.compatible}
                        loading={busyKey === plugin.key}
                        onClick={() => startInstall(plugin)}
                      >
                        Instalar
                      </Button>
                    )}
                    {canManage && (plugin.status === 'installed' || plugin.status === 'disabled') && (
                      <Button
                        size="sm"
                        disabled={!plugin.compatible}
                        loading={busyKey === plugin.key}
                        onClick={() => void toggleStatus(plugin, true)}
                      >
                        Activar
                      </Button>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Historial de verificaciones y cuarentena de paquetes cargados */}
      {!overview.loading && submissions.length > 0 && (
        <section className={styles.sectionCard} aria-label="Revisiones y seguridad de paquetes">
          <div className={styles.sectionHead}>
            <div>
              <h3>Verificaciones de seguridad e integridad</h3>
              <p className={styles.sectionSub}>
                Registro de paquetes analizados: aprobados, rechazados por error o bloqueados por amenaza.
              </p>
            </div>
            <Badge tone="neutral">{submissions.length} análisis</Badge>
          </div>

          <div className={shared.tableWrap}>
            <table className={shared.table}>
              <thead>
                <tr>
                  <th>Archivo / Plugin</th>
                  <th>SHA-256</th>
                  <th>Estado</th>
                  <th>Resultado</th>
                  <th>Fecha</th>
                  <th aria-label="Acciones" />
                </tr>
              </thead>
              <tbody>
                {submissions.map((sub) => (
                  <tr key={sub.id}>
                    <td>
                      <strong>{sub.plugin_name || sub.file_name}</strong>
                      <div className={shared.muted}>
                        {sub.file_name}
                        {sub.plugin_version ? ` · v${sub.plugin_version}` : ''}
                      </div>
                    </td>
                    <td>
                      <code>{sub.sha256.slice(0, 12)}…</code>
                    </td>
                    <td>
                      <Badge tone={scanTone(sub.status)}>
                        {PLUGIN_SCAN_STATUS_LABELS[sub.status]}
                      </Badge>
                    </td>
                    <td>{sub.summary}</td>
                    <td>{formatDateTime(sub.created_at)}</td>
                    <td>
                      <div className={shared.rowActions}>
                        <Button size="sm" variant="secondary" onClick={() => setSelectedSubmission(sub)}>
                          Ver reporte
                        </Button>
                        {canManage && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<Trash2 size={14} />}
                            onClick={() => void removeSubmission(sub)}
                          >
                            Quitar
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Modal: Agregar plugin con análisis de integridad, errores y amenazas */}
      {showAddDialog && (
        <AddPluginDialog
          onClose={() => setShowAddDialog(false)}
          onSubmitted={() => void overview.refresh()}
          onProceedToInstall={(pluginKey) => {
            setShowAddDialog(false);
            const found = catalog.find((c) => c.key === pluginKey);
            if (found) startInstall(found);
            else exploreCatalog();
          }}
        />
      )}

      {/* Modal: Ver reporte de análisis guardado */}
      {selectedSubmission && (
        <Dialog
          open
          size="wide"
          onClose={() => setSelectedSubmission(null)}
          title={`Reporte de verificación · ${selectedSubmission.file_name}`}
          description={`SHA-256: ${selectedSubmission.sha256}`}
          footer={
            <Button variant="secondary" onClick={() => setSelectedSubmission(null)}>
              Cerrar
            </Button>
          }
        >
          <ScanResultReport submission={selectedSubmission} />
        </Dialog>
      )}

      {/* Modal previo de permisos y dependencias al instalar */}
      {installCandidate && (
        <Dialog
          open
          onClose={() => setInstallCandidate(null)}
          title={`Instalar ${installCandidate.name}`}
          description={`Versión ${installCandidate.version} · Desarrollado por ${installCandidate.developer}`}
          footer={
            <>
              <Button variant="secondary" onClick={() => setInstallCandidate(null)}>
                Cancelar
              </Button>
              <Button
                disabled={!permsAccepted || !installCandidate.compatible}
                loading={busyKey === installCandidate.key}
                onClick={() => void confirmInstall()}
              >
                Confirmar instalación
              </Button>
            </>
          }
        >
          <div className={styles.detailBody}>
            <div className={styles.notice}>
              <ShieldCheck size={16} aria-hidden="true" />
              <span>
                Antes de instalar, revisa las dependencias y los permisos solicitados. El plugin solo podrá
                operar dentro del alcance que autorices aquí.
              </span>
            </div>

            {installCandidate.dependencies.length > 0 && (
              <div className={styles.subBlock}>
                <h4>Dependencias</h4>
                <ul className={styles.cleanList}>
                  {installCandidate.dependencies.map((dep) => (
                    <li key={dep.pluginKey}>
                      <span>
                        {dep.pluginKey}
                        {dep.minVersion ? ` (mín. ${dep.minVersion})` : ''}
                        {dep.optional ? ' · opcional' : ''}
                      </span>
                      <Badge tone={dep.satisfied ? 'success' : dep.optional ? 'warning' : 'danger'}>
                        {dep.satisfied ? 'Instalada' : dep.optional ? 'Opcional ausente' : 'Faltante'}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className={styles.subBlock}>
              <h4>Permisos solicitados</h4>
              {installCandidate.required_permissions.length === 0 ? (
                <p className={styles.sectionSub}>Este plugin no solicita permisos adicionales del ERP.</p>
              ) : (
                <>
                  <ul className={styles.cleanList}>
                    {installCandidate.required_permissions.map((perm) => (
                      <li key={perm.permissionKey}>
                        <div>
                          <code>{perm.permissionKey}</code>
                          {perm.reason && <span className={styles.permReason}>{perm.reason}</span>}
                        </div>
                        <Badge tone="info">Solicitado</Badge>
                      </li>
                    ))}
                  </ul>
                  <label className={shared.checkItem}>
                    <input
                      type="checkbox"
                      checked={permsAccepted}
                      onChange={(e) => setPermsAccepted(e.target.checked)}
                    />
                    <span>
                      <strong>Autorizo estos permisos para esta empresa</strong>
                      <small>
                        Ningún módulo fuera de estos alcances quedará expuesto al plugin.
                      </small>
                    </span>
                  </label>
                </>
              )}
            </div>
          </div>
        </Dialog>
      )}

      {/* D. Detalle completo y configuración controlada */}
      {selectedKey && (
        <PluginDetailDialog
          pluginKey={selectedKey}
          initialTab={detailInitialTab}
          canManage={canManage}
          onClose={() => setSelectedKey(null)}
          onChanged={() => void overview.refresh()}
          onRequestInstall={(p) => {
            setSelectedKey(null);
            startInstall(p);
          }}
        />
      )}
    </div>
  );
}

function ScanResultReport({ submission }: { submission: PluginSubmissionItem }) {
  return (
    <div className={styles.detailBody}>
      <div className={`${styles.scanBanner} ${styles[`scan_${submission.status}`]}`}>
        {submission.status === 'accepted' ? (
          <CheckCircle2 size={20} aria-hidden="true" />
        ) : submission.status === 'quarantined' ? (
          <ShieldAlert size={20} aria-hidden="true" />
        ) : (
          <AlertTriangle size={20} aria-hidden="true" />
        )}
        <div>
          <strong>{PLUGIN_SCAN_STATUS_LABELS[submission.status]}</strong>
          <p>{submission.summary}</p>
        </div>
      </div>

      <div className={styles.detailGrid}>
        <div className={styles.detailItem}>
          <span>Archivo</span>
          <strong>{submission.file_name}</strong>
        </div>
        <div className={styles.detailItem}>
          <span>Tamaño</span>
          <strong>{submission.file_size} bytes</strong>
        </div>
        <div className={styles.detailItem}>
          <span>Huella SHA-256</span>
          <code>{submission.sha256.slice(0, 20)}…</code>
        </div>
      </div>

      <div className={styles.subBlock}>
        <h4>Etapas de verificación</h4>
        <ul className={styles.cleanList}>
          {submission.checks.map((chk) => (
            <li key={chk.step}>
              <div>
                <strong>{chk.label}</strong>
                <span className={styles.permReason}>{chk.detail}</span>
              </div>
              <Badge
                tone={chk.status === 'passed' ? 'success' : chk.status === 'warning' ? 'warning' : 'danger'}
              >
                {chk.status === 'passed' ? 'Aprobado' : chk.status === 'warning' ? 'Omitido' : 'Falló'}
              </Badge>
            </li>
          ))}
        </ul>
      </div>

      {submission.findings.length > 0 && (
        <div className={styles.subBlock}>
          <h4>Errores o amenazas detectadas</h4>
          <ul className={styles.cleanList}>
            {submission.findings.map((finding, idx) => (
              <li key={`${finding.code}-${idx}`}>
                <div>
                  <code>{finding.code}</code>
                  <span className={styles.permReason}>{finding.message}</span>
                </div>
                <Badge tone={finding.severity === 'critical' || finding.severity === 'high' ? 'danger' : 'warning'}>
                  Severidad {PLUGIN_SEVERITY_LABELS[finding.severity] ?? finding.severity}
                </Badge>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function AddPluginDialog({
  onClose,
  onSubmitted,
  onProceedToInstall,
}: {
  onClose: () => void;
  onSubmitted: () => void;
  onProceedToInstall: (pluginKey: string) => void;
}) {
  const { toast } = useFeedback();
  const [fileName, setFileName] = useState('plugin-manifest.json');
  const [contentBase64, setContentBase64] = useState<string | null>(null);
  const [contentText, setContentText] = useState('');
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<PluginSubmissionItem | null>(null);

  async function handleFilePick(file: File | null) {
    if (!file) return;
    setResult(null);
    setFileName(file.name);
    const buf = new Uint8Array(await file.arrayBuffer());
    setContentBase64(bytesToBase64(buf));
    if (/\.(json|txt)$/i.test(file.name) && buf.length <= 200_000) {
      try {
        setContentText(new TextDecoder('utf-8', { fatal: false }).decode(buf));
      } catch {
        setContentText('');
      }
    } else {
      setContentText(`[Archivo binario o formato externo: ${file.name} · ${buf.length} bytes]`);
    }
  }

  async function submitForScan() {
    setScanning(true);
    setResult(null);
    try {
      const res = await api.post<PluginSubmissionItem>('/api/plugins/submit', {
        file_name: fileName,
        content_base64: contentBase64,
        content_text: contentBase64 ? undefined : contentText,
      });
      setResult(res);
      onSubmitted();
      if (res.status === 'accepted') {
        toast('Paquete verificado y aceptado en el catálogo.', 'success');
      } else if (res.status === 'quarantined') {
        toast('Paquete bloqueado por seguridad / posible amenaza.', 'error');
      } else {
        toast('Paquete rechazado por errores de validación.', 'error');
      }
    } catch (error) {
      toast(errorMessage(error, 'No se pudo analizar el paquete del plugin.'), 'error');
    } finally {
      setScanning(false);
    }
  }

  const canSubmit = Boolean(contentBase64 || contentText.trim());

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title="Agregar plugin y verificar seguridad"
      description="Cada paquete pasa por control de integridad (SHA-256), análisis anti-amenazas/inyección, validación de manifiesto y auditoría de permisos antes de aceptarse."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cerrar
          </Button>
          {result?.status === 'accepted' && result.plugin_key ? (
            <Button onClick={() => onProceedToInstall(result.plugin_key!)}>
              Ir a instalar en catálogo
            </Button>
          ) : (
            <Button
              icon={<Upload size={15} />}
              disabled={!canSubmit}
              loading={scanning}
              onClick={() => void submitForScan()}
            >
              Analizar y verificar paquete
            </Button>
          )}
        </>
      }
    >
      <div className={styles.detailBody}>
        <div className={styles.notice}>
          <ShieldCheck size={16} aria-hidden="true" />
          <span>
            El núcleo nunca ejecuta archivos cargados directamente. Si el paquete contiene ejecutables ocultos,
            scripts, primitivas de sistema o rutas no autorizadas, quedará bloqueado en cuarentena automáticamente.
          </span>
        </div>

        <Field
          label="Seleccionar archivo de paquete / manifiesto (.json)"
          hint="Tamaño máximo: 512 KB. Los archivos ejecutables (.exe, .bat, .ps1, .dll, etc.) se rechazan automáticamente."
        >
          <input
            type="file"
            onChange={(e) => void handleFilePick(e.target.files?.[0] ?? null)}
          />
        </Field>

        <Field
          label="Contenido del manifiesto JSON (puedes cargarlo desde archivo o pegarlo aquí)"
          hint="Estructura mínima esperada: key, name, version, developer, category, erpCompatibility, requiredPermissions, extensions."
        >
          <Textarea
            rows={7}
            value={contentText}
            placeholder='{"key":"mi-plugin","name":"Mi Plugin","version":"1.0.0","developer":"Proveedor","category":"productivity","erpCompatibility":"^1.0.0","requiredPermissions":[],"extensions":{"routes":[],"services":[],"scheduledTasks":[],"uiSlots":[]}}'
            onChange={(e) => {
              setContentBase64(null);
              setResult(null);
              setContentText(e.target.value);
              if (fileName.startsWith('[')) setFileName('plugin-manifest.json');
            }}
          />
        </Field>

        {scanning && (
          <div className={styles.notice}>
            <XCircle size={16} style={{ opacity: 0.4 }} aria-hidden="true" />
            <span>Ejecutando verificación de integridad SHA-256, escaneo de seguridad y validación…</span>
          </div>
        )}

        {result && <ScanResultReport submission={result} />}
      </div>
    </Dialog>
  );
}

function PluginDetailDialog({
  pluginKey,
  initialTab,
  canManage,
  onClose,
  onChanged,
  onRequestInstall,
}: {
  pluginKey: string;
  initialTab: 'info' | 'config';
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
  onRequestInstall: (plugin: PluginCatalogItem) => void;
}) {
  const { toast } = useFeedback();
  const q = useApiQuery<PluginDetail>(`/api/plugins/${pluginKey}`, { staleTime: 0 });
  const detail = q.data;
  const [configDraft, setConfigDraft] = useState<Record<string, unknown> | null>(null);
  const [savingConfig, setSavingConfig] = useState(false);
  const [previewingPdf, setPreviewingPdf] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const [sendingTest, setSendingTest] = useState(false);
  const [retryingId, setRetryingId] = useState<string | null>(null);

  const isEmailActive = detail?.key === 'sri-email' && detail.status === 'active';
  const deliveries = useApiQuery<
    Array<{
      id: string;
      sri_document_id: string;
      document_number?: string;
      recipient_email: string;
      status: 'pending' | 'sent' | 'retrying' | 'failed';
      attempt_count: number;
      max_attempts: number;
      last_error: string | null;
      sent_at: string | null;
      created_at: string;
    }>
  >(isEmailActive ? '/api/ext/sri-email/deliveries' : null, { staleTime: 0 });

  const values = configDraft ?? detail?.config ?? {};

  async function openRidePreview() {
    if (!detail) return;
    setPreviewingPdf(true);
    try {
      const token = getSessionToken();
      const res = await fetch('/api/ext/ride-pdf/preview', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(values),
      });
      if (!res.ok) {
        const errBody = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(errBody?.message || 'No se pudo generar la vista previa PDF.');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (error) {
      toast((error as Error).message || 'No se pudo generar la vista previa PDF.', 'error');
    } finally {
      setPreviewingPdf(false);
    }
  }

  async function sendSmtpTest() {
    if (!testEmail.trim()) return;
    setSendingTest(true);
    try {
      await api.post('/api/ext/sri-email/test', { to: testEmail.trim() });
      toast('Correo de prueba SMTP enviado correctamente.', 'success');
    } catch (error) {
      toast(errorMessage(error, 'No se pudo enviar el correo de prueba SMTP.'), 'error');
    } finally {
      setSendingTest(false);
    }
  }

  async function retryDelivery(id: string) {
    setRetryingId(id);
    try {
      const res = await api.post<{ status: string; last_error?: string | null }>(
        `/api/ext/sri-email/deliveries/${id}/retry`,
      );
      toast(
        res.status === 'sent'
          ? 'Comprobante reenviado correctamente.'
          : res.last_error || 'Reintento registrado.',
        res.status === 'sent' ? 'success' : 'error',
      );
      await deliveries.refresh();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo reintentar el envío.'), 'error');
    } finally {
      setRetryingId(null);
    }
  }

  async function saveConfig() {
    if (!detail) return;
    setSavingConfig(true);
    try {
      await api.patch(`/api/plugins/${detail.key}/config`, { config: values });
      toast('Configuración del plugin guardada.', 'success');
      setConfigDraft(null);
      await q.refresh();
      onChanged();
    } catch (error) {
      toast(errorMessage(error, 'No se pudo guardar la configuración.'), 'error');
    } finally {
      setSavingConfig(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      title={detail ? detail.name : 'Detalle del plugin'}
      description={
        detail
          ? `${detail.developer} · ${PLUGIN_CATEGORY_LABELS[detail.category] ?? detail.category}${
              detail.runs_code === false
                ? ' · Paquete subido por tu empresa: queda registrado, pero el ERP no ejecuta código de terceros. Para conectar otro sistema usa Configuración → Integraciones (webhooks).'
                : ''
            }`
          : undefined
      }
      footer={
        <>
          {detail && canManage && detail.status === 'available' && (
            <Button disabled={!detail.compatible} onClick={() => onRequestInstall(detail)}>
              Instalar
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            Cerrar
          </Button>
        </>
      }
    >
      {q.loading || !detail ? (
        <p className={shared.muted}>{q.error ? q.error.message : 'Cargando detalle del plugin…'}</p>
      ) : (
        <div className={styles.detailBody}>
          <div className={styles.detailGrid}>
            <div className={styles.detailItem}>
              <span>Identificador</span>
              <code>{detail.key}</code>
            </div>
            <div className={styles.detailItem}>
              <span>Versión</span>
              <strong>v{detail.installed_version || detail.version}</strong>
            </div>
            <div className={styles.detailItem}>
              <span>Estado actual</span>
              <Badge tone={statusTone(detail.status)}>{PLUGIN_STATUS_LABELS[detail.status]}</Badge>
            </div>
            <div className={styles.detailItem}>
              <span>Compatibilidad ERP</span>
              <Badge tone={detail.compatible ? 'success' : 'danger'}>
                {detail.compatible ? `Compatible (${detail.erp_compatibility})` : detail.erp_compatibility}
              </Badge>
            </div>
          </div>

          <p className={styles.cardDesc}>{detail.description}</p>

          <div className={styles.subBlock}>
            <h4>Funcionalidades y puntos de integración</h4>
            {detail.capabilities.length === 0 &&
            detail.extensions.routes.length === 0 &&
            detail.extensions.uiSlots.length === 0 ? (
              <p className={styles.sectionSub}>Sin capacidades declaradas.</p>
            ) : (
              <ul className={styles.cleanList}>
                {detail.capabilities.map((cap, idx) => (
                  <li key={idx}>
                    <span>{cap}</span>
                  </li>
                ))}
                {detail.extensions.routes.map((r, idx) => (
                  <li key={`route-${idx}`}>
                    <code>
                      {r.method} {r.path}
                    </code>
                    <Badge tone="neutral">Ruta · {r.permission}</Badge>
                  </li>
                ))}
                {detail.extensions.uiSlots.map((slot, idx) => (
                  <li key={`slot-${idx}`}>
                    <span>
                      Slot UI: <strong>{slot.label}</strong> ({slot.slot})
                    </span>
                    <Badge tone="neutral">{slot.path}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={styles.subBlock}>
            <h4>Dependencias</h4>
            {detail.dependencies.length === 0 && detail.dependents.length === 0 ? (
              <p className={styles.sectionSub}>No requiere otros plugins ni tiene dependientes activos.</p>
            ) : (
              <ul className={styles.cleanList}>
                {detail.dependencies.map((dep) => (
                  <li key={dep.pluginKey}>
                    <span>
                      Requiere: <strong>{dep.pluginKey}</strong>
                      {dep.minVersion ? ` (≥ ${dep.minVersion})` : ''}
                    </span>
                    <Badge tone={dep.active ? 'success' : dep.satisfied ? 'info' : 'warning'}>
                      {dep.active ? 'Activa' : dep.satisfied ? 'Instalada' : 'Pendiente'}
                    </Badge>
                  </li>
                ))}
                {detail.dependents.map((dep) => (
                  <li key={`rev-${dep.key}`}>
                    <span>
                      Usado por: <strong>{dep.name}</strong>
                    </span>
                    <Badge tone={statusTone(dep.status)}>{PLUGIN_STATUS_LABELS[dep.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className={styles.subBlock}>
            <h4>Permisos que solicita</h4>
            {detail.required_permissions.length === 0 ? (
              <p className={styles.sectionSub}>No solicita permisos adicionales del ERP.</p>
            ) : (
              <ul className={styles.cleanList}>
                {detail.required_permissions.map((perm) => {
                  const granted = detail.granted_permissions.includes(perm.permissionKey);
                  return (
                    <li key={perm.permissionKey}>
                      <div>
                        <code>{perm.permissionKey}</code>
                        {perm.reason && <span className={styles.permReason}>{perm.reason}</span>}
                      </div>
                      <Badge tone={granted ? 'success' : 'neutral'}>
                        {granted ? 'Autorizado' : 'Pendiente al instalar'}
                      </Badge>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {(detail.config_schema.length > 0 || initialTab === 'config') && (
            <div className={styles.subBlock}>
              <h4>Configuración del plugin</h4>
              {detail.status === 'available' ? (
                <div className={styles.notice}>
                  <ShieldAlert size={16} aria-hidden="true" />
                  <span>Instala el plugin primero para editar sus parámetros de configuración.</span>
                </div>
              ) : detail.config_schema.length === 0 ? (
                <p className={styles.sectionSub}>Este plugin no requiere parámetros adicionales.</p>
              ) : (
                <div className={styles.sectionCard}>
                  {detail.config_schema.map((field) => {
                    const val = values[field.key];
                    if (field.type === 'boolean') {
                      return (
                        <label key={field.key} className={shared.checkItem}>
                          <input
                            type="checkbox"
                            disabled={!canManage}
                            checked={Boolean(val)}
                            onChange={(e) =>
                              setConfigDraft({ ...values, [field.key]: e.target.checked })
                            }
                          />
                          <span>
                            <strong>{field.label}</strong>
                            {field.description && <small>{field.description}</small>}
                          </span>
                        </label>
                      );
                    }
                    if (field.type === 'select') {
                      return (
                        <Field key={field.key} label={field.label} hint={field.description}>
                          <Select
                            disabled={!canManage}
                            value={String(val ?? '')}
                            onChange={(e) =>
                              setConfigDraft({ ...values, [field.key]: e.target.value })
                            }
                          >
                            <option value="">Selecciona una opción</option>
                            {(field.options ?? []).map((opt) => (
                              <option key={opt.value} value={opt.value}>
                                {opt.label}
                              </option>
                            ))}
                          </Select>
                        </Field>
                      );
                    }
                    return (
                      <Field key={field.key} label={field.label} hint={field.description}>
                        <Input
                          disabled={!canManage}
                          type={field.type === 'secret' ? 'password' : field.type === 'number' ? 'number' : 'text'}
                          placeholder={field.placeholder}
                          value={String(val ?? '')}
                          onChange={(e) =>
                            setConfigDraft({ ...values, [field.key]: e.target.value })
                          }
                        />
                      </Field>
                    );
                  })}
                  {canManage && (
                    <div className={styles.headerActions}>
                      <Button loading={savingConfig} onClick={() => void saveConfig()}>
                        Guardar configuración
                      </Button>
                      {detail.key === 'ride-pdf' && detail.status === 'active' && (
                        <Button
                          variant="secondary"
                          loading={previewingPdf}
                          onClick={() => void openRidePreview()}
                        >
                          Vista previa PDF real
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {detail.key === 'sri-email' && detail.status === 'active' && (
            <>
              <div className={styles.subBlock}>
                <h4>Prueba rápida de conexión SMTP</h4>
                <div className={shared.filters}>
                  <Field label="Correo destino de prueba">
                    <Input
                      type="email"
                      value={testEmail}
                      placeholder="dueno@miempresa.com"
                      onChange={(e) => setTestEmail(e.target.value)}
                    />
                  </Field>
                  {canManage && (
                    <Button
                      variant="secondary"
                      loading={sendingTest}
                      disabled={!testEmail.trim()}
                      onClick={() => void sendSmtpTest()}
                    >
                      Probar SMTP
                    </Button>
                  )}
                </div>
              </div>

              <div className={styles.subBlock}>
                <h4>Historial de envíos XML + PDF y reintentos</h4>
                {deliveries.loading ? (
                  <p className={styles.sectionSub}>Cargando historial de envíos…</p>
                ) : !(deliveries.data?.length ?? 0) ? (
                  <p className={styles.sectionSub}>
                    Aún no se han enviado comprobantes electrónicos desde este plugin.
                  </p>
                ) : (
                  <ul className={styles.cleanList}>
                    {deliveries.data!.map((d) => (
                      <li key={d.id}>
                        <div>
                          <strong>{d.document_number || d.sri_document_id}</strong> →{' '}
                          <span>{d.recipient_email}</span>
                          <span className={styles.permReason}>
                            Intentos: {d.attempt_count}/{d.max_attempts} · {formatDateTime(d.sent_at || d.created_at)}
                            {d.last_error ? ` · ${d.last_error}` : ''}
                          </span>
                        </div>
                        <div className={shared.rowActions}>
                          <Badge
                            tone={
                              d.status === 'sent'
                                ? 'success'
                                : d.status === 'retrying'
                                  ? 'warning'
                                  : d.status === 'failed'
                                    ? 'danger'
                                    : 'neutral'
                            }
                          >
                            {d.status === 'sent'
                              ? 'Enviado'
                              : d.status === 'retrying'
                                ? 'Reintentando'
                                : d.status === 'failed'
                                  ? 'Falló'
                                  : 'Pendiente'}
                          </Badge>
                          {canManage && d.status !== 'sent' && (
                            <Button
                              size="sm"
                              variant="secondary"
                              loading={retryingId === d.id}
                              onClick={() => void retryDelivery(d.id)}
                            >
                              Reintentar
                            </Button>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}

          <div className={styles.subBlock}>
            <h4>Historial de actualizaciones y eventos</h4>
            {detail.history.length === 0 ? (
              <p className={styles.sectionSub}>Sin eventos registrados todavía para este plugin.</p>
            ) : (
              <ul className={styles.cleanList}>
                {detail.history.map((entry) => (
                  <li key={entry.id}>
                    <div>
                      <strong>{PLUGIN_HISTORY_LABELS[entry.event_type] ?? entry.event_type}</strong>
                      {(entry.from_version || entry.to_version) && (
                        <span>
                          {' '}
                          · {entry.from_version ? `v${entry.from_version} → ` : ''}
                          {entry.to_version ? `v${entry.to_version}` : ''}
                        </span>
                      )}
                      <span className={styles.permReason}>Por {entry.actor_name}</span>
                    </div>
                    <span className={styles.sectionSub}>{formatDateTime(entry.created_at)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}
