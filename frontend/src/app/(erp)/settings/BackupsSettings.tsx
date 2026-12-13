'use client';

import { useState } from 'react';
import { CloudUpload, Download, FlaskConical, HardDriveDownload, RotateCcw, Save, ShieldCheck, Trash2 } from 'lucide-react';
import { Badge, Button, Dialog, Field, Input, Select, Skeleton, useFeedback } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { getSessionToken } from '@/lib/api/session';
import { formatDateTime } from '@/lib/format';
import styles from './privacy.module.css';

/*
 * Configuración → Copias y nube (D86). El ERP guarda copias completas de la base en una carpeta de
 * esta computadora; Google Drive u OneDrive la sube sola a la nube. El ERP no guarda claves de la nube.
 * D88: cada copia se verifica (huella SHA-256 y lectura completa) y se prueba restaurarla en una base
 * aparte cada N días. Las fallas salen en las notificaciones.
 */

interface BackupFile {
  name: string;
  size: number;
  created_at: string;
  kind: string;
  check: { ok: boolean; at: string; sha256?: string; message?: string } | null;
}

interface RestoreTest {
  ok: boolean;
  at: string;
  file: string;
  tables?: number;
  rows?: Record<string, number>;
  message?: string;
}

const ROW_LABELS: Record<string, string> = {
  companies: 'empresas',
  users: 'usuarios',
  customers: 'clientes',
  products: 'productos',
  sales: 'ventas',
  repair_orders: 'órdenes de servicio',
  repair_photos: 'fotos de servicio',
};

interface BackupStatus {
  folder: string;
  writable: boolean;
  tools: boolean;
  running: boolean;
  config: { enabled: boolean; time: string; keep: number; testEveryDays: number };
  last_error: { at: string; message: string } | null;
  files: BackupFile[];
  restore_test: RestoreTest | null;
  alerts: Array<{ id: string; severity: 'danger' | 'warning'; title: string; detail: string }>;
}

