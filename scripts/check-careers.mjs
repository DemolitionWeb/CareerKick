#!/usr/bin/env node
/* Confronta le carriere di js/data.js (da Wikidata) con l'infobox delle voci di Wikipedia in inglese.
 * Wikidata a volte sbaglia: ad Arturo Vidal manca il Bayer Leverkusen (2007-2011), sostituito da
 * "Universidad de Chile". In un quiz come la Griglia un club mancante rende "sbagliata" una risposta giusta.
 *
 * Per ogni giocatore: titolo della voce inglese (sitelink su Wikidata) → infobox (clubs1, clubs2, ...) →
 * club collegati → loro id Wikidata. I club dell'infobox che non sono nella carriera del gioco finiscono nel rapporto.
 *
 * Uso:   node scripts/check-careers.mjs [--out scripts/career-check.json]
 * Serve Node 18+ e una connessione a internet (circa 10 minuti per 5000 giocatori).
 */
import { readFileSync, writeFileSync } from "node:fs";
import vm from "node:vm";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []));
const OUT = args.out ?? "scripts/career-check.json";
const UA = "CareerKickDataBuilder/0.1 (dataset builder for a football quiz app)";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

// titolo finale → tutti i titoli chiesti che ci portano (normalizzati o redirect). Più titoli possono finire sulla
// stessa voce ("U.S. Città di Palermo" e "Palermo F.C." → "Palermo FC"): vanno tenuti tutti, non solo l'ultimo.
function sourcesOf(query) {
  const back = new Map();
  const add = (to, t) => { const list = back.get(to) || []; if (!list.includes(t)) list.push(t); back.set(to, list); };
  for (const x of query?.normalized || []) add(x.to, x.from);
  for (const x of query?.redirects || []) { add(x.to, x.from); for (const t of back.get(x.from) || []) add(x.to, t); }
  return back;
}

async function api(base, params, attempt = 1) {
  const url = base + "?" + new URLSearchParams({ format: "json", formatversion: "2", ...params });
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (res.status === 429 || res.status >= 500) throw new Error("HTTP " + res.status);
    const json = await res.json();
    await sleep(300); // gentilezza verso i servizi pubblici
    return json;
  } catch (e) {
    if (attempt > 5) throw e;
    await sleep(attempt * 4000);
    return api(base, params, attempt + 1);
  }
}

// ---- dati del gioco ----
const ctx = {};
vm.createContext(ctx);
vm.runInContext(readFileSync("js/data.js", "utf8") + ";this.PLAYERS=PLAYERS;this.CLUBS=CLUBS;", ctx);
const { PLAYERS, CLUBS } = ctx;

// ---- 1) titolo della voce inglese di ogni giocatore ----
const enTitle = new Map();
for (const [i, batch] of chunk(PLAYERS.map((p) => p.q), 50).entries()) {
  if (i % 10 === 0) console.log(`Voci Wikipedia ${i * 50}/${PLAYERS.length}…`);
  const r = await api("https://www.wikidata.org/w/api.php", { action: "wbgetentities", ids: batch.join("|"), props: "sitelinks", sitefilter: "enwiki" });
  for (const [q, e] of Object.entries(r.entities || {})) if (e.sitelinks?.enwiki) enTitle.set(q, e.sitelinks.enwiki.title);
}

// ---- 2) infobox: link dei club da clubs1, clubs2, ... (squadre di club, non nazionali) ----
const infoboxClubs = new Map(); // q -> [{title, years}]
const titleToQ = new Map([...enTitle].map(([q, t]) => [t, q]));
const titles = [...enTitle.values()];
function parseInfobox(text) {
  const out = [];
  const lines = text.split("\n");
  const years = {};
  for (const l of lines) { const m = l.match(/^\s*\|\s*years(\d+)\s*=\s*(.*)$/); if (m) years[m[1]] = m[2].replace(/<[^>]*>|\{\{[^}]*\}\}/g, "").trim(); }
  for (const l of lines) {
    const m = l.match(/^\s*\|\s*clubs(\d+)\s*=\s*(.*)$/);
    if (!m) continue;
    const link = m[2].match(/\[\[([^\]|#]+)/);
    if (link) out.push({ title: link[1].trim(), years: years[m[1]] || "" });
  }
  return out;
}
for (const [i, batch] of chunk(titles, 50).entries()) {
  if (i % 10 === 0) console.log(`Infobox ${i * 50}/${titles.length}…`);
  const r = await api("https://en.wikipedia.org/w/api.php", { action: "query", prop: "revisions", rvprop: "content", rvslots: "main", titles: batch.join("|"), redirects: "1" });
  const from = sourcesOf(r.query);
  for (const page of r.query?.pages || []) {
    const text = page.revisions?.[0]?.slots?.main?.content;
    if (!text) continue;
    const q = [page.title, ...(from.get(page.title) || [])].map((t) => titleToQ.get(t)).find(Boolean);
    if (q) infoboxClubs.set(q, parseInfobox(text.slice(0, 20000)));
  }
}

// ---- 3) id Wikidata dei club collegati ----
const clubTitles = [...new Set([...infoboxClubs.values()].flat().map((c) => c.title))];
const clubQ = new Map();
for (const [i, batch] of chunk(clubTitles, 50).entries()) {
  if (i % 20 === 0) console.log(`Club ${i * 50}/${clubTitles.length}…`);
  const r = await api("https://en.wikipedia.org/w/api.php", { action: "query", prop: "pageprops", ppprop: "wikibase_item", titles: batch.join("|"), redirects: "1" });
  const from = sourcesOf(r.query);
  for (const page of r.query?.pages || []) {
    const q = page.pageprops?.wikibase_item;
    if (!q) continue;
    clubQ.set(page.title, q);
    for (const t of from.get(page.title) || []) clubQ.set(t, q);
  }
}

// ---- 4) confronto: club dell'infobox assenti dalla carriera del gioco ----
// si segnalano solo i club già noti al gioco (presenti in CLUBS): gli altri sono quasi sempre squadre giovanili,
// riserve o club minori che il gioco esclude di proposito
const report = [];
for (const p of PLAYERS) {
  const ib = infoboxClubs.get(p.q);
  if (!ib) continue;
  const ours = new Set(p.c.map((x) => x[0]));
  const missing = [];
  for (const c of ib) {
    const q = clubQ.get(c.title);
    if (q && CLUBS[q] && !ours.has(q) && !missing.some((m) => m.q === q)) missing.push({ q, club: CLUBS[q].en || c.title, years: c.years });
  }
  // club che il gioco ha ma l'infobox no (possibili club inventati, come "Universidad de Chile" per Vidal)
  const ibQ = new Set(ib.map((c) => clubQ.get(c.title)).filter(Boolean));
  const extra = ib.length >= 3 ? [...ours].filter((q) => !ibQ.has(q)).map((q) => ({ q, club: (CLUBS[q] || {}).en || q })) : [];
  if (missing.length || extra.length) report.push({ q: p.q, n: p.n, tier: p.tier, missing, extra });
}
writeFileSync(OUT, JSON.stringify({ checked: infoboxClubs.size, players: PLAYERS.length, at: new Date().toISOString(), report }, null, 1));
console.log(`Controllati ${infoboxClubs.size} giocatori su ${PLAYERS.length}: ${report.filter((r) => r.missing.length).length} con club mancanti, ${report.filter((r) => r.extra.length).length} con club in più → ${OUT}`);
