// Supabase Edge Function. The browser supplies the signed-in administrator's access token.
const headers = {
  'Access-Control-Allow-Origin': 'https://jackbrucelee.github.io',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
  'Content-Type': 'application/json'
};
const reply = (status, message) => new Response(JSON.stringify({message}), {status, headers});

Deno.serve(async request => {
  if (request.method === 'OPTIONS') return new Response(null, {status:204, headers});
  if (request.method !== 'POST') return reply(405, 'Use POST.');
  const token = request.headers.get('Authorization') || '';
  if (!/^Bearer \S+$/i.test(token)) return reply(401, 'Sign in again.');
  const url = Deno.env.get('SUPABASE_URL');
  const anon = Deno.env.get('SUPABASE_ANON_KEY');
  const secret = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !anon || !secret) return reply(503, 'User creation is not configured.');
  try {
    // PostgREST verifies the caller JWT. The database reads the current membership.
    const allowed = await fetch(url + '/rest/v1/rpc/mission_can_create_users', {
      method:'POST', headers:{apikey:anon, Authorization:token, 'Content-Type':'application/json'}, body:'{}'
    });
    if (!allowed.ok) return reply(allowed.status === 401 ? 401 : 503, 'Check the session and user provisioning setup.');
    if (await allowed.json() !== true) return reply(403, 'Only a Mission Astra admin can create users.');
    const input = await request.json().catch(()=>null);
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = input?.password;
    const role = input?.role;
    if (input?.action === 'edit' || input?.action === 'delete') {
      const id = input.id;
      if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))
        return reply(400,'Invalid user.');
      const editing = input.action === 'edit';
      if (editing && (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254 ||
          !['executive','manager','management'].includes(role))) return reply(400,'Enter a valid email and role.');
      const target = await fetch(url + '/rest/v1/rpc/mission_user_directory?id=eq.'+id,{
        method:'POST', headers:{apikey:anon, Authorization:token,'Content-Type':'application/json'}, body:'{}'
      });
      if (!target.ok) return reply(503,'Check the user administration database setup.');
      if (!(await target.json()).some(user=>user.id===id)) return reply(404,'This team user is unavailable.');
      const result = await fetch(url+'/auth/v1/admin/users/'+id,{
        method:editing?'PUT':'DELETE', headers:{apikey:secret,Authorization:'Bearer '+secret,'Content-Type':'application/json'},
        body:editing?JSON.stringify({email,email_confirm:true,app_metadata:{mission_astra_role:role,mission_astra_edit:crypto.randomUUID()}}):undefined
      });
      if (result.ok) return reply(200,editing?'Changes saved.':'User deleted.');
      const detail=await result.json().catch(()=>({}));
      if (['email_exists','user_already_exists'].includes(detail.code)) return reply(409,'This email is already in use.');
      return reply(400,editing?'Could not update this account. Refresh and check the email.':'Could not delete this account. Refresh and check its dependencies.');
    }
    if (input?.action && input.action !== 'create') return reply(400,'Unknown user action.');


    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254 ||
        typeof password !== 'string' || password.length < 12 || new TextEncoder().encode(password).length > 72 ||
        !['executive','manager','management'].includes(role)) return reply(400,'Enter a valid email, role and password (at least 12 characters, at most 72 bytes).');
    const created = await fetch(url + '/auth/v1/admin/users', {
      method:'POST', headers:{apikey:secret, Authorization:'Bearer '+secret, 'Content-Type':'application/json'},
      body:JSON.stringify({email, password, email_confirm:true, app_metadata:{mission_astra_role:role}})
    });
    if (created.ok) return reply(201, 'Login account created.');
    const error = await created.json().catch(()=>({}));
    if (['email_exists','user_already_exists'].includes(error.code)) return reply(409,'This email already has an account. Its existing password and role are unchanged.');
    return reply(created.status === 422 ? 422 : 502, 'Account creation failed. Check the account, password policy and database setup.');
  } catch {
    return reply(503, 'User creation service is unavailable.');
  }
});

