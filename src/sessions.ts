import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { isSecure } from './http';

export const OPERATOR_COOKIE = 'operator_session';
export const SESSION_MS = 12 * 60 * 60_000;

const OPERATOR_DOMAIN = 'multi-tenant-voice-starter:operator-session:v1';
const OPERATOR_BINDING_DOMAIN = 'multi-tenant-voice-starter:operator-password:v1';

export interface SessionCodec {
  operatorCookie(req: Request, now: number): string;
  clearOperatorCookie(req: Request): string;
  readOperator(cookieHeader: string | null | undefined, now: number): boolean;
}

const flags = (req: Request, maxAgeSeconds: number) => `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${isSecure(req) ? '; Secure' : ''}`;

function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

// The operator cookie is bound to the configured operator password, so changing OPERATOR_PASSWORD ends operator sessions.
export function createSessionCodec(secret: string, operatorPassword: string): SessionCodec {
  const sign = (payload: string) => createHmac('sha256', secret).update(`${OPERATOR_DOMAIN}\n${payload}`).digest('base64url');
  const binding = scryptSync(operatorPassword, `${secret}\n${OPERATOR_BINDING_DOMAIN}`, 12).toString('base64url');
  const seconds = SESSION_MS / 1000;

  return {
    operatorCookie(req, now) {
      const expires = String(now + SESSION_MS);
      return `${OPERATOR_COOKIE}=${expires}.${sign(`${expires}.${binding}`)}; ${flags(req, seconds)}`;
    },
    clearOperatorCookie: (req) => `${OPERATOR_COOKIE}=; ${flags(req, 0)}`,
    readOperator(header, now) {
      const [expires, signature, extra] = (readCookie(header, OPERATOR_COOKIE) ?? '').split('.');
      if (expires === undefined || !/^\d{1,16}$/.test(expires) || Number(expires) <= now || signature === undefined || extra !== undefined) return false;
      const expected = Buffer.from(sign(`${expires}.${binding}`));
      const given = Buffer.from(signature);
      return expected.length === given.length && timingSafeEqual(expected, given);
    },
  };
}
