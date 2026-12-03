# Release per macOS (firma e notarizzazione)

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
