import { canMove, imageType, normalizeChecklist, phoneKey, readRepairSettings, whatsappNumber } from './repair-rules';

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

  it('valida la lista de revisión', () => {
    expect(normalizeChecklist({ enciende: 'ok', humedad: 'falla', camaras: '' })).toEqual({ enciende: 'ok', humedad: 'falla' });
    expect(() => normalizeChecklist({ inventado: 'ok' })).toThrow();
    expect(() => normalizeChecklist({ enciende: 'tal vez' })).toThrow();
  });

  it('usa valores por defecto y reconoce imágenes por su contenido', () => {
    expect(readRepairSettings({ warrantyDays: 900 }).warrantyDays).toBe(30);
    expect(readRepairSettings({ conditions: 'Mis condiciones' }).conditions).toBe('Mis condiciones');
    expect(imageType(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
    expect(imageType(Buffer.from('<svg></svg>'))).toBeNull();
  });
});
