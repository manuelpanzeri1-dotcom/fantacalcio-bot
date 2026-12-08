import { inflateRawSync } from "node:zlib";

function decodeXml(value) {
  return String(value || "").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function attributes(tag) {
  const out = {};
  for (const match of tag.matchAll(/([A-Za-z_:][\w:.-]*)="([^"]*)"/g)) out[match[1]] = decodeXml(match[2]);
  return out;
}
function zipEntries(buffer) {
  const min = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("File XLSX non valido: directory ZIP non trovata.");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const files = new Map();
  for (let i = 0; i < count; i++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error("Archivio XLSX non valido.");
    const method = buffer.readUInt16LE(offset + 10), compressedSize = buffer.readUInt32LE(offset + 20);
    const nameLength = buffer.readUInt16LE(offset + 28), extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32), localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.toString("utf8", offset + 46, offset + 46 + nameLength);
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    const data = method === 0 ? compressed : method === 8 ? inflateRawSync(compressed) : null;
    if (!data) throw new Error("Compressione XLSX non supportata.");
    files.set(name, data.toString("utf8"));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}
function colIndex(reference) {
  let n = 0;
  for (const c of String(reference || "").replace(/\d/g, "")) n = n * 26 + c.charCodeAt(0) - 64;
  return n - 1;
}
function textNodes(xml) {
  return [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map(m => decodeXml(m[1])).join("");
}
function parseSheet(xml, sharedStrings) {
  const rows = [];
  for (const rowMatch of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cellMatch of rowMatch[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attr = attributes(cellMatch[1]), index = colIndex(attr.r), body = cellMatch[2], type = attr.t || "n";
      const valueMatch = body.match(/<v>([\s\S]*?)<\/v>/);
      let value = "";
      if (type === "inlineStr") value = textNodes(body);
      else if (valueMatch) {
        const raw = decodeXml(valueMatch[1]);
        if (type === "s") value = sharedStrings[Number(raw)] ?? "";
        else if (type === "b") value = raw === "1";
        else if (type === "str") value = raw;
        else if (raw !== "" && Number.isFinite(Number(raw))) value = Number(raw);
        else value = raw;
      }
      row[index] = value;
    }
    rows.push(row);
  }
  return rows;
}
export function readXlsxSheet(buffer, wantedSheet) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) throw new Error("Allegato Excel vuoto o non valido.");
  const files = zipEntries(buffer), workbook = files.get("xl/workbook.xml"), rels = files.get("xl/_rels/workbook.xml.rels");
  if (!workbook || !rels) throw new Error("Il file non sembra un workbook Excel valido.");
  const relationshipMap = {};
  for (const match of rels.matchAll(/<Relationship\b[^>]*\/?>/g)) {
    const a = attributes(match[0]); relationshipMap[a.Id] = a.Target;
  }
  let sheetPath = null;
  return [...workbook.matchAll(/<sheet[^>]*>/g)].map(match => attributes(match[0]).name).filter(Boolean);
    const a = attributes(match[0]);
    if (String(a.name || "").trim().toLowerCase() === wantedSheet.toLowerCase()) {
      const target = relationshipMap[a["r:id"]];
      if (!target) throw new Error("Collegamento del foglio Excel non trovato.");
      sheetPath = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.?\//, "");
      sheetPath = sheetPath.replace("xl/xl/", "xl/");
      break;
    }
  }
  if (!sheetPath) throw new Error('Nel file manca il foglio "' + wantedSheet + '".');
  const sheet = files.get(sheetPath);
  if (!sheet) throw new Error("Contenuto del foglio Excel non trovato.");
  const sharedXml = files.get("xl/sharedStrings.xml") || "";
  const sharedStrings = [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(m => textNodes(m[1]));
  return parseSheet(sheet, sharedStrings);
}

export function listXlsxSheetNames(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) throw new Error("Allegato Excel vuoto o non valido.");
  const files = zipEntries(buffer), workbook = files.get("xl/workbook.xml");
  if (!workbook) throw new Error("Il file non sembra un workbook Excel valido.");
  return [...workbook.matchAll(/<sheet\b[^>]*\\/?\s*>/g)].map(match => attributes(match[0]).name).filter(Boolean);
}
