#!/usr/bin/env node
/* Genera js/data.js con le carriere dei calciatori prese da Wikidata
 * (i dati strutturati dietro gli infobox di Wikipedia, licenza CC0: riutilizzabili anche in un'app commerciale).
 *
 * Uso:   node scripts/build-players.mjs [--min-sitelinks 25] [--since 1995] [--out js/data.js]
 * Serve Node 18+ (fetch integrato) e una connessione a internet.
 *
 * Il campionato di ogni periodo in un club si ricava dalle stagioni su Wikidata (P3450 + squadre partecipanti P1923):
 * il Brescia di Pirlo nel 1995 conta come Serie A anche se oggi il club è altrove.
 * Per le stagioni che mancano su Wikidata si usano le stagioni vicine o, per le più recenti, il campionato attuale (P118).
 *
 * Limite noto: i periodi senza data di inizio vengono scartati perché non si possono ordinare.
 *
 * Le carriere si completano con l'infobox delle voci di Wikipedia in inglese (CC BY-SA 4.0, vedi wikipedia-careers.mjs):
 * a molti giocatori Wikidata manca qualche club (prestiti, trasferimenti mai inseriti) o lo ha senza date.
 * Un club di Wikipedia si aggiunge solo se Wikidata non ha già lo stesso club in anni vicini; Wikidata resta la base.
 * Un club di Wikidata che Wikipedia (con almeno 3 club in carriera) non elenca si toglie: di solito è un omonimo o una giovanile.
 * Gli errori veri di Wikidata (club dove il giocatore non ha mai giocato) si tolgono in scripts/career-fixes.json.
 *
 * Scrive anche js/club-countries.js con il paese di ogni club, usato dagli indizi della modalità "Chi sono?".
 * Per rigenerare solo quello dai club già in js/data.js:  node scripts/build-players.mjs --countries-only
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { fetchWikipediaCareers } from "./wikipedia-careers.mjs";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc), [])
);
const MIN_SITELINKS = Number(args["min-sitelinks"] ?? 25); // pagine Wikipedia in altre lingue = notorietà
const SINCE = Number(args.since ?? 1995);                  // ultimo club dal SINCE in poi
const OUT = args.out ?? "js/data.js";
// errori di Wikidata corretti a mano, trovati con scripts/check-careers.mjs (es. Vidal senza il Bayer Leverkusen)
const FIXES = JSON.parse(readFileSync(new URL("./career-fixes.json", import.meta.url), "utf8")).players;
const COUNTRIES_OUT = "js/club-countries.js";

const ENDPOINT = "https://query.wikidata.org/sparql";
const UA = "CareerKickDataBuilder/0.1 (dataset builder for a football quiz app)";
const LANGS = ["it", "en", "es", "fr", "de", "pt"];
const LEAGUES = {
  Q15804: "SA", Q9448: "PL", Q324867: "LL", Q82595: "BL", Q13394: "L1",
  Q182994: "PT", Q167541: "NL", Q216022: "BE", Q202699: "CH", Q235114: "GR"
};
// competizioni che contano come lo stesso campionato (la First Division inglese fino al 1991)
const LEAGUE_ALIASES = { Q754839: "PL" };
// campionati le cui stagioni su Wikidata quasi mai elencano le squadre (P1923): negli anni senza dati
// vale il campionato attuale del club, accettando l'errore per chi in quegli anni era retrocesso
const SPARSE_LEAGUES = new Set(["PT", "NL", "BE", "CH", "GR"]);
// la notorietà (tier) si misura sui giocatori passati dai 5 grandi campionati,
// così aggiungere campionati minori non cambia la difficoltà dei giocatori che c'erano già
const BIG5 = new Set(["SA", "PL", "LL", "BL", "L1"]);
const NOW = new Date().getFullYear() + new Date().getMonth() / 12;
const TODAY = new Date().toISOString().slice(0, 10);
const NATIONAL_TEAM = "Q6979593";
const SPECIAL_NATIONS = { Q21: "ENG", Q25: "WAL", Q22: "SCO", Q26: "NIR" };
// squadre giovanili, riserve e nazionali da escludere dal percorso
const EXCLUDE_TEAM = /\b(national|nazionale|selección|équipe de france|U-?\d{2}|under[- ]?\d{2}|olympic|primavera|next gen|castilla|juvenil|youth|reserves?|junior team|academy|women|femminile|jong|II|B)\b|Atlètic/i;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const qid = (uri) => uri.slice(uri.lastIndexOf("/") + 1);
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

async function sparql(query, attempt = 1) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "User-Agent": UA, Accept: "application/sparql-results+json", "Content-Type": "application/x-www-form-urlencoded" },
      body: "query=" + encodeURIComponent(query)
    });
  } catch (e) { // connessione chiusa, spesso per timeout lato server
    if (attempt > 5) throw e;
    console.warn(`  errore di rete (${e.cause?.code || e.message}), riprovo tra ${attempt * 5}s`);
    await sleep(attempt * 5000);
    return sparql(query, attempt + 1);
  }
  if (res.status === 429 || res.status >= 500) {
    if (attempt > 5) throw new Error(`Wikidata HTTP ${res.status} dopo 5 tentativi`);
    const wait = Number(res.headers.get("retry-after")) * 1000 || attempt * 5000;
    console.warn(`  HTTP ${res.status}, riprovo tra ${wait / 1000}s`);
    await sleep(wait);
    return sparql(query, attempt + 1);
  }
  if (!res.ok) throw new Error(`Wikidata HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
  await sleep(1000); // gentilezza verso il servizio pubblico
  return (await res.json()).results.bindings;
}

const unmappedPositions = {};
function positionCode(label) {
  if (!label) return null;
  const l = label.toLowerCase();
  if (l.includes("goalkeeper")) return "GK";
  if (/forward|striker|winger|attacker/.test(l)) return "FW";
  if (/midfield|playmaker|half/.test(l)) return "MF"; // "wing half", "half-back"
  if (/back|defender|sweeper|libero|stopper/.test(l)) return "DF";
  unmappedPositions[label] = (unmappedPositions[label] || 0) + 1;
  return null;
}

// con più ruoli su Wikidata "portiere" spesso è una presenza d'emergenza (es. Enzo Pérez): vale il ruolo di movimento.
// Tra i ruoli di movimento conta il più offensivo, quello che il giocatore ha di solito nell'infobox.
// ruoli sbagliati su Wikidata, corretti a mano (id Wikidata → ruolo)
const POSITION_FIX = {
  Q287815: "FW" // Royston Drenthe: ala, su Wikidata risulta solo "portiere"
};

// nomi di club sbagliati o manomessi su Wikidata, corretti a mano (id Wikidata → nome inglese)
const CLUB_NAME_FIX = {
  Q812723: "Al-Nasr", // Dubai: il nome inglese era "Alshariqa", un altro club
  Q2469894: "Barracas Central", // il nome inglese era stato cambiato in "Real Madrid"
  Q5969828: "Lanceros Boyacá" // primo club di Falcao: il nome inglese era stato cambiato in "Gimnasia de la plata"
};

export function mainPosition(codes) {
  if (!codes?.size) return null;
  for (const c of ["FW", "MF", "DF"]) if (codes.has(c)) return c;
  return "GK";
}

// Wikidata ha errori nelle statistiche: per i portieri a volte i gol sono quelli subiti (Abbiati 138 gol col Milan),
// altrove ci sono cifre impossibili (2000 gol, 1480 presenze). Un dato non credibile si scarta (null) invece di mostrarlo.
export function cleanStats(pos, years, apps, goals) {
  if (apps != null && apps > Math.max(years, 1) * 70) apps = null; // più di 70 partite di campionato a stagione
  if (apps == null) return [null, null];                          // gol senza presenze non si possono verificare
  if (goals != null) {
    // un portiere rigorista (Butt, Chilavert) arriva a un gol ogni 7-8 partite; i gol subiti sono quasi uno a partita
    // con poche presenze 2-3 gol di un portiere sono quasi sempre gol subiti (Diallo al Rennes: 2 presenze, 3 "gol")
    const maxGoals = pos === "GK" ? (apps < 15 ? 1 : Math.max(3, apps * 0.2)) : apps * 1.5 + 3;
    if (goals > maxGoals) goals = null;
  }
  return [apps, goals];
}

// "Real Madrid Club de Fútbol" → "Real Madrid", "SSC Napoli" → "Napoli", "AS Reggina 1914" → "Reggina",
// "Football Club de Sion" → "Sion", "Fussballclub Basel" → "Basel"
export function shortName(name) {
  let s = name, prev;
  do {
    prev = s;
    s = s.replace(/\s+(F\.?C\.?|A\.?F\.?C\.?|C\.?F\.?C\.?|C\.?F\.?|S\.?C\.?|Calcio|Club de Fútbol|Fútbol Club|Football Club|Sports? Club|Fotbollförening|S\.?p\.?A\.?|\d{4})$/, "")
      .replace(/^(F\.?C\.?|A\.?F\.?C\.?|S\.?S\.?C\.?|A\.?C\.?F\.?|A\.?S\.?D\.?|U\.?S\.?|A\.?S\.?|A\.?C\.?|S\.?S\.?|R\.?C\.?D\.?|C\.?F\.?|SV|VfL|VfB|Fußball-Club|Football Club|Associazione Calcio|Associazione Sportiva|Unione Sportiva|Società Sportiva|Società Polisportiva|Fussball ?[Cc]lub|Futebol Clube|Sportclub)\s+(?:(?:de|do|da)\s+)?/, "")
      .trim();
  } while (s !== prev);
  return s.length >= 3 ? s : name;
}

// Wikidata a volte ha due voci per lo stesso club (la società polisportiva e la squadra di calcio, o un doppione):
// un giocatore risulta così due volte nello stesso club, con gli stessi anni ("AEK Athens" e "A.E.K.", "Legia Warsaw" due volte).
// Due righe sono lo stesso periodo se hanno gli stessi anni e il nome è uguale in una lingua, oppure se un nome è
// l'inizio dell'altro (A.E.K. → AEK Athens) e le presenze coincidono. Le squadre riserve ("Real Madrid C") hanno presenze
// diverse dalla prima squadra e quindi restano separate.
// rows: [club, campionato, anno arrivo, anno uscita, presenze, gol]; clubs: { qid: { lingua: nome } }
const compact = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
export function sameClub(rowA, rowB, clubs) {
  if (rowA[0] === rowB[0] || rowA[2] !== rowB[2] || (rowA[3] ?? null) !== (rowB[3] ?? null)) return false;
  const na = Object.values(clubs[rowA[0]] || {}).map(compact).filter(Boolean);
  const nb = Object.values(clubs[rowB[0]] || {}).map(compact).filter(Boolean);
  if (na.some((x) => nb.includes(x))) return true;
  const prefix = na.some((x) => nb.some((y) => x.length >= 3 && y.length >= 3 && (x.startsWith(y) || y.startsWith(x))));
  return prefix && rowA[4] != null && rowA[4] > 0 && rowA[4] === rowB[4];
}
export function mergeDuplicateClubs(rows, clubs) {
  const out = [];
  for (const row of rows) {
    const twin = out.find((r) => sameClub(r, row, clubs));
    if (!twin) { out.push(row); continue; }
    // tiene la voce con il campionato riconosciuto e completa i dati mancanti
    if (twin[1] === "X" && row[1] !== "X") { twin[0] = row[0]; twin[1] = row[1]; }
    for (let i = 4; i < row.length; i++) twin[i] ??= row[i];
  }
  return out;
}

// lo stesso periodo a volte c'è due volte con l'anno di arrivo diverso (Reyes all'Atlético 2007-2012 e 2009-2012, 103 presenze
// in tutti e due). Se un periodo è dentro l'altro, nello stesso club, e le statistiche sono uguali o mancano in uno dei due,
// resta solo il più lungo. Con statistiche diverse non si sa quale sia giusto e restano tutti e due.
export function mergeNestedSpells(rows) {
  const out = [], to = (r) => r[3] ?? Infinity;
  for (const row of rows) {
    const i = out.findIndex((r) => r[0] === row[0] && row[2] < to(r) && to(row) <= to(r) &&
      (r[4] == null || row[4] == null || (r[4] === row[4] && r[5] === row[5])));
    if (i < 0) { out.push(row); continue; }
    if (out[i][4] == null && row[4] != null) out[i] = [...out[i].slice(0, 3), out[i][3] ?? null, ...row.slice(4)];
  }
  return out;
}

// data ISO → anno con decimali; una data al 1° gennaio di solito ha solo l'anno, la si porta a luglio
function frac(iso) {
  const y = Number(iso.slice(0, 4)), md = iso.slice(5, 10);
  return md === "01-01" ? y + 0.5 : y + (Number(iso.slice(5, 7)) - 1) / 12;
}

// giocatori del file attuale: servono ad accorgersi di chi sparisce dopo una risposta incompleta di Wikidata
function previousPlayers() {
  if (!existsSync(OUT)) return [];
  const m = readFileSync(OUT, "utf8").match(/const PLAYERS = (\[.*\])\.map\(/);
  return m ? JSON.parse(m[1]) : [];
}

async function main() {
  const previous = previousPlayers();
  // 0) squadre partecipanti a ogni stagione dei campionati
  const seasons = {}; // code -> { years: Set, teams: Map(team -> Set(anno di inizio stagione)), last }
  for (const [leagueQ, code] of [...Object.entries(LEAGUES), ...Object.entries(LEAGUE_ALIASES)]) {
    console.log(`Stagioni ${code} (${leagueQ})…`);
    // dal 2020-21 le stagioni di Bundesliga (e alcune greche) elencano una voce "prima squadra" separata
    // (es. Q97905919 "FC Bayern München") invece del club a cui sono collegati i giocatori (Q15789):
    // la stagione vale anche per il club padre (P831), altrimenti Bayern, Dortmund & co. risultano "Altro campionato"
    const rows = await sparql(`
      SELECT ?team ?parent ?start WHERE {
        ?season wdt:P3450 wd:${leagueQ} ; wdt:P1923 ?team ; wdt:P580 ?start .
        OPTIONAL { ?team wdt:P831 ?parent }
      }`);
    const L = (seasons[code] ??= { years: new Set(), teams: new Map(), last: 0 });
    for (const r of rows) {
      const y = Number(r.start.value.slice(0, 4));
      L.years.add(y); L.last = Math.max(L.last, y);
      for (const team of [qid(r.team.value), r.parent && qid(r.parent.value)].filter(Boolean)) {
        if (!L.teams.has(team)) L.teams.set(team, new Set());
        L.teams.get(team).add(y);
      }
    }
  }

  // 1) giocatori passati da un club che è oggi in uno dei campionati o che ci ha giocato dal SINCE-20 in poi
  const players = new Map(); // qid -> { sl }
  const searchClubs = new Set();
  for (const [leagueQ, code] of Object.entries(LEAGUES)) {
    const current = await sparql(`SELECT ?club WHERE { ?club wdt:P118 wd:${leagueQ} }`);
    current.forEach((r) => searchClubs.add(qid(r.club.value)));
    for (const [team, years] of seasons[code]?.teams || []) if ([...years].some((y) => y >= SINCE - 20)) searchClubs.add(team);
  }
  const clubList = [...searchClubs];
  for (const [i, batch] of chunk(clubList, 40).entries()) {
    console.log(`Cerco giocatori, club ${i * 40 + 1}-${i * 40 + batch.length} di ${clubList.length}…`);
    const rows = await sparql(`
      SELECT DISTINCT ?player ?sl WHERE {
        VALUES ?club { ${batch.map((q) => "wd:" + q).join(" ")} }
        ?player p:P54/ps:P54 ?club ; wdt:P106 wd:Q937857 ; wikibase:sitelinks ?sl .
        FILTER(?sl >= ${MIN_SITELINKS})
        FILTER NOT EXISTS { ?player wdt:P21 wd:Q6581072 } # il quiz è sul calcio maschile: escluse le calciatrici
      }`);
    rows.forEach((r) => players.set(qid(r.player.value), { sl: Number(r.sl.value) }));
  }
  // Wikidata a volte risponde senza errori ma con righe mancanti (il 28/12/2026 sparivano 235 giocatori, tra cui
  // Haidara e Harit): chi c'era già e non è stato trovato si cerca di nuovo per id, con le stesse condizioni
  const belowFame = new Set(); // spariti per un motivo valido: meno pagine Wikipedia della soglia
  const lost = previous.map((p) => p.q).filter((q) => !players.has(q));
  for (const batch of chunk(lost, 150)) {
    const rows = await sparql(`
      SELECT DISTINCT ?player ?sl WHERE {
        VALUES ?player { ${batch.map((q) => "wd:" + q).join(" ")} }
        ?player wdt:P106 wd:Q937857 ; wikibase:sitelinks ?sl .
        FILTER NOT EXISTS { ?player wdt:P21 wd:Q6581072 }
      }`);
    for (const r of rows) {
      const q = qid(r.player.value), sl = Number(r.sl.value);
      if (sl >= MIN_SITELINKS) players.set(q, { sl }); else belowFame.add(q);
    }
  }
  if (lost.length) console.log(`  ${lost.length} giocatori di prima non trovati, ${lost.filter((q) => players.has(q)).length} ripresi per id`);
  console.log(`  ${players.size} giocatori unici`);

  const ids = [...players.keys()];
  const teams = new Set();

  // 2) dati anagrafici, alias e carriere, a blocchi
  async function loadPlayers(batch) {
    const values = batch.map((q) => "wd:" + q).join(" ");

    const info = await sparql(`
      SELECT ?player ?name ?mul ?birth ?nat ?natIso ?cit ?citIso ?posLabel WHERE {
        VALUES ?player { ${values} }
        OPTIONAL { ?player rdfs:label ?name FILTER(lang(?name) = "en") }
        OPTIONAL { ?player rdfs:label ?mul FILTER(lang(?mul) = "mul") }
        OPTIONAL { ?player wdt:P569 ?birth }
        OPTIONAL { ?player wdt:P1532 ?nat OPTIONAL { ?nat wdt:P297 ?natIso } }
        OPTIONAL { ?player wdt:P27 ?cit OPTIONAL { ?cit wdt:P297 ?citIso } }
        OPTIONAL { ?player wdt:P413 ?pos . ?pos rdfs:label ?posLabel FILTER(lang(?posLabel) = "en") }
      } ORDER BY ?player ?birth ?nat ?natIso ?cit ?citIso`); // ordine fisso: con più valori vince sempre lo stesso
    for (const r of info) {
      const p = players.get(qid(r.player.value));
      // quando il nome è uguale in tutte le lingue Wikidata lo tiene solo in "mul" (Lionel Messi, Xavi)
      const name = r.name || r.mul;
      if (name && !p.n) p.n = name.value;
      if (r.birth && !p.b) p.b = Number(r.birth.value.slice(0, 4));
      const natQ = r.nat && qid(r.nat.value);
      p.nat ??= SPECIAL_NATIONS[natQ] || r.natIso?.value || undefined;
      p.cit ??= r.citIso?.value;
      const pos = positionCode(r.posLabel?.value);
      if (pos) (p.poss ??= new Set()).add(pos);
    }

    const aliases = await sparql(`
      SELECT ?player ?alias WHERE {
        VALUES ?player { ${values} }
        ?player skos:altLabel ?alias FILTER(lang(?alias) IN (${LANGS.map((l) => `"${l}"`).join(",")}))
      }`);
    for (const r of aliases) {
      const p = players.get(qid(r.player.value));
      (p.a ??= new Set()).add(r.alias.value);
    }

    const career = await sparql(`
      SELECT ?player ?team ?start ?end ?apps ?goals WHERE {
        VALUES ?player { ${values} }
        ?player p:P54 ?st . ?st ps:P54 ?team .
        FILTER NOT EXISTS { ?team wdt:P31 wd:${NATIONAL_TEAM} }
        OPTIONAL { ?st pq:P580 ?start }
        OPTIONAL { ?st pq:P582 ?end }
        OPTIONAL { ?st pq:P1350 ?apps }
        OPTIONAL { ?st pq:P1351 ?goals }
      }`);
    // una data "valore sconosciuto" su Wikidata arriva come nodo anonimo (…/.well-known/genid/…), non come data:
    // va trattata come assente, altrimenti l'anno diventa NaN e il periodo finisce in "Altro campionato"
    const date = (b) => (b && /^\d{4}-\d{2}-\d{2}/.test(b.value) ? b.value : null);
    for (const r of career) {
      const start = date(r.start), end = date(r.end);
      if (!start || start.slice(0, 10) > TODAY) continue; // i trasferimenti già annunciati entrano quando iniziano
      const p = players.get(qid(r.player.value));
      // arrivo prima dei 14 anni: data sbagliata su Wikidata (Akwá 1804, Ander Herrera al Manchester United nel 1984)
      // oppure anni nelle giovanili segnati come prima squadra (Adama Traoré al Barcellona nel 2004, a 8 anni).
      // Il periodo si scarta, e se Wikipedia lo elenca torna da lì con gli anni giusti
      if (Number(start.slice(0, 4)) < (p.b ?? 1900) + 14) continue;
      const team = qid(r.team.value);
      const num = (b) => (b && /^\d+$/.test(b.value) ? Number(b.value) : null);
      (p.stints ??= []).push({
        team, a: frac(start), b: end ? frac(end) : null,
        apps: num(r.apps), goals: num(r.goals)
      });
      teams.add(team);
    }
  }
  for (const [i, batch] of chunk(ids, 150).entries()) {
    console.log(`Blocco ${i + 1}/${Math.ceil(ids.length / 150)}…`);
    await loadPlayers(batch);
  }
  // stesso motivo di sopra: chi è rimasto senza un dato indispensabile si chiede di nuovo, a blocchi più piccoli
  const hollow = ids.filter((q) => { const p = players.get(q); return !p.n || !p.b || !p.poss || !p.stints; });
  for (const [i, batch] of chunk(hollow, 50).entries()) {
    console.log(`Dati incompleti, blocco ${i + 1}/${Math.ceil(hollow.length / 50)}…`);
    for (const q of batch) players.set(q, { sl: players.get(q).sl });
    await loadPlayers(batch);
  }

  // club che Wikidata non ha (o ha senza data d'inizio, quindi scartati sopra), presi dall'infobox di Wikipedia.
  // Se Wikipedia non risponde si va avanti con i soli dati di Wikidata, come prima.
  let wp = new Map(), wpOk = true;
  try { wp = await fetchWikipediaCareers([...players.keys()]); } catch (e) { wpOk = false; console.warn(`  Wikipedia non raggiungibile (${e.message}): solo Wikidata`); }
  let wpAdded = 0;
  for (const [id, rows] of wp) {
    const p = players.get(id);
    if (!p) continue;
    const have = p.stints ? p.stints.slice() : [];
    for (const r of rows) {
      if (r.from > Math.floor(NOW)) continue;
      // stesso club in anni vicini (±1) = stesso periodo: vale quello di Wikidata, che ha date più precise
      const same = have.some((s) => s.team === r.team && Math.floor(s.a) <= (r.to ?? 9999) + 1 && (s.b == null ? 9999 : Math.floor(s.b)) >= r.from - 1);
      if (same) continue;
      (p.stints ??= []).push({ team: r.team, a: r.from + 0.5, b: r.to != null ? r.to + 0.5 : null, apps: r.apps, goals: r.goals });
      teams.add(r.team);
      wpAdded++;
    }
  }
  console.log(`Wikipedia: ${wpAdded} periodi aggiunti alle carriere`);

  // al contrario: un club che Wikidata assegna ma che l'infobox di Wikipedia, quando elenca almeno 3 club, non ha
  // proprio si toglie. Quasi sempre è un omonimo collegato male (Renato Ibarra al Barcelona invece che al Barcelona SC
  // ecuadoriano), una squadra giovanile o riserve segnata come prima squadra (Arteta al Barcelona) o un errore.
  let wpRemoved = 0;
  for (const [id, rows] of wp) {
    const p = players.get(id);
    // solo se l'infobox è stato letto per intero: un club con link non risolto sembrerebbe "assente"
    if (!p || !p.stints || rows.length < 3 || !rows.complete) continue;
    const known = new Set(rows.map((r) => r.team));
    const before = p.stints.length;
    p.stints = p.stints.filter((s) => known.has(s.team));
    wpRemoved += before - p.stints.length;
  }
  console.log(`Wikipedia: ${wpRemoved} periodi di Wikidata tolti perché assenti dalla carriera su Wikipedia`);

  // correzioni a mano: club sbagliato sostituito, periodi mancanti aggiunti, club inesistenti tolti
  for (const [id, fx] of Object.entries(FIXES)) {
    const p = players.get(id);
    if (!p || !p.stints) { console.warn(`  correzione per ${id} (${fx.n}) non applicata: giocatore assente`); continue; }
    for (const r of fx.replace || []) for (const s of p.stints) if (s.team === r.from) { s.team = r.to; teams.add(r.to); }
    for (const t of fx.remove || []) p.stints = p.stints.filter((s) => s.team !== t);
    for (const a of fx.add || []) { p.stints.push({ team: a.team, a: a.from + 0.5, b: a.to != null ? a.to + 0.5 : null, apps: null, goals: null }); teams.add(a.team); }
  }

  // 3) nomi dei club in tutte le lingue e campionato
  const clubs = {};
  const clubLeague = {};
  const teamIds = [...teams];
  for (const [i, batch] of chunk(teamIds, 300).entries()) {
    console.log(`Club ${i + 1}/${Math.ceil(teamIds.length / 300)}…`);
    const values = batch.map((q) => "wd:" + q).join(" ");
    const labels = await sparql(`
      SELECT ?team ?label WHERE {
        VALUES ?team { ${values} }
        ?team rdfs:label ?label FILTER(lang(?label) IN (${[...LANGS, "mul"].map((l) => `"${l}"`).join(",")}))
      }`);
    for (const r of labels) (clubs[qid(r.team.value)] ??= {})[r.label["xml:lang"]] = shortName(r.label.value);
    // "mul" vale per tutte le lingue: fa da nome inglese quando quello manca, che è il nome di riserva del gioco
    for (const q of batch) if (clubs[q]?.mul) { clubs[q].en ??= clubs[q].mul; delete clubs[q].mul; }
    for (const q of batch) if (CLUB_NAME_FIX[q]) (clubs[q] ??= {}).en = CLUB_NAME_FIX[q];
    const leagues = await sparql(`
      SELECT ?team ?league WHERE { VALUES ?team { ${values} } ?team wdt:P118 ?league }`);
    for (const r of leagues) {
      const code = LEAGUES[qid(r.league.value)];
      if (code) clubLeague[qid(r.team.value)] = code;
    }
  }

  // campionato in cui giocava il club durante il periodo [a, b]; una stagione S va da agosto S a maggio S+1
  function leagueFor(team, a, b) {
    for (const [code, L] of Object.entries(seasons)) {
      const played = L.teams.get(team);
      for (let S = Math.floor(a) - 1; S <= Math.ceil(b); S++) {
        if (!(a < S + 1.4 && b > S + 0.6)) continue;
        if (played?.has(S)) return code;
        if (!L.years.has(S)) { // stagione assente su Wikidata
          if (played?.has(S - 1) && played?.has(S + 1)) return code;
          if ((S > L.last || SPARSE_LEAGUES.has(code)) && clubLeague[team] === code) return code;
        }
      }
    }
    return "X";
  }

  // 4) pulizia e assemblaggio
  const out = [];
  const explained = new Set(belowFame); // usciti per una regola del gioco, non per dati mancanti
  for (const [id, p] of players) {
    p.pos = POSITION_FIX[id] || mainPosition(p.poss);
    if (!p.n || !p.b || !p.pos || !p.stints) continue;
    // stesso club nello stesso anno = un solo periodo, unendo le statistiche se una delle due righe le ha.
    // Wikidata restituisce le righe in un ordine che cambia a ogni richiesta: senza un ordine fisso le statistiche
    // dipendevano dal caso (El Shaarawy alla Roma 2016-2019: a volte 93 presenze, a volte le 16 del prestito).
    // Vince il periodo più lungo (uscita più tarda, null = ancora lì), poi quello con più presenze.
    const end = (s) => s.b ?? Infinity;
    p.stints.sort((x, y) => Math.floor(x.a) - Math.floor(y.a) || end(y) - end(x) || (y.apps ?? -1) - (x.apps ?? -1) ||
      (y.goals ?? -1) - (x.goals ?? -1) || x.a - y.a || (x.team < y.team ? -1 : x.team > y.team ? 1 : 0));
    const byKey = new Map();
    for (const s of p.stints) {
      if (!clubs[s.team] || EXCLUDE_TEAM.test(clubs[s.team].en || Object.values(clubs[s.team])[0])) continue;
      if (s.b != null && s.b < s.a) s.b = null; // data di uscita prima dell'arrivo: errore su Wikidata, la si ignora
      const k = s.team + Math.floor(s.a), prev = byKey.get(k);
      if (!prev) byKey.set(k, { ...s });
      else { prev.b ??= s.b; prev.apps ??= s.apps; prev.goals ??= s.goals; }
    }
    // a parità di arrivo (date con solo l'anno) prima il periodo già chiuso, poi quello ancora aperto
    const stints = [...byKey.values()].sort((x, y) => x.a - y.a || end(x) - end(y) || (x.team < y.team ? -1 : x.team > y.team ? 1 : 0));
    // [club, campionato, anno arrivo, anno uscita, presenze, gol]; null = dato assente (uscita null = ancora lì o ignota)
    const c = mergeNestedSpells(mergeDuplicateClubs(stints.map((s, i) => {
      const next = stints[i + 1]?.a;
      const end = s.b ?? next ?? NOW;
      const [apps, goals] = cleanStats(p.pos, Math.ceil(end - s.a), s.apps, s.goals);
      // un periodo con solo l'anno (es. prestito "2013–2013") parte da metà anno: deve durare abbastanza da cadere in una stagione
      const row = [s.team, leagueFor(s.team, s.a, Math.max(end, s.a + 0.2)), Math.floor(s.a),
        s.b != null ? Math.floor(s.b) : next != null ? Math.floor(next) : null, apps, goals];
      while (row.length > 3 && row[row.length - 1] == null) row.pop();
      return row;
    }), clubs));
    if (c.length < 2 || c[c.length - 1][2] < SINCE || !c.some((x) => x[1] !== "X")) {
      if (wpOk) explained.add(id); // senza Wikipedia "un solo club" può voler dire carriera incompleta
      continue;
    }
    out.push({ q: id, n: p.n, nat: p.nat || p.cit || "", pos: p.pos, b: p.b, sl: p.sl, c,
      // i 6 soprannomi più corti (di solito quelli usati davvero, "Kaká", "Pato"), in ordine fisso
      a: [...(p.a || [])].filter((x) => x !== p.n && x.length > 2)
        .sort((x, y) => x.length - y.length || (x < y ? -1 : x > y ? 1 : 0)).slice(0, 6) });
  }

  // chi sparisce senza una regola che lo spieghi è un dato perso: con un giocatore famoso (tier 1) o più dell'1% del
  // totale ci si ferma prima di scrivere. Il controllo del workflow sul numero totale (10%) non se ne accorgeva.
  // Se la mancanza è vera (voce cancellata o unita su Wikidata) si rilancia con --accept-missing yes.
  const present = new Set(out.map((p) => p.q));
  const gone = previous.filter((p) => !present.has(p.q));
  const unexplained = gone.filter((p) => !explained.has(p.q));
  console.log(`Usciti: ${gone.length}, di cui senza spiegazione ${unexplained.length}`, unexplained.map((p) => p.n).slice(0, 30));
  const famous = gone.filter((p) => p.tier === 1 && explained.has(p.q));
  if (famous.length) console.log("Famosi usciti per le regole del gioco:", famous.map((p) => p.n));
  if (!args["accept-missing"] && (unexplained.some((p) => p.tier === 1) || unexplained.length > previous.length * 0.01)) {
    throw new Error(`Dati incompleti: ${unexplained.length} giocatori spariti senza motivo, file non scritto`);
  }

  // notorietà: percentili sui sitelinks dei giocatori dei 5 grandi campionati (top 20% = tier 1, poi 30% = tier 2,
  // resto tier 3); le stesse soglie valgono per chi ha giocato solo nei campionati minori
  const fame = out.filter((p) => p.c.some((x) => BIG5.has(x[1]))).map((p) => p.sl).sort((a, b) => b - a);
  const cut1 = fame[Math.ceil(fame.length * 0.2)], cut2 = fame[Math.ceil(fame.length * 0.5)];
  out.forEach((p) => { p.tier = p.sl > cut1 ? 1 : p.sl > cut2 ? 2 : 3; delete p.sl; });
  out.sort((a, b) => a.n.localeCompare(b.n));

  const usedClubs = {};
  // lingue in ordine fisso, così due generazioni con gli stessi dati danno lo stesso file
  const sortKeys = (o) => (o && typeof o === "object" ? Object.fromEntries(Object.entries(o).sort(([x], [y]) => (x < y ? -1 : 1))) : o);
  out.forEach((p) => p.c.forEach(([team]) => (usedClubs[team] = sortKeys(clubs[team]))));

  const header = `/* GENERATO da scripts/build-players.mjs il ${new Date().toISOString().slice(0, 10)} — non modificare a mano.
 * Fonti: Wikidata (CC0) e Wikipedia in inglese (CC BY-SA 4.0). ${out.length} giocatori, ${Object.keys(usedClubs).length} club. */\n`;
  const body = `const CLUBS = ${JSON.stringify(usedClubs)};
