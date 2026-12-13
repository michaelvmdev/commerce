import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { type TotpService } from '../../application/ports';
import { type SecretCipher } from './secret-cipher';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
/** Pasos de tolerancia a cada lado (±30 s) por desfase de reloj del teléfono. */
const WINDOW = 1;

export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function base32Decode(text: string): Buffer {
  const clean = text.replace(/[\s=]/g, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const char of clean) {
    const index = BASE32_ALPHABET.indexOf(char);
    if (index === -1) throw new Error(`Carácter base32 inválido: ${char}`);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** HOTP (RFC 4226) con HMAC-SHA1. */
export function hotp(secret: Uint8Array, counter: number, digits = DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hmac = createHmac('sha1', secret).update(message).digest();
  const offset = hmac[hmac.length - 1]! & 0x0f;
  const binary = hmac.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** TOTP (RFC 6238) en un instante. */
export function totpAt(secret: Uint8Array, at: Date, digits = DIGITS): string {
  return hotp(secret, Math.floor(at.getTime() / 1000 / STEP_SECONDS), digits);
}

export function verifyTotp(secret: Uint8Array, code: string, at: Date): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const counter = Math.floor(at.getTime() / 1000 / STEP_SECONDS);
  let valid = false;
  for (let delta = -WINDOW; delta <= WINDOW; delta++) {
    // Sin cortocircuito: mismo trabajo para códigos válidos e inválidos.
    valid = timingSafeEqual(Buffer.from(hotp(secret, counter + delta)), Buffer.from(code)) || valid;
  }
  return valid;
}

/** Adaptador TOTP: secreto de 160 bits cifrado con la clave maestra. */
export class RfcTotpService implements TotpService {
  constructor(
    private readonly cipher: SecretCipher,
    private readonly issuer: string,
  ) {}

  async createEnrollment(accountName: string) {
    const secretBytes = randomBytes(20);
    const secret = base32Encode(secretBytes);
    const label = encodeURIComponent(`${this.issuer}:${accountName}`);
    const params = new URLSearchParams({
      secret,
      issuer: this.issuer,
      algorithm: 'SHA1',
      digits: String(DIGITS),
      period: String(STEP_SECONDS),
    });
    return {
      encryptedSecret: this.cipher.encrypt(secretBytes),
      secret,
      otpauthUri: `otpauth://totp/${label}?${params.toString()}`,
    };
  }

  async verify(encryptedSecret: string, code: string, at: Date): Promise<boolean> {
    return verifyTotp(this.cipher.decrypt(encryptedSecret), code, at);
  }
}
