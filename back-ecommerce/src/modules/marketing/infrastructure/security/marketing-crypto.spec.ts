import { type AppConfig } from '../../../../config/app-config';
import { HmacMarketingCrypto } from './marketing-crypto';

const configWith = (tokenSecret: string | null) =>
  ({ customerAuth: { tokenSecret } }) as unknown as AppConfig;

const CUSTOMER = '0193a1b2-c3d4-7e5f-8a6b-0000000000aa';

describe('HmacMarketingCrypto', () => {
  const crypto = new HmacMarketingCrypto(configWith('un-secreto-de-prueba-de-32-caracteres'));

  it('firma el id del cliente y lo recupera del enlace de baja', () => {
    const token = crypto.unsubscribeToken(CUSTOMER);
    expect(token).not.toBeNull();
    expect(token).not.toContain(CUSTOMER);
    expect(crypto.verifyUnsubscribe(token!)).toBe(CUSTOMER);
  });

  it('rechaza enlaces alterados, de otra clave o mal formados', () => {
    const token = crypto.unsubscribeToken(CUSTOMER)!;
    const [id, signature] = token.split('.') as [string, string];
    const other = new HmacMarketingCrypto(configWith('otro-secreto-de-prueba-de-32-caracteres'));
    expect(other.verifyUnsubscribe(token)).toBeNull();
    expect(crypto.verifyUnsubscribe(`${id}.${signature.slice(1)}x`)).toBeNull();
    expect(crypto.verifyUnsubscribe(`${id}.${signature.slice(1)}`)).toBeNull();
    expect(crypto.verifyUnsubscribe(id)).toBeNull();
    expect(crypto.verifyUnsubscribe(`${token}.extra`)).toBeNull();
    expect(crypto.verifyUnsubscribe(`AAAA.${signature}`)).toBeNull();
    // Otro id con la firma de este cliente.
    const otherId = Buffer.alloc(16, 0xff).toString('base64url');
    expect(crypto.verifyUnsubscribe(`${otherId}.${signature}`)).toBeNull();
  });

  it('sin CUSTOMER_TOKEN_SECRET no hay enlace de baja', () => {
    const disabled = new HmacMarketingCrypto(configWith(null));
    expect(disabled.unsubscribeToken(CUSTOMER)).toBeNull();
    expect(disabled.verifyUnsubscribe('x.y')).toBeNull();
  });

  it('el resumen es SHA-256 determinista', () => {
    expect(Buffer.from(crypto.digest('semilla')).toString('hex')).toBe(
      Buffer.from(crypto.digest('semilla')).toString('hex'),
    );
    expect(crypto.digest('semilla')).toHaveLength(32);
  });
});
