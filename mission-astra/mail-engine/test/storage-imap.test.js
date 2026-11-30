const TMP=require('os').tmpdir()+'/mailkit-test';require('fs').mkdirSync(TMP,{recursive:true});
const assert=require('assert'),http=require('http'),fs=require('fs');
const K=require('../mailkit');
let fails=0;const T=async(n,f)=>{try{await f();console.log('PASS',n)}catch(e){fails++;console.log('FAIL',n,'\n  ',e.stack.split('\n').slice(0,3).join(' | '))}};
// ---- mock Supabase REST (mail_messages, mail_events, mail_kv) incl. upsert + eq filters + paging
const db={mail_messages:[],mail_events:[],mail_kv:[]};
const srv=http.createServer((q,s)=>{const u=new URL(q.url,'http://x'),tb=u.pathname.split('/').pop();let b='';q.on('data',c=>b+=c);q.on('end',()=>{
 assert.equal(q.headers.apikey,'svc');assert.equal(q.headers.authorization,'Bearer svc');
 const filt=rows=>{let r=rows;for(const [k,v] of u.searchParams)if(v.startsWith('eq.')){const val=decodeURIComponent(v.slice(3));r=r.filter(x=>String(x[k])===val)}return r};
 if(q.method==='POST'){const row=JSON.parse(b);if(tb==='mail_kv'&&u.searchParams.get('on_conflict')){db.mail_kv=db.mail_kv.filter(x=>!(x.coll===row.coll&&x.key===row.key))}db[tb].push(row);s.writeHead(201).end()}
 else if(q.method==='DELETE'){const rm=new Set(filt(db[tb]));db[tb]=db[tb].filter(x=>!rm.has(x));s.writeHead(204).end()}
 else{let r=filt(db[tb]);const off=+u.searchParams.get('offset')||0,lim=+u.searchParams.get('limit')||1000;s.setHeader('content-type','application/json');s.end(JSON.stringify(r.slice(off,off+lim)))}})}).listen(9933);
const sent=[];const mk=()=>K.createMailer({user:'a@gmail.com',pass:'x',perMinute:0,dailyLimit:0,transport:{sendMail:async m=>{sent.push(m);return{messageId:'<1>'}}},store:K.supabaseStore({url:'http://localhost:9933',key:'svc'})});
(async()=>{
await T('supabase store: messages, events, kv put/get/all/del(upsert), suppression + bounce via DSN end-to-end',async()=>{
 const m=mk();const r=await m.send({to:'sb@x.com',subject:'s',html:'<p>x</p>'});assert.equal(db.mail_messages.length,1);assert.equal(db.mail_messages[0].to_email,'sb@x.com');
 await m.store.put('users','a@b.c',{email:'a@b.c',v:1});await m.store.put('users','a@b.c',{email:'a@b.c',v:2});assert.equal((await m.store.all('users')).length,1);assert.equal((await m.store.get('users','a@b.c')).v,2);
 await m.store.put('users','we+ird@b.c',{email:'we+ird@b.c'});assert((await m.store.get('users','we+ird@b.c')));await m.store.del('users','we+ird@b.c');assert.equal(await m.store.get('users','we+ird@b.c'),null);
 const raw=`Message-ID: <d1@mx>\nContent-Type: multipart/report; report-type=delivery-status; boundary=b\n\n--b\nContent-Type: message/delivery-status\n\nFinal-Recipient: rfc822; sb@x.com\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 5.1.1 user unknown\n\n--b\nContent-Type: message/rfc822\n\nX-Mailkit-Id: ${r.id}\n\nhi\n--b--\n`;
 const s=await m.processRaw(raw);assert.equal(s.bounces,1);const m2=mk();assert.equal((await m2.isSuppressed('sb@x.com')).reason,'hard_bounce');assert.equal((await m2.send({to:'sb@x.com',subject:'s',html:'x'})).skipped,true);
 assert.equal(db.mail_events.find(e=>e.type==='bounce').message_id,r.id);assert.equal((await m2.stats()).bounces.length,1)});
await T('supabase store: >1000 rows are paged',async()=>{for(let i=0;i<1205;i++)db.mail_kv.push({coll:'big',key:'k'+i,data:{i}});assert.equal((await mk().store.all('big')).length,1205)});
// ---- IMAP path (stubbed imapflow: checks OUR calls & flow)
process.env.NODE_PATH=require('path').join(__dirname,'stubs','node_modules');require('module').Module._initPaths();
await T('IMAP bounce scan: uses provider IMAP host + app password, searches DSN/abuse mails, applies results, is idempotent',async()=>{
 const m=K.createMailer({user:'sarah@gmail.com',pass:'abcd efgh ijkl mnop',perMinute:0,dailyLimit:0,transport:{sendMail:async()=>({})},store:K.fileStore((fs.rmSync(TMP+'/imapd',{recursive:true,force:true}),TMP+'/imapd'))});
 const r=await m.send({to:'ghost@x.org',subject:'s',html:'x'}),r2=await m.send({to:'cranky@y.com',subject:'s',html:'x'});
 const dsn=`Message-ID: <dsn9@mx>\nContent-Type: multipart/report; report-type=delivery-status; boundary=b\n\n--b\nContent-Type: message/delivery-status\n\nFinal-Recipient: rfc822; ghost@x.org\nAction: failed\nStatus: 5.1.1\nDiagnostic-Code: smtp; 550 no such user\n\n--b\nContent-Type: message/rfc822\n\nX-Mailkit-Id: ${r.id}\n\nhi\n--b--\n`;
 const arf=`Message-ID: <arf9@fbl>\nContent-Type: multipart/report; report-type=feedback-report; boundary=z\n\n--z\nContent-Type: message/feedback-report\n\nFeedback-Type: abuse\nOriginal-Rcpt-To: cranky@y.com\n\n--z\nContent-Type: message/rfc822\n\nX-Mailkit-Id: ${r2.id}\n\nhi\n--z--\n`;
 fs.writeFileSync(TMP+'/imap-inbox.json',JSON.stringify([dsn,arf,'Subject: Out of office\n\nI am away']));
 const s=await m.processBounces({days:7});assert.deepEqual([s.scanned,s.bounces,s.complaints],[3,1,1]);
 const cfg=JSON.parse(fs.readFileSync(TMP+'/imap-cfg.json'));assert.deepEqual(cfg,{host:'imap.gmail.com',port:993,secure:true,user:'sarah@gmail.com',pass:'abcdefghijklmnop'});
 const q=JSON.parse(fs.readFileSync(TMP+'/imap-q.json'));assert(q.q.or.some(x=>x.from==='mailer-daemon'));assert(q.q.since);
 assert((await m.isSuppressed('ghost@x.org')).reason==='hard_bounce'&&(await m.isSuppressed('cranky@y.com')).reason==='complaint');
 const s2=await m.processBounces({days:7});assert.equal(s2.bounces+s2.complaints,0);assert.equal(s2.duplicate,2)});
await T('IMAP missing -> clear install hint',async()=>{const bad=K.createMailer({user:'sarah@corp.example',host:'smtp.corp.example',pass:'p',transport:{},store:K.fileStore(TMP+'/imapd2')});await assert.rejects(()=>bad.processBounces(),/IMAP host unknown/)});
srv.close();console.log(fails?`\n${fails} FAILED`:'\nALL SB/IMAP TESTS PASSED');process.exit(fails?1:0)})();
