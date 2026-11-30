const crypto = require('node:crypto');
const normalize = v => String(v || '').trim().toLowerCase();
const defaults = {changes:true,daily:true,hour:9};
const ist = date => {
 const parts = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(date);
 const get = type => parts.find(p=>p.type===type).value;
 return {date:`${get('year')}-${get('month')}-${get('day')}`,hour:Number(get('hour'))};
};
function createNotifications(db,persist,{env=process.env,sendMail,now=()=>new Date()}={}){
 db.notifications ||= {settings:{...defaults},outbox:[],dailyKeys:[]};
 const store=db.notifications;
 let busy=false;
 const live=()=>env.ASTRA_NOTIFICATIONS_LIVE==='true';
 const recipient=owner=>db.users.find(u=>u.email===normalize(owner));
 function enqueue(to,subject,text,meta){
  const job={id:crypto.randomUUID(),to,subject,text,...meta,createdAt:now().toISOString(),status:live()?'pending':'preview'};
  store.outbox.push(job);return job;
 }
 function onChange(old,row,actor){
  if(!store.settings.changes||row.kind!=='tasks'||!recipient(row.owner))return;
  const fields=['owner','title','date','status','notes'];
  if(old&&fields.every(k=>String(old.data[k]||'')===String(row.data[k]||'')))return;
  const assigned=!old||normalize(old.owner)!==normalize(row.owner);
  enqueue(normalize(row.owner),`Mission Astra · ${assigned?'Activity assigned':'Activity updated'}: ${String(row.data.title||'Task').replace(/[\r\n]/g,' ').slice(0,150)}`,
   [`${assigned?'An activity has been assigned to you.':'Your activity has been updated.'}`,`Activity: ${row.data.title||'Task'}`,`Due date: ${row.data.date||'Not set'}`,`Status: ${row.data.status||'Pending'}`,`Notes: ${row.data.notes||'—'}`,`Updated by: ${actor.email}`,'','Open Mission Astra on the computer where it is running.'].join('\n'),
   {type:assigned?'assignment':'update',recordId:row.id});
 }
 function daily({manual=false}={}){
  const today=ist(now());
  if(!store.settings.daily||(!manual&&today.hour<store.settings.hour))return 0;
  let count=0;
  for(const user of db.users){
   const key=today.date+':'+user.id;
   if(store.dailyKeys.includes(key))continue;
   const rows=db.records.filter(r=>r.kind==='tasks'&&normalize(r.owner)===user.email&&!['Completed','Resolved'].includes(r.data.status)&&/^\d{4}-\d{2}-\d{2}$/.test(r.data.date)&&r.data.date<=today.date);
   if(!rows.length)continue;
   enqueue(user.email,`Mission Astra · Activity reminders · ${today.date}`,['Your due and overdue activities:',...rows.map(r=>`${r.data.date<today.date?'OVERDUE':'DUE TODAY'} · ${r.data.date} · ${r.data.title} · ${r.data.status||'Pending'}`),'','Open Mission Astra on the computer where it is running.'].join('\n'),{type:'daily',date:today.date});
   store.dailyKeys.push(key);count++;
  }
  if(count)persist();return count;
 }
 function status(){return {mode:live()?'live':'preview',settings:store.settings,outbox:store.outbox.slice(-100).reverse(),smtpConfigured:Boolean(env.SMTP_USER&&env.SMTP_PASS),timeZone:'Asia/Kolkata'};}
 function settings(next){
  if(typeof next.changes!=='boolean'||typeof next.daily!=='boolean'||!Number.isInteger(next.hour)||next.hour<0||next.hour>23)throw Object.assign(new Error('Choose valid notification options and an hour from 0 to 23.'),{code:400});
  store.settings={changes:next.changes,daily:next.daily,hour:next.hour};persist();
 }
 async function drain(){
  if(busy||!live())return;
  busy=true;
  try{
   for(const job of store.outbox.filter(j=>j.status==='pending')){
    // Recheck the current assignment before sending delayed notifications.
    const record=job.recordId&&db.records.find(r=>r.kind==='tasks'&&r.id===job.recordId);
    if(!recipient(job.to)||(job.recordId&&(!record||normalize(record.owner)!==job.to))){job.status='cancelled';persist();continue;}
    if(job.type==='daily'){
     const today=ist(now()).date;
     const rows=db.records.filter(r=>r.kind==='tasks'&&normalize(r.owner)===job.to&&!['Completed','Resolved'].includes(r.data.status)&&/^\d{4}-\d{2}-\d{2}$/.test(r.data.date)&&r.data.date<=today);
     if(job.date!==today||!rows.length){job.status='cancelled';persist();continue;}
     job.text=['Your due and overdue activities:',...rows.map(r=>`${r.data.date<today?'OVERDUE':'DUE TODAY'} · ${r.data.date} · ${r.data.title} · ${r.data.status||'Pending'}`),'','Open Mission Astra on the computer where it is running.'].join('\n');
    }
    if(!sendMail){job.status='failed';job.error='Mail sender is not configured.';persist();continue;}
    job.status='sending';persist();
    try{await sendMail({to:job.to,subject:job.subject,text:job.text});job.status='sent';job.sentAt=now().toISOString();}
    catch{job.status='failed';job.error='Email delivery failed. Check sender settings before trying again.';}
    persist();
   }
  }finally{busy=false;}
 }
 // A crash during SMTP delivery has an uncertain result; never resend automatically.
 for(const job of store.outbox)if(job.status==='sending'){job.status='uncertain';job.error='Delivery interrupted; check mailbox before sending again.';}
 return {onChange,daily,status,settings,drain};
}
module.exports={createNotifications,ist};
