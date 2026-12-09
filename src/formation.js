function norm(v) {
  return String(v || "").toLocaleLowerCase("it-IT").normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

async function searchNews(query, key, depth = "basic") {
  const payload = {
    query,
    search_depth: depth,
    topic: "general",
    max_results: depth === "advanced" ? 7 : 6,
    include_raw_content: false,
    include_answer: false,
    country: "italy",
    time_range: "week"
  };
  if (depth === "advanced") payload.chunks_per_source = 3;
  const r = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(25000)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d?.detail?.error || "Ricerca web non disponibile (" + r.status + ")");
  return Array.isArray(d.results) ? d.results : [];
}

function cleanText(value, max = 500) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, max);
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
  if (!dr.rowCount) return "Non trovo una prossima giornata programmata nel calendario Fantafulcho.";
  const round = dr.rows[0];
  const op = await pool.query(
    "SELECT th.name AS home,ta.name AS away FROM matches m JOIN teams th ON th.id=m.home_team_id JOIN teams ta ON ta.id=m.away_team_id WHERE m.matchday_id=$1 AND (m.home_team_id=$2 OR m.away_team_id=$2) LIMIT 1",
    [round.id,team.rows[0].id]
  );
  const opponent = op.rows[0] ? (op.rows[0].home === team.rows[0].name ? op.rows[0].away : op.rows[0].home) : "non disponibile";

  const tk = (process.env.TAVILY_API_KEY || "").trim();
  if (!tk) return "Per controllare infortuni, squalifiche e probabili formazioni serve TAVILY_API_KEY nelle variabili di ReverHost. Non ti mando una formazione basata su dati vecchi.";
  if (!(process.env.AI_API_KEY || process.env.GROQ_API_KEY || "").trim()) return "Manca AI_API_KEY (oppure GROQ_API_KEY) nelle variabili di ReverHost.";

  // Il numero della giornata Fantafulcho non coincide necessariamente con quello
  // della Serie A: la ricerca usa quindi la prossima giornata reale, senza forzare numeri.
  const date = new Date().toLocaleDateString("it-IT", { timeZone: "Europe/Rome" });
  const roleNames = ["P","D","C","A"].map(role => {
    const names = roster.filter(p => p.role === role).map(p => p.name);
    return { role, names };
  }).filter(x => x.names.length);
  const queries = [
    {
      label: "Calendario e probabili formazioni",
      query: "Serie A prossima giornata " + date + " calendario partite probabili formazioni titolari indisponibili infortunati squalificati ballottaggi"
    },
    ...roleNames.map(group => ({
      label: "Giocatori ruolo " + group.role,
      query: "Serie A prossima giornata probabili formazioni titolari indisponibili infortunati squalificati ballottaggi. Verifica squadra attuale, avversario e disponibilità di questi calciatori: " +
        group.names.map(name => '"' + name + '"').join(", ")
    }))
  ];

  const settled = await Promise.allSettled(queries.map((q,i) =>
    searchNews(q.query, tk, i === 0 ? "advanced" : "basic")
  ));
  const failures = settled.filter(x => x.status === "rejected");
  const map = new Map();
  for (let i=0;i<settled.length;i++) {
    const result = settled[i];
    if (result.status !== "fulfilled") {
      console.error("Ricerca formazione (" + queries[i].label + "):", result.reason?.message || result.reason);
      continue;
    }
    for (const x of result.value) {
      if (!x.url) continue;
      const key = String(x.url).split("#")[0];
      const existing = map.get(key);
      const entry = {
        title: cleanText(x.title || "Fonte", 160),
        url: key,
        date: cleanText(x.published_date || "", 40),
        content: cleanText(x.content || "", 1100),
        queries: [queries[i].label]
      };
      if (existing) {
        if (entry.content.length > existing.content.length) existing.content = entry.content;
        if (!existing.queries.includes(queries[i].label)) existing.queries.push(queries[i].label);
      } else {
        map.set(key, entry);
      }
    }
  }
  let sources = [...map.values()].sort((a,b) => b.content.length-a.content.length).slice(0,14);
  if (!sources.length) {
    return failures.length === queries.length
      ? "Non riesco a completare le ricerche web (controlla la chiave Tavily o i crediti disponibili). Nessuna formazione inviata."
      : "Non ho trovato fonti aggiornate sufficienti. Nessuna formazione inviata.";
  }

  let sourceText = sources.map((s,i) =>
    "["+(i+1)+"] "+s.title+(s.date?" | "+s.date:"")+"\nURL: "+s.url+
    "\nRicerche: "+s.queries.join(", ")+"\n"+s.content
  ).join("\n\n");
  const playerText = roster.map(p => p.name+" ("+p.role+")").join("\n");
  const snapshot = rr.rows[0].captured_at ? new Date(rr.rows[0].captured_at).toLocaleDateString("it-IT") : "non disponibile";
  let context = "Squadra Fantafulcho: "+team.rows[0].name+
    "\nGiornata Fantafulcho: "+round.number+" | Avversario nella lega: "+opponent+
    "\nATTENZIONE: la giornata Fantafulcho non va confusa con la giornata di Serie A."+
    "\nData ricerca: "+date+"\nRosa aggiornata: "+snapshot+
    "\nROSA ESATTA (ruoli Classic):\n"+playerText+
    "\n\nFONTI WEB RECENTI, DA USARE PER IDENTIFICARE CLUB, CALENDARIO E DISPONIBILITÀ:\n"+sourceText;
  const prompt = [
    "Costruisci la migliore formazione Fantacalcio Classic per la prossima giornata REALE di Serie A, usando le fonti web fornite.",
    "Prima identifica per ogni calciatore il club attuale e la partita di Serie A che deve giocare. Non usare l'avversario Fantafulcho come avversario reale del calciatore.",
    "Usa esclusivamente calciatori e ruoli presenti nella rosa esatta. Non inventare club, partite, titolarità, infortuni, squalifiche, forma fisica o statistiche.",
    "Per ogni titolare controlla esplicitamente le fonti: deve risultare titolare probabile o avere indicazioni concrete di impiego. Se una fonte lo indica infortunato, squalificato, non convocato, indisponibile o in forte ballottaggio, non schierarlo titolare.",
    "Non confondere un giocatore nominato in un articolo con un titolare probabile. Se le fonti non permettono di verificare almeno 11 giocatori, restituisci insufficient_data=true: non inventare conferme.",
    "Distingui forma recente del club, condizione fisica individuale e probabilità di minutaggio. Considera qualità dell'avversario, difficoltà della partita e possibile bonus, ma solo quando le fonti lo supportano.",
    "Confronta i moduli Classic 3-4-3, 3-5-2, 4-3-3, 4-4-2, 4-5-1, 5-3-2 e 5-4-1. Valuta il modificatore difesa e scegli il modulo con miglior equilibrio, non automaticamente quello più offensivo.",
    "Ogni titolare deve avere club, avversario reale, motivazione e almeno una fonte numerata pertinente. Le fonti devono supportare proprio quel giocatore, non soltanto parlare genericamente di Serie A.",
    "Rispondi SOLO JSON valido, senza markdown, struttura: {\"insufficient_data\":false,\"module\":\"4-3-3\",\"starters\":[{\"name\":\"nome esatto\",\"role\":\"P\",\"club\":\"club attuale\",\"opponent\":\"avversario reale\",\"status\":\"titolare probabile\",\"reason\":\"motivo verificato\",\"sources\":[1]}],\"bench\":[{\"name\":\"nome esatto\",\"role\":\"D\",\"status\":\"alternativa/ballottaggio\",\"reason\":\"motivo\"}],\"defence_modifier\":\"valutazione\",\"notes\":[\"nota\"],\"source_ids\":[1]}.",
    "Gli 11 titolari devono essere esattamente 1 P e i numeri D/C/A del modulo. I reparti devono sommare a 10 giocatori di movimento. Se dati insufficienti: {\"insufficient_data\":true,\"reason\":\"...\",\"missing\":[\"...\"],\"source_ids\":[1]}."
  ].join("\n");
  const ai = await askAI(pool,mittente,prompt,context,3600);
  const aiText = String(ai || "").trim();
  if (!aiText || aiText.startsWith("⚠️") || aiText.startsWith("⏳") || aiText.startsWith("🤖 AI")) return aiText || "Il servizio AI non ha restituito una risposta. Nessuna formazione inviata.";
  const raw = aiText.replace(/^🤖 FANTAFULCHO AI\s*/i,"").trim();
  const a = raw.indexOf("{"), b = raw.lastIndexOf("}");
  if (a < 0 || b <= a) return "⚠️ La risposta AI non rispetta il formato dati richiesto. Nessuna formazione inviata. Riprova tra poco: non verranno schierati giocatori senza verifica.";
  let out;
  try { out = JSON.parse(raw.slice(a,b+1)); } catch { return "La risposta AI non ha superato i controlli. Nessuna formazione inviata."; }
  if (out.insufficient_data) {
    const missing = Array.isArray(out.missing) ? [...new Set(out.missing.map(x=>cleanText(x,100)).filter(Boolean))].slice(0,8) : [];
    if (missing.length) {
      // Secondo passaggio mirato: una ricerca per ciascun giocatore rimasto senza prove.
      const targeted = await Promise.allSettled(missing.map(name =>
        searchNews('"'+name+'" Serie A prossima partita probabile titolare convocati allenamento infortunio squalifica indisponibile news', tk, "basic")
      ));
      for (let i=0;i<targeted.length;i++) {
        const result=targeted[i];
        if (result.status!=="fulfilled") continue;
        for (const item of (result.value || [])) {
          if (!item.url) continue;
          const key=item.url;
          const prev=map.get(key);
          if (prev) {
            if (item.content && !prev.content.includes(item.content)) prev.content=(prev.content+" "+item.content).slice(0,1600);
            prev.queries=[...new Set([...(prev.queries||[]), "Verifica mirata: "+missing[i]])];
          } else {
            map.set(key,{title:cleanText(item.title||"Fonte web",180),url:key,date:item.published_date||"",content:cleanText(item.content||"",1100),queries:["Verifica mirata: "+missing[i]]});
          }
        }
      }
      sources=[...map.values()].sort((a,b)=>b.content.length-a.content.length).slice(0,22);
      sourceText=sources.map((s,i)=>
        "["+(i+1)+"] "+s.title+(s.date?" | "+s.date:"")+"\nURL: "+s.url+
        "\nRicerche: "+s.queries.join(", ")+"\n"+s.content
      ).join("\n\n").slice(0,22000);
      context="Squadra Fantafulcho: "+team.rows[0].name+
        "\nGiornata Fantafulcho: "+round.number+" | Avversario nella lega: "+opponent+
        "\nATTENZIONE: la giornata Fantafulcho non va confusa con quella di Serie A."+
        "\nData ricerca: "+date+"\nRosa aggiornata: "+snapshot+
        "\nROSA ESATTA (ruoli Classic):\n"+playerText+
        "\n\nFONTI WEB RECENTI, INCLUSE RICERCHE MIRATE PER I GIOCATORI ANCORA DA VERIFICARE:\n"+sourceText;
      const retry=await askAI(pool,mittente,prompt,context,3600);
      const retryText=String(retry||"").trim().replace(/^🤖 FANTAFULCHO AI\s*/i,"");
      const ra=retryText.indexOf("{"), rb=retryText.lastIndexOf("}");
      if (ra>=0 && rb>ra) {
        try { out=JSON.parse(retryText.slice(ra,rb+1)); } catch {}
      }
    }
    if (out.insufficient_data) {
      const stillMissing=Array.isArray(out.missing)?out.missing.slice(0,8).map(x=>cleanText(x,120)):[];
      return "⚠️ DATI INSUFFICIENTI\n\n"+cleanText(out.reason || "Anche la ricerca mirata non ha trovato prove sufficienti per almeno 11 titolari.",500)+
        (stillMissing.length ? "\n\nDa verificare:\n• "+stillMissing.join("\n• ") : "")+
        "\n\nHo effettuato anche ricerche specifiche sui giocatori mancanti, ma non schiero nomi senza indicazioni attendibili.";
    }
  }

  const mod = String(out.module || "").match(/^([345])-([3456])-([123])$/);
  const byName = new Map(roster.map(p => [norm(p.name),p]));
  const starters = Array.isArray(out.starters) ? out.starters : [];
  if (!mod || Number(mod[1])+Number(mod[2])+Number(mod[3])!==10 || starters.length !== 11) {
    return "Formazione bloccata: modulo o numero titolari non valido.";
  }
  const counts = {P:0,D:0,C:0,A:0}, used = new Set(), cited = new Set();
  for (const p of starters) {
    const k=norm(p.name), found=byName.get(k), status=String(p.status || "").toLowerCase();
    if (!found || used.has(k) || found.role !== p.role) return "Formazione bloccata: nome duplicato, giocatore fuori rosa o ruolo errato.";
    if (!status.includes("probabile") || /infortun|squalificat|indispon|non convocat|out\b|ballottaggio/i.test(status)) {
      return "Formazione bloccata: un titolare non risulta sufficientemente affidabile.";
    }
    if (!cleanText(p.club,80) || !cleanText(p.opponent,80)) return "Formazione bloccata: manca la verifica della partita reale di un titolare.";
    if (!Array.isArray(p.sources) || !p.sources.some(n => Number.isInteger(n) && n>=1 && n<=sources.length)) {
      return "Formazione bloccata: manca una fonte pertinente per un titolare.";
    }
    for (const n of p.sources) if (Number.isInteger(n) && n>=1 && n<=sources.length) cited.add(n);
    used.add(k); counts[found.role]++;
  }
  if (counts.P!==1 || counts.D!==Number(mod[1]) || counts.C!==Number(mod[2]) || counts.A!==Number(mod[3])) {
    return "Formazione bloccata: ruoli non coerenti con il modulo.";
  }

  const labels={P:"PORTIERE",D:"DIFENSORI",C:"CENTROCAMPISTI",A:"ATTACCANTI"};
  const groups=["P","D","C","A"].map(role=>labels[role]+"\n"+starters.filter(p=>p.role===role).map(p=>
    "• "+p.name+" ("+p.club+" vs "+p.opponent+") ["+p.status+"]\n  "+cleanText(p.reason || "Scelta tecnica",220)+
    " (fonte "+p.sources.map(n=>"["+n+"]").join(" ")+")"
  ).join("\n")).join("\n\n");
  const bench=(Array.isArray(out.bench)?out.bench:[]).slice(0,7).map(p=>{
    const f=byName.get(norm(p.name));
    return f && !used.has(norm(p.name)) ? "• "+f.name+" ("+f.role+") - "+cleanText(p.status || "alternativa",80)+": "+cleanText(p.reason || "alternativa",180) : null;
  }).filter(Boolean).join("\n");
  if (Array.isArray(out.source_ids)) for (const n of out.source_ids) if (Number.isInteger(n)&&n>=1&&n<=sources.length) cited.add(n);
  const refs=[...cited].sort((a,b)=>a-b).slice(0,12)
    .map(n=>"["+n+"] "+sources[n-1].title+"\n"+sources[n-1].url).join("\n");
  return "⚽ FORMAZIONE CONSIGLIATA | "+team.rows[0].name+
    "\nGiornata Fantafulcho "+round.number+" | Avversario nella lega: "+opponent+
    "\nModulo: "+out.module+"\n\n"+groups+(bench?"\n\n🪑 PANCHINA\n"+bench:"")+
    "\n\n🛡️ MODIFICATORE DIFESA\n"+cleanText(out.defence_modifier || "Valutazione non disponibile",350)+
    (Array.isArray(out.notes)&&out.notes.length?"\n\n📌 NOTE\n• "+out.notes.slice(0,4).map(x=>cleanText(x,200)).join("\n• "):"")+
    "\n\n🔎 FONTI CONSULTATE\n"+(refs || "Fonti consultate.")+
    "\n\n⚠️ Le probabili formazioni non sono ufficiali: controlla le formazioni ufficiali prima del calcio d'inizio.";
}
