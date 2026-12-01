import { barcodeFor } from '@/lib/barcode';

/**
 * Código de barras en SVG (EAN-13 si el código es un EAN-13 válido; si no, Code 128).
 * Las barras se estiran al ancho de la caja y conservan los márgenes de silencio que necesita
 * el lector; el número legible va debajo como texto normal (no se deforma).
 */
export function Barcode({ value, showText = true, className }: { value: string; showText?: boolean; className?: string }) {
  let code: ReturnType<typeof barcodeFor>;
  try {
    code = barcodeFor(value);
  } catch {
    return <span className={className} style={{ fontSize: 9, color: '#b91c1c' }}>Código no imprimible: {value}</span>;
  }
  const quiet = code.type === 'EAN-13' ? 11 : 10;
  const width = code.bits.length + quiet * 2;
  const bars: Array<{ x: number; w: number }> = [];
  for (let i = 0; i < code.bits.length; i++) {
    if (code.bits[i] !== '1') continue;
    const start = i;
    while (i + 1 < code.bits.length && code.bits[i + 1] === '1') i++;
    bars.push({ x: start + quiet, w: i - start + 1 });
  }
  return (
    <div className={className} style={{ display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <svg
        viewBox={`0 0 ${width} 40`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Código de barras ${value} (${code.type})`}
        style={{ display: 'block', width: '100%', flex: 1, minHeight: 0, shapeRendering: 'crispEdges', background: '#fff' }}
      >
        {bars.map((b) => <rect key={b.x} x={b.x} y="0" width={b.w} height="40" fill="#000" />)}
      </svg>
      {showText && (
        <span style={{ display: 'block', textAlign: 'center', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '7pt', lineHeight: 1.1, letterSpacing: '0.06em', color: '#000' }}>
          {value}
        </span>
      )}
    </div>
  );
}
