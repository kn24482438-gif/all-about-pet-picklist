import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import worker,{provisionAdmin} from '../dist/server/index.js';

const database = new DatabaseSync(':memory:');
database.exec(await readFile(new URL('../schema.sql',import.meta.url),'utf8'));
const stored = new Map();
const env = {PICKLIST_ADMIN_LOGIN:'test-owner',PICKLIST_PASSWORD_PEPPER:'1'.repeat(64),DB:{
  prepare(sql) {
    const statement=database.prepare(sql);
    const make=(args=[])=>({
      bind:(...bound)=>make(bound),
      first:async()=>statement.get(...args),
      all:async()=>({results:statement.all(...args)}),
      run:async()=>({meta:statement.run(...args)})
    });
    return make();
  },
  async batch(statements) {
    database.exec('BEGIN');
    try {
      const result=[];
      for(const statement of statements) result.push(await statement.run());
      database.exec('COMMIT');
      return result;
    } catch(error) {database.exec('ROLLBACK');throw error;}
  }
},BUCKET:{
  async put(key,value){stored.set(key,value);},
  async delete(keys){for(const key of keys)stored.delete(key);},
  async get(key){return stored.has(key)?{body:stored.get(key),json:async()=>JSON.parse(stored.get(key))}:null;}
}};
const origin='https://picklist.example';
const sessions = {};
const call=(path,{user='',body,requestOrigin=origin}={}) => worker.fetch(new Request(origin+path,{
  method:body===undefined?'GET':'POST',
  headers:{...(sessions[user]?{Cookie:sessions[user]}:{}),...(user==='owner'?{'oai-authenticated-user-id':'owner','oai-authenticated-user-email':'owner@example.test'}:
    user==='outsider'?{'oai-authenticated-user-id':'outsider','oai-authenticated-user-email':'stranger@example.test'}:{}),origin:requestOrigin},
  body:body && (body instanceof FormData?body:JSON.stringify(body))
}),env);
assert.equal((await call('/api/rounds')).status,401);
assert.equal((await call('/api/rounds',{user:'outsider'})).status,401);
assert.equal((await call('/api/rounds',{body:{},requestOrigin:'https://external.example'})).status,403);
assert.equal((await (await call('/api/auth/me',{user:'owner'})).json()).user,null);
await provisionAdmin(env,'TestOwner-password-123');
const ownerLogin=await call('/api/auth/login',{body:{login:'test-owner',password:'TestOwner-password-123'}});
assert.equal(ownerLogin.status,200);
sessions.owner=ownerLogin.headers.get('set-cookie').split(';')[0];
assert.equal((await ownerLogin.json()).user.role,'admin');
const roleAccounts={prep:'importer',picker:'picker',packer:'packer'};
const password='DemoExample-Pass-92';
for (const [user,role] of Object.entries(roleAccounts)) {
  const signup=await call('/api/auth/signup',{body:{login:user,name:user,role,password}});
  assert.equal(signup.status,201);
  assert.deepEqual((await signup.json()).user,{id:database.prepare('SELECT id FROM staff_accounts WHERE login=?').get(user).id,role,name:user,trial:true});
  sessions[user]=signup.headers.get('set-cookie').split(';')[0];
  assert.match(signup.headers.get('set-cookie'),/HttpOnly/);
  assert.equal((await (await call('/api/auth/me',{user})).json()).user.role,role);
}
for (let i=1;i<=22;i++) {
  assert.equal((await call('/api/auth/signup',{body:{login:'extra'+i,name:'Extra '+i,role:'picker',password}})).status,201);
}
assert.equal((await call('/api/auth/signup',{body:{login:'prep',name:'prep',role:'picker',password}})).status,200);
assert.equal((await call('/api/auth/signup',{body:{login:'prep',name:'prep',role:'picker',password:'Incorrect-example-9'}})).status,409);
assert.equal(database.prepare("SELECT role FROM staff_accounts WHERE login='prep'").get().role,'importer');
assert.equal((await call('/api/auth/signup',{body:{login:'fakeowner',name:'Admin',role:'admin',password}})).status,400);
const adminList=await (await call('/api/staff',{user:'owner'})).json();
assert.equal(adminList.staff.length,25);
for(const member of adminList.staff) {
  assert.equal(member.status,'active');
  assert.equal(member.trial,1);
}
database.prepare("UPDATE staff_accounts SET status='pending',trial=0 WHERE login='extra1'").run();
const legacyLogin=await call('/api/auth/login',{body:{login:'extra1',password}});
assert.equal(legacyLogin.status,200);
assert.equal((await legacyLogin.json()).user.trial,true);
assert.equal(database.prepare("SELECT status FROM staff_accounts WHERE login='extra1'").get().status,'active');
database.prepare("UPDATE staff_accounts SET trial=0 WHERE login='extra2'").run();
const realLogin=await call('/api/auth/login',{body:{login:'extra2',password}});
assert.equal(realLogin.status,200);
sessions.real=realLogin.headers.get('set-cookie').split(';')[0];
assert.equal((await realLogin.json()).user.trial,false);
for(const user of Object.keys(roleAccounts)) {
  const login=await call('/api/auth/login',{body:{login:user,password}});
  assert.equal(login.status,200);
  sessions[user]=login.headers.get('set-cookie').split(';')[0];
  assert.equal((await (await call('/api/auth/me',{user})).json()).user.trial,true);
}
assert.equal((await call('/api/staff',{user:'prep'})).status,403);
assert.equal((await call('/api/rounds',{user:'picker',body:{}})).status,403);
const form=new FormData();
form.set('payload',JSON.stringify({name:'รอบทดสอบ Shopee',desk:{lines:[{sku:'sample'}]},
  manifest:{pick:[['pet-food',2]],orders:[{key:'order1',items:[['pet-food',1]],review:false},{key:'order2',items:[],review:true}],unallocated:true}}));
