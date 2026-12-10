const queueTitles = {picking:'รอหยิบ',packing:'รอแพ็ก',done:'แพ็กเสร็จ'};
const workTime = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
let queuePhase = 'picking';
let queueRows = [];
let teamRound = null;
let draft = null;
let message = '';
let sending = false;
let serial = Promise.resolve();
let changing = 0;
let screenSequence = 0;
let queueSequence = 0;
let awaitingNewRound = false;
let roundLoading = false;

async function teamApi(url,options) {
  const response = await fetch(url,options);
  const result = await response.json().catch(()=>({}));
  if (response.status===401 && staffUser) { lockStaff('เซสชันหมดอายุหรือไม่สามารถบันทึกการเข้าสู่ระบบได้ กรุณาเข้าสู่ระบบใหม่'); }
  if (!response.ok) throw new Error(result.error || 'เชื่อมต่อระบบไม่ได้ กรุณาลองใหม่');
  return result;
}
const roundUrl = id => '/api/rounds/'+id;
function teamButton(label,action,style='') {
  const button = element('button',label,'btn '+style);
  button.type='button';
  button.onclick=action;
  return button;
}
function status(text) {
  message = text;
  const node = byId('teamStatus');
  if (node) node.textContent = message;
}
function mapCopy(target,entries) {
  target.clear();
  for (const [key,value] of entries) target.set(key,value);
}
function applyProgress(result) {
  if (!teamRound || result.round.id !== teamRound.round.id || result.round.revision < teamRound.round.revision) return;
  const oldPhase = teamRound.round.phase;
  Object.assign(teamRound,result);
  packConfirmed.clear();
  for (const key of result.state.packConfirmed || []) packConfirmed.add(key);
  mapCopy(picked,Object.entries(result.state.pick));
  mapCopy(packed,Object.entries(result.state.pack).map(([key,values])=>[key,new Map(Object.entries(values))]));
  if (result.round.phase !== oldPhase) {
    activeMode = result.round.phase === 'picking' ? 'pick' : 'pack';
    activeOrderKey = '';
    status('รอบนี้' + queueTitles[result.round.phase]);
  }
  render();
}

