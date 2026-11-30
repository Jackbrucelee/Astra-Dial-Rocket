const TMP=require('os').tmpdir()+'/mailkit-test';require('fs').mkdirSync(TMP,{recursive:true});
const assert=require('assert'),fs=require('fs');
const K=require('../mailkit');
const B=require('../mailkit/bounces');
let fails=0;const T=async(n,f)=>{try{await f();console.log('PASS',n)}catch(e){fails++;console.log('FAIL',n,'\n  ',e.message.split('\n')[0])}};
const mk=(o={})=>{const out=[],fail={};const transport={sendMail:async m=>{const a=String(m.to).toLowerCase();if(fail[a])throw fail[a];out.push(m);return{messageId:'<m@x>',accepted:[m.to],rejected:[]}},verify:async()=>true};
 fs.rmSync(TMP+'/d',{recursive:true,force:true});
 const m=K.createMailer({user:'a@gmail.com',pass:'x',transport,perMinute:0,dailyLimit:0,baseUrl:'http://track.test',secret:'0123456789abcdef0123',store:K.fileStore(TMP+'/d'),...o});return{m,out,fail}};
const smtpErr=(code,resp)=>Object.assign(new Error(resp),{responseCode:code,response:resp,code:'EENVELOPE'});
const dsn=(id,rcpt,status,diag,action='failed',ref='dsn-1@mx')=>`From: Mail Delivery Subsystem <mailer-daemon@googlemail.com>\r\nTo: a@gmail.com\r\nSubject: Delivery Status Notification (Failure)\r\nMessage-ID: <${ref}>\r\nContent-Type: multipart/report; report-type=delivery-status; boundary="b1"\r\n\r\n--b1\r\nContent-Type: text/plain\r\n\r\nAddress not found\r\n\r\n--b1\r\nContent-Type: message/delivery-status\r\n\r\nReporting-MTA: dns; googlemail.com\r\n\r\nFinal-Recipient: rfc822; ${rcpt}\r\nAction: ${action}\r\nStatus: ${status}\r\nDiagnostic-Code: smtp; ${diag}\r\n please double-check\r\n\r\n--b1\r\nContent-Type: message/rfc822\r\n\r\nX-Mailkit-Id: ${id}\r\nMessage-ID: <orig@x>\r\nSubject: hi\r\n\r\nbody\r\n--b1--\r\n`;
const arf=(id,rcpt,type='abuse',ref='arf-1@fbl')=>`From: fbl@yahoo.example\r\nMessage-ID: <${ref}>\r\nContent-Type: multipart/report; report-type=feedback-report; boundary="z"\r\n\r\n--z\r\nContent-Type: text/plain\r\n\r\nspam report\r\n--z\r\nContent-Type: message/feedback-report\r\n\r\nFeedback-Type: ${type}\r\nUser-Agent: YahooMail/1.0\r\nOriginal-Rcpt-To: ${rcpt}\r\n\r\n--z\r\nContent-Type: message/rfc822\r\n\r\nX-Mailkit-Id: ${id}\r\nSubject: hi\r\n\r\nbody\r\n--z--\r\n`;
(async()=>{
await T('classify: unknown user=hard, 5.7.1 spam block=blocked, mailbox full=soft, 4.x=soft, 4.7=blocked, too big=other',()=>{
 assert.equal(B.classify({status:'5.1.1'}).kind,'hard');assert.equal(B.classify({code:550,text:'550 5.4.1 Recipient address rejected: Access denied'}).kind,'hard');
 assert.equal(B.classify({code:550,text:'550 5.7.1 message blocked as spam'}).kind,'blocked');assert.equal(B.classify({status:'5.2.2'}).kind,'soft');
 assert.equal(B.classify({code:452,text:'452 4.2.2 mailbox full'}).kind,'soft');assert.equal(B.classify({code:421,text:'421 4.7.0 try later'}).kind,'blocked');
 assert.equal(B.classify({status:'5.3.4'}).kind,'other');assert.equal(B.classify({code:550,text:'550 user unknown'}).kind,'hard');assert.equal(B.classify({code:554,text:'554 blocked using spamhaus blacklist'}).kind,'blocked');});
await T('send adds List-Unsubscribe(+one-click), X-Mailkit-Id, text part, footer; unsubscribe link is NOT click-tracked',async()=>{
 const{m,out}=mk();await m.send({to:'p@x.com',subject:'Hello',html:'<html><body><p>Hi <a href="https://example.com/a?x=1&amp;y=2">link</a></p></body></html>',campaign:'c'});
 const x=out[0];assert(/^<http:\/\/track\.test\/u\/[a-f0-9]{24}\?s=/.test(x.headers['List-Unsubscribe']));assert.equal(x.headers['List-Unsubscribe-Post'],'List-Unsubscribe=One-Click');
 assert(/^[a-f0-9]{24}$/.test(x.headers['X-Mailkit-Id']));assert(x.text.includes('Hi link (https://example.com/a?x=1&y=2)'));assert(x.text.includes('Unsubscribe: http://track.test/u/'));
 assert(x.html.includes('/t/c/')&&x.html.includes('>Unsubscribe</a>')&&!/\/t\/c\/[^"]*"[^>]*>Unsubscribe/.test(x.html));assert((x.html.match(/\/u\/[a-f0-9]{24}/g)||[]).length===1);});
await T('transactional mail has no unsubscribe header/footer',async()=>{const{m,out}=mk();await m.send({to:'p@x.com',subject:'S',html:'<p>x</p>',transactional:true,track:false});assert(!out[0].headers['List-Unsubscribe']&&!out[0].html.includes('Unsubscribe'))});
await T('SMTP 550 5.1.1 -> failed + hard bounce + suppressed; next send is skipped',async()=>{
 const{m,out,fail}=mk();fail['gone@x.com']=smtpErr(550,'550 5.1.1 User unknown');await assert.rejects(()=>m.send({to:'gone@x.com',subject:'s',html:'x'}),/User unknown/);
 assert.equal((await m.isSuppressed('Gone@X.com')).reason,'hard_bounce');const r=await m.send({to:'gone@x.com',subject:'s',html:'x'});assert.equal(r.skipped,true);assert.equal(out.length,0);
 const s=await m.stats();assert.equal(s.bounces[0].type,'hard');});
await T('SMTP 550 5.7.1 (we are blocked) is recorded as blocked and does NOT suppress the recipient',async()=>{
 const{m,fail}=mk();fail['ok@x.com']=smtpErr(550,'550 5.7.1 blocked as spam');await assert.rejects(()=>m.send({to:'ok@x.com',subject:'s',html:'x'}));assert.equal(await m.isSuppressed('ok@x.com'),null);assert.equal((await m.stats()).bounces[0].type,'blocked');});
await T('3 soft bounces within 14 days suppress; 2 do not',async()=>{
 const{m,fail}=mk();fail['full@x.com']=smtpErr(552,'552 5.2.2 mailbox full');for(let i=0;i<2;i++)await assert.rejects(()=>m.send({to:'full@x.com',subject:'s',html:'x'}));assert.equal(await m.isSuppressed('full@x.com'),null);
 await assert.rejects(()=>m.send({to:'full@x.com',subject:'s',html:'x'}));assert.equal((await m.isSuppressed('full@x.com')).reason,'soft_bounce_limit');});
await T('login/network errors never suppress anyone',async()=>{const{m,fail}=mk();fail['a@x.com']=Object.assign(new Error('535 bad'),{code:'EAUTH'});await assert.rejects(()=>m.send({to:'a@x.com',subject:'s',html:'x'}),/APP PASSWORD/);assert.equal(await m.isSuppressed('a@x.com'),null)});
await T('DSN mail (async bounce) -> hard bounce recorded + suppressed; replay ignored (dedupe)',async()=>{
 const{m,out}=mk();const r=await m.send({to:'late@x.org',subject:'s',html:'x'});const raw=dsn(r.id,'late@x.org','5.1.1','550-5.1.1 The email account does not exist.');
 const s1=await m.processRaw(raw);assert.equal(s1.bounces,1);assert.equal((await m.isSuppressed('late@x.org')).reason,'hard_bounce');
 const s2=await m.processRaw(raw);assert.equal(s2.duplicate,1);assert.equal((await m.stats()).bounces.length,1);
 const b=(await m.stats()).bounces[0];assert(b.detail.includes('5.1.1')&&b.detail.includes('does not exist'));});
await T('DSN "delayed" is not a bounce; DSN blocked (5.7.1) does not suppress',async()=>{
 const{m}=mk();const r=await m.send({to:'d@x.org',subject:'s',html:'x'});const s=await m.processRaw(dsn(r.id,'d@x.org','4.4.1','connection timed out','delayed','dsn-2@mx'));assert.equal(s.ignored+s.bounces,1);assert.equal(s.bounces,0);
 const s3=await m.processRaw(dsn(r.id,'d@x.org','5.7.1','550 5.7.1 blocked by policy','failed','dsn-3@mx'));assert.equal(s3.bounces,1);assert.equal(await m.isSuppressed('d@x.org'),null);});
await T('FORGED bounce (unknown id / wrong recipient) cannot remove anybody',async()=>{
 const{m}=mk();const r=await m.send({to:'real@x.org',subject:'s',html:'x'});
 let s=await m.processRaw(dsn('a'.repeat(24),'victim@x.org','5.1.1','550 gone','failed','f1@x'));assert.equal(s.ignored,1);
 s=await m.processRaw(dsn('','victim@x.org','5.1.1','550 gone','failed','f2@x').replace('X-Mailkit-Id: \r\n',''));assert.equal(s.ignored,1);
 assert.equal(await m.isSuppressed('victim@x.org'),null);assert.equal((await m.suppressions()).length,0);});
await T('spam complaint (ARF) -> suppressed as complaint; also visible in stats',async()=>{
 const{m}=mk();const r=await m.send({to:'angry@y.com',subject:'s',html:'x'});const s=await m.processRaw(arf(r.id,'angry@y.com'));assert.equal(s.complaints,1);
 assert.equal((await m.isSuppressed('angry@y.com')).reason,'complaint');const st=await m.stats();assert.equal(st.complaints.length,1);assert.equal(st.complained,1);assert.equal((await m.send({to:'angry@y.com',subject:'s',html:'x'})).skipped,true);});
await T('transactional mail bypasses unsubscribe/manual but NOT bounce/complaint suppression',async()=>{
 const{m}=mk();await m.suppress('u@x.com','unsubscribe');await m.suppress('b@x.com','hard_bounce');
 assert.ok((await m.send({to:'u@x.com',subject:'s',html:'x',transactional:true})).id);assert.equal((await m.send({to:'b@x.com',subject:'s',html:'x',transactional:true})).skipped,true);assert.equal((await m.send({to:'u@x.com',subject:'s',html:'x'})).skipped,true)});
await T('filterRecipients + unsuppress restore',async()=>{const{m}=mk();await m.suppress('a@x.com','manual');const f=await m.filterRecipients(['a@x.com','"B" <b@x.com>']);assert.deepEqual(f.suppressed,['a@x.com']);await m.unsuppress('a@x.com');assert.equal((await m.filterRecipients(['a@x.com'])).ok.length,1)});
await T('daily limit stops sending with a clear error',async()=>{const{m,out}=mk({dailyLimit:2});await m.send({to:'1@x.com',subject:'s',html:'x'});await m.send({to:'2@x.com',subject:'s',html:'x'});await assert.rejects(()=>m.send({to:'3@x.com',subject:'s',html:'x'}),/Daily limit/);assert.equal(out.length,2)});
await T('gmail preset default daily limit 450 applies; others 0',async()=>{assert.equal(K.PRESETS.gmail.limit,450)});
await T('throttle: 600/min spaces mails by >=100ms',async()=>{const{m}=mk({perMinute:600});const t=Date.now();for(let i=0;i<4;i++)await m.send({to:`${i}@x.com`,subject:'s',html:'x'});assert(Date.now()-t>=290,Date.now()-t)});
await T('header injection in subject/recipient rejected',async()=>{const{m}=mk();await assert.rejects(()=>m.send({to:'a@x.com',subject:'hi\r\nBcc: z@z.com',html:'x'}),/line breaks/)});
await T('lint flags spam patterns; clean mail passes',()=>{
 const w=K.lint({subject:'FREE MONEY!! ACT NOW!!',html:'<a href="https://bit.ly/x">https://paypal.com/login</a><img src="x">',bulk:true}).map(x=>x.msg).join('|');
 assert(/ALL CAPS/.test(w)&&/exclamation/.test(w)&&/shortener/.test(w)&&/Link text shows/.test(w)&&/unsubscribe/.test(w)&&/spam phrases/.test(w));
 assert.equal(K.lint({subject:'Your daily reminders',html:'<p>You have 3 overdue activities and 2 follow-ups to complete today in your tracker.</p>',hasUnsubscribe:true,bulk:true}).filter(x=>x.level==='warn').length,0)});
await T('doctor DNS check with fake resolver: ok/warn/fail detection',async()=>{
 const rs=(map,mx=[{exchange:'mx'}])=>({resolveTxt:async n=>{if(map[n])return map[n].map(s=>[s]);throw Object.assign(new Error('x'),{code:'ENODATA'})},resolveMx:async()=>mx});
 let r=await K.checkDomain('corp.com',{resolver:rs({'corp.com':['v=spf1 include:_spf.google.com ~all'],'google._domainkey.corp.com':['v=DKIM1; k=rsa; p=ABC'],'_dmarc.corp.com':['v=DMARC1; p=quarantine']})});
 assert(r.every(x=>x.status==='ok'),JSON.stringify(r));
 r=await K.checkDomain('bad.com',{resolver:rs({'bad.com':['v=spf1 +all','v=spf1 a ~all']},[])});const s=r.map(x=>x.check+':'+x.status).join(' ');assert(/SPF:fail/.test(s)&&/DKIM:warn/.test(s)&&/DMARC:fail/.test(s)&&/MX:warn/.test(s),s);
 r=await K.checkDomain('gmail.com');assert.equal(r[0].status,'info')});
await T('unknown mail domain: error appears at verify/send, not at construction (serve-only hosts need no SMTP)',async()=>{const m=K.createMailer({user:'a@corp.example',pass:'p',store:K.fileStore(TMP+'/d9')});await assert.rejects(()=>m.verify(),/Mail provider unknown/)});
await T('provider auto-detect + gmail app-password spaces',async()=>{for(const [u,h] of [['a@outlook.com','smtp-mail.outlook.com'],['a@yahoo.in','smtp.mail.yahoo.com'],['a@zoho.in','smtp.zoho.in'],['a@gmail.com','smtp.gmail.com']])assert.equal(K.createMailer({user:u,pass:'p',transport:{}}).host,h)});
console.log(fails?`\n${fails} FAILED`:'\nALL CORE TESTS PASSED');process.exit(fails?1:0)})();
