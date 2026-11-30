'use strict';
const $=s=>document.querySelector(s), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])), uid=()=>{const c=globalThis.crypto;if(c?.randomUUID)return c.randomUUID();const b=c.getRandomValues(new Uint8Array(16));b[6]=b[6]&15|64;b[8]=b[8]&63|128;const h=[...b].map(x=>x.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`}, launchAt=Date.parse('2027-01-01T00:00:00+05:30'), startAt=Date.parse('2026-12-01T00:00:00+05:30');
const dates=(n)=>`2026-12-${String(n).padStart(2,'0')}`;
const plan=['Kick-off and migration requirements','Audit existing CS numbers, users and call flows','Activate Astra Dial numbers and configure infrastructure','Create CS accounts and extensions','Configure IVR, forwarding and recordings','Buffer / critical monitoring','Verify client list and new number mapping; approve templates','Voice quality testing; first client announcement','Pilot calls and delivery review','Resolve pilot issues and check WhatsApp consent','Train CS staff and verify inbound/outbound calls','Validate call transfers and conference calls','Buffer / review open issues','Second email reminder and acknowledgement review','Second WhatsApp reminder; start live CS usage','Priority client calls – batch 1','Priority client calls – batch 2','Priority client calls – batch 3','Follow up unanswered clients','Buffer / critical monitoring','Follow up pending client acknowledgements','Resolve technical issues and validate launch readiness','Full CS migration; go-live announcement','Update CS signatures and portal contact details','Holiday / emergency monitoring','Review old number incoming calls and quality','Buffer / backup verification','Follow up clients still using old number','Final targeted reminders; export Smartflo records','Final testing, management approval and review','Confirm CS cutover and closure readiness'];
const statuses=['Pending','In progress','Completed','Blocked'];const campaignStatuses=['Pending','In progress','Completed'];const contactStatuses=['Pending','Sent','Delivered','Failed','Not applicable'];const makeSeed=()=>({tasks:plan.map((title,i)=>({id:`t${i+1}`,date:dates(i+1),title,owner:'',team:[6,13,14,15,16,17,18,20,23,27].includes(i)?'CS':'Tech / CS',status:'Pending',notes:'',required:![5,12,19,24,26].includes(i)})),clients:[],campaigns:[['2026-12-07','Email','Announcement – all clients'],['2026-12-08','WhatsApp','Announcement – all opted-in clients'],['2026-12-14','Email','Reminder'],['2026-12-15','WhatsApp','Reminder'],['2026-12-16','Calls','Direct follow-up, Dec 16–22'],['2026-12-23','Email','Go-live notification'],['2026-12-23','WhatsApp','Go-live notification'],['2026-12-29','Email','Final targeted reminder'],['2026-12-30','WhatsApp','Final targeted reminder']].map(([date,channel,title],i)=>({id:`c${i+1}`,date,channel,title,status:'Pending',target:0,sent:0,delivered:0,notes:''})),issues:[],settings:[{id:'launch',verified:false,approved:false,notes:''}]});
const conf=window.ASTRA_CONFIG||{}, cloud=!!(conf.supabaseUrl&&conf.supabaseAnonKey), key='mission-astra-v1', authKey='mission-astra-session';let state=makeSeed(), session=null, role=cloud?'none':'admin', view='Dashboard', tv=false, search='', filter='All', syncError='', demoLaunch=false, lastToast=0, saving=false, refreshing=false;
const normalizeEmail = value => String(value || '').trim().toLowerCase();
const emptyState = () => ({tasks: [], clients: [], campaigns: [], issues: [], settings: []});
let previewOwner = '', authGeneration = 0;
const executive = () => cloud ? role === 'executive' : Boolean(previewOwner);
const currentOwner = () => normalizeEmail(cloud ? session?.user.email : previewOwner);
function assignedToMe(owner) {
  return Boolean(currentOwner()) && normalizeEmail(owner) === currentOwner();
}
function readDemoStore() {
  try { return JSON.parse(localStorage.getItem(key)) || makeSeed() }
  catch { return makeSeed() }
}
function readLocal() {
  const data = readDemoStore();
  if (executive()) data.clients = data.clients.filter(client => assignedToMe(client.owner));
  return data;
}
const demoRosterKey = 'mission-astra-demo-team';
function demoOwners() {
  let roster = [];
  try { roster = JSON.parse(localStorage.getItem(demoRosterKey)) || [] } catch {}
  return [...new Set([...roster, ...demoUsers().filter(user => user.role === 'executive').map(user => user.email), ...state.clients.map(c => c.owner)].map(normalizeEmail).filter(Boolean))].sort();
}
const demoUsersKey = 'mission-astra-demo-users';
const userRoles = {executive:'CS executive', manager:'CS manager', management:'Management'};
function demoUsers() {
  let saved = []; try { saved = JSON.parse(localStorage.getItem(demoUsersKey) || '[]') } catch {}
  return Array.isArray(saved) ? saved : [];
}
function canCreateUser() {
  return role === 'admin' && !executive() && (!cloud || Boolean(session));
}
let sharedUsers = [], directoryError = '', directoryRequest = 0, directoryLoaded = false;
function resetDirectory() {
  directoryRequest++;
  sharedUsers = [];
  directoryError = '';
  directoryLoaded = false;
}
async function refreshDirectory() {
  if (!cloud || !canCreateUser() || view !== 'Users') return;
  const request = ++directoryRequest, generation = authGeneration;
  try {
    const users = await api('/rest/v1/rpc/mission_user_directory', {method:'POST', body:'{}'});
    if (request !== directoryRequest || generation !== authGeneration || !canCreateUser()) return;
    sharedUsers = users;
    directoryError = '';
  } catch {
    if (request !== directoryRequest || generation !== authGeneration) return;
    sharedUsers = [];
    directoryError = 'Could not load users. Check the connection and user-provisioning.sql, then refresh.';
  }
  directoryLoaded = true;
  if (view === 'Users' && canCreateUser()) render();
}
function userList() { return cloud ? sharedUsers : demoUsers(); }
function usersPage() {
  const rows = userList().map(user => {
    const target = esc(user.id || user.email);
    return `<div class="listrow"><div><strong>${esc(user.email)}</strong><br><small>${esc(userRoles[user.role] || (user.role === 'admin' ? 'Administrator' : user.role))}</small></div>
      <div class="toolbar"><button data-user-edit="${target}">Edit</button>
      <button class="danger" data-user-delete="${target}">Delete</button></div></div>`;
  }).join('');
  const empty = directoryError || (cloud && !directoryLoaded ? 'Loading users…' : 'No team users yet.');
  return `<section class="panel"><div class="sectionhead"><h2>${cloud ? 'Team access' : 'Demo users'}</h2>
    <button class="primary" data-action="create-user">+ Create user</button></div>
    <p class="muted">${cloud ? 'Manage employee logins and mission roles.' : 'These profiles are saved in this browser.'}</p>
    ${rows || `<p class="muted">${esc(empty)}</p>`}<h3>Roles & permissions</h3><p>Admin: manage users and all mission records. CS manager: manage records, assignments and client verification. CS executive: update assigned task/issue status and client communication only; see assigned clients. Management: view reports and give launch approval.</p></section>`;
}
function changeDemoUser(previous, next) {
  const users = demoUsers();
  const index = previous ? users.findIndex(u => (u.id || u.email) === (previous.id || previous.email)) : -1;
  if (previous && (index < 0 || users[index].email !== previous.email || users[index].role !== previous.role))
    throw Error('This profile changed. Reopen Users and try again.');
  if (next && users.some((u,i) => i !== index && normalizeEmail(u.email) === next.email))
    throw Error('A demo profile already exists for this email.');
  if (!previous) users.push({...next,id:uid()});
  else if (next) users[index] = {...next,id:previous.id || uid()};
  else users.splice(index,1);
  const changes = new Map([[demoUsersKey,JSON.stringify(users)]]);
  if (previous && previous.email !== next?.email) {
    const store = readDemoStore();
    const matches = email => normalizeEmail(email) === normalizeEmail(previous.email);
    for (const kind of ['clients','tasks','issues']) {
      for (const row of store[kind]) if (matches(row.owner)) row.owner = next?.email || '';
    }
    const roster = JSON.parse(localStorage.getItem(demoRosterKey) || '[]');
    const updated = roster.flatMap(email => matches(email) ? (next ? [next.email] : []) : [email]);
    changes.set(key, JSON.stringify(store));
    changes.set(demoRosterKey, JSON.stringify([...new Set(updated)]));
  }
  const undo = [];
  try {
    for (const [k,value] of changes) {
      const old = localStorage.getItem(k);
      localStorage.setItem(k,value);
      undo.push([k,old]);
    }
  } catch (error) {
    for (const [k,old] of undo.reverse()) old === null ? localStorage.removeItem(k) : localStorage.setItem(k,old);
    throw error;
  }
  state = readLocal();
}
function openUserForm(previous = null, deleting = false) {
  if (!canCreateUser()) return;
  const action = deleting ? 'Delete user' : previous ? 'Edit user' : 'Create user';
  const modal = $('#modal');
  modal.hidden = false;
  modal.innerHTML = `<div class="dialog"><h2>${action}</h2><form id="create-user-form">
    ${deleting ? `<p>Delete <strong>${esc(previous.email)}</strong>${cloud ? ' and their login' : ' from this demo'}? Their clients, activities and issues will be kept and marked unassigned.</p>` :
    `<div class="formgrid"><label class="field full">Office email<input type="email" name="email" required maxlength="254" autocomplete="off" value="${esc(previous?.email || '')}"></label>
    <label class="field full">Role<select name="role">${Object.entries(userRoles).map(([v,label])=>`<option value="${v}" ${v===previous?.role?'selected':''}>${label}</option>`).join('')}</select></label>
    ${cloud && !previous ? '<label class="field full">Login password<input type="password" name="password" autocomplete="new-password" required minlength="12" maxlength="128"></label>' : ''}
    ${conf.localAuth && previous && !deleting ? '<label class="field full">Reset password (leave blank to keep)<input type="password" name="password" autocomplete="new-password" minlength="12" maxlength="128"></label>' : ''}
    </div>`}
    <p role="alert"></p><div class="toolbar"><button type="submit" class="${deleting?'danger':'primary'}">${previous&&!deleting?'Save changes':action}</button>
    <button type="button" data-action="close">Cancel</button></div></form></div>`;
  const form = $('#create-user-form');
  (deleting ? form.querySelector('[data-action=close]') : form.elements.email).focus();
  form.onsubmit = async event => {
    event.preventDefault();
    const submit = form.querySelector('[type=submit]');
    if (submit.disabled || !canCreateUser()) return;
    const next = deleting ? null : {email:normalizeEmail(form.elements.email.value),role:form.elements.role.value};
    if (next && !Object.hasOwn(userRoles,next.role)) return;
    submit.disabled = true;
    const errorBox = form.querySelector('[role=alert]');
    errorBox.textContent = '';
    try {
      if (cloud) {
        const body = previous ? {action:deleting?'delete':'edit',id:previous.id,...next,...(conf.localAuth && form.elements.password?.value ? {password:form.elements.password.value} : {})} : {...next,password:form.elements.password.value};
        await api('/functions/v1/create-mission-user',{method:'POST',body:JSON.stringify(body)});
      } else {
        const apply = () => changeDemoUser(previous,next);
        if (globalThis.navigator?.locks) await navigator.locks.request(demoUsersKey,apply);
        else apply();
      }
      if (form.isConnected) closeModal();
      render();
      if (cloud) { await refreshDirectory(); await loadCloud(); if (view !== 'Users') render(); }
      notify(deleting?'User deleted.':previous?'Changes saved.':cloud?'Login account created.':'Demo user created.');
    } catch (error) {
      let message = error.message;
      try { message = JSON.parse(message).message || message } catch {}
      errorBox.textContent = message;
    } finally { submit.disabled = false }
  };
}


function editDemoRoster(){
  if (cloud || executive()) return;
  const modal = $('#modal');
  modal.hidden = false;
  modal.innerHTML = `<div class="dialog"><h2>CS team</h2><form id="team-form"><label class="field">Office emails, one per line<textarea name="emails" rows="7">${esc(demoOwners().join('\n'))}</textarea></label><p class="muted">Saved in this browser for sample assignments.</p><div class="toolbar"><button class="primary">Save team</button><button type="button" data-action="close">Cancel</button></div></form></div>`;
  $('#team-form').onsubmit = event => {
    event.preventDefault();
    const emails = String(new FormData(event.target).get('emails')).split(/[\s,;]+/).map(normalizeEmail).filter(Boolean);
    if (emails.some(email => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))) { notify('Check the office email addresses.'); return }
    localStorage.setItem(demoRosterKey, JSON.stringify([...new Set(emails)]));
    closeModal(); render(); notify('CS team saved');
  };
}
function previewControls(){
  if (cloud || view !== 'Clients') return '';
  if (previewOwner) return `<div class="notice">CS preview · ${esc(previewOwner)} <button data-action="end-preview">Back to manager view</button></div>`;
  const owners = demoOwners();
  const manage = '<button data-action="team">Manage CS team</button>';
  if (!owners.length) return manage + '<p class="muted">Add a sample client with a CS owner email to preview that employee’s client list.</p>';
  return manage + `<label class="field">Preview as CS employee (local demo)<select id="previewOwner"><option value="">Choose employee</option>${owners.map(email => `<option value="${esc(email)}">${esc(email)}</option>`).join('')}</select></label>`;
}
function notify(t){$('#toast').textContent=t;$('#toast').style.display='block';clearTimeout(lastToast);lastToast=setTimeout(()=>$('#toast').style.display='none',3500)}
async function api(path,opts={}){const r=await fetch(conf.supabaseUrl.replace(/\/$/,'')+path,{...opts,headers:{apikey:conf.supabaseAnonKey,Authorization:`Bearer ${session?.access_token||conf.supabaseAnonKey}`,'Content-Type':'application/json',...opts.headers}});if(!r.ok)throw Error((await r.text()).slice(0,300));const body=await r.text();return body?JSON.parse(body):null}
async function loadCloud(){
  if (refreshing || !session) return;
  const generation = authGeneration;
  refreshing = true;
  try {
    if (session.expires_at * 1000 < Date.now() + 60000) {
      const renewed = await api('/auth/v1/token?grant_type=refresh_token', {method:'POST', body:JSON.stringify({refresh_token:session.refresh_token})});
      if (generation !== authGeneration) return;
      session = renewed;
      session.expires_at ||= Math.floor(Date.now()/1000) + session.expires_in;
      sessionStorage.setItem(authKey, JSON.stringify(session));
    }
    const me = await api('/rest/v1/mission_members?select=role&user_id=eq.' + session.user.id);
    if (!me.length) throw Error('Ask the administrator to assign your mission role.');
    const nextRole = me[0].role;
    const next = emptyState();
    for (let offset=0;;offset+=500) {
      if (generation !== authGeneration) return;
      const page = await api('/rest/v1/mission_records?select=kind,id,data,owner&order=kind.asc,id.asc&limit=500&offset=' + offset);
      for (const row of page) {
        if (row.kind === 'clients' && nextRole === 'executive' && !assignedToMe(row.owner)) continue;
        if (next[row.kind]) next[row.kind].push({...row.data, id:row.id, owner:row.owner || ''});
      }
      if (page.length < 500) break;
    }
    if (generation !== authGeneration) return;
    next.tasks.sort((a,b)=>a.date.localeCompare(b.date));
    next.campaigns.sort((a,b)=>a.date.localeCompare(b.date));
    if (role !== nextRole) { closeModal(); resetDirectory(); }
    role = nextRole;
    state = next;
    syncError = '';
    const form = document.querySelector('#recordform');
    if (form && executive() && !editable(form.dataset.kind, state[form.dataset.kind].find(r=>r.id===form.dataset.id))) closeModal();
  } catch (e) {
    if (generation !== authGeneration) return;
    state = emptyState();
    role = 'none';
    resetDirectory();
    closeModal();
    syncError = e.message;
    notify('Sync failed: ' + e.message);
  } finally {
    if (generation === authGeneration) refreshing = false;
  }
}
async function save(kind,row){
  if (saving) return false;
  saving = true;
  try {
    if (cloud) {
      const payload = {kind, id:row.id, data:row, owner:row.owner || null};
      if (executive()) {
        const updated = await api(`/rest/v1/mission_records?kind=eq.${kind}&id=eq.${encodeURIComponent(row.id)}&select=id`, {
          method:'PATCH', headers:{Prefer:'return=representation'}, body:JSON.stringify({data:row})
        });
        if (!updated?.length) throw Error('This record is no longer assigned to you.');
      } else {
        await api('/rest/v1/mission_records?on_conflict=kind,id', {method:'POST', headers:{Prefer:'resolution=merge-duplicates,return=minimal'}, body:JSON.stringify(payload)});
      }
      await loadCloud();
    } else {
      const store = readDemoStore();
      const i = store[kind].findIndex(x=>x.id===row.id);
      if (executive() && !editable(kind,store[kind][i])) throw Error('This record is no longer assigned to you.');
      if (i<0) store[kind].push(row);
      else store[kind][i]=row;
      localStorage.setItem(key,JSON.stringify(store));
      state=readLocal();
    }
    notify('Saved');
    return true;
  } catch (e) { notify('Save failed: '+e.message); return false }
  finally { saving=false }
}
async function remove(kind,id){if(!confirm('Delete this record?'))return;try{if(cloud){await api(`/rest/v1/mission_records?kind=eq.${kind}&id=eq.${encodeURIComponent(id)}`,{method:'DELETE'});await loadCloud()}else{const store=readDemoStore();store[kind]=store[kind].filter(x=>x.id!==id);localStorage.setItem(key,JSON.stringify(store));state=readLocal()}render();notify('Deleted')}catch(e){notify(e.message)}}
const editable=(kind,row)=>canAdd() || (executive() && ['tasks','clients','issues'].includes(kind) && assignedToMe(row?.owner));
const canAdd=()=>!executive() && (!cloud || ['admin','manager'].includes(role));
const percent=(a,b)=>b?Math.round(a/b*100):0;
const followDue=c=>c.ack!=='Yes'&&Boolean(c.followup)&&c.followup<=new Date(Date.now()+19800000).toISOString().slice(0,10);
function followPanel(){const list=state.clients.filter(followDue).slice(0,6);return `<section class="panel hide-tv" style="margin-top:16px"><div class="sectionhead"><h2>Clients needing follow-up</h2><button data-page="Clients">View clients</button></div>${list.map(c=>`<div class="listrow"><div><small>${esc(c.followup)} · ${esc(c.owner||'Unassigned')}</small><p>${esc(c.name)}</p></div><span class="badge ${c.priority==='High'?'bad':''}">${esc(c.priority)}</span></div>`).join('')||'<div class="empty">No follow-ups due.</div>'}</section>`}
const overdue=r=>Boolean(r.date&&r.status&&!['Completed','Resolved'].includes(r.status)&&r.date<new Date(Date.now()+19800000).toISOString().slice(0,10));
function metrics(){let t=state.tasks.filter(x=>x.required),c=state.clients,priority=c.filter(x=>x.priority==='High'),notified=c.filter(x=>x.email==='Delivered'||x.whatsapp==='Delivered'||x.call==='Connected'||x.ack==='Yes'),ack=c.filter(x=>x.ack==='Yes'),s=state.settings.find(x=>x.id==='launch')||{},crit=state.issues.filter(x=>x.priority==='Critical'&&x.status!=='Resolved'),campaigns=state.campaigns;let checks=[['Required activities completed',t.length>0&&t.every(x=>x.status==='Completed')],['All clients notified',c.length>0&&notified.length===c.length],['Priority clients acknowledged',c.length>0&&priority.every(x=>x.ack==='Yes')],['Overall acknowledgement ≥95%',c.length>0&&ack.length/c.length>=.95],['All campaign records completed',campaigns.length>0&&campaigns.every(x=>x.status==='Completed')],['No open critical issues',crit.length===0],['Client list verified',!!s.verified],['Management approval',!!s.approved]];return{t,c,notified,ack,crit,campaigns,s,checks,ready:checks.every(x=>x[1])&&!syncError,score:percent(checks.filter(x=>x[1]).length,checks.length)}}
const badge=(s)=>`<span class="badge ${['Completed','Delivered','Connected','Yes','Resolved','Approved'].includes(s)?'good':['Blocked','Failed','Critical','No','Overdue'].includes(s)?'bad':s==='In progress'?'warn':''}">${esc(s)}</span>`;
const bar=p=>`<div class="bar"><i style="width:${Math.min(100,Math.max(0,p))}%"></i></div>`;
const rocket=`<svg class="rocket" viewBox="0 0 110 250" aria-label="Rocket"><defs><linearGradient id="raBody" x1="0" x2="1"><stop offset="0" stop-color="#8fa7c0"/><stop offset=".35" stop-color="#fff"/><stop offset=".7" stop-color="#dbe9f7"/><stop offset="1" stop-color="#8aa3bd"/></linearGradient><linearGradient id="raRed" x1="0" x2="1"><stop offset="0" stop-color="#c2414a"/><stop offset=".4" stop-color="#ff7a78"/><stop offset="1" stop-color="#b93a45"/></linearGradient><radialGradient id="raGlass" cx=".35" cy=".3"><stop offset="0" stop-color="#bff3ff"/><stop offset=".5" stop-color="#2f7fa6"/><stop offset="1" stop-color="#16364f"/></radialGradient><linearGradient id="raFlame" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff7c2"/><stop offset=".35" stop-color="#ffb347"/><stop offset="1" stop-color="#ff5a3c" stop-opacity="0"/></linearGradient></defs><g class="flame" style="transform-origin:55px 204px"><path d="M38 200 Q26 238 55 266 Q84 238 72 200Z" fill="url(#raFlame)"/><path d="M46 202 Q50 232 55 250 Q60 232 64 202Z" fill="#fff6bf" opacity=".95"/></g><path d="M33 140 L8 188 Q6 205 12 212 L40 192Z" fill="url(#raRed)"/><path d="M77 140 L102 188 Q104 205 98 212 L70 192Z" fill="url(#raRed)"/><path d="M50 170 L55 216 L60 170Z" fill="#b93a45"/><path d="M30 80 Q30 34 55 4 Q80 34 80 80 L77 192 Q55 204 33 192Z" fill="url(#raBody)" stroke="#8aa3bd" stroke-width="1.5"/><path d="M30.5 76 Q31 34 55 4 Q79 34 79.5 76 Q55 66 30.5 76Z" fill="url(#raRed)"/><path d="M31.5 152 H78.5 L78 160 H32Z" fill="url(#raRed)"/><circle cx="55" cy="104" r="17" fill="#6b869f"/><circle cx="55" cy="104" r="13" fill="url(#raGlass)"/><ellipse cx="50" cy="98" rx="4" ry="2.6" fill="#fff" opacity=".7" transform="rotate(-30 50 98)"/><text x="55" y="140" text-anchor="middle" font-size="10" font-weight="800" letter-spacing="2" fill="#244a67">ASTRA</text><path d="M42 192 L68 192 L72 204 L38 204Z" fill="#5b7088"/><rect x="38" y="203" width="34" height="3" fill="#3a4d63"/></svg>`;
const pages=['Dashboard','Activities','Clients','Campaigns','Issues','Reports','Launch Control'];const icons=['◈','▤','◎','✉','⚠','▥','🚀'];
function navigate(v){view=v;search='';filter='All';if(v!=='Dashboard'){tv=false;document.body.classList.remove('tv')}render();if(v==='Users')refreshDirectory();if(v==='Notifications')loadNotifications()}
function render(){if(conf.requireCloud && !cloud){$('#app').innerHTML='<div class="login panel"><h1>Mission Astra setup pending</h1><p>The hosted site requires its Supabase project configuration. Login, roles and shared data will be available after setup. Contact the administrator.</p></div>';return;}if(conf.localAuth && conf.needsSetup && !session){renderSetup();return;}if(cloud&&!session){$('#app').innerHTML=`<div class="login panel"><div class="eyebrow">VERIFITECH · MISSION ASTRA</div><h1>Mission sign in</h1><p class="muted">Use your authorized office account.</p><form id="login"><label class="field">Email<input name="email" type="email" required></label><label class="field">Password<input name="password" type="password" required></label><button class="primary">Sign in</button></form><p id="loginerror" class="muted"></p></div>`;$('#login').onsubmit=async e=>{e.preventDefault();let f=new FormData(e.target);try{session=await api('/auth/v1/token?grant_type=password',{method:'POST',body:JSON.stringify({email:f.get('email'),password:f.get('password')})});session.expires_at=session.expires_at||Math.floor(Date.now()/1000)+session.expires_in;sessionStorage.setItem(authKey,JSON.stringify(session));await loadCloud();render()}catch(err){let m=err.message;try{const j=JSON.parse(m);m=j.msg||j.error_description||j.message||m}catch{}$('#loginerror').textContent=m}};return}
if (executive() && ['Dashboard','Launch Control'].includes(view)) {
  view='Clients'; tv=false; document.body.classList.remove('tv');
}
if (['Users','Notifications'].includes(view) && !canCreateUser()) view = executive() ? 'Clients' : 'Dashboard';
const pageLabel = page => executive() && page==='Clients' ? 'My Clients' : page;
$('#app').innerHTML=`<div class="layout"><aside class="side"><div class="brand"><span class="brandmark">🚀</span><div><strong>MISSION ASTRA</strong><small>VERIFITECH · CS</small></div></div><nav class="nav">${pages.map((p,i)=>executive() && ['Dashboard','Launch Control'].includes(p) ? '' : `<button data-page="${p}" class="${p===view?'active':''}">${icons[i]} &nbsp;${pageLabel(p)}</button>`).join('')}${canCreateUser()?`<button data-page="Users" class="${view==='Users'?'active':''}">Users</button>${conf.localAuth?'<button data-page="Notifications">Email notifications</button>':''}`:''}</nav><div class="sidefoot"><span class="badge ${cloud?'good':'warn'}">${conf.localAuth?'LOCAL SECURE':cloud?'SHARED MODE':'LOCAL DEMO'}</span><span>${cloud?esc(session.user.email)+' · '+esc(role):'Data saved in this browser'}</span>${cloud?'<button data-action="logout">Sign out</button>':''}<span>01–31 DEC 2026</span></div></aside><main class="main"><header class="top"><div><div class="eyebrow">MIGRATION COMMAND CENTER</div><h1>${view==='Dashboard'?'Mission overview':pageLabel(view)}</h1><small>CS · Tata Smartflo → Astra Dial</small></div><div class="toolbar"><button data-action="tv" ${executive()?'hidden':''}>${tv?'Exit TV mode':'▣ TV mode'}</button><button data-action="refresh">↻ Refresh</button></div></header>${syncError?`<div class="notice">Sync error: ${esc(syncError)}. Launch is on hold.</div>`:''}${!cloud&&!tv?'<div class="notice">Local demo mode: data stays in this browser. Use sample data only until shared authentication is configured.</div>':''}<div id="content">${view==='Dashboard'?dashboard():view==='Reports'?reports():view==='Launch Control'?launchControl():view==='Users'?usersPage():view==='Notifications'?notificationsPage():tableView()}</div></main></div>`;tick()}
function dashboard(){const m=metrics(),done=m.t.filter(x=>x.status==='Completed').length,cd=m.campaigns.filter(x=>x.status==='Completed').length;return `<section class="hero panel"><div><div class="eyebrow">T− COUNTDOWN TO LIFTOFF</div><h1>Ready for the next orbit.</h1><p class="muted">01 JAN 2027 · 00:00 IST</p><div class="clock">${['DAYS','HOURS','MIN','SEC'].map((v,i)=>`<div><b id="clock${i}">00</b><small>${v}</small></div>`).join('')}</div><span class="badge" id="launchstatus">MISSION PREPARATION</span><p class="status" id="launchtext"></p><h3>Launch gates passed · ${m.score}%</h3>${bar(m.score)}</div><div class="rocket-scene" id="scene"><div class="stars"></div><div class="tower"><i></i></div><div class="pad"></div><div class="smoke"><i></i><i></i><i></i><i></i><i></i><i></i></div>${rocket}<div class="launch-caption" id="rocketlabel"></div></div></section><div class="grid stats">${[['Required activities',`${done} / ${m.t.length}`,percent(done,m.t.length)],['Clients notified',`${m.notified.length} / ${m.c.length}`,percent(m.notified.length,m.c.length)],['Acknowledgement',`${percent(m.ack.length,m.c.length)}%`,percent(m.ack.length,m.c.length)],['Campaigns completed',`${cd} / ${m.campaigns.length}`,percent(cd,m.campaigns.length)]].map(([n,v,p])=>`<div class="panel stat"><small>${n}</small><strong>${v}</strong>${bar(p)}</div>`).join('')}</div><div class="grid split hide-tv"><section class="panel"><div class="sectionhead"><h2>Launch checklist</h2><button data-page="Launch Control">View gates</button></div>${m.checks.map(([n,v])=>`<div class="listrow"><span>${n}</span>${badge(v?'Completed':'Pending')}</div>`).join('')}</section><section class="panel"><div class="sectionhead"><h2>Upcoming / open activities</h2><button data-page="Activities">View all</button></div>${state.tasks.filter(x=>x.status!=='Completed').slice(0,6).map(x=>`<div class="listrow"><div><small>${esc(x.date)}</small><p>${esc(x.title)}</p></div><span>${badge(x.status)}${overdue(x)?' '+badge('Overdue'):''}</span></div>`).join('')||'<div class="empty">All activities completed.</div>'}</section></div>${followPanel()}`}
function tick(){if(!$('#clock0'))return;const n=Date.now(),sec=Math.max(0,Math.ceil((launchAt-n)/1000)),a=[Math.floor(sec/86400),Math.floor(sec%86400/3600),Math.floor(sec%3600/60),sec%60];a.forEach((v,i)=>$('#clock'+i).textContent=String(v).padStart(2,'0'));let m=metrics(),lift=demoLaunch||(n>=launchAt&&m.ready);let s=demoLaunch?'TEST LIFTOFF':lift?'MISSION LAUNCHED':n>=launchAt?'LAUNCH ON HOLD':n<startAt?'MISSION PREPARATION':m.ready?'READY FOR LIFTOFF':'MISSION IN PROGRESS';$('#launchstatus').textContent=s;$('#launchstatus').className='badge '+(lift||m.ready?'good':n>=launchAt?'bad':'warn');$('#launchtext').textContent=demoLaunch?'Animation preview only. No launch approval changed.':lift?'All gates passed. Visual launch complete; telephony closure remains manual.':n>=launchAt?'Countdown complete; resolve pending launch gates.':`${m.checks.filter(x=>x[1]).length} of ${m.checks.length} launch gates passed.`;$('#scene').classList.toggle('launched',lift);$('#scene').classList.toggle('ready',m.ready&&!lift);$('#rocketlabel').textContent=lift?'LIFTOFF!':''}
const kinds={Activities:'tasks',Clients:'clients',Campaigns:'campaigns',Issues:'issues'};
const schemas={tasks:[['date','Date','date'],['title','Activity','text'],['team','Team','text'],['owner','Assigned email','email'],['status','Status',statuses],['required','Required for launch','check'],['notes','Remarks','textarea']],clients:[['name','Client / account','text'],['contact','Contact person','text'],['owner','CS owner email','email'],['priority','Priority',['Normal','High']],['email','Email',contactStatuses],['whatsapp','WhatsApp',contactStatuses],['call','Direct call',['Pending','Connected','No answer','Failed']],['ack','Acknowledged',['No','Yes']],['followup','Follow-up date','date'],['notes','Remarks','textarea']],campaigns:[['date','Date','date'],['channel','Channel',['Email','WhatsApp','Calls']],['title','Campaign','text'],['status','Status',campaignStatuses],['target','Target contacts','number'],['sent','Sent / attempts','number'],['delivered','Delivered / connected','number'],['notes','Remarks','textarea']],issues:[['date','Date','date'],['title','Issue','text'],['owner','Assigned email','email'],['priority','Priority',['Low','Medium','High','Critical']],['status','Status',['Open','In progress','Resolved']],['notes','Remarks','textarea']]};
function tableView(){const kind=kinds[view],schema=schemas[kind],cols=schema.filter(([k])=>!['notes','required'].includes(k));let rows=state[kind].filter(r=>Object.values(r).some(v=>String(v).toLowerCase().includes(search.toLowerCase()))&&(filter==='All'||r.status===filter||r.ack===filter));let opts=kind==='clients'?['Yes','No']:kind==='tasks'?statuses:kind==='campaigns'?campaignStatuses:['Open','In progress','Resolved'];return `${previewControls()}<section class="panel"><div class="sectionhead"><h2>${rows.length} records</h2><div class="toolbar">${canAdd()?`<button class="primary" data-add="${kind}">+ Add record</button>`:''}${kind==='clients'&&canAdd()?'<button data-action="import">Import CSV</button><button data-action="template">CSV template</button><input id="csvfile" type="file" accept=".csv,text/csv" hidden>':''}<button data-export="${kind}">Export CSV</button></div></div><div class="filters"><input id="search" placeholder="Search records" value="${esc(search)}"><select id="filter"><option>All</option>${opts.map(o=>`<option ${filter===o?'selected':''}>${o}</option>`).join('')}</select></div><div class="tablewrap"><table><thead><tr>${cols.map(([,l])=>`<th>${esc(l)}</th>`).join('')}<th>Actions</th></tr></thead><tbody>${rows.map(r=>`<tr>${cols.map(([k])=>`<td class="${['title','name'].includes(k)?'wrap':''}">${['status','ack','priority','email','whatsapp','call'].includes(k)?badge(r[k]||'Pending')+(k==='status'&&overdue(r)?' '+badge('Overdue'):''):esc(r[k]??'—')+(k==='followup'&&followDue(r)?' '+badge('Overdue'):'')}</td>`).join('')}<td>${editable(kind,r)?`<button data-edit="${kind}:${esc(r.id)}">Edit</button>`:''}${kind==='clients'&&r.ack!=='Yes'&&editable(kind,r)?` <button data-ack="${esc(r.id)}">✓ Ack</button>`:''}${canAdd()&&kind!=='tasks'?` <button class="danger" data-delete="${kind}:${esc(r.id)}">Delete</button>`:''}</td></tr>`).join('')}</tbody></table>${rows.length?'':'<div class="empty">No matching records.</div>'}</div></section>`}
function editor(kind,id){let old=state[kind].find(x=>x.id===id),schema=schemas[kind],r=old||{id:uid(),date:dates(1),status:kind==='issues'?'Open':'Pending',priority:kind==='issues'?'Medium':'Normal',email:'Pending',whatsapp:'Pending',call:'Pending',ack:'No',required:true,target:0,sent:0,delivered:0};$('#modal').hidden=false;$('#modal').innerHTML=`<div class="dialog"><div class="sectionhead"><h2>${old?'Edit':'Add'} ${kind.slice(0,-1)}</h2><button data-action="close">×</button></div>${!cloud&&kind==='clients'&&!executive()?`<datalist id="cs-owner-emails">${demoOwners().map(email=>`<option value="${esc(email)}"></option>`).join('')}</datalist>`:''}<form id="recordform" data-kind="${esc(kind)}" data-id="${esc(r.id)}"><div class="formgrid">${schema.map(([k,l,t])=>`<label class="field ${t==='textarea'||k==='title'?'full':''}">${esc(l)}${Array.isArray(t)?`<select name="${k}">${t.map(v=>`<option ${r[k]===v?'selected':''}>${esc(v)}</option>`).join('')}</select>`:t==='textarea'?`<textarea name="${k}" rows="3">${esc(r[k])}</textarea>`:t==='check'?`<input type="checkbox" name="${k}" ${r[k]?'checked':''}>`:`<input name="${k}" type="${t}" ${!cloud&&kind==='clients'&&k==='owner'?'list="cs-owner-emails"':''} ${['name','title','date'].includes(k)?'required':''} ${t==='number'?'min="0" step="1"':''} value="${esc(r[k])}">`}</label>`).join('')}</div><div class="toolbar"><button type="submit" class="primary">Save record</button><button type="button" data-action="close">Cancel</button></div></form></div>`;if(executive())for(const el of $('#recordform').elements){if(el.name&&!(kind==='clients'?['email','whatsapp','call','ack','followup','notes']:['status','notes']).includes(el.name))el.disabled=true;}$('#recordform').onsubmit=async e=>{e.preventDefault();const f=new FormData(e.target),next={...r};schema.forEach(([k,,t])=>{if(executive()&&!(kind==='clients'?['email','whatsapp','call','ack','followup','notes']:['status','notes']).includes(k))return;next[k]=t==='check'?f.has(k):t==='number'?Number(f.get(k)||0):String(f.get(k)||'').trim()});if(kind==='clients' && !executive())next.owner=normalizeEmail(next.owner);if(kind==='campaigns'&&(next.delivered>next.sent)){notify('Delivered cannot exceed sent.');return}if(executive())next.owner=r.owner;if(await save(kind,next)){closeModal();render()}}}
function closeModal(){$('#modal').hidden=true;$('#modal').innerHTML=''}
function launchControl(){let m=metrics(),canVerify=!cloud||['admin','manager'].includes(role),canApprove=!cloud||['management','admin'].includes(role);return `<div class="grid split"><section class="panel"><h2>Launch gates · ${m.score}%</h2>${bar(m.score)}${m.checks.map(([n,v])=>`<div class="listrow">${n}${badge(v?'Completed':'Pending')}</div>`).join('')}</section><section class="panel"><h2>Final approval</h2><form id="approval" style="display:grid;gap:16px;margin-top:16px"><label><input type="checkbox" name="verified" ${m.s.verified?'checked':''} ${canVerify?'':'disabled'}> Client list verified</label><label><input type="checkbox" name="approved" ${m.s.approved?'checked':''} ${canApprove?'':'disabled'}> Management approval</label><label class="field">Approval notes<textarea name="notes" rows="4" ${canApprove||canVerify?'':'disabled'}>${esc(m.s.notes)}</textarea></label><button class="primary" ${canApprove||canVerify?'':'disabled'}>Save approval</button></form><p class="muted" style="margin-top:15px">A countdown reaching zero never deactivates Smartflo. The rocket launches visually only when all gates pass.</p><button style="margin-top:15px" data-action="test">Test rocket animation</button></section></div>`}
function reports(){let m=metrics(),owners=[...new Set(state.clients.map(x=>x.owner||'Unassigned'))];return `<div class="grid split"><section class="panel"><div class="sectionhead"><h2>Client communication summary</h2><button data-export="clients">Export clients</button></div>${[['Total clients',m.c.length],['Notified',m.notified.length],['Acknowledged',m.ack.length],['Awaiting acknowledgement',m.c.length-m.ack.length],['Open critical issues',m.crit.length]].map(([n,v])=>`<div class="listrow">${n}<strong>${v}</strong></div>`).join('')}</section><section class="panel"><h2>CS owner performance</h2>${owners.map(o=>{let c=state.clients.filter(x=>(x.owner||'Unassigned')===o),n=c.filter(x=>x.ack==='Yes').length;return `<div class="listrow"><span>${esc(o)}<br><small>${n} / ${c.length} acknowledged</small></span><strong>${percent(n,c.length)}%</strong></div>`}).join('')||'<div class="empty">Add clients and assign owners.</div>'}</section><section class="panel"><h2>Data exports</h2><div class="toolbar" style="margin-top:15px">${Object.keys(schemas).map(k=>`<button data-export="${k}">${k} CSV</button>`).join('')}<button data-action="backup">JSON backup</button>${!cloud&&canAdd()?'<button data-action="restore">Restore JSON</button><input id="jsonfile" type="file" accept=".json,application/json" hidden>':''}</div></section></div>`}
async function restoreJSON(file){
  try{
    const d=JSON.parse(await file.text());
    for(const k of ['tasks','clients','campaigns','issues','settings'])if(!Array.isArray(d[k]))throw Error('Not a Mission Astra backup file.');
    if(!confirm('Replace all demo data in this browser with this backup?'))return;
    localStorage.setItem(key,JSON.stringify({tasks:d.tasks,clients:d.clients,campaigns:d.campaigns,issues:d.issues,settings:d.settings}));
    state=readLocal();render();notify('Backup restored');
  }catch(e){notify(String(e.message).startsWith('Not')?e.message:'Could not read backup file.')}
}
function download(name,text,type='text/csv'){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)}
function csvCell(v){let s=String(v??'');if(/^[=+\-@\t\r]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"'}
function exportCSV(kind){let cols=schemas[kind].map(x=>x[0]);download(`mission-astra-${kind}.csv`,[cols.join(','),...state[kind].map(r=>cols.map(k=>csvCell(r[k])).join(','))].join('\r\n'))}
function parseCSV(text){const rows=[];let r=[],v='',quoted=false;for(let i=0;i<text.length;i++){let c=text[i];if(c==='"'){if(quoted&&text[i+1]==='"'){v+='"';i++}else quoted=!quoted}else if(c===','&&!quoted){r.push(v);v=''}else if((c==='\n'||c==='\r')&&!quoted){if(c==='\r'&&text[i+1]==='\n')i++;r.push(v);if(r.some(Boolean))rows.push(r);r=[];v=''}else v+=c}if(quoted)throw Error('Unclosed CSV quote');r.push(v);if(r.some(Boolean))rows.push(r);return rows}
async function saveMany(kind,rows){
  if(saving)return false;
  saving=true;
  try{
    if(cloud){
      for(let i=0;i<rows.length;i+=200){
        const chunk=rows.slice(i,i+200).map(row=>({kind,id:row.id,data:row,owner:row.owner||null}));
        await api('/rest/v1/mission_records?on_conflict=kind,id',{method:'POST',headers:{Prefer:'resolution=merge-duplicates,return=minimal'},body:JSON.stringify(chunk)});
      }
      await loadCloud();
    }else{
      const store=readDemoStore();
      store[kind].push(...rows);
      localStorage.setItem(key,JSON.stringify(store));
      state=readLocal();
    }
    return true;
  }catch(e){
    notify('Import failed: '+e.message);
    if(cloud){try{await loadCloud();render()}catch{}}
    return false;
  }finally{saving=false}
}
async function importCSV(file){
  try{
    const [rawHeader,...rows]=parseCSV((await file.text()).replace(/^\uFEFF/,''));
    const header=(rawHeader||[]).map(h=>String(h).trim().toLowerCase());
    if(!header.includes('name'))throw Error('CSV must contain name column. Use CSV template.');
    const seen=new Set(state.clients.map(c=>String(c.name).trim().toLowerCase()));
    const fresh=[];let skipped=0;
    for(const row of rows){
      const data=Object.fromEntries(header.map((k,i)=>[k,String(row[i]??'').trim()]));
      const owner=normalizeEmail(data.owner);
      if(!data.name||seen.has(data.name.toLowerCase())||(owner&&!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(owner))){skipped++;continue}
      seen.add(data.name.toLowerCase());
      fresh.push({id:uid(),name:data.name,contact:data.contact||'',owner,priority:(data.priority||'').toLowerCase()==='high'?'High':'Normal',email:'Pending',whatsapp:'Pending',call:'Pending',ack:'No',followup:'',notes:data.notes||''});
    }
    if(fresh.length&&!await saveMany('clients',fresh))return;
    render();
    notify(`Imported ${fresh.length}; skipped ${skipped} blank, duplicate or invalid-owner rows.`);
  }catch(e){notify(e.message)}
}
document.addEventListener('click',async e=>{const b=e.target.closest('button');if(!b)return;if(b.dataset.userEdit || b.dataset.userDelete){
  if(!canCreateUser()) return;
  const user=userList().find(u=>(u.id || u.email)===(b.dataset.userEdit || b.dataset.userDelete));
  if(user) openUserForm(user, Boolean(b.dataset.userDelete));
  return;
}if(b.dataset.action==='notification-preview'){try{notificationState=await api('/rest/v1/rpc/task_notifications',{method:'POST',body:JSON.stringify({action:'daily-preview'})});notificationError='';render();notify('Reminder previews prepared. No email sent.');}catch(err){notify(err.message);}return;}if(b.dataset.ack){const r=state.clients.find(x=>x.id===b.dataset.ack);if(r&&await save('clients',{...r,ack:'Yes'}))render();return}if(b.dataset.page){navigate(b.dataset.page);return}if(b.dataset.add){editor(b.dataset.add);return}if(b.dataset.edit){editor(...b.dataset.edit.split(':'));return}if(b.dataset.delete){await remove(...b.dataset.delete.split(':'));return}if(b.dataset.export){exportCSV(b.dataset.export);return}switch(b.dataset.action){case 'tv':tv=!tv;view='Dashboard';document.body.classList.toggle('tv',tv);render();break;case 'refresh':if(view==='Notifications')await loadNotifications();if(view==='Users')await refreshDirectory();if(cloud)await loadCloud();else state=readLocal();render();break;case 'close':closeModal();break;case 'import':$('#csvfile')?.click();break;case 'template':download('client-import-template.csv','name,contact,owner,priority,notes\n');break;case 'restore':$('#jsonfile')?.click();break;case 'backup':download('mission-astra-backup.json',JSON.stringify(state,null,2),'application/json');break;case 'test':demoLaunch=true;navigate('Dashboard');setTimeout(()=>{demoLaunch=false;tick()},5500);break;case 'create-user':openUserForm();break;case 'team':editDemoRoster();break;case 'end-preview':previewOwner='';state=readLocal();navigate('Clients');break;case 'logout':resetDirectory();authGeneration++;refreshing=false;try{await api('/auth/v1/logout',{method:'POST'})}catch{}sessionStorage.removeItem(authKey);authGeneration++;refreshing=false;session=null;role='none';view='Dashboard';tv=false;document.body.classList.remove('tv');closeModal();state=emptyState();render();break}});
document.addEventListener('input',e=>{if(e.target.id==='search'){search=e.target.value;let pos=e.target.selectionStart;$('#content').innerHTML=tableView();$('#search').focus();$('#search').setSelectionRange(pos,pos)}});document.addEventListener('change',e=>{if(e.target.id==='previewOwner'&&!cloud){previewOwner=normalizeEmail(e.target.value);state=readLocal();navigate('Clients')}if(e.target.id==='filter'){filter=e.target.value;$('#content').innerHTML=tableView()}if(e.target.id==='csvfile'&&e.target.files[0])importCSV(e.target.files[0]);if(e.target.id==='jsonfile'&&e.target.files[0])restoreJSON(e.target.files[0])});document.addEventListener('submit',async e=>{if(e.target.id==='approval'){e.preventDefault();let m=metrics(),f=new FormData(e.target),r={...m.s,id:'launch',verified:!cloud||['admin','manager'].includes(role)?f.has('verified'):!!m.s.verified,approved:!cloud||['admin','management'].includes(role)?f.has('approved'):!!m.s.approved,notes:String(f.get('notes')||'')};if(await save('settings',r))render()}});document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeModal();if(tv){tv=false;document.body.classList.remove('tv');render()}}});


