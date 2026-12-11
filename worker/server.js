const headers = {'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'same-origin'};
const reply = (data,status=200) => Response.json(data,{status,headers});
const idPattern = /^[a-f\d-]{36}$/i;
const phases = {picking:'packing',packing:'done'};
const initialState = () => ({pick:{},pack:{},packConfirmed:[],review:[]});
const targetMap = entries => Object.fromEntries(entries);
const has = (map,key) => Object.hasOwn(map,key);
const total = entries => entries.reduce((sum,[,qty]) => sum+qty,0);
const ready = (target,counts) => Object.entries(target).every(([key,n]) => counts?.[key] === n);
const safeName = name => [...String(name ?? '').trim()].slice(0,180).join('');
const problem = (status,message) => { throw Object.assign(new Error(message),{status}); };
const limited = (value,min,max) => Number.isSafeInteger(value) && value >= min && value <= max;
const summary = row => ({id:row.id,name:row.name,phase:row.phase,revision:row.revision,products:row.products,orders:row.orders,
  pieces:row.pieces,trial:Boolean(row.trial),createdAt:row.created_at,updatedAt:row.updated_at,filesExpiredAt:row.files_expired_at||null});
const verifyEntries = (entries,max) => {
  if (!Array.isArray(entries) || entries.length > max) problem(400,'รายการสินค้าไม่ถูกต้อง');
  const seen = new Set();
  for (const entry of entries) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string' || entry[0].length > 900 ||
        !limited(entry[1],1,100000) || seen.has(entry[0]) || ['__proto__','constructor','prototype'].includes(entry[0])) {
      problem(400,'รหัสสินค้าหรือจำนวนไม่ถูกต้อง');
    }
    seen.add(entry[0]);
  }
};

