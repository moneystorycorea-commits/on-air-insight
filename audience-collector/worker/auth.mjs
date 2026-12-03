// 리포트 API 인증(데모): HS256 JWT. 운영 전환 시 Cloudflare Access JWT(RS256, JWKS)를 검증하도록 교체해야 한다.
// tenant·role은 토큰에서만 읽는다. 요청 파라미터로 tenant를 바꿀 수 없다.
import { timingSafeEqualHex } from './validate.mjs';

const b64urlToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const bytesToB64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(data)));
}

export async function signDemoJwt(claims, secret) {
  const h = bytesToB64url(new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const p = bytesToB64url(new TextEncoder().encode(JSON.stringify(claims)));
  return `${h}.${p}.${bytesToB64url(await hmac(secret, `${h}.${p}`))}`;
}

export async function verifyJwt(token, { secret, iss, aud }, nowSec) {
  if (!secret || secret.length < 32) return null; // 비밀 미설정이면 전부 거부
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  let header, claims;
  try {
    header = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(b64urlToBytes(parts[1])));
  } catch (e) { return null; }
  if (!header || header.alg !== 'HS256') return null;
  const expected = hex(await hmac(secret, `${parts[0]}.${parts[1]}`));
  let given;
  try { given = hex(b64urlToBytes(parts[2])); } catch (e) { return null; }
  if (!timingSafeEqualHex(expected, given)) return null;
  if (!claims || typeof claims.exp !== 'number' || claims.exp <= nowSec) return null;
  if (typeof claims.nbf === 'number' && claims.nbf > nowSec) return null;
  if (iss && claims.iss !== iss) return null;
  if (aud && claims.aud !== aud) return null;
  if (!['admin', 'customer'].includes(claims.role)) return null;
  if (typeof claims.tenant !== 'string') return null;
  return claims;
}