function roundManifest(lines,products) {
  const orders = packingOrders(products);
  return {
    pick:products.map(product=>[product.key,product.qty]),
    orders:orders.map(order=>({key:order.key,items:[...order.items].map(([key,item])=>[key,item.qty]),review:Boolean(order.review.size)})),
    unallocated:lines.some(line=>!referencedOrders(line).length)
  };
}
function snapshotDesk(lines) {
  return {lines,merchants:[...merchants],shelves:[...shelves],barcodes:[...barcodes]};
}
async function sendToPicking() {
  if (!canCreate() || sending || busy || teamRound) return;
  const lines = batchRows();
  if (!lines.length) return;
  if (notices.length && !window.confirm('รอบนี้มีข้อความแจ้งเตือนจากการอ่าน PDF โปรดตรวจว่ารายการครบก่อนส่งงาน ต้องการส่งรอบนี้ต่อหรือไม่?')) return;
  sending = true;
  render();
  status('กำลังส่งรอบให้คนหยิบ…');
  const form = new FormData();
  const sources = [...new Set(lines.map(line=>line.sourceHash))].map(id=>roundSourceFiles.get(id)?.file).filter(Boolean);
  const firstName = sources[0]?.name || lines[0].fileName || 'รอบหยิบสินค้า';
  form.set('payload',JSON.stringify({name:sources.length>1 ? firstName+' และอีก '+(sources.length-1)+' ไฟล์' : firstName,
    manifest:roundManifest(lines,aggregate(lines)),desk:snapshotDesk(lines)}));
  for (const file of sources) {
    form.append('pdf',file);
    form.append('type','source');
  }
  for (const {file} of awbFiles.values()) {
    form.append('pdf',file);
    form.append('type','awb');
  }
  try {
    const result = await teamApi('/api/rounds',{method:'POST',body:form});
    awaitingNewRound = true;
    // PDF images are already on this device. Reuse the exact submitted snapshot after commit.
    let committed;
    if (result.round && result.files && result.state && result.events) {
      const {desk,manifest} = JSON.parse(form.get('payload'));
      committed = {round:result.round,state:result.state,events:result.events,data:{desk,manifest,files:result.files}};
    }
    if (await openTeamRound(result.id,committed)) {
      status('ส่งงานให้หยิบแล้ว คนอื่นเห็นรอบนี้ในคิวรอหยิบ');
    } else {
      status('บันทึกรอบแล้ว เปิดได้จากคิวรอหยิบ');
    }
    void refreshQueue();
  } catch (error) {
    status(error.message);
  } finally {
    sending = false;
    render();
  }
}
function saveCurrentDraft() {
  return {lines:[...orderLines],merchants:[...merchants],shelves:[...shelves],barcodes:[...barcodes],
    picked:[...picked],packed:[...packed],packConfirmed:[...packConfirmed],excludedOrders,includeUnreferenced,activeMode,activeOrderKey};
}
function loadDesk(desk) {
  mapCopy(orderLines,desk.lines);
  for (const [target,name] of [[merchants,'merchants'],[shelves,'shelves'],[barcodes,'barcodes']]) {
    mapCopy(target,desk[name] || []);
  }
}
async function openTeamRound(id,committed) {
  if (busy || changing) return;
  const sequence = ++screenSequence;
  roundLoading = true;
  status('กำลังเปิดรอบ…');
  try {
    const result = committed || await teamApi(roundUrl(id));
    if (sequence !== screenSequence) return;
    if (!teamRound) draft = saveCurrentDraft();
    teamRound = result;
    newTaskIds.delete(id);
    loadDesk({...result.data.desk,lines:result.data.desk.lines.map((row,i)=>[String(i),row])});
    excludedOrders = new Set();
    includeUnreferenced = true;
    activeMode = result.round.phase === 'picking' ? 'pick' : 'pack';
    activeOrderKey = '';
    for (const input of ['search','orderSearch','channelFilter','packFilter','scan']) byId(input).value = '';
    pendingOnly = false;
    applyProgress(result);
    if (awaitingNewRound && draft) {
      draft.lines = [];
      draft.picked = [];
      draft.packed = [];
      draft.packConfirmed = [];
      draft.excludedOrders = new Set();
      draft.activeMode = 'pick';
      draft.activeOrderKey = '';
      importedFiles.clear();
      roundSourceFiles.clear();
      awbFiles.clear();
      notices.length = 0;
      fileCount = 0;
      clearAwbResult();
      byId('importStatus').textContent = 'เลือก PDF ตารางสินค้าจาก Shopee, Lazada หรือ TikTok Shop';
    }
    awaitingNewRound = false;
    status('');
    return true;
  } catch (error) {
    if (sequence === screenSequence) status(error.message);
  } finally {
    if (sequence === screenSequence) roundLoading = false;
  }
}
function leaveRound() {
  if (changing) return;
  ++screenSequence;
  roundLoading = false;
  teamRound = null;
  if (draft) {
    loadDesk(draft);
    mapCopy(picked,draft.picked);
    mapCopy(packed,draft.packed);
    packConfirmed.clear();
    for (const key of draft.packConfirmed) packConfirmed.add(key);
    ({excludedOrders,includeUnreferenced,activeMode,activeOrderKey} = draft);
  }
  draft = null;
  status('');
  render();
  void refreshQueue();
}
async function refreshQueue() {
  if (!staffUser) return;
  const sequence = ++queueSequence;
  try {
    const result = await teamApi('/api/rounds');
    if (sequence !== queueSequence) return;
    const changed = JSON.stringify(queueRows) !== JSON.stringify(result.rounds);
    queueRows = result.rounds;
    trackQueue(queueRows);
    if (!teamRound && changed) renderTeam();
  } catch (error) {
    if (!teamRound && sequence === queueSequence) status(error.message);
  }
}
function enqueueProgress(action,feedbackMessage='') {
  const id = teamRound?.round.id;
  if (!id || !canWork(teamRound.round.phase)) return;
  changing++;
  serial = serial.then(async()=>{
    try {
      const result = await teamApi(roundUrl(id)+'/progress',{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify(action)});
      if (teamRound?.round.id !== id) return;
      applyProgress(result);
      if (feedbackMessage) feedback(feedbackMessage,'ok');
      if (action.type === 'advance') {
        status(result.round.phase === 'packing' ? 'ส่งงานให้แพ็กแล้ว' : 'บันทึกว่าแพ็กเสร็จแล้ว');
        void pollRound();
      }
    } catch (error) {
      feedback(error.message,'error');
      status(error.message);
      void pollRound();
    } finally {
      changing--;
    }
  });
}
async function pollRound() {
  const id = teamRound?.round.id;
  if (!id || roundLoading || document.hidden) return;
  try {
    const result = await teamApi(roundUrl(id)+'/progress');
    if (teamRound?.round.id !== id || result.round.revision < teamRound.round.revision) return;
    if (result.round.filesExpiredAt && !teamRound.round.filesExpiredAt) {await openTeamRound(id);return;}
    if (result.round.revision !== teamRound.round.revision) applyProgress(result);
    else if (result.events?.length !== teamRound.events?.length) {
      teamRound.events = result.events;
      renderTeam();
    }
  } catch (error) { if (teamRound?.round.id === id) status(error.message); }
}
function renderTeam() {
  const host = byId('team');
  if (!staffUser) return;
  const heading = element('div',undefined,'team-head');
  const title = element('h2',teamRound ? (teamRound.round.trial?'[ทดลอง] ':'')+teamRound.round.name : ({picker:'คิวงานหยิบสินค้า',packer:'คิวงานแพ็กสินค้า',importer:'รอบงานที่นำเข้า',admin:'รอบงานของทีม'})[staffUser.role]);
  heading.append(title);
  if (teamRound) heading.append(element('span',queueTitles[teamRound.round.phase],'stage'));
  const line = element('p',message,'status');
  line.id = 'teamStatus';
  line.setAttribute('role','status');
  if (!teamRound) {
    const tabs = element('div',undefined,'team-tabs');
    for (const phase of tabsForRole()) {
      const label = queueTitles[phase];
      const count = queueRows.filter(row=>row.phase===phase).length;
      const button = teamButton(label+' '+fmt.format(count),()=>{queuePhase=phase;renderTeam();},phase===queuePhase?'selected':'');
      button.setAttribute('aria-pressed',String(queuePhase===phase));
      tabs.append(button);
    }
    const rows = element('div',undefined,'team-queue');
    for (const row of queueRows.filter(row=>row.phase===queuePhase)) {
      const button = teamButton('',()=>openTeamRound(row.id),'team-job');
      if (newTaskIds.has(row.id)) {
        button.classList.add('job-new');
        button.append(element('span','งานใหม่','new-label'));
      }
      button.append(element('strong',(row.trial?'[ทดลอง] ':'')+row.name),element('span',fmt.format(row.orders)+' ออเดอร์ · '+fmt.format(row.pieces)+' ชิ้น'),
        element('span',workTime.format(row.updatedAt)+(row.filesExpiredAt?' · ไฟล์หมดอายุ':'')));
      rows.append(button);
    }
    if (!rows.childElementCount) rows.append(element('p','ยังไม่มีรอบในคิวนี้','team-muted'));
    const actions = element('div',undefined,'team-actions');
    const send = teamButton(sending?'กำลังส่งรอบ…':'ส่งให้หยิบ',sendToPicking,'primary');
    send.disabled = !batchRows().length || sending || busy || awbBusy;
    if (canCreate()) actions.append(send);
    actions.append(teamButton('รีเฟรชคิว',refreshQueue));
    host.replaceChildren(heading,tabs,rows,actions,line);
    return;
  }
  const {round,data,state,events} = teamRound;
  const progress = Object.values(state.pick).reduce((sum,n)=>sum+n,0);
  const caption = element('p',fmt.format(round.orders)+' ออเดอร์ · หยิบ '+fmt.format(progress)+'/'+fmt.format(round.pieces)+' ชิ้น','team-muted');
  const actions = element('div',undefined,'team-actions');
  if (round.phase !== 'done' && canWork(round.phase)) {
    const label = round.phase === 'picking' ? 'หยิบเสร็จ · ส่งสรุปให้คนแพ็ก' : 'แพ็กเสร็จ';
    actions.append(teamButton(label,()=>enqueueProgress({type:'advance',phase:round.phase}),'primary'));
  }
  actions.append(teamButton('กลับไปที่คิว',leaveRound));
  const files = element('div',undefined,'team-files');
  if(round.filesExpiredAt) files.append(element('p','ไฟล์ต้นฉบับและรูปหมดอายุการจัดเก็บแล้ว ยังตรวจสอบประวัติการส่งงานได้','team-muted'));
  for (const file of data.files) {
    const link = element('a',(file.kind==='awb'?'ใบปะหน้า · ':'ต้นฉบับ · ')+file.name,'btn team-file');
    link.href = roundUrl(round.id)+'/files/'+file.id;
    link.target = '_blank';
    link.rel = 'noopener';
    files.append(link);
  }
  const history = element('details',undefined,'team-events');
  history.append(element('summary','ประวัติการส่งงาน'));
  for (const event of events || []) history.append(element('p', queueTitles[event.phase]+' · '+workTime.format(event.time)+(event.actor?' · '+event.actor:'')));
  host.replaceChildren(heading,caption,actions,files,history,line);
  if (round.phase === 'packing' && canWork('packing') && data.manifest.unallocated) {
    host.append(reviewCheckbox('!unallocated','ตรวจรายการที่ PDF ไม่มีเลขออเดอร์ครบแล้ว'));
  }
}
function reviewCheckbox(key,label) {
  const wrap = element('label',undefined,'checkLine team-review');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = teamRound.state.review.includes(key);
  input.onchange = () => enqueueProgress({type:'review',order:key,checked:input.checked});
  wrap.append(input,element('span',label));
  return wrap;
}

