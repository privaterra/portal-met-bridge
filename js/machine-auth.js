// machine-auth.js — device authorization for the Meticulous machine's API.
//
// Since backend 0.20 the machine can require that devices on the network are
// paired before they use its API (the `require_authorization` setting, changed
// on the machine itself). A paired device holds a bearer token. This module
// asks the machine whether this app is admitted, pairs it, and keeps the
// tokens — one per machine address.
//
// From the machine's API reference (api.meticulousespresso.com/api-docs, the
// Auth tag, read on 22 December 2026):
//
//   GET  /api/v1/auth/validate       200 { required, local, token_valid, device } — admitted
//                                    401 UNAUTHORIZED — pairing required
//                                    404 — a backend from before device authorization
//   POST /api/v1/auth/request {name} 202 { id, expires_in: 60 } — an Allow / Deny prompt on the dial
//                                    409 REQUEST_PENDING · 429 TOO_MANY_ATTEMPTS (Retry-After)
//   GET  /api/v1/auth/request/<id>   { status: pending | denied | expired | approved (+ code, expires_in) }
//   POST /api/v1/auth/token {code, name}  200 { token, device: { id, name } } · 401 INVALID_CODE · 429
//   POST /api/v1/auth/pairing?mode=grant  200 { code, pair_url, expires_in: 600 } — a paired device lets another in
//
// The token goes out as `Authorization: Bearer <token>` on every /api/v1 call
// and as `auth: { token }` in the Socket.IO handshake. Through this app's own
// server (the /machine/ proxy) it travels as `X-Machine-Authorization`, which
// the proxy turns into `Authorization` for the machine: the proxy never
// forwards the page's own Authorization header.
//
// No DOM. Network calls take a `fetchImpl`, so they are unit-tested.

export const AUTH_DOCS_URL = 'https://api.meticulousespresso.com/api-docs/#http-api/tag/auth';
export const AUTH_POLL_MS = 1500;
export const DEVICE_NAME_MAX = 60;
const TOKEN_RE = /^[A-Za-z0-9._~+/=-]{8,4096}$/;

/** An answer from the machine's auth endpoints that is not a success: `.code` names it. */
export class MachineAuthError extends Error {
  constructor(message, { status = 0, code = '', retryAfterSec = null } = {}) {
    super(message);
    this.name = 'MachineAuthError';
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

/**
 * A pairing code as typed → { code: 'ABCDEFGH', display: 'ABCD-EFGH', valid }.
 * The machine accepts dashes, spaces and lowercase; this only tidies what is
 * shown and refuses what cannot be a code (8 letters or digits).
 */
export function cleanPairingCode(input) {
  const code = String(input ?? '').toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 16);
  const valid = code.length === 8;
  return { code, display: valid ? `${code.slice(0, 4)}-${code.slice(4)}` : code, valid };
}

/** "Chrome on macOS" from a user-agent string, as well as it can be told. */
export function describeBrowser(userAgent = '', platform = '') {
  const ua = String(userAgent);
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'a browser';
  const p = `${ua} ${platform}`;
  const os = /iPhone|iPad|iPod/.test(p) ? 'iOS' : /Android/.test(p) ? 'Android' : /Mac/.test(p) ? 'macOS' : /Win/.test(p) ? 'Windows' : /CrOS/.test(p) ? 'ChromeOS' : /Linux/.test(p) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

/** The name the machine shows for this app unless another is typed. */
export const defaultDeviceName = (userAgent, platform) => `portal-met-bridge (${describeBrowser(userAgent, platform)})`;

/** A device name fit to send: one line, trimmed, at most 60 characters; the fallback when empty. */
export function cleanDeviceName(name, fallback = 'portal-met-bridge') {
  // eslint-disable-next-line no-control-regex
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DEVICE_NAME_MAX);
  return s || fallback;
}

// ------------------------------------------------------------------ tokens --

/** The kept tokens from storage, brought to { '<machine origin>': { token, deviceId, deviceName, pairedAt } }. */
export function cleanTokenStore(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [origin, v] of Object.entries(raw).slice(0, 40)) {
    if (!/^https?:\/\/[a-z0-9.\-[\]:]+$/i.test(origin) || origin.length > 300) continue;
    if (!v || typeof v !== 'object' || typeof v.token !== 'string' || !TOKEN_RE.test(v.token)) continue;
    out[origin.toLowerCase()] = {
      token: v.token,
      deviceId: typeof v.deviceId === 'string' ? v.deviceId.slice(0, 100) : '',
      deviceName: typeof v.deviceName === 'string' ? v.deviceName.slice(0, DEVICE_NAME_MAX) : '',
      pairedAt: Number.isFinite(Number(v.pairedAt)) ? Number(v.pairedAt) : 0,
    };
  }
  return out;
}
/** The pairing kept for a machine address (its origin, e.g. http://192.168.1.20), or null. */
export const tokenFor = (store, origin) => cleanTokenStore(store)[String(origin || '').toLowerCase()] || null;
/** The store with a machine's pairing set — from the answer of exchangeCode(). */
export function withToken(store, origin, { token, device } = {}, { now = Date.now() } = {}) {
  return cleanTokenStore({ ...cleanTokenStore(store), [String(origin).toLowerCase()]: { token, deviceId: device?.id || '', deviceName: device?.name || '', pairedAt: now } });
}
/** The store without a machine's pairing. */
export function withoutToken(store, origin) {
  const next = cleanTokenStore(store);
  delete next[String(origin || '').toLowerCase()];
  return next;
}

