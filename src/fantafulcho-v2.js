import { buildFormation } from "./formation.js";
const AI_DAILY_LIMIT = 20;

export async function ensureV2Schema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS gazzetta_matchday_sends (
      group_jid TEXT NOT NULL,
      matchday_id BIGINT NOT NULL REFERENCES matchdays(id),
      edition_type TEXT NOT NULL DEFAULT 'automatic',
      sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (group_jid, matchday_id, edition_type)
    );
    CREATE TABLE IF NOT EXISTS ai_usage_daily (
      user_jid TEXT NOT NULL,
      usage_date DATE NOT NULL,
      request_count INTEGER NOT NULL DEFAULT 0 CHECK (request_count >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_jid, usage_date)
    );
    CREATE TABLE IF NOT EXISTS v2_feature_flags (
      flag TEXT PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS standings_snapshots (
      id BIGSERIAL PRIMARY KEY,
      season_id BIGINT NOT NULL REFERENCES seasons(id),
      captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS standings_rows (
      id BIGSERIAL PRIMARY KEY,
      snapshot_id BIGINT NOT NULL REFERENCES standings_snapshots(id) ON DELETE CASCADE,
      team_id BIGINT NOT NULL REFERENCES teams(id),
      position INTEGER NOT NULL,
      points NUMERIC(10,2) NOT NULL,
      goal_difference NUMERIC(10,2) NOT NULL DEFAULT 0,
      UNIQUE(snapshot_id, team_id),
      UNIQUE(snapshot_id, position)
    );
  `);
  await pool.query(`
    ALTER TABLE matches
      ADD COLUMN IF NOT EXISTS home_fantapoints NUMERIC(6,1),
      ADD COLUMN IF NOT EXISTS away_fantapoints NUMERIC(6,1);

    WITH source_matches AS (
      SELECT dv.season_id, item.value
      FROM dataset_versions dv
      CROSS JOIN LATERAL jsonb_array_elements(
        COALESCE(dv.data->'matches', '[]'::jsonb)
      ) AS item(value)
      WHERE dv.is_active = TRUE
    ),
    mapped AS (
      SELECT m.id,
             NULLIF(sm.value->>'fantapoints_a', '')::numeric AS home_fp,
             NULLIF(sm.value->>'fantapoints_b', '')::numeric AS away_fp
      FROM matches m
      JOIN matchdays md ON md.id = m.matchday_id
      JOIN teams th ON th.id = m.home_team_id
      JOIN teams ta ON ta.id = m.away_team_id
      JOIN source_matches sm
        ON sm.season_id = md.season_id
       AND (sm.value->>'league_matchday')::integer = md.number
       AND sm.value->>'team_a' = th.name
       AND sm.value->>'team_b' = ta.name
    )
    UPDATE matches m
       SET home_fantapoints = mapped.home_fp,
           away_fantapoints = mapped.away_fp
      FROM mapped
     WHERE m.id = mapped.id
       AND (
         m.home_fantapoints IS DISTINCT FROM mapped.home_fp
         OR m.away_fantapoints IS DISTINCT FROM mapped.away_fp
       );
  `);
}

async function latestFinalizedMatchday(pool, seasonId) {
  const q = await pool.query(`
    SELECT md.id,md.number
    FROM matchdays md
    WHERE md.season_id=$1
      AND EXISTS (SELECT 1 FROM matches m WHERE m.matchday_id=md.id)
      AND NOT EXISTS (
        SELECT 1 FROM matches m
        WHERE m.matchday_id=md.id
          AND (m.status IS DISTINCT FROM 'played' OR m.home_score IS NULL OR m.away_score IS NULL)
      )
    ORDER BY md.number DESC LIMIT 1
  `, [seasonId]);
  return q.rows[0] || null;
}

async function buildGazzetta(pool, seasonId, round, mode="full") {
  const q=await pool.query("SELECT m.home_score,m.away_score,m.home_fantapoints,m.away_fantapoints,th.name AS home_name,ta.name AS away_name FROM matches m JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id WHERE m.matchday_id=$1 AND m.status='played' ORDER BY m.id",[round.id]);
  if(!q.rowCount) return null;
  const matches=q.rows.map(m=>({home:m.home_name,away:m.away_name,h:Number(m.home_score),a:Number(m.away_score),homeFp:m.home_fantapoints===null?null:Number(m.home_fantapoints),awayFp:m.away_fantapoints===null?null:Number(m.away_fantapoints)}));
  const performances=matches.flatMap(m=>[
    {team:m.home,gf:m.h,ga:m.a,pts:m.h>m.a?3:m.h===m.a?1:0},
    {team:m.away,gf:m.a,ga:m.h,pts:m.a>m.h?3:m.a===m.h?1:0}
  ]);
  const best=[...performances].sort((a,b)=>b.pts-a.pts||(b.gf-b.ga)-(a.gf-a.ga)||b.gf-a.gf)[0];
  const worst=[...performances].sort((a,b)=>a.pts-b.pts||(a.gf-a.ga)-(b.gf-b.ga)||a.gf-b.gf)[0];
  const fmt=(value)=>value===null||value===undefined?"-":Number.isInteger(value)?String(value):String(Number(Number(value).toFixed(1)));
  const resultLines=matches.map(m=>"• "+m.home+" "+fmt(m.h)+"-"+fmt(m.a)+
    (m.homeFp!==null&&m.awayFp!==null?" | FP "+fmt(m.homeFp)+"-"+fmt(m.awayFp):"")+" "+m.away).join("\n");
  if(mode==="mvp") return "⭐ MIGLIORE GIORNATA "+round.number+"\n"+best.team+": "+best.gf+"-"+best.ga+", "+best.pts+" punti in classifica.";
  if(mode==="flop") return "🧱 PEGGIORE GIORNATA "+round.number+"\n"+worst.team+": "+worst.gf+"-"+worst.ga+", "+worst.pts+" punti in classifica.";
  if(mode==="pagelle") return "📝 PAGELLE | GIORNATA "+round.number+"\n\n"+
    [...performances].sort((a,b)=>b.pts-a.pts||(b.gf-b.ga)-(a.gf-a.ga)).map(p=>"• "+p.team+": "+p.gf+"-"+p.ga+" | "+p.pts+" pt").join("\n")+
    "\n\nMigliore: "+best.team+"\nPeggiore: "+worst.team+"\nValutazione basata sui risultati della lega, non sui voti dei singoli calciatori.";
  const standings=await pool.query(`
    WITH p AS (
      SELECT m.home_team_id AS team_id,m.home_score AS gf,m.away_score AS ga FROM matches m JOIN matchdays md ON md.id=m.matchday_id WHERE md.season_id=$1 AND m.status='played'
      UNION ALL
      SELECT m.away_team_id,m.away_score,m.home_score FROM matches m JOIN matchdays md ON md.id=m.matchday_id WHERE md.season_id=$1 AND m.status='played'
    ), stats AS (
      SELECT team_id,COUNT(*)::int AS played,
        COALESCE(SUM(CASE WHEN gf>ga THEN 3 WHEN gf=ga THEN 1 ELSE 0 END),0)::int AS calculated_points,
        COALESCE(SUM(gf),0)::int AS gf,COALESCE(SUM(ga),0)::int AS ga
      FROM p GROUP BY team_id
    ), latest AS (
      SELECT id FROM standings_snapshots WHERE season_id=$1
      ORDER BY captured_at DESC,id DESC LIMIT 1
    )
    SELECT t.name,COALESCE(sr.position,0)::int AS official_position,
      COALESCE(sr.points,st.calculated_points,0) AS pts,
      COALESCE(st.played,0)::int AS played,COALESCE(st.gf,0)::int AS gf,COALESCE(st.ga,0)::int AS ga
    FROM teams t
    LEFT JOIN stats st ON st.team_id=t.id
    LEFT JOIN standings_rows sr ON sr.team_id=t.id AND sr.snapshot_id=(SELECT id FROM latest)
    WHERE t.season_id=$1 AND t.is_active=TRUE
    ORDER BY CASE WHEN sr.position IS NULL THEN 1 ELSE 0 END,
      sr.position ASC NULLS LAST,COALESCE(sr.points,st.calculated_points,0) DESC,
      COALESCE(st.gf,0)-COALESCE(st.ga,0) DESC,COALESCE(st.gf,0) DESC,t.name
  `,[seasonId]);
  const rows=standings.rows;
  const table=rows.map((t,i)=>(Number(t.official_position)||i+1)+". "+t.name+" | "+t.pts+" pt | GF "+t.gf+" GS "+t.ga).join("\n");
  const goals=matches.reduce((n,m)=>n+m.h+m.a,0);
  const homeWins=matches.filter(m=>m.h>m.a).length;
  const awayWins=matches.filter(m=>m.a>m.h).length;
  const draws=matches.length-homeWins-awayWins;
  const featured=[...matches].sort((a,b)=>(b.h+b.a)-(a.h+a.a)||Math.abs(b.h-b.a)-Math.abs(a.h-a.a))[0];
  const headline=goals>=15?"GIORNATA DA GOL: "+goals+" reti complessive. Le difese hanno chiesto il cambio."
    :goals<=5?"GOL CON IL CONTAGOCCE: appena "+goals+" reti. Portieri protagonisti, attaccanti in sciopero."
    :"Giornata da "+goals+" gol: equilibrio, colpi esterni e verdetti pesanti.";
  const matchComments=matches.map(m=>{
    const diff=Math.abs(m.h-m.a),total=m.h+m.a;
    let comment;
    if(m.h===m.a) {
      comment=total>=6
        ? "Spettacolo e difese allegre: "+m.home+" e "+m.away+" si dividono la posta dopo una raffica di gol. Un punto a testa, ma per gli spettatori è stata una festa."
        : total===0
          ? "Uno 0-0 che sa di polvere e occasioni mancate: "+m.home+" e "+m.away+" si annullano senza trovare la scintilla."
          : "Nessuno riesce a scappare: "+m.home+" e "+m.away+" si prendono un punto a testa. Pareggio che muove poco la classifica e lascia entrambe con qualche rimpianto.";
    } else {
      const winner=m.h>m.a?m.home:m.away;
      const loser=m.h>m.a?m.away:m.home;
      const winningGoals=Math.max(m.h,m.a),losingGoals=Math.min(m.h,m.a);
      if(diff>=3) comment=winner+" travolge "+loser+": margine larghissimo e messaggio spedito a tutta la lega. Per "+loser+" giornata da archiviare in fretta.";
      else if(diff===2) comment=winner+" firma una vittoria convincente contro "+loser+". Due gol di margine e tre punti meritati, mentre gli avversari dovranno rimettere insieme i pezzi.";
      else if(total>=5) comment=winner+" la spunta in una partita ricca di gol contro "+loser+". Attacchi promossi, difese rimandate e tre punti che pesano.";
      else if(losingGoals>=2) comment=winner+" vince, ma "+loser+" vende cara la pelle e resta in partita fino alla fine. Sconfitta amara, non una resa.";
      else comment=winner+" porta a casa il risultato contro "+loser+" senza concedere troppo. Bottino pieno e avversari a mani vuote.";
      if(diff===1) comment+=" Successo di misura: vietato distrarsi fino al fischio finale.";
    }
    return "• "+m.home+" "+m.h+"-"+m.a+" "+m.away+"\n  "+comment;
  }).join("\n\n");
  const summary="La giornata consegna "+homeWins+" vittorie casalinghe, "+awayWins+" successi esterni e "+draws+" pareggi. ";
  const featuredText="La partita più ricca di gol è "+featured.home+"-"+featured.away+" ("+featured.h+"-"+featured.a+"), con "+(featured.h+featured.a)+" reti.";
  const comments=performances.map(p=>p.pts===3
    ?"• "+p.team+": vittoria "+p.gf+"-"+p.ga+", tre punti e morale alto."
    :p.pts===1
      ?"• "+p.team+": pareggio "+p.gf+"-"+p.ga+", un punto e qualche rimpianto."
      :"• "+p.team+": sconfitta "+p.gf+"-"+p.ga+", zero punti e settimana di riflessioni.").join("\n");
  return "📰 GAZZETTA DEL FULCHO\nEDIZIONE "+round.number+"\n\n🗞️ "+headline+"\n"+summary+featuredText+
    "\n\n⚽ RISULTATI\n"+resultLines+
    "\n\n🎙️ LA CRONACA, PARTITA PER PARTITA\n"+matchComments+
    "\n\n🗣️ IL PAGELLONE DELLE SQUADRE\n"+comments+
    "\n\n⭐ MIGLIORE: "+best.team+" ("+best.gf+"-"+best.ga+")"+
    "\n🧱 PEGGIORE: "+worst.team+" ("+worst.gf+"-"+worst.ga+")\n\n📊 CLASSIFICA\n"+table+
    "\n\n📈 "+goals+" gol in "+matches.length+" partite. Ogni commento è costruito sui risultati effettivamente importati.";
}
export async function sendAutomaticGazzetta(pool,sock,sendSafe,isAuthorized,seasonId,round,groupJid=null) {
  const target=groupJid || (await pool.query("SELECT group_jid FROM bot_authorized_group WHERE id=1")).rows[0]?.group_jid;
  if(!target || !sock || !(await isAuthorized(target))) return false;
  const baselineFlag="gazzetta_baseline:"+target;
  const baseline=await pool.query("INSERT INTO v2_feature_flags(flag) VALUES($1) ON CONFLICT DO NOTHING RETURNING flag",[baselineFlag]);
  if(baseline.rowCount) {
    await pool.query(`
      INSERT INTO gazzetta_matchday_sends(group_jid,matchday_id,edition_type)
      SELECT $1,md.id,'automatic'
      FROM matchdays md
      WHERE md.season_id=$2
        AND EXISTS(SELECT 1 FROM matches m WHERE m.matchday_id=md.id)
        AND NOT EXISTS(SELECT 1 FROM matches m WHERE m.matchday_id=md.id
          AND (m.status IS DISTINCT FROM 'played' OR m.home_score IS NULL OR m.away_score IS NULL))
      ON CONFLICT DO NOTHING
    `,[target,seasonId]);
    return false;
  }
  const reservation=await pool.query(`
    INSERT INTO gazzetta_matchday_sends(group_jid,matchday_id,edition_type)
    VALUES($1,$2,'automatic') ON CONFLICT DO NOTHING RETURNING matchday_id
  `,[target,round.id]);
  if(!reservation.rowCount) return false;
  try {
    const message=await buildGazzetta(pool,seasonId,round);
    if(!message) throw new Error("Nessun risultato per la giornata");
    const sent=await sendSafe(sock,target,{text:message});
    if(!sent) throw new Error("Invio non riuscito o bloccato");
    return true;
  } catch(error) {
    await pool.query("DELETE FROM gazzetta_matchday_sends WHERE group_jid=$1 AND matchday_id=$2 AND edition_type='automatic'",[target,round.id]);
    console.error("Invio Gazzetta automatica:",error?.message||error);
    return false;
  }
}

function normalizeClassicRole(value) {
  const role=String(value||"").trim().toUpperCase();
  if(["P","POR","PORTIERE","PORTIERI","GK"].includes(role)) return "P";
  if(["D","DIF","DIFENSORE","DIFENSORI","DEF"].includes(role)) return "D";
  if(["C","CEN","CENTROCAMPISTA","CENTROCAMPISTI","MID"].includes(role)) return "C";
  if(["A","ATT","ATTACCANTE","ATTACCANTI","FWD"].includes(role)) return "A";
  return "?";
}
async function loadLeagueContext(pool) {
  const active=await pool.query("SELECT id,name FROM seasons WHERE is_active=TRUE LIMIT 1");
  if(!active.rowCount) return "Nessuna stagione attiva o dati di lega non importati.";
  const sid=active.rows[0].id;
  const [standings,results,rosters]=await Promise.all([
    pool.query(`
      WITH p AS (
        SELECT m.home_team_id AS team_id,m.home_score AS gf,m.away_score AS ga FROM matches m JOIN matchdays md ON md.id=m.matchday_id WHERE md.season_id=$1 AND m.status='played'
        UNION ALL
        SELECT m.away_team_id,m.away_score,m.home_score FROM matches m JOIN matchdays md ON md.id=m.matchday_id WHERE md.season_id=$1 AND m.status='played'
      ), stats AS (
        SELECT team_id,COUNT(*)::int AS played,
          COALESCE(SUM(CASE WHEN gf>ga THEN 3 WHEN gf=ga THEN 1 ELSE 0 END),0)::int AS calculated_points,
          COALESCE(SUM(gf),0)::int AS gf,COALESCE(SUM(ga),0)::int AS ga
        FROM p GROUP BY team_id
      ), latest AS (
        SELECT id FROM standings_snapshots WHERE season_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1
      )
      SELECT t.name,COALESCE(sr.position,0)::int AS official_position,
        COALESCE(sr.points,st.calculated_points,0) AS pts,
        COALESCE(st.played,0)::int AS played,COALESCE(st.gf,0)::int AS gf,COALESCE(st.ga,0)::int AS ga
      FROM teams t LEFT JOIN stats st ON st.team_id=t.id
      LEFT JOIN standings_rows sr ON sr.team_id=t.id AND sr.snapshot_id=(SELECT id FROM latest)
      WHERE t.season_id=$1 AND t.is_active=TRUE
      ORDER BY CASE WHEN sr.position IS NULL THEN 1 ELSE 0 END, sr.position ASC NULLS LAST,
        COALESCE(sr.points,st.calculated_points,0) DESC,COALESCE(st.gf,0)-COALESCE(st.ga,0) DESC,COALESCE(st.gf,0) DESC,t.name
    `,[sid]),
    pool.query("SELECT md.number,th.name AS home,ta.name AS away,m.home_score,m.away_score FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id WHERE md.season_id=$1 AND m.status='played' ORDER BY md.number DESC,m.id DESC LIMIT 20",[sid]),
    pool.query("SELECT t.name AS team,p.name AS player,COALESCE(re.role_at_snapshot,p.role,'') AS role,rs.captured_at FROM teams t JOIN LATERAL(SELECT id,captured_at FROM roster_snapshots WHERE team_id=t.id ORDER BY captured_at DESC,id DESC LIMIT 1) rs ON TRUE JOIN roster_entries re ON re.snapshot_id=rs.id JOIN players p ON p.id=re.player_id WHERE t.season_id=$1 AND t.is_active=TRUE ORDER BY t.name,role,p.name",[sid])
  ]);
  const grouped=new Map();
  for(const x of rosters.rows) {
    if(!grouped.has(x.team)) grouped.set(x.team,{date:x.captured_at,players:[],counts:{P:0,D:0,C:0,A:0,unknown:0}});
    const g=grouped.get(x.team),r=normalizeClassicRole(x.role);
    g.players.push(x.player+" ("+r+")");
    if(r==="?") g.counts.unknown++; else g.counts[r]++;
  }
  const table=standings.rows.map((x,i)=>(i+1)+". "+x.name+": "+x.pts+" pt, "+x.played+" G, GF "+x.gf+", GS "+x.ga).join("\n");
  const recent=results.rows.slice().reverse().map(x=>"G"+x.number+": "+x.home+" "+x.home_score+"-"+x.away_score+" "+x.away).join("\n");
  const rosterText=[...grouped.entries()].map(([team,x])=>team+" | snapshot "+(x.date?new Date(x.date).toISOString().slice(0,10):"data non disponibile")+" | P "+x.counts.P+", D "+x.counts.D+", C "+x.counts.C+", A "+x.counts.A+", non riconosciuti "+x.counts.unknown+" | "+x.players.join(", ")).join("\n");
  return ("STAGIONE: "+(active.rows[0].name||"attiva")+"\nFORMATO: Fantacalcio Classic. Gli unici ruoli ammessi sono P, D, C, A. Nessun sottoruolo fantacalcistico.\n\nCLASSIFICA:\n"+(table||"Non disponibile")+"\n\nULTIMI RISULTATI:\n"+(recent||"Non disponibili")+"\n\nULTIMI SNAPSHOT ROSE:\n"+(rosterText||"Rose non importate o snapshot assenti.")).slice(0,18000);
}

async function askAI(pool,userJid,question,context="",maxTokens=700) {
  const key=(process.env.AI_API_KEY||process.env.GROQ_API_KEY||"").trim();
  if(!key) return "🤖 AI non ancora attiva: manca AI_API_KEY (oppure GROQ_API_KEY) nelle variabili del servizio. Tutte le altre funzioni restano disponibili.";
  const usage=await pool.query(`
    INSERT INTO ai_usage_daily(user_jid,usage_date,request_count)
    VALUES($1,(NOW() AT TIME ZONE 'Europe/Rome')::date,1)
    ON CONFLICT(user_jid,usage_date)
    DO UPDATE SET request_count=ai_usage_daily.request_count+1,updated_at=NOW()
    WHERE ai_usage_daily.request_count < $2
    RETURNING request_count
  `,[userJid,AI_DAILY_LIMIT]);
  if(!usage.rowCount) {
    const count=await pool.query("SELECT request_count FROM ai_usage_daily WHERE user_jid=$1 AND usage_date=(NOW() AT TIME ZONE 'Europe/Rome')::date",[userJid]);
    return `⏳ Hai raggiunto il limite di ${AI_DAILY_LIMIT} richieste AI per oggi (${count.rows[0]?.request_count||AI_DAILY_LIMIT}/${AI_DAILY_LIMIT}). Si azzera a mezzanotte italiana.`;
  }
  const endpoint=process.env.AI_API_URL||"https://api.groq.com/openai/v1/chat/completions";
  const model=process.env.AI_MODEL||"openai/gpt-oss-120b";
  try {
    const response=await fetch(endpoint,{method:"POST",headers:{"Authorization":`Bearer ${key}`,"Content-Type":"application/json"},
      body:JSON.stringify({model,temperature:0.4,max_tokens:maxTokens,messages:[
        {role:"system",content:"Sei l'assistente ufficiale di Fantafulcho. Rispondi in italiano. La lega usa il formato Fantacalcio Classic: considera esclusivamente P, D, C, A. È vietato inventare sottoruoli come terzino, centrale, mediano, ala o punta e considerarli ruoli fantacalcistici. Quando analizzi una rosa, inizia dai conteggi P/D/C/A e dalla copertura numerica; segnala i ruoli non riconosciuti. Non attribuire qualità, titolarità, voti, quotazioni, infortuni o statistiche ai calciatori senza dati aggiornati verificabili. Il contesto fornito è la fonte primaria per rose, classifica e risultati. Specifica quando uno snapshot è vecchio o mancante. Distingui fatti, stime e opinioni. Se la domanda è generale, rispondi normalmente."},
        {role:"user",content:`Contesto verificato della lega:\n${context||"Non disponibile"}\n\nRichiesta:\n${question}`}
      ]}),signal:AbortSignal.timeout(25000)});
    const data=await response.json().catch(()=>({}));
    if(!response.ok) {
      console.error("Errore provider AI:",response.status,data?.error?.message||"");
      return "⚠️ Il servizio AI non è disponibile in questo momento. Riprova più tardi.";
    }
    const answer=data?.choices?.[0]?.message?.content?.trim();
    return answer?`🤖 FANTAFULCHO AI\n\n${answer}`:"L'AI non ha restituito una risposta utilizzabile.";
  } catch(error) {
    console.error("Richiesta AI:",error?.message||error);
    return "⚠️ Non riesco a raggiungere il servizio AI in questo momento.";
  }
}


async function fetchTradeRoster(pool, teamName) {
  const team = await pool.query(`
    SELECT t.id,t.name FROM teams t JOIN seasons s ON s.id=t.season_id
    WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) LIMIT 1
  `, [teamName]);
  if (!team.rowCount) return { error: "Squadra non trovata: " + teamName };
  const roster = await pool.query(`
    SELECT p.id,p.name,COALESCE(re.role_at_snapshot,p.role,'') AS role,
      re.purchase_price,rs.captured_at
    FROM roster_snapshots rs
    JOIN roster_entries re ON re.snapshot_id=rs.id
    JOIN players p ON p.id=re.player_id
    WHERE rs.id=(SELECT id FROM roster_snapshots WHERE team_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1)
    ORDER BY role,p.name
  `, [team.rows[0].id]);
  if (!roster.rowCount) return { error: "Rosa non importata o snapshot assente per " + team.rows[0].name + "." };
  const counts={P:0,D:0,C:0,A:0,non_riconosciuti:0};
  for (const p of roster.rows) { const role=normalizeClassicRole(p.role); if(role==="?") counts.non_riconosciuti++; else counts[role]++; }
  return { team:team.rows[0], players:roster.rows.map(p=>({...p,classicRole:normalizeClassicRole(p.role)})), counts, capturedAt:roster.rows[0].captured_at };
}

function tradeRosterPrompt(roster) {
  return roster.players.map(p=>p.name+" ("+p.classicRole+")").join(", ") +
    "\nCopertura: P "+roster.counts.P+", D "+roster.counts.D+", C "+roster.counts.C+", A "+roster.counts.A+
    ", ruoli non riconosciuti "+roster.counts.non_riconosciuti+
    ". Snapshot: "+(roster.capturedAt?new Date(roster.capturedAt).toISOString():"non disponibile");
}

async function evaluateTradeCommand(pool,mittente,testo) {
  const raw=testo.replace(/^!valutascambio\s*/i,"").trim();
  const sides=raw.split(/\s+\\|\s+|\s+vs\s+/i);
  if(sides.length!==2) return "Formato: !valutascambio Squadra 1: Giocatore A, Giocatore B | Squadra 2: Giocatore C";
  const parseSide=s=>{const i=s.indexOf(":");return i<1?null:{team:s.slice(0,i).trim(),players:s.slice(i+1).split(",").map(x=>x.trim()).filter(Boolean)};};
  const a=parseSide(sides[0]),b=parseSide(sides[1]);
  if(!a||!b||!a.players.length||!b.players.length) return "Indica per entrambe le squadre il nome e almeno un giocatore dopo i due punti.";
  const [ra,rb]=await Promise.all([fetchTradeRoster(pool,a.team),fetchTradeRoster(pool,b.team)]);
  if(ra.error||rb.error) return ra.error||rb.error;
  const validate=(side,roster)=>side.players.map(name=>roster.players.find(p=>p.name.toLocaleLowerCase("it-IT")===name.toLocaleLowerCase("it-IT")));
  const pa=validate(a,ra),pb=validate(b,rb);
  if(pa.some(x=>!x)) return "Non trovo uno o più giocatori indicati nella rosa attuale di "+ra.team.name+". Controlla nomi e ultimo Excel importato.";
  if(pb.some(x=>!x)) return "Non trovo uno o più giocatori indicati nella rosa attuale di "+rb.team.name+". Controlla nomi e ultimo Excel importato.";
  const context="SCAMBIO PROPOSTO:\n"+ra.team.name+" cede: "+pa.map(p=>p.name+" ("+p.classicRole+")").join(", ")+"\n"+
    rb.team.name+" cede: "+pb.map(p=>p.name+" ("+p.classicRole+")").join(", ")+"\n\nROSA COMPLETA "+ra.team.name+":\n"+tradeRosterPrompt(ra)+
    "\n\nROSA COMPLETA "+rb.team.name+":\n"+tradeRosterPrompt(rb);
  return askAI(pool,mittente,
    "Valuta questo scambio in modo equilibrato per entrambe le squadre. Spiega chi guadagna e chi rischia, l'impatto sui reparti Classic P/D/C/A e la copertura numerica prima e dopo. Dai un giudizio separato per entrambe e una conclusione. Usa solo i dati delle rose forniti per i fatti. Non inventare quotazioni, voti, titolarità, infortuni o statistiche; se mancano, dichiara che la valutazione tecnica dei singoli è limitata. Non dare per scontato che i giocatori abbiano valore uguale solo perché sono nello stesso ruolo.\n"+context, "");
}

async function suggestTradePlayer(pool,mittente,testo) {
  const requested=testo.replace(/^!consigliascambio\s*/i,"").trim();
  let teamName=requested;
  if(!teamName) {
    const linked=await pool.query("SELECT t.name FROM legends_profiles p JOIN teams t ON t.id=p.team_id JOIN seasons s ON s.id=t.season_id WHERE p.whatsapp_jid=$1 AND s.is_active=TRUE LIMIT 1",[mittente]);
    teamName=linked.rows[0]?.name||"";
  }
  if(!teamName) return "Usa !consigliascambio Nome Squadra oppure collega prima la tua squadra con !collega Nome Squadra.";
  const roster=await fetchTradeRoster(pool,teamName);
  if(roster.error) return roster.error;
  return askAI(pool,mittente,
    "Analizza questa rosa e suggerisci quale giocatore o quali 2 giocatori sarebbe più sensato mettere sul mercato per uno scambio. Parti dai conteggi P/D/C/A e dalla copertura numerica. Individua eventuali reparti in sovrabbondanza e non indebolire reparti già corti. Per ogni candidato spiega perché potrebbe essere cedibile e quale ruolo/reparto cercare in cambio. Non inventare titolarità, rendimento, quotazioni, infortuni o statistiche: con i soli dati di rosa puoi fare una prima valutazione strutturale, non una valutazione assoluta del valore del calciatore. Se i dati non bastano, dillo.\nSquadra: "+roster.team.name+"\n"+tradeRosterPrompt(roster), "");
}

export async function handleV2Command({pool,mittente,testo,comando,mittentiPossibili=[]}) {

  if(comando==="!formazione"||comando.startsWith("!formazione ")) {
    return buildFormation({pool,mittente,testo,mittentiPossibili,askAI,normalizeRole:normalizeClassicRole});
  }

  if(comando==="!valutascambio"||comando.startsWith("!valutascambio ")) {
    if(comando==="!valutascambio") return "Usa: !valutascambio Squadra 1: Giocatore A | Squadra 2: Giocatore B";
    return evaluateTradeCommand(pool,mittente,testo);
  }
  if(comando==="!consigliascambio"||comando.startsWith("!consigliascambio ")) {
    return suggestTradePlayer(pool,mittente,testo);
  }

  if(comando==="!giornale"||comando==="!pagelle"||comando==="!mvp"||comando==="!flop") {
    const active=await pool.query("SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1");
    if(!active.rowCount) return "Non è configurata una stagione attiva.";
    const round=await latestFinalizedMatchday(pool,active.rows[0].id);
    if(!round) return "Non c'è ancora una giornata completamente conclusa e disponibile.";
    return await buildGazzetta(pool,active.rows[0].id,round,comando==="!pagelle"?"pagelle":comando==="!mvp"?"mvp":comando==="!flop"?"flop":"full")||"Gazzetta non disponibile.";
  }
  if(comando==="!trash"||comando==="!processo") {
    const active=await pool.query("SELECT id FROM seasons WHERE is_active=TRUE LIMIT 1");
    if(!active.rowCount) return "Non è configurata una stagione attiva.";
    const round=await latestFinalizedMatchday(pool,active.rows[0].id);
    if(!round) return "Aspettiamo la prima giornata conclusa per aprire il processo.";
    const q=await pool.query(`
      SELECT t.name,m.home_score,m.away_score,
        CASE WHEN m.home_team_id=t.id THEN m.home_score ELSE m.away_score END AS gf,
        CASE WHEN m.home_team_id=t.id THEN m.away_score ELSE m.home_score END AS ga
      FROM matches m JOIN teams t ON t.id IN (m.home_team_id,m.away_team_id)
      WHERE m.matchday_id=$1 AND m.status='played'
    `,[round.id]);
    const sorted=q.rows.sort((a,b)=>(Number(a.gf)>Number(a.ga)?3:Number(a.gf)===Number(a.ga)?1:0)-(Number(b.gf)>Number(b.ga)?3:Number(b.gf)===Number(b.ga)?1:0)||Number(a.gf)-Number(b.gf));
    const flop=sorted[0];
    if(!flop) return "Dati della giornata non disponibili.";
    const diff=Number(flop.gf)-Number(flop.ga);
    const lines=diff<=-4?[
      "Siete una banda di incapaci: quattro schiaffi, zero dignità e una figura di merda che si vede dalla luna. Spegnete tutto e restituite la password della lega.",
      "Avete fatto così schifo che pure il calendario si vergogna di avervi programmato. Una squadra di pagliacci con la panchina gestita da un criceto.",
      "Non avete giocato: avete fatto beneficenza. Avete regalato punti, morale e probabilmente pure la merenda agli avversari. Fenomeni al contrario."
    ]:diff<0?[
      "Siete una banda di pippe senza un piano: l’avversario ha vinto praticamente contro il nulla. Fatevi un esame di coscienza, se ne avete una.",
      "Rosa da discount scaduto, gestione da dilettanti e scelte da rincoglioniti. Avete costruito un disastro e poi lo avete pure schierato.",
      "Siete dei pagliacci: zero idee, zero palle e una sconfitta meritata. Le scuse tenetele, non valgono nemmeno un credito."
    ]:diff===0?[
      "Pareggio da squadre senza attributi: avete avuto una giornata intera per fare qualcosa e avete prodotto solo una prestazione di merda.",
      "Non siete riusciti nemmeno a perdere con dignità: prestazione da circo, allenatore in confusione e squadra senza uno straccio di orgoglio.",
      "Un punto strappato con il culo e una prestazione da denuncia. Chi vi ha costruito la rosa andrebbe interrogato."
    ]:[
      "Avete vinto, ma non montatevi la testa: una vittoria non trasforma una rosa da discount in una corazzata.",
      "Tre punti portati a casa, ma il gioco resta un appello disperato alla fortuna. Godetevela finché dura, fenomeni.",
      "Vittoria registrata. Miracolo archiviato. Alla prossima giornata tornerete probabilmente a fare i soliti disastri."
    ];
    const roast=lines[(Number(round.number)+String(flop.name).length)%lines.length];
    return comando==="!processo"
      ? "⚖️ PROCESSO FANTAFULCHO | GIORNATA "+round.number+"\n\nImputata: "+flop.name+"\nRisultato: "+flop.gf+"-"+flop.ga+"\n\nACCUSA: "+(diff<0?"incapacità gestionale e naufragio sportivo":diff===0?"mediocrità agonistica aggravata":"vittoria ottenuta senza prove di particolare competenza")+".\nDIFESA: "+roast+"\nSENTENZA: condanna allo sfottò pubblico fino alla prossima giornata. Nessuna attenuante."
      : "🔥 TRASH TALK | GIORNATA "+round.number+"\n\n"+flop.name+" ("+flop.gf+"-"+flop.ga+"):\n"+roast+"\n\nIl tabellino non mente. Voi invece avete finito le scuse.";
  }
  if(comando==="!record") {
    const q=await pool.query(`
      WITH p AS (
        SELECT m.home_team_id AS team_id,m.home_score AS gf,m.away_score AS ga FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id WHERE s.is_active=TRUE AND m.status='played'
        UNION ALL SELECT m.away_team_id,m.away_score,m.home_score FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id WHERE s.is_active=TRUE AND m.status='played'
      )
      SELECT t.name,COALESCE(MAX(p.gf),0)::int AS best_for,COALESCE(MAX(p.ga),0)::int AS worst_against,COALESCE(SUM(p.gf),0)::int AS goals_for,COALESCE(SUM(p.ga),0)::int AS goals_against
      FROM teams t JOIN seasons s ON s.id=t.season_id LEFT JOIN p ON p.team_id=t.id
      WHERE s.is_active=TRUE AND t.is_active=TRUE GROUP BY t.id,t.name
    `);
    if(!q.rowCount) return "Record non disponibili.";
    const best=Math.max(...q.rows.map(x=>Number(x.best_for))),worst=Math.max(...q.rows.map(x=>Number(x.worst_against)));
    const attack=[...q.rows].sort((a,b)=>Number(b.goals_for)-Number(a.goals_for))[0];
    const defence=[...q.rows].sort((a,b)=>Number(b.goals_against)-Number(a.goals_against))[0];
    return "🏅 RECORD FANTAFULCHO\n\n"+
      "⚽ Più gol segnati in una partita: "+q.rows.filter(x=>Number(x.best_for)===best).map(x=>x.name).join(", ")+` (${best})\n`+
      "🧱 Più gol subiti in una partita: "+q.rows.filter(x=>Number(x.worst_against)===worst).map(x=>x.name).join(", ")+` (${worst})\n`+
      `🔥 Miglior attacco complessivo: ${attack.name} (${attack.goals_for})\n🥅 Peggior difesa complessiva: ${defence.name} (${defence.goals_against})`;
  }
  if(comando==="!casa"||comando==="!trasferta") {
    const home=comando==="!casa";
    const teamCol=home?"home_team_id":"away_team_id",gf=home?"home_score":"away_score",ga=home?"away_score":"home_score";
    const q=await pool.query(`
      SELECT t.name,COUNT(*)::int AS played,
        COUNT(*) FILTER(WHERE m.${gf}>m.${ga})::int AS wins,
        COUNT(*) FILTER(WHERE m.${gf}=m.${ga})::int AS draws,
        COUNT(*) FILTER(WHERE m.${gf}<m.${ga})::int AS losses,
        COALESCE(SUM(m.${gf}),0)::int AS gf,COALESCE(SUM(m.${ga}),0)::int AS ga
      FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id
      JOIN teams t ON t.id=m.${teamCol}
      WHERE s.is_active=TRUE AND m.status='played' GROUP BY t.id,t.name
      ORDER BY (COUNT(*) FILTER(WHERE m.${gf}>m.${ga})*3+COUNT(*) FILTER(WHERE m.${gf}=m.${ga})) DESC,
        (SUM(m.${gf})-SUM(m.${ga})) DESC
    `);
    return (home?"🏠 CLASSIFICA IN CASA":"🚌 CLASSIFICA IN TRASFERTA")+"\n\n"+
      (q.rowCount?q.rows.map((x,i)=>`${i+1}. ${x.name} | ${x.wins*3+x.draws} pt | ${x.wins}V ${x.draws}N ${x.losses}P | ${x.gf}-${x.ga}`).join("\n"):"Dati non disponibili.");
  }
  if(comando.startsWith("!andamento ")) {
    const name=testo.slice("!andamento".length).trim();
    const q=await pool.query(`
      SELECT md.number,m.home_score,m.away_score,
        CASE WHEN m.home_team_id=t.id THEN 'home' ELSE 'away' END AS side,
        th.name AS home_name,ta.name AS away_name
      FROM teams t JOIN seasons s ON s.id=t.season_id
      JOIN matches m ON (m.home_team_id=t.id OR m.away_team_id=t.id) JOIN matchdays md ON md.id=m.matchday_id
      JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id
      WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) AND m.status='played'
      ORDER BY md.number DESC LIMIT 10
    `,[name]);
    if(!q.rowCount) return "Squadra non trovata oppure nessun risultato disponibile.";
    const team=q.rows[0].side==="home"?q.rows[0].home_name:q.rows[0].away_name;
    const lines=q.rows.reverse().map(x=>{
      const gf=Number(x.side==="home"?x.home_score:x.away_score),ga=Number(x.side==="home"?x.away_score:x.home_score);
      return `G${x.number}: ${gf}-${ga} (${gf>ga?"V":gf===ga?"N":"P"})`;
    });
    return `📈 ANDAMENTO ${team}\n\n${lines.join("\n")}\n\nV = vittoria, N = pareggio, P = sconfitta.`;
  }
  if(comando.startsWith("!scontri ")) {
    const names=testo.slice("!scontri".length).trim().split(/\s+vs\s+/i);
    if(names.length!==2) return "Usa: !scontri Squadra 1 vs Squadra 2";
    const q=await pool.query(`
      SELECT md.number,th.name AS home,ta.name AS away,m.home_score,m.away_score
      FROM matches m JOIN matchdays md ON md.id=m.matchday_id JOIN seasons s ON s.id=md.season_id
      JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id
      WHERE s.is_active=TRUE AND m.status='played'
        AND ((LOWER(th.name)=LOWER($1) AND LOWER(ta.name)=LOWER($2)) OR (LOWER(th.name)=LOWER($2) AND LOWER(ta.name)=LOWER($1)))
      ORDER BY md.number
    `,[names[0].trim(),names[1].trim()]);
    return q.rowCount?"⚔️ SCONTRI DIRETTI\n\n"+q.rows.map(x=>`G${x.number}: ${x.home} ${x.home_score}-${x.away_score} ${x.away}`).join("\n"):"Nessuno scontro diretto disponibile per queste squadre.";
  }
  if(comando.startsWith("!domanda ")) {
    const question=testo.slice("!domanda".length).trim();
    if(!question) return "Scrivi !domanda seguito dalla tua domanda.";
    const context=await loadLeagueContext(pool);
    return askAI(pool,mittente,question,context);
  }
  if(comando==="!analisirosa"||comando.startsWith("!analisirosa ")) {
    const name=testo.slice("!analisirosa".length).trim();
    const profile=name?null:await pool.query("SELECT t.name FROM legends_profiles p JOIN teams t ON t.id=p.team_id WHERE p.whatsapp_jid=$1 LIMIT 1",[mittente]);
    const target=name||profile?.rows[0]?.name;
    if(!target) return "Usa !analisirosa Nome Squadra oppure collega prima il profilo Legends.";
    const roster=await pool.query(`
      SELECT p.name,COALESCE(re.role_at_snapshot,p.role,'') AS role,rs.captured_at
      FROM teams t JOIN seasons s ON s.id=t.season_id
      JOIN LATERAL(SELECT id,captured_at FROM roster_snapshots WHERE team_id=t.id ORDER BY captured_at DESC,id DESC LIMIT 1) rs ON TRUE
      JOIN roster_entries re ON re.snapshot_id=rs.id JOIN players p ON p.id=re.player_id
      WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) ORDER BY role,p.name
    `,[target]);
    if(!roster.rowCount) return "Rosa non trovata o snapshot non disponibile. I dati devono prima essere importati.";
    const counts={P:0,D:0,C:0,A:0,unknown:0};
    const players=roster.rows.map(x=>{const role=normalizeClassicRole(x.role);if(role==="?")counts.unknown++;else counts[role]++;return x.name+" ("+role+")";});
    const snapshot=roster.rows[0]?.captured_at;
    const context=await loadLeagueContext(pool);
    const summary="Squadra: "+target+". Formato Classic, ruoli P/D/C/A. Conteggi: P "+counts.P+", D "+counts.D+", C "+counts.C+", A "+counts.A+", non riconosciuti "+counts.unknown+". Snapshot: "+(snapshot?new Date(snapshot).toISOString():"data non disponibile")+". Giocatori: "+players.join(", ")+".";
    return askAI(pool,mittente,"Analizza la rosa in modo rigoroso. Inizia dai conteggi P/D/C/A, valuta la copertura numerica e segnala eventuali squilibri. Non usare sottoruoli e non inventare moduli, voti, quotazioni, titolarità o statistiche mancanti. Se non hai dati sufficienti per giudicare la qualità dei singoli, dillo chiaramente. "+summary,context);
  }
  return null;
}
