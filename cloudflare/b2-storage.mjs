// Backblaze B2 Native API, single dedicated private bucket. Request-scoped tokens.
const BASE='https://api.backblazeb2.com/b2api/v4/b2_authorize_account';
const ROOT='picklist/';
const MAX_STORAGE=8_500_000_000;
const groupPattern=/^[a-f\d-]{36}$/i;
const objectPattern=/^[a-f\d-]{36}\/(?:round\.json|files\/\d+)$/i;
const assertKey=key=>{if(!objectPattern.test(key))throw Error('Invalid storage key');return ROOT+key;};
const storageError=(status=503,message='พื้นที่เก็บเอกสารยังไม่พร้อม กรุณาลองใหม่')=>Object.assign(Error(message),{status});
const hex=buffer=>Array.from(new Uint8Array(buffer),x=>x.toString(16).padStart(2,'0')).join('');
const bytes=value=>typeof value==='string'?new TextEncoder().encode(value):value instanceof ArrayBuffer?new Uint8Array(value):value;
const validHost=url=>{try{const p=new URL(url);return p.protocol==='https:'&&p.hostname.endsWith('.backblazeb2.com')&&!p.username&&!p.password;}catch{return false;}};
function validUploadUrl(value) {
  if (validHost(value)) return true;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /^pod-[a-z0-9-]+\.backblaze\.com$/.test(url.hostname) &&
      /^\/b2api\/v[0-9]+\/b2_upload_file\//.test(url.pathname);
  } catch {
    return false;
  }
}
const encodedName=name=>name.split('/').map(encodeURIComponent).join('/');
async function checkedJson(response){
  if(!response.ok)throw storageError(response.status===429?429:503);
  return response.json();
}
export function createB2(env,fetcher=fetch){
  let accountPromise, uploadPromise;
  const authenticate=async()=>{
    if(!env.B2_KEY_ID||!env.B2_APPLICATION_KEY||!env.B2_BUCKET_NAME)throw storageError();
    const response=await fetcher(BASE,{headers:{Authorization:'Basic '+btoa(env.B2_KEY_ID+':'+env.B2_APPLICATION_KEY)},redirect:'manual'});
    const data=await checkedJson(response);
    const info=data.apiInfo?.storageApi,allowed=info?.allowed,targets=allowed?.buckets;
    if(!info||!Array.isArray(targets)||targets.length!==1||targets[0].name!==env.B2_BUCKET_NAME||allowed.namePrefix&&!ROOT.startsWith(allowed.namePrefix)
        ||!['listFiles','readFiles','writeFiles','deleteFiles'].every(c=>allowed.capabilities?.includes(c))
        ||!validHost(info.apiUrl)||!validHost(info.downloadUrl))throw storageError(503,'กรุณาตั้งค่า Application Key ที่จำกัดเฉพาะ bucket ของ Picklist');
    return {token:data.authorizationToken,apiUrl:info.apiUrl,downloadUrl:info.downloadUrl,bucketId:targets[0].id};
  };
  const account=()=>accountPromise??=authenticate();
  async function api(action,params){
    const a=await account();
    return checkedJson(await fetcher(a.apiUrl+'/b2api/v4/'+action,{method:'POST',headers:{Authorization:a.token,'Content-Type':'application/json'},body:JSON.stringify(params),redirect:'manual'}));
  }
  async function uploadUrl(){
    const a=await account();
    const p=await api('b2_get_upload_url',{bucketId:a.bucketId});
    if(!validUploadUrl(p.uploadUrl))throw storageError();return p;
  }
  async function listVersions(prefix,limit=16){
    const a=await account();
    const r=await api('b2_list_file_versions',{bucketId:a.bucketId,prefix,maxFileCount:limit});
    if(!Array.isArray(r.files))throw storageError();
    const files=r.files.filter(f=>typeof f.fileName==='string'&&f.fileName.startsWith(prefix)&&typeof f.fileId==='string');
    return {files,truncated:Boolean(r.nextFileName)};
  }
  async function deleteVersions(files){
    for(const f of files)await api('b2_delete_file_version',{fileName:f.fileName,fileId:f.fileId});
  }
  return {
    // Single atomic SQL statement prevents parallel uploads exceeding the dedicated quota.
    async reserve(group,size){
      if(!groupPattern.test(group)||!Number.isSafeInteger(size)||size<0||size>32_000_000)throw storageError(413,'รอบนี้มีขนาดเกินกำหนด');
      const q=await env.DB.prepare("INSERT INTO picklist_storage_reservations(group_id,bytes_reserved,created_at) SELECT ?,?,? WHERE COALESCE((SELECT SUM(bytes_reserved) FROM picklist_storage_reservations),0)+? <= ?").bind(group,size,Date.now(),size,MAX_STORAGE).run();
      if(!q.meta.changes)throw storageError(507,'พื้นที่จัดเก็บใกล้เต็ม กรุณารอให้ไฟล์เก่าหมดอายุหรือแจ้งเจ้าของร้าน');
    },
    async put(key,value){
      const name=assertKey(key),body=bytes(value);
      const up=await (uploadPromise??=uploadUrl());
      const sha1=hex(await crypto.subtle.digest('SHA-1',body));
      const response=await fetcher(up.uploadUrl,{method:'POST',headers:{
        Authorization:up.authorizationToken,'X-Bz-File-Name':encodedName(name),
        'X-Bz-Content-Sha1':sha1,'Content-Type':key.endsWith('.json')?'application/json':'application/pdf',
        'Content-Length':String(body.byteLength)},body,redirect:'manual'});
      if(!response.ok){uploadPromise=null;throw storageError();}
      await response.json();
    },
    async get(key){
      const name=assertKey(key),a=await account();
      const response=await fetcher(a.downloadUrl+'/file/'+encodeURIComponent(env.B2_BUCKET_NAME)+'/'+encodedName(name),{headers:{Authorization:a.token},redirect:'manual'});
      if(response.status===404)return null;
      if(!response.ok)throw storageError();
      return {body:response.body,json:()=>response.json()};
    },
    async delete(keys){
      // Best effort for failed uploads; orphan cleanup retries any incomplete work.
      const groups=new Set(keys.map(k=>k.split('/')[0]));
      for(const group of groups)await this.purgeGroup(group);
    },
    async purgeGroup(group){
      if(!groupPattern.test(group))throw Error('Invalid storage group');
      const page=await listVersions(ROOT+group+'/',16);
      await deleteVersions(page.files);
      if(page.truncated)return false;
      const last=await listVersions(ROOT+group+'/',1);
      if(last.files.length||last.truncated)return false;
      await env.DB.prepare('DELETE FROM picklist_storage_reservations WHERE group_id=?').bind(group).run();
      return true;
    }
  };
}
