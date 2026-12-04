import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { io } from 'socket.io-client';
import mongoose from 'mongoose';
import { createApplication } from '../server/app.js';
import { connectDatabase, Room, Participant, Assignment, Session, User } from '../server/database.js';
import { CLIENT_URL, SESSION_SECRET, makeClient, request, signup, prepareClient, cookieHeader, connectRoomSocket, waitForSocket } from './support/client.js';

test('security, concurrent mutations and realtime authorization', async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  await connectDatabase(replica.getUri('hardening-test'));
  let app = createApplication({ clientUrl: CLIENT_URL, sessionSecret: SESSION_SECRET });
  const { port } = await app.listen(0);
  let base = `http://127.0.0.1:${port}`;
  const sockets = [];
  t.after(async () => { sockets.forEach(socket => socket.disconnect()); await app.close(); await replica.stop(); });
  const host = makeClient(), a = makeClient(), b = makeClient(), outsider = makeClient();
  for (const [client, username] of [[host,'host'],[a,'alice'],[b,'bob'],[outsider,'outside']]) {
    assert.equal((await signup(base, client, { displayName: 'Same Name', username })).status, 201);
  }
  let code;
  await t.test('signed CSRF tokens initialize concurrently and reject mismatch/expiry/session substitution', async () => {
    const client = makeClient();
    const tokens = await Promise.all(Array.from({ length: 5 }, () => request(base, '/api/auth/csrf', { client })));
    assert.ok(tokens.every(token => token.body.csrfToken));
    host.csrf = '0.invalid';
    const failure = await request(base, '/api/rooms', { client: host, method: 'POST', data: { roomName: 'Blocked' } });
    assert.equal(failure.status, 403); assert.equal(failure.body.code, 'CSRF_INVALID');
    host.csrf = tokens[0].body.csrfToken;
    assert.equal((await request(base, '/api/rooms', { client: host, method: 'POST', data: { roomName: 'Blocked' } })).status, 403);
    await prepareClient(base, host);
    const timestamp = String(Math.floor(Date.now()/1000)-7200);
    const token = host.cookies.get('secret_santa_session');
    host.csrf = `${timestamp}.${crypto.createHmac('sha256',SESSION_SECRET).update(`csrf:${token}:${timestamp}`).digest('hex')}`;
    assert.equal((await request(base, '/api/rooms', { client: host, method: 'POST', data: { roomName: 'Blocked' } })).status, 403);
    await prepareClient(base, host);
  });
  await t.test('invalid credentials and oversized passwords preserve existing sessions', async () => {
    const bad = await request(base, '/api/auth/login', { client: host, method: 'POST', data: { username: 'host', password: 'x'.repeat(129) } });
    assert.equal(bad.status, 401); assert.equal(bad.body.code, 'INVALID_CREDENTIALS');
    assert.equal((await request(base, '/api/auth/me', { client: host })).body.user.username, 'host');
  });
  await t.test('independently issued device sessions survive another device logout', async () => {
    const device = await prepareClient(base);
    assert.equal((await request(base, '/api/auth/login', { client: device, method: 'POST', data: { username: 'ALICE', password: 'gift-season-2026' } })).status,200);
    assert.notEqual(device.cookies.get('secret_santa_session'),a.cookies.get('secret_santa_session'));
    await request(base, '/api/auth/logout', { client: device, method: 'POST' });
    assert.equal((await request(base, '/api/auth/me', { client: a })).body.user.username,'alice');
  });
  await t.test('API 404, malformed JSON, body limits and readiness use JSON statuses', async () => {
    assert.equal((await request(base, '/api/unknown')).status,404);
    const malformed = await fetch(`${base}/api/auth/login`, {method:'POST',headers:{'Content-Type':'application/json'},body:'{'});
    assert.equal(malformed.status,400); assert.equal((await malformed.json()).code,'INVALID_REQUEST');
    const oversized = await fetch(`${base}/api/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({x:'x'.repeat(17000)})});
    assert.equal(oversized.status,413);
    assert.equal((await request(base,'/api/health')).status,200);
  });
  await t.test('invitation validation and simultaneous membership uniqueness',async () => {
    assert.equal((await request(base,'/api/rooms/BAD/preview')).status,404);
    const created = await request(base,'/api/rooms',{client:host,method:'POST',data:{roomName:'Concurrency'}}); code=created.body.code;
    const joins=await Promise.all([a,a,b].map(client=>request(base,`/api/rooms/${code}/join`,{client,method:'POST'})));
    assert.ok(joins.every(response=>[200,201].includes(response.status)));
    assert.equal(await Participant.countDocuments({roomId:(await Room.findOne({code}))._id}),3);
    const view=await request(base,`/api/rooms/${code}`,{client:host});
    assert.equal(new Set(view.body.participants.map(p=>p.username)).size,3);
  });
  await t.test('polling and websocket origins reject unauthorized browsers',async () => {
    for(const transport of ['polling','websocket']) {
      const socket=io(base,{autoConnect:false,reconnection:false,auth:{code},transports:[transport],extraHeaders:{Cookie:cookieHeader(host),Origin:'https://evil.example'}});
      sockets.push(socket); const rejected=waitForSocket(socket,'connect_error'); socket.connect(); await rejected;
    }
  });
  await t.test('membership revocation notifies both transports and denies private access',async () => {
    const active=[];
    for(const transport of ['polling','websocket']) {
      const socket=io(base,{autoConnect:false,auth:{code},transports:[transport],extraHeaders:{Cookie:cookieHeader(a),Origin:CLIENT_URL}});
      sockets.push(socket); const connected=waitForSocket(socket,'connect');socket.connect();await connected;active.push(socket);
    }
    const view=await request(base,`/api/rooms/${code}`,{client:a});
    const revoked=active.map(socket=>waitForSocket(socket,'room:membership-revoked'));
    assert.equal((await request(base,`/api/rooms/${code}/participants/${view.body.currentParticipantId}`,{client:host,method:'DELETE'})).status,200);
    await Promise.all(revoked);
    assert.equal((await request(base,`/api/rooms/${code}`,{client:a})).status,403);
    assert.equal((await request(base,'/api/rooms/mine',{client:a})).body.rooms.length,0);
  });
  await t.test('concurrent join and draw produce a complete immutable derangement',async () => {
    await request(base,`/api/rooms/${code}/join`,{client:a,method:'POST'});
    const results=await Promise.all([request(base,`/api/rooms/${code}/join`,{client:outsider,method:'POST'}),request(base,`/api/rooms/${code}/start`,{client:host,method:'POST'})]);
    assert.equal(results[1].status,200);assert.ok([201,409].includes(results[0].status));
    const room=await Room.findOne({code});const participants=await Participant.find({roomId:room._id});const assignments=await Assignment.find({roomId:room._id});
    assert.equal(assignments.length,participants.length);assert.equal(new Set(assignments.map(x=>String(x.recipientId))).size,participants.length);
    assignments.forEach(x=>assert.notEqual(String(x.giverId),String(x.recipientId)));
    const view=await request(base,`/api/rooms/${code}`,{client:a});assert.ok(view.body.recipientUsername);assert.equal('assignments' in view.body,false);
    assert.equal((await request(base,`/api/rooms/${code}/leave`,{client:a,method:'POST'})).status,409);
  });
  for(const operation of ['leave','remove']) await t.test(`concurrent ${operation} and draw never leave orphaned assignments`,async()=>{
    const created=await request(base,'/api/rooms',{client:host,method:'POST',data:{roomName:operation}});const roomCode=created.body.code;
    for(const client of [a,b,outsider]) await request(base,`/api/rooms/${roomCode}/join`,{client,method:'POST'});
    const member=await request(base,`/api/rooms/${roomCode}`,{client:a});
    const route=operation==='leave'?`/api/rooms/${roomCode}/leave`:`/api/rooms/${roomCode}/participants/${member.body.currentParticipantId}`;
    const results=await Promise.all([request(base,route,{client:operation==='leave'?a:host,method:operation==='leave'?'POST':'DELETE'}),request(base,`/api/rooms/${roomCode}/start`,{client:host,method:'POST'})]);
    assert.equal(results[1].status,200);assert.ok([200,409].includes(results[0].status));
    const room=await Room.findOne({code:roomCode});const people=await Participant.find({roomId:room._id});const assignments=await Assignment.find({roomId:room._id});
    assert.equal(assignments.length,people.length);const ids=new Set(people.map(p=>String(p._id)));assignments.forEach(x=>{assert.ok(ids.has(String(x.giverId)));assert.ok(ids.has(String(x.recipientId)));});
  });
  await t.test('concurrent deletion and membership mutation return meaningful responses without orphans',async()=>{
    const created=await request(base,'/api/rooms',{client:host,method:'POST',data:{roomName:'Deleted'}});const roomCode=created.body.code;const room=await Room.findOne({code:roomCode});
    const results=await Promise.all([request(base,`/api/rooms/${roomCode}/join`,{client:a,method:'POST'}),request(base,`/api/rooms/${roomCode}`,{client:host,method:'DELETE'})]);
    assert.ok(results.every(x=>[200,201,404,409].includes(x.status)));
    if (results[1].status === 409) assert.equal((await request(base,`/api/rooms/${roomCode}`,{client:host,method:'DELETE'})).status,200);
    assert.equal(await Participant.countDocuments({roomId:room._id}),0);assert.equal(await Assignment.countDocuments({roomId:room._id}),0);
  });
  await t.test('superseding a browser session revokes its previous cookie only',async()=>{
    const old={cookies:new Map(a.cookies),csrf:a.csrf};
    assert.equal((await request(base,'/api/auth/login',{client:a,method:'POST',data:{username:'bob',password:'gift-season-2026'}})).status,200);
    assert.equal((await request(base,'/api/auth/me',{client:old})).body.user,null);
    assert.equal((await request(base,'/api/auth/me',{client:b})).body.user.username,'bob');
  });
  await t.test('sensitive responses disable caching',async()=>{
    const response=await fetch(`${base}/api/auth/me`,{headers:{Cookie:cookieHeader(host)}});assert.equal(response.headers.get('cache-control'),'no-store');
  });
  await t.test('legacy credentials preserve IDs and assignments under concurrent transfer', async () => {
    const room = await Room.create({ code: 'OLD123', name: 'Legacy', drawStartedAt: new Date() });
    const token = crypto.randomBytes(32).toString('base64url');
    const person = await Participant.create({ roomId: room._id, name: 'Old', isHost: true,
      sessionHash: crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex') });
    const peer = await Participant.create({ roomId: room._id, name: 'Other' });
    const assignment = await Assignment.create({ roomId: room._id, giverId: person._id, recipientId: peer._id });
    const wrong = await request(base, '/api/rooms/OLD123/link-legacy', { client: host, method: 'POST', data: { legacyToken: 'x'.repeat(43) } });
    assert.equal(wrong.status,404);
    const transfers = await Promise.all([host,b].map(client => request(base, '/api/rooms/OLD123/link-legacy', { client, method:'POST',data:{legacyToken:token} })));
    assert.deepEqual(transfers.map(x=>x.status).sort(),[200,404]);
    assert.ok(await Participant.findById(person._id));
    assert.equal(String((await Assignment.findById(assignment._id)).giverId),String(person._id));
  });
  await t.test('legacy password hashes are verified and upgraded without changing accounts', async () => {
    const user = await User.findOne({ normalizedUsername:'host' });
    const salt=crypto.randomBytes(16), key=crypto.scryptSync('gift-season-2026',salt,64,{N:16384,r:8,p:1});
    await User.updateOne({_id:user._id},{$set:{passwordHash:`scrypt$${salt.toString('base64url')}$${key.toString('base64url')}`}});
    const client=await prepareClient(base);
    const response=await request(base,'/api/auth/login',{client,method:'POST',data:{username:'host',password:'gift-season-2026'}});
    assert.equal(response.status,200);assert.equal(response.body.user.id,String(user._id));
    assert.ok((await User.findById(user._id)).passwordHash.startsWith('scrypt$v2$131072$8$1$'));
  });
  await t.test('missing completed assignment produces an explicit recoverable error',async()=>{
    const room=await Room.findOne({code});const user=await User.findOne({normalizedUsername:'bob'});
    const member=await Participant.findOne({roomId:room._id,userId:user._id});
    await Assignment.deleteOne({roomId:room._id,giverId:member._id});
    const response=await request(base,`/api/rooms/${code}`,{client:b});
    assert.equal(response.status,200);assert.match(response.body.assignmentError,/unavailable/);assert.equal(response.body.recipientName,null);
  });
  await t.test('session expiry emits explicit socket revocation for both transports', async()=>{
    const room=await Room.findOne({code});
    for (const transport of ['polling','websocket']) {
      const client=await prepareClient(base);
      assert.equal((await request(base,'/api/auth/login',{client,method:'POST',data:{username:'host',password:'gift-season-2026'}})).status,200);
      const token=client.cookies.get('secret_santa_session');
      await Session.updateOne({tokenHash:crypto.createHmac('sha256',SESSION_SECRET).update(token).digest('hex')},{$set:{expiresAt:new Date(Date.now()+700)}});
      const socket=io(base,{autoConnect:false,reconnection:false,auth:{code:room.code},transports:[transport],extraHeaders:{Cookie:cookieHeader(client),Origin:CLIENT_URL}});
      sockets.push(socket);const connected=waitForSocket(socket,'connect');socket.connect();await connected;
      await waitForSocket(socket,'session:revoked');
    }
  });
  await t.test('completed assignments and private recipient survive application restart',async()=>{
    const before=await request(base,`/api/rooms/${code}`,{client:host});
    const snapshot=JSON.stringify(await Assignment.find().sort({_id:1}).lean());
    await app.close();
    await connectDatabase(replica.getUri('hardening-test'));
    app=createApplication({clientUrl:CLIENT_URL,sessionSecret:SESSION_SECRET});
    const address=await app.listen(0);base=`http://127.0.0.1:${address.port}`;
    const after=await request(base,`/api/rooms/${code}`,{client:host});
    assert.equal(after.status,200);assert.equal(after.body.recipientIdentifier,before.body.recipientIdentifier);
    assert.equal(JSON.stringify(await Assignment.find().sort({_id:1}).lean()),snapshot);
  });
  await t.test('production serves the client while keeping API 404 JSON and authentication cookies secure',async()=>{
    const production=createApplication({clientUrl:'https://santa.example',sessionSecret:SESSION_SECRET,production:true});
    const address=await production.listen(0),origin=`http://127.0.0.1:${address.port}`;
    try {
      const page=await fetch(origin+'/room/ABC123');assert.match(page.headers.get('content-type'),/text\/html/);
      assert.match(page.headers.get('content-security-policy'),/fonts.googleapis.com/);
      const missing=await fetch(origin+'/api/unknown');assert.equal(missing.status,404);assert.equal((await missing.json()).code,'NOT_FOUND');
      const token=await (await fetch(origin+'/api/auth/csrf')).json();
      const login=await fetch(origin+'/api/auth/login',{method:'POST',headers:{Origin:'https://santa.example','Content-Type':'application/json','X-CSRF-Token':token.csrfToken},body:JSON.stringify({username:'host',password:'gift-season-2026'})});
      assert.equal(login.status,200);const cookie=login.headers.get('set-cookie');
      for(const flag of ['Secure','HttpOnly','SameSite=Lax','Path=/']) assert.ok(cookie.includes(flag));
    } finally { await new Promise(resolve=>production.io.close(resolve)); }
  });
  await t.test('database outage reports unavailable without pretending authentication was lost',async()=>{
    await mongoose.disconnect();
    assert.equal((await request(base,'/api/health')).status,503);
    assert.equal((await request(base,'/api/auth/me',{client:host})).status,503);
  });
});
