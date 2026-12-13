'use client';

import { useRef, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button, Dialog, Field, Input, Select, Skeleton, Textarea, useFeedback } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { useApiQuery } from '@/lib/api/query';
import { formatMoney } from '@/lib/format';
import {
  cents,
  DENOMINATIONS,
  MOVEMENT_LABELS,
  posApi,
  type AdvanceReceipt,
  type ConfiguredPaymentMethod,
  type MovementType,
  type PosCustomer,
  type SessionReport,
} from '../pos-api';
import { openDrawer } from '../hardware';
import { AttachmentPicker, detailsPayload, detailsProblem, emptyDetails, PaymentDetailsFields } from './PaymentFields';
import { AdvanceView, PrintArea, PrintButton, ReportView } from './Printable';
import styles from '../register.module.css';

/*
 * Caja y turnos (D52): movimientos con motivo y respaldo, arqueos parciales, incidencias,
 * cierre con justificación (y supervisor si la diferencia es grande), relevo de cajero y anticipos.
 */

const message = (error: unknown, fallback: string) => (error instanceof ApiError ? error.message : fallback);

/* ─── Conteo por denominación ─────────────────────────────────────────────── */

/** Cantidades escritas → desglose válido y total exacto en centavos. */
export function readCounts(counts: Record<string, string>) {
  const detail: Record<string, number> = {};
  let invalid = false;
  for (const denomination of DENOMINATIONS) {
    const raw = (counts[denomination] ?? '').trim();
    if (!raw) continue;
    const quantity = Number(raw);
    if (!Number.isInteger(quantity) || quantity < 0) invalid = true;
    else if (quantity > 0) detail[denomination] = quantity;
  }
  const total = Object.entries(detail).reduce((sum, [d, q]) => sum + Math.round(Number(d) * 100) * q, 0) / 100;
  return { detail, total, invalid };
}

export function DenominationGrid({ counts, onChange }: { counts: Record<string, string>; onChange: (counts: Record<string, string>) => void }) {
  return (
    <div className={styles.denominations}>
      {DENOMINATIONS.map((denomination) => (
        <label key={denomination} className={styles.denomination}>
          {formatMoney(Number(denomination))}
          <input
            inputMode="numeric"
            value={counts[denomination] ?? ''}
            onChange={(e) => onChange({ ...counts, [denomination]: e.target.value })}
            placeholder="0"
            aria-label={`Cantidad de ${formatMoney(Number(denomination))}`}
          />
        </label>
      ))}
    </div>
  );
}

