export const API_URL = (import.meta.env?.VITE_API_URL || '').replace(/\/+$/, '');
let csrfToken = '';
let csrfPending;
let epoch = 0;
export function resetCsrf() { ++epoch; csrfToken = ''; }
async function read(response) {
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The server returned an unexpected response. Please retry.');
  const data = await response.json();
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid API response. Please retry.');
  return data;
}
export async function ensureCsrf() {
  if (!csrfPending) { const issuedEpoch = epoch; csrfPending = (async () => {
    const response = await fetch(`${API_URL}/api/auth/csrf`, { credentials: 'include', cache: 'no-store' });
    const data = await read(response);
    if (!response.ok || !data.csrfToken) throw new Error('Could not verify this browser session. Please retry.');
    if (issuedEpoch === epoch) csrfToken = data.csrfToken;
  })().finally(() => { csrfPending = undefined; }); }
  return csrfPending;
}
const pendingReads = new Map();
export function request(url, options = {}, retried = false) {
  const method = (options.method || 'GET').toUpperCase();
  if (method !== 'GET' || options.signal || url !== '/api/auth/me') return performRequest(url, options, retried);
  const key = `${epoch}:${url}`;
  if (!pendingReads.has(key)) {
    const pending = performRequest(url, options, retried).finally(() => pendingReads.delete(key));
    pendingReads.set(key, pending);
  }
  return pendingReads.get(key);
}
async function performRequest(url, options = {}, retried = false) {
  const issuedEpoch = epoch;
  const method = (options.method || 'GET').toUpperCase();
  const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
  if (mutation && !csrfToken) await ensureCsrf();
  if (issuedEpoch !== epoch) throw new DOMException('Account changed.', 'AbortError');
  const response = await fetch(`${API_URL}${url}`, {
    ...options, credentials: 'include', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...(mutation ? { 'X-CSRF-Token': csrfToken } : {}), ...options.headers },
    body: options.data === undefined ? options.body : JSON.stringify(options.data)
  });
  const data = await read(response);
  if (!response.ok) {
    // CSRF middleware rejects before side effects. No other mutation is retried.
    if (data.code === 'CSRF_INVALID' && !retried && issuedEpoch === epoch) {
      await ensureCsrf();
      return request(url, options, true);
    }
    if (issuedEpoch === epoch && response.status === 401 && data.code !== 'INVALID_CREDENTIALS') window.dispatchEvent(new Event('session-invalid'));
    throw Object.assign(new Error(data.error || 'The request failed. Please retry.'), { status: response.status, code: data.code });
  }
  if (url === '/api/auth/me' && !(data.user === null || typeof data.user?.id === 'string')) throw new Error('Invalid account response. Please retry.');
  if (url === '/api/rooms/mine' && !Array.isArray(data.rooms)) throw new Error('Invalid rooms response. Please retry.');
  if (method === 'GET' && /^\/api\/rooms\/[A-Za-z0-9]{6}$/.test(url) && (!Array.isArray(data.participants) || !data.currentParticipantId)) throw new Error('Invalid room response. Please retry.');
  return data;
}
