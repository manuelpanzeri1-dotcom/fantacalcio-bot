import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { Pool } from 'pg';

const databaseUrl=process.env.FANTAHUB_TEST_DATABASE_URL||'postgres://postgres:postgres@127.0.0.1:5432/fantahub_test';
const port=Number(process.env.FANTAHUB_TEST_PORT||3210);
const origin='http://127.0.0.1:'+port;
const db=new Pool({connectionString:databaseUrl});
let server;
let serverError='';
let cookie='';
let lastSetCookie='';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function request(path,{method='GET',body,originHeader=true,originValue=origin}={}){
  const headers={};
  if(cookie)headers.cookie=cookie;
  if(body!==undefined){headers['content-type']='application/json';}
  if(originHeader&&method!=='GET')headers.origin=originValue;
  const response=await fetch(origin+path,{method,headers,body:body===undefined?undefined:JSON.stringify(body)});
  const setCookie=response.headers.get('set-cookie');
  lastSetCookie=setCookie||'';
  if(setCookie)cookie=setCookie.split(';')[0];
  const data=await response.json().catch(()=>({}));
  return {status:response.status,data};
}
async function ok(path,options){
  const result=await request(path,options);
  if(result.status<200||result.status>=300){await sleep(100);throw new Error(methodError(path,result));}
  return result.data;
}
function methodError(path,result){return path+' returned '+result.status+': '+JSON.stringify(result.data)+(serverError?'\nServer log: '+serverError:'');}

