import test from 'node:test';
import assert from 'node:assert/strict';
import { request, ensureCsrf, resetCsrf } from '../src/api/client.js';
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json'}});
test('client handles CSRF, invalid sessions, obsolete accounts and transport failures',async t=>{
  const originalFetch=globalThis.fetch, originalWindow=globalThis.window;
  globalThis.window=new EventTarget();
  t.after(()=>{globalThis.fetch=originalFetch;globalThis.window=originalWindow;});
  await t.test('concurrent CSRF initialization deduplicates network work',async()=>{
    resetCsrf();let calls=0;
    globalThis.fetch=async()=>{++calls;return json({csrfToken:'test-token'});};
    await Promise.all([ensureCsrf(),ensureCsrf(),ensureCsrf()]);assert.equal(calls,1);
  });
  await t.test('simultaneous account reads share one request',async()=>{
    let calls=0;globalThis.fetch=async()=>{++calls;return json({user:null});};
    await Promise.all([request('/api/auth/me'),request('/api/auth/me')]);assert.equal(calls,1);
  });
  await t.test('only explicit pre-operation CSRF failures retry mutations',async()=>{
    let calls=0;
    globalThis.fetch=async url=>{++calls;return url.endsWith('/csrf')?json({csrfToken:'fresh'}):calls===1?json({code:'CSRF_INVALID',error:'expired'},403):json({ok:true});};
    assert.deepEqual(await request('/api/action',{method:'POST'}),{ok:true});assert.equal(calls,3);
    calls=0;globalThis.fetch=async()=>{++calls;throw new Error('Network failed');};
    await assert.rejects(request('/api/action',{method:'POST'}),/Network failed/);assert.equal(calls,1);
  });
  await t.test('incorrect credentials do not trigger global session expiry',async()=>{
    let expired=0;const listener=()=>++expired;window.addEventListener('session-invalid',listener);
    globalThis.fetch=async()=>json({code:'INVALID_CREDENTIALS',error:'Incorrect'},401);
    await assert.rejects(request('/api/auth/login',{method:'POST'}));assert.equal(expired,0);
    globalThis.fetch=async()=>json({code:'SESSION_INVALID',error:'Expired'},401);
    await assert.rejects(request('/api/protected'));assert.equal(expired,1);
    window.removeEventListener('session-invalid',listener);
  });
  await t.test('obsolete account responses cannot expire a newer account',async()=>{
    let resolve,expired=0;const listener=()=>++expired;window.addEventListener('session-invalid',listener);
    globalThis.fetch=()=>new Promise(done=>{resolve=done;});const pending=request('/api/protected');
    resetCsrf();resolve(json({code:'SESSION_INVALID',error:'Expired'},401));await assert.rejects(pending);assert.equal(expired,0);
    window.removeEventListener('session-invalid',listener);
  });
  await t.test('HTML, malformed JSON and invalid account shapes are rejected',async()=>{
    globalThis.fetch=async()=>new Response('<html/>',{headers:{'Content-Type':'text/html'}});
    await assert.rejects(request('/api/auth/me'),/unexpected response/);
    globalThis.fetch=async()=>new Response('{',{headers:{'Content-Type':'application/json'}});await assert.rejects(request('/api/auth/me'));
    globalThis.fetch=async()=>json({});await assert.rejects(request('/api/auth/me'),/Invalid account/);
    globalThis.fetch=async()=>json({rooms:[]});assert.deepEqual(await request('/api/rooms/mine'),{rooms:[]});
  });
});
