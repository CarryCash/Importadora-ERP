'use client';

import { useState } from 'react';
import { KeyRound, Pencil, Plus, Unlink } from 'lucide-react';
import { Badge, Button, DataTable, Dialog, Field, Input, Select, useFeedback, type Column } from '@/components/ui';
import { api, ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatDateTime } from '@/lib/format';
import type { Terminal } from '@/app/(pos)/pos/pos-api';
import type { CardTerminalConfig, DeviceConfig } from '@/app/(pos)/pos/hardware';
import styles from './cash-registers.module.css';

/*
 * Hardware del POS (D62): un agente local por caja (carpeta agent/ del proyecto) imprime directo en la
 * ticketera, abre el cajón y lee la balanza. Aquí se crea, se vincula con un código de un solo uso,
 * se configura y se ven las aperturas del cajón.
 */

interface DeviceRow {
  id: string;
  name: string;
  terminal_id: string;
  terminal_code: string;
  terminal_name: string;
  branch_name: string;
  config: DeviceConfig;
  agent_version: string | null;
  hostname: string | null;
  agent_status: { printer?: string; printer_error?: string | null; scale?: string; scale_error?: string | null } | null;
  last_seen_at: string | null;
  paired_at: string | null;
  pairing_pending: boolean;
  online: boolean;
}

interface DrawerEvent {
  id: string;
  kind: 'sale' | 'manual';
  reason: string | null;
  opened: boolean;
  created_at: string;
  sale_number: string | null;
  user_name: string | null;
  terminal_code: string | null;
  branch_name: string | null;
}

const PRINTER_LABELS: Record<DeviceConfig['printer']['mode'], string> = {
  browser: 'Navegador (sin ticketera directa)',
  network: 'Ticketera de red',
  windows: 'Impresora compartida de Windows',
  device: 'Puerto (COM, LPT, /dev)',
};

const DEFAULT_CONFIG: Omit<DeviceConfig, 'paper_width' | 'print_copies'> = {
  agent_port: 17800,
  printer: { mode: 'network', host: '', port: 9100, share: '', path: '', cut: true },
  drawer: { enabled: true, open_on_cash: true, pin: 0 },
  scale: { enabled: false, port: '', baud: 9600, request: 'none', unit: 'kg' },
  card_terminals: [],
  card: { allow_manual: true, merchant_copy: 'signature' },
};

const CARD_PROVIDERS: Record<CardTerminalConfig['provider'], string> = { datafast: 'Datafast', medianet: 'Medianet', simulator: 'Simulador (solo pruebas)' };

const newCardTerminal = (provider: CardTerminalConfig['provider'], existing: CardTerminalConfig[]): CardTerminalConfig => {
  const prefix = provider === 'datafast' ? 'DF' : provider === 'medianet' ? 'MN' : 'SIM';
  let n = 1;
  while (existing.some((t) => t.key === `${prefix}${n}`)) n++;
  return {
    key: `${prefix}${n}`,
    label: `${CARD_PROVIDERS[provider].replace(' (solo pruebas)', '')}${n > 1 ? ` ${n}` : ''}`,
    provider,
    environment: 'test',
    connection: provider === 'simulator' ? 'usb' : 'serial',
    port: '',
    host: '',
    tcp_port: 0,
    merchant_code: '',
    terminal_code: '',
    enabled: true,
  };
};

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function printerTarget(c: DeviceConfig['printer']) {
  if (c.mode === 'network') return `${c.host}:${c.port}`;
  if (c.mode === 'windows') return c.share;
  if (c.mode === 'device') return c.path;
  return '';
}

