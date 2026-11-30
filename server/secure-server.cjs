const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {promisify} = require('node:util');
const scrypt = promisify(crypto.scrypt);
const root = path.join(__dirname,'../mission-astra');
const dataFile = process.env.ASTRA_DATA || path.join(__dirname,'private/astra.json');
const roles = ['admin','manager','executive','management'];
const sessions = new Map(), attempts = new Map();
const email = v => String(v||'').trim().toLowerCase();
function fail(code,message){throw Object.assign(new Error(message),{code});}
function seed(){
 const sql=fs.readFileSync(path.join(root,'supabase.sql'),'utf8');
 return [...sql.matchAll(/values \('([^']+)','([^']+)',null,'((?:[^']|'')*)'::jsonb\)/g)].map(m=>({kind:m[1],id:m[2],owner:null,data:JSON.parse(m[3].replace(/''/g,"'"))}));
}
let db=fs.existsSync(dataFile)?JSON.parse(fs.readFileSync(dataFile,'utf8')):{users:[],records:seed()};
function persist(){fs.mkdirSync(path.dirname(dataFile),{recursive:true});fs.writeFileSync(dataFile+'.tmp',JSON.stringify(db));fs.renameSync(dataFile+'.tmp',dataFile);}
const {createNotifications}=require('./task-notifications.cjs');
let notificationMailer;
const notifications=createNotifications(db,persist,{sendMail:async message=>{
 if(!process.env.SMTP_USER||!process.env.SMTP_PASS)throw Error('SMTP setup required');
 if(!notificationMailer){
  const {createMailerFromEnv}=require('../mission-astra/mail-engine/mailkit');
  notificationMailer=createMailerFromEnv({...process.env,TRACK_BASE_URL:'',TRACK_OPENS:'false',TRACK_CLICKS:'false',TRACK_STORE:'file',TRACK_DIR:path.join(path.dirname(dataFile),'mail-log')},{appName:'Mission Astra'});
 }
 const result=await notificationMailer.send({...message,campaign:'activity-notification',track:false});
 if(result.skipped)throw Error('Recipient suppressed');
}});
async function passwordHash(password){if(typeof password!=='string'||password.length<12||password.length>128)fail(400,'Use a password of 12–128 characters.');const salt=crypto.randomBytes(16).toString('hex');return {salt,hash:(await scrypt(password,salt,64)).toString('hex')};}
const publicUser = u=>({id:u.id,email:u.email,role:u.role});
function invalidate(id){for(const [token,s] of sessions)if(s.id===id)sessions.delete(token);}
function allowed(user,old,row,deleting=false){
 if(!roles.includes(user.role))fail(403,'Access denied');
 if(deleting){if(!['admin','manager'].includes(user.role)||!['clients','campaigns','issues'].includes(old?.kind))fail(403,'Deletion restricted');return;}
 if(!['tasks','clients','campaigns','issues','settings'].includes(row.kind)||typeof row.id!=='string'||!row.data||Array.isArray(row.data)||typeof row.data!=='object'||row.data.id!==row.id)fail(400,'Invalid record');
 if(row.kind==='settings'){
  if(row.id!=='launch'||!old)fail(403,'Settings restricted');
  if(user.role==='executive')fail(403,'Approval restricted');
  if(user.role==='manager'&&row.data.approved!==old.data.approved)fail(403,'Management approval restricted');
  if(user.role==='management'&&row.data.verified!==old.data.verified)fail(403,'Verification restricted');
 }else if(user.role==='management')fail(403,'Read-only access');
 if(user.role==='executive'){
  if(!old||!['tasks','clients','issues'].includes(old.kind)||email(old.owner)!==user.email||email(row.owner)!==email(old.owner))fail(403,'Record is not assigned to you');
  const fields=row.kind==='clients'?['email','whatsapp','call','ack','followup','notes']:['status','notes'];
  for(const k of new Set([...Object.keys(old.data),...Object.keys(row.data)]))if(!fields.includes(k)&&JSON.stringify(old.data[k])!==JSON.stringify(row.data[k]))fail(403,'Only status and notes may change');
 }
}
async function handler(req,res){
 const origin='http://'+req.headers.host;
 const url=new URL(req.url,origin), p=url.pathname;
 const send=(code,value)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 try{
  if(!/^(127\.0\.0\.1|localhost):\d+$/.test(req.headers.host||''))fail(403,'Invalid host');
  if(req.method!=='GET'&&req.headers.origin&&req.headers.origin!==origin)fail(403,'Cross-origin request blocked');
  if(req.method!=='GET'&&!String(req.headers['content-type']).startsWith('application/json'))fail(415,'JSON required');
  let body={};if(req.method!=='GET'){let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>2000000)fail(413,'Request too large');}try{body=raw?JSON.parse(raw):{};}catch{fail(400,'Invalid JSON');}}
  if(p==='/config.js'){res.writeHead(200,{'Content-Type':'application/javascript','Cache-Control':'no-store'});return res.end('window.ASTRA_CONFIG='+JSON.stringify({supabaseUrl:origin,supabaseAnonKey:'local',localAuth:true,needsSetup:db.users.length===0})+';');}
  const token=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('astra='))?.slice(6);
  const active=sessions.get(token), user=active&&active.until>Date.now()?db.users.find(u=>u.id===active.id):null;
  const login=u=>{const t=crypto.randomBytes(32).toString('hex');sessions.set(t,{id:u.id,until:Date.now()+43200000});res.setHeader('Set-Cookie',`astra=${t}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);return {user:publicUser(u),access_token:'cookie-session',refresh_token:'cookie-session',expires_in:43200,expires_at:Math.floor(Date.now()/1000)+43200};};
  if(p==='/setup'&&req.method==='POST'){
   if(db.users.length)fail(409,'Administrator already configured');
   const normalized=email(body.email);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized))fail(400,'Valid email required');
   const hash=await passwordHash(body.password);if(db.users.length)fail(409,'Administrator already configured');
   const u={id:crypto.randomUUID(),email:normalized,role:'admin',...hash};db.users.push(u);persist();return send(200,login(u));
  }
  if(p==='/auth/v1/token'&&req.method==='POST'){
   if(url.searchParams.get('grant_type')==='refresh_token'){if(!user)fail(401,'Sign in again');return send(200,login(user));}
   const address=email(body.email), key=req.socket.remoteAddress+':'+address, attempt=attempts.get(key);
   if(attempt?.count>=5&&attempt.until>Date.now())fail(429,'Too many attempts. Try again in 15 minutes.');
   const u=db.users.find(u=>u.email===address);
   const actual=await scrypt(String(body.password||'').slice(0,128),u?.salt||'invalid-user-salt',64);
   if(!u||!crypto.timingSafeEqual(actual,Buffer.from(u.hash,'hex'))){attempts.set(key,{count:attempt?.until>Date.now()?attempt.count+1:1,until:Date.now()+900000});fail(401,'Incorrect email or password');}
   attempts.delete(key);return send(200,login(u));
  }
  if(p.startsWith('/auth/')||p.startsWith('/rest/')||p.startsWith('/functions/')){
   if(!user)fail(401,'Sign in required');
   if(p==='/auth/v1/logout'&&req.method==='POST'){sessions.delete(token);res.setHeader('Set-Cookie','astra=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');return send(200,{});}
   if(p==='/rest/v1/mission_members'&&req.method==='GET')return send(200,[{role:user.role}]);
   if(p==='/rest/v1/rpc/task_notifications'){
    if(user.role!=='admin')fail(403,'Admin only');
    if(req.method==='POST'){
     if(body.action==='settings')notifications.settings(body.settings);
     else if(body.action==='daily-preview'){
      if(notifications.status().mode!=='preview')fail(409,'Manual preview is available only in preview mode');
      notifications.daily({manual:true});
     }else fail(400,'Invalid notification action');
    }else if(req.method!=='GET')fail(405,'Method not allowed');
    return send(200,notifications.status());
   }
   if(p==='/rest/v1/rpc/mission_user_directory'&&req.method==='POST'){if(user.role!=='admin')fail(403,'Admin only');return send(200,db.users.map(publicUser));}
   if(p==='/functions/v1/create-mission-user'&&req.method==='POST'){
    if(user.role!=='admin')fail(403,'Admin only');
    const existing=db.users.find(u=>u.id===body.id), action=body.action||'create';
    if(!['create','edit','delete'].includes(action))fail(400,'Invalid action');
    if(action!=='create'&&!existing)fail(404,'User not found');
    if(existing?.id===user.id)fail(403,'Cannot edit or delete your own account');
    if(existing?.role==='admin')fail(403,'Administrator account protected');
    if(action==='delete')db.users=db.users.filter(u=>u.id!==existing.id);
    else {
     const normalized=email(body.email);if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)||!roles.includes(body.role))fail(400,'Valid email and role required');
     if(db.users.some(u=>u.email===normalized&&u.id!==existing?.id))fail(409,'Email already exists');
     const hash=body.password?await passwordHash(body.password):null;
     if(action==='create'&&!hash)fail(400,'Password required');
     const updated={...existing,id:existing?.id||crypto.randomUUID(),email:normalized,role:body.role,...hash};
     if(existing)db.users=db.users.map(u=>u.id===existing.id?updated:u);else db.users.push(updated);
    }
    if(existing){invalidate(existing.id);for(const r of db.records)if(email(r.owner)===existing.email){r.owner=action==='delete'?null:email(body.email);r.data.owner=r.owner||'';}}
    persist();return send(200,{});
   }
   if(p==='/rest/v1/mission_records'){
    const kind=url.searchParams.get('kind')?.replace(/^eq\./,''), id=url.searchParams.get('id')?.replace(/^eq\./,'');
    if(req.method==='GET'){const rows=db.records.filter(r=>user.role!=='executive'||r.kind!=='clients'||email(r.owner)===user.email);const offset=Number(url.searchParams.get('offset')||0);return send(200,rows.slice(offset,offset+500));}
    if(req.method==='DELETE'){const old=db.records.find(r=>r.kind===kind&&r.id===id);if(!old)fail(404,'Record not found');allowed(user,old,null,true);db.records=db.records.filter(r=>r!==old);persist();return send(200,{});}
    if(!['POST','PATCH'].includes(req.method))fail(405,'Method not allowed');
    const incoming=req.method==='PATCH'?[{kind,id,data:body.data,owner:db.records.find(r=>r.kind===kind&&r.id===id)?.owner}]:(Array.isArray(body)?body:[body]);
    for(const row of incoming){const old=db.records.find(r=>r.kind===row.kind&&r.id===row.id);allowed(user,old,row);if(email(row.data.owner)!==email(row.owner))fail(400,'Owner mismatch');}
    for(const row of incoming){const i=db.records.findIndex(r=>r.kind===row.kind&&r.id===row.id);notifications.onChange(i<0?null:db.records[i],row,user);if(i<0)db.records.push(row);else db.records[i]=row;}
    persist();return send(200,incoming.map(r=>({id:r.id})));
   }
   fail(404,'Not found');
  }
  const files={'/':'index.html','/index.html':'index.html','/app.js':'app.js','/style.css':'style.css'};
  if(req.method!=='GET'||!files[p])fail(404,'Not found');
  const file=files[p];res.writeHead(200,{'Content-Type':file.endsWith('.js')?'application/javascript':file.endsWith('.css')?'text/css':'text/html','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'"});res.end(fs.readFileSync(path.join(root,file)));
 }catch(e){send(e.code||500,{message:e.code?e.message:'Server error'});}
}
const server=http.createServer(handler);
if(require.main===module){
 server.listen(Number(process.env.PORT||60182),'127.0.0.1',()=>console.log('LOCAL_URL=http://127.0.0.1:'+server.address().port));
 setInterval(()=>{try{notifications.daily();notifications.drain().catch(()=>{});}catch{console.error('Notification scheduler failed');}},60000).unref();
}
module.exports={server,allowed};
