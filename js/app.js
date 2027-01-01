(function () {
  "use strict";

  const $ = (s) => document.querySelector(s);
  const LEAGUES = ["SA", "PL", "LL", "BL", "L1", "PT", "NL", "BE", "CH", "GR"];
  const LEAGUE_NAMES = {
    SA: "Serie A", PL: "Premier League", LL: "LaLiga", BL: "Bundesliga", L1: "Ligue 1",
    PT: "Primeira Liga", NL: "Eredivisie", BE: "Belgian Pro League", CH: "Swiss Super League", GR: "Super League Greece"
  };
  const INFO_KEYS = ["nationality", "position", "born"];

  // tiers: livello massimo di notorietà incluso; startClubs: club visibili all'inizio (Infinity = carriera completa);
  // stats: presenze e gol per club; suggest: suggerimenti mentre si scrive (in Difficile il nome va scritto per intero).
  // Gli indizi successivi svelano i club ancora nascosti, poi nazionalità, ruolo e anno di nascita.
  const DIFF = {
    easy:   { tiers: 1, attempts: 6, startClubs: Infinity, years: true, stats: true,  infoUpfront: false, suggest: true,  mult: 1, time: 90, minChars: 2 },
    medium: { tiers: 2, attempts: 5, startClubs: Infinity, years: true, stats: false, infoUpfront: false, suggest: true,  mult: 2, time: 60, minChars: 3 },
    hard:   { tiers: 3, attempts: 4, startClubs: 1,        years: true, stats: false, infoUpfront: false, suggest: false, mult: 3, time: 40, minChars: 3 }
  };

  // localStorage può non essere disponibile (navigazione privata, webview restrittive)
  const store = {
    get(k, d) { try { const v = localStorage.getItem("ck_" + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem("ck_" + k, JSON.stringify(v)); } catch (e) { /* ignora */ } }
  };

  const detectLang = () => { const l = (navigator.language || "en").slice(0, 2); return I18N[l] ? l : "en"; };
  const settings = Object.assign(
    { lang: detectLang(), difficulty: "medium", leagueMode: "all", single: "SA", multi: ["SA", "PL"], duelDur: 180 },
    store.get("settings", {})
  );
  // ?lang=xx: link a una lingua precisa (è anche l'indirizzo di ogni lingua per i motori di ricerca, vedi hreflang in index.html)
  const langParam = () => { const l = new URLSearchParams(location.search).get("lang"); return I18N[l] ? l : null; };
  if (langParam()) settings.lang = langParam();
  const stats = Object.assign({ played: 0, wins: 0, streak: 0, bestStreak: 0, bestSurvival: 0 }, store.get("stats", {}));
  const saveSettings = () => store.set("settings", settings);
  const saveStats = () => store.set("stats", stats);

  // le chiavi degli indizi di "Chi sono?" hanno più varianti (un array): ne sceglie una con il generatore del giocatore.
  // rnd() si chiama sempre una volta, così in ogni lingua esce la stessa variante; max limita le varianti usabili
  function tPick(k, rnd, vars, max) {
    const all = (I18N[settings.lang] && I18N[settings.lang][k]) || I18N.en[k] || [k];
    const arr = Array.isArray(all) ? all.slice(0, max || all.length) : [all];
    let s = arr[Math.floor(rnd() * arr.length)];
    if (vars) for (const v in vars) s = s.split("{" + v + "}").join(vars[v]);
    return s;
  }
  function t(k, vars) {
    let s = (I18N[settings.lang] && I18N[settings.lang][k]) || I18N.en[k] || k;
    if (vars) for (const v in vars) s = s.replace("{" + v + "}", vars[v]);
    return s;
  }
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const leagueLabel = (lg) => LEAGUE_NAMES[lg] || t("other");
  // il dataset generato da Wikidata usa ID di club con nomi per lingua; quello scritto a mano usa il nome diretto
  // su Wikidata il nome di un club straniero in una lingua è spesso la ragione sociale completa ("Sport Lisboa e Benfica"):
  // se è molto più lungo di quello inglese, che di solito è il nome d'uso, si usa l'inglese;
  // se resta lunghissimo (es. traslitterazioni complete) si usa il più corto disponibile
  const clubName = (id) => {
    const c = CLUBS[id];
    if (!c) return id;
    let name = c[settings.lang] || c.en || Object.values(c)[0];
    if (c.en && name.length - c.en.length >= 6 && name.length >= c.en.length * 1.4) name = c.en;
    if (name.length <= 28) return name;
    return Object.values(c).reduce((a, b) => (b.length < a.length ? b : a), name);
  };

  function natName(code) {
    if (CUSTOM_NATIONS[code]) return CUSTOM_NATIONS[code][settings.lang] || CUSTOM_NATIONS[code].en;
    try { return new Intl.DisplayNames([settings.lang], { type: "region" }).of(code); } catch (e) { return code; }
  }

  // ---------- CHI SONO? ----------
  // Tre indizi scritti a partire dalla carriera, in prima persona e con il tono di un enigmista, dal più difficile al più facile:
  // 1) un piccolo enigma di numeri (squadre, anni, periodo migliore e un dettaglio: paesi, esordio, carriera aperta),
  // 2) ruolo detto a parole, nazionalità, anno e paesi in cui ha giocato, 3) il club dove è rimasto più a lungo e un altro.
  // Ogni frase ha più varianti: ogni giocatore ha sempre le stesse (seme dal suo id), giocatori diversi frasi diverse.
  // Nessuna frase afferma qualcosa che i dati non dicono, e i nomi dei club stanno dopo i due punti, senza articoli.
  const WHOAMI_PTS = [100, 60, 30];
  const GAME_TITLES = { classic: "gameCareer", whoami: "modeWhoami", grid: "modeGrid", daily: "modeDaily", survival: "modeSurvival", duel: "modeDuel" };
  const CUR_YEAR = new Date().getFullYear();
  // il paese dei club è in js/club-countries.js: senza quel file gli indizi restano validi, solo senza i paesi
  const countryOf = (id) => (typeof CLUB_COUNTRY !== "undefined" && CLUB_COUNTRY[id]) || null;
  const listFmt = (items) => {
    try { return new Intl.ListFormat(settings.lang, { type: "conjunction" }).format(items); } catch (e) { return items.join(", "); }
  };
  function whoamiClues(p) {
    const st = p.c.map(([id, , from, to, apps, goals]) => ({ id, from, to, apps, goals }));
    // a parità di anno di arrivo vale l'ultimo della lista: è quello ancora aperto
    const last = st.reduce((a, s) => (s.from >= a.from ? s : a));
    // l'uscita manca solo nell'ultimo periodo e vuol dire "ancora lì" oppure "data ignota" (spesso per chi si è ritirato):
    // "a oggi" solo se il periodo è recente o il giocatore ha l'età per giocare ancora
    const open = last.to == null && (last.from >= CUR_YEAR - 4 || p.b >= CUR_YEAR - 36);
    // uscita ignota: le presenze dicono quante stagioni sono almeno passate (Neuer al Bayern dal 2011: 393 presenze non
    // stanno in un anno, e senza questo conto "casa sua" risultava lo Schalke)
    const seasons = (s) => Math.max(1, Math.floor((s.apps || 0) / 38));
    const stop = (s) => s.to ?? (s === last && open ? CUR_YEAR : Math.min(CUR_YEAR, s.from + seasons(s)));
    const span = (from, to, isOpen) => (to == null ? (isOpen ? `${from}–${t("today")}` : t("whenFrom", { a: from })) : to === from ? `${from}` : `${from}–${to}`);
    // anno di uscita da mostrare: resta vuoto ("a oggi") solo per l'ultimo periodo ancora aperto; se l'uscita è ignota
    // (spesso giocatori ritirati) vale l'anno di arrivo, o "dal 2011" se le presenze coprono più stagioni
    const shownTo = (s) => s.to ?? ((s === last && open) || seasons(s) > 1 ? null : s.from);

    // per club: anni e presenze sommati sui vari periodi; un ritorno conta come periodo nuovo solo dopo un distacco
    // (prestito e riscatto di seguito restano un periodo unico)
    const byClub = new Map();
    for (const s of st) {
      const k = byClub.get(s.id) || { id: s.id, apps: 0, years: 0, from: s.from, to: s.to, spells: 0, lastTo: 0 };
      if (s.from > k.lastTo) k.spells++;
      k.lastTo = Math.max(k.lastTo, stop(s));
      k.apps += s.apps || 0;
      k.years += Math.max(stop(s) - s.from, 0.5);
      k.to = shownTo(s) == null ? null : Math.max(k.to ?? 0, shownTo(s));
      byClub.set(s.id, k);
    }
    const clubs = [...byClub.values()];
    const countries = [...new Set(st.map((s) => countryOf(s.id)).filter(Boolean))];
    const first = Math.min(...st.map((s) => s.from));
    const end = Math.max(...st.map((s) => shownTo(s) ?? stop(s)));
    const rnd = mulberry32(hash("whoami-" + p.q));
    const years = Math.max(1, (open ? CUR_YEAR : end) - first), n = clubs.length, c = countries.length;
    const yearsOf = (s) => t(s.to == null ? "whenFrom" : s.to === s.from ? "whenIn" : "whenRange", { a: s.from, b: s.to });

    // 1) difficile: il percorso, il periodo migliore, e uno tra paesi, età d'esordio e carriera ancora aperta
    const c1 = [];
    // con 2 squadre la terza variante ("ho cambiato aria 1 volte") non suona: si usano solo le prime due
    c1.push(n === 1 ? tPick("e1One", rnd, { y: years }) : tPick("e1Many", rnd, { n, y: years, m: n - 1 }, n === 2 ? 2 : 0));
    // Più gol che presenze è un errore di Wikidata (Amanatidis: 189 gol in 140 presenze): quel periodo non si usa
    const withStats = st.filter((s) => s.apps > 0 && !(s.goals > s.apps));
    const pickBest = (better) => withStats.reduce((a, s) => (!a || better(s, a) ? s : a), null);
    const mostApps = pickBest((s, a) => s.apps > a.apps);
    const mostGoals = pickBest((s, a) => s.goals > a.goals || (s.goals === a.goals && s.apps > a.apps));
    const scorer = p.pos !== "GK" && p.pos !== "DF" && mostGoals && mostGoals.goals >= 10;
    const best = scorer ? mostGoals : mostApps;
    if (best && best.apps >= 20) { // con meno di 20 presenze il "periodo migliore" non dice nulla
      const v = { g: best.goals, a: best.apps, when: yearsOf({ from: best.from, to: shownTo(best) }) };
      const ratio = best.apps / best.goals;
      if (scorer && ratio >= 1.5 && ratio <= 5) c1.push(tPick("e1Rate", rnd, { ...v, r: ratio.toLocaleString(settings.lang, { maximumFractionDigits: 1 }) }));
      else if (scorer) c1.push(tPick("e1Goals", rnd, v));
      else if (p.pos === "GK") c1.push(tPick("e1Keeper", rnd, v));
      else c1.push(tPick("e1Apps", rnd, v));
    }
    const extra = [];
    if (c > 1) extra.push(["e1Countries", { c }]);
    const debut = first - p.b;
    if (debut >= 15 && debut <= 20) extra.push(["e1Debut", { d: debut }]);
    if (open) extra.push(["e1Open", {}]);
    if (extra.length) { const [k, v] = extra[Math.floor(rnd() * extra.length)]; c1.push(tPick(k, rnd, v)); }

    // 2) medio: il ruolo a parole, nazionalità e anno, poi i paesi. "Casa" è il paese della nazionalità;
    // per chi su Wikidata ha "Regno Unito" vale ogni nazione britannica
    const isHome = (x) => x === p.nat || (p.nat === "GB" && ["ENG", "SCO", "WAL", "NIR"].includes(x));
    const abroad = countries.filter((x) => !isHome(x));
    const pos = settings.lang === "de" ? t(p.pos) : t(p.pos).toLowerCase(); // in tedesco i nomi restano maiuscoli
    let c2 = tPick("e2Id", rnd, { posLine: tPick("e2Pos" + p.pos, rnd), pos, nat: natName(p.nat), b: p.b });
    if (c && !countries.some(isHome)) c2 += " " + tPick("e2NoHome", rnd, { list: listFmt(countries.map(natName)) });
    else if (c && !abroad.length) c2 += " " + tPick("e2Never", rnd);
    else if (abroad.length) c2 += " " + tPick("e2Abroad", rnd, { list: listFmt(abroad.map(natName)) });

    // 3) facile: il club dove è rimasto più a lungo, poi quello con più presenze tra gli altri
    const ranked = clubs.slice().sort((a, b) => b.years - a.years || b.apps - a.apps);
    const main = ranked[0];
    const mv = { club: clubName(main.id), span: span(main.from, main.to, main.to == null && open), n: main.spells, y: Math.max(1, Math.round(main.years)) };
    let c3 = n === 1 ? tPick("e3One", rnd, mv)
      : main.spells > 1 ? tPick("e3Back", rnd, mv)
      : tPick(mv.y === 1 ? "e3Home1" : "e3Home", rnd, mv);
    const other = ranked.slice(1).sort((a, b) => b.apps - a.apps || b.years - a.years)[0];
    if (other) c3 += " " + tPick("e3Also", rnd, { club: clubName(other.id) });
    return [c1.join(" "), c2, c3];
  }

  // ---------- GRIGLIA ----------
  // Griglia 3×3 del giorno, uguale per tutti: righe = 3 club, colonne = 3 criteri (altri club, nazionalità,
  // campionato, ruolo, età, carriera). In ogni casella un calciatore che rispetta riga e colonna: un solo
  // tentativo per casella e ogni giocatore una volta sola. La griglia dipende solo dalla data e dai dati:
  // ogni casella ha da 2 a 40 risposte giuste, almeno una di un giocatore noto, e 9 giocatori diversi la
  // completano. La rarità (quanti hanno scelto lo stesso giocatore) arriva dal Worker delle statistiche:
  // senza, il gioco funziona lo stesso e la rarità resta "—".
  const GRID = { min: 2, max: 40, famous: 1, rowClubs: 40, tries: 3000, pts: 100 };
  const BY_Q = new Map(PLAYERS.map((p) => [p.q, p]));
  let gridBaseCache = null;
  function gridBase() {
    if (gridBaseCache) return gridBaseCache;
    const clubsOf = new Map(PLAYERS.map((p) => [p, new Set(p.c.map((x) => x[0]))]));
    const famous = new Map();
    PLAYERS.forEach((p) => { if (p.tier <= 2) clubsOf.get(p).forEach((id) => famous.set(id, (famous.get(id) || 0) + 1)); });
    // ordinamenti con confronti completi (a parità, l'id): la griglia deve uscire identica in ogni browser
    const bigClubs = [...famous.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, GRID.rowClubs).map(([id]) => id);
    const natCount = {};
    PLAYERS.forEach((p) => { if (p.nat) natCount[p.nat] = (natCount[p.nat] || 0) + 1; });
    const nats = Object.entries(natCount).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 14).map(([n]) => n);
    const other = [
      ...nats.map((n) => ({ type: "nat", v: n })),
      ...LEAGUES.map((l) => ({ type: "league", v: l })),
      { type: "pos", v: "GK" }, { type: "pos", v: "DF" }, { type: "pos", v: "FW" },
      { type: "age", v: "from1995" }, { type: "age", v: "before1980" },
      { type: "career", v: "clubs10" }, { type: "career", v: "goals50" }
    ];
    // giocatori di ogni club (nell'ordine di PLAYERS): una casella si cerca tra i giocatori del club della riga,
    // poche centinaia, invece che tra tutti. Stesso ordine e stesso esito di PLAYERS.filter, quindi stesse griglie.
    const byClub = new Map();
    PLAYERS.forEach((p) => clubsOf.get(p).forEach((id) => { if (!byClub.has(id)) byClub.set(id, []); byClub.get(id).push(p); }));
    gridBaseCache = { clubsOf, bigClubs, other, byClub, critSets: new Map() };
    return gridBaseCache;
  }
  // insieme dei giocatori che rispettano un criterio, calcolato la prima volta che serve
  function critSet(c) {
    const sets = gridBase().critSets, key = c.type + ":" + c.v;
    if (!sets.has(key)) sets.set(key, new Set(PLAYERS.filter((p) => critTest(c, p))));
    return sets.get(key);
  }
  function critTest(c, p) {
    switch (c.type) {
      case "club": return gridBase().clubsOf.get(p).has(c.v);
      case "nat": return p.nat === c.v;
      case "league": return p.c.some((x) => x[1] === c.v);
      case "pos": return p.pos === c.v;
      case "age": return c.v === "from1995" ? p.b >= 1995 : p.b < 1980;
      // più gol che presenze è un errore di Wikidata: quel periodo non conta
      case "career": return c.v === "clubs10" ? gridBase().clubsOf.get(p).size >= 10 : p.c.some((x) => x[5] >= 50 && !(x[5] > x[4]));
    }
    return false;
  }
  function critLabel(c) {
    switch (c.type) {
      case "club": return { kind: "", text: clubName(c.v) };
      case "nat": return { kind: t("nationality"), text: natName(c.v) };
      case "league": return { kind: t("gridPlayedIn"), text: LEAGUE_NAMES[c.v] };
      case "pos": return { kind: t("position"), text: t(c.v) };
      case "age": return { kind: t("gridBorn"), text: c.v === "from1995" ? t("gridFrom", { y: 1995 }) : t("gridBefore", { y: 1980 }) };
      case "career": return { kind: t("gridCareer"), text: t(c.v === "clubs10" ? "gridClubs10" : "gridGoals50") };
    }
    return { kind: "", text: "" };
  }
  // esistono 9 giocatori diversi, uno per casella? (le caselle con meno risposte per prime)
  function gridMatching(cells) {
    const order = cells.map((x, i) => i).sort((a, b) => cells[a].length - cells[b].length);
    const used = new Set();
    const go = (k) => {
      if (k === order.length) return true;
      for (const p of cells[order[k]]) {
        if (used.has(p)) continue;
        used.add(p);
        if (go(k + 1)) return true;
        used.delete(p);
      }
      return false;
    };
    return go(0);
  }
  const gridCache = new Map();
  function gridFor(day) {
    if (gridCache.has(day)) return gridCache.get(day);
    const base = gridBase();
    let found = null;
    // se in un giorno nessun tentativo dà una griglia valida (dati cambiati) si riprova con semi di riserva,
    // sempre gli stessi per tutti; il primo seme è quello di sempre, quindi le griglie già uscite non cambiano
    for (const seed of ["griglia-" + day, "griglia-" + day + "#2", "griglia-" + day + "#3"]) {
      const rnd = mulberry32(hash(seed));
      const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
      for (let attempt = 0; attempt < GRID.tries && !found; attempt++) {
        const rows = [];
        while (rows.length < 3) { const id = pick(base.bigClubs); if (!rows.includes(id)) rows.push(id); }
        // colonne: 1 o 2 club, il resto da criteri di tipo diverso tra loro
        const nClub = rnd() < 0.5 ? 1 : 2, cols = [];
        while (cols.filter((c) => c.type === "club").length < nClub) {
          const id = pick(base.bigClubs);
          if (!rows.includes(id) && !cols.some((c) => c.v === id)) cols.push({ type: "club", v: id });
        }
        while (cols.length < 3) { const c = pick(base.other); if (!cols.some((x) => x.type === c.type)) cols.push(c); }
        shuffle(cols, rnd);
        const rowCrit = rows.map((id) => ({ type: "club", v: id }));
        const cells = [];
        fill: for (const r of rowCrit) {
          for (const c of cols) {
            const colSet = critSet(c);
            const sol = (base.byClub.get(r.v) || []).filter((p) => colSet.has(p));
            if (sol.length < GRID.min || sol.length > GRID.max || sol.filter((p) => p.tier <= 2).length < GRID.famous) break fill;
            cells.push(sol);
          }
        }
        if (cells.length === 9 && gridMatching(cells)) found = { day, rows: rowCrit, cols, cells };
      }
      if (found) break;
    }
    gridCache.set(day, found);
    return found;
  }

  function norm(s) {
    return s.toLowerCase()
      .replace(/ł/g, "l").replace(/ø/g, "o").replace(/đ/g, "d").replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/ı/g, "i")
      // lettere islandesi (Guðmundsson, Sigþórsson) e la "Α" greca nel nome di Arda Güler su Wikidata
      .replace(/ð/g, "d").replace(/þ/g, "th").replace(/α/g, "a")
      .normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  }
  // apostrofi e trattini si possono anche saltare: "oshea" per O'Shea, "calvertlewin" per Calvert-Lewin.
  // names = nome normalizzato e, se diverso, lo stesso nome scritto attaccato
  // L'indice si calcola quando si entra in una partita (vedi show), non all'apertura: sul telefono la rallentava
  let searchCache = null;
  function searchIndex() {
    if (searchCache) return searchCache;
    const list = PLAYERS.map((p) => {
      const names = [...new Set([norm(p.n), norm(p.n.replace(/['’`-]/g, ""))])];
      return { p, names, keys: [names[0], ...p.a.map(norm), ...names.slice(1)] };
    });
    searchCache = { list, byPlayer: new Map(list.map((s) => [s.p, s])) };
    return searchCache;
  }
  const keysOf = (p) => searchIndex().byPlayer.get(p).keys;

  // ---------- random ----------
  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t2 = Math.imul(a ^ (a >>> 15), 1 | a);
      t2 = (t2 + Math.imul(t2 ^ (t2 >>> 7), 61 | t2)) ^ t2;
      return ((t2 ^ (t2 >>> 14)) >>> 0) / 4294967296;
    };
  }
  function hash(str) { let h = 2166136261; for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
  function shuffle(arr, rnd = Math.random) {
    for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; }
    return arr;
  }
  function todayKey() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }

  // ---------- giorni di fila ----------
  // un giorno conta se si è finita la sfida del giorno o la griglia. Si ricava dalle partite già salvate, senza un
  // contatore a parte: così chi giocava prima che esistesse la serie si ritrova i suoi giorni
  function playedDays() {
    const days = new Set();
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const m = /^ck_(daily|grid)_(\d{4}-\d{2}-\d{2})$/.exec(localStorage.key(i));
        if (!m) continue;
        const saved = store.get(m[1] + "_" + m[2], null);
        if (saved && (m[1] === "daily" || saved.done)) days.add(Math.round(Date.parse(m[2] + "T00:00:00Z") / 86400000));
      }
    } catch (e) { /* localStorage non disponibile: nessuna serie */ }
    return days;
  }
  function dayStreak() {
    const days = playedDays(), today = Math.round(Date.parse(todayKey() + "T00:00:00Z") / 86400000);
    // chi non ha ancora giocato oggi conserva la serie fino a mezzanotte
    let d = days.has(today) ? today : today - 1, current = 0, best = 0;
    while (days.has(d)) { current++; d--; }
    for (const start of days) {
      if (days.has(start - 1)) continue;
      let n = 1;
      while (days.has(start + n)) n++;
      best = Math.max(best, n);
    }
    return { current, best };
  }
  function dayStreakHtml() {
    const n = dayStreak().current;
    return n > 1 ? `<div class="end-sub">🔥 ${esc(t("dayStreakNow", { n }))}</div>` : "";
  }

  // ---------- pool ----------
  // cfg: i filtri dei campionati; nella sfida 1v1 sono quelli dell'host, non quelli salvati su questo dispositivo
  function leagueOk(p, cfg) {
    const played = new Set(p.c.map((c) => c[1]));
    if (cfg.leagueMode === "single") return played.has(cfg.single);
    if (cfg.leagueMode === "multi") return cfg.multi.length >= 2 && cfg.multi.every((l) => played.has(l));
    return true;
  }
  function buildPool(diffKey, ignoreLeagues, cfg = settings) {
    return PLAYERS.filter((p) => p.tier <= DIFF[diffKey].tiers && (ignoreLeagues || leagueOk(p, cfg)));
  }

  // ---------- giocatori già visti ----------
  // Pescando a caso da capo a ogni partita gli stessi giocatori tornano spesso (con 300 giocatori, in 20 partite
  // una ripetizione capita una volta su due): si ricordano gli ultimi usciti, per id Wikidata che resta uguale
  // anche dopo un aggiornamento dei dati, e si propongono prima quelli mai visti, in ordine casuale.
  // Finiti quelli, tornano i visti da più tempo: la metà più vecchia rimescolata, così l'ordine non si ripete uguale.
  // la memoria deve contenere tutto il gruppo più grande (Difficile, oltre 5000 giocatori): con un limite fisso
  // più basso i visti più vecchi venivano dimenticati e tornavano come "mai visti" prima di finire il giro
  const SEEN_MAX = PLAYERS.length;
  let seen = store.get("seen", []);
  function markSeen(p) {
    seen = seen.filter((q) => q !== p.q);
    seen.push(p.q);
    if (seen.length > SEEN_MAX) seen = seen.slice(-SEEN_MAX);
    store.set("seen", seen);
  }
  function freshQueue(pool) {
    const when = new Map(seen.map((q, i) => [q, i]));
    const unseen = shuffle(pool.filter((p) => !when.has(p.q)));
    const old = pool.filter((p) => when.has(p.q)).sort((a, b) => when.get(a.q) - when.get(b.q));
    const half = Math.ceil(old.length / 2);
    return unseen.concat(shuffle(old.slice(0, half)), old.slice(half));
  }

  // Sfida del giorno: il gruppo si mescola con un seme fisso, uguale per tutti, e ogni giorno si va avanti di un posto.
  // Estraendo a sorte ogni giorno per conto suo lo stesso giocatore poteva tornare dopo pochi giorni
  // (con i dati di dicembre 2026 Piqué usciva il 7 e il 9 giugno 2027): così torna solo a giro finito.
  function dailyPlayer(pool, day) {
    const n = Math.round(Date.parse(day + "T00:00:00Z") / 86400000), len = pool.length;
    return shuffle(pool.slice(), mulberry32(hash("giorno-" + Math.floor(n / len))))[n % len];
  }

  // ---------- UI helpers ----------
  let toastTimer;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg; el.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }
  function show(screen) {
    $("#app").classList.add("moved");
    document.querySelectorAll(".screen").forEach((s) => s.classList.toggle("active", s.id === "screen-" + screen));
    $("#btnBack").hidden = screen === "home";
    window.scrollTo(0, 0);
    if (screen === "game") setTimeout(searchIndex, 100); // dopo aver mostrato la partita, prima che si scriva
  }
  function applyI18n() {
    document.documentElement.lang = settings.lang;
    // il Worker legge questo cookie per mandare chi apre careerkick.it/ alla lingua scelta (solo la lingua, nient'altro)
    try { document.cookie = "ck_lang=" + settings.lang + "; Path=/; Max-Age=31536000; SameSite=Lax; Secure"; } catch (e) { /* ignora */ }
    // la pagina arriva già tradotta dal Worker: riscrivere testi uguali la farebbe ridisegnare tutta all'apertura
    document.querySelectorAll("[data-i18n]").forEach((el) => { const s = t(el.dataset.i18n); if (el.textContent !== s) el.textContent = s; });
    document.title = t("seoTitle");
    document.querySelector('meta[name="description"]').content = t("seoDesc");
    // canonical: la versione ?lang= se si è arrivati da lì, altrimenti la pagina principale
    let canon = document.querySelector('link[rel="canonical"]');
    if (!canon) { canon = document.createElement("link"); canon.rel = "canonical"; document.head.appendChild(canon); }
    canon.href = "https://careerkick.it/" + (langParam() ? "?lang=" + langParam() : "");
    document.querySelectorAll(".lang-links a").forEach((a) => {
      // il valore vuoto per i lettori di schermo vale "false": serve "page"
      if (a.hreflang === settings.lang) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
    $("#guessInput").placeholder = t("guessPh");
    $("#roomInput").placeholder = t("roomCodePh");
  }

  // ---------- HOME ----------
  function renderHome() {
    document.querySelectorAll("#diffSeg button").forEach((b) => b.classList.toggle("on", b.dataset.diff === settings.difficulty));
    document.querySelectorAll("#lmSeg button").forEach((b) => b.classList.toggle("on", b.dataset.lm === settings.leagueMode));
    $("#diffDesc").textContent = t(settings.difficulty + "Desc");
    const lm = settings.leagueMode;
    $("#lmDesc").textContent = t(lm === "all" ? "lmAllDesc" : lm === "single" ? "lmSingleDesc" : "lmMultiDesc");

    const chips = $("#leagueChips");
    chips.innerHTML = "";
    chips.hidden = lm === "all";
    LEAGUES.forEach((lg) => {
      const b = document.createElement("button");
      b.className = "chip";
      b.style.setProperty("--lg", `var(--${lg})`);
      b.textContent = LEAGUE_NAMES[lg];
      const on = lm === "single" ? settings.single === lg : settings.multi.includes(lg);
      b.classList.toggle("on", on);
      b.onclick = () => {
        if (lm === "single") settings.single = lg;
        else settings.multi = on ? settings.multi.filter((x) => x !== lg) : [...settings.multi, lg];
        saveSettings(); renderHome();
      };
      chips.appendChild(b);
    });

    const info = $("#poolInfo");
    const n = buildPool(settings.difficulty).length;
    if (lm === "multi" && settings.multi.length < 2) { info.textContent = t("multiNeedTwo"); info.classList.add("empty"); }
    else { info.textContent = n ? t("pool", { n }) : t("poolEmpty"); info.classList.toggle("empty", !n); }

    $("#dailyBadge").hidden = !store.get("daily_" + todayKey(), null);
    // "fatto" solo se la partita salvata è sulla griglia di oggi: dopo un aggiornamento dei dati è un'altra griglia
    const gSaved = store.get("grid_" + todayKey(), null), gDef = gSaved && gSaved.done ? gridFor(todayKey()) : null;
    $("#gridBadge").hidden = !(gDef && (!gSaved.sig || gSaved.sig === gridSig(gDef)));
  }

  // ---------- GAME ----------
  let game = null;
  let timerId = null;

  function startGame(mode) {
    stopTimer();
    if (mode === "grid") { startGrid(); return; }
    const diffKey = mode === "daily" ? "medium" : settings.difficulty;
    let queue;
    if (mode === "daily") {
      if (store.get("daily_" + todayKey(), null)) { toast(t("dailyDone") + " · " + t("dailyNext")); return; }
      // la sfida del giorno ignora i filtri: deve essere uguale per tutti
      const pool = buildPool("medium", true);
      queue = [dailyPlayer(pool, todayKey())];
    } else {
      const pool = buildPool(diffKey);
      if (!pool.length) { toast(t("poolEmpty")); return; }
      queue = freshQueue(pool);
    }
    // il giorno si fissa all'inizio: chi finisce dopo mezzanotte non deve risultare già a posto per la sfida nuova
    game = { mode, day: todayKey(), diffKey, d: DIFF[diffKey], queue, idx: -1, lives: 3, score: 0, solved: 0 };
    show("game");
    nextRound();
  }

  function nextRound() {
    game.idx++;
    // nella sfida 1v1 il rimescolamento usa il generatore col seme comune, così i due restano allineati;
    // il nuovo giro si accoda invece di ripartire da 0: l'indice è quello dei messaggi (oppDone, msg.idx)
    // e ripartendo da 0 una risposta del giro prima finiva sul giocatore nuovo
    if (game.idx >= game.queue.length) {
      if (game.mode === "duel") game.queue = game.queue.concat(shuffle(game.pool.slice(), game.rnd));
      else { game.queue = freshQueue(game.queue); game.idx = 0; }
    }
    const p = game.queue[game.idx];
    markSeen(p);
    const d = game.d;
    const who = game.mode === "whoami"; // un tentativo per indizio: sbagliare o chiedere un indizio svela il successivo
    Object.assign(game, {
      target: p,
      clues: who ? WHOAMI_PTS.length : p.c.length + (d.infoUpfront ? 0 : INFO_KEYS.length),
      revealed: who ? 1 : Math.min(d.startClubs, p.c.length),
      maxAttempts: who ? WHOAMI_PTS.length : d.attempts,
      attemptsLeft: who ? WHOAMI_PTS.length : d.attempts,
      wrongs: [], marks: [], roundOver: false, win: false, pts: 0, prevRevealed: 0,
      closed: false, result: null, oppOut: false
    });
    $("#guessInput").value = "";
    $("#suggest").innerHTML = "";
    suggestions = [];
    if (game.mode === "survival") startTimer(d.time);
    if (game.mode === "duel" && game.oppDone[game.idx]) oppFinished(game.oppDone[game.idx]);
    renderGame();
    setTimeout(() => $("#guessInput").focus(), 50);
  }

  function submitGuess(p) {
    if (!game || game.roundOver) return;
    if (game.mode === "grid") { gridGuess(p); return; }
    if (game.wrongs.includes(p)) { toast(t("already")); return; }
    if (p === game.target) { endRound(true); return; }
    game.wrongs.push(p); game.marks.push("wrong");
    useAttempt();
  }
  function skipClue() {
    if (!game || game.roundOver) return;
    game.marks.push("skip");
    useAttempt();
  }
  function useAttempt() {
    game.attemptsLeft--;
    game.prevRevealed = game.revealed;
    if (game.revealed < game.clues) game.revealed++;
    if (game.attemptsLeft <= 0) endRound(false); else renderGame();
  }

  function endRound(win, reason) {
    if (game.mode === "grid") { gridEnd(); return; }
    game.roundOver = true; game.win = win; game.reason = reason;
    stopTimer();
    if (win) {
      game.marks.push("ok");
      game.pts = game.mode === "whoami" ? WHOAMI_PTS[game.revealed - 1] * game.d.mult : game.attemptsLeft * game.d.mult * 10;
      game.score += game.pts; game.solved++;
    }
    if (game.mode === "duel") {
      send({ t: win ? "solved" : "out", idx: game.idx, score: game.score, solved: game.solved });
      if (win) closeRound("me");
      else if (game.oppOut || game.oppGone) closeRound("none");
    } else if (game.mode === "survival") {
      if (!win) game.lives--;
      // il record si salva a ogni giocatore, non solo a vite finite: chi tornava alla home a metà partita lo perdeva
      if (game.solved > stats.bestSurvival) { stats.bestSurvival = game.solved; saveStats(); }
    } else {
      stats.played++;
      if (win) { stats.wins++; stats.streak++; stats.bestStreak = Math.max(stats.bestStreak, stats.streak); } else stats.streak = 0;
      saveStats();
      if (game.mode === "daily") store.set("daily_" + game.day, { win, marks: game.marks });
    }
    renderGame();
  }

  function startTimer(sec) {
    game.timeLeft = sec;
    timerId = setInterval(() => {
      game.timeLeft--;
      if (game.timeLeft <= 0) endRound(false, "timeout"); else renderHud();
    }, 1000);
  }
  function stopTimer() { clearInterval(timerId); timerId = null; }

  // icone SVG del tabellone (al posto delle emoji, che cambiano aspetto da un telefono all'altro)
  const svgIc = (d, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
  const IC = {
    heart: (on) => svgIc('<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z" fill="currentColor"/>', on ? "heart" : "heart off"),
    clock: svgIc('<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>'),
    check: svgIc('<path d="M20 6 9 17l-5-5"/>'),
    lock: svgIc('<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>')
  };

  function renderHud() {
    const g = game, pills = [];
    pills.push(`<span class="pill">${esc(g.mode === "grid" ? gridDayLabel(g.day) : t(g.diffKey))}</span>`);
    if (g.mode === "grid") pills.push(`<span class="pill">${esc(t("gridCells"))}: ${g.cells.filter(Boolean).length}/9</span>`);
    else if (!g.roundOver) pills.push(`<span class="pill">${esc(t("attempts"))}: ${g.attemptsLeft}</span>`);
    if (g.mode === "survival") {
      const lives = Math.max(g.lives, 0);
      pills.push(`<span class="pill" aria-label="${lives}/3">${[0, 1, 2].map((i) => IC.heart(i < lives)).join("")}</span>`);
      if (!g.roundOver) pills.push(`<span class="pill ${g.timeLeft <= 10 ? "warn" : ""}">${IC.clock} ${g.timeLeft}s</span>`);
      pills.push(`<span class="pill">${IC.check} ${g.solved}</span>`);
    }
    if (g.mode === "duel") {
      const m = Math.floor(g.timeLeft / 60), s = String(g.timeLeft % 60).padStart(2, "0");
      pills.push(`<span class="pill ${g.timeLeft <= 10 ? "warn" : ""}">${IC.clock} ${m}:${s}</span>`);
      pills.push(`<span class="pill me">${esc(t("you"))}: ${g.score}</span>`);
      pills.push(`<span class="pill">${esc(t("opponent"))}: ${g.opp}</span>`);
    } else pills.push(`<span class="pill">${esc(t("points"))}: ${g.score}</span>`);
    $("#hud").innerHTML = pills.join("");
  }

  function renderGame() {
    const g = game, p = g.target, d = g.d;
    renderHud();

    const showAll = g.roundOver;
    // in "Chi sono?" la carriera resta nascosta fino alla fine del round, quando compare come soluzione
    const who = g.mode === "whoami";
    // in alto il nome del gioco e, finché si gioca, una riga su come funziona
    $("#gameTitle").textContent = t(GAME_TITLES[g.mode]);
    $("#gameHint").textContent = t(g.mode === "grid" ? "gridHint" : who ? "hintWhoami" : "hintCareer");
    $("#gameHint").hidden = showAll;
    const isGrid = g.mode === "grid";
    $("#gridBoard").hidden = !isGrid;
    $("#gridAsk").hidden = true;
    $("#guessBox").hidden = false;
    $("#btnSkip").hidden = isGrid;
    if (isGrid) { renderGrid(); return; }
    $("#clues").hidden = !who;
    $("#ladder").hidden = !who || showAll;
    $("#careerTitle").hidden = $("#career").hidden = $("#info").hidden = who && !showAll;
    if (who) {
      // scala dei punti: quanto vale indovinare adesso e quanto valevano gli indizi già passati
      $("#ladder").innerHTML = WHOAMI_PTS.map((v, i) => {
        const state = i < g.revealed - 1 ? "gone" : i === g.revealed - 1 ? "now" : "";
        return `<li class="${state}"><small>${esc(t("clue", { n: i + 1 }))}</small><b>${esc(t("ptsShort", { n: v * d.mult }))}</b></li>`;
      }).join("");
      $("#clues").innerHTML = whoamiClues(p).map((text, i) => {
        const label = `<small>${esc(t("clue", { n: i + 1 }))}</small>`;
        if (i >= g.revealed && !showAll) return `<li class="locked">${label}${IC.lock}</li>`;
        const cls = [!showAll && g.prevRevealed && i === g.revealed - 1 ? "new" : "", !showAll && i === g.revealed - 1 ? "now" : ""].join(" ").trim();
        return `<li class="${cls}">${label}<span>${esc(text)}</span></li>`;
      }).join("");
    }
    const clubsShown = showAll ? p.c.length : Math.min(g.revealed, p.c.length);
    const prevClubs = Math.min(g.prevRevealed, p.c.length);
    $("#career").innerHTML = p.c.map((c, i) => {
      if (i >= clubsShown) return `<li class="hidden"><span class="yr">${i + 1}.</span><span class="club">???</span></li>`;
      // c = [club, campionato, anno arrivo, anno uscita, presenze, gol]
      const yr = d.years || showAll ? `${c[2]}–${c[3] ?? ""}` : "····";
      const fresh = !showAll && i >= prevClubs && g.prevRevealed ? " new" : "";
      const stats = (d.stats || showAll) && c[4] != null
        ? `<small class="st">${c[4]} ${esc(t("apps"))} · ${c[5] ?? "–"} ${esc(t("goals"))}</small>` : "";
      return `<li class="${fresh}" style="--lg:var(--${c[1]})"><span class="yr">${yr}</span><span class="club">${esc(clubName(c[0]))}${stats}</span><span class="lg">${esc(leagueLabel(c[1]))}</span></li>`;
    }).join("");

    const infoShown = d.infoUpfront || showAll ? INFO_KEYS.length : Math.max(0, g.revealed - p.c.length);
    const values = [natName(p.nat), t(p.pos), p.b];
    $("#info").innerHTML = INFO_KEYS.map((k, i) =>
      i < infoShown
        ? `<div><small>${esc(t(k))}</small><b>${esc(values[i])}</b></div>`
        : `<div class="locked"><small>${esc(t(k))}</small><b>${IC.lock}</b></div>`
    ).join("");

    $("#wrongs").innerHTML = g.wrongs.map((w) => `<span>${esc(w.n)}</span>`).join("");

    $("#play").hidden = g.roundOver;
    $("#btnSkip").disabled = g.revealed >= g.clues || g.attemptsLeft <= 1;

    renderEnd();
  }

  function renderEnd() {
    const g = game, panel = $("#endPanel");
    panel.hidden = !g.roundOver;
    panel.removeAttribute("data-replay");
    if (!g.roundOver) return;
    if (g.mode === "grid") { renderGridEnd(panel); return; }
    if (g.mode === "duel") { if (g.over) renderDuelEnd(panel); else renderDuelRound(panel); return; }
    panel.className = "end-panel " + (g.win ? "win" : "lose");
    const title = g.win ? `${t("correct")} +${g.pts}` : g.reason === "timeout" ? t("timeout") : t("wrong");
    let sub = "";
    const survivalOver = g.mode === "survival" && g.lives <= 0;
    if (survivalOver) sub = `${t("gameOver")} · ${t("survivalScore", { n: g.solved })}`;
    if (g.mode === "daily") sub = t("dailyNext");

    const buttons = [];
    if (g.mode === "survival" && !survivalOver) buttons.push(["next", "primary", nextRound]);
    else {
      if (g.mode !== "daily") buttons.push(["playAgain", "primary", () => startGame(g.mode)]);
      buttons.push(["share", g.mode === "daily" ? "primary" : "", share]);
      buttons.push(["home", "", goHome]);
    }
    panel.innerHTML = `<div class="end-title">${esc(title)}</div>
      <div class="end-name">${esc(t("answer", { name: g.target.n }))}</div>
      ${sub ? `<div class="end-sub">${esc(sub)}</div>` : ""}
      ${g.mode === "daily" ? dayStreakHtml() : ""}
      <div class="end-actions"></div>`;
    addButtons(panel, buttons);
  }
  function addButtons(panel, buttons) {
    const box = panel.querySelector(".end-actions");
    buttons.forEach(([key, cls, fn, disabled]) => {
      const b = document.createElement("button");
      b.className = "btn " + cls; b.textContent = t(key); b.onclick = fn; b.disabled = !!disabled;
      box.appendChild(b);
    });
  }

  function share() {
    const g = game;
    let text;
    if (g.mode === "grid") {
      const sq = [0, 1, 2].map((r) => [0, 1, 2].map((c) => { const x = g.cells[r * 3 + c]; return x && x.ok ? "🟩" : x ? "🟥" : "⬜"; }).join("")).join("\n");
      const rar = gridRarity();
      text = `CareerKick ⚽ ${t("modeGrid")} ${g.day}\n${sq}\n${gridCorrect()}/9${rar != null ? ` · ${t("gridRarity")} ${rar}` : ""}`;
    } else if (g.mode === "survival") text = `CareerKick ⚽ ${t("modeSurvival")} (${t(g.diffKey)}): ${g.solved} 🏆 ${g.score} ${t("points")}`;
    else {
      const sq = g.marks.map((m) => (m === "ok" ? "🟩" : m === "wrong" ? "🟥" : "⬜")).join("");
      const used = g.maxAttempts - g.attemptsLeft + (g.win ? 1 : 0);
      const head = g.mode === "daily" ? `${t("modeDaily")} ${g.day}` : `${t(g.mode === "whoami" ? "modeWhoami" : "modeClassic")} (${t(g.diffKey)})`;
      text = `CareerKick ⚽ ${head}\n${sq} ${g.win ? used : "X"}/${g.maxAttempts}`;
    }
    text += "\nhttps://careerkick.it";
    if (navigator.share) navigator.share({ text }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(text).then(() => toast(t("copied")), () => toast(text));
    else toast(text);
  }

  // ---------- partita a griglia ----------
  // una sessione casuale per contare una sola scelta per casella (come il tracker: niente cookie né id fissi)
  const gridSid = (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36);
  const gridDayLabel = (day) => { try { return new Date(day + "T12:00:00").toLocaleDateString(settings.lang, { day: "numeric", month: "short" }); } catch (e) { return day; } };
  const gridCorrect = () => game.cells.filter((c) => c && c.ok).length;

  function startGrid() {
    const day = todayKey(), def = gridFor(day);
    if (!def) { toast(t("gridNone")); return; }
    // un aggiornamento dei giocatori in giornata cambia la griglia del giorno: una partita salvata su una griglia
    // diversa (firma di righe e colonne) riparte da capo, invece di mettere le vecchie risposte sotto criteri nuovi
    const sig = gridSig(def);
    let saved = store.get("grid_" + day, null);
    if (saved && saved.sig && saved.sig !== sig) saved = null;
    const cells = saved && Array.isArray(saved.cells) && saved.cells.length === 9 ? saved.cells : Array(9).fill(null);
    // salvataggi senza firma (prima di questa correzione): l'esito di ogni casella si ricontrolla sulla griglia attuale
    cells.forEach((c, i) => {
      const p = c && BY_Q.get(c.q);
      if (c) c.ok = !!p && critTest(def.rows[Math.floor(i / 3)], p) && critTest(def.cols[i % 3], p);
    });
    game = { mode: "grid", diffKey: "medium", d: DIFF.medium, day, def, cells, active: null, wrongs: [], marks: [],
      roundOver: !!(saved && saved.done), win: false, score: 0, stats: null, replay: !!(saved && saved.done) };
    gridRecount();
    show("game");
    renderGame();
    gridLoadStats();
  }
  function gridRecount() {
    const g = game;
    g.score = gridCorrect() * GRID.pts;
    g.win = gridCorrect() === 9;
    // nei suggerimenti non tornano i giocatori già messi bene; chi è finito in una casella sbagliata si può usare altrove
    g.wrongs = g.cells.filter((c) => c && c.ok).map((c) => BY_Q.get(c.q)).filter(Boolean);
  }
  const gridSig = (def) => def.rows.concat(def.cols).map((c) => c.type + ":" + c.v).join("|");
  // la stessa firma in breve: le statistiche di rarità si contano per giorno e griglia, così un aggiornamento dei dati
  // in giornata non mescola le scelte fatte su caselle che ora chiedono altro
  const gridTag = (def) => hash(gridSig(def)).toString(36);
  function gridSave() { store.set("grid_" + game.day, { cells: game.cells, done: game.roundOver, sig: gridSig(game.def) }); }
  function gridGuess(p) {
    const g = game, i = g.active;
    if (i == null) { toast(t("gridPick")); return; }
    const usedOk = (x) => g.cells.some((c) => c && c.ok && c.q === x.q);
    if (usedOk(p)) { toast(t("gridUsed")); return; }
    const r = g.def.rows[Math.floor(i / 3)], c = g.def.cols[i % 3];
    const fits = (x) => critTest(r, x) && critTest(c, x);
    // omonimi (Fred, Jorginho, Luis Suárez): vale quello che rispetta la casella e non è già stato usato
    const chosen = fits(p) ? p : PLAYERS.find((x) => x !== p && x.n === p.n && fits(x) && !usedOk(x)) || p;
    const ok = fits(chosen);
    g.cells[i] = { q: chosen.q, ok };
    g.active = null;
    gridRecount();
    gridSave();
    if (ok) gridSendPick(i, chosen.q);
    toast(ok ? t("correct") : t("gridWrong"));
    if (g.cells.every(Boolean)) gridEnd(); else renderGame();
  }
  function gridEnd() {
    const g = game;
    if (g.roundOver) return;
    g.roundOver = true; g.active = null;
    gridRecount();
    gridSave();
    renderGame();
    gridLoadStats();
  }

  // rarità: percentuale di chi ha scelto lo stesso giocatore nella stessa casella (almeno 1%)
  function gridPct(i, q) {
    const s = game.stats && game.stats.cells && game.stats.cells[i];
    if (!s || !s.total || !s.picks || !s.picks[q]) return null;
    return Math.max(1, Math.round((100 * s.picks[q]) / s.total));
  }
  // punteggio di rarità: somma delle percentuali, 100 per ogni casella vuota o sbagliata (più è basso, meglio è)
  function gridRarity() {
    const g = game;
    if (!g.stats) return null;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      const c = g.cells[i];
      if (!c || !c.ok) { sum += 100; continue; }
      const pct = gridPct(i, c.q);
      if (pct == null) return null;
      sum += pct;
    }
    return sum;
  }
  function gridApplyStats(data, day) {
    if (!game || game.mode !== "grid" || game.day !== day || !data || !Array.isArray(data.cells)) return;
    game.stats = data;
    renderGame();
  }
  function gridLoadStats() {
    const day = game.day;
    // si chiedono solo i giocatori già messi nelle proprie caselle: il Worker non manda le scelte degli altri,
    // che altrimenti rivelerebbero le risposte prima di giocare
    const qs = game.cells.map((c) => (c && c.ok ? c.q : "")).join(",");
    const query = new URLSearchParams({ day, sig: gridTag(game.def), q: qs });
    fetch("/api/grid/stats?" + query, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null)).then((d) => gridApplyStats(d, day)).catch(() => { /* senza statistiche si gioca lo stesso */ });
  }
  function gridSendPick(cell, q) {
    const day = game.day;
    // text/plain come il tracker: nessuna richiesta preliminare CORS
    fetch("/api/grid/pick", { method: "POST", headers: { "Content-Type": "text/plain" }, body: JSON.stringify({ sid: gridSid, day, sig: gridTag(game.def), cell, q }), keepalive: true })
      .then(() => { if (game && game.mode === "grid" && game.day === day) gridLoadStats(); }).catch(() => {});
  }

  function renderGrid() {
    const g = game, def = g.def;
    $("#clues").hidden = $("#ladder").hidden = true;
    $("#careerTitle").hidden = $("#career").hidden = $("#info").hidden = true;
    $("#wrongs").innerHTML = "";
    const head = (c, cls) => {
      const l = critLabel(c);
      return `<div class="gh ${cls}">${l.kind ? `<small>${esc(l.kind)}</small>` : ""}<b>${esc(l.text)}</b></div>`;
    };
    // a fine partita, nelle caselle vuote o sbagliate si mostra la risposta più nota tra quelle possibili
    // (ogni nome una volta sola: lo stesso giocatore non appare in due caselle, né accanto a uno già scelto)
    const fame = (p) => p.tier * 100000 - p.c.reduce((s, x) => s + (x[4] || 0), 0);
    const shown = new Set(g.cells.filter(Boolean).map((c) => c.q));
    let html = `<div class="gh corner" aria-hidden="true"></div>` + def.cols.map((c) => head(c, "col")).join("");
    def.rows.forEach((r, ri) => {
      html += head(r, "row");
      for (let ci = 0; ci < 3; ci++) {
        const i = ri * 3 + ci, cell = g.cells[i];
        const where = `${critLabel(r).text} · ${critLabel(def.cols[ci]).text}`;
        if (cell) {
          const p = BY_Q.get(cell.q), pct = cell.ok ? gridPct(i, cell.q) : null;
          html += `<div class="gc ${cell.ok ? "ok" : "bad"}" aria-label="${esc(where)}"><b>${esc(p ? p.n : cell.q)}</b>` +
            (cell.ok && g.stats ? `<small>${pct == null ? "—" : esc(t("gridPct", { n: pct }))}</small>` : "") + `</div>`;
        } else if (g.roundOver) {
          const sorted = g.def.cells[i].slice().sort((a, b) => fame(a) - fame(b));
          const best = sorted.find((x) => !shown.has(x.q)) || sorted[0];
          shown.add(best.q);
          html += `<div class="gc miss" aria-label="${esc(where)}"><small>${esc(t("gridAnswer"))}</small><b>${esc(best.n)}</b></div>`;
        } else {
          html += `<button class="gc open ${g.active === i ? "on" : ""}" data-i="${i}" aria-label="${esc(where)}"><span aria-hidden="true">+</span></button>`;
        }
      }
    });
    $("#gridBoard").innerHTML = html;

    // sotto la griglia: la casella scelta e la casella di ricerca solo quando ce n'è una attiva
    const active = g.active != null && !g.roundOver;
    $("#play").hidden = g.roundOver;
    $("#guessBox").hidden = !active;
    $("#gridAsk").hidden = g.roundOver;
    $("#gridAsk").textContent = active
      ? `${critLabel(def.rows[Math.floor(g.active / 3)]).text} × ${critLabel(def.cols[g.active % 3]).text}`
      : t("gridPick");
    $("#gridAsk").classList.toggle("on", active);
    renderEnd();
  }

  function renderGridEnd(panel) {
    const g = game, n = gridCorrect(), rar = gridRarity();
    panel.className = "end-panel " + (n === 9 ? "win" : "lose");
    // tornando sulla griglia già finita il pannello non conta come partita nuova nelle statistiche
    panel.toggleAttribute("data-replay", !!g.replay);
    panel.innerHTML = `<div class="end-title">${esc(t("gridResult", { n }))}</div>
      <div class="end-name">${esc(t("gridRarity"))}: ${rar == null ? "—" : rar}</div>
      <div class="end-sub">${esc(t("gridRarityHelp"))}</div>
      <div class="end-sub">${esc(t("gridNext"))}</div>
      ${dayStreakHtml()}
      <div class="end-actions"></div>`;
    addButtons(panel, [["share", "primary", share], ["home", "", goHome]]);
  }

  function goHome() { stopTimer(); leaveDuel(); game = null; show("home"); renderHome(); }

  // ---------- SFIDA 1v1 ----------
  // Collegamento diretto tra i due browser con PeerJS (WebRTC): il server pubblico di PeerJS serve solo a farli trovare.
  // L'host apre un peer con id ROOM_PREFIX + codice, e il codice è nuovo a ogni stanza.
  // All'avvio l'host manda seme, filtri e durata: i due ricostruiscono la stessa sequenza di carriere.
  // Il giocatore da indovinare è lo stesso per entrambi: chi lo indovina per primo prende i punti e dopo ADVANCE_MS
  // si passa tutti e due al successivo; chi sbaglia o si arrende aspetta l'altro. Ogni messaggio porta l'indice del giocatore.
  const PEERJS_URL = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";
  const ROOM_PREFIX = "careerkick-duel-";
  const CODE_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // niente 0/O e 1/I/L, che si confondono
  const ADVANCE_MS = 2500; // quanto resta visibile la risposta prima del giocatore successivo
  let duel = null; // { host, code, cfg, peer, conn, rematchAsked, oppWantsRematch }
  let duelTimerId = null, countdownId = null, peerjsLoading = null;

  // PeerJS si scarica solo quando serve: il resto dell'app resta leggero e funziona offline
  function loadPeerJS() {
    if (window.Peer) return Promise.resolve();
    peerjsLoading = peerjsLoading || new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = PEERJS_URL; s.onload = resolve;
      s.onerror = () => { peerjsLoading = null; s.remove(); reject(new Error("peerjs")); };
      document.head.appendChild(s);
    });
    return peerjsLoading;
  }
  const newCode = () => Array.from({ length: 6 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
  // impronta dei dati: con il solo numero di giocatori due versioni diverse ma con lo stesso totale (è successo tra il
  // 3 e il 6/11/2026: 5168 in tutte e due) passavano il controllo e i due avevano giocatori diversi da indovinare
  const dataSig = () => PLAYERS.length + "-" + hash(JSON.stringify(PLAYERS)).toString(36);
  const send = (msg) => { if (duel && duel.conn && duel.conn.open) duel.conn.send(msg); };

  function openLobby(code) {
    leaveDuel(); stopTimer(); game = null;
    show("duel");
    $("#lobby").hidden = false; $("#roomWait").hidden = true;
    $("#roomInput").value = code || "";
    document.querySelectorAll("#durSeg button").forEach((b) => b.classList.toggle("on", Number(b.dataset.dur) === settings.duelDur));
    if (code) joinRoom(code);
  }
  function showWait(status) {
    show("duel");
    $("#lobby").hidden = true; $("#roomWait").hidden = false;
    $("#roomCode").textContent = duel.code;
    $("#roomStatus").textContent = status;
    $("#btnInvite").hidden = !duel.host;
  }

  async function createRoom() {
    if (settings.leagueMode === "multi" && settings.multi.length < 2) { toast(t("multiNeedTwo")); return; }
    if (!buildPool(settings.difficulty).length) { toast(t("poolEmpty")); return; }
    leaveDuel();
    const { difficulty, leagueMode, single, multi, duelDur } = settings;
    const d = duel = { host: true, code: newCode(), cfg: { diff: difficulty, leagueMode, single, multi, dur: duelDur } };
    showWait(t("connecting"));
    try { await loadPeerJS(); } catch (e) { duelFail("connFailed"); return; }
    if (duel !== d) return;
    d.peer = new Peer(ROOM_PREFIX + d.code);
    d.peer.on("open", () => {
      d.online = true; d.retries = 0;
      if (duel === d && !d.conn) $("#roomStatus").textContent = t("waitingOpponent");
    });
    // chi esce dal browser per mandare l'invito può perdere il collegamento col server di PeerJS: la stanza si riapre
    // con lo stesso codice, altrimenti l'invito appena mandato non varrebbe più
    d.peer.on("disconnected", () => {
      if (duel !== d || d.conn || !d.online) return;
      if (++d.retries > 10) { duelFail("connFailed"); return; }
      setTimeout(() => { if (duel === d && d.peer.disconnected && !d.peer.destroyed) d.peer.reconnect(); }, 2000);
    });
    d.peer.on("connection", (conn) => {
      if (d.conn) { conn.on("open", () => conn.close()); return; } // stanza già piena
      bindConn(d, conn);
    });
    d.peer.on("error", (err) => {
      if (duel !== d) return;
      if (err.type === "unavailable-id") createRoom(); // codice già in uso: se ne genera un altro
      else if (!d.conn && !(d.online && err.type === "network")) duelFail("connFailed"); // "network": vedi "disconnected"
    });
  }

  async function joinRoom(raw) {
    const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (code.length !== 6) { toast(t("roomNotFound")); return; }
    leaveDuel();
    const d = duel = { host: false, code };
    showWait(t("connecting"));
    try { await loadPeerJS(); } catch (e) { duelFail("connFailed"); return; }
    if (duel !== d) return;
    d.peer = new Peer();
    d.peer.on("open", () => { if (duel === d) bindConn(d, d.peer.connect(ROOM_PREFIX + code, { reliable: true })); });
    d.peer.on("error", (err) => {
      if (duel === d && !(d.conn && d.conn.open)) duelFail(err.type === "peer-unavailable" ? "roomNotFound" : "connFailed");
    });
  }

  function bindConn(d, conn) {
    d.conn = conn;
    conn.on("open", () => { if (duel === d && !d.host) send({ t: "hello", n: dataSig() }); });
    conn.on("data", (msg) => { if (duel === d) onDuelMessage(msg); });
    // collegamento mai riuscito (reti che bloccano WebRTC): PeerJS manda solo "error", non "close". Senza questo chi
    // entra restava su "Connessione…" per sempre e la stanza risultava piena anche per un secondo tentativo
    conn.on("error", () => {
      if (duel !== d || d.conn !== conn || conn.open || game) return;
      if (!d.host) { duelFail("connFailed"); return; }
      d.conn = null;
      if (d.peer.disconnected && !d.peer.destroyed) d.peer.reconnect();
    });
    conn.on("close", () => {
      if (duel !== d) return;
      // durante il conto alla rovescia (anche di una rivincita) la partita nuova non deve partire senza avversario
      if (game && game.mode === "duel" && !countdownId) {
        game.oppGone = true; toast(t("opponentLeft"));
        if (!game.over && game.roundOver && !game.closed) closeRound("none"); // stavo aspettando lui
        renderGame();
      }
      else duelFail("opponentLeft");
    });
  }

  // i messaggi arrivano dal browser dell'altro giocatore: i punteggi finiscono nell'HTML della pagina, quindi si
  // accettano solo numeri interi (un client modificato potrebbe mandare codice al posto del punteggio)
  const duelNum = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
  function onDuelMessage(msg) {
    if (!msg || typeof msg !== "object") return;
    if (msg.t === "hello" && duel.host) {
      // con dataset diversi la sequenza di giocatori non sarebbe la stessa
      if (msg.n !== dataSig()) { send({ t: "mismatch" }); setTimeout(() => duelFail("dataMismatch"), 500); return; }
      startMatch();
    } else if (msg.t === "mismatch") duelFail("dataMismatch");
    else if (msg.t === "start" && !duel.host) beginCountdown(msg);
    else if (msg.t === "score" && game && game.mode === "duel") {
      game.opp = duelNum(msg.score); game.oppSolved = duelNum(msg.solved);
      if (game.over) renderGame(); else renderHud();
    } else if ((msg.t === "solved" || msg.t === "out") && game && game.mode === "duel" && !game.over) {
      game.opp = duelNum(msg.score); game.oppSolved = duelNum(msg.solved);
      // può arrivare prima che io sia passato a quel giocatore: lo si applica quando ci arrivo
      if (msg.idx > game.idx) game.oppDone[msg.idx] = msg.t;
      if (msg.idx === game.idx && oppFinished(msg.t)) renderGame(); else renderHud();
    } else if (msg.t === "rematch" && duel.host) {
      duel.oppWantsRematch = true; toast(t("rematchOffer"));
      if (game && game.over) renderGame();
    }
  }

  function startMatch() {
    const msg = { t: "start", seed: Math.floor(Math.random() * 2 ** 32), cfg: duel.cfg };
    send(msg);
    beginCountdown(msg);
  }

  function beginCountdown(msg) {
    stopTimer(); clearInterval(duelTimerId); clearInterval(countdownId);
    duel.rematchAsked = duel.oppWantsRematch = false;
    let n = 3;
    showWait(t("startsIn", { n }));
    $("#btnInvite").hidden = true; // l'avversario c'è già
    countdownId = setInterval(() => {
      if (--n > 0) { $("#roomStatus").textContent = t("startsIn", { n }); return; }
      clearInterval(countdownId); countdownId = null;
      startDuelGame(msg);
    }, 1000);
  }

  function startDuelGame({ seed, cfg }) {
    const rnd = mulberry32(seed), pool = buildPool(cfg.diff, false, cfg);
    game = {
      mode: "duel", diffKey: cfg.diff, d: DIFF[cfg.diff], rnd, pool, queue: shuffle(pool.slice(), rnd),
      idx: -1, score: 0, solved: 0, opp: 0, oppSolved: 0, oppDone: {}, endAt: Date.now() + cfg.dur * 1000, timeLeft: cfg.dur, over: false
    };
    show("game");
    nextRound();
    duelTimerId = setInterval(tickDuel, 250);
  }
  // il tempo si calcola dall'orario di fine, così non si accumulano ritardi se la scheda va in background
  function tickDuel() {
    const left = Math.max(0, Math.ceil((game.endAt - Date.now()) / 1000));
    if (left !== game.timeLeft) { game.timeLeft = left; renderHud(); }
    if (left <= 0) finishDuel();
  }
  // il giocatore è chiuso quando qualcuno l'ha indovinato o quando nessuno dei due ha più tentativi
  // result: "me" | "opp" | "both" (indovinato da tutti e due quasi insieme) | "none"
  function closeRound(result) {
    game.closed = true; game.result = result;
    clearTimeout(game.advanceId);
    const g = game;
    g.advanceId = setTimeout(() => { if (game === g && !g.over) nextRound(); }, ADVANCE_MS);
  }
  // l'avversario ha finito il giocatore corrente; true se cambia quello che si vede
  function oppFinished(kind) {
    const g = game;
    if (kind === "solved") {
      if (g.closed) { if (g.result === "me") { g.result = "both"; return true; } return false; }
      if (!g.roundOver) { g.roundOver = true; g.win = false; stopTimer(); $("#suggest").innerHTML = ""; suggestions = []; }
      closeRound("opp");
      return true;
    }
    g.oppOut = true;
    if (!g.roundOver || g.closed) return false; // io sto ancora giocando
    closeRound("none");
    return true;
  }

  function renderDuelRound(panel) {
    const g = game;
    const won = g.result === "me" || g.result === "both";
    panel.className = "end-panel " + (won ? "win" : "lose");
    // finché l'avversario gioca non si mostra la risposta
    const title = !g.closed ? t("wrong") : won ? `${t("correct")} +${g.pts}` : t(g.result === "opp" ? "oppSolved" : "nobodySolved");
    const sub = !g.closed ? t("waitingOpponent") : g.result === "both" ? t("bothSolved") : t("nextPlayer");
    panel.innerHTML = `<div class="end-title">${esc(title)}</div>
      ${g.closed ? `<div class="end-name">${esc(t("answer", { name: g.target.n }))}</div>` : ""}
      <div class="end-sub">${esc(sub)}</div>`;
  }

  function finishDuel() {
    clearInterval(duelTimerId); duelTimerId = null;
    clearTimeout(game.advanceId);
    game.over = true; game.roundOver = true;
    send({ t: "score", score: game.score, solved: game.solved });
    $("#suggest").innerHTML = ""; suggestions = [];
    renderGame();
  }

  function renderDuelEnd(panel) {
    const g = game;
    const res = g.score > g.opp ? "win" : g.score < g.opp ? "lose" : "draw";
    panel.className = "end-panel " + (res === "draw" ? "" : res);
    panel.innerHTML = `<div class="end-title">${esc(t(res === "win" ? "youWin" : res === "lose" ? "youLose" : "draw"))}</div>
      <div class="duel-score">${g.score} – ${g.opp}</div>
      <div class="end-sub">${esc(t("you"))} ✅ ${g.solved} · ${esc(t("opponent"))} ✅ ${g.oppSolved}</div>
      ${g.win ? "" : `<div class="end-name">${esc(t("answer", { name: g.target.n }))}</div>`}
      ${g.oppGone ? `<div class="end-sub">${esc(t("opponentLeft"))}</div>` : ""}
      <div class="end-actions"></div>`;
    const buttons = [];
    if (!g.oppGone) {
      // la rivincita la avvia l'host; l'altro giocatore la chiede
      const rematch = () => {
        if (duel.host) { startMatch(); return; }
        send({ t: "rematch" }); duel.rematchAsked = true; renderGame();
      };
      const asked = !duel.host && duel.rematchAsked;
      buttons.push([asked ? "rematchAsked" : "rematch", "primary", rematch, asked]);
    }
    buttons.push(["home", "", goHome]);
    addButtons(panel, buttons);
  }

  function invite() {
    const url = location.origin + location.pathname + "?duel=" + duel.code;
    const text = t("duelInvite", { code: duel.code });
    if (navigator.share) navigator.share({ text, url }).catch(() => {});
    else if (navigator.clipboard) navigator.clipboard.writeText(text + "\n" + url).then(() => toast(t("copied")), () => toast(text));
    else toast(text);
  }

  function leaveDuel() {
    clearInterval(duelTimerId); clearInterval(countdownId); duelTimerId = countdownId = null;
    if (!duel) return;
    const d = duel; duel = null; // prima di destroy, così gli eventi di chiusura vengono ignorati
    try { if (d.peer) d.peer.destroy(); } catch (e) { /* ignora */ }
  }
  function duelFail(key) { openLobby(); toast(t(key)); }

  // ---------- autocomplete ----------
  let suggestions = [], selIdx = 0;
  function updateSuggest() {
    const q = norm($("#guessInput").value);
    const ul = $("#suggest");
    suggestions = [];
    if (game.d.suggest && q.length >= game.d.minChars) {
      // chi scrive un cognome intero e preme Invio deve trovare quel giocatore per primo: con l'ordine alfabetico
      // "messi" sceglieva Giovanni Silva de Oliveira (soprannome "Giovanni Messias") invece di Lionel Messi.
      // A parità di rango vengono prima i più famosi (tier più basso), poi l'ordine alfabetico.
      const word = (k) => (" " + k + " ").includes(" " + q + " ");
      const rank = (s) => {
        const [name, ...alias] = s.keys;
        if (name === q) return 0;                      // nome esatto
        // soprannome esatto o parola intera del nome ("messi" in "lionel messi") valgono uguale: decide la notorietà,
        // altrimenti "messi" sceglieva Carlos Ruiz (soprannome "Messi")
        if (alias.includes(q) || word(name)) return 1;
        if (alias.some(word)) return 2;                // parola intera di un soprannome
        if (name.startsWith(q)) return 3;              // inizio del nome
        if (name.includes(" " + q)) return 4;          // inizio di una parola del nome
        return 5;                                      // inizio di un soprannome
      };
      suggestions = searchIndex().list
        .filter((s) => s.keys.some((k) => k.startsWith(q) || k.includes(" " + q)))
        .map((s) => ({ s, r: rank(s) }))
        .sort((a, b) => a.r - b.r || a.s.p.tier - b.s.p.tier || a.s.p.n.localeCompare(b.s.p.n))
        .slice(0, 6).map((x) => x.s.p);
    }
    selIdx = 0;
    ul.innerHTML = suggestions.map((p, i) =>
      `<li data-i="${i}" class="${i === selIdx ? "sel" : ""} ${game.wrongs.includes(p) ? "tried" : ""}">${esc(p.n)}</li>`
    ).join("");
  }
  // due giocatori possono avere lo stesso nome (Luis Suárez, Jorginho, Fred) o un soprannome uguale al nome di un
  // altro ("Adriano"): se quello che ha scritto o scelto il giocatore vale anche per il giocatore da indovinare,
  // la risposta è giusta, invece di prendere il primo omonimo in ordine alfabetico
  function sameAsTarget(p, q) {
    const tk = keysOf(game.target);
    return p === game.target || keysOf(p)[0] === tk[0] || (tk.includes(q) && keysOf(p).includes(q));
  }
  // il cognome può avere più parole ("van dijk", "del piero", "saint maximin"): vale la parte finale del nome
  const endsWithName = (p, q) => searchIndex().byPlayer.get(p).names.some((name) => name === q || name.endsWith(" " + q));
  function pickFromInput() {
    const q = norm($("#guessInput").value);
    if (game.mode === "grid") {
      // nella griglia non c'è un giocatore da indovinare: vale il suggerimento scelto o un nome esatto
      if (suggestions.length) return suggestions[selIdx];
      if (!q) return null;
      const exact = searchIndex().list.find((s) => s.keys.includes(q));
      if (exact) return exact.p;
      const bySurname = searchIndex().list.filter((s) => endsWithName(s.p, q));
      return bySurname.length === 1 ? bySurname[0].p : null;
    }
    if (suggestions.length) { const p = suggestions[selIdx]; return sameAsTarget(p, q) ? game.target : p; }
    if (!q) return null;
    // basta il cognome del giocatore da indovinare, anche se altri lo condividono o lo hanno come soprannome
    // (Carlos Ruiz ha il soprannome "Messi": scrivendo "messi" con Lionel Messi da indovinare vale Lionel Messi)
    if (keysOf(game.target).includes(q) || endsWithName(game.target, q)) return game.target;
    const exact = searchIndex().list.find((s) => s.keys.includes(q));
    if (exact) return exact.p;
    const bySurname = searchIndex().list.filter((s) => endsWithName(s.p, q));
    return bySurname.length === 1 ? bySurname[0].p : null;
  }
  function guessFromInput() {
    const p = pickFromInput();
    if (!p) { toast(t("notFound")); return; }
    $("#guessInput").value = ""; $("#suggest").innerHTML = ""; suggestions = [];
    submitGuess(p);
  }

  // ---------- stats ----------
  function openStats() {
    const rate = stats.played ? Math.round((stats.wins / stats.played) * 100) : 0;
    const days = dayStreak();
    const items = [["dayStreak", days.current], ["bestDayStreak", days.best], ["played", stats.played], ["wins", stats.wins], ["winRate", rate + "%"],
      ["streak", stats.streak], ["bestStreak", stats.bestStreak], ["bestSurvival", stats.bestSurvival]];
    $("#statsGrid").innerHTML = items.map(([k, v]) => `<div><b>${v}</b><small>${esc(t(k))}</small></div>`).join("");
    $("#statsSheet").hidden = false;
  }

  // ---------- eventi ----------
  function init() {
    const sel = $("#langSelect");
    // su schermi stretti il menu mostra solo la sigla ("IT"), così il nome del gioco nella barra non viene tagliato
    const narrow = matchMedia("(max-width: 480px)");
    const fillLangs = () => {
      sel.innerHTML = Object.keys(I18N).map((l) =>
        `<option value="${l}">${l.toUpperCase()}${narrow.matches ? "" : " · " + I18N[l].langName}</option>`).join("");
      sel.value = settings.lang;
    };
    fillLangs();
    narrow.addEventListener("change", fillLangs);
    sel.onchange = () => {
      // se l'indirizzo ha ?lang= lo si aggiorna, altrimenti ricaricando la pagina tornerebbe la lingua vecchia
      if (langParam()) history.replaceState(null, "", location.pathname + "?lang=" + sel.value);
      settings.lang = sel.value; saveSettings(); applyI18n(); renderHome();
      if (game) renderGame();
    };

    $("#diffSeg").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; settings.difficulty = b.dataset.diff; saveSettings(); renderHome(); };
    $("#lmSeg").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; settings.leagueMode = b.dataset.lm; saveSettings(); renderHome(); };
    document.querySelectorAll(".mode-card").forEach((b) => (b.onclick = () => (b.dataset.mode === "duel" ? openLobby() : startGame(b.dataset.mode))));

    $("#durSeg").onclick = (e) => { const b = e.target.closest("button"); if (!b) return; settings.duelDur = Number(b.dataset.dur); saveSettings(); openLobby(); };
    $("#btnCreateRoom").onclick = createRoom;
    $("#btnJoin").onclick = () => joinRoom($("#roomInput").value);
    $("#roomInput").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); joinRoom($("#roomInput").value); } };
    $("#btnInvite").onclick = invite;
    $("#btnLeaveRoom").onclick = () => openLobby();

    $("#btnBack").onclick = goHome;
    $("#btnStats").onclick = openStats;
    $("#btnCloseStats").onclick = () => ($("#statsSheet").hidden = true);
    $("#statsSheet").onclick = (e) => { if (e.target.id === "statsSheet") e.currentTarget.hidden = true; };

    const input = $("#guessInput");
    input.oninput = updateSuggest;
    input.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); guessFromInput(); }
      else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && suggestions.length) {
        e.preventDefault();
        selIdx = (selIdx + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length;
        document.querySelectorAll("#suggest li").forEach((li, i) => li.classList.toggle("sel", i === selIdx));
      }
    };
    $("#suggest").onclick = (e) => { const li = e.target.closest("li"); if (!li) return; selIdx = Number(li.dataset.i); guessFromInput(); };
    $("#btnGuess").onclick = guessFromInput;
    $("#btnSkip").onclick = skipClue;
    $("#gridBoard").onclick = (e) => {
      const b = e.target.closest("button.gc");
      if (!b || !game || game.mode !== "grid" || game.roundOver) return;
      const i = Number(b.dataset.i);
      game.active = game.active === i ? null : i;
      $("#guessInput").value = ""; $("#suggest").innerHTML = ""; suggestions = [];
      renderGame();
      if (game.active != null) setTimeout(() => $("#guessInput").focus(), 30);
    };
    $("#btnGiveUp").onclick = () => {
      if (!game || game.roundOver) return;
      // nella griglia arrendersi chiude la partita del giorno: con caselle ancora vuote si chiede conferma
      if (game.mode === "grid" && game.cells.some((c) => !c) && !confirm(t("gridGiveUpAsk"))) return;
      endRound(false);
    };

    applyI18n();
    renderHome();

    // link d'invito ?duel=CODICE: si entra subito nella stanza (e si pulisce l'URL, così ricaricando non si rientra)
    const invited = new URLSearchParams(location.search).get("duel");
    if (invited) { history.replaceState(null, "", location.pathname + (langParam() ? "?lang=" + langParam() : "")); openLobby(invited); }

    if ("serviceWorker" in navigator && location.protocol !== "file:") {
      navigator.serviceWorker.register("sw.js").catch(() => { /* l'app funziona anche senza */ });
    }
  }

  init();
})();
