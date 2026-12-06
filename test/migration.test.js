import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase, Room, Participant, Assignment, User } from '../server/database.js';
import { createApplication } from '../server/app.js';
import { CLIENT_URL, SESSION_SECRET, makeClient, request, signup } from './support/client.js';
const execute = promisify(execFile);
test('index migration dry run and repeated apply preserve all room documents',async t=>{
  const replica=await MongoMemoryReplSet.create({replSet:{count:1}});
  const uri=replica.getUri('migration-test');
  t.after(async()=>{await disconnectDatabase();await replica.stop();});
  await connectDatabase(uri);
  const room=await Room.create({code:'MIG123',name:'Keep forever'});
  const people=await Participant.create([1,2,3].map(id=>({roomId:room._id,name:`Legacy ${id}`,sessionHash:`hash${id}`})));
  await Assignment.create({roomId:room._id,giverId:people[0]._id,recipientId:people[1]._id});
  await Participant.collection.createIndex({sessionHash:1},{unique:true,sparse:true,name:'custom_legacy_session'});
  await Participant.collection.createIndex({name:1},{name:'keep_nonunique_name'});
  await Participant.collection.dropIndex('roomId_1_userId_1');
  const run=args=>execute(process.execPath,['scripts/migrate.js',...args],{env:{...process.env,MONGODB_URI:uri}});
  const dry=await run([]);assert.match(dry.stdout,/dry-run/);
  assert.ok((await Participant.collection.indexes()).some(x=>x.name==='custom_legacy_session'));
  assert.equal((await Participant.collection.indexes()).some(x=>x.name==='roomId_1_userId_1'),false);
  await run(['--apply']);await run(['--apply']);
  const indexes=await Participant.collection.indexes();
  assert.equal(indexes.some(x=>x.name==='custom_legacy_session'),false);
  assert.ok(indexes.some(x=>x.name==='keep_nonunique_name'));
  assert.ok(indexes.some(x=>x.name==='roomId_1_userId_1'));
  assert.equal(await Room.countDocuments(),1);assert.equal(await Participant.countDocuments(),3);assert.equal(await Assignment.countDocuments(),1);
});