const pdf='%PDF-1.7\nPDF example';
form.append('pdf',new Blob([pdf]),'ต้นฉบับ.pdf');
form.append('type','source');
form.append('pdf',new Blob([pdf]),'AWB.pdf');
form.append('type','awb');
const create=await call('/api/rounds',{user:'prep',body:form});
assert.equal(create.status,201);
const {id}=await create.json();
const path='/api/rounds/'+id;
const state=async(user='picker')=> (await call(path,{user})).json();
const post=(body,user='packer')=>call(path+'/progress',{body,user});
const realCreate=await call('/api/rounds',{user:'owner',body:form});
assert.equal(realCreate.status,201);
const realPath='/api/rounds/'+(await realCreate.json()).id;
assert.equal((await state()).round.trial,true);
assert.deepEqual((await (await call('/api/rounds',{user:'picker'})).json()).rounds.map(r=>r.id),[id]);
assert.deepEqual((await (await call('/api/rounds',{user:'real'})).json()).rounds.map(r=>r.trial),[false]);
assert.equal((await (await call('/api/rounds',{user:'owner'})).json()).rounds.length,2);
for (const [user,other] of [['picker',realPath],['real',path]]) {
  for (const suffix of ['','/progress','/files/0']) assert.equal((await call(other+suffix,{user})).status,404);
  assert.equal((await call(other+'/progress',{user,body:{type:'pick',key:'pet-food',delta:1}})).status,404);
}
assert.equal((await state()).round.phase,'picking');
assert.equal((await state()).data.files.length,1);
assert.equal((await call(path+'/files/1',{user:'picker'})).status,403);
assert.equal((await call(path,{user:'packer'})).status,403);
assert.deepEqual((await (await call('/api/rounds',{user:'packer'})).json()).rounds,[]);
assert.equal((await post({type:'advance',phase:'picking'},'picker')).status,409);
assert.equal((await post({type:'pack',order:'order1',key:'pet-food',delta:1})).status,403);
assert.equal((await post({type:'pick',key:'pet-food',delta:1},'prep')).status,403);
const pick=()=>post({type:'pick',key:'pet-food',delta:1},'picker');
const batchPick={type:'batch',actions:[{type:'pick',key:'pet-food',delta:1},{type:'pick',key:'pet-food',delta:1}]};
assert.equal((await post({...batchPick,actions:[...batchPick.actions,{type:'pick',key:'pet-food',delta:1}]},'picker')).status,409);
assert.equal((await state()).state.pick['pet-food'],undefined);
assert.equal((await post(batchPick,'picker')).status,200);
assert.equal((await state()).state.pick['pet-food'],2);
assert.equal((await pick()).status,409);
assert.equal((await post({type:'advance',phase:'picking'},'picker')).status,200);
assert.equal((await state('packer')).round.phase,'packing');
assert.equal((await state('packer')).data.files.length,2);
assert.equal((await (await call('/api/rounds',{user:'packer'})).json()).rounds[0].id,id);
assert.equal((await post({type:'pack',order:'order1',key:'pet-food',delta:1},'picker')).status,403);
const confirm=(checked,user='packer')=>post({type:'confirmPack',order:'order1',key:'pet-food',checked},user);
assert.equal((await confirm(true)).status,409);
assert.equal((await confirm(true,'picker')).status,403);
assert.equal((await post({type:'pack',order:'order1',key:'pet-food',delta:1})).status,200);
assert.equal((await confirm(true)).status,200);
const confirmationKey=JSON.stringify(['order1','pet-food']);
assert.deepEqual((await state('packer')).state.packConfirmed,[confirmationKey]);
assert.equal((await confirm(false)).status,200);
assert.deepEqual((await state('packer')).state.packConfirmed,[]);
assert.equal((await confirm(true)).status,200);
assert.equal((await post({type:'pack',order:'order1',key:'pet-food',delta:-1})).status,200);
assert.deepEqual((await state('packer')).state.packConfirmed,[]);
assert.equal((await post({type:'batch',actions:[{type:'pack',order:'order1',key:'pet-food',delta:1},{type:'confirmPack',order:'order1',key:'pet-food',checked:true}]})).status,200);
assert.deepEqual((await state('packer')).state.packConfirmed,[confirmationKey]);
assert.equal((await post({type:'advance',phase:'packing'})).status,409);
assert.equal((await post({type:'review',order:'order2',checked:true})).status,200);
assert.equal((await post({type:'review',order:'!unallocated',checked:true})).status,200);
assert.equal((await post({type:'advance',phase:'packing'})).status,200);
assert.equal((await state()).events.length,3);
assert.equal((await state()).round.phase,'done');
const finishedQueue=(await (await call('/api/rounds',{user:'packer'})).json()).rounds;
assert.equal(finishedQueue.filter(round=>round.phase==='packing').length,0);
assert.equal(finishedQueue.filter(round=>round.phase==='done' && round.id===id).length,1);
const completion=(await state('packer')).events.find(event=>event.phase==='done');
assert.equal(completion.actor,'packer');
assert.ok(Number.isFinite(completion.time));
assert.equal(await (await call(path+'/files/0',{user:'packer'})).text(),pdf);
assert.equal((await call(path+'/files/1')).status,401);
const member=adminList.staff.find(item=>item.login==='picker');
assert.equal((await call('/api/staff',{user:'owner',body:{id:member.id,role:'picker',status:'disabled'}})).status,200);
assert.equal((await call('/api/rounds',{user:'picker'})).status,401);
assert.equal((await call('/api/auth/login',{body:{login:'picker',password}})).status,403);
assert.equal((await call('/api/auth/logout',{user:'packer',body:{}})).status,200);
assert.equal((await call('/api/rounds',{user:'packer'})).status,401);
console.log('Verified unlimited trial signup with immediate session, existing pending-account login, workspace isolation, role authorization, stage handoff, file access, revoked sessions and logout.');
// Production cutover: previously unverified sessions cannot access the shared work queue.
env.PICKLIST_REQUIRE_TEAM_CODE=true;
env.PICKLIST_TEAM_CODE='Synthetic-team-code-123';
assert.equal((await (await call('/api/auth/me',{user:'prep'})).json()).user,null);
assert.equal((await call('/api/rounds',{user:'prep'})).status,401);
assert.equal((await call('/api/auth/login',{body:{login:'prep',password}})).status,403);
assert.equal((await call('/api/auth/login',{body:{login:'prep',password,teamCode:'incorrect'}})).status,403);
assert.equal((await call('/api/auth/signup',{body:{login:'new-staff',name:'New Staff',role:'picker',password}})).status,403);
assert.equal((await call('/api/auth/signup',{body:{login:'new-staff',name:'New Staff',role:'picker',password,teamCode:'incorrect'}})).status,403);
const promoted=await call('/api/auth/login',{body:{login:'prep',password,teamCode:env.PICKLIST_TEAM_CODE}});
assert.equal(promoted.status,200);
assert.equal((await promoted.json()).user.trial,false);
sessions.prep=promoted.headers.get('set-cookie').split(';')[0];
assert.equal((await call('/api/auth/login',{body:{login:'prep',password}})).status,200);
assert.equal((await call(path,{user:'prep'})).status,404);
assert.equal((await call('/api/rounds',{user:'prep'})).status,200);
const registered=await call('/api/auth/signup',{body:{login:'new-staff',name:'New Staff',role:'picker',password,teamCode:env.PICKLIST_TEAM_CODE}});
assert.equal(registered.status,201);
assert.equal((await registered.json()).user.trial,false);
sessions['new-staff']=registered.headers.get('set-cookie').split(';')[0];
assert.equal((await call('/api/rounds',{user:'new-staff'})).status,200);
assert.equal((await call(path,{user:'new-staff'})).status,404);
assert.equal((await call('/api/auth/login',{body:{login:'picker',password,teamCode:env.PICKLIST_TEAM_CODE}})).status,403);
delete env.PICKLIST_TEAM_CODE;
assert.equal((await call('/api/auth/signup',{body:{login:'unconfigured',name:'New Staff',role:'picker',password}})).status,503);
console.log('Verified production team code, legacy account activation, blocked unverified sessions, protected historical data, and closed signup if code missing.');
