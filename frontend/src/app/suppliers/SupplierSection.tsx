'use client';

import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Check, CircleAlert, Plus, ShieldCheck, Star, X } from 'lucide-react';
import Navbar from '../../components/Navbar';
import { useAuth } from '../../components/AuthProvider';

type Row = Record<string, any>;
const sectionCopy: Record<string, { title: string; description: string }> = {
  categories: {
    title: 'Categorías de proveedores',
    description:
      'Clasifica proveedores nacionales e internacionales dentro de jerarquías administradas por empresa.',
  },
  approvals: {
    title: 'Aprobaciones',
    description:
      'Revisa solicitudes con el tipo de proveedor y la versión de política aplicada al momento del envío.',
  },
  evaluation: {
    title: 'Evaluación y riesgos',
    description: 'Consulta evaluaciones de desempeño, niveles de riesgo e incidencias registradas.',
  },
  documents: {
    title: 'Documentación y vencimientos',
    description: 'Organiza documentos por proveedor y vigencia para anticipar vencimientos.',
  },
  analysis: {
    title: 'Análisis de proveedores',
    description: 'Explora desempeño, historial operativo y concentración de compras.',
  },
  settings: {
    title: 'Configuración de proveedores',
    description:
      'Administra políticas diferenciadas de aprobación, criterios de evaluación y parámetros.',
  },
};
const approvalLabel: Record<string, string> = {
  pending: 'Pendiente de aprobación',
  in_review: 'En revisión',
  observed: 'Observado',
  approved: 'Aprobado',
  rejected: 'Rechazado',
  cancelled: 'Cancelado',
};

