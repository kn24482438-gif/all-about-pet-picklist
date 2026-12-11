const staffRoles = new Set(['importer','picker','packer']);
const sessionCookie = '__Host-picklist-staff';
const sessionLifetime = 7*24*60*60*1000;
const authEncoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
const randomHex = length => hex(crypto.getRandomValues(new Uint8Array(length)));
const fromHex = value => Uint8Array.from(value.match(/../g).map(pair=>parseInt(pair,16)));
const normalizeLogin = value => String(value || '').trim().toLowerCase();
const digest = async value => hex(await crypto.subtle.digest('SHA-256',authEncoder.encode(value)));
function equalDigest(a,b) {
  if (a.length!==b.length) return false;
  let mismatch=0;
  for(let i=0;i<a.length;i++) mismatch |= a.charCodeAt(i)^b.charCodeAt(i);
  return mismatch===0;
}
async function passwordDigest(password,salt,env) {
  // Keep the server-held pepper separate from the password database. The Workers
  // runtime supports up to 100,000 iterations per Web Crypto PBKDF2 call.
  if (!/^[a-f\d]{64}$/.test(env.PICKLIST_PASSWORD_PEPPER || '')) problem(503,'ระบบบัญชียังตั้งค่าไม่ครบ');
  const pepper = await crypto.subtle.importKey('raw',fromHex(env.PICKLIST_PASSWORD_PEPPER),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const prehash = await crypto.subtle.sign('HMAC',pepper,authEncoder.encode(password));
  const key = await crypto.subtle.importKey('raw',prehash,'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:fromHex(salt),iterations:100000},key,256));
}
function sessionToken(request) {
  const match = (request.headers.get('Cookie') || '').split(';').map(part=>part.trim())
    .find(part=>part.startsWith(sessionCookie+'='));
  const token = match?.slice(sessionCookie.length+1);
  return /^[a-f\d]{64}$/.test(token || '') ? token : null;
}
const cookieValue = (token,age) => sessionCookie+'='+token+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age='+age;
function publicStaff(staff) {
  return {id:staff.id,role:staff.role,name:staff.name,trial:Boolean(staff.trial)};
}
async function authenticatedStaff(request,env) {
  const token = sessionToken(request);
  if (!token) return null;
  const staff = await env.DB.prepare('SELECT a.id,a.name,a.role,a.status,a.trial FROM staff_sessions s JOIN staff_accounts a ON s.staff_id=a.id WHERE s.token_hash=? AND s.expires>? AND a.status=?')
    .bind(await digest(token),Date.now(),'active').first();
  if (env.PICKLIST_REQUIRE_TEAM_CODE && staff?.trial) return null;
  return staff || null;
}
async function readSmallJson(request) {
  if (Number(request.headers.get('Content-Length'))>4096) problem(413,'ข้อมูลใหญ่เกินกำหนด');
  const raw = await request.text();
  if (raw.length>4096) problem(413,'ข้อมูลใหญ่เกินกำหนด');
  const value = JSON.parse(raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) problem(400,'กรอกข้อมูลให้ถูกต้อง');
  return value;
}
async function rateLimit(env,key,max,minutes) {
  const now = Math.floor(Date.now()/(minutes*60000));
  const row = await env.DB.prepare('INSERT INTO staff_rates (key,window,attempts) VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN staff_rates.window=excluded.window THEN staff_rates.attempts+1 ELSE 1 END,window=excluded.window RETURNING attempts')
    .bind(key,now).first();
  if (!row || row.attempts>max) problem(429,'มีคำขอหลายครั้ง กรุณาลองใหม่ในภายหลัง');
}
function clientIp(request) {
  return request.headers.get('CF-Connecting-IP') || 'shared';
}
function passwordValid(value) {
  return typeof value==='string' && value.length>=8 && value.length<=128;
}
async function verifyTeamCode(request,env,value) {
  const configured=env.PICKLIST_TEAM_CODE;
  if (typeof configured!=='string' || configured.length<12) problem(503,'ระบบรหัสเข้าทีมยังตั้งค่าไม่ครบ');
  if (typeof value==='string' && value.length<=128 && equalDigest(await digest(value.trim()),await digest(configured))) return;
  await rateLimit(env,'team-code-ip:'+await digest(clientIp(request)),15,5);
  problem(403,'กรุณากรอกรหัสเข้าทีมของร้านให้ถูกต้อง');
}
async function staffSignup(request,env) {
  const body = await readSmallJson(request);
  const name = safeName(body.name).slice(0,80);
  const login = normalizeLogin(body.login);
  if (name.length<2 || !/^[a-z0-9._@+-]{3,80}$/.test(login) || !passwordValid(body.password) || !staffRoles.has(body.role)) {
    problem(400,'ระบุชื่อผู้ใช้เป็นตัวอักษรอังกฤษหรือตัวเลข 3–80 ตัว และรหัสผ่าน 8–128 ตัว พร้อมตำแหน่ง');
  }
  if (env.PICKLIST_REQUIRE_TEAM_CODE) await verifyTeamCode(request,env,body.teamCode);
  if (await env.DB.prepare('SELECT id FROM staff_accounts WHERE login=?').bind(login).first()) return loginExisting(request,env,body,true);
  if(login===normalizeLogin(env.PICKLIST_ADMIN_LOGIN)) problem(409,'ชื่อผู้ใช้นี้สงวนไว้สำหรับเจ้าของร้าน');
  const salt = randomHex(16);
  const hash = await passwordDigest(body.password,salt,env);
  const account = {id:crypto.randomUUID(),login,name,role:body.role,status:'active',trial:env.PICKLIST_REQUIRE_TEAM_CODE?0:1};
  const result = await env.DB.prepare('INSERT OR IGNORE INTO staff_accounts (id,login,name,role,status,salt,password_hash,created_at,trial) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(account.id,login,name,body.role,'active',salt,hash,Date.now(),account.trial).run();
  if (!result.meta.changes) return loginExisting(request,env,body,true);
  return establishStaffSession(env,account,201);
}
async function staffLogin(request,env) {
  return loginExisting(request,env,await readSmallJson(request));
}
async function loginExisting(request,env,body,fromSignup=false) {
  await rateLimit(env,'login-ip:'+await digest(clientIp(request)),90,15);
  const login = normalizeLogin(body.login);
  if (!/^[a-z0-9._@+-]{3,80}$/.test(login) || !passwordValid(body.password)) problem(401,'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  await rateLimit(env,'login-user:'+await digest(login),12,15);
  let account = await env.DB.prepare('SELECT * FROM staff_accounts WHERE login=?').bind(login).first();
  const computed = await passwordDigest(body.password,account?.salt || 'd8efc0975c70e80f248b9b7262d1621e',env);
  if (!account || !equalDigest(computed,account.password_hash)) problem(fromSignup?409:401,fromSignup?'ชื่อผู้ใช้นี้มีบัญชีอยู่แล้ว แต่รหัสผ่านไม่ตรง กรุณาใช้รหัสผ่านเดิม หรือสมัครด้วยชื่อผู้ใช้อื่น':'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
  if (account.status==='disabled') problem(403,'บัญชีนี้ถูกปิดการใช้งาน');
  if (env.PICKLIST_REQUIRE_TEAM_CODE && (account.trial || account.status==='pending')) {
    await verifyTeamCode(request,env,body.teamCode);
    await env.DB.batch([
      env.DB.prepare("UPDATE staff_accounts SET status='active',trial=0 WHERE id=? AND status!='disabled'").bind(account.id),
      env.DB.prepare('DELETE FROM staff_sessions WHERE staff_id=?').bind(account.id)
    ]);
    account=await env.DB.prepare('SELECT * FROM staff_accounts WHERE id=?').bind(account.id).first();
  } else if (account.status==='pending') {
    await env.DB.prepare("UPDATE staff_accounts SET status='active',trial=1 WHERE id=? AND status='pending'").bind(account.id).run();
    account = await env.DB.prepare('SELECT * FROM staff_accounts WHERE id=?').bind(account.id).first();
  }
  if (account.status!=='active') problem(403,'บัญชีนี้ถูกปิดการใช้งาน');
  return establishStaffSession(env,account);
}
async function establishStaffSession(env,account,status=200) {
  const token = randomHex(32);
  const tokenHash = await digest(token);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM staff_sessions WHERE expires<=?').bind(now),
    env.DB.prepare('INSERT INTO staff_sessions (token_hash,staff_id,expires) VALUES (?,?,?)').bind(tokenHash,account.id,now+sessionLifetime),
    env.DB.prepare('DELETE FROM staff_rates WHERE key=?').bind('login-user:'+await digest(account.login))
  ]);
  return Response.json({user:publicStaff(account)},{status,headers:{...headers,'Set-Cookie':cookieValue(token,sessionLifetime/1000)}});
}
async function staffLogout(request,env) {
  const token = sessionToken(request);
  if(token) await env.DB.prepare('DELETE FROM staff_sessions WHERE token_hash=?').bind(await digest(token)).run();
  return Response.json({ok:true},{headers:{...headers,'Set-Cookie':cookieValue('',0)}});
}
async function staffAdmin(request,env,user) {
  if (user?.role!=='admin') problem(403,'เฉพาะเจ้าของร้านเท่านั้น');
  if(request.method==='GET') {
    const {results} = await env.DB.prepare('SELECT id,login,name,role,status,created_at,trial FROM staff_accounts WHERE role != \'admin\' ORDER BY CASE WHEN status=\'pending\' THEN 0 ELSE 1 END, created_at DESC').all();
    return reply({staff:results});
  }
  const {id,status,role,trial} = await readSmallJson(request);
  if(typeof id!=='string' || !idPattern.test(id) || !['active','disabled'].includes(status) || !staffRoles.has(role)) problem(400,'ข้อมูลบัญชีไม่ถูกต้อง');
  const result = await env.DB.prepare("UPDATE staff_accounts SET status=?,role=?,trial=COALESCE(?,trial) WHERE id=? AND role != 'admin'").bind(status,role,typeof trial==='boolean'?Number(trial):null,id).run();
  if(!result.meta.changes) problem(404,'ไม่พบบัญชี');
  if(status==='disabled'||typeof trial==='boolean') await env.DB.prepare('DELETE FROM staff_sessions WHERE staff_id=?').bind(id).run();
  return reply({ok:true});
}
function canManageRound(role,action) {
  return role==='admin' || (role==='importer' && action==='create') ||
    (role==='picker' && action==='picking') || (role==='packer' && action==='packing');
}

export async function provisionAdmin(env,password) {
  const login = normalizeLogin(env.PICKLIST_ADMIN_LOGIN);
  if (!/^[a-z0-9._@+-]{3,80}$/.test(login) || !passwordValid(password) || password.length<12) throw new Error('Set a valid private administrator login and password of at least 12 characters');
  const old = await env.DB.prepare('SELECT * FROM staff_accounts WHERE login=?').bind(login).first();
  if (old) {
    if (old.role!=='admin') throw new Error('Admin login conflicts with employee account');
    return;
  }
  const salt = randomHex(16), hash=await passwordDigest(password,salt,env);
  await env.DB.prepare('INSERT INTO staff_accounts (id,login,name,role,status,salt,password_hash,created_at,trial) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),login,'เจ้าของร้าน','admin','active',salt,hash,Date.now(),0).run();
}