async function createRound(request,env,user) {
  if (Number(request.headers.get('Content-Length')) > 32_000_000) problem(413,'ไฟล์ทั้งหมดในรอบเกิน 32 MB');
  const form = await request.formData();
  const payloadText = form.get('payload');
  if (typeof payloadText !== 'string' || payloadText.length > 9_000_000) problem(413,'รายการและรูปสินค้าในรอบใหญ่เกินไป');
  const payload = JSON.parse(payloadText);
  const {manifest,desk} = payload;
  const name = safeName(payload.name);
  if (!name || !desk || !Array.isArray(desk.lines) || !desk.lines.length || desk.lines.length > 6000 ||
      !Array.isArray(manifest?.orders) || manifest.orders.length > 3000) problem(400,'ไม่มีรายการที่ส่งเข้ารอบได้');
  verifyEntries(manifest.pick,2000);
  if (!manifest.pick.length) problem(400,'ไม่มีรายการให้หยิบ');
  const pick = targetMap(manifest.pick);
  const unique = new Set();
  for (const order of manifest.orders) {
    if (typeof order.key !== 'string' || order.key.length > 900 || unique.has(order.key) ||
        ['__proto__','constructor','prototype','!unallocated'].includes(order.key)) problem(400,'เลขออเดอร์ไม่ถูกต้อง');
    unique.add(order.key);
    verifyEntries(order.items,2000);
    if (order.items.some(([key,qty]) => !has(pick,key) || qty > pick[key])) problem(400,'ยอดแพ็กไม่ตรงกับยอดหยิบ');
  }
  const files = form.getAll('pdf');
  if (files.length > 24 || files.some(file => typeof file === 'string' || file.size > 16_000_000) ||
      files.reduce((sum,file) => sum+file.size,0) > 22_000_000) problem(413,'ไฟล์ PDF มีขนาดเกินที่รองรับ');
  const types = form.getAll('type');
  if (types.length !== files.length || types.some(type => type !== 'source' && type !== 'awb')) problem(400,'ประเภทไฟล์ไม่ถูกต้อง');
  for (const file of files) {
    const head = await file.slice(0,1024).text();
    if (!head.includes('%PDF-')) problem(400,'ไฟล์ที่แนบต้องเป็น PDF');
  }
  const id = crypto.randomUUID();
  const refs = files.map((file,index) => ({id:String(index),name:safeName(file.name),kind:types[index]}));
  const data = {desk,files:refs,manifest};
  const encodedPayload=JSON.stringify(data);
  if(env.BUCKET.reserve) await env.BUCKET.reserve(id,files.reduce((sum,file)=>sum+file.size,0)+new TextEncoder().encode(encodedPayload).byteLength);
  const written = [];
  const put = async (key,value) => {
    await env.BUCKET.put(key,value);
    written.push(key);
  };
  const now = Date.now();
  try {
    for (const [index,file] of files.entries()) await put(id+'/files/'+index,await file.arrayBuffer());
    await put(id+'/round.json',encodedPayload);
    await env.DB.batch([
      env.DB.prepare('INSERT INTO rounds (id,name,phase,revision,state,products,orders,pieces,created_by,created_at,updated_at,trial) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(id,name,'picking',0,JSON.stringify(initialState()),manifest.pick.length,manifest.orders.length,total(manifest.pick),user.name,now,now,Number(Boolean(user.trial))),
      env.DB.prepare('INSERT INTO round_events (id,round_id,phase,actor,happened_at) VALUES (?,?,?,?,?)').bind(crypto.randomUUID(),id,'picking',user.name,now)
    ]);
  } catch (error) {
    // Only remove uploads when the database confirms there is no committed round.
    try {
      const row = await env.DB.prepare('SELECT id FROM rounds WHERE id=?').bind(id).first();
      if (!row && env.BUCKET.purgeGroup) await env.BUCKET.purgeGroup(id);
      else if (!row && written.length) await env.BUCKET.delete(written);
    } catch {}
    throw error;
  }
  const round = summary({id,name,phase:'picking',revision:0,products:manifest.pick.length,
    orders:manifest.orders.length,pieces:total(manifest.pick),trial:user.trial,created_at:now,updated_at:now});
  return reply({id,round,state:initialState(),files:refs,events:[{phase:'picking',actor:user.name,time:now}]},201);
}

async function getRow(env,id) {
  if (!idPattern.test(id)) problem(404,'ไม่พบรอบ');
  const row = await env.DB.prepare('SELECT * FROM rounds WHERE id=?').bind(id).first();
  if (!row) problem(404,'ไม่พบรอบ');
  return row;
}
async function getRoundData(env,id) {
  const object = await env.BUCKET.get(id+'/round.json');
  if (!object) problem(503,'ยังเปิดข้อมูลรอบไม่ได้');
  return object.json();
}
async function eventRows(env,id) {
  const {results} = await env.DB.prepare('SELECT phase,actor,happened_at AS time FROM round_events WHERE round_id=? ORDER BY happened_at,id').bind(id).all();
  return results;
}
// Round manifests are immutable. Reuse the small validation data within a warm Worker.
const manifestCache = new Map();
async function progressManifest(env,id) {
  const cached = manifestCache.get(id);
  if (cached && cached.expires > Date.now()) return cached.manifest;
  manifestCache.delete(id);
  const {manifest} = await getRoundData(env,id);
  if (JSON.stringify(manifest).length <= 256_000) {
    while (manifestCache.size >= 8) manifestCache.delete(manifestCache.keys().next().value);
    manifestCache.set(id,{manifest,expires:Date.now()+120_000});
  }
  return manifest;
}
async function mutateRound(env,id,user,body) {
  if (!body || typeof body !== 'object') problem(400,'ข้อมูลอัปเดตไม่ถูกต้อง');
  const actions = body.type === 'batch' ? body.actions : [body];
  if (!Array.isArray(actions) || !actions.length || actions.length > 64 ||
      actions.some(action => !action || typeof action !== 'object' || Array.isArray(action) || action.type === 'batch') ||
      (actions.length > 1 && actions.some(action => action.type === 'advance'))) {
    problem(400,'ชุดข้อมูลอัปเดตไม่ถูกต้อง');
  }
  const manifest = await progressManifest(env,id);
  const picking = targetMap(manifest.pick);
  const orders = new Map(manifest.orders.map(order => [order.key,order]));
  const pendingReview = new Set([...orders.values()].filter(order => order.review).map(order => order.key));
  if (manifest.unallocated) pendingReview.add('!unallocated');
  for (let attempt=0;attempt<5;attempt++) {
    const row = await getRow(env,id);
    if (!canManageRound(user.role,row.phase)) problem(403,'ตำแหน่งของคุณไม่สามารถแก้ไขงานขั้นนี้ได้');
    const state = JSON.parse(row.state);
    let phase = row.phase;
    for (const body of actions) {
      if (body.type === 'pick' && phase === 'picking') {
        adjustCount(state.pick,picking,body.key,body.delta);
      } else if (body.type === 'pack' && phase === 'packing') {
        const order = orders.get(body.order);
        if (!order || order.review) problem(409,'ออเดอร์นี้ต้องตรวจเทียบ PDF');
        if (!has(state.pack,body.order)) state.pack[body.order] = {};
        const targets = targetMap(order.items);
        adjustCount(state.pack[body.order],targets,body.key,body.delta);
        // Quantity completion itself is confirmation; old clients may still read this field.
        const key = JSON.stringify([body.order,body.key]);
        const confirmed = new Set(state.packConfirmed || []);
        if (state.pack[body.order][body.key] === targets[body.key]) confirmed.add(key);
        else confirmed.delete(key);
        state.packConfirmed = [...confirmed];
      } else if (body.type === 'confirmPack' && phase === 'packing') {
        const order = orders.get(body.order);
        if (!order || order.review || typeof body.key !== 'string' || typeof body.checked !== 'boolean') problem(400,'รายการยืนยันไม่ถูกต้อง');
        const targets = targetMap(order.items);
        if (!has(targets,body.key)) problem(400,'ไม่พบสินค้านี้ในออเดอร์');
        if (body.checked && state.pack[body.order]?.[body.key] !== targets[body.key]) problem(409,'กรุณาตรวจสินค้าให้ครบจำนวนก่อนบันทึก');
        const key = JSON.stringify([body.order,body.key]);
        const confirmed = new Set(state.packConfirmed || []);
        if (body.checked) confirmed.add(key);
        else confirmed.delete(key);
        state.packConfirmed = [...confirmed];
      } else if (body.type === 'review' && phase === 'packing') {
        if (!pendingReview.has(body.order) || typeof body.checked !== 'boolean') problem(400,'ไม่พบรายการที่ต้องตรวจ');
        const keys = new Set(state.review);
        if (body.checked) keys.add(body.order);
        else keys.delete(body.order);
        state.review = [...keys];
      } else if (body.type === 'advance' && phases[phase] && body.phase === phase) {
        if (phase === 'picking' && !ready(picking,state.pick)) problem(409,'ยังหยิบสินค้าไม่ครบ');
        if (phase === 'packing' && ([...orders.values()].some(order => !order.review && !ready(targetMap(order.items),state.pack[order.key]))
          || [...pendingReview].some(key => !state.review.includes(key)))) problem(409,'ยังตรวจแพ็กไม่ครบ');
        phase = phases[phase];
      } else {
        problem(409,'สถานะรอบเปลี่ยนแล้ว กรุณาเปิดคิวล่าสุด');
      }
    }
    const now = Date.now();
    const update = env.DB.prepare('UPDATE rounds SET phase=?,state=?,revision=revision+1,updated_at=? WHERE id=? AND revision=?')
      .bind(phase,JSON.stringify(state),now,id,row.revision);
    if (phase !== row.phase) {
      const event = env.DB.prepare('INSERT INTO round_events (id,round_id,phase,actor,happened_at) SELECT ?,?,?,?,? WHERE changes()=1')
        .bind(crypto.randomUUID(),id,phase,user.name,now);
      const [result] = await env.DB.batch([update,event]);
      if (!result.meta.changes) continue;
    } else if (!(await update.run()).meta.changes) continue;
    return reply({round:{...summary(row),phase,revision:row.revision+1,updatedAt:now},state});
  }
  problem(409,'มีคนอัปเดตรอบพร้อมกัน กรุณาลองอีกครั้ง');
}
function adjustCount(counts,targets,key,delta) {
  if (typeof key !== 'string' || !has(targets,key) || (delta !== 1 && delta !== -1)) problem(400,'รายการหรือจำนวนไม่ถูกต้อง');
  const next = (has(counts,key) ? counts[key] : 0)+delta;
  if (!limited(next,0,targets[key])) problem(409,'ยอดเกินจำนวนที่ต้องทำหรือเป็นศูนย์แล้ว');
  if (next) counts[key] = next;
  else delete counts[key];
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return reply({ok:true});
    if (url.pathname === '/') return new Response(PAGE,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
    if (!url.pathname.startsWith('/api/')) return reply({error:'ไม่พบหน้า'},404);
    if (!['GET','POST'].includes(request.method)) return reply({error:'วิธีเรียกใช้ไม่ถูกต้อง'},405);
    if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return reply({error:'ที่มาของคำขอไม่ถูกต้อง'},403);
    try {
      if (request.method==='POST' && url.pathname==='/api/auth/signup') return await staffSignup(request,env);
      if (request.method==='POST' && url.pathname==='/api/auth/login') return await staffLogin(request,env);
      if (request.method==='POST' && url.pathname==='/api/auth/logout') return await staffLogout(request,env);
      const user = await authenticatedStaff(request,env);
      if (request.method==='GET' && url.pathname==='/api/auth/me') return reply({user:user ? publicStaff(user) : null});
      if (!user) return reply({error:'กรุณาเข้าสู่ระบบพนักงาน'},401);
      if (url.pathname==='/api/staff') return await staffAdmin(request,env,user);
      if (url.pathname === '/api/rounds') {
        if (request.method === 'POST') {
          if (!canManageRound(user.role,'create')) problem(403,'เฉพาะคนนำเข้าใบสินค้าสร้างรอบได้');
          return await createRound(request,env,user);
        }
        const conditions = [];
        const params = [];
        if (user.role!=='admin') {conditions.push('trial=?');params.push(Number(Boolean(user.trial)));}
        if (user.role==='packer') conditions.push("phase != 'picking'");
        const filter = conditions.length ? ' WHERE '+conditions.join(' AND ') : '';
        const query = env.DB.prepare("SELECT id,name,phase,revision,products,orders,pieces,created_at,updated_at,trial,files_expired_at FROM rounds"+filter+" ORDER BY CASE WHEN phase = 'done' THEN 1 ELSE 0 END,updated_at DESC LIMIT 150");
        const {results} = await (params.length?query.bind(...params):query).all();
        return reply({rounds:results.map(summary)});
      }
      const match = /^\/api\/rounds\/([^/]+)(?:\/(progress|files\/\d+))?$/.exec(url.pathname);
      if (!match) return reply({error:'ไม่พบหน้า'},404);
      const [,id,action] = match;
      const row = await getRow(env,id);
      if (user.role!=='admin' && Boolean(row.trial)!==Boolean(user.trial)) problem(404,'ไม่พบรอบ');
      if (user.role==='packer' && row.phase==='picking') problem(403,'งานนี้ยังไม่ส่งมายังฝ่ายแพ็ก');
      if (action === 'progress' && request.method === 'POST') return await mutateRound(env,id,user,await request.json());
      if (request.method !== 'GET') return reply({error:'วิธีเรียกใช้ไม่ถูกต้อง'},405);
      const state = JSON.parse(row.state);
      if (action === 'progress') return reply({round:summary(row),state,events:await eventRows(env,id)});
      if (row.files_expired_at) {
        if(action?.startsWith('files/')) problem(410,'ไฟล์นี้หมดอายุการจัดเก็บแล้ว');
        return reply({round:summary(row),state,data:{desk:{lines:[],merchants:[],barcodes:[]},files:[],manifest:{pick:[],orders:[],unallocated:false}},events:await eventRows(env,id)});
      }
      const data = await getRoundData(env,id);
      if (action?.startsWith('files/')) {
        const file = data.files.find(entry => entry.id === action.slice(6));
        if (!file) problem(404,'ไม่พบเอกสาร');
        if (user.role==='picker' && file.kind==='awb') problem(403,'ใบปะหน้าสำหรับฝ่ายแพ็ก');
        const blob = await env.BUCKET.get(id+'/'+action);
        if (!blob) problem(404,'ไม่พบเอกสาร');
        return new Response(blob.body,{headers:{...headers,'Content-Type':'application/pdf',
          'Content-Disposition':"inline; filename*=UTF-8''"+encodeURIComponent(file.name)}});
      }
      if (user.role==='picker') data.files = data.files.filter(file=>file.kind!=='awb');
      return reply({round:summary(row),state,data,events:await eventRows(env,id)});
    } catch (error) {
      if (error.status) return reply({error:error.message},error.status);
      if (error instanceof SyntaxError) return reply({error:'รูปแบบข้อมูลไม่ถูกต้อง'},400);
      console.error('Picklist request failed:',error?.message);
      return reply({error:'ระบบบันทึกงานยังไม่พร้อม กรุณาลองใหม่'},503);
    }
  }
};
