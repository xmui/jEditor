#!/usr/bin/env node
// Tests for the Mac app (mac/): the real Electron app, its bridge and the
// UI together, on folders on disk. Electron runs the same on Linux, so
// these run there too (under xvfb-run); what only macOS has (Finder, the
// built .app) is covered by the smoke test on the Mac runner.
//
//   (cd mac && npm ci) && node test/mac.test.js

const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { _electron: electron } = require('playwright-core');
const { QUIET_FIRST_OPEN, floatingBoxes, overTopBar } = require('./page-helpers.js');
const { CONFORMANCE, EXPECTED, KNOWN } = require('./handles-conformance.js');
// JEDITOR_HOST_HANDLES=1: the whole suite with the app's own folder handles
// (mac/handles.js), not Chromium's (docs/plans/lighter-desktop.md, step 1)
const HOST_HANDLES = process.env.JEDITOR_HOST_HANDLES === '1';

const ROOT = path.join(__dirname, '..');
const MAC = path.join(ROOT, 'mac');
const ELECTRON = require(path.join(MAC, 'node_modules', 'electron'));

let passed = 0, failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok    ${name}`); }
    else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// A small JPEG, any color (baseline, no EXIF)
const JPEG = Buffer.from(
    '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAQABgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwCjRRRXz59kFFFFAH//2Q==',
    'base64');

// A plain PNG, w×h, one color (for a picture big enough to put text on)
function makePng(w, h, [r, g, b]) {
    const zlib = require('zlib');
    const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = crcTable[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (kind, data) => { const len = Buffer.alloc(4), body = Buffer.concat([Buffer.from(kind, 'latin1'), data]), sum = Buffer.alloc(4); len.writeUInt32BE(data.length); sum.writeUInt32BE(crc(body)); return Buffer.concat([len, body, sum]); };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    const row = Buffer.alloc(1 + w * 3);
    for (let x = 0; x < w; x++) { row[1 + x * 3] = r; row[2 + x * 3] = g; row[3 + x * 3] = b; }
    const raw = Buffer.concat(Array.from({ length: h }, () => row));
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function makeOrder(dir, name, n = 3) {
    const order = path.join(dir, name);
    fs.mkdirSync(path.join(order, 'Ceremony'), { recursive: true });
    for (let i = 1; i <= n; i++) fs.writeFileSync(path.join(order, `photo${i}.jpg`), JPEG);
    fs.writeFileSync(path.join(order, 'Ceremony', 'c1.jpg'), JPEG);
    return order;
}

// Releases, as GitHub's API gives them, from a server here (JEDITOR_RELEASES)
const releases = { latest: null, all: null, files: {} };
const releaseServer = http.createServer((req, res) => {
    if (req.url === '/latest') {
        if (!releases.latest) { res.writeHead(404); return res.end(); }
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(releases.latest));
    }
    if (req.url === '/all') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify(releases.all || (releases.latest ? [releases.latest] : [])));
    }
    const f = releases.files[req.url];
    if (!f) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-length': f.length });
    // In pieces, a moment apart, as over a network: sent whole, a fast
    // machine can take it in one chunk, and there's no progress to see
    const PIECE = 256 * 1024;
    let at = 0;
    const next = () => {
        if (at >= f.length) return res.end();
        res.write(f.subarray(at, at + PIECE));
        at += PIECE;
        setTimeout(next, 2);
    };
    next();
});

async function launch(profile, args = [], env = {}) {
    const app = await electron.launch({
        executablePath: ELECTRON,
        args: [MAC, '--no-sandbox', '--user-data', profile, ...args],
        // The Mac app unless a test asks for Linux's (they all run on Linux too)
        env: { ...process.env, JEDITOR_PLATFORM: 'mac', JEDITOR_SKIP_PERMISSIONS: '1', JEDITOR_RELEASES: `http://127.0.0.1:${releaseServer.address().port}/latest`, JEDITOR_RELEASES_ALL: `http://127.0.0.1:${releaseServer.address().port}/all`, ...env }
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.waitForFunction(() => typeof app !== 'undefined' && app.elements && window.JEditorNative);
    await page.evaluate(QUIET_FIRST_OPEN);
    // (the page read its settings before that: Keep edits off now too)
    await page.evaluate(() => { try { if (JSON.parse(localStorage.getItem('jeditor.ui') || '{}').keepEdits === false) app.uiPrefs.keepEdits = false; } catch (e) { /* no storage */ } });
    // Themes are paused, under Settings → Experimental (off to start with):
    // on here, for the tests that use one (a test of it being off sets it)
    await page.evaluate(() => { if (!Experiments.on('themes')) Experiments.set('themes', true); });
    return { app, page, errors };
}

// A PNG (a screenshot) → { width, height, px(x, y) → [r, g, b] }
function readPng(buf) {
    const zlib = require('zlib');
    let pos = 8, width = 0, height = 0, type = 0;
    const idat = [];
    while (pos < buf.length) {
        const len = buf.readUInt32BE(pos), kind = buf.toString('latin1', pos + 4, pos + 8), data = buf.subarray(pos + 8, pos + 8 + len);
        if (kind === 'IHDR') { width = data.readUInt32BE(0); height = data.readUInt32BE(4); type = data[9]; }
        if (kind === 'IDAT') idat.push(data);
        pos += 12 + len;
    }
    const bpp = type === 6 ? 4 : 3, stride = width * bpp;
    const raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(stride * height);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        for (let x = 0; x < stride; x++) {
            const a = x >= bpp ? out[y * stride + x - bpp] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= bpp && y ? out[(y - 1) * stride + x - bpp] : 0;
            const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
            const pred = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? (pa <= pb && pa <= pc ? a : pb <= pc ? b : c) : 0;
            out[y * stride + x] = (row[x] + pred) & 255;
        }
    }
    return { width, height, px: (x, y) => [0, 1, 2].map(i => out[y * stride + x * bpp + i]) };
}

// WCAG contrast of two sRGB colors
const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };

const loaded = (page, n) => page.waitForFunction((n) => !app.isLoading && app.files.length === n, n, { timeout: 20000 });

// A prompt nobody answers would wait for ever: fail instead
setTimeout(() => { console.log('  FAIL  timed out (a permission prompt, or a folder that never opened?)'); process.exit(1); }, 900000).unref(); // (the mode chip's cases, every size, look and theme, take a while: each waits for the sidebar's slide)

