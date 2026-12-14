import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as XLSX from 'xlsx';
import vm from 'node:vm';

const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
const start=html.indexOf('function importNorm('),end=html.indexOf('\nconst $=',start);
assert.ok(start>=0&&end>start,'The import parser source must be present in the application');
const context={XLSX,TextDecoder};
vm.createContext(context);
new vm.Script(html.slice(start,end)+'\nglobalThis.__importApi={readImportWorkbook,parseImportWorkbook};',{filename:'web/import-workbook-smoke.js'}).runInContext(context);

const workbook=XLSX.utils.book_new();
const rosterSheet=XLSX.utils.aoa_to_sheet([
  ['Squadra','Giocatore','Ruolo','Prezzo'],
  ['Super Barciolona','Fazzini','P',5],
  ['Team Due','Theate','D',12]
]);
XLSX.utils.book_append_sheet(workbook,rosterSheet,'Rose');
const xlsxBytes=XLSX.write(workbook,{type:'buffer',bookType:'xlsx'});
const xlsxArray=new Uint8Array(xlsxBytes);
const xlsxFile={name:'rose.xlsx',arrayBuffer:async()=>xlsxArray.buffer.slice(xlsxArray.byteOffset,xlsxArray.byteOffset+xlsxArray.byteLength)};
const parsedWorkbook=await context.__importApi.readImportWorkbook(xlsxFile);
const parsedRosters=context.__importApi.parseImportWorkbook(parsedWorkbook,'rosters','Lega di prova');
assert.equal(parsedRosters.rows.length,2,'A real XLSX workbook must yield both roster rows');
assert.equal(parsedRosters.rows.find(row=>row.player==='Fazzini')?.team,'Super Barciolona','The XLSX roster parser must preserve team ownership');
assert.equal(parsedRosters.rows.find(row=>row.player==='Theate')?.role,'D','The XLSX roster parser must preserve official roles');

const csv='Ruolo;Nome;Squadra;FVM\nP;Sommer;Inter;10\nD;Bastoni;Inter;15\n';
const csvBytes=new TextEncoder().encode(csv);
const csvFile={name:'listone.csv',arrayBuffer:async()=>csvBytes.buffer.slice(csvBytes.byteOffset,csvBytes.byteOffset+csvBytes.byteLength)};
const parsedCsv=await context.__importApi.readImportWorkbook(csvFile);
const parsedListone=context.__importApi.parseImportWorkbook(parsedCsv,'listone');
assert.ok(parsedListone.rows.some(row=>row.player==='Sommer'&&row.role==='P'),'The semicolon-delimited CSV listone must parse correctly');
assert.ok(parsedListone.rows.some(row=>row.player==='Bastoni'&&row.role==='D'),'The CSV parser must retain player roles and club data');
const commaCsv='Nome squadra,Giocatore,Ruolo,Prezzo\nSuper Barciolona,Theate,D,1\nCacca Italiana FC,Marcandalli,D,1\nPelati FC,Skorupski,P,4\n';
const commaBytes=new TextEncoder().encode(commaCsv);
const commaFile={name:'rose-leghe.csv',arrayBuffer:async()=>commaBytes.buffer.slice(commaBytes.byteOffset,commaBytes.byteOffset+commaBytes.byteLength)};
const parsedComma=await context.__importApi.readImportWorkbook(commaFile);
const parsedCommaRosters=context.__importApi.parseImportWorkbook(parsedComma,'rosters','Fantafulcho');
assert.equal(parsedCommaRosters.rows.length,3,'A comma-delimited Italian Leghe roster must preserve all rows');
assert.ok(parsedCommaRosters.rows.some(row=>row.team==='Super Barciolona'&&row.player==='Theate'&&row.role==='D'&&row.price===1),'Italian comma CSV headers and integer prices must be recognized');
assert.ok(parsedCommaRosters.rows.some(row=>row.team==='Cacca Italiana FC'&&row.player==='Marcandalli'&&row.role==='D'),'The confirmed Fantafulcho ownership correction must work with a comma CSV source');
assert.ok(parsedCommaRosters.rows.some(row=>row.player==='Skorupski'&&row.role==='P'),'The confirmed Fantafulcho goalkeeper correction must work with a comma CSV source');
console.log('Real XLSX and CSV workbook smoke passed.');