const KIND: Record<string, { label: string; tone: 'neutral' | 'success' | 'warning' }> = {
  auto: { label: 'Automática', tone: 'success' },
  manual: { label: 'Manual', tone: 'neutral' },
  'antes-de-restaurar': { label: 'Antes de restaurar', tone: 'warning' },
  'antes-de-actualizar': { label: 'Antes de actualizar', tone: 'warning' },
};
const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const size = (bytes: number) => (bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`);
const HOURS = Array.from({ length: 24 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

export function BackupsSettings() {
  const { toast, confirm } = useFeedback();
  const data = useApiQuery<BackupStatus>('/api/backups', { staleTime: 0 });
  const [busy, setBusy] = useState(false);
  const [restoring, setRestoring] = useState<BackupFile | null>(null);
  const [checking, setChecking] = useState<string | null>(null);
  const s = data.data;

  async function verify(file: BackupFile) {
    setChecking(file.name);
    try {
      const r = await api.post<{ ok: boolean; message?: string }>(`/api/backups/${encodeURIComponent(file.name)}/verify`);
      toast(r.ok ? `Copia verificada: ${r.message ?? 'en buen estado'}` : `La copia no pasó la verificación: ${r.message ?? ''}`, r.ok ? 'success' : 'error');
      await data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo verificar.'), 'error');
    } finally {
      setChecking(null);
    }
  }

  async function restoreTest() {
    setBusy(true);
    try {
      const r = await api.post<RestoreTest>('/api/backups/restore-test', {});
      toast(r.ok ? 'Prueba correcta: la copia se pudo restaurar en una base aparte.' : `La prueba falló: ${r.message ?? ''}`, r.ok ? 'success' : 'error');
      await data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo hacer la prueba.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function backupNow() {
    setBusy(true);
    try {
      const res = await api.post<{ name: string; size: number; verified: boolean }>('/api/backups');
      toast(
        res.verified ? `Copia creada y verificada (${size(res.size)}). La nube la subirá en unos minutos.` : 'La copia se creó pero NO pasó la verificación. Haz otra y revisa el disco.',
        res.verified ? 'success' : 'error',
      );
      await data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo hacer la copia.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  async function download(file: BackupFile) {
    try {
      const response = await fetch(`/api/backups/${encodeURIComponent(file.name)}/download`, { headers: { Authorization: `Bearer ${getSessionToken() ?? ''}` } });
      if (!response.ok) throw new Error();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await response.blob());
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    } catch {
      toast('No se pudo descargar la copia.', 'error');
    }
  }

  async function remove(file: BackupFile) {
    if (!(await confirm({ title: 'Eliminar copia', message: `Se borra ${file.name} de la carpeta (y de la nube cuando se sincronice). No se puede deshacer.`, confirmLabel: 'Eliminar', danger: true }))) return;
    try {
      await api.delete(`/api/backups/${encodeURIComponent(file.name)}`);
      toast('Copia eliminada.', 'success');
      await data.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo eliminar.'), 'error');
    }
  }

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <h3>Copias de seguridad en la nube</h3>
        <p className={styles.muted}>
          El ERP guarda una copia completa de toda la información (ventas, productos, clientes, contabilidad) en una carpeta de esta computadora.
          Si esa carpeta está dentro de OneDrive, o Google Drive la sincroniza, la copia se sube sola a tu nube. Si la PC se daña, instalas el ERP
          en otra, copias el archivo a la carpeta y lo restauras aquí.
        </p>
        {data.loading && <Skeleton height={120} />}
        {data.error && <p className={styles.error}>{data.error.message}</p>}
        {s && (
          <>
            {s.alerts.map((a) => (
              <p key={a.id} className={a.severity === 'danger' ? styles.error : styles.muted} role="alert">
                <strong>{a.title}.</strong> {a.detail}
              </p>
            ))}
            <table className={styles.table}>
              <tbody>
                <tr>
                  <th>Carpeta de las copias</th>
                  <td>
                    <span className={styles.code}>{s.folder}</span>{' '}
                    {s.writable ? <Badge tone="success">Lista</Badge> : <Badge tone="danger">No se puede escribir</Badge>}
                  </td>
                </tr>
                <tr>
                  <th>Última copia</th>
                  <td>
                    {s.files[0] ? `${formatDateTime(s.files[0].created_at)} · ${size(s.files[0].size)}` : 'Todavía no hay copias'}
                    {s.last_error && (
                      <>
                        <br />
                        <span className={styles.error}>Falló {formatDateTime(s.last_error.at)}: {s.last_error.message}</span>
                      </>
                    )}
                  </td>
                </tr>
                <tr>
                  <th>Prueba de restauración</th>
                  <td>
                    {s.restore_test ? (
                      <>
                        <Badge tone={s.restore_test.ok ? 'success' : 'danger'}>{s.restore_test.ok ? 'Correcta' : 'Falló'}</Badge>{' '}
                        {formatDateTime(s.restore_test.at)} · {s.restore_test.file}
                        <br />
                        <span className={s.restore_test.ok ? styles.muted : styles.error}>
                          {s.restore_test.ok && s.restore_test.rows
                            ? `Se recuperaron ${s.restore_test.tables} tablas: ${Object.entries(s.restore_test.rows).map(([k, n]) => `${n} ${ROW_LABELS[k] ?? k}`).join(', ')}.`
                            : s.restore_test.message}
                        </span>
                      </>
                    ) : (
                      'Todavía no se ha probado'
                    )}
                  </td>
                </tr>
              </tbody>
            </table>
            <p className={styles.muted}>
              No basta con que diga «copia realizada»: cada copia se verifica al crearla (huella SHA-256 guardada aparte y lectura completa del archivo) y,
              cada {s.config.testEveryDays || '—'} días, se restaura de verdad en una base de prueba aparte que luego se borra. La base de trabajo no se toca.
              La copia queda fuera de Docker, en la carpeta de arriba: es independiente de la base.
            </p>
            {!s.tools && <p className={styles.error}>Este servidor no tiene las herramientas de copia de PostgreSQL. En la instalación con Docker vienen incluidas.</p>}
            <div className={styles.filters}>
              <span />
              <Button variant="secondary" icon={<FlaskConical size={16} />} loading={busy || s.running} disabled={!s.files.length || !s.tools} onClick={() => void restoreTest()}>
                Probar restauración
              </Button>
              <Button icon={<CloudUpload size={16} />} loading={busy || s.running} disabled={!s.writable || !s.tools} onClick={() => void backupNow()}>
                Hacer copia ahora
              </Button>
            </div>
          </>
        )}
      </section>

      {s && <ScheduleForm key={JSON.stringify(s.config)} config={s.config} onSaved={() => void data.refresh()} />}

      <section className={styles.panel}>
        <h3>Cómo llevar la carpeta a la nube</h3>
        <ul className={styles.muted}>
          <li><strong>OneDrive</strong> (viene con Windows): si el instalador encontró OneDrive, la carpeta ya está dentro y se sube sola. Revisa que el ícono de la nube en la barra de Windows esté activo.</li>
          <li><strong>Google Drive</strong>: instala «Google Drive para escritorio», abre Preferencias → <em>Mi computadora</em> → <em>Agregar carpeta</em> y elige la carpeta de arriba.</li>
          <li>Las copias que se suben a la nube contienen todos los datos del negocio: no compartas esa carpeta con nadie.</li>
        </ul>
      </section>

      {s && (
        <section className={styles.panel}>
          <h3>Copias guardadas</h3>
          <table className={styles.table}>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Tipo</th>
                <th>Tamaño</th>
                <th>Verificación</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {s.files.length === 0 && (
                <tr>
                  <td colSpan={5} className={styles.muted}>Aún no hay copias.</td>
                </tr>
              )}
              {s.files.map((f) => (
                <tr key={f.name}>
                  <td>
                    {formatDateTime(f.created_at)}
                    <br />
                    <span className={styles.muted}>{f.name}</span>
                  </td>
                  <td><Badge tone={KIND[f.kind]?.tone ?? 'neutral'}>{KIND[f.kind]?.label ?? f.kind}</Badge></td>
                  <td>{size(f.size)}</td>
                  <td>
                    {f.check ? (
                      <span title={f.check.sha256 ? `SHA-256 ${f.check.sha256}` : f.check.message}>
                        <Badge tone={f.check.ok ? 'success' : 'danger'}>{f.check.ok ? 'Verificada' : 'Dañada'}</Badge>
                        <br />
                        <span className={styles.muted}>{formatDateTime(f.check.at)}</span>
                      </span>
                    ) : (
                      <span className={styles.muted}>Sin verificar</span>
                    )}
                  </td>
                  <td className={styles.actions}>
                    <Button size="sm" variant="ghost" icon={<ShieldCheck size={14} />} loading={checking === f.name} onClick={() => void verify(f)}>Verificar</Button>
                    <Button size="sm" variant="secondary" icon={<RotateCcw size={14} />} onClick={() => setRestoring(f)}>Restaurar</Button>
                    <Button size="sm" variant="ghost" icon={<Download size={14} />} aria-label={`Descargar ${f.name}`} onClick={() => void download(f)} />
                    <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} aria-label={`Eliminar ${f.name}`} onClick={() => void remove(f)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {restoring && <RestoreDialog file={restoring} onClose={() => setRestoring(null)} />}
    </div>
  );
}

function ScheduleForm({ config, onSaved }: { config: BackupStatus['config']; onSaved: () => void }) {
  const { toast } = useFeedback();
  const [enabled, setEnabled] = useState(config.enabled);
  const [time, setTime] = useState(config.time);
  const [keep, setKeep] = useState(String(config.keep));
  const [testEvery, setTestEvery] = useState(String(config.testEveryDays ?? 7));
  const [saving, setSaving] = useState(false);

  async function save() {
    setSaving(true);
    try {
      await api.put('/api/backups/config', { enabled, time, keep: Number(keep), testEveryDays: Number(testEvery) });
      toast('Programación guardada.', 'success');
      onSaved();
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.panel}>
      <h3>Copia automática</h3>
      <p className={styles.muted}>
        Se hace todos los días a la hora elegida, mientras el ERP esté prendido. Si a esa hora la PC estaba apagada, se hace apenas se vuelva a encender.
        Elige una hora cercana al cierre del local.
      </p>
      <label className={styles.check}>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Hacer una copia automática cada día
      </label>
      <div className={styles.filters}>
        <Field label="Hora">
          <Select value={time} onChange={(e) => setTime(e.target.value)} disabled={!enabled}>
            {[...new Set([...HOURS, time])].sort().map((h) => (
              <option key={h} value={h}>{h}</option>
            ))}
          </Select>
        </Field>
        <Field label="Copias automáticas que se guardan" hint="Las más viejas se borran solas.">
          <Input type="number" min={3} max={365} value={keep} onChange={(e) => setKeep(e.target.value)} />
        </Field>
        <Field label="Probar restauración cada (días)" hint="0 = nunca. Se hace sola, en una base aparte.">
          <Input type="number" min={0} max={90} value={testEvery} onChange={(e) => setTestEvery(e.target.value)} />
        </Field>
        <Button icon={<Save size={16} />} loading={saving} onClick={() => void save()}>Guardar</Button>
      </div>
    </section>
  );
}

function RestoreDialog({ file, onClose }: { file: BackupFile; onClose: () => void }) {
  const { toast } = useFeedback();
  const [text, setText] = useState('');
  const [working, setWorking] = useState(false);

  async function restore() {
    setWorking(true);
    try {
      const res = await api.post<{ safety_copy: string }>(`/api/backups/${encodeURIComponent(file.name)}/restore`, { confirm: text });
      toast(`Información restaurada. Se guardó antes una copia del estado anterior (${res.safety_copy}). Vuelve a iniciar sesión.`, 'success');
      onClose();
      setTimeout(() => window.location.assign('/login'), 1500);
    } catch (error) {
      toast(message(error, 'No se pudo restaurar.'), 'error');
      setWorking(false);
    }
  }

  return (
    <Dialog
      open
      onClose={working ? () => undefined : onClose}
      title="Restaurar una copia"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={working}>Cancelar</Button>
          <Button variant="danger" icon={<HardDriveDownload size={16} />} loading={working} disabled={text !== 'RESTAURAR'} onClick={() => void restore()}>
            Restaurar
          </Button>
        </>
      }
    >
      <p>
        Toda la información del ERP vuelve a como estaba el <strong>{formatDateTime(file.created_at)}</strong>. Lo que se registró después se pierde
        (antes se guarda una copia automática del estado actual por si necesitas volver).
      </p>
      <p>Las cajas deben estar cerradas. Al terminar, todos vuelven a iniciar sesión.</p>
      <Field label="Escribe RESTAURAR para confirmar">
        <Input value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
      </Field>
    </Dialog>
  );
}
