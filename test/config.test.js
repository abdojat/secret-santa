import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../server/config.js';
import { assertTransactionSupport } from '../server/database.js';

const validEnvironment = {
  PORT: '3000',
  NODE_ENV: 'development',
  MONGODB_URI: 'mongodb://localhost:27017/secret-santa',
  SESSION_SECRET: 'test-secret-value-that-is-at-least-thirty-two-characters',
  CLIENT_URL: 'http://localhost:5173'
};

test('backend configuration validates required values and returns normalized settings', () => {
  assert.deepEqual(loadConfig(validEnvironment), {
    port: 3000,
    nodeEnv: 'development',
    mongoUri: validEnvironment.MONGODB_URI,
    sessionSecret: validEnvironment.SESSION_SECRET,
    clientUrl: validEnvironment.CLIENT_URL
  });
  assert.throws(() => loadConfig({ ...validEnvironment, PORT: '70000' }), /PORT/);
  assert.throws(() => loadConfig({ ...validEnvironment, MONGODB_URI: 'postgres://database' }), /MONGODB_URI/);
  assert.throws(() => loadConfig({ ...validEnvironment, SESSION_SECRET: 'replace_with_secure_random_secret' }), /SESSION_SECRET/);
  assert.throws(() => loadConfig({ ...validEnvironment, CLIENT_URL: 'file:///private' }), /CLIENT_URL/);
  assert.throws(() => {
    const incomplete = { ...validEnvironment };
    delete incomplete.MONGODB_URI;
    loadConfig(incomplete);
  }, /MONGODB_URI/);
});

test('production requires an HTTPS client origin', () => {
  assert.throws(() => loadConfig({ ...validEnvironment, NODE_ENV: 'production' }), /HTTPS/);
  assert.equal(loadConfig({ ...validEnvironment, NODE_ENV: 'production', CLIENT_URL: 'https://santa.example/' }).clientUrl, 'https://santa.example');
});

test('database topology must support transactions', () => {
  assert.doesNotThrow(() => assertTransactionSupport({ setName: 'rs0' }));
  assert.doesNotThrow(() => assertTransactionSupport({ msg: 'isdbgrid' }));
  assert.throws(() => assertTransactionSupport({ isWritablePrimary: true }), {
    name: 'MongoTransactionSupportError',
    message: /replica set or sharded cluster/
  });
});
