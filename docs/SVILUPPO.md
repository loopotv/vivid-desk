# VIVID Desk: note di sviluppo

Il README pubblico è in inglese; qui ci sono i dettagli interni.

## Avvio

```bash
npm install
npm run app        # build + avvio
npm run dev        # sviluppo con hot reload del renderer
```

Al primo avvio si aprono le Impostazioni:
- **API key VIVID**: `vk_…` da vividai.tv → Impostazioni. Se è già esportata come `VIVID_API_KEY` nella shell da cui lanci l'app, la usa da lì.
- **API key Anthropic**: serve per i modelli Claude. Solo con `VDESK_CLAUDE_LOGIN=1` (uso personale) una key vuota significa "usa l'accesso di Claude Code di questo Mac": Anthropic non permette alle app di terzi di offrire il login claude.ai, quindi la build pubblica non lo fa.
- Modello (default: DeepSeek V4.1 Flash via VIVID senza key Anthropic, Opus 5.6 con key o login), livello di ragionamento, conferma prima delle chiamate che spendono crediti (attiva di default).

## Come è fatta

- `src/main/agent.ts`: un turno è una `query()` dell'Agent SDK con `resume` della sessione del progetto. vivid-mcp gira via stdio con `npx -y vivid-mcp@latest`; `VDESK_MCP_PATH=<checkout>/dist/index.js` usa un checkout locale (eseguito con il binario di Electron, `ELECTRON_RUN_AS_NODE`).
- Isolamento: `settingSources: []`, `strictMcpConfig`, `disableClaudeAiConnectors`. **Senza quest'ultimo il CLI aggiungeva a ogni turno tutti i connettori claude.ai dell'account (~60k token): un turno costava $0,80–2,80 invece di $0,05–0,15.**
- Conferma della spesa: `canUseTool` lascia passare i tool gratuiti (`FREE` in agent.ts) e chiede per tutti gli altri.
- `src/main/prompt.ts`: system prompt statico (cacheabile) = istruzioni dell'app + la skill `vivid-studio` copiata in `resources/skill` (`npm run sync-skill` per aggiornarla). Nome e cartella del progetto vanno nel primo messaggio, non nel system prompt.
- `src/main/media.ts`: estrae `downloadUrl`/`previewUrl`/`thumbUrl` dai risultati dei tool e decide se è immagine, video o audio (indizio del tool, altrimenti un byte del file).
- Progetti in `~/Documents/VIVID Desk/<slug>/` con `.vivid-desk.json` (trascritto della UI + id della sessione). La cartella è anche l'`outputDir` per i download.

## Costi