try{
  await db.query('DROP SCHEMA IF EXISTS fantahub CASCADE');
  await db.query(await readFile(new URL('./schema.sql',import.meta.url),'utf8'));
  // Simulate an existing Render database created before market profit columns were introduced.
  await db.query('ALTER TABLE fantahub.transactions DROP COLUMN IF EXISTS purchase_price_at_sale, DROP COLUMN IF EXISTS profit');
  // Simulate the earlier preview schema: season fixtures exist but have no home/away flag yet.
  await db.query(`CREATE TABLE fantahub.legends_world_fixtures(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    season integer NOT NULL,
    matchday integer NOT NULL CHECK(matchday BETWEEN 1 AND 36),
    opponent_name text NOT NULL,
    opponent_power integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,season,matchday)
  )`);
  await db.query(`CREATE TABLE fantahub.legends_world_matches(
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES fantahub.users(id) ON DELETE CASCADE,
    season integer NOT NULL,
    matchday integer NOT NULL,
    opponent_name text NOT NULL,
    own_power integer NOT NULL,
    opponent_power integer NOT NULL,
    home_score integer NOT NULL,
    away_score integer NOT NULL,
    outcome text NOT NULL CHECK(outcome IN ('W','D','L')),
    coins_delta integer NOT NULL,
    reputation_delta integer NOT NULL,
    played_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(user_id,season,matchday)
  )`);
  server=spawn(process.execPath,['web/server/index.js'],{
    cwd:process.cwd(),
    env:{...process.env,FANTAHUB_DATABASE_URL:databaseUrl,PORT:String(port),NODE_ENV:'production',FANTAHUB_APP_ORIGIN:origin+'/',FANTAHUB_LEGENDS_SCHEDULER_TOKEN:'scheduler-integration-secret-0123456789-abcdefghijk',FANTAHUB_FREE_LAUNCH:'true',FANTAHUB_ADMIN_EMAILS:'promo-admin@example.test',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'whsec_integration',OPENAI_API_KEY:'',MAILJET_API_KEY:'',MAILJET_SECRET_KEY:'',RESEND_API_KEY:'',FANTAHUB_EMAIL_FROM:'',FANTAHUB_INDIVIDUAL_PRICE_CENTS:'299',FANTAHUB_LEAGUE_PRICE_PER_PARTICIPANT_CENTS:'100',FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS:'149',API_FOOTBALL_KEY:''},
    stdio:['ignore','pipe','pipe']
  });
  let ready=false;
  server.stderr.on('data',chunk=>{serverError+=chunk.toString();});
  server.stdout.on('data',chunk=>{serverError+=chunk.toString();});
  for(let i=0;i<80;i++){
    if(server.exitCode!==null)throw new Error('FantaHub server exited early: '+serverError);
    try{const r=await fetch(origin+'/api/health');if(r.status===200){ready=true;break;}}catch{}
    await sleep(250);
  }
  assert.ok(ready,'Server did not become healthy: '+serverError);
  const schedulerDenied=await fetch(origin+'/api/internal/legends/scheduler',{method:'POST',headers:{authorization:'Bearer incorrect-scheduler-secret'}});
  assert.equal(schedulerDenied.status,404,'The internal Legends scheduler must not disclose itself to callers without the exact secret');
  const schedulerRun=await fetch(origin+'/api/internal/legends/scheduler',{method:'POST',headers:{authorization:'Bearer scheduler-integration-secret-0123456789-abcdefghijk'}});
  assert.equal(schedulerRun.status,200,'A valid scheduler secret must authorize an empty safe run');
  const schedulerResult=await schedulerRun.json();
  assert.equal(schedulerResult.processed,0,'A scheduler run with no created manager clubs must be a successful no-op');
  assert.equal(schedulerResult.failed,0,'An empty scheduler run must not report failures');
  const schedulerRunAgain=await fetch(origin+'/api/internal/legends/scheduler',{method:'POST',headers:{authorization:'Bearer scheduler-integration-secret-0123456789-abcdefghijk'}});
  assert.equal(schedulerRunAgain.status,200,'The PostgreSQL scheduler lock must be released after a successful run');
  const publicPage=await fetch(origin+'/');
  assert.equal(publicPage.status,200,'The real FantaHub application must be served from the root');
  assert.equal(publicPage.headers.get('x-frame-options'),'DENY','The application must refuse third-party iframe embedding');
  assert.equal(publicPage.headers.get('x-content-type-options'),'nosniff','The application must set nosniff');
  assert.equal(publicPage.headers.get('referrer-policy'),'strict-origin-when-cross-origin','The application must apply a restrictive referrer policy');
  assert.ok(publicPage.headers.get('strict-transport-security')?.includes('max-age=31536000'),'Production pages must use HSTS');
  assert.ok(publicPage.headers.get('permissions-policy')?.includes('camera=()')&&publicPage.headers.get('permissions-policy')?.includes('microphone=()'),'The application must disable unused sensitive browser permissions');
  const publicHtml=await publicPage.text();
  const csp=publicPage.headers.get('content-security-policy')||'';
  const nonceMatch=csp.match(/'nonce-([^']+)'/);
  assert.ok(csp.includes("frame-ancestors 'none'")&&csp.includes('https://cdn.jsdelivr.net'),'The application CSP must prevent framing and explicitly allow only the required XLSX script CDN');
  assert.ok(nonceMatch&&!csp.includes("script-src 'self' 'unsafe-inline'"),'Inline application scripts must be authorized with a per-response nonce instead of unsafe-inline');
  assert.ok(publicHtml.includes('nonce="'+nonceMatch[1]+'"'),'The served HTML must carry the exact nonce used in its CSP');
  assert.ok(!/\son[a-z]+=["']/i.test(publicHtml),'The application must not rely on inline HTML event handlers');
  const secureApi=await fetch(origin+'/api/me');
  assert.equal(secureApi.headers.get('x-frame-options'),'DENY','API responses must share the security headers');
  const readinessResponse=await fetch(origin+'/api/health/ready');
  assert.equal(readinessResponse.status,200,'The deployment readiness endpoint must report a connected database and initialized schema');
  const readiness=await readinessResponse.json();
  assert.equal(readiness.database,'connected');
  assert.equal(readiness.schema,'ready');
  assert.deepEqual(readiness.missingTables||[],[],'The deployment readiness check must verify all required FantaHub and Legends tables');
  assert.deepEqual(readiness.missingColumns||[],[],'The deployment readiness check must verify required migrated columns');
  assert.equal(readiness.publicOriginConfigured,true,'The normalized public origin must be recognized as configured');
  assert.equal(readiness.launchMode,true,'The readiness endpoint must report the active free-launch mode');
  assert.equal(readiness.billingEnabled,false,'Checkout must remain disabled while the free launch is active and legal details are absent');
  assert.equal(readiness.emailConfigured,false,'The readiness endpoint must report unavailable email delivery without exposing secrets');
  assert.equal(readiness.aiConfigured,false,'The readiness endpoint must report unavailable AI configuration without exposing secrets');
  assert.ok(!JSON.stringify(readiness).includes('STRIPE_SECRET_KEY')&&!JSON.stringify(readiness).includes('API_KEY'),'The public readiness endpoint must not disclose secret names or values');
  const fixtureHomeMigration=await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='fantahub' AND table_name='legends_world_fixtures' AND column_name='is_home'");
  assert.equal(fixtureHomeMigration.rowCount,1,'Startup must migrate earlier shared fixture tables to include the home and away flag');
  const matchHomeMigration=await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema='fantahub' AND table_name='legends_world_matches' AND column_name='is_home'");
  assert.equal(matchHomeMigration.rowCount,1,'Startup must migrate earlier match history to include the home and away flag');
  const portraitColumns=await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='fantahub' AND table_name='roster_entries' AND column_name=ANY($1::text[])",[['photo_url','photo_credit','photo_license','photo_source_url','photo_checked_at','photo_attempts']]);
  assert.equal(portraitColumns.rowCount,6,'Roster entries must store licensed portrait URL, author, license, source, and lookup status');
  const availabilityTable=await db.query("SELECT 1 FROM information_schema.tables WHERE table_schema='fantahub' AND table_name='player_availability'");
  assert.equal(availabilityTable.rowCount,1,'Player availability must be stored per league with an expiry');
  const unsafePhotoUnauthenticated=await fetch(origin+'/api/player-photo?url='+encodeURIComponent('https://example.com/not-a-player-photo.jpg'));
  assert.equal(unsafePhotoUnauthenticated.status,401,'The image proxy must require an authenticated league session');
  const prototypeResponse=await fetch(origin+'/prototype');
  assert.equal(prototypeResponse.status,404,'The legacy demo prototype must not be publicly accessible in production');
  const prototypeJsResponse=await fetch(origin+'/prototype/prototype.js');
  assert.equal(prototypeJsResponse.status,404,'Legacy prototype JavaScript must not be served in production');
  const prototypeCssResponse=await fetch(origin+'/prototype/prototype.css');
  assert.equal(prototypeCssResponse.status,404,'Legacy prototype CSS must not be served in production');
  const pageResponse=await fetch(origin+'/');
  assert.equal(pageResponse.status,200,'Frontend must load');
  const pageHtml=await pageResponse.text();
  const cssResponse=await fetch(origin+'/command-center.css');
  assert.equal(cssResponse.status,200,'The main design stylesheet must load');
  const cssText=await cssResponse.text();
  assert.ok(cssText.includes('FantaHub Matchday Club v2')&&cssText.includes('.nav:before')&&cssText.includes('.page-head{position:relative'),'The new Matchday Club application shell must replace the old layout on desktop and mobile');
  assert.ok(pageHtml.includes('/command-center.js')&&pageHtml.includes('/command-center.css'),'Frontend must include the Command Center assets');
  assert.ok(pageHtml.includes('function organizePageSections(){')&&!pageHtml.includes('button.dataset.fhTab=String(index)'),'Pages must not invent numbered section tabs; content stays in natural reading order');
  assert.ok(pageHtml.includes('fantahub-design-system-v3')&&pageHtml.includes('--fh-ink:#f4f7fc')&&pageHtml.includes('#page-content .card'),'The unified Matchday Club design system must enforce readable contrast across app surfaces');
  assert.ok(!pageHtml.includes('01 / OVERVIEW')&&!pageHtml.includes('02 / MATCH CENTER')&&!pageHtml.includes("'Sezione '+(index+1)"),'Dashboard headings must use meaningful Italian labels, never arbitrary section numbers');
  assert.ok(pageHtml.includes('mobile-more-menu')&&pageHtml.includes('mobile-more-toggle'),'Mobile navigation must stay compact and expose secondary pages through More');
  assert.ok(pageHtml.includes('aria-controls="mobile-more-menu"')&&pageHtml.includes('id="fantahub-design-system-v3"'),'The mobile More menu must use an independent overlay and the unified design system must load');
  assert.ok(pageHtml.includes('runNewsCheck(true)')&&pageHtml.includes('availabilityRowsHtml')&&pageHtml.includes('Ultimo controllo:'),'Player news must refresh automatically on the lineup page and show source-backed availability records');
  assert.ok(pageHtml.includes('lm-hero')&&pageHtml.includes('mercato virtuale')&&pageHtml.includes('Non legge né modifica rose'),'Legends must explain the independent virtual universe and its manager loop');
  assert.ok(pageHtml.includes('maximumFractionDigits:0'),'User-facing numeric formatting must not show unnecessary decimal digits');
  const serverSource=await readFile(new URL('./index.js',import.meta.url),'utf8');
  assert.ok(serverSource.includes("individual: Number(process.env.FANTAHUB_INDIVIDUAL_PRICE_CENTS || 0)")&&serverSource.includes("leaguePerParticipant: Number(process.env.FANTAHUB_LEAGUE_PRICE_PER_PARTICIPANT_CENTS || 0)")&&serverSource.includes("completePerParticipant: Number(process.env.FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS || 0)"),'Subscription prices must remain unset instead of silently inventing defaults');
  assert.ok(serverSource.includes("'line_items[0][quantity]':String(quantity)")&&serverSource.includes("minimumUnitAmount=plan==='individual_premium'?50:100"),'Stripe must bill league and Pro by participant quantity with a one-euro participant minimum');
  assert.ok(serverSource.includes('a-z0-9.-')&&!serverSource.includes('!/^https:\\\\/\\\\/\\\\//i.test(info.thumburl)'),'Wikimedia portrait URLs must accept normal HTTPS hosts rather than requiring a malformed triple slash');
  assert.ok(serverSource.includes("const APP_ORIGIN = String(process.env.FANTAHUB_APP_ORIGIN || '').replace(")&&serverSource.includes('const appOrigin = () => String('),'The configured public origin must be normalized before it is used for CSRF checks and email links');
  assert.ok(serverSource.includes('if(tokens.length<1)return null;')&&serverSource.includes('commons_photo_retry_v2')&&serverSource.includes('commons_photo_retry_v3'),'Single-name players must be eligible for portrait lookup and old failed attempts must be retried after the fix');
  assert.ok(serverSource.includes('convocazione OR squalifica')&&serverSource.includes("return 'available'")&&serverSource.includes('The newest clear report wins')&&serverSource.includes('LIMIT 100'),'Free player intelligence must check call-ups and recovery signals, cover larger rosters, and let newer evidence supersede stale reports');
  assert.ok(pageHtml.includes('Listone della stagione corrente aggiornato')&&pageHtml.includes('controlla automaticamente notizie')&&pageHtml.includes('fmt(p.score)'),'The lineup must disclose data freshness and explain how player availability is verified');
  assert.ok(serverSource.includes("description:field('description')")&&serverSource.includes('surnameAndClubMatch'),'Player-news matching must use RSS descriptions and team context, not only exact player-name headlines');
  assert.ok(serverSource.includes("photo_checked_at<now()-interval '1 day'"),'Players without a portrait must become eligible for a later licensed-photo retry');
  assert.ok(pageHtml.includes('player-availability/news-sync')&&pageHtml.includes('availability-news-sync'),'Lineup must automatically check recent public news without requiring manual player status entry');
  assert.ok(pageHtml.includes('player-availability')&&pageHtml.includes('availability-form')&&pageHtml.includes('NON SCHIERABILI')&&pageHtml.includes('availability-sync')&&pageHtml.includes('Non verificati, non schierati')&&pageHtml.includes('required placeholder="Es. comunicato club, fonte ufficiale"'),'Lineup must provide an availability editor and clearly separate unavailable players');
  assert.ok(pageHtml.includes('Listone calciatori (CSV standard)')&&pageHtml.includes('readImportWorkbook')&&pageHtml.includes('csvDelimiter'),'Frontend must import standard CSV listone files with delimiter detection');
  assert.ok(pageHtml.includes('data-page=\"listone\"')&&pageHtml.includes('player-catalog'),'Frontend must expose the seasonal player catalog page');
  assert.ok(pageHtml.includes('data-page=\"formation\"')&&pageHtml.includes('loadRecommendedLineupPage'),'Frontend must expose named-player lineup builder');
  assert.ok(pageHtml.includes('function dataProvenance(status)')&&pageHtml.includes('Nessuna importazione registrata')&&pageHtml.includes('/data-status'),'The frontend must display the real import source and timestamp without implying automatic Leghe sync');
  assert.ok(pageHtml.includes('result.verificationSent')&&pageHtml.includes('Impostazioni → Verifica email')&&pageHtml.includes('Conferma l’indirizzo'),'Registration must tell users whether a verification email was sent and where to retry');
  assert.ok(pageHtml.includes("if(selectedLeague&&page!=='legends')")&&pageHtml.includes("host.querySelector('.fh-data-provenance')"),'Every page bound to a real league must show provenance once, while Legends stays independent');
  assert.ok(pageHtml.includes('const previewFields={')&&pageHtml.includes('Esempi delle prime')&&pageHtml.includes('Controlla tipo, contenuto e valori prima di confermare'),'The import confirmation must show actual sample rows and key fields, not just file row counts');
  assert.ok(pageHtml.includes('data-page=\"opponent\"')&&pageHtml.includes('loadOpponentStudyPage'),'Frontend must expose opponent scouting');
  assert.ok(pageHtml.includes('XI TITOLARE · NOMI ESATTI')&&pageHtml.includes('Undici selezionati per valore'),'Lineup page must show an explicit list of the exact starters');
  assert.ok(pageHtml.includes('lm-roster-grid')&&pageHtml.includes('lm-market-grid')&&pageHtml.includes('data-lm-buy'),'Legends must expose its own virtual squad and transfer market');
  assert.ok(pageHtml.includes('CAMPIONATO')&&pageHtml.includes('INTELLIGENCE'),'Desktop navigation must have the original Matchday Club sections');
  assert.ok(pageHtml.includes('Studio avversario')&&pageHtml.includes('Rosa avversaria'),'Opponent study must show the opponent player roster');
  assert.ok(pageHtml.includes('Legends Manager')&&pageHtml.includes('/api/legends/world')&&pageHtml.includes('lm-facility-grid'),'Legends must be a persistent independent manager game');
  assert.ok(pageHtml.includes('class="lm-separation"')&&pageHtml.includes('Non legge né modifica'),'Legends must clearly separate the manager universe from fantasy league data');
  assert.ok(pageHtml.includes('fh-report-section')&&pageHtml.includes('result.sections'),'Premium reports must render detailed sections');
  assert.ok(pageHtml.includes('id="fantahub-design-system-v3"')&&pageHtml.includes('--fh-ink:#f4f7fc'),'Frontend must load one unified high-contrast design system');
  assert.ok(pageHtml.includes('#page-content .team-brand-info>strong')&&pageHtml.includes('#page-content .roster-player-main strong'),'Team names and roster names must use the unified readable text palette');
  assert.ok(pageHtml.includes('contrastInk=hex=>'),'Custom team badge text must calculate a readable foreground color');
  assert.ok(pageHtml.includes('#page-content .team-brand-info>strong'),'Team identity labels must have explicit high-contrast styling');
  assert.ok(pageHtml.includes('.roster-player-main strong')&&pageHtml.includes('.calendar-round-head :is(h2,strong,span)'),'Roster and match-center labels must have explicit high-contrast styling');
  assert.ok(pageHtml.includes('id="fantahub-design-system-v3"'),'The single final palette must load after the retained component styles');
  assert.ok(pageHtml.includes('lm-player-role')&&pageHtml.includes('lm-player-rating'),'Legends must render clear role and player ratings in its virtual roster');
  assert.ok(pageHtml.includes('id="lm-train"')&&pageHtml.includes('id="lm-training-player"')&&pageHtml.includes('id="lm-match"')&&pageHtml.includes('data-lm-upgrade'),'Legends must expose player-targeted development, matches and club upgrades');
  assert.ok(pageHtml.includes('id="fantahub-my-season"')&&pageHtml.includes('my-season-grid'),'Dashboard must prioritize personal match statistics');
  assert.ok(pageHtml.includes('VITTORIE PERSONALI')&&pageHtml.includes('PERCENTUALE VITTORIE')&&pageHtml.includes('GOL FATTI'),'Dashboard KPI cards must show the signed-in team performance, not league totals');
  assert.ok(pageHtml.includes('#page-content select option'),'Native dropdown options must use readable dark contrast');
  assert.ok(pageHtml.includes('FANTAHUB / MATCHDAY CLUB. One design system, one contrast rule.'),'New FantaHub identity must be a single consolidated design system');

  assert.ok(pageHtml.includes('id="fantahub-product-polish"')&&pageHtml.includes(':focus-visible'),'The final product layer must include accessible focus states and consistent interactions');
  assert.ok(pageHtml.includes('id="fantahub-my-season"')&&pageHtml.includes('my-season-grid'),'Dashboard must foreground the signed-in manager personal season statistics');
  assert.ok(pageHtml.includes('data-lm-sell')&&pageHtml.includes('data-lm-buy')&&pageHtml.includes('id="lm-match"'),'Legends must support transfers and daily match actions');
  assert.ok(pageHtml.includes('lm-facility-grid')&&pageHtml.includes('lm-activity'),'Legends must include upgradeable facilities and a persistent activity feed');
  assert.ok(pageHtml.includes('id="lm-recover"')&&pageHtml.includes('id="lm-academy"')&&pageHtml.includes('ACCADEMIA')&&pageHtml.includes('CENTRO MEDICO')&&pageHtml.includes('lm-injury')&&pageHtml.includes('data-lm-rehab')&&pageHtml.includes('data-lm-early-return')&&pageHtml.includes('id="lm-prevention"'),'Legends must expose diagnosis, rehabilitation, early-return risk and prevention controls');
  assert.ok(pageHtml.includes('const preventionCost=Math.max(35,90-Number(p.medical_level||1)*5)')&&pageHtml.includes("id=\"lm-prevention\">Attiva · '+preventionCost+' monete"),'The prevention button must display the exact medical-level-adjusted cost charged by the API');
  assert.ok(pageHtml.includes('Coppa Legends')&&pageHtml.includes('data-lm-cup'),'Legends must expose the shared divisional cup interface');
  assert.ok(pageHtml.includes('Coppa Primavera')&&pageHtml.includes('data-lm-youth-cup')&&pageHtml.includes("action:'youth_cup'"),'Legends must expose the shared under-22 knockout competition');
  assert.ok(pageHtml.includes('Supercoppa')&&pageHtml.includes('data-lm-supercup')&&pageHtml.includes("action:'supercup'"),'Legends must expose the final between the divisional and cup champions');
  assert.ok(pageHtml.includes('Torneo Estivo')&&pageHtml.includes('data-lm-summer-tournament')&&pageHtml.includes("action:'summer_tournament'"),'Legends must expose the shared summer round-robin tournament');
  assert.ok(pageHtml.includes('division_rank')&&pageHtml.includes('division_size')&&pageHtml.includes('Zona promozione')&&pageHtml.includes('Zona retrocessione'),'The division table must show shared promotion and relegation places');
  assert.ok(pageHtml.includes('Sfide tra manager')&&pageHtml.includes('data-lm-challenge')&&pageHtml.includes('data-lm-accept'),'Legends must expose the multiplayer challenge inbox and leaderboard actions');
  assert.ok(pageHtml.includes('STAFF TECNICO')&&pageHtml.includes('data-lm-hire'),'Legends must expose recruitable staff with gameplay effects');
  assert.ok(pageHtml.includes('Stagioni concluse')&&pageHtml.includes('seasonRows')&&pageHtml.includes('match_type===\'challenge\''),'Legends must show season history and distinguish PvP matches from league fixtures');
  assert.ok(pageHtml.includes('CLASSIFICA DIVISIONE')&&pageHtml.includes('divisionRows'),'Legends must show standings for the manager division');
  assert.ok(pageHtml.includes('CALENDARIO STAGIONE')&&pageHtml.includes('fixtureRows')&&pageHtml.includes('lm-next-fixture'),'Legends must show the persistent 36-round fixture calendar');
  assert.ok(pageHtml.includes('Calendario completo')&&pageHtml.includes('Da giocare')&&pageHtml.includes("x.played?' · '+Number(x.home_score)+'-'+Number(x.away_score)"),'Legends must display every round with a saved status and result');
  assert.ok(pageHtml.includes('Nessuna scadenza fissa')&&pageHtml.includes('giornata resta da recuperare'),'The calendar must explain flexible fixture windows and recoverable missed sessions');
  assert.ok(pageHtml.includes('fantahub-design-system-v3')&&pageHtml.includes('select option'),'Native dropdown options must use the unified readable dark contrast');
  assert.ok(pageHtml.includes('/api/legends/world')&&pageHtml.includes('lm-wallet')&&pageHtml.includes('lm-activity'),'Legends must render saved independent manager resources and its activity feed');
  assert.ok(pageHtml.includes('loansCount')&&pageHtml.includes('loanTo'),'Excel import must preserve loan assignments instead of discarding them');
  assert.ok(pageHtml.includes('autoLoansCount')&&pageHtml.includes('borrowers.length===1'),'Excel import must reconstruct unambiguous duplicate zero-cost loan copies');
  assert.ok(pageHtml.includes('cellStyles:true')&&pageHtml.includes('importRoleFromCell'),'Roster imports must read source role colors instead of relying only on row position');
  const commandResponse=await fetch(origin+'/command-center.js');
  assert.equal(commandResponse.status,200,'Command Center JavaScript asset must be served');
  const commandSource=await commandResponse.text();
  assert.ok(commandSource.includes('roster-photo-sync')&&commandSource.includes('/player-images/sync'),'Admin photo lookup UI must be present');
  assert.ok(commandSource.includes('playerPhotoCredit'),'Portrait source credits must be rendered');
  assert.ok(commandSource.includes('loadRadarPage')&&commandSource.includes('loadRoster'),'Command Center must expose the new pages');
  assert.ok(commandSource.includes('function playerPortrait(player)')&&commandSource.includes('player-portrait'),'Every roster player must receive a role-coded illustrated portrait');
  assert.ok(commandSource.includes('photo_url')&&commandSource.includes('photoUrl'),'Roster cards and editor must support real player image URLs with a fallback');
  assert.doesNotThrow(()=>new vm.Script(commandSource),'Command Center JavaScript must be syntactically valid');
  const styleResponse=await fetch(origin+'/command-center.css');
  assert.equal(styleResponse.status,200,'Command Center stylesheet must be served');
  const styleSource=await styleResponse.text();
  assert.ok(styleSource.includes('.radar-hero'),'Command Center stylesheet must include FantaRadar styles');
  assert.ok(styleSource.includes('.player-portrait')&&styleSource.includes('.legend-mission-state'),'Styles must include player portrait and Legends challenge polish');
  assert.ok(styleSource.includes('select option')&&styleSource.includes('color-scheme:dark'),'Dropdown options must remain legible on native select menus');
  const fh2CssResponse=await fetch(origin+'/fantahub-2.css');
  assert.equal(fh2CssResponse.status,200,'FantaHub 2 visual system must be served as a real asset');
  const fh2Css=await fh2CssResponse.text();
  assert.ok(fh2Css.includes('.lm-hero')&&fh2Css.includes('--accent:#ff7a28'),'The orange design system and independent Legends interface must be served');
  const themeScriptResponse=await fetch(origin+'/fantahub-theme.js');
  assert.equal(themeScriptResponse.status,200,'The light/dark theme controller must be served');
  const themeScript=await themeScriptResponse.text();
  assert.ok(themeScript.includes('localStorage.setItem')&&pageHtml.includes('id="theme-toggle"'),'Theme choice must persist and have a working navigation control');
  assert.ok(pageHtml.indexOf('href="/fantahub-2.css"')>pageHtml.lastIndexOf('</style>'),'The new visual system must load after legacy inline styles');

  const health=await ok('/api/health');
  assert.equal(health.database,'connected');
  const marketColumns=await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='fantahub' AND table_name='transactions' AND column_name IN ('purchase_price_at_sale','profit')");
  assert.deepEqual(marketColumns.rows.map(row=>row.column_name).sort(),['profit','purchase_price_at_sale'],'Startup must migrate legacy transaction columns before serving requests');
  const invalidResetEmail=await request('/api/account/password-reset',{method:'POST',body:{email:'not-an-email'}});
  assert.equal(invalidResetEmail.status,400,'Password reset must validate email syntax before checking provider availability');
  const resetUnavailable=await request('/api/account/password-reset',{method:'POST',body:{email:'nobody@example.test'}});
  assert.equal(resetUnavailable.status,503,'Password reset must not pretend to send email without a provider');
  const verificationUnavailable=await request('/api/account/verification',{method:'POST',body:{}});
  assert.equal(verificationUnavailable.status,401,'Email verification resend must reject unauthenticated requests before contacting an email provider');
  const invalidWebhook=await request('/api/webhooks/stripe',{method:'POST',body:{id:'evt_invalid',type:'customer.subscription.updated'}});
  assert.equal(invalidWebhook.status,400,'Stripe webhook signatures must be verified');


  const unauthenticatedVerify=await request('/api/account/verification',{method:'POST',body:{}});
  assert.equal(unauthenticatedVerify.status,401,'Email verification resend must require an authenticated account');
  const testEmail='promo-admin@example.test';
  const account=await ok('/api/register',{method:'POST',body:{email:testEmail,displayName:'Test Coach',password:'test-password-123'}});
  assert.ok(lastSetCookie.includes('HttpOnly')&&lastSetCookie.includes('SameSite=Lax')&&lastSetCookie.includes('Secure'),'Production sessions must use HttpOnly, SameSite=Lax and Secure cookies');
  assert.equal(account.user.display_name,'Test Coach');
  assert.equal(account.emailVerified,false,'Registration must clearly report that the address is not verified yet');
  assert.equal(account.verificationSent,false,'Registration must not claim an email was sent when no provider is configured');
  assert.ok(account.user.launch_access_until&&new Date(account.user.launch_access_until)>new Date(),'New launch registrations must receive 12 months of access');
  const billing=await ok('/api/billing/status');
  assert.equal(billing.billingConfigured,false,'Payments must remain disabled during the free launch');
  assert.equal(billing.freeLaunchOpen,true,'The launch cohort must be open');
  assert.equal(billing.launchAccess,true,'The new account must receive launch access');
  assert.equal(billing.promoAdmin,true,'Configured FantaHub admin must manage gift codes');
  const giftCode=(await ok('/api/premium-codes',{method:'POST',body:{label:'Integration group',months:12,maxUses:2,expiryDays:30}})).code;
  assert.match(giftCode.token,/^FH-[A-F0-9]{10}-[A-F0-9]{6}$/,'Generated gift code must have a strong random format');
  const blockedCheckout=await request('/api/billing/checkout',{method:'POST',body:{plan:'individual_premium'}});
  assert.equal(blockedCheckout.status,403,'Checkout must be blocked throughout the free launch');
  assert.equal(billing.aiConfigured,false,'AI must report unavailable without a provider key');
  assert.equal(billing.prices.individual,299,'Individual Premium must use only the explicitly configured test price');
  assert.equal(billing.prices.leaguePerParticipant,100,'Premium Lega must expose its explicitly configured per-participant price');
  assert.equal(billing.prices.leagueTotalCents,0,'A league total without a selected league must remain zero');
  assert.equal(billing.prices.completePerParticipant,149,'FantaHub Pro must use only the explicitly configured test price');
  assert.equal(billing.prices.completeTotalCents,0,'A Pro total without a selected league must remain zero');
  const accountCookie=cookie;
  await db.query("UPDATE fantahub.users SET email='expired-legends@example.test',launch_access_until=now()-interval '1 day' WHERE id=$1",[account.user.id]);
  const deniedLegends=await request('/api/legends/world');
  assert.equal(deniedLegends.status,403,'An account whose launch access has expired must not enter the Premium Legends Manager');
  assert.ok(deniedLegends.data.error.includes('Premium Lega'),'The Legends access denial must explain the required plan');
  await db.query("UPDATE fantahub.users SET email='launch-member@example.test',launch_access_until=now()+interval '12 months' WHERE id=$1",[account.user.id]);
  const launchAccessLegends=await ok('/api/legends/world');
  assert.equal(launchAccessLegends.universe,'fictional-independent','An active launch account must retain Legends access even without an admin email or fantasy league');
  await db.query("UPDATE fantahub.users SET email=$2 WHERE id=$1",[account.user.id,testEmail]);
  cookie=accountCookie;
  // Launch access unlocks the independent Legends Manager without requiring a fantasy league.
  const virtualStart=await ok('/api/legends/world');
  assert.equal(virtualStart.universe,'fictional-independent','Legends must identify its independent fictional world');
  assert.equal(virtualStart.players.length,18,'A new manager must receive a complete virtual starting squad');
  assert.deepEqual(virtualStart.counts,{P:3,D:5,C:6,A:4},'The virtual squad must contain a balanced set of all four roles');
  assert.ok(virtualStart.market.length>0,'The independent transfer market must contain virtual free agents');
  assert.equal(virtualStart.fixtures.length,36,'A new club must receive the complete 36-round season calendar');
  assert.equal(Number(virtualStart.nextFixture.matchday),1,'The first scheduled fixture must be matchday one');
  assert.equal(virtualStart.fixtures.filter(fixture=>!fixture.played).length,36,'All new season fixtures must initially be marked as unplayed');
  assert.equal(Number(virtualStart.profile.coins),2500,'New clubs must receive their own starting currency');
  await ok('/api/legends/world',{method:'POST',body:{action:'rename',clubName:'Nebula United'}});
  const renamedWorld=await ok('/api/legends/world');
  assert.equal(renamedWorld.profile.club_name,'Nebula United','Club identity must persist independently of fantasy leagues');
  const trainingTarget=virtualStart.players.find(player=>Number(player.potential)>Number(player.overall));
  assert.ok(trainingTarget,'The starting squad must include a player with room to develop');
  await db.query('UPDATE fantahub.legends_world_players SET fitness=60 WHERE id=$1',[trainingTarget.id]);
  const trainingBefore=await db.query('SELECT overall,fitness,potential FROM fantahub.legends_world_players WHERE id=$1',[trainingTarget.id]);
  const virtualTraining=await ok('/api/legends/world',{method:'POST',body:{action:'train',playerId:trainingTarget.id}});
  assert.equal(virtualTraining.coins,2475,'Daily training must deduct its virtual cost');
  assert.ok(virtualTraining.detail.includes(trainingTarget.player_name),'Training must identify the selected player');
  const trainingAfter=await db.query('SELECT overall,fitness,potential FROM fantahub.legends_world_players WHERE id=$1',[trainingTarget.id]);
  assert.ok(Number(trainingAfter.rows[0].fitness)>Number(trainingBefore.rows[0].fitness),'Training must restore fitness for the selected player');
  assert.ok(Number(trainingAfter.rows[0].overall)>Number(trainingBefore.rows[0].overall),'Training must improve overall when the player has potential remaining');
  assert.ok(Number(trainingAfter.rows[0].overall)<=Number(trainingAfter.rows[0].potential),'Training must never raise overall above potential');
  const repeatedVirtualTraining=await request('/api/legends/world',{method:'POST',body:{action:'train'}});
  assert.equal(repeatedVirtualTraining.status,409,'Daily training must not be repeatable');
  const virtualMatch=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'attack'}});
  assert.ok(virtualMatch.detail.includes('Giornata 1:'),'The first virtual match must create a persistent matchday result');
  assert.ok(virtualMatch.detail.includes('Tattica: Attacco totale'),'The selected tactical approach must affect and appear in the match report');
  const repeatedVirtualMatch=await request('/api/legends/world',{method:'POST',body:{action:'match'}});
  assert.equal(repeatedVirtualMatch.status,409,'Only one virtual league match may be played per day');
  const worldAfterMatch=await ok('/api/legends/world');
  assert.equal(worldAfterMatch.matches.length,1,'The virtual match must persist in the manager history');
  assert.equal(worldAfterMatch.fixtures.length,36,'The full season calendar must remain visible after a match');
  const playedFixture=worldAfterMatch.fixtures.find(fixture=>Number(fixture.matchday)===1);
  assert.equal(playedFixture.played,true,'The completed fixture must be marked as played');
  assert.ok(playedFixture.home_score!==null&&playedFixture.away_score!==null,'The completed fixture must display its saved score');
  assert.equal(Number(worldAfterMatch.nextFixture.matchday),2,'Playing a match must advance the saved fixture calendar');
  assert.ok(worldAfterMatch.leaderboard.some(row=>row.user_id===account.user.id),'Independent clubs must appear in the manager leaderboard');
  const injuredPlayer=worldAfterMatch.players[0];
  await db.query('UPDATE fantahub.legends_world_players SET injury_days=0 WHERE owner_user_id=$1',[account.user.id]);
  await db.query("UPDATE fantahub.legends_world_players SET injury_days=4,injury_type='Distorsione',injury_severity='moderate',rehab_progress=0 WHERE id=$1",[injuredPlayer.id]);
  const injuredWorld=await ok('/api/legends/world');
  assert.ok(injuredWorld.injuredCount>=1,'The manager world must report injured players');
  const medicalResult=await ok('/api/legends/world',{method:'POST',body:{action:'recover'}});
  assert.ok(medicalResult.detail.includes('Staff medico'),'Medical recovery must use the club medical system');
  const afterMedical=await ok('/api/legends/world');
  assert.equal(Number(afterMedical.players.find(x=>x.id===injuredPlayer.id).injury_days),3,'The medical treatment must reduce the selected injury prognosis');
  assert.equal(afterMedical.players.find(x=>x.id===injuredPlayer.id).injury_severity,'moderate','The medical record must preserve the injury severity');
  const rehabResult=await ok('/api/legends/world',{method:'POST',body:{action:'rehab',playerId:injuredPlayer.id}});
  assert.ok(rehabResult.detail.includes('Riabilitazione'),'An injured player must have a separate rehabilitation program');
  const afterRehab=await ok('/api/legends/world');
  assert.ok(Number(afterRehab.players.find(x=>x.id===injuredPlayer.id).rehab_progress)>0,'Rehabilitation progress must persist per player');
  const repeatedRehab=await request('/api/legends/world',{method:'POST',body:{action:'rehab',playerId:injuredPlayer.id}});
  assert.equal(repeatedRehab.status,409,'A player cannot receive two rehabilitation sessions on the same day');
  await db.query('UPDATE fantahub.legends_world_players SET injury_days=1,rehab_progress=100 WHERE id=$1',[injuredPlayer.id]);
  const earlyReturn=await ok('/api/legends/world',{method:'POST',body:{action:'early_return',playerId:injuredPlayer.id}});
  assert.ok(earlyReturn.detail.includes('ricaduta')||earlyReturn.detail.includes('Rientro anticipato autorizzato'),'An early return must either succeed or record a relapse risk outcome');
  const prevention=await ok('/api/legends/world',{method:'POST',body:{action:'prevention'}});
  assert.ok(prevention.detail.includes('Prevenzione infortuni'),'The club must be able to activate a temporary injury prevention program');
  const preventionState=await ok('/api/legends/world');
  assert.ok(preventionState.profile.injury_prevention_until,'Injury prevention coverage must persist on the club');
  const repeatedPrevention=await request('/api/legends/world',{method:'POST',body:{action:'prevention'}});
  assert.equal(repeatedPrevention.status,409,'Injury prevention can only be activated once per day');
  const repeatedMedical=await request('/api/legends/world',{method:'POST',body:{action:'recover'}});
  assert.equal(repeatedMedical.status,409,'Medical recovery must be limited to one treatment per day');
  const academyBefore=await ok('/api/legends/world');
  assert.equal(academyBefore.academyAvailable,true,'The independent market must supply youth prospects');
  const youthPromotion=await ok('/api/legends/world',{method:'POST',body:{action:'academy'}});
  assert.ok(youthPromotion.detail.includes('Accademia'),'The youth academy must promote a virtual prospect');
  const academyAfter=await ok('/api/legends/world');
  assert.equal(academyAfter.players.length,19,'Promoting a youth must add a player to the club');
  assert.ok(academyAfter.players.some(player=>Number(player.age)<=21&&Number(player.potential)-Number(player.overall)>=10),'Academy prospects must be young players with high potential');
  const repeatedAcademy=await request('/api/legends/world',{method:'POST',body:{action:'academy'}});
  assert.equal(repeatedAcademy.status,409,'Youth promotion must be limited to one per day');
  const youthCandidate=academyAfter.players.find(player=>Number(player.age)<=21&&Number(player.overall)<Number(player.potential)&&Number(player.injury_days)===0);
  assert.ok(youthCandidate,'The initial youth prospect must have room to develop');
  const youthDevelopment=await ok('/api/legends/world',{method:'POST',body:{action:'youth_development',playerId:youthCandidate.id}});
  assert.ok(youthDevelopment.detail.includes('Programma giovani'),'The academy must provide a persistent youth development path');
  const developedState=await ok('/api/legends/world');
  assert.ok(Number(developedState.players.find(player=>player.id===youthCandidate.id).overall)>Number(youthCandidate.overall),'Youth development must increase the selected player OVR');
  assert.equal(developedState.youthDoneToday,true,'Youth development must persist its daily completion state');
  const repeatedYouthDevelopment=await request('/api/legends/world',{method:'POST',body:{action:'youth_development',playerId:youthCandidate.id}});
  assert.equal(repeatedYouthDevelopment.status,409,'Youth development must be limited to one session per day');

  const scoutTarget=academyAfter.market.find(player=>player.id!==trainingTarget.id);
  assert.ok(scoutTarget,'The transfer market must contain a second prospect to scout');
  const firstScout=await ok('/api/legends/world',{method:'POST',body:{action:'scout',playerId:scoutTarget.id}});
  assert.ok(firstScout.detail.includes('rapporto livello 1/3'),'The first scouting session must create a partial report');
  const firstScoutState=await ok('/api/legends/world');
  const firstReport=firstScoutState.scoutReports.find(report=>report.player_id===scoutTarget.id);
  assert.equal(Number(firstReport.report_level),1,'Scouting report level one must persist');
  assert.ok(Number(firstReport.potential_min)<=Number(firstReport.potential_max),'First scouting report must return a bounded potential estimate');
  const repeatedScout=await request('/api/legends/world',{method:'POST',body:{action:'scout',playerId:scoutTarget.id}});
  assert.equal(repeatedScout.status,409,'Only one scouting session may be completed per day');
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id=$1 AND action_code='scout'",[account.user.id]);
  const secondScout=await ok('/api/legends/world',{method:'POST',body:{action:'scout',playerId:scoutTarget.id}});
  assert.ok(secondScout.detail.includes('rapporto livello 2/3'),'A later scouting session must improve the same report');
  const secondScoutState=await ok('/api/legends/world');
  assert.equal(Number(secondScoutState.scoutReports.find(report=>report.player_id===scoutTarget.id).report_level),2,'Scouting reports must progress across sessions');
  assert.ok(pageHtml.includes('data-lm-scout')&&pageHtml.includes('Rapporto '),'The manager UI must expose progressive scouting reports on market prospects');

  const staffHire=await ok('/api/legends/world',{method:'POST',body:{action:'hire_staff',role:'coach'}});
  assert.ok(staffHire.detail.includes('Allenatore tattico'),'The manager must be able to hire a tactical coach');
  const staffState=await ok('/api/legends/world');
  assert.ok(staffState.staff.some(member=>member.staff_role==='coach'),'Hired staff must persist on the club');
  const coinsBeforeWage=Number(staffState.profile.coins);
  await db.query("UPDATE fantahub.legends_world_staff SET last_paid_on=CURRENT_DATE-7 WHERE user_id=$1 AND staff_role='coach'",[account.user.id]);
  const payrollState=await ok('/api/legends/world');
  assert.equal(Number(payrollState.profile.coins),coinsBeforeWage-30,'The manager must pay one week of the coach salary when due');
  assert.ok(payrollState.actions.some(item=>item.detail.includes('Stipendio pagato a Allenatore tattico')),'Staff payroll must be recorded in the club activity feed');
  assert.equal(Number(payrollState.staff.find(member=>member.staff_role==='coach').weekly_wage),30,'The staff contract must expose its weekly wage');
  const staffUpgrade=await ok('/api/legends/world',{method:'POST',body:{action:'upgrade_staff',role:'coach'}});
  assert.ok(staffUpgrade.detail.includes('livello 2'),'A club must be able to improve an existing staff contract');
  const upgradedStaffState=await ok('/api/legends/world');
  const upgradedCoach=upgradedStaffState.staff.find(member=>member.staff_role==='coach');
  assert.equal(Number(upgradedCoach.level),2,'Staff level upgrades must persist');
  assert.equal(Number(upgradedCoach.weekly_wage),36,'A staff upgrade must increase the weekly salary');
  assert.ok(pageHtml.includes('data-lm-staff-upgrade')&&pageHtml.includes('data-lm-staff-fire')&&pageHtml.includes('Contratto livello'),'The manager UI must expose staff contract levels, upgrades and termination controls');
  const staffRelease=await ok('/api/legends/world',{method:'POST',body:{action:'fire_staff',role:'coach'}});
  assert.ok(staffRelease.detail.includes('Contratto risolto'),'A manager must be able to terminate a staff contract');
  const afterStaffRelease=await ok('/api/legends/world');
  assert.ok(!afterStaffRelease.staff.some(member=>member.staff_role==='coach'),'Terminated staff must no longer remain on the club payroll');
  const repeatedStaffHire=await request('/api/legends/world',{method:'POST',body:{action:'hire_staff',role:'coach'}});
  assert.equal(repeatedStaffHire.status,409,'A club cannot hire the same staff role twice on the same day');
  assert.ok(repeatedStaffHire.data.error.includes('domani'),'A same-day rehire must return a clear conflict instead of a database error');
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id=$1 AND action_code='hire_coach' AND action_day=CURRENT_DATE",[account.user.id]);
  await ok('/api/legends/world',{method:'POST',body:{action:'hire_staff',role:'coach'}});
  await db.query('UPDATE fantahub.legends_world_clubs SET coins=0 WHERE user_id=$1',[account.user.id]);
  await db.query("UPDATE fantahub.legends_world_staff SET last_paid_on=CURRENT_DATE-14 WHERE user_id=$1 AND staff_role='coach'",[account.user.id]);
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id=$1 AND action_code='rename' AND action_day=CURRENT_DATE",[account.user.id]);
  const unpaidPayroll=await ok('/api/legends/world',{method:'POST',body:{action:'rename',clubName:'Nebula United'}});
  assert.ok(unpaidPayroll.detail.includes('Nebula United'),'The manager must still be able to act after unpaid payroll processing');
  const repeatedRename=await request('/api/legends/world',{method:'POST',body:{action:'rename',clubName:'Nebula United II'}});
  assert.equal(repeatedRename.status,409,'A daily unique-action constraint must reject a repeated rename');
  assert.match(repeatedRename.data.error,/azione/i,'A duplicate rename must not be mislabeled as a pending challenge');
  const unpaidStaffState=await ok('/api/legends/world');
  assert.ok(!unpaidStaffState.staff.some(member=>member.staff_role==='coach'),'A staff member with unpaid arrears must leave when the club cannot pay');
  assert.ok(unpaidStaffState.actions.some(item=>item.detail.includes('fondi insufficienti per pagare')),'Unpaid staff termination must be recorded in the activity feed');
  await db.query('UPDATE fantahub.legends_world_clubs SET coins=2500 WHERE user_id=$1',[account.user.id]);
  await db.query('UPDATE fantahub.legends_world_clubs SET coins=coins+2000 WHERE user_id=$1',[account.user.id]);
  const marketTarget=worldAfterMatch.market[0];
  await ok('/api/legends/world',{method:'POST',body:{action:'buy',playerId:marketTarget.id}});
  const worldAfterBuy=await ok('/api/legends/world');
  assert.ok(worldAfterBuy.players.some(row=>row.id===marketTarget.id),'A market purchase must add the virtual player to the club');
  await ok('/api/legends/world',{method:'POST',body:{action:'sell',playerId:marketTarget.id}});
  const worldAfterSell=await ok('/api/legends/world');
  assert.ok(!worldAfterSell.players.some(row=>row.id===marketTarget.id),'A sale must remove the player from the club roster');
  assert.ok(worldAfterSell.market.some(row=>row.id===marketTarget.id),'A sold player must return to the shared virtual market');


  const blockedReport=await request('/api/leagues/00000000-0000-0000-0000-000000000001/report?matchday=1');
  assert.equal(blockedReport.status,404,'League reports must not expose leagues to non-members');
  const blockedTrade=await request('/api/leagues/00000000-0000-0000-0000-000000000001/trade-simulator',{method:'POST',body:{teamFrom:'00000000-0000-0000-0000-000000000001',teamTo:'00000000-0000-0000-0000-000000000002',playerOut:'A Player',playerIn:'B Player'}});
  assert.equal(blockedTrade.status,404,'Trade simulator must not expose leagues to non-members');
  const blockedCoach=await request('/api/leagues/00000000-0000-0000-0000-000000000001/coach',{method:'POST',body:{question:'Analizza la rosa'}});
  assert.equal(blockedCoach.status,404,'Non-members must not access the Premium AI Coach route');
  const missingOrigin=await request('/api/leagues',{method:'POST',body:{name:'Blocked',season:'2026/27'},originHeader:false});
  assert.equal(missingOrigin.status,403,'Production writes without Origin must be rejected');
  const forgedOrigin=await request('/api/leagues',{method:'POST',body:{name:'Blocked Cross-Site',season:'2026/27'},originValue:'https://attacker.example'});
  assert.equal(forgedOrigin.status,403,'Authenticated write requests from a foreign Origin must be rejected');

  const league=(await ok('/api/leagues',{method:'POST',body:{name:'Integration League',season:'2026/27'}})).league;
  const premiumUserId=crypto.randomUUID(),premiumToken=crypto.randomBytes(32).toString('base64url');
  await db.query("INSERT INTO fantahub.users(id,email,password_hash,display_name,launch_access_until) VALUES($1,'league-premium-legends@example.test','unused','League Premium Member',now()-interval '1 day')",[premiumUserId]);
  await db.query("INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[premiumUserId,crypto.createHash('sha256').update(premiumToken).digest('hex')]);
  await db.query("INSERT INTO fantahub.league_members(league_id,user_id,role) VALUES($1,$2,'member')",[league.id,premiumUserId]);
  const premiumSubscription=await db.query("INSERT INTO fantahub.subscriptions(scope,league_id,plan_code,status,starts_at) VALUES('league',$1,'league_premium','active',now()) RETURNING id",[league.id]);
  cookie='fh_session='+premiumToken;
  const premiumLegends=await ok('/api/legends/world');
  assert.equal(premiumLegends.universe,'fictional-independent','An active Premium Lega member must be allowed to enter the independent Legends world after launch access expires');
  await db.query('DELETE FROM fantahub.subscriptions WHERE id=$1',[premiumSubscription.rows[0].id]);
  await db.query('DELETE FROM fantahub.users WHERE id=$1',[premiumUserId]);
  const individualUserId=crypto.randomUUID(),individualToken=crypto.randomBytes(32).toString('base64url');
  await db.query("INSERT INTO fantahub.users(id,email,password_hash,display_name,launch_access_until) VALUES($1,'individual-only@example.test','unused','Individual Only',now()-interval '1 day')",[individualUserId]);
  await db.query("INSERT INTO fantahub.sessions(user_id,token_hash,expires_at) VALUES($1,$2,now()+interval '1 day')",[individualUserId,crypto.createHash('sha256').update(individualToken).digest('hex')]);
  const individualSubscription=await db.query("INSERT INTO fantahub.subscriptions(scope,user_id,plan_code,status,starts_at) VALUES('user',$1,'individual_premium','active',now()) RETURNING id",[individualUserId]);
  cookie='fh_session='+individualToken;
  const individualOnlyLegends=await request('/api/legends/world');
  assert.equal(individualOnlyLegends.status,403,'Individual Premium alone must not unlock the Premium Lega Legends Manager');
  await db.query('DELETE FROM fantahub.subscriptions WHERE id=$1',[individualSubscription.rows[0].id]);
  await db.query('DELETE FROM fantahub.users WHERE id=$1',[individualUserId]);
  cookie=accountCookie;
  const unsafePhoto=await fetch(origin+'/api/player-photo?url='+encodeURIComponent('https://example.com/not-a-player-photo.jpg'),{headers:{cookie}});
  const noProviderKey=await request('/api/leagues/'+league.id+'/player-availability/sync',{method:'POST',body:{}});
  assert.equal(noProviderKey.status,503,'Automatic injury sync must fail closed when no licensed provider key is configured');
  assert.equal(unsafePhoto.status,400,'The image proxy must reject non-Wikimedia hosts even for authenticated users');
  const teamA=(await ok('/api/leagues/'+league.id+'/teams',{method:'POST',body:{name:'Team Alpha'}})).team;
  const teamB=(await ok('/api/leagues/'+league.id+'/teams',{method:'POST',body:{name:'Team Beta'}})).team;
  const freeReport=await request('/api/leagues/'+league.id+'/report?matchday=1');
  assert.equal(freeReport.status,404,'The report should only be unavailable because no match results exist yet, not because of Premium gating');
  const freeTrade=await request('/api/leagues/'+league.id+'/trade-simulator',{method:'POST',body:{teamFrom:teamA.id,teamTo:teamB.id,playerOut:'Player One',playerIn:'Player Two'}});
  assert.equal(freeTrade.status,404,'The trade simulator should only be unavailable because the test rosters are still empty');
  const freeCoach=await request('/api/leagues/'+league.id+'/coach',{method:'POST',body:{question:'Analizza la mia squadra'}});
  assert.equal(freeCoach.status,503,'The launch account passes the Premium gate; the Coach is unavailable only because no AI provider key is configured');
  await ok('/api/teams/'+teamA.id,{method:'PATCH',body:{kitPattern:'vertical',primaryColor:'#123456',secondaryColor:'#abcdef'}});
  const branded=(await ok('/api/leagues/'+league.id+'/teams')).teams.find(x=>x.id===teamA.id);
  assert.equal(branded.kit_pattern,'vertical');
  const ownerCookie=cookie;
  const outsider=(await ok('/api/register',{method:'POST',body:{email:'outsider-'+Date.now()+'@example.test',displayName:'Outside User',password:'outside-password-123'}})).user;
  const outsiderCookie=cookie;
  cookie=outsiderCookie;
  const outsiderWorld=await ok('/api/legends/world');
  assert.equal(outsiderWorld.players.length,18,'A second account must receive its own independent Legends squad');
  cookie=ownerCookie;
  const virtualPvPChallenge=await ok('/api/legends/world',{method:'POST',body:{action:'challenge',opponentUserId:outsider.id,tactic:'attack'}});
  assert.ok(virtualPvPChallenge.detail.includes('Sfida inviata'),'A manager must be able to challenge another independent club');
  const sentChallengeState=await ok('/api/legends/world');
  assert.equal(sentChallengeState.challenges.sent.length,1,'Outgoing manager challenges must persist');
  assert.ok(sentChallengeState.divisionTable.length>=2,'The division table must include both active managers before promotion');
  assert.ok(Number(sentChallengeState.divisionTable[0].division_rank)===1&&Number(sentChallengeState.divisionTable[0].division_size)>=2,'The shared division table must expose deterministic rank and participant count');
  cookie=outsiderCookie;
  const incomingChallengeState=await ok('/api/legends/world');
  assert.equal(incomingChallengeState.challenges.incoming.length,1,'The challenged manager must receive an inbox request');
  const acceptedChallenge=await ok('/api/legends/world',{method:'POST',body:{action:'respond_challenge',challengeId:incomingChallengeState.challenges.incoming[0].id,accept:true,tactic:'defence'}});
  assert.ok(acceptedChallenge.detail.includes('Sfida manageriale'),'Accepting a challenge must resolve a real manager-versus-manager match');
  const concurrentCupStarts=await Promise.all([
    (async()=>{cookie=ownerCookie;return request('/api/legends/world',{method:'POST',body:{action:'cup'}});})(),
    (async()=>{cookie=outsiderCookie;return request('/api/legends/world',{method:'POST',body:{action:'cup'}});})()
  ]);
  cookie=ownerCookie;
  assert.deepEqual(concurrentCupStarts.map(result=>result.status).sort(),[200,409],'Concurrent managers must serialize shared cup actions: one completes the cup and the other receives an already-completed response, never a duplicate fixture or server error');
  const cupStart=concurrentCupStarts.find(result=>result.status===200).data;
  assert.ok(cupStart.detail.includes('Coppa Legends'),'A manager must be able to start the shared divisional cup');
  const cupState=await ok('/api/legends/world');
  assert.ok(cupState.cup&&cupState.cupMatches.length>=1,'The divisional cup and its fixtures must persist');
  assert.equal(cupState.cup.status,'completed','A two-club division must resolve its single-match cup final immediately');
  assert.ok([account.user.id,outsider.id].includes(cupState.cup.champion_user_id),'The cup champion must be one of the registered division clubs');
  cookie=outsiderCookie;
  const outsiderCupState=await ok('/api/legends/world');
  assert.equal(outsiderCupState.cup.champion_user_id,cupState.cup.champion_user_id,'All managers in a division must see the same saved cup champion');
  cookie=outsiderCookie;
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id=$1 AND action_code='match' AND action_day=CURRENT_DATE",[outsider.id]);
  const outsiderWarmup=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(outsiderWarmup.detail.includes('Giornata 1:'),'A second manager can begin their own league season');
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id IN ($1,$2) AND action_code='match' AND action_day=CURRENT_DATE",[account.user.id,outsider.id]);
  cookie=ownerCookie;
  const ownerNextFixture=await ok('/api/legends/world');
  assert.equal(Number(ownerNextFixture.nextFixture.matchday),2,'The shared round-robin must preserve a two-leg season sequence after the first round');
  assert.equal(ownerNextFixture.nextFixture.opponent_name,'Nuovo Club','The first manager must receive the other registered club as its scheduled return-leg opponent');
  cookie=outsiderCookie;
  const outsiderNextFixture=await ok('/api/legends/world');
  assert.equal(Number(outsiderNextFixture.nextFixture.matchday),2,'The second manager must advance to the same shared round');
  assert.equal(outsiderNextFixture.nextFixture.opponent_name,'Nebula United','Both clubs must see the same shared fixture from opposite perspectives');
  assert.equal(ownerNextFixture.nextFixture.is_home,false,'The return leg must reverse the home-and-away designation');
  assert.equal(outsiderNextFixture.nextFixture.is_home,true,'The return leg must reverse the home-and-away designation for the opponent as well');
  assert.ok(pageHtml.includes("x.is_home?'Casa':'Trasferta'"),'The Legends season calendar must label home and away fixtures');
  assert.ok(pageHtml.includes('in andata e ritorno')&&pageHtml.includes('subentra un rivale virtuale'),'The match description must distinguish scheduled manager opponents from virtual substitutes');
  const postSharedMatch=(session,tactic)=>fetch(origin+'/api/legends/world',{method:'POST',headers:{cookie:session,origin,'content-type':'application/json'},body:JSON.stringify({action:'match',tactic})});
  const simultaneousMatches=await Promise.all([postSharedMatch(ownerCookie,'possession'),postSharedMatch(outsiderCookie,'defence')]);
  const simultaneousBodies=await Promise.all(simultaneousMatches.map(response=>response.json()));
  assert.deepEqual(simultaneousMatches.map(response=>response.status).sort(),[200,409],'Concurrent match clicks in one division and round must be serialized to a single shared result');
  const sharedManagerMatch=simultaneousBodies.find((body,index)=>simultaneousMatches[index].status===200);
  assert.ok(sharedManagerMatch.detail.includes('avversario manageriale'),'The successful concurrent action must resolve the scheduled manager opponent');
  cookie=ownerCookie;
  const ownerSharedWorld=await ok('/api/legends/world');
  const ownerLeagueResult=ownerSharedWorld.matches.find(match=>match.match_type==='league'&&match.opponent_user_id===outsider.id);
  assert.ok(ownerLeagueResult,'The active manager must store the other manager as their scheduled opponent');
  assert.equal(ownerLeagueResult.is_home,false,'The return-leg result must mark the current manager as away');
  cookie=outsiderCookie;
  const outsiderAfterChallenge=await ok('/api/legends/world');
  const outsiderLeagueResult=outsiderAfterChallenge.matches.find(match=>match.match_type==='league'&&match.opponent_user_id===account.user.id);
  assert.ok(outsiderLeagueResult,'The offline manager must also store the automatically simulated shared fixture');
  assert.equal(outsiderLeagueResult.is_home,true,'The opposing manager must record the same return-leg fixture as a home match');
  assert.equal(Number(ownerLeagueResult.home_score),Number(outsiderLeagueResult.home_score),'Both managers must see the identical home score');
  assert.equal(Number(ownerLeagueResult.away_score),Number(outsiderLeagueResult.away_score),'Both managers must see the identical away score');
  assert.ok(pageHtml.includes("x.is_home?'In casa':'In trasferta'"),'The Legends match history must label the manager home or away status');
  assert.ok(outsiderAfterChallenge.matches.some(match=>match.opponent_name==='Nebula United'),'The receiving club must store the direct challenge result');
  assert.ok(outsiderAfterChallenge.matches.some(match=>match.match_type==='league'&&match.opponent_user_id===account.user.id),'The offline manager must also store the automatically simulated shared fixture');
  cookie=ownerCookie;
  const ownerAfterChallenge=await ok('/api/legends/world');
  assert.ok(ownerAfterChallenge.matches.some(match=>match.opponent_name==='Nuovo Club'),'The challenging club must store the direct challenge result');
  assert.equal(ownerAfterChallenge.challenges.sent.length,0,'Completed challenges must leave the pending outbox');
  await db.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) SELECT $1,1,'league',day,'Season Test Rival',70,60,2,0,'W',0,0 FROM generate_series(3,35) AS day",[account.user.id]);
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-2 WHERE user_id=$1 AND action_code='match' AND action_day=CURRENT_DATE",[account.user.id]);
  const finalSeasonMatch=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'possession'}});
  assert.ok(finalSeasonMatch.detail.includes('Stagione completata'),'The 36th league match must close the current season');
  const promotedWorld=await ok('/api/legends/world');
  assert.equal(Number(promotedWorld.profile.season),2,'Completing 36 matches must start the next manager season');
  assert.equal(Number(promotedWorld.nextFixture.matchday),1,'A new season must start with a fresh scheduled calendar');
  assert.equal(promotedWorld.profile.division,'Silver','A high-points season must promote a Bronze club to Silver');
  assert.ok(Number(promotedWorld.seasonHistory[0].wins)>=33,'The completed season record must persist all 36 match outcomes');

  // A manager who already finalized and changed division must remain in the
  // historical table while the other clubs finish their season.
  const snapshotManagers=[];
  for(let index=0;index<4;index++){
    const manager=(await ok('/api/register',{method:'POST',body:{email:'season-snapshot-'+index+'-'+Date.now()+'@example.test',displayName:'Season Snapshot '+index,password:'season-snapshot-password-123'}})).user;
    const managerCookie=cookie;
    await ok('/api/legends/world');
    snapshotManagers.push({id:manager.id,cookie:managerCookie,name:'Season Snapshot '+index});
  }
  await db.query("UPDATE fantahub.legends_world_clubs SET division='SnapshotTest',season=1 WHERE user_id=ANY($1::uuid[])",[snapshotManagers.map(manager=>manager.id)]);
  await db.query("UPDATE fantahub.legends_world_clubs SET division='Silver',season=2 WHERE user_id=$1",[snapshotManagers[0].id]);
  await db.query("INSERT INTO fantahub.legends_world_season_summaries(user_id,season,division_before,division_after,points,wins,draws,losses,reward_coins) VALUES($1,1,'SnapshotTest','Silver',108,36,0,0,480)",[snapshotManagers[0].id]);
  await db.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) SELECT $1,1,'league',day,'Snapshot Rival',80,40,5,0,'W',0,0 FROM generate_series(1,36) AS day",[snapshotManagers[0].id]);
  await db.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) SELECT $1,1,'league',day,'Snapshot Rival',80,40,3,0,'W',0,0 FROM generate_series(1,35) AS day",[snapshotManagers[1].id]);
  await db.query('DELETE FROM fantahub.legends_world_fixtures WHERE user_id=ANY($1::uuid[])',[snapshotManagers.map(manager=>manager.id)]);
  const snapshotBefore=await db.query(`SELECT c.user_id,c.division,c.season,
      count(m.id)::int AS played,
      COALESCE(sum(CASE WHEN m.outcome='W' THEN 3 WHEN m.outcome='D' THEN 1 ELSE 0 END),0)::int AS points
    FROM fantahub.legends_world_clubs c
    LEFT JOIN fantahub.legends_world_matches m ON m.user_id=c.user_id AND m.season=1 AND m.match_type='league'
    WHERE (c.division='SnapshotTest' AND c.season=1)
       OR EXISTS(SELECT 1 FROM fantahub.legends_world_season_summaries ss WHERE ss.user_id=c.user_id AND ss.season=1 AND ss.division_before='SnapshotTest')
    GROUP BY c.user_id,c.division,c.season
    ORDER BY points DESC,c.user_id ASC`);
  assert.equal(snapshotBefore.rowCount,4,'The shared historical table must include three active clubs and the already-promoted historical club');
  assert.equal(Number(snapshotBefore.rows[0].played),36,'The already-promoted club must retain its completed match history in the shared table');
  cookie=snapshotManagers[1].cookie;
  await ok('/api/legends/world');
  const snapshotFinalMatch=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(snapshotFinalMatch.detail.includes('Stagione completata'),'The second manager must be able to finalize while another manager has already advanced');
  const snapshotFinalState=await ok('/api/legends/world');
  assert.equal(snapshotFinalState.profile.division,'SnapshotTest','A previously promoted 36-win club must remain in the historical table and prevent the second-place club from taking the promotion slot');
  assert.equal(snapshotFinalState.seasonHistory[0].division_after,'SnapshotTest','The persisted season summary must preserve the stable shared-table placement');
  await db.query('DELETE FROM fantahub.users WHERE id=ANY($1::uuid[])',[snapshotManagers.map(manager=>manager.id)]);
  cookie=ownerCookie;

  // A persistent manager career must advance across multiple seasons without
  // overwriting the previous season's history.
  const careerUser=(await ok('/api/register',{method:'POST',body:{email:'multi-season-career-'+Date.now()+'@example.test',displayName:'Multi Season Career',password:'multi-season-career-password-123'}})).user;
  const careerCookie=cookie;
  await ok('/api/legends/world');
  await db.query("UPDATE fantahub.legends_world_clubs SET division='Bronze',season=1 WHERE user_id=$1",[careerUser.id]);
  await db.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) SELECT $1,1,'league',day,'Career Virtual Rival',80,40,3,0,'W',0,0 FROM generate_series(1,35) AS day",[careerUser.id]);
  await db.query('DELETE FROM fantahub.legends_world_fixtures WHERE user_id=$1',[careerUser.id]);
  const careerSeasonOne=await ok('/api/legends/world');
  assert.equal(careerSeasonOne.fixtures.length,36,'A new career must receive a complete first-season calendar');
  const careerFinishOne=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(careerFinishOne.detail.includes('Stagione completata'),'The first career season must be finalized');
  const careerAfterOne=await ok('/api/legends/world');
  assert.equal(Number(careerAfterOne.profile.season),2,'Completing a season must advance the manager to the next season');
  assert.equal(careerAfterOne.seasonHistory.length,1,'The first season must be archived');
  assert.equal(careerAfterOne.seasonHistory[0].season,1,'The archived record must retain the original season number');
  await db.query("INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,outcome,coins_delta,reputation_delta) SELECT $1,2,'league',day,'Career Virtual Rival',80,40,1,0,'W',0,0 FROM generate_series(1,35) AS day",[careerUser.id]);
  await db.query("UPDATE fantahub.legends_world_actions SET action_day=CURRENT_DATE-1 WHERE user_id=$1 AND action_code='match' AND action_day=CURRENT_DATE",[careerUser.id]);
  await db.query('DELETE FROM fantahub.legends_world_fixtures WHERE user_id=$1 AND season=2',[careerUser.id]);
  const careerSeasonTwo=await ok('/api/legends/world');
  assert.equal(careerSeasonTwo.fixtures.length,36,'The second season must generate its own complete calendar');
  const careerFinishTwo=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(careerFinishTwo.detail.includes('Stagione completata'),'The second career season must be finalized');
  const careerAfterTwo=await ok('/api/legends/world');
  assert.equal(Number(careerAfterTwo.profile.season),3,'The manager must advance into a third season');
  assert.equal(careerAfterTwo.seasonHistory.length,2,'Both completed seasons must remain in the career archive');
  assert.deepEqual(careerAfterTwo.seasonHistory.map(row=>Number(row.season)),[2,1],'Career history must retain both seasons in reverse chronological order');
  await db.query('DELETE FROM fantahub.users WHERE id=$1',[careerUser.id]);
  cookie=ownerCookie;

  // Odd-sized divisions must pair the bye with the same virtual opponent
  // in the return leg and reverse the home/away designation.
  const oddManagers=[];
  for(let index=0;index<3;index++){
    const manager=(await ok('/api/register',{method:'POST',body:{email:'odd-round-robin-'+index+'-'+Date.now()+'@example.test',displayName:'Odd Round Robin '+index,password:'odd-round-robin-password-123'}})).user;
    const managerCookie=cookie;
    await ok('/api/legends/world');
    oddManagers.push({id:manager.id,cookie:managerCookie,name:'Odd Club '+index});
  }
  await db.query("UPDATE fantahub.legends_world_clubs SET division='OddRoundRobinTest',season=1,club_name=$2 WHERE user_id=$1",
    [oddManagers[0].id,oddManagers[0].name]);
  for(let index=1;index<oddManagers.length;index++){
    await db.query("UPDATE fantahub.legends_world_clubs SET division='OddRoundRobinTest',season=1,club_name=$2 WHERE user_id=$1",
      [oddManagers[index].id,oddManagers[index].name]);
  }
  await db.query('DELETE FROM fantahub.legends_world_fixtures WHERE user_id=ANY($1::uuid[])',[oddManagers.map(manager=>manager.id)]);
  const oddSchedules=[];
  for(const manager of oddManagers){
    cookie=manager.cookie;
    const world=await ok('/api/legends/world');
    oddSchedules.push({manager,schedule:world.fixtures});
    assert.equal(world.fixtures.length,36,'Odd divisions must receive a complete 36-match calendar');
  }
  const oddNames=new Set(oddManagers.map(manager=>manager.name));
  for(let day=1;day<=3;day++){
    const firstLeg=oddSchedules.map(entry=>({entry,fixture:entry.schedule.find(item=>Number(item.matchday)===day)}));
    const realPair=firstLeg.filter(item=>oddNames.has(item.fixture.opponent_name));
    const bye=firstLeg.filter(item=>!oddNames.has(item.fixture.opponent_name));
    assert.equal(realPair.length,2,'Each odd-sized round must contain one shared real manager pairing');
    assert.equal(bye.length,1,'Each odd-sized round must assign exactly one club a virtual opponent');
    const realA=realPair[0],realB=realPair[1];
    assert.equal(realA.fixture.opponent_name,realB.entry.manager.name,'The real fixture must be mirrored in both manager calendars');
    assert.equal(realB.fixture.opponent_name,realA.entry.manager.name,'The real fixture must be mirrored in both manager calendars');
    const returnA=realA.entry.schedule.find(item=>Number(item.matchday)===day+3);
    const returnB=realB.entry.schedule.find(item=>Number(item.matchday)===day+3);
    const returnBye=bye[0].entry.schedule.find(item=>Number(item.matchday)===day+3);
    assert.equal(returnA.opponent_name,realA.fixture.opponent_name,'The real return fixture must repeat the same opponent');
    assert.equal(returnB.opponent_name,realB.fixture.opponent_name,'The real return fixture must repeat the same opponent');
    assert.notEqual(Boolean(returnA.is_home),Boolean(realA.fixture.is_home),'The real return fixture must reverse home and away');
    assert.notEqual(Boolean(returnB.is_home),Boolean(realB.fixture.is_home),'The real return fixture must reverse home and away');
    assert.equal(returnBye.opponent_name,bye[0].fixture.opponent_name,'A virtual bye opponent must also repeat in the return leg');
    assert.notEqual(Boolean(returnBye.is_home),Boolean(bye[0].fixture.is_home),'The virtual return fixture must reverse home and away');
  }
  cookie=oddManagers[0].cookie;
  const oddYouthCupStart=await ok('/api/legends/world',{method:'POST',body:{action:'youth_cup'}});
  assert.ok(oddYouthCupStart.detail.includes('Coppa Primavera'),'An odd-sized division must start its shared youth cup');
  const oddYouthCupState=await ok('/api/legends/world');
  assert.equal(oddYouthCupState.youthCupMatches.length,2,'A three-manager youth cup must persist one real semifinal and one bye');
  assert.equal(oddYouthCupState.youthCupMatches.filter(match=>match.away_name==='BYE').length,1,'The odd-sized youth bracket must assign exactly one bye');
  cookie=oddManagers[1].cookie;
  const oddYouthCupFinal=await ok('/api/legends/world',{method:'POST',body:{action:'youth_cup'}});
  assert.ok(oddYouthCupFinal.detail.includes('conquistata'),'The odd-sized youth cup must resolve its final after the bye');
  const oddYouthCupCompleted=await ok('/api/legends/world');
  assert.equal(oddYouthCupCompleted.youthCup.status,'completed','The odd-sized youth cup champion must persist');
  assert.equal(oddYouthCupCompleted.youthCupMatches.length,3,'The odd-sized youth cup must persist its final');
  cookie=oddManagers[0].cookie;
  const oddCupStart=await ok('/api/legends/world',{method:'POST',body:{action:'cup'}});
  assert.ok(oddCupStart.detail.includes('Coppa Legends'),'An odd-sized division must start its shared divisional cup');
  const oddCupState=await ok('/api/legends/world');
  assert.equal(oddCupState.cupMatches.length,2,'A three-manager divisional cup must persist one real match and one bye');
  assert.equal(oddCupState.cupMatches.filter(match=>match.away_name==='BYE').length,1,'The odd-sized divisional bracket must assign exactly one bye');
  cookie=oddManagers[2].cookie;
  const oddCupFinal=await ok('/api/legends/world',{method:'POST',body:{action:'cup'}});
  assert.ok(oddCupFinal.detail.includes('conquistata'),'The odd-sized divisional cup must resolve its final after the bye');
  const oddCupCompleted=await ok('/api/legends/world');
  assert.equal(oddCupCompleted.cup.status,'completed','The odd-sized divisional cup champion must persist');
  assert.equal(oddCupCompleted.cupMatches.length,3,'The odd-sized divisional cup must persist its final');
  await db.query('DELETE FROM fantahub.users WHERE id=ANY($1::uuid[])',[oddManagers.map(manager=>manager.id)]);
  cookie=ownerCookie;

  // Verify a full multi-club round robin, not only a two-manager pairing.
  const roundRobinManagers=[];
  for(let index=0;index<4;index++){
    const manager=(await ok('/api/register',{method:'POST',body:{email:'round-robin-'+index+'-'+Date.now()+'@example.test',displayName:'Round Robin '+index,password:'round-robin-password-123'}})).user;
    const managerCookie=cookie;
    await ok('/api/legends/world',{method:'POST',body:{action:'rename',clubName:'Round Club '+index}});
    roundRobinManagers.push({id:manager.id,cookie:managerCookie,name:'Round Club '+index});
  }
  await db.query("UPDATE fantahub.legends_world_clubs SET division='RoundRobinTest',season=1 WHERE user_id=ANY($1::uuid[])",[roundRobinManagers.map(manager=>manager.id)]);
  const roundRobinSchedules=[];
  for(const manager of roundRobinManagers){
    cookie=manager.cookie;
    const world=await ok('/api/legends/world');
    roundRobinSchedules.push({manager,schedule:world.fixtures});
  }
  cookie=roundRobinManagers[0].cookie;
  const youthCupStart=await ok('/api/legends/world',{method:'POST',body:{action:'youth_cup'}});
  assert.ok(youthCupStart.detail.includes('Coppa Primavera'),'The under-22 cup must start with a shared round');
  const youthCupAfterRoundOne=await ok('/api/legends/world');
  assert.equal(youthCupAfterRoundOne.youthCup.status,'active');
  assert.equal(Number(youthCupAfterRoundOne.youthCup.current_round),2,'The Primavera cup must advance from semifinals to the final');
  assert.equal(youthCupAfterRoundOne.youthCupMatches.length,2,'Four clubs must create two shared youth semifinal matches');
  const semifinalWinners=new Set(youthCupAfterRoundOne.youthCupMatches.map(match=>match.winner_user_id));
  assert.equal(semifinalWinners.size,2,'Only the two semifinal winners must qualify');
  cookie=roundRobinManagers[1].cookie;
  const youthCupFinal=await ok('/api/legends/world',{method:'POST',body:{action:'youth_cup'}});
  assert.ok(youthCupFinal.detail.includes('conquistata'),'The final must award a persistent champion');
  const youthCupCompleted=await ok('/api/legends/world');
  assert.equal(youthCupCompleted.youthCup.status,'completed');
  assert.ok(youthCupCompleted.youthCup.champion_user_id,'The champion must be saved in the shared competition');
  assert.equal(youthCupCompleted.youthCupMatches.length,3,'The final must be added after the two semifinals');
  const finalMatch=youthCupCompleted.youthCupMatches.find(match=>Number(match.round)===2);
  assert.ok(finalMatch,'The final round must be persisted');
  assert.ok(semifinalWinners.has(finalMatch.home_user_id)&&semifinalWinners.has(finalMatch.away_user_id),'The final must contain only qualified semifinal winners');
  const repeatedYouthCup=await request('/api/legends/world',{method:'POST',body:{action:'youth_cup'}});
  assert.equal(repeatedYouthCup.status,409,'A completed youth cup must not be replayed');
  cookie=roundRobinManagers[2].cookie;
  const otherManagerYouthCup=await ok('/api/legends/world');
  assert.equal(otherManagerYouthCup.youthCup.champion_user_id,youthCupCompleted.youthCup.champion_user_id,'Every division manager must see the same youth cup champion');
  assert.equal(otherManagerYouthCup.youthCupMatches.length,3,'Every division manager must see the identical youth cup bracket');
  for(const entry of roundRobinSchedules){
    const firstLeg=entry.schedule.slice(0,3).map(fixture=>fixture.opponent_name);
    assert.equal(new Set(firstLeg).size,3,'Every club must face each of the other three clubs exactly once in the first leg');
    for(let day=1;day<=3;day++){
      const fixture=entry.schedule.find(item=>Number(item.matchday)===day);
      const opponent=roundRobinSchedules.find(other=>other.manager.name===fixture.opponent_name);
      assert.ok(opponent,'Every first-leg pairing must point to a real registered club');
      const reverse=opponent.schedule.find(item=>Number(item.matchday)===day);
      assert.equal(reverse.opponent_name,entry.manager.name,'Every first-leg opponent must see the same fixture from the other side');
      assert.notEqual(Boolean(fixture.is_home),Boolean(reverse.is_home),'One club must be home while the other is away');
      const returnFixture=entry.schedule.find(item=>Number(item.matchday)===day+3);
      const returnOpponent=opponent.schedule.find(item=>Number(item.matchday)===day+3);
      assert.equal(returnFixture.opponent_name,fixture.opponent_name,'The return leg must repeat the same opponent');
      assert.equal(Boolean(returnFixture.is_home),!Boolean(fixture.is_home),'The return leg must reverse the home-and-away designation');
      assert.equal(returnOpponent.opponent_name,entry.manager.name,'The opponent must see the same return-leg fixture');
    }
  }

  // Shared division table must decide promotion/relegation from rank, not absolute points.
  await db.query("UPDATE fantahub.legends_world_clubs SET division='Silver',season=1 WHERE user_id=ANY($1::uuid[])",[roundRobinManagers.map(manager=>manager.id)]);
  await db.query("UPDATE fantahub.legends_world_fixtures SET opponent_name='Rival-'||substr(user_id::text,1,8),opponent_power=65,is_home=true WHERE user_id=ANY($1::uuid[]) AND season=1 AND matchday=36",[roundRobinManagers.map(manager=>manager.id)]);
  const seasonRecords=[{manager:roundRobinManagers[0],wins:35},{manager:roundRobinManagers[1],wins:0},{manager:roundRobinManagers[2],wins:18},{manager:roundRobinManagers[3],wins:17}];
  for(const record of seasonRecords){
    await db.query(`INSERT INTO fantahub.legends_world_matches(user_id,season,match_type,matchday,opponent_name,own_power,opponent_power,home_score,away_score,is_home,outcome,coins_delta,reputation_delta)
      SELECT $1,1,'league',day,'Seeded table rival',70,60,
        CASE WHEN day<=$2 THEN 3 ELSE 0 END,
        CASE WHEN day<=$2 THEN 0 ELSE 3 END,
        true,CASE WHEN day<=$2 THEN 'W' ELSE 'L' END,0,0
      FROM generate_series(1,35) AS day`,[record.manager.id,record.wins]);
  }
  cookie=roundRobinManagers[1].cookie;
  const lastPlaceFinal=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(lastPlaceFinal.detail.includes('4° posto su 4'),'The season report must show the manager finishing bottom of the shared divisional standings');
  const relegatedManager=await ok('/api/legends/world');
  assert.equal(relegatedManager.profile.division,'Bronze','The last-placed manager must be relegated regardless of absolute points');
  cookie=roundRobinManagers[0].cookie;
  const firstPlaceFinal=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
  assert.ok(firstPlaceFinal.detail.includes('1° posto su 4'),'The season report must retain already-finalized managers in the stable historical division table');
  await db.query(`INSERT INTO fantahub.legends_world_division_champions(season,division,champion_user_id,points,played)
    VALUES(1,'Silver',$1,108,36)
    ON CONFLICT(season,division) DO UPDATE SET champion_user_id=EXCLUDED.champion_user_id,points=EXCLUDED.points,played=EXCLUDED.played`,
    [roundRobinManagers[1].id]);
  cookie=roundRobinManagers[2].cookie;
  const ongoingDivision=await ok('/api/legends/world');
  assert.equal(ongoingDivision.divisionTable.length,4,'Managers who already advanced must remain visible in the live division table');
  const historicalChampionRow=ongoingDivision.divisionTable.find(row=>row.user_id===roundRobinManagers[0].id);
  const historicalRelegationRow=ongoingDivision.divisionTable.find(row=>row.user_id===roundRobinManagers[1].id);
  assert.ok(historicalChampionRow?.season_completed,'The live division table must retain the completed champion candidate and mark the season as finalized');
  assert.equal(historicalChampionRow.division_after,'Gold','The live table must expose the completed promotion destination');
  assert.ok(historicalRelegationRow?.season_completed,'The live division table must retain already-relegated managers');
  assert.equal(historicalRelegationRow.division_after,'Bronze','The live table must expose the completed relegation destination');
  cookie=roundRobinManagers[0].cookie;
  const promotedManager=await ok('/api/legends/world');
  assert.equal(promotedManager.profile.division,'Gold','The first-placed manager must be promoted based on divisional rank');
  assert.equal(promotedManager.superCup.seasonComplete,false,'The divisional season must remain open while other managers have not finished');
  assert.equal(promotedManager.superCup.leagueChampion,null,'A stale provisional champion must not be presented as the final division champion');
  assert.equal(promotedManager.superCup.available,false,'The Supercoppa must stay locked until every division manager completes the season');
  const prematureSuperCup=await request('/api/legends/world',{method:'POST',body:{action:'supercup'}});
  assert.equal(prematureSuperCup.status,409,'The API must reject direct Supercoppa attempts before every manager finishes');
  for(const manager of [roundRobinManagers[2],roundRobinManagers[3]]){
    cookie=manager.cookie;
    const finalManagerMatch=await ok('/api/legends/world',{method:'POST',body:{action:'match',tactic:'balanced'}});
    assert.ok(finalManagerMatch.detail.includes('Stagione completata'),'Every remaining manager must be able to finalize the shared division season');
  }
  cookie=roundRobinManagers[0].cookie;
  const persistedDivisionChampion=await db.query("SELECT champion_user_id FROM fantahub.legends_world_division_champions WHERE season=1 AND division='Silver'");
  assert.equal(persistedDivisionChampion.rows[0]?.champion_user_id,roundRobinManagers[0].id,'The final divisional table must persist its champion for the Supercoppa');
  await db.query(`INSERT INTO fantahub.legends_world_cups(season,division,current_round,status,champion_user_id)
    VALUES(1,'Silver',2,'completed',$1)
    ON CONFLICT(season,division) DO UPDATE SET current_round=2,status='completed',champion_user_id=EXCLUDED.champion_user_id`,[roundRobinManagers[2].id]);
  const superCupReady=await ok('/api/legends/world');
  assert.equal(superCupReady.superCup.available,true,'The Supercoppa must unlock when the divisional and cup champions are both known');
  assert.equal(superCupReady.superCup.leagueChampion.champion_user_id,roundRobinManagers[0].id);
  assert.equal(superCupReady.superCup.cupChampion.champion_user_id,roundRobinManagers[2].id);
  const superCupPlayed=await ok('/api/legends/world',{method:'POST',body:{action:'supercup'}});
  assert.ok(superCupPlayed.detail.includes('Supercoppa'),'The final between the two champions must be simulated and narrated');
  const superCupSaved=await ok('/api/legends/world');
  assert.ok(superCupSaved.superCup.result,'The Supercoppa result must persist for the division');
  assert.equal(superCupSaved.superCup.available,false,'A completed Supercoppa must no longer be playable');
  assert.ok([roundRobinManagers[0].id,roundRobinManagers[2].id].includes(superCupSaved.superCup.result.winner_user_id),'The Supercoppa winner must be one of the qualified champions');
  const summerManagers=[];
  for(let index=0;index<4;index++){
    const manager=(await ok('/api/register',{method:'POST',body:{email:'summer-manager-'+index+'-'+Date.now()+'@example.test',displayName:'Summer Manager '+index,password:'summer-manager-password-123'}})).user;
    const managerCookie=cookie;
    await ok('/api/legends/world',{method:'POST',body:{action:'rename',clubName:'Summer Club '+index}});
    summerManagers.push({id:manager.id,cookie:managerCookie,name:'Summer Club '+index});
  }
  await db.query("UPDATE fantahub.legends_world_clubs SET division='SummerTest',season=2 WHERE user_id=ANY($1::uuid[])",[summerManagers.map(manager=>manager.id)]);
  for(const manager of summerManagers){
    await db.query("INSERT INTO fantahub.legends_world_season_summaries(user_id,season,division_before,division_after,points,wins,draws,losses,reward_coins) VALUES($1,1,'Silver','SummerTest',45,14,3,19,525) ON CONFLICT(user_id,season) DO NOTHING",[manager.id]);
  }
  cookie=summerManagers[0].cookie;
  const summerReady=await ok('/api/legends/world');
  assert.equal(summerReady.summerTournament.available,true,'The summer tournament must unlock at the start of the season after a completed previous season');
  const summerPlayed=await ok('/api/legends/world',{method:'POST',body:{action:'summer_tournament'}});
  assert.ok(summerPlayed.detail.includes('Torneo Estivo')&&summerPlayed.detail.includes('campione'),'The shared summer tournament must simulate and announce a champion');
  const summerSaved=await ok('/api/legends/world');
  assert.equal(summerSaved.summerTournament.status,'completed','The tournament must persist a completed state');
  assert.equal(summerSaved.summerTournament.matches.length,6,'Four clubs must play a complete three-round round robin');
  assert.equal(summerSaved.summerTournament.table.length,4,'The summer table must include every division club');
  assert.equal(summerSaved.summerTournament.table[0].user_id,summerSaved.summerTournament.champion_user_id,'The champion must be the first team in the final tournament standings');
  const triggeringPosition=summerSaved.summerTournament.table.findIndex(row=>row.user_id===summerManagers[0].id)+1;
  assert.equal(Number(summerPlayed.coins),2500+(triggeringPosition===1?250:triggeringPosition===2?120:0),'The manager starting the tournament must retain the reward if their club places first or second');
  assert.equal(Number(summerPlayed.reputation),triggeringPosition===1?15:triggeringPosition===2?8:0,'The manager starting the tournament must retain the matching reputation reward');
  assert.equal(Number(summerSaved.summerTournament.current_round),Number(summerSaved.summerTournament.total_rounds),'A completed summer tournament must persist its final round number');
  for(const manager of summerManagers){
    const opponents=summerSaved.summerTournament.matches.flatMap(match=>{
      if(match.home_user_id===manager.id)return [match.away_name];
      if(match.away_user_id===manager.id)return [match.home_name];
      return [];
    });
    assert.equal(opponents.length,3,'Every club must play exactly three summer fixtures');
    assert.equal(new Set(opponents).size,3,'Every club must face each other club exactly once');
    cookie=manager.cookie;
    const sharedSummer=await ok('/api/legends/world');
    assert.equal(sharedSummer.summerTournament.champion_user_id,summerSaved.summerTournament.champion_user_id,'Every division manager must see the same summer champion');
    assert.equal(sharedSummer.summerTournament.matches.length,6,'Every division manager must see the identical summer fixture list');
    const summerAuditResult=await db.query("SELECT coins_delta,reputation_delta FROM fantahub.legends_world_actions WHERE user_id=$1 AND action_code='summer_tournament' ORDER BY created_at DESC LIMIT 1",[manager.id]);
    const summerAudit=summerAuditResult.rows[0];
    assert.ok(summerAudit,'Every division club must receive a persistent summer tournament activity entry in the database');
    const finalPosition=sharedSummer.summerTournament.table.findIndex(row=>row.user_id===manager.id)+1;
    assert.equal(Number(summerAudit.coins_delta),finalPosition===1?250:finalPosition===2?120:0,'Summer tournament reward audit must match the manager final position');
    assert.equal(Number(summerAudit.reputation_delta),finalPosition===1?15:finalPosition===2?8:0,'Summer tournament reputation audit must match the manager final position');
    assert.equal(Number(sharedSummer.profile.coins),2500+(finalPosition===1?250:finalPosition===2?120:0),'Each manager balance must include exactly the earned summer tournament prize');
    assert.equal(Number(sharedSummer.profile.reputation),finalPosition===1?15:finalPosition===2?8:0,'Each manager reputation must include exactly the earned summer tournament prize');
  }
  cookie=summerManagers[0].cookie;
  const repeatedSummerTournament=await request('/api/legends/world',{method:'POST',body:{action:'summer_tournament'}});
  assert.equal(repeatedSummerTournament.status,409,'A completed summer tournament must not be replayed');
  const globalHall=await ok('/api/legends/world');
  const hallAwards=new Set(globalHall.hallOfFame.map(item=>item.competition));
  for(const award of ['Campionato','Coppa Legends','Coppa Primavera','Supercoppa','Torneo Estivo']){
    assert.ok(hallAwards.has(award),'The global Hall of Fame must include '+award+' winners from persistent competitions');
  }

  await db.query('UPDATE fantahub.users SET launch_access_until=NULL WHERE id=$1',[outsider.id]);  const repeatedSuperCup=await request('/api/legends/world',{method:'POST',body:{action:'supercup'}});
  assert.equal(repeatedSuperCup.status,409,'The same divisional Supercoppa must not be replayed');

  await db.query('UPDATE fantahub.users SET launch_access_until=NULL WHERE id=$1',[outsider.id]);
  cookie=outsiderCookie;
  const isolation=await request('/api/leagues/'+league.id+'/rosters');
  assert.equal(isolation.status,404,'Users outside a league must not read its rosters');
  cookie=ownerCookie;
  const invite=(await ok('/api/leagues/'+league.id+'/invites',{method:'POST',body:{days:14,maxUses:2}})).invite;
  cookie=outsiderCookie;
  await ok('/api/invites/'+invite.token+'/accept',{method:'POST',body:{}});
  const forbiddenRole=await request('/api/leagues/'+league.id+'/members/'+account.user.id,{method:'PATCH',body:{role:'admin'}});
  assert.equal(forbiddenRole.status,403,'Members cannot grant themselves administrative permissions');
  cookie=ownerCookie;
  const members=(await ok('/api/leagues/'+league.id+'/members')).members;
  assert.equal(members.length,2);
  cookie=outsiderCookie;
  const legacyBilling=await ok('/api/billing/status?leagueId='+league.id);
  assert.equal(legacyBilling.launchAccess,false,'Accounts created before launch must not receive the 12-month promotion');
  assert.equal(legacyBilling.proEnabled,false,'The Pro tier must remain disabled during the initial Premium rollout');
  const blockedPro=await request('/api/billing/checkout',{method:'POST',body:{plan:'complete_premium',leagueId:league.id}});
  assert.equal(blockedPro.status,403,'The API must reject Pro checkout until the explicit later-rollout flag is enabled');
  const giftAccess=await ok('/api/premium-codes/redeem',{method:'POST',body:{code:giftCode.token}});
  assert.equal(giftAccess.premium,true,'Redeeming a gift code must grant Premium');
  assert.ok(new Date(giftAccess.endsAt)>new Date(),'Gift code must set a Premium expiry');
  const redeemedBilling=await ok('/api/billing/status?leagueId='+league.id);
  assert.equal(redeemedBilling.individual,true,'Gift code must grant Individual Premium');
  assert.equal(redeemedBilling.league,false,'An Individual Premium gift code must not silently grant a league subscription');
  assert.equal(redeemedBilling.complete,false,'An Individual Premium gift code must not unlock the later Pro tier');
  const duplicateRedeem=await request('/api/premium-codes/redeem',{method:'POST',body:{code:giftCode.token}});
  assert.equal(duplicateRedeem.status,409,'A user cannot redeem the same code twice');
  cookie=ownerCookie;
  const participantBilling=await ok('/api/billing/status?leagueId='+league.id);
  assert.equal(participantBilling.participantCount,2,'Complete must count actual league members, including the owner');
  assert.equal(participantBilling.prices.leagueTotalCents,200,'Premium Lega total must multiply its per-participant price by the current member count');
  assert.equal(participantBilling.prices.completeTotalCents,298,'Complete total must scale by the participant count');
  await db.query('UPDATE fantahub.users SET launch_access_until=NULL WHERE id=$1',[account.user.id]);
  const adminPremium=await ok('/api/billing/status?leagueId='+league.id);
  assert.equal(adminPremium.platformAdmin,true,'Configured platform admins must be recognized as platform admins');
  assert.equal(adminPremium.individual,true,'Platform admins must receive Individual Premium without a subscription');
  assert.equal(adminPremium.league,true,'Platform admins must receive League Premium without a subscription');
  assert.equal(adminPremium.complete,true,'Platform admins must receive Complete Premium without a subscription');
  await db.query("UPDATE fantahub.users SET launch_access_until=now()+interval '12 months' WHERE id=$1",[account.user.id]);
  await ok('/api/leagues/'+league.id+'/members/'+outsider.id,{method:'PATCH',body:{role:'admin'}});
  await ok('/api/leagues/'+league.id+'/members/'+outsider.id,{method:'PATCH',body:{role:'member'}});
  const ownerChange=await request('/api/leagues/'+league.id+'/members/'+account.user.id,{method:'PATCH',body:{role:'member'}});
  assert.equal(ownerChange.status,400,'The owner cannot change their own owner role');
  await ok('/api/leagues/'+league.id+'/join-team',{method:'POST',body:{teamId:teamA.id}});

  const imported=await ok('/api/leagues/'+league.id+'/import/batch',{method:'POST',body:{imports:[
    {kind:'rosters',rows:[
      {team:'Team Alpha',player:'Player One',role:'A',price:10},
      {team:'Team Beta',player:'Player Two',role:'D',price:5}
    ]},
    {kind:'standings',rows:[
      {team:'Team Alpha',position:1,points:9,fantasyPoints:225,gamesPlayed:3,wins:3,draws:0,losses:0,goalsFor:3,goalsAgainst:0,goalDifference:3},
      {team:'Team Beta',position:2,points:0,fantasyPoints:180,gamesPlayed:3,wins:0,draws:0,losses:3,goalsFor:0,goalsAgainst:3,goalDifference:-3}
    ]},
    {kind:'calendar',rows:[1,2,3].map(matchday=>({matchday,home:'Team Alpha',away:'Team Beta',homeScore:null,awayScore:null}))},
    {kind:'results',rows:[1,2,3].map(matchday=>({matchday,home:'Team Alpha',away:'Team Beta',homeScore:75,awayScore:65}))},
    {kind:'listone',rows:[{player:'Catalog Test Forward',role:'A',club:'Inter',quotation:31,fvm:28},{player:'Obsolete Player',role:'D',club:'Roma',quotation:5,fvm:4}]}
  ]}});
  const beforeAtomicRoster=await db.query("SELECT count(*)::int AS n FROM fantahub.roster_entries re JOIN fantahub.teams tm ON tm.id=re.team_id WHERE tm.league_id=$1",[league.id]);
  const beforeAtomicImports=await db.query('SELECT count(*)::int AS n FROM fantahub.imports WHERE league_id=$1',[league.id]);
  const failedAtomicImport=await request('/api/leagues/'+league.id+'/import/batch',{method:'POST',body:{imports:[
    {kind:'rosters',rows:[{team:'Team Alpha',player:'Atomic Canary',role:'A',price:1}]},
    {kind:'standings',rows:[{team:'Invalid Team',position:1,points:-10,fantasyPoints:0}]}
  ]}});
  assert.equal(failedAtomicImport.status,400,'A batch with one invalid category must be rejected');
  assert.ok(failedAtomicImport.data.error.includes('Nessun file del pacchetto è stato applicato.'),'The batch error must explicitly confirm that no partial import was applied');
  const afterAtomicRoster=await db.query("SELECT count(*)::int AS n FROM fantahub.roster_entries re JOIN fantahub.teams tm ON tm.id=re.team_id WHERE tm.league_id=$1",[league.id]);
  const afterAtomicImports=await db.query('SELECT count(*)::int AS n FROM fantahub.imports WHERE league_id=$1',[league.id]);
  assert.equal(Number(afterAtomicRoster.rows[0].n),Number(beforeAtomicRoster.rows[0].n),'The valid roster file must be rolled back when a later category fails');
  assert.equal(Number(afterAtomicImports.rows[0].n),Number(beforeAtomicImports.rows[0].n),'Failed import batches must not create completed import audit records');
  const atomicCanary=await db.query("SELECT 1 FROM fantahub.roster_entries re JOIN fantahub.teams tm ON tm.id=re.team_id WHERE tm.league_id=$1 AND re.player_name='Atomic Canary'",[league.id]);
  assert.equal(atomicCanary.rowCount,0,'No player from a failed partial batch may become visible');
  const catalogResult=await ok('/api/leagues/'+league.id+'/player-catalog');
  assert.equal(catalogResult.rows.length,2,'Listone import must populate the current-season player catalog');
  const unknownLineup=await ok('/api/leagues/'+league.id+'/recommended-lineup?teamId='+teamA.id);
  assert.ok(!unknownLineup.starters.some(x=>x.player_name==='Player One'),'Players without verified availability must not be recommended');
  assert.ok(unknownLineup.unverified.some(x=>x.player_name==='Player One'),'Unverified players must be listed separately');
  await ok('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'available',source:'Verifica manuale test'}});
  const suggestedLineup=await ok('/api/leagues/'+league.id+'/recommended-lineup?teamId='+teamA.id);
  assert.equal(suggestedLineup.starters[0].player_name,'Player One');
  assert.equal(suggestedLineup.complete,false);
  await db.query("INSERT INTO fantahub.player_catalog(league_id,season,player_name,role,club,quotation,fvm) VALUES($1,'2025/26','Old Season Player','A','Juventus',20,18)",[league.id]);
  const currentSeasonCatalog=await ok('/api/leagues/'+league.id+'/player-catalog');
  assert.equal(currentSeasonCatalog.rows.length,2,'Player catalog must never mix previous-season players into the active season');
  const rosterBeforeListone=await db.query("SELECT re.team_id,re.purchase_price FROM fantahub.roster_entries re JOIN fantahub.teams tm ON tm.id=re.team_id WHERE tm.league_id=$1 AND re.player_name='Player One'",[league.id]);
  assert.equal(rosterBeforeListone.rowCount,1,'The listone role-sync fixture must have one existing roster entry');
  await ok('/api/leagues/'+league.id+'/import/batch',{method:'POST',body:{imports:[{kind:'listone',rows:[
    {player:'Catalog Test Forward',role:'A',club:'Inter',quotation:32,fvm:29},
    {player:'Player One',role:'P',club:'Juventus',quotation:10,fvm:9}
  ]}]}});
  const refreshedCatalog=await ok('/api/leagues/'+league.id+'/player-catalog');
  assert.equal(refreshedCatalog.rows.length,2,'A new listone must replace stale entries rather than append obsolete players');
  assert.ok(!refreshedCatalog.rows.some(x=>x.player_name==='Obsolete Player'));
  const refreshedRoster=await ok('/api/leagues/'+league.id+'/rosters');
  assert.equal(refreshedRoster.rows.find(x=>x.player_name==='Player One').role,'P','The current listone role must synchronize existing roster entries');
  const rosterAfterListone=await db.query("SELECT re.team_id,re.purchase_price FROM fantahub.roster_entries re JOIN fantahub.teams tm ON tm.id=re.team_id WHERE tm.league_id=$1 AND re.player_name='Player One'",[league.id]);
  assert.deepEqual(rosterAfterListone.rows[0],rosterBeforeListone.rows[0],'Listone role synchronization must preserve the roster team and purchase price');
  const suspended=await ok('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'suspended',reason:'Squalifica disciplinare',source:'Verifica manuale ufficiale'}});
  assert.equal(suspended.availability.status,'suspended');
  const blockedLineup=await ok('/api/leagues/'+league.id+'/recommended-lineup?teamId='+teamA.id);
  assert.ok(!blockedLineup.starters.some(x=>x.player_name==='Player One'),'Suspended players must never appear in the recommended starting XI');
  assert.equal(blockedLineup.unavailable[0].player_name,'Player One');
  const missingSource=await request('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'injured',reason:'Test'}}); 
  assert.equal(missingSource.status,400,'An unavailable status must include its verification source');
  cookie=outsiderCookie;
  const nonAdminAvailability=await request('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'injured',source:'Unverified'}}); 
  assert.equal(nonAdminAvailability.status,403,'Ordinary league members cannot edit availability records');
  cookie=ownerCookie;
  await ok('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'available',source:'Verifica formazione'}});
  const clearedLineup=await ok('/api/leagues/'+league.id+'/recommended-lineup?teamId='+teamA.id);
  assert.ok(clearedLineup.starters.some(x=>x.player_name==='Player One'),'Clearing a suspension must return the player to lineup eligibility');
  await ok('/api/leagues/'+league.id+'/player-availability',{method:'PUT',body:{playerName:'Player One',status:'red_card',reason:'Scadenza test',source:'Test',expiresAt:'2000-01-01T00:00:00.000Z'}});
  const expiredLineup=await ok('/api/leagues/'+league.id+'/recommended-lineup?teamId='+teamA.id);
  assert.ok(!expiredLineup.starters.some(x=>x.player_name==='Player One'),'Expired availability must require a fresh verification rather than silently allowing a player');
  assert.ok(expiredLineup.unverified.some(x=>x.player_name==='Player One'),'Expired player availability must be marked unverified');
  const opponentStudy=await ok('/api/leagues/'+league.id+'/opponent-study?teamId='+teamA.id+'&opponentId='+teamB.id);
  assert.equal(opponentStudy.opponent.name,'Team Beta');
  assert.equal(opponentStudy.teamStats.played,3);assert.equal(opponentStudy.headToHead.length,3,'Opponent study must include all direct encounters');assert.equal(opponentStudy.teamSquadDetails.total,1);assert.equal(opponentStudy.teamPlayers[0].player_name,'Player One');assert.equal(opponentStudy.opponentPlayers[0].player_name,'Player Two');
  const managerState=await ok('/api/leagues/'+league.id+'/legends/game');
  assert.equal(managerState.profile.coins,500);
  const trainingReward=await ok('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'train'}});
  assert.equal(trainingReward.coins,515);
  const repeatedTraining=await request('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'train'}});
  assert.equal(repeatedTraining.status,409);
  const stadiumUpgrade=await ok('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'stadium'}});
  assert.equal(stadiumUpgrade.coins,340);
  const scoutDiscovery=await ok('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'scout'}});
  assert.ok(scoutDiscovery.detail.includes('Catalog Test Forward'));
  const managerChallenge=await ok('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'challenge'}});
  assert.ok(managerChallenge.detail.includes('Sfida vinta')||managerChallenge.detail.includes('Sfida persa'),'The manager game must resolve a daily challenge using scouted players');assert.ok(managerChallenge.detail.includes('difficoltà normal'),'The default manager challenge must use the normal difficulty');assert.ok(managerChallenge.detail.includes('Bonus tattico'),'The match result must report the selected tactical bonus');const easyChallenge=await ok('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'challenge',difficulty:'easy',tactic:'attack'}});assert.ok(easyChallenge.detail.includes('Attacco totale'),'The challenge must apply the selected tactic');assert.ok(easyChallenge.detail.includes('FC Primavera'),'Each difficulty must have its own rival club identity');const repeatEasy=await request('/api/leagues/'+league.id+'/legends/game',{method:'POST',body:{action:'challenge',difficulty:'easy',tactic:'attack'}});assert.equal(repeatEasy.status,409,'The same difficulty cannot be played twice per day');const gameAfterMatch=await ok('/api/leagues/'+league.id+'/legends/game');assert.ok(gameAfterMatch.playedChallenges.includes('normal')&&gameAfterMatch.playedChallenges.includes('easy'));assert.equal(gameAfterMatch.roster.A,1,'Legends roster must count scouted forwards');assert.ok(gameAfterMatch.power>0,'Legends must calculate team strength from scouted talent and facilities');
  const managerLeaderboard=await ok('/api/leagues/'+league.id+'/legends/game');
  assert.ok(managerLeaderboard.leaderboard.some(x=>x.user_id===account.user.id),'Manager ranking must persist across sessions');
  assert.equal(imported.atomic,true);
  assert.equal(imported.totalSaved,12);
  const dataStatus=await ok('/api/leagues/'+league.id+'/data-status');
  assert.equal(dataStatus.source,'user-file-import','The dashboard must identify imports as user-supplied files, not automatic Leghe sync');
  assert.equal(Number(dataStatus.totalRows),14,'The provenance endpoint must count all saved import rows, including the later listone refresh');
  assert.equal(Number(dataStatus.totalImports),6,'The provenance endpoint must record each successful import operation');
  assert.deepEqual(dataStatus.byKind.map(item=>item.kind).sort(),['calendar','listone','results','rosters','standings'],'The provenance endpoint must identify each imported category');
  assert.ok(dataStatus.latestImportAt,'The provenance endpoint must expose the latest successful import time');
  assert.ok(pageHtml.includes("const isFantafulcho=norm(leagueName)==='fantafulcho'")&&pageHtml.includes("parseImportWorkbook(wb,kind,leagueInfo?.name||'')")&&pageHtml.includes('confirmedRosterOwners=isFantafulcho?'),'Fantafulcho Classic corrections must be scoped to imports for that exact league');
  assert.ok(pageHtml.includes('function organizePageSections(){')&&!pageHtml.includes('fh-page-tabs'),'Page content must remain in a natural flow without invented section tabs');
  assert.ok(!pageHtml.includes("'Sezione '+(index+1)")&&!pageHtml.includes('01 / OVERVIEW'),'The interface must not invent numbered section labels');

  const launchReport=await ok('/api/leagues/'+league.id+'/report?matchday=1');
  assert.ok(launchReport.report.includes('REPORT GIORNATA 1'),'Launch users must access shared league reports without a subscription');
  const nowSeconds=Math.floor(Date.now()/1000);
  const stripeEvent={id:'evt_integration_'+Date.now(),type:'customer.subscription.created',data:{object:{
    id:'sub_integration_'+Date.now(),customer:'cus_integration',status:'active',current_period_start:nowSeconds,current_period_end:nowSeconds+30*86400,
    cancel_at_period_end:false,metadata:{scope:'user',plan_code:'individual_premium',user_id:account.user.id,league_id:''},
    items:{data:[{id:'si_integration',price:{id:'price_integration'}}]}
  }}};
  const rawStripeEvent=JSON.stringify(stripeEvent),signature=crypto.createHmac('sha256','whsec_integration').update(nowSeconds+'.').update(rawStripeEvent).digest('hex');
  const webhookResponse=await fetch(origin+'/api/webhooks/stripe',{method:'POST',headers:{'content-type':'application/json','stripe-signature':'t='+nowSeconds+',v1='+signature},body:rawStripeEvent});
  assert.equal(webhookResponse.status,200,'Valid Stripe subscription webhooks must be accepted');
  const webhookResult=await webhookResponse.json();
  assert.equal(webhookResult.duplicate,false);
  const savedItem=await db.query("SELECT provider_subscription_item_id FROM fantahub.subscriptions WHERE provider_subscription_id=$1",[stripeEvent.data.object.id]);
  assert.equal(savedItem.rows[0].provider_subscription_item_id,'si_integration','Webhook must save the Stripe subscription item for quantity updates');
  const duplicateWebhook=await fetch(origin+'/api/webhooks/stripe',{method:'POST',headers:{'content-type':'application/json','stripe-signature':'t='+nowSeconds+',v1='+signature},body:rawStripeEvent});
  assert.equal((await duplicateWebhook.json()).duplicate,true,'Stripe webhook events must be idempotent');

  const tradePreview=await ok('/api/leagues/'+league.id+'/trade-simulator',{method:'POST',body:{teamFrom:teamA.id,teamTo:teamB.id,playerOut:'Player One',playerIn:'Player Two'}});
  assert.equal(tradePreview.costDelta,-5);
  assert.equal(tradePreview.before[teamA.id].P,1,'The imported current-season listone role must be reflected in the trade simulator');
  assert.equal(tradePreview.after[teamA.id].D,1);
  await db.query(`INSERT INTO fantahub.subscriptions(scope,league_id,plan_code,status,starts_at,ends_at) VALUES('league',$1,'league_premium','active',now(),now()+interval '30 days')`,[league.id]);
  await db.query(`INSERT INTO fantahub.subscriptions(scope,league_id,plan_code,status,starts_at,ends_at) VALUES('league',$1,'complete_premium','active',now(),now()+interval '30 days')`,[league.id]);
  const completeAccess=await ok('/api/billing/status?leagueId='+league.id);
  assert.equal(completeAccess.complete,true,'Complete subscription must be visible to league members');
  assert.equal(completeAccess.individual,true,'Complete must unlock Individual Premium');
  assert.equal(completeAccess.league,true,'Complete must unlock Premium Lega');
  cookie=outsiderCookie;
  const secondLeague=(await ok('/api/leagues',{method:'POST',body:{name:'Second Integration League',season:'2026/27'}})).league;
  const memberCompleteAccess=await ok('/api/billing/status?leagueId='+secondLeague.id);
  assert.equal(memberCompleteAccess.individual,true,'Complete grants Individual Premium to each member across their other leagues');
  assert.equal(memberCompleteAccess.league,true,'A redeemed global gift code grants Premium across the recipient account leagues');
  cookie=ownerCookie;
  const leagueReport=await ok('/api/leagues/'+league.id+'/report?matchday=1');
  assert.ok(leagueReport.report.includes('REPORT GIORNATA 1'));assert.ok(leagueReport.sections.length>=12,'Premium report must contain an extended multi-chapter dossier');assert.ok(leagueReport.sections.some(x=>x.title==='IL TABELLINO COMPLETO DELLA GIORNATA'));assert.equal(leagueReport.metrics.sections,leagueReport.sections.length);
  const aiNotConfigured=await request('/api/leagues/'+league.id+'/coach',{method:'POST',body:{question:'Analizza la mia squadra'}});
  assert.equal(aiNotConfigured.status,503,'Premium Coach must clearly report when the AI provider is not configured');

  const before=await ok('/api/leagues/'+league.id+'/rosters');
  assert.equal(before.rows.filter(x=>x.id).length,2);
  const loanPlayer=(await ok('/api/teams/'+teamA.id+'/roster',{method:'POST',body:{player:'Player Loaned',role:'A',price:7}})).player;
  await ok('/api/teams/'+teamA.id+'/roster/'+loanPlayer.id,{method:'PUT',body:{player:'Player Loaned',role:'A',price:7,loanToTeamId:teamB.id}});
  const loanAware=await ok('/api/leagues/'+league.id+'/rosters');
  const borrowed=loanAware.rows.find(x=>x.id===loanPlayer.id);
  assert.equal(borrowed.team_id,teamB.id,'A loaned player must be counted in the receiving squad');
  assert.equal(borrowed.owner_team_id,teamA.id,'A loaned player must retain the original owner');
  assert.equal(borrowed.on_loan,true,'The API must mark loaned players explicitly');
  assert.equal(loanAware.rows.filter(x=>x.id===loanPlayer.id).length,1,'A loaned player must appear exactly once across all squads');
  const rollback=await request('/api/leagues/'+league.id+'/import/batch',{method:'POST',body:{imports:[
    {kind:'rosters',rows:[{team:'Team Alpha',player:'Must Roll Back',role:'A',price:1}]},
    {kind:'standings',rows:[{team:'',position:0,points:-1}]}
  ]}});
  assert.equal(rollback.status,400);
  const after=await ok('/api/leagues/'+league.id+'/rosters');
  assert.ok(after.rows.some(x=>x.player_name==='Player One'),'Earlier file in failed batch must be rolled back');
  assert.ok(!after.rows.some(x=>x.player_name==='Must Roll Back'));
  const playerOne=after.rows.find(x=>x.player_name==='Player One');
  const photoUpdated=await ok('/api/teams/'+teamA.id+'/roster/'+playerOne.id,{method:'PUT',body:{player:'Player One',role:'A',price:10,photoUrl:'https://example.com/player-one.jpg'}});
  assert.equal(photoUpdated.player.photo_url,'https://example.com/player-one.jpg','Roster editor must persist authorised HTTPS player portraits');
  const photoRoster=await ok('/api/leagues/'+league.id+'/rosters');
  assert.equal(photoRoster.rows.find(x=>x.player_name==='Player One').photo_url,'https://example.com/player-one.jpg');

  const sale=await ok('/api/leagues/'+league.id+'/transactions',{method:'POST',body:{player:'Player One',credits:20,kind:'plusvalenza',teamFrom:teamA.id,teamTo:null}});
  assert.ok(sale.id);
  const market=await ok('/api/leagues/'+league.id+'/transactions');
  assert.equal(Number(market.transactions[0].purchase_price_at_sale),10);
  assert.equal(Number(market.transactions[0].profit),10);
  const afterSale=await ok('/api/leagues/'+league.id+'/rosters');
  assert.ok(!afterSale.rows.some(x=>x.player_name==='Player One'),'Plusvalenza must remove the player from the seller roster');

  const legends=await ok('/api/leagues/'+league.id+'/legends');
  assert.equal(typeof legends.individualPremium,'boolean','Legends must expose individual premium access accurately');
  for(const mission of ['comeback_win','home_wall','winning_run_5','unbeaten_five','trader_3','market_master'])assert.ok(legends.missions.some(item=>item.code===mission),'Legends catalogue must include '+mission);
  const me=legends.leaderboard.find(x=>x.user_id===account.user.id);
  assert.ok(Number(me.xp)>=120,'Expected at least the original first-win, win-streak and first-profit XP');
  assert.ok(Number(me.trophies)>=3);
  const again=await ok('/api/leagues/'+league.id+'/legends');
  assert.equal(Number(again.leaderboard.find(x=>x.user_id===account.user.id).xp),Number(me.xp),'Legends refresh must be idempotent');

  await ok('/api/leagues/'+league.id+'/legends/profile',{method:'POST',body:{nickname:'The Tester'}});
  const profile=await ok('/api/leagues/'+league.id+'/legends');
  assert.equal(profile.profile.nickname,'The Tester');
  const dailyReward=await ok('/api/leagues/'+league.id+'/legends/daily-checkin',{method:'POST',body:{}});
  assert.equal(dailyReward.points,10,'First daily check-in must award 10 XP');
  assert.equal(dailyReward.streak,1);
  const duplicateDaily=await request('/api/leagues/'+league.id+'/legends/daily-checkin',{method:'POST',body:{}});
  assert.equal(duplicateDaily.status,409,'Daily check-in must not be claimable twice on the same day');
  const dailyState=await ok('/api/leagues/'+league.id+'/legends');
  assert.equal(dailyState.checkin.checked_in_today,true,'Legends must expose the current daily check-in state');
  const history=await ok('/api/leagues/'+league.id+'/roster-history?limit=100');
  assert.ok(history.changes.some(x=>x.player_name==='Player One'&&x.action==='delete'));
  await db.query("INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price) VALUES($1,'Loaned Keeper','D',8)",[teamA.id]);
  const duplicatePlayer=await db.query("INSERT INTO fantahub.roster_entries(team_id,player_name,role,purchase_price) VALUES($1,'Loaned Keeper','D',0) RETURNING id",[teamB.id]);
  const mergedLoan=await ok('/api/teams/'+teamB.id+'/roster/'+duplicatePlayer.rows[0].id,{method:'PUT',body:{player:'Loaned Keeper',role:'P',price:12,loanFromTeamId:teamA.id,rosterTeamId:teamB.id}});
  assert.equal(mergedLoan.mergedDuplicate,true,'Editing a zero-cost duplicate loan copy must merge it into the canonical owner record');
  assert.equal(mergedLoan.player.team_id,teamA.id,'The original owner team must retain the canonical roster entry');
  const rosterAfterMerge=await ok('/api/leagues/'+league.id+'/rosters');
  const loanCopies=rosterAfterMerge.rows.filter(x=>x.player_name==='Loaned Keeper');
  assert.equal(loanCopies.length,1,'Borrower duplicate rows must not be shown twice');
  assert.equal(loanCopies[0].team_id,teamB.id,'The canonical player must appear under the receiving team');
  assert.equal(loanCopies[0].owner_team_id,teamA.id,'The canonical player must retain the original owner team');
  assert.equal(loanCopies[0].on_loan,true,'The canonical player must be marked as loaned');

  const wrongPassword=await request('/api/account/password',{method:'POST',body:{currentPassword:'wrong-password-123',newPassword:'new-test-password-456'}});
  assert.equal(wrongPassword.status,401,'Password changes must verify the current password');
  const changedPassword=await ok('/api/account/password',{method:'POST',body:{currentPassword:'test-password-123',newPassword:'new-test-password-456'}});
  assert.equal(changedPassword.ok,true);
  const oldLogin=await request('/api/login',{method:'POST',body:{email:testEmail,password:'test-password-123'}});
  assert.equal(oldLogin.status,401,'The old password must stop working after a change');
  await ok('/api/login',{method:'POST',body:{email:testEmail,password:'new-test-password-456'}});
  const restoredSession=await ok('/api/me');
  assert.equal(restoredSession.user.id,account.user.id,'A successful login must persist its session cookie for the next authenticated request');
  await db.query('DELETE FROM fantahub.subscriptions WHERE user_id=$1 OR league_id=$2',[account.user.id,league.id]);
  const deleted=await ok('/api/account/delete',{method:'POST',body:{currentPassword:'new-test-password-456',confirmation:'ELIMINA'}});
  assert.equal(deleted.ok,true);
  const oldSession=await request('/api/me');
  assert.equal(oldSession.status,401,'Deleted accounts must lose all active sessions');
  const resetSpam=[];
  for(let attempt=0;attempt<9;attempt++)resetSpam.push(await request('/api/account/password-reset',{method:'POST',body:{email:'nobody@example.test'}}));
  assert.equal(resetSpam.at(-1).status,429,'Repeated password reset requests from one IP must be rate limited');
  cookie=outsiderCookie;
  const transferred=await ok('/api/leagues/'+league.id+'/members');
  assert.equal(transferred.members.find(x=>x.user_id===outsider.id).role,'owner','League ownership must transfer before account deletion');

  if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),sleep(3000)]);server=null;}
  const legalPort=port+1,legalOrigin='http://127.0.0.1:'+legalPort,legalAdminEmail='legal-admin-'+Date.now()+'@example.test';
  server=spawn(process.execPath,['web/server/index.js'],{
    cwd:process.cwd(),
    env:{...process.env,FANTAHUB_DATABASE_URL:databaseUrl,PORT:String(legalPort),NODE_ENV:'production',FANTAHUB_APP_ORIGIN:legalOrigin+'/',FANTAHUB_FREE_LAUNCH:'true',FANTAHUB_LEGAL_PUBLISHED:'false',FANTAHUB_LEGAL_NAME:'Test Titolare',FANTAHUB_LEGAL_ADDRESS:'Test Address',FANTAHUB_PRIVACY_EMAIL:'privacy@example.test',FANTAHUB_TERMS_URL:'https://example.test/terms',FANTAHUB_PRIVACY_URL:'https://example.test/privacy',FANTAHUB_ADMIN_EMAILS:legalAdminEmail,STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'whsec_integration',OPENAI_API_KEY:'',MAILJET_API_KEY:'',MAILJET_SECRET_KEY:'',RESEND_API_KEY:'',FANTAHUB_EMAIL_FROM:'',API_FOOTBALL_KEY:''},
    stdio:['ignore','pipe','pipe']
  });
  let legalReady=false;
  server.stderr.on('data',chunk=>{serverError+=chunk.toString();});
  server.stdout.on('data',chunk=>{serverError+=chunk.toString();});
  for(let i=0;i<80;i++){
    try{const response=await fetch(legalOrigin+'/api/health/ready');if(response.status===200){legalReady=true;break;}}catch{}
    await sleep(100);
  }
  assert.ok(legalReady,'The legal-gate test server must start before registration checks');
  const publicRegistration=await fetch(legalOrigin+'/api/register',{method:'POST',headers:{origin:legalOrigin,'content-type':'application/json'},body:JSON.stringify({email:'public-before-legal@example.test',displayName:'Public User',password:'public-registration-password'})});
  assert.equal(publicRegistration.status,503,'Public signups must remain closed until the legal notices are published');
  assert.equal(Number((await db.query("SELECT count(*)::int AS n FROM fantahub.users WHERE email='public-before-legal@example.test'")).rows[0].n),0,'A blocked public signup must not create an account');
  const adminRegistration=await fetch(legalOrigin+'/api/register',{method:'POST',headers:{origin:legalOrigin,'content-type':'application/json'},body:JSON.stringify({email:legalAdminEmail,displayName:'Legal Setup Admin',password:'legal-setup-password-123'})});
  assert.equal(adminRegistration.status,201,'The configured admin must still be able to create the setup account while public registration is closed');
  await db.query('DELETE FROM fantahub.users WHERE email=$1',[legalAdminEmail]);

  if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),sleep(3000)]);server=null;}
  const mailPort=port+2,mailOrigin='http://127.0.0.1:'+mailPort;
  server=spawn(process.execPath,['web/server/index.js'],{
    cwd:process.cwd(),
    env:{...process.env,FANTAHUB_DATABASE_URL:databaseUrl,PORT:String(mailPort),NODE_ENV:'production',FANTAHUB_APP_ORIGIN:mailOrigin+'/',FANTAHUB_FREE_LAUNCH:'false',FANTAHUB_LEGAL_PUBLISHED:'false',FANTAHUB_LEGAL_NAME:'Test Titolare',FANTAHUB_LEGAL_ADDRESS:'Test Address',FANTAHUB_PRIVACY_EMAIL:'privacy@example.test',FANTAHUB_TERMS_URL:'https://example.test/terms',FANTAHUB_PRIVACY_URL:'https://example.test/privacy',FANTAHUB_ADMIN_EMAILS:'',STRIPE_SECRET_KEY:'sk_test_placeholder',STRIPE_WEBHOOK_SECRET:'whsec_placeholder',OPENAI_API_KEY:'',MAILJET_API_KEY:'test-mailjet-key',MAILJET_SECRET_KEY:'test-mailjet-secret',MAILJET_FROM_EMAIL:'FantaHub Test <noreply@example.test>',RESEND_API_KEY:'',FANTAHUB_EMAIL_FROM:'',API_FOOTBALL_KEY:''},
    stdio:['ignore','pipe','pipe']
  });
  let mailReady=false;
  server.stderr.on('data',chunk=>{serverError+=chunk.toString();});
  server.stdout.on('data',chunk=>{serverError+=chunk.toString();});
  for(let i=0;i<80;i++){
    try{const response=await fetch(mailOrigin+'/api/health/ready');if(response.status===200){mailReady=true;break;}}catch{}
    await sleep(100);
  }
  assert.ok(mailReady,'The Mailjet sender configuration test server must start');
  const mailReadiness=await (await fetch(mailOrigin+'/api/health/ready')).json();
  assert.equal(mailReadiness.emailConfigured,true,'A configured Mailjet sender address must enable email readiness even when FANTAHUB_EMAIL_FROM is empty');
  assert.ok(!JSON.stringify(mailReadiness).includes('test-mailjet-key'),'Readiness must never expose email provider credentials');
  const mailLogin=await fetch(mailOrigin+'/api/login',{method:'POST',headers:{origin:mailOrigin,'content-type':'application/json'},body:JSON.stringify({email:outsider.email,password:'outside-password-123'})});
  assert.equal(mailLogin.status,200,'An existing account must be able to log in on the isolated billing gate server');
  const mailSessionCookie=String(mailLogin.headers.get('set-cookie')||'').split(';')[0];
  assert.ok(mailSessionCookie,'The isolated billing gate server must issue a session cookie');
  const unsetPriceResponse=await fetch(mailOrigin+'/api/billing/status',{headers:{cookie:mailSessionCookie}});
  assert.equal(unsetPriceResponse.status,200,'The isolated billing gate server must return authenticated billing status');
  const unsetPriceBilling=await unsetPriceResponse.json();
  assert.equal(unsetPriceBilling.prices.individual,0,'Unset individual price must not fall back to a sample amount');
  assert.equal(unsetPriceBilling.prices.leaguePerParticipant,0,'Unset league price must not fall back to a sample amount');
  assert.equal(unsetPriceBilling.prices.completePerParticipant,0,'Unset Pro price must not fall back to a sample amount');
  assert.equal(unsetPriceBilling.billingConfigured,false,'Stripe credentials alone must not enable billing before legal pages are explicitly published');
  const unpublishedLegalCheckout=await fetch(mailOrigin+'/api/billing/checkout',{method:'POST',headers:{cookie:mailSessionCookie,origin:mailOrigin,'content-type':'application/json'},body:JSON.stringify({plan:'individual_premium'})});
  assert.equal(unpublishedLegalCheckout.status,503,'Checkout must remain blocked until legal terms and privacy are explicitly published');

  console.log('FantaHub integration tests passed: authentication, email recovery safeguards, password rotation, account deletion and ownership transfer, billing safeguards, atomic imports, market, Premium tools, audit history, Legends, legal publication gate and Mailjet sender readiness.');
}catch(error){
  console.error(error);
  process.exitCode=1;
}finally{
  if(server&&server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(resolve=>server.once('exit',resolve)),sleep(3000)]);}
  await db.end();
}
