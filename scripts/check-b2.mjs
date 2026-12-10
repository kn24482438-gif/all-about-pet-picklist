import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';
import {createB2} from '../cloudflare/b2-storage.mjs';
const db=new DatabaseSync(':memory:');db.exec(await readFile(new URL('../migrations/0002_b2_reservations.sql',import.meta.url),'utf8'));
const fakeDb={prepare(sql){const q=db.prepare(sql);const make=(a=[])=>({bind:(...b)=>make(b),run:async()=>({meta:q.run(...a)})});return make();}};
let next=0;const files=new Map();let authCount=0,uploadCount=0;
const group='b1234567-1234-4321-9abc-123456789012';
const env={DB:fakeDb,B2_KEY_ID:'demo-key',B2_APPLICATION_KEY:'demo-value',B2_BUCKET_NAME:'private-demo'};
const fetcher=async(url,opts={})=>{
  const u=new URL(url);
  if(u.pathname.endsWith('b2_authorize_account')){authCount++;return Response.json({authorizationToken:'token',apiInfo:{storageApi:{apiUrl:'https://api001.backblazeb2.com',downloadUrl:'https://f001.backblazeb2.com',allowed:{buckets:[{id:'demo',name:'private-demo'}],namePrefix:null,capabilities:['listFiles','readFiles','writeFiles','deleteFiles']}}}});}
  if(u.pathname.endsWith('b2_get_upload_url')){uploadCount++;return Response.json({uploadUrl:'https://pod-001.backblaze.com/b2api/v4/b2_upload_file/demo/test',authorizationToken:'upload'});}
  if(u.pathname.startsWith('/b2api/v4/b2_upload_file/')){const name=decodeURIComponent(opts.headers['X-Bz-File-Name']);const id='id-'+(++next);files.set(id,{fileName:name,fileId:id,data:opts.body});return Response.json({fileId:id});}
  if(u.pathname.endsWith('b2_list_file_versions')){const {prefix,maxFileCount}=JSON.parse(opts.body);const all=[...files.values()].filter(x=>x.fileName.startsWith(prefix));return Response.json({files:all.slice(0,maxFileCount).map(({fileName,fileId})=>({fileName,fileId})),nextFileName:all.length>maxFileCount?all[maxFileCount].fileName:null});}
  if(u.pathname.endsWith('b2_delete_file_version')){const f=JSON.parse(opts.body);assert.equal(files.get(f.fileId)?.fileName,f.fileName);files.delete(f.fileId);return Response.json(f);}
  if(u.pathname.startsWith('/file/private-demo/')){const name=decodeURIComponent(u.pathname.slice('/file/private-demo/'.length));const file=[...files.values()].find(x=>x.fileName===name);return file?new Response(file.data):new Response('',{status:404});}
  throw Error('Unexpected URL');
};
const b=createB2(env,fetcher);
await b.reserve(group,1500);
await b.put(group+'/round.json',JSON.stringify({files:[]}));
await b.put(group+'/files/0',new TextEncoder().encode('%PDF-demo'));
assert.deepEqual(await (await b.get(group+'/round.json')).json(),{files:[]});
assert.equal(authCount,1);assert.equal(uploadCount,1);
assert.equal(await b.get(group+'/files/9'),null);
assert.equal(await b.purgeGroup(group),true);
assert.equal(files.size,0);assert.equal(db.prepare('SELECT count(*) AS n FROM picklist_storage_reservations').get().n,0);
db.prepare('INSERT INTO picklist_storage_reservations VALUES (?,?,?)').run('existing',8499999990,0);
await assert.rejects(b.reserve(group,11),error=>error.status===507);
assert.equal(db.prepare('SELECT count(*) AS n FROM picklist_storage_reservations').get().n,1);
console.log('Verified B2 private-bucket adapter, upload token reuse, read, missing file, permanent purge and atomic free-cap reserve.');
