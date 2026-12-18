import {
  ANONYMIZED_BUYER_FIELDS,
  ANONYMIZED_DELIVERY_NOTE,
  ANONYMIZED_SHIP_TO_FIELDS,
} from './anonymization';
import { type BuyerData, type ShipTo } from './sales-order';

// En la BD se fusionan con `jsonb ||`: lo mismo que un spread sobre el objeto guardado.
describe('Anonimización de un cliente (ARCO)', () => {
  it('quita destinatario, teléfono y dirección exacta y deja el Ubigeo', () => {
    const stored: ShipTo = {
      recipientName: 'Ana Torres',
      phone: '+51987654321',
      ubigeoCode: '150122',
      department: 'Lima',
      province: 'Lima',
      district: 'Miraflores',
      addressLine1: 'Av. Larco 123',
      addressLine2: 'Dpto. 401',
      reference: 'Frente al parque',
    };
    expect({ ...stored, ...ANONYMIZED_SHIP_TO_FIELDS }).toEqual({
      recipientName: 'Anonimizado',
      phone: '',
      ubigeoCode: '150122',
      department: 'Lima',
      province: 'Lima',
      district: 'Miraflores',
      addressLine1: 'Anonimizado',
      addressLine2: null,
      reference: null,
    });
  });

  it('conserva lo fiscal del comprobante y quita el contacto', () => {
    const stored: BuyerData = {
      documentType: 'dni',
      documentNumber: '45678912',
      name: 'Ana Torres',
      email: 'ana@correo.pe',
      phone: '+51987654321',
      fiscalAddress: null,
      ecommerceCustomerId: '01890a5d-ac96-774b-bcce-b302099a0001',
    };
    expect({ ...stored, ...ANONYMIZED_BUYER_FIELDS }).toEqual({
      documentType: 'dni',
      documentNumber: '45678912',
      name: 'Ana Torres',
      email: '',
      phone: '',
      fiscalAddress: null,
      ecommerceCustomerId: null,
    });
  });

  it('la nota de entrega no nombra a nadie', () => {
    expect(ANONYMIZED_DELIVERY_NOTE).not.toMatch(/^Recibió /);
  });
});
