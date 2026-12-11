import app,{provisionAdmin} from './app.js';
import PAGE from './page.js';
import {isPdfAsset,pdfAsset} from './pdf-assets.js';
import {createB2} from './b2-storage.js';
const DAY=86400000;
const FILE_RETENTION_DAYS=14;
const rawDigest=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),byte=>byte.toString(16).padStart(2,'0')).join('');
export async function purgeCompleted(env,now=Date.now()){
  // The deadline is based on completed packing, not upload date; active rounds never expire.
  const {results}=await env.DB.prepare("SELECT id,files_expired_at FROM rounds WHERE phase='done' AND updated_at<=? AND files_purged_at IS NULL ORDER BY updated_at LIMIT 1").bind(now-FILE_RETENTION_DAYS*DAY).all();
  for(const row of results){
    await env.DB.prepare("UPDATE rounds SET files_expired_at=COALESCE(files_expired_at,?) WHERE id=? AND phase='done'").bind(now,row.id).run();
    if(await env.BUCKET.purgeGroup(row.id)) await env.DB.prepare('UPDATE rounds SET files_purged_at=? WHERE id=?').bind(now,row.id).run();
  }
  if(!results.length){
    const orphan=await env.DB.prepare('SELECT group_id FROM picklist_storage_reservations WHERE created_at<? AND NOT EXISTS(SELECT 1 FROM rounds WHERE rounds.id=group_id) ORDER BY created_at LIMIT 1').bind(now-3600000).first();
    if(orphan)await env.BUCKET.purgeGroup(orphan.group_id);
  }
  return results.length;
}
export default {
  async fetch(request,bindings,ctx){
    const url=new URL(request.url);
    if(url.pathname==='/'||url.pathname==='/index.html')return new Response(PAGE,{headers:{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-cache','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'}});
    if(isPdfAsset(url.pathname)&&request.method==='GET')return pdfAsset(request,ctx);
    // Same raw pepper derivation as the standalone Render server, for migrated password hashes.
    const raw=bindings.PICKLIST_PASSWORD_PEPPER;
    const env={...bindings,PICKLIST_REQUIRE_TEAM_CODE:true,BUCKET:createB2(bindings),PICKLIST_PASSWORD_PEPPER:raw&&raw.length>=32?await rawDigest(raw):''};
    if(url.pathname==='/api/auth/login'&&request.method==='POST'&&request.headers.get('origin')===url.origin&&env.PICKLIST_ADMIN_PASSWORD&&env.PICKLIST_ADMIN_LOGIN){
      const body=await request.clone().json().catch(()=>null);
      if(body?.login===env.PICKLIST_ADMIN_LOGIN){
        const current=await env.DB.prepare('SELECT id FROM staff_accounts WHERE role=? LIMIT 1').bind('admin').first();
        if(!current)await provisionAdmin(env,env.PICKLIST_ADMIN_PASSWORD);
      }
    }
    return app.fetch(request,env);
  },
  async scheduled(event,env){if(env.B2_KEY_ID&&env.B2_APPLICATION_KEY&&env.B2_BUCKET_NAME)await purgeCompleted({...env,BUCKET:createB2(env)},event.scheduledTime);}
};
