import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

const VERSION = 'v1';
const INFO = 'multi-tenant-voice-starter:callback-secret:v1';

export interface SecretBox {
  // Encrypts `plain`. `context` is authenticated but not stored, so a sealed value only opens for the same context.
  seal(plain: string, context: string): string;
  // Returns null when the value was tampered with, sealed for another context, or sealed with another key.
  open(sealed: string, context: string): string | null;
}

// AES-256-GCM with a key derived from SECRETS_KEY. The callback secret of a number is sealed with the tenant id and the
// number as context, so a database row copied to another tenant or another number does not decrypt.
export function createSecretBox(secretsKey: string): SecretBox {
  const key = Buffer.from(hkdfSync('sha256', secretsKey, '', INFO, 32));
  return {
    seal(plain, context) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(context));
      const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
      return [VERSION, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
    },
    open(sealed, context) {
      try {
        const [version, iv, tag, body, extra] = sealed.split('.');
        if (version !== VERSION || !iv || !tag || !body || extra !== undefined) return null;
        const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
        decipher.setAAD(Buffer.from(context));
        decipher.setAuthTag(Buffer.from(tag, 'base64url'));
        return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
      } catch {
        return null;
      }
    },
  };
}

// The context a callback secret is sealed with: the tenant and the number it belongs to.
export const secretContext = (tenant: { id: string; number: string | null }): string => `${tenant.id}|${tenant.number ?? ''}`;
