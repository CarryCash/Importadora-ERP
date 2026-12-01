/*
 * Códigos de barras para etiquetas, sin dependencias: EAN-13 (productos con código de fábrica)
 * y Code 128 (SKU o códigos internos con letras). Devuelven el ancho de cada barra/espacio en
 * módulos, empezando por una barra; el componente <Barcode> los dibuja en SVG.
 */

// ─── EAN-13 ─────────────────────────────────────────────────────────────────
export const EAN_L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
export const EAN_G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
export const EAN_R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const EAN_PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];

/** Dígito verificador EAN/UPC de los 12 primeros dígitos. */
export function eanCheckDigit(first12: string) {
  const sum = first12.split('').reduce((t, d, i) => t + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10;
}

export function isValidEan13(code: string) {
  return /^\d{13}$/.test(code) && eanCheckDigit(code.slice(0, 12)) === Number(code[12]);
}

/** Patrón binario (1 = barra) de un EAN-13 válido, con guardas. */
export function ean13Bits(code: string) {
  if (!isValidEan13(code)) throw new Error('EAN-13 no válido.');
  const d = code.split('').map(Number);
  const parity = EAN_PARITY[d[0]];
  let bits = '101';
  for (let i = 1; i <= 6; i++) bits += (parity[i - 1] === 'L' ? EAN_L : EAN_G)[d[i]];
  bits += '01010';
  for (let i = 7; i <= 12; i++) bits += EAN_R[d[i]];
  return bits + '101';
}

// ─── Code 128 ───────────────────────────────────────────────────────────────
/** Anchos (barra, espacio, …) de los símbolos 0–106 de Code 128. */
export const CODE128 = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];
const START_B = 104;
const START_C = 105;
const STOP = 106;

/** Símbolos Code 128 (con inicio, verificador y parada). Solo dígitos en cantidad par → subconjunto C (más corto). */
export function code128Symbols(text: string) {
  if (!text || /[^\x20-\x7e]/.test(text)) throw new Error('Code 128 admite letras sin tilde, números y signos básicos.');
  const values: number[] = [];
  if (/^\d+$/.test(text) && text.length % 2 === 0 && text.length >= 4) {
    values.push(START_C);
    for (let i = 0; i < text.length; i += 2) values.push(Number(text.slice(i, i + 2)));
  } else {
    values.push(START_B);
    for (const ch of text) values.push(ch.charCodeAt(0) - 32);
  }
  const check = values.reduce((sum, v, i) => sum + v * (i === 0 ? 1 : i), 0) % 103;
  return [...values, check, STOP];
}

/** Patrón binario (1 = barra) de un Code 128. */
export function code128Bits(text: string) {
  return code128Symbols(text)
    .map((v) =>
      CODE128[v]
        .split('')
        .map((w, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(w)))
        .join(''),
    )
    .join('');
}

/** Elige la simbología: EAN-13 si el código es un EAN-13 válido; si no, Code 128. */
export function barcodeFor(code: string): { type: 'EAN-13' | 'Code 128'; bits: string } {
  const clean = code.trim();
  if (isValidEan13(clean)) return { type: 'EAN-13', bits: ean13Bits(clean) };
  return { type: 'Code 128', bits: code128Bits(clean) };
}