/** A token as it may be shown or logged: its first and last characters only. */
export const maskToken = (token) => (typeof token === 'string' && token.length >= 12 ? `${token.slice(0, 4)}…${token.slice(-4)}` : token ? '…' : '');

/**
 * The header that carries the token. Directly to the machine it is
 * Authorization; through this app's server it is X-Machine-Authorization.
 */
export function authHeaders(token, via = 'direct') {
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return {};
  return via === 'server' ? { 'X-Machine-Authorization': `Bearer ${token}` } : { Authorization: `Bearer ${token}` };
}

// ---------------------------------------------------------------- requests --

async function call(fetchImpl, url, { method = 'GET', body, headers = {}, timeoutMs = 8000, signal } = {}) {
  const signals = [AbortSignal.timeout(timeoutMs), signal].filter(Boolean);
  const r = await fetchImpl(url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: signals.length > 1 && typeof AbortSignal.any === 'function' ? AbortSignal.any(signals) : signals[0],
  });
  let json = null;
  try {
    const text = await r.text();
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null; // an HTML error page, an empty body: only the status counts
  }
  const retry = Number(r.headers?.get?.('Retry-After'));
  return { status: r.status, json: json && typeof json === 'object' ? json : null, retryAfterSec: Number.isFinite(retry) && retry > 0 ? Math.min(600, Math.round(retry)) : null };
}

/** The machine's error code from an error body: `data.code`, else `error` when it looks like a code. */
export function errorCode(json) {
  const c = json?.data?.code;
  if (typeof c === 'string' && /^[A-Z_]{3,40}$/.test(c)) return c;
  return typeof json?.error === 'string' && /^[A-Z_]{3,40}$/.test(json.error) ? json.error : '';
}

/** What to tell the person for an answer the machine gave (or could not give). */
export function authMessage(err) {
  const code = err?.code || '';
  const wait = err?.retryAfterSec ? ` Try again in ${err.retryAfterSec} s.` : ' Wait a minute and try again.';
  switch (code) {
    case 'NOT_SUPPORTED':
      return "This machine's software has no device authorization (it is older than the feature): there is nothing to pair, connect as before.";
    case 'REQUEST_PENDING':
      return 'The machine is already showing an access prompt (perhaps from another device). Answer it on the dial, or wait a minute, then ask again.';
    case 'TOO_MANY_ATTEMPTS':
      return `The machine has seen too many attempts and is refusing more for now.${wait}`;
    case 'INVALID_CODE':
      return 'The machine does not know that code: it may be mistyped, more than 10 minutes old, or already used. Get a fresh one from the machine.';
    case 'INVALID_REQUEST':
      return 'The machine refused the request as incomplete (a name or a code was missing).';
    case 'UNAUTHORIZED':
      return 'The machine refused: this app is not paired with it, or its pairing was removed.';
    case 'LOCAL_ONLY':
      return 'The machine only does that from its own screen.';
    case 'DENIED':
      return 'Access was denied on the machine.';
    case 'EXPIRED':
      return 'Nobody answered the prompt on the machine within the minute. Ask again when someone is at the machine.';
    default:
      return err?.status ? `The machine answered HTTP ${err.status}${err?.message && !/^HTTP/.test(err.message) ? ` (${err.message})` : ''}.` : `The machine could not be reached: ${err?.message || err}.`;
  }
}

const fail = (res, fallback) => {
  const code = errorCode(res.json) || fallback || '';
  return new MachineAuthError(res.json?.description || res.json?.error || `HTTP ${res.status}`, { status: res.status, code, retryAfterSec: res.retryAfterSec });
};

