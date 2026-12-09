function norm(v) {
  return String(v || "").toLocaleLowerCase("it-IT").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

async function searchNews(query, key) {
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      query, search_depth: "basic", topic: "news", max_results: 5,
      chunks_per_source: 3, time_range: "week", include_published_date: true,
      include_raw_content: false, country: "italy", language: "it"
    }),
    signal: AbortSignal.timeout(20000)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.detail?.error || "Ricerca web non disponibile (" + r.status + ")");
  return Array.isArray(d.results) ? d.results : [];
}

export async function buildFormation({ pool, mittente, testo, mittentiPossibili = [], askAI, normalizeRole }) {
  const wanted = testo.replace(/^!formazione\s*/i, "").trim();
  const ids = [...new Set([mittente, ...mittentiPossibili].filter(Boolean))];
  let teamName = wanted;
  if (!teamName) {
    const linked = await pool.query(
      "SELECT t.name FROM legends_profiles p JOIN teams t ON t.id=p.team_id JOIN seasons s ON s.id=t.season_id WHERE p.whatsapp_jid=ANY($1::text[]) AND s.is_active=TRUE AND t.is_active=TRUE ORDER BY p.updated_at DESC LIMIT 1",
      [ids]
    );
    teamName = linked.rows[0]?.name || "";
  }
  if (!teamName) return "Collega prima la tua squadra con !collega Nome Squadra, oppure usa !formazione Nome Squadra.";

  const team = await pool.query(
    "SELECT t.id,t.name FROM teams t JOIN seasons s ON s.id=t.season_id WHERE s.is_active=TRUE AND t.is_active=TRUE AND LOWER(t.name)=LOWER($1) LIMIT 1",
    [teamName]
  );
  if (!team.rowCount) return "Non trovo la squadra " + teamName + " tra quelle attive di Fantafulcho.";

  const rr = await pool.query(
    "SELECT p.name,COALESCE(re.role_at_snapshot,p.role,'') AS role,rs.captured_at FROM roster_snapshots rs JOIN roster_entries re ON re.snapshot_id=rs.id JOIN players p ON p.id=re.player_id WHERE rs.id=(SELECT id FROM roster_snapshots WHERE team_id=$1 ORDER BY captured_at DESC,id DESC LIMIT 1) ORDER BY p.name",
    [team.rows[0].id]
  );
  if (!rr.rowCount) return "La rosa di " + team.rows[0].name + " non è importata. Aggiornala prima con l'Excel.";
  const roster = rr.rows.map(p => ({name:p.name,role:normalizeRole(p.role)})).filter(p => ["P","D","C","A"].includes(p.role));
  if (roster.length < 11) return "La rosa contiene meno di 11 giocatori con ruolo Classic riconosciuto. Formazione non disponibile.";

  const dr = await pool.query(
    "SELECT md.id,md.number FROM matchdays md JOIN seasons s ON s.id=md.season_id WHERE s.is_active=TRUE AND EXISTS(SELECT 1 FROM matches m WHERE m.matchday_id=md.id AND m.status='scheduled') ORDER BY md.number LIMIT 1"
  );
  if (!dr.rowCount) return "Non trovo una prossima giornata programmata.";
  const round = dr.rows[0];
  const op = await pool.query(
    "SELECT th.name AS home,ta.name AS away FROM matches m JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id WHERE m.matchday_id=$1 AND (m.home_team_id=$2 OR m.away_team_id=$2) LIMIT 1",
    [round.id,team.rows[0].id]
  );
  const opponent = op.rows[0] ? (op.rows[0].home === team.rows[0].name ? op.rows[0].away : op.rows[0].home) : "non disponibile";

  const tk = (process.env.TAVILY_API_KEY || "").trim();
  if (!tk) return "Per controllare infortuni, squalifiche e probabili formazioni serve TAVILY_API_KEY nelle variabili di ReverHost. Tavily offre 1.000 ricerche gratuite al mese senza carta. Non ti mando una formazione basata su dati vecchi.";
  if (!(process.env.AI_API_KEY || process.env.GROQ_API_KEY || "").trim()) return "Manca AI_API_KEY (oppure GROQ_API_KEY) nelle variabili di ReverHost.";

  let lists;
  try {
    lists = await Promise.all(["P","D","C","A"].map(role => {
      const names = roster.filter(p => p.role === role).map(p => p.name);
      return names.length ? searchNews(
        "Serie A 2026/27 giornata " + round.number + " probabili formazioni titolari infortunati squalificati indisponibili: " + names.join(", "),
        tk
      ) : [];
    }));
  } catch (e) {
    console.error("Ricerca formazione:",e?.message || e);
    return "Non riesco a recuperare notizie aggiornate. Nessuna formazione inviata, riprova più tardi.";
  }

  const map = new Map();
  for (const list of lists) for (const x of list) if (x.url && !map.has(x.url)) {
    map.set(x.url,{title:String(x.title || "Fonte").slice(0,150),url:String(x.url),date:x.published_date || "",content:String(x.content || "").slice(0,1200)});
  }
  const sources = [...map.values()].slice(0,16);
  if (!sources.length) return "Non ho trovato fonti aggiornate sufficienti. Non preparo una formazione alla cieca.";

  const sourceText = sources.map((s,i) => "["+(i+1)+"] "+s.title+" "+s.date+"\n"+s.url+"\n"+s.content).join("\n\n");
  const playerText = roster.map(p => p.name+" ("+p.role+")").join("\n");
  const snapshot = rr.rows[0].captured_at ? new Date(rr.rows[0].captured_at).toLocaleDateString("it-IT") : "non disponibile";
  const context = "Squadra: "+team.rows[0].name+"\nGiornata: "+round.number+" | Avversario Fantafulcho: "+opponent+
    "\nRosa aggiornata: "+snapshot+"\nROSA ESATTA:\n"+playerText+"\n\nFONTI WEB RECENTI:\n"+sourceText;
  const prompt = [
    "Scegli la migliore formazione Classic per la prossima giornata di Serie A.",
    "Usa solo nomi e ruoli della rosa. Non inventare club, avversari, titolarità, infortuni, forma fisica o statistiche.",
    "Non schierare giocatori indicati dalle fonti come infortunati, squalificati, non convocati o indisponibili.",
    "Ogni titolare deve essere supportato da almeno una fonte numerata. Status consentiti: titolare probabile oppure da verificare. Se non riesci a verificare 11 giocatori, imposta insufficient_data=true e spiega cosa manca.",
    "Confronta 3-4-3, 3-5-2, 4-3-3, 4-4-2, 4-5-1, 5-3-2, 5-4-1. Considera il modificatore difesa, senza scegliere 4+ difensori se non conviene.",
    "Valuta avversario, forma recente della squadra, probabilità di minutaggio e notizie. Non confondere forma della squadra e condizione fisica del singolo.",
    "Rispondi SOLO JSON valido, senza markdown, struttura: {\"insufficient_data\":false,\"module\":\"4-3-3\",\"starters\":[{\"name\":\"nome esatto\",\"role\":\"P\",\"status\":\"titolare probabile\",\"reason\":\"motivo\",\"sources\":[1]}],\"bench\":[{\"name\":\"nome esatto\",\"role\":\"D\",\"reason\":\"motivo\"}],\"defence_modifier\":\"valutazione\",\"notes\":[\"nota\"],\"source_ids\":[1]}.",
    "Gli 11 titolari devono essere esattamente 1 P e i numeri D/C/A del modulo. Se dati insufficienti: {\"insufficient_data\":true,\"reason\":\"...\",\"missing\":[\"...\"]}."
  ].join("\n");
  const ai = await askAI(pool,mittente,prompt,context,1800);
  const raw = String(ai).replace(/^🤖 FANTAFULCHO AI\s*/i,"").trim();
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return "L'AI non ha prodotto una formazione verificabile. Nessuna formazione inviata.";
  let out;
  try { out = JSON.parse(raw.slice(a,b+1)); } catch { return "La risposta AI non ha superato i controlli. Nessuna formazione inviata."; }
  if (out.insufficient_data) return "⚠️ DATI INSUFFICIENTI\n\n"+String(out.reason || "Le fonti non verificano abbastanza titolari.")+
    (Array.isArray(out.missing) ? "\n\nDa verificare:\n• "+out.missing.slice(0,8).join("\n• ") : "")+
    "\n\nPreferisco non consigliarti giocatori potenzialmente indisponibili.";

  const mod = String(out.module || "").match(/^([345])-([3456])-([123])$/);
  const byName = new Map(roster.map(p => [norm(p.name),p]));
  const starters = Array.isArray(out.starters) ? out.starters : [];
  if (!mod || starters.length !== 11) return "Formazione bloccata: modulo o numero titolari non valido.";
  const counts = {P:0,D:0,C:0,A:0}, used = new Set();
  for (const p of starters) {
    const k=norm(p.name), found=byName.get(k), status=String(p.status || "").toLowerCase();
    if (!found || used.has(k) || found.role !== p.role) return "Formazione bloccata: nome duplicato, giocatore fuori rosa o ruolo errato.";
    if ((!status.includes("probabile") && !status.includes("verificare")) || /infortun|squalificat|indispon|non convocat|out\b/i.test(status)) return "Formazione bloccata: stato di disponibilità non valido.";
    if (!Array.isArray(p.sources) || !p.sources.some(n => Number.isInteger(n) && n>=1 && n<=sources.length)) return "Formazione bloccata: manca una fonte per un titolare.";
    used.add(k); counts[found.role]++;
  }
  if (counts.P!==1 || counts.D!==Number(mod[1]) || counts.C!==Number(mod[2]) || counts.A!==Number(mod[3])) return "Formazione bloccata: ruoli non coerenti con il modulo.";

  const labels={P:"PORTIERE",D:"DIFENSORI",C:"CENTROCAMPISTI",A:"ATTACCANTI"};
  const groups=["P","D","C","A"].map(role=>labels[role]+"\n"+starters.filter(p=>p.role===role).map(p=>
    "• "+p.name+" ["+p.status+"]\n  "+String(p.reason || "Scelta tecnica")+" (fonte "+p.sources.map(n=>"["+n+"]").join(" ")+")"
  ).join("\n")).join("\n\n");
  const bench=(Array.isArray(out.bench)?out.bench:[]).slice(0,7).map(p=>{
    const f=byName.get(norm(p.name)); return f && !used.has(norm(p.name)) ? "• "+f.name+" ("+f.role+") - "+String(p.reason || "alternativa") : null;
  }).filter(Boolean).join("\n");
  const refs=(Array.isArray(out.source_ids)?[...new Set(out.source_ids)]:[]).filter(n=>Number.isInteger(n)&&n>=1&&n<=sources.length).slice(0,8)
    .map(n=>"["+n+"] "+sources[n-1].title+"\n"+sources[n-1].url).join("\n");
  return "⚽ FORMAZIONE CONSIGLIATA | "+team.rows[0].name+"\nGiornata "+round.number+" | Avversario Fantafulcho: "+opponent+
    "\nModulo: "+out.module+"\n\n"+groups+(bench?"\n\n🪑 PANCHINA\n"+bench:"")+
    "\n\n🛡️ MODIFICATORE DIFESA\n"+String(out.defence_modifier || "Valutazione non disponibile")+
    (Array.isArray(out.notes)&&out.notes.length?"\n\n📌 NOTE\n• "+out.notes.slice(0,4).join("\n• "):"")+
    "\n\n🔎 FONTI CONSULTATE\n"+(refs || "Fonti consultate.")+
    "\n\n⚠️ Le probabili formazioni non sono ufficiali: controlla le formazioni ufficiali prima del calcio d'inizio.";
}
