'use client';

import { formatMoney, formatNumber } from '@/lib/format';
import type { Liquidation, LiquidationLine } from './liquidation';
import styles from './imports.module.css';

/** Tabla de liquidación por producto + resumen de tributos, costo e IVA (crédito). */
export function LiquidationSummary({
  liquidation,
  names,
}: {
  liquidation: Liquidation;
  /** Nombre de cada línea, en el mismo orden. */
  names: string[];
}) {
  const { totals, params, lines } = liquidation;
  return (
    <div className={styles.liquidation}>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Producto</th>
              <th className={styles.num}>Cant.</th>
              <th className={styles.num}>FOB</th>
              <th className={styles.num}>Flete + seguro</th>
              <th className={styles.num}>CIF</th>
              <th className={styles.num}>Ad valorem</th>
              <th className={styles.num}>FODINFA</th>
              <th className={styles.num}>ISD</th>
              <th className={styles.num}>Gastos locales</th>
              <th className={styles.num}>Costo total</th>
              <th className={`${styles.num} ${styles.highlight}`}>Costo unitario</th>
              <th className={styles.num}>IVA (crédito)</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((line: LiquidationLine, index) => (
              <tr key={index}>
                <td>
                  {names[index] || `Línea ${index + 1}`}
                  <span className={styles.muted}>
                    {formatMoney(line.fob_unit_price)} c/u · ad valorem {formatNumber(line.ad_valorem_rate)} %
                  </span>
                </td>
                <td className={styles.num}>{formatNumber(line.quantity)}</td>
                <td className={styles.num}>{formatMoney(line.fob_amount)}</td>
                <td className={styles.num}>{formatMoney(line.freight_amount + line.insurance_amount)}</td>
                <td className={styles.num}>{formatMoney(line.cif_amount)}</td>
                <td className={styles.num}>{formatMoney(line.ad_valorem_amount)}</td>
                <td className={styles.num}>{formatMoney(line.fodinfa_amount)}</td>
                <td className={styles.num}>{formatMoney(line.isd_amount)}</td>
                <td className={styles.num}>{formatMoney(line.local_costs_amount)}</td>
                <td className={styles.num}>{formatMoney(line.landed_total)}</td>
                <td className={`${styles.num} ${styles.highlight}`}>
                  {formatMoney(line.unit_cost)}
                  {line.fob_unit_price > 0 && (
                    <span className={styles.muted}>+{formatNumber(Math.round(((line.unit_cost - line.fob_unit_price) / line.fob_unit_price) * 1000) / 10)} % sobre FOB</span>
                  )}
                </td>
                <td className={styles.num}>{formatMoney(line.iva_amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={styles.summaryGrid}>
        <dl className={styles.summary}>
          <div><dt>FOB</dt><dd>{formatMoney(totals.fob)}</dd></div>
          <div><dt>Flete internacional</dt><dd>{formatMoney(totals.freight)}</dd></div>
          <div><dt>Seguro</dt><dd>{formatMoney(totals.insurance)}</dd></div>
          <div className={styles.summaryStrong}><dt>Valor CIF (base aduanera)</dt><dd>{formatMoney(totals.cif)}</dd></div>
          <div><dt>Ad valorem</dt><dd>{formatMoney(totals.ad_valorem)}</dd></div>
          <div><dt>FODINFA ({formatNumber(params.fodinfa_rate)} % del CIF)</dt><dd>{formatMoney(totals.fodinfa)}</dd></div>
          <div><dt>ISD ({formatNumber(params.isd_rate)} % del FOB)</dt><dd>{formatMoney(totals.isd)}</dd></div>
          <div><dt>Gastos locales y permisos</dt><dd>{formatMoney(totals.local_costs)}</dd></div>
          <div className={styles.summaryTotal}><dt>Costo de la importación</dt><dd>{formatMoney(totals.landed_cost)}</dd></div>
        </dl>
        <div className={styles.ivaBox}>
          <span className={styles.ivaLabel}>IVA de importación ({formatNumber(params.import_iva_rate)} %)</span>
          <strong className={styles.ivaValue}>{formatMoney(totals.iva_credit)}</strong>
          <p>
            Se paga en aduana sobre CIF + ad valorem + FODINFA, pero es <strong>crédito tributario</strong>: se descuenta del IVA de tus ventas.
            Por eso no se suma al costo del inventario.
          </p>
          <p className={styles.muted}>
            Desembolso total estimado: <strong>{formatMoney(totals.cash_out)}</strong> · {formatNumber(totals.units)} unidades
          </p>
        </div>
      </div>
    </div>
  );
}
