window.FantaHubOverrides = ({ fetchLeagueData, teamAvatar }) => {
  const q = selector => document.querySelector(selector);
  const qa = selector => [...document.querySelectorAll(selector)];
  function playerPhotoSrc(url) { try { const parsed = new URL(url, window.location.origin); return parsed.protocol === 'https:' && parsed.hostname === 'upload.wikimedia.org' ? '/api/player-photo?url=' + encodeURIComponent(parsed.href) : parsed.href; } catch { return ''; } }
  function playerPortrait(player) {
    const role = ["P","D","C","A"].includes(player.role) ? player.role : "C";
    const initials = String(player.player_name || "?").trim().split(/\s+/).slice(0,2).map(part => part[0] || "").join("").toUpperCase() || "?";
    const kit = {P:"🧤",D:"🛡️",C:"⚡",A:"🎯"}[role];
    return player.photo_url ? '<div class="player-portrait role-' + role + ' has-photo"><img src="' + safeText(playerPhotoSrc(player.photo_url)) + '" alt="Foto di ' + safeText(player.player_name) + '" loading="lazy" referrerpolicy="no-referrer" onerror="this.parentNode.classList.remove(\'has-photo\');this.remove()"><span>' + kit + '</span><b>' + safeText(initials) + '</b></div>' : '<div class="player-portrait role-' + role + '" role="img" aria-label="Avatar di ' + safeText(player.player_name) + ', ' + ({P:"portiere",D:"difensore",C:"centrocampista",A:"attaccante"}[role]) + '"><span>' + kit + '</span><b>' + safeText(initials) + '</b></div>';
  }
  function playerPhotoCredit(player) {
    if (!player.photo_url || !player.photo_source_url) return "";
    const credit = safeText(player.photo_credit || "Autore non indicato");
    const license = safeText(player.photo_license || "Licenza");
    return '<small class="player-photo-credit"><a href="' + safeText(player.photo_source_url) + '" target="_blank" rel="noopener noreferrer" title="Apri la fonte e i dettagli della licenza">© ' + credit + ' · ' + license + '</a></small>';
  }
  function openPlayerEditor(player) {
    const ownerTeamId = player.owner_team_id || player.team_id;
    const rosterTeamId = player.team_id;
    const loanFromOptions = '<option value="">Nessun prestito</option>' + teams
      .filter(team => team.id !== rosterTeamId)
      .map(team => '<option value="' + team.id + '" ' + (player.on_loan && ownerTeamId === team.id ? "selected" : "") + '>' + safeText(team.name) + '</option>').join("");
    q("#edit-title").textContent = "Modifica calciatore";
    q("#edit-content").innerHTML = '<form id="command-edit-player" class="grid"><div class="field"><label>Nome</label><input name="player" required value="' + safeText(player.player_name) + '"></div>' +
      '<div class="form-grid"><div class="field"><label>Ruolo</label><select name="role">' +
      ["P","D","C","A"].map(role => '<option value="' + role + '" ' + (player.role === role ? "selected" : "") + '>' + ({P:"Portiere",D:"Difensore",C:"Centrocampista",A:"Attaccante"}[role]) + '</option>').join("") +
      '</select></div><div class="field"><label>Prezzo</label><input name="price" type="number" min="0" step="1" required value="' + Number(player.purchase_price ?? 0) + '"></div></div>' +
      '<div class="field"><label>Foto giocatore (URL https)</label><input name="photoUrl" type="url" placeholder="https://..." value="' + safeText(player.photo_url || '') + '"><small class="muted">Usa un’immagine di cui hai i diritti o una fonte autorizzata.</small></div>' +
      '<div class="field"><label>In prestito DA</label><select name="loanFromTeamId" class="control">' + loanFromOptions + '</select><small class="muted">Scegli la squadra proprietaria da cui arriva il calciatore. La squadra visualizzata è quella che lo riceve.</small></div>' +
      '<button class="btn primary">Salva modifiche</button><div class="status" id="command-edit-status"></div></form>';
    modalOpen("edit-modal");
    q("#command-edit-player").onsubmit = async event => {
      event.preventDefault();
      const fields = new FormData(event.currentTarget), status = q("#command-edit-status");
      try {
        await api("/api/teams/" + ownerTeamId + "/roster/" + player.id, methodBody("PUT", {
          player: fields.get("player"), role: fields.get("role"), price: Number(fields.get("price")), photoUrl: fields.get("photoUrl") || null,
          loanFromTeamId: fields.get("loanFromTeamId") || null, rosterTeamId
        }));
        modalClose("edit-modal");
        await loadRoster();
      } catch (error) { status.textContent = error.message; }
    };
  }

  async function loadRoster() {
    try {
      if (!selectedLeague) { pageError("Rose", new Error("Seleziona prima una lega.")); return; }
      await fetchLeagueData();
      const data = await api("/api/leagues/" + selectedLeague + "/rosters");
      const all = (data.rows || []).filter(row => row.id);
      const old = q("#roster-team");
      const selected = old ? old.value : (linkedTeamId || "all");
      const rows = selected === "all" ? all : all.filter(row => row.team_id === selected);
      const roleNames = { P: "Portieri", D: "Difensori", C: "Centrocampisti", A: "Attaccanti" };
      const counts = { P: 0, D: 0, C: 0, A: 0 };
      let credits = 0, priced = 0;
      rows.forEach(row => {
        if (counts[row.role] !== undefined) counts[row.role]++;
        if (!row.on_loan && row.purchase_price !== null && row.purchase_price !== undefined) { credits += Number(row.purchase_price) || 0; priced++; }
      });
      const teamOptions = '<option value="all" ' + (selected === "all" ? "selected" : "") + '>Tutte le squadre</option>' +
        teams.map(team => '<option value="' + team.id + '" ' + (selected === team.id ? "selected" : "") + '>' + safeText(team.name) + '</option>').join("");
      const roleCards = Object.entries(roleNames).map(([role, label]) => {
        const players = rows.filter(row => row.role === role).sort((a,b) => a.player_name.localeCompare(b.player_name,"it"));
        const list = players.map(player => {
          const team = teams.find(item => item.id === player.team_id);
          const loanLabel = player.on_loan ? 'In prestito da ' + (player.owner_team_name || 'altra squadra') : '';
          return '<article class="roster-player" data-player-row data-search="' + safeText(player.player_name + " " + (team?.name || "") + " " + (player.owner_team_name || "")) + '">' +
            playerPortrait(player) + '<div class="roster-player-main"><strong>' + safeText(player.player_name) + '</strong>' + (player.availability_status&&player.availability_status!=='available'?'<small class="badge bad">'+({injured:'INFORTUNATO',suspended:'SQUALIFICATO',red_card:'ESPULSO',doubtful:'IN DUBBIO'}[player.availability_status]||'DA VERIFICARE')+'</small>':player.availability_status==='available'?'<small class="badge good">DISPONIBILE · VERIFICATO</small>':'<small class="badge">DISPONIBILITÀ NON VERIFICATA</small>') +
            (selected === "all" ? '<small>' + safeText(team?.name || "Squadra") + (loanLabel ? ' · ' + safeText(loanLabel) : '') + '</small>' : (loanLabel ? '<small>' + safeText(loanLabel) + '</small>' : '<small>' + ({P:"PORTIERE",D:"DIFENSORE",C:"CENTROCAMPISTA",A:"ATTACCANTE"}[player.role] || "CALCIATORE") + '</small>')) + playerPhotoCredit(player) + '</div>' +
            '<div class="roster-player-side"><span class="roster-price">' + (player.purchase_price == null ? "Prezzo n.d." : money(player.purchase_price) + " CR") + '</span>' +
            (player.on_loan ? '<span class="loan-badge">PRESTITO</span>' : '') +
            (isAdmin() ? '<button class="btn secondary small" data-edit-player="' + safeText(player.id) + '">Modifica</button>' : "") + '</div></article>';
        }).join("");
        return '<section class="roster-role-card" data-roster-role-card="' + role + '"><header class="roster-role-head role-' + role + '"><strong>' + label + '</strong><span>' + players.length + '</span></header><div class="roster-role-body">' +
          (list || '<div class="roster-empty">Nessun giocatore registrato.</div>') + '</div></section>';
      }).join("");
      q("#page-content").innerHTML = head("SQUAD BUILDER", "Le Rose", "Esplora ogni squadra, confronta i reparti e controlla i crediti investiti.") +
        '<div class="roster-overview"><div class="roster-stat"><span>Giocatori</span><strong>' + rows.length + '</strong><small>' + (selected === "all" ? "Intera lega" : safeText(teams.find(team => team.id === selected)?.name || "")) + '</small></div>' +
        '<div class="roster-stat"><span>Crediti investiti</span><strong>' + money(credits) + '</strong><small>' + priced + ' prezzi registrati</small></div>' +
        '<div class="roster-stat"><span>Centrocampisti</span><strong>' + counts.C + '</strong><small>Reparto C</small></div>' +
        '<div class="roster-stat"><span>Attaccanti</span><strong>' + counts.A + '</strong><small>Reparto A</small></div></div>' +
        '<section class="card roster-controls"><div class="field"><label>Squadra</label><select class="control" id="roster-team">' + teamOptions + '</select></div>' +
        '<div class="field"><label>Cerca giocatore o squadra</label><input class="control" id="roster-search" placeholder="Cerca nella lega..."></div>' +
        '<div class="field"><label>Filtra ruolo</label><select class="control" id="roster-role"><option value="all">Tutti</option><option value="P">Portieri</option><option value="D">Difensori</option><option value="C">Centrocampisti</option><option value="A">Attaccanti</option></select></div>' +
        (isAdmin() ? '<div class="roster-photo-tools"><button class="btn secondary" id="roster-photo-sync" type="button">✦ Cerca foto autorizzate</button><small id="roster-photo-status">Foto presenti: ' + all.filter(player => !!player.photo_url).length + ' su ' + all.length + '. La ricerca parte automaticamente al primo accesso, 40 calciatori per ciclo.</small></div>' : '') + '</section>' +
        '<div class="roster-role-grid">' + (rows.length ? roleCards : '<div class="card empty"><strong>Questa rosa è vuota.</strong>Seleziona una squadra o importa le rose dalla Gestione lega.</div>') + '</div>' +
        (isAdmin() && teams.length ? '<section class="card roster-add-card"><div class="card-head"><h2>＋ Aggiungi calciatore</h2><span class="badge">Amministratori</span></div><form id="roster-add-form" class="form-grid">' +
          '<div class="field span2"><label>Squadra</label><select name="team">' + teams.map(team => '<option value="' + team.id + '">' + safeText(team.name) + '</option>').join("") + '</select></div>' +
          '<div class="field span2"><label>Nome</label><input name="player" maxlength="100" required placeholder="Nome e cognome"></div>' +
          '<div class="field"><label>Ruolo</label><select name="role"><option value="P">Portiere</option><option value="D">Difensore</option><option value="C">Centrocampista</option><option value="A">Attaccante</option></select></div>' +
          '<div class="field"><label>Prezzo</label><input name="price" type="number" min="0" max="100000" step="1" value="0" required></div>' +
          '<div class="form-actions"><button class="btn primary">Aggiungi alla rosa</button></div><div class="status" id="roster-add-status"></div></form></section>' : "");
      q("#roster-team").onchange = () => loadRoster();
      const photoSyncButton=q("#roster-photo-sync");
      if(photoSyncButton)photoSyncButton.onclick=async()=>{
        const status=q("#roster-photo-status");
        photoSyncButton.disabled=true;photoSyncButton.textContent="Ricerca in corso…";status.textContent="Controllo le fonti e le licenze delle immagini. Può richiedere qualche secondo.";
        try{
          const result=await api("/api/leagues/"+selectedLeague+"/player-images/sync",methodBody("POST",{limit:40}));
          const summary="Controllati "+result.checked+": "+result.updated+" foto abbinate, "+result.notFound+" senza corrispondenza, "+result.failed+" errori. Restanti da controllare: "+result.remaining+".";
          await loadRoster();
          const refreshedStatus=q("#roster-photo-status");if(refreshedStatus)refreshedStatus.textContent=summary;
        }catch(error){status.textContent=error.message;photoSyncButton.disabled=false;photoSyncButton.textContent="✦ Riprova ricerca foto";}
      };
      if(photoSyncButton&&all.some(player=>!player.photo_url)&&!window.__fhPhotoLookupStarted){window.__fhPhotoLookupStarted=true;photoSyncButton.click();}
      const applyFilters = () => {
        const query = q("#roster-search").value.toLocaleLowerCase("it"), role = q("#roster-role").value;
        qa("[data-player-row]").forEach(row => {
          row.style.display = row.dataset.search.toLocaleLowerCase("it").includes(query) &&
            (role === "all" || row.closest("[data-roster-role-card]").dataset.rosterRoleCard === role) ? "flex" : "none";
        });
        qa("[data-roster-role-card]").forEach(section => {
          section.style.display = role === "all" || section.dataset.rosterRoleCard === role ? "block" : "none";
        });
      };
      q("#roster-search").oninput = applyFilters;
      q("#roster-role").onchange = applyFilters;
      qa("[data-edit-player]").forEach(button => button.onclick = () => {
        const player = all.find(item => String(item.id) === button.dataset.editPlayer);
        if (player) openPlayerEditor(player);
      });
      const form = q("#roster-add-form");
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const fields = new FormData(form), status = q("#roster-add-status");
        try {
          await api("/api/teams/" + fields.get("team") + "/roster", methodBody("POST", {
            player: fields.get("player"), role: fields.get("role"), price: Number(fields.get("price"))
          }));
          status.textContent = "Calciatore aggiunto correttamente.";
          await loadRoster();
        } catch (error) { status.textContent = error.message; status.classList.add("error"); }
      };
    } catch (error) { pageError("Rose", error); }
  }

  async function loadCalendar() {
    try {
      const data = await fetchLeagueData(), matches = data.matches || [];
      const days = [...new Set(matches.map(match => Number(match.matchday)))].sort((a,b) => a-b);
      const old = q("#calendar-day"), next = days.find(day => matches.some(match => Number(match.matchday) === day && !match.played));
      const selected = old ? Number(old.value) : (next || days[0] || 0);
      const options = id => teams.map(team => '<option value="' + team.id + '" ' + (team.id === id ? "selected" : "") + '>' + safeText(team.name) + '</option>').join("");
      const renderMatch = match => {
        const isPlayed = !!match.played;
        const score = isPlayed ? '<div class="calendar-score"><b>' + fmt(match.home_score) + '</b><span>:</span><b>' + fmt(match.away_score) + '</b></div>' : '<div class="calendar-score pending">VS</div>';
        const admin = isAdmin() ? '<div class="calendar-admin-fields"><label>Casa<select data-home-team="' + match.id + '">' + options(match.home_team_id) + '</select></label>' +
          '<label>Ospite<select data-away-team="' + match.id + '">' + options(match.away_team_id) + '</select></label>' +
          '<label>Giornata<input data-md="' + match.id + '" type="number" min="1" max="60" value="' + match.matchday + '"></label>' +
          '<label>Risultato<div class="calendar-admin-score"><input data-hs="' + match.id + '" type="number" min="0" step="0.5" value="' + (match.home_score ?? "") + '" placeholder="–"><b>:</b><input data-as="' + match.id + '" type="number" min="0" step="0.5" value="' + (match.away_score ?? "") + '" placeholder="–"></div></label>' +
          '<div class="calendar-admin-actions"><button class="btn primary small" data-save-match="' + match.id + '">Salva</button><button class="btn danger small" data-delete-match="' + match.id + '">Elimina</button></div></div>' : "";
        return '<article class="calendar-match"><div class="calendar-match-top"><span>GIORNATA ' + String(match.matchday).padStart(2,"0") + '</span><span class="badge ' + (isPlayed ? "good" : "blue") + '">' +
          (isPlayed ? "RISULTATO REGISTRATO" : "DA GIOCARE") + '</span></div><div class="calendar-match-main"><div class="calendar-team"><div class="calendar-team-mark">' +
          teamAvatar(match.home_team) + '</div><strong>' + safeText(match.home_team) + '</strong><small>CASA</small></div>' + score + '<div class="calendar-team"><div class="calendar-team-mark">' +
          teamAvatar(match.away_team) + '</div><strong>' + safeText(match.away_team) + '</strong><small>OSPITE</small></div></div>' + admin + '</article>';
      };
      const visible = selected ? days.filter(day => day === selected) : days;
      const groups = visible.map(day => {
        const list = matches.filter(match => Number(match.matchday) === day), done = list.filter(match => match.played).length, percent = Math.round(done / Math.max(1,list.length) * 100);
        return '<section class="calendar-round"><header class="calendar-round-head"><div><span class="eyebrow">GIORNATA ' + String(day).padStart(2,"0") +
          '</span><h2>' + (done === list.length ? "Giornata completata" : done ? "Giornata in corso" : "Prossima giornata") + '</h2></div><div class="calendar-round-progress"><strong>' +
          done + '/' + list.length + '</strong><span>partite concluse</span><div class="progress"><span style="width:' + percent + '%"></span></div></div></header><div class="calendar-match-grid">' +
          list.map(renderMatch).join("") + '</div></section>';
      }).join("");
      const done = matches.filter(match => match.played).length, percent = Math.round(done / Math.max(1,matches.length) * 100);
      q("#page-content").innerHTML = head("MATCH CENTER","Calendario della lega","La prossima giornata in primo piano. Ogni sfida ha il suo spazio, i risultati sono leggibili e gli amministratori possono aggiornare il calendario.",
        isAdmin() ? '<button class="btn primary" id="calendar-scroll-add">＋ Nuova partita</button>' : "") +
        '<div class="calendar-overview"><div><span>PARTITE</span><strong>' + matches.length + '</strong></div><div><span>CONCLUSE</span><strong>' + done + '</strong></div><div><span>DA GIOCARE</span><strong>' +
        (matches.length-done) + '</strong></div><div><span>AVANZAMENTO</span><strong>' + percent + '%</strong></div></div>' +
        '<section class="card calendar-toolbar"><div class="field"><label>Vai alla giornata</label><select class="control" id="calendar-day"><option value="0" ' + (selected === 0 ? "selected" : "") + '>Tutte</option>' +
        days.map(day => '<option value="' + day + '" ' + (selected === day ? "selected" : "") + '>' + day + 'ª giornata</option>').join("") +
        '</select></div><div class="calendar-round-strip">' + days.map(day => '<button class="round-chip ' + (selected === day ? "active" : "") + '" data-round="' + day + '">' + day + '</button>').join("") + '</div></section>' +
        (groups || '<div class="card empty"><strong>Calendario vuoto.</strong>Importa il calendario oppure aggiungi le prime partite.</div>') +
        (isAdmin() ? '<section class="card calendar-add" id="calendar-add-match"><div class="card-head"><h2>＋ Aggiungi partita</h2><span class="badge">Amministratori</span></div><form id="add-match" class="form-grid">' +
          '<div class="field"><label>Giornata</label><input name="matchday" type="number" min="1" max="60" required value="' + (next || days[days.length-1] || 1) + '"></div>' +
          '<div class="field"><label>Casa</label><select name="homeTeam" required>' + options("") + '</select></div><div class="field"><label>Ospite</label><select name="awayTeam" required>' + options("") + '</select></div>' +
          '<div class="field"><label>Punti casa</label><input name="homeScore" type="number" min="0" step="0.5"></div><div class="field"><label>Punti ospite</label><input name="awayScore" type="number" min="0" step="0.5"></div>' +
          '<div class="form-actions"><button class="btn primary">Aggiungi partita</button></div></form></section>' : "");
      q("#calendar-day").onchange = () => loadCalendar();
      const scroll = q("#calendar-scroll-add");
      if (scroll) scroll.onclick = () => q("#calendar-add-match")?.scrollIntoView({behavior:"smooth"});
      qa("[data-round]").forEach(button => button.onclick = () => { q("#calendar-day").value = button.dataset.round; loadCalendar(); });
      qa("[data-save-match]").forEach(button => button.onclick = async () => {
        const id = button.dataset.saveMatch, home = q('[data-hs="' + id + '"]').value, away = q('[data-as="' + id + '"]').value;
        try {
          await api("/api/matches/" + id, methodBody("PATCH", {
            matchday:Number(q('[data-md="' + id + '"]').value), homeTeamId:q('[data-home-team="' + id + '"]').value,
            awayTeamId:q('[data-away-team="' + id + '"]').value, homeScore:home === "" ? null : Number(home), awayScore:away === "" ? null : Number(away)
          }));
          await loadCalendar();
        } catch (error) { alert(error.message); }
      });
      qa("[data-delete-match]").forEach(button => button.onclick = async () => {
        if (!confirm("Eliminare questa partita?")) return;
        try { await api("/api/matches/" + button.dataset.deleteMatch,{method:"DELETE"}); await loadCalendar(); }
        catch (error) { alert(error.message); }
      });
      const form = q("#add-match");
      if (form) form.onsubmit = async event => {
        event.preventDefault();
        const fields = new FormData(form), home = fields.get("homeScore"), away = fields.get("awayScore");
        try {
          await api("/api/leagues/" + selectedLeague + "/matches",methodBody("POST",{
            matchday:Number(fields.get("matchday")),homeTeamId:fields.get("homeTeam"),awayTeamId:fields.get("awayTeam"),
            homeScore:home === "" ? null : Number(home),awayScore:away === "" ? null : Number(away)
          }));
          await loadCalendar();
        } catch (error) { alert(error.message); }
      };
    } catch (error) { pageError("Calendario",error); }
  }

  function historyFor(teamId,matches) {
    return matches.filter(match => match.played && (match.home_team_id === teamId || match.away_team_id === teamId)).map(match => {
      const home = match.home_team_id === teamId, score = Number(home ? match.home_score : match.away_score), against = Number(home ? match.away_score : match.home_score);
      return {score,against,result:score > against ? "W" : score < against ? "L" : "D",matchday:Number(match.matchday)};
    }).sort((a,b) => a.matchday-b.matchday);
  }
  function metricsFor(teamId,matches) {
    const history = historyFor(teamId,matches), recent = history.slice(-5), scores = history.map(item => item.score);
    const average = scores.length ? scores.reduce((sum,value) => sum+value,0)/scores.length : 0;
    const recentAverage = recent.length ? recent.reduce((sum,item) => sum+item.score,0)/recent.length : 0;
    return {history,sample:recent,average,recentAverage,projection:scores.length ? average*.35+recentAverage*.65 : 0,
      trend:recentAverage-average,count:history.length,form:recent.map(item => item.result)};
  }
  function probabilitiesFor(home,away) {
    if (home.sample.length < 3 || away.sample.length < 3) return null;
    let h=0,d=0,a=0,total=0;
    home.sample.forEach(first => away.sample.forEach(second => {total++;if(first.score>second.score)h++;else if(first.score<second.score)a++;else d++;}));
    return {home:Math.round(h/total*100),draw:Math.round(d/total*100),away:Math.round(a/total*100)};
  }
  function directFor(homeId,awayId,matches) {
    return matches.filter(match => match.played && ((match.home_team_id===homeId&&match.away_team_id===awayId)||(match.home_team_id===awayId&&match.away_team_id===homeId)))
      .sort((a,b)=>Number(a.matchday)-Number(b.matchday)).slice(-5);
  }
  function formMarkup(form) {
    const label={W:"V",D:"N",L:"P"};
    return '<span class="radar-form">' + (form.length ? form.map(item => '<i class="' + item + '">' + label[item] + '</i>').join("") : "<small>n.d.</small>") + '</span>';
  }
  async function loadRadarPage() {
    try {
      const [data,rosterData] = await Promise.all([fetchLeagueData(),api("/api/leagues/"+selectedLeague+"/rosters")]);
      const matches=data.matches||[],rosters=(rosterData.rows||[]).filter(row=>row.id);
      const future=[...new Set(matches.filter(match=>!match.played).map(match=>Number(match.matchday)))].sort((a,b)=>a-b);
      const old=q("#radar-round"),round=old?Number(old.value):(future[0]||0),fixtures=round?matches.filter(match=>Number(match.matchday)===round):[];
      const fixtureHtml=fixtures.map(match=>{
        const home=metricsFor(match.home_team_id,matches),away=metricsFor(match.away_team_id,matches),chance=probabilitiesFor(home,away),direct=directFor(match.home_team_id,match.away_team_id,matches);
        let hw=0,aw=0,draw=0;
        direct.forEach(item=>{const first=item.home_team_id===match.home_team_id,s=Number(first?item.home_score:item.away_score),o=Number(first?item.away_score:item.home_score);if(s>o)hw++;else if(s<o)aw++;else draw++;});
        const outcomes=match.played?'<div class="notice success">Risultato registrato: '+fmt(match.home_score)+' - '+fmt(match.away_score)+'</div>':
          chance?'<div class="radar-probability"><div><span>'+chance.home+'% <b>'+safeText(match.home_team)+'</b></span><div class="progress"><span style="width:'+chance.home+'%"></span></div></div><div><span>'+chance.draw+'% <b>Pareggio</b></span><div class="progress"><span style="width:'+chance.draw+'%"></span></div></div><div><span>'+chance.away+'% <b>'+safeText(match.away_team)+'</b></span><div class="progress"><span style="width:'+chance.away+'%"></span></div></div></div>':
          '<div class="notice warn">Campione limitato: servono almeno tre risultati per squadra per stimare le probabilità.</div>';
        const h2h=direct.length?hw+' vittorie '+safeText(match.home_team)+' · '+draw+' pareggi · '+aw+' vittorie '+safeText(match.away_team):"Nessun precedente registrato";
        return '<article class="radar-match-card"><div class="radar-match-meta"><span>GIORNATA '+match.matchday+'</span><span class="badge blue">'+(match.played?"RISULTATO":"FANTARADAR · PROIEZIONE")+'</span></div>'+
          '<div class="radar-duel"><div class="radar-side"><div class="radar-team-identity">'+teamAvatar(match.home_team)+'<strong>'+safeText(match.home_team)+'</strong></div><small>'+(match.played?"PUNTEGGIO":"MEDIA ATTESA")+'</small><b class="radar-projection">'+(match.played?fmt(match.home_score):(home.count?fmt(home.projection):"—"))+'</b><small>'+home.count+' gare · '+formMarkup(home.form)+'</small></div>'+
          '<div class="radar-vs">VS</div><div class="radar-side away"><div class="radar-team-identity">'+teamAvatar(match.away_team)+'<strong>'+safeText(match.away_team)+'</strong></div><small>'+(match.played?"PUNTEGGIO":"MEDIA ATTESA")+'</small><b class="radar-projection">'+(match.played?fmt(match.away_score):(away.count?fmt(away.projection):"—"))+'</b><small>'+away.count+' gare · '+formMarkup(away.form)+'</small></div></div>'+
          outcomes+'<footer class="radar-match-foot"><span>PRECEDENTI: '+h2h+'</span><span>CAMPIONE: '+home.count+' / '+away.count+'</span></footer></article>';
      }).join("");
      const ranking=teams.map(team=>({team,metrics:metricsFor(team.id,matches)})).sort((a,b)=>b.metrics.projection-a.metrics.projection);
      const rankingHtml=ranking.map((item,index)=>'<div class="radar-power-row"><span class="radar-power-rank">'+(index+1)+'</span><div class="radar-power-team">'+teamAvatar(item.team.name)+'<div><strong>'+safeText(item.team.name)+'</strong><small>'+item.metrics.count+' gare · '+formMarkup(item.metrics.form)+'</small></div></div><strong class="radar-power-score">'+(item.metrics.count?fmt(item.metrics.projection):"—")+'</strong><span class="radar-power-trend '+(item.metrics.trend>=0?"up":"down")+'">'+(item.metrics.count?(item.metrics.trend>=0?"▲ ":"▼ ")+fmt(Math.abs(item.metrics.trend)):"—")+'</span></div>').join("");
      const scouting=teams.map(team=>{const list=rosters.filter(row=>row.team_id===team.id),counts={P:0,D:0,C:0,A:0};let spent=0;list.forEach(row=>{if(counts[row.role]!==undefined)counts[row.role]++;if(!row.on_loan)spent+=Number(row.purchase_price||0);});return{team,counts,total:list.length,spent};});
      const scoutingHtml=scouting.map(item=>'<div class="radar-scout-row"><strong>'+teamAvatar(item.team.name)+' '+safeText(item.team.name)+'</strong><span>P '+item.counts.P+'</span><span>D '+item.counts.D+'</span><span>C '+item.counts.C+'</span><span>A '+item.counts.A+'</span><b>'+item.total+'</b><small>'+money(item.spent)+' CR investiti</small></div>').join("");
      const teamOptions=teams.map(team=>'<option value="'+team.id+'">'+safeText(team.name)+'</option>').join("");
      const first=teams[0]?.id||"",second=(teams[1]||teams[0])?.id||"";
      q("#page-content").innerHTML=head("FANTAHUB INTELLIGENCE","FantaRadar","Conosci le altre squadre, leggi la forma recente e valuta uno scambio prima di proporlo.")+
        '<section class="radar-hero"><div><span class="eyebrow">IL VANTAGGIO È NEI DATI DELLA TUA LEGA</span><h2>Non guardare solo la classifica.<br><em>Anticipa la prossima mossa.</em></h2><p>FantaRadar analizza i risultati e le rose che la tua lega ha già registrato. Nessun voto esterno o dato inventato: ogni indicatore nasce dallo storico condiviso.</p></div>'+
        '<div class="radar-hero-stats"><div><strong>'+matches.filter(match=>match.played).length+'</strong><span>RISULTATI</span></div><div><strong>'+teams.length+'</strong><span>SQUADRE</span></div><div><strong>'+future.length+'</strong><span>GIORNATE FUTURE</span></div></div></section>'+
        '<section class="radar-section"><div class="radar-section-title"><div><span class="eyebrow">MATCH INTELLIGENCE</span><h2>Le prossime sfide, lette prima del fischio</h2><p>Proiezioni basate sulla media della stagione e sugli ultimi cinque punteggi. Le probabilità confrontano i risultati recenti.</p></div>'+
        '<select id="radar-round" class="control">'+(future.map(day=>'<option value="'+day+'" '+(day===round?"selected":"") +'>Giornata '+day+'</option>').join("")||'<option value="0">Nessuna giornata futura</option>')+'</select></div>'+
        (fixtureHtml?'<div class="radar-fixtures">'+fixtureHtml+'</div>':'<div class="card empty"><strong>Nessuna giornata futura da analizzare.</strong>Quando registrerai altri risultati, il Radar aggiornerà le proiezioni.</div>')+
        '<div class="notice">Le percentuali sono una stima esplorativa basata esclusivamente sui punteggi fantasy passati. Non sono quote né garanzie di risultato. I risultati si basano sui dati effettivamente caricati.</div></section>'+
        '<div class="radar-two-col"><section class="card"><div class="card-head"><div><span class="eyebrow">POWER RANKING</span><h2>Chi sta rendendo meglio adesso</h2></div><span class="badge">Media recente ponderata</span></div><div class="radar-power-list">'+(rankingHtml||'<div class="empty">Dati non disponibili.</div>')+'</div></section>'+
        '<section class="card"><div class="card-head"><div><span class="eyebrow">SCOUTING DI LEGA</span><h2>Dentro le rose avversarie</h2></div><span class="badge">Dati registrati</span></div><div class="radar-scout-list">'+(scoutingHtml||'<div class="empty">Nessuna rosa importata.</div>')+'</div><p class="tiny muted">I reparti mostrano quantità e crediti registrati, non una valutazione assoluta.</p></section></div>'+
        '<section class="card radar-deal-lab"><div class="card-head"><div><span class="eyebrow">DEAL LAB</span><h2>Simula uno scambio prima di proporlo</h2><p class="muted tiny">Confronta l’equilibrio dei reparti e il costo storico. La simulazione non applica lo scambio.</p></div><span class="badge blue">Premium</span></div>'+
        (teams.length>1&&rosters.length?'<form id="radar-deal-form" class="radar-deal-form"><div class="field"><label>Squadra A</label><select id="deal-team-a" class="control">'+teamOptions+'</select></div><div class="field"><label>Giocatore ceduto</label><select id="deal-player-a" class="control"></select></div><div class="deal-arrow">⇄</div><div class="field"><label>Squadra B</label><select id="deal-team-b" class="control">'+teamOptions+'</select></div><div class="field"><label>Giocatore richiesto</label><select id="deal-player-b" class="control"></select></div><button class="btn primary" id="deal-run">Simula impatto</button></form><div id="deal-result" class="deal-result"><div class="empty">Scegli due squadre e i giocatori per vedere l’impatto.</div></div>':'<div class="notice">Per simulare uno scambio servono almeno due squadre e le relative rose.</div>')+'</section>'+
        '<section class="radar-bottom-cta"><div><span class="eyebrow">APPROFONDISCI</span><strong>Vuoi leggere tutti i numeri della lega?</strong><p>Attacco, difesa, forma, confronti e movimenti di mercato.</p></div><button class="btn secondary" data-page="analysis">Apri analisi avanzata ↗</button></section>';
      const roundSelect=q("#radar-round");if(roundSelect&&future.length)roundSelect.onchange=()=>loadRadarPage();
      const deal=q("#radar-deal-form");
      if(deal){
        const fill=(teamId,target)=>{const select=q("#"+target),players=rosters.filter(row=>row.team_id===teamId&&!row.on_loan).sort((a,b)=>a.player_name.localeCompare(b.player_name,"it"));select.innerHTML=players.map(player=>'<option value="'+safeText(player.player_name)+'">'+safeText(player.player_name)+' · '+safeText(player.role)+'</option>').join("")||'<option value="">Nessun giocatore di proprietà disponibile</option>';};
        q("#deal-team-a").value=first;q("#deal-team-b").value=second;fill(first,"deal-player-a");fill(second,"deal-player-b");
        q("#deal-team-a").onchange=()=>fill(q("#deal-team-a").value,"deal-player-a");q("#deal-team-b").onchange=()=>fill(q("#deal-team-b").value,"deal-player-b");
        deal.onsubmit=async event=>{
          event.preventDefault();const button=q("#deal-run"),target=q("#deal-result");button.disabled=true;button.textContent="Calcolo…";
          try{
            const teamFrom=q("#deal-team-a").value,teamTo=q("#deal-team-b").value;
            const result=await api("/api/leagues/"+selectedLeague+"/trade-simulator",methodBody("POST",{teamFrom,teamTo,playerOut:q("#deal-player-a").value,playerIn:q("#deal-player-b").value}));
            const distribution=counts=>'<div class="deal-roles">'+["P","D","C","A"].map(role=>'<span><b>'+role+'</b> '+Number(counts[role]||0)+'</span>').join("")+'</div>',delta=Number(result.costDelta||0);
            target.innerHTML='<div class="deal-result-grid"><article><span>DOPO LO SCAMBIO</span><strong>'+safeText(result.teamFrom)+'</strong>'+distribution(result.after[teamFrom])+'<small>Prima: '+distribution(result.before[teamFrom])+'</small></article>'+
              '<article><span>DOPO LO SCAMBIO</span><strong>'+safeText(result.teamTo)+'</strong>'+distribution(result.after[teamTo])+'<small>Prima: '+distribution(result.before[teamTo])+'</small></article></div>'+
              '<div class="deal-impact '+(delta<0?"down":"up")+'"><strong>'+(delta>0?"+":"")+money(delta)+' CR</strong><span>Differenza tra i prezzi storici d’acquisto</span></div><p class="tiny muted">'+safeText(result.note)+'</p>';
          }catch(error){target.innerHTML='<div class="notice '+(error.status===403?"warn":"")+'">'+safeText(error.message)+'</div>';}
          finally{button.disabled=false;button.textContent="Simula impatto";}
        };
      }
    } catch(error) { pageError("FantaRadar",error); }
  }

  return { loadRoster, loadCalendar, loadRadarPage };
};