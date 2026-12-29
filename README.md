# CareerKick (nome provvisorio)

Gioco a quiz: indovina il calciatore dal suo percorso in carriera.

## Funzioni
- **6 lingue**: IT, EN, ES, FR, DE, PT (`js/i18n.js`; per aggiungerne una copia un blocco).
- **3 difficoltà**, sempre scrivendo il nome (basta anche il cognome):
  - Facile: campioni famosi, tutta la carriera visibile con anni di arrivo/uscita, presenze e gol, 6 tentativi;
  - Media: giocatori noti, tutta la carriera con gli anni ma senza statistiche, 5 tentativi;
  - Difficile: tutti i giocatori, un club alla volta, niente suggerimenti, 4 tentativi.
  Gli indizi svelano i club nascosti, poi nazionalità, ruolo e anno di nascita.

## Dataset giocatori (Wikidata)
`js/data.js` si genera con:
```
node scripts/build-players.mjs --min-sitelinks 25 --since 1995
```
Prende da Wikidata (i dati strutturati dietro gli infobox di Wikipedia, licenza CC0), completato con l'infobox di Wikipedia in inglese (CC BY-SA 4.0, citata nel sito: club mancanti su Wikidata aggiunti, club che Wikipedia non conferma tolti; errori residui in `scripts/career-fixes.json`, controllo con `node scripts/check-careers.mjs`) i calciatori passati per Serie A, Premier League, LaLiga, Bundesliga, Ligue 1, Primeira Liga, Eredivisie, Belgian Pro League, Swiss Super League o Super League Greece, con carriera, nazionalità, ruolo, anno di nascita e nomi dei club in 6 lingue.
- `--min-sitelinks`: notorietà minima (numero di Wikipedia in cui il giocatore ha una pagina). Più basso = più giocatori.
- `--since`: esclude chi ha chiuso la carriera prima di quell'anno.
- Il campionato di ogni periodo in un club viene dalle stagioni effettivamente giocate (es. Brescia 1995 = Serie A anche se oggi è altrove). La vecchia First Division inglese conta come Premier League. Per Portogallo, Olanda, Belgio, Svizzera e Grecia Wikidata quasi mai elenca le squadre di ogni stagione: negli anni senza dati vale il campionato attuale del club.
- I livelli di notorietà (Facile/Media/Difficile) si calcolano sui giocatori dei 5 grandi campionati e valgono con le stesse soglie per gli altri.
- L'import richiede circa 10 minuti; ultimo risultato: oltre 5.000 giocatori e circa 3.500 club.
- Pulizia dei dati: sono escluse le calciatrici (il quiz è sul calcio maschile) e, quando Wikidata ha due voci per lo stesso club (es. "AEK Athens" e "A.E.K."), il periodo compare una volta sola.
- **Filtro campionati**: Tutti / Singolo (ha giocato in quel campionato) / Multi (ha giocato in *tutti* i campionati scelti).
- **Modalità**: Griglia del giorno, Partita singola, Chi sono?, Sfida del giorno (stesso giocatore per tutti), Sopravvivenza (3 vite + timer), Sfida 1v1 online.
- **Chi sono?**: 3 indizi scritti a partire dalla carriera, dal più difficile al più facile (numeri della carriera; ruolo, nazionalità, anno di nascita e paesi; il club dove è rimasto più a lungo e un altro). Ogni errore o richiesta di indizio svela il successivo; punti 100 / 60 / 30 moltiplicati per la difficoltà. La carriera completa compare alla fine del round. I paesi dei club sono in `js/club-countries.js`, generato da `build-players.mjs` insieme a `js/data.js` (solo quello: `node scripts/build-players.mjs --countries-only`).
- **Griglia del giorno**: griglia 3×3 uguale per tutti, generata nel browser dalla data (`gridFor` in `js/app.js`): righe = 3 club tra i 40 con più giocatori noti, colonne = altri club, nazionalità, campionato, ruolo, età o carriera. Ogni casella ha da 2 a 40 risposte giuste e almeno un giocatore noto, e 9 giocatori diversi la completano. Un tentativo per casella, ogni giocatore una volta sola, 100 punti per casella. La rarità (quanti hanno scelto lo stesso giocatore) viene dal Worker delle statistiche (`/api/grid/pick` e `/api/grid/stats`, tabelle `grid_picks` e `grid_seen`); senza Worker il gioco funziona e la rarità resta "—".
- **Sfida 1v1**: chi crea la stanza riceve un codice di 6 caratteri, nuovo ogni volta, e sceglie la durata (2/3/5 minuti); l'altro entra col codice o col link `?duel=CODICE`. Stesso giocatore per entrambi: chi lo indovina per primo prende i punti e si passa tutti e due al successivo (chi sbaglia o si arrende aspetta l'altro); vince chi ha più punti allo scadere. Collegamento diretto tra i browser con [PeerJS](https://peerjs.com) (WebRTC), caricato solo quando serve: niente server né account da gestire, ma su alcune reti mobili o aziendali la connessione può non riuscire.
- Statistiche locali (con i giorni di fila: conta chi finisce la sfida del giorno o la griglia, ricavati dalle partite salvate nel browser), condivisione del risultato con il link al sito, PWA installabile.

## Avvio in locale
```
python -m http.server 5173
```
poi apri http://localhost:5173

## Pubblicazione web (GitHub Pages)
- `.github/workflows/deploy.yml` pubblica il sito a ogni push su `main`.
- Il sito è una PWA: da Chrome si installa come app (icona "Installa" nella barra degli indirizzi) e funziona offline.
- Dominio: va impostato in Settings → Pages → Custom domain, con i record DNS indicati da GitHub.

## Aggiornamento dopo il calciomercato
`.github/workflows/update-players.yml` rigenera i giocatori da Wikidata il 4 e il 16 settembre e il 5 e il 17 febbraio,
poi ripubblica il sito se ci sono novità. Se i giocatori calano di oltre il 10% l'aggiornamento si annulla.
Si può lanciare a mano: GitHub → Actions → "Aggiorna giocatori" → Run workflow.

## Da web app a app per gli store (Capacitor)
```
npm init -y
npm i @capacitor/core @capacitor/cli @capacitor/android @capacitor/ios
npx cap init CareerKick com.tuonome.careerkick --web-dir .
npx cap add android
npx cap add ios        # richiede un Mac con Xcode
npx cap sync
npx cap open android   # build e firma da Android Studio
```
Prima di pubblicare conviene spostare i file web in una cartella `www/` e usare `--web-dir www`.

## Prima del rilascio
- Controllare a campione i dati in `js/data.js`: vengono da Wikidata, che a volte ha date o statistiche sbagliate.
- Non usare loghi, stemmi o foto di club/giocatori senza licenza; i nomi come dato fattuale vanno bene.
- Scegliere il nome definitivo e controllare che non sia un marchio registrato.