/**
 * Ask the machine whether this app may use its API.
 *   { supported: false, admitted: true }                         — an older backend, no authorization at all
 *   { supported: true, admitted: true, required, tokenValid, local, device }
 *   { supported: true, admitted: false, required: true, tokenValid: false }  — pairing needed (or the token no longer counts)
 * Throws when the machine does not answer, or answers something else.
 */
export async function validateAccess({ baseUrl, token = '', via = 'direct', fetchImpl = fetch, timeoutMs = 6000, signal } = {}) {
  const res = await call(fetchImpl, `${baseUrl}/api/v1/auth/validate`, { headers: authHeaders(token, via), timeoutMs, signal });
  if (res.status === 404) return { supported: false, admitted: true, required: false, tokenValid: false, local: false, device: null };
  if (res.status === 401) return { supported: true, admitted: false, required: true, tokenValid: false, local: false, device: null };
  if (res.status !== 200 || !res.json) throw fail(res);
  const d = res.json.device;
  return {
    supported: true,
    admitted: true,
    required: res.json.required === true,
    tokenValid: res.json.token_valid === true,
    local: res.json.local === true,
    device: d && typeof d === 'object' ? { id: typeof d.id === 'string' ? d.id.slice(0, 100) : '', name: typeof d.name === 'string' ? d.name.slice(0, DEVICE_NAME_MAX) : '' } : null,
  };
}

/** Put an Allow / Deny prompt on the machine's dial. → { id, expiresInSec } */
export async function requestAccess({ baseUrl, name, fetchImpl = fetch, signal } = {}) {
  const res = await call(fetchImpl, `${baseUrl}/api/v1/auth/request`, { method: 'POST', body: { name: cleanDeviceName(name) }, signal });
  if (res.status === 404) throw new MachineAuthError('no device authorization on this machine', { status: 404, code: 'NOT_SUPPORTED' });
  if (res.status !== 202 && res.status !== 200) throw fail(res, res.status === 409 ? 'REQUEST_PENDING' : res.status === 429 ? 'TOO_MANY_ATTEMPTS' : res.status === 400 ? 'INVALID_REQUEST' : '');
  const id = res.json?.id;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_.-]{1,120}$/.test(id)) throw new MachineAuthError('the machine gave no request id', { status: res.status });
  const exp = Number(res.json.expires_in);
  return { id, expiresInSec: Number.isFinite(exp) && exp > 0 ? Math.min(600, exp) : 60 };
}

/** How an access request stands. → { status: 'pending' | 'denied' | 'expired' | 'approved', code? } */
export async function pollAccess({ baseUrl, id, fetchImpl = fetch, signal } = {}) {
  const res = await call(fetchImpl, `${baseUrl}/api/v1/auth/request/${encodeURIComponent(id)}`, { signal });
  if (res.status === 404) return { status: 'expired' }; // the machine no longer knows the request
  if (res.status !== 200 || !res.json) throw fail(res);
  const status = ['pending', 'denied', 'expired', 'approved'].includes(res.json.status) ? res.json.status : 'pending';
  if (status !== 'approved') return { status };
  const { code, valid } = cleanPairingCode(res.json.code);
  if (!valid) throw new MachineAuthError('the machine approved the request but gave no pairing code', { status: 200 });
  return { status, code };
}

/**
 * Wait for someone at the machine to answer the prompt.
 * → { status: 'approved', code } | { status: 'denied' } | { status: 'expired' } | { status: 'cancelled' }
 * `onTick(secondsLeft)` is called before every poll. A poll that fails is tried again until time runs out.
 */
