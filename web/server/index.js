import http from 'node:http';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';

const PORT = Number(process.env.PORT || process.env.FANTAHUB_PORT || 3100);
const DATABASE_URL = process.env.FANTAHUB_DATABASE_URL || process.env.DATABASE_URL;
const APP_ORIGIN = process.env.FANTAHUB_APP_ORIGIN || '';
const pool = DATABASE_URL ? new Pool({ connectionString: DATABASE_URL, ssl: process.env.PGSSL === 'require' ? { rejectUnauthorized: false } : undefined, max: 5 }) : null;
const SESSION_DAYS = 14;
const MAX_BODY = 64 * 1024;
const attempts = new Map();

// Inviti: nel database viene conservato solo l'hash del token, mai il link segreto.
async function ensureInviteTable(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.league_invites (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    league_id uuid NOT NULL REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    created_by uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE RESTRICT,
    expires_at timestamptz NOT NULL,
    max_uses integer NOT NULL DEFAULT 50 CHECK(max_uses BETWEEN 1 AND 500),
    uses_count integer NOT NULL DEFAULT 0 CHECK(uses_count >= 0),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`);
  await pool.query('CREATE INDEX IF NOT EXISTS league_invites_league_idx ON fantahub.league_invites(league_id)');
}
async function ensureSubscriptionTables(){
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    scope text NOT NULL CHECK(scope IN ('user','league')),
    user_id uuid REFERENCES fantahub.users(id) ON DELETE CASCADE,
    league_id uuid REFERENCES fantahub.leagues(id) ON DELETE CASCADE,
    plan_code text NOT NULL CHECK(plan_code IN ('individual_premium','league_premium')),
    status text NOT NULL DEFAULT 'inactive' CHECK(status IN ('inactive','active','past_due','cancelled','expired')),
    starts_at timestamptz, ends_at timestamptz, provider text, provider_reference text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((scope='user' AND user_id IS NOT NULL AND league_id IS NULL) OR (scope='league' AND league_id IS NOT NULL AND user_id IS NULL))
  )`);
  await pool.query(`CREATE TABLE IF NOT EXISTS fantahub.plan_features (
    plan_code text NOT NULL CHECK(plan_code IN ('free','individual_premium','league_premium')),
    feature_code text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    PRIMARY KEY(plan_code,feature_code)
  )`);
  await pool.query(`INSERT INTO fantahub.plan_features(plan_code,feature_code,enabled) VALUES
    ('free','league_management',true),('free','basic_rosters',true),('free','basic_standings',true),
    ('individual_premium','advanced_ai',true),('individual_premium','personal_analytics',true),('individual_premium','trade_advisor',true),
    ('league_premium','advanced_ai',true),('league_premium','personal_analytics',true),('league_premium','trade_advisor',true),('league_premium','fantalegends',true),('league_premium','league_reports',true)
    ON CONFLICT(plan_code,feature_code) DO NOTHING`);
}

