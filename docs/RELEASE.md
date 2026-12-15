# Release (macOS e Windows)

## Build automatica (GitHub Actions)

`.github/workflows/build.yml` costruisce Mac (arm64) e Windows (x64) a ogni push su main e su ogni PR, ed esegue lo smoke test sull'app impacchettata (`VDESK_SMOKE`, vedi `src/main/smoke.ts`: niente modello, niente crediti, niente chiavi). Su un tag `v*` pubblica dmg, zip ed exe come pre-release:

```bash
npm version 0.x.y --no-git-tag-version && git commit -am "0.x.y" && git tag v0.x.y && git push --follow-tags
```

Dopo la build, il job `install` installa l'app come un utente: dmg copiato in `/Applications` su macOS, installer NSIS silenzioso (`/S`) su Windows. Esegue lo smoke test dall'app installata, poi la disinstalla. Poi installa la release precedente (l'ultimo tag pubblicato), la fa girare perché lasci progetti e impostazioni, ci installa sopra la nuova versione e rifà lo smoke test con `VDESK_SMOKE_UPGRADE=1`: il controllo `existing projects` richiede che i progetti vecchi si aprano tutti, con chat e file. La pre-release si pubblica solo se passano sia `build` sia `install`.

## Firma nella CI

La build si firma da sola quando trova i certificati, altrimenti esce non firmata e la CI lo segnala con un avviso. Le note della release dicono per ogni piattaforma se è firmata. Per rifiutare un tag non firmato: variabile del repo `REQUIRE_SIGNED=1`.

| Dove | Nome | Cosa |
|------|------|------|
| Secret | `MAC_CSC_LINK` | certificato Developer ID Application esportato in .p12, in base64 (`base64 -i cert.p12 \| pbcopy`) |
| Secret | `MAC_CSC_KEY_PASSWORD` | la password del .p12 |
| Secret | `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | notarizzazione (vedi sotto) |
| Secret | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` | service principal con il ruolo *Trusted Signing Certificate Profile Signer* |
| Variabile | `AZURE_SIGN_ENDPOINT` | es. `https://weu.codesigning.azure.net` |
| Variabile | `AZURE_SIGN_ACCOUNT`, `AZURE_SIGN_PROFILE` | nome dell'account Trusted Signing e del certificate profile |
| Variabile | `AZURE_SIGN_PUBLISHER` | il nome del certificato (CN), es. `VIVID` |

Con la firma la CI controlla anche il risultato: `codesign --verify --deep --strict`, `spctl` deve dire `source=Notarized Developer ID` e `stapler validate` deve passare su macOS; `Get-AuthenticodeSignature` deve dare `Valid` su exe e installer Windows.

# macOS: firma e notarizzazione in locale

## Una tantum

1. Apple Developer Program (developer.apple.com/programs, 99 $/anno) intestato a VIVID.
2. Certificato **Developer ID Application**: Xcode → Settings → Accounts → Manage Certificates → + → Developer ID Application. Finisce nel portachiavi; controlla con `security find-identity -v -p codesigning`.
3. Password per app (appleid.apple.com → Accesso e sicurezza → Password per le app) e Team ID (developer.apple.com → Membership).

## Ogni release

```bash
export APPLE_ID=…                       # email dell'account Apple Developer
export APPLE_APP_SPECIFIC_PASSWORD=…    # la password per app, mai nel repo
export APPLE_TEAM_ID=…
npm version 0.x.y --no-git-tag-version
npm run dist:mac                         # build, firma con il Developer ID, notarizza, staple
spctl -a -vv "release/mac-arm64/VIVID Desk.app"   # deve dire: source=Notarized Developer ID
gh release create v0.x.y release/VIVID-Desk-0.x.y-arm64.dmg release/VIVID-Desk-0.x.y-arm64.zip --notes "…"
```

Senza certificato: `npm run dist:mac:unsigned` (al primo avvio serve tasto destro → Apri).

Note:
- Solo arm64: il binario di Claude Code arriva dal pacchetto `@anthropic-ai/claude-agent-sdk-darwin-arm64`. Per Intel servirebbe installare anche quello x64 e fare due build.
- `asar: false` perché l'app avvia vivid-mcp e il binario di Claude come processi figli da `node_modules`.
- Entitlements in `build/entitlements.mac.plist` (JIT di V8, librerie non firmate da Apple per i processi figli, rete).
