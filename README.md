# VIVID Desk (prototipo personale)

App desktop Electron: una chat con Claude che ha a disposizione **solo** vivid-mcp (più `Read` per guardare i file che trascini). È lo stesso motore di Claude Code (Claude Agent SDK), chiuso su VIVID.

## Avvio

```bash
npm install
npm run app        # build + avvio
npm run dev        # sviluppo con hot reload del renderer
```

Al primo avvio si aprono le Impostazioni:
- **API key VIVID**: `vk_…` da vividai.tv → Impostazioni. Se è già esportata come `VIVID_API_KEY` nella shell da cui lanci l'app, la usa da lì.
- **API key Anthropic**: facoltativa. Se è vuota, l'app usa l'accesso di Claude Code già fatto su questo Mac.
- Modello (default Opus 5.5), livello di ragionamento, conferma prima delle chiamate che spendono crediti (attiva di default).

## Come è fatta

- `src/main/agent.ts`: un turno è una `query()` dell'Agent SDK con `resume` della sessione del progetto. vivid-mcp gira via stdio dal checkout locale `~/projects/vivid-mcp/dist/index.js` (eseguito con il binario di Electron, `ELECTRON_RUN_AS_NODE`), oppure `npx -y vivid-mcp` se il checkout manca (`VDESK_MCP_PATH` per forzare un percorso).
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
