const roleLabels = {admin:'เจ้าของร้าน',importer:'คนนำเข้าใบสินค้า',picker:'คนหยิบสินค้า',packer:'คนแพ็กสินค้า'};
let staffUser = null;
let registerMode = false;
let audioContext = null;
const soundPreferenceKey = 'all-about-pet-picklist-alert-muted';
let soundEnabled = true;
try {soundEnabled = localStorage.getItem(soundPreferenceKey) !== '1';} catch {}
let pendingAlert = false;
const canAlert = () => ['picker','packer','admin'].includes(staffUser?.role);
let newTaskIds = new Set();
let queueSeen = null;

function canCreate() {
  return staffUser?.role==='admin' || staffUser?.role==='importer';
}
function canWork(phase) {
  return staffUser?.role==='admin' || (staffUser?.role==='picker' && phase==='picking') || (staffUser?.role==='packer' && phase==='packing');
}
function workQueue() {
  return staffUser?.role==='packer'?'packing':'picking';
}
function tabsForRole() {
  if(staffUser?.role==='packer') return ['packing','done'];
  if(staffUser?.role==='picker') return ['picking','packing','done'];
  return ['picking','packing','done'];
}
function unlockStaff(user) {
  staffUser=user;
  document.body.classList.remove('staff-locked');
  document.body.dataset.role=user.role;
  byId('staffAuth').hidden=true;
  byId('staffToolbar').hidden=false;
  byId('staffIdentity').textContent=user.name+' · '+roleLabels[user.role];
  byId('trialNotice').hidden=!user.trial;
  document.querySelector('.hero h1').textContent= roleLabels[user.role];
  document.querySelector('.hero p').textContent=({
    importer:'นำเข้า PDF ใบหยิบ ตรวจยอดและส่งรอบให้ทีมคลัง',
    picker:'เปิดรอบงานใหม่ ดูรูปสินค้า และสแกนเช็กยอดให้ครบ',
    packer:'รับสรุปจากคนหยิบ ตรวจแพ็กตามออเดอร์ และเปิดใบปะหน้าพัสดุ',
    admin:'จัดการบัญชีพนักงานและติดตามรอบงาน'
  })[user.role];
  queuePhase=workQueue();
  byId('manageStaff').hidden=user.role!=='admin';
  byId('toggleSound').hidden=!canAlert();
  updateSoundButton();
  if (canAlert() && soundEnabled) prepareAlertAudio();
  byId('staffLogout').onclick=async()=>{
    try {
      await teamApi('/api/auth/logout',{method:'POST'});
      location.reload();
    } catch(error) {status(error.message);}
  };
  render();
  void checkQueue();
}
function lockStaff(text='') {
  staffUser=null;
  pendingAlert=false;
  queueSeen=null;
  newTaskIds.clear();
  document.body.classList.add('staff-locked');
  delete document.body.dataset.role;
  document.querySelector('.hero h1').textContent='ใบหยิบสินค้า';
  byId('staffAuth').hidden=false;
  byId('staffToolbar').hidden=true;
  byId('authMessage').textContent=text;
}
async function initStaff() {
  try {
    const {user}=await teamApi('/api/auth/me');
    if (user) unlockStaff(user);
    else lockStaff();
  } catch(error) {lockStaff(error.message);}
}
function authMode(registration) {
  registerMode=registration;
  byId('staffFormTitle').textContent=registration?'สมัครบัญชีพนักงาน':'เข้าสู่ระบบพนักงาน';
  byId('staffFormHint').textContent=registration?'เลือกตำแหน่งและกรอกรหัสเข้าทีมเพื่อสมัครบัญชีพนักงาน':'เข้าสู่ระบบเพื่อเปิดหน้าทำงานตามตำแหน่งของคุณ';
  byId('staffNameField').hidden=byId('staffRoleField').hidden=!registration;
  byId('employeeName').required=registration;
  byId('employeePassword').autocomplete=registration?'new-password':'current-password';
  byId('employeeTeamCode').required=registration;
  byId('teamCodeHint').textContent=registration?'ขอรหัสเข้าทีมจากผู้ดูแลร้าน':'บัญชีที่ยืนยันแล้วสามารถเว้นว่างได้';
  setPasswordVisible(false);
  byId('staffSubmit').textContent=registration?'สมัครและเข้าใช้งาน':'เข้าสู่ระบบ';
  byId('switchAuth').textContent=registration?'กลับไปเข้าสู่ระบบ':'สมัครบัญชีพนักงาน';
  byId('authMessage').textContent='';
}
function setPasswordVisible(visible) {
  byId('employeePassword').type=visible?'text':'password';
  const button=byId('togglePassword');
  const label=visible?'ซ่อนรหัสผ่าน':'แสดงรหัสผ่าน';
  button.setAttribute('aria-label',label);
  button.setAttribute('aria-pressed',String(visible));
  button.title=label;
  button.querySelector('.eye-slash').toggleAttribute('hidden',!visible);
}
byId('togglePassword').onclick=()=>setPasswordVisible(byId('employeePassword').type==='password');
byId('switchAuth').onclick=()=>authMode(!registerMode);
byId('staffAuthForm').onsubmit=async event=>{
  event.preventDefault();
  const button=byId('staffSubmit');
  button.disabled=true;
  const registration=registerMode;
  const body={login:byId('employeeLogin').value,password:byId('employeePassword').value,teamCode:byId('employeeTeamCode').value};
  if(registration) Object.assign(body,{name:byId('employeeName').value,role:byId('employeeRole').value});
  try {
    const result=await teamApi('/api/auth/'+(registration?'signup':'login'),{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    byId('employeePassword').value='';
    byId('employeeTeamCode').value='';
    setPasswordVisible(false);
    if (!result.user) throw new Error('ไม่พบข้อมูลบัญชี กรุณาลองใหม่');
    const verified=await teamApi('/api/auth/me');
    if (!verified.user) throw new Error('เบราว์เซอร์ไม่บันทึกคุกกี้เข้าสู่ระบบ กรุณาอนุญาตคุกกี้ของเว็บไซต์นี้แล้วลองอีกครั้ง');
    unlockStaff(verified.user);
  } catch(error) {
    byId('authMessage').textContent=error.message;
  } finally {button.disabled=false;}
};

async function listStaff() {
  const host=byId('staffMembers');
  const info=byId('staffAdminStatus');
  try {
    const {staff}=await teamApi('/api/staff');
    host.replaceChildren();
    for(const user of staff) {
      const card=element('article',undefined,'staff-member');
      card.append(element('strong',user.name),element('small',user.login+' · '+({pending:'เปิดใช้เมื่อเข้าสู่ระบบ',active:'ใช้งานได้',disabled:'ปิดการใช้งาน'})[user.status]+(user.trial?' · ยังไม่ยืนยัน':' · พนักงานร้าน')));
      const row=element('div',undefined,'team-actions');
      const select=element('select');
      select.setAttribute('aria-label','ตำแหน่ง '+user.name);
      for(const role of ['importer','picker','packer']) {
        const option=element('option',roleLabels[role]);
        option.value=role;select.append(option);
      }
      select.value=user.role;
      const workspace=element('select');workspace.setAttribute('aria-label','พื้นที่ทำงาน '+user.name);
      for(const [value,label] of [['1','ยังไม่ยืนยัน'],['0','พนักงานร้าน']]) {const option=element('option',label);option.value=value;workspace.append(option);}
      workspace.value=user.trial?'1':'0';
      const save=async statusValue=>{
        if(user.trial && workspace.value==='0' && !confirm('ยืนยันว่าบัญชีนี้เป็นพนักงานร้านและอนุญาตให้เข้าถึงเอกสารงานจริง?'))return;
        try {
          await teamApi('/api/staff',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:user.id,status:statusValue,role:select.value,trial:workspace.value==='1'})});
          info.textContent='บันทึกแล้ว';
          await listStaff();
        } catch(error) {info.textContent=error.message;}
      };
      row.append(select,workspace,teamButton(user.status==='active'?'อัปเดตตำแหน่ง':'เปิดใช้งาน',()=>save('active'),'primary'));
      if(user.status!=='disabled') row.append(teamButton('ปิดบัญชี',()=>save('disabled')));
      card.append(row);
      host.append(card);
    }
    if(!staff.length) host.append(element('p','ยังไม่มีพนักงานสมัครบัญชี','team-muted'));
  } catch(error) {info.textContent=error.message;}
}
byId('manageStaff').onclick=()=>{byId('staffAdmin').showModal();void listStaff();};
byId('closeStaffAdmin').onclick=()=>byId('staffAdmin').close();

