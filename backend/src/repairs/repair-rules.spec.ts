import { canMove, checkText, containsUnlockCode, imageType, normalizeChecklist, phoneKey, readCheck, readRepairSettings, warrantyExpiry, whatsappNumber } from './repair-rules';

describe('D87 · reglas del servicio técnico', () => {
  it('convierte números de Ecuador para WhatsApp', () => {
    expect(whatsappNumber('099 123 4567')).toBe('593991234567');
    expect(whatsappNumber('+593 99 123 4567')).toBe('593991234567');
    expect(whatsappNumber('991234567')).toBe('593991234567');
    expect(whatsappNumber('12')).toBeNull();
    expect(phoneKey('0991234567')).toBe(phoneKey('+593991234567'));
  });

  it('solo permite cambios de estado ordenados', () => {
    expect(canMove('received', 'diagnosing')).toBe(true);
    expect(canMove('waiting_approval', 'repairing')).toBe(false); // se hace registrando la aprobación
    expect(canMove('ready', 'delivered')).toBe(false); // se hace con la entrega
    expect(canMove('delivered', 'repairing')).toBe(false);
  });

  it('valida la lista de revisión: resultado y cómo se revisó (D88)', () => {
    expect(normalizeChecklist({ enciende: { r: 'ok', m: 'funcional' }, humedad: { r: 'ok' }, camaras: '', carga: { r: 'no_accesible' } })).toEqual({
      enciende: { r: 'ok', m: 'funcional' },
      humedad: { r: 'ok', m: 'visual' }, // la humedad sin abrir solo se mira
      carga: { r: 'no_accesible' },
    });
    expect(() => normalizeChecklist({ enciende: { r: 'ok' } })).toThrow(/a la vista o con una prueba/);
    expect(() => normalizeChecklist({ humedad: { r: 'ok', m: 'funcional' } })).toThrow(/solo se puede revisar a la vista/);
    expect(() => normalizeChecklist({ inventado: { r: 'ok' } })).toThrow();
    expect(() => normalizeChecklist({ enciende: 'tal vez' })).toThrow();
    // Órdenes anteriores a D88
    expect(readCheck('no_verifica')).toEqual({ r: 'no_probado' });
    expect(checkText({ r: 'ok', m: 'visual' })).toBe('Bien (inspección visual)');
  });

  it('nunca acepta el PIN, patrón o contraseña del cliente', () => {
    expect(containsUnlockCode('Clave: 1234')).toBe(true);
    expect(containsUnlockCode('patrón 1-4-7-8')).toBe(true);
    expect(containsUnlockCode('pin del celular 0000')).toBe(true);
    expect(containsUnlockCode('Desbloqueo de patrón olvidado')).toBe(false);
    expect(containsUnlockCode('Pantalla rota, 2 rayones')).toBe(false);
  });

  it('la garantía vence contando desde la entrega (hora de Ecuador)', () => {
    // Entregado el 17/12 a las 22:00 de Ecuador (18/12 03:00 UTC) con 7 días: vence el 24/12.
    expect(warrantyExpiry(new Date('2026-12-18T03:00:00Z'), 7)).toBe('2026-12-24');
    expect(warrantyExpiry(new Date('2026-12-17T15:00:00Z'), 30)).toBe('2027-01-16');
    expect(warrantyExpiry(new Date(), 0)).toBeNull();
  });

  it('usa valores por defecto y reconoce imágenes por su contenido', () => {
    expect(readRepairSettings({ warrantyDays: 900 }).warrantyDays).toBe(7);
    expect(readRepairSettings({}).privacyNotice).toContain('{empresa}');
    expect(readRepairSettings({ conditions: 'Mis condiciones' }).conditions).toBe('Mis condiciones');
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(Buffer.from('<svg></svg>'))).toBeNull();
  });
});