let notificationState=null, notificationError='';
async function loadNotifications(){
 if(!conf.localAuth||!canCreateUser())return;
 try{notificationState=await api('/rest/v1/rpc/task_notifications');notificationError='';}catch(err){notificationError=err.message;}
 if(view==='Notifications'&&canCreateUser())render();
}
function notificationsPage(){
 if(notificationError)return `<section class="panel"><p role="alert">Could not load notifications. Refresh to try again.</p></section>`;
 if(!notificationState)return '<section class="panel"><p>Loading email notifications…</p></section>';
 const n=notificationState;
 return `<section class="panel"><h2>Activity & task emails</h2><div class="notice">${n.mode==='preview'?'PREVIEW MODE · No real emails are sent. Connect a sending account to enable delivery.':'LIVE MODE · Emails are sent to assigned users.'}</div><p>Activities and tasks use the same assignment list. Emails go to the assigned registered user when ownership, title, due date, status or notes change. Daily reminders include due and overdue work and skip completed activities.</p><form id="notification-settings"><label><input type="checkbox" name="changes" ${n.settings.changes?'checked':''}> Assignment and activity updates</label><br><label><input type="checkbox" name="daily" ${n.settings.daily?'checked':''}> Daily due / overdue reminder</label><label class="field">Daily reminder hour (IST)<select name="hour">${Array.from({length:24},(_,hour)=>`<option value="${hour}" ${hour===n.settings.hour?'selected':''}>${String(hour).padStart(2,'0')}:00 IST</option>`).join('')}</select></label><button class="primary">Save notification settings</button><p id="notification-error" role="alert"></p></form><p class="muted">The app server must remain running for reminders. Each user receives at most one daily reminder per IST date. Sender account: ${n.smtpConfigured?'configured':'not configured'}.</p>${n.mode==='preview'?'<button data-action="notification-preview">Preview today’s reminders</button>':''}</section><section class="panel" style="margin-top:16px"><h2>Email log & previews</h2>${n.outbox.map(job=>`<details class="listrow"><summary>${esc(job.status)} · ${esc(job.to)} · ${esc(job.subject)}</summary><p>${esc(new Date(job.createdAt).toLocaleString('en-IN',{timeZone:'Asia/Kolkata'}))} IST</p><pre style="white-space:pre-wrap">${esc(job.text)}</pre>${job.error?`<p role="alert">${esc(job.error)}</p>`:''}</details>`).join('')||'<p>No notifications yet. Assign an activity to a registered user to create a preview.</p>'}</section>`;
}
document.addEventListener('submit',async event=>{
 if(event.target.id!=='notification-settings')return;
 event.preventDefault();const form=event.target,button=form.querySelector('button');button.disabled=true;
 try{notificationState=await api('/rest/v1/rpc/task_notifications',{method:'POST',body:JSON.stringify({action:'settings',settings:{changes:form.elements.changes.checked,daily:form.elements.daily.checked,hour:Number(form.elements.hour.value)}})});render();notify('Notification settings saved');}
 catch(err){form.querySelector('[role=alert]').textContent=err.message;button.disabled=false;}
});