function playAlert() {
  if (!pendingAlert || !canAlert() || !soundEnabled || audioContext?.state !== 'running') return;
  pendingAlert = false;
  try {
    const now = audioContext.currentTime;
    for (const [i,hz] of [660,880,1040].entries()) {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      oscillator.frequency.value=hz;oscillator.type='sine';
      gain.gain.setValueAtTime(0,now+i*.13);
      gain.gain.linearRampToValueAtTime(.11,now+i*.13+.025);
      gain.gain.exponentialRampToValueAtTime(.001,now+i*.13+.18);
      oscillator.connect(gain);gain.connect(audioContext.destination);
      oscillator.start(now+i*.13);oscillator.stop(now+i*.13+.2);
    }
  } catch {pendingAlert = true;}
}
function updateSoundButton() {
  const button = byId('toggleSound');
  const waiting = soundEnabled && audioContext?.state !== 'running';
  button.textContent = soundEnabled ? 'ปิดเสียงแจ้งเตือน' : 'เปิดเสียงแจ้งเตือน';
  button.setAttribute('aria-pressed',String(soundEnabled));
  button.title = waiting ? 'เสียงเปิดอัตโนมัติแล้ว · หากเบราว์เซอร์ระงับเสียง ให้แตะหรือคลิกหน้าเว็บครั้งหนึ่ง' :
    soundEnabled ? 'ปิดเสียงแจ้งเตือน' : 'เปิดเสียงแจ้งเตือน';
}
function prepareAlertAudio() {
  if (!soundEnabled || (staffUser && !canAlert())) return;
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    if (!Audio) return;
    if (!audioContext) {
      audioContext = new Audio();
      audioContext.addEventListener('statechange',()=>{updateSoundButton();playAlert();});
    }
    if (audioContext.state !== 'running') {
      // Some browsers only permit resume during a real click, touch or keyboard gesture.
      void audioContext.resume().then(()=>{updateSoundButton();playAlert();}).catch(()=>{});
    } else playAlert();
  } catch {}
  updateSoundButton();
}
function requestAlert() {
  if (!canAlert() || !soundEnabled) return;
  pendingAlert = true;
  prepareAlertAudio();
}
// Arm audio on the first normal interaction, including the login gesture. No extra sound button press.
const unlockAudioFromGesture = event => {
  if (!soundEnabled || event.target?.closest?.('#toggleSound')) return;
  if (audioContext?.state !== 'running' || pendingAlert) prepareAlertAudio();
};
document.addEventListener('pointerdown',unlockAudioFromGesture,{capture:true,passive:true});
document.addEventListener('keydown',unlockAudioFromGesture,{capture:true,passive:true});
document.addEventListener('touchend',unlockAudioFromGesture,{capture:true,passive:true});
byId('toggleSound').onclick=()=>{
  soundEnabled=!soundEnabled;
  try {localStorage.setItem(soundPreferenceKey,soundEnabled?'0':'1');} catch {}
  if (soundEnabled) {
    pendingAlert = newTaskIds.size > 0;
    prepareAlertAudio();
  } else pendingAlert = false;
  updateSoundButton();
};
function trackQueue(rows) {
  if(!canAlert()) return;
  const phase=workQueue();
  const ids=new Set(rows.filter(row=>row.phase===phase).map(row=>row.id));
  if(queueSeen) {
    const fresh=[...ids].filter(id=>!queueSeen.has(id));
    if(fresh.length) {
      fresh.forEach(id=>newTaskIds.add(id));
      requestAlert();
    }
  } else {
    ids.forEach(id=>newTaskIds.add(id));
    if (ids.size) requestAlert();
  }
  queueSeen=ids;
  newTaskIds=new Set([...newTaskIds].filter(id=>ids.has(id)));
  updateQueueNotice();
  byId('queueBadge').textContent=fmt.format(ids.size);
  byId('queueBadge').hidden=!ids.size;
}

function updateQueueNotice() {
  const phase = workQueue();
  const count = queueRows.filter(row=>row.phase===phase && newTaskIds.has(row.id)).length;
  if (!count) pendingAlert = false;
  byId('notifyMessage').textContent=count ? 'มีรอบงานใหม่ '+fmt.format(count)+' รอบในคิว'+queueTitles[phase] : '';
}
