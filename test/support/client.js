import http from 'node:http';
import { io as createSocket } from 'socket.io-client';
export const CLIENT_URL = 'http://localhost:5173';
export const SESSION_SECRET = 'test-secret-value-that-is-at-least-thirty-two-characters';
export function makeClient() {
  return { cookies: new Map(), csrf: '' };
}

export function cookieHeader(client) {
  return [...client.cookies].map(([key, value]) => `${key}=${value}`).join('; ');
}

function updateCookies(client, response) {
  const setCookies = response.headers['set-cookie'] || [];
  for (const header of setCookies) {
    const [pair, ...attributes] = header.split(';');
    const separator = pair.indexOf('=');
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (attributes.some((attribute) => /^ *Max-Age=0$/i.test(attribute))) client.cookies.delete(name);
    else client.cookies.set(name, value);
  }
}

export function request(base, route, { client = makeClient(), method = 'GET', data, withCsrf = true } = {}) {
  return new Promise((resolve, reject) => {
    const body = data === undefined ? null : JSON.stringify(data);
    const headers = {
      Origin: CLIENT_URL,
      ...(cookieHeader(client) ? { Cookie: cookieHeader(client) } : {}),
      ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      ...(withCsrf && client.csrf && method !== 'GET' ? { 'X-CSRF-Token': client.csrf } : {})
    };
    const httpRequest = http.request(new URL(route, base), { method, agent: false, headers }, (response) => {
      let responseBody = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => {
        updateCookies(client, response);
        const parsed = JSON.parse(responseBody || '{}');
        if (parsed.csrfToken) client.csrf = parsed.csrfToken;
        resolve({ status: response.statusCode, body: parsed, client });
      });
    });
    httpRequest.on('error', reject);
    if (body) httpRequest.write(body);
    httpRequest.end();
  });
}

export async function prepareClient(base, client = makeClient()) {
  await request(base, '/api/auth/csrf', { client });
  return client;
}

export async function signup(base, client, { displayName, username, password = 'gift-season-2026' }) {
  await prepareClient(base, client);
  return request(base, '/api/auth/signup', {
    client,
    method: 'POST',
    data: { displayName, username, password, confirmPassword: password }
  });
}

export function waitForSocket(socket, event, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timeout);
      resolve(payload);
    });
    if (event === 'connect') {
      socket.once('connect_error', (error) => {
        clearTimeout(timeout);
        reject(new Error(`Socket connection failed: ${error.message}; ${error.description || ''}; status=${error.context?.statusCode || ''}`));
      });
    }
  });
}

export function connectRoomSocket(base, client, code) {
  return createSocket(base, {
    auth: { code },
    extraHeaders: { Cookie: cookieHeader(client) },
    withCredentials: true,
    autoConnect: false,
    transports: ['polling']
  });
}
