import { app, nativeImage, type BrowserWindow } from 'electron';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createProject, projectDir } from './projects';
import { applyLayout, moveInto, promote } from './layout';
import { runLocalTool } from './local-tools';
import { advisorBrief, closeTurn, fitTurn, mcpToolNames, sandboxPathError, sandboxPaths, waitJobs, type ChatMessage, type ChatPart } from './vivid-engine';
import { systemPrompt } from './prompt';
import { turnBudget } from './turn-budget';
import { vividStdio } from './agent';

/**
 * Smoke test without the model (no credits, no keys): VDESK_SMOKE=<screenshot.png>.
 * Checks what differs between macOS and Windows: file tools, shell, paths in URLs,
 * thumbnails, "Definitivo", the bundled vivid-mcp, the file panel. Exit code 1 on failure.
 */
export async function smoke(win: BrowserWindow, shot: string) {
  const results: Array<{ step: string; ok: boolean; info?: string }> = [];
  const check = async (step: string, fn: () => Promise<string | boolean> | string | boolean) => {
    try { const r = await fn(); results.push({ step, ok: r !== false, info: typeof r === 'string' ? r.slice(0, 200) : undefined }); }
    catch (e) { results.push({ step, ok: false, info: e instanceof Error ? e.message : String(e) }); }
  };
  await new Promise((r) => win.webContents.once('did-finish-load', () => r(null)));
  const p = createProject('Prova àccenti & spazi');
  const dir = projectDir(p.slug);
  const signal = new AbortController().signal;
  const tool = async (name: string, args: Record<string, unknown>) => {
    const r = await runLocalTool(name, dir, args, signal);
    if (r.isError) throw new Error(`${name}: ${r.text}`);
    return r.text;
  };

  await check('layout', () => { applyLayout(dir, p.name); return existsSync(join(dir, '05-lavorazione', 'immagini')) && existsSync(join(dir, '04-previz', 'shots.js')); });
  await check('sandbox-paths', () => {
    const args = { images: ['/home/workdir/attachments/1796921728953_76973a2a.jpg', '/Users/x/real.jpg'], nested: { url: '/mnt/data/a.png' } };
    const bad = sandboxPaths(args);
    const hist: ChatMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'ciao\n\n<allegati>\n- /Users/x/ref 1.png\n</allegati>' }, { type: 'text', text: '(allegato: /Users/x/ref 1.png)' }] },
      { role: 'user', content: [{ type: 'text', text: '(immagine letta con read_file: 18.jpg)' }] },
    ];
    const msg = sandboxPathError(bad, hist, '/Users/x/proj');
    return bad.length === 2 && msg.includes('- /Users/x/ref 1.png') && msg.includes(`- ${join('/Users/x/proj', '18.jpg')}`) && !msg.includes('real.jpg');
  });
  await check('write_file', () => tool('write_file', { path: '01-brief/nota.md', content: 'ciao VIVID\nseconda riga\n' }));
  await check('edit_file', () => tool('edit_file', { path: '01-brief/nota.md', old_text: 'seconda', new_text: 'terza' }));
  await check('read_file', async () => (await tool('read_file', { path: '01-brief/nota.md' })).includes('terza riga'));
  await check('list_files', async () => (await tool('list_files', { pattern: '**/*.md' })).includes('01-brief/nota.md'));
  await check('search_files', async () => (await tool('search_files', { pattern: 'VIVID', glob: '**/*.md' })).includes('01-brief/nota.md:1'));
  await check('run_command', async () => (await tool('run_command', { command: 'echo vivid-ok' })).includes('vivid-ok'));
  await check('move_file', () => tool('move_file', { from: '01-brief/nota.md', to: '03-sorgenti/' }));

  const img = join(dir, '05-lavorazione', 'immagini', 'prova immagine.png');
  await check('png', () => {
    mkdirSync(join(dir, '05-lavorazione', 'immagini'), { recursive: true });
    const red = nativeImage.createFromDataURL('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGN4oGAARAwQCgAkDgTBbmg9sgAAAABJRU5ErkJggg==').resize({ width: 256, height: 256 });
    // A valid PNG: Windows' decoder refuses a bad checksum, macOS lets it through.
    if (red.isEmpty()) throw new Error('test PNG did not decode');
    writeFileSync(img, red.toPNG());
    return existsSync(img);
  });
  // Same encoding as the renderer (App.tsx: enc).
  const enc = (path: string) => path.replace(/\\/g, '/').replace(/^(?=[A-Za-z]:)/, '/').split('/').map((s, i) => (i === 1 && /^[A-Za-z]:$/.test(s) ? s : encodeURIComponent(s))).join('/');
  const status = (url: string) => win.webContents.executeJavaScript(`fetch(${JSON.stringify(url)}).then(async r => r.status + ' ' + (r.ok ? r.headers.get('content-type') : '') + ' ' + (r.ok ? '' : (await r.text()).slice(0, 200))).catch(e => 'ERR ' + e.message)`) as Promise<string>;
  await check('vdesk-file', async () => { const s = await status(`vdesk-file://local${enc(img)}`); if (!s.startsWith('200')) throw new Error(s); return s; });
  await check('vdesk-thumb', async () => { const s = await status(`vdesk-thumb://local${enc(img)}?s=128`); if (!s.startsWith('200')) throw new Error(s); return s; });
  await check('promote', () => { const to = promote(p, dir, img); return existsSync(to) && /06-definitivi[\\/]immagini/.test(to) ? to : false; });
  await check('move guards', () => {
    const throws = (fn: () => unknown) => { try { fn(); return false; } catch { return true; } };
    if (!throws(() => moveInto(p, dir, join(dir, '04-previz'), join(dir, '04-previz')))) return false;
    if (!throws(() => moveInto(p, dir, img, app.getPath('temp')))) return false;
    return 'into itself and outside refused';
  });
  // The Red-Skel turn (04/12): five photos read with read_file plus long tool output went past
  // the 900k characters /api/ai/chat accepts. fitTurn must bring it under, keeping the newest photo.
  // progetto-04-dic-3 (04/12): 40k-character tool schemas and old tool output rode on every
  // step of a long turn; they shrink, the last KEEP_STEPS results stay whole.
  await check('fit turn', () => {
    const photo = (n: number): ChatMessage => ({ role: 'user', content: [{ type: 'text', text: `(immagine letta con read_file: st_${n}.jpg)` }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${String(n % 10).repeat(190_000)}` } }] });
    const h: ChatMessage[] = [{ role: 'user', content: 'fai un video' }];
    h.push({ role: 'assistant', content: '', toolCalls: [{ id: 's1', name: 'vivid_tool_schema', arguments: { name: 'vivid_edit_timeline' } }] }, { role: 'tool', toolCallId: 's1', content: `{"name":"vivid_edit_timeline","description":"${'d'.repeat(40_000)}"}` });
    for (let i = 0; i < 5; i++) h.push({ role: 'assistant', content: '', toolCalls: [{ id: `c${i}`, name: 'read_file', arguments: {} }] }, { role: 'tool', toolCallId: `c${i}`, content: 'ok' }, photo(i));
    for (let i = 0; i < 6; i++) h.push({ role: 'assistant', content: '', toolCalls: [{ id: `t${i}`, name: 'vivid_edit_timeline', arguments: {} }] }, { role: 'tool', toolCallId: `t${i}`, content: "abcdef"[i].repeat(20_000) });
    const before = JSON.stringify(h).length;
    const after = fitTurn(h);
    const json = JSON.stringify(after);
    const size = json.length;
    const newest = json.includes('4'.repeat(190_000));
    const schema = !json.includes('d'.repeat(40_000));
    const tools = [...'abcdef'].map((ch) => json.includes(ch.repeat(20_000)));
    const lastWhole = tools.slice(3).every(Boolean) && !tools.slice(0, 3).some(Boolean);
    // Stopped while vivid_generate_video waited for "Procedi": the call must get a result.
    const closed = closeTurn([...after, { role: 'assistant', content: '', toolCalls: [{ id: 'v1', name: 'vivid_generate_video', arguments: {} }] }], 'Errore: prova');
    const answered = closed.some((m) => m.role === 'tool' && m.toolCallId === 'v1');
    if (before < 900_000 || size > 750_000 || !newest || !schema || !lastWhole || !answered || closed.at(-1)?.role !== 'assistant') throw new Error(`before=${before} after=${size} newest=${newest} schema=${schema} tools=${tools}`);
    return `${before} → ${size} caratteri`;
  });
  // vivid_wait_jobs polls the status tools itself and answers once, when every job is done.
  await check('wait jobs', async () => {
    const seen: Record<string, number> = {};
    const status = async (tool: string, a: Record<string, unknown>) => {
      const id = String(a.jobId ?? a.renderJobId); seen[id] = (seen[id] ?? 0) + 1;
      const done = tool === 'vivid_render_status' ? seen[id] >= 2 : seen[id] >= 3;
      return JSON.stringify({ id, status: done ? (id === 'b' ? 'failed' : 'completed') : 'processing' });
    };
    const out = await waitJobs(status, { jobIds: ['a', 'b'], renderJobIds: ['r'] }, new AbortController().signal, 10);
    if (!out.startsWith('Tutti i job sono finiti') || seen.a !== 3 || seen.r !== 2 || !out.includes('"failed"')) throw new Error(out.slice(0, 200));
    const ac = new AbortController(); setTimeout(() => ac.abort(), 30);
    const stopped = await waitJobs(async () => '{"status":"processing"}', { jobIds: ['x'] }, ac.signal, 1000).then(() => false, () => true);
    if (!stopped) throw new Error('non si ferma con Interrompi');
    return `3 job, ${seen.a + seen.b + seen.r} controlli, 0 passaggi del modello`;
  });
  // The advisor reads the conversation as text, the 2 latest photos and the question; the prompt offers it only with an advisor.
  await check('advisor', async () => {
    const img = (n: string): ChatPart => ({ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${n}` } });
    const h: ChatMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'brief' }, img('A')] },
      { role: 'assistant', content: '', toolCalls: [{ id: 't', name: 'read_file', arguments: { path: 'x.jpg' } }] },
      { role: 'tool', toolCallId: 't', content: 'z'.repeat(70_000) },
      { role: 'user', content: [{ type: 'text', text: '(immagine letta con read_file: x.jpg)' }, img('B'), img('C')] },
    ];
    const b = advisorBrief(h, 'quale scatto?');
    const parts = b[1].content as ChatPart[];
    const imgs = parts.filter((p) => p.type === 'image_url').map((p) => (p as { image_url: { url: string } }).image_url.url.slice(-1));
    const text = (parts[0] as { text: string }).text;
    if (imgs.join('') !== 'BC' || !text.endsWith('quale scatto?') || text.length > 62_000 || !text.includes('read_file')) throw new Error(`imgs=${imgs} len=${text.length}`);
    if (!systemPrompt('vivid', true).includes('vivid_ask_advisor') || systemPrompt('vivid', false).includes('vivid_ask_advisor')) throw new Error('prompt');
    return `${text.length} caratteri + ${imgs.length} foto`;
  });
  // Credit cap: asks once past the cap; yes grants another cap, no stops without asking again.
  await check('turn-budget', async () => {
    let bal = 100; const asked: string[] = []; let answer = true;
    const n = () => asked.length;
    const b = turnBudget(20, async (_t, _i, reason) => { asked.push(reason); return answer; }, async () => bal);
    bal = 85; if (!(await b.check()) || n()) throw new Error('asked under the cap');
    bal = 79; if (!(await b.check()) || n() !== 1) throw new Error('no ask past the cap');
    bal = 70; if (!(await b.check()) || n() !== 1) throw new Error('asked again inside the new cap');
    bal = 58; answer = false; if ((await b.check()) || n() !== 2) throw new Error('did not stop');
    bal = 50; if ((await b.check()) || n() !== 2 || !b.stopped) throw new Error('asked after a no');
    const off = turnBudget(0, async () => { throw new Error('asked with cap 0'); }, async () => 0);
    if (!(await off.check())) throw new Error('cap 0 blocked');
    return asked.join(' | ');
  });
  writeFileSync(join(dir, 'sposta-me.txt'), 'x');
  // Listing tools needs no account, but vivid-mcp refuses to start without a key (CI has none).
  process.env.VIVID_API_KEY ??= 'vk_smoke';
  await check('vivid-mcp', async () => { const names = await mcpToolNames(vividStdio()); if (names.length < 20) throw new Error(`solo ${names.length} tool`); return `${names.length} tool`; });

  await win.webContents.executeJavaScript(`localStorage.setItem('lastProject', ${JSON.stringify(p.slug)}); localStorage.setItem('fileView', 'grid'); location.reload()`);
  await new Promise((r) => setTimeout(r, 2500));
  // A long chat must scroll inside .scroll, not grow the window's grid row past the viewport.
  // Offline editing (spike): the web editor exports with WebCodecs (avc1.640028 + AAC-LC, like render.ts).
  // 10 s of 1080p30 drawn on a canvas and encoded here, in the app's own Chromium: no ffmpeg, no network.
  await check('webcodecs', async () => {
    const r = await win.webContents.executeJavaScript(`(async () => {
      if (typeof VideoEncoder === 'undefined' || typeof AudioEncoder === 'undefined') return { ok: false, info: 'WebCodecs assente' };
      const W = 1920, H = 1080, FPS = 30, N = 300;
      const vcfg = { codec: 'avc1.640028', width: W, height: H, bitrate: 8_000_000, framerate: FPS, avc: { format: 'avc' } };
      const sup = await VideoEncoder.isConfigSupported(vcfg);
      if (!sup.supported) return { ok: false, info: 'avc1.640028 1080p non supportato' };
      let vbytes = 0, vchunks = 0, verr = '';
      const ve = new VideoEncoder({ output: (c) => { vchunks++; vbytes += c.byteLength; }, error: (e) => { verr = e.message; } });
      ve.configure(vcfg);
      const cv = new OffscreenCanvas(W, H); const g = cv.getContext('2d');
      const t0 = performance.now();
      for (let i = 0; i < N; i++) {
        g.fillStyle = 'hsl(' + (i * 3) + ' 60% 40%)'; g.fillRect(0, 0, W, H);
        g.fillStyle = '#fff'; g.font = '900 220px sans-serif'; g.fillText(String(i), 200 + i * 3, 600);
        const f = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / FPS) });
        while (ve.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 1));
        ve.encode(f, { keyFrame: i % 60 === 0 }); f.close();
      }
      await ve.flush(); ve.close();
      const vms = performance.now() - t0;
      const acfg = { codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 192000 };
      const asup = await AudioEncoder.isConfigSupported(acfg);
      let achunks = 0, aerr = '';
      if (asup.supported) {
        const ae = new AudioEncoder({ output: () => { achunks++; }, error: (e) => { aerr = e.message; } });
        ae.configure(acfg);
        const frames = 48000 * 10, block = 4800, data = new Float32Array(block * 2);
        for (let off = 0; off < frames; off += block) {
          for (let k = 0; k < block; k++) { const v = Math.sin(2 * Math.PI * 440 * (off + k) / 48000) * .2; data[k] = v; data[block + k] = v; }
          ae.encode(new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: block, numberOfChannels: 2, timestamp: Math.round(off * 1e6 / 48000), data }));
        }
        await ae.flush(); ae.close();
      }
      const ok = !verr && vchunks === N && asup.supported && !aerr && achunks > 0;
      return { ok, info: 'H.264 1080p: ' + vchunks + ' frame in ' + Math.round(vms) + ' ms (' + (N / (vms / 1000)).toFixed(0) + ' fps, ' + Math.round(vbytes / 1024) + ' KB)' + (verr ? ' ERR ' + verr : '') + ' | AAC: ' + (asup.supported ? achunks + ' chunk' : 'non supportato') + (aerr ? ' ERR ' + aerr : '') };
    })()`) as { ok: boolean; info: string };
    if (!r.ok) throw new Error(r.info);
    return r.info;
  });
  await check('chat scroll', async () => {
    const r = await win.webContents.executeJavaScript(`(() => {
      const s = document.querySelector('.scroll'); if (!s) return 'FAIL no .scroll';
      const pad = document.createElement('div'); pad.style.height = '5000px'; s.appendChild(pad);
      s.style.scrollBehavior = 'auto'; s.scrollTop = 1000;
      const out = 'ch=' + s.clientHeight + ' sh=' + s.scrollHeight + ' top=' + s.scrollTop + ' vh=' + innerHeight;
      const ok = s.clientHeight < innerHeight && s.scrollTop > 0;
      pad.remove(); s.style.scrollBehavior = '';
      return (ok ? 'ok ' : 'FAIL ') + out;
    })()`) as string;
    if (!r.startsWith('ok')) throw new Error(r);
    return r;
  });
  await win.webContents.executeJavaScript(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'File')?.click()`).catch(() => {});
  await new Promise((r) => setTimeout(r, 1500));
  await check('file panel', async () => {
    const n = await win.webContents.executeJavaScript(`[...document.querySelectorAll('.ftile')].filter((e) => e.offsetParent !== null).length`) as number;
    return n >= 7 ? `${n} riquadri` : false;
  });
  await check('drag into folder', async () => {
    const r = await win.webContents.executeJavaScript(`(() => {
      const src = [...document.querySelectorAll('.ftile.ffile')].find((t) => t.textContent.includes('sposta-me.txt'));
      const dst = [...document.querySelectorAll('.ftile.fdir')].find((t) => t.textContent.includes('02-brand-kit'));
      if (!src || !dst) return 'FAIL tiles missing ' + !!src + ' ' + !!dst;
      const dt = new DataTransfer();
      src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
      dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
      return document.querySelector('.dropzone') ? 'FAIL chat dropzone shown' : 'ok';
    })()`) as string;
    if (!r.startsWith('ok')) throw new Error(r);
    await new Promise((res) => setTimeout(res, 800));
    return existsSync(join(dir, '02-brand-kit', 'sposta-me.txt')) && !existsSync(join(dir, 'sposta-me.txt')) ? 'moved' : false;
  });
  await check('screenshot', async () => { writeFileSync(shot, (await win.webContents.capturePage()).toPNG()); return shot; });

  const failed = results.filter((r) => !r.ok);
  const report = JSON.stringify({ platform: process.platform, arch: process.arch, results }, null, 2);
  // Also on disk: a Windows GUI app's stdout may not reach the terminal that launched it.
  writeFileSync(`${shot}.json`, report);
  console.log(report);
  console.log(failed.length ? `SMOKE FAILED: ${failed.map((f) => f.step).join(', ')}` : 'SMOKE OK');
  app.exit(failed.length ? 1 : 0);
}