export async function waitForApproval({ baseUrl, id, expiresInSec = 60, fetchImpl = fetch, signal, onTick, pollMs = AUTH_POLL_MS, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const until = now() + (expiresInSec + 3) * 1000; // a little past the machine's own limit, so its "expired" is seen
  while (now() < until) {
    if (signal?.aborted) return { status: 'cancelled' };
    onTick?.(Math.max(0, Math.ceil((until - 3000 - now()) / 1000)));
    try {
      const r = await pollAccess({ baseUrl, id, fetchImpl, signal });
      if (r.status !== 'pending') return r;
    } catch (err) {
      if (signal?.aborted) return { status: 'cancelled' };
      if (err instanceof MachineAuthError && err.status >= 400 && err.status < 500) throw err; // the machine said no in a way that waiting will not change
    }
    await sleep(pollMs);
  }
  return { status: 'expired' };
}

/** Spend a pairing code. → { token, device: { id, name } } */
export async function exchangeCode({ baseUrl, code, name, fetchImpl = fetch, signal } = {}) {
  const c = cleanPairingCode(code);
  if (!c.valid) throw new MachineAuthError('a pairing code has 8 letters or digits', { code: 'INVALID_CODE' });
  const res = await call(fetchImpl, `${baseUrl}/api/v1/auth/token`, { method: 'POST', body: { code: c.display, name: cleanDeviceName(name) }, signal });
  if (res.status === 404) throw new MachineAuthError('no device authorization on this machine', { status: 404, code: 'NOT_SUPPORTED' });
  if (res.status !== 200 || !res.json) throw fail(res, res.status === 401 ? 'INVALID_CODE' : res.status === 429 ? 'TOO_MANY_ATTEMPTS' : res.status === 400 ? 'INVALID_REQUEST' : '');
  const token = res.json.token;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new MachineAuthError('the machine answered without a usable token', { status: 200 });
  const d = res.json.device && typeof res.json.device === 'object' ? res.json.device : {};
  return { token, device: { id: typeof d.id === 'string' ? d.id.slice(0, 100) : '', name: typeof d.name === 'string' ? d.name.slice(0, DEVICE_NAME_MAX) : cleanDeviceName(name) } };
}

/** As a paired device, get a one-time code that lets another device in. → { code, display, pairUrl, expiresInSec } */
export async function grantCode({ baseUrl, token, via = 'direct', fetchImpl = fetch, signal } = {}) {
  const res = await call(fetchImpl, `${baseUrl}/api/v1/auth/pairing?mode=grant`, { method: 'POST', headers: authHeaders(token, via), signal });
  if (res.status === 404) throw new MachineAuthError('no device authorization on this machine', { status: 404, code: 'NOT_SUPPORTED' });
  if (res.status !== 200 || !res.json) throw fail(res, res.status === 401 ? 'UNAUTHORIZED' : res.status === 403 ? 'LOCAL_ONLY' : '');
  const c = cleanPairingCode(res.json.code);
  if (!c.valid) throw new MachineAuthError('the machine gave no pairing code', { status: 200 });
  const exp = Number(res.json.expires_in);
  const url = typeof res.json.pair_url === 'string' && /^https?:\/\//i.test(res.json.pair_url) ? res.json.pair_url.slice(0, 300) : '';
  return { code: c.code, display: c.display, pairUrl: url, expiresInSec: Number.isFinite(exp) && exp > 0 ? Math.min(3600, exp) : 600 };
}

/**
 * Where this app stands with a machine, in a sentence, for Settings.
 * `access` is validateAccess()'s answer (null when the machine has not been asked), `entry` the kept pairing.
 * → { level: 'ok' | 'warn' | 'idle', text, needsPairing, canGrant }
 */
export function describeAccess(access, entry, { fmtDate = (ms) => new Date(ms).toLocaleDateString() } = {}) {
  const paired = entry ? `paired as “${entry.deviceName || 'this app'}”${entry.pairedAt ? ` since ${fmtDate(entry.pairedAt)}` : ''}` : '';
  if (!access) return { level: 'idle', text: entry ? `This app is ${paired}. Connect or test the connection to check that the machine still accepts it.` : 'Not checked yet: connect, or test the connection, to see whether this machine asks for authorization.', needsPairing: false, canGrant: false };
  if (!access.supported) return { level: 'ok', text: "This machine's software has no device authorization (it is older than the feature): nothing to pair.", needsPairing: false, canGrant: false };
  if (!access.admitted) return { level: 'warn', text: entry ? `The machine asks for authorization and no longer accepts this app's pairing (${paired}) — it was removed on the machine, or every device was signed out. Pair again.` : 'The machine asks for authorization, and this app is not paired with it yet.', needsPairing: true, canGrant: false };
  if (access.tokenValid) return { level: 'ok', text: `The machine ${access.required ? 'asks for authorization' : 'does not ask for authorization at the moment'}, and this app is ${paired || `paired as “${access.device?.name || 'this app'}”`}.`, needsPairing: false, canGrant: true };
  if (access.required) return { level: 'ok', text: `The machine asks for authorization and admits this page without a pairing${access.local ? ' (it runs on the machine itself)' : ''}.`, needsPairing: false, canGrant: false };
  return { level: 'ok', text: `The machine does not ask for authorization: any device on the network may use it.${entry ? ` A pairing is kept for it (${paired}) but the machine does not accept it any more; it is only needed if authorization is switched on.` : ' If it is switched on later (on the machine itself), this app will ask to be paired.'}`, needsPairing: false, canGrant: false };
}