const originalUpdatePicked = updatePicked;
updatePicked = function(product,delta) {
  if (!teamRound) { if (staffUser?.role==='admin') return originalUpdatePicked(product,delta); return; }
  if (teamRound.round.phase !== 'picking' || !canWork('picking')) return;
  enqueueProgress({type:'pick',key:product.key,delta},'บันทึกยอดหยิบ '+product.name+' แล้ว');
};
const originalMarkPacked = markPacked;
markPacked = function(order,item,delta) {
  if (!teamRound) { if (staffUser?.role==='admin') return originalMarkPacked(order,item,delta); return; }
  if (teamRound.round.phase !== 'packing' || !canWork('packing') || order.review.size) return;
  enqueueProgress({type:'pack',order:order.key,key:item.key,delta},'บันทึกยอดตรวจ '+item.name+' แล้ว');
};
const originalConfirmPacked = confirmPacked;
confirmPacked = function(order,item,checked) {
  if (!teamRound) { if (staffUser?.role==='admin') return originalConfirmPacked(order,item,checked); return; }
  if (teamRound.round.phase !== 'packing' || !canWork('packing') || order.review.size) return;
  enqueueProgress({type:'confirmPack',order:order.key,key:item.key,checked},checked?'บันทึกตรวจครบ '+item.name+' แล้ว':'ยกเลิกยืนยัน '+item.name);
};
const originalRender = render;
render = function() {
  if (staffUser?.role==='picker' || staffUser?.role==='importer') activeMode='pick';
  if (staffUser?.role==='packer') activeMode='pack';
  originalRender();
  document.body.classList.toggle('staff-queue-only',Boolean(staffUser && !canCreate() && !teamRound));
  document.body.classList.toggle('online-round',Boolean(teamRound));
  if (teamRound) {
    const phase = teamRound.round.phase;
    const canScan = canWork(phase) && ((phase==='picking' && activeMode==='pick') || (phase==='packing' && activeMode==='pack'));
    if (!canScan) for (const id of ['scan','scanButton']) byId(id).disabled = true;
    if (!canScan) for (const button of document.querySelectorAll('.qty-plus,.qty-minus,.pack-confirm-button')) button.disabled = true;
    for (const button of document.querySelectorAll('[aria-label^="ตั้งบาร์โค้ด"]')) button.classList.add('team-hide-settings');
    if (phase === 'packing' && canWork('packing') && activeMode==='pack' && teamRound.data.manifest.orders.some(o=>o.key===activeOrderKey && o.review)) {
      byId('packDetail').append(reviewCheckbox(activeOrderKey,'เทียบต้นฉบับและตรวจแพ็กออเดอร์นี้ครบแล้ว'));
    }
  }
  renderTeam();
};
window.addEventListener('drop',event => {
  if (teamRound || !canCreate()) {event.preventDefault();event.stopImmediatePropagation();}
},true);
let queueTimer;
let queueCheckRunning = false;
async function checkQueue() {
  clearTimeout(queueTimer);
  if (queueCheckRunning || !staffUser || document.hidden) return;
  queueCheckRunning = true;
  try {
    await refreshQueue();
  } finally {
    queueCheckRunning = false;
    if (staffUser && !document.hidden) queueTimer = setTimeout(checkQueue, staffUser.role === 'importer' ? 4000 : 1200);
  }
}
setInterval(()=>{if (staffUser && teamRound && !document.hidden) void pollRound();},4000);
document.addEventListener('visibilitychange',()=>{
  clearTimeout(queueTimer);
  if (!document.hidden && staffUser) {
    void checkQueue();
    if (teamRound) void pollRound();
  }
});
render();
void initStaff();
