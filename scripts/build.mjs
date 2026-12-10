import {readFile,writeFile,mkdir} from 'node:fs/promises';

const read = path => readFile(new URL('../'+path,import.meta.url),'utf8');
const thirdParty=await Promise.all([
  readFile(new URL('../node_modules/pdfjs-dist/legacy/build/pdf.min.mjs',import.meta.url)),
  readFile(new URL('../node_modules/pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url)),
  read('../node_modules/pdf-lib/dist/pdf-lib.min.js'.replace('../',''))
]);
const [desk,ui,logic,server,auth,staffHtml,staffLogic] = await Promise.all(['worker/desk.html','worker/team.html','worker/team.js','worker/server.js','worker/auth.js','worker/staff.html','worker/staff.js'].map(read));
const toolbar = `<section id="staffToolbar" class="card staff-toolbar" hidden><span id="staffIdentity" class="staff-identity"></span><div class="notify-bell"><span aria-hidden="true">🔔</span> งานในคิว <span id="queueBadge" hidden>0</span></div><button id="toggleSound" class="btn" hidden>เปิดเสียงแจ้งเตือน</button><button id="manageStaff" class="btn" hidden>บัญชีพนักงาน</button><button id="staffLogout" class="btn">ออกจากระบบ</button><p id="trialNotice" class="trial-notice" hidden>โหมดทดลองร่วมกัน · ผู้สมัครทดลองทุกคนสามารถดูคิวนี้ได้ตามตำแหน่ง กรุณาใช้ PDF ตัวอย่างที่ไม่มีข้อมูลลูกค้าจริง</p><p id="notifyMessage" role="status" aria-live="polite"></p></section>`;
const admin = `<dialog id="staffAdmin"><div class="team-head"><h2>จัดการบัญชีพนักงาน</h2><button id="closeStaffAdmin" class="btn">ปิด</button></div><div id="staffMembers"></div><p id="staffAdminStatus" class="status" role="status"></p></dialog>`;
const html = desk.replace('__PDF_ENGINE_B64__',()=>thirdParty[0].toString('base64')).replace('__PDF_WORKER_B64__',()=>thirdParty[1].toString('base64')).replace('__PDF_LIB_SOURCE__',()=>thirdParty[2]).replace('<body>','<body class="staff-locked">').replace('</header>','</header>'+staffHtml).replace('</head>',ui+'\n</head>').replace('<main class="frame">','<main class="frame">'+toolbar+'<section id="team" class="card"></section>')
  .replace('</body>',admin+'<script>\n'+staffLogic+'\n'+logic+'\n</script>\n</body>');
await mkdir(new URL('../dist/server/',import.meta.url),{recursive:true});
await writeFile(new URL('../dist/server/index.js',import.meta.url),'const PAGE = '+JSON.stringify(html)+';\n'+auth+'\n'+server);
