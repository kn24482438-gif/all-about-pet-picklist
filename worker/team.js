const queueTitles = {picking:'รอหยิบ',packing:'รอแพ็ก',done:'แพ็กเสร็จ'};
const workTime = new Intl.DateTimeFormat('th-TH',{dateStyle:'medium',timeStyle:'short',timeZone:'Asia/Bangkok'});
let queuePhase = 'picking';
let queueRows = [];
let teamRound = null;
let draft = null;
let message = '';
let sending = false;
const pendingProgress = [];
let progressTimer;
let progressInFlight = false;
let syncBlocked = false;
let changing = 0;
let screenSequence = 0;
let queueSequence = 0;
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
  if (result.round.phase !== oldPhase) {
    activeMode = result.round.phase === 'picking' ? 'pick' : 'pack';
    activeOrderKey = '';
    status('รอบนี้' + queueTitles[result.round.phase]);
  }
  refreshProgressDisplay();
}
function projectedProgress() {
  const state = structuredClone(teamRound.state);
  const review = new Set(state.review || []);
  for (const {action} of pendingProgress) {
    if (action.type === 'pick' || action.type === 'pack') {
      const picking = action.type === 'pick';
      const order = picking ? null : teamRound.data.manifest.orders.find(order=>order.key===action.order);
      const target = (picking ? teamRound.data.manifest.pick : order?.items || []).find(([key])=>key===action.key)?.[1];
      const counts = picking ? state.pick : (state.pack[action.order] ??= {});
      const count = (counts[action.key] || 0) + action.delta;
      if (target === undefined || count < 0 || count > target) continue;
      counts[action.key] = count;
    } else if (action.type === 'review') {
      if (action.checked) review.add(action.order);
      else review.delete(action.order);
    }
  }
  state.review = [...review];
  return state;
}
function refreshProgressDisplay() {
  if (!teamRound) return;
  const state = projectedProgress();
  mapCopy(picked,Object.entries(state.pick));
  mapCopy(packed,Object.entries(state.pack).map(([key,values])=>[key,new Map(Object.entries(values))]));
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
  return {lines,merchants:[...merchants],barcodes:[...barcodes]};
}
async function sendToPicking() {
  if (!canCreate() || sending || busy || awbBusy || roundLoading || teamRound) return;
  const lines = batchRows();
  if (!lines.length) return;
  if (notices.length && !await askActionConfirmation('ตรวจสอบใบหยิบก่อนส่ง','รอบนี้มีข้อความแจ้งเตือนจากการอ่าน PDF โปรดตรวจว่ารายการครบแล้วก่อนส่งงาน','ส่งงานต่อ')) return;
  if (sending || busy || awbBusy || roundLoading || teamRound) return;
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
    // Only clear the local PDF and draft after the server confirms the new round.
    ++screenSequence;
    ++queueSequence;
    clearLocalRound();
    if (result.round) queueRows=[result.round,...queueRows.filter(row=>row.id!==result.id)];
    queuePhase='picking';
    trackQueue(queueRows);
    status('✓ ส่งงานให้คนหยิบแล้ว · พร้อมนำเข้าใบหยิบรอบใหม่');
    showActionToast('ส่งงานให้คนหยิบสำเร็จ','ใบหยิบถูกบันทึกในคิวรอหยิบแล้ว สามารถนำเข้ารอบใหม่ได้');
    void refreshQueue();
  } catch (error) {
    status(error.message);
    showCompletionWarning('ส่งงานไม่สำเร็จ',error.message+'\nไฟล์และรายการเดิมยังอยู่ กรุณาตรวจสอบแล้วลองใหม่');
  } finally {
    sending = false;
    for (const id of ['files','openAwb','openHistory']) byId(id).disabled=false;
    render();
  }
}
function saveCurrentDraft() {
  return {lines:[...orderLines],merchants:[...merchants],barcodes:[...barcodes],
    picked:[...picked],packed:[...packed],excludedOrders,includeUnreferenced,activeMode,activeOrderKey};
}
function loadDesk(desk) {
  clearPackingViewCache();
  mapCopy(orderLines,desk.lines);
  for (const [target,name] of [[merchants,'merchants'],[barcodes,'barcodes']]) {
    mapCopy(target,desk[name] || []);
  }
}
function showRoundLoading(id) {
  roundLoading=true;
  const name=queueRows.find(row=>row.id===id)?.name || teamRound?.round.name || '';
  byId('roundLoadingName').textContent=name;
  byId('roundLoadingIndicator').hidden=false;
  byId('team').setAttribute('aria-busy','true');
  for (const button of document.querySelectorAll('#team .team-job')) button.disabled=true;
  if (!teamRound && canCreate()) {
    const send=byId('team').querySelector('.team-actions .primary');
    if (send) send.disabled=true;
  }
}
function hideRoundLoading() {
  roundLoading=false;
  byId('roundLoadingIndicator').hidden=true;
  byId('team').removeAttribute('aria-busy');
  for (const button of document.querySelectorAll('#team .team-job')) button.disabled=sending;
  if (!teamRound && staffUser && canCreate()) {
    const send=byId('team').querySelector('.team-actions .primary');
    if (send) send.disabled=!batchRows().length||sending||busy||awbBusy;
  }
}
async function openTeamRound(id,committed) {
  if (roundLoading || sending || busy || changing || progressInFlight || syncBlocked) return;
  const sequence = ++screenSequence;
  showRoundLoading(id);
  status('กำลังเปิดรอบ…');
  try {
    const result = committed || await teamApi(roundUrl(id));
    if (sequence !== screenSequence) return;
    if (!teamRound) draft = saveCurrentDraft();
    teamRound = result;
    newTaskIds.delete(id);
    updateQueueNotice();
    loadDesk({...result.data.desk,lines:result.data.desk.lines.map((row,i)=>[String(i),row])});
    excludedOrders = new Set();
    includeUnreferenced = true;
    activeMode = result.round.phase === 'picking' ? 'pick' : 'pack';
    activeOrderKey = '';
    for (const input of ['search','orderSearch','channelFilter','packFilter','scan']) byId(input).value = '';
    pendingOnly = false;
    applyProgress(result);
    status('');
    return true;
  } catch (error) {
    if (sequence === screenSequence) {
      status(error.message);
      if (staffUser) showCompletionWarning('เปิดรอบงานไม่สำเร็จ',error.message+'\nกรุณาลองเปิดรอบอีกครั้ง');
    }
  } finally {
    if (sequence === screenSequence) hideRoundLoading();
  }
}
function leaveRound(options={}) {
  if (changing || progressInFlight || syncBlocked) return;
  ++screenSequence;
  hideRoundLoading();
  teamRound = null;
  if (draft) {
    loadDesk(draft);
    mapCopy(picked,draft.picked);
    mapCopy(packed,draft.packed);
    ({excludedOrders,includeUnreferenced,activeMode,activeOrderKey} = draft);
  }
  draft = null;
  status(options.message || '');
  render();
  void refreshQueue();
}
function finishRoundView(round,fromPhase='packing') {
  // Only called after a committed phase change. Remove from that role's working queue.
  ++queueSequence;
  queueRows = [round,...queueRows.filter(row=>row.id!==round.id)];
  newTaskIds.delete(round.id);
  trackQueue(queueRows);
  queuePhase = fromPhase;
  const picking=fromPhase==='picking';
  leaveRound({message:picking?'✓ ส่งงานให้คนแพ็กแล้ว · รอบนี้ออกจากคิวรอหยิบ':'✓ บันทึกแพ็กเสร็จแล้ว · รอบนี้อยู่ในประวัติ (แพ็กเสร็จ)'});
  showActionToast(picking?'ส่งงานให้คนแพ็กสำเร็จ':'บันทึกแพ็กเสร็จแล้ว',picking?'เปิดรอบถัดไปจากคิวรอหยิบได้เลย':'รอบงานถูกย้ายไปประวัติแล้ว');
  byId('team').scrollIntoView({block:'start'});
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
  if (!id || !canWork(teamRound.round.phase) || syncBlocked || pendingProgress.some(entry=>entry.action.type==='advance')) return;
  pendingProgress.push({action,feedbackMessage});
  changing = pendingProgress.length;
  refreshProgressDisplay();
  status('กำลังบันทึก '+changing+' รายการ…');
  if (feedbackMessage) feedback('อัปเดตยอดแล้ว · กำลังบันทึก','ok');
  if (!progressInFlight && !progressTimer) progressTimer = setTimeout(flushProgress,120);
}
async function flushProgress() {
  clearTimeout(progressTimer);
  progressTimer = undefined;
  if (progressInFlight || !pendingProgress.length || !teamRound) return;
  const id = teamRound.round.id;
  const advance = pendingProgress.findIndex(entry=>entry.action.type==='advance');
  const batch = pendingProgress.slice(0,advance===0 ? 1 : advance>0 ? Math.min(advance,64) : 64);
  const actions = batch.map(entry=>entry.action);
  progressInFlight = true;
  let completedRound;
  const fromPhase=teamRound.round.phase;
  try {
    const result = await teamApi(roundUrl(id)+'/progress',{method:'POST',
      headers:{'Content-Type':'application/json'},body:JSON.stringify(actions.length===1?actions[0]:{type:'batch',actions})});
    pendingProgress.splice(0,batch.length);
    changing = pendingProgress.length;
    applyProgress(result);
    const last = batch[batch.length-1];
    if (changing) status('กำลังบันทึก '+changing+' รายการ…');
    else {
      if (last.action.type==='advance') {
        if (result.round.phase!==fromPhase) completedRound=result.round;
      } else status('บันทึกยอดล่าสุดแล้ว');
      if (last.feedbackMessage) feedback(last.feedbackMessage,'ok');
    }
  } catch (error) {
    const unsaved = pendingProgress.length;
    pendingProgress.length = 0;
    changing = 0;
    syncBlocked = true;
    refreshProgressDisplay();
    status('ตรวจสอบการบันทึก '+unsaved+' รายการ: '+error.message+' · กำลังโหลดข้อมูลล่าสุด');
    try {
      const result = await teamApi(roundUrl(id)+'/progress');
      syncBlocked = false;
      const alreadyCompleted = result.round.phase!==fromPhase && (actions.some(action=>action.type==='advance') || canWork(fromPhase));
      applyProgress(result);
      if (alreadyCompleted) completedRound = result.round;
      else {
        status('โหลดข้อมูลล่าสุดแล้ว กรุณาตรวจยอดก่อนทำต่อ · '+error.message);
        feedback('กรุณาตรวจยอดล่าสุดก่อนทำต่อ','error');
        if (actions.some(action=>action.type==='advance' && action.phase===teamRound.round.phase)) {
          const phase=teamRound.round.phase;
          if ((phase==='picking' && !pickingCompletion().ready) || (phase==='packing' && !packingCompletion().ready)) warnIncompleteRound(phase);
          else showCompletionWarning(phase==='picking'?'ส่งงานไม่สำเร็จ':'บันทึกแพ็กไม่สำเร็จ',error.message+'\nรอบงานยังอยู่ในคิว กรุณาตรวจสอบแล้วลองใหม่');
        }
      }
    } catch {
      status('เชื่อมต่อไม่ได้ · รอโหลดข้อมูลล่าสุดก่อนบันทึกต่อ');
      if (actions.some(action=>action.type==='advance')) showCompletionWarning('ยังยืนยันผลการส่งงานไม่ได้','กรุณารอระบบโหลดข้อมูลล่าสุดก่อนทำงานต่อ เพื่อป้องกันการส่งงานซ้ำ');
    }
  } finally {
    progressInFlight = false;
    if (completedRound && teamRound?.round.id === id) finishRoundView(completedRound,fromPhase);
    else if (pendingProgress.length) progressTimer = setTimeout(flushProgress,0);
  }
}
window.addEventListener('beforeunload',event=>{
  if (sending || changing || syncBlocked) {event.preventDefault();event.returnValue='';}
});
async function pollRound() {
  const id = teamRound?.round.id;
  if (!id || roundLoading || changing || progressInFlight || document.hidden) return;
  try {
    const result = await teamApi(roundUrl(id)+'/progress');
    if (teamRound?.round.id !== id || changing || progressInFlight || result.round.revision < teamRound.round.revision) return;
    if (result.round.filesExpiredAt && !teamRound.round.filesExpiredAt) {await openTeamRound(id);return;}
    const fromPhase=teamRound.round.phase;
    if (result.round.phase!==fromPhase && canWork(fromPhase) && (fromPhase==='picking'||fromPhase==='packing')) {
      syncBlocked=false;applyProgress(result);finishRoundView(result.round,fromPhase);return;
    }
    if (syncBlocked) {syncBlocked=false;applyProgress(result);status('โหลดข้อมูลล่าสุดแล้ว กรุณาตรวจยอดก่อนทำต่อ');}
    else if (result.round.revision !== teamRound.round.revision) applyProgress(result);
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
  const title = element('h2',teamRound ? (teamRound.round.trial?'[ข้อมูลเดิม] ':'')+teamRound.round.name : ({picker:'คิวงานหยิบสินค้า',packer:'คิวงานแพ็กสินค้า',importer:'รอบงานที่นำเข้า',admin:'รอบงานของทีม'})[staffUser.role]);
  heading.append(title);
  if (teamRound) {const stage=element('span',queueTitles[teamRound.round.phase],'stage');stage.dataset.phase=teamRound.round.phase;heading.append(stage);}
  const line = element('p',message,'status');
  line.id = 'teamStatus';
  line.setAttribute('role','status');
  if (!teamRound) {
    const tabs = element('div',undefined,'team-tabs');
    for (const phase of tabsForRole()) {
      const label = phase === 'done' ? 'ประวัติ (แพ็กเสร็จ)' : queueTitles[phase];
      const count = queueRows.filter(row=>row.phase===phase).length;
      const button = teamButton(label+' '+fmt.format(count),()=>{queuePhase=phase;renderTeam();},'queue-tab tab-'+phase+(phase===queuePhase?' selected':''));
      button.setAttribute('aria-pressed',String(queuePhase===phase));
      tabs.append(button);
    }
    const rows = element('div',undefined,'team-queue');
    for (const row of queueRows.filter(row=>row.phase===queuePhase)) {
      const button = teamButton('',()=>openTeamRound(row.id),'team-job');
      button.disabled=sending||roundLoading;
      button.dataset.phase=row.phase;
      button.classList.add('action-job');
      if (newTaskIds.has(row.id)) {
        button.classList.add('job-new');
        button.append(element('span','งานใหม่','new-label'));
      }
      button.append(element('strong',(row.trial?'[ข้อมูลเดิม] ':'')+row.name),
        element('span',fmt.format(row.orders)+' ออเดอร์ · '+fmt.format(row.pieces)+' ชิ้น','job-meta'),
        element('span',workTime.format(row.updatedAt)+(row.filesExpiredAt?' · ไฟล์หมดอายุ':''),'job-time'));
      button.append(element('span','เปิดรอบ →','job-open-label'));
      rows.append(button);
    }
    if (!rows.childElementCount) rows.append(element('p','ยังไม่มีรอบในคิวนี้','queue-empty'));
    const actions = element('div',undefined,'team-actions');
    const send = teamButton(sending?'กำลังส่งรอบ…':'ส่งให้หยิบ',sendToPicking,'primary action-send');
    send.disabled = !batchRows().length || sending || busy || awbBusy || roundLoading;
    if (canCreate()) actions.append(send);
    actions.append(teamButton('รีเฟรชคิว',refreshQueue,'action-refresh tone-utility'));
    heading.append(actions);
    host.replaceChildren(heading,tabs,rows,line);
    return;
  }
  const {round,data,state,events} = teamRound;
  const pickedTotal = [...picked.values()].reduce((sum,n)=>sum+n,0);
  const packing = round.phase==='packing';
  const done = round.phase==='done';
  const packProgress = packing ? packingCompletion() : null;
  const progress = done ? round.orders : packing ? packProgress.complete : pickedTotal;
  const target = done||packing ? round.orders : round.pieces;
  const caption = element('div',undefined,'round-progress');
  const progressLabel = element('div',undefined,'round-progress-label');
  progressLabel.append(element('span',done?'แพ็กเสร็จสิ้น':packing?'ตรวจครบตามออเดอร์':'ความคืบหน้าการหยิบ'),
    element('strong',fmt.format(progress)+' / '+fmt.format(target)+(packing||done?' ออเดอร์':' ชิ้น')));
  const meter=element('progress');
  meter.max=Math.max(1,target);meter.value=Math.min(progress,Math.max(1,target));
  meter.setAttribute('aria-label',progressLabel.textContent);
  caption.append(progressLabel,meter);
  const actions = element('div',undefined,'team-actions');
  if (round.phase !== 'done' && canWork(round.phase)) {
    const packing = round.phase === 'packing';
    const label = packing ? 'ยืนยันแพ็กเสร็จ · บันทึกประวัติ' : 'หยิบเสร็จ · ส่งสรุปให้คนแพ็ก';
    const advance = teamButton(label,packing ? finishPacking : finishPicking,packing?'primary action-finish':'primary action-send');
    advance.disabled = Boolean(changing || syncBlocked);
    actions.append(advance);
  }
  const back = teamButton('กลับไปที่คิว',leaveRound,'action-back tone-secondary');
  back.disabled = Boolean(changing || syncBlocked);
  actions.append(back);
  const files = element('div',undefined,'team-files');
  const originals=element('details',undefined,'team-documents');
  const originalLinks=element('div',undefined,'team-files');
  originals.open=Boolean(host.querySelector('.team-documents')?.open);
  if(round.filesExpiredAt) files.append(element('p','ไฟล์ต้นฉบับและรูปหมดอายุการจัดเก็บแล้ว ยังตรวจสอบประวัติการส่งงานได้','team-muted'));
  for (const file of data.files) {
    const link = element('a',(file.kind==='awb'?'ใบปะหน้า · ':'ต้นฉบับ · ')+file.name,'btn team-file action-file tone-utility');
    link.href = roundUrl(round.id)+'/files/'+file.id;
    link.target = '_blank';
    link.rel = 'noopener';
    (file.kind==='awb'?files:originalLinks).append(link);
  }
  if (originalLinks.childElementCount) {
    originals.append(element('summary','เอกสารต้นฉบับ ('+fmt.format(originalLinks.childElementCount)+')'),originalLinks);
    files.append(originals);
  }
  const history = element('details',undefined,'team-events');
  history.open=Boolean(host.querySelector('.team-events')?.open);
  history.append(element('summary','ประวัติการส่งงาน'));
  for (const event of events || []) history.append(element('p', queueTitles[event.phase]+' · '+workTime.format(event.time)+(event.actor?' · '+event.actor:'')));
  const controls=element('div',undefined,'round-action-layout');
  controls.append(caption,actions);
  const documents=element('div',undefined,'round-document-layout');
  if (files.childElementCount) documents.append(files);
  documents.append(history);
  host.replaceChildren(heading,controls,documents,line);
  if (round.phase === 'packing' && canWork('packing') && data.manifest.unallocated) {
    host.append(reviewCheckbox('!unallocated','ตรวจรายการที่ PDF ไม่มีเลขออเดอร์ครบแล้ว'));
  }
}
function packingCompletion() {
  const manifest = teamRound.data.manifest;
  const state = projectedProgress();
  const orders = manifest.orders;
  const complete = orders.filter(order=>order.review ? state.review.includes(order.key) :
    order.items.every(([key,qty])=>state.pack[order.key]?.[key] === qty)).length;
  const unallocatedReady = !manifest.unallocated || state.review.includes('!unallocated');
  return {complete,total:orders.length,ready:complete === orders.length && unallocatedReady,unallocatedReady};
}
function pickingCompletion() {
  const targets=teamRound.data.manifest.pick;
  const counts=projectedProgress().pick;
  const incomplete=targets.filter(([key,qty])=>(counts[key]||0)!==qty);
  const remaining=incomplete.reduce((sum,[key,qty])=>sum+Math.max(0,qty-(counts[key]||0)),0);
  return {ready:incomplete.length===0,remaining,items:incomplete.length};
}
function warnIncompleteRound(phase) {
  if (phase==='picking') {
    const progress=pickingCompletion();
    showCompletionWarning('ยังติ๊กหยิบสินค้าไม่ครบ','โปรดตรวจสอบยอดหยิบให้ครบก่อนส่งให้คนแพ็ก\nยังขาด '+fmt.format(progress.remaining)+' ชิ้น จาก '+fmt.format(progress.items)+' รายการ');
  } else {
    const progress=packingCompletion();
    const details='ตรวจครบ '+fmt.format(progress.complete)+' / '+fmt.format(progress.total)+' ออเดอร์';
    showCompletionWarning('ยังตรวจแพ็กสินค้าไม่ครบ','โปรดตรวจสอบสินค้าทุกออเดอร์ก่อนบันทึกประวัติ\n'+details+
      (progress.unallocatedReady?'':'\nยังมีรายการที่ต้องตรวจเทียบ PDF'));
  }
}
function finishPicking() {
  if (teamRound?.round.phase !== 'picking' || !canWork('picking') || changing || syncBlocked) return;
  if (!pickingCompletion().ready) {warnIncompleteRound('picking');return;}
  enqueueProgress({type:'advance',phase:'picking'});
}
function finishPacking() {
  if (teamRound?.round.phase !== 'packing' || !canWork('packing') || changing || syncBlocked) return;
  if (!packingCompletion().ready) {warnIncompleteRound('packing');return;}
  enqueueProgress({type:'advance',phase:'packing'});
}
function renderPackFinish() {
  const host = byId('packFinish');
  const show = teamRound?.round.phase === 'packing' && canWork('packing') && activeMode==='pack';
  host.hidden = !show;
  if (!show) {host.replaceChildren();return;}
  const progress = packingCompletion();
  const note = element('div',undefined,'pack-finish-note');
  note.append(element('strong', 'ตรวจครบ '+fmt.format(progress.complete)+' / '+fmt.format(progress.total)+' ออเดอร์'),
    element('small',changing ? 'กำลังบันทึกยอดล่าสุด…' : syncBlocked ? 'กำลังตรวจสอบข้อมูลล่าสุด' :
      progress.ready ? 'พร้อมบันทึกประวัติและออกจากคิว' :
      !progress.unallocatedReady ? 'ตรวจรายการที่ไม่มีเลขออเดอร์ให้ครบก่อน' : 'ตรวจสินค้าทุกออเดอร์ให้ครบก่อนยืนยัน'));
  const button = teamButton('ยืนยันแพ็กเสร็จ · บันทึกประวัติ',finishPacking,'primary action-finish');
  button.disabled = Boolean(changing || syncBlocked);
  host.replaceChildren(note,button);
}
function reviewCheckbox(key,label) {
  const wrap = element('label',undefined,'checkLine team-review');
  const input = element('input');
  input.type = 'checkbox';
  input.checked = projectedProgress().review.includes(key);
  input.disabled = syncBlocked;
  input.onchange = () => enqueueProgress({type:'review',order:key,checked:input.checked});
  wrap.append(input,element('span',label));
  return wrap;
}

const originalUpdatePicked = updatePicked;
updatePicked = function(product,delta) {
  if (!teamRound) { if (staffUser?.role==='admin') return originalUpdatePicked(product,delta); return; }
  if (teamRound.round.phase !== 'picking' || !canWork('picking')) return;
  const count = (picked.get(product.key) || 0) + delta;
  if (count < 0 || count > product.qty) return;
  enqueueProgress({type:'pick',key:product.key,delta},'บันทึกยอดหยิบ '+product.name+' แล้ว');
};
const originalMarkPacked = markPacked;
markPacked = function(order,item,delta) {
  if (!teamRound) { if (staffUser?.role==='admin') return originalMarkPacked(order,item,delta); return; }
  if (teamRound.round.phase !== 'packing' || !canWork('packing') || order.review.size) return;
  const count = (packed.get(order.key)?.get(item.key) || 0) + delta;
  if (count < 0 || count > item.qty) return;
  activeOrderKey=order.key;
  enqueueProgress({type:'pack',order:order.key,key:item.key,delta},'บันทึกยอดตรวจ '+item.name+' แล้ว');
};
const originalRender = render;
render = function() {
  if (staffUser?.role==='picker' || staffUser?.role==='importer') activeMode='pick';
  if (staffUser?.role==='packer') activeMode='pack';
  originalRender();
  if (sending) for (const id of ['choose','files','sourcePlatform','openSelection','reset','resetPackRound','openAwb','saveRound','openHistory']) byId(id).disabled=true;
  document.body.classList.toggle('staff-queue-only',Boolean(staffUser && !canCreate() && !teamRound));
  document.body.classList.toggle('online-round',Boolean(teamRound));
  if (teamRound) {
    const phase = teamRound.round.phase;
    const canScan = !syncBlocked && !pendingProgress.some(entry=>entry.action.type==='advance') && canWork(phase) && ((phase==='picking' && activeMode==='pick') || (phase==='packing' && activeMode==='pack'));
    if (!canScan) for (const id of ['scan','scanButton']) byId(id).disabled = true;
    if (!canScan) for (const button of document.querySelectorAll('.qty-plus,.qty-minus')) button.disabled = true;
    else if (activeMode==='pack') for (const button of document.querySelectorAll('#packDetail .qty-plus,#packDetail .qty-minus')) button.disabled=button.dataset.quantityDisabled==='true';
    for (const button of document.querySelectorAll('#packDetail .pack-scan-order')) button.disabled=!canScan || busy;
    for (const button of document.querySelectorAll('[aria-label^="ตั้งบาร์โค้ด"]')) button.classList.add('team-hide-settings');
    if (activeMode==='pack') {
      const verified=new Set(projectedProgress().review);
      for (const section of document.querySelectorAll('#packDetail .pack-order-section')) {
        const slot=section.querySelector('.pack-review-slot');
        if (!slot) continue;
        if (phase!=='packing' || !canWork('packing')) {slot.replaceChildren();continue;}
        const key=section.dataset.orderKey;
        if (!slot.firstElementChild) slot.append(reviewCheckbox(key,'เทียบต้นฉบับและตรวจแพ็กออเดอร์นี้ครบแล้ว'));
        const input=slot.querySelector('input');
        input.checked=verified.has(key);
        input.disabled=syncBlocked||pendingProgress.some(entry=>entry.action.type==='advance');
      }
    }
  }
  renderTeam();
  renderPackFinish();
};
window.addEventListener('drop',event => {
  if (sending || teamRound || !canCreate()) {event.preventDefault();event.stopImmediatePropagation();}
},true);
let queueTimer;
let queueCheckRunning = false;
async function checkQueue() {
  clearTimeout(queueTimer);
  if (queueCheckRunning || !staffUser || (document.hidden && !canAlert())) return;
  queueCheckRunning = true;
  try {
    await refreshQueue();
  } finally {
    queueCheckRunning = false;
    if (staffUser && (!document.hidden || canAlert())) queueTimer = setTimeout(checkQueue, document.hidden ? 6000 : staffUser.role === 'importer' ? 4000 : 1200);
  }
}
setInterval(()=>{if (staffUser && teamRound && !document.hidden) void pollRound();},4000);
document.addEventListener('visibilitychange',()=>{
  clearTimeout(queueTimer);
  if (staffUser && (!document.hidden || canAlert())) {
    void checkQueue();
    if (!document.hidden) {
      if (canAlert() && soundEnabled) prepareAlertAudio();
      if (teamRound) void pollRound();
    }
  }
});
render();
void initStaff();
