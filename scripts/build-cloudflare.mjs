import {readFile,writeFile,mkdir} from 'node:fs/promises';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const [desk,ui,logic,server,auth,staffHtml,staffLogic]=await Promise.all(['worker/desk.html','worker/team.html','worker/team.js','worker/server.js','worker/auth.js','worker/staff.html','worker/staff.js'].map(read));
const toolbar = `<section id="staffToolbar" class="card staff-toolbar" hidden><span id="staffIdentity" class="staff-identity"></span><div class="notify-bell"><span aria-hidden="true">🔔</span> งานในคิว <span id="queueBadge" hidden>0</span></div><button id="toggleSound" class="btn" hidden>เปิดเสียงแจ้งเตือน</button><button id="manageStaff" class="btn" hidden>บัญชีพนักงาน</button><button id="staffLogout" class="btn">ออกจากระบบ</button><p id="trialNotice" class="trial-notice" hidden>โหมดทดลองร่วมกัน · ผู้สมัครทดลองทุกคนสามารถดูคิวนี้ได้ตามตำแหน่ง กรุณาใช้ PDF ตัวอย่างที่ไม่มีข้อมูลลูกค้าจริง</p><p id="notifyMessage" role="status" aria-live="polite"></p></section>`;
const admin = `<dialog id="staffAdmin"><div class="team-head"><h2>จัดการบัญชีพนักงาน</h2><button id="closeStaffAdmin" class="btn">ปิด</button></div><div id="staffMembers"></div><p id="staffAdminStatus" class="status" role="status"></p></dialog>`;
let page=desk.replace(/<script id="pdf(?:Engine|Worker)" type="application\/octet-stream">.*?<\/script>/g,'')
  .replace('<script>\n__PDF_LIB_SOURCE__</script>', '<script defer src="https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js" integrity="sha256-D5pcrQeUHwgmWGyU4InYm5GMRuXBfPLVo8b2ZuO8aU8=" crossorigin="anonymous"></script>')
  .replace(/const engine = \(\(\) => \{[\s\S]*?\n\}\)\(\);/, `const engine = (() => {
    let loader;
    async function verifiedModule(url, hash, fallback){
      let bytes;
      for(const source of [url, fallback]){
        try {
          const response=await fetch(source,{credentials:'omit'});
          if(!response.ok)throw Error('PDF library unavailable');
          const data=await response.arrayBuffer();
          const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',data)),b=>b.toString(16).padStart(2,'0')).join('');
          if(digest!==hash)throw Error('PDF library integrity check failed');
          bytes=data; break;
        } catch {}
      }
      if(!bytes)throw Error('โหลดตัวอ่าน PDF ไม่สำเร็จ กรุณาลองใหม่');
      return URL.createObjectURL(new Blob([bytes],{type:'text/javascript'}));
    }
    return () => loader ??= Promise.all([
      verifiedModule('https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.min.mjs','0d29c4871eff0b72f3896825f2673ddf7dfbccf815a7095a5d14f5aa68fab0e5','/assets/pdf-5.6.205.min.mjs'),
      verifiedModule('https://cdn.jsdelivr.net/npm/pdfjs-dist@5.6.205/legacy/build/pdf.worker.min.mjs','7fc442c268d107d656755252cf38c422a88e825b7f0caaac6a5f58364dff4179','/assets/pdf-worker-5.6.205.min.mjs')
    ]).then(async ([module,worker])=>{const pdf=await import(module);pdf.GlobalWorkerOptions.workerSrc=worker;return pdf;}).catch(error=>{loader=undefined;throw error;});
  })();`)
  .replace('<body>','<body class="staff-locked">').replace('</header>','</header>'+staffHtml).replace('</head>',ui+'\n</head>').replace('<main class="frame">','<main class="frame">'+toolbar+'<section id="team" class="card"></section>')
  .replace('</body>',admin+'<script>\n'+staffLogic+'\n'+logic+'\n</script>\n</body>');
if(page.includes('__PDF_')) throw Error('Unresolved PDF placeholder');
await mkdir(new URL('../dist/cloudflare/',import.meta.url),{recursive:true});
await writeFile(new URL('../dist/cloudflare/page.js',import.meta.url),'export default '+JSON.stringify(page)+';\n');
await writeFile(new URL('../dist/cloudflare/app.js',import.meta.url),"import PAGE from './page.js';\n"+auth+'\n'+server);
for (const [src,dst] of [['cloudflare/entry.mjs','index.js'],['cloudflare/pdf-assets.mjs','pdf-assets.js'],['cloudflare/b2-storage.mjs','b2-storage.js']]){
  await writeFile(new URL('../dist/cloudflare/'+dst,import.meta.url),await read(src));
}