(async () => {
    await new Promise(r => releaseServer.listen(0, '127.0.0.1', r));
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-mac-'));
    const profile = path.join(tmp, 'profile');
    const smith = makeOrder(tmp, 'Smith Order');
    const jones = makeOrder(tmp, 'Jones', 2);

    console.log('mac: a folder given on the command line');
    {
        const { app, page, errors } = await launch(profile, [smith]);
        await loaded(page, 4);
        const r = await page.evaluate(async () => ({
            platform: Host.platform(),
            badge: document.querySelector('#app-title .app-version').textContent,
            get: document.getElementById('start-get').classList.contains('hidden'),
            scan: getComputedStyle(document.getElementById('btn-scan')).display,
            path: await JEditorNative.folderPath(app.dirHandle),
            perm: await app.dirHandle.queryPermission({ mode: 'readwrite' }),
            files: app.files.map(f => f.relPath || f.name).sort().join()
        }));
        check('opens it, every photo listed', r.files === 'Ceremony/c1.jpg,photo1.jpg,photo2.jpg,photo3.jpg', r.files);
        check('the Mac app, with Mac features only', r.platform === 'mac' && r.scan === 'none', JSON.stringify(r));
        check('its start screen says so ("Mac · version"), with no download offered', r.badge === `Mac · ${require('../package.json').version}` && r.get, JSON.stringify(r));
        check('it knows the folder\'s path, and may edit it without asking', r.path === smith && r.perm === 'granted', JSON.stringify([r.path, r.perm]));

        // Edits go to disk; the project's data stays out of the folder
        const e = await page.evaluate(async () => {
            const f = app.files.find(x => x.name === 'photo1.jpg');
            await app.rotateImage(f, 90);
            if (f._rotationQueue) await f._rotationQueue;
            Flags.apply('star', [f]);
            await Flags.save();
            const victim = app.files.find(x => x.name === 'photo2.jpg');
            await app.moveToTrash([victim]);
            const toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
            return { toast };
        });
        const rotated = !fs.readFileSync(path.join(smith, 'photo1.jpg')).equals(JPEG);
        check('a turn is saved into the photo on disk', rotated);
        check('deleting takes it out of the folder, into jEditor\'s trash', !fs.existsSync(path.join(smith, 'photo2.jpg')) && /jEditor's trash/.test(e.toast), e.toast);
        await page.evaluate(() => app.undo());
        check('... and Ctrl+Z puts it back', fs.existsSync(path.join(smith, 'photo2.jpg')));
        check('no .jeditor folder in the project', !fs.existsSync(path.join(smith, '.jeditor')), fs.readdirSync(smith).join());
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log(`mac: folder handles, ${HOST_HANDLES ? 'the app\'s own (handles.js)' : 'Chromium\'s'}`);
    {
        // The file operations the page does, on a folder on disk: Chromium's
        // own handles give what test/handles-conformance.js records, and
        // the app's own (JEDITOR_HOST_HANDLES=1) the same
        const dir = fs.mkdtempSync(path.join(tmp, 'conformance-'));
        const { app, page, errors } = await launch(path.join(tmp, 'profile-conformance'));
        const r = await page.evaluate(`(async () => { const root = await JEditorNative.folderHandle(${JSON.stringify(dir)}); const r = await (${CONFORMANCE})(root); r.ours = !!(window.HostHandles && HostHandles.isOurs(root)); return r; })()`);
        const want = (k) => (HOST_HANDLES && k in KNOWN ? KNOWN[k] : EXPECTED[k]);
        const diff = Object.keys(EXPECTED).filter(k => r[k] !== want(k));
        check(HOST_HANDLES ? 'the app makes the handles (the switch is on)' : 'Chromium makes the handles (the switch is off)', r.ours === HOST_HANDLES);
        check(`every file operation gives what Chromium's own handles do (${Object.keys(EXPECTED).length})`, diff.length === 0,
            diff.map(k => `${k}: wanted ${JSON.stringify(want(k))}, got ${JSON.stringify(r[k])}`).join('; '));
        check('nothing left in the folder', fs.readdirSync(dir).length === 0, fs.readdirSync(dir).join());
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: opening again another day');
    {
        const { app, page, errors } = await launch(profile);
        const r = await page.evaluate(async () => {
            await Recents.render();
            const names = [...document.querySelectorAll('#recent-list .recent-name')].map(n => n.textContent);
            const rec = (await Recents.list()).find(x => x.name === 'Smith Order');
            const perm = rec && await rec.handle.queryPermission({ mode: 'readwrite' });
            if (rec) await Recents.open(rec);
            const until = Date.now() + 15000;
            while ((app.isLoading || !app.files.length) && Date.now() < until) await new Promise(res => setTimeout(res, 50));
            const f = app.files.find(x => x.name === 'photo1.jpg');
            return { names, perm, files: app.files.length, star: !!(f && Flags.get(f) && Flags.get(f).star), path: await JEditorNative.folderPath(app.dirHandle) };
        });
        check('the folder is under Recent', r.names.includes('Smith Order'), r.names.join());
        check('it opens from there without asking for permission', r.perm === 'granted' && r.files === 4, JSON.stringify(r));
        check('its flags are still there (kept by the app)', r.star);
        check('its path is still known', r.path === smith, r.path);

        // Open folder…: the Mac's own picker (answered here)
        await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, jones);
        await page.evaluate(() => app.browseFolder());
        await loaded(page, 3);
        const picked = await page.evaluate(async () => ({ name: app.dirHandle.name, path: await JEditorNative.folderPath(app.dirHandle) }));
        check('Open folder uses the Mac\'s picker and opens what was picked', picked.name === 'Jones' && picked.path === jones, JSON.stringify(picked));
        await app.evaluate(({ dialog }) => { dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] }); });
        const cancelled = await page.evaluate(() => showDirectoryPicker().then(() => 'opened', e => e.name));
        check('... and canceling it is an AbortError, as in a browser', cancelled === 'AbortError', cancelled);

        // A project from the stored list, by its path
        const byPath = await page.evaluate(async (p) => {
            const ok = await JEditorNative.openPath(p);
            return { ok, name: app.dirHandle.name, exists: await JEditorNative.exists([p, p + '-gone']) };
        }, smith);
        check('a folder opens by its path', byPath.ok && byPath.name === 'Smith Order' && byPath.exists.join() === 'true,false', JSON.stringify(byPath));

        // A subfolder of a known folder: its path from there
        const sub = await page.evaluate(async () => JEditorNative.folderPath(await app.dirHandle.getDirectoryHandle('Ceremony')));
        check('a folder inside a known one has its path too', sub === path.join(smith, 'Ceremony'), sub);
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    // The owner's friend's fresh Mac (beta, 26 November): every open said
    // "The folder didn't arrive". The app's drop of the folder never came;
    // JEDITOR_MINT_FAIL makes it never come here, and the page falls back
    // on the app's own handles (bridge.js: handleFor), and keeps them
    console.log('mac: a fresh Mac where the folder doesn\'t arrive');
    {
        const fresh = path.join(tmp, 'profile-fresh');
        const desk = makeOrder(path.join(tmp, 'FreshHome', 'Desktop'), 'Birthday', 2);
        const other = makeOrder(tmp, 'Elsewhere', 1);
        const first = await launch(fresh, [], { JEDITOR_MINT_FAIL: '1' });
        const open = async (page, how, arg) => {
            const t = Date.now();
            if (how === 'path') await page.evaluate((p) => JEditorNative.openPath(p), arg);
            else await page.evaluate(() => app.browseFolder());
            await page.waitForFunction(() => !app.isLoading && app.files.length > 0 && !!app.dirHandle, null, { timeout: 20000 }).catch(() => { });
            return page.evaluate(async (ms) => ({
                name: app.dirHandle && app.dirHandle.name, n: app.files.length, ours: HostHandles.isOurs(app.dirHandle),
                path: app.dirHandle && await JEditorNative.folderPath(app.dirHandle), kept: localStorage.getItem('jeditor.hostHandles'),
                home: !document.getElementById('drop-zone').classList.contains('hidden'),
                alerts: [...document.querySelectorAll('#ui-dialog:not(.hidden) #uid-title')].map(t => t.textContent).join(), ms
            }), Date.now() - t);
        };
        const a = await open(first.page, 'path', desk);
        // Kept for later starts; with the app's own handles on already
        // (JEDITOR_HOST_HANDLES, CI's second run) there's nothing to keep
        const keeps = process.env.JEDITOR_HOST_HANDLES === '1' ? null : '1';
        check('a fresh Mac, the drop never coming: the folder opens anyway, with the app\'s own handle', a.name === 'Birthday' && a.n === 3 && a.ours && a.path === desk && !a.home && !a.alerts && a.kept === keeps, JSON.stringify(a));
        // Writing works through it: a turn saved into the photo on disk
        const before = fs.readFileSync(path.join(desk, 'photo1.jpg'));
        await first.page.evaluate(async () => {
            const f = app.files.find(x => x.name === 'photo1.jpg');
            await app.rotateImage(f, 90);
            for (let i = 0; i < 50 && (f.isBusy || f._rotationQueue || f.savingRotation); i++) await new Promise(r => setTimeout(r, 100));
        });
        check('... and a turn is saved into the photo on disk through it', !fs.readFileSync(path.join(desk, 'photo1.jpg')).equals(before));
        // The next one: no waiting for a drop again
        const b = await open(first.page, 'path', other);
        check('... the next folder opens at once, the same way', b.name === 'Elsewhere' && b.n === 2 && b.ours && b.ms < 4000, JSON.stringify(b));
        // Open a folder… (the Mac's picker, answered here)
        await first.app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, desk);
        const c = await open(first.page, 'picker');
        check('... and from Open a folder (the Mac\'s picker)', c.name === 'Birthday' && c.n === 3 && c.ours, JSON.stringify(c));
        // A folder macOS won't let it read (after an update in place, the app
        // is new to macOS's privacy settings): said plainly, with where to
        // allow it, not a drop that never comes (as root, everything reads)
        if (!(process.getuid && process.getuid() === 0)) {
            const shut = makeOrder(tmp, 'Not allowed', 1);
            fs.chmodSync(shut, 0o000);
            const d = await first.page.evaluate(async (p) => {
                let said = null;
                const was = UI.alert;
                UI.alert = async (o) => { said = o.message; };
                const t = Date.now();
                await JEditorNative.openPath(p);
                for (let i = 0; i < 100 && !said; i++) await new Promise(r => setTimeout(r, 50));
                UI.alert = was;
                return { said, ms: Date.now() - t };
            }, shut);
            fs.chmodSync(shut, 0o755);
            check('a folder it may not read says so, and where to allow it, at once', /isn't letting jEditor see what's in “Not allowed”.*Privacy & Security/.test(d.said || '') && d.ms < 4000, JSON.stringify(d));
        }
        check('... no JS errors', first.errors.length === 0, first.errors.join('; '));
        await first.app.close();
        // Started again: the app's own handles from the start, and Recent opens
        const again = await launch(fresh, [], { JEDITOR_MINT_FAIL: '1' });
        const r = await again.page.evaluate(async () => {
            const t = Date.now();
            const rec = (await Recents.list()).find(x => x.name === 'Elsewhere');
            if (rec) await Recents.open(rec);
            for (let i = 0; i < 200 && (app.isLoading || !app.files.length); i++) await new Promise(res => setTimeout(res, 50));
            return { rec: !!rec, name: app.dirHandle && app.dirHandle.name, n: app.files.length, ours: HostHandles.isOurs(app.dirHandle), ms: Date.now() - t };
        });
        check('... started again, Recent opens it at once with the app\'s own handle', r.rec && r.name === 'Elsewhere' && r.n === 2 && r.ours && r.ms < 4000, JSON.stringify(r));
        check('... no JS errors', again.errors.length === 0, again.errors.join('; '));
        await again.app.close();
    }

    console.log('mac: a theme\'s menus in the Mac\'s menu bar');
    {
        const { app, page, errors } = await launch(profile, [smith]);
        await loaded(page, 4);
        const bar = () => app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.map(m => ({
            label: m.label, role: m.role,
            items: m.submenu ? m.submenu.items.filter(i => i.type !== 'separator').map(i => ({ label: i.label, role: i.role, key: i.accelerator || '', reg: i.registerAccelerator, on: i.enabled })) : []
        })));
        const own = await bar();
        const choose = async (t) => { await page.evaluate((t) => { Themes.choose(t); }, t); await page.waitForTimeout(500); };
        await choose('snow/finder');
        const snow = await bar();
        const names = (b) => b.slice(1).map(m => m.label).join();
        const find = (b, menu, label) => (b.find(m => m.label === menu) || { items: [] }).items.find(i => i.label === label);
        const undo = find(snow, 'Edit', 'Undo');
        check('Snow Leopard: the menu bar has jEditor\'s commands, by iPhoto\'s menus', names(snow) === 'File,Edit,View,Photos,Window,Help' && !!find(snow, 'Photos', 'Rotate left') && !!find(snow, 'File', 'New Window'), names(snow));
        check('... each with its key, shown and left to the page (so letters still type)', !!undo && undo.key === 'CmdOrCtrl+Z' && undo.reg === false, JSON.stringify(undo));
        check('... and Cut, Copy and Paste for text fields', ['cut', 'copy', 'paste'].every(r => (snow.find(m => m.label === 'Edit') || { items: [] }).items.some(i => i.role === r)));
        // A command from the menu bar runs in the page: View → the other view
        const before = await page.evaluate(() => document.body.dataset.view);
        await app.evaluate(({ Menu }, other) => { const v = Menu.getApplicationMenu().items.find(m => m.label === 'View'); v.submenu.items.find(i => i.label === other).click(); }, before === 'single' ? 'Photos' : 'One photo');
        await page.waitForTimeout(500);
        const after = await page.evaluate(() => document.body.dataset.view);
        check('... and a command chosen there runs (View → Photos or One photo)', !!before && after !== before, `${before} → ${after}`);
        await choose('xp/royale');
        const xp = await bar();
        check('XP: its own menus in the Mac\'s menu bar too', names(xp) === 'File,Edit,View,Picture,Tools,Window,Help', names(xp));
        await choose('');
        const back = await bar();
        check('jEditor\'s own look: its own menus again (menubar.js), with every command', names(back) === names(own) && names(own) === 'File,Edit,View,Photo,Window,Help' && !!find(own, 'Photo', 'Rotate left') && !!find(own, 'File', 'New Window'), names(back));
        const open = find(own, 'File', 'Open folder…'), rotate = find(own, 'Photo', 'Rotate left');
        check('... Open folder is the app\'s own ⌘O; the rest have their keys, left to the page', !!open && open.key === 'CmdOrCtrl+O' && open.reg !== false && !!rotate && rotate.key === '[' && rotate.reg === false, JSON.stringify([open, rotate]));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: several windows');
    {
        const { app, page, errors } = await launch(profile, [smith]);
        await loaded(page, 4);
        const opened = app.waitForEvent('window');
        await page.evaluate((p) => Windows.newWindow(p), jones);
        const second = await opened;
        const errors2 = [];
        second.on('pageerror', e => errors2.push(e.message));
        await second.waitForFunction(() => typeof app !== 'undefined' && app.elements && !app.isLoading && app.files.length === 3, null, { timeout: 20000 });
        check('a new window opens the other project', await second.evaluate(() => app.dirHandle.name) === 'Jones');

        // Each sees the other's project, for Move to
        await second.waitForTimeout(800); // setState is sent a moment after loading
        const others = await page.evaluate(() => Windows.refreshOthers().then(o => o.map(w => [w.name, w.path, w.folders.join('|')])));
        check('the other window\'s project is listed, with its folders', others.length === 1 && others[0][0] === 'Jones' && others[0][1] === jones && others[0][2].includes('Ceremony'), JSON.stringify(others));

        // Moved into Jones from Smith's window; the name taken there gets (2)
        const moved = await page.evaluate(async (dest) => {
            const p = Windows.pathOf(app.files.find(f => f.name === 'photo2.jpg'));
            return Windows.send([p], dest, '', false, 'Jones');
        }, jones);
        check('a photo moves into the other project, under a free name', moved.length === 1 && moved[0].to === path.join(jones, 'photo2 (2).jpg') && !fs.existsSync(path.join(smith, 'photo2.jpg')) && fs.existsSync(path.join(jones, 'photo2 (2).jpg')), JSON.stringify(moved));
        await second.waitForFunction(() => app.files.some(f => f.name === 'photo2 (2).jpg'), null, { timeout: 10000 }).catch(() => { });
        check('... and the other window shows it', await second.evaluate(() => app.files.some(f => f.name === 'photo2 (2).jpg')));
        await page.evaluate(() => app.undo());
        check('Ctrl+Z moves it back', fs.existsSync(path.join(smith, 'photo2.jpg')) && !fs.existsSync(path.join(jones, 'photo2 (2).jpg')));
        // Redo (Ctrl+Shift+Z): moved over again, and Ctrl+Z takes it back again
        const redid = await page.evaluate(() => app.redo());
        const movedAgain = !fs.existsSync(path.join(smith, 'photo2.jpg')) && fs.existsSync(path.join(jones, 'photo2 (2).jpg'));
        await page.evaluate(() => app.undo());
        check('... Redo moves it over again, and Ctrl+Z back again', redid && movedAgain && fs.existsSync(path.join(smith, 'photo2.jpg')) && !fs.existsSync(path.join(jones, 'photo2 (2).jpg')), JSON.stringify([redid, movedAgain]));

        // Copied into Jones's Ceremony folder; undo removes the copy
        const copied = await page.evaluate(async (dest) => {
            const p = Windows.pathOf(app.files.find(f => f.name === 'photo1.jpg'));
            return Windows.send([p], dest, 'Ceremony', true, 'Jones');
        }, jones);
        const copyTo = path.join(jones, 'Ceremony', 'photo1.jpg');
        check('a photo is copied into a folder of the other project', copied[0] && copied[0].to === copyTo && fs.existsSync(copyTo) && fs.existsSync(path.join(smith, 'photo1.jpg')), JSON.stringify(copied));
        await page.evaluate(() => app.undo());
        check('Ctrl+Z removes the copy, the original stays', !fs.existsSync(copyTo) && fs.existsSync(path.join(smith, 'photo1.jpg')));

        // Split: side by side
        await page.evaluate(() => Windows.split());
        const bounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getBounds()).sort((a, b) => a.x - b.x));
        check('Split puts the two side by side, half each', bounds.length === 2 && bounds[0].width === bounds[1].width && bounds[1].x === bounds[0].x + bounds[0].width && bounds[0].y === bounds[1].y, JSON.stringify(bounds));

        // A folder already open: its window comes forward, no new one
        await page.evaluate((p) => Windows.newWindow(p), jones);
        await page.waitForTimeout(500);
        check('opening a folder that\'s open in a window doesn\'t open another', (await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)) === 2);
        check('no JS errors', errors.length === 0 && errors2.length === 0, errors.concat(errors2).join('; '));
        await app.close();
    }

    console.log('mac: the sidebar');
    {
        // Drives: a folder standing in for /Volumes (JEDITOR_VOLUMES)
        const volumes = path.join(tmp, 'Volumes');
        const backup = path.join(volumes, 'Backup');
        fs.mkdirSync(backup, { recursive: true });
        const projectsDir = path.join(tmp, 'Projects');
        fs.mkdirSync(projectsDir);
        const alpha = makeOrder(projectsDir, 'Alpha', 2);
        // Many photos, for stopping a copy part way
        const many = path.join(tmp, 'Many');
        fs.mkdirSync(many);
        for (let i = 0; i < 3000; i++) fs.writeFileSync(path.join(many, `p${i}.jpg`), JPEG);
        const { app, page, errors } = await launch(profile, [], { JEDITOR_VOLUMES: volumes });
        await app.evaluate(({ dialog }, p) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [p] }); }, projectsDir);
        const r = await page.evaluate(async (p) => {
            // All projects…, on the home page
            document.getElementById('home-all').click();
            const box = document.getElementById('start-places');
            const shown = getComputedStyle(box).display !== 'none' && box.getClientRects().length > 0;
            await Places.chooseFolder();
            const places = await JEditorNative.places();
            return {
                shown,
                drives: places.drives.map(d => [d.name, d.kind, d.total > 0 && d.free > 0]),
                heading: [...box.querySelectorAll('.sb-sec-btn')].map(t => t.textContent.trim()),
                projects: [...box.querySelectorAll('.sb-projects .fr-name')].map(n => n.textContent),
                counts: (await JEditorNative.countPhotos([p.alpha, p.smith, p.alpha + '-gone'])).counts,
                listing: await JEditorNative.listDir(p.alpha)
            };
        }, { alpha, smith });
        check('the sidebar is there on the start screen', r.shown);
        check('drives are listed, under Locations, with their room', JSON.stringify(r.drives) === '[["Backup","usb",true]]' && r.heading.includes('Locations') && !r.heading.includes('This PC'), JSON.stringify([r.drives, r.heading]));
        check('the projects folder (chosen with the Mac\'s picker) lists its projects', r.projects.includes('Alpha'), r.projects.join());
        check('photos are counted, in subfolders too; a folder gone is -1', r.counts.join() === '3,4,-1', r.counts.join());
        check('a folder\'s folders and photos', r.listing.photos === 2 && r.listing.folders.map(f => f.name).join() === 'Ceremony' && r.listing.parent === projectsDir, JSON.stringify(r.listing));

        // New project: a folder in the projects folder, opened
        await page.evaluate(async () => {
            UI.prompt = async () => 'Gamma';
            UI.choose = async () => 'ok'; // (which kind: a folder for photos)
            await Places.newProject();
            const until = Date.now() + 10000;
            while ((!app.dirHandle || app.dirHandle.name !== 'Gamma') && Date.now() < until) await new Promise(res => setTimeout(res, 50));
        });
        check('New project makes the folder and opens it', fs.existsSync(path.join(projectsDir, 'Gamma')) && await page.evaluate(() => app.dirHandle && app.dirHandle.name) === 'Gamma');

        // Rename: the folder on disk, and the data kept for it follows
        const renamed = await page.evaluate(async (p) => {
            await JEditorNative.openPath(p.alpha);
            Flags.apply('star', [app.files.find(f => f.name === 'photo1.jpg')]);
            await Flags.save();
            await app.closeFolder();
            const to = await JEditorNative.renameFolder(p.alpha, 'Alpha Smith');
            const all = await JEditorNative.dataDir();
            const names = [];
            for await (const [n] of all.entries()) names.push(n);
            const store = await all.getDirectoryHandle(FolderCache.storeName(to)).catch(() => null);
            const order = store && JSON.parse(await (await (await store.getFileHandle('order.json')).getFile()).text());
            const flags = store && JSON.parse(await (await (await store.getFileHandle('flags.json')).getFile()).text());
            return { to, oldStore: names.includes(FolderCache.storeName(p.alpha)), orderPath: order && order.path, star: !!(flags && flags.flags['photo1.jpg'] && flags.flags['photo1.jpg'].star) };
        }, { alpha });
        const alphaTo = path.join(projectsDir, 'Alpha Smith');
        check('Rename renames the folder on disk', renamed.to === alphaTo && fs.existsSync(alphaTo) && !fs.existsSync(alpha), renamed.to);
        check('... and its flags go with it', renamed.star && renamed.orderPath === alphaTo && !renamed.oldStore, JSON.stringify(renamed));

        // The sidebar's rename (in place: Places.renameFolder), on the disk:
        // Recents follow it, and Undo puts the old name back
        const beta = makeOrder(projectsDir, 'Beta', 1);
        // A desktop window: xvfb's screen is 640 wide, where the sidebar is over the grid, as on a phone
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
        const follow = await page.evaluate(async (p) => {
            const until = (ok) => new Promise(async (res) => { const end = Date.now() + 10000; while (!ok() && Date.now() < end) await new Promise(r => setTimeout(r, 50)); res(); });
            await JEditorNative.openPath(p.beta);
            await until(() => app.dirHandle && app.dirHandle.name === 'Beta');
            await JEditorNative.openPath(p.alphaTo);
            await until(() => app.dirHandle && app.dirHandle.name === 'Alpha Smith');
            await Recents.saving;
            const to = await Places.renameFolder(p.beta, 'Beta Jones');
            const list = await Recents.list();
            const paths = await Promise.all(list.map(r => JEditorNative.folderPath(r.handle)));
            const step = (app._undoStack || []).slice(-1)[0];
            // The docked sidebar: against the window's left edge, full height; the folder pill beside it
            app.setView('grid');
            if (!Folders.railOpen()) Folders.toggleRail();
            await new Promise(r => setTimeout(r, 300));
            // (the slide in, and the pill moving over, ended: on a slow Mac 300ms wasn't always enough)
            for (let i = 0; i < 40 && document.getAnimations().some(a => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity); i++) await new Promise(r => setTimeout(r, 50));
            const rail = document.getElementById('folder-rail').getBoundingClientRect();
            const bar = document.getElementById('folder-bar').getBoundingClientRect();
            // (with macOS 26's toolbar there's no folder pill: the toolbar has its controls)
            const native = document.documentElement.classList.contains('native-toolbar');
            const docked = { left: rail.left, top: rail.top, full: Math.round(rail.bottom) === innerHeight, beside: native ? !bar.width : bar.left >= rail.right, native };
            // Recents in the sidebar: Beta Jones, not the open one
            await Places.draw();
            const recents = [...document.querySelectorAll('#sb-places .sb-recent .fr-name')].map(n => n.textContent);
            await app.undo();
            const undone = await JEditorNative.folderPath(app.dirHandle).catch(() => null);
            // Redo: the new name again, and Ctrl+Z the old one again
            const redid = await app.redo();
            const redoneStep = (app._undoStack || []).slice(-1)[0];
            const redo = { redid, step: redoneStep && redoneStep.type };
            await app.undo();
            return { to, names: list.map(r => r.name), paths, step: step && step.type, docked, recents, redo, undone };
        }, { beta, alphaTo });
        const betaTo = path.join(projectsDir, 'Beta Jones');
        check('the sidebar\'s Rename: Recents follow it to its new name', follow.to === betaTo && follow.names.includes('Beta Jones') && !follow.names.includes('Beta') && follow.paths.includes(betaTo), JSON.stringify(follow));
        check('... and Undo puts the old name back on the disk', follow.step === 'project-rename' && fs.existsSync(beta) && !fs.existsSync(betaTo), JSON.stringify([follow.step, fs.existsSync(beta)]));
        check('... Redo gives it the new name again, and Ctrl+Z the old one again', follow.redo.redid && follow.redo.step === 'project-rename' && fs.existsSync(beta) && !fs.existsSync(betaTo), JSON.stringify(follow.redo));
        check('the sidebar is docked: the window\'s left edge, its full height, the folder pill beside it', follow.docked.left === 0 && follow.docked.top === 0 && follow.docked.full && follow.docked.beside, JSON.stringify(follow.docked));
        check('Recents lists the others opened, not the open project', follow.recents.includes('Beta Jones') && !follow.recents.includes('Alpha Smith'), JSON.stringify(follow.recents));

        // A whole folder onto the drive; again: a free name
        const copied = await page.evaluate(async (p) => {
            const seen = [];
            const a = await JEditorNative.copyFolder(p.jones, p.backup, (d, t) => seen.push([d, t]));
            const b = await JEditorNative.copyFolder(p.jones, p.backup, () => { });
            return { a, b, seen };
        }, { jones, backup });
        // (How far it's got: progress can come after the answer, and a small
        // copy may be over before any but the end is heard, so the end is
        // what must be said, and it never goes backwards)
        const ends = copied.seen.length > 0 && copied.seen[copied.seen.length - 1][0] === copied.seen[0][1] && copied.seen[0][1] > 0
            && copied.seen.every((x, i) => i === 0 || x[0] >= copied.seen[i - 1][0]);
        check('a folder is copied onto a drive, saying how far it\'s got', copied.a.to === path.join(backup, 'Jones') && fs.existsSync(path.join(backup, 'Jones', 'Ceremony', 'c1.jpg')) && ends, JSON.stringify(copied));
        check('... copied again, it gets a free name', copied.b.to === path.join(backup, 'Jones (2)'));
        const stopped = await page.evaluate(async (p) => {
            let job = null, asked = false;
            job = JEditorNative.copyFolder(p.many, p.backup, () => { if (!asked && job) { asked = true; JEditorNative.cancelCopy(job.copyId); } });
            return job;
        }, { many, backup });
        check('Stop ends a copy and leaves nothing half done', stopped.cancelled === true && !fs.existsSync(path.join(backup, 'Many')), JSON.stringify(stopped) + ' ' + fs.readdirSync(backup).join());
        // Onto several at once: one that isn't there fails alone; the others
        // have it all, each file as it was; Stop leaves nothing on any
        const several = await page.evaluate(async (p) => {
            const seen = [];
            const r = await JEditorNative.copyFolderTo(p.jones, [p.one, p.gone, p.two], (i, d, t) => seen.push([i, d, t]));
            let job = null, asked = false;
            job = JEditorNative.copyFolderTo(p.many, [p.one, p.two], () => { if (!asked && job) { asked = true; JEditorNative.cancelCopy(job.copyId); } });
            return { r, seen: [...new Set(seen.map(x => x[0]))].sort().join(), stopped: await job };
        }, { jones, many, one: fs.mkdtempSync(path.join(tmp, 'one-')), two: fs.mkdtempSync(path.join(tmp, 'two-')), gone: path.join(tmp, 'not-there') });
        const c1 = path.join('Ceremony', 'c1.jpg');
        const whole = (to) => !!to && fs.readFileSync(path.join(to, c1)).equals(fs.readFileSync(path.join(jones, c1))) && Math.abs(fs.statSync(path.join(to, c1)).mtimeMs - fs.statSync(path.join(jones, c1)).mtimeMs) < 2000;
        check('a folder onto several drives at once: one that fails is named, the others have it whole', several.r.length === 3 && whole(several.r[0].to) && /isn't there/.test(several.r[1].error) && whole(several.r[2].to) && several.seen === '0,2', JSON.stringify(several));
        check('... Stop leaves nothing half done on any', several.stopped.cancelled === true && !fs.existsSync(path.join(path.dirname(several.r[0].to), 'Many')) && !fs.existsSync(path.join(path.dirname(several.r[2].to), 'Many')), JSON.stringify(several.stopped));
        // A folder handle for a path: written into (a project's data put with its copy)
        const handled = await page.evaluate(async (p) => {
            const dir = await JEditorNative.folderHandle(p.to);
            const jd = await dir.getDirectoryHandle('.jeditor', { create: true });
            const w = await (await jd.getFileHandle('flags.json', { create: true })).createWritable();
            await w.write('{"flags":{}}');
            await w.close();
            const missing = await JEditorNative.folderHandle(p.to + '-nope').then(() => 'found', e => e.message);
            return { name: dir.name, missing };
        }, { to: copied.a.to });
        check('folderHandle: a handle for a folder by its path, to write into; none for one that isn\'t there', handled.name === 'Jones' && fs.existsSync(path.join(copied.a.to, '.jeditor', 'flags.json')) && /isn't there/.test(handled.missing), JSON.stringify(handled));

        // Eject: gone from the list
        const ejected = await page.evaluate(async (p) => {
            const r = await JEditorNative.eject(p.backup);
            const until = Date.now() + 5000;
            while (Places.drives && Places.drives.some(d => d.name === 'Backup') && Date.now() < until) await new Promise(res => setTimeout(res, 100));
            return { r, listed: (Places.drives || []).map(d => d.name) };
        }, { backup });
        check('Eject ejects the drive, and it leaves the list', ejected.r.ok && !ejected.listed.includes('Backup'), JSON.stringify(ejected));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: photo apps\' libraries are left out (a setting opens them)');
    {
        const pics = makeOrder(tmp, 'Pictures', 2); // 2 photos and Ceremony/c1.jpg
        for (const lib of ['Photos Library.photoslibrary/resources/derivatives', 'iPhoto Library.photolibrary/Thumbnails', 'Aperture.aplibrary/Previews', 'Catalog Previews.lrdata/0', 'Lightroom.lrlibrary/x']) {
            fs.mkdirSync(path.join(pics, lib), { recursive: true });
            fs.writeFileSync(path.join(pics, lib, 'thumb.jpg'), JPEG);
        }
        const { app, page, errors } = await launch(profile, [pics]);
        await loaded(page, 3);
        const r = await page.evaluate(async (pics) => {
            const out = { files: app.files.map(f => f.name).sort().join() };
            const listed = await JEditorNative.listDir(pics);
            out.listed = listed.folders.map(f => f.name).sort().join();
            out.counted = (await JEditorNative.countPhotos([pics])).counts[0];
            app.uiPrefs.openLibraries = true;
            await app.refreshFolder();
            for (let i = 0; i < 100 && app.files.length !== 8; i++) await new Promise(r => setTimeout(r, 100));
            out.opened = app.files.length;
            out.listedOn = (await JEditorNative.listDir(pics)).folders.length;
            out.countedOn = (await JEditorNative.countPhotos([pics])).counts[0];
            app.uiPrefs.openLibraries = false;
            out.setting = !!document.getElementById('cust-open-libraries');
            return out;
        }, pics);
        check('a folder with photo apps\' libraries in it: only your photos, not their previews', r.files === 'c1.jpg,photo1.jpg,photo2.jpg' && r.listed === 'Ceremony' && r.counted === 3, JSON.stringify(r));
        check('... Settings → Projects can open them as folders', r.setting && r.opened === 8 && r.listedOn === 6 && r.countedOn === 8, JSON.stringify(r));
        check('libraries: no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: a huge folder asks before it opens');
    {
        const big = makeOrder(tmp, 'Big order', 3); // 3 photos and Ceremony/c1.jpg
        const { app, page, errors } = await launch(profile, [big]);
        await loaded(page, 4);
        const r = await page.evaluate(async () => {
            const wait = (ms) => new Promise(r => setTimeout(r, ms));
            const shown = () => !document.getElementById('ui-dialog').classList.contains('hidden');
            const dir = app.dirHandle, out = {};
            app.renderCustomizePanel();
            out.setting = document.getElementById('cust-huge-folder').value;
            app.uiPrefs.hugeFolder = 3;
            // Cancel: not opened, back to the start screen
            let opening = app.openDirectory(dir, { scope: '' });
            for (let i = 0; i < 100 && !shown(); i++) await wait(50);
            out.message = document.getElementById('uid-text').textContent;
            out.buttons = ['uid-ok', 'uid-alt', 'uid-cancel'].map(id => document.getElementById(id).textContent).join('|');
            document.getElementById('uid-cancel').click();
            await opening;
            out.cancelled = !app.dirHandle && app.files.length === 0 && !app.elements.dropZone.classList.contains('hidden') && !app.isLoading;
            // Don't ask again: opened, and not asked from then on
            opening = app.openDirectory(dir, { scope: '' });
            for (let i = 0; i < 100 && !shown(); i++) await wait(50);
            document.getElementById('uid-alt').click();
            await opening;
            out.opened = app.files.length;
            out.after = app.uiPrefs.hugeFolder;
            app.uiPrefs.hugeFolder = 2000;
            return out;
        });
        check('a folder of more photos than Settings → Projects says asks first: Open, Don\'t ask again, Cancel', r.setting === '2000' && /This folder has 4 photos\. Opening it may take a while\. Open it anyway\?/.test(r.message) && r.buttons === 'Open|Don\'t ask again|Cancel', JSON.stringify(r));
        check('... Cancel doesn\'t open it; Don\'t ask again opens it and stops asking', r.cancelled && r.opened === 4 && r.after === 0, JSON.stringify(r));
        check('huge folder: no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: closing in Adjust or Paint (holdClose)');
    {
        const { app, page, errors } = await launch(profile);
        await page.waitForTimeout(500); // the page's ready
        await page.evaluate(() => {
            window.__asked = 0;
            window.__answer = false;
            JEditorNative.holdClose(async () => { window.__asked++; return window.__answer; });
        });
        await page.waitForTimeout(300);
        const count = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
        // The page says no: the window stays
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
        await page.waitForFunction(() => window.__asked === 1, null, { timeout: 5000 }).catch(() => { });
        await page.waitForTimeout(500);
        const stayed = await page.evaluate(() => window.__asked) === 1 && await count() === 1;
        check('closing while held asks the page; its no keeps the window open', stayed);
        check('holdClose: no JS errors', errors.length === 0, errors.join('; '));
        // Yes: closed. On Linux, with the last window, jEditor quits; a Mac
        // keeps running with no window, as Mac apps do
        const exited = new Promise(res => app.process().once('exit', () => res(true)));
        await page.evaluate(() => { window.__answer = true; });
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
        const gone = async () => {
            for (let i = 0; i < 80; i++) {
                try { if (await count() === 0) return true; } catch (e) { return true; } // quit
                await new Promise(res => setTimeout(res, 100));
            }
            return false;
        };
        const closed = await Promise.race([exited, gone()]);
        check('... its yes closes it', closed);
        await app.close().catch(() => { });
    }

    console.log('mac: Reload (⌘R, View → Reload), asking first if something isn\'t kept');
    {
        const { app, page, errors } = await launch(profile);
        await page.waitForFunction(() => typeof Modes !== 'undefined' && typeof UI !== 'undefined', null, { timeout: 15000 });
        const item = await app.evaluate(({ Menu }) => {
            const view = Menu.getApplicationMenu().items.find(i => i.label === 'View');
            const r = view && view.submenu.items.find(i => i.label === 'Reload');
            return r ? { accelerator: r.accelerator } : null;
        });
        check('View → Reload, ⌘R, in every build (not only development ones)', !!item && item.accelerator === 'CmdOrCtrl+R', JSON.stringify(item));
        const mark = () => page.evaluate(() => { window.__mark = 1; });
        const marked = () => page.evaluate(() => window.__mark === 1).catch(() => false);
        // Something not kept: it asks, and Cancel stays
        await mark();
        await page.evaluate(() => { window.__unkept = Modes.unkept; Modes.unkept = () => true; window.__asked = 0; UI.choose = async () => { window.__asked++; return null; }; });
        await app.evaluate(({ Menu }) => Menu.getApplicationMenu().items.find(i => i.label === 'View').submenu.items.find(i => i.label === 'Reload').click());
        await page.waitForTimeout(600);
        check('... with something not kept it asks first, and Cancel keeps the page', await marked() && await page.evaluate(() => window.__asked) === 1);
        // Plain R is Rescan folder, not Reload
        await page.evaluate(() => { Modes.unkept = window.__unkept; });
        await page.keyboard.press('r');
        await page.waitForTimeout(500);
        const plainR = await marked();
        // Nothing to keep: Ctrl+R reloads (the page's own key, as in the Windows app)
        const loaded_ = page.waitForEvent('load', { timeout: 8000 }).then(() => true, () => false);
        await page.keyboard.press('Control+r');
        const reloaded = await loaded_ && !(await marked());
        check('... plain R doesn\'t reload; Ctrl+R does, with nothing to keep', plainR && reloaded, JSON.stringify({ plainR, reloaded }));
        check('Reload: no JS errors', errors.length === 0, errors.join('; '));
        await app.close().catch(() => { });
    }

    console.log('mac: Liquid Glass');
    {
        // Photos to put the glass over: pure white, pure black
        const glass = path.join(tmp, 'Glass');
        fs.mkdirSync(glass);
        // The page's own top row (macOS 26 has the native toolbar instead: below)
        const { app, page, errors } = await launch(profile, [], { JEDITOR_NATIVE_TOOLBAR: '0' });
        const made = await page.evaluate(async () => {
            const out = {};
            for (const [name, color] of [['1-white.jpg', '#fff'], ['2-black.jpg', '#000']]) {
                const c = new OffscreenCanvas(1600, 1067);
                const g = c.getContext('2d');
                g.fillStyle = color;
                g.fillRect(0, 0, 1600, 1067);
                const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
                out[name] = btoa(String.fromCharCode(...new Uint8Array(await b.arrayBuffer())));
            }
            return out;
        });
        for (const [name, b64] of Object.entries(made)) fs.writeFileSync(path.join(glass, name), Buffer.from(b64, 'base64'));
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
        // The glass as most Macs have it; CI's Macs ask for reduced
        // transparency (that's checked on its own, below)
        const cdp = await page.context().newCDPSession(page);
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }] });
        await page.evaluate((p) => JEditorNative.openPath(p), glass);
        await loaded(page, 2);

        // The pill's glass alone (its text hidden), over each photo, against
        // the theme's text colors
        const measure = async (theme, i, glass) => {
            await page.evaluate(async ([t, i, glass]) => {
                app.uiPrefs.theme = t;
                app.uiPrefs.glass = glass;
                // (from 75% up the glass alone does it, with no shadow: 25%, the
                // start, has a faint one, measured in test/ui.test.js)
                app.uiPrefs.glassStrength = 75;
                app.applyUiPrefs();
                app.setView('single');
                app.loadIndex(i);
                await new Promise(r => setTimeout(r, 900));
                const s = document.createElement('style');
                s.id = 'hide-text';
                s.textContent = '.file-info, .file-info * { color: transparent !important; } .file-info svg { visibility: hidden; }';
                document.head.appendChild(s);
            }, [theme, i, glass]);
            await page.waitForTimeout(300);
            const box = await page.evaluate(() => {
                const r = document.querySelector('.file-info').getBoundingClientRect();
                // (in the pill: its own secondary colour, --glass-text-2)
                const probe = document.createElement('span');
                document.querySelector('.file-info').appendChild(probe);
                const color = (v) => { probe.style.setProperty('color', `var(${v})`, 'important'); return getComputedStyle(probe).color.match(/\d+/g).slice(0, 3).map(Number); };
                const out = { x: r.x, y: r.y, w: r.width, h: r.height, dpr: devicePixelRatio, text1: color('--text-1'), text2: color('--text-2') };
                probe.remove();
                return out;
            });
            const png = readPng(await page.screenshot());
            // The middle of the pill, clear of its rim
            const samples = [];
            // (in screen pixels: twice the page's on a Retina screen)
            for (let dx = 0.3; dx <= 0.7; dx += 0.1) samples.push(png.px(Math.round((box.x + box.w * dx) * box.dpr), Math.round((box.y + box.h / 2) * box.dpr)));
            const bg = [0, 1, 2].map(k => Math.round(samples.reduce((s, c) => s + c[k], 0) / samples.length));
            await page.evaluate(() => document.getElementById('hide-text').remove());
            return { bg, c1: +contrast(box.text1, bg).toFixed(2), c2: +contrast(box.text2, bg).toFixed(2) };
        };
        const m = {};
        // The default glass (Crystal) and Liquid
        for (const glass of ['crystal', 'liquid']) for (const theme of ['dark', 'light']) for (const [i, photo] of [[0, 'white'], [1, 'black']]) m[`${glass}, ${theme} over ${photo}`] = await measure(theme, i, glass);
        const worst = Object.entries(m).sort((a, b) => a[1].c1 - b[1].c1)[0];
        // The glass holds what's behind it in a band (tokens.css; the owner,
        // 22 November: words on the glass over a white canvas couldn't be
        // read), so the glass alone keeps its words and its secondary words
        // 4.5:1, with no halo
        check('the glass alone keeps text and secondary text 4.5:1 over a plain white or black photo (measured on screen)',
            Object.values(m).every(v => v.c1 >= 4.5 && v.c2 >= 4.5), JSON.stringify(m));
        console.log(`        (lowest: text ${worst[1].c1}:1, ${worst[0]})`);

        const r = await page.evaluate(async () => {
            const out = {};
            const css = (sel, prop) => getComputedStyle(document.querySelector(sel)).getPropertyValue(prop);
            out.platform = document.documentElement.dataset.platform;
            out.filter = css('.file-info', 'backdrop-filter');
            out.rim = css('.file-info', 'box-shadow');
            // The photo itself is never under glass
            app.loadIndex(0);
            await new Promise(r => setTimeout(r, 600));
            const img = document.getElementById('current-image');
            const ir = img && img.getBoundingClientRect();
            const top = ir && document.elementFromPoint(ir.x + ir.width / 2, ir.y + ir.height / 2);
            out.photoClear = !!top && (top === img || img.contains(top) || top.contains(img));
            out.photoFilter = img && getComputedStyle(img).backdropFilter;
            // One row (the owner, 21 November): the sidebar to the top, its own
            // row on the lights' line, after them, in line with the top row's
            // pills, pressable, and its rows straight under it
            app.setView('grid');
            if (!Folders.railOpen()) Folders.toggleRail();
            await new Promise(r => setTimeout(r, 400));
            {
                const box = (e) => e && e.getClientRects().length ? e.getBoundingClientRect() : null;
                const row = box(document.querySelector('.folder-rail #mode-row'));
                const seg = box(document.querySelector('.folder-rail #mode-row .mode-seg'));
                const pill = box(document.querySelector('header .file-info'));
                const card = box(document.querySelector('.folder-rail .sb-card'));
                const btns = ['mode-row-side', 'mode-row-find'].map(id => document.getElementById(id)).filter(b => b && b.getClientRects().length);
                const pressable = btns.every(b => { const r = b.getBoundingClientRect(); const at = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!at && (at === b || b.contains(at)); });
                const mid = (r) => r ? Math.round((r.top + r.bottom) / 2) : null;
                const lightsEnd = Math.max(12, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gutter'))) + 54;
                out.oneRow = { row: mid(seg), pill: mid(pill), segLeft: seg && Math.round(seg.left), lightsEnd, cardTop: card && Math.round(card.top), rowBottom: row && Math.round(row.bottom), buttons: btns.length, pressable };
            }
            // Room for the traffic lights, given back in full screen
            if (Folders.railOpen()) Folders.toggleRail();
            await new Promise(r => setTimeout(r, 400));
            // (the sidebar closed, the first pill is Photos · Adjust · Paint's row, the folder pill after it)
            const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gutter'));
            const first = () => document.querySelector('#mode-row.float:not(.hidden)') || document.querySelector('.folder-bar');
            out.lightsRoom = first().getBoundingClientRect().left - gutter;
            document.documentElement.classList.add('fullscreen');
            out.fullscreenRoom = first().getBoundingClientRect().left - gutter;
            document.documentElement.classList.remove('fullscreen');
            // The top row moves the window; buttons in it don't
            out.drag = getComputedStyle(document.body, '::before').getPropertyValue('-webkit-app-region') || getComputedStyle(document.body, '::before').getPropertyValue('app-region');
            out.noDrag = getComputedStyle(document.querySelector('#header-controls button')).getPropertyValue('-webkit-app-region') || getComputedStyle(document.querySelector('#header-controls button')).getPropertyValue('app-region');
            return out;
        });
        check('the Mac\'s glass: blurred, with light along its edge', r.platform === 'mac' && /blur\(\d/.test(r.filter) && /inset/.test(r.rim), JSON.stringify([r.filter, r.rim]));
        check('the photo is never under glass', r.photoClear && (!r.photoFilter || r.photoFilter === 'none'), JSON.stringify([r.photoClear, r.photoFilter]));
        check('the traffic lights get their room, and give it back in full screen', r.lightsRoom === 72 && r.fullscreenRoom === 0, JSON.stringify([r.lightsRoom, r.fullscreenRoom]));
        const o = r.oneRow || {};
        check('one row: the sidebar open, its own row of modes on the lights\' line, after them, in line with the pills, its buttons pressable, its rows straight under it', o.row !== null && Math.abs(o.row - o.pill) <= 1 && o.segLeft >= o.lightsEnd && o.buttons === 2 && o.pressable && o.cardTop - o.rowBottom <= 12, JSON.stringify(o));
        check('the top row moves the window, its buttons don\'t', r.drag === 'drag' && r.noDrag === 'no-drag', JSON.stringify([r.drag, r.noDrag]));

        // The top row, the traffic lights and Photos · Adjust · Paint: at every
        // Toolbar size, in each mode and view, nothing over anything else.
        // (The pills zoom with Toolbar size and the lights don't: the room
        // for them, and where the sidebar starts, once didn't follow.)
        const lights = async () => (await app.evaluate(() => global.jeditorLights()))[0];
        const overlaps = [], offRow = [];
        for (const scale of [0.8, 1, 1.3, 1.6]) {
            for (const where of ['grid', 'sidebar', 'single', 'adjust', 'paint']) {
                await page.evaluate(async ([scale, where]) => {
                    const wait = (ms) => new Promise(r => setTimeout(r, ms));
                    if (Modes.current() !== 'photos') { await Modes.go('photos'); await wait(400); }
                    app.uiPrefs.scale = scale;
                    app.applyUiPrefs();
                    app.setView(where === 'grid' || where === 'sidebar' ? 'grid' : 'single');
                    await wait(300);
                    if (Folders.railOpen() !== (where === 'sidebar')) app.keyHandlers()['folders.rail']();
                    if (where === 'adjust' || where === 'paint') {
                        Modes.go(where);
                        for (let i = 0; i < 60 && !document.querySelector('.mode-float.over-mode:not(.hidden), #mode-row.over-mode:not(.hidden), .folder-rail:not(.hidden) #mode-row'); i++) await wait(50);
                    }
                    await wait(500);
                }, [scale, where]);
                await page.waitForTimeout(250);
                const l = await lights();
                const r = await page.evaluate((l) => {
                    const box = (e) => { const b = e.getBoundingClientRect(); return { name: e.id || e.className.split(' ')[0] || e.tagName, left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
                    const seen = (sel) => [...document.querySelectorAll(sel)].filter(e => e.getClientRects().length && getComputedStyle(e).visibility !== 'hidden').map(box);
                    const hit = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
                    // Three lights, 14px each, 20px apart
                    const lights = { name: 'the traffic lights', left: l.x, top: l.y, right: l.x + 54, bottom: l.y + 14 };
                    // Over Adjust and Paint, only the mode chip: the rest is under them
                    const editing = !!document.querySelector('.mode-screen:not(.hidden)');
                    const pills = seen(editing ? '.mode-float, #mode-row.float' : 'header .toolbar, header .file-info, .folder-bar, .mode-float, #mode-row.float');
                    // (in jEditor's own look the lights are in the sidebar's top, as Finder's, on its own row's
                    // line: clear of that row's switch and buttons, and of what's under it)
                    const others = seen('.folder-rail > :not(#mode-row), .folder-rail #mode-row > :not(.mode-row-gap), .mode-screen:not(.hidden) .mode-head-acts, .paint-options, .paint-tools');
                    if (document.documentElement.dataset.skin) others.push(...seen('.folder-rail'));
                    const out = [];
                    for (const a of [lights, ...pills]) for (const b of [...pills, ...others]) if (a !== b && hit(a, b) && !(a.name === 'mode-float' && b.name === 'folder-bar')) out.push(a.name + ' over ' + b.name);
                    // The lights in line with the pill beside them
                    const by = pills.find(p => p.left > lights.left && p.top < lights.bottom + 20);
                    const off = by ? Math.abs((by.top + by.bottom) / 2 - (lights.top + 7)) : 0;
                    return { out: [...new Set(out)], off: Math.round(off), by: by && by.name };
                }, l);
                for (const o of r.out) overlaps.push(`${where} at ${scale * 100}%: ${o}`);
                if (r.off > 2) offRow.push(`${where} at ${scale * 100}%: ${r.off}px off ${r.by}`);
            }
        }
        // The mode chip over Adjust and Paint, measured: whole (nothing over
        // it or cutting it off) and clear of the title bar, at every Toolbar
        // size, with the sidebar open and closed, in full screen, in
        // jEditor's look and each theme (whose title bar is the page's own).
        // The window's own title on macOS 26 is measured below, on a Mac.
        // (Needs fixing, 2026-11-01: the third time this row needed fixing.)
        const chipMiss = [];
        const shotDir = process.env.JEDITOR_SCREENSHOTS;
        if (shotDir) fs.mkdirSync(shotDir, { recursive: true });
        const size = (width) => app.evaluate(({ BrowserWindow }, width) => { const w = BrowserWindow.getAllWindows()[0]; w.setSize(width, 860); }, width);
        // (The window's narrowest, 640, and a camera's long file name: the
        // head's title is centred, and slid under the chip there)
        for (const width of [1280, 640]) {
          await size(width);
          await page.waitForTimeout(300);
          for (const theme of ['', 'xp/royale', 'snow/finder', 'mac84/finder']) {
            for (const look of theme ? [''] : ['', 'full', 'native']) {
                for (const scale of [0.8, 1, 1.3, 1.6]) {
                    for (const rail of [false, true]) {
                        for (const where of ['adjust', 'paint']) {
                            const r = await page.evaluate(async ([theme, look, scale, rail, where]) => {
                                const wait = (ms) => new Promise(r => setTimeout(r, ms));
                                if ((app.uiPrefs.skin || '') !== theme) { Themes.choose(theme); await wait(600); }
                                document.documentElement.classList.toggle('fullscreen', look === 'full');
                                document.documentElement.classList.toggle('native-toolbar', look === 'native');
                                if (Modes.current() !== 'photos') { await Modes.go('photos'); await wait(100); }
                                app.uiPrefs.scale = scale;
                                app.applyUiPrefs();
                                app.setView('grid');
                                await wait(80);
                                if (Folders.railOpen() !== rail) app.keyHandlers()['folders.rail']();
                                // Until the sidebar's slide (and what moves with it) has ended:
                                // measured mid-slide, the chip was still off the window's edge
                                const still = async (first = 80) => { await wait(first); for (let i = 0; i < 40 && document.getAnimations().some(a => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity); i++) await wait(50); };
                                await still();
                                // Photos' own chip (the folder pill's, the sidebar closed), to match
                                const photos = document.getElementById('mode-chip-bar');
                                const pb = photos && photos.getClientRects().length ? photos.getBoundingClientRect() : null;
                                const look_ = (e) => { const c = getComputedStyle(e); return [c.fontSize, c.fontWeight, c.paddingLeft, c.paddingRight, c.borderRadius, c.backgroundColor, c.color].join(' '); };
                                const photosLook = pb && look_(photos);
                                // (waited for: with the sidebar open, the wait below was
                                // met at once, back() then came while the switch was still
                                // going, so went nowhere, and the next round's sidebar
                                // toggle landed in Adjust, remembered for the tests after)
                                await Modes.go(where);
                                for (let i = 0; i < 60 && !document.querySelector('.mode-float.over-mode:not(.hidden), #mode-row.over-mode:not(.hidden), .folder-rail:not(.hidden) #mode-row'); i++) await wait(50);
                                const name = document.querySelector('.mode-screen:not(.hidden) .mode-title');
                                if (name) name.textContent = 'IMG_20261101_143207.jpg';
                                await wait(150);
                                await still(0);
                                const back = async () => { await Modes.go('photos'); app.uiPrefs.scale = 1; app.applyUiPrefs(); };
                                // macOS 26: the toolbar's own mode button, as in Photos (bridge.js);
                                // the page's chip would be in its title bar, which takes the press
                                if (look === 'native') {
                                    const miss = [];
                                    if (document.getElementById('mode-float').getClientRects().length) miss.push('the page\'s chip shows under the toolbar');
                                    const h = document.querySelector('.mode-screen:not(.hidden) .mode-head').getBoundingClientRect();
                                    if (h.top < 52) miss.push(`the head (top ${Math.round(h.top)}) under the toolbar`);
                                    await back();
                                    return { miss, box: null };
                                }
                                // (jEditor's own look: the row's button for the mode, in the sidebar, or floating where it is over Photos, in line with the file's pill: not in the head)
                                const own = !theme;
                                                                const chip = own ? document.querySelector(`#mode-row:not(.hidden) #mode-seg button[data-mode="${where}"]`) : document.querySelector('.mode-float.over-mode:not(.hidden) .mode-chip');
                                if (!chip) return { miss: ['no chip'] };
                                const b = chip.getBoundingClientRect();
                                const miss = [];
                                // Not in a drag region: the chip, and what's at its centre, say no-drag
                                // (a drag region over it moves the window instead: hard to press)
                                const region = (e) => { for (; e && e !== document.documentElement; e = e.parentElement) { const v = getComputedStyle(e).getPropertyValue('-webkit-app-region'); if (v && v !== 'none') return v; } return 'none'; };
                                const mid = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2);
                                if (region(chip) === 'drag' || region(mid) === 'drag') miss.push(`in a drag region (${region(chip)}, ${region(mid)})`);
                                // The same button as Photos': its size, at 100% (Photos' grows with
                                // Toolbar size; this one stays at the head's size)
                                // (its width is its word's: Photos, Adjust, Paint)
                                if (pb && scale === 1 && (Math.abs(pb.height - b.height) > 1 || photosLook !== look_(chip))) miss.push(`not Photos' button (${Math.round(b.height)}px, ${look_(chip)}; Photos' ${Math.round(pb.height)}px, ${photosLook})`);
                                // Whole: each corner (2px in) and the middle are the chip's own (its
                                // pill's round corners: the box it floats in)
                                // (the row's buttons are round, and a click in a round button's corner isn't its: each side's middle, 3px in)
                                const pts = own ? [[b.left + 3, (b.top + b.bottom) / 2], [b.right - 3, (b.top + b.bottom) / 2], [(b.left + b.right) / 2, b.top + 3], [(b.left + b.right) / 2, b.bottom - 3], [(b.left + b.right) / 2, (b.top + b.bottom) / 2]]
                                    : [[b.left + 2, b.top + 2], [b.right - 2, b.top + 2], [b.left + 2, b.bottom - 2], [b.right - 2, b.bottom - 2], [(b.left + b.right) / 2, (b.top + b.bottom) / 2]];
                                for (const [x, y] of pts) {
                                    const at = document.elementFromPoint(x, y);
                                    if (!at || !chip.parentElement.contains(at)) miss.push(`at ${Math.round(x)},${Math.round(y)}: ${at ? (at.id || at.className || at.tagName) : 'outside the window'}`);
                                }
                                if (b.top < 0 || b.left < 0 || b.right > innerWidth) miss.push('outside the window');
                                // Clear of a theme's title bar (its title in it)
                                const bar = document.getElementById('th-titlebar');
                                if (bar && bar.getClientRects().length) {
                                    const t = bar.getBoundingClientRect();
                                    if (b.top < t.bottom - 1) miss.push(`in the title bar (chip top ${Math.round(b.top)}, bar bottom ${Math.round(t.bottom)})`);
                                }
                                // Clear of the head's title and size, and its buttons
                                for (const e of document.querySelectorAll('.mode-screen:not(.hidden) .mode-head > :is(.mode-title, .crop-dims, .mode-head-acts)')) {
                                    const t = e.getBoundingClientRect();
                                    if (t.width && b.left < t.right - 1 && t.left < b.right - 1 && b.top < t.bottom - 1 && t.top < b.bottom - 1) miss.push(`over ${e.id || e.className} [${[t.left, t.top, t.right, t.bottom].map(Math.round)}]`);
                                }
                                // ...and the title clear of the head's buttons
                                const acts = document.querySelector('.mode-screen:not(.hidden) .mode-head-acts');
                                for (const e of document.querySelectorAll('.mode-screen:not(.hidden) .mode-head > :is(.mode-title, .crop-dims)')) {
                                    const t = e.getBoundingClientRect(), a = acts && acts.getBoundingClientRect();
                                    if (a && t.width && a.left < t.right - 1 && t.left < a.right - 1 && a.top < t.bottom - 1 && t.top < a.bottom - 1) miss.push(`${e.id} under the head's buttons`);
                                }
                                // In its head, not past it
                                const head = document.querySelector('.mode-screen:not(.hidden) .mode-head');
                                if (head && !own) { const h = head.getBoundingClientRect(); if (b.bottom > h.bottom + 1 || b.top < h.top - 1) miss.push(`outside the head (${Math.round(b.top)}–${Math.round(b.bottom)} in ${Math.round(h.top)}–${Math.round(h.bottom)})`); }
                                const box = [b.left, b.top, b.right, b.bottom].map(Math.round);
                                // Toolbar size back after each case: none leaks into later checks
                                await back();
                                return { miss, box };
                            }, [theme, look, scale, rail, where]);
                            const name = `${theme || 'jEditor'}${look ? ' ' + look : ''} ${where} at ${scale * 100}%, ${width}px${rail ? ', sidebar open' : ''}`;
                            for (const m of r.miss) chipMiss.push(`${name}: ${m} ${JSON.stringify(r.box)}`);
                            if (shotDir && !rail && where === 'adjust' && (scale === 1 || width === 640 && scale === 1.6)) {
                                await page.evaluate(async ([where, scale]) => { app.uiPrefs.scale = scale; app.applyUiPrefs(); await Modes.go(where); document.querySelector('.mode-screen:not(.hidden) .mode-title').textContent = 'IMG_20261101_143207.jpg'; await new Promise(r => setTimeout(r, 400)); }, [where, scale]);
                                fs.writeFileSync(path.join(shotDir, `chip-${(theme || 'jeditor').replace('/', '-')}${look ? '-' + look : ''}-${where}-${width}-${scale * 100}.png`), await page.screenshot({ clip: { x: 0, y: 0, width: Math.min(width, 640), height: 100 } }));
                                await page.evaluate(async () => { await Modes.go('photos'); app.uiPrefs.scale = 1; app.applyUiPrefs(); });
                            }
                        }
                    }
                }
            }
          }
        }
        await size(1280);
        await page.evaluate(async () => { document.documentElement.classList.remove('fullscreen', 'native-toolbar'); Themes.choose(''); await new Promise(r => setTimeout(r, 600)); });
        check('the mode chip over Adjust and Paint is whole, pressable (out of any drag region), Photos\' size, and clear of the title bar: every Toolbar size, 1280 and 640 wide, sidebar open and closed, full screen, each theme; with macOS 26\'s toolbar, its own button instead', chipMiss.length === 0, chipMiss.slice(0, 12).join('; '));
        // Back to 100%, kept: the next windows open with this profile
        await page.evaluate(async () => { await Modes.go('photos'); app.uiPrefs.scale = 1; app.applyUiPrefs(); app.saveUiPrefs(); });
        check('the traffic lights, the top row and Photos · Adjust · Paint clear of each other, at every Toolbar size', overlaps.length === 0, overlaps.join('; '));
        check('... the lights in line with the pill beside them (in Adjust and Paint, the mode chip)', offRow.length === 0, offRow.join('; '));
        // macOS 26's toolbar holds the top row (its own part, below, needs a
        // Mac on 26): none of the page's pills, the mode chip neither, is left
        // there to sit under it
        const under = await page.evaluate(async () => {
            const wait = (ms) => new Promise(r => setTimeout(r, ms));
            document.documentElement.classList.add('native-toolbar');
            const out = [];
            for (const view of ['grid', 'single']) {
                app.setView(view);
                await wait(400);
                const band = parseFloat(getComputedStyle(document.getElementById('main-interface'), '::before').height);
                for (const e of document.querySelectorAll('header, .folder-bar, .mode-float, #mode-chip-bar')) {
                    const b = e.getBoundingClientRect();
                    if (e.getClientRects().length && b.top < band) out.push(`${view}: ${e.id || e.className}`);
                }
            }
            document.documentElement.classList.remove('native-toolbar');
            return out;
        });
        check('... with macOS 26\'s toolbar, nothing of the page\'s own top row under it', under.length === 0, under.join('; '));

        // Reduce transparency (System Settings → Accessibility): solid
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }] });
        const reduced = await page.evaluate(() => matchMedia('(prefers-reduced-transparency: reduce)').matches && getComputedStyle(document.querySelector('.file-info')).backdropFilter);
        await cdp.send('Emulation.setEmulatedMedia', { features: [] });
        check('Reduce transparency makes the glass solid', reduced === 'none', reduced);
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: the native toolbar (macOS 26)');
    {
        const { app, page, errors } = await launch(profile, [path.join(tmp, 'Glass')]);
        const native = await page.evaluate(() => !!window.jeditorMac.nativeToolbar);
        if (!native) {
            console.log('        (skipped: needs macOS 26 and the native module, native/build.js)');
        } else {
            await loaded(page, 2);
            const describe = () => app.evaluate(({ BrowserWindow }) => global.jeditorToolbar.describe(BrowserWindow.getAllWindows()[0].getNativeWindowHandle()));
            const click = (id, value) => app.evaluate(({ BrowserWindow }, [id, value]) => global.jeditorToolbar.click(BrowserWindow.getAllWindows()[0].getNativeWindowHandle(), id, value), [id, value]);
            const settle = () => page.waitForTimeout(400);

            // One row, as the Mac's own windows (the owner's pick A, 21 November):
            // the sidebar open, its own buttons (Photos · Adjust · Paint as icons,
            // its button, Find anything) beside the lights, the title from its
            // edge, its list right under the toolbar and its own row not there;
            // the lights centred on the toolbar's row, open or closed
            await page.evaluate(() => { app.setView('single'); if (!Folders.railOpen()) app.keyHandlers()['folders.rail'](); });
            for (let i = 0; i < 4; i++) await settle();
            {
                const d = await describe();
                const p = await page.evaluate(() => {
                    const r = (e) => { const x = document.querySelector(e); return x && x.getClientRects().length ? x.getBoundingClientRect().toJSON() : null; };
                    return { rail: r('.folder-rail'), row: r('.folder-rail #mode-row'), first: r('.folder-rail .sb-card') };
                });
                const ids = d.items.map(i => i.id);
                const modes = d.items.find(i => i.id === 'modes');
                const lights = d.lights || {};
                const centred = Math.abs((lights.top + lights.bottom) / 2 - d.toolbarHeight / 2) <= 2;
                // (the sidebar made as wide as its buttons there, if they're wider: the title at its edge)
                const titleAt = d.titleBox && p.rail ? Math.abs(d.titleBox.left - (p.rail.right + 12)) <= 6 : false;
                check('one row, the sidebar open: its buttons beside the lights (the modes, its button, Find anything), the title from its edge, the lights centered, its own row gone and its list right under the toolbar', ids[0] === 'modes' && ids[1] === 'rail' && ids[2] === 'find' && !!modes && modes.selected === 0 && !ids.includes('mode') && centred && titleAt && !p.row && !!p.first && p.first.top < d.toolbarHeight + 12, JSON.stringify([ids, modes, lights, d.toolbarHeight, d.titleBox, p]));
                // Dragged to its narrowest (200px: the owner, 25 November), its
                // buttons up there make room (the one mode button, Find anything
                // at the far end), and it's as narrow as they let it be: macOS
                // 26's own buttons are bigger than the page's, so under its
                // toolbar that's more than 200 (the page's own row fits 200)
                {
                    const narrow = [];
                    const lead = () => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rail-lead')) || 0);
                    const full = await lead();
                    let compact = 0;
                    for (const w of [220, 200]) {
                        await page.evaluate((w) => { app.setSideWidth('rail', w); }, w);
                        for (let i = 0; i < 5; i++) await settle();
                        const n = await describe();
                        const r = await page.evaluate(() => ({ rail: document.querySelector('.folder-rail').getBoundingClientRect().width, lead: parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--rail-lead')) || 0 }));
                        const ids_ = n.items.map(i => i.id);
                        if (r.rail > Math.max(w, r.lead) + 6) narrow.push(`${w}: the sidebar is ${Math.round(r.rail)}, its buttons need ${r.lead}`);
                        if (ids_[0] !== 'mode' && w === 200) narrow.push(`${w}: not the one mode button (${ids_.join(',')})`);
                        if (ids_.indexOf('find') < ids_.indexOf('space')) narrow.push(`${w}: Find anything not at the far end (${ids_.join(',')})`);
                        if (n.titleBox && n.titleBox.left < r.rail + 4) narrow.push(`${w}: the title (${Math.round(n.titleBox.left)}) over the sidebar (${Math.round(r.rail)})`);
                        if (w === 200) compact = r.lead;
                    }
                    if (!(compact < full - 30)) narrow.push(`its buttons need as much room narrow (${compact}) as at its own width (${full})`);
                    console.log(`        (the sidebar's narrowest under macOS 26's toolbar: ${compact}pt, from ${full}pt)`);
                    await page.evaluate(() => { app.setSideWidth('rail', null); });
                    for (let i = 0; i < 4; i++) await settle();
                    check('the sidebar drags narrower under the toolbar: its buttons there make room (the one mode button, Find anything at the far end), and it\'s as narrow as they let it be, the title still after it', narrow.length === 0, narrow.join('; '));
                }
                await click('modes', 1);
                await page.waitForFunction(() => Modes.current() === 'adjust', null, { timeout: 15000 }).catch(() => null);
                await settle();
                const inAdjust = await describe();
                const am = inAdjust.items.find(i => i.id === 'modes');
                // (the sidebar shown beside Adjust: the same buttons; not shown, the mode's own button)
                const railBeside = await page.evaluate(() => { const r = document.querySelector('.folder-rail'); return !!r && !!r.getClientRects().length; });
                const sameButtons = railBeside ? inAdjust.items[0] && inAdjust.items[0].id === 'modes' && !!am && am.selected === 1 : inAdjust.items[0] && inAdjust.items[0].id === 'rail' && inAdjust.items[1] && inAdjust.items[1].id === 'mode' && inAdjust.items[1].menu.includes('✓Adjust');
                check('... its Adjust there opens Adjust, the same buttons in the same places (or the mode\'s own, the sidebar not beside it)', await page.evaluate(() => Modes.current()) === 'adjust' && sameButtons, JSON.stringify([railBeside, inAdjust.items]));
                await page.evaluate(() => Modes.go('photos'));
                await page.waitForFunction(() => Modes.current() === 'photos', null, { timeout: 15000 }).catch(() => null);
                await page.evaluate(() => { if (Folders.railOpen()) app.keyHandlers()['folders.rail'](); });
                await settle();
                const shut = await describe();
                const sl = shut.lights || {};
                check('... the sidebar closed: the lights still centered on the row, and no space before the title', Math.abs((sl.top + sl.bottom) / 2 - shut.toolbarHeight / 2) <= 2 && !shut.items.some(i => i.id === 'space'), JSON.stringify([shut.items.map(i => i.id), sl, shut.toolbarHeight]));
            }

            // (the checks below as before: the sidebar closed)
            // The view switch is in More in 2.0's pill: on the pill for this
            // (the toolbar follows the page at most 30ms later, but the photo
            // loading can hold the page up on a slow Mac: wait for it to say
            // so, rather than a set time, which once caught it still in More)
            await page.evaluate(() => { app.uiPrefs.placement.view = 'main'; app.applyUiPrefs(); app.setView('single'); return app.loadIndex(0); });
            await page.waitForFunction(() => !app.isLoading && !document.querySelector('#header-controls [data-hc="view"]').classList.contains('hc-extra'), null, { timeout: 15000 }).catch(() => null);
            let d = await describe();
            for (let i = 0; i < 25 && !d.items.some(x => x.id === 'hc:view'); i++) { await settle(); d = await describe(); }
            const ids = d.items.map(i => i.id);
            check('the toolbar is the top row: in Liquid Glass, the page\'s own pills gone', d.visible && d.glass && await page.evaluate(() => getComputedStyle(document.querySelector('header')).display === 'none'), JSON.stringify(d).slice(0, 300));
            const edge = await page.evaluate(() => {
                const band = getComputedStyle(document.getElementById('main-interface'), '::before');
                const photo = document.getElementById('current-image').getBoundingClientRect();
                return { band: band.content !== 'none' ? parseFloat(band.height) : 0, photoTop: photo.top };
            });
            check('the title always has a backing (the toolbar\'s edge), and the photo starts below it, untouched', edge.band >= 52 && edge.photoTop >= edge.band, JSON.stringify(edge));
            check('... its title is the photo, its subtitle the project and where it is in it', d.title === '1-white.jpg' && /Glass/.test(d.subtitle) && /1 \/ 2/.test(d.subtitle), JSON.stringify([d.title, d.subtitle]));
            check('... with the page\'s controls: sort, info, view, crop, More (Rename… first)', ['sort', 'hc:info', 'hc:view', 'hc:crop', 'more'].every(i => ids.includes(i)) && d.items.find(i => i.id === 'more').menu[0] === 'Rename…' && d.items.find(i => i.id === 'sort').menu.includes('✓Name (A–Z)'), JSON.stringify(d.items));
            await click('hc:view');
            await settle();
            d = await describe();
            const view = await page.evaluate(() => app.viewMode);
            check('a click is the page\'s own: the grid, with the folders and Find anything there now', view === 'grid' && ['rail', 'scope', 'find'].every(i => d.items.some(x => x.id === i)), JSON.stringify([view, d.items.map(i => i.id)]));
            await click('sort', 'name_desc');
            await settle();
            d = await describe();
            check('sorting from the toolbar sorts, and its menu says so', await page.evaluate(() => app.sortMode) === 'name_desc' && d.items.find(i => i.id === 'sort').menu.includes('✓Name (Z–A)'), JSON.stringify(d.items.find(i => i.id === 'sort')));
            await click('find');
            await page.waitForTimeout(300);
            check('the toolbar\'s Find anything opens it, to find a photo or folder', await page.evaluate(() => Palette.isOpen()), await page.evaluate(() => document.activeElement && document.activeElement.outerHTML.slice(0, 120)));
            await page.keyboard.press('Escape');
            await page.waitForTimeout(300);

            // Photos · Adjust · Paint: in the toolbar (as in the folder pill),
            // never the page's own chip under it; over Adjust and Paint the
            // toolbar stays with that same button, and their head is below it
            // (the page's chip there sat in the title bar, which took the press:
            // hard to press, Needs fixing 2026-11-05)
            await page.evaluate(() => { if (Folders.railOpen()) app.keyHandlers()['folders.rail'](); });
            await settle();
            d = await describe();
            const modeItem = d.items.find(i => i.id === 'mode');
            const floatShown = await page.evaluate(() => !!document.getElementById('mode-float').getClientRects().length);
            check('the mode is in the toolbar, after the sidebar\'s button, and the page\'s chip isn\'t under it', !!modeItem && modeItem.menu.includes('✓Photos') && d.items.findIndex(i => i.id === 'mode') === d.items.findIndex(i => i.id === 'rail') + 1 && !floatShown, JSON.stringify([d.items.map(i => i.id), modeItem, floatShown]));
            // What reaches the toolbar from here (said if this goes wrong)
            await app.evaluate(() => {
                const t = global.jeditorToolbar;
                global.sentModels = [];
                if (!t._update) { t._update = t.update; t.update = (h, m) => { global.sentModels.push(`${Date.now() % 100000} ${m.visible ? 'shown' : 'hidden'} ${(m.items || []).map(i => i.id || '|').join(',')}`); return t._update(h, m); }; }
            });
            // The single view's toolbar, in Photos: its mode button is the one
            // Adjust and Paint keep, in the same place (first)
            await page.evaluate(() => app.setView('single'));
            await settle();
            const photosMode = (await describe()).items.find(i => i.id === 'mode');
            // Adjust's own sidebar closed too (each mode remembers its own), so
            // the toolbar is the mode's, whatever the tests before left
            await page.evaluate(() => { app.uiPrefs.railIn = { ...(app.uiPrefs.railIn || {}), adjust: false }; app.saveUiPrefs(); });
            await click('mode', 'adjust');
            // Adjust is open once its screen shows (after the photo's loaded)
            await page.waitForFunction(() => !document.getElementById('adjust-editor').classList.contains('hidden'), null, { timeout: 15000 });
            await settle();
            d = await describe();
            const sent = await app.evaluate(() => global.sentModels.slice(-4));
            // (the sidebar's button first, in every mode: the owner's pick, 25 November)
            const adjMode = d.items[1];
            check('... choosing Adjust there opens it; the toolbar stays, with the sidebar\'s button and the same mode button first, and no page chip', d.visible === true && d.items[0] && d.items[0].id === 'rail' && adjMode && adjMode.id === 'mode' && adjMode.menu.includes('✓Adjust') && !!photosMode && adjMode.menu.length === photosMode.menu.length && !await page.evaluate(() => document.getElementById('mode-float').getClientRects().length), JSON.stringify([d.visible, d.items, photosMode, sent]));
            // One row (the owner's pick A, 25 November): Adjust's own buttons,
            // Settings, ⋯ and Done in the toolbar, the file its title and its size
            // the subtitle, no pills of the page's own under it, and the photo
            // fitted from the top of what's under the toolbar
            {
                const ids = d.items.map(i => i.id);
                const p = await page.evaluate(() => ({
                    file: document.getElementById('adj-file').textContent, dims: document.getElementById('adj-dims').textContent.trim(),
                    pill: document.querySelector('#adjust-editor .mode-file').getClientRects().length,
                    acts: getComputedStyle(document.querySelector('#adjust-editor .mode-head-acts')).visibility,
                    fitTop: Math.round(Adjust.fitBox().y), pad: Adjust.PAD
                }));
                check('Adjust, one row: the sidebar, the mode, then Before and after, Settings, ⋯ and Done last; the file the title, its size the subtitle; no pills of its own, the photo fitted from the top', ['mb:before', 'mset', 'mmore', 'mdone'].every(x => ids.includes(x)) && ids[ids.length - 1] === 'mdone' && d.title === p.file && d.subtitle === p.dims && !p.pill && p.acts === 'hidden' && p.fitTop <= p.pad + 1, JSON.stringify([ids, d.title, d.subtitle, p]));
                await click('mb:before');
                await settle();
                const before = await page.evaluate(() => document.getElementById('adj-before').getAttribute('aria-pressed'));
                const pressed = (await describe()).items.find(i => i.id === 'mb:before');
                await click('mb:before');
                await settle();
                check('... its Before and after is the page\'s own, and shows it\'s on', before === 'true' && !!pressed, JSON.stringify([before, pressed]));
                // Apple's Customize Toolbar sheet: what's left in the toolbar when it
                // closes is what Settings → Toolbar keeps (Reset added, Before off)
                await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('jeditor', { type: 'toolbar', id: 'customized', value: 'rail,mode,mb:reset,mset,mmore,mdone' }));
                await settle();
                await settle();
                const c = await describe();
                const bar = await page.evaluate(() => ({ pref: app.uiPrefs.modeBar.adjust.join(), reset: document.getElementById('adj-reset').classList.contains('on-bar'), before: document.getElementById('adj-before').classList.contains('off-bar') }));
                check('... Customize Toolbar: what\'s added or taken off there is Settings → Toolbar\'s (Reset on, Before under ⋯)', c.customize === true && c.items.some(i => i.id === 'mb:reset') && !c.items.some(i => i.id === 'mb:before') && (c.allowed || []).includes('mb:before') && bar.pref === 'reset' && bar.reset && bar.before, JSON.stringify([c.items.map(i => i.id), c.allowed, bar]));
                await page.evaluate(() => { app.uiPrefs.modeBar.adjust = ['before']; app.saveUiPrefs(); app.applyUiPrefs(); });
                await settle();
                await click('mdone');
                await page.waitForFunction(() => Modes.current() === 'photos', null, { timeout: 15000 }).catch(() => null);
                check('... its Done goes back to Photos, as Enter does', await page.evaluate(() => Modes.current()) === 'photos');
                // Paint: Undo and Redo (none to undo yet), Settings, ⋯, Done
                await page.evaluate(() => { app.uiPrefs.railIn = { ...(app.uiPrefs.railIn || {}), paint: false }; app.saveUiPrefs(); Modes.go('paint'); });
                await page.waitForFunction(() => !document.getElementById('paint-editor').classList.contains('hidden'), null, { timeout: 15000 }).catch(() => null);
                await settle();
                await settle();
                const pd = await describe();
                const pids = pd.items.map(i => i.id);
                const undo = pd.items.find(i => i.id === 'mb:undo');
                check('Paint, one row: the sidebar, the mode, then Undo and Redo, Settings, ⋯ and Done last; nothing to undo yet, Undo is off', pids[0] === 'rail' && pids[1] === 'mode' && ['mb:undo', 'mb:redo', 'mset', 'mmore', 'mdone'].every(x => pids.includes(x)) && pids[pids.length - 1] === 'mdone' && !!undo && undo.enabled === false, JSON.stringify(pd.items));
                await page.evaluate(() => Modes.go('photos'));
                await page.waitForFunction(() => Modes.current() === 'photos', null, { timeout: 15000 }).catch(() => null);
                await settle();
                await click('mode', 'adjust');
                await page.waitForFunction(() => !document.getElementById('adjust-editor').classList.contains('hidden'), null, { timeout: 15000 });
                await settle();
            }
            // Measured at every Toolbar size, sidebar open and closed, in and out
            // of full screen: the toolbar's mode button is there, the page's chip
            // isn't, and the head (its buttons) starts below the toolbar
            const modeMiss = [];
            const full = (on) => app.evaluate(({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on), on);
            for (const fs_ of [false, true]) {
                if (fs_) { await full(true); await page.waitForTimeout(1500); }
                for (const scale of [0.8, 1, 1.3, 1.6]) {
                    for (const rail of [false, true]) {
                        for (const where of ['adjust', 'paint']) {
                            const c = await page.evaluate(async ([scale, rail, where]) => {
                                const wait = (ms) => new Promise(r => setTimeout(r, ms));
                                if (Modes.current() !== 'photos') { await Modes.go('photos'); await wait(300); }
                                app.uiPrefs.scale = scale;
                                app.applyUiPrefs();
                                if (Folders.railOpen() !== rail) app.keyHandlers()['folders.rail']();
                                await Modes.go(where);
                                for (let i = 0; i < 60 && document.getElementById(`${where}-editor`).classList.contains('hidden'); i++) await wait(50);
                                await wait(400);
                                const head = document.querySelector(`#${where}-editor .mode-head`).getBoundingClientRect();
                                // (what shows: the head's own buttons are in the toolbar now, laid out unseen)
                                const acts = [...document.querySelectorAll(`#${where}-editor .mode-head :is(button, input, select)`)].filter(b => b.getClientRects().length && getComputedStyle(b).visibility !== 'hidden').map(b => b.getBoundingClientRect().top);
                                return { float: document.getElementById('mode-float').getClientRects().length, headTop: head.top, firstControl: acts.length ? Math.min(...acts) : null };
                            }, [scale, rail, where]);
                            d = await describe();
                            const name = `${where} at ${scale * 100}%${rail ? ', sidebar open' : ''}${fs_ ? ', full screen' : ''}`;
                            // (the sidebar open: Photos · Adjust · Paint as its icons, the mode's chosen)
                            const item = d.items.find(i => i.id === 'mode' || i.id === 'modes');
                            const label = where[0].toUpperCase() + where.slice(1);
                            const ok = !!item && (item.id === 'mode' ? item.menu.includes('✓' + label) : item.id === 'modes' && item.selected === (where === 'adjust' ? 1 : 2));
                            if (!d.visible || !ok) modeMiss.push(`${name}: no mode button in the toolbar ${JSON.stringify([d.visible, d.items])}`);
                            if (c.float) modeMiss.push(`${name}: the page's own chip shows too`);
                            if (c.firstControl !== null && c.firstControl < d.toolbarHeight) modeMiss.push(`${name}: the head's buttons (${Math.round(c.firstControl)}) under the toolbar (${d.toolbarHeight}px)`);
                        }
                    }
                }
                if (fs_) { await full(false); await page.waitForTimeout(1500); }
            }
            await page.evaluate(() => { app.uiPrefs.scale = 1; app.applyUiPrefs(); });
            check('... Adjust and Paint keep the toolbar\'s mode button, with no page chip and their head below it: every Toolbar size, sidebar open and closed, full screen', modeMiss.length === 0, modeMiss.slice(0, 8).join('; '));
            await page.evaluate(() => Modes.go('photos'));
            await page.waitForFunction(() => Modes.current() === 'photos', null, { timeout: 15000 });
            await settle();
            d = await describe();
            // (its mode button, or, with the sidebar open, the sidebar's own row of modes under it)
            const railRow = await page.evaluate(() => { const r = document.querySelector('.folder-rail:not(.hidden) #mode-row'); return !!r && !!r.getClientRects().length && r.getBoundingClientRect().top >= 52; });
            check('... and back in Photos, the toolbar is back', d.visible && (d.items.some(i => i.id === 'mode' || i.id === 'modes') || railRow), JSON.stringify([railRow, d]).slice(0, 300));

            // The toolbar's empty space moves the window: pressed there, it's the
            // window's (the drag view), not the page's under it
            const win = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.focus(); return w.getBounds(); });
            // Away from the screen's edge, so it has room to move
            await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; const b = w.getBounds(); w.setBounds({ ...b, x: 200, y: 120 }); });
            await page.waitForTimeout(300);
            const b0 = await win();
            const chains = [];
            let spot = null;
            for (let f = 0.3; f <= 0.71 && !spot; f += 0.05) {
                const x = Math.round(b0.width * f);
                const chain = await app.evaluate(({ BrowserWindow }, [x, y]) => global.jeditorToolbar.hitAt(BrowserWindow.getAllWindows()[0].getNativeWindowHandle(), x, y), [x, 26]);
                chains.push([x, (chain || []).slice(0, 2).join('<')]);
                // Not the page (Chromium's view), and not one of the toolbar's controls
                const page_ = (chain || []).some(c => /RenderWidgetHost|WebContents/.test(c));
                const control = (chain || []).slice(0, 3).some(c => /Button|Field|Segment|ItemViewer|Search|Control/.test(c));
                if (chain && chain.length && !page_ && !control) spot = x;
            }
            check('a press on the toolbar\'s empty space is the window\'s, not the page\'s', spot !== null, JSON.stringify(chains));
            // ...and a real drag there moves it (macOS lets this runner post mouse events)
            if (spot !== null) {
                const { execFileSync } = require('child_process');
                const swift = path.join(tmp, 'drag.swift');
                fs.writeFileSync(swift, [
                    'import CoreGraphics', 'import ApplicationServices', 'import Foundation',
                    'let a = CommandLine.arguments.dropFirst().map { Double($0)! }',
                    'let (x, y, dx) = (a[0], a[1], a[2])',
                    'func post(_ t: CGEventType, _ px: Double) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: CGPoint(x: px, y: y), mouseButton: .left)?.post(tap: .cghidEventTap); usleep(40000) }',
                    'post(.mouseMoved, x); post(.leftMouseDown, x)',
                    'for i in 1...12 { post(.leftMouseDragged, x + dx * Double(i) / 12) }',
                    'post(.leftMouseUp, x + dx)',
                    'print(AXIsProcessTrusted() ? "trusted" : "untrusted")'
                ].join('\n'));
                let trusted = '?';
                try { trusted = execFileSync('swift', [swift, String(b0.x + spot), String(b0.y + 26), '-120'], { timeout: 180000 }).toString().trim(); } catch (e) { trusted = 'failed: ' + e.message.split('\n')[0]; }
                await page.waitForTimeout(500);
                const b1 = await win();
                if (b1.x !== b0.x || trusted === 'trusted') {
                    // Posted events come faster than the drag starts tracking, so the
                    // first few are lost: it moves most of the way, never off its row
                    check('... and dragging there moves the window', b0.x - b1.x >= 60 && b0.x - b1.x <= 130 && b1.y === b0.y, JSON.stringify([b0, b1, trusted]));
                    await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), b0);
                } else {
                    console.log('        (no real drag: this Mac doesn\'t let the test post mouse events: ' + trusted + ')');
                }
            }

            // Each sidebar's edge resizes the sidebar, and a hidden one's line
            // drags it back out, in every mode: never the window (Needs fixing,
            // 25 November: in Paint, dragging the sidebar's edge resized the
            // window). Real drags, as the one above.
            if (spot !== null) {
                const { execFileSync } = require('child_process');
                const swift = path.join(tmp, 'drag.swift');
                const drag = (x, y, dx) => { try { return execFileSync('swift', [swift, String(x), String(y), String(dx)], { timeout: 180000 }).toString().trim(); } catch (e) { return 'failed: ' + e.message.split('\n')[0]; } };
                // What the page hears of a real press: its target and how many moves
                const listen = () => page.evaluate(() => {
                    window._evlog = { down: null, moves: 0, up: null, at: null };
                    if (!window._evlogOn) {
                        window._evlogOn = true;
                        const name = (t) => t ? `${t.tagName}${t.id ? '#' + t.id : ''}${t.classList && t.classList.length ? '.' + [...t.classList].join('.') : ''}` : '';
                        addEventListener('pointerdown', (e) => { window._evlog.down = name(e.target); window._evlog.at = [e.clientX, e.clientY]; }, true);
                        addEventListener('pointermove', (e) => { if (e.buttons) window._evlog.moves++; }, true);
                        addEventListener('pointerup', (e) => { window._evlog.up = name(e.target); }, true);
                    }
                });
                const heard = () => page.evaluate(() => window._evlog);
                const hit = (x, y) => app.evaluate(({ BrowserWindow }, [x, y]) => global.jeditorToolbar.hitAt(BrowserWindow.getAllWindows()[0].getNativeWindowHandle(), x, y), [x, y]);
                const state = () => page.evaluate(() => {
                    const w = (s) => { const e = document.querySelector(s); return e && e.getClientRects().length ? Math.round(e.getBoundingClientRect().width) : 0; };
                    return { rail: Folders.railOpen() ? w('.folder-rail') : 0, adjust: app.uiPrefs.panelsHidden.adjust ? 0 : w('#adj-panel'), paint: app.uiPrefs.panelsHidden.paint ? 0 : w('#paint-panel') };
                });
                // On the screen, all of it: a real press posted off the screen (this
                // runner's is small) never reaches the window
                await app.evaluate(({ BrowserWindow, screen }) => { const a = screen.getPrimaryDisplay().workArea; const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: a.x, y: a.y, width: Math.min(1200, a.width), height: Math.min(800, a.height) }); });
                await page.waitForTimeout(500);
                const misses = [], seen = [];
                let posted = true;
                for (const where of ['photos', 'adjust', 'paint']) {
                    for (const hidden of [false, true]) {
                        // The sidebar and the mode's panel open (or both hidden), each at its own width
                        await page.evaluate(async ([where, hidden]) => {
                            const wait = (ms) => new Promise(r => setTimeout(r, ms));
                            if (Modes.current() !== where) { await Modes.go(where); for (let i = 0; i < 60 && Modes.current() !== where; i++) await wait(50); }
                            if (where === 'photos') app.setView('grid');
                            for (const s of ['rail', 'adjust', 'paint']) app.setSideWidth(s, null);
                            if (Folders.railOpen() === hidden) Folders.setRail(!hidden);
                            if (where !== 'photos') app.showPanel(where, !hidden);
                            await wait(700);
                        }, [where, hidden]);
                        const grips = await page.evaluate(() => [...document.querySelectorAll('.side-grip, .side-edge')].filter(g => g.getClientRects().length && getComputedStyle(g).visibility !== 'hidden').map(g => {
                            const r = g.getBoundingClientRect();
                            return { side: g.dataset.side, edge: g.classList.contains('side-edge'), dir: g.dataset.edge === 'left' ? -1 : 1, left: r.left, right: r.right, top: r.top, bottom: r.bottom };
                        }).filter(g => g.right > 0 && g.left < innerWidth && g.bottom > 80));
                        for (const g of grips) {
                            // For a hidden one's line: on it, where it's drawn, as people aim
                            // (5px in from the window's edge: its outer points resize the window)
                            const xs = g.edge ? [g.dir > 0 ? g.left + 6 : g.right - 6] : [(g.left + g.right) / 2];
                            for (const x0 of xs) {
                                const x = Math.round(x0), y = Math.round(Math.max(g.top, 80) + (g.bottom - Math.max(g.top, 80)) * 0.5);
                                const name = `${where}, ${g.side}'s ${g.edge ? 'line (hidden)' : 'edge'} at x ${x}`;
                                const before = await state(), b0 = await win();
                                const chain = await hit(x, y);
                                const under = await page.evaluate(([x, y]) => document.elementsFromPoint(x, y).slice(0, 2).map(e => e.id || String(e.className)).join(' > '), [x, y]);
                                await listen();
                                // (out far enough that a hidden one comes back: past half its narrowest, and more)
                                const out = drag(b0.x + x, b0.y + y, (g.edge ? 170 : 70) * g.dir);
                                if (out !== 'trusted') posted = false;
                                await page.waitForTimeout(700);
                                const after = await state(), b1 = await win();
                                const moved = b1.x !== b0.x || b1.y !== b0.y || b1.width !== b0.width || b1.height !== b0.height;
                                const grew = after[g.side] > before[g.side] + 20;
                                const ev = await heard();
                                seen.push(`${name}: ${grew ? 'sidebar' : '-'}${moved ? ' WINDOW' : ''} [${(chain || []).slice(0, 2).join('<')}] page: ${under}; heard ${JSON.stringify(ev)}`);
                                if (moved || !grew) misses.push(`${name}: ${moved ? 'the window changed ' + JSON.stringify([b0, b1]) : 'the sidebar didn\'t ' + JSON.stringify([before, after])} (under it: ${(chain || []).slice(0, 3).join(' < ')})`);
                                if (moved) await app.evaluate(({ BrowserWindow }, b) => BrowserWindow.getAllWindows()[0].setBounds(b), b0);
                                // Back as it was, for the next
                                await page.evaluate(([hidden, where]) => {
                                    for (const s of ['rail', 'adjust', 'paint']) app.setSideWidth(s, null);
                                    if (Folders.railOpen() === hidden) Folders.setRail(!hidden);
                                    if (where !== 'photos') app.showPanel(where, !hidden);
                                }, [hidden, where]);
                                await page.waitForTimeout(500);
                            }
                        }
                        if (!grips.length) misses.push(`${where}${hidden ? ', hidden' : ''}: no sidebar edge to drag`);
                    }
                }
                console.log('        ' + seen.join('\n        '));
                if (posted) check('every sidebar\'s edge resizes it, and a hidden one\'s line drags it out, in Photos, Adjust and Paint: never the window', misses.length === 0, misses.slice(0, 10).join('; '));
                else console.log('        (no real drags: this Mac doesn\'t let the test post mouse events)');
                await page.evaluate(async () => { for (const s of ['rail', 'adjust', 'paint']) app.setSideWidth(s, null); if (Modes.current() !== 'photos') await Modes.go('photos'); app.setView('single'); });
                await page.waitForTimeout(800);
            }

            // What it looks like: the window, toolbar and all (CI keeps these)
            const shots = process.env.JEDITOR_SCREENSHOTS;
            if (shots) {
                fs.mkdirSync(shots, { recursive: true });
                const { execFileSync } = require('child_process');
                for (const [theme, i, view] of [['dark', 0, 'single'], ['light', 0, 'single'], ['dark', 1, 'single'], ['light', 1, 'grid']]) {
                    await page.evaluate(([t, i, v]) => { app.uiPrefs.theme = t; app.applyUiPrefs(); app.setView(v); app.loadIndex(i); }, [theme, i, view]);
                    await page.waitForTimeout(1200);
                    const id = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getMediaSourceId().split(':')[1]);
                    try { execFileSync('screencapture', ['-x', '-o', `-l${id}`, path.join(shots, `native-${theme}-${view}-${i}.png`)]); } catch (e) { console.log('        (no screenshot: ' + e.message + ')'); }
                }
            }

            await page.evaluate(() => app.closeFolder());
            await settle();
            d = await describe();
            check('on the start screen, no toolbar', d.visible === false, JSON.stringify(d).slice(0, 200));
            // ...and nothing of the window's over Home's top row: the drag view
            // there took the press on its Settings, top half and all (the
            // owner, beta 173: "sometimes won't click")
            await page.waitForTimeout(400);
            const g = await page.evaluate(() => { const r = document.getElementById('btn-settings-start').getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top + 3, mid: r.top + r.height / 2 }; });
            const over = [];
            for (const y of [g.top, g.mid]) {
                const chain = await app.evaluate(({ BrowserWindow }, [x, y]) => global.jeditorToolbar.hitAt(BrowserWindow.getAllWindows()[0].getNativeWindowHandle(), x, y), [Math.round(g.x), Math.round(y)]);
                if (!(chain || []).some(c => /RenderWidgetHost|WebContents/.test(c))) over.push(`${Math.round(y)}: ${(chain || []).slice(0, 3).join(' < ')}`);
            }
            check('... and Home\'s Settings is the page\'s, top to middle: no drag view over it', over.length === 0, over.join('; '));
            if (spot !== null) {
                const { execFileSync } = require('child_process');
                const click = path.join(tmp, 'click.swift');
                fs.writeFileSync(click, ['import CoreGraphics', 'import Foundation', 'let a = CommandLine.arguments.dropFirst().map { Double($0)! }',
                    'func post(_ t: CGEventType) { CGEvent(mouseEventSource: nil, mouseType: t, mouseCursorPosition: CGPoint(x: a[0], y: a[1]), mouseButton: .left)?.post(tap: .cghidEventTap); usleep(60000) }',
                    'post(.mouseMoved); post(.leftMouseDown); post(.leftMouseUp)'].join('\n'));
                // (the app in front first: on an app behind, a first click only brings
                // it forward; and the window on the screen, all of it, or a press
                // posted off it never reaches the window)
                await app.evaluate(({ app: a, BrowserWindow, screen }) => { const wa = screen.getPrimaryDisplay().workArea; const w = BrowserWindow.getAllWindows()[0]; w.setBounds({ x: wa.x, y: wa.y, width: Math.min(1200, wa.width), height: Math.min(800, wa.height) }); a.focus({ steal: true }); w.focus(); });
                await page.waitForTimeout(600);
                const b = await win();
                const g2 = await page.evaluate(() => { const r = document.getElementById('btn-settings-start').getBoundingClientRect(); return { x: r.left + r.width / 2, top: r.top + 3 }; });
                await page.evaluate(() => {
                    window._clk = [];
                    for (const t of ['pointerdown', 'mousedown', 'click', 'blur', 'resize']) addEventListener(t, (e) => window._clk.push(t + ':' + (e.target && (e.target.id || e.target.nodeName))), true);
                });
                try { execFileSync('swift', [click, String(b.x + g2.x), String(b.y + g2.top + 2)], { timeout: 180000 }); } catch (e) { /* reported below */ }
                await page.waitForTimeout(500);
                const menu = await page.evaluate(() => !!document.getElementById('context-menu'));
                const clk = await page.evaluate(() => window._clk);
                check('... a real click near its top opens its menu', menu, JSON.stringify([g2, b, clk, await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFocused())]));
                await page.keyboard.press('Escape');
            }
        }
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    // What floats over the page (dialogs, the guide, Find anything, menus, a
    // message, the tour's card at every stop) stays out of what the window
    // draws over its top: macOS 26's toolbar (its real height), or the
    // traffic lights where bridge.js put them; and under a theme (Snow
    // Leopard, 1984), out of its title and menu bars. At the window's
    // biggest and smallest, and in full screen on a Mac. (Needs fixing,
    // 2026-11-08: the tour went up under the toolbar, one more overlay
    // after others: style.css's --top-safe is for all of them now.)
    // The home page's top bar (jEditor, the version, Settings) makes room for
    // the traffic lights, and they're in line with it (bridge.js:
    // reportLights). (Needs fixing, 2026-11-08: the lights hung under the
    // jEditor logo there.) With macOS 26's toolbar, AppKit places them in
    // the same corner, which the room is for too.
    console.log('mac: the home page and the traffic lights');
    {
        // Without macOS 26's toolbar: bridge.js places the lights
        const { app, page, errors } = await launch(profile, [], { JEDITOR_NATIVE_TOOLBAR: '0' });
        const native = await page.evaluate(() => !!window.jeditorMac.nativeToolbar);
        // In jEditor's own look (a theme hides the lights)
        await page.evaluate(async () => { if (app.uiPrefs.skin) { Themes.choose(''); await new Promise(r => setTimeout(r, 800)); } });
        if (native) {
            console.log('        (skipped: with macOS 26\'s toolbar, AppKit places the lights)');
        } else {
            const miss = [];
            for (const [w, h] of [[1280, 860], [640, 480]]) {
                await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
                await page.waitForTimeout(600);
                const l = (await app.evaluate(() => global.jeditorLights()))[0];
                const r = await page.evaluate(() => {
                    const box = (e) => { const b = e.getBoundingClientRect(); return { name: e.className || e.id, left: b.left, top: b.top, right: b.right, bottom: b.bottom }; };
                    const bar = document.querySelector('.drop-zone:not(.hidden) .home-bar');
                    return bar && { brand: box(bar.querySelector('.home-brand')), parts: [...bar.children].filter(e => e.getClientRects().length && !e.classList.contains('home-gap')).map(box) };
                });
                if (!l || !r) { miss.push(`${w}×${h}: ${!l ? 'no lights reported' : 'no home bar'}`); continue; }
                const lights = { name: 'the traffic lights', left: l.x, top: l.y, right: l.x + 54, bottom: l.y + 14 };
                for (const o of overTopBar(r.parts, [lights])) miss.push(`${w}×${h}: ${o}`);
                const off = Math.abs((r.brand.top + r.brand.bottom) / 2 - (l.y + 7));
                if (off > 2) miss.push(`${w}×${h}: the lights ${Math.round(off)}px out of line with jEditor`);
            }
            check('the home page\'s top bar leaves room for the traffic lights, in line with them', miss.length === 0, miss.join('; '));
            await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 860));
        }
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: the window\'s top bar, kept clear');
    {
        // On a Mac, again without macOS 26's toolbar (as before macOS 26, or
        // when it's off): the traffic lights in the page's top row, for real
        const passes = [{ env: {}, themes: ['', 'snow/finder', 'mac84/finder'], tag: '' }];
        if (process.platform === 'darwin') passes.push({ env: { JEDITOR_NATIVE_TOOLBAR: '0' }, themes: [''], tag: ', without macOS 26\'s toolbar' });
        for (const pass of passes) {
            const { app, page, errors } = await launch(profile, [path.join(tmp, 'Glass')], pass.env);
            await loaded(page, 2);
            await page.evaluate(() => localStorage.setItem('jeditor.tour', JSON.stringify({ offered: true })));
            const native = await page.evaluate(() => !!window.jeditorMac.nativeToolbar);
            const size = (w, h) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setSize(w, h), [w, h]);
            const full = (on) => app.evaluate(({ BrowserWindow }, on) => BrowserWindow.getAllWindows()[0].setFullScreen(on), on);
            // What's over the top of the page now
            const bars = async (theme) => {
                if (theme) {
                    return page.evaluate(() => {
                        const r = document.getElementById('th-top').getBoundingClientRect();
                        return [{ name: 'the theme\'s title and menu bars', left: r.left, top: r.top, right: r.right, bottom: r.bottom }];
                    });
                }
                if (native) {
                    const d = await app.evaluate(({ BrowserWindow }) => global.jeditorToolbar.describe(BrowserWindow.getAllWindows()[0].getNativeWindowHandle()));
                    return d.toolbarHeight ? [{ name: 'the toolbar', left: 0, top: 0, right: 1e5, bottom: d.toolbarHeight }] : [];
                }
                const l = (await app.evaluate(() => global.jeditorLights()))[0];
                const fullscreen = await page.evaluate(() => document.documentElement.classList.contains('fullscreen'));
                // Three lights, 14px each, 20px apart (as above)
                return l && !fullscreen ? [{ name: 'the traffic lights', left: l.x, top: l.y, right: l.x + 54, bottom: l.y + 14 }] : [];
            };
            const over = [], unmeasured = [];
            const cases = [];
            for (const theme of pass.themes) for (const [w, h] of [[1280, 860], [640, 480]]) cases.push({ theme, w, h });
            if (process.platform === 'darwin') cases.push({ theme: '', w: 1280, h: 860, full: true });
            for (const c of cases) {
                const name = `${c.theme || 'jEditor\'s look'}, ${c.full ? 'full screen' : `${c.w}×${c.h}`}`;
                await page.evaluate(async (theme) => {
                    if ((app.uiPrefs.skin || '') !== theme) { Themes.choose(theme); await new Promise(r => setTimeout(r, 800)); }
                }, c.theme);
                await size(c.w, c.h);
                if (c.full) await full(true);
                await page.waitForTimeout(c.full ? 1500 : 600);
                const b = await bars(c.theme);
                if (!b.length && !c.full) unmeasured.push(name);
                const boxes = await floatingBoxes(page);
                for (const o of overTopBar(boxes, b)) over.push(`${name}: ${o}`);
                if (boxes.length < 15) unmeasured.push(`${name}: only ${boxes.length} (${boxes.map(x => x.name).join(', ')})`);
                if (c.full) { await full(false); await page.waitForTimeout(1500); }
            }
            await page.evaluate(() => { if (app.uiPrefs.skin) Themes.choose(''); });
            await size(1280, 860);
            check('dialogs, the guide, Find anything, menus, messages and the tour\'s card stay clear of the toolbar, the traffic lights and a theme\'s bars' + pass.tag, over.length === 0, over.slice(0, 8).join('; '));
            check('... each measured, with what\'s over the top known' + pass.tag, unmeasured.length === 0, unmeasured.join('; '));
            check('no JS errors' + pass.tag, errors.length === 0, errors.join('; '));
            await app.close();
        }
    }

    console.log('mac: the Photos library (a stand-in: JEDITOR_PHOTOS_LIBRARY)');
    {
        const lib = path.join(tmp, 'PhotosLibrary');
        for (const [album, n] of [['Wedding', 3], ['Favorites', 1], ['Birthday', 2]]) {
            fs.mkdirSync(path.join(lib, album), { recursive: true });
            for (let i = 1; i <= n; i++) fs.writeFileSync(path.join(lib, album, `IMG_000${i}.jpg`), JPEG);
        }
        // Two cameras' IMG_0001 in the whole library: both are there, under their own names
        const before = fs.readdirSync(path.join(lib, 'Wedding')).map(n => fs.readFileSync(path.join(lib, 'Wedding', n)).toString('base64')).join();
        const { app, page, errors } = await launch(path.join(tmp, 'profile-photos'), [], { JEDITOR_PHOTOS_LIBRARY: lib });
        await page.click('#home-all');
        await page.waitForSelector('#start-places .sb-row[data-path="photos-library:"]', { timeout: 10000 }).catch(() => { });
        const r = await page.evaluate(async () => {
            const box = document.getElementById('start-places');
            const row = () => box.querySelector('.sb-row[data-path="photos-library:"]');
            const had = !!row() && row().querySelector('.fr-name').textContent;
            row().querySelector('.fr-caret').click();
            for (let i = 0; i < 50 && !box.querySelector('.sb-row[data-path^="photos-library:album"]'); i++) await new Promise(r => setTimeout(r, 100));
            const albums = [...box.querySelectorAll('.sb-row[data-path^="photos-library:album"]')].map(r => [r.querySelector('.fr-name').textContent, r.querySelector('.sb-meta') ? r.querySelector('.sb-meta').textContent : '']);
            return { feature: Host.has('photosLibrary'), had, albums, perm: (await JEditorNative.permissions()).rows.map(r => r.id + ':' + r.state).join() };
        });
        check('Locations has the Photos library (photosLibrary), with its own row in the permissions window', r.feature && r.had === 'Photos library' && /photos:granted/.test(r.perm), JSON.stringify(r));
        check('... it opens out like a drive: Favorites first, then the albums by name, with how many photos', JSON.stringify(r.albums) === '[["Favorites","1"],["Birthday","2"],["Wedding","3"]]', JSON.stringify(r.albums));
        await page.click('#start-places .sb-row[data-path="photos-library:album:Wedding"] .sb-main');
        await loaded(page, 3);
        const o = await page.evaluate(async () => {
            for (let i = 0; i < 50 && !app.files.every(f => f.thumbnailUrl); i++) await new Promise(r => setTimeout(r, 100));
            await Places.drawCard();
            const card = document.getElementById('sb-card');
            const f = app.files[0];
            const data = await f.handle.getFile();
            const toast = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
            const writable = app.ensureWritable();
            const files = app.ensureWritable({ files: true });
            let made = 'no';
            try { await app.dirHandle.getFileHandle('New.jpg', { create: true }); made = 'yes'; } catch (e) { made = e.name; }
            return {
                name: app.dirHandle.name, n: app.files.length, names: app.files.map(x => x.name).sort().join(),
                readOnly: app.readOnlyMode, library: app.library, path: await JEditorNative.folderPath(app.dirHandle),
                thumbs: app.files.every(x => /^blob:/.test(x.thumbnailUrl || '')), size: f.size, got: data.size, type: data.type,
                cardName: card.querySelector('.sb-card-name').tagName, cardText: card.textContent,
                renameBtn: !!card.querySelector('[data-act="rename"]'), exportBtn: !!card.querySelector('[data-act="export"]'), revealBtn: !!card.querySelector('[data-act="reveal"]'),
                menu: Places.cardItems().map(i => i[0]).join('|'),
                writable, files, made, toast: toast(), fixed: app.fixedFiles,
                active: !!document.querySelector('.sb-row.active[data-path="photos-library:album:Wedding"]'),
                recent: await (async () => { for (let i = 0; i < 40; i++) { const l = await Recents.list(); const r = l.find(x => x.path === 'photos-library:album:Wedding'); if (r && (r.thumbs || []).length) return { name: r.name, thumbs: r.thumbs.length, handle: !!r.handle }; await new Promise(res => setTimeout(res, 250)); } return null; })()
            };
        });
        check('an album opens as the project: its photos, its name, its path photos-library:<id>', o.name === 'Wedding' && o.n === 3 && o.names === 'IMG_0001.jpg,IMG_0002.jpg,IMG_0003.jpg' && !o.readOnly && o.library && o.fixed && o.path === 'photos-library:album:Wedding', JSON.stringify(o));
        check('... thumbnails come from the library, and a photo is the library\'s own (size and date without reading it)', o.thumbs && o.size === o.got && o.got > 0 && o.type === 'image/jpeg', JSON.stringify(o));
        check('... its card has the album and no Finder, rename, pin or export', /Photos library/.test(o.cardText) && !/read-only/.test(o.cardText) && !o.renameBtn && !o.exportBtn && !o.revealBtn && !/Rename|Export|Pin|Finder/.test(o.menu), JSON.stringify(o));
        check('... its photos can be edited, but none added, renamed, moved or deleted (that\'s for Photos)', o.writable === true && o.files === false && /renamed, moved and deleted in Photos/.test(o.toast) && o.made === 'NotAllowedError', JSON.stringify(o));
        // An edit saved back: rotating a photo writes it into the library (a
        // Photos edit on the current version); the original is kept, and undo
        // saves the version before as one more edit
        const wed = (n) => fs.readFileSync(path.join(lib, 'Wedding', n));
        const ed = await page.evaluate(async () => {
            const f = app.files.find(x => x.name === 'IMG_0001.jpg');
            const ok = await app.rotateImage(f, 90);
            for (let i = 0; i < 50 && (f.isBusy || f._rotationQueue); i++) await new Promise(r => setTimeout(r, 100));
            const peek = f.handle.peek();
            const got = await f.handle.getFile();
            return { ok, size: got.size, peekSize: peek.size, modified: got.lastModified, undo: (app._undoStack || []).length };
        });
        const rotated = wed('IMG_0001.jpg');
        const orig = path.join(lib, '.originals', 'Wedding', 'IMG_0001.jpg');
        check('editing a library photo saves it back into the library, the original kept (as Photos keeps it)', ed.ok !== false && !rotated.equals(JPEG) && fs.existsSync(orig) && fs.readFileSync(orig).equals(JPEG) && ed.size === rotated.length && ed.peekSize === rotated.length && ed.undo > 0, JSON.stringify(ed));
        await page.evaluate(async () => {
            await app.undo();
            const f = app.files.find(x => x.name === 'IMG_0001.jpg');
            for (let i = 0; i < 50 && (f.isBusy || f._rotationQueue); i++) await new Promise(r => setTimeout(r, 100));
            await new Promise(r => setTimeout(r, 300));
        });
        const vers = fs.readdirSync(path.join(lib, '.versions', 'Wedding')).filter(n => n.startsWith('IMG_0001.jpg.'));
        check('... undo puts it back as it was, saved as one more edit (nothing in the library lost)', !wed('IMG_0001.jpg').equals(rotated) && vers.length === 2 && fs.readFileSync(path.join(lib, '.versions', 'Wedding', vers.sort()[1])).equals(rotated), JSON.stringify({ vers, same: wed('IMG_0001.jpg').equals(JPEG) }));
        const menus = await page.evaluate(() => {
            app.currentFile = app.files[0];
            const labels = (items) => items.map(i => i[0]).filter(l => typeof l === 'string').join('|');
            return { photo: labels(app.buildContextItems(null, true)), grid: labels(app.buildContextItems(null, false)) };
        });
        check('... its menus have no Move, Rename, Convert or Delete, and no Add to Photos (it\'s there)', /Turn and flip|Rotate left/.test(menus.photo) && /Adjust/.test(menus.photo) && !/Move|Rename|Convert|Delete|Add to Photos/.test(menus.photo) && !/New folder|Rename all|Clean up|Add all/.test(menus.grid) && !/—\|—/.test(menus.photo), JSON.stringify(menus));
        check('... it\'s marked in the sidebar, and it lies on home\'s table as a stack of its photos, kept by its path', o.active && o.recent && o.recent.name === 'Wedding' && o.recent.thumbs > 0 && !o.recent.handle, JSON.stringify(o));
        const whole = await page.evaluate(async () => {
            await Places.open('photos-library:');
            for (let i = 0; i < 50 && app.files.length !== 6; i++) await new Promise(r => setTimeout(r, 100));
            return { name: app.dirHandle.name, names: app.files.map(f => f.name).sort().join() };
        });
        check('Open on the Photos library: all of it, two photos of one name both there', whole.name === 'Photos library' && whole.names === 'IMG_0001 (2).jpg,IMG_0001 (3).jpg,IMG_0001.jpg,IMG_0002 (2).jpg,IMG_0002.jpg,IMG_0003.jpg', JSON.stringify(whole));
        const others = ['IMG_0002.jpg', 'IMG_0003.jpg'].map(n => wed(n).toString('base64')).join();
        check('... and the rest of the library is as it was: no photos or albums added, renamed or removed', before.split(',').slice(1).join() === others && fs.readdirSync(lib).filter(n => !n.startsWith('.')).sort().join() === 'Birthday,Favorites,Wedding' && fs.readdirSync(path.join(lib, 'Wedding')).sort().join() === 'IMG_0001.jpg,IMG_0002.jpg,IMG_0003.jpg');
        // Add to Photos library (photosAdd): a folder project's photos into an album named after it
        const order = path.join(tmp, 'Order 1207');
        fs.mkdirSync(order, { recursive: true });
        for (const n of ['scan 1.jpg', 'scan 2.jpg']) fs.writeFileSync(path.join(order, n), JPEG);
        await page.evaluate((p) => JEditorNative.openPath(p), order);
        await loaded(page, 2);
        const add = await page.evaluate(async () => {
            for (let i = 0; i < 50 && app.isLoading; i++) await new Promise(r => setTimeout(r, 100));
            const can = Host.has('photosAdd') && app.canAddToPhotos();
            const added = await app.addToPhotos(app.files);
            return { can, added, toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ') };
        });
        const album = path.join(lib, 'Order 1207');
        check('Add to Photos library: a project\'s photos go in as they are, in an album named after it', add.can && add.added === 2 && fs.existsSync(album) && fs.readdirSync(album).sort().join() === 'scan 1.jpg,scan 2.jpg' && fs.readFileSync(path.join(album, 'scan 1.jpg')).equals(JPEG) && /Added 2 photos to the Photos library \(the album “Order 1207”\)/.test(add.toast), JSON.stringify(add));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();

        // The owner's beta 173: macOS asks, and once allowed the library
        // opens from home, home goes (never left over the grid), and it opens
        // again from home and from the sidebar
        console.log('mac: the Photos library from home, macOS asking first');
        {
            // Every photo in it (the earlier test added an album)
            const all = fs.readdirSync(lib, { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.'))
                .reduce((n, d) => n + fs.readdirSync(path.join(lib, d.name)).filter(f => /\.jpe?g$/i.test(f)).length, 0);
            const asked = await launch(path.join(tmp, 'profile-photos-ask'), [], { JEDITOR_PHOTOS_LIBRARY: lib, JEDITOR_PHOTOS_AUTH: 'ask' });
            const shown = () => asked.page.evaluate(() => ({
                home: !document.getElementById('drop-zone').classList.contains('hidden'),
                sheet: !document.getElementById('home-places').classList.contains('hidden'),
                grid: !document.getElementById('main-interface').classList.contains('hidden'),
                name: app.dirHandle && app.dirHandle.name, n: app.files.length
            }));
            await asked.page.click('#home-all');
            await asked.page.waitForSelector('#start-places .sb-row[data-path="photos-library:"] [data-act="open"]', { timeout: 10000 }).catch(() => { });
            const before = await asked.page.evaluate(async () => (await JEditorNative.photosAccess(false)));
            await asked.page.click('#start-places .sb-row[data-path="photos-library:"] [data-act="open"]');
            await loaded(asked.page, all).catch(() => { });
            const first = await shown();
            check('home: Open on the Photos library asks macOS, then opens it, and home goes', before === 'ask' && first.name === 'Photos library' && first.n === all && first.grid && !first.home && !first.sheet, JSON.stringify({ before, first }));
            // Home, and open it again from there
            await asked.page.evaluate(() => app.goHome());
            await asked.page.waitForSelector('#drop-zone:not(.hidden)', { timeout: 5000 }).catch(() => { });
            await asked.page.evaluate(() => Places.open('photos-library:'));
            await loaded(asked.page, all).catch(() => { });
            const again = await shown();
            check('... and again from home after going back to it', again.name === 'Photos library' && again.n === all && again.grid && !again.home, JSON.stringify(again));
            // Its stack on home's table opens it too (its photos kept once
            // they're made, while it's open: recents.js keepThumbs)
            await asked.page.evaluate(async () => {
                for (let i = 0; i < 60; i++) {
                    const r = (await Recents.list()).find(x => x.path === 'photos-library:');
                    if (r && (r.thumbs || []).length) return;
                    await new Promise(res => setTimeout(res, 250));
                }
            });
            await asked.page.evaluate(() => app.goHome());
            await asked.page.waitForSelector('#drop-zone:not(.hidden)', { timeout: 5000 }).catch(() => { });
            const stack = await asked.page.evaluate(async () => {
                // Its photos are kept in the background once they're made (recents.js: keepThumbs)
                const find = () => [...document.querySelectorAll('#recent-list li')].find(l => l.querySelector('.recent-name').textContent === 'Photos library');
                for (let i = 0; i < 60 && !(find() && find().querySelector('.recent-print img')); i++) await new Promise(r => setTimeout(r, 250));
                const li = find();
                if (!li) return null;
                const pics = li.querySelectorAll('.recent-print img').length, ghost = li.classList.contains('ghosted');
                li.querySelector('.recent-open').click();
                return { pics, ghost };
            });
            await loaded(asked.page, all).catch(() => { });
            const fromStack = await shown();
            check('... and from its stack on home, which shows its photos (not empty prints)', !!stack && stack.pics > 0 && !stack.ghost && fromStack.name === 'Photos library' && fromStack.n === all && !fromStack.home, JSON.stringify({ stack, fromStack }));
            // A folder project open, then the library from the sidebar
            const pics = makeOrder(tmp, 'Pictures', 2);
            await asked.page.evaluate((p) => JEditorNative.openPath(p), pics);
            await loaded(asked.page, 3).catch(() => { });
            await asked.page.evaluate(() => Places.open('photos-library:album:Birthday'));
            await loaded(asked.page, 2).catch(() => { });
            const side = await shown();
            check('... from the sidebar over a folder project: the album, with home hidden', side.name === 'Birthday' && side.n === 2 && side.grid && !side.home, JSON.stringify(side));
            check('... no JS errors', asked.errors.length === 0, asked.errors.join('; '));
            await asked.app.close();
        }
        console.log('mac: the Photos library, not allowed');
        {
            const no = await launch(path.join(tmp, 'profile-photos-no'), [], { JEDITOR_PHOTOS_LIBRARY: lib, JEDITOR_PHOTOS_AUTH: 'denied' });
            const r = await no.page.evaluate(async () => {
                let asked = null;
                UI.confirm = async (o) => { asked = o; return false; };
                await Places.open('photos-library:');
                return {
                    asked: asked && asked.title, ok: asked && asked.ok, open: !!app.dirHandle, n: app.files.length,
                    home: !document.getElementById('drop-zone').classList.contains('hidden'),
                    grid: !document.getElementById('main-interface').classList.contains('hidden')
                };
            });
            check('not allowed: it says so and offers System Settings, opens nothing, and home stays', /isn't allowed to see the Photos library/.test(r.asked || '') && r.ok === 'Open Settings' && !r.open && r.n === 0 && r.home && !r.grid, JSON.stringify(r));
            check('... no JS errors', no.errors.length === 0, no.errors.join('; '));
            await no.app.close();
        }
    }

        console.log('mac: permissions, the first time');
    {
        const vols = path.join(tmp, 'PermVolumes');
        fs.mkdirSync(path.join(vols, 'Card'), { recursive: true });
        const profile2 = path.join(tmp, 'profile-perm');
        const first = await launch(profile2, [], { JEDITOR_SKIP_PERMISSIONS: '', JEDITOR_VOLUMES: vols });
        // Its own folders, so a real Mac never stops to ask here
        const homes = path.join(tmp, 'PermHome');
        const dirs = ['desktop', 'documents', 'downloads'].map(k => [k, path.join(homes, k)]);
        dirs.forEach(([, d]) => fs.mkdirSync(d, { recursive: true }));
        await first.app.evaluate(({ app }, dirs) => { for (const [k, d] of dirs) app.setPath(k, d); }, dirs);
        await first.page.waitForSelector('#permissions-panel:not(.hidden)', { timeout: 10000 }).catch(() => { });
        const rows = () => first.page.evaluate(() => [...document.querySelectorAll('#perm-list .perm-row')].map(r => [r.dataset.id, r.dataset.state, r.querySelector('.perm-act').textContent.trim()]));
        await first.page.evaluate(() => Permissions.refresh());
        const before = await rows();
        const full = before.find(r => r[0] === 'full');
        // (and the Photos library's, on a Mac with the native module: before Full Disk Access)
        check('the first time, it opens on its own: folders, drives, Full Disk Access', JSON.stringify(before.map(r => r[0]).filter(id => id !== 'photos')) === '["folders","volumes","full"]' && await first.page.evaluate(() => Permissions.isOpen()), JSON.stringify(before));
        if (full && full[1] === 'granted') {
            check('... with Full Disk Access, everything is on (but the Photos library, which asks on its own)', before.filter(r => r[0] !== 'photos').every(r => r[1] === 'granted'), JSON.stringify(before));
        } else {
            check('... each asks (Allow…), Full Disk Access opens System Settings', before[0][1] === 'ask' && before[0][2] === 'Allow…' && before[1][1] === 'ask' && full[2] === 'Open Settings', JSON.stringify(before));
            await first.page.click('#perm-list .perm-row[data-id="folders"] button');
            await first.page.waitForFunction(() => document.querySelector('#perm-list .perm-row[data-id="folders"]').dataset.state !== 'ask', null, { timeout: 10000 }).catch(() => { });
            check('Allow… asks, and then it says On', (await rows())[0][1] === 'granted' && (await rows())[0][2] === 'On', JSON.stringify(await rows()));
            const opened = await first.app.evaluate(async ({ shell, BrowserWindow }) => {
                global.openedUrls = [];
                shell.openExternal = async (u) => { global.openedUrls.push(u); };
                return true;
            });
            await first.page.click('#perm-list .perm-row[data-id="full"] button');
            await first.page.waitForTimeout(300);
            const urls = await first.app.evaluate(() => global.openedUrls);
            check('Open Settings goes to Privacy & Security → Full Disk Access', opened && urls.length === 1 && /Privacy_AllFiles/.test(urls[0]), JSON.stringify(urls));
        }
        await first.page.click('#perm-done');
        check('Done closes it', !(await first.page.evaluate(() => Permissions.isOpen())));
        check('no JS errors', first.errors.length === 0, first.errors.join('; '));
        await first.app.close();

        const again = await launch(profile2, [], { JEDITOR_SKIP_PERMISSIONS: '', JEDITOR_VOLUMES: vols });
        await again.page.waitForTimeout(1500);
        const auto = await again.page.evaluate(() => Permissions.isOpen());
        await again.page.evaluate(() => { app.toggleCustomizePanel(true); document.querySelector('[data-page="general"]').click(); });
        await again.page.click('#cust-permissions');
        await again.page.waitForSelector('#permissions-panel:not(.hidden)', { timeout: 5000 }).catch(() => { });
        check('only the first time on its own; then from Settings → General → Permissions', !auto && await again.page.evaluate(() => Permissions.isOpen()));
        check('no JS errors', again.errors.length === 0, again.errors.join('; '));
        await again.app.close();
    }

    console.log('mac: updates');
    {
        const port = releaseServer.address().port;
        const dmg = crypto.randomBytes(3 * 1024 * 1024 + 17);
        const release = (digest) => ({
            tag_name: 'v9.1.0', body: '## What\'s new\n- Faster\n- Better',
            assets: [
                { name: 'jEditor-Setup-9.1.0.exe', browser_download_url: `http://127.0.0.1:${port}/setup`, size: 1 },
                { name: 'jEditor-9.1.0-mac.dmg', browser_download_url: `http://127.0.0.1:${port}/dmg`, size: dmg.length, digest: 'sha256:' + digest }
            ]
        });
        releases.files['/dmg'] = dmg;
        releases.latest = release(crypto.createHash('sha256').update(dmg).digest('hex'));
        const downloads = path.join(tmp, 'Downloads');
        fs.mkdirSync(downloads);
        const { app, page, errors } = await launch(profile);
        await app.evaluate(({ app, shell }, d) => {
            app.setPath('downloads', d);
            global.opened = [];
            shell.openPath = async (p) => { global.opened.push(p); return ''; };
            global.realQuit = app.quit;
            app.quit = () => { global.quitAsked = true; };
        }, downloads);
        const r = await page.evaluate(async () => {
            const shown = getComputedStyle(document.querySelector('[data-page="updates"]')).display !== 'none';
            const check = await JEditorNative.checkUpdate();
            const seen = [];
            await JEditorNative.installUpdate((got, total) => seen.push([got, total]));
            return { shown, check, seen };
        });
        await new Promise(res => setTimeout(res, 1800));
        const main = await app.evaluate(() => ({ opened: global.opened, quit: !!global.quitAsked }));
        const file = path.join(downloads, 'jEditor-9.1.0-mac.dmg');
        check('Settings has Updates', r.shown);
        check('a newer release is found, with its notes', r.check.newer && r.check.version === '9.1.0' && /Faster/.test(r.check.notes), JSON.stringify(r.check));
        check('its .dmg downloads (progress as it goes), checked against its SHA-256', fs.existsSync(file) && fs.readFileSync(file).equals(dmg) && r.seen.length >= 2 && r.seen.every(([got, total], i) => total === dmg.length && (!i || got > r.seen[i - 1][0])) && r.seen[r.seen.length - 1][0] === dmg.length, JSON.stringify(r.seen));
        check('... opens in Finder, and jEditor quits so it can be replaced', main.opened.join() === file && main.quit, JSON.stringify(main));

        // A damaged download is thrown away; an older release isn't offered
        fs.rmSync(file);
        releases.latest = release('0'.repeat(64));
        const bad = await page.evaluate(async () => {
            await JEditorNative.checkUpdate();
            return JEditorNative.installUpdate(() => { }).then(() => 'installed', e => e.message);
        });
        check('a damaged download says so, and leaves nothing behind', /damaged/.test(bad) && fs.readdirSync(downloads).length === 0, bad + ' ' + fs.readdirSync(downloads).join());
        releases.latest = { ...release('0'.repeat(64)), tag_name: 'v1.0.0' };
        const old = await page.evaluate(() => JEditorNative.checkUpdate().then(r => r.newer));
        check('an older release isn\'t offered', old === false);

        // Beta builds: betas count too, but never a draft, and a release
        // is newer than its own betas
        const stable = { ...release('0'.repeat(64)), tag_name: 'v9.1.0' };
        releases.latest = stable;
        releases.all = [
            { ...release('0'.repeat(64)), tag_name: 'v9.3.0-beta.1', draft: true },
            { ...release('0'.repeat(64)), tag_name: 'v9.2.0-beta.2', prerelease: true },
            { ...release('0'.repeat(64)), tag_name: 'v9.2.0-beta.1', prerelease: true },
            stable,
            { tag_name: 'v9.4.0-beta.1', prerelease: true, assets: [] }
        ];
        const tags = await page.evaluate(async () => [
            (await JEditorNative.checkUpdate()).tag,
            (await JEditorNative.checkUpdate({ beta: true })).tag
        ]);
        check('Beta builds: the newest beta with this app in it (not a draft); off, the release', tags.join() === 'v9.1.0,v9.2.0-beta.2', tags.join());
        releases.all.unshift({ ...release('0'.repeat(64)), tag_name: 'v9.2.0' });
        const after = await page.evaluate(async () => (await JEditorNative.checkUpdate({ beta: true })).tag);
        check('... and its release, once out, is newer than the betas', after === 'v9.2.0', after);
        const ui = await page.evaluate(async () => {
            app.uiPrefs.betaUpdates = true;
            await Updates.check({ manual: false });
            return { status: document.getElementById('upd-status').textContent, shown: getComputedStyle(document.getElementById('upd-beta').closest('.set-row')).display !== 'none' };
        });
        check('Settings → Updates has Beta builds, and says what it found', ui.shown && /jEditor 9\.2\.0 is available/.test(ui.status), JSON.stringify(ui));
        releases.all = null;
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.evaluate(({ app }) => { app.quit = global.realQuit; });
        await app.close();
    }

    // On a real Mac: the update put in place of the app, from a real .dmg
    if (process.platform === 'darwin') {
        console.log('mac: updating in place (no Developer ID)');
        const { execFileSync } = require('child_process');
        const port = releaseServer.address().port;
        // A tiny app, signed ad hoc as jEditor's own builds are
        const makeApp = (dir, marker, sign = true) => {
            const app = path.join(dir, 'jEditor.app');
            fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
            fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>CFBundleExecutable</key><string>jEditor</string><key>CFBundleIdentifier</key><string>test.jeditor</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>`);
            fs.writeFileSync(path.join(app, 'Contents', 'MacOS', 'jEditor'), '#!/bin/sh\necho ' + marker + '\n', { mode: 0o755 });
            if (sign) execFileSync('codesign', ['-s', '-', '--force', app]);
            return app;
        };
        const apps = path.join(tmp, 'Applications');
        fs.mkdirSync(apps);
        const installed = makeApp(apps, 'old');
        const dmgFor = (marker, sign) => {
            const src = path.join(tmp, 'dmg-src-' + marker);
            fs.mkdirSync(src);
            makeApp(src, marker, sign);
            const dmgFile = path.join(tmp, marker + '.dmg');
            execFileSync('hdiutil', ['create', '-quiet', '-fs', 'HFS+', '-srcfolder', src, '-format', 'UDZO', dmgFile]);
            return fs.readFileSync(dmgFile);
        };
        const good = dmgFor('new', true);
        releases.files['/dmg-good'] = good;
        releases.latest = {
            tag_name: 'v9.5.0', body: '- In place',
            assets: [{ name: 'jEditor-9.5.0-mac.dmg', browser_download_url: `http://127.0.0.1:${port}/dmg-good`, size: good.length, digest: 'sha256:' + crypto.createHash('sha256').update(good).digest('hex') }]
        };
        const { app, page, errors } = await launch(path.join(tmp, 'profile-inplace'), [], { JEDITOR_APP_BUNDLE: installed });
        await app.evaluate(({ app, shell }) => {
            global.realQuit = app.quit;
            app.quit = () => { global.quitAsked = true; };
            app.relaunch = () => { global.relaunched = true; };
            global.opened = [];
            shell.openPath = async (p) => { global.opened.push(p); return ''; };
        });
        const r = await page.evaluate(async () => { await JEditorNative.checkUpdate(); return JEditorNative.installUpdate(() => { }); });
        await new Promise(res => setTimeout(res, 1800));
        const main = await app.evaluate(() => ({ relaunched: !!global.relaunched, quit: !!global.quitAsked, opened: global.opened }));
        const now = fs.readFileSync(path.join(installed, 'Contents', 'MacOS', 'jEditor'), 'utf8');
        check('the update goes in place of the app (checked with codesign), and jEditor opens again', r.inPlace && /new/.test(now) && main.relaunched && main.quit && !main.opened.length, JSON.stringify({ r, main, now }));
        await new Promise(res => setTimeout(res, 500));
        check('... leaving nothing beside it', fs.readdirSync(apps).join() === 'jEditor.app', fs.readdirSync(apps).join());

        // An app that doesn't check out isn't put in: the .dmg opens in Finder
        const bad = dmgFor('broken', false);
        releases.files['/dmg-bad'] = bad;
        releases.latest = {
            tag_name: 'v9.6.0', body: '- Broken',
            assets: [{ name: 'jEditor-9.6.0-mac.dmg', browser_download_url: `http://127.0.0.1:${port}/dmg-bad`, size: bad.length, digest: 'sha256:' + crypto.createHash('sha256').update(bad).digest('hex') }]
        };
        const downloads = path.join(tmp, 'Downloads-inplace');
        fs.mkdirSync(downloads);
        await app.evaluate(({ app }, d) => { app.setPath('downloads', d); global.relaunched = false; }, downloads);
        const r2 = await page.evaluate(async () => { await JEditorNative.checkUpdate(); return JEditorNative.installUpdate(() => { }); });
        const main2 = await app.evaluate(() => ({ relaunched: !!global.relaunched, opened: global.opened }));
        const still = fs.readFileSync(path.join(installed, 'Contents', 'MacOS', 'jEditor'), 'utf8');
        check('an app that doesn\'t check out isn\'t put in: the .dmg opens in Finder instead', r2.inPlace === false && /new/.test(still) && !main2.relaunched && main2.opened.length === 1 && /9\.6\.0/.test(main2.opened[0]) && fs.readdirSync(apps).join() === 'jEditor.app', JSON.stringify({ r2, main2 }));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.evaluate(({ app }) => { app.quit = global.realQuit; });
        await app.close();
    }

    console.log('mac: Recent kept on disk (the page\'s storage cleared)');
    {
        // The owner, 22 November: clearing the cache lost every project
        // ("we never want our users to have to re add their projects").
        // Recent is kept in recent.json in the app's storage as well: the
        // page's own storage wiped, it comes back at the next start, on the
        // home page, and opens by its path
        const prof = path.join(tmp, 'profile-recent');
        const kept = makeOrder(tmp, 'Kept Order', 2);
        let { app, page, errors } = await launch(prof);
        await page.evaluate((p) => JEditorNative.openPath(p), kept);
        await loaded(page, 3);
        await page.waitForFunction(async () => {
            try { return /Kept Order/.test(await (await (await (await FolderCache.native().dataDir()).getFileHandle('recent.json')).getFile()).text()); } catch (e) { return false; }
        }, null, { timeout: 10000 }).catch(() => null);
        const onDisk = await page.evaluate(async () => {
            try { return JSON.parse(await (await (await (await FolderCache.native().dataDir()).getFileHandle('recent.json')).getFile()).text()).folders; } catch (e) { return null; }
        });
        // The page's storage wiped
        await page.evaluate(async () => { const all = await Recents.all(); await Recents.tx('readwrite', s => all.forEach(r => s.delete(r.id))); });
        await app.close();
        ({ app, page, errors } = await launch(prof));
        await page.evaluate(() => Recents.restored);
        await page.waitForFunction(() => !!document.querySelector('#recent-list .recent-open'), null, { timeout: 10000 }).catch(() => null);
        const back = await page.evaluate(async () => (await Recents.list()).map(r => ({ name: r.name, path: r.path, handle: !!r.handle })));
        const at = await page.evaluate(() => {
            const b = document.querySelector('#recent-list .recent-open');
            if (!b) return null;
            const r = b.getBoundingClientRect();
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        if (at) await page.mouse.click(at.x, at.y);
        const opened = at && await loaded(page, 3).then(() => true).catch(() => false);
        check('Recent is kept on disk too, with each project\'s path', Array.isArray(onDisk) && onDisk.length === 1 && onDisk[0].path === kept, JSON.stringify(onDisk));
        check('... the page\'s storage wiped, it\'s back on the home page at the next start, and opens by its path', back.length === 1 && back[0].path === kept && !back[0].handle && opened,
            JSON.stringify({ back, at, opened }));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('linux: the same app, with Linux\'s words, and an AppImage that updates itself');
    {
        const port = releaseServer.address().port;
        const image = crypto.randomBytes(2 * 1024 * 1024 + 5);
        releases.files['/appimage'] = image;
        releases.latest = {
            tag_name: 'v9.2.0', body: '- Linux',
            assets: [
                { name: 'jEditor-9.1.0-mac.dmg', browser_download_url: `http://127.0.0.1:${port}/dmg`, size: 1 },
                { name: 'jEditor-9.2.0-linux.AppImage', browser_download_url: `http://127.0.0.1:${port}/appimage`, size: image.length, digest: 'sha256:' + crypto.createHash('sha256').update(image).digest('hex') }
            ]
        };
        const appImage = path.join(tmp, 'jEditor.AppImage');
        fs.writeFileSync(appImage, 'the old one');
        const { app, page, errors } = await launch(path.join(tmp, 'profile-linux'), [smith], { JEDITOR_PLATFORM: 'linux', APPIMAGE: appImage });
        await loaded(page, 4);
        await app.evaluate(({ app }) => {
            global.realQuit = app.quit;
            app.quit = () => { global.quitAsked = true; };
            app.relaunch = (o) => { global.relaunched = o.execPath; };
        });
        const r = await page.evaluate(async () => {
            await JEditorNative.checkUpdate();
            await JEditorNative.installUpdate(() => { });
            return {
                platform: Host.platform(), data: document.documentElement.dataset.platform,
                badge: document.querySelector('#app-title .app-version').textContent,
                files: Host.say('Show in {files}'), keys: Host.say('Ctrl+Z to undo'), computer: Host.say('{computer}'),
                updates: Host.has('updates'), scan: Host.has('scan'), recycle: Host.has('recycle')
            };
        });
        await new Promise(res => setTimeout(res, 1800));
        const main = await app.evaluate(() => ({ relaunched: global.relaunched, quit: !!global.quitAsked }));
        check('the Linux app, with Linux\'s words: Files, Ctrl', r.platform === 'linux' && r.data === 'linux' && r.badge.startsWith('Linux · ') && r.files === 'Show in Files' && r.keys === 'Ctrl+Z to undo' && r.computer === 'this computer', JSON.stringify(r));
        check('no Windows-only features', r.updates && !r.scan && !r.recycle, JSON.stringify(r));
        check('the new AppImage replaces this one, runnable, and jEditor restarts in it', fs.readFileSync(appImage).equals(image) && (fs.statSync(appImage).mode & 0o111) !== 0 && main.relaunched === appImage && main.quit, JSON.stringify(main));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.evaluate(({ app }) => { app.quit = global.realQuit; });
        await app.close();
    }

    console.log('linux: a theme, in a window without the system\'s frame');
    {
        const profileT = path.join(tmp, 'profile-linux-theme');
        const { app, page, errors } = await launch(profileT, [smith], { JEDITOR_PLATFORM: 'linux' });
        await loaded(page, 4);
        const bounds = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().map(w => w.getBounds()));
        const before = await bounds();
        // Linux can't take a frame off an open window: a new one takes its place
        const swap = async (win, theme) => {
            const next = app.waitForEvent('window');
            await win.evaluate((t) => { Themes.choose(t); }, theme);
            const w = await next;
            await w.waitForFunction(() => typeof app !== 'undefined' && app.elements && !app.isLoading && app.files.length === 4, null, { timeout: 20000 });
            await w.waitForTimeout(500);
            return w;
        };
        const themed = await swap(page, 'xp/royale');
        const kept = JSON.parse(fs.readFileSync(path.join(profileT, 'mac.json'), 'utf8'));
        const r = await themed.evaluate(() => ({ skin: document.documentElement.dataset.skin, name: app.dirHandle.name, bar: !!document.getElementById('th-titlebar'), has: Host.has('themes') }));
        const after = await bounds();
        check('a theme on Linux: the window opens again without its frame, on the same project, where it was', r.has && r.skin === 'xp' && r.bar && r.name === 'Smith Order' && kept.themed === true && after.length === 1 && JSON.stringify(after[0]) === JSON.stringify(before[0]), JSON.stringify({ r, kept: kept.themed, before, after }));
        // (xvfb has no window manager to maximise with: what's asked is checked)
        // (a window that fills the screen counts as maximised on a Mac: the button unmaximises it)
        await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; global.asked = []; for (const k of ['maximize', 'unmaximize', 'minimize']) w[k] = () => global.asked.push(k); });
        await themed.evaluate(() => { Themes.window('maximize'); Themes.window('minimize'); });
        await themed.waitForTimeout(300);
        const asked = await app.evaluate(() => global.asked.join());
        check('... and its title bar\'s buttons work the window', /^(maximize|unmaximize),minimize$/.test(asked), asked);
        const plain = await swap(themed, '');
        const back = await plain.evaluate(() => ({ skin: document.documentElement.dataset.skin || '', name: app.dirHandle.name }));
        const kept2 = JSON.parse(fs.readFileSync(path.join(profileT, 'mac.json'), 'utf8'));
        check('... and jEditor\'s look again: the system\'s frame back, the project still open', back.skin === '' && back.name === 'Smith Order' && kept2.themed === false && (await bounds()).length === 1, JSON.stringify({ back, kept: kept2.themed }));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('linux: installed from the .deb, updated with the system\'s installer');
    {
        const port = releaseServer.address().port;
        const deb = crypto.randomBytes(1024 * 1024 + 3);
        releases.files['/deb'] = deb;
        releases.latest = {
            tag_name: 'v9.3.0', body: '- Packages',
            assets: [
                { name: 'jEditor-9.3.0-linux.AppImage', browser_download_url: `http://127.0.0.1:${port}/appimage`, size: 1 },
                { name: 'jEditor-9.3.0-linux.deb', browser_download_url: `http://127.0.0.1:${port}/deb`, size: deb.length, digest: 'sha256:' + crypto.createHash('sha256').update(deb).digest('hex') }
            ]
        };
        // pkexec, as it would run the installer: what it was asked, and the package
        const pk = path.join(tmp, 'pkexec');
        const asked = path.join(tmp, 'pkexec-args'), got = path.join(tmp, 'pkexec-package');
        const fakePkexec = (code) => fs.writeFileSync(pk, `#!/bin/sh\necho "$@" > "${asked}"\nfor a; do last="$a"; done\ncp "$last" "${got}"\nexit ${code}\n`, { mode: 0o755 });
        fakePkexec(0);
        const downloads = path.join(tmp, 'Downloads-deb');
        fs.mkdirSync(downloads);
        const { app, page, errors } = await launch(path.join(tmp, 'profile-deb'), [], { JEDITOR_PLATFORM: 'linux', JEDITOR_LINUX_PACKAGE: 'deb', JEDITOR_PKEXEC: pk });
        await app.evaluate(({ app, shell }, d) => {
            app.setPath('downloads', d);
            global.realQuit = app.quit;
            app.quit = () => { global.quitAsked = true; };
            app.relaunch = () => { global.relaunched = true; };
            global.opened = [];
            shell.openPath = async (p) => { global.opened.push(p); return ''; };
        }, downloads);
        const r = await page.evaluate(async () => {
            const updates = Host.has('updates');
            const shown = getComputedStyle(document.querySelector('[data-page="updates"]')).display !== 'none';
            await JEditorNative.checkUpdate();
            const res = await JEditorNative.installUpdate(() => { });
            return { updates, shown, res };
        });
        await new Promise(res => setTimeout(res, 1800));
        const main = await app.evaluate(() => ({ relaunched: !!global.relaunched, quit: !!global.quitAsked, opened: global.opened }));
        const args = fs.readFileSync(asked, 'utf8').trim();
        check('Settings → Updates on a .deb install too', r.updates && r.shown, JSON.stringify(r));
        check('the new .deb (checked) is installed with the system\'s installer, asking for the password, and jEditor opens again',
            r.res.inPlace && /^\/usr\/bin\/(apt-get install -y --allow-downgrades|dpkg -i) \S+jEditor-9\.3\.0-linux\.deb$/.test(args) && fs.readFileSync(got).equals(deb) && main.relaunched && main.quit && !main.opened.length,
            JSON.stringify({ args, main }));
        // The password not given: the package opens with the software installer
        fakePkexec(126);
        await app.evaluate(() => { global.relaunched = false; });
        const r2 = await page.evaluate(async () => { await JEditorNative.checkUpdate(); return JEditorNative.installUpdate(() => { }); });
        const main2 = await app.evaluate(() => ({ relaunched: !!global.relaunched, opened: global.opened }));
        check('... and when it isn\'t installed (no password), it opens with the software installer instead', r2.inPlace === false && !main2.relaunched && main2.opened.length === 1 && fs.readFileSync(main2.opened[0]).equals(deb), JSON.stringify({ r2, main2 }));
        check('no JS errors', errors.length === 0, errors.join('; '));
        await app.evaluate(({ app }) => { app.quit = global.realQuit; });
        await app.close();
    }

    console.log('mac: Paint: Free transform and Warp on a text layer hug its letters');
    {
        const dir = path.join(tmp, 'Text box');
        fs.mkdirSync(dir);
        fs.writeFileSync(path.join(dir, 'plain.png'), makePng(400, 300, [128, 128, 128]));
        const { app, page, errors } = await launch(profile, [dir]);
        await loaded(page, 1);
        const r = await page.evaluate(async () => {
            let step = 'start';
            try {
                const until = async (fn, ms = 15000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timed out'); await new Promise(res => setTimeout(res, 50)); } };
                app.openSingle(app.files[0]);
                await app.enterPaint();
                await until(() => PaintEditor.ready);
                const P = PaintEditor, ta = document.getElementById('paint-text'), st = document.getElementById('paint-stage');
                P.opts.snap = false;
                const sc = (q) => { const sp = P.V().transformPoint(q); const rr = P.canvas.getBoundingClientRect(); return { clientX: rr.left + sp.x, clientY: rr.top + sp.y }; };
                const click = (q) => {
                    st.dispatchEvent(new PointerEvent('pointerdown', { ...sc(q), pointerId: 1, bubbles: true, button: 0 }));
                    st.dispatchEvent(new PointerEvent('pointerup', { ...sc(q), pointerId: 1, bubbles: true }));
                };
                // The letters' box read from the layer's pixels, on a copy
                const inked = (l) => { const c = P.newCanvas(); c.getContext('2d').drawImage(l.canvas, 0, 0); return P.contentBox(c); };
                const out = { W: P.W, H: P.H, dpr: devicePixelRatio, fonts: {} };
                // jEditor's own (as the Font list keeps them), then fonts every
                // Mac has (#309's system fonts), each its own layer, a row apart
                const FONTS = [['Sans', 'system-ui, sans-serif'], ['Serif', 'Georgia, serif'], ['Mono', '"Courier New", monospace'], ['Helvetica', 'Helvetica'], ['Menlo', 'Menlo']];
                for (const [name, font] of FONTS) {
                    const y = 12 + FONTS.findIndex(([n]) => n === name) * 56;
                    step = name;
                    P.setTool('text');
                    Object.assign(P.opts, { font, fontSize: 40, bold: false, italic: false, opacity: 100, outline: 0, align: 'left' });
                    P.cur = 0;
                    click({ x: 60, y });
                    await new Promise(res => setTimeout(res, 30));
                    ta.value = 'Warp me';
                    ta.dispatchEvent(new Event('input'));
                    ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, metaKey: true, bubbles: true }));
                    await new Promise(res => setTimeout(res, 30));
                    const l = P.layer();
                    if (!l.text || l.text.font !== font) { out.fonts[name] = 'no new text layer'; continue; }
                    // Its pixels as drawn, the box from its words, and the
                    // box Free transform and Warp give it (in layer px)
                    const px = inked(l), ink = P.textInk(l.text);
                    P.freeTransform();
                    const f = P.float;
                    const tf = f && f.from ? { ...f.from } : null;
                    const box = document.getElementById('paint-options'), mode = box.querySelector('.paint-tf-mode');
                    if (mode) { mode.value = 'warp'; mode.dispatchEvent(new Event('change')); }
                    const m = P.float && P.float.mesh;
                    const warp = m ? (() => { const q = [m[0], m[3], m[15], m[12]].map(v => P.Ci.transformPoint(v)); return { x: Math.round(q[0].x), y: Math.round(q[0].y), w: Math.round(q[1].x - q[0].x), h: Math.round(q[3].y - q[0].y) }; })() : null;
                    P.cancelFloat();
                    out.fonts[name] = { px, ink, tf, warp };
                }
                app.cancelPaint();
                return out;
            } catch (e) { return { error: step + ': ' + e.message + ' ' + e.stack }; }
        });
        const R = JSON.stringify(r);
        console.log('    ' + R);
        const fonts = r.fonts ? Object.values(r.fonts) : [];
        // Within a few px of where the letters are (anti-aliasing, the outline's pad)
        const near = (a, b, d = 4) => a && b && Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d && Math.abs(a.w - b.w) <= 2 * d && Math.abs(a.h - b.h) <= 2 * d;
        check('Free transform on a text layer: its box is the letters\', not the canvas, in jEditor\'s fonts and the Mac\'s', !r.error && fonts.length === 5 && fonts.every(x => x.px && x.tf && near(x.tf, x.px) && x.tf.w < r.W / 2 && x.tf.h < r.H / 2), R);
        check('... each in its own font (the fonts measured aren\'t all one)', !r.error && new Set(fonts.map(x => x.px && x.px.w)).size >= 3, R);
        check('... and Warp\'s 16 points go over just the letters too', !r.error && fonts.every(x => x.warp && near(x.warp, x.px)), R);
        check('Paint text box: no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    console.log('mac: photos dragged onto the sidebar\'s places (moved on the same drive, copied onto another), and out of jEditor as files');
    {
        const volumes = path.join(tmp, 'DragVolumes');
        const card = path.join(volumes, 'Card');
        fs.mkdirSync(card, { recursive: true });
        const projectsDir = path.join(tmp, 'DragProjects');
        fs.mkdirSync(projectsDir);
        const here = makeOrder(projectsDir, 'Here', 3);
        const there = path.join(projectsDir, 'There');
        fs.mkdirSync(there);
        const { app, page, errors } = await launch(profile, [here], { JEDITOR_VOLUMES: volumes });
        await loaded(page, 4);
        const r = await page.evaluate(async ({ projectsDir, there, card, here }) => {
            let step = 'start';
            try {
                const out = {};
                const wait = (ms) => new Promise(res => setTimeout(res, ms));
                const until = async (fn, ms = 8000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(50); } return true; };
                Places.set(Places.KEY_DIR, projectsDir);
                await Places.refresh();
                app.setView('grid');
                await wait(300);
                // dragOut stood in for: the system's drag can't end in a test
                const calls = [];
                JEditorNative.dragOut = async (paths, icon) => { calls.push({ paths, icon: !!icon }); };
                const tile = (name) => [...document.querySelectorAll('#grid-view [draggable="true"]')].find(d => d.textContent.includes(name) || (d.querySelector('img') && d.querySelector('img').alt === name)) ||
                    [...document.querySelectorAll('#grid-view [draggable="true"]')][app.viewFiles().findIndex(f => f.name === name)];
                const files = (...names) => { const dt = new DataTransfer(); for (const n of names) dt.items.add(new File(['x'], n)); return dt; };
                const row = (p) => document.querySelector(`.sb-row[data-path="${CSS.escape(p)}"]`);
                const fire = (el, type, dt, init = {}) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt, ...init }));

                // 1. Dragged: handed to the app as files, with their paths
                step = 'drag out';
                const start = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
                app.clearSelection();
                tile('photo1.jpg').dispatchEvent(start);
                out.out = [Host.has('dragOut'), start.defaultPrevented, calls.length, calls[0] && calls[0].paths.join(), !!Folders.handed];

                // 2. Onto another project on the same drive: moved, with its
                // label; Ctrl+Z puts it back. With Option (a Mac's copy key): copied
                step = 'same drive';
                const thereRow = row(there);
                out.rows = [!!thereRow, !!row(card)];
                fire(thereRow, 'dragover', files('photo1.jpg'));
                out.label = thereRow.dataset.dropLabel || '';
                out.lit = thereRow.classList.contains('sb-drop-target');
                fire(thereRow, 'drop', files('photo1.jpg'));
                out.movedThere = await until(() => !app.files.some(f => f.name === 'photo1.jpg'));
                await wait(500);
                await app.undo();
                out.backHere = await until(() => app.files.some(f => f.name === 'photo1.jpg'));
                await wait(500);
                app.clearSelection();
                tile('photo1.jpg').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
                // (the sidebar is drawn again after a move: its row afresh)
                const thereNow = row(there);
                fire(thereNow, 'dragover', files('photo1.jpg'), { altKey: true });
                out.copyLabel = thereNow.dataset.dropLabel || '';
                fire(thereNow, 'drop', files('photo1.jpg'), { altKey: true });
                await wait(1000);
                out.copied = app.files.some(f => f.name === 'photo1.jpg');

                // 3. Onto a drive: copied; with ⌘ (a Mac's move key): moved, and Ctrl+Z puts it back
                step = 'other drive';
                app.clearSelection();
                tile('photo2.jpg').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
                fire(row(card), 'dragover', files('photo2.jpg'));
                out.cardLabel = row(card).dataset.dropLabel || '';
                fire(row(card), 'dragover', files('photo2.jpg'), { metaKey: true });
                out.moveLabel = row(card).dataset.dropLabel || '';
                fire(row(card), 'drop', files('photo2.jpg'), { metaKey: true });
                await wait(1500);
                out.toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
                out.moved = await until(() => !app.files.some(f => f.name === 'photo2.jpg'));
                step = 'undo';
                await app.undo();
                out.back = await until(() => app.files.some(f => f.name === 'photo2.jpg'));

                // 4. Handed to the app, then other files dropped (it ended
                // unheard): not taken as ours
                step = 'stale';
                app.clearSelection();
                const before = calls.length;
                tile('photo3.jpg').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }));
                fire(row(there), 'drop', files('someone-else.jpg'));
                await wait(800);
                out.stale = [calls.length === before + 1, Folders.dragging === null];

                // 5. Another window's drag: its paths, and a drop of those names is theirs
                step = 'other window';
                dispatchEvent(new CustomEvent('jeditor-photo-drag', { detail: { paths: [card + '/x.jpg', card + '/y.jpg'] } }));
                const dt = files('x.jpg', 'y.jpg');
                out.other = [Windows.nativeDrag && Windows.nativeDrag.names.join(), Windows.nativeOurs({ dataTransfer: dt }), Windows.nativeOurs({ dataTransfer: files('x.jpg') })];
                dispatchEvent(new Event('jeditor-photo-drag-end'));
                out.otherEnd = Windows.nativeDrag === null;

                // 6. The app starts a drag only of files that are there
                step = 'app';
                out.app = await window.jeditorMac.request('dragOut', { paths: [here + '/not-there.jpg', '../photo1.jpg'] });
                return out;
            } catch (e) { return { error: step + ': ' + e.message + ' ' + e.stack }; }
        }, { projectsDir, there, card, here });
        // The app's side: the system's drag (stood in for) has every file, and
        // the stack at its own size on a sharp screen too, not twice it
        await app.evaluate(({ webContents }) => {
            for (const w of webContents.getAllWebContents()) w.startDrag = (item) => { global.dragItem = { files: item.files, size: item.icon.getSize(), scales: item.icon.getScaleFactors() }; };
        });
        await page.evaluate(async (here) => {
            const c = document.createElement('canvas');
            c.width = c.height = 224;
            c.getContext('2d').fillRect(20, 20, 180, 180);
            await window.jeditorMac.request('dragOut', { paths: [here + '/photo1.jpg', here + '/photo2.jpg'], icon: c.toDataURL('image/png'), scale: 2 });
        }, here);
        const item = await app.evaluate(() => global.dragItem || null);
        check('... the system\'s drag has every file and the stack, its right size on a sharp screen', item && item.files.join() === [path.join(here, 'photo1.jpg'), path.join(here, 'photo2.jpg')].join() && item.size.width === 112 && item.size.height === 112, JSON.stringify(item));
        const R = JSON.stringify(r);
        check('a photo dragged is handed to the app as a file (dragOut, with its path), the page\'s own drag called off', !r.error && r.out[0] && r.out[1] && r.out[2] === 1 && r.out[3] === path.join(here, 'photo1.jpg') && r.out[4], R);
        check('... onto another project on the same drive: lit, "Move to There", moved, and Ctrl+Z puts it back', !r.error && r.rows.join() === 'true,true' && r.lit && r.label === 'Move to There' && r.movedThere && r.backHere, R);
        check('... with Option (copy), "Copy to There", copied there (the original stays)', !r.error && r.copyLabel === 'Copy to There' && r.copied && fs.existsSync(path.join(there, 'photo1.jpg')) && fs.existsSync(path.join(here, 'photo1.jpg')), R);
        check('... onto a drive: "Copy to Card"; with ⌘, "Move to Card", moved there, and Ctrl+Z puts it back', !r.error && r.cardLabel === 'Copy to Card' && r.moveLabel === 'Move to Card' && r.moved && /Moved 1 photo/.test(r.toast) && r.back && fs.existsSync(path.join(here, 'photo2.jpg')) && !fs.existsSync(path.join(card, 'photo2.jpg')), R);
        check('... other files dropped after it ended unheard aren\'t taken as those photos', !r.error && r.stale.join() === 'true,true' && !fs.existsSync(path.join(there, 'photo3.jpg')), R);
        check('... another window\'s drag: its photos known by name, and only a drop of those is theirs', !r.error && r.other.join() === 'x.jpg,y.jpg,true,false' && r.otherEnd, R);
        check('... the app drags only files that are there', !r.error && r.app && r.app.ok === false, R);
        check('drag and drop: no JS errors', errors.length === 0, errors.join('; '));
        await app.close();
    }

    releaseServer.close();
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