export function DevicesTab({ canManage, canReports }: { canManage: boolean; canReports: boolean }) {
  const { toast, confirm } = useFeedback();
  const devices = useApiQuery<DeviceRow[]>(canManage ? '/api/pos/devices' : null, { staleTime: 0 });
  const terminals = useApiQuery<Terminal[]>(canManage ? '/api/pos/terminals' : null);
  const [editing, setEditing] = useState<DeviceRow | 'new' | null>(null);
  const [code, setCode] = useState<{ code: string; expires: string; terminal: string } | null>(null);

  async function newCode(d: DeviceRow) {
    try {
      const r = await api.post<{ pairing_code: string; pairing_expires_at: string }>(`/api/pos/devices/${d.id}/code`, {});
      setCode({ code: r.pairing_code, expires: r.pairing_expires_at, terminal: d.terminal_code });
      void devices.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo generar el código.'), 'error');
    }
  }

  async function unlink(d: DeviceRow) {
    const ok = await confirm({
      title: `Desvincular ${d.name}`,
      message: `La caja ${d.terminal_code} vuelve a imprimir por el navegador y el agente de esa PC deja de ser aceptado. Para volver a usarlo, crea otro y vincúlalo.`,
      confirmLabel: 'Desvincular',
      danger: true,
    });
    if (!ok) return;
    try {
      await api.delete(`/api/pos/devices/${d.id}`);
      toast('Agente desvinculado.', 'success');
      void devices.refresh();
    } catch (error) {
      toast(message(error, 'No se pudo desvincular.'), 'error');
    }
  }

  const columns: Column<DeviceRow>[] = [
    {
      key: 'terminal',
      header: 'Caja',
      sortValue: (d) => d.terminal_code,
      render: (d) => (
        <span>
          <strong>{d.terminal_code}</strong> · {d.terminal_name}
          <span className={styles.muted}>{d.branch_name} · {d.name}</span>
        </span>
      ),
    },
    {
      key: 'state',
      header: 'Estado',
      render: (d) =>
        !d.paired_at ? (
          <Badge tone="warning">Sin vincular</Badge>
        ) : (
          <span>
            <Badge tone={d.online ? 'success' : 'danger'}>{d.online ? 'En línea' : 'Sin señal'}</Badge>
            <span className={styles.muted}>
              {[d.hostname, d.agent_version && `v${d.agent_version}`, d.last_seen_at && `visto ${formatDateTime(d.last_seen_at)}`].filter(Boolean).join(' · ')}
            </span>
          </span>
        ),
    },
    {
      key: 'printer',
      header: 'Ticketera',
      render: (d) => (
        <span>
          {PRINTER_LABELS[d.config.printer.mode]}
          <span className={styles.muted}>
            {[printerTarget(d.config.printer), `${d.config.paper_width} mm`].filter(Boolean).join(' · ')}
            {d.agent_status?.printer === 'error' && d.agent_status.printer_error ? ` · ⚠ ${d.agent_status.printer_error}` : ''}
          </span>
        </span>
      ),
    },
    {
      key: 'extras',
      header: 'Cajón, balanza y datáfonos',
      render: (d) =>
        [
          d.config.drawer.enabled ? `Cajón${d.config.drawer.open_on_cash ? ' (abre al cobrar en efectivo)' : ''}` : null,
          d.config.scale.enabled ? `Balanza ${d.config.scale.port}` : null,
          ...(d.config.card_terminals ?? []).filter((t) => t.enabled).map((t) => `${t.label}${t.provider !== 'simulator' && t.environment === 'test' ? ' (pruebas)' : ''}`),
        ]
          .filter(Boolean)
          .join(' · ') || '—',
    },
    {
      key: 'actions',
      header: '',
      render: (d) => (
        <span className={styles.cardActions}>
          <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing(d)}>Configurar</Button>
          <Button variant="ghost" size="sm" icon={<KeyRound size={14} />} onClick={() => void newCode(d)}>Código</Button>
          <Button variant="ghost" size="sm" icon={<Unlink size={14} />} onClick={() => void unlink(d)}>Desvincular</Button>
        </span>
      ),
    },
  ];

  return (
    <div className={styles.stack}>
      {canManage && (
        <>
          <div className={styles.sectionHead}>
            <p className={styles.hint}>
              El agente es un programa pequeño que se instala en la PC de cada caja (carpeta <code>agent</code>, ver su README). Imprime directo en la
              ticketera, abre el cajón y lee la balanza. Sin agente, la caja imprime con el cuadro del navegador.
            </p>
            <Button icon={<Plus size={16} />} onClick={() => setEditing('new')}>Nuevo agente</Button>
          </div>
          {devices.error && <p className={styles.error}>{devices.error.message}</p>}
          <DataTable
            caption="Agentes de hardware"
            columns={columns}
            rows={devices.data ?? []}
            getRowKey={(d) => d.id}
            loading={devices.loading}
            emptyTitle="Ninguna caja tiene agente"
            emptyDescription="Crea uno para imprimir directo en la ticketera y abrir el cajón."
          />
        </>
      )}
      {canReports && <CardPayments />}
      {canReports && <DrawerEvents />}
      {editing && (
        <DeviceDialog
          device={editing === 'new' ? null : editing}
          terminals={(terminals.data ?? []).filter((t) => t.is_active && !(devices.data ?? []).some((d) => d.terminal_id === t.id))}
          onClose={() => setEditing(null)}
          onSaved={(result) => {
            setEditing(null);
            void devices.refresh();
            if (result) setCode(result);
            else toast('Configuración guardada. El agente la recibe en menos de un minuto.', 'success');
          }}
        />
      )}
      {code && (
        <Dialog open onClose={() => setCode(null)} title={`Vincular el agente de la caja ${code.terminal}`} footer={<Button onClick={() => setCode(null)}>Listo</Button>}>
          <div className={styles.stack}>
            <p>
              <strong>En Windows (1 clic):</strong> abre la carpeta <code>agent</code> en la PC de la caja y haz doble clic en{' '}
              <code>Instalar-Agente-POS.bat</code>. Pega la dirección <code>{typeof window === 'undefined' ? '' : window.location.origin}</code> y este código:
            </p>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <p className={styles.pairCode} aria-label="Código de vinculación" style={{ margin: 0 }}>{code.code}</p>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(code.code);
                  toast('Código copiado.', 'success');
                }}
              >
                Copiar código
              </Button>
            </div>
            <p className={styles.muted}>O por terminal en la carpeta <code>agent</code>:</p>
            <pre className={styles.codeBox}>{`node pos-agent.js vincular --servidor ${typeof window === 'undefined' ? '' : window.location.origin} --codigo ${code.code}`}</pre>
            <p className={styles.muted}>Sirve una sola vez y vence {formatDateTime(code.expires)}. Si vence, genera otro con «Código».</p>
          </div>
        </Dialog>
      )}
    </div>
  );
}