const send = (res, status, data, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(JSON.stringify(data));
};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const cookie = (token, maxAge) => `fh_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
const readBody = req => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', chunk => { raw += chunk; if (raw.length > MAX_BODY) reject(new Error('BODY_TOO_LARGE')); });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('INVALID_JSON')); } });
  req.on('error', reject);
});
const getToken = req => (req.headers.cookie || '').split(';').map(x => x.trim()).find(x => x.startsWith('fh_session='))?.slice(11);
async function userFor(req) {
  const token = getToken(req);
  if (!token || !pool) return null;
  const result = await pool.query(`SELECT u.id,u.email,u.display_name FROM fantahub.sessions s JOIN fantahub.users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at>now()`, [hash(token)]);
  return result.rows[0] || null;
}
function limited(key, max = 12) {
  const now = Date.now(), old = attempts.get(key);
  if (!old || now - old.start > 10 * 60 * 1000) { attempts.set(key, { start: now, count: 1 }); return false; }
  old.count++; return old.count > max;
}
async function route(req, res) {
  const url = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) { try { const html=await readFile(new URL('../index.html',import.meta.url)); res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-cache','x-content-type-options':'nosniff'}); return res.end(html); } catch { return send(res,500,{error:'Frontend non disponibile.'}); } }
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, service: 'fantahub-api' });
  if (!pool) return send(res, 503, { error: 'Database non configurato. Imposta FANTAHUB_DATABASE_URL.' });
  // Endpoint pubblico di anteprima: non espone rose, email o dati dei partecipanti.
  const invitePreview=url.pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]{32,})$/);
  if(req.method==='GET' && invitePreview){
    const r=await pool.query(`SELECT i.id,i.expires_at,i.max_uses,i.uses_count,l.id AS league_id,l.name,l.season,
      COALESCE((SELECT json_agg(json_build_object('id',t.id,'name',t.name) ORDER BY t.name) FROM fantahub.teams t WHERE t.league_id=l.id),'[]'::json) AS teams
      FROM fantahub.league_invites i JOIN fantahub.leagues l ON l.id=i.league_id
      WHERE i.token_hash=$1 AND i.revoked_at IS NULL AND i.expires_at>now() AND i.uses_count<i.max_uses`,[hash(invitePreview[1])]);
    if(!r.rowCount)return send(res,404,{error:'Questo invito non è valido, è scaduto o è stato revocato.'});
    const x=r.rows[0];return send(res,200,{league:{id:x.league_id,name:x.name,season:x.season,teams:x.teams}});
  }
  if (['POST','PUT','PATCH','DELETE'].includes(req.method) && req.headers.origin) { const expected=APP_ORIGIN || ((req.headers['x-forwarded-proto'] || 'http') + '://' + req.headers.host); if(req.headers.origin !== expected) return send(res, 403, { error: 'Origine non autorizzata.' }); }
  const ip = req.socket.remoteAddress || 'unknown';
  if (req.method === 'POST' && ['/api/register','/api/login'].includes(url.pathname) && limited(ip + url.pathname, 8)) return send(res, 429, { error: 'Troppi tentativi. Riprova tra qualche minuto.' });
  let body = {};
  if (['POST','PUT','PATCH'].includes(req.method)) { try { body = await readBody(req); } catch (e) { return send(res, e.message === 'BODY_TOO_LARGE' ? 413 : 400, { error: e.message === 'BODY_TOO_LARGE' ? 'Richiesta troppo grande.' : 'JSON non valido.' }); } }

  if (req.method === 'POST' && url.pathname === '/api/register') {
    const email = String(body.email || '').trim().toLowerCase(), name = String(body.displayName || '').trim(), password = String(body.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length < 2 || name.length > 60 || password.length < 10 || password.length > 200) return send(res, 400, { error: 'Inserisci email valida, nome (2-60 caratteri) e password di almeno 10 caratteri.' });
    const salt = crypto.randomBytes(16), derived = await new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,(err,key)=>err?reject(err):resolve(key)));
    const passwordHash = `scrypt:${salt.toString('hex')}:${Buffer.from(derived).toString('hex')}`;
    try {
      const result = await pool.query('INSERT INTO fantahub.users(email,password_hash,display_name) VALUES($1,$2,$3) RETURNING id,email,display_name', [email,passwordHash,name]);
      const token = crypto.randomBytes(32).toString('base64url');
      await pool.query('INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval \'14 days\')',[result.rows[0].id,hash(token)]);
      return send(res,201,{user:result.rows[0]},{'set-cookie':cookie(token,SESSION_DAYS*86400)});
    } catch (e) { if(e.code==='23505') return send(res,409,{error:'Questa email è già registrata.'}); throw e; }
  }
  if (req.method === 'POST' && url.pathname === '/api/login') {
    const email=String(body.email||'').trim().toLowerCase(), password=String(body.password||'');
    const result=await pool.query('SELECT id,email,display_name,password_hash FROM fantahub.users WHERE email=$1',[email]);
    const row=result.rows[0]; let valid=false;
    if(row?.password_hash?.startsWith('scrypt:')) { const [,saltHex,keyHex]=row.password_hash.split(':'); const actual=await new Promise((resolve,reject)=>crypto.scrypt(password,Buffer.from(saltHex,'hex'),64,(err,key)=>err?reject(err):resolve(key))); valid=crypto.timingSafeEqual(Buffer.from(keyHex,'hex'),Buffer.from(actual)); }
    if(!valid) return send(res,401,{error:'Email o password non corretti.'});
    const token=crypto.randomBytes(32).toString('base64url');
    await pool.query('INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval \'14 days\')',[row.id,hash(token)]);
    return send(res,200,{user:{id:row.id,email:row.email,display_name:row.display_name}},{'set-cookie':cookie(token,SESSION_DAYS*86400)});
  }
  if (req.method === 'POST' && url.pathname === '/api/logout') {
    const token=getToken(req); if(token) await pool.query('DELETE FROM fantahub.sessions WHERE token_hash=$1',[hash(token)]);
    return send(res,200,{ok:true},{'set-cookie':cookie('',0)});
  }
  const user=await userFor(req);
  if(req.method==='GET' && url.pathname==='/api/me') return user ? send(res,200,{user}) : send(res,401,{error:'Non autenticato.'});
  if(!user) return send(res,401,{error:'Accedi per continuare.'});

  const acceptInvite=url.pathname.match(/^\/api\/invites\/([A-Za-z0-9_-]{32,})\/accept$/);
  if(req.method==='POST' && acceptInvite){
    const client=await pool.connect();
    try{await client.query('BEGIN');
      const r=await client.query(`SELECT id,league_id FROM fantahub.league_invites WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at>now() AND uses_count<max_uses FOR UPDATE`,[hash(acceptInvite[1])]);
      if(!r.rowCount){await client.query('ROLLBACK');return send(res,404,{error:'Invito non valido, scaduto o esaurito.'});}
      const inv=r.rows[0];
      await client.query(`INSERT INTO fantahub.league_members(league_id,user_id,role) VALUES($1,$2,'member') ON CONFLICT(league_id,user_id) DO NOTHING`,[inv.league_id,user.id]);
      await client.query('UPDATE fantahub.league_invites SET uses_count=uses_count+1 WHERE id=$1',[inv.id]);
      await client.query('COMMIT');return send(res,200,{ok:true,league_id:inv.league_id});
    }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
  }

  if(req.method==='GET' && url.pathname==='/api/leagues') {
    const r=await pool.query(`SELECT l.id,l.name,l.season,l.platform,l.created_at,lm.role,(SELECT count(*)::int FROM fantahub.teams t WHERE t.league_id=l.id) AS team_count FROM fantahub.leagues l JOIN fantahub.league_members lm ON lm.league_id=l.id WHERE lm.user_id=$1 ORDER BY l.created_at DESC`,[user.id]);
    return send(res,200,{leagues:r.rows});
  }
  if(req.method==='POST' && url.pathname==='/api/leagues') {
    const name=String(body.name||'').trim(),season=String(body.season||'').trim();
    if(name.length<2||name.length>80||!/^\d{4}\/\d{2}$/.test(season)) return send(res,400,{error:'Nome lega o stagione non validi (es. 2026/27).'});
    const client=await pool.connect(); try { await client.query('BEGIN');
      const l=await client.query('INSERT INTO fantahub.leagues(name,season,owner_id) VALUES($1,$2,$3) RETURNING id,name,season,platform',[name,season,user.id]);
      await client.query('INSERT INTO fantahub.league_members(league_id,user_id,role) VALUES($1,$2,\'owner\')',[l.rows[0].id,user.id]);
      await client.query('COMMIT'); return send(res,201,{league:l.rows[0]});
    } catch(e){await client.query('ROLLBACK');if(e.code==='23505')return send(res,409,{error:'Hai già una lega con questo nome e stagione.'});throw e;}finally{client.release();}
  }
  const importMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/import$/i);
  if(importMatch && req.method==='POST') {
    const leagueId=importMatch[1];
    const member=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(!['owner','admin'].includes(member.rows[0].role))return send(res,403,{error:'Solo il proprietario o un amministratore può importare e aggiornare i dati della lega.'});
    if(body.kind!=='rosters' || !Array.isArray(body.rows) || body.rows.length<1 || body.rows.length>500)return send(res,400,{error:'Importazione rose non valida: massimo 500 righe per volta.'});
    const client=await pool.connect();let saved=0;
    try{await client.query('BEGIN');
      for(const row of body.rows){
        const team=String(row.team||'').trim(),player=String(row.player||'').trim(),role=String(row.role||'').trim().toUpperCase(),price=row.price===''||row.price==null?null:Number(row.price);
        if(!team||!player||!['P','D','C','A'].includes(role)|| (price!==null && (!Number.isFinite(price)||price<0||price>100000)))continue;
        const tr=await client.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) ON CONFLICT(league_id,name) DO UPDATE SET name=EXCLUDED.name RETURNING id',[leagueId,team]);
        await client.query('INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price) VALUES($1,$2,$3,$4) ON CONFLICT(team_id,player_name) DO UPDATE SET role=EXCLUDED.role,purchase_price=EXCLUDED.purchase_price',[tr.rows[0].id,player,role,price]);
        saved++;
      }
      if(!saved)throw new Error('Nessuna riga valida. Servono squadra, giocatore e ruolo P/D/C/A.');
      await client.query("INSERT INTO fantahub.imports(league_id,user_id,kind,status,row_count) VALUES($1,$2,'rosters','completed',$3)",[leagueId,user.id,saved]);
      await client.query('COMMIT');return send(res,200,{ok:true,saved});
    }catch(e){await client.query('ROLLBACK');return send(res,400,{error:e.message||'Importazione non riuscita.'});}finally{client.release();}
  }
  const rosterMatch=url.pathname.match(/^\/api\/teams\/([0-9a-f-]+)\/roster$/i);
  if(rosterMatch && req.method==='GET'){
    const teamId=rosterMatch[1];
    const r=await pool.query(`SELECT re.player_name,re.role,re.purchase_price,t.name AS team_name FROM fantahub.roster_entries re JOIN fantahub.teams t ON t.id=re.team_id JOIN fantahub.league_members lm ON lm.league_id=t.league_id WHERE re.team_id=$1 AND lm.user_id=$2 ORDER BY CASE re.role WHEN 'P' THEN 1 WHEN 'D' THEN 2 WHEN 'C' THEN 3 ELSE 4 END,re.player_name`,[teamId,user.id]);
    if(!r.rowCount)return send(res,404,{error:'Rosa non trovata o vuota.'});return send(res,200,{players:r.rows});
  }
  const teamsMatch=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/teams$/i);
  if(teamsMatch) {
    const leagueId=teamsMatch[1];
    const member=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);
    if(!member.rowCount)return send(res,404,{error:'Lega non trovata.'});
    if(req.method==='GET') {const r=await pool.query(`SELECT t.id,t.name,count(tm.user_id)::int AS coaches, bool_or(tm.user_id=$2) AS selected_by_me FROM fantahub.teams t LEFT JOIN fantahub.team_memberships tm ON tm.team_id=t.id WHERE t.league_id=$1 GROUP BY t.id ORDER BY t.name`,[leagueId,user.id]);return send(res,200,{teams:r.rows});}
    if(req.method==='POST') {const role=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!['owner','admin'].includes(role.rows[0]?.role))return send(res,403,{error:'Solo un amministratore può creare o modificare le squadre.'});const name=String(body.name||'').trim();if(name.length<2||name.length>80)return send(res,400,{error:'Nome squadra non valido.'});try{const r=await pool.query('INSERT INTO fantahub.teams(league_id,name) VALUES($1,$2) RETURNING id,name',[leagueId,name]);await pool.query('INSERT INTO fantahub.team_memberships(team_id,user_id) VALUES($1,$2)',[r.rows[0].id,user.id]);return send(res,201,{team:r.rows[0]});}catch(e){if(e.code==='23505')return send(res,409,{error:'Squadra già presente in questa lega.'});throw e;}}
  }
  const inviteList=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/invites$/i);
  if(inviteList){const leagueId=inviteList[1];const role=await pool.query('SELECT role FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!role.rowCount)return send(res,404,{error:'Lega non trovata.'});if(!['owner','admin'].includes(role.rows[0].role))return send(res,403,{error:'Solo gli amministratori possono gestire gli inviti.'});
    if(req.method==='GET'){const r=await pool.query(`SELECT id,expires_at,max_uses,uses_count,revoked_at,created_at FROM fantahub.league_invites WHERE league_id=$1 ORDER BY created_at DESC`,[leagueId]);return send(res,200,{invites:r.rows});}
    if(req.method==='POST'){const days=Math.min(90,Math.max(1,Number(body.days)||14)),maxUses=Math.min(500,Math.max(1,Number(body.maxUses)||50));const token=crypto.randomBytes(32).toString('base64url');const r=await pool.query(`INSERT INTO fantahub.league_invites(league_id,token_hash,created_by,expires_at,max_uses) VALUES($1,$2,$3,now()+($4::text||' days')::interval,$5) RETURNING id,expires_at,max_uses`,[leagueId,hash(token),user.id,days,maxUses]);return send(res,201,{invite:{...r.rows[0],token}});}
  }
  const revokeInvite=url.pathname.match(/^\/api\/invites\/([0-9a-f-]+)$/i);
  if(req.method==='DELETE' && revokeInvite){const r=await pool.query(`UPDATE fantahub.league_invites i SET revoked_at=now() FROM fantahub.league_members lm WHERE i.id=$1 AND lm.league_id=i.league_id AND lm.user_id=$2 AND lm.role IN ('owner','admin') RETURNING i.id`,[revokeInvite[1],user.id]);if(!r.rowCount)return send(res,404,{error:'Invito non trovato o permessi insufficienti.'});return send(res,200,{ok:true});}
  const joinTeam=url.pathname.match(/^\/api\/leagues\/([0-9a-f-]+)\/join-team$/i);
  if(req.method==='POST' && joinTeam){const leagueId=joinTeam[1],teamId=String(body.teamId||'');const m=await pool.query('SELECT 1 FROM fantahub.league_members WHERE league_id=$1 AND user_id=$2',[leagueId,user.id]);if(!m.rowCount)return send(res,403,{error:'Non fai parte di questa lega.'});const t=await pool.query('SELECT id FROM fantahub.teams WHERE id=$1 AND league_id=$2',[teamId,leagueId]);if(!t.rowCount)return send(res,404,{error:'Squadra non valida per questa lega.'});const c=await pool.connect();try{await c.query('BEGIN');await c.query('DELETE FROM fantahub.team_memberships tm USING fantahub.teams t WHERE tm.team_id=t.id AND t.league_id=$1 AND tm.user_id=$2',[leagueId,user.id]);await c.query('INSERT INTO fantahub.team_memberships(team_id,user_id) VALUES($1,$2)',[teamId,user.id]);await c.query('COMMIT');return send(res,200,{ok:true,team_id:teamId});}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}}
  return send(res,404,{error:'Endpoint non trovato.'});
}
const server=http.createServer((req,res)=>{route(req,res).catch(err=>{console.error('FantaHub API error',err);send(res,500,{error:'Errore interno del server.'});});});
if(pool){Promise.all([ensureInviteTable(),ensureSubscriptionTables()]).then(()=>server.listen(PORT,()=>console.log(`FantaHub API in ascolto sulla porta ${PORT}`))).catch(err=>{console.error('Inizializzazione database non riuscita',err);process.exit(1);});}else{server.listen(PORT,()=>console.log(`FantaHub API in ascolto sulla porta ${PORT}`));}
process.on('SIGTERM',async()=>{server.close();if(pool)await pool.end();});