const PLAYERS = ${JSON.stringify(out)}.map((p, id) => Object.assign(p, { id }));\n`;
  writeFileSync(OUT, header + body);
  console.log(`Fatto: ${out.length} giocatori, ${Object.keys(usedClubs).length} club → ${OUT}`);
  await writeClubCountries(Object.keys(usedClubs));
  console.log(`Tier: ${[1, 2, 3].map((t) => out.filter((p) => p.tier === t).length).join(" / ")}`);
  const skipped = Object.entries(unmappedPositions).sort((a, b) => b[1] - a[1]).slice(0, 10);
  if (skipped.length) console.log("Ruoli non riconosciuti (giocatori scartati se non ne hanno altri):", skipped);
}

// paese di ogni club (P17), come codice ISO a 2 lettere oppure ENG/SCO/WAL/NIR come le nazionalità dei giocatori.
// Per i club britannici P17 è sempre "Regno Unito": la nazione si ricava dalla sede, dallo stadio o dalla località.
async function clubCountries(ids) {
  const out = {};
  for (const [i, batch] of chunk(ids, 300).entries()) {
    console.log(`Paesi dei club ${i + 1}/${Math.ceil(ids.length / 300)}…`);
    const rows = await sparql(`
      SELECT ?team ?c ?iso WHERE {
        VALUES ?team { ${batch.map((q) => "wd:" + q).join(" ")} }
        ?team wdt:P17 ?c . OPTIONAL { ?c wdt:P297 ?iso }
      }`);
    // i Paesi Bassi (Q55, Q29999), paese dei club olandesi, su Wikidata non hanno il codice ISO
    for (const r of rows) out[qid(r.team.value)] ??= r.iso?.value || { Q55: "NL", Q29999: "NL" }[qid(r.c.value)];
  }
  const gb = ids.filter((q) => out[q] === "GB");
  for (const [i, batch] of chunk(gb, 40).entries()) {
    console.log(`Club britannici ${i + 1}/${Math.ceil(gb.length / 40)}…`);
    const rows = await sparql(`
      SELECT ?team ?nation WHERE {
        VALUES ?team { ${batch.map((q) => "wd:" + q).join(" ")} }
        VALUES ?nation { wd:Q21 wd:Q22 wd:Q25 wd:Q26 }
        { ?team wdt:P159 ?loc } UNION { ?team wdt:P115 ?st . ?st wdt:P131 ?loc } UNION { ?team wdt:P131 ?loc }
        ?loc wdt:P131* ?nation
      }`);
    for (const r of rows) out[qid(r.team.value)] = SPECIAL_NATIONS[qid(r.nation.value)];
  }
  for (const q of gb) if (out[q] === "GB") out[q] = "ENG"; // senza sede su Wikidata: quasi tutti dilettanti inglesi
  for (const q in out) if (out[q] === "MC") out[q] = "FR"; // il Monaco gioca in Ligue 1: "Monaco" come paese svelerebbe il club
  const missing = ids.filter((q) => !out[q]).length;
  console.log(`Club senza paese: ${missing} su ${ids.length}`);
  return Object.fromEntries(ids.filter((q) => out[q]).sort().map((q) => [q, out[q]]));
}

async function writeClubCountries(ids) {
  const countries = await clubCountries(ids);
  writeFileSync(COUNTRIES_OUT, `/* GENERATO da scripts/build-players.mjs il ${new Date().toISOString().slice(0, 10)} — non modificare a mano.
 * Fonte: Wikidata (CC0). Paese di ogni club di js/data.js, per gli indizi di "Chi sono?". */
const CLUB_COUNTRY = ${JSON.stringify(countries)};
`);
  console.log(`Paesi dei club → ${COUNTRIES_OUT}`);
}

async function countriesOnly() {
  const ids = Object.keys(JSON.parse(readFileSync(OUT, "utf8").match(/const CLUBS = (\{.*?\});\n/)[1]));
  await writeClubCountries(ids);
}

// esegue l'import solo se lanciato da riga di comando (non quando importato per usare shortName)
if (import.meta.url === pathToFileURL(process.argv[1]).href) ("countries-only" in args ? countriesOnly() : main()).catch((e) => { console.error(e); process.exit(1); });
