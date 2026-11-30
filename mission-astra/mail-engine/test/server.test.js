const TMP=require('os').tmpdir()+'/mailkit-test';require('fs').mkdirSync(TMP,{recursive:true});
const assert=require('assert'),fs=require('fs');
const K=require('../mailkit');
const {makeUsers}=require('../mailkit/users');
const A=require('../mailkit/auth');
let fails=0;const T=async(n,f)=>{try{await f();console.log('PASS',n)}catch(e){fails++;console.log('FAIL',n,'\n  ',e.message.split('\n').slice(0,3).join(' | '))}};
fs.rmSync(TMP+'/s',{recursive:true,force:true});
const outbox=[];const transport={sendMail:async m=>{outbox.push(m);return{messageId:'<1>',accepted:[m.to],rejected:[]}},verify:async()=>true};
const PORT=8793,BASE=`http://127.0.0.1:${PORT}`;
const store=K.fileStore(TMP+'/s');
const m=K.createMailer({user:'sys@gmail.com',pass:'x',transport,perMinute:0,dailyLimit:0,baseUrl:BASE,secret:'0123456789abcdef0123',store,appName:'Astra Mail'});
const srv=m.serve({port:PORT,apiToken:'api-token-123'});
const users=makeUsers({store,mailer:m,appName:'Astra Mail',dashboardUrl:BASE});const root={email:'cli',perms:new Set(A.ALL)};
class C{constructor(){this.c={}}
 async req(p,{method='GET',form,headers={}}={}){const ck=Object.entries(this.c).map(([k,v])=>`${k}=${v}`).join('; ');const r=await fetch(BASE+p,{method,redirect:'manual',headers:{...(ck?{cookie:ck}:{}),...(form?{'content-type':'application/x-www-form-urlencoded'}:{}),...headers},body:form?new URLSearchParams(form).toString():undefined});
  for(const s of r.headers.getSetCookie()){const [kv]=s.split(';'),i=kv.indexOf('='),k=kv.slice(0,i),v=kv.slice(i+1);v===''?delete this.c[k]:this.c[k]=v}
  r.body_=await r.text();return r}
 csrf(h){return (h.match(/name="csrf" value="([^"]+)"/)||[])[1]}
 async post(p,form){const page=await this.req('/dashboard');const csrf=this.csrf(page.body_)||this.csrf((await this.req('/account')).body_);return this.req(p,{method:'POST',form:{csrf,...form}})}}
const tokenFrom=s=>s.match(/set-password\?token=([A-Za-z0-9_-]+)/)[1];
const GOOD='Correct-horse-battery-9';
const activate=async(email,role,actor=root)=>{const r=await users.create(actor,{email,name:email.split('@')[0],role},{mail:false});const c=new C();const t=tokenFrom(r.link);const x=await c.req('/set-password',{method:'POST',form:{token:t,password:GOOD,confirm:GOOD}});assert.equal(x.status,303,'activate '+email);return c};
(async()=>{await new Promise(r=>setTimeout(r,200));
let admin,viewer,mgr;const mkRoles=()=>users.roles();
await T('public pages need no login; dashboard redirects to /login; no users -> cannot log in',async()=>{
 const c=new C();let r=await c.req('/dashboard');assert.equal(r.status,303);assert.equal(r.headers.get('location'),'/login');
 r=await c.req('/login',{method:'POST',form:{email:'x@y.com',password:'whatever-123456'}});assert.equal(r.status,401);assert(/Wrong email or password/.test(r.body_))});
await T('CLI-style admin creation: one-time link, admin chooses OWN password; weak passwords refused',async()=>{
 const r=await users.create(root,{email:'Boss@Co.com',name:'Boss',role:'admin'},{mail:false});assert(r.link.includes('/set-password?token='));assert.equal(r.user.pwHash,null);
 const t=tokenFrom(r.link),c=new C();assert.equal((await c.req('/set-password?token='+t)).status,200);
 for(const [pw,re] of [['short1','12 characters'],['password1234','too easy'],['boss-co-123456789','email name'],['onlyletterslongenough','number or symbol']]){const x=await c.req('/set-password',{method:'POST',form:{token:t,password:pw,confirm:pw}});assert.equal(x.status,400);assert(x.body_.includes(re),pw+' -> '+x.body_.slice(0,0))}
 let x=await c.req('/set-password',{method:'POST',form:{token:t,password:GOOD,confirm:GOOD+'x'}});assert.equal(x.status,400);
 x=await c.req('/set-password',{method:'POST',form:{token:t,password:GOOD,confirm:GOOD}});assert.equal(x.status,303);assert(c.c.mk_sid);admin=c;
 assert.equal((await new C().req('/set-password?token='+t)).status,400);                       // link is single use
 const stored=(await users.get('boss@co.com'));assert(stored.pwHash.startsWith('scrypt$')&&!JSON.stringify(stored).includes(GOOD));assert.equal(stored.status,'active')});
await T('security headers, HttpOnly SameSite cookie, dashboard renders for admin',async()=>{
 const r=await admin.req('/dashboard');assert.equal(r.status,200);assert(r.headers.get('content-security-policy').includes("default-src 'none'"));assert.equal(r.headers.get('x-frame-options'),'DENY');
 assert(r.body_.includes('Suppression list')&&r.body_.includes('Roles &amp; permissions')&&r.body_.includes('Audit log'));
 const raw=await new C().req('/login',{method:'POST',form:{email:'boss@co.com',password:GOOD}});const sc=raw.headers.getSetCookie()[0];assert(/HttpOnly/.test(sc)&&/SameSite=Strict/.test(sc))});
await T('admin invites user by mail: invite mail has one-time link, admin never sees/sets a password',async()=>{
 outbox.length=0;const r=await admin.post('/users/create',{email:'viewer@co.com',name:'Vee',role:'viewer'});assert.equal(r.status,200);assert(r.body_.includes('Mail sent'));
 const mail=outbox.find(x=>x.to==='viewer@co.com');assert(mail&&/set-password\?token=/.test(mail.text));assert(!mail.headers['List-Unsubscribe'],'invite must be transactional');assert(!/password\s*[:=]/i.test(mail.text.replace(/Set your own password/,'')));
 const c=new C(),t=tokenFrom(mail.text);const x=await c.req('/set-password',{method:'POST',form:{token:t,password:GOOD+'v',confirm:GOOD+'v'}});assert.equal(x.status,303);viewer=c});
await T('viewer sees only Overview; Bounces/Users/Roles/exports are 403; /api/stats has no recipient data',async()=>{
 const d=await viewer.req('/dashboard');assert(d.body_.includes('Overview')&&!d.body_.includes('Suppression list')&&!d.body_.includes('Audit log'));
 for(const p of ['/dashboard?tab=bounces','/dashboard?tab=users','/dashboard?tab=roles','/dashboard?tab=audit','/dashboard?tab=suppression'])assert.equal((await viewer.req(p)).status,403,p);
 for(const p of ['/export/bounces.csv','/export/recipients.csv','/export/suppression.csv'])assert.equal((await viewer.req(p)).status,403,p);
 const j=JSON.parse((await viewer.req('/api/stats')).body_);assert.deepEqual(j.recipients,[]);assert.deepEqual(j.bounces,[])});
await T('viewer cannot POST admin actions even with a valid csrf token (server-side permission check)',async()=>{
 for(const [p,f] of [['/suppression/add',{email:'x@y.com'}],['/users/create',{email:'n@co.com',role:'viewer'}],['/roles/save',{}],['/roles/create',{name:'hack'}],['/users/delete',{email:'boss@co.com'}]]){const r=await viewer.post(p,f);assert.equal(r.status,400,p);assert(/permission/.test(r.body_),p)}
 assert.equal((await users.list()).length,2);assert(!(await mkRoles()).hack)});
await T('CSRF: POST without / with wrong token -> 403, nothing changes',async()=>{
 let r=await admin.req('/suppression/add',{method:'POST',form:{email:'csrf@x.com'}});assert.equal(r.status,403);r=await admin.req('/suppression/add',{method:'POST',form:{csrf:'bad',email:'csrf@x.com'}});assert.equal(r.status,403);assert.equal(await m.isSuppressed('csrf@x.com'),null);
 r=await admin.req('/suppression/add',{method:'POST',form:{email:'csrf@x.com'},headers:{'sec-fetch-site':'cross-site'}});assert.equal(r.status,403)});
await T('role permission setup: admin ticks bounces.view for viewer -> takes effect immediately; admin role locked',async()=>{
 const rolesPage=await admin.req('/dashboard?tab=roles');assert(/name="p:viewer:bounces.view"/.test(rolesPage.body_));assert(/name="p:admin:users.manage"[^>]*disabled/.test(rolesPage.body_));
 const cur=(await users.roles());const form={};for(const r of ['manager','viewer'])for(const p of cur[r].perms)form[`p:${r}:${p}`]='on';form['p:viewer:bounces.view']='on';
 let r=await admin.post('/roles/save',form);assert.equal(r.status,200);assert(r.body_.includes('Permissions saved'));assert.equal((await viewer.req('/dashboard?tab=bounces')).status,200);
 const h=Object.fromEntries(Object.entries(form).map(([k,v])=>[k,v]));r=await admin.post('/roles/save',{...form,'p:admin:users.manage':'',});assert((await users.roles()).admin.perms.includes('users.manage'))});
await T('custom role: create, give perms, assign, then delete only when unused',async()=>{
 let r=await admin.post('/roles/create',{name:'helpdesk'});assert(r.body_.includes('created'));assert.equal((await admin.post('/roles/create',{name:'helpdesk'})).status,400);assert.equal((await admin.post('/roles/create',{name:'Bad Name'})).status,400);
 const form={};for(const [n,ro] of Object.entries(await users.roles()))if(!ro.locked)for(const p of ro.perms)form[`p:${n}:${p}`]='on';for(const p of ['users.view','users.manage','analytics.view'])form[`p:helpdesk:${p}`]='on';await admin.post('/roles/save',form);
 assert.deepEqual((await users.roles()).helpdesk.perms.sort(),['analytics.view','users.manage','users.view']);
 const r2=await users.create(root,{email:'help@co.com',role:'helpdesk'},{mail:false});assert(r2.link);
 const d=await admin.post('/roles/delete',{role:'helpdesk'});assert.equal(d.status,400);assert(/still have this role/.test(d.body_));const b=await admin.post('/roles/delete',{role:'manager'});assert.equal(b.status,400)});
await T('per-user permission: deny suppression.manage on a manager beats the role; allow adds one',async()=>{
 mgr=await activate('mgr@co.com','manager');assert((await mgr.req('/dashboard?tab=suppression')).status===200);
 let r=await mgr.post('/suppression/add',{email:'ok1@x.com',note:'t'});assert.equal(r.status,200);assert(await m.isSuppressed('ok1@x.com'));
 const form={name:'M',email:'mgr@co.com',role:'manager','perm:suppression.manage':'deny','perm:audit.view':'allow'};r=await admin.post('/users/update',form);assert.equal(r.status,200);
 assert.equal((await mgr.req('/dashboard')).status,303,'edit signs the user out (sv bump)');mgr=new C();await mgr.req('/login',{method:'POST',form:{email:'mgr@co.com',password:GOOD}});
 r=await mgr.post('/suppression/add',{email:'ok2@x.com'});assert.equal(r.status,400);assert.equal(await m.isSuppressed('ok2@x.com'),null);assert.equal((await mgr.req('/dashboard?tab=audit')).status,200)});
await T('PRIVILEGE ESCALATION: helpdesk (users.manage only) cannot create admins, grant what it lacks, edit admins, or edit itself',async()=>{
 {const cur=await users.roles(),f={};for(const r of ['manager','viewer','helpdesk'])for(const p of cur[r].perms)if(!(r==='viewer'&&p==='bounces.view'))f[`p:${r}:${p}`]='on';await admin.post('/roles/save',f)} // back to a plain viewer
 const h=await activate('h2@co.com','helpdesk');
 const page=await h.req('/dashboard?tab=users');assert(!/<option value="admin"/.test(page.body_),'admin not offered');
 let r=await h.post('/users/create',{email:'evil@co.com',role:'admin'});assert.equal(r.status,400);const fl=(r.body_.match(/class="fl[^>]*>([^<]*)/)||[])[1];assert(/only give permissions/.test(r.body_),'flash=['+fl+'] status='+r.status+' hasNoAccess='+/No access/.test(r.body_));assert.equal(await users.get('evil@co.com'),null);
 r=await h.post('/users/create',{email:'evil2@co.com',role:'manager'});assert.equal(r.status,400);                                   // manager has perms helpdesk lacks
 r=await h.post('/users/update',{email:'boss@co.com',role:'viewer'});assert.equal(r.status,400);assert(/more access/.test(r.body_));assert.equal((await users.get('boss@co.com')).role,'admin');
 r=await h.post('/users/status',{email:'boss@co.com',disabled:'1'});assert.equal(r.status,400);r=await h.post('/users/delete',{email:'boss@co.com'});assert.equal(r.status,400);
 r=await h.post('/users/update',{email:'h2@co.com',role:'admin'});assert.equal(r.status,400);assert(/own role/.test(r.body_));
 r=await h.post('/users/update',{email:'viewer@co.com',role:'viewer','perm:roles.manage':'allow'});assert.equal(r.status,400);assert(/only give permissions/.test(r.body_));
 r=await h.post('/roles/save',{});assert.equal(r.status,400);                                                                   // no roles.manage
 r=await h.post('/users/create',{email:'ok3@co.com',role:'viewer'});assert.equal(r.status,200)});
await T('last-admin guard: a non-admin holding every permission still cannot disable/delete/demote the only admin',async()=>{
 await admin.post('/roles/create',{name:'superuser'});const form={};for(const [n,ro] of Object.entries(await users.roles()))if(!ro.locked)for(const p of ro.perms)form[`p:${n}:${p}`]='on';for(const p of A.ALL)form[`p:superuser:${p}`]='on';await admin.post('/roles/save',form);
 const s=await activate('su@co.com','superuser');let r=await s.post('/users/status',{email:'boss@co.com',disabled:'1'});assert.equal(r.status,400);assert(/last active admin/.test(r.body_),r.body_.slice(0,0));
 r=await s.post('/users/delete',{email:'boss@co.com'});assert(/last active admin/.test(r.body_));r=await s.post('/users/update',{email:'boss@co.com',role:'viewer'});assert(/last active admin/.test(r.body_));assert.equal((await users.get('boss@co.com')).status,'active');
 await activate('boss2@co.com','admin');r=await s.post('/users/status',{email:'boss@co.com',disabled:'1'});assert.equal(r.status,200);assert.equal((await users.get('boss@co.com')).status,'disabled')});
await T('disabled user: existing session dies at once and login fails',async()=>{assert.equal((await admin.req('/dashboard')).status,303);const r=await new C().req('/login',{method:'POST',form:{email:'boss@co.com',password:GOOD}});assert.equal(r.status,401)});
await T('login throttling: 5 wrong passwords then even the right one is refused (15 min)',async()=>{
 const c=new C();for(let i=0;i<5;i++)assert.equal((await c.req('/login',{method:'POST',form:{email:'viewer@co.com',password:'wrong-password-1'}})).status,401);
 const r=await c.req('/login',{method:'POST',form:{email:'viewer@co.com',password:GOOD+'v'}});assert.equal(r.status,401);assert(/Too many attempts/.test(r.body_))});
await T('forgot password: identical answer for known/unknown email; mail only for a real active account; reset link works, kills old sessions',async()=>{
 const a=await new C().req('/forgot',{method:'POST',form:{email:'nobody@co.com'}});outbox.length=0;const b=await new C().req('/forgot',{method:'POST',form:{email:'mgr@co.com'}});assert.equal(a.body_,b.body_);assert.equal(a.status,b.status);
 assert.equal(outbox.filter(x=>x.to==='nobody@co.com').length,0);const mail=outbox.find(x=>x.to==='mgr@co.com');assert(mail);const old=mgr;
 const c=new C();const NEW='Another-strong-pass-77';const x=await c.req('/set-password',{method:'POST',form:{token:tokenFrom(mail.text),password:NEW,confirm:NEW}});assert.equal(x.status,303);assert.equal((await old.req('/dashboard')).status,303);assert.equal((await c.req('/dashboard')).status,200)});
await T('account: change password needs current one, signs out everywhere',async()=>{
 const c=new C();await c.req('/login',{method:'POST',form:{email:'ok3@co.com',password:'x'}});const o=await activate('pw@co.com','viewer');
 let r=await o.post('/account/password',{current:'wrong',next:'Brand-new-pass-55',confirm:'Brand-new-pass-55'});assert.equal(r.status,400);
 r=await o.post('/account/password',{current:GOOD,next:'Brand-new-pass-55',confirm:'Brand-new-pass-55'});assert.equal(r.status,200);assert.equal((await o.req('/dashboard')).status,303);
 assert.equal((await new C().req('/login',{method:'POST',form:{email:'pw@co.com',password:'Brand-new-pass-55'}})).status,303)});
await T('XSS: hostile name/subject/reason/email text is HTML-escaped in every table',async()=>{
 const evil='<script>alert(1)</script>';await users.create(root,{email:'x1@co.com',name:evil,role:'viewer'},{mail:false});
 await m.suppress('inj@x.com','manual',{detail:'"><img src=x onerror=alert(1)>'});const r0=await m.send({to:'sub@x.com',subject:evil,html:'<p>x</p>'});await m.recordBounce('sub@x.com',{id:r0.id,detail:evil,kind:'hard'});
 const su=await new C().req('/login');let sup;const c=await activate('su2@co.com','superuser');for(const tab of ['users','suppression','bounces','recipients','audit','roles']){const r=await c.req('/dashboard?tab='+tab);assert.equal(r.status,200,tab);assert(!r.body_.includes('<script>alert(1)')&&!r.body_.includes('<img src=x'),tab)}
 assert((await c.req('/dashboard?tab=users')).body_.includes('&lt;script&gt;alert(1)'))});
await T('CSV export: formula injection neutralised, needs export.csv + view permission',async()=>{
 await m.suppress('=cmd|calc@x.com'.replace('=cmd|',''),'manual',{detail:'=HYPERLINK("http://evil")'});const c=await activate('su3@co.com','superuser');const r=await c.req('/export/suppression.csv');assert.equal(r.status,200);assert(/text\/csv/.test(r.headers.get('content-type')));
 assert(r.body_.includes("'=HYPERLINK")&&!/(^|,)=HYPERLINK/m.test(r.body_))});
await T('dashboard shows bounce list, spam list, unsubscribes, suppression list; Restore button brings an address back',async()=>{
 const c=await activate('su4@co.com','superuser');const r1=await m.send({to:'bnc@x.com',subject:'S',html:'x'});await m.recordBounce('bnc@x.com',{id:r1.id,kind:'hard',status:'5.1.1',detail:'550 no such user'});
 const r2=await m.send({to:'spm@x.com',subject:'S',html:'x'});await m.recordComplaint('spm@x.com',{id:r2.id,detail:'Spam report (ARF abuse)'});const r3=await m.send({to:'uns@x.com',subject:'S',html:'x'});await m.recordUnsubscribe('uns@x.com',{id:r3.id});
 let p=(await c.req('/dashboard?tab=bounces')).body_;assert(p.includes('bnc@x.com')&&p.includes('hard')&&p.includes('no such user'));p=(await c.req('/dashboard?tab=complaints')).body_;assert(p.includes('spm@x.com')&&p.includes('uns@x.com'));
 p=(await c.req('/dashboard?tab=suppression')).body_;for(const e of ['bnc@x.com','spm@x.com','uns@x.com'])assert(p.includes(e));assert(p.includes('Hard bounce')&&p.includes('Marked as spam')&&p.includes('Unsubscribed'));
 const ov=(await c.req('/dashboard')).body_;assert(/Bounced/.test(ov)&&/Spam reports/.test(ov)&&/Suppressed/.test(ov));
 const rr=await c.post('/suppression/remove',{email:'bnc@x.com'});assert(rr.body_.includes('restored'));assert.equal(await m.isSuppressed('bnc@x.com'),null);assert.equal((await m.send({to:'bnc@x.com',subject:'S',html:'x'})).skipped,undefined)});
await T('one-click unsubscribe: GET shows page only (scanners cannot unsubscribe people); POST unsubscribes; bad signature refused',async()=>{
 const{id}=await m.send({to:'oc@x.com',subject:'S',html:'<p>x</p>'});const sent=outbox.at(-1);const link=sent.headers['List-Unsubscribe'].slice(1,-1);const path=link.replace(BASE,'');
 let r=await new C().req(path);assert.equal(r.status,200);assert.equal(await m.isSuppressed('oc@x.com'),null);
 r=await new C().req(path,{method:'POST',form:{'List-Unsubscribe':'One-Click'}});assert.equal(r.status,200);assert.equal((await m.isSuppressed('oc@x.com')).reason,'unsubscribe');
 r=await new C().req(path.replace(/s=[a-f0-9]+/,'s=00'),{method:'POST'});assert.equal(r.status,400);assert((await m.send({to:'oc@x.com',subject:'S',html:'x'})).skipped)});
await T('legacy bearer token only reads aggregated stats (no recipients, no bounces); wrong token refused',async()=>{
 const r=await new C().req('/api/stats',{headers:{authorization:'Bearer api-token-123'}});assert.equal(r.status,200);const j=JSON.parse(r.body_);assert.deepEqual(j.recipients,[]);assert(typeof j.sent==='number');assert.equal((await new C().req('/api/stats',{headers:{authorization:'Bearer nope'}})).status,303)});
await T('audit log records who did what (logins, invites, role edits, exports) and is admin/audit.view only',async()=>{
 const rows=await store.all('audit');const acts=new Set(rows.map(r=>r.action));for(const a of ['user.create','user.activate','login','login.fail','role.update','role.create','user.update','user.disable','suppression.restore','export'])assert(acts.has(a),a)});
await T('tracking still works: pixel + signed click link + tampered link refused',async()=>{
 const r=await m.send({to:'tr@x.com',subject:'S',html:'<body><a href="https://example.com/x">x</a></body>'});const h=outbox.at(-1).html;const link=h.match(/href="(http:\/\/127[^"]*\/t\/c\/[^"]+)"/)[1].replace(/&amp;/g,'&');
 let x=await new C().req(link.replace(BASE,''));assert.equal(x.status,302);assert.equal(x.headers.get('location'),'https://example.com/x');x=await new C().req(link.replace(BASE,'').replace(/s=[a-f0-9]+/,'s=1'));assert.equal(x.status,400);
 assert.equal((await new C().req(`/t/o/${r.id}.gif`)).status,200)});
srv.close();console.log(fails?`\n${fails} FAILED`:'\nALL SERVER TESTS PASSED');process.exit(fails?1:0)})();
