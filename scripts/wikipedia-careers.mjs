/* Carriere dei calciatori lette dall'infobox delle voci di Wikipedia in inglese (licenza CC BY-SA 4.0).
 * Servono a completare Wikidata, che a molti giocatori manca di prestiti e trasferimenti (Felipe Anderson senza
 * il West Ham, Wanyama senza il Tottenham) o ha periodi senza data, che l'import deve scartare.
 *
 * fetchWikipediaCareers(qids) → Map(id giocatore → [{ team, from, to, apps, goals }])
 *   team: id Wikidata del club collegato nell'infobox; from/to: anni (to null = ancora lì); apps/goals se presenti.
 *   L'elenco ha anche .complete = true se tutti i club dell'infobox sono stati ricondotti a un id Wikidata.
 * Si leggono solo i club della carriera da professionista (clubs1, clubs2, ...), non le giovanili (youthclubs)
 * né le nazionali (nationalteam). Le squadre riserve le scarta poi l'import, come per Wikidata.
 */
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
  const url = base + "?" + new URLSearchParams({ format: "json", formatversion: "2", maxlag: "5", ...params });
  try {
    const res = await fetch(url, { headers: { "User-Agent": UA } });
    if (res.status === 429 || res.status >= 500) throw new Error("HTTP " + res.status);
    const json = await res.json();
    // gli errori (maxlag, limite di richieste, errori interni) arrivano con HTTP 200: senza riprovare, i 50 giocatori
    // del blocco restavano senza la carriera di Wikipedia e nessuno se ne accorgeva
    if (json.error) throw new Error(json.error.code);
    await sleep(300); // gentilezza verso i servizi pubblici
    return json;
  } catch (e) {
    if (attempt > 5) throw e;
    await sleep(attempt * 4000);
    return api(base, params, attempt + 1);
  }
}

// "2007–2011" → [2007, 2011]; "2024–" → [2024, null]; "2018" → [2018, 2018]
export function parseYears(text) {
  const clean = (text || "").replace(/<[^>]*>|\{\{[^}]*\}\}|&nbsp;/g, " ");
  const m = clean.match(/(\d{4})\s*(?:[–—-]|&ndash;)\s*(\d{4})?/);
  if (m) return [Number(m[1]), m[2] ? Number(m[2]) : null];
  const one = clean.match(/(\d{4})/);
  return one ? [Number(one[1]), Number(one[1])] : null;
}
const num = (text) => { const m = (text || "").replace(/<[^>]*>/g, "").match(/^\s*\(?\s*(\d{1,4})\s*\)?/); return m ? Number(m[1]) : null; };

// righe "| clubs3 = → [[ACF Fiorentina|Fiorentina]] (loan)" con i loro years3, caps3, goals3; molte voci hanno più campi
// sulla stessa riga ("| years1 = 2002–2003 | clubs1 = [[Real Madrid C]] | caps1 = 16"). Prima di dividere si tolgono
// le "|" interne: dei link resta solo il titolo, nei template diventano spazi
export function parseInfobox(text) {
  const fields = {};
  const flat = text.replace(/\[\[([^\]|\n]*)\|[^\]\n]*\]\]/g, "[[$1]]").replace(/\{\{[^{}\n]*\}\}/g, (x) => x.replace(/\|/g, " "));
  for (const m of flat.matchAll(/\|[ \t]*(clubs|years|caps|goals)(\d+)[ \t]*=[ \t]*([^|\n]*)/g)) (fields[m[2]] ??= {})[m[1]] = m[3];
  const out = [];
  for (const k of Object.keys(fields).sort((a, b) => a - b)) {
    const f = fields[k];
    const link = (f.clubs || "").match(/\[\[([^\]|#]+)/);
    const years = parseYears(f.years);
    if (link && years) out.push({ title: link[1].trim(), from: years[0], to: years[1], apps: num(f.caps), goals: num(f.goals) });
  }
  return out;
}

export async function fetchWikipediaCareers(qids, log = console.log) {
  // 1) titolo della voce inglese
  const enTitle = new Map();
  for (const [i, batch] of chunk(qids, 50).entries()) {
    if (i % 20 === 0) log(`Wikipedia: voci ${i * 50}/${qids.length}…`);
    const r = await api("https://www.wikidata.org/w/api.php", { action: "wbgetentities", ids: batch.join("|"), props: "sitelinks", sitefilter: "enwiki" });
    for (const [q, e] of Object.entries(r.entities || {})) if (e.sitelinks?.enwiki) enTitle.set(q, e.sitelinks.enwiki.title);
  }
  // 2) infobox (le prime 20.000 battute della voce bastano)
  const byTitle = new Map([...enTitle].map(([q, t]) => [t, q]));
  const raw = new Map();
  const titles = [...enTitle.values()];
  for (const [i, batch] of chunk(titles, 50).entries()) {
    if (i % 20 === 0) log(`Wikipedia: infobox ${i * 50}/${titles.length}…`);
    const r = await api("https://en.wikipedia.org/w/api.php", { action: "query", prop: "revisions", rvprop: "content", rvslots: "main", titles: batch.join("|"), redirects: "1" });
    const from = sourcesOf(r.query);
    for (const page of r.query?.pages || []) {
      const text = page.revisions?.[0]?.slots?.main?.content;
      const q = [page.title, ...(from.get(page.title) || [])].map((t) => byTitle.get(t)).find(Boolean);
      if (text && q) raw.set(q, parseInfobox(text.slice(0, 20000)));
    }
  }
  // 3) club collegati → id Wikidata
  const clubTitles = [...new Set([...raw.values()].flat().map((c) => c.title))];
  const clubQ = new Map();
  for (const [i, batch] of chunk(clubTitles, 50).entries()) {
    if (i % 40 === 0) log(`Wikipedia: club ${i * 50}/${clubTitles.length}…`);
    const r = await api("https://en.wikipedia.org/w/api.php", { action: "query", prop: "pageprops", ppprop: "wikibase_item", titles: batch.join("|"), redirects: "1" });
    const from = sourcesOf(r.query);
    for (const page of r.query?.pages || []) {
      const q = page.pageprops?.wikibase_item;
      if (!q) continue;
      clubQ.set(page.title, q);
      for (const t of from.get(page.title) || []) clubQ.set(t, q);
    }
  }
  const out = new Map();
  for (const [q, list] of raw) {
    const rows = list.map((c) => ({ team: clubQ.get(c.title), from: c.from, to: c.to, apps: c.apps, goals: c.goals })).filter((c) => c.team);
    // complete: ogni club dell'infobox ha trovato il suo id Wikidata (serve a chi toglie club "assenti" da Wikipedia)
    rows.complete = rows.length === list.length;
    if (rows.length) out.set(q, rows);
  }
  log(`Wikipedia: carriere lette per ${out.size} giocatori su ${qids.length}`);
  return out;
}