test('startup repairs original non-sparse indexes so accounts can create, join and draw without changing legacy records', async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replica.getUri('startup-index-repair');
  let application;
  t.after(async () => { if (application) await application.close(); else await disconnectDatabase(); await replica.stop(); });
  await connectDatabase(uri);
  const legacyRoom = await Room.create({ code: 'OLD456', name: 'Original room' });
  const legacyPeople = await Participant.create([1, 2, 3].map(id => ({
    roomId: legacyRoom._id, name: `Legacy ${id}`, normalizedName: `legacy ${id}`,
    sessionHash: `old-session-${id}`, recoveryHash: `old-recovery-${id}`, isHost: id === 1
  })));
  await Assignment.create({ roomId: legacyRoom._id, giverId: legacyPeople[0]._id, recipientId: legacyPeople[1]._id });
  for (const key of [{ sessionHash: 1 }, { recoveryHash: 1 }, { roomId: 1, normalizedName: 1 }]) {
    await Participant.collection.createIndex(key, { unique: true });
  }
  await Participant.collection.createIndex({ name: 1 }, { name: 'keep_name_lookup' });
  const originalPeople = JSON.stringify(await Participant.collection.find({ roomId: legacyRoom._id }).sort({ _id: 1 }).toArray());
  const originalAssignments = JSON.stringify(await Assignment.collection.find({ roomId: legacyRoom._id }).toArray());
  const start = async () => {
    application = createApplication({ clientUrl: CLIENT_URL, sessionSecret: SESSION_SECRET, production: false });
    return `http://127.0.0.1:${(await application.listen(0)).port}`;
  };
  let base = await start();
  const clients = [makeClient(), makeClient(), makeClient()];
  for (const [id, client] of clients.entries()) {
    assert.equal((await signup(base, client, { displayName: `Account ${id}`, username: `account_${id}` })).status, 201);
  }
  const created = await request(base, '/api/rooms', { client: clients[0], method: 'POST', data: { roomName: 'New accounts' } });
  assert.equal(created.status, 201);
  const code = created.body.code;
  const blockedJoin = await request(base, `/api/rooms/${code}/join`, { client: clients[1], method: 'POST' });
  assert.equal(blockedJoin.status, 503);
  assert.equal(blockedJoin.body.code, 'DATABASE_INDEX_UPDATE_REQUIRED');
  const blockedCreate = await request(base, '/api/rooms', { client: clients[1], method: 'POST', data: { roomName: 'Another room' } });
  assert.equal(blockedCreate.status, 503);
  assert.equal(blockedCreate.body.code, 'DATABASE_INDEX_UPDATE_REQUIRED');
  await application.close(); application = null;
  await connectDatabase(uri, { migrateIndexes: true });
  const indexes = await Participant.collection.indexes();
  assert.ok(indexes.some(index => index.name === 'roomId_1_userId_1' && index.unique));
  assert.ok(indexes.some(index => index.name === 'keep_name_lookup'));
  assert.ok(indexes.every(index => !['sessionHash_1', 'recoveryHash_1', 'roomId_1_normalizedName_1'].includes(index.name)));
  assert.equal(JSON.stringify(await Participant.collection.find({ roomId: legacyRoom._id }).sort({ _id: 1 }).toArray()), originalPeople);
  assert.equal(JSON.stringify(await Assignment.collection.find({ roomId: legacyRoom._id }).toArray()), originalAssignments);
  base = await start();
  for (const client of clients.slice(1)) assert.equal((await request(base, `/api/rooms/${code}/join`, { client, method: 'POST' })).status, 201);
  assert.equal((await request(base, '/api/rooms', { client: clients[1], method: 'POST', data: { roomName: 'Another room' } })).status, 201);
  assert.equal((await request(base, `/api/rooms/${code}/start`, { client: clients[0], method: 'POST' })).status, 200);
  const recipients = [];
  for (const client of clients) {
    const response = await request(base, `/api/rooms/${code}`, { client });
    assert.equal(response.status, 200);
    recipients.push(response.body.recipientUsername);
  }
  assert.equal(new Set(recipients).size, 3);
  await application.close(); application = null;
  await connectDatabase(uri, { migrateIndexes: true });
});

test('index repair stops before changing indexes when duplicate accounts exist', async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replica.getUri('duplicate-preflight');
  t.after(async () => { await disconnectDatabase(); await replica.stop(); });
  await connectDatabase(uri);
  await Participant.collection.createIndex({ sessionHash: 1 }, { unique: true });
  await User.collection.dropIndex('normalizedUsername_1');
  await User.collection.insertMany([1, 2].map(id => ({ displayName: `Duplicate ${id}`, username: 'duplicate', normalizedUsername: 'duplicate', passwordHash: 'preserve' })));
  await disconnectDatabase();
  await assert.rejects(connectDatabase(uri, { migrateIndexes: true }), { name: 'DatabaseIndexMigrationError' });
  assert.ok((await Participant.collection.indexes()).some(index => index.name === 'sessionHash_1'));
  assert.equal(await User.countDocuments(), 2);
});

test('migration dry run leaves an empty database untouched and startup then creates required indexes', async t => {
  const replica = await MongoMemoryReplSet.create({ replSet: { count: 1 } });
  const uri = replica.getUri('empty-dry-run');
  t.after(async () => { await disconnectDatabase(); await replica.stop(); });
  await execute(process.execPath, ['scripts/migrate.js'], { env: { ...process.env, MONGODB_URI: uri } });
  await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
  assert.deepEqual(await mongoose.connection.db.listCollections().toArray(), []);
  await disconnectDatabase();
  await connectDatabase(uri, { migrateIndexes: true });
  assert.ok((await User.collection.indexes()).some(index => index.name === 'normalizedUsername_1' && index.unique));
  assert.ok((await Participant.collection.indexes()).some(index => index.name === 'roomId_1_userId_1' && index.unique));
});