/** Usuario y clave de un supervisor para autorizar una acción; devuelve el id de la autorización. */
function SupervisorFields({
  action,
  label,
  authorized,
  onAuthorized,
}: {
  action: 'payout' | 'difference';
  label: string;
  authorized: string | null;
  onAuthorized: (id: string, name: string) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function authorize() {
    if (!username.trim() || !password) return;
    setBusy(true);
    setError(null);
    try {
      const auth = await posApi.authorize({ username: username.trim(), password, action });
      onAuthorized(auth.authorization_id, auth.supervisor_name);
    } catch (err) {
      setError(message(err, 'No se pudo autorizar.'));
    } finally {
      setPassword('');
      setBusy(false);
    }
  }

  if (authorized) {
    return (
      <p className={styles.hint}>
        <ShieldCheck size={14} aria-hidden="true" /> Autorizado por {authorized}.
      </p>
    );
  }
  return (
    <div className={styles.deliveryBox}>
      <strong>{label}</strong>
      <div className={styles.deliveryFields}>
        <Field label="Usuario del supervisor">
          <Input autoComplete="off" value={username} onChange={(e) => setUsername(e.target.value)} />
        </Field>
        <Field label="Clave">
          <Input type="password" autoComplete="off" value={password} onChange={(e) => setPassword(e.target.value)} />
        </Field>
      </div>
      <Button size="sm" variant="secondary" icon={<ShieldCheck size={14} />} loading={busy} disabled={!username.trim() || !password} onClick={() => void authorize()}>
        Autorizar
      </Button>
      {error && <p className={styles.error}>{error}</p>}
    </div>
  );
}

/* ─── Movimientos ─────────────────────────────────────────────────────────── */

const MOVEMENT_HELP: Record<MovementType, string> = {
  withdrawal: 'Sacas efectivo de la gaveta para guardarlo (bóveda, depósito al banco).',
  expense: 'Compra pequeña pagada con la caja: fundas, agua, transporte…',
  payout: 'Pago a un proveedor o a una persona con dinero de la caja. Lo autoriza un supervisor.',
  cash_in: 'Entra dinero a la gaveta: cambio adicional, reposición del fondo…',
  cash_out: 'Otra salida de efectivo que no es retiro, gasto ni pago.',
};

/** Ingreso, egreso, retiro parcial, gasto menor o pago autorizado; con motivo, referencia y comprobante. */
export function MovementDialog({ sessionId, canSupervise, onClose }: { sessionId: string; canSupervise: boolean; onClose: () => void }) {
  const { toast } = useFeedback();
  const [type, setType] = useState<MovementType>('withdrawal');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [reference, setReference] = useState('');
  const [attachment, setAttachment] = useState<{ id: string | null; name: string | null }>({ id: null, name: null });
  const [auth, setAuth] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const value = Number(amount.replace(',', '.'));
  const needsAuth = type === 'payout' && !canSupervise && !auth;
  const valid = amount.trim() !== '' && Number.isFinite(value) && value > 0 && reason.trim().length > 0 && !needsAuth;

  async function save() {
    if (!valid) return;
    setSaving(true);
    setError(null);
    try {
      await posApi.addMovement(sessionId, {
        movement_type: type,
        amount: cents(value),
        reason: reason.trim(),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        ...(attachment.id ? { attachment_id: attachment.id } : {}),
        ...(auth && type === 'payout' ? { authorization_id: auth.id } : {}),
      });
      toast(`${MOVEMENT_LABELS[type]} de ${formatMoney(value)} registrado.`, 'success');
      onClose();
    } catch (err) {
      setError(message(err, 'No se pudo registrar el movimiento.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Movimiento de efectivo"
      description="Queda con tu usuario, la hora y el motivo; aparece en los reportes X y Z."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>
            Cancelar
          </Button>
          <Button onClick={save} loading={saving} disabled={!valid}>
            Registrar
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <div className={styles.grid2}>
          <Field label="Tipo" hint={MOVEMENT_HELP[type]}>
            <Select value={type} onChange={(e) => setType(e.target.value as MovementType)}>
              <option value="withdrawal">Retiro parcial</option>
              <option value="expense">Gasto menor</option>
              <option value="payout">Pago autorizado</option>
              <option value="cash_in">Ingreso de efectivo</option>
              <option value="cash_out">Otro egreso</option>
            </Select>
          </Field>
          <Field label="Importe (USD)" required>
            <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} data-autofocus />
          </Field>
        </div>
        <Field label="Motivo" required>
          <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} placeholder={type === 'withdrawal' ? 'Ej.: retiro a bóveda' : type === 'expense' ? 'Ej.: compra de fundas' : type === 'payout' ? 'Ej.: pago a transportista' : 'Ej.: cambio adicional'} />
        </Field>
        <div className={styles.grid2}>
          <Field label="Referencia (opcional)">
            <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} placeholder="N.º de factura, recibo o depósito" />
          </Field>
          <AttachmentPicker label="Respaldo (foto o PDF, opcional)" value={attachment.id} name={attachment.name} onChange={(id, name) => setAttachment({ id, name })} />
        </div>
        {type === 'payout' && !canSupervise && (
          <SupervisorFields action="payout" label="Un pago con dinero de la caja lo autoriza un supervisor" authorized={auth?.name ?? null} onAuthorized={(id, name) => setAuth({ id, name })} />
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/* ─── Arqueo parcial ──────────────────────────────────────────────────────── */

/** Conteo a mitad del turno: muestra la diferencia de ese momento y la caja sigue abierta. */
export function PartialCountDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ expected_cash: number; counted_cash: number; difference: number } | null>(null);
  const { detail, total, invalid } = readCounts(counts);

  async function save() {
    if (invalid || saving) return;
    setSaving(true);
    setError(null);
    try {
      setResult(await posApi.partialCount(sessionId, { count_detail: detail, ...(notes.trim() ? { notes: notes.trim() } : {}) }));
    } catch (err) {
      setError(message(err, 'No se pudo registrar el arqueo.'));
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    const d = result.difference;
    return (
      <Dialog open onClose={onClose} title="Arqueo registrado" footer={<Button onClick={onClose} data-autofocus>Seguir vendiendo</Button>}>
        <div className={styles.stack}>
          <div className={styles.grid2}>
            <div className={styles.status}><span>Contado</span><span>{formatMoney(result.counted_cash)}</span></div>
            <div className={styles.status}><span>Esperado</span><span>{formatMoney(result.expected_cash)}</span></div>
          </div>
          <div className={[styles.status, d === 0 ? styles.statusOk : styles.statusDanger].join(' ')} role="status">
            <span>{d === 0 ? 'La caja cuadra' : d > 0 ? 'Sobrante' : 'Faltante'}</span>
            <span className={styles.bigAmount}>{formatMoney(Math.abs(d))}</span>
          </div>
          <p className={styles.hint}>Queda en el reporte del turno. La caja sigue abierta.</p>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      size="wide"
      title="Arqueo parcial"
      description="Cuenta el efectivo sin cerrar la caja. El sistema no te muestra el esperado hasta que registras el conteo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => void save()} loading={saving} disabled={invalid}>Registrar arqueo</Button>
        </>
      }
    >
      <div className={styles.stack}>
        <DenominationGrid counts={counts} onChange={setCounts} />
        {invalid && <p className={styles.error}>Las cantidades deben ser números enteros.</p>}
        <div className={styles.status}><span>Contado</span><span>{formatMoney(total)}</span></div>
        <Field label="Notas (opcional)">
          <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} />
        </Field>
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}

/* ─── Cajón (D62) ─────────────────────────────────────────────────────────── */

/** Abre el cajón sin venta: pide el motivo y queda registrado (Cajas → Dispositivos → Aperturas). */
export function DrawerDialog({ onClose }: { onClose: () => void }) {
  const { toast } = useFeedback();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function open() {
    if (reason.trim().length < 3) return;
    setSaving(true);
    setError(null);
    try {
      await openDrawer({ kind: 'manual', reason: reason.trim() });
      toast('Cajón abierto. Quedó registrado.', 'success');
      onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Abrir cajón"
      description="Sin venta: queda registrado con tu nombre, la hora y el motivo."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => void open()} loading={saving} disabled={reason.trim().length < 3}>Abrir cajón</Button>
        </>
      }
    >
      <Field label="Motivo" required>
        <Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="Cambio de billete, retiro, revisión…" data-autofocus onKeyDown={(e) => e.key === 'Enter' && void open()} />
      </Field>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </Dialog>
  );
}

/* ─── Incidencias ─────────────────────────────────────────────────────────── */

/** Bitácora del turno: algo que pasó en la caja y debe quedar escrito. */
export function IncidentDialog({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  const { toast } = useFeedback();
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function save() {
    if (!description.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await posApi.incident(sessionId, description.trim());
      toast('Incidencia registrada.', 'success');
      onClose();
    } catch (err) {
      setError(message(err, 'No se pudo registrar la incidencia.'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      title="Registrar incidencia"
      description="Billete falso, falla del datáfono, sin luz, reclamo de un cliente… Queda en el reporte del turno."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!description.trim()}>Registrar</Button>
        </>
      }
    >
      <Field label="¿Qué pasó?" required>
        <Textarea rows={3} value={description} onChange={(e) => setDescription(e.target.value)} maxLength={1000} data-autofocus />
      </Field>
      {error && <p className={styles.error} role="alert">{error}</p>}
    </Dialog>
  );
}

/* ─── Cierre ──────────────────────────────────────────────────────────────── */

/**
 * Cierre de caja: conteo por denominación, diferencia contra lo esperado, justificación siempre que
 * no cuadre y aprobación de un supervisor si pasa el monto que fijó el admin. Opcional: relevo,
 * el efectivo contado queda como fondo del cajero que entra.
 */
export function CloseSessionDialog({
  sessionId,
  canSupervise,
  onCancel,
  onClosed,
}: {
  sessionId: string;
  canSupervise: boolean;
  onCancel: () => void;
  onClosed: () => void;
}) {
  const report = useApiQuery<SessionReport>(`/api/pos/sessions/${sessionId}/report`, { staleTime: 0 });
  const settings = useApiQuery<{ difference_approval_amount?: number }>('/api/pos/settings');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');
  const [handover, setHandover] = useState(false);
  const [handoverTo, setHandoverTo] = useState('');
  const candidates = useApiQuery<Array<{ user_id: string; full_name: string }>>(handover ? '/api/pos/sessions/handover-candidates' : null);
  const [auth, setAuth] = useState<{ id: string; name: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [zReport, setZReport] = useState<SessionReport | null>(null);
  // Cuadre por forma de pago (D59): lo que dice el datáfono, la app o los comprobantes de cada una.
  const [declared, setDeclared] = useState<Record<string, string>>({});

  const { detail, total: counted, invalid } = readCounts(counts);
  const expected = report.data?.cash.expected ?? null;
  const difference = expected === null ? null : cents(counted - expected);
  const toDeclare = (report.data?.methods ?? []).filter((m) => m.reconcile && (m.operations > 0 || m.expected !== 0));
  const otherMethods = (report.data?.methods ?? []).filter((m) => !toDeclare.includes(m) && (m.operations > 0 || m.expected !== 0));
  const declaredValue = (id: string) => {
    const raw = (declared[id] ?? '').trim();
    if (!raw) return null;
    const value = Number(raw.replace(',', '.'));
    return Number.isFinite(value) && value >= 0 ? cents(value) : NaN;
  };
  const methodDiffs = toDeclare.map((m) => {
    const value = declaredValue(m.payment_method_id);
    return { method: m, value, diff: value === null || Number.isNaN(value) ? null : cents(value - m.expected) };
  });
  const missingDeclared = methodDiffs.some((d) => d.value === null);
  const invalidDeclared = methodDiffs.some((d) => d.value !== null && Number.isNaN(d.value));
  const anyMethodGap = methodDiffs.some((d) => d.diff !== null && d.diff !== 0);
  const largest = Math.max(Math.abs(difference ?? 0), ...methodDiffs.map((d) => Math.abs(d.diff ?? 0)));
  const limit = settings.data?.difference_approval_amount ?? 5;
  const needsNotes = ((difference !== null && difference !== 0) || anyMethodGap) && !notes.trim();
  const bigDifference = largest > limit + 0.001;
  const needsApproval = bigDifference && !canSupervise && !auth;
  const needsHandover = handover && !handoverTo;
  const cash = report.data?.cash;

  async function close() {
    if (invalid || needsNotes || needsApproval || needsHandover || missingDeclared || invalidDeclared || saving) return;
    setSaving(true);
    setError(null);
    try {
      setZReport(
        await posApi.close(sessionId, {
          count_detail: detail,
          ...(notes.trim() ? { notes: notes.trim() } : {}),
          ...(auth && bigDifference ? { difference_authorization_id: auth.id } : {}),
          ...(handover && handoverTo ? { handover_to: handoverTo } : {}),
          declared: Object.fromEntries(methodDiffs.map((d) => [d.method.payment_method_id, d.value])),
        }),
      );
    } catch (err) {
      setError(message(err, 'No se pudo cerrar la caja.'));
    } finally {
      setSaving(false);
    }
  }

  if (zReport) {
    return (
      <Dialog open onClose={onClosed} title={`Caja cerrada · Z N.º ${zReport.session.z_number}`} footer={<><PrintButton /><Button onClick={onClosed} data-autofocus>Terminar</Button></>}>
        {zReport.handover?.handover_to_name && (
          <p className={styles.notice}>Entrega {formatMoney(zReport.cash.counted ?? 0)} a {zReport.handover.handover_to_name}: al abrir su caja lo recibe como fondo.</p>
        )}
        <ReportView report={zReport} />
        <PrintArea>
          <ReportView report={zReport} />
        </PrintArea>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onCancel}
      dismissible={!saving}
      size="wide"
      title="Cerrar caja"
      description="Cuenta el efectivo de la gaveta por denominación. Después del cierre la sesión no se puede modificar."
      footer={
        <>
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            Cancelar
          </Button>
          <Button variant="danger" onClick={close} loading={saving} disabled={invalid || needsNotes || needsApproval || needsHandover || missingDeclared || invalidDeclared || !report.data}>
            Cerrar caja
          </Button>
        </>
      }
    >
      <form
        className={styles.stack}
        onSubmit={(event) => {
          event.preventDefault();
          void close();
        }}
      >
        <DenominationGrid counts={counts} onChange={setCounts} />
        {invalid && <p className={styles.error}>Las cantidades deben ser números enteros.</p>}
        {report.loading && <Skeleton height={80} />}
        {cash && (
          <div className={styles.rows}>
            <div className={styles.row}><span>Fondo inicial</span><span>{formatMoney(cash.opening_float)}</span></div>
            <div className={styles.row}><span>+ Ventas en efectivo</span><span>{formatMoney(cash.cash_sales)}</span></div>
            {(cash.collections ?? 0) > 0 && <div className={styles.row}><span>+ Cobros de deudas</span><span>{formatMoney(cash.collections!)}</span></div>}
            {(cash.advances ?? 0) > 0 && <div className={styles.row}><span>+ Anticipos</span><span>{formatMoney(cash.advances!)}</span></div>}
            {(cash.repairs ?? 0) > 0 && <div className={styles.row}><span>+ Servicio técnico</span><span>{formatMoney(cash.repairs!)}</span></div>}
            {(cash.other_in ?? 0) > 0 && <div className={styles.row}><span>+ Ingresos</span><span>{formatMoney(cash.other_in!)}</span></div>}
            {(cash.refunds ?? 0) > 0 && <div className={styles.row}><span>− Devoluciones</span><span>{formatMoney(cash.refunds!)}</span></div>}
            {(cash.other_out ?? 0) > 0 && <div className={styles.row}><span>− Egresos</span><span>{formatMoney(cash.other_out!)}</span></div>}
            {(cash.withdrawals ?? 0) > 0 && <div className={styles.row}><span>− Retiros parciales</span><span>{formatMoney(cash.withdrawals!)}</span></div>}
            {(cash.expenses ?? 0) > 0 && <div className={styles.row}><span>− Gastos menores</span><span>{formatMoney(cash.expenses!)}</span></div>}
            {(cash.payouts ?? 0) > 0 && <div className={styles.row}><span>− Pagos autorizados</span><span>{formatMoney(cash.payouts!)}</span></div>}
            {otherMethods.map((m) => (
              <div key={m.payment_method_id} className={styles.row}><span className={styles.hint}>Cobrado con {m.name} ({m.operations}) · no se cuadra en caja</span><span className={styles.hint}>{formatMoney(m.expected)}</span></div>
            ))}
          </div>
        )}
        <div className={styles.grid2}>
          <div className={styles.status}>
            <span>Contado</span>
            <span>{formatMoney(counted)}</span>
          </div>
          <div className={styles.status}>
            <span>Esperado</span>
            <span>{expected === null ? '…' : formatMoney(expected)}</span>
          </div>
        </div>
        {toDeclare.length > 0 && (
          <fieldset className={styles.declareBox}>
            <legend>Otras formas de pago: escribe el total del cierre del datáfono, la app o los comprobantes</legend>
            {methodDiffs.map(({ method, diff }) => (
              <div key={method.payment_method_id} className={styles.declareRow}>
                <Field label={`${method.name} (${method.operations} operación${method.operations === 1 ? '' : 'es'})`} hint={`El sistema registra ${formatMoney(method.expected)}`}>
                  <Input
                    inputMode="decimal"
                    value={declared[method.payment_method_id] ?? ''}
                    onChange={(e) => setDeclared((current) => ({ ...current, [method.payment_method_id]: e.target.value }))}
                    placeholder="0.00"
                  />
                </Field>
                <span className={diff === null ? styles.hint : diff === 0 ? styles.good : styles.bad}>
                  {diff === null ? 'Falta declarar' : diff === 0 ? 'Cuadra' : `${diff > 0 ? 'Sobra' : 'Falta'} ${formatMoney(Math.abs(diff))}`}
                </span>
              </div>
            ))}
            {invalidDeclared && <p className={styles.error}>Los totales deben ser montos válidos.</p>}
          </fieldset>
        )}
        {difference !== null && (
          <div className={[styles.status, difference === 0 ? styles.statusOk : styles.statusDanger].join(' ')} role="status">
            <span>{difference === 0 ? 'La caja cuadra' : difference > 0 ? 'Sobrante' : 'Faltante'}</span>
            <span className={styles.bigAmount}>{formatMoney(Math.abs(difference))}</span>
          </div>
        )}
        <Field
          label={difference || anyMethodGap ? 'Justificación de la diferencia' : 'Notas de cierre'}
          required={Boolean(difference) || anyMethodGap}
          hint={difference || anyMethodGap ? `Obligatoria cuando no cuadra. Si pasa de ${formatMoney(limit)}, además la aprueba un supervisor.` : undefined}
        >
          <Textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} />
        </Field>
        {bigDifference && !canSupervise && (
          <SupervisorFields
            action="difference"
            label={`La diferencia pasa de ${formatMoney(limit)}: la aprueba un supervisor`}
            authorized={auth?.name ?? null}
            onAuthorized={(id, name) => setAuth({ id, name })}
          />
        )}
        <div className={styles.deliveryBox}>
          <label className={styles.deliveryToggle}>
            <input type="checkbox" checked={handover} onChange={(e) => setHandover(e.target.checked)} />
            <span>
              <strong>Cambio de cajero (relevo)</strong>
              <small>Entregas el efectivo contado al cajero que entra; él lo recibe como fondo al abrir.</small>
            </span>
          </label>
          {handover && (
            <Field label="Cajero que recibe la caja" required>
              <Select value={handoverTo} onChange={(e) => setHandoverTo(e.target.value)}>
                <option value="">Elige…</option>
                {(candidates.data ?? []).map((c) => (
                  <option key={c.user_id} value={c.user_id}>{c.full_name}</option>
                ))}
              </Select>
            </Field>
          )}
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Dialog>
  );
}

/* ─── Anticipos ───────────────────────────────────────────────────────────── */

/**
 * Anticipo del cliente: paga sin llevarse nada todavía. Queda como saldo a favor que el cobro
 * ofrece en sus próximas compras. Se imprime un recibo interno.
 */
export function AdvanceDialog({ initialCustomer, onClose }: { initialCustomer: PosCustomer | null; onClose: () => void }) {
  const [customer, setCustomer] = useState<PosCustomer | null>(initialCustomer);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PosCustomer[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const methodsQuery = useApiQuery<{ methods: ConfiguredPaymentMethod[] }>('/api/payment-methods');
  const methods = (methodsQuery.data?.methods ?? []).filter((m) => m.kind !== 'credit_note' && m.kind !== 'other');
  const [methodId, setMethodId] = useState('');
  const method = methods.find((m) => m.id === methodId) ?? methods.find((m) => m.kind === 'cash') ?? methods[0];
  const [amount, setAmount] = useState('');
  const [received, setReceived] = useState('');
  const [notes, setNotes] = useState('');
  const [details, setDetails] = useState(emptyDetails);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [receipt, setReceipt] = useState<AdvanceReceipt | null>(null);

  function search(value: string) {
    setQuery(value);
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) return setResults([]);
    timer.current = setTimeout(async () => {
      try {
        setResults(await posApi.customers(value.trim()));
      } catch (err) {
        setError(message(err, 'No se pudo buscar clientes.'));
      }
    }, 250);
  }

  const value = Number(amount.replace(',', '.'));
  const receivedValue = received.trim() === '' ? value : Number(received.replace(',', '.'));
  const invalidAmount = !Number.isFinite(value) || value <= 0;
  const receivedTooLow = method?.kind === 'cash' && (!Number.isFinite(receivedValue) || receivedValue < value);
  const problem = method ? detailsProblem(method.kind, details, method.requires_reference) : null;
  const canSave = Boolean(customer && method) && !invalidAmount && !receivedTooLow && !problem && !saving;

  async function save() {
    if (!canSave || !customer || !method) return;
    setSaving(true);
    setError(null);
    try {
      setReceipt(
        await posApi.createAdvance({
          customer_id: customer.id,
          amount: cents(value),
          payment_method_id: method.id,
          ...(method.kind === 'cash' ? { tendered_amount: cents(receivedValue) } : detailsPayload(method.kind, details)),
          ...(notes.trim() ? { notes: notes.trim() } : {}),
        }),
      );
    } catch (err) {
      setError(message(err, 'No se pudo registrar el anticipo.'));
    } finally {
      setSaving(false);
    }
  }

  if (receipt) {
    return (
      <Dialog open onClose={onClose} title={`Anticipo ${receipt.advance_number}`} footer={<><PrintButton /><Button onClick={onClose} data-autofocus>Listo</Button></>}>
        <AdvanceView receipt={receipt} />
        <PrintArea>
          <AdvanceView receipt={receipt} />
        </PrintArea>
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      dismissible={!saving}
      size="wide"
      title="Anticipo del cliente"
      description="El cliente paga ahora y se lleva después. Queda como saldo a favor para sus próximas compras."
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={saving}>Cancelar</Button>
          <Button onClick={() => void save()} loading={saving} disabled={!canSave}>Registrar anticipo</Button>
        </>
      }
    >
      <div className={styles.stack}>
        {customer ? (
          <div className={styles.row}>
            <span><strong>{customer.name}</strong> · {customer.identification_number}</span>
            {!initialCustomer && <Button variant="ghost" size="sm" onClick={() => setCustomer(null)}>Cambiar</Button>}
          </div>
        ) : (
          <>
            <Field label="Cliente (nombre, cédula o RUC)">
              <Input value={query} onChange={(e) => search(e.target.value)} data-autofocus />
            </Field>
            <ul className={styles.list}>
              {results.map((c) => (
                <li key={c.id}>
                  <button type="button" className={styles.listItem} onClick={() => setCustomer(c)}>
                    <span>{c.name}</span>
                    <span className={styles.note}>{c.identification_number}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
        {customer && (
          <>
            <div className={styles.paymentLine}>
              <Field label="Forma de pago">
                <Select value={method?.id ?? ''} onChange={(e) => { setMethodId(e.target.value); setDetails(emptyDetails()); }}>
                  {methods.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </Select>
              </Field>
              <Field label="Valor del anticipo" required>
                <Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </Field>
              {method?.kind === 'cash' ? (
                <Field label="Recibido">
                  <Input inputMode="decimal" value={received} placeholder={Number.isFinite(value) ? value.toFixed(2) : ''} onChange={(e) => setReceived(e.target.value)} />
                </Field>
              ) : (
                <span className={styles.hint}>{problem ?? 'Datos completos'}</span>
              )}
            </div>
            {method && <PaymentDetailsFields kind={method.kind} requiresReference={method.requires_reference} value={details} onChange={(patch) => setDetails((d) => ({ ...d, ...patch }))} />}
            {method?.kind === 'cash' && !receivedTooLow && !invalidAmount && (
              <div className={`${styles.status} ${styles.statusOk}`} role="status">
                <span>Vuelto</span>
                <span className={styles.bigAmount}>{formatMoney(cents(receivedValue - value))}</span>
              </div>
            )}
            {receivedTooLow && !invalidAmount && <p className={styles.error}>El efectivo recibido no alcanza.</p>}
            <Field label="Nota (opcional)">
              <Input value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={300} placeholder="Ej.: separa 2 cajas de cerámica" />
            </Field>
          </>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
      </div>
    </Dialog>
  );
}