export default function SupplierSection({ section }: { section: string }) {
  const { token, user } = useAuth();
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [type, setType] = useState<'national' | 'international'>('national');
  const [name, setName] = useState('');
  const [criticalCategory, setCriticalCategory] = useState(false);
  const [policyName, setPolicyName] = useState('');
  const [requiresApproval, setRequiresApproval] = useState(true);
  const [autoActivate, setAutoActivate] = useState(true);
  const [distinctBankApprovers, setDistinctBankApprovers] = useState(false);
  const [approvalRoles, setApprovalRoles] = useState('gerente_general');
  const [creditRiskLevels, setCreditRiskLevels] = useState('medium, high, critical');
  const [reviewedByRequest, setReviewedByRequest] = useState<Record<string, string[]>>({});
  const [evaluationPolicies, setEvaluationPolicies] = useState<Row[]>([]);
  const [suppliers, setSuppliers] = useState<Row[]>([]);
  const [selectedSupplier, setSelectedSupplier] = useState('');
  const [evaluationPeriod, setEvaluationPeriod] = useState({
    period_start: new Date().toISOString().slice(0, 10),
    period_end: new Date().toISOString().slice(0, 10),
  });
  const [operationCount, setOperationCount] = useState('0');
  const [evaluationScores, setEvaluationScores] = useState({
    quality: 80,
    delivery: 80,
    price: 80,
    documents: 80,
    communication: 80,
  });
  const [evaluationRisk, setEvaluationRisk] = useState('low');
  const [evaluationNotes, setEvaluationNotes] = useState('');
  const [policyForm, setPolicyForm] = useState({
    name: 'Modelo estándar',
    weights: { quality: 25, delivery: 25, price: 20, documents: 15, communication: 15 },
    minimum_confidence_operations: 10,
    reference_score: 75,
  });
  const canConfigure =
    user?.role === 'admin' ||
    user?.roles?.includes('erp_admin') ||
    user?.permissions?.includes('suppliers.configure');
  const canApprove =
    user?.role === 'admin' ||
    user?.roles?.includes('erp_admin') ||
    user?.permissions?.includes('suppliers.approve');
  const canEvaluate = canConfigure || user?.permissions?.includes('suppliers.evaluate');
  const copy = sectionCopy[section] || sectionCopy.categories;
  const activeEvaluationModel = evaluationPolicies.find((model) => model.is_active);
  const weights = activeEvaluationModel?.criteria_weights || policyForm.weights;
  const rawPreview = Object.entries(weights).reduce(
    (sum, [key, weight]) =>
      sum +
      ((Number(evaluationScores[key as keyof typeof evaluationScores]) || 0) * Number(weight)) /
        100,
    0,
  );
  const confidencePreview = Math.min(
    1,
    Number(operationCount || 0) /
      Number(
        activeEvaluationModel?.minimum_confidence_operations ||
          policyForm.minimum_confidence_operations ||
          10,
      ),
  );
  const adjustedPreview =
    rawPreview * confidencePreview +
    Number(activeEvaluationModel?.reference_score ?? policyForm.reference_score) *
      (1 - confidencePreview);
  const classPreview =
    adjustedPreview >= 90
      ? 'Excelente'
      : adjustedPreview >= 80
        ? 'Bueno'
        : adjustedPreview >= 70
          ? 'Aceptable'
          : adjustedPreview >= 50
            ? 'Deficiente'
            : 'Crítico';

  const load = useCallback(async () => {
    if (!token || !['categories', 'approvals', 'settings', 'evaluation'].includes(section)) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (section === 'settings') {
        const [approvalRes, evaluationRes] = await Promise.all([
          fetch(`/api/suppliers/approvals/policies?type=${type}`, {
            headers: { Authorization: `Bearer ${token}` },
          }),
          fetch('/api/suppliers/evaluations/policies', {
            headers: { Authorization: `Bearer ${token}` },
          }),
        ]);
        const [approvalData, evaluationData] = await Promise.all([
          approvalRes.json(),
          evaluationRes.json(),
        ]);
        if (!approvalRes.ok || !evaluationRes.ok)
          throw new Error('No se pudieron cargar las políticas.');
        setRows(approvalData);
        setEvaluationPolicies(evaluationData);
        const activeModel = evaluationData.find((model: Row) => model.is_active);
        if (activeModel)
          setPolicyForm({
            name: activeModel.name,
            weights: activeModel.criteria_weights,
            minimum_confidence_operations: activeModel.minimum_confidence_operations,
            reference_score: Number(activeModel.reference_score),
          });
        setError('');
        return;
      }
      if (section === 'evaluation') {
        const [evalRes, supplierRes, policyRes] = await Promise.all([
          fetch('/api/suppliers/evaluations', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/suppliers', { headers: { Authorization: `Bearer ${token}` } }),
          fetch('/api/suppliers/evaluations/policies', {
            headers: { Authorization: `Bearer ${token}` },
          }),
        ]);
        const [evalData, supplierData, policyData] = await Promise.all([
          evalRes.json(),
          supplierRes.json(),
          policyRes.json(),
        ]);
        if (!evalRes.ok || !supplierRes.ok || !policyRes.ok)
          throw new Error('No se pudieron cargar evaluaciones y proveedores.');
        setRows(evalData);
        setSuppliers(supplierData);
        setEvaluationPolicies(policyData);
        const activeModel = policyData.find((model: Row) => model.is_active);
        if (activeModel)
          setPolicyForm({
            name: activeModel.name,
            weights: activeModel.criteria_weights,
            minimum_confidence_operations: activeModel.minimum_confidence_operations,
            reference_score: Number(activeModel.reference_score),
          });
        setError('');
        return;
      }
      const url =
        section === 'categories'
          ? `/api/suppliers/categories?type=${type}`
          : section === 'settings'
            ? `/api/suppliers/approvals/policies?type=${type}`
            : '/api/suppliers/approvals';
      const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo cargar la información.');
      setRows(data);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo cargar la información.');
    } finally {
      setLoading(false);
    }
  }, [token, section, type]);
  useEffect(() => {
    void load();
  }, [load]);

  const createCategory = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/suppliers/categories', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          supplier_type: type,
          name: name.trim(),
          is_critical: criticalCategory,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo crear la categoría.');
      setName('');
      setCriticalCategory(false);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo crear la categoría.');
    } finally {
      setBusy(false);
    }
  };

  const review = async (
    id: string,
    decision: 'approved' | 'rejected' | 'observed',
    documents: string[] = [],
  ) => {
    const reason = window.prompt(
      decision === 'observed'
        ? 'Indica qué dato o documento debe corregirse:'
        : decision === 'rejected'
          ? 'Indica el motivo del rechazo:'
          : 'Deja un comentario para registrar la aprobación:',
    );
    if (!reason?.trim()) return;
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/suppliers/approvals/${id}/review`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ decision, reason, reviewed_documents: documents }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo resolver la solicitud.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo resolver la solicitud.');
    } finally {
      setBusy(false);
    }
  };

  const savePolicy = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const steps = requiresApproval
        ? approvalRoles
            .split('\n')
            .map((line) => ({
              roles: line
                .split(',')
                .map((role) => role.trim())
                .filter(Boolean),
            }))
            .filter((step) => step.roles.length)
        : [];
      const response = await fetch('/api/suppliers/approvals/policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          supplier_type: type,
          name: policyName,
          requires_approval: requiresApproval,
          auto_activate: autoActivate,
          require_distinct_approvers: distinctBankApprovers,
          approval_steps: steps,
          conditions: {
            credit_risk_levels: creditRiskLevels
              .split(',')
              .map((level) => level.trim())
              .filter(Boolean),
          },
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo guardar la política.');
      setPolicyName('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la política.');
    } finally {
      setBusy(false);
    }
  };

  const saveEvaluationModel = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/suppliers/evaluations/policies', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          name: policyForm.name,
          criteria_weights: policyForm.weights,
          minimum_confidence_operations: policyForm.minimum_confidence_operations,
          reference_score: policyForm.reference_score,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo guardar el modelo.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar el modelo.');
    } finally {
      setBusy(false);
    }
  };

  const submitEvaluation = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/suppliers/evaluations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          supplier_id: selectedSupplier,
          ...evaluationPeriod,
          operation_count: Number(operationCount),
          criteria_scores: evaluationScores,
          risk_level: evaluationRisk,
          notes: evaluationNotes,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.message || 'No se pudo guardar la evaluación.');
      setEvaluationNotes('');
      setOperationCount('0');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo guardar la evaluación.');
    } finally {
      setBusy(false);
    }
  };

  const activate = async (supplierId: string) => {
    setBusy(true);
    setError('');
    try {
      const response = await fetch(`/api/suppliers/approvals/${supplierId}/activate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'No se pudo activar el proveedor.');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'No se pudo activar el proveedor.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="dashboard-layout">
      <Navbar />
      <main className="dashboard-content supplier-section-page">
        <header className="settings-page-heading">
          <div>
            <p className="eyebrow">PROVEEDORES · GESTIÓN</p>
            <h1>{copy.title}</h1>
            <p>{copy.description}</p>
          </div>
          <Link className="settings-secondary-button" href="/suppliers">
            <ArrowLeft size={15} />
            Panel general
          </Link>
        </header>
        {error && (
          <p className="settings-message error" role="alert">
            <CircleAlert size={15} />
            {error}
          </p>
        )}
        {section === 'categories' && (
          <section className="settings-card">
            <header className="settings-card-heading">
              <div>
                <h2>Catálogo de categorías</h2>
                <p>Las categorías se separan por ámbito y son propiedad de la empresa.</p>
              </div>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'national' | 'international')}
              >
                <option value="national">Nacionales</option>
                <option value="international">Internacionales</option>
              </select>
            </header>
            {canConfigure && (
              <form className="supplier-section-form" onSubmit={createCategory}>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  maxLength={120}
                  placeholder="Nombre de categoría"
                />
                <label className="supplier-category-critical">
                  <input
                    type="checkbox"
                    checked={criticalCategory}
                    onChange={(e) => setCriticalCategory(e.target.checked)}
                  />
                  Categoría crítica
                </label>
                <button className="settings-primary-button" disabled={busy}>
                  <Plus size={15} />
                  Crear categoría
                </button>
              </form>
            )}
            {loading ? (
              <p className="settings-loading">Cargando categorías…</p>
            ) : rows.length ? (
              <div className="supplier-section-list">
                {rows.map((row) => (
                  <article key={row.id}>
                    <strong>
                      {row.name}
                      {row.is_critical ? ' · Crítica' : ''}
                    </strong>
                    <small>
                      {row.description || 'Sin descripción'}
                      {row.parent_name ? ` · Subcategoría de ${row.parent_name}` : ''}
                    </small>
                  </article>
                ))}
              </div>
            ) : (
              <p className="settings-modal-note">
                Aún no hay categorías para este tipo de proveedor.
              </p>
            )}
          </section>
        )}
        {section === 'approvals' && (
          <section className="settings-card">
            <header className="settings-card-heading">
              <div>
                <h2>Cola de aprobaciones</h2>
                <p>
                  Cada decisión registra responsable, fecha, comentario, versión revisada y
                  resultado. Quien registra no puede aprobar su propio alta.
                </p>
              </div>
            </header>
            {loading ? (
              <p className="settings-loading">Cargando solicitudes…</p>
            ) : rows.length ? (
              <div className="supplier-section-list">
                {rows.map((row) => (
                  <article key={row.id}>
                    <div>
                      <strong>{row.supplier_name}</strong>
                      <small>
                        {row.supplier_type === 'national' ? 'Nacional' : 'Internacional'} ·{' '}
                        {row.country || 'País no indicado'} · {row.tax_id || 'Sin identificación'} ·{' '}
                        {row.request_type === 'registration' ? 'Alta' : row.request_type} · Versión{' '}
                        {row.supplier_version} ·{' '}
                        {new Date(row.requested_at).toLocaleString('es-EC')}
                      </small>
                      {row.risk_alerts?.map((alert: Row) => (
                        <small className="supplier-approval-risk" key={alert.id}>
                          Revisión crítica · {alert.title}: {alert.description}
                        </small>
                      ))}
                      {row.documents?.length > 0 &&
                        ['pending', 'in_review'].includes(row.status) && (
                          <div className="supplier-review-documents">
                            <b>Documentos revisados</b>
                            {row.documents.map((doc: Row) => (
                              <label key={doc.id}>
                                <input
                                  type="checkbox"
                                  checked={(reviewedByRequest[row.id] || []).includes(doc.id)}
                                  onChange={(e) =>
                                    setReviewedByRequest((previous) => ({
                                      ...previous,
                                      [row.id]: e.target.checked
                                        ? [...(previous[row.id] || []), doc.id]
                                        : (previous[row.id] || []).filter((id) => id !== doc.id),
                                    }))
                                  }
                                />
                                {doc.name} · {doc.type} · {doc.status}
                              </label>
                            ))}
                          </div>
                        )}
                      {row.decisions?.map((decision: Row) => (
                        <small key={decision.id}>
                          Decisión:{' '}
                          {approvalLabel[decision.decision_type] || decision.decision_type} ·{' '}
                          {decision.decision_by_name || 'Sistema'} ·{' '}
                          {new Date(decision.decided_at).toLocaleString('es-EC')} ·{' '}
                          {decision.comment || 'Sin comentario'} · versión{' '}
                          {decision.supplier_version} · resultado{' '}
                          {approvalLabel[decision.result] || decision.result}
                          {decision.reviewed_documents?.length
                            ? ` · documentos: ${decision.reviewed_documents.map((doc: Row) => doc.original_filename).join(', ')}`
                            : ''}
                        </small>
                      ))}
                    </div>
                    <span className={`supplier-approval-status ${row.status}`}>
                      {approvalLabel[row.status] || row.status}
                    </span>
                    {canApprove && ['pending', 'in_review'].includes(row.status) && (
                      <div className="supplier-approval-actions">
                        <button
                          className="settings-primary-button"
                          disabled={busy}
                          onClick={() =>
                            void review(row.id, 'approved', reviewedByRequest[row.id] || [])
                          }
                        >
                          <Check size={14} />
                          Aprobar paso
                        </button>
                        <button
                          className="settings-secondary-button"
                          disabled={busy}
                          onClick={() =>
                            void review(row.id, 'observed', reviewedByRequest[row.id] || [])
                          }
                        >
                          <CircleAlert size={14} />
                          Observar
                        </button>
                        <button
                          className="settings-secondary-button"
                          disabled={busy}
                          onClick={() =>
                            void review(row.id, 'rejected', reviewedByRequest[row.id] || [])
                          }
                        >
                          <X size={14} />
                          Rechazar
                        </button>
                      </div>
                    )}
                    {canApprove &&
                      row.status === 'approved' &&
                      row.supplier_status === 'approved' && (
                        <button
                          className="settings-primary-button"
                          disabled={busy}
                          onClick={() => void activate(row.supplier_id)}
                        >
                          <Check size={14} />
                          Activar proveedor
                        </button>
                      )}
                  </article>
                ))}
              </div>
            ) : (
              <p className="settings-modal-note">No hay solicitudes de aprobación pendientes.</p>
            )}
          </section>
        )}
        {section === 'settings' && (
          <section className="settings-card">
            <header className="settings-card-heading">
              <div>
                <h2>Política de aprobación</h2>
                <p>
                  Configura por separado el alta nacional e internacional. Cada línea define un
                  paso; los roles separados por coma pueden aprobar ese paso.
                </p>
              </div>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'national' | 'international')}
              >
                <option value="national">Proveedores nacionales</option>
                <option value="international">Proveedores internacionales</option>
              </select>
            </header>
            {canConfigure && (
              <form className="supplier-policy-form" onSubmit={savePolicy}>
                <label>
                  Nombre de política
                  <input
                    value={policyName}
                    onChange={(e) => setPolicyName(e.target.value)}
                    required
                    placeholder="Política nacional estándar"
                  />
                </label>
                <label className="supplier-policy-check">
                  <input
                    type="checkbox"
                    checked={requiresApproval}
                    onChange={(e) => setRequiresApproval(e.target.checked)}
                  />
                  Requiere aprobación
                </label>
                <label className="supplier-policy-check">
                  <input
                    type="checkbox"
                    checked={autoActivate}
                    onChange={(e) => setAutoActivate(e.target.checked)}
                    disabled={requiresApproval}
                  />
                  Activar automáticamente después de aprobación
                </label>
                <label className="supplier-policy-check">
                  <input
                    type="checkbox"
                    checked={distinctBankApprovers}
                    onChange={(e) => setDistinctBankApprovers(e.target.checked)}
                  />
                  Exigir personas distintas para cada aprobación bancaria
                </label>
                <label>
                  Niveles de riesgo que requieren revisión de crédito
                  <input
                    value={creditRiskLevels}
                    onChange={(e) => setCreditRiskLevels(e.target.value)}
                    placeholder="medium, high, critical"
                  />
                  <small>Valores: low, medium, high, critical. Usa comas para separarlos.</small>
                </label>
                {requiresApproval && (
                  <label className="supplier-policy-steps">
                    Pasos de aprobación
                    <textarea
                      value={approvalRoles}
                      onChange={(e) => setApprovalRoles(e.target.value)}
                      rows={4}
                      placeholder={'gerente_general\ngerente_financiero, jefe_importaciones'}
                    />
                    <small>
                      Escribe un paso por línea. Roles conocidos: admin, erp_admin, gerente_general,
                      gerente_financiero, jefe_importaciones, comprador.
                    </small>
                  </label>
                )}
                <button className="settings-primary-button" disabled={busy}>
                  <ShieldCheck size={15} />
                  Guardar nueva versión
                </button>
              </form>
            )}
            <h3 className="supplier-policy-list-title">Versiones registradas</h3>
            {loading ? (
              <p className="settings-loading">Cargando políticas…</p>
            ) : rows.length ? (
              <div className="supplier-section-list">
                {rows.map((row) => (
                  <article key={row.id}>
                    <div>
                      <strong>
                        {row.name} · v{row.version}
                      </strong>
                      <small>
                        {row.requires_approval
                          ? 'Aprobación obligatoria'
                          : 'Aprobación simplificada'}{' '}
                        ·{' '}
                        {row.auto_activate
                          ? 'Activa automáticamente'
                          : 'Requiere activación manual'}{' '}
                        · {row.is_active ? 'Vigente' : 'Histórica'}
                      </small>
                      <small>
                        {(row.approval_steps || [])
                          .map(
                            (step: Row, index: number) =>
                              `Paso ${index + 1}: ${(step.roles || []).join(', ')}`,
                          )
                          .join(' → ') || 'Sin pasos de aprobación'}
                      </small>
                      <small>
                        Revisión de crédito por riesgo:{' '}
                        {(
                          row.conditions?.credit_risk_levels || ['medium', 'high', 'critical']
                        ).join(', ')}
                      </small>
                    </div>
                    <span
                      className={`supplier-approval-status ${row.is_active ? 'approved' : 'cancelled'}`}
                    >
                      {row.is_active ? 'Vigente' : 'Histórica'}
                    </span>
                  </article>
                ))}
              </div>
            ) : (
              <p className="settings-modal-note">
                No hay políticas específicas. El alta seguirá requiriendo aprobación hasta que se
                configure una política simplificada.
              </p>
            )}
          </section>
        )}
        {section === 'settings' && (
          <section className="settings-card supplier-evaluation-policy">
            <header className="settings-card-heading">
              <div>
                <h2>Modelo de puntuación de desempeño</h2>
                <p>
                  La nota estadística se acerca a la referencia si hay pocas operaciones; gana
                  confianza a medida que aumenta el volumen evaluado.
                </p>
              </div>
            </header>
            {canConfigure && (
              <form className="supplier-eval-policy-form" onSubmit={saveEvaluationModel}>
                <label>
                  Nombre del modelo
                  <input
                    required
                    value={policyForm.name}
                    onChange={(e) => setPolicyForm({ ...policyForm, name: e.target.value })}
                  />
                </label>
                <div className="supplier-weight-grid">
                  {(
                    [
                      ['quality', 'Calidad de mercancía'],
                      ['delivery', 'Cumplimiento de entregas'],
                      ['price', 'Competitividad de precios'],
                      ['documents', 'Cumplimiento documental'],
                      ['communication', 'Atención y comunicación'],
                    ] as const
                  ).map(([key, label]) => (
                    <label key={key}>
                      {label} (%)
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={policyForm.weights[key]}
                        onChange={(e) =>
                          setPolicyForm({
                            ...policyForm,
                            weights: { ...policyForm.weights, [key]: Number(e.target.value) },
                          })
                        }
                      />
                    </label>
                  ))}
                </div>
                <label>
                  Operaciones para confianza completa
                  <input
                    type="number"
                    min="1"
                    value={policyForm.minimum_confidence_operations}
                    onChange={(e) =>
                      setPolicyForm({
                        ...policyForm,
                        minimum_confidence_operations: Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  Puntuación de referencia con pocos datos
                  <input
                    type="number"
                    min="0"
                    max="100"
                    value={policyForm.reference_score}
                    onChange={(e) =>
                      setPolicyForm({ ...policyForm, reference_score: Number(e.target.value) })
                    }
                  />
                </label>
                <small className="supplier-weight-total">
                  Total de ponderaciones:{' '}
                  {Object.values(policyForm.weights).reduce((a, b) => a + Number(b || 0), 0)}%
                </small>
                <button className="settings-primary-button" disabled={busy}>
                  <ShieldCheck size={15} />
                  Guardar nueva versión del modelo
                </button>
              </form>
            )}
            {evaluationPolicies.length > 0 && (
              <div className="supplier-policy-versions">
                {evaluationPolicies.map((model) => (
                  <small key={model.id}>
                    {model.name} · v{model.version} · {model.is_active ? 'Vigente' : 'Histórico'} ·
                    referencia {model.reference_score} · confianza completa en{' '}
                    {model.minimum_confidence_operations} operaciones
                  </small>
                ))}
              </div>
            )}
          </section>
        )}
        {section === 'evaluation' && (
          <>
            <section className="settings-card supplier-evaluation-card">
              <header className="settings-card-heading">
                <div>
                  <h2>Registrar evaluación</h2>
                  <p>
                    Califica cada criterio de 0 a 100. La puntuación visible se ajusta según el
                    número de operaciones evaluadas.
                  </p>
                </div>
              </header>
              {canEvaluate && (
                <form className="supplier-evaluation-form" onSubmit={submitEvaluation}>
                  <label>
                    Proveedor
                    <select
                      required
                      value={selectedSupplier}
                      onChange={(e) => setSelectedSupplier(e.target.value)}
                    >
                      <option value="">Selecciona un proveedor</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.supplier_code || ''} · {s.legal_name || s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Período desde
                    <input
                      type="date"
                      required
                      value={evaluationPeriod.period_start}
                      onChange={(e) =>
                        setEvaluationPeriod({ ...evaluationPeriod, period_start: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Período hasta
                    <input
                      type="date"
                      required
                      value={evaluationPeriod.period_end}
                      onChange={(e) =>
                        setEvaluationPeriod({ ...evaluationPeriod, period_end: e.target.value })
                      }
                    />
                  </label>
                  <label>
                    Operaciones del período
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={operationCount}
                      onChange={(e) => setOperationCount(e.target.value)}
                    />
                    <small>Usa el número real de entregas u operaciones consideradas.</small>
                  </label>
                  <div className="supplier-score-grid">
                    {(
                      [
                        ['quality', 'Calidad de mercancía'],
                        ['delivery', 'Cumplimiento de entregas'],
                        ['price', 'Competitividad de precios'],
                        ['documents', 'Cumplimiento documental'],
                        ['communication', 'Atención y comunicación'],
                      ] as const
                    ).map(([key, label]) => (
                      <label key={key}>
                        {label} · {weights[key]}%
                        <input
                          type="number"
                          min="0"
                          max="100"
                          value={evaluationScores[key]}
                          onChange={(e) =>
                            setEvaluationScores({
                              ...evaluationScores,
                              [key]: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                  <label>
                    Nivel de riesgo independiente de la nota
                    <select
                      value={evaluationRisk}
                      onChange={(e) => setEvaluationRisk(e.target.value)}
                    >
                      <option value="low">Bajo</option>
                      <option value="medium">Medio</option>
                      <option value="high">Alto</option>
                      <option value="critical">Crítico</option>
                    </select>
                  </label>
                  <label>
                    Observaciones
                    <textarea
                      value={evaluationNotes}
                      onChange={(e) => setEvaluationNotes(e.target.value)}
                      rows={3}
                    />
                  </label>
                  <aside className="supplier-score-preview">
                    <span>
                      Puntuación directa <strong>{rawPreview.toFixed(1)}</strong>
                    </span>
                    <span>
                      Confianza <strong>{(confidencePreview * 100).toFixed(0)}%</strong>
                    </span>
                    <span>
                      Puntuación ajustada{' '}
                      <strong>
                        {adjustedPreview.toFixed(1)} · {classPreview}
                      </strong>
                    </span>
                  </aside>
                  <button className="settings-primary-button" disabled={busy}>
                    <Star size={15} />
                    Guardar evaluación
                  </button>
                </form>
              )}
            </section>
            <section className="settings-card">
              <header className="settings-card-heading">
                <div>
                  <h2>Historial de evaluaciones</h2>
                  <p>
                    Clasificaciones internas basadas en el modelo vigente al registrar cada
                    evaluación.
                  </p>
                </div>
              </header>
              {loading ? (
                <p className="settings-loading">Cargando evaluaciones…</p>
              ) : rows.length ? (
                <div className="supplier-section-list">
                  {rows.map((row) => (
                    <article key={row.id}>
                      <div>
                        <strong>
                          {row.supplier_name} · {row.performance_class}
                        </strong>
                        <small>
                          {new Date(row.period_start).toLocaleDateString('es-EC')} –{' '}
                          {new Date(row.period_end).toLocaleDateString('es-EC')} · Directa{' '}
                          {Number(row.raw_score ?? row.score).toFixed(1)} · Ajustada{' '}
                          {Number(row.score).toFixed(1)} · {row.operation_count} operaciones ·
                          Confianza {(Number(row.confidence_factor) * 100).toFixed(0)}%
                        </small>
                        <small>
                          Calidad {row.criteria_scores?.quality} · Entregas{' '}
                          {row.criteria_scores?.delivery} · Precio {row.criteria_scores?.price} ·
                          Documentos {row.criteria_scores?.documents} · Atención{' '}
                          {row.criteria_scores?.communication} · Riesgo {row.risk_level}
                        </small>
                        {row.notes && <small>{row.notes}</small>}
                      </div>
                    </article>
                  ))}
                </div>
              ) : (
                <p className="settings-modal-note">Aún no hay evaluaciones registradas.</p>
              )}
            </section>
          </>
        )}
        {!['categories', 'approvals', 'settings', 'evaluation'].includes(section) && (
          <section className="settings-card supplier-roadmap-card">
            <ShieldCheck size={23} />
            <h2>Sección del núcleo empresarial</h2>
            <p>
              La estructura de datos ya contempla {copy.title.toLowerCase()}. Su interfaz operativa
              se incorporará sobre el mismo núcleo de proveedores, respetando permisos y separación
              por empresa.
            </p>
          </section>
        )}
        <style jsx>{`
          .supplier-section-page {
            max-width: 1450px;
            margin: auto;
            padding: 30px clamp(16px, 3vw, 40px) 55px;
          }
          .settings-page-heading {
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 18px;
          }
          .settings-card-heading {
            display: flex;
            align-items: center;
            justify-content: space-between;
            gap: 16px;
          }
          .supplier-section-form {
            display: flex;
            gap: 10px;
            margin: 14px 0;
          }
          .supplier-section-form input,
          .settings-card-heading select {
            min-height: 40px;
            padding: 0 11px;
            border: 1px solid var(--border);
            border-radius: 9px;
            background: var(--background);
            color: var(--foreground);
          }
          .supplier-section-form input {
            flex: 1;
          }
          .supplier-category-critical {
            display: flex;
            align-items: center;
            gap: 7px;
            font-size: 0.72rem;
            color: var(--muted-foreground);
          }
          .supplier-category-critical input {
            accent-color: var(--action-color, var(--primary));
          }
          .supplier-section-list {
            display: grid;
            gap: 9px;
          }
          .supplier-section-list article {
            display: flex;
            align-items: center;
            gap: 13px;
            flex-wrap: wrap;
            padding: 13px 0;
            border-bottom: 1px solid var(--border);
          }
          .supplier-section-list article > div:first-child {
            display: grid;
            gap: 5px;
            flex: 1;
            min-width: 180px;
          }
          .supplier-section-list article > strong {
            font-size: 0.84rem;
          }
          .supplier-section-list small {
            color: var(--muted-foreground);
            font-size: 0.74rem;
          }
          .supplier-review-documents {
            display: grid;
            gap: 6px;
            margin: 6px 0;
            padding: 9px;
            border: 1px solid var(--border);
            border-radius: 8px;
            background: var(--background);
          }
          .supplier-review-documents b {
            font-size: 0.72rem;
          }
          .supplier-review-documents label {
            display: flex;
            align-items: center;
            gap: 7px;
            color: var(--muted-foreground);
            font-size: 0.7rem;
          }
          .supplier-review-documents input {
            accent-color: var(--action-color, var(--primary));
          }
          .supplier-approval-status {
            padding: 5px 9px;
            border-radius: 99px;
            background: var(--secondary);
            font-size: 0.7rem;
            font-weight: 700;
          }
          .supplier-approval-status.pending,
          .supplier-approval-status.in_review {
            color: #9a6700;
          }
          .supplier-approval-status.observed {
            color: #a85410;
          }
          .supplier-approval-status.approved {
            color: #15803d;
          }
          .supplier-approval-status.rejected {
            color: #b42318;
          }
          .supplier-approval-actions {
            display: flex;
            gap: 7px;
            flex-wrap: wrap;
          }
          .supplier-approval-actions button,
          .supplier-section-list article > button {
            min-height: 32px;
          }
          .supplier-policy-form,
          .supplier-eval-policy-form,
          .supplier-evaluation-form {
            display: grid;
            grid-template-columns: repeat(2, minmax(0, 1fr));
            align-items: center;
            gap: 13px;
            margin: 18px 0 24px;
            padding: 16px;
            border: 1px solid var(--border);
            border-radius: 12px;
            background: var(--background);
          }
          .supplier-policy-form label,
          .supplier-eval-policy-form label,
          .supplier-evaluation-form label {
            display: grid;
            gap: 6px;
            font-size: 0.76rem;
            font-weight: 650;
          }
          .supplier-policy-form input:not([type='checkbox']),
          .supplier-policy-form textarea,
          .supplier-eval-policy-form input,
          .supplier-evaluation-form input,
          .supplier-evaluation-form select,
          .supplier-evaluation-form textarea {
            width: 100%;
            min-height: 39px;
            padding: 9px;
            border: 1px solid var(--border);
            border-radius: 8px;
            background: var(--card);
            color: var(--foreground);
            font: inherit;
          }
          .supplier-policy-form .supplier-policy-check {
            display: flex;
            align-items: center;
            gap: 8px;
          }
          .supplier-policy-check input {
            accent-color: var(--action-color, var(--primary));
          }
          .supplier-policy-steps,
          .supplier-evaluation-form > .supplier-score-grid,
          .supplier-evaluation-form > .supplier-score-preview {
            grid-column: 1/-1;
          }
          .supplier-policy-steps small,
          .supplier-evaluation-form small {
            color: var(--muted-foreground);
            font-weight: 450;
          }
          .supplier-policy-form > button,
          .supplier-eval-policy-form > button,
          .supplier-evaluation-form > button {
            width: max-content;
          }
          .supplier-policy-list-title {
            font-size: 0.86rem;
          }
          .supplier-eval-policy-form > .supplier-weight-total {
            grid-column: 1/-1;
            color: var(--muted-foreground);
            font-size: 0.75rem;
          }
          .supplier-weight-grid,
          .supplier-score-grid {
            display: grid;
            grid-template-columns: repeat(3, minmax(0, 1fr));
            gap: 10px;
          }
          .supplier-score-preview {
            display: flex;
            justify-content: space-between;
            gap: 12px;
            flex-wrap: wrap;
            padding: 13px;
            border: 1px solid var(--border);
            border-radius: 9px;
            background: var(--card);
            font-size: 0.75rem;
            color: var(--muted-foreground);
          }
          .supplier-score-preview strong {
            display: block;
            margin-top: 3px;
            color: var(--foreground);
            font-size: 1rem;
          }
          .supplier-policy-versions {
            display: grid;
            gap: 5px;
          }
          .supplier-roadmap-card {
            display: grid;
            justify-items: start;
            gap: 9px;
          }
          .supplier-roadmap-card > svg {
            color: var(--primary);
          }
          .supplier-roadmap-card h2,
          .supplier-roadmap-card p {
            margin: 0;
          }
          .supplier-roadmap-card p {
            max-width: 760px;
            color: var(--muted-foreground);
            line-height: 1.6;
          }
          .settings-loading {
            padding: 18px 0;
            color: var(--muted-foreground);
          }
          @media (max-width: 700px) {
            .settings-page-heading {
              align-items: flex-start;
              flex-direction: column;
            }
            .supplier-section-form {
              flex-direction: column;
            }
            .supplier-approval-actions {
              width: 100%;
            }
            .supplier-approval-actions button {
              flex: 1;
            }
            .supplier-policy-form,
            .supplier-eval-policy-form,
            .supplier-evaluation-form {
              grid-template-columns: 1fr;
            }
            .supplier-policy-steps,
            .supplier-evaluation-form > .supplier-score-grid,
            .supplier-evaluation-form > .supplier-score-preview {
              grid-column: auto;
            }
            .supplier-weight-grid,
            .supplier-score-grid {
              grid-template-columns: repeat(2, minmax(0, 1fr));
            }
          }
        `}</style>
      </main>
    </div>
  );
}
