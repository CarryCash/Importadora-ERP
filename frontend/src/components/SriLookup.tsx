'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { ApiError } from '@/lib/api/client';
import { canLookup, lookupTaxpayer, type SriTaxpayer } from '@/lib/sri';
import styles from './SriLookup.module.css';

/*
 * Botón «Consultar SRI» y resumen del resultado (D65). Quien lo usa decide qué datos copia
 * con `onFound`. Si el SRI no responde, se avisa y el usuario sigue escribiendo a mano.
 */
export function SriLookup({
  number,
  onFound,
  compact = false,
  autoRun = false,
}: {
  number: string;
  onFound: (taxpayer: SriTaxpayer) => void;
  compact?: boolean;
  /** Consulta sola en cuanto el número está completo (caja); en el back-office se usa el botón. */
  autoRun?: boolean;
}) {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<SriTaxpayer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const enabled = canLookup(number);
  const ran = useRef(false);

  useEffect(() => {
    if (!autoRun || !enabled || ran.current) return;
    ran.current = true;
    void run();
    // Solo al montar con un número completo: quien lo usa cambia la `key` cuando cambia el número.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function run() {
    setLoading(true);
    setError(null);
    try {
      const found = await lookupTaxpayer(number);
      setResult(found);
      if (found.found) onFound(found);
    } catch (e) {
      setResult(null);
      setError(e instanceof ApiError ? e.message : 'No se pudo consultar el SRI. Escribe los datos a mano.');
    } finally {
      setLoading(false);
    }
  }

  const tone = result && (!result.found || result.warnings.length) ? styles.warn : styles.ok;

  return (
    <div className={styles.wrap}>
      <Button
        type="button"
        variant="secondary"
        size="sm"
        loading={loading}
        disabled={!enabled}
        onClick={() => void run()}
        title={enabled ? 'Trae razón social, estado y datos tributarios del catastro del SRI' : 'Escribe una cédula de 10 o un RUC de 13 dígitos'}
      >
        Consultar SRI
      </Button>
      {error && <p className={`${styles.box} ${styles.warn}`}>{error}</p>}
      {result && (
        <div className={`${styles.box} ${tone}`} role="status">
          {result.found ? (
            <>
              <strong>{result.legal_name}</strong>
              <span>
                RUC {result.ruc} · {result.status ?? 'sin estado'}
                {result.regime_label ? ` · ${result.regime_label}` : ''}
              </span>
              {!compact && (
                <span>
                  {[
                    result.accounting_required && 'Obligado a llevar contabilidad',
                    result.withholding_agent && 'Agente de retención',
                    result.special_taxpayer && 'Contribuyente especial',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'No obligado a contabilidad'}
                </span>
              )}
              {result.warnings.map((w) => (
                <span key={w} className={styles.alert}>
                  ⚠ {w}
                </span>
              ))}
              <small>
                {result.source === 'sri' ? 'Consultado ahora en el SRI' : `Consulta del ${new Date(result.fetched_at).toLocaleDateString('es-EC')}`} · datos copiados al formulario
              </small>
            </>
          ) : (
            <span>
              {number.replace(/\D/g, '').length === 10
                ? 'Esta cédula no tiene RUC en el SRI: escribe los nombres a mano.'
                : 'El SRI no tiene registrado este RUC. Revisa el número.'}
            </span>
          )}
        </div>
      )}
    </div>
  );
}
