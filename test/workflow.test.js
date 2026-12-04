import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { io as createSocket } from 'socket.io-client';
import { createApplication } from '../server/app.js';

function jsonRequest(base, route, { token, method = 'GET', data } = {}) {
  return new Promise((resolve, reject) => {
    const body = data ? JSON.stringify(data) : null;
    const request = http.request(new URL(route, base), {
      method,
      agent: false,
      headers: {
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    }, (response) => {
      let responseBody = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => { responseBody += chunk; });
      response.on('end', () => resolve({ status: response.statusCode, body: JSON.parse(responseBody) }));
    });
    request.on('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

function waitForSocket(socket, event) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), 3000);
    socket.once(event, (payload) => {
      clearTimeout(timeout);
      resolve(payload);
    });
  });
}

test('participants can join, recover, see only their own draw, and reconnect after restart', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'secret-santa-test-'));
  const dbPath = path.join(folder, 'test.sqlite');
  let application = createApplication({ dbPath, production: false });
  const address = await application.listen(0);
  let base = `http://127.0.0.1:${address.port}`;
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) {
      socket.disconnect();
      socket.io.engine?.close();
    }
    if (application) {
      await application.close();
    }
    fs.rmSync(folder, { recursive: true, force: true });
  });

  const created = await jsonRequest(base, '/api/rooms', {
    method: 'POST', data: { name: 'Host', roomName: 'Cedar family', budget: '$30' }
  });
  assert.equal(created.status, 201);
  const host = created.body;
  const originalHostToken = host.sessionToken;
  assert.match(host.code, /^[A-HJ-NP-Z2-9]{6}$/);

  const joined = await Promise.all(['Riley', 'Mina'].map((name) =>
    jsonRequest(base, `/api/rooms/${host.code}/join`, { method: 'POST', data: { name } })
  ));
  assert.deepEqual(joined.map((result) => result.status), [201, 201]);
  const participants = [host, ...joined.map((result) => result.body)];

  const extraGuest = await jsonRequest(base, `/api/rooms/${host.code}/join`, {
    method: 'POST', data: { name: 'Temporary guest' }
  });
  assert.equal(extraGuest.status, 201);
  const hostRemoval = await jsonRequest(base, `/api/rooms/${host.code}/participants/${extraGuest.body.participantId}`, {
    method: 'DELETE', token: host.sessionToken
  });
  assert.equal(hostRemoval.status, 200);

  const duplicate = await jsonRequest(base, `/api/rooms/${host.code}/join`, {
    method: 'POST', data: { name: 'rIlEy' }
  });
  assert.equal(duplicate.status, 409);

  const insufficient = await jsonRequest(base, `/api/rooms/${host.code}/start`, {
    method: 'POST', token: participants[1].sessionToken
  });
  assert.equal(insufficient.status, 403);

  const unauthorizedDelete = await jsonRequest(base, `/api/rooms/${host.code}/participants/${participants[2].participantId}`, {
    method: 'DELETE', token: participants[1].sessionToken
  });
  assert.equal(unauthorizedDelete.status, 403);

  for (const person of participants) {
    const socket = createSocket(base, { auth: { code: host.code, token: person.sessionToken }, autoConnect: false, transports: ['websocket'] });
    sockets.push(socket);
    const connected = waitForSocket(socket, 'connect');
    socket.connect();
    await connected;
  }
  const roomUpdate = waitForSocket(sockets[0], 'room:updated');
  const reconnected = waitForSocket(sockets[0], 'connect');
  sockets[0].disconnect();
  sockets[0].connect();
  await reconnected;
  assert.equal((await roomUpdate).participantCount, 3);

  const recovered = await jsonRequest(base, '/api/recover', {
    method: 'POST', data: { code: host.code, recoveryCode: host.recoveryCode }
  });
  assert.equal(recovered.status, 200);
  host.sessionToken = recovered.body.sessionToken;
  sockets[0].disconnect();
  const invalidatedOldSession = await jsonRequest(base, `/api/rooms/${host.code}`, { token: originalHostToken });
  assert.equal(invalidatedOldSession.status, 401);

  const badSocket = createSocket(base, {
    auth: { code: host.code, token: 'not-a-valid-session-token-0000000000' },
    autoConnect: false, reconnection: false, transports: ['websocket']
  });
  sockets.push(badSocket);
  const rejected = waitForSocket(badSocket, 'connect_error');
  badSocket.connect();
  await rejected;

  const beforeDraw = await jsonRequest(base, `/api/rooms/${host.code}`, { token: host.sessionToken });
  assert.equal(beforeDraw.status, 200);
  assert.equal(beforeDraw.body.participantCount, 3);
  assert.equal(beforeDraw.body.budget, '$30');

  const onePersonRoom = await jsonRequest(base, '/api/rooms', {
    method: 'POST', data: { name: 'Solo', roomName: 'Just me' }
  });
  const tooSmall = await jsonRequest(base, `/api/rooms/${onePersonRoom.body.code}/start`, {
    method: 'POST', token: onePersonRoom.body.sessionToken
  });
  assert.equal(tooSmall.status, 400);

  const startEvent = waitForSocket(sockets[1], 'draw:started');
  const started = await jsonRequest(base, `/api/rooms/${host.code}/start`, { method: 'POST', token: host.sessionToken });
  assert.equal(started.status, 200);
  assert.deepEqual(await startEvent, { code: host.code });

  const privateViews = await Promise.all(participants.map((person, index) =>
    jsonRequest(base, `/api/rooms/${host.code}`, { token: index === 0 ? host.sessionToken : person.sessionToken })
  ));
  const recipients = privateViews.map((view) => {
    assert.equal(view.status, 200);
    assert.equal(view.body.drawStarted, true);
    assert.equal(typeof view.body.recipientName, 'string');
    assert.equal('assignments' in view.body, false);
    assert.equal('recoveryCode' in view.body, false);
    return view.body.recipientName;
  });
  assert.equal(new Set(recipients).size, 3);
  assert.deepEqual(recipients.slice().sort(), ['Host', 'Mina', 'Riley']);

  const repeatedDraw = await jsonRequest(base, `/api/rooms/${host.code}/start`, { method: 'POST', token: host.sessionToken });
  assert.equal(repeatedDraw.status, 409);
  const lateJoin = await jsonRequest(base, `/api/rooms/${host.code}/join`, { method: 'POST', data: { name: 'Latecomer' } });
  assert.equal(lateJoin.status, 409);

  const credentialStorage = application.db.prepare(`
    SELECT session_hash, recovery_hash FROM participants WHERE room_id = (SELECT id FROM rooms WHERE code = ?)
  `).all(host.code);
  assert.ok(credentialStorage.every((row) => row.session_hash !== host.sessionToken && !row.recovery_hash.includes(host.recoveryCode)));

  for (const socket of sockets) socket.disconnect();
  for (const socket of sockets) socket.io.engine?.close();
  application = await (async () => {
    await application.close();
    return createApplication({ dbPath, production: false });
  })();
  const restartedAddress = await application.listen(0);
  base = `http://127.0.0.1:${restartedAddress.port}`;
  const afterRestart = await jsonRequest(base, `/api/rooms/${host.code}`, { token: host.sessionToken });
  assert.equal(afterRestart.status, 200);
  assert.equal(afterRestart.body.recipientName, recipients[0]);
});
