import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const commandCenter = await readFile(new URL("../command-center.js", import.meta.url), "utf8");
const theme = await readFile(new URL("../fantahub-theme.js", import.meta.url), "utf8");
const redesignCss = await readFile(new URL("../fantahub-2.css", import.meta.url), "utf8");
const server = await readFile(new URL("../server/index.js", import.meta.url), "utf8");
const renderConfig = await readFile(new URL("../../render.yaml", import.meta.url), "utf8");
const envExample = await readFile(new URL("../../.env.example", import.meta.url), "utf8");
const scripts = [...html.matchAll(/<script\b(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi)];
if (!scripts.length) throw new Error("No inline application script found in web/index.html");
for (let i = 0; i < scripts.length; i++) {
  new vm.Script(scripts[i][1], { filename: "web/index.html:inline-script-" + (i + 1) + ".js" });
}
new vm.Script(commandCenter, { filename: "web/command-center.js" });
new vm.Script(theme, { filename: "web/fantahub-theme.js" });
if (!html.includes('href="/fantahub-2.css"')) throw new Error("FantaHub 2 stylesheet is not linked");
if (!(html.indexOf('href="/fantahub-2.css"') > html.lastIndexOf("</style>"))) throw new Error("FantaHub 2 stylesheet must load after inline styles");
if (!html.includes('id="theme-toggle"') || !html.includes('src="/fantahub-theme.js"')) throw new Error("Theme switch is not wired into the page");
if (!redesignCss.includes(".mobile-more-menu{display:none!important;pointer-events:none}") || !redesignCss.includes(".mobile-more-menu.open{display:grid!important;pointer-events:auto}") || redesignCss.indexOf(".mobile-more-menu{display:none!important;pointer-events:none}") < redesignCss.indexOf("*/")) throw new Error("The mobile overflow menu must have active CSS rules outside the stylesheet comment and remain hidden until explicitly opened");
if (!html.includes("async function loadLegendsPage()") || !html.includes("/api/legends/world")) throw new Error("Independent Legends Manager UI is missing");
if (!html.includes("aggiorna il ruolo secondo il listone") || !html.includes("non modifica squadra, appartenenza, prezzo o movimenti di mercato")) throw new Error("Listone import must describe role synchronization without implying roster ownership or market changes");
if (html.indexOf('/fantahub-2.css') < html.lastIndexOf('</style>') || !redesignCss.includes('--accent:#ff7a28') || !redesignCss.includes('[data-theme="light"]') || !theme.includes('theme-toggle') || !html.includes('id="theme-toggle"') || !html.includes('/fantahub-theme.js')) throw new Error("The orange FantaHub redesign and light/dark theme must override the legacy styling");
if (!html.includes("d.hallOfFame") || !html.includes("Campioni di Legends") || !html.includes("LA TUA CARRIERA")) throw new Error("The global Hall of Fame and personal career archive must both be visible");
if (!html.includes("proEnabled=!!d.proEnabled") || !html.includes("!proEnabled?'Pro in arrivo'")) throw new Error("The later Pro tier must remain visibly gated by its rollout flag");
if (!renderConfig.includes('key: FANTAHUB_FREE_LAUNCH\n        value: "true"') || !renderConfig.includes('key: FANTAHUB_PRO_ENABLED\n        value: "false"')) throw new Error("Render must launch with the free promotion open and Pro disabled");
if (!renderConfig.includes('key: FANTAHUB_LEGAL_PUBLISHED\n        value: "false"')) throw new Error("Public registration must remain closed until legal notices are published");
if (!server.includes("const legalPublished = () => process.env.FANTAHUB_LEGAL_PUBLISHED === 'true' && legalConfigured()") || !server.includes("if (!legalPublished() && !promoAdmin({email}))")) throw new Error("Public registration must be blocked until legal notices are published, with admin setup access only");
if (!renderConfig.includes("healthCheckPath: /api/health/ready")) throw new Error("Render must use the database-aware readiness endpoint");
if (/^databases:/m.test(renderConfig)) throw new Error("Do not provision expiring Render Free Postgres for FantaHub data");
if (!renderConfig.includes('key: PGSSL\n        value: "require"')) throw new Error("Render must require SSL for the PostgreSQL connection");
for (const key of ["FANTAHUB_DATABASE_URL","FANTAHUB_APP_ORIGIN","FANTAHUB_ADMIN_EMAILS","FANTAHUB_AI_GLOBAL_DAILY_LIMIT","FANTAHUB_EMAIL_FROM","MAILJET_API_KEY","MAILJET_SECRET_KEY","MAILJET_FROM_EMAIL","RESEND_API_KEY","OPENAI_API_KEY","OPENAI_MODEL","FANTAHUB_LEGAL_NAME","FANTAHUB_LEGAL_ADDRESS","FANTAHUB_PRIVACY_EMAIL","FANTAHUB_TERMS_URL","FANTAHUB_PRIVACY_URL"]) {
  if (!renderConfig.includes("key: "+key)) throw new Error("Render blueprint is missing required environment variable "+key);
}
for (const key of ["FANTAHUB_INDIVIDUAL_PRICE_CENTS","FANTAHUB_LEAGUE_PRICE_PER_PARTICIPANT_CENTS","FANTAHUB_COMPLETE_PRICE_PER_PARTICIPANT_CENTS"]) {
  if (!envExample.split("\n").some(line => line.startsWith(key + "="))) throw new Error(".env.example is missing the backend-supported price variable " + key);
}
if (envExample.includes("FANTAHUB_LEAGUE_PRICE_CENTS=")) throw new Error(".env.example must not use the obsolete league price variable");
console.log("FantaHub frontend syntax and wiring checks passed.");

// Exercise the real workbook parser in isolation with a deterministic XLSX adapter.
// Fantafulcho-only corrections must never leak into another league's import.
const parserStart = html.indexOf("function importNorm(");
const parserEnd = html.indexOf("\nconst $=", parserStart);
if (parserStart < 0 || parserEnd < 0) throw new Error("Import parser boundaries not found");
const parserSource = html.slice(parserStart, parserEnd);
const parserContext = {
  XLSX: {
    utils: {
      sheet_to_json(sheet, options = {}) {
        return options.header === 1 ? (sheet.matrix || []) : (sheet.rows || []);
      }
    }
  }
};
vm.createContext(parserContext);
const parserChecks = `
const workbook = {
  SheetNames: ["ROSE"],
  Sheets: {
    ROSE: {
      rows: [
        { Squadra: "Team A", Giocatore: "Fazzini", Ruolo: "P", Prezzo: 5 },
        { Squadra: "Super Barciolona", Giocatore: "Theate", Ruolo: "A", Prezzo: "" },
        { Squadra: "Team Z", Giocatore: "Theate", Ruolo: "D", Prezzo: "" },
        { Squadra: "Super Barciolona", Giocatore: "Marcandalli", Ruolo: "A", Prezzo: 0 },
        { Squadra: "Cacca Italiana FC", Giocatore: "Marcandalli", Ruolo: "C", Prezzo: 1 },
        { Squadra: "Pelati FC", Giocatore: "Skorupski", Ruolo: "A", Prezzo: 4 },
        { Squadra: "AL KAGOT FC", Giocatore: "Skorupski", Ruolo: "D", Prezzo: 0 }
      ]
    }
  }
};
const ordinary = parseImportWorkbook(workbook, "rosters", "Lega di prova");
const fantafulcho = parseImportWorkbook(workbook, "rosters", "Fantafulcho");
globalThis.__parserResult = {
  ordinaryFazziniRole: ordinary.rows.find(row => row.player === "Fazzini")?.role,
  ordinaryTheateTeams: ordinary.rows.filter(row => row.player === "Theate").map(row => row.team).sort().join("|"),
  ordinaryMarcandalliTeams: ordinary.rows.filter(row => row.player === "Marcandalli").map(row => row.team).sort().join("|"),
  ordinarySkorupskiRoles: ordinary.rows.filter(row => row.player === "Skorupski").map(row => row.role).sort().join("|"),
  fantafulchoFazziniRole: fantafulcho.rows.find(row => row.player === "Fazzini")?.role,
  fantafulchoTheate: fantafulcho.rows.filter(row => row.player === "Theate").map(row => row.team + ":" + row.role).join("|"),
  fantafulchoMarcandalli: fantafulcho.rows.filter(row => row.player === "Marcandalli").map(row => row.team + ":" + row.role).join("|"),
  fantafulchoSkorupskiRole: fantafulcho.rows.find(row => row.player === "Skorupski")?.role,
  colorRoles: [
    importRoleFromCell({s:{fill:{fgColor:{rgb:"FFF7DEAD"}}}}),
    importRoleFromCell({s:{fill:{fgColor:{rgb:"FFA5C48D"}}}}),
    importRoleFromCell({s:{fill:{fgColor:{rgb:"FF7CA8F0"}}}}),
    importRoleFromCell({s:{fill:{fgColor:{rgb:"FFE48997"}}}})
  ]
};
`;
new vm.Script(parserSource + parserChecks, { filename: "web/import-parser-tests.js" }).runInContext(parserContext);
assert.equal(parserContext.__parserResult.ordinaryFazziniRole, "P", "Other leagues must keep the imported official role");
assert.equal(parserContext.__parserResult.ordinaryTheateTeams, "Super Barciolona|Team Z", "Other leagues must not receive Fantafulcho-specific roster ownership corrections");
assert.equal(parserContext.__parserResult.ordinaryMarcandalliTeams, "Cacca Italiana FC|Super Barciolona", "Fantafulcho ownership corrections must not move players in another league");
assert.equal(parserContext.__parserResult.ordinarySkorupskiRoles, "A|D", "Fantafulcho role overrides must not change imported roles in another league");
assert.equal(parserContext.__parserResult.fantafulchoFazziniRole, "C", "Fantafulcho's confirmed role correction must still apply in that league");
assert.equal(parserContext.__parserResult.fantafulchoTheate, "Super Barciolona:D", "Fantafulcho's confirmed roster correction must remain scoped to that league");
assert.equal(parserContext.__parserResult.fantafulchoMarcandalli, "Cacca Italiana FC:D", "Marcandalli must remain with the confirmed Fantafulcho owner and defender role, not the zero-credit duplicate");
assert.equal(parserContext.__parserResult.fantafulchoSkorupskiRole, "P", "Skorupski's confirmed Fantafulcho role must remain goalkeeper");
assert.deepEqual(Array.from(parserContext.__parserResult.colorRoles), ["P","D","C","A"], "Leghe roster cell colors must map yellow=P, green=D, blue=C and red=A");
const cleanLegheShape = {
  SheetNames: ["ROSE_IMPORT", "RIEPILOGO"],
  Sheets: {
    ROSE_IMPORT: {
      rows: [
        { Squadra: "Team A", Giocatore: "Keeper One", Ruolo: "Portiere", Costo: 21 },
        { Squadra: "Team A", Giocatore: "Defender One", Ruolo: "Difensore", Costo: 42 },
        { Squadra: "Team A", Giocatore: "Midfielder One", Ruolo: "Centrocampista", Costo: 18 },
        { Squadra: "Team A", Giocatore: "Forward One", Ruolo: "Attaccante", Costo: 35 }
      ]
    },
    RIEPILOGO: { rows: [{ Squadra: "Team A", Giocatori: 4 }] }
  }
};
const cleanLegheImport = parserContext.parseImportWorkbook(cleanLegheShape, "rosters", "Lega di prova");
assert.deepEqual(Array.from(cleanLegheImport.rows, row => row.role), ["P","D","C","A"], "The clean Leghe-derived workbook format must map full Italian role names correctly");
assert.deepEqual(Array.from(cleanLegheImport.rows, row => row.price), [21,42,18,35], "The clean Leghe-derived workbook format must preserve integer purchase prices");
const preparedFixtureRows = Array.from({length:180},(_,i)=>[
  Math.floor(i/5)+1, Math.floor(i/5)+3, "Team "+(i%10+1), 74.5,
  "Team "+((i+1)%10+1), 68.5, i<55?2:"", i<55?1:"",
  i<55?"2-1":"", i<55?"played":"scheduled", "Calendario.xlsx"
]);
const preparedLeagueWorkbook = {
  SheetNames: ["LEGGIMI", "Classifica", "Partite"],
  Sheets: {
    LEGGIMI: { matrix: [["Istruzioni"]] },
    Classifica: { matrix: [
      ["position","team_name","source_field_unlabelled_value","played","wins","draws","losses","goals_for","goals_against","goal_difference","league_points","total_fantapoints","source"],
      [1,"Team A","4",11,8,3,0,29,19,10,27,850,"Classifica.xlsx"]
    ]},
    Partite: { matrix: [
      ["league_matchday","serie_a_matchday","team_a","fantapoints_a","team_b","fantapoints_b","goals_a","goals_b","result_source","status","source"],
      ...preparedFixtureRows
    ]}
  }
};
const preparedStandings = parserContext.parseImportWorkbook(preparedLeagueWorkbook, "standings");
assert.equal(preparedStandings.rows[0].points, 27, "The prepared workbook's league_points column must map to standings points");
assert.equal(preparedStandings.rows[0].fantasyPoints, 850, "The prepared workbook's total_fantapoints column must map to fantasy points");
const preparedCalendar = parserContext.parseImportWorkbook(preparedLeagueWorkbook, "calendar");
assert.deepEqual(JSON.parse(JSON.stringify(preparedCalendar.rows[0])), {matchday:1,home:"Team 1",away:"Team 2",homeScore:2,awayScore:1}, "The prepared workbook's league_matchday/team_a/team_b columns must map to fixtures and scores");
assert.equal(preparedCalendar.rows.length,180,"The prepared workbook's 36-round fixture sheet must preserve all 180 matches");
const preparedResults = parserContext.parseImportWorkbook(preparedLeagueWorkbook, "results");
assert.equal(preparedResults.rows.length,55,"The prepared workbook's result import must include only the 55 matches with scores");
assert.equal(parserContext.detectImportKind({name:"Fantafulcho_Mercato_Semplice_v5.xlsx"}, preparedLeagueWorkbook, "auto"), "standings", "The multi-sheet prepared workbook must be recognized as containing structured league data");
assert.equal(parserContext.detectImportKind({name:"fixture-data.xlsx"}, {SheetNames:["Partite"],Sheets:{Partite:preparedLeagueWorkbook.Sheets.Partite}}, "auto"), "calendar", "A standalone league_matchday/team_a/team_b sheet must be recognized as a fixture calendar");
console.log("Import parser league-isolation, role-color and prepared Leghe workbook checks passed.");