function DeviceDialog({
  device,
  terminals,
  onClose,
  onSaved,
}: {
  device: DeviceRow | null;
  terminals: Terminal[];
  onClose: () => void;
  onSaved: (code: { code: string; expires: string; terminal: string } | null) => void;
}) {
  const { toast } = useFeedback();
  const [terminalId, setTerminalId] = useState(terminals[0]?.id ?? '');
  const [name, setName] = useState(device?.name ?? '');
  const [config, setConfig] = useState(() => {
    const base = device?.config ?? DEFAULT_CONFIG;
    return {
      agent_port: base.agent_port,
      printer: { ...base.printer },
      drawer: { ...base.drawer },
      scale: { ...base.scale },
      card_terminals: (base.card_terminals ?? []).map((t) => ({ ...t })),
      card: { ...DEFAULT_CONFIG.card, ...(base.card ?? {}) },
    };
  });
  const setTerminal = (index: number, patch: Partial<CardTerminalConfig>) =>
    setConfig((c) => ({ ...c, card_terminals: c.card_terminals.map((t, i) => (i === index ? { ...t, ...patch } : t)) }));
  const [busy, setBusy] = useState(false);
  const printer = config.printer;
  const set = <K extends 'printer' | 'drawer' | 'scale' | 'card'>(key: K, patch: Partial<(typeof config)[K]>) => setConfig((c) => ({ ...c, [key]: { ...c[key], ...patch } }));

  async function save() {
    setBusy(true);
    // Sin ticketera directa no hay cajón (se abre por la ticketera): la sección se oculta y se desactiva.
    const payload = config.printer.mode === 'browser' ? { ...config, drawer: { ...config.drawer, enabled: false } } : config;
    try {
      if (device) {
        await api.patch(`/api/pos/devices/${device.id}`, { name, config: payload });
        onSaved(null);
      } else {
        const r = await api.post<{ pairing_code: string; pairing_expires_at: string }>('/api/pos/devices', { terminal_id: terminalId, name: name || undefined, config: payload });
        onSaved({ code: r.pairing_code, expires: r.pairing_expires_at, terminal: terminals.find((t) => t.id === terminalId)?.code ?? '' });
      }
    } catch (error) {
      toast(message(error, 'No se pudo guardar.'), 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      size="wide"
      onClose={onClose}
      dismissible={!busy}
      title={device ? `Configurar ${device.name}` : 'Nuevo agente de hardware'}
      description={device ? `Caja ${device.terminal_code} · ${device.branch_name}` : 'Al guardar recibes el código para vincular el agente instalado en la PC de la caja.'}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancelar</Button>
          <Button onClick={() => void save()} loading={busy} disabled={!device && !terminalId}>{device ? 'Guardar' : 'Crear y ver el código'}</Button>
        </>
      }
    >
      <div className={styles.stack}>
        <div className={styles.formGrid}>
          {!device && (
            <Field label="Caja" required hint={terminals.length ? undefined : 'Todas las cajas activas ya tienen agente.'}>
              <Select value={terminalId} onChange={(e) => setTerminalId(e.target.value)}>
                {terminals.map((t) => (
                  <option key={t.id} value={t.id}>{t.code} · {t.name} ({t.branch_name})</option>
                ))}
              </Select>
            </Field>
          )}
          <Field label="Nombre" hint="Para reconocerlo, ej. «PC caja 1».">
            <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Agente de la caja" />
          </Field>
          <Field label="Puerto del agente" hint="Normalmente 17800. Cambiarlo exige reiniciar el agente.">
            <Input type="number" min={1024} max={65535} value={config.agent_port} onChange={(e) => setConfig((c) => ({ ...c, agent_port: Number(e.target.value) }))} />
          </Field>
        </div>

        <h3 className={styles.sectionTitle}>Ticketera</h3>
        <p className={styles.muted}>El ancho del papel y las copias se configuran en la caja (Cajeros y cajas).</p>
        <div className={styles.formGrid}>
          <Field label="Cómo se conecta">
            <Select value={printer.mode} onChange={(e) => set('printer', { mode: e.target.value as DeviceConfig['printer']['mode'] })}>
              {Object.entries(PRINTER_LABELS).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </Select>
          </Field>
          {printer.mode === 'network' && (
            <>
              <Field label="IP de la ticketera" required>
                <Input value={printer.host} onChange={(e) => set('printer', { host: e.target.value.trim() })} placeholder="192.168.1.50" />
              </Field>
              <Field label="Puerto">
                <Input type="number" value={printer.port} onChange={(e) => set('printer', { port: Number(e.target.value) })} />
              </Field>
            </>
          )}
          {printer.mode === 'windows' && (
            <Field label="Ruta compartida" required hint="Comparte la impresora en Windows con el driver «Generic / Text Only».">
              <Input value={printer.share} onChange={(e) => set('printer', { share: e.target.value.trim() })} placeholder="\\CAJA1\Ticketera" />
            </Field>
          )}
          {printer.mode === 'device' && (
            <Field label="Puerto" required>
              <Input value={printer.path} onChange={(e) => set('printer', { path: e.target.value.trim() })} placeholder="COM3, LPT1 o /dev/usb/lp0" />
            </Field>
          )}
          {printer.mode !== 'browser' && (
            <Field label="Cortar el papel">
              <Select value={printer.cut ? 'yes' : 'no'} onChange={(e) => set('printer', { cut: e.target.value === 'yes' })}>
                <option value="yes">Sí</option>
                <option value="no">No (la ticketera no tiene cortador)</option>
              </Select>
            </Field>
          )}
        </div>

        <h3 className={styles.sectionTitle}>Cajón de dinero</h3>
        {printer.mode === 'browser' ? (
          <p className={styles.muted}>El cajón se abre por la ticketera: primero configura una ticketera directa.</p>
        ) : (
          <div className={styles.formGrid}>
            <Field label="Cajón conectado a la ticketera">
              <Select value={config.drawer.enabled ? 'yes' : 'no'} onChange={(e) => set('drawer', { enabled: e.target.value === 'yes' })}>
                <option value="yes">Sí</option>
                <option value="no">No</option>
              </Select>
            </Field>
            {config.drawer.enabled && (
              <>
                <Field label="Abrir solo al cobrar en efectivo">
                  <Select value={config.drawer.open_on_cash ? 'yes' : 'no'} onChange={(e) => set('drawer', { open_on_cash: e.target.value === 'yes' })}>
                    <option value="yes">Sí</option>
                    <option value="no">No (solo manual, con motivo)</option>
                  </Select>
                </Field>
                <Field label="Conector" hint="Si no abre, prueba el otro.">
                  <Select value={String(config.drawer.pin)} onChange={(e) => set('drawer', { pin: e.target.value === '1' ? 1 : 0 })}>
                    <option value="0">Pin 2 (normal)</option>
                    <option value="1">Pin 5</option>
                  </Select>
                </Field>
              </>
            )}
          </div>
        )}

        <h3 className={styles.sectionTitle}>Balanza</h3>
        <div className={styles.formGrid}>
          <Field label="Balanza conectada" hint="En la PC de la caja: «npm install serialport» en la carpeta del agente.">
            <Select value={config.scale.enabled ? 'yes' : 'no'} onChange={(e) => set('scale', { enabled: e.target.value === 'yes' })}>
              <option value="no">No</option>
              <option value="yes">Sí, por puerto serie</option>
            </Select>
          </Field>
          {config.scale.enabled && (
            <>
              <Field label="Puerto" required>
                <Input value={config.scale.port} onChange={(e) => set('scale', { port: e.target.value.trim() })} placeholder="COM4 o /dev/ttyUSB0" />
              </Field>
              <Field label="Velocidad">
                <Select value={String(config.scale.baud)} onChange={(e) => set('scale', { baud: Number(e.target.value) })}>
                  {[1200, 2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => (
                    <option key={b} value={b}>{b}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Pedido de peso" hint="Según el manual de la balanza.">
                <Select value={config.scale.request} onChange={(e) => set('scale', { request: e.target.value as DeviceConfig['scale']['request'] })}>
                  <option value="none">Ninguno (manda el peso continuo)</option>
                  <option value="W">W</option>
                  <option value="P">P</option>
                  <option value="ENQ">ENQ</option>
                </Select>
              </Field>
              <Field label="Unidad que manda">
                <Select value={config.scale.unit} onChange={(e) => set('scale', { unit: e.target.value as DeviceConfig['scale']['unit'] })}>
                  <option value="kg">Kilos</option>
                  <option value="lb">Libras</option>
                  <option value="g">Gramos</option>
                </Select>
              </Field>
            </>
          )}
        </div>

        <h3 className={styles.sectionTitle}>Datáfonos (tarjetas)</h3>
        <p className={styles.muted}>
          El cajero cobra y el cliente pasa la tarjeta: el datáfono responde solo y la caja guarda autorización, lote, marca y últimos 4 dígitos.
          Puede haber uno de Datafast y otro de Medianet en la misma caja. El código de comercio (MID) y de terminal (TID) los da el adquirente.
        </p>
        {config.card_terminals.map((t, i) => (
          <div key={i} className={styles.cardTerminal}>
            <div className={styles.formGrid}>
              <Field label="Proveedor">
                <Input value={CARD_PROVIDERS[t.provider]} readOnly aria-readonly="true" />
              </Field>
              <Field label="Nombre en la caja" hint="Lo ve el cajero al elegir el datáfono.">
                <Input value={t.label} maxLength={60} onChange={(e) => setTerminal(i, { label: e.target.value })} />
              </Field>
              <Field label="Clave" hint="Corta y fija (DF1, MN1).">
                <Input value={t.key} maxLength={20} onChange={(e) => setTerminal(i, { key: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, '') })} />
              </Field>
              <Field label="Activo">
                <Select value={t.enabled ? 'yes' : 'no'} onChange={(e) => setTerminal(i, { enabled: e.target.value === 'yes' })}>
                  <option value="yes">Sí</option>
                  <option value="no">No</option>
                </Select>
              </Field>
              {t.provider !== 'simulator' && (
                <>
                  <Field label="Ambiente">
                    <Select value={t.environment} onChange={(e) => setTerminal(i, { environment: e.target.value === 'production' ? 'production' : 'test' })}>
                      <option value="test">Pruebas (certificación)</option>
                      <option value="production">Producción</option>
                    </Select>
                  </Field>
                  <Field label="Conexión">
                    <Select value={t.connection} onChange={(e) => setTerminal(i, { connection: e.target.value as CardTerminalConfig['connection'] })}>
                      <option value="serial">Puerto serie</option>
                      <option value="usb">USB (puerto COM virtual)</option>
                      <option value="lan">Red (IP)</option>
                    </Select>
                  </Field>
                  {t.connection === 'lan' ? (
                    <>
                      <Field label="IP del datáfono" required>
                        <Input value={t.host} onChange={(e) => setTerminal(i, { host: e.target.value.trim() })} placeholder="192.168.1.60" />
                      </Field>
                      <Field label="Puerto de red" required>
                        <Input type="number" value={t.tcp_port || ''} onChange={(e) => setTerminal(i, { tcp_port: Number(e.target.value) })} />
                      </Field>
                    </>
                  ) : (
                    <Field label="Puerto" required>
                      <Input value={t.port} onChange={(e) => setTerminal(i, { port: e.target.value.trim() })} placeholder="COM5 o /dev/ttyACM0" />
                    </Field>
                  )}
                  <Field label="Código de comercio (MID)">
                    <Input value={t.merchant_code} maxLength={30} onChange={(e) => setTerminal(i, { merchant_code: e.target.value.trim() })} />
                  </Field>
                  <Field label="Código de terminal (TID)" required>
                    <Input value={t.terminal_code} maxLength={30} onChange={(e) => setTerminal(i, { terminal_code: e.target.value.trim() })} />
                  </Field>
                </>
              )}
            </div>
            {t.provider !== 'simulator' && (
              <p className={styles.muted}>
                La conexión con {CARD_PROVIDERS[t.provider]} se completa con el protocolo técnico que entrega el adquirente; hasta entonces este datáfono responde
                «no integrado» y la caja usa el registro manual con supervisor.
              </p>
            )}
            <Button variant="ghost" size="sm" onClick={() => setConfig((c) => ({ ...c, card_terminals: c.card_terminals.filter((_, j) => j !== i) }))}>
              Quitar este datáfono
            </Button>
          </div>
        ))}
        {config.card_terminals.length < 3 && (
          <div className={styles.cardActions}>
            {(['datafast', 'medianet', 'simulator'] as const).map((p) => (
              <Button key={p} variant="secondary" size="sm" icon={<Plus size={14} />} onClick={() => setConfig((c) => ({ ...c, card_terminals: [...c.card_terminals, newCardTerminal(p, c.card_terminals)] }))}>
                {CARD_PROVIDERS[p]}
              </Button>
            ))}
          </div>
        )}
        {config.card_terminals.length > 0 && (
          <div className={styles.formGrid}>
            <Field label="Si el datáfono no funciona" hint="Contingencia: el cajero copia el voucher de otro datáfono.">
              <Select value={config.card.allow_manual ? 'yes' : 'no'} onChange={(e) => set('card', { allow_manual: e.target.value === 'yes' })}>
                <option value="yes">Registro manual con clave de supervisor</option>
                <option value="no">No permitir tarjetas sin el datáfono</option>
              </Select>
            </Field>
            <Field label="Copia del voucher para el comercio">
              <Select value={config.card.merchant_copy} onChange={(e) => set('card', { merchant_copy: e.target.value as DeviceConfig['card']['merchant_copy'] })}>
                <option value="signature">Solo cuando el cliente firma</option>
                <option value="always">Siempre</option>
                <option value="never">Nunca</option>
              </Select>
            </Field>
          </div>
        )}
      </div>
    </Dialog>
  );
}

interface CardIntentRow {
  id: string;
  kind: 'sale' | 'void';
  status: string;
  amount: number;
  card_terminal_label: string;
  provider: string;
  environment: string;
  months: number;
  response_message: string | null;
  authorization_code: string | null;
  reference: string | null;
  batch: string | null;
  card_brand: string | null;
  card_last4: string | null;
  reversal_reason: string | null;
  created_at: string;
  sale_number: string | null;
  terminal_code: string;
  cashier_name: string | null;
  orphan: boolean;
}

interface ManualCardRow {
  id: string;
  amount: number;
  card_brand: string | null;
  card_last4: string | null;
  authorization_code: string | null;
  manual_reason: string | null;
  payment_date: string;
  sale_number: string;
  terminal_code: string | null;
  cashier_name: string | null;
  supervisor_name: string | null;
}

const CARD_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  approved: { label: 'Aprobada', tone: 'success' },
  declined: { label: 'Rechazada', tone: 'danger' },
  cancelled: { label: 'Cancelada', tone: 'neutral' },
  error: { label: 'Error', tone: 'danger' },
  unknown: { label: 'Sin confirmar', tone: 'warning' },
  pending: { label: 'En curso', tone: 'warning' },
  reversed: { label: 'Reversada', tone: 'neutral' },
  voided: { label: 'Anulada', tone: 'neutral' },
};

/** Cobros en el datáfono y tarjetas registradas a mano (D67). */
function CardPayments() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [status, setStatus] = useState('');
  const report = useApiQuery<{ intents: CardIntentRow[]; manual: ManualCardRow[] }>(`/api/pos/card/report?from=${from}&to=${to}${status ? `&status=${status}` : ''}`, { staleTime: 0 });
  const intents = report.data?.intents ?? [];
  const orphans = intents.filter((i) => i.orphan).length;
  const columns: Column<CardIntentRow>[] = [
    { key: 'created_at', header: 'Fecha', sortValue: (i) => i.created_at, render: (i) => formatDateTime(i.created_at) },
    { key: 'terminal', header: 'Caja', render: (i) => <span>{i.terminal_code}<span className={styles.muted}>{i.card_terminal_label}{i.provider === 'simulator' ? ' · simulador' : i.environment === 'test' ? ' · pruebas' : ''}</span></span> },
    { key: 'kind', header: 'Operación', render: (i) => (i.kind === 'void' ? 'Anulación' : i.months ? `Cobro diferido ${i.months} m` : 'Cobro') },
    {
      key: 'status',
      header: 'Estado',
      render: (i) => (
        <span>
          <Badge tone={i.orphan ? 'warning' : CARD_STATUS[i.status]?.tone ?? 'neutral'}>{i.orphan ? 'Aprobada sin venta' : CARD_STATUS[i.status]?.label ?? i.status}</Badge>
          {i.response_message && i.status !== 'approved' && <span className={styles.muted}>{i.response_message}</span>}
          {i.reversal_reason && <span className={styles.muted}>{i.reversal_reason}</span>}
        </span>
      ),
    },
    { key: 'card', header: 'Tarjeta', render: (i) => (i.card_last4 ? `${i.card_brand ?? ''} ****${i.card_last4}` : '—') },
    { key: 'auth', header: 'Aut. · Ref. · Lote', render: (i) => [i.authorization_code, i.reference, i.batch].filter(Boolean).join(' · ') || '—' },
    { key: 'sale', header: 'Venta', render: (i) => i.sale_number ?? '—' },
    { key: 'cashier', header: 'Cajero', render: (i) => i.cashier_name ?? '—' },
    { key: 'amount', header: 'Monto', align: 'right', sortValue: (i) => i.amount, render: (i) => `$${i.amount.toFixed(2)}` },
  ];
  const manualColumns: Column<ManualCardRow>[] = [
    { key: 'payment_date', header: 'Fecha', render: (m) => formatDateTime(m.payment_date) },
    { key: 'sale', header: 'Venta', render: (m) => <span>{m.sale_number}<span className={styles.muted}>{m.terminal_code ?? ''}</span></span> },
    { key: 'card', header: 'Tarjeta', render: (m) => [m.card_brand, m.card_last4 && `****${m.card_last4}`, m.authorization_code && `aut. ${m.authorization_code}`].filter(Boolean).join(' · ') || '—' },
    { key: 'reason', header: 'Motivo', render: (m) => m.manual_reason ?? '—' },
    { key: 'who', header: 'Cajero · autorizó', render: (m) => `${m.cashier_name ?? '—'} · ${m.supervisor_name ?? '—'}` },
    { key: 'amount', header: 'Monto', align: 'right', render: (m) => `$${m.amount.toFixed(2)}` },
  ];
  return (
    <div className={styles.stack}>
      <h3 className={styles.sectionTitle}>Cobros con tarjeta en el datáfono</h3>
      <div className={styles.formGrid}>
        <Field label="Desde"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field label="Hasta"><Input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <Field label="Estado">
          <Select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Todos</option>
            <option value="approved">Aprobadas</option>
            <option value="orphan">Aprobadas sin venta</option>
            <option value="declined">Rechazadas</option>
            <option value="cancelled">Canceladas</option>
            <option value="unknown">Sin confirmar</option>
            <option value="error">Con error</option>
            <option value="voided">Anuladas</option>
            <option value="reversed">Reversadas</option>
          </Select>
        </Field>
      </div>
      {orphans > 0 && (
        <p className={styles.error}>
          {orphans === 1 ? 'Hay un cobro aprobado' : `Hay ${orphans} cobros aprobados`} en el datáfono sin venta registrada: revisa si hay que anularlo desde la caja.
        </p>
      )}
      {report.error && <p className={styles.error}>{report.error.message}</p>}
      <DataTable caption="Cobros en el datáfono" columns={columns} rows={intents} getRowKey={(i) => i.id} loading={report.loading} emptyTitle="Sin cobros en el datáfono" emptyDescription="No hay cobros con tarjeta integrada en estas fechas." />
      {(report.data?.manual.length ?? 0) > 0 && (
        <>
          <h3 className={styles.sectionTitle}>Tarjetas registradas a mano (contingencia)</h3>
          <DataTable caption="Tarjetas registradas a mano" columns={manualColumns} rows={report.data?.manual ?? []} getRowKey={(m) => m.id} emptyTitle="Ninguna" />
        </>
      )}
    </div>
  );
}

function DrawerEvents() {
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(today());
  const [kind, setKind] = useState('');
  const events = useApiQuery<DrawerEvent[]>(`/api/pos/devices/drawer-events?from=${from}&to=${to}${kind ? `&kind=${kind}` : ''}`, { staleTime: 0 });
  const manual = (events.data ?? []).filter((e) => e.kind === 'manual').length;
  const columns: Column<DrawerEvent>[] = [
    { key: 'created_at', header: 'Fecha', sortValue: (e) => e.created_at, render: (e) => formatDateTime(e.created_at) },
    { key: 'terminal', header: 'Caja', render: (e) => [e.terminal_code, e.branch_name].filter(Boolean).join(' · ') || '—' },
    { key: 'user', header: 'Cajero', render: (e) => e.user_name ?? '—' },
    {
      key: 'kind',
      header: 'Motivo',
      render: (e) => (e.kind === 'sale' ? `Venta en efectivo${e.sale_number ? ` ${e.sale_number}` : ''}` : <strong>Manual: {e.reason}</strong>),
    },
    { key: 'opened', header: 'Resultado', render: (e) => (e.opened ? <Badge tone="success">Abrió</Badge> : <Badge tone="danger">No abrió</Badge>) },
  ];
  return (
    <>
      <h3 className={styles.sectionTitle}>Aperturas del cajón</h3>
      <div className={styles.filters}>
        <Field label="Desde">
          <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="Hasta">
          <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <Field label="Tipo">
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">Todas</option>
            <option value="manual">Manuales (sin venta)</option>
            <option value="sale">Por venta en efectivo</option>
          </Select>
        </Field>
      </div>
      {events.data && <p className={styles.muted}>{events.data.length} aperturas · {manual} manuales</p>}
      {events.error && <p className={styles.error}>{events.error.message}</p>}
      <DataTable caption="Aperturas del cajón" columns={columns} rows={events.data ?? []} getRowKey={(e) => e.id} loading={events.loading} emptyTitle="Sin aperturas en estas fechas" />
    </>
  );
}