function renderSetup(){
 $('#app').innerHTML=`<div class="login panel"><div class="eyebrow">MISSION ASTRA · LOCAL SETUP</div><h1>Create administrator</h1><p>Set up the first administrator for this computer. No email will be sent.</p><form id="setup"><label class="field">Admin email<input name="email" type="email" autocomplete="username" required></label><label class="field">Password<input name="password" type="password" autocomplete="new-password" minlength="12" maxlength="128" required></label><label class="field">Confirm password<input name="confirm" type="password" autocomplete="new-password" required></label><button class="primary">Create admin & sign in</button><p id="setuperror" role="alert"></p></form></div>`;
 $('#setup').onsubmit=async e=>{e.preventDefault();const f=e.target, error=$('#setuperror');if(f.elements.password.value!==f.elements.confirm.value){error.textContent='Passwords do not match.';return;}f.querySelector('button').disabled=true;try{session=await api('/setup',{method:'POST',body:JSON.stringify({email:f.elements.email.value,password:f.elements.password.value})});conf.needsSetup=false;sessionStorage.setItem(authKey,JSON.stringify(session));await loadCloud();render();}catch(err){try{error.textContent=JSON.parse(err.message).message;}catch{error.textContent=err.message;}f.querySelector('button').disabled=false;}};
}

async function init(){if(conf.localAuth && !conf.needsSetup){try{session=await api('/auth/v1/token?grant_type=refresh_token',{method:'POST',body:'{}'});sessionStorage.setItem(authKey,JSON.stringify(session));}catch{session=null;sessionStorage.removeItem(authKey);}}if(cloud){try{session=JSON.parse(sessionStorage.getItem(authKey));if(session)await loadCloud()}catch{session=null}}else state=readLocal();if(window.location?.hash==='#users' && canCreateUser())view='Users';render();if(view==='Users')refreshDirectory();setInterval(tick,1000);setInterval(async()=>{if(cloud&&session&&!saving&&!refreshing){const before=JSON.stringify(state)+role+syncError;await loadCloud();if($('#modal').hidden&&!demoLaunch&&before!==JSON.stringify(state)+role+syncError)render()}},15000);window.addEventListener('storage',e=>{if(!cloud&&[key,demoUsersKey,demoRosterKey].includes(e.key)){state=readLocal();if($('#modal').hidden)render()}})}init();
