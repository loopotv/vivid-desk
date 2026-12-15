// Automatic mode: terminal commands run without asking, except the ones that can do harm outside
// the project (the user's request, 15/12/2026). This is a net for the usual accidents and for a
// model steered by a file or a web page, not a sandbox: a determined script can always hide intent.
import { tmpdir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';

const isInside = (dir: string, p: string) => {
  const a = resolve(dir), b = resolve(p);
  return b === a || b.startsWith(a.endsWith('/') || a.endsWith('\\') ? a : a + (process.platform === 'win32' ? '\\' : '/'));
};

/** Commands that always ask, whatever they touch. */
const ALWAYS: Array<[RegExp, string]> = [
  [/(^|[\s;&|(`])(sudo|doas|su)\s/i, 'chiede i permessi di amministratore'],
  [/start-process\b[^|;]*-verb\s+runas/i, 'chiede i permessi di amministratore'],
  [/(curl|wget|iwr|invoke-webrequest|irm|invoke-restmethod)\b[^;]*\|\s*(sudo\s+)?(sh|bash|zsh|python3?|node|perl|ruby|iex|invoke-expression|powershell|pwsh)\b/i, 'scarica ed esegue uno script da internet'],
  [/(^|[\s;&|(])(iex|invoke-expression)\b/i, 'esegue codice costruito al volo'],
  [/(^|[\s;&|(])(bash|sh|zsh)\s+<\(\s*(curl|wget)/i, 'scarica ed esegue uno script da internet'],
  [/\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|filter-branch|update-ref)/i, 'modifica un repository git in modo non reversibile'],
  [/(^|[\s;&|(])(shutdown|reboot|halt|killall|pkill|launchctl|systemctl|crontab|diskutil|mkfs(\.\w+)?|fdisk|csrutil|spctl|nvram|networksetup|scutil|pmset|security|osascript|reg|schtasks|bcdedit|format|vssadmin|set-executionpolicy|stop-computer|restart-computer)(\s|$)/i, 'cambia il sistema o altri programmi'],
  [/\bdefaults\s+(write|delete)\b/i, 'cambia le preferenze di sistema'],
  [/(^|[\s;&|(])dd\s+[^;]*\bof=/i, 'scrive direttamente su un disco o un file'],
  [/(^|[\s;&|(])kill\s+-9?\s*-?1\b/i, 'chiude tutti i processi'],
  [/(^|[\s;&|(])(ssh|scp|sftp|ftp|telnet|nc|ncat|netcat)\s/i, 'si collega a un altro computer'],
  [/(^|[\s;&|(])rsync\s[^;]*\s[\w.-]+@?[\w.-]*:/i, 'copia file su un altro computer'],
  [/(^|[\s;&|(])(printenv|env|set|export\s+-p|get-childitem\s+env:|gci\s+env:|dir\s+env:)(\s*($|[;&|>]))/i, 'legge le variabili di ambiente (possono contenere chiavi)'],
  [/\$\{?(env:)?[A-Z0-9_]*(KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL)[A-Z0-9_]*\}?/i, 'legge una chiave o una password'],
  [/(\.ssh|\.aws|\.gnupg|keychain|\.netrc|\.npmrc|\.docker\/config|Cookies|Login Data|VIVID Desk\/settings\.json|\.claude)\b/i, 'tocca chiavi, password o impostazioni private'],
  [/(^|[\s;&|(])(npm|pnpm|yarn)\s+(i|install|add)\s[^;]*(-g|--global)\b/i, 'installa programmi nel sistema'],
  [/(^|[\s;&|(])(brew|port|apt|apt-get|dnf|yum|winget|choco|scoop)\s+(install|uninstall|remove|upgrade)\b/i, 'installa o toglie programmi nel sistema'],
  [/(^|[\s;&|(])pip3?\s+(install|uninstall)\b(?![^;]*--target)/i, 'installa programmi nel sistema'],
  [/(^|[\s;&|(])(rm|rmdir)\s+(?:[^;|&]*\s)?-[a-zA-Z]*[rR][a-zA-Z]*(\s|$)/, 'cancella cartelle intere'],
  [/(^|[\s;&|(])(remove-item|ri|del|erase|rd|rmdir)\b[^;|&]*\s-(r|recurse)\b/i, 'cancella cartelle intere'],
  [/(^|[\s;&|(])(rd|rmdir)\s+[^;|&]*\/s\b/i, 'cancella cartelle intere'],
  [/\bfind\b[^;|&]*\s-(delete|exec\s+rm)\b/i, 'cancella file in blocco'],
  [/(^|[\s;&|(])(chmod|chown|chgrp)\s+(?:[^;|&]*\s)?-[a-zA-Z]*R[a-zA-Z]*(\s|$)/, 'cambia i permessi di intere cartelle'],
  [/(^|[\s;&|(])(icacls|takeown)\s/i, 'cambia i permessi dei file'],
];

/** Commands that change files: each path they name must stay in the project (or the temp folder). */
const MUTATING = /(^|[\s;&|(])(rm|mv|cp|ln|touch|mkdir|chmod|chown|tee|truncate|unzip|tar|ditto|install|sed\s+-i|remove-item|move-item|copy-item|new-item|set-content|add-content|out-file|rename-item|del|move|copy|ren)(\s|$)/i;

function pathTokens(cmd: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  for (let m: RegExpExecArray | null; (m = re.exec(cmd));) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function outside(dir: string, token: string): boolean {
  let t = token.replace(/^[<>]+/, '').replace(/[;,)]+$/, '');
  if (!t) return false;
  if (t === '~' || t.startsWith('~/') || t.startsWith('~\\')) t = homedir() + t.slice(1);
  t = t.replace(/^\$HOME\b|^\$\{HOME\}|^\$env:USERPROFILE\b/i, homedir());
  const looksPath = isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('..');
  if (!looksPath) return false;
  const p = isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t) ? resolve(t) : resolve(dir, t);
  if (/^\/dev\/null$/i.test(p) || /^nul$/i.test(t)) return false;
  return !isInside(dir, p) && !isInside(tmpdir(), p) && !isInside('/tmp', p) && !isInside('/private/tmp', p);
}

/**
 * null = the command can run in automatic mode; otherwise why it still asks.
 * Reading anywhere stays free (ffprobe on a file in Downloads); changing anything outside the
 * project folder asks, like the file tools do.
 */
export function shellRisk(command: string, dir: string): string | null {
  const cmd = command.replace(/\\\r?\n/g, ' ');
  for (const [re, why] of ALWAYS) if (re.test(cmd)) return why;
  // Redirects into a file outside the project: echo … > ~/x, … >> /etc/hosts.
  for (const m of cmd.matchAll(/(?:^|[^0-9&])(?:>>?|\|\s*tee\s+(?:-a\s+)?)\s*("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    if (outside(dir, m[1].replace(/^["']|["']$/g, ''))) return 'scrive fuori dalla cartella del progetto';
  }
  // Each command of a chain is checked on its own: "ffprobe /Users/x/a.mp4 && cp a.mp4 out/" is fine.
  for (const part of cmd.split(/&&|\|\||;|\||\n/)) {
    const tokens = pathTokens(part.trim());
    if (!tokens.length) continue;
    if (/^(cd|pushd|set-location|sl)$/i.test(tokens[0]) && tokens[1] && outside(dir, tokens[1])) {
      // Changing directory is harmless in itself, but what follows would act out there.
      if (MUTATING.test(cmd)) return 'lavora su una cartella fuori dal progetto';
      continue;
    }
    if (MUTATING.test(` ${part}`) && tokens.slice(1).some((t) => !t.startsWith('-') && outside(dir, t))) return 'modifica file fuori dalla cartella del progetto';
    // ffmpeg / ImageMagick / sips write to their last argument (or after -o / --out).
    if (/^(ffmpeg|magick|convert|sips|exiftool|cwebp|gifski|yt-dlp|curl|wget)$/i.test(tokens[0]?.split(/[\\/]/).pop() ?? '')) {
      const flagged = tokens.findIndex((t) => /^(-o|--out|--output|-O|--out-dir|-P)$/.test(t));
      const target = flagged >= 0 ? tokens[flagged + 1] : /^(ffmpeg|magick|convert)$/i.test(tokens[0]) ? tokens.at(-1) : undefined;
      if (target && outside(dir, target)) return 'scrive fuori dalla cartella del progetto';
    }
  }
  return null;
}
