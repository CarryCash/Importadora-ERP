/*
 * Validación de cédula y RUC de Ecuador (D65). Una sola regla para todo el ERP:
 * clientes, proveedores, empresa, transportistas y caja.
 *
 * - Provincias 01–24 y 30 (ecuatorianos registrados en el exterior).
 * - Cédula y RUC de persona natural (tercer dígito 0–5): módulo 10.
 * - RUC de entidad pública (tercer dígito 6): módulo 11 sobre los 8 primeros dígitos, termina en 0001.
 * - RUC de sociedad privada (tercer dígito 9): módulo 11 sobre los 9 primeros dígitos.
 *
 * Hay RUC de sociedades emitidos por el SRI que no cumplen el dígito verificador clásico; por eso,
 * para RUC 6/9 el resultado distingue «formato correcto pero verificador no cuadra» (`check_digit`),
 * y quien valida puede aceptarlo si el catastro del SRI confirma que el RUC existe.
 */

export type IdentificationCheck = 'valid' | 'invalid' | 'check_digit';

function validProvince(code: number) {
  return (code >= 1 && code <= 24) || code === 30;
}

export function checkCedula(cedula: string): boolean {
  if (!/^\d{10}$/.test(cedula)) return false;
  const province = Number(cedula.slice(0, 2));
  const third = Number(cedula[2]);
  if (!validProvince(province) || third > 5) return false;
  const sum = [2, 1, 2, 1, 2, 1, 2, 1, 2].reduce((total, coefficient, index) => {
    let digit = Number(cedula[index]) * coefficient;
    if (digit >= 10) digit -= 9;
    return total + digit;
  }, 0);
  return (10 - (sum % 10)) % 10 === Number(cedula[9]);
}

export function checkRuc(ruc: string): IdentificationCheck {
  if (!/^\d{13}$/.test(ruc) || !ruc.endsWith('001')) return 'invalid';
  const province = Number(ruc.slice(0, 2));
  if (!validProvince(province)) return 'invalid';
  const third = Number(ruc[2]);
  if (third < 6) return checkCedula(ruc.slice(0, 10)) ? 'valid' : 'invalid';
  if (third !== 6 && third !== 9) return 'invalid';
  const weights = third === 6 ? [3, 2, 7, 6, 5, 4, 3, 2] : [4, 3, 2, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce((total, weight, index) => total + Number(ruc[index]) * weight, 0);
  const verifier = Number(ruc[third === 6 ? 8 : 9]);
  return (11 - (sum % 11)) % 11 === verifier ? 'valid' : 'check_digit';
}

/** Valida por tipo. Pasaporte y «otro» solo exigen que no esté vacío. */
export function checkIdentification(type: string, value: string): IdentificationCheck {
  const kind = String(type || '').toUpperCase();
  const number = String(value || '').trim();
  if (kind === 'PASAPORTE' || kind === 'OTHER') return number ? 'valid' : 'invalid';
  if (kind === 'CEDULA') return checkCedula(number) ? 'valid' : 'invalid';
  if (kind === 'RUC') return checkRuc(number);
  return 'invalid';
}

/** Versión estricta (sí/no) que se usaba antes; un RUC que no cuadra el verificador cuenta como no válido. */
export function validEcuadorIdentification(type: string, value: string): boolean {
  return checkIdentification(type, value) === 'valid';
}

/** RUC de sociedad (9) o entidad pública (6): persona jurídica. */
export function isLegalEntityRuc(ruc: string) {
  return /^\d{13}$/.test(ruc) && (ruc[2] === '6' || ruc[2] === '9');
}