Il prefisso fisso è di circa 80k token, quasi tutto dovuto agli schemi di `vivid_edit_timeline` e `vivid_create_editor_project` (~49k caratteri l'uno). Il primo turno a cache fredda lo scrive in cache (circa $0,65 con Opus 5.5 e cache da 1 h); i turni dopo lo leggono a circa 1/10 del prezzo.

## Test automatico

```bash
VDESK_PROJECTS_DIR=/tmp/vdesk VDESK_SHOT=/tmp/vdesk/shot.png \
VDESK_TEST_PROMPT="Quanti crediti ho?" VDESK_TEST_PROMPT2="E quante immagini ho?" \
VDESK_TEST_ATTACH=/percorso/foto.png npm start
```
Crea un progetto, esegue i turni, stampa eventi e consumo, rifiuta ogni richiesta di spesa, fa uno screenshot ed esce.

## Cartelle e modelli VIVID (03/12/2026)

- **Apri cartella…** collega una cartella qualsiasi (come in VSCode). I metadati vanno in `<cartella>/.vivid-desk.json` e l'elenco delle cartelle collegate in `settings.json → linked`. Il pannello **File** mostra l'albero della cartella, con anteprima dei media e `+` per allegare.
- **Permessi** (uguali nei due motori):
  - leggere e cercare: libero;
  - scrivere dentro la cartella: libero; scrivere fuori: chiede;
  - ogni comando da terminale: chiede;
  - tool VIVID che spendono crediti: chiedono (si può spegnere nelle impostazioni).
- **Due motori**, scelti dal menu del modello:
  - **Claude**: Agent SDK, con abbonamento o key Anthropic. Tool: Read/Glob/Grep/Write/Edit/Bash più vivid-mcp.
  - **VIVID** (`vivid:<slug>`, cioè Grok, GPT-5.6, Gemini, Kimi, Claude via VIVID): pagato in crediti. Il ciclo agente gira nell'app (`src/main/vivid-engine.ts`) su `POST /api/ai/chat` con `tools`. Il client MCP è verso vivid-mcp; i tool locali sono in `src/main/local-tools.ts`.
    - Costi (04/12/2026): ogni passaggio rimanda system prompt e tool, quindi sono tenuti corti.
      - Tool: 8 tool di uso quotidiano (`CORE` in vivid-engine.ts) viaggiano con lo schema completo, gli altri come riga singola; il modello chiama `vivid_tool_schema` e da lì quel tool viaggia completo per il resto della conversazione.
      - Skill: solo SKILL.md (senza la sezione "Reach the tools"); le references arrivano con `vivid_guide({topic})`.
      - Contesto: prima del turno corrente i risultati dei tool si accorciano a 1200 caratteri e le immagini diventano una nota. Oltre 100k caratteri (`VDESK_SUMMARY_AT`) i turni vecchi, tranne gli ultimi 2, vengono riassunti dallo stesso modello; il blocco `<project>` con le regole delle cartelle resta.
      - Misura con Luna, stessa prova: primo turno (5 passaggi) 4,93 → 1,5 crediti, secondo 3,79 → 2,27.
    - Il motore Claude compatta da solo (Agent SDK) e legge il prefisso dalla cache a 1/10 del prezzo.
- **Cambio di motore a metà chat**: il nuovo modello riceve un riassunto della chat visibile, non la cronologia interna.
- **Variabili**:
  - `VDESK_CLAUDE_LOGIN=1`: motore Claude con il login di Claude Code (solo uso personale);
  - `VDESK_MCP_PATH`: checkout locale di vivid-mcp;
  - `VDESK_API_URL`: Worker alternativo, es. `wrangler dev --remote`;
  - `VDESK_ANTHROPIC_URL`: endpoint alternativo per la verifica della key Anthropic (lo usa lo smoke test);
  - `VDESK_MODEL`: modello da usare;
  - `VDESK_TEST_DIR`: apre la cartella;
  - `VDESK_TEST_ALLOW`: motivi di permesso da approvare, es. `Comando da terminale`;
  - `VDESK_SHOT_FILES=1`: screenshot con il pannello File aperto;
  - `VDESK_USER_DATA`: profilo separato (impostazioni, chiavi, cartelle collegate). Per test e audit, così non si toccano le impostazioni vere.

## Struttura del progetto, galleria e previz

Ogni nuovo progetto nasce con queste cartelle (per una cartella aperta con "Apri cartella…" c'è il pulsante **Prepara le cartelle** nel pannello File, che crea solo ciò che manca):

```
01-brief/        brief, note, riferimenti
02-brand-kit/    brand.md (palette, font, tono, da evitare): il modello lo legge prima di generare
03-sorgenti/     foto prodotto, girato, audio originali
04-previz/       index.html + shots.js: previz three.js delle inquadrature (prodotto.glb facoltativo)
05-lavorazione/  immagini/ video/ audio/: ogni risultato di VIVID arriva qui da solo
06-definitivi/   immagini/ video/ audio/: quello che approvi (pulsante ★ Definitivo)
07-montaggio/    timeline, export, render
```

- **Download automatico:** i risultati dei tool che generano (generate_*, job_status, retouch, upscale, render…) vengono scaricati in `05-lavorazione/<tipo>/`, una volta per asset (`saved` in `.vivid-desk.json`).
- **Pannello File:** galleria con miniature QuickLook (`vdesk-thumb://`, anche per i video), elenco ad albero, percorso cliccabile, si aggiorna da solo (fs.watch). Il pulsante ‹ allarga il pannello a metà finestra.
- **Visore:** ← → tra i file della cartella, misure e durata, ★ Definitivo, Cestino, Finder. Le pagine `.html` (la previz) si aprono dentro l'app e si ricaricano quando il file cambia; `.md`, `.json`, `.js` si leggono come testo.
- **move_file:** tool locale del motore VIVID per spostare file dentro la cartella senza chiedere conferma.
- Test: `VDESK_TEST_PROMPT=-` salta il turno, `VDESK_TEST_LAYOUT=1` prepara le cartelle, `VDESK_SHOT_JS="passo;;passo"` esegue JS nella finestra prima dello screenshot.
- `VDESK_DEBUG_REQ=1` (motore VIVID): stampa per ogni richiesta a /api/ai/chat la dimensione e le immagini che contiene. `VDESK_MODEL=vivid:deepseek-v4.1-flash` per provare spendendo poco.

## Windows (04/12/2026)

- `run_command` del motore VIVID usa PowerShell (`-NoProfile -ExecutionPolicy Bypass`); il prompt dice al modello su che sistema è.
- Motore Claude: il Bash di Claude Code su Windows è Git Bash. L'app lo cerca in Program Files / LocalAppData (o `CLAUDE_CODE_GIT_BASH_PATH`); se manca, il tool Bash viene tolto. Non ancora provato su Windows con una chiave vera.
- URL dei file: `C:\x\a.png` → `vdesk-file://local/C:/x/a.png`; `urlPath` in index.ts toglie la `/` iniziale.
- La finestra usa i controlli standard di Windows (niente `hiddenInset`).
- Smoke test: `VDESK_SMOKE=/percorso/shot.png` sull'app impacchettata. Prova file, terminale, URL, miniature, Definitivo, vivid-mcp incluso e pannello File; scrive anche `shot.png.json`; exit 1 se qualcosa fallisce. Dalla 0.6.5 controlla anche i punti dell'audit del 15/12: bozza per progetto, Nuova chat, Automatica limitata al progetto, risultati di `vivid_wait_jobs`, file di stato danneggiato, render distinti. Dalla 0.6.6 anche: stato dei download ("In download", errore che resta dopo il riavvio, nessun duplicato, link scaduto riscaricato dall'id dell'asset, Riprova download), verifica delle chiavi, "Per questo turno" sulla scheda di conferma, saldo illeggibile che fa chiedere conferma anche in Automatica, finestra minima 980×640 (salva anche `shot-980x640.png` e `shot-980x640-chat.png`). Questi controlli usano un server HTTP locale al posto di VIVID e di Anthropic: nessuna chiamata vera. Dalla 0.7.0 anche: finestra in sandbox senza Node e con la CSP, accesso ai soli file dei progetti (protocolli `vdesk-file`/`vdesk-thumb`, byte, elenco, apri, allegati, link esterni), anteprime HTML isolate (niente Desk, niente rete, niente file esterni) con la previz vera che si carica, chiavi senza cifratura di sistema (`VDESK_TEST_NO_ENCRYPTION=1`), e con `VDESK_SMOKE_UPGRADE=1` i progetti lasciati dalla versione precedente. Dalla 0.7.5 anche `file safety`: niente cancellazioni dal terminale (si passa da `trash_file`, nel Cestino), copia di sicurezza prima di ogni sovrascrittura in `userData/backup/<progetto>/<turno>/` (clone APFS, 7 giorni, `src/main/safety.ts`) e `restore_file` per rimetterla. Nel file `smoke.ts` mai la chiamata CommonJS `require` seguita da parentesi, nemmeno in un commento: electron-vite aggiunge un import di `node:module` dopo l'ultimo `import` del file, che è dentro la pagina del test delle anteprime, e il test fallisce. In locale, senza impacchettare: `npm run build && VDESK_SMOKE=/tmp/s/shot.png VDESK_PROJECTS_DIR=/tmp/s/projects VDESK_USER_DATA=/tmp/s/profilo npx electron-vite preview`.
- Stato del progetto: `.vivid-desk.json` viene scritto in modo atomico (file temporaneo + rename) e la versione leggibile precedente resta in `.vivid-desk.bak.json`, usata se il file principale è danneggiato. Le chat chiuse con Nuova chat vanno in `.vivid-desk-chats/`. Tutti e tre sono nascosti ai tool del modello.

## Sicurezza della finestra (0.7.0)

- Tutte le finestre con preload (principale e render) girano con `sandbox: true` e `contextIsolation`: il preload usa solo `contextBridge`, `ipcRenderer`, `webUtils`.
- `src/main/access.ts` decide cosa la finestra può leggere: cartella dei progetti, cartelle collegate, `userData/allegati`, e i file consegnati dall'utente (selettore, incolla, trascina: il preload li registra con `webUtils.getPathForFile`, che dà un percorso solo per un file vero) o già citati nella chat di un progetto. Ogni IPC con un percorso e i protocolli `vdesk-file`/`vdesk-thumb` passano da qui (403 fuori).
- `files:open` non avvia script né app (`.command`, `.app`, `.exe`, `.bat`…): li mostra nella cartella. I link esterni vanno al browser solo se `http(s)` o `mailto`. La finestra non naviga fuori dalla sua pagina; permessi web (camera, microfono, posizione…) sempre negati.
- CSP della finestra: in `src/shared/csp.ts`, aggiunta solo alla build (`electron.vite.config.ts`), non al dev server. Le pagine HTML servite da `vdesk-file` (previz) hanno una CSP propria senza rete, tranne le librerie da jsdelivr/unpkg, e l'iframe di anteprima ha `sandbox="allow-scripts allow-pointer-lock"`: niente origine, niente accesso a Desk.
- Chiavi: solo cifrate con `safeStorage`. Se il computer non può cifrare (o su Linux con il backend `basic_text`), una key inserita resta in memoria fino alla chiusura e le Impostazioni lo dicono; una key lasciata in chiaro da 0.6.6 o precedenti viene cifrata sul posto, oppure tolta dal disco con un avviso.

## Memoria della finestra e crash del renderer (0.7.1)

- 15/12/2026, 0.7.0: dopo ~19 minuti di turno la finestra è morta (renderer `EXC_BREAKPOINT` nel thread Compositor, 32 GB virtuali in ~256 000 regioni), il turno è andato avanti nel processo principale. Causa: la sfera di "Sta pensando" animava filtri (`hue-rotate`, `drop-shadow`) su strati sfocati e in fusione con rotazioni 3D; il compositore allocava memoria a ogni frame. Misure con il progetto vero copiato: 6,4 GB in 12 s con la sandbox, 1,2 GB + 8 MB/s senza (il difetto c'era già, la sandbox lo peggiora). Ora animano solo `transform` e `opacity`; sfocatura, fusione e bagliore sono statici: ~510 MB stabili.
- Regola: nelle animazioni CSS della finestra solo `transform` e `opacity`. Niente `filter` animato, niente `rotate3d`/`preserve-3d` su strati con `filter` o `mix-blend-mode`.
- Stress test: `VDESK_STRESS=<report.json> VDESK_STRESS_PROJECT=<slug> [VDESK_STRESS_MINUTES=10] [VDESK_STRESS_MODE=idle|busy|full] [VDESK_STRESS_CSS='…']` con `VDESK_PROJECTS_DIR` su una COPIA del progetto. Simula un turno senza modello e senza crediti e registra la memoria del renderer (`app.getAppMetrics`), l'heap JS, i nodi e le immagini. `VDESK_STRESS_CSS` inserisce CSS per spegnere parti dell'interfaccia e isolare la causa.
- Se il renderer muore lo stesso: il motivo va in `userData/logs/desk.log` (con la memoria di ogni processo), la finestra si ricarica e mostra un avviso; oltre 3 volte in 2 minuti smette e mostra un dialogo. Smoke: `thinking memory` (25 s di sfera, crescita < 200 MB) e `renderer crash recovery`.

## Costi del motore Claude (0.7.2)

- **Costo per turno.** `total_cost_usd` dell'Agent SDK è il totale della sessione, turni ripresi compresi. Fino alla 0.7.1 Desk sommava questi totali: il progetto ciao (15/12/2026) mostrava $285,57 per $48,74 spesi. Ora `turnCost()` (agent.ts) salva per ogni turno la differenza rispetto all'ultimo totale della stessa sessione (`project.claudeSession`). All'apertura, `fixClaudeCosts()` (projects.ts) ricalcola una volta i progetti vecchi (`costVersion < 2`), chat archiviate comprese: dentro una chat i totali crescono, un calo indica una sessione nuova.
- **Cache da 1 ora.** Con la API key la cache del prompt dura 5 minuti. Ogni pausa più lunga (leggere un risultato, aspettare un video) riscriveva tutto il contesto a 1,25×: in ciao 4,1 milioni di token riscritti, due terzi della spesa. `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` scrive a 2× ma rilegge a 0,1× fino a un'ora di pausa. Sulla stessa sessione la simulazione dà circa la metà della spesa.
- **Attesa dei job in un passo.** Il server `desk` offre `vivid_wait_jobs` anche al motore Claude: l'app interroga lo stato dei job e il modello riceve una risposta sola. In ciao c'erano 21 `vivid_job_status`, ognuno dei quali rileggeva fino a 300k token.
- **Regista + esecutore.** Impostazione `executor` (predefinito Sonnet 5.6, variabile `VDESK_EXECUTOR`, `''` = spento). Con un modello più caro (Fable, Opus), quello scelto fa da regista e passa i passaggi di routine al sottoagente `esecutore` (attese, download, upload, trascrizioni, file, montaggio da comandi decisi, lotti con prompt già scritti). L'esecutore ha un contesto suo e non ha gli schemi dell'editor cloud. Le sue chiamate passano dalle stesse conferme e dal tetto per turno, e i suoi risultati arrivano in Risultati. Con Haiku o Sonnet come modello scelto l'esecutore non si usa (`executorFor`).
- **Riassunto della conversazione.** `CLAUDE_CODE_AUTO_COMPACT_WINDOW=160000` (`COMPACT_WINDOW`, variabile `VDESK_COMPACT_WINDOW`, minimo dell'SDK 100k): vicino a ~150k token l'SDK riassume la conversazione e riparte dal riassunto. Prova del 15/12 su copie di ciao: ogni turno costava ~$5 solo per ricaricare in cache 300k token di contesto, mentre il lavoro vero (7 passaggi, 24 comandi) costava $0,50–1. Nella stessa prova Fable non ha passato nulla all'esecutore, perché era un'analisi da giudicare: l'esecutore resta per la routine e non ha ancora un risparmio misurato.
