import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import { io as createSocket } from 'socket.io-client';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { Assignment, connectDatabase, disconnectDatabase, Participant, Room, Session, User } from '../server/database.js';
import { createApplication } from '../server/app.js';

const CLIENT_URL = 'http://localhost:5173';
const SESSION_SECRET = 'test-secret-value-that-is-at-least-thirty-two-characters';

function makeClient() {
  return { cookies: new Map(), csrf: '' };
}

function cookieHeader(client) {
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

function request(base, route, { client = makeClient(), method = 'GET', data, withCsrf = true } = {}) {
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
        if (route === '/api/auth/csrf') client.csrf = parsed.csrfToken;
        resolve({ status: response.statusCode, body: parsed, client });
      });
    });
    httpRequest.on('error', reject);
    if (body) httpRequest.write(body);
    httpRequest.end();
  });
}

async function prepareClient(base, client = makeClient()) {
  await request(base, '/api/auth/csrf', { client });
  return client;
}

async function signup(base, client, { displayName, username, password = 'gift-season-2026' }) {
  await prepareClient(base, client);
  return request(base, '/api/auth/signup', {
    client,
    method: 'POST',
    data: { displayName, username, password, confirmPassword: password }
  });
}

function waitForSocket(socket, event, timeoutMs = 3000) {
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

function connectRoomSocket(base, client, code) {
  return createSocket(base, {
    auth: { code },
    extraHeaders: { Cookie: cookieHeader(client) },
    withCredentials: true,
    autoConnect: false,
    transports: ['polling']
  });
}

test('accounts persistently own rooms, invitations, membership, and private draws', async (t) => {
  const replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replicaSet.getUri('secret-santa-test'));
  let application = createApplication({
    clientUrl: CLIENT_URL,
    sessionSecret: SESSION_SECRET,
    production: false
  });
  let address = await application.listen(0);
  let base = `http://127.0.0.1:${address.port}`;
  const sockets = [];
  t.after(async () => {
    for (const socket of sockets) {
      socket.disconnect();
      socket.io.engine?.close();
    }
    if (application) await application.close();
    else await disconnectDatabase();
    await replicaSet.stop();
  });

  const hostClient = makeClient();
  hostClient.cookies.set('secret_santa_csrf', 'invalid-token');
  const hostSignup = await signup(base, hostClient, { displayName: 'Holiday Host', username: 'santa_host' });
  assert.equal(hostSignup.status, 201);
  assert.equal(hostSignup.body.user.displayName, 'Holiday Host');
  const hostUser = await User.findOne({ normalizedUsername: 'santa_host' }).lean();
  assert.ok(hostUser.passwordHash.startsWith('scrypt$'));
  assert.notEqual(hostUser.passwordHash, 'gift-season-2026');
  const storedSession = await Session.findOne({ userId: hostUser._id }).lean();
  assert.ok(storedSession.tokenHash);
  assert.ok(!cookieHeader(hostClient).includes(storedSession.tokenHash));

  const duplicateClient = makeClient();
  const duplicateSignup = await signup(base, duplicateClient, {
    displayName: 'Another Host', username: 'SANTA_HOST'
  });
  assert.equal(duplicateSignup.status, 409);

  const invalidLoginClient = await prepareClient(base);
  const invalidLogin = await request(base, '/api/auth/login', {
    client: invalidLoginClient,
    method: 'POST',
    data: { username: 'santa_host', password: 'wrong-password' }
  });
  assert.equal(invalidLogin.status, 401);
  assert.match(invalidLogin.body.error, /username or password/i);

  const missingCsrf = await request(base, '/api/rooms', {
    client: makeClient(),
    method: 'POST',
    data: { roomName: 'No CSRF room' }
  });
  assert.equal(missingCsrf.status, 403);

  const unauthorizedCreate = await request(base, '/api/rooms', {
    client: await prepareClient(base),
    method: 'POST',
    data: { roomName: 'No account room' }
  });
  assert.equal(unauthorizedCreate.status, 401);

  const created = await request(base, '/api/rooms', {
    client: hostClient,
    method: 'POST',
    data: { roomName: 'Cedar family', budget: '$30', name: 'Untrusted host name' }
  });
  assert.equal(created.status, 201);
  const code = created.body.code;
  assert.match(code, /^[A-HJ-NP-Z2-9]{6}$/);
  const hostRoom = await request(base, `/api/rooms/${code}`, { client: hostClient });
  assert.equal(hostRoom.status, 200);
  assert.equal(hostRoom.body.participants[0].name, 'Holiday Host');
  assert.equal(hostRoom.body.participantCount, 1);

  const anonymousClient = await prepareClient(base);
  const preview = await request(base, `/api/rooms/${code}/preview`, { client: anonymousClient });
  assert.deepEqual(Object.keys(preview.body).sort(), ['budget', 'code', 'isMember', 'name'].sort());
  assert.equal(preview.body.isMember, false);
  assert.equal('participants' in preview.body, false);

  const bob = makeClient();
  assert.equal((await signup(base, bob, { displayName: 'Merry', username: 'santa_bob' })).status, 201);
  const bobJoin = await request(base, `/api/rooms/${code}/join`, { client: bob, method: 'POST' });
  assert.equal(bobJoin.status, 201);
  const bobDuplicateJoin = await request(base, `/api/rooms/${code}/join`, { client: bob, method: 'POST' });
  assert.equal(bobDuplicateJoin.status, 200);

  const carol = makeClient();
  await signup(base, carol, { displayName: 'Merry', username: 'santa_carol' });
  const concurrentJoins = await Promise.all([
    request(base, `/api/rooms/${code}/join`, { client: carol, method: 'POST' }),
    request(base, `/api/rooms/${code}/join`, { client: carol, method: 'POST' })
  ]);
  assert.ok(concurrentJoins.every(({ status }) => status === 201 || status === 200));
  assert.equal(await Participant.countDocuments({ roomId: (await Room.findOne({ code }))._id, userId: (await User.findOne({ normalizedUsername: 'santa_carol' }))._id }), 1);

  const dana = makeClient();
  await signup(base, dana, { displayName: 'Dana', username: 'santa_dana' });
  assert.equal((await request(base, `/api/rooms/${code}/join`, { client: dana, method: 'POST' })).status, 201);
  const bobRooms = await request(base, '/api/rooms/mine', { client: bob });
  assert.equal(bobRooms.body.rooms.length, 1);
  assert.equal(bobRooms.body.rooms[0].participantCount, 4);

  const anotherDevice = { cookies: new Map(dana.cookies), csrf: dana.csrf };
  assert.equal((await request(base, `/api/rooms/${code}`, { client: anotherDevice })).status, 200);

  const roomRecord = await Room.findOne({ code });
  const notMember = makeClient();
  await signup(base, notMember, { displayName: 'Not In Room', username: 'santa_guest' });
  assert.equal((await request(base, `/api/rooms/${code}`, { client: notMember })).status, 403);
  const nonHostStart = await request(base, `/api/rooms/${code}/start`, { client: bob, method: 'POST' });
  assert.equal(nonHostStart.status, 403);
  const hostCannotLeave = await request(base, `/api/rooms/${code}/leave`, { client: hostClient, method: 'POST' });
  assert.equal(hostCannotLeave.status, 403);

  const bobLeave = await request(base, `/api/rooms/${code}/leave`, { client: bob, method: 'POST' });
  assert.equal(bobLeave.status, 200);
  assert.equal((await request(base, '/api/rooms/mine', { client: bob })).body.rooms.length, 0);
  assert.equal((await request(base, `/api/rooms/${code}`, { client: bob })).status, 403);

  const hostSocket = connectRoomSocket(base, hostClient, code);
  const hostConnected = waitForSocket(hostSocket, 'connect');
  sockets.push(hostSocket);
  hostSocket.connect();
  await hostConnected;
  const guestSocket = connectRoomSocket(base, notMember, code);
  const guestRejected = waitForSocket(guestSocket, 'connect_error');
  sockets.push(guestSocket);
  guestSocket.connect();
  await guestRejected;

  const startSocketEvent = waitForSocket(hostSocket, 'draw:started');
  const drawRequests = await Promise.all([
    request(base, `/api/rooms/${code}/start`, { client: hostClient, method: 'POST' }),
    request(base, `/api/rooms/${code}/start`, { client: hostClient, method: 'POST' })
  ]);
  assert.deepEqual(drawRequests.map(({ status }) => status).sort(), [200, 409]);
  assert.deepEqual(await startSocketEvent, { code });

  const carolAfterDraw = await request(base, `/api/rooms/${code}/leave`, { client: carol, method: 'POST' });
  assert.equal(carolAfterDraw.status, 409);
  const participants = [hostClient, carol, dana];
  const privateViews = await Promise.all(participants.map((client) => request(base, `/api/rooms/${code}`, { client })));
  const recipients = privateViews.map(({ status, body }) => {
    assert.equal(status, 200);
    assert.equal(body.drawStarted, true);
    assert.equal(typeof body.recipientName, 'string');
    assert.equal('assignments' in body, false);
    return body.recipientName;
  });
  assert.equal(new Set(recipients).size, 3);
  assert.equal(await Assignment.countDocuments({ roomId: roomRecord._id }), 3);
  assert.equal((await request(base, `/api/rooms/${code}/preview`, { client: notMember })).status, 409);

  const deletionEvent = waitForSocket(hostSocket, 'room:deleted');
  const deleted = await request(base, `/api/rooms/${code}`, { client: hostClient, method: 'DELETE' });
  assert.equal(deleted.status, 200);
  assert.deepEqual(await deletionEvent, { code });
  assert.equal(await Room.countDocuments({ code }), 0);
  assert.equal(await Participant.countDocuments({ roomId: roomRecord._id }), 0);
  assert.equal(await Assignment.countDocuments({ roomId: roomRecord._id }), 0);
  assert.equal(await User.countDocuments({}), 5);

  const legacyRoom = await Room.create({ code: 'LEGACY', name: 'Old family room' });
  const legacyToken = crypto.randomBytes(32).toString('base64url');
  await Participant.create({
    roomId: legacyRoom._id,
    name: 'Previous display name',
    normalizedName: 'previous display name',
    sessionHash: crypto.createHmac('sha256', SESSION_SECRET).update(legacyToken).digest('hex'),
    recoveryHash: crypto.createHmac('sha256', SESSION_SECRET).update('legacy-recovery').digest('hex'),
    isHost: true
  });
  const legacyLinked = await request(base, '/api/rooms/LEGACY/link-legacy', {
    client: hostClient,
    method: 'POST',
    data: { legacyToken }
  });
  assert.equal(legacyLinked.status, 200);
  const linkedParticipant = await Participant.findOne({ roomId: legacyRoom._id }).lean();
  assert.equal(linkedParticipant.userId.toString(), hostUser._id.toString());
  assert.equal(linkedParticipant.name, 'Holiday Host');
  assert.equal(linkedParticipant.sessionHash, undefined);
  assert.equal(linkedParticipant.recoveryHash, undefined);

  const secondRoom = await request(base, '/api/rooms', {
    client: hostClient,
    method: 'POST',
    data: { roomName: 'Session expiry room' }
  });
  const guestJoin = await request(base, `/api/rooms/${secondRoom.body.code}/join`, {
    client: notMember,
    method: 'POST'
  });
  assert.equal(guestJoin.status, 201);
  const expiryClient = await prepareClient(base);
  assert.equal((await request(base, '/api/auth/login', {
    client: expiryClient,
    method: 'POST',
    data: { username: 'santa_guest', password: 'gift-season-2026' }
  })).status, 200);
  const expiryToken = expiryClient.cookies.get('secret_santa_session');
  await Session.updateOne({
    tokenHash: crypto.createHmac('sha256', SESSION_SECRET).update(expiryToken).digest('hex')
  }, { $set: { expiresAt: new Date(Date.now() + 1500) } });
  const expirySocket = connectRoomSocket(base, expiryClient, secondRoom.body.code);
  sockets.push(expirySocket);
  const expiryConnected = waitForSocket(expirySocket, 'connect');
  expirySocket.connect();
  await expiryConnected;
  const expiryDisconnected = waitForSocket(expirySocket, 'disconnect');
  assert.equal(await expiryDisconnected, 'io server disconnect');
  const sessionDoc = await Session.findOne({
    tokenHash: crypto.createHmac('sha256', SESSION_SECRET)
      .update(notMember.cookies.get('secret_santa_session')).digest('hex')
  });
  sessionDoc.expiresAt = new Date(Date.now() - 1000);
  await sessionDoc.save();
  assert.equal((await request(base, '/api/auth/me', { client: notMember })).body.user, null);
  assert.equal((await request(base, `/api/rooms/${secondRoom.body.code}`, { client: notMember })).status, 401);

  const logoutClient = makeClient();
  await signup(base, logoutClient, { displayName: 'Logout User', username: 'santa_logout' });
  const logoutResult = await request(base, '/api/auth/logout', { client: logoutClient, method: 'POST' });
  assert.equal(logoutResult.status, 200);
  assert.equal((await request(base, '/api/auth/me', { client: logoutClient })).body.user, null);

  const loginClient = await prepareClient(base);
  const login = await request(base, '/api/auth/login', {
    client: loginClient,
    method: 'POST',
    data: { username: 'SANTA_HOST', password: 'gift-season-2026' }
  });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.id, hostSignup.body.user.id);

  for (const socket of sockets) {
    socket.disconnect();
    socket.io.engine?.close();
  }
  await application.close();
  application = null;
  await connectDatabase(replicaSet.getUri('secret-santa-test'));
  application = createApplication({
    clientUrl: CLIENT_URL,
    sessionSecret: SESSION_SECRET,
    production: false
  });
  address = await application.listen(0);
  base = `http://127.0.0.1:${address.port}`;
  const afterRestart = await request(base, '/api/auth/me', { client: loginClient });
  assert.equal(afterRestart.body.user.username, 'santa_host');
});
