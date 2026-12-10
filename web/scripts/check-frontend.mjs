import { readFile } from "node:fs/promises";
import vm from "node:vm";

const html = await readFile(new URL("../index.html", import.meta.url), "utf8");
const commandCenter = await readFile(new URL("../command-center.js", import.meta.url), "utf8");
const theme = await readFile(new URL("../fantahub-theme.js", import.meta.url), "utf8");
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
if (!html.includes("async function loadLegendsPage()") || !html.includes("/api/legends/world")) throw new Error("Independent Legends Manager UI is missing");
console.log("FantaHub frontend syntax and wiring checks passed.");
