#!/usr/bin/env node
// Tests for what jEditor does differently in the Windows app: order data
// kept on the PC instead of in .jeditor, deleting to the Recycle Bin, the
// Stored orders list and updates. The real UI runs in headless Chromium
// with a fake window.JEditorNative (what src/bridge.js provides in the app),
// backed by the browser's private file system: one folder stands in for the
// order on disk, one for jEditor's storage and one for the Recycle Bin.
//
//   node test/native.test.js    (npm test runs it too)

const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { createServer } = require('../scripts/serve.js');

const { launchOptions, QUIET_FIRST_OPEN } = require('./page-helpers.js');

let passed = 0, failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok    ${name}`); }
    else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// The fake app. The order lives in OPFS "disk/<name>", standing for
// D:\Orders\<name>; jEditor's storage is OPFS "appdata"; the Recycle Bin is
// OPFS "bin". window.__noBin makes the drive have no Recycle Bin.
const FAKE_NATIVE = `
    const BS = String.fromCharCode(92);
    window.__drives = [
        { path: 'C:' + BS, name: 'Local disk (C:)', kind: 'disk', total: 1e12, free: 5e11 },
        { path: 'E:' + BS, name: 'USB drive (E:)', kind: 'usb', total: 64e9, free: 1e9 }
    ];
    window.__tree = {
        ['E:' + BS]: { path: 'E:' + BS, name: 'E:' + BS, parent: null, folders: [{ name: 'Order 10', path: 'E:' + BS + 'Order 10' }, { name: 'Order 9', path: 'E:' + BS + 'Order 9' }], photos: 0, more: false },
        ['E:' + BS + 'Order 9']: { path: 'E:' + BS + 'Order 9', name: 'Order 9', parent: 'E:' + BS, folders: [], photos: 12, more: false }
    };
    window.__orderRoot = 'D:\\\\Orders';
    window.__calls = [];
    const opfs = () => navigator.storage.getDirectory();
    const sub = async (name) => (await opfs()).getDirectoryHandle(name, { create: true });
    // Paths: disk/ is the folder __orderRoot, so disk/Smith/a.jpg is D:\\Orders\\Smith\\a.jpg
    const locate = async (path) => {
        const root = window.__orderRoot + '\\\\';
        if (!path.startsWith(root)) return null;
        const parts = path.slice(root.length).split('\\\\');
        let dir = await sub('disk');
        try {
            for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p);
            await dir.getFileHandle(parts[parts.length - 1]);
        } catch (e) {
            return null;
        }
        return { dir, name: parts[parts.length - 1] };
    };
    // A path's folder in OPFS (create: made if it isn't there)
    const pathDir = async (p, create = false) => {
        const root = window.__orderRoot + '\\\\';
        let dir, parts;
        if (p.startsWith(root)) { dir = await sub('disk'); parts = p.slice(root.length).split(BS); }
        else if (/^[A-Z]:/.test(p)) { dir = await sub('usb-' + p[0]); parts = p.slice(3).split(BS); }
        else return null;
        try {
            for (const x of parts.filter(Boolean)) dir = await dir.getDirectoryHandle(x, { create });
        } catch (e) { return null; }
        return dir;
    };
    const copyTree = async (from, to) => {
        for await (const [n, h] of from.entries()) {
            if (n === '.jeditor') continue;
            if (h.kind === 'directory') await copyTree(h, await to.getDirectoryHandle(n, { create: true }));
            else {
                const w = await (await to.getFileHandle(n, { create: true })).createWritable();
                await w.write(await h.getFile());
                await w.close();
            }
        }
    };
    const tokens = new Map();
    window.JEditorNative = {
        platform: 'windows',
        features: ['recycle', 'reveal', 'places', 'flashDrives', 'windows', 'scan', 'camera', 'popout', 'backdrop', 'log', 'updates', 'burn'],
        async dataDir() { window.__calls.push('dataDir'); return sub('appdata'); },
        async folderPath(handle) {
            if (window.__unknownPath) return null;
            const parts = await (await sub('disk')).resolve(handle);
            if (parts) return [window.__orderRoot, ...parts].join('\\\\');
            // On a USB drive: OPFS usb-E is E:\\
            for await (const [n, h] of (await opfs()).entries()) {
                if (!n.startsWith('usb-') || h.kind !== 'directory') continue;
                const p = await h.resolve(handle);
                if (p) return n.slice(4) + ':' + BS + p.join(BS);
            }
            return null;
        },
        // A folder handle for a path: D:\\Orders\\… is disk/…, E:\\… is usb-E/…
        async folderHandle(p) {
            const dir = await pathDir(p);
            if (!dir) throw new Error('That folder is not there');
            return dir;
        },
        // Disc burners (__burners); the project's files for a disc
        // (__burnFiles); a burn says what it was asked (__burnt, __burns),
        // waits while __burnHold is a promise, and is stopped by cancelBurn
        async burners() { return window.__burners || []; },
        async burnList(p) { return window.__burnFiles || [{ rel: 'photo1.jpg', bytes: 1000 }]; },
        burn(burner, p, opts, progress) {
            const id = (window.__burnN = (window.__burnN || 0) + 1);
            const done = (async () => {
                window.__burns = (window.__burns || []).concat([{ burner, path: p, ...opts }]);
                progress('preparing', 0, 0);
                await new Promise(r => setTimeout(r, 20));
                progress('writing', 600, 1000);
                if (window.__burnHold) await window.__burnHold;
                if (window.__cancelBurn === id) return { cancelled: true };
                if (window.__burnError) throw new Error(window.__burnError);
                if (opts.verify) progress('checking', 1000, 1000);
                window.__burnt = { burner, path: p, label: opts.label, eject: opts.eject };
                return { bytes: 1234, checked: !!opts.verify, different: window.__burnDifferent || [], notChecked: null };
            })();
            done.burnId = id;
            return done;
        },
        cancelBurn(id) { window.__cancelBurn = id; },
        async recycle(paths) {
            window.__calls.push('recycle:' + paths.length);
            window.__recycled = (window.__recycled || []).concat(paths);
            const bin = await sub('bin');
            const out = [];
            for (const path of paths) {
                if (window.__noBin) { out.push({ noBin: true }); continue; }
                const hit = await locate(path);
                if (!hit) { out.push({ gone: true }); continue; }
                const token = 't' + tokens.size;
                const b = await bin.getFileHandle(token, { create: true });
                const w = await b.createWritable();
                await w.write(await (await hit.dir.getFileHandle(hit.name)).getFile());
                await w.close();
                await hit.dir.removeEntry(hit.name);
                tokens.set(token, hit);
                out.push({ token });
            }
            return out;
        },
        async restore(list) {
            const bin = await sub('bin');
            const out = [];
            for (const t of list) {
                const hit = tokens.get(t);
                if (!hit) { out.push({ error: 'unknown' }); continue; }
                const data = await (await bin.getFileHandle(t)).getFile();
                const h = await hit.dir.getFileHandle(hit.name, { create: true });
                const w = await h.createWritable();
                await w.write(data);
                await w.close();
                await bin.removeEntry(t);
                tokens.delete(t);
                out.push({ ok: true });
            }
            return out;
        },
        async scanners() {
            window.__calls.push('scanners');
            return window.__scanners || { devices: [{ id: 'EPSON FF-680W', name: 'EPSON FF-680W', driver: 'twain' }, { id: 'wia-1', name: 'OpticBook A300', driver: 'wia' }], problems: [] };
        },
        // The app's side: pages into the folder at that path, each reported as it lands
        async scan(o, scanned) {
            window.__scanReq = o;
            // A scanner whose window never shows: only Stop ends it
            if (window.__scanHang) {
                await new Promise(r => { window.__unhang = r; });
                return { count: 0, names: [], cancelled: true };
            }
            const root = window.__orderRoot + '\\\\';
            let dir = await sub('disk');
            for (const p of o.folder.slice(root.length).split('\\\\')) dir = await dir.getDirectoryHandle(p);
            const pages = o.crops ? o.crops.length : window.__scanPages || 2;
            const ext = o.format === 'tiff' ? '.tif' : o.format === 'png' ? '.png' : '.jpg';
            const sides = o.source === 'feeder' && o.sides === 'both' ? ['', '-b'] : [''];
            for (let i = 0; i < pages * sides.length; i++) {
                const name = o.prefix + String(o.next + Math.floor(i / sides.length)).padStart(o.digits, '0') + sides[i % sides.length] + ext;
                const c = document.createElement('canvas');
                c.width = 80; c.height = 60;
                c.getContext('2d').fillRect(0, 0, 5 + i, 5 + o.next);
                const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
                const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
                await w.write(blob);
                await w.close();
                scanned(name);
            }
            // Held open after its photos are in (Turn upright mustn't wait for the end)
            if (window.__scanHold) await window.__scanHold;
            if (window.__scanError) throw Object.assign(new Error(window.__scanError), { code: window.__scanCode || null, names: [] });
            return { count: pages, autosized: !!window.__scanAutosized };
        },
        cancelScan() { window.__cancelled = true; if (window.__unhang) window.__unhang(); },
        // Tethered shooting: the app's side, with a camera that shoots RAW + JPEG
        async cameras() {
            return window.__cameras || [{ id: 'cam-1', name: 'Sony A7 III', ready: true, note: null }, { id: 'cam-2', name: 'Sony A7 IV', ready: false, note: 'Connected for file transfer.' }];
        },
        async tether(o, event) {
            window.__tetherReq = o;
            window.__tetherCalls = [];
            const root = window.__orderRoot + BS;
            let dir = await sub('disk');
            const rel = o.folder.length > root.length ? o.folder.slice(root.length) : '';
            for (const p of rel.split(BS).filter(Boolean)) dir = await dir.getDirectoryHandle(p);
            const names = [];
            let n = o.next;
            window.__tetherFrames = 0;
            const frame = () => {
                const c = document.createElement('canvas');
                c.width = 60; c.height = 40;
                c.getContext('2d').fillRect(0, 0, 10 + window.__tetherFrames++, 10);
                event({ kind: 'frame', image: c.toDataURL('image/jpeg') });
            };
            window.__tetherAck = () => { if (window.__tetherLive && window.__tetherFrames < 5) setTimeout(frame, 10); };
            window.__tetherLiveSet = (on) => { window.__tetherLive = on; if (on) frame(); };
            window.__tetherShoot = async () => {
                const name = o.prefix + String(n++).padStart(o.digits, '0');
                for (const ext of ['.arw', '.jpg']) {
                    const c = document.createElement('canvas');
                    c.width = 90; c.height = 60;
                    c.getContext('2d').fillRect(0, 0, 20, n);
                    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg'));
                    const w = await (await dir.getFileHandle(name + ext, { create: true })).createWritable();
                    await w.write(blob);
                    await w.close();
                    names.push(name + ext);
                    event({ kind: 'saved', name: name + ext });
                }
            };
            setTimeout(() => {
                event({ kind: 'connected', name: o.name });
                window.__tetherLive = o.live;
                if (o.live) frame();
            }, 20);
            return new Promise((resolve, reject) => {
                window.__tetherEnd = (error) => {
                    if (error) { const e = new Error(error); e.names = names; reject(e); } else resolve({ count: names.length, names });
                };
            });
        },
        tetherShoot() { window.__tetherCalls.push('shoot'); window.__tetherShoot(); },
        tetherLive(on) { window.__tetherCalls.push('live ' + on); window.__tetherLiveSet(on); },
        tetherAck() { window.__tetherAck && window.__tetherAck(); },
        tetherStop() { window.__tetherEnd(null); },
        popSize(w, h) { window.__popSize = [w, h]; },
        showWindow() { window.__shown = (window.__shown || 0) + 1; },
        tetherSet(o) { window.__tetherCalls.push('set ' + JSON.stringify(o)); },
        // The scanner's own settings window: saved per scanner
        async scannerSettings(device, act) {
            (window.__ownCalls = window.__ownCalls || []).push(act + ' ' + device);
            window.__ownSaved = window.__ownSaved || {};
            if (act === 'show') window.__ownSaved[device] = true;
            if (act === 'forget') delete window.__ownSaved[device];
            return { saved: !!window.__ownSaved[device], helper: true };
        },
        // Preview and crop: an 8.5 × 11.7 in glass with three prints on a pale lid
        async scanCaps(o) {
            window.__capsReq = o;
            const special = window.__capsFor && window.__capsFor(o);
            if (special) return special;
            // The FastFoto: a feeder (both sides); the OpticBook: a glass
            if (/EPSON/.test(o.device)) return { bedW: 8.5, bedH: 11.7, dpis: [75, 150, 300, 600, 1200], gray: true, guessed: false, flatbed: false, feeder: true, duplex: true, feedW: 8.5, feedH: 14 };
            return { bedW: 8.5, bedH: 11.7, dpis: [75, 150, 300, 600, 1200], gray: true, guessed: false, flatbed: true, feeder: false, duplex: false };
        },
        async scanPreview(o) {
            window.__previewReq = o;
            if (window.__previewHang) {
                await new Promise(r => { window.__unhang = r; });
                return null;
            }
            const c = document.createElement('canvas');
            c.width = Math.round(o.bedW * o.dpi);
            c.height = Math.round(o.bedH * o.dpi);
            const g = c.getContext('2d');
            g.fillStyle = 'rgb(242,242,240)';
            g.fillRect(0, 0, c.width, c.height);
            const prints = window.__prints || [[0.5, 0.5, 4, 3, '#4a6eaa'], [5, 0.7, 3, 4, '#963c5a'], [1, 5, 6, 4, '#287850']];
            for (const [x, y, w, h, col] of prints) {
                g.fillStyle = col;
                g.fillRect(x * o.dpi, y * o.dpi, w * o.dpi, h * o.dpi);
            }
            return { image: c.toDataURL('image/jpeg', 0.85), width: c.width, height: c.height, bedW: o.bedW, bedH: o.bedH };
        },
        async showLog() { window.__logShown = true; return true; },
        async logTail() { return { lines: ['10:00:00.000 jEditor 1.0 ready', '10:00:01.000 naps2 Debug: Twain init'], file: 'log' }; },
        // The app's side: window.__logPush(lines) as it writes them
        watchLog(fn) { window.__logWatch = !!fn; window.__logPush = fn; },
        // Drives and folders: paths use BS (a backslash) to stay readable here
        async places() { return { drives: window.__drives, home: [{ name: 'Desktop', path: 'C:' + BS + 'Users' + BS + 'lab' + BS + 'Desktop' }] }; },
        async listDir(p) {
            const t = window.__tree[p];
            if (!t) throw new Error('not there');
            return t;
        },
        // The projects folder: D:\Orders is disk/ (its folders, newest first)
        async listProjects(p) {
            window.__calls.push('listProjects');
            if (p !== window.__orderRoot) return [];
            const out = [];
            let i = 0;
            // When each changed: set by the test (__modified), newest first as the app sorts them
            for await (const [name, h] of (await sub('disk')).entries()) if (h.kind === 'directory') out.push({ name, path: p + BS + name, modified: (window.__modified || {})[name] || Date.now() - 60000 * i++ });
            return out.sort((a, b) => b.modified - a.modified);
        },
        async countPhotos(paths) { return { counts: paths.map(p => (window.__counts || {})[p] ?? 3), limit: 1000 }; },
        async eject(p) { window.__ejected = p; window.__drives = window.__drives.filter(d => d.path !== p); return { ok: true }; },
        async reveal(p) { window.__revealed = p; return true; },
        // A folder copied into another: progress, then where it went (__copyError fails it)
        copyFolder(p, dest, progress) {
            (window.__copies = window.__copies || []).push({ path: p, dest });
            const done = (async () => {
                progress(0, 100); await new Promise(r => setTimeout(r, 30)); progress(50, 100);
                if (window.__copyError) throw new Error(window.__copyError);
                const to = dest.replace(/\\$/, '') + BS + p.split(BS).pop();
                // Really copied, where both ends are folders here
                const from = await pathDir(p), into = await pathDir(to, true);
                if (from && into) await copyTree(from, into);
                return { to };
            })();
            done.copyId = 1;
            return done;
        },
        cancelCopy() { window.__copyCancelled = true; },
        async pathsOf(files) { return window.__droppedPaths || []; },
        async pickPath() { return window.__pick || null; },
        // Windows: the other windows are __others; transfers move files in disk/
        setState(st) { window.__state = st; },
        async windows() { return window.__others || []; },
        async newWindow(p) { window.__newWindow = p || '(start)'; return true; },
        async split() { window.__split = true; return true; },
        async transfer(paths, dest, copy) {
            window.__transfer = { paths, dest, copy };
            const root = window.__orderRoot + BS;
            let dir = await sub('disk');
            for (const p of dest.slice(root.length).split(BS).filter(Boolean)) dir = await dir.getDirectoryHandle(p);
            const out = [];
            for (const from of paths) {
                const hit = await locate(from);
                if (!hit) { out.push({ from, error: 'not there any more' }); continue; }
                const data = await (await hit.dir.getFileHandle(hit.name)).getFile();
                const w = await (await dir.getFileHandle(hit.name, { create: true })).createWritable();
                await w.write(data);
                await w.close();
                if (!copy) await hit.dir.removeEntry(hit.name);
                out.push({ from, to: dest + BS + hit.name });
            }
            return out;
        },
        async undoTransfer(items, copy) { window.__undoTransfer = { items, copy }; return items.map(() => null); },
        async openPath(p) { window.__opened = p; return true; },
        async renameFolder(p, name) {
            window.__renamed = [p, name];
            const parent = p.slice(0, p.lastIndexOf(BS));
            if (parent === window.__orderRoot) {
                const disk = await sub('disk');
                // (where the browser can't move a folder, it stays where it was)
                const h = await disk.getDirectoryHandle(p.slice(parent.length + 1)).catch(() => null);
                if (h && h.move) await h.move(name);
            }
            return parent + BS + name;
        },
        async makeFolder(parent, name) {
            if (parent !== window.__orderRoot) throw new Error("The projects folder is not there");
            const disk = await sub('disk');
            try { await disk.getDirectoryHandle(name); throw new Error('There is already a ' + name + ' there'); } catch (e) { if (!/NotFound/.test(e.name)) throw e; }
            await disk.getDirectoryHandle(name, { create: true });
            return parent + BS + name;
        },
        async exists(paths) { return paths.map(p => !(window.__missing || []).includes(p)); },
        async checkUpdate() { window.__calls.push('checkUpdate'); return window.__update || { newer: false, version: '1.0.0', tag: 'v1.0.0', notes: '' }; },
        async installUpdate(progress) {
            window.__calls.push('installUpdate');
            progress(5, 10);
            window.__progressText = app.elements.loadingText.textContent;
            progress(10, 10);
        }
    };
`;

// A real JPEG: a color with a label, so every photo's bytes differ
const JPEG = async (color, label = '') => {
    const c = document.createElement('canvas');
    c.width = 160; c.height = 120;
    const g = c.getContext('2d');
    g.fillStyle = color;
    g.fillRect(0, 0, 160, 120);
    g.fillStyle = '#fff';
    g.font = '16px sans-serif';
    g.fillText(label, 8, 60);
    return new Promise(r => c.toBlob(r, 'image/jpeg', 0.9));
};

// In-page helpers
const HELPERS = `
    window.write = async (dir, name, data) => {
        const h = await dir.getFileHandle(name, { create: true });
        const w = await h.createWritable();
        await w.write(data);
        await w.close();
    };
    window.jpeg = ${JPEG.toString()};
    window.opfs = async (...parts) => {
        let d = await navigator.storage.getDirectory();
        for (const p of parts) d = await d.getDirectoryHandle(p, { create: true });
        return d;
    };
    window.names = async (dir) => { const out = []; for await (const [n] of dir.entries()) out.push(n); return out.sort(); };
    // The projects' folders in the app's storage (not recent.json beside them: recents.js)
    window.stores = async (dir) => { const out = []; for await (const [n, h] of dir.entries()) if (h.kind === 'directory') out.push(n); return out.sort(); };
    window.has = async (dir, ...parts) => {
        try {
            let d = dir;
            for (const p of parts.slice(0, -1)) d = await d.getDirectoryHandle(p);
            const last = parts[parts.length - 1];
            try { await d.getFileHandle(last); } catch (e) { await d.getDirectoryHandle(last); }
            return true;
        } catch (e) { return false; }
    };
    window.wait = async (fn, ms = 8000) => {
        const until = Date.now() + ms;
        while (Date.now() < until) { if (await fn()) return true; await new Promise(r => setTimeout(r, 50)); }
        return false;
    };
    // The order D:\\Orders\\<name>: photos at the top and in Ceremony
    window.makeOrder = async (name, n = 3) => {
        const disk = await opfs('disk');
        try { await disk.removeEntry(name, { recursive: true }); } catch (e) { }
        const dir = await disk.getDirectoryHandle(name, { create: true });
        for (let i = 1; i <= n; i++) await write(dir, 'photo' + i + '.jpg', await jpeg('hsl(' + i * 60 + ',60%,50%)', name + ' ' + i));
        const cer = await dir.getDirectoryHandle('Ceremony', { create: true });
        await write(cer, 'c1.jpg', await jpeg('#357', name + ' c1'));
        return dir;
    };
    window.openOrder = async (dir) => {
        window.showDirectoryPicker = async () => dir;
        await app.browseFolder();
        await wait(() => !app.isLoading && app.files.length);
    };
    window.store = async () => {
        const data = await opfs('appdata');
        for await (const [n, h] of data.entries()) if (h.kind === 'directory' && n.startsWith(app.dirHandle.name + '-')) return h;
        return null;
    };
    window.toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
`;

// host: what the fake app says it is ({ platform, features }); the
// Windows app's by default
async function newPage(context, baseUrl, host = null) {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message + (process.env.STACKS ? ' @ ' + e.stack : '')));
    page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
    await page.addInitScript(FAKE_NATIVE);
    await page.addInitScript(QUIET_FIRST_OPEN);
    if (host) await page.addInitScript(h => Object.assign(window.JEditorNative, h), host);
    await page.goto(`${baseUrl}/index.html`);
    await page.waitForFunction(() => typeof app !== 'undefined' && app.elements);
    await page.evaluate(HELPERS);
    // A clean private file system for each test
    await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        for await (const [n] of root.entries()) if (['disk', 'appdata', 'bin'].includes(n) || n.startsWith('usb-')) { try { await root.removeEntry(n, { recursive: true }); } catch (e) { } }
    });
    return { page, errors };
}

(async () => {
    const server = createServer();
    await new Promise(r => server.listen(0, r));
    const baseUrl = `http://localhost:${server.address().port}`;
    const browser = await chromium.launch(launchOptions());

    console.log('native: order data on the PC, not in the order');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            out.nativeClass = document.documentElement.classList.contains('native');
            out.cacheLabel = document.querySelector('[for="cust-folder-cache"] span').textContent;
            out.trashTitle = document.getElementById('btn-trash').title;
            app.THUMB_FAST_PATH_BYTES = 0; // small test photos get cached thumbnails too
            const dir = await makeOrder('Smith Order');
            await openOrder(dir);
            Flags.apply('star', [app.files.find(f => f.name === 'photo1.jpg')]);
            Flags.apply('rescan', [app.files.find(f => f.name === 'c1.jpg')]);
            await Flags.save();
            await FolderCache.flush();
            const st = await store();
            out.storeName = st && st.name;
            out.orderJson = st && JSON.parse(await (await (await st.getFileHandle('order.json')).getFile()).text());
            out.flags = st && JSON.parse(await (await (await st.getFileHandle('flags.json')).getFile()).text()).flags;
            await wait(async () => await has(st, 'cache', 'thumbs'));
            out.thumbs = await has(st, 'cache', 'thumbs');
            out.orderFolder = await names(dir);
            app.setView('grid');
            app.clearSelection();
            app.toggleInfoPanel(true);
            await wait(() => /Kept on this PC\S*\d/.test(document.getElementById('info-list').textContent));
            out.info = document.getElementById('info-list').textContent;
            return out;
        });
        check('the app\'s wording is used', r.nativeClass && r.cacheLabel === 'Keep a thumbnail cache' && /Recycle Bin/.test(r.trashTitle), JSON.stringify([r.cacheLabel, r.trashTitle]));
        check('the order gets a folder in jEditor\'s storage, named after it', /^Smith Order-[0-9a-f]{16}$/.test(r.storeName || ''), r.storeName);
        check('order.json says which folder it is', r.orderJson && r.orderJson.path === 'D:\\Orders\\Smith Order' && r.orderJson.name === 'Smith Order' && r.orderJson.openedAt > 0, JSON.stringify(r.orderJson));
        check('flags are saved there, by path in the order', r.flags && r.flags['photo1.jpg'] && r.flags['photo1.jpg'].star && r.flags['Ceremony/c1.jpg'] && r.flags['Ceremony/c1.jpg'].rescan, JSON.stringify(r.flags));
        check('thumbnails are cached there', r.thumbs);
        check('nothing is added to the order folder', r.orderFolder.join() === 'Ceremony,photo1.jpg,photo2.jpg,photo3.jpg', r.orderFolder.join());
        check('order info says what\'s kept on this PC', /Kept on this PC/.test(r.info) && !/\.jeditor/.test(r.info), r.info.slice(0, 200));

        check('storage suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: reopening keeps flags; Clean up removes the stored data');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = await makeOrder('Jones');
            await openOrder(dir);
            Flags.apply('star', [app.files[0]]);
            await Flags.save();
            const starred = app.files[0].name;
            // Open another order (flag one there too), then this one again
            await openOrder(await makeOrder('Other', 1));
            Flags.apply('star', [app.files[0]]);
            await Flags.save();
            await openOrder(dir);
            await wait(() => app.files.some(f => f._flags));
            out.kept = !!(app.files.find(f => f.name === starred)._flags || {}).star;
            const data = await opfs('appdata');
            out.stores = (await stores(data)).length;
            // Clean up (confirmed)
            const done = app.cleanUpFolder();
            await wait(() => !document.getElementById('ui-dialog').classList.contains('hidden'));
            out.dialog = document.getElementById('ui-dialog').textContent;
            document.getElementById('uid-ok').click();
            await done;
            out.afterNames = await stores(data);
            out.flagsGone = !app.files.some(f => f._flags);
            // A file in there still being written (Home's pictures) locks the
            // folder: waited for; never let go, Clean up says it failed
            const clean = async () => {
                const d = app.cleanUpFolder();
                await wait(() => !document.getElementById('ui-dialog').classList.contains('hidden'));
                document.getElementById('uid-ok').click();
                await d;
            };
            const hold = async () => {
                Flags.apply('star', [app.files[0]]);
                await Flags.save();
                return (await (await store()).getFileHandle('busy.jpg', { create: true })).createWritable();
            };
            let w = await hold();
            setTimeout(() => w.close(), 500);
            await clean();
            out.waited = await stores(data);
            w = await hold();
            const ms = FolderCache.REMOVE_MS;
            FolderCache.REMOVE_MS = 300;
            await clean();
            FolderCache.REMOVE_MS = ms;
            out.held = [(await stores(data)).length, toasts(), app.files.some(f => f._flags)];
            await w.close();
            return out;
        });
        check('flags are there when the order is opened again', r.kept);
        check('one stored folder per order', r.stores === 2, String(r.stores));
        check('Clean up talks about the project, not .jeditor', /Clean up this project/.test(r.dialog) && !/\.jeditor/.test(r.dialog), r.dialog.slice(0, 160));
        check('Clean up waits for a file still being written there; when it can\'t, it says so and the flags stay', r.waited.length === 1 && r.held[0] === 2 && /Clean up failed: some of it is still in use/.test(r.held[1]) && r.held[2], JSON.stringify([r.waited, r.held]));
        check('Clean up removes the order\'s stored folder', r.afterNames.length === 1 && r.afterNames[0].startsWith('Other-') && r.flagsGone, r.afterNames.join());
        check('clean up suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: Home\'s stacks keep their pictures, on disk too');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = await makeOrder('Stacked', 4);
            await openOrder(dir);
            const rec = async () => (await Recents.list()).find(x => x.name === 'Stacked');
            await wait(async () => { const x = await rec(); return x && x.thumbs && x.thumbs.length === 4; }, 20000);
            const x = await rec();
            out.kept = !!(x && x.thumbs && x.thumbs.length === 4 && x.path);
            // (written just after the page's own storage)
            await wait(async () => { const st = await store(); return !!st && await has(st, 'cache', 'home', '3.jpg'); }, 5000);
            const st = await store();
            out.onDisk = !!st && await has(st, 'cache', 'home', '0.jpg') && await has(st, 'cache', 'home', '3.jpg');
            // The page's storage loses them (cleared, or Recent back from
            // recent.json): Home gets them back from disk (another project
            // open: the open one's are made again as it's open)
            await openOrder(await makeOrder('Other', 1));
            const kept = await rec();
            await Recents.tx('readwrite', s => s.put({ ...kept, thumbs: [] }));
            Recents._lookedFor = null;
            await Recents.render();
            await wait(async () => { const y = await rec(); return y && y.thumbs && y.thumbs.length === 4; }, 10000);
            await wait(() => document.querySelectorAll('#recent-list .stack .recent-print img').length >= 4, 5000);
            out.back = ((await rec()).thumbs || []).length === 4 && document.querySelectorAll('#recent-list .stack .recent-print img').length >= 4;
            return out;
        });
        check('Home: a project\'s stack keeps its four pictures, in the app\'s storage too', r.kept && r.onDisk, JSON.stringify(r));
        check('Home: pictures the page lost come back from disk', r.back, JSON.stringify(r));
        check('Home stacks suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: Home\'s stacks always have a picture (photos in folders, no cache, empty)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const disk = await opfs('disk');
            // Its photos only in a folder inside it
            const nested = await disk.getDirectoryHandle('Nested', { create: true });
            const day = await nested.getDirectoryHandle('Day 1', { create: true });
            await write(day, 'n1.jpg', await jpeg('#c53', 'nested 1'));
            await write(day, 'n2.jpg', await jpeg('#35c', 'nested 2'));
            const rec = async (name) => (await Recents.list()).find(x => x.name === name);
            const li = (name) => [...document.querySelectorAll('#recent-list li')].find(l => (l.querySelector('.recent-name') || {}).textContent === name);
            await openOrder(nested);
            await wait(async () => { const x = await rec('Nested'); return x && x.thumbs && x.thumbs.length === 2; }, 20000);
            out.subfolderOpen = ((await rec('Nested')).thumbs || []).length === 2;
            // Another project open, and no cache anywhere: made from the folder
            await openOrder(await makeOrder('Elsewhere', 1));
            const x = await rec('Nested');
            await Recents.tx('readwrite', s => s.put({ ...x, thumbs: [] }));
            const st = (await stores(await opfs('appdata'))).find(n => n.startsWith('Nested-'));
            if (st) { const sd = await (await opfs('appdata')).getDirectoryHandle(st); await sd.removeEntry('cache', { recursive: true }).catch(() => { }); }
            Recents._lookedFor = null;
            await Recents.render();
            await wait(async () => { const y = await rec('Nested'); return y && y.thumbs && y.thumbs.length === 2; }, 15000);
            await wait(() => li('Nested') && li('Nested').querySelectorAll('.recent-print img').length === 2, 5000);
            out.cacheMissing = ((await rec('Nested')).thumbs || []).length === 2 && !!li('Nested') && !li('Nested').classList.contains('ghosted');
            // An empty folder: a folder picture, never a blank
            const blank = await disk.getDirectoryHandle('Blank', { create: true });
            await openOrder(blank).catch(() => { });
            await wait(async () => !!(await rec('Blank')), 5000);
            await openOrder(await makeOrder('Elsewhere', 1));
            Recents._lookedFor = null;
            await Recents.render();
            await wait(() => li('Blank') && li('Blank').querySelector('.recent-print.folder'), 8000);
            out.emptyFolder = !!(li('Blank') && li('Blank').querySelector('.recent-print.folder svg'));
            return out;
        });
        check('Home: photos only in a folder inside it: the stack has them (open, and made again with no cache)', r.subfolderOpen && r.cacheMissing, JSON.stringify(r));
        check('Home: an empty folder shows a folder picture, not a blank', r.emptyFolder, JSON.stringify(r));
        check('Home pictures suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: an old .jeditor in the order is moved out');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = await makeOrder('Old Order');
            const old = await dir.getDirectoryHandle('.jeditor', { create: true });
            await write(old, 'flags.json', JSON.stringify({ version: 1, flags: { 'photo2.jpg': { color: 'red' }, 'Ceremony/c1.jpg': { star: true } } }));
            await write(await old.getDirectoryHandle('trash', { create: true }), 'deleted.jpg', await jpeg('#111'));
            await write(await old.getDirectoryHandle('originals', { create: true }), 'photo3.jpg', await jpeg('#222'));
            await write(await (await old.getDirectoryHandle('cache', { create: true })).getDirectoryHandle('thumbs', { create: true }), 'x.img', 'x');
            await openOrder(dir);
            await wait(async () => !(await has(dir, '.jeditor')));
            out.orderFolder = await names(dir);
            await wait(() => app.files.find(f => f.name === 'photo2.jpg')._flags);
            out.red = (app.files.find(f => f.name === 'photo2.jpg')._flags || {}).color === 'red';
            out.star = !!(app.files.find(f => f.name === 'c1.jpg')._flags || {}).star;
            await Flags.save();
            const st = await store();
            out.trash = await names(await st.getDirectoryHandle('trash'));
            out.originals = await names(await st.getDirectoryHandle('originals'));
            out.toast = toasts();
            return out;
        });
        check('the .jeditor folder is gone from the order', r.orderFolder.join() === 'Ceremony,photo1.jpg,photo2.jpg,photo3.jpg', r.orderFolder.join());
        check('its flags join the order\'s', r.red && r.star);
        check('its deleted photos and Auto crop originals move to the storage', r.trash.join() === 'deleted.jpg' && r.originals.join() === 'photo3.jpg', JSON.stringify([r.trash, r.originals]));
        check('a message says so', /Moved this order's \.jeditor folder out of the order/.test(r.toast), r.toast);
        check('old .jeditor suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: delete to the Recycle Bin, Ctrl+Z restores');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = await makeOrder('Bin Order', 4);
            await openOrder(dir);
            const bytes = async (d, n) => new Uint8Array(await (await (await d.getFileHandle(n)).getFile()).arrayBuffer()).join();
            const before = await bytes(dir, 'photo2.jpg');
            const victims = app.files.filter(f => ['photo2.jpg', 'photo3.jpg'].includes(f.name));
            await app.moveToTrash(victims);
            out.calls = window.__calls.filter(c => c.startsWith('recycle'));
            out.paths = window.__recycled.slice();
            out.left = await names(dir);
            out.bin = await names(await opfs('bin'));
            out.files = app.files.length;
            out.toast = toasts();
            out.noTrashInStore = !(await has(await opfs('appdata'), 'trash'));
            await app.undo();
            out.back = await names(dir);
            out.same = (await bytes(dir, 'photo2.jpg')) === before;
            out.binAfter = await names(await opfs('bin'));
            out.filesAfter = app.files.length;
            out.toast2 = toasts();

            // A drive without a Recycle Bin: kept in jEditor's trash instead
            // (copied, not moved: Chromium won't move a file into jEditor's
            // storage, under AppData, and asks about "system files")
            window.__noBin = true;
            const realMove = FileSystemFileHandle.prototype.move;
            out.noBinMoves = 0;
            FileSystemFileHandle.prototype.move = function (...a) { out.noBinMoves++; return realMove.apply(this, a); };
            await app.moveToTrash([app.files.find(f => f.name === 'photo1.jpg')]);
            FileSystemFileHandle.prototype.move = realMove;
            const st = await store();
            out.noBinTrash = await names(await st.getDirectoryHandle('trash'));
            out.noBinLeft = await names(dir);
            out.noBinToast = toasts();
            await app.undo();
            out.noBinBack = await names(dir);

            // A folder the app can't place: says so, and keeps nothing for it
            window.__noBin = false;
            window.__unknownPath = true;
            const before2 = (await names(await opfs('appdata'))).length;
            const lost = await makeOrder('Lost Order', 2);
            await openOrder(lost);
            Flags.apply('star', [app.files[0]]);
            await Flags.save().catch(() => { });
            out.unknownToast = toasts();
            out.unknownStores = (await names(await opfs('appdata'))).length - before2;
            out.unknownFolder = await names(lost);
            window.__unknownPath = false;
            return out;
        });
        check('photos go to the Recycle Bin in one go', r.calls.join() === 'recycle:2' && r.bin.length === 2, JSON.stringify(r.calls));
        check('... by their full paths', r.paths.join('|') === 'D:\\Orders\\Bin Order\\photo2.jpg|D:\\Orders\\Bin Order\\photo3.jpg', r.paths.join('|'));
        check('they leave the folder and the screen', r.left.join() === 'Ceremony,photo1.jpg,photo4.jpg' && r.files === 3, r.left.join());
        check('the message says Recycle Bin', /Moved 2 to the Recycle Bin/.test(r.toast), r.toast);
        check('Ctrl+Z puts them back, unchanged, out of the bin', r.back.join() === 'Ceremony,photo1.jpg,photo2.jpg,photo3.jpg,photo4.jpg' && r.same && r.binAfter.length === 0 && r.filesAfter === 5, JSON.stringify([r.back, r.binAfter]));
        check('no Recycle Bin on the drive: kept in jEditor\'s storage, not the order', r.noBinTrash.join() === 'photo1.jpg' && !r.noBinLeft.includes('photo1.jpg') && !r.noBinLeft.includes('.jeditor') && /no Recycle Bin/.test(r.noBinToast), JSON.stringify([r.noBinTrash, r.noBinLeft]));
        check('... copied there, never moved (no "contains system files" prompt)', r.noBinMoves === 0, String(r.noBinMoves));
        check('... and Ctrl+Z restores it', r.noBinBack.includes('photo1.jpg') && !r.noBinBack.includes('.jeditor'), r.noBinBack.join());
        check('a folder whose path isn\'t known: a message, nothing stored, nothing in the folder', /can't tell where this folder is/.test(r.unknownToast) && r.unknownStores === 0 && !r.unknownFolder.includes('.jeditor'), JSON.stringify([r.unknownToast, r.unknownStores, r.unknownFolder]));
        check('recycle suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: Stored orders');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const a = await makeOrder('Alpha');
            await openOrder(a);
            Flags.apply('star', [app.files[0]]);
            await Flags.save();
            await FolderCache.flush();
            const b = await makeOrder('Beta', 2);
            app.THUMB_FAST_PATH_BYTES = 0;
            await openOrder(b);
            await FolderCache.flush();
            await wait(async () => await has(await store(), 'cache'));
            window.__missing = ['D:\\Orders\\Alpha'];
            document.getElementById('cust-stored').click();
            await wait(() => document.querySelectorAll('#stored-list li[data-key]').length === 2);
            const rows = () => [...document.querySelectorAll('#stored-list li[data-key]')];
            out.open = !document.getElementById('stored-panel').classList.contains('hidden');
            out.rows = rows().map(li => li.textContent);
            out.summary = document.getElementById('stored-summary').textContent;
            out.betaOpenDisabled = rows()[0].querySelector('[data-act="open"]').disabled;
            // Remove Beta's cache (the open order)
            rows()[0].querySelector('[data-act="cache"]').click();
            await wait(async () => !(await has(await store(), 'cache')));
            out.betaCacheGone = !(await has(await store(), 'cache'));
            // Remove orders that are gone: Alpha
            document.getElementById('stored-clear-missing').click();
            await wait(() => !document.getElementById('ui-dialog').classList.contains('hidden'));
            out.confirm = document.getElementById('ui-dialog').textContent;
            document.getElementById('uid-ok').click();
            await wait(() => rows().length === 1);
            out.after = (await stores(await opfs('appdata'))).map(n => n.split('-')[0]);
            // Open from the list
            window.__missing = [];
            await Stored.refresh();
            return out;
        });
        check('Settings → Stored orders opens the list', r.open);
        check('newest first, with path, size, flags and "Open now"', /^Beta/.test(r.rows[0]) && /Open now/.test(r.rows[0]) && /D:\\Orders\\Beta/.test(r.rows[0]) && /1 flag/.test(r.rows[1]), r.rows.join(' || '));
        check('a folder that\'s gone is marked', /not found/.test(r.rows[1]) && /1 no longer found/.test(r.summary), r.rows[1] + ' / ' + r.summary);
        check('the open order can\'t be opened again from the list', r.betaOpenDisabled);
        check('Remove cache removes just the cache', r.betaCacheGone);
        check('Remove orders that are gone says what\'s lost, then removes them', /1 flag/.test(r.confirm) && r.after.join() === 'Beta', JSON.stringify([r.confirm.slice(0, 120), r.after]));
        // Open an order from the list
        const opened = await page.evaluate(async () => {
            await openOrder(await opfs('disk', 'Alpha'));
            Flags.apply('star', [app.files[0]]);
            await Flags.save();
            await openOrder(await opfs('disk', 'Beta'));
            // Auto crop's test scans (crop-log.js) are kept beside the
            // projects' folders, and aren't one
            await (await opfs('appdata')).getDirectoryHandle(CropLog.DIR, { create: true });
            await Stored.open();
            await wait(() => [...document.querySelectorAll('#stored-list li[data-key]')].some(x => /^Alpha/.test(x.textContent)));
            const testSetListed = [...document.querySelectorAll('#stored-list li[data-key]')].some(x => x.dataset.key === CropLog.DIR);
            const li = [...document.querySelectorAll('#stored-list li[data-key]')].find(x => /^Alpha/.test(x.textContent));
            li.querySelector('[data-act="open"]').click();
            await wait(() => window.__opened);
            return { path: window.__opened, closed: document.getElementById('stored-panel').classList.contains('hidden'), testSetListed };
        });
        check('Open asks the app to open that folder', opened.path === 'D:\\Orders\\Alpha' && opened.closed, JSON.stringify(opened));
        check('Auto crop\'s test scans aren\'t listed as a project', !opened.testSetListed);
        check('stored orders suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    // Every menu there is, opened as you'd open it, and the menu bar's own
    // definitions: each command in them has to be in Find anything too.
    // LEFT_OUT: the few that aren't, and why. A menu nothing here opens is
    // caught by test/palette-menus.test.js
    console.log('native: Find anything has every menu\'s commands');
    {
        const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const LEFT_OUT = {
                'Find anything…': 'this box itself',
                'Open': 'in a folder\'s menu: the folder you\'re in',
                [document.getElementById('btn-whatsnew-start').textContent]: 'What\'s new, without the number',
                'Undo': 'nothing to undo with no project open', 'Redo': 'as Undo'
            };
            const out = { missing: [], seen: {}, dup: [] };
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const leaves = (rows) => rows.flatMap(([label, act, , , , , off]) => (off || label === '—' || label === 'flags' || !act ? []
                : Array.isArray(act) ? leaves(act) : [label]));
            let opened = [];
            const real = app.openContextMenu;
            app.openContextMenu = (rows) => { opened.push(...leaves(rows)); };
            const right = (el) => el && el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
            const bar = (items) => items.flatMap(it => (it === '—' || !it.enabled ? [] : it.items ? bar(it.items) : [it.label]));
            const check = (where, extra = []) => {
                const labels = [...new Set([...opened, ...extra, ...MenuBar.names().flatMap(n => bar(MenuBar.items(n)))])];
                opened = [];
                out.seen[where] = labels.length;
                Palette.open();
                const cmds = Palette.items.filter(x => x.kind === 'cmd');
                for (const l of labels) {
                    const p = Palette.plain(l);
                    if (!cmds.some(x => Palette.plain(x.name) === p || x.more.includes(p)) && !(LEFT_OUT[l] && (where === 'home' || !/^(Undo|Redo)$/.test(l)))) out.missing.push(`${where}: ${l}`);
                }
                // Nothing twice under the same name
                const names = cmds.map(x => x.name);
                out.dup.push(...names.filter((n, i) => names.indexOf(n) !== i).map(n => `${where}: ${n}`));
                Palette.close();
                return cmds;
            };
            const has = (cmds, ...names) => names.filter(n => !cmds.some(x => x.name === n));

            document.getElementById('btn-settings-start').click();
            document.getElementById('start-capture').click();
            // (When jEditor opens: Settings has it, by name)
            opened = opened.filter(l => !['Home', 'The last project', 'A project you pick…', 'Settings…'].includes(l));
            let cmds = check('home');
            out.home = has(cmds, 'Open folder…', 'New project…', 'New canvas…', 'Scan…', 'Capture with a camera…', 'Adjust a photo…', 'Paint a photo…', 'Convert a folder…', 'Check for updates', 'Settings', 'What\'s new');

            const dir = await makeOrder('Everything', 4);
            await openOrder(dir);
            app.setView('grid');
            await sleep(300);
            app.clearSelection();
            right(app.elements.gridView);
            right(document.getElementById('sb-card'));
            cmds = check('grid');
            out.grid = has(cmds, 'New project…', 'Open folder…', 'Scan…', 'Camera…', 'Convert', 'Export…', 'Export to a USB drive or card…', 'Burn to a CD or DVD…', 'Slideshow',
                'Rename several…', 'Clean up folder…', 'Find duplicates', 'What\'s new', 'Check for updates', 'Rename the project…', 'Film strip', 'Sort by: Name',
                ...app.settingsPages().map(p => 'Settings: ' + document.querySelector(`.settings-section[data-page="${p}"] .settings-page-title`).textContent.trim()));
            out.keep = cmds.some(x => /keep edits in jeditor/.test(x.more + x.low));
            // Only when it applies
            out.noEdits = cmds.filter(x => /^(Discard edit|Unsaved edits:)/.test(x.name)).map(x => x.name);
            const [one, two] = app.files;
            Edits.set([{ file: one, edit: { q: 1, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 }, angle: 0 } }], 'turn');
            Flags.apply('star', [two]);
            await sleep(100);
            app.selection = new Set([one]);
            app.updateSelectionUI();
            right([...document.querySelectorAll('.grid-item')].find(t => t._file === one));
            cmds = check('one photo', Unsaved.menuItems().length ? leaves(Unsaved.menuItems()) : []);
            out.edited = has(cmds, 'Discard edit', 'Picked: Copy list of names');
            app.selection = new Set([one, two]);
            app.updateSelectionUI();
            right([...document.querySelectorAll('.grid-item')].find(t => t._file === one));
            opened.push(...leaves(app.selectionMoreItems()));
            check('several photos');
            app.clearSelection();
            app.openSingle(two);
            await sleep(200);
            right(document.getElementById('image-container'));
            check('single view');

            // Settings opens at the right place
            const pick = (q) => { Palette.open(); Palette.input.value = q; Palette.search(); const it = Palette.shown[0]; Palette.run(it); return it.name; };
            const settings = app.elements.customizePanel;
            const page = () => settings.querySelector('.settings-section.active').dataset.page;
            out.settings = [];
            for (const q of ['settings appearance', 'settings troubleshooting', 'settings storage']) {
                const name = pick(q);
                const h = [...settings.querySelectorAll('.settings-section.active .set-group')].find(x => name.endsWith(x.textContent.trim()));
                const body = settings.querySelector('.settings-body').getBoundingClientRect();
                const at = h && h.getBoundingClientRect();
                out.settings.push([name, page(), !h || (at.top >= body.top - 1 && at.top < body.bottom)].join('|'));
                app.toggleCustomizePanel(false);
            }
            // New project runs what the menus run
            const was = Places.newProject;
            let made = 0;
            Places.newProject = () => { made++; };
            pick('new project');
            Places.newProject = was;
            out.made = made;

            await app.enterAdjust(two);
            for (let i = 0; i < 100 && !Adjust.ready; i++) await sleep(50);
            document.getElementById('adj-more').click();
            opened.push(...leaves(Adjust.lookItems()), ...leaves(Adjust.presetItems()), ...leaves(AdjustSync.stripItems()));
            for (const s of document.querySelectorAll('#adjust-editor [data-reset]')) right(s.querySelector(':scope > summary') || s);
            right(document.getElementById('adj-stage'));
            cmds = check('adjust');
            out.adjust = has(cmds, 'Tone curve', 'Masks', 'Heal', 'Show clipping');
            const curve = [...document.querySelectorAll('.adj-sec')].find(s => s.dataset.reset === 'curve');
            curve.open = false;
            Adjust.showPane('masks');
            pick('tone curve');
            out.curve = Adjust.pane === 'edit' && curve.open;
            await Modes.go('paint');
            for (let i = 0; i < 100 && !PaintEditor.ready; i++) await sleep(50);
            document.getElementById('paint-more').click();
            for (const b of document.querySelectorAll('.paint-tool-group')) right(b);
            opened.push(...leaves(PaintEditor.layerItems(PaintEditor.cur)));
            cmds = check('paint');
            out.paint = has(cmds, 'Gradient', 'Image: Canvas size…', 'Symmetry: Off');
            app.openContextMenu = real;
            return out;
        });
        check('every command in every menu is in Find anything', r.missing.length === 0, r.missing.join('; '));
        check('the menus had commands to look for, in each place', Object.values(r.seen).every(n => n >= 5) && Object.keys(r.seen).length === 7, JSON.stringify(r.seen));
        check('none is there twice', r.dup.length === 0, r.dup.join('; '));
        check('Home\'s tiles and menus are in it', r.home.length === 0, r.home.join('; '));
        check('New project, Export to a drive, Burn, Clean up folder, each Settings page… are in it', r.grid.length === 0 && r.keep, r.grid.join('; ') + ' keep: ' + r.keep);
        check('a command only for edits or flags is there only when there are some', r.noEdits.length === 0 && r.edited.length === 0, JSON.stringify([r.noEdits, r.edited]));
        check('a Settings section opens at that section', r.settings.join() === 'Settings: Appearance|appearance|true,Settings: Troubleshooting|general|true,Settings: Storage|projects|true', r.settings.join());
        check('New project runs what the menus\' New project does', r.made === 1, String(r.made));
        check('Adjust\'s sections and Paint\'s tools and menus are in it, and a section opens', r.adjust.length === 0 && r.paint.length === 0 && r.curve, JSON.stringify([r.adjust, r.paint, r.curve]));
        check('Find anything\'s menus: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: updates');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            out.version = document.getElementById('upd-version').textContent === APP_VERSION;
            // Up to date
            await Updates.check({ manual: true });
            out.upToDate = document.getElementById('upd-status').textContent;
            // A newer one, found on start-up: offered with a message
            localStorage.removeItem('jeditor.updateCheck');
            window.__update = { newer: true, version: '9.9.9', tag: 'v9.9.9', notes: 'Intro\n\n## What\'s new\n\n- First change\n- Second change\n', current: 'v' + APP_VERSION };
            Updates.start();
            await wait(() => /9\.9\.9/.test(toasts()));
            out.toast = toasts();
            out.button = document.getElementById('upd-check').textContent;
            // Update: what's new, then download and install
            const offer = Updates.offer(window.__update);
            await wait(() => !document.getElementById('ui-dialog').classList.contains('hidden'));
            out.confirm = document.getElementById('ui-dialog').textContent;
            document.getElementById('uid-ok').click();
            await offer;
            await wait(() => window.__calls.includes('installUpdate'));
            await new Promise(r => setTimeout(r, 100));
            out.installed = window.__calls.includes('installUpdate');
            out.progress = window.__progressText;
            out.task = app.elements.loadingText.textContent;
            // Turned off: no check on start
            window.__calls.length = 0;
            localStorage.removeItem('jeditor.updateCheck');
            document.getElementById('upd-auto').checked = false;
            document.getElementById('upd-auto').dispatchEvent(new Event('change'));
            Updates.start();
            await new Promise(r => setTimeout(r, 200));
            out.noAuto = !window.__calls.includes('checkUpdate') && JSON.parse(localStorage.getItem('jeditor.ui')).autoUpdate === false;
            // An update that didn't go in, told by the app when it opens
            const dialog = document.getElementById('ui-dialog');
            const fail = async (button) => {
                window.__calls.length = 0;
                const told = Updates.failed({ tag: 'v9.9.9', reason: 'jEditor was in use.', log: 'C:\\setup.log' });
                await wait(() => !dialog.classList.contains('hidden'));
                const text = dialog.textContent;
                document.getElementById(button).click();
                await told;
                return { text, calls: window.__calls.join() };
            };
            out.failedLater = await fail('uid-cancel');
            out.failedAgain = await fail('uid-ok');
            return out;
        });
        check('an update that didn\'t finish says so and why, with Try again', /Update didn't finish/.test(r.failedLater.text) && /9\.9\.9/.test(r.failedLater.text) && /jEditor was in use\./.test(r.failedLater.text) && /Try again/.test(r.failedLater.text), r.failedLater.text);
        check('Later leaves it; Try again finds the update and installs it', r.failedLater.calls === '' && /checkUpdate.*installUpdate/.test(r.failedAgain.calls), JSON.stringify([r.failedLater.calls, r.failedAgain.calls]));
        check('Settings shows the version', r.version);
        check('up to date: says so', /Up to date/.test(r.upToDate), r.upToDate);
        check('a newer version is offered on start-up', /jEditor 9\.9\.9 is available/.test(r.toast) && r.button === 'Update to 9.9.9', JSON.stringify([r.toast, r.button]));
        check('the offer lists what\'s new', /Update to jEditor 9\.9\.9\?/.test(r.confirm) && /First change/.test(r.confirm) && /Second change/.test(r.confirm) && !/Intro/.test(r.confirm), r.confirm.slice(0, 200));
        check('Update downloads, showing progress, then installs', r.installed && /50%/.test(r.progress) && /Installing the update/.test(r.task), JSON.stringify([r.installed, r.progress, r.task]));
        check('no automatic check when it\'s turned off', r.noAuto);
        check('updates suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: scanning into the order');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const dir = await makeOrder('Scan Order', 3);
            await openOrder(dir);
            out.button = getComputedStyle($('btn-scan')).display !== 'none';
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            await wait(() => Scan.caps['EPSON FF-680W']);
            out.defaultMode = Scan.mode();
            // These checks use the scanner's own window (Advanced)
            $('scan-driver').checked = true;
            $('scan-driver').dispatchEvent(new Event('change'));
            out.driverMode = Scan.mode() + ' ' + $('scan-go').textContent + ' ' + !$('scan-help-driver').classList.contains('hidden');
            out.devices = [...$('scan-device').options].map(o => o.textContent).join(', ');
            // Compatibility mode: for TWAIN scanners, remembered for each
            out.compatShown = !$('scan-compat-row').classList.contains('hidden') && !$('scan-compat').checked;
            $('scan-device').value = 'wia-1';
            $('scan-device').dispatchEvent(new Event('change'));
            out.compatHiddenWia = $('scan-compat-row').classList.contains('hidden');
            $('scan-device').value = 'EPSON FF-680W';
            $('scan-device').dispatchEvent(new Event('change'));
            out.folder = $('scan-folder').value;
            out.folders = [...$('scan-folder').options].map(o => o.textContent).join(', ');
            out.names = [$('scan-prefix').value, $('scan-next').value, $('scan-preview').textContent];
            const folder = $('scan-folder');
            folder.value = 'Ceremony';
            folder.dispatchEvent(new Event('change'));
            out.cerNames = [$('scan-prefix').value, $('scan-next').value];
            folder.value = '';
            folder.dispatchEvent(new Event('change'));
            $('scan-compat').checked = true;
            $('scan-go').click();
            // The dock stays, showing the photos as they come in
            await wait(() => $('scan-panel').dataset.state !== 'setup');
            out.closed = !$('scan-panel').classList.contains('hidden');
            await wait(() => app.files.some(f => f.name === 'photo5.jpg'));
            await wait(() => $('scan-panel').dataset.state === 'done');
            out.dock = { title: $('scan-title').textContent, status: $('scan-status').textContent, strip: $('scan-strip').querySelectorAll('figure').length, more: $('scan-go').textContent };
            // The strip shows small copies made in the thumbnail worker, not the scans themselves
            await wait(() => [...$('scan-strip').querySelectorAll('img')].filter(i => i.complete && i.naturalWidth).length === 2);
            out.thumbW = app.THUMB_WIDTH;
            out.stripWidths = [...$('scan-strip').querySelectorAll('img')].map(i => i.naturalWidth).join();
            out.req = window.__scanReq;
            out.compatKept = JSON.parse(localStorage.getItem('jeditor.scanCompat') || '{}')['EPSON FF-680W'] === true;
            out.files = app.files.map(f => f.relPath || f.name).sort().join(',');
            await wait(() => /Scanned 2 photos/.test(toasts()));
            out.toast = toasts();

            out.autoCropDefault = $('scan-autocrop').checked;
            out.uprightDefault = $('scan-upright').checked;
            // Auto crop each photo: the scans go to Auto crop once they're in
            const realCrop = app.batchAutoCrop;
            app.batchAutoCrop = async (files, opts) => { out.cropped = files.map(f => f.name).join() + (opts && opts.ask === false ? ' (no question)' : ''); };
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: 'Ceremony', autoCrop: true });
            // ... but not when the scanner cropped each photo itself
            window.__scanAutosized = true;
            out.croppedAgain = null;
            app.batchAutoCrop = async (files) => { out.croppedAgain = files.map(f => f.name).join(); };
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: 'Ceremony', autoCrop: true });
            window.__scanAutosized = false;
            app.batchAutoCrop = realCrop;

            // Scan more (in the dock): the names carry on
            window.__scanPages = 1;
            await wait(() => app.files.some(f => f.relPath === 'Ceremony/c3.jpg'));
            $('scan-go').click();
            await wait(() => app.files.some(f => f.name === 'photo6.jpg'));
            await wait(() => !Scan.running);
            out.more = window.__scanReq.prefix + window.__scanReq.next + '.jpg';
            // A prefix typed for a scan carries on into Scan more / Try again,
            // not the folder's most used one
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', prefix: 'Smith-B-', next: 1, digits: 3 });
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '' });
            out.typedMore = window.__scanReq.prefix + window.__scanReq.next;

            // Turn upright: each photo as it comes in, its back with it, while
            // the scan is still going (not all at the end)
            {
                const realGuess = Upright.guess, realRotate = app.rotateBulk;
                Upright.guess = async () => ({ turns: 1, sure: 0.99 });
                const rotated = [];
                app.rotateBulk = async function (deg, turns, o) {
                    rotated.push({ names: [...turns.keys()].map(f => f.name).join('+'), deg: [...turns.values()].join(), running: Scan.running, quiet: !!(o && o.quiet) });
                    return realRotate.call(this, deg, turns, o);
                };
                window.__scanPages = 2;
                window.__scanHold = new Promise(r => { window.__scanRelease = r; });
                $('scan-upright').checked = true;
                const run = Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', source: 'feeder', sides: 'both', prefix: 'up', next: 1, digits: 2 });
                await wait(() => rotated.length >= 2);
                out.uprightEach = rotated.map(x => ({ ...x }));
                window.__scanRelease();
                await run;
                out.uprightStatus = $('scan-status').textContent;
                out.uprightAfter = rotated.length;
                window.__scanHold = null;
                window.__scanPages = 1; // as the scans below expect
                Upright.guess = realGuess;
                app.rotateBulk = realRotate;
            }
            Scan.lastNaming = null; // the scans below follow the folder's names again

            // Details: the log so far, then new lines as the app writes them
            out.detailsOff = $('scan-log').classList.contains('hidden');
            $('scan-details').click();
            await wait(() => $('scan-log').querySelectorAll('.log-lines div').length >= 2);
            // (a line it already had isn't shown twice)
            window.__logPush(['10:00:01.000 naps2 Debug: Twain init', '10:00:02.000 naps2 Debug: Twain open', '10:00:03.000 Scan failed: device error']);
            await wait(() => $('scan-log').querySelectorAll('.log-lines div').length >= 4);
            const lines = [...$('scan-log').querySelectorAll('.log-lines div')];
            out.details = { lines: lines.map(d => d.textContent), err: lines[lines.length - 1].className, dim: lines[1].className, watching: window.__logWatch, pressed: $('scan-details').getAttribute('aria-pressed') };
            $('scan-details').click();
            out.detailsHidden = $('scan-log').classList.contains('hidden') && window.__logWatch === false;

            // The scanner stops with an error: says so, and what was saved
            window.__scanError = 'The scanner is busy (is another program using it?)';
            await wait(() => app.files.some(f => f.name === 'photo6.jpg'));
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '' }).catch(e => { out.err = e.message; });
            await wait(() => UI.isOpen());
            out.alert = $('uid-title').textContent + ' — ' + $('uid-text').textContent;
            $('uid-ok').click();
            out.running = Scan.running;
            out.detailsOnError = !$('scan-log').classList.contains('hidden') && window.__logWatch;

            // Unplugged partway: a dialog saying what to check; Try again
            // carries on with the names
            window.__scanError = 'The scanner isn\'t connected or is turned off';
            window.__scanCode = 'offline';
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '' }).catch(() => { });
            await wait(() => UI.isOpen());
            out.offline = [$('uid-title').textContent, $('uid-text').textContent, $('uid-ok').textContent, $('uid-cancel').textContent];
            window.__scanError = null;
            window.__scanCode = null;
            window.__scanReq = null;
            $('uid-ok').click();
            await wait(() => window.__scanReq && !Scan.running);
            out.again = window.__scanReq && window.__scanReq.device === 'EPSON FF-680W' && window.__scanReq.next > 6;

            // A scanner that never shows its window: Stop ends it
            window.__scanHang = true;
            const hung = Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '' });
            await wait(() => $('scan-panel').dataset.state === 'scanning');
            out.stopOffered = getComputedStyle($('scan-stop')).display !== 'none' && /Scanning · EPSON FF-680W/.test($('scan-title').textContent);
            // Closing it while it scans only folds the dock to its rail
            $('scan-x').click();
            out.small = document.documentElement.classList.contains('dock-folded') && !$('scan-panel').classList.contains('hidden');
            Scan.setSmall(false);
            $('scan-stop').click();
            const stopped = await hung;
            out.stopped = stopped.cancelled && window.__cancelled && !Scan.running;
            out.stopToast = $('scan-status').textContent;
            window.__scanHang = false;

            // Settings: Show log
            $('upd-log').click();
            await wait(() => window.__logShown);
            out.log = window.__logShown;

            // No scanners: says what to check
            window.__scanners = { devices: [], problems: ['TWAIN isn\'t set up on this PC (no TWAINDSM.dll), so only WIA scanners are listed'] };
            Scan.devices = null;
            await Scan.open();
            out.none = $('scan-device').textContent + ' | ' + $('scan-problems').textContent;
            out.noneDisabled = $('scan-go').disabled;
            Scan.close();
            return out;
        });
        check('Scan is in the toolbar', r.button);
        check('jEditor\'s own settings to start with: the FastFoto (a feeder) gets the feeder', r.defaultMode === 'feeder', r.defaultMode);
        check('Advanced: the scanner\'s own window instead', r.driverMode === 'driver Scan true', r.driverMode);
        check('it lists the scanners, WIA ones marked', r.devices === 'EPSON FF-680W, OpticBook A300 (WIA)', r.devices);
        check('it offers the order\'s folders, starting with the one with the most photos', r.folder === '' && r.folders === 'Scan Order, Ceremony', JSON.stringify([r.folder, r.folders]));
        check('names follow on from the folder\'s photos', r.names[0] === 'photo' && r.names[1] === '4' && r.names[2] === 'photo4.jpg, photo5.jpg, …', JSON.stringify(r.names));
        check('... each folder its own sequence', r.cerNames.join() === 'c,2', r.cerNames.join());
        check('the dock stays while it scans, then says how many, with the photos and Scan more', r.closed && /^Scanned 2 photos into Scan Order/.test(r.dock.status) && r.dock.strip === 2 && r.dock.more === 'Scan more' && /Scanned · EPSON FF-680W/.test(r.dock.title), JSON.stringify(r.dock));
        check('Scan asks the app to scan into the order\'s folder, by path', r.req && r.req.folder === 'D:\\Orders\\Scan Order' && r.req.device === 'EPSON FF-680W' && r.req.driver === 'twain' && r.req.prefix === 'photo' && r.req.next === 4, JSON.stringify(r.req));
        check('the dock\'s strip shows a small copy of each scan (made in the thumbnail worker)', r.thumbW === 320 && r.stripWidths === `${r.thumbW},${r.thumbW}`, r.stripWidths);
        check('scanned photos show up in the order', r.files === 'Ceremony/c1.jpg,photo1.jpg,photo2.jpg,photo3.jpg,photo4.jpg,photo5.jpg', r.files);
        check('a message says how many', /Scanned 2 photos into Scan Order/.test(r.toast), r.toast);
        check('Auto crop each photo is off to start with', r.autoCropDefault === false);
        check('Turn upright is on to start with (as in FastFoto)', r.uprightDefault === true);
        check('Compatibility mode: offered for TWAIN scanners only, off to start with', r.compatShown && r.compatHiddenWia, JSON.stringify([r.compatShown, r.compatHiddenWia]));
        check('... sent with the scan, and remembered for that scanner', r.req.compat === true && r.compatKept, JSON.stringify([r.req.compat, r.compatKept]));
        check('... and crops each scan once it\'s in, without asking', r.cropped === 'c2.jpg,c3.jpg (no question)', r.cropped);
        check('... unless the scanner cropped each photo itself (its own auto-size took)', r.croppedAgain === null, String(r.croppedAgain));
        check('Scan more in the dock carries on the names', r.more === 'photo6.jpg', r.more);
        check('a typed prefix carries on into the next scan', r.typedMore === 'Smith-B-2', r.typedMore);
        check('Turn upright turns each photo as it comes in, its back with it, while the scan goes on', JSON.stringify(r.uprightEach) === JSON.stringify([{ names: 'up01.jpg+up01-b.jpg', deg: '90,90', running: true, quiet: true }, { names: 'up02.jpg+up02-b.jpg', deg: '90,90', running: true, quiet: true }]), JSON.stringify(r.uprightEach));
        check('... and nothing is left to turn at the end; the dock says how many', r.uprightAfter === 2 && / · 2 turned upright$/.test(r.uprightStatus), JSON.stringify([r.uprightAfter, r.uprightStatus]));
        check('a scan that fails says why, and what was saved', /busy/.test(r.err || '') && /didn't finish/.test(r.alert) && /1 photo was saved/.test(r.alert) && !r.running, JSON.stringify([r.err, r.alert]));
        check('while scanning, the dock offers Stop; closing it only folds it to the rail', r.stopOffered && r.small, JSON.stringify([r.stopOffered, r.small]));
        check('Stop ends a scan whose window never shows', r.stopped && r.stopToast === 'Scan stopped', JSON.stringify([r.stopped, r.stopToast]));
        check('Settings: Show log', r.log);
        check('Details: off to start with; shows the log so far, then new lines as they come', r.detailsOff && r.details.lines.length === 4 && /device error/.test(r.details.lines[3]) && r.details.watching && r.details.pressed === 'true', JSON.stringify(r.details));
        check('... errors stand out, the scanner driver\'s chatter is dimmed', r.details.err === 'err' && r.details.dim === 'dim', JSON.stringify(r.details));
        check('... and it stops following the log when closed', r.detailsHidden);
        check('... and opens by itself when a scan fails', r.detailsOnError);
        check('the scanner unplugged partway: a dialog says what to check, and Try again carries on', /isn't answering/.test(r.offline[0]) && /USB cable/.test(r.offline[1]) && r.offline[2] === 'Try again' && r.offline[3] === 'Close' && r.again, JSON.stringify([r.offline, r.again]));
        check('no scanners: says so and what to check', /No scanners found/.test(r.none) && /plugged in/.test(r.none) && /TWAINDSM/.test(r.none) && r.noneDisabled, r.none);
        check('scan suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: preview and crop');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const dir = await makeOrder('Glass Order', 2);
            await openOrder(dir);
            localStorage.removeItem('jeditor.scanMode');
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            $('scan-device').value = 'wia-1';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => Scan.caps['wia-1']);
            // The OpticBook (a glass): the glass to start with, no feeder offered
            out.modeDefault = Scan.mode();
            out.feederHidden = $('scan-mode-feeder').classList.contains('hidden') && $('scan-sides-row').classList.contains('hidden');
            out.goLabel = $('scan-go').textContent;
            out.help = !$('scan-help-glass').classList.contains('hidden') && $('scan-help-driver').classList.contains('hidden');
            // The settings are in setup, then beside the glass
            out.optsInSetup = $('scan-opts-home').contains($('scan-opts'));
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'preview' && !Scan.waiting && ScanPreview.boxes.length > 0);
            out.capsReq = window.__capsReq;
            out.previewReq = window.__previewReq;
            out.optsBeside = $('scan-opts-pv').contains($('scan-opts'));
            out.boxes = ScanPreview.boxes.map(b => [b.x, b.y, b.w, b.h].map(v => Math.round(v * 1000) / 1000));
            out.shown = $('scan-pv-boxes').querySelectorAll('.pv-box').length;
            out.count = $('scan-pv-count').textContent;
            out.go = $('scan-go').textContent;
            out.dpi = $('scan-dpi').value;
            out.dpis = [...$('scan-dpi').options].map(o => o.value).join();
            out.names = $('scan-pv-names').textContent;
            out.wide = $('dev-dock').getBoundingClientRect().width > innerWidth * 0.45 && Math.abs($('app').getBoundingClientRect().right - $('dev-dock').getBoundingClientRect().left) < 2;
            // × removes a box
            $('scan-pv-boxes').querySelectorAll('.pv-x')[2].click();
            out.afterRemove = [ScanPreview.boxes.length, $('scan-go').textContent];
            return out;
        });
        // Draw a box with the mouse, then move the first one
        const rect = await page.evaluate(() => { const b = document.getElementById('scan-pv-boxes').getBoundingClientRect(); return { x: b.left, y: b.top, w: b.width, h: b.height }; });
        await page.mouse.move(rect.x + rect.w * 0.1, rect.y + rect.h * 0.85);
        await page.mouse.down();
        await page.mouse.move(rect.x + rect.w * 0.3, rect.y + rect.h * 0.9, { steps: 4 });
        await page.mouse.move(rect.x + rect.w * 0.5, rect.y + rect.h * 0.95, { steps: 4 });
        await page.mouse.up();
        const first = await page.evaluate(() => { const b = document.querySelector('#scan-pv-boxes .pv-box').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; });
        await page.mouse.move(first.x, first.y);
        await page.mouse.down();
        await page.mouse.move(first.x + rect.w * 0.05, first.y + rect.h * 0.02, { steps: 4 });
        await page.mouse.up();
        // A click on a print boxes it (the third one, taken off above)
        await page.mouse.click(rect.x + rect.w * 0.47, rect.y + rect.h * 0.6);
        const r2 = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            out.drawn = ScanPreview.boxes.map(b => [b.x, b.y, b.w, b.h].map(v => Math.round(v * 100) / 100));
            out.go = $('scan-go').textContent;
            // Delete removes the selected one (the moved box)
            ScanPreview.sel = 0;
            $('scan-pv-boxes').dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
            out.afterDelete = ScanPreview.boxes.length;
            // Find prints puts them back
            $('scan-pv-find').click();
            out.found = ScanPreview.boxes.length;
            // A click where no print is: a box the size of the last one,
            // there; turned a quarter; the first one tilted
            ScanPreview.clickBox({ x: 0.6, y: 0.95 });
            const added = ScanPreview.boxes[3];
            out.sized = [Math.round(added.w * 8.5 * 10) / 10, Math.round(added.h * 11.7 * 10) / 10, Math.round((added.x + added.w / 2) * 100) / 100];
            $('scan-pv-boxes').querySelectorAll('.pv-turn')[3].click();
            out.turned = ScanPreview.boxes[3].turn + ' ' + $('scan-pv-boxes').querySelectorAll('.pv-up')[3].style.transform;
            ScanPreview.boxes[0].angle = 4.5;
            ScanPreview.render();
            out.tiltShown = $('scan-pv-boxes').querySelector('.pv-box').style.transform;
            $('scan-dpi').value = '1200';
            $('scan-dpi').dispatchEvent(new Event('change'));
            $('scan-color').value = 'gray';
            $('scan-color').dispatchEvent(new Event('change'));
            // Brightness and contrast show on the preview
            $('scan-bright').value = '20';
            $('scan-bright').dispatchEvent(new Event('input'));
            $('scan-contrast').value = '-10';
            $('scan-contrast').dispatchEvent(new Event('input'));
            out.filter = [$('scan-adj-r').getAttribute('slope'), $('scan-adj-r').getAttribute('intercept'), $('scan-bright-out').textContent];
            // PNG (lossless): no quality, names end .png
            $('scan-format').value = 'png';
            $('scan-format').dispatchEvent(new Event('change'));
            out.tiff = [$('scan-quality-row').classList.contains('hidden'), $('scan-pv-names').textContent];
            // Saved setups
            const realPrompt = UI.prompt;
            UI.prompt = async () => 'Reprints';
            await Scan.saveSetup();
            UI.prompt = realPrompt;
            out.setups = [JSON.parse(localStorage.getItem('jeditor.scanSetups')).map(x => `${x.name} ${x.dpi} ${x.format} ${x.brightness}`).join(), $('scan-setup-pick').value];
            $('scan-bright').value = '0';
            $('scan-bright').dispatchEvent(new Event('input'));
            out.custom = $('scan-setup-pick').value;
            $('scan-setup-pick').value = 'Reprints';
            $('scan-setup-pick').dispatchEvent(new Event('change'));
            out.applied = $('scan-bright').value;
            // (Keep this area off: Scan more previews again; kept areas are
            // in their own section below)
            $('scan-pv-keep').checked = false;
            $('scan-pv-keep').dispatchEvent(new Event('change'));
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'done');
            out.req = window.__scanReq;
            await wait(() => app.files.some(f => f.name === 'photo6.png'));
            out.files = app.files.map(f => f.name).sort().join();
            out.status = $('scan-status').textContent;
            out.modeKept = JSON.parse(localStorage.getItem('jeditor.scanMode'))['wia-1'] === 'glass';
            out.prefs = JSON.parse(localStorage.getItem('jeditor.scanOpts'));
            // Scan more previews the glass again; the names carry on
            window.__previewReq = null;
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'preview' && !Scan.waiting && window.__previewReq);
            out.moreNames = $('scan-pv-names').textContent;
            out.moreDpi = $('scan-dpi').value;
            // Stop while previewing
            window.__previewHang = true;
            $('scan-pv-again').click();
            await wait(() => Scan.waiting);
            out.stopShown = getComputedStyle($('scan-stop')).display !== 'none';
            $('scan-stop').click();
            await wait(() => !Scan.waiting);
            out.stopped = $('scan-pv-count').textContent;
            window.__previewHang = false;
            // Back to setup: How is remembered for that scanner
            $('scan-settings').click();
            out.setupMode = Scan.mode() + ' ' + $('scan-go').textContent;
            Scan.close();
            return out;
        });
        const near = (b, x, y, w, h) => b && b[0] <= x && b[1] <= y && b[0] + b[2] >= x + w && b[1] + b[3] >= y + h && b[2] < w + 0.12 && b[3] < h + 0.1;
        check('How: the OpticBook (a glass) gets the glass, no feeder offered; it says what it does, and the button says Preview', r.modeDefault === 'glass' && r.feederHidden && r.help && r.goLabel === 'Preview', JSON.stringify([r.modeDefault, r.feederHidden, r.help, r.goLabel]));
        check('the settings are in setup, then beside the glass', r.optsInSetup && r.optsBeside);
        check('it asks the scanner about its glass, then previews it small', r.capsReq && r.capsReq.device === 'wia-1' && r.previewReq && r.previewReq.dpi === 150 && r.previewReq.bedW === 8.5, JSON.stringify([r.capsReq, r.previewReq]));
        check('the dock grows to show the glass (and the photos move over for it)', r.wide);
        check('a box round each print, in reading order', r.boxes.length === 3 && r.shown === 3 && near(r.boxes[0], 0.059, 0.043, 0.47, 0.256) && near(r.boxes[1], 0.588, 0.06, 0.353, 0.342) && near(r.boxes[2], 0.118, 0.427, 0.706, 0.342), JSON.stringify(r.boxes));
        check('... saying how many, and the names they\'ll get', r.count === '3 photos' && r.go === 'Scan 3 photos' && r.names === 'Into Glass Order: photo3.jpg … photo5.jpg', JSON.stringify([r.count, r.go, r.names]));
        check('resolutions from the scanner (100 dpi and up), 600 to start with', r.dpi === '600' && r.dpis === '150,300,600,1200', JSON.stringify([r.dpi, r.dpis]));
        check('× removes a box', r.afterRemove[0] === 2 && r.afterRemove[1] === 'Scan 2 photos', JSON.stringify(r.afterRemove));
        check('dragging on the glass draws a box; dragging a box moves it', r2.drawn.length === 4 && r2.drawn[2][0] === 0.1 && r2.drawn[2][1] === 0.85 && r2.drawn[2][2] === 0.4 && r2.drawn[0][0] > 0.06, JSON.stringify(r2.drawn));
        check('a click on a print boxes it', near(r2.drawn[3], 0.118, 0.427, 0.706, 0.342) && r2.go === 'Scan 4 photos', JSON.stringify([r2.drawn[3], r2.go]));
        check('Delete removes the selected box; Find prints puts them back', r2.afterDelete === 3 && r2.found === 3, JSON.stringify([r2.afterDelete, r2.found]));
        check('a click where there\'s no print: a box the size of the last one, there', Math.abs(r2.sized[0] - 6.2) < 0.4 && Math.abs(r2.sized[1] - 4.2) < 0.4 && r2.sized[2] === 0.6, JSON.stringify(r2.sized));
        check('↻ turns a box a quarter (the arrow shows which way is up); a tilted box shows tilted', r2.turned === '90 rotate(-90deg)' && r2.tiltShown === 'rotate(4.5deg)', JSON.stringify([r2.turned, r2.tiltShown]));
        check('brightness and contrast show on the preview', r2.filter[0] === '0.9' && Math.abs(parseFloat(r2.filter[1]) - 0.15) < 1e-9 && r2.filter[2] === '20', JSON.stringify(r2.filter));
        check('PNG: no quality, and the names end .png', r2.tiff[0] && /photo3\.png … photo6\.png/.test(r2.tiff[1]), JSON.stringify(r2.tiff));
        check('saved setups: saved under a name, Custom once changed, picked again', r2.setups[0] === 'Reprints 1200 png 20' && r2.setups[1] === 'Reprints' && r2.custom === '' && r2.applied === '20', JSON.stringify([r2.setups, r2.custom, r2.applied]));
        check('Scan sends the boxes (tilt and turn too), settings and glass to the app, with no scanner window', r2.req && r2.req.source === 'glass' && r2.req.crops && r2.req.crops.length === 4 && r2.req.crops[0].angle === 4.5 && r2.req.crops[3].turn === 90 && r2.req.dpi === 1200 && r2.req.gray === true && r2.req.format === 'png' && r2.req.brightness === 20 && r2.req.contrast === -10 && r2.req.bedW === 8.5 && r2.req.bedH === 11.7 && r2.req.prefix === 'photo' && r2.req.next === 3, JSON.stringify(r2.req));
        check('... a photo per box comes in', /photo3\.png,photo4\.png,photo5\.png,photo6\.png/.test(r2.files) && /Scanned 4 photos/.test(r2.status), JSON.stringify([r2.files, r2.status]));
        check('the glass is remembered for that scanner, and the settings', r2.modeKept && r2.prefs.dpi === 1200 && r2.prefs.color === 'gray' && r2.prefs.format === 'png' && /^glass Preview$/.test(r2.setupMode), JSON.stringify([r2.modeKept, r2.prefs, r2.setupMode]));
        check('Scan more previews again; the names carry on', /photo7\.png/.test(r2.moreNames) && r2.moreDpi === '1200', JSON.stringify([r2.moreNames, r2.moreDpi]));
        check('Stop ends a preview', r2.stopShown && r2.stopped === 'Preview stopped', JSON.stringify([r2.stopShown, r2.stopped]));
        // Scan whole glass: beside Preview, one photo of the whole glass, no preview
        const rw = await page.evaluate(async () => {
            const $ = (id) => document.getElementById(id);
            const wait = async (f) => { for (let i = 0; i < 100 && !f(); i++) await new Promise(r => setTimeout(r, 50)); };
            await wait(() => !Scan.running && !Scan.waiting);
            Scan.setState('setup');
            const out = { shown: getComputedStyle($('scan-whole')).display !== 'none', go: $('scan-go').textContent };
            // The buttons stay in sight however far the settings scroll
            const body = $('scan-form');
            body.scrollTop = body.scrollHeight;
            const foot = $('scan-whole').closest('.scan-dock-foot').getBoundingClientRect(), box = body.getBoundingClientRect();
            out.footInSight = foot.bottom <= box.bottom + 1 && foot.top >= box.top;
            window.__scanReq = null;
            window.__previewReq = null;
            $('scan-whole').click();
            await wait(() => window.__scanReq && !Scan.running);
            const q = window.__scanReq || {};
            out.req = { source: q.source, crops: q.crops, bed: [q.bedW, q.bedH], dpi: q.dpi, previewed: !!window.__previewReq };
            out.state = $('scan-panel').dataset.state;
            return out;
        });
        check('Scan whole glass sits beside Preview, and the dock\'s buttons stay in sight', rw.shown && rw.go === 'Preview' && rw.footInSight, JSON.stringify(rw));
        check('Scan whole glass scans the whole glass as one photo, with no preview', rw.req.source === 'glass' && JSON.stringify(rw.req.crops) === '[{"x":0,"y":0,"w":1,"h":1,"angle":0,"turn":0}]'
            && rw.req.bed[0] > 8 && rw.req.dpi === 1200 && !rw.req.previewed && rw.state === 'done', JSON.stringify(rw));
        check('preview suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: Keep this area (scanned again with no preview)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const shown = (id) => !$(id).classList.contains('hidden') && getComputedStyle($(id)).display !== 'none';
            const dir = await makeOrder('Kept Order', 2);
            await openOrder(dir);
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            $('scan-device').value = 'wia-1';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => Scan.caps['wia-1']);
            out.firstGo = $('scan-go').textContent;
            out.keptFirst = shown('scan-kept');
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'preview' && !Scan.waiting && ScanPreview.boxes.length > 0);
            // On to start with; two of the three prints, one of them tilted
            out.keepOn = $('scan-pv-keep').checked;
            $('scan-pv-boxes').querySelectorAll('.pv-x')[2].click();
            ScanPreview.boxes[1].angle = 3;
            ScanPreview.changed();
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'done' && !Scan.running);
            const first = window.__scanReq;
            out.firstReq = [first.crops.length, first.crops[1].angle, first.prefix + first.next];
            const kept = JSON.parse(localStorage.getItem('jeditor.scanArea') || '{}')['wia-1'];
            out.kept = kept && JSON.stringify(kept.boxes) === JSON.stringify(first.crops) && kept.bedW === 8.5;
            // After the scan: the kept area as a small outline, and New preview
            out.doneKept = [shown('scan-kept'), $('scan-kept-bed').querySelectorAll('.scan-kept-box').length, $('scan-kept-text').textContent, $('scan-go').textContent];
            // Scan more: the same boxes, no preview, the names carry on
            window.__previewReq = null;
            window.__scanReq = null;
            $('scan-go').click();
            await wait(() => window.__scanReq && $('scan-panel').dataset.state === 'done' && !Scan.running);
            out.more = [!!window.__previewReq, JSON.stringify(window.__scanReq.crops) === JSON.stringify(first.crops), window.__scanReq.bedW, window.__scanReq.prefix];
            await wait(() => app.files.some(f => f.name === 'photo6.jpg'));
            out.files = app.files.map(f => f.name).sort().join();
            // Back to the settings: Scan (no Preview), with the area shown; at its resolution
            $('scan-settings').click();
            out.setup = [$('scan-go').textContent, shown('scan-kept'), shown('scan-help-glass')];
            $('scan-dpi').value = '300';
            $('scan-dpi').dispatchEvent(new Event('change'));
            // Closed and opened again (next time): still kept
            Scan.close();
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled && Scan.caps['wia-1']);
            $('scan-device').value = 'wia-1';
            $('scan-device').dispatchEvent(new Event('change'));
            out.reopened = [$('scan-go').textContent, shown('scan-kept')];
            window.__previewReq = null;
            window.__scanReq = null;
            $('scan-go').click();
            await wait(() => window.__scanReq && $('scan-panel').dataset.state === 'done' && !Scan.running);
            out.again = [!!window.__previewReq, window.__scanReq.crops.length, window.__scanReq.dpi];
            // New preview: the glass again, with the kept boxes on it to change
            window.__previewReq = null;
            $('scan-kept-new').click();
            await wait(() => $('scan-panel').dataset.state === 'preview' && !Scan.waiting && window.__previewReq && ScanPreview.boxes.length);
            out.newPreview = [ScanPreview.boxes.length, ScanPreview.boxes[1].angle, shown('scan-kept')];
            // Keep this area off: forgotten, and it's Preview again
            $('scan-pv-keep').checked = false;
            $('scan-pv-keep').dispatchEvent(new Event('change'));
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'done' && !Scan.running);
            out.forgot = [!(JSON.parse(localStorage.getItem('jeditor.scanArea') || '{}')['wia-1']), shown('scan-kept')];
            $('scan-settings').click();
            out.afterOff = [$('scan-go').textContent, shown('scan-kept')];
            Scan.close();
            return out;
        });
        check('Keep this area: on to start with, and nothing kept before the first preview', r.keepOn && r.firstGo === 'Preview' && !r.keptFirst, JSON.stringify([r.keepOn, r.firstGo, r.keptFirst]));
        check('... the boxes scanned are kept for the scanner (tilt too)', r.kept && r.firstReq[0] === 2 && r.firstReq[1] === 3 && r.firstReq[2] === 'photo3', JSON.stringify([r.kept, r.firstReq]));
        check('... shown after the scan as a small outline of the glass, a box per area', r.doneKept[0] && r.doneKept[1] === 2 && /^2 kept areas/.test(r.doneKept[2]) && r.doneKept[3] === 'Scan more', JSON.stringify(r.doneKept));
        check('Scan more scans the kept area with no preview; the names carry on', !r.more[0] && r.more[1] && r.more[2] === 8.5 && /photo5\.jpg,photo6\.jpg/.test(r.files), JSON.stringify([r.more, r.files]));
        check('the settings say Scan 2 photos (not Preview), with the area shown instead of the hint', r.setup[0] === 'Scan 2 photos' && r.setup[1] && !r.setup[2], JSON.stringify(r.setup));
        check('next time too: kept, scanned with no preview at the resolution chosen', r.reopened[0] === 'Scan 2 photos' && r.reopened[1] && !r.again[0] && r.again[1] === 2 && r.again[2] === 300, JSON.stringify([r.reopened, r.again]));
        check('New preview previews the glass with the kept boxes on it, to change', r.newPreview[0] === 2 && r.newPreview[1] === 3 && !r.newPreview[2], JSON.stringify(r.newPreview));
        check('Keep this area off forgets it: Preview again', r.forgot[0] && !r.forgot[1] && r.afterOff[0] === 'Preview' && !r.afterOff[1], JSON.stringify([r.forgot, r.afterOff]));
        check('keep area suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: the feeder, with jEditor\'s settings');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const dir = await makeOrder('Feed Order', 2);
            await openOrder(dir);
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled && Scan.caps['EPSON FF-680W']);
            out.mode = Scan.mode();
            out.glassHidden = $('scan-mode-glass').classList.contains('hidden');
            out.sidesShown = !$('scan-sides-row').classList.contains('hidden');
            // The FastFoto has its sides the other way round: on to start with
            out.swap = $('scan-swap').checked;
            // Its tone: neutral (the TWAIN helper asks the driver for FastFoto's)
            out.tone = [$('scan-bright').value, $('scan-contrast').value].join();
            // The scanner's own fixes, as switches: on, as FastFoto has them;
            // gone when it doesn't crop itself (they go with its own crop)
            const shownRow = (id) => !$(id).classList.contains('hidden');
            out.fixes = [shownRow('scan-even-row'), shownRow('scan-streaks-row'), $('scan-even').checked, $('scan-streaks').checked].join();
            $('scan-autosize').checked = false;
            $('scan-autosize').dispatchEvent(new Event('change'));
            out.fixesOff = [shownRow('scan-even-row'), shownRow('scan-streaks-row')].join();
            $('scan-autosize').checked = true;
            $('scan-autosize').dispatchEvent(new Event('change'));
            $('scan-streaks').checked = false;
            $('scan-streaks').dispatchEvent(new Event('change'));
            // Docked down the window's right edge, the photos beside it
            // (where it's laid out, not where its slide in has got to)
            const d = $('dev-dock');
            out.dockAt = [d.offsetLeft, d.offsetWidth, d.offsetTop, d.offsetHeight, innerWidth, innerHeight, $('app').getBoundingClientRect().right];
            out.onScreen = d.offsetLeft + d.offsetWidth === innerWidth && d.offsetTop === 0 && d.offsetHeight === innerHeight &&
                Math.abs($('app').getBoundingClientRect().right - d.offsetLeft) < 2;
            // Scanner's own settings…: offered for a TWAIN feeder; saved, then forgotten
            await wait(() => !$('scan-own-row').classList.contains('hidden'));
            out.ownShown = !$('scan-own-row').classList.contains('hidden') && $('scan-own-forget').classList.contains('hidden');
            $('scan-own').click();
            await wait(() => /saved/.test($('scan-own').textContent));
            out.ownSaved = $('scan-own').textContent + '|' + !$('scan-own-forget').classList.contains('hidden');
            $('scan-own-forget').click();
            await wait(() => $('scan-own-forget').classList.contains('hidden'));
            out.ownCalls = (window.__ownCalls || []).join(',');
            $('scan-sides').value = 'both';
            $('scan-sides').dispatchEvent(new Event('change'));
            out.names = $('scan-preview').textContent;
            $('scan-dpi').value = '600';
            $('scan-dpi').dispatchEvent(new Event('change'));
            $('scan-go').click();
            await wait(() => $('scan-panel').dataset.state === 'done');
            out.req = window.__scanReq;
            await wait(() => app.files.some(f => f.name === 'photo4-b.jpg'));
            out.files = app.files.map(f => f.name).sort().join();
            // The newest photo (not its back) is open, large
            await wait(() => app.viewMode === 'single' && app.currentFile && app.currentFile.name === 'photo4.jpg');
            out.shown = app.viewMode + ' ' + (app.currentFile && app.currentFile.name);
            // Swap off: remembered for that scanner
            $('scan-settings').click();
            // Back in setup, the names carry on after the photos just scanned
            out.namesAfter = [$('scan-prefix').value, $('scan-next').value];
            out.howHidden = $('scan-mode-row').classList.contains('hidden');
            $('scan-swap').checked = false;
            $('scan-swap').dispatchEvent(new Event('change'));
            out.swapKept = JSON.parse(localStorage.getItem('jeditor.scanSwap'))['EPSON FF-680W'] === false;
            // A tone chosen for it is kept for it
            $('scan-contrast').value = '-20';
            $('scan-contrast').dispatchEvent(new Event('change'));
            Scan.loadOptsFor(Scan.device());
            out.toneKept = $('scan-contrast').value;
            Scan.close();
            return out;
        });
        check('the FastFoto (a feeder) gets the feeder and its sides; no glass offered', r.mode === 'feeder' && r.glassHidden && r.sidesShown, JSON.stringify([r.mode, r.glassHidden, r.sidesShown]));
        check('... its front and back are swapped to start with (Advanced)', r.swap);
        check('both sides: each back is named after its front, with -b', /photo3\.jpg and its back photo3-b\.jpg/.test(r.names), r.names);
        check('Scan sends the feeder settings, with no scanner window', r.req && r.req.source === 'feeder' && r.req.sides === 'both' && r.req.swap === true && r.req.dpi === 600 && r.req.bedW === 8.5 && r.req.bedH === 14 && r.req.format === 'jpeg', JSON.stringify(r.req));
        check('... fronts and backs come in', /photo3-b\.jpg,photo3\.jpg,photo4-b\.jpg,photo4\.jpg/.test(r.files), r.files);
        check('... each photo opens large as it comes in (not the backs)', r.shown === 'single photo4.jpg', r.shown);
        check('... and the scanner is asked to crop each photo itself (its own auto-size)', r.req && r.req.autosize === true, JSON.stringify(r.req));
        check('its own fixes are switches, on to start with, shown only with its own crop', r.fixes === 'true,true,true,true' && r.fixesOff === 'false,false', JSON.stringify([r.fixes, r.fixesOff]));
        check('the dock is down the window\'s right edge, and the photos make room for it', r.onScreen, JSON.stringify(r.dockAt));
        check('... one turned off is sent off', r.req && r.req.even === true && r.req.streaks === false, JSON.stringify(r.req));
        check('the swap is remembered for that scanner', r.swapKept);
        check('Change settings after a scan: the names carry on from it (not the numbers taken now)', r.namesAfter[0] === 'photo' && r.namesAfter[1] === '5', JSON.stringify(r.namesAfter));
        check('a scanner with only a feeder: no How choice shown', r.howHidden);
        check('a FastFoto starts at brightness 0, contrast 0 (its driver gives FastFoto\'s tone); sent with the scan', r.tone === '0,0' && r.req.brightness === 0 && r.req.contrast === 0, JSON.stringify([r.tone, r.req.brightness, r.req.contrast]));
        check('... and a tone chosen for it is kept', r.toneKept === '-20', JSON.stringify(r.toneKept));
        check('Scanner\'s own settings… opens its window, says when settings are saved, and Forget goes back', r.ownShown && r.ownSaved === 'Scanner\'s own settings… (saved)|true'
            && /^state EPSON FF-680W.*show EPSON FF-680W.*forget EPSON FF-680W/.test(r.ownCalls), JSON.stringify([r.ownShown, r.ownSaved, r.ownCalls]));
        check('feeder suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: a scanner that only opens in Older TWAIN mode');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            window.__scanners = { devices: [
                { id: 'Plustek OpticBook A300 Plus-TWAIN', name: 'Plustek OpticBook A300 Plus-TWAIN', driver: 'twain' },
                { id: 'Mystery Scanner', name: 'Mystery Scanner', driver: 'twain' }], problems: [] };
            // The app found the OpticBook only opens in compatibility mode;
            // the other one wouldn't say what it has at all
            window.__capsFor = (o) => /OpticBook/.test(o.device)
                ? { bedW: 8.27, bedH: 11.69, dpis: [75, 150, 300, 600], gray: true, guessed: true, flatbed: true, feeder: false, compat: true }
                : { bedW: 8.27, bedH: 11.69, dpis: [75, 150, 300, 600], gray: true, guessed: false, flatbed: false, feeder: false };
            const dir = await makeOrder('Book Order', 1);
            await openOrder(dir);
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled && Scan.caps['Plustek OpticBook A300 Plus-TWAIN']);
            await wait(() => $('scan-compat').checked);
            out.kept = !!JSON.parse(localStorage.getItem('jeditor.scanCompat') || '{}')['Plustek OpticBook A300 Plus-TWAIN'];
            out.checked = $('scan-compat').checked;
            out.toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /Older TWAIN mode/.test(t)) || '';
            out.glass = Scan.mode() === 'glass';
            // Asked again (next caps, preview, scan) in that mode
            $('scan-device').value = 'Mystery Scanner';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => Scan.caps['Mystery Scanner']);
            out.bothOffered = !$('scan-mode-glass').classList.contains('hidden') && !$('scan-mode-feeder').classList.contains('hidden') && Scan.mode() === 'glass';
            $('scan-device').value = 'Plustek OpticBook A300 Plus-TWAIN';
            $('scan-device').dispatchEvent(new Event('change'));
            $('scan-go').click();
            await wait(() => window.__previewReq);
            out.previewCompat = window.__previewReq.compat === true;
            // Its glass isn't said, but jEditor knows the A300's: A3
            out.a3 = [window.__previewReq.bedW, window.__previewReq.bedH, window.__previewReq.dpi];
            await wait(() => !Scan.waiting);
            // Another size: remembered, previewed again
            window.__previewReq = null;
            $('scan-pv-glass').value = 'letter';
            $('scan-pv-glass').dispatchEvent(new Event('change'));
            await wait(() => window.__previewReq);
            out.letter = [window.__previewReq.bedW, window.__previewReq.bedH];
            out.kept = JSON.parse(localStorage.getItem('jeditor.scanBed'))['Plustek OpticBook A300 Plus-TWAIN'];
            await wait(() => !Scan.waiting);
            Scan.close();
            return out;
        });
        check('Older TWAIN mode found by the app is turned on for that scanner, and said', r.kept && r.checked && /OpticBook.*Older TWAIN mode/.test(r.toast), JSON.stringify(r));
        check('... and used from then on', r.previewCompat && r.glass);
        check('a scanner that won\'t say what it has gets both the glass and the feeder offered', r.bothOffered);
        check('glass size: the A300\'s is known (A3), previewed at about 150 dpi; another size is remembered and previewed again', r.a3.join() === '11.69,16.54,150' && r.letter.join() === '8.5,11' && r.kept === 'letter', JSON.stringify([r.a3, r.letter, r.kept]));
        check('compat suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: only the scanners plugged in, and only what each can do');
    {
        const context = await browser.newContext({ viewport: { width: 1280, height: 860 } });
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const names = () => [...$('scan-device').options].map(o => (o.parentElement.tagName === 'OPTGROUP' ? '~' : '') + o.textContent).join(', ');
            // The FastFoto is plugged in, the OpticBook's driver is there but
            // the scanner isn't, and the app can't tell for the third
            window.__scanners = { devices: [
                { id: 'EPSON FF-680W', name: 'EPSON FF-680W', driver: 'twain', found: true },
                { id: 'Plustek OpticBook A300', name: 'Plustek OpticBook A300', driver: 'twain', found: false },
                { id: 'Mystery', name: 'Mystery', driver: 'twain', found: null }], problems: [] };
            window.__capsFor = (o) => /EPSON/.test(o.device)
                ? { bedW: 8.5, bedH: 11.7, dpis: [100, 200, 300, 600], gray: false, guessed: false, flatbed: false, feeder: true, duplex: false, dpisSure: true, optical: 600, autoSize: false }
                : /OpticBook/.test(o.device)
                    ? { bedW: 8.5, bedH: 11.7, dpis: [150, 300, 600], gray: true, guessed: false, flatbed: true, feeder: false, duplex: false, dpisSure: true, optical: 600 }
                    : { bedW: 8.27, bedH: 11.69, dpis: [75, 150, 300, 600, 1200], gray: true, guessed: true, flatbed: true, feeder: true, dpisSure: false };
            const dir = await makeOrder('Plugged Order', 2);
            await openOrder(dir);
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled && Scan.caps['EPSON FF-680W']);
            out.listed = names();
            // Resolutions: the scanner's own, none above its optical one
            out.dpis = [...$('scan-dpi').options].map(o => o.value).join() + ' | ' + $('scan-dpi').title;
            out.sureNote = $('scan-dpi-note').classList.contains('hidden');
            // No grayscale, no backs, no crop of its own: not offered
            out.gray = $('scan-color').querySelector('option[value="gray"]').hidden;
            out.sides = $('scan-sides-row').classList.contains('hidden') && $('scan-sides').value === 'front';
            out.autosize = $('scan-autosize-row').classList.contains('hidden');
            // More…: the ones not found, under their own heading
            $('scan-device').value = Scan.MORE;
            $('scan-device').dispatchEvent(new Event('change'));
            out.more = names() + ' | ' + $('scan-device').value;
            await wait(() => Scan.caps['Plustek OpticBook A300']);
            // Glass sizes: none bigger than its glass
            await Scan.fillBeds(Scan.device());
            out.beds = [...$('scan-pv-glass').options].map(o => o.value).join();
            // Unsure: the usual ones, and it says so
            $('scan-device').value = 'Mystery';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => Scan.caps['Mystery']);
            out.unsure = !$('scan-dpi-note').classList.contains('hidden') && /didn't say/.test($('scan-dpi-note').textContent);
            // One that's slow to answer, or never does, or fails: there are
            // always resolutions to choose (an empty list was a bug)
            const capsFor = window.__capsFor;
            const listedBefore = window.__scanners;
            window.__capsFor = (o) => /Slow/.test(o.device) ? new Promise(() => {})
                : /Broken/.test(o.device) ? Promise.reject(new Error('The scanner sent nothing back')) : capsFor(o);
            window.__scanners = JSON.parse(JSON.stringify(listedBefore));
            window.__scanners.devices.push({ id: 'Slow', name: 'Slow', driver: 'twain', found: true }, { id: 'Broken', name: 'Broken', driver: 'twain', found: true });
            await Scan.loadDevices(true);
            const dpiNow = () => [...$('scan-dpi').options].map(o => o.value).join();
            $('scan-device').value = 'Slow';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => /Asking/.test($('scan-dpi-note').textContent));
            out.slow = dpiNow() + ' ' + !$('scan-dpi-note').classList.contains('hidden');
            $('scan-device').value = 'Broken';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => /didn't say/.test($('scan-dpi-note').textContent));
            out.broken = dpiNow();
            // Above its optical one (made by the driver): offered, labeled
            Scan.caps['Interp'] = { bedW: 8.5, bedH: 11.7, dpis: [300, 600, 1200], gray: true, flatbed: false, feeder: true, dpisSure: true, optical: 600 };
            window.__scanners.devices.push({ id: 'Interp', name: 'Interp', driver: 'twain', found: true });
            await Scan.loadDevices(true);
            $('scan-device').value = 'Interp';
            $('scan-device').dispatchEvent(new Event('change'));
            await wait(() => /interpolated/.test($('scan-dpi').textContent));
            const g = $('scan-dpi').querySelector('optgroup');
            out.interp = dpiNow() + ' | ' + (g ? [...g.children].map(o => o.textContent).join() : 'no group');
            window.__capsFor = capsFor;
            window.__scanners = listedBefore;
            await Scan.loadDevices(true);
            // Plugged in while the dock is open: the list follows, the choice kept
            Scan.showAllScanners = false;
            $('scan-device').value = 'EPSON FF-680W';
            $('scan-device').dispatchEvent(new Event('change'));
            window.__scanners = JSON.parse(JSON.stringify(window.__scanners));
            window.__scanners.devices[1].found = true;
            dispatchEvent(new Event('jeditor-devices'));
            await wait(() => !/~/.test(names()));
            out.plugged = names() + ' | ' + $('scan-device').value;
            // Back to a scanner asked already: its own resolutions again
            out.backTo = [...$('scan-dpi').options].map(o => o.value).join() + ' ' + $('scan-dpi-note').classList.contains('hidden');
            // None plugged in: all listed, and it says so
            window.__scanners = { devices: [{ id: 'EPSON FF-680W', name: 'EPSON FF-680W', driver: 'twain', found: false }], problems: [] };
            await Scan.loadDevices(true);
            out.none = names() + ' | ' + $('scan-problems').textContent;
            // ... and one that scans all the same (on the network) stays listed
            window.__scanners = { devices: [{ id: 'EPSON FF-680W', name: 'EPSON FF-680W', driver: 'twain', found: false }, { id: 'Mystery', name: 'Mystery', driver: 'twain', found: null }], problems: [] };
            await Scan.loadDevices(true);
            out.beforeScan = names();
            await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', source: 'feeder', dpi: 300 });
            await Scan.loadDevices(true);
            out.kept = names();

            // Show each one: a switch while it scans, the same as the setting
            $('scan-show').checked = true;
            window.__scanHang = true;
            const hung = Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', source: 'feeder', dpi: 300 });
            await wait(() => $('scan-panel').dataset.state === 'scanning');
            const live = $('scan-show-live');
            out.liveShown = live.offsetParent !== null && live.checked;
            live.click();
            out.liveOff = !$('scan-show').checked && JSON.parse(localStorage.getItem('jeditor.scan')).show === false;
            $('scan-stop').click();
            await hung;
            window.__scanHang = false;
            out.liveHidden = live.offsetParent !== null;
            Scan.setState('setup');
            return out;
        });
        check('only the scanners plugged in are listed (and one that can\'t be told); the rest under More…', r.listed === 'EPSON FF-680W, Mystery, More: 1 not plugged in…', r.listed);
        check('... More… lists them, under their own heading, and picks one', r.more === 'EPSON FF-680W, Mystery, ~Plustek OpticBook A300 | Plustek OpticBook A300', r.more);
        check('... one plugged in while the dock is open is listed, the choice kept', r.plugged === 'EPSON FF-680W, Plustek OpticBook A300, Mystery | EPSON FF-680W', r.plugged);
        check('... none plugged in: all listed, and it says so', r.none === '~EPSON FF-680W | None of these seem to be plugged in. Is the scanner plugged in and turned on? One on the network can still be chosen.', r.none);
        check('... one that scans all the same (on the network) stays listed', r.beforeScan === 'Mystery, More: 1 not plugged in…' && r.kept === 'EPSON FF-680W, Mystery', JSON.stringify([r.beforeScan, r.kept]));
        check('resolutions: the scanner\'s own, up to its optical one', r.dpis === '100,200,300,600 | Up to 600 dpi, the scanner\'s optical resolution' && r.sureNote, r.dpis);
        check('... a scanner that didn\'t say: the usual ones, and the dock says so', r.unsure);
        check('... one still being asked: the usual resolutions meanwhile, and it says so', r.slow === '150,200,300,400,600,1200 true', r.slow);
        check('... one that fails to answer: the usual resolutions, never an empty list', r.broken === '150,200,300,400,600,1200', r.broken);
        check('... above its optical resolution: offered under their own heading, labeled interpolated', r.interp === '300,600,1200 | 1200 dpi (interpolated)', r.interp);
        check('... back to a scanner asked already: its own resolutions, not the last one\'s', r.backTo === '100,200,300,600 true', r.backTo);
        check('grayscale, backs and its own crop aren\'t offered when the scanner can\'t', r.gray && r.sides && r.autosize, JSON.stringify([r.gray, r.sides, r.autosize]));
        check('glass sizes: none bigger than the scanner\'s glass', r.beds === 'auto,a4,letter,epson', r.beds);
        check('show each new photo: a switch always in view, the same setting, remembered', r.liveShown && r.liveOff && r.liveHidden, JSON.stringify([r.liveShown, r.liveOff, r.liveHidden]));
        check('plugged suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: Scan and Camera docked, folded to a rail, popped out');
    {
        const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const root = document.documentElement;
            await openOrder(await makeOrder('Dock', 3));
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            const shown = () => ['scan', 'cam'].filter(k => !$(k + '-panel').classList.contains('hidden')).join() + ':' + document.querySelector('input[name="dock-tab"]:checked').value;
            // One panel: its switch goes between the scanner and the camera
            out.first = shown() + !$('dock-tabs').classList.contains('hidden');
            document.querySelector('input[name="dock-tab"][value="cam"]').click();
            await wait(() => !$('cam-device').disabled);
            out.second = shown();
            // ... as their toolbar buttons do
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            out.third = shown();
            // Find anything has what the panel does, as it is now
            const cmds = () => { Palette.ctx = 'photos'; return Palette.collect().filter(c => /^cmd:dock/.test(c.id)); };
            out.find = cmds().map(c => c.name).join();
            cmds().find(c => c.action === 'dock.camera').run();
            await wait(() => !$('cam-device').disabled);
            out.findCam = shown() + cmds().map(c => c.name).join();
            $('btn-scan').click();
            await wait(() => !$('scan-device').disabled);
            // While one works, the other waits
            window.__scanHang = true;
            Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', source: 'feeder', dpi: 300 });
            await wait(() => $('scan-panel').dataset.state === 'scanning');
            await new Promise(r => setTimeout(r, 20));
            out.findStop = cmds().some(c => c.name === 'Stop scanning');
            out.waits = document.querySelector('input[name="dock-tab"][value="cam"]').disabled;
            $('btn-camera').click();
            await new Promise(r => setTimeout(r, 20));
            out.stays = shown();
            $('scan-stop').click();
            await wait(() => !Scan.running);
            window.__scanHang = false;
            await wait(() => $('scan-panel').dataset.state === 'done');
            Scan.setState('setup');
            out.room = Math.round($('app').getBoundingClientRect().width) === innerWidth - 340;
            // Folded: a rail of its status, button and count
            $('scan-min').click();
            await new Promise(r => setTimeout(r, 50));
            const rows = [...document.querySelectorAll('.dock-rail-dev')].filter(d => !d.hidden).map(d => d.dataset.kind + ':' + d.querySelector('[data-go]').title);
            out.rail = root.classList.contains('dock-folded') && rows.join() === 'scan:Scan' && Math.round($('app').getBoundingClientRect().width) === innerWidth - 56;
            $('dock-open').click();
            out.unfolded = !root.classList.contains('dock-folded');
            // Adjust, Paint or Crop open: the rail, beside the mode's screen
            $('crop-editor').classList.remove('hidden');
            await new Promise(r => setTimeout(r, 50));
            out.modeRail = root.classList.contains('dock-folded') && Math.round($('crop-editor').getBoundingClientRect().right) === innerWidth - 56;
            $('crop-editor').classList.add('hidden');
            await new Promise(r => setTimeout(r, 50));
            out.modeBack = !root.classList.contains('dock-folded');
            return out;
        });
        // The switch's halves are all there to click; the buttons float, with no bar
        const look = await page.evaluate(() => {
            const w = (e) => e.getBoundingClientRect().width;
            const seg = document.getElementById('dock-tabs');
            const foot = getComputedStyle(document.querySelector('#scan-panel .scan-dock-foot'));
            const stop = getComputedStyle(document.getElementById('scan-cancel'));
            return { halves: [...seg.querySelectorAll('label > span')].every(s => w(s) > w(seg) / 2 - 4), bar: foot.backgroundColor + foot.borderTopWidth, glass: stop.backdropFilter !== 'none' };
        });
        // Its edge drags to resize it: 280px to half the window, the photos
        // following; remembered; double-click for its own width again
        const widths = () => page.evaluate(() => [document.getElementById('dev-dock').offsetWidth, innerWidth - Math.round(document.getElementById('app').getBoundingClientRect().width), JSON.parse(localStorage.getItem('jeditor.devDock') || '{}').width]);
        const drag = async (to) => {
            const g = await page.locator('#dock-grip').boundingBox();
            await page.mouse.move(g.x + g.width / 2, 400);
            await page.mouse.down();
            await page.mouse.move(to, 400, { steps: 3 });
            const live = await widths();
            await page.mouse.up();
            return [live, await widths()];
        };
        const sized = await drag(840), narrowest = await drag(1270), widest = await drag(100);
        const keptPop = await page.evaluate(() => { DevDock.setPopOnMin(true); return DevDock.prefs().width; });
        await page.locator('#dock-grip').dblclick();
        const own = await widths();
        check('the dock\'s switch: each half fills its side', look.halves);
        check('the dock\'s buttons float as glass, with no bar behind them', look.bar === 'rgba(0, 0, 0, 0)0px' && look.glass, JSON.stringify(look));
        check('dragging the dock\'s edge resizes it, the photos following as it moves, and it\'s remembered', Math.abs(sized[0][0] - 440) < 5 && sized[0][0] === sized[0][1] && sized[1][2] === sized[1][0], JSON.stringify(sized));
        check('... no narrower than 280px, no wider than half the window', narrowest[1][0] === 280 && widest[1][0] === 640 && keptPop === 640, JSON.stringify([narrowest, widest, keptPop]));
        check('... double-click: its own width again', own[0] === 340 && own[1] === 340 && own[2] === undefined, JSON.stringify(own));
        // Pop out: the panel itself, its switch too, in a window of its own
        const wide = await page.evaluate(() => { DevDock.setWidth('width', 420); return document.getElementById('dev-dock').offsetWidth; });
        const [mini] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => document.getElementById('scan-pop').click())]);
        await mini.waitForSelector('#scan-go');
        const popped = await page.evaluate(async () => {
            await new Promise(r => setTimeout(r, 50));
            const root = document.documentElement.classList;
            return { gone: !document.getElementById('dev-dock'), full: Math.round(document.getElementById('app').getBoundingClientRect().width) === innerWidth, rail: root.contains('dock-on') || root.contains('dock-folded'), dot: document.getElementById('btn-scan').classList.contains('dock-elsewhere') };
        });
        const vis = (id) => mini.evaluate(i => !!document.getElementById(i) && document.getElementById(i).getClientRects().length > 0, id);
        const m1 = { tabs: await vis('dock-tabs'), device: await vis('scan-device'), folder: await vis('scan-folder'), go: await vis('scan-go'), min: await vis('scan-min'), rail: await vis('dock-rail'), title: await mini.title() };
        // Its switch, to the camera and back, there
        await mini.click('#dock-tabs label:nth-child(2)');
        await mini.waitForFunction(() => !document.getElementById('cam-device').disabled);
        const m1b = [await vis('cam-go'), await vis('scan-go'), await mini.title()];
        // The live view: a bigger window, as the old one was
        await mini.click('#cam-go');
        await mini.waitForFunction(() => document.getElementById('cam-panel').dataset.state === 'live');
        const live = await page.evaluate(async () => { await wait(() => window.__popSize); const s = window.__popSize; window.__tetherEnd(null); await wait(() => !Camera.session); return s.join(); });
        await mini.click('#dock-tabs label:nth-child(1)');
        await mini.waitForFunction(() => !document.getElementById('scan-device').disabled);
        // Show each new photo is remembered; its button scans
        await mini.click('#scan-panel .scan-live-show');
        const showOff = await page.evaluate(() => JSON.parse(localStorage.getItem('jeditor.scan')).show === false);
        await mini.click('#scan-go');
        await mini.waitForFunction(() => document.getElementById('scan-panel').dataset.state === 'done');
        const m2 = await mini.evaluate(() => [document.getElementById('scan-go').textContent, document.querySelectorAll('#scan-strip figure').length]);
        // Back into the dock, as wide as it was
        await Promise.all([mini.waitForEvent('close'), mini.click('#scan-pop')]);
        const back = await page.evaluate(async () => {
            await new Promise(r => setTimeout(r, 50));
            const d = document.getElementById('dev-dock');
            return !!d && !d.classList.contains('popped') && !DevDock.win && document.documentElement.classList.contains('dock-on') && !document.getElementById('btn-scan').classList.contains('dock-elsewhere') && d.offsetWidth;
        });
        // Its own close button docks it too
        const [shut] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => DevDock.popOut())]);
        await shut.waitForSelector('#scan-go');
        await shut.close();
        const shutBack = await page.evaluate(async () => { await wait(() => !DevDock.win); return !!document.getElementById('scan-go'); });
        // Minimized while it scans: it pops out by itself, and back in after
        await page.evaluate(async () => {
            window.__scanHang = true;
            Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '', source: 'feeder', dpi: 300 });
            await wait(() => document.getElementById('scan-panel').dataset.state === 'scanning');
        });
        const [auto] = await Promise.all([page.waitForEvent('popup'), page.evaluate(() => dispatchEvent(new CustomEvent('jeditor-minimized', { detail: { minimized: true } })))]);
        await auto.waitForSelector('#scan-stop');
        const autoGo = await auto.evaluate(() => document.getElementById('scan-stop').getClientRects().length > 0);
        await Promise.all([auto.waitForEvent('close'), page.evaluate(() => dispatchEvent(new CustomEvent('jeditor-minimized', { detail: { minimized: false } })))]);
        const autoBack = await page.evaluate(async () => {
            const docked = !DevDock.win && !!document.getElementById('scan-stop');
            document.getElementById('scan-stop').click();
            await wait(() => !Scan.running);
            window.__scanHang = false;
            return docked;
        });
        check('one panel: the switch and the toolbar buttons go between the scanner and the camera, never both', r.first === 'scan:scantrue' && r.second === 'cam:cam' && r.third === 'scan:scan' && r.room, JSON.stringify(r));
        check('Find anything has Scan, Camera, what the panel does now, and Pop out', r.find === 'Scan…,Camera…,Start scanning,Pop out Scan and Camera' && r.findCam === 'cam:camScan…,Camera…,Connect the camera,Pop out Scan and Camera' && r.findStop, JSON.stringify([r.find, r.findCam, r.findStop]));
        check('... while the scanner works, the camera waits', r.waits && r.stays === 'scan:scan', JSON.stringify([r.waits, r.stays]));
        check('folded: a rail with its button, and the photos take the room back', r.rail && r.unfolded, JSON.stringify([r.rail, r.unfolded]));
        check('in Adjust, Paint or Crop it\'s the rail, beside the mode\'s screen', r.modeRail && r.modeBack, JSON.stringify([r.modeRail, r.modeBack]));
        check('Pop out: the dock and its rail go, the photos take the full width, and its toolbar button has a dot', popped.gone && popped.full && !popped.rail && popped.dot, JSON.stringify(popped));
        check('... the window has the whole panel, its switch included', m1.tabs && m1.device && m1.folder && m1.go && !m1.min && !m1.rail && m1.title === 'Scan', JSON.stringify(m1));
        check('... the switch goes to the camera there', m1b[0] && !m1b[1] && m1b[2] === 'Camera', JSON.stringify(m1b));
        check('... and it asks for a bigger window for the live view', live === '620,740', live);
        check('... Show each new photo is remembered there', showOff);
        check('... it scans there', m2[0] === 'Scan more' && m2[1] === 2, JSON.stringify(m2));
        check('... popping in docks it again, as wide as it was; so does closing the window', wide === 420 && back === 420 && shutBack, JSON.stringify([wide, back, shutBack]));
        check('minimized while scanning: it pops out by itself (with Stop), and back in after', autoGo && autoBack, JSON.stringify([autoGo, autoBack]));
        check('dock suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: move or copy to any folder, outside the project too');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const BS = String.fromCharCode(92);
            const rows = () => [...document.querySelectorAll('#fp-list .fp-row')].map(r => (r.classList.contains('head') ? '#' : '') + (r.querySelector('.fp-name') ? r.querySelector('.fp-name').textContent : r.textContent));
            const row = (re) => [...document.querySelectorAll('#fp-list .fp-row')].find(r => re.test(r.textContent));
            const key = (k) => $('folder-picker').dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            // D: has the projects folder, D:\Orders; the archive is a project there
            window.__drives = window.__drives.concat([{ path: 'D:' + BS, name: 'Data (D:)', kind: 'disk', total: 2e12, free: 1e12 }]);
            const archive = await makeOrder('Archive', 0);
            Object.assign(window.__tree, {
                ['D:' + BS]: { path: 'D:' + BS, name: 'D:' + BS, parent: null, folders: [{ name: 'Orders', path: 'D:' + BS + 'Orders' }] },
                ['D:' + BS + 'Orders']: { path: 'D:' + BS + 'Orders', name: 'Orders', parent: 'D:' + BS, folders: [{ name: 'Archive', path: 'D:' + BS + 'Orders' + BS + 'Archive' }, { name: 'Out Order', path: 'D:' + BS + 'Orders' + BS + 'Out Order' }] },
                ['D:' + BS + 'Orders' + BS + 'Archive']: { path: 'D:' + BS + 'Orders' + BS + 'Archive', name: 'Archive', parent: 'D:' + BS + 'Orders', folders: [{ name: 'Ceremony', path: 'D:' + BS + 'Orders' + BS + 'Archive' + BS + 'Ceremony' }] }
            });
            const dir = await makeOrder('Out Order', 4);
            await openOrder(dir);
            const file = (n) => app.files.find(f => f.name === n);
            Folders.openPicker([file('photo1.jpg')], 'move');
            out.list = rows().join(', ');
            // Other folders on this PC: drives, then folders
            row(/Other folders on this PC/).click();
            await wait(() => rows().some(t => /Data \(D:\)/.test(t)));
            out.start = rows().join(', ');
            row(/Data \(D:\)/).click();
            await wait(() => rows().includes('Orders'));
            row(/^Orders/).click();
            await wait(() => rows().includes('Archive'));
            row(/^Archive/).click();
            await wait(() => rows().includes('Ceremony'));
            out.where = [...$('fp-where').querySelectorAll('.fp-crumb')].map(b => b.textContent).join(' › ');
            out.inside = rows().join(', ');
            // Backspace: up a folder
            key('Backspace');
            await wait(() => rows().includes('Out Order'));
            out.up = [...$('fp-where').querySelectorAll('.fp-crumb')].map(b => b.textContent).join(' › ');
            // A new folder typed there: made, and the photo moved into it
            $('fp-filter').value = 'Picks';
            $('fp-filter').dispatchEvent(new Event('input'));
            out.newRow = rows().join(', ');
            out.hiNew = document.querySelector('#fp-list .fp-row.hi').textContent;
            key('Enter');
            await wait(() => window.__transfer);
            out.moved = window.__transfer;
            await wait(() => !file('photo1.jpg'));
            out.gone = !file('photo1.jpg');
            out.toast = toasts();
            out.history = History.describe(app._undoStack[app._undoStack.length - 1]);
            // Next time: the folder is offered straight away, under Elsewhere
            window.__transfer = null;
            Folders.openPicker([file('photo2.jpg')], 'copy');
            out.recent = rows().join(', ');
            row(/^Picks/).click();
            await wait(() => window.__transfer);
            out.copied = window.__transfer;
            // Choose a folder… (Explorer's window); one inside the project is a move within it
            window.__transfer = null;
            window.__pick = 'D:' + BS + 'Orders' + BS + 'Out Order' + BS + 'Ceremony';
            Folders.openPicker([file('photo3.jpg')], 'move');
            row(/Choose a folder/).click();
            await wait(() => file('photo3.jpg') && file('photo3.jpg').relPath === 'Ceremony/photo3.jpg');
            out.within = !window.__transfer;
            return out;
        });
        check('Move to… offers folders elsewhere: other folders on this PC, and Explorer\'s window', /#Elsewhere, Other folders on this PC…, Choose a folder…$/.test(r.list), r.list);
        check('... browsing starts at the drives and the usual folders', r.start === '#Drives, Local disk (C:), Data (D:), USB drive (E:), #Folders, Desktop', r.start);
        check('... into a folder: Move here first, then its folders; the path above, each part a link', r.inside === 'Move here: Archive, Ceremony' && r.where === 'This PC › D: › Orders › Archive', JSON.stringify([r.inside, r.where]));
        check('... Backspace goes up a folder', /› Orders$/.test(r.up), r.up);
        check('... a name typed there: a new folder, and they go into it', r.newRow === 'Move here: Orders, New folder “Picks”' && /New folder/.test(r.hiNew) && r.moved.dest === 'D:\\Orders\\Picks' && r.moved.copy === false && r.gone, JSON.stringify([r.newRow, r.hiNew, r.moved]));
        check('... said, with Ctrl+Z (and in History)', /Moved 1 photo into Picks — Ctrl\+Z undoes it/.test(r.toast) && r.history.what === 'Move' && r.history.detail === '1 photo to Picks', JSON.stringify([r.toast, r.history]));
        check('a folder used is offered next time, under Elsewhere (and copies there)', /#Elsewhere, Picks, Other folders/.test(r.recent) && r.copied.copy === true && r.copied.dest === 'D:\\Orders\\Picks', JSON.stringify([r.recent, r.copied]));
        check('Choose a folder… inside the project moves it within the project', r.within);
        check('any folder: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: tethered shooting');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const dir = await makeOrder('Shoot Order', 2);
            await openOrder(dir);
            out.button = getComputedStyle($('btn-camera')).display !== 'none';
            $('btn-camera').click();
            await wait(() => !$('cam-device').disabled);
            out.cameras = [...$('cam-device').options].map(o => o.textContent).join(', ');
            out.ready = $('cam-device').value;
            $('cam-device').value = 'cam-2';
            $('cam-device').dispatchEvent(new Event('change'));
            out.notReady = [$('cam-go').disabled, $('cam-note').textContent];
            $('cam-device').value = 'cam-1';
            $('cam-device').dispatchEvent(new Event('change'));
            out.names = [$('cam-prefix').value, $('cam-next').value, $('cam-names').textContent];
            out.defaults = [$('cam-card').checked, $('cam-show').checked, $('cam-liveview').checked];
            $('cam-go').click();
            await wait(() => $('cam-panel').dataset.state === 'live');
            out.req = window.__tetherReq;
            out.title = $('cam-title').textContent;
            await wait(() => window.__tetherFrames >= 5);
            await wait(() => $('cam-frame').complete && $('cam-frame').naturalWidth > 0);
            out.frames = window.__tetherFrames;
            // F12 takes a photo; RAW + JPEG come in under one number
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'F12', bubbles: true }));
            await wait(() => app.files.some(f => f.name === 'photo3.jpg'));
            out.files = app.files.map(f => f.name).sort().join();
            out.status = $('cam-status').textContent;
            out.strip = [...$('cam-strip').querySelectorAll('figcaption')].map(c => c.textContent).join();
            await wait(() => app.viewMode === 'single' && app.currentFile && app.currentFile.name === 'photo3.jpg');
            out.shown = app.currentFile && app.currentFile.name;
            // The button in the live view too
            $('cam-shoot').click();
            await wait(() => app.files.some(f => f.name === 'photo4.jpg'));
            out.calls = window.__tetherCalls.slice();
            // One shutter while the live view is on (Take photo hidden);
            // a double-click on the view makes it bigger, and back
            out.oneShutter = getComputedStyle($('cam-take')).display === 'none' && getComputedStyle($('cam-big')).display === 'none';
            $('cam-view').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            out.bigger = $('cam-panel').classList.contains('big');
            $('cam-view').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            out.bigger = out.bigger && !$('cam-panel').classList.contains('big');
            // Keep a copy on the card: changed while connected, sent at once
            $('cam-card').checked = false;
            $('cam-card').dispatchEvent(new Event('change'));
            out.cardSet = window.__tetherCalls.includes('set {"keepOnCard":false}');
            // Folded to the rail: live view stops; back: it starts again
            $('cam-min').click();
            out.liveOff = window.__tetherCalls.includes('live false');
            $('dock-open').click();
            out.liveOn = window.__tetherCalls.lastIndexOf('live true') > window.__tetherCalls.indexOf('live false');
            // Closing while connected only folds it to the rail
            $('cam-x').click();
            out.small = document.documentElement.classList.contains('dock-folded') && !$('cam-panel').classList.contains('hidden');
            Camera.setSmall(false);
            // Disconnect
            $('cam-stop').click();
            await wait(() => $('cam-panel').dataset.state === 'setup');
            out.ended = $('cam-note').textContent;
            out.nextNames = $('cam-next').value;
            // The camera goes away: says so, with what came in
            $('cam-go').click();
            await wait(() => $('cam-panel').dataset.state === 'live');
            await window.__tetherShoot();
            window.__tetherEnd('The camera was unplugged or turned off');
            await wait(() => UI.isOpen());
            out.alert = $('uid-title').textContent + ' — ' + $('uid-text').textContent;
            $('uid-ok').click();
            out.detailsOnError = !$('cam-log').classList.contains('hidden');
            out.prefs = JSON.parse(localStorage.getItem('jeditor.camera'));
            Camera.close();
            return out;
        });
        check('Camera is in the toolbar, after Scan', r.button);
        check('it lists Sony cameras, saying which aren\'t in PC Remote mode, and picks a ready one', r.cameras === 'Sony A7 III, Sony A7 IV (not in PC Remote mode)' && r.ready === 'cam-1', JSON.stringify([r.cameras, r.ready]));
        check('... a camera not in PC Remote mode can\'t connect, and it says why', r.notReady[0] === true && /file transfer/.test(r.notReady[1]), JSON.stringify(r.notReady));
        check('names follow on from the folder\'s photos, RAW keeping the number', r.names[0] === 'photo' && r.names[1] === '3' && /photo3\.jpg, photo4\.jpg/.test(r.names[2]) && /RAW/.test(r.names[2]), JSON.stringify(r.names));
        check('keep a copy on the card, show each photo and live view: on to start with', r.defaults.join() === 'true,true,true', r.defaults.join());
        check('Connect asks the app to tether into the project\'s folder, by path', r.req && r.req.camera === 'cam-1' && r.req.folder === 'D:\\Orders\\Shoot Order' && r.req.prefix === 'photo' && r.req.next === 3 && r.req.keepOnCard === true && r.req.live === true, JSON.stringify(r.req));
        check('connected: the live view shows, one frame after another as each is shown', /Sony A7 III/.test(r.title) && r.frames >= 5, JSON.stringify([r.title, r.frames]));
        check('F12 takes a photo: RAW + JPEG come in, both into the project', r.files === 'c1.jpg,photo1.jpg,photo2.jpg,photo3.arw,photo3.jpg', r.files);
        check('... counted as one photo', /^1 photo · last: photo3\.jpg/.test(r.status) && r.strip === 'photo3.arw,photo3.jpg', JSON.stringify([r.status, r.strip]));
        check('... and the new photo opens large', r.shown === 'photo3.jpg', r.shown);
        check('the round button in the live view takes one too', r.calls.filter(c => c === 'shoot').length === 2, JSON.stringify(r.calls));
        check('keep a copy on the card goes to the camera when changed', r.cardSet);
        check('live view stops while the dock is folded to its rail, and starts again', r.liveOff && r.liveOn);
        check('closing it while connected only folds it to the rail', r.small);
        check('Disconnect: says how many, and the names carry on for next time', /Disconnected · 2 photos into Shoot Order/.test(r.ended) && r.nextNames === '5', JSON.stringify([r.ended, r.nextNames]));
        check('the camera going away says so, with what came in, and shows Details', /disconnected/.test(r.alert) && /unplugged/.test(r.alert) && /1 photo came in/.test(r.alert) && r.detailsOnError, r.alert);
        check('choices are remembered', r.prefs && r.prefs.camera === 'cam-1' && r.prefs.keepOnCard === false, JSON.stringify(r.prefs));
        check('camera: one shutter on the live view (no Take photo beside it), and a double-click makes the view bigger and back', r.oneShutter && r.bigger, JSON.stringify([r.oneShutter, r.bigger]));
        check('camera suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: an empty folder opens, to scan into');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const dir = await (await opfs('disk')).getDirectoryHandle('Empty Project', { create: true });
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            await wait(() => !app.isLoading);
            out.open = !$('main-interface').classList.contains('hidden') && $('drop-zone').classList.contains('hidden');
            out.noAlert = !UI.isOpen();
            const box = $('grid-view').querySelector('.grid-empty-box');
            out.message = box ? box.textContent : '';
            // With no photos, what needs one is greyed out (Scan stays)
            out.greyed = ['btn-info', 'btn-crop', 'btn-adjust'].every(id => $(id).disabled) && !$('btn-scan').disabled;
            out.art = !!box.querySelector('.grid-empty-art');
            // Its buttons: Scan opens the scan dock, Explorer shows the folder
            box.querySelector('.btn.primary').click();
            out.scanOpened = !$('scan-panel').classList.contains('hidden');
            Scan.close();
            [...box.querySelectorAll('.btn')].find(b => b.textContent === 'Show in Explorer').click();
            out.revealed = window.__revealed;
            out.view = app.viewMode;
            // Scan into it: the photos show up
            window.__scanPages = 2;
            const scanned = await Scan.run({ device: 'EPSON FF-680W', driver: 'twain', folder: '' });
            await wait(() => app.files.length === 2);
            out.names = scanned.names.join();
            out.files = app.files.length;
            out.noMessage = !$('grid-view').classList.contains('grid-empty-project');
            out.live = ['btn-info', 'btn-crop', 'btn-adjust'].every(id => !$(id).disabled);
            // Every photo deleted: it stays open, empty
            window.__noBin = false;
            await app.moveToTrash([...app.files]);
            await wait(() => app.files.length === 0);
            out.stillOpen = !$('main-interface').classList.contains('hidden') && $('drop-zone').classList.contains('hidden');
            out.emptyAgain = $('grid-view').classList.contains('grid-empty-project');
            out.greyedAgain = $('btn-crop').disabled;
            return out;
        });
        check('an empty folder opens as an empty project, no "No photos found"', r.open && r.noAlert && r.view === 'grid', JSON.stringify(r));
        check('... saying how to fill it, with Scan and Show in Explorer buttons', /Scan into this project/.test(r.message) && /ScanShow in Explorer$/.test(r.message) && r.scanOpened && /Empty Project$/.test(r.revealed || ''), JSON.stringify([r.message, r.scanOpened, r.revealed]));
        check('scanning into it shows the photos', r.names === 'Empty-001.jpg,Empty-002.jpg' && r.files === 2 && r.noMessage, JSON.stringify([r.names, r.files, r.noMessage]));
        check('deleting every photo keeps it open, empty', r.stillOpen && r.emptyAgain, JSON.stringify([r.stillOpen, r.emptyAgain]));
        check('... Info, Crop and Adjust grayed out with no photos (with a picture), live once photos come, grayed again when they go', r.greyed && r.art && r.live && r.greyedAgain, JSON.stringify([r.greyed, r.art, r.live, r.greyedAgain]));
        check('empty project suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: windows (Split, New window, photos between windows)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const BS = String.fromCharCode(92);
            await makeOrder('Other', 2);
            const dir = await makeOrder('Here', 2);
            await openOrder(dir);
            app.setView('grid');
            if (!Folders.railOpen()) Folders.toggleRail();
            // It tells the app what it shows
            await wait(() => window.__state && window.__state.name === 'Here');
            out.state = window.__state;
            // Split and New window
            await wait(() => $('sb-card').querySelector('[data-act="split"]'));
            $('sb-card').querySelector('[data-act="split"]').click();
            await wait(() => window.__split);
            out.split = window.__split;
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'N', ctrlKey: true, shiftKey: true, bubbles: true }));
            await wait(() => window.__newWindow);
            out.newWindow = window.__newWindow;

            // M lists the other window's folders; choosing one moves the photos there
            window.__others = [{ id: 2, name: 'Other', path: window.__orderRoot + BS + 'Other', folders: ['', 'Ceremony'] }];
            const p1 = app.files.find(f => f.name === 'photo1.jpg');
            Folders.openPicker([p1], 'move');
            await wait(() => [...document.querySelectorAll('#fp-list .fp-row')].some(r => /other window/.test(r.textContent)));
            const rows = [...document.querySelectorAll('#fp-list .fp-row')].filter(r => /other window/.test(r.textContent)).map(r => r.querySelector('.fp-name').textContent);
            out.pickerRows = rows.join(' | ');
            const item = Folders.pickerItems.find(it => it.kind === 'window' && it.path === 'Ceremony');
            await Folders.choose(item);
            await wait(() => window.__transfer);
            out.moved = window.__transfer;
            await wait(() => !app.files.some(f => f.name === 'photo1.jpg'));
            out.gone = !app.files.some(f => f.name === 'photo1.jpg');
            out.toast = toasts();
            // Ctrl+Z puts it back
            await app.undo();
            out.undo = window.__undoTransfer;

            // Dropped from another window onto a folder here
            window.__transfer = null;
            const dt = new DataTransfer();
            dt.setData(Windows.TYPE, JSON.stringify([window.__orderRoot + BS + 'Other' + BS + 'photo2.jpg']));
            const row = document.querySelector('#folder-tree [data-folder-path="Ceremony"]');
            row.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
            row.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true, ctrlKey: true }));
            await wait(() => window.__transfer);
            out.dropped = window.__transfer;
            await wait(() => app.files.some(f => f.relPath === 'Ceremony/photo2.jpg'));
            out.arrived = app.files.some(f => f.relPath === 'Ceremony/photo2.jpg');
            // Ctrl+click a project (All projects…): a window of its own
            window.__newWindow = null;
            localStorage.setItem('jeditor.projectsFolder', JSON.stringify(window.__orderRoot));
            await Places.refresh();
            const otherRow = [...$('start-places').querySelectorAll('.sb-row')].find(r => r.querySelector('.fr-name').textContent === 'Other');
            otherRow.querySelector('.sb-main').dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
            await wait(() => window.__newWindow);
            out.ctrlClick = window.__newWindow;
            return out;
        });
        const D = 'D:\\Orders\\';
        check('a window tells the app its project and folders', r.state.path === D + 'Here' && r.state.folders.join() === ',Ceremony', JSON.stringify(r.state));
        check('Split and New window (Ctrl+Shift+N)', r.split && r.newWindow === '(start)', JSON.stringify([r.split, r.newWindow]));
        check('M lists the other window\'s folders', r.pickerRows === 'Other | Other / Ceremony', r.pickerRows);
        check('... and moves the photos there, by path', r.moved && r.moved.paths.join() === D + 'Here\\photo1.jpg' && r.moved.dest === D + 'Other\\Ceremony' && !r.moved.copy && r.gone, JSON.stringify(r.moved));
        check('... saying so, and Ctrl+Z undoes it', /Moved 1 photo into Other \/ Ceremony/.test(r.toast) && r.undo && r.undo.items[0].from === D + 'Here\\photo1.jpg', JSON.stringify([r.toast, r.undo]));
        check('photos dropped from another window onto a folder come in (Ctrl copies)', r.dropped && r.dropped.dest === D + 'Here\\Ceremony' && r.dropped.copy && r.arrived, JSON.stringify(r.dropped));
        check('Ctrl+click a project opens it in a new window', r.ctrlClick === D + 'Other', String(r.ctrlClick));
        check('windows suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: flash drives stay out of Recent and Home, unless ticked');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const BS = String.fromCharCode(92);
            // E: a USB stick (flash, its volume's id); F: a hard drive plugged in by USB
            window.__drives = [
                { path: 'C:' + BS, name: 'Local disk (C:)', kind: 'disk', total: 1e12, free: 5e11 },
                { path: 'E:' + BS, name: 'USB drive (E:)', kind: 'usb', total: 64e9, free: 1e9, flash: true, id: 'vol-stick' },
                { path: 'F:' + BS, name: 'Backup (F:)', kind: 'disk', total: 2e12, free: 1e12 }
            ];
            await Places.refresh();
            const usb = await opfs('usb-E');
            const trip = await usb.getDirectoryHandle('Trip', { create: true });
            await write(trip, 't1.jpg', await jpeg('#a33', 'trip 1'));
            const onStick = async () => (await Recents.all()).filter(x => x.name === 'Trip');
            const shown = async () => Recents.shown(await Recents.list()).some(x => x.name === 'Trip');
            // Opened from the stick: not kept, not on Home
            await openOrder(trip);
            await Recents.saving;
            out.notKept = (await onStick()).length === 0 && !(await Recents.table()).some(x => x.name === 'Trip');
            // The drive's right-click menu: Show in Recents and Home, not ticked
            const row = document.createElement('div');
            row.className = 'sb-row';
            row.dataset.path = 'E:' + BS;
            row.innerHTML = '<span class="fr-name">USB drive (E:)</span>';
            const items = () => Places.rowItems(row);
            const item = () => items().find(i => i[0] === 'Show in Recents and Home');
            out.menu = !!item() && !item()[3];
            // Ticked: opened again, it's kept and on Home
            item()[1]();
            out.ticked = !!item()[3] && Places.flashShown('vol-stick');
            await openOrder(await makeOrder('Other', 1));
            await openOrder(trip);
            await Recents.saving;
            out.kept = (await onStick()).length === 1 && (await onStick())[0].flash === 'vol-stick' && (await shown()) && (await Recents.table()).some(x => x.name === 'Trip');
            // Ticked off: hidden again, not forgotten
            item()[1]();
            out.hidden = !(await shown()) && !(await Recents.table()).some(x => x.name === 'Trip') && (await onStick()).length === 1;
            // The stick back with another letter: still known by its id
            window.__drives = window.__drives.map(d => d.id === 'vol-stick' ? { ...d, path: 'G:' + BS, name: 'USB drive (G:)' } : d);
            await Places.refresh();
            Places.setFlashShown('vol-stick', true);
            out.byId = await shown();
            // A hard drive (not flash): kept, as any folder is
            const big = await (await opfs('usb-F')).getDirectoryHandle('Archive', { create: true });
            await write(big, 'a1.jpg', await jpeg('#3a3', 'archive 1'));
            await openOrder(big);
            await Recents.saving;
            out.hardDrive = (await Recents.all()).some(x => x.name === 'Archive' && !x.flash);
            return out;
        });
        check('flash drives: a folder opened from a USB stick isn\'t kept in Recent or on Home', r.notKept, JSON.stringify(r));
        check('flash drives: the stick\'s right-click menu has Show in Recents and Home, off to start with; ticked, what\'s opened from it is kept', r.menu && r.ticked && r.kept, JSON.stringify(r));
        check('flash drives: ticked off again, hidden, not forgotten; known by the volume\'s id, whatever its letter', r.hidden && r.byId, JSON.stringify(r));
        check('flash drives: a hard drive plugged in is kept as any folder is', r.hardDrive, JSON.stringify(r));
        check('flash drives suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('native: the sidebar (projects, pinned, This PC)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const names = (el) => [...el.querySelectorAll('.sb-row .fr-name')].map(n => n.textContent);
            const rowOf = (el, name) => [...el.querySelectorAll('.sb-row')].find(r => r.querySelector('.fr-name').textContent === name);
            await makeOrder('Alpha', 2);
            await makeOrder('Beta', 3);
            window.__modified = { Alpha: Date.now() - 86400000, Beta: Date.now() };
            await Places.refresh();
            const start = $('start-places');
            // The start screen: no projects folder yet, so it asks for one
            out.choose = !!start.querySelector('.sb-choose');
            out.drives = names(start).filter(n => /\(/.test(n)).join();
            window.__pick = window.__orderRoot;
            start.querySelector('.sb-choose').click();
            await wait(() => names(start).includes('Beta'));
            out.projects = names(start).filter(n => ['Alpha', 'Beta'].includes(n)).join();
            await wait(() => [...start.querySelectorAll('[data-count]')].some(s => s.textContent === '3'));
            out.counts = [...start.querySelectorAll('[data-count]')].map(s => s.textContent).filter(Boolean).length > 0;
            out.folderName = start.querySelector('.sb-sec-link').textContent;
            // Search
            const search = start.querySelector('.sb-search');
            search.value = 'bet';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(() => !names(start).includes('Alpha'));
            out.search = names(start).filter(n => ['Alpha', 'Beta'].includes(n)).join();
            search.value = '';
            search.dispatchEvent(new Event('input', { bubbles: true }));
            await wait(() => names(start).includes('Alpha'));
            // Clicking a project opens it
            rowOf(start, 'Beta').querySelector('.sb-main').click();
            await wait(() => window.__opened);
            out.opened = window.__opened;
            // New project: named, made in the projects folder, opened, listed
            window.__opened = null;
            UI.prompt = async () => 'Gamma';
            // (which kind is asked first: a folder for photos)
            const chooseKind = UI.choose;
            let askedKind = null;
            UI.choose = async (o) => { askedKind = `${o.title}: ${o.ok} / ${o.alt}`; return 'ok'; };
            start.querySelector('[data-act="newproject"]').click();
            await wait(() => window.__opened);
            out.made = window.__opened;
            await wait(() => names(start).includes('Gamma'));
            out.listed = names(start).includes('Gamma');
            // The same name again: says so
            let said = null;
            UI.alert = async (o) => { said = o.message; };
            start.querySelector('[data-act="newproject"]').click();
            await wait(() => said);
            out.twice = said;
            out.askedKind = askedKind;
            UI.choose = chooseKind;
            // Rename (right-click): a pinned one's pin follows it
            Places.pin(window.__orderRoot + String.fromCharCode(92) + 'Gamma', 'Gamma');
            await wait(() => rowOf(start, 'Gamma'));
            rowOf(start, 'Gamma').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 50, clientY: 50 }));
            const item = [...document.querySelectorAll('#context-menu [role="menuitem"]')].find(b => b.textContent === 'Rename…');
            out.menu = [...document.querySelectorAll('#context-menu [role="menuitem"]')].map(b => b.textContent).join(', ');
            item.click();
            // (in place: the name a field, typed over, Enter)
            const nameField = start.querySelector('.sb-rename');
            out.startInPlace = !!nameField && nameField.value === 'Gamma';
            nameField.value = 'Gamma Smith';
            nameField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await wait(() => window.__renamed && Places.pins().some(p => p.name === 'Gamma Smith'));
            out.renamed = window.__renamed;
            out.pinMoved = Places.pins().find(p => p.name === 'Gamma Smith').path;

            // A project open: its name heads the sidebar; it isn't under
            // Recents, which lists the others opened before (one highlight at a time)
            await Recents.remember(await (await opfs('disk')).getDirectoryHandle('Beta'));
            const dir = await (await opfs('disk')).getDirectoryHandle('Alpha');
            await openOrder(dir);
            app.setView('grid');
            if (!Folders.railOpen()) Folders.toggleRail();
            const side = $('sb-places');
            await wait(() => $('sb-card').textContent.includes('Alpha') && rowOf(side, 'Beta'));
            out.card = $('sb-card').textContent.replace(/\s+/g, ' ').trim();
            out.recents = [...side.querySelectorAll('.sb-recent .fr-name')].map(n => n.textContent);
            out.oneActive = !rowOf(side, 'Alpha') && !!side.querySelector('.sb-sec[data-sec="recents"]') && !side.querySelector('.sb-sec[data-sec="projects"]');
            // Counting stops at 1,000 ("1,000+"), but the open project's photos are all known
            window.__counts = { 'D:\\Orders\\Alpha': 1000, 'D:\\Orders\\Beta': 1000 };
            Places.counts.clear();
            await Places.refresh();
            await wait(() => rowOf(side, 'Beta') && rowOf(side, 'Beta').querySelector('.fr-count').textContent);
            out.listCounts = rowOf(side, 'Beta').querySelector('.fr-count').textContent;
            // The project picker: a click on the name. Recents first, the open one ticked
            const picker = $('sb-picker');
            const picks = () => [...picker.querySelectorAll('.sb-pick[data-path] .sb-pick-name')].map(n => n.textContent);
            $('sb-card').querySelector('.sb-card-name').click();
            await wait(() => !picker.hidden && picks().includes('Beta') && [...picker.querySelectorAll('.sb-pick-count')].some(c => c.textContent === '3'));
            out.pickerOpen = !picker.hidden && document.activeElement === picker.querySelector('input') && $('sb-card').querySelector('.sb-card-name').getAttribute('aria-expanded') === 'true';
            out.pickerFirst = picks()[0] === 'Alpha' && !!picker.querySelector('.sb-pick[data-path] .sb-pick-tick').textContent;
            out.pickerMarked = picker.querySelector('.sb-pick.on .sb-pick-name').textContent;
            out.pickerActions = [...picker.querySelectorAll('.sb-pick:not([data-path]) .sb-pick-name')].map(n => n.textContent).join();
            out.pickerCount = [...picker.querySelectorAll('.sb-pick[data-path]')].find(b => /Alpha/.test(b.textContent)).querySelector('.sb-pick-count').textContent;
            // Typed: any project, the match in bold; Enter opens the one marked
            const find = picker.querySelector('input');
            find.value = 'bet';
            find.dispatchEvent(new Event('input', { bubbles: true }));
            out.pickerFound = picks().join() + '|' + (picker.querySelector('.sb-pick-name b') || {}).textContent;
            window.__opened = null;
            find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await wait(() => window.__opened);
            out.pickerOpened = window.__opened;
            out.pickerClosed = picker.hidden;
            // Esc closes it
            $('sb-card').querySelector('.sb-card-name').click();
            await wait(() => !picker.hidden);
            find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            out.pickerEsc = picker.hidden;
            $('sb-card').querySelector('[data-act="reveal"]').click();
            await wait(() => window.__revealed);
            out.revealed = window.__revealed;
            $('sb-card').querySelector('[data-act="scan"]').click();
            out.scanOpen = Scan.visible();
            Scan.close();
            $('sb-card').querySelector('[data-act="pin"]').click();
            out.pinned = Places.pins().map(p => p.name).join();
            // The full projects list is the home page's (All projects…): a
            // pinned one first (not again under Pinned), three shown, Show more
            const projNames = () => [...start.querySelectorAll('.sb-projects > .sb-row .fr-name')].map(n => n.textContent);
            await wait(() => projNames()[0] === 'Alpha');
            out.pinnedFirst = projNames()[0] === 'Alpha' && ![...start.querySelectorAll('.sb-pinned .fr-name')].some(n => n.textContent === 'Alpha');
            await makeOrder('Delta', 1);
            await makeOrder('Epsilon', 1);
            window.__modified = { ...window.__modified, Delta: Date.now() - 1000, Epsilon: Date.now() - 2000 };
            await Places.refresh();
            await wait(() => Places.projects && Places.projects.length >= 5 && start.querySelector('.sb-more'));
            out.three = projNames().length + ' ' + start.querySelector('.sb-more').textContent;
            start.querySelector('.sb-more').click();
            await wait(() => projNames().length >= 5);
            out.more = projNames().length + ' ' + start.querySelector('.sb-more').textContent;
            start.querySelector('.sb-more').click();
            await wait(() => projNames().length === 3);
            out.less = projNames().length + ' ' + start.querySelector('.sb-more').textContent;
            // Recents in the sidebar: the last four opened, then Show all… (the picker, every project by name)
            for (const n of ['Delta', 'Epsilon', 'Gamma']) await Recents.remember(await (await opfs('disk')).getDirectoryHandle(n));
            await Places.draw();
            await wait(() => side.querySelectorAll('.sb-recent').length === 4);
            out.newestFirst = [...side.querySelectorAll('.sb-recent .fr-name')].map(n => n.textContent).join();
            out.recentFour = side.querySelectorAll('.sb-recent').length + ' ' + side.querySelector('.sb-all').textContent;
            side.querySelector('.sb-all').click();
            await wait(() => !picker.hidden && picks().length >= 5);
            out.showAll = picks().join() + '|' + picker.querySelector('.sb-picker-head').textContent;
            find.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            // Search and New project: icons in the heading; the search box shows when asked for
            const searchBox = () => start.querySelector('.sb-search');
            out.searchHidden = !!searchBox() && searchBox().hidden && !!start.querySelector('.sb-sec-icon[data-act="newproject"]');
            start.querySelector('.sb-sec-icon[data-act="search"]').click();
            await wait(() => searchBox() && !searchBox().hidden);
            out.searchShown = !searchBox().hidden;
            searchBox().value = 'eps';
            searchBox().dispatchEvent(new Event('input', { bubbles: true }));
            await wait(() => projNames().join() === 'Epsilon');
            out.searched = projNames().join() + (start.querySelector('.sb-more') ? ' +more' : '');
            searchBox().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await wait(() => searchBox() && searchBox().hidden && projNames().length === 3);
            out.searchEsc = searchBox().hidden && Places.query === '';
            // A project in Recents, right-clicked: a short menu
            rowOf(side, 'Beta').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
            out.recentMenu = [...document.querySelectorAll('#context-menu [role^="menuitem"]')].map(b => b.textContent).join(', ');
            app.closeContextMenu();
            // The name, right-clicked: Rename… first; it renames in place (Enter),
            // the open project closed, renamed and opened again; Undo puts it back
            $('sb-card').querySelector('.sb-card-name').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 60 }));
            const cardMenu = [...document.querySelectorAll('#context-menu [role^="menuitem"]')];
            out.cardMenu = cardMenu.map(b => b.textContent).join(', ');
            cardMenu.find(b => b.textContent === 'Rename…').click();
            const field = $('sb-card').querySelector('.sb-rename');
            out.inPlace = !!field && document.activeElement === field && field.value === 'Alpha' && field.selectionEnd === 5;
            window.__opened = null;
            field.value = 'Alpha Smith';
            field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await wait(() => window.__opened);
            out.reopened = window.__opened;
            out.pinRenamed = Places.pins().map(p => p.name).join();
            await wait(() => /Renamed Alpha to Alpha Smith/.test(toasts()));
            // Recents follow it (where the browser here can move a folder at all)
            const movable = !!(await (await opfs('disk')).getDirectoryHandle('Alpha Smith').catch(() => null));
            const recentNames = (await Recents.list()).map(x => x.name);
            out.recentsFollow = !movable || (recentNames.includes('Alpha Smith') && !recentNames.includes('Alpha'));
            out.recentsFollowWhy = movable + ' ' + recentNames.join();
            out.undoStep = (app._undoStack || []).slice(-1)[0];
            out.undoLabel = History.describe ? JSON.stringify(History.describe(out.undoStep)) : '';
            window.__renamed = null;
            await app.undo();
            await wait(() => window.__renamed);
            out.undone = window.__renamed && window.__renamed.join(' → ');
            const back = await (await opfs('disk')).getDirectoryHandle('Alpha').catch(() => null) || await (await opfs('disk')).getDirectoryHandle('Alpha Smith');
            await openOrder(back);
            await wait(() => app.dirHandle && /Alpha$/.test(Places._currentPath || '') && $('sb-card').querySelector('.sb-card-name[data-act="picker"]'));
            // Esc leaves it as it was
            window.__renamed = null;
            Places.cardAction('rename');
            const field2 = $('sb-card').querySelector('.sb-rename');
            field2.value = 'Nope';
            field2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            await new Promise(r => setTimeout(r, 100));
            out.escKept = !window.__renamed && !$('sb-card').querySelector('.sb-rename');
            // No setting on the card: edits are kept in jEditor (edits.js),
            // with the project's data on the PC
            out.deferOff = !$('sb-card').querySelector('input[data-act="defer"], .sb-card-defer');
            const pf = app.files[0];
            Edits.set([{ file: pf, edit: { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } } }], 'rotation');
            await Edits.flush();
            const kept = await store();
            out.deferKept = !!JSON.parse(await (await (await kept.getFileHandle('edits.json')).getFile()).text()).edits[pf.relPath || pf.name];
            // Edits kept: no count and no Save now anywhere (Lightroom's
            // way: the pencils show them, Export makes copies)
            Places.drawCard();
            out.noNag = !$('edits-bar') && !$('sb-card').querySelector('.sb-card-pending, [data-act="savenow"]');
            Edits.set([{ file: pf, edit: null }], 'edits');
            await Edits.flush();

            // A drive opens out; a folder in it opens as the project
            rowOf(side, 'USB drive (E:)').querySelector('.sb-main').click();
            await wait(() => rowOf(side, 'Order 9'));
            out.inside = names(side).filter(n => /^Order/.test(n)).join();
            // Browsing: a click only opens a folder out, never loads it
            window.__opened = null;
            rowOf(side, 'Order 9').querySelector('.sb-main').click();
            await new Promise(r => setTimeout(r, 200));
            out.browseOnly = window.__opened === null;
            // Open makes it the project; so does a double-click
            rowOf(side, 'Order 9').querySelector('.sb-open').click();
            await wait(() => window.__opened);
            out.openedUsb = window.__opened;
            window.__opened = null;
            rowOf(side, 'Order 10').querySelector('.sb-main').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
            await wait(() => window.__opened);
            out.dblOpened = window.__opened;

            // Sections fold away, and stay folded
            side.querySelector('[data-act="section"][data-sec="pinned"]').click();
            await wait(() => side.querySelector('.sb-sec.closed[data-sec="pinned"]'));
            out.folded = !names(side).includes('Archive Scan Jobs') && JSON.parse(localStorage.getItem('jeditor.sidebarClosed')).includes('pinned');

            // A USB drive plugged in: offered, marked New; Eject
            window.__drives = window.__drives.concat([{ path: 'F:' + String.fromCharCode(92), name: 'Backup (F:)', kind: 'usb', total: 32e9, free: 2e9 }]);
            window.__tree['F:' + String.fromCharCode(92)] = { path: 'F:' + String.fromCharCode(92), name: 'F:' + String.fromCharCode(92), parent: null, folders: [], photos: 0, more: false };
            dispatchEvent(new Event('jeditor-drives'));
            await wait(() => /Backup \(F:\) plugged in/.test(toasts()) && rowOf(side, 'Backup (F:)'));
            out.toast = toasts();
            out.isNew = !!rowOf(side, 'Backup (F:)').querySelector('.sb-new-badge');
            // The New badge sits in the row (not a line of its own), with the room left
            const fRow = rowOf(side, 'Backup (F:)');
            out.badgeInRow = fRow.querySelector('.sb-new-badge').getBoundingClientRect().width < 60 && fRow.getBoundingClientRect().height < 50;
            out.free = [...side.querySelectorAll('.sb-usb .sb-free')].map(x => x.textContent + (x.classList.contains('low') ? '!' : '') + x.querySelector('.sb-free-bar > span').style.width).join();
            // The sidebar never scrolls sideways
            const sc = side.closest('.sb-scroll');
            out.noSideScroll = getComputedStyle(sc).overflowX === 'hidden' && sc.scrollWidth <= sc.clientWidth + 1;
            // A folder dragged onto a drive is copied there, saying how far it's got
            const drag = (src, dst) => {
                const dt = new DataTransfer();
                src.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
                dst.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
                const label = dst.dataset.dropLabel || (dst.closest('.sb-pin-target') || {}).dataset?.dropLabel;
                dst.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                src.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
                return label;
            };
            const projRow = rowOf(side, 'Beta');
            out.dragLabel = drag(projRow, fRow);
            await wait(() => /Copied Beta to Backup \(F:\)/.test(toasts()));
            out.copied = JSON.stringify(window.__copies) + ' | ' + toasts();
            // …onto the sidebar's empty part: pinned
            const area = side.querySelector('.sb-sec-body') || side;
            await new Promise(r => setTimeout(r, 300)); // the sidebar draws again after a copy
            out.pinLabel = drag(rowOf(side, 'Beta'), side);
            out.pinned2 = Places.pins().some(p => p.name === 'Beta');
            // A failed copy says why
            window.__copyError = 'Not enough room on F:';
            UI.alert = async (o) => { out.copyError = o.title + ': ' + o.message; };
            await wait(() => rowOf(side, 'Backup (F:)') && !side.querySelector('.sb-pin-target'));
            drag(rowOf(side, 'Beta'), rowOf(side, 'Backup (F:)'));
            await wait(() => out.copyError);
            window.__copyError = null;
            void area;
            rowOf(side, 'Backup (F:)').querySelector('[data-act="eject"]').click();
            await wait(() => window.__ejected && !rowOf(side, 'Backup (F:)'));
            out.ejected = window.__ejected;
            await wait(() => /can be taken out/.test(toasts()));
            out.ejectToast = /Backup \(F:\) can be taken out/.test(toasts());
            return out;
        });
        check('start screen: asks for the projects folder, lists drives', r.choose && /USB drive \(E:\)/.test(r.drives) && /Local disk \(C:\)/.test(r.drives), JSON.stringify(r));
        check('the projects folder\'s projects are listed, newest first, with photo counts', r.projects === 'Beta,Alpha' && r.counts && r.folderName === 'Orders', JSON.stringify([r.projects, r.counts, r.folderName]));
        check('search finds a project', r.search === 'Beta', r.search);
        check('clicking a project opens it', r.opened === 'D:\\Orders\\Beta', r.opened);
        check('Rename on a project\'s right-click menu, in place; its pin follows it', /Rename…/.test(r.menu) && /Show in Explorer/.test(r.menu) && r.startInPlace && r.renamed && r.renamed[1] === 'Gamma Smith' && r.pinMoved === 'D:\\Orders\\Gamma Smith', JSON.stringify([r.menu, r.startInPlace, r.renamed, r.pinMoved]));
        check('New project asks which kind first: a folder for photos, or a blank canvas', r.askedKind === 'New project: A folder for photos / A blank canvas', r.askedKind);
        check('New project: makes the folder in the projects folder, opens it and lists it; a name taken says so', r.made === 'D:\\Orders\\Gamma' && r.listed && /already a Gamma/.test(r.twice || ''), JSON.stringify([r.made, r.listed, r.twice]));
        check('the project card: name, path, photos', /Alpha/.test(r.card) && /D:\\Orders\\Alpha/.test(r.card) && /\d photos/.test(r.card), r.card);
        check('the sidebar: the open project heads it, Recents lists the others (one highlight at a time)', r.oneActive && r.recents.includes('Beta') && !r.recents.includes('Alpha'), JSON.stringify([r.oneActive, r.recents]));
        check('... counted up to 1,000+', r.listCounts === '1,000+', r.listCounts);
        check('the project picker: a click on the name; Recents first, the open one ticked, the last one before it marked; its real photo count; Home last', r.pickerOpen && r.pickerFirst && r.pickerMarked !== 'Alpha' && r.pickerActions === 'All projects…,New project…,Open a folder…,Home' && r.pickerCount === '3', JSON.stringify([r.pickerOpen, r.pickerFirst, r.pickerMarked, r.pickerActions, r.pickerCount]));
        check('... typing finds any project, the match in bold; Enter opens it; Esc closes it', r.pickerFound === 'Beta|Bet' && r.pickerOpened === 'D:\\Orders\\Beta' && r.pickerClosed && r.pickerEsc, JSON.stringify([r.pickerFound, r.pickerOpened, r.pickerEsc]));
        check('Recents: the last four opened, newest first, then Show all… (every project, by name, in the picker)', r.recentFour === '4 Show all…' && r.newestFirst === 'Gamma,Epsilon,Delta,Beta' && /^All projects in Orders/.test(r.showAll.split('|')[1]) && r.showAll.split('|')[0].split(',').length >= 5, JSON.stringify([r.recentFour, r.showAll]));
        check('a project in Recents: Open, Rename…, Show in Explorer, Remove from Recents, New project…', /^Open, Open in a new window, Rename…, Show in Explorer, Remove from Recents, New project…$/.test(r.recentMenu), r.recentMenu);
        check('the name\'s right-click menu: Rename… first, then Show in Explorer, Scan, Export, Notes, Keep edits in jEditor', /^Rename…, Show in Explorer, Scan…, Export…, Notes…N, Keep edits in jEditorUnticked: saved into the photos as you go(, |$)/.test(r.cardMenu), r.cardMenu);
        check('Rename… renames in place: the name chosen in a field, Enter renames; Recents follow it', r.inPlace && r.recentsFollow && r.reopened === 'D:\\Orders\\Alpha Smith' && r.pinRenamed.split(',').includes('Alpha Smith') && !r.pinRenamed.split(',').includes('Alpha'), JSON.stringify([r.inPlace, r.recentsFollowWhy, r.reopened, r.pinRenamed]));
        check('... a step to undo (Rename project), and Undo puts the old name back; Esc leaves it as it was', r.undoStep && r.undoStep.type === 'project-rename' && /Rename project/.test(r.undoLabel) && r.undone === 'D:\\Orders\\Alpha Smith → Alpha' && r.escKept, JSON.stringify([r.undoStep, r.undoLabel, r.undone, r.escKept]));
        check('projects (All projects…): a pinned one is first (not again under Pinned); three shown, Show more and Show less', r.pinnedFirst && r.three === '3 Show more' && r.more === '5 Show less' && r.less === '3 Show more', JSON.stringify([r.pinnedFirst, r.three, r.more, r.less]));
        check('projects: Search and New project are icons in the heading; the search box shows when asked, Esc hides it', r.searchHidden && r.searchShown && r.searched === 'Epsilon' && r.searchEsc, JSON.stringify([r.searchHidden, r.searchShown, r.searched, r.searchEsc]));
        check('card buttons: Explorer, Scan, Pin', r.revealed === 'D:\\Orders\\Alpha' && r.scanOpen && r.pinned.split(',').includes('Alpha'), JSON.stringify([r.revealed, r.scanOpen, r.pinned]));
        check('card: no saving switch; edits are kept with the project\'s data on the PC', r.deferOff && r.deferKept, JSON.stringify([r.deferOff, r.deferKept]));
        check('card: with edits waiting, nothing counts them or nags to save', r.noNag);
        check('a drive opens out to its folders, in number order', r.inside === 'Order 9,Order 10', r.inside);
        check('browsing: clicking a folder only opens it out, it isn\'t loaded', r.browseOnly);
        check('... Open makes it the project, and so does a double-click', r.openedUsb === 'E:\\Order 9' && r.dblOpened === 'E:\\Order 10', JSON.stringify([r.openedUsb, r.dblOpened]));
        check('sections fold away and stay folded', r.folded);
        check('a USB drive plugged in is offered and marked New', /Backup \(F:\) plugged in/.test(r.toast) && r.isNew, JSON.stringify([r.toast, r.isNew]));
        check('the New badge sits in the drive\'s row; a USB drive shows the room it has left (low in red)', r.isNew && r.badgeInRow && r.free === '954 MB free!98%,1.9 GB free!94%', JSON.stringify([r.badgeInRow, r.free]));
        check('the sidebar never scrolls sideways', r.noSideScroll);
        check('a folder dragged onto a drive is copied there (saying so); onto the sidebar it\'s pinned; a failed copy says why',
            r.dragLabel === 'Copy to Backup (F:)' && /"path":"D:\\\\Orders\\\\Beta","dest":"F:\\\\"/.test(r.copied) && /Copied Beta to Backup \(F:\)/.test(r.copied)
            && r.pinLabel === 'Pin to the sidebar' && r.pinned2 && /Not enough room on F:/.test(r.copyError || ''), JSON.stringify([r.dragLabel, r.copied, r.pinLabel, r.pinned2, r.copyError]));
        check('Eject ejects it and says so', r.ejected === 'F:\\' && r.ejectToast, JSON.stringify([r.ejected, r.ejectToast]));
        check('sidebar suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('drives: export to several at once (export-drives.js)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            let step = 'start';
            try {
                const out = {};
                const BS = String.fromCharCode(92);
                const $ = (id) => document.getElementById(id);
                JEditorNative.features.push('severalDrives');
                window.__drives = [['E', 'Anna'], ['F', 'Ben'], ['G', 'Cleo'], ['H', 'Small']].map(([l, n]) =>
                    ({ path: l + ':' + BS, name: `${n} (${l}:)`, kind: 'usb', total: 64e9, free: n === 'Small' ? 1000 : 60e9, id: 'vol-' + l }));
                const dir = await makeOrder('Alpha', 5);
                await openOrder(dir);
                await Places.refresh();
                const usb = async (l) => (await navigator.storage.getDirectory()).getDirectoryHandle('usb-' + l, { create: true });
                const names = async (d) => { const n = []; for await (const [k, h] of d.entries()) if (h.kind === 'file' && (await h.getFile()).size) n.push(k); return n.sort().join(); };
                for (const l of 'EFGH') await usb(l);
                const files = app.files.filter(f => /^photo[1-5]\.jpg$/.test(f.name));
                out.n = files.length;
                // Cleo's drive: pulled out at the third photo, a half file left on it
                const handle0 = JEditorNative.folderHandle;
                let broken = true;
                const wrap = (d) => ({
                    getDirectoryHandle: async (n, o) => wrap(await d.getDirectoryHandle(n, o)),
                    getFileHandle: async (n, o) => {
                        const h = await d.getFileHandle(n, o);
                        return broken && o && o.create && n === 'photo3.jpg' ? { createWritable: async () => { throw new Error('The drive was taken out.'); } } : h;
                    }
                });
                JEditorNative.folderHandle = async (p) => (p.startsWith('G:') ? wrap(await handle0(p)) : handle0(p));
                // How often each photo's read from disk
                let reads = 0;
                for (const f of files) { const get = f.handle.getFile.bind(f.handle); Object.defineProperty(f.handle, 'getFile', { value: () => { reads++; return get(); }, configurable: true }); }

                Palette.ctx = 'photos';
                out.found = Palette.collect().filter(x => x.action === 'export.drive').map(x => x.name).join();
                step = 'sheet';
                await Export.openDrive({ drive: window.__drives[0], files });
                const ticks = () => [...document.querySelectorAll('[name="ex-to"]')].map(b => b.checked ? 1 : 0).join('');
                const tick = async (i) => { document.querySelectorAll('[name="ex-to"]')[i].click(); await new Promise(res => setTimeout(res, 60)); };
                out.one = [ticks(), $('ex-title').textContent, $('ex-go').textContent, !!document.querySelector('[data-act="where-new"]')];
                await tick(0);
                out.none = [ticks(), $('ex-go').disabled, $('ex-note').textContent];
                await tick(1);
                out.other = [ticks(), $('ex-title').textContent, document.querySelector('.ex-where').textContent];
                await tick(0); await tick(2);
                out.three = [ticks(), $('ex-title').textContent, $('ex-go').textContent, $('ex-go').disabled, [...document.querySelectorAll('.ex-where-acts button')].map(b => b.textContent + b.disabled).join()];
                out.allShown = document.querySelector('.ex-to').scrollHeight - document.querySelector('.ex-to').clientHeight < 3;
                await tick(3);
                out.small = [$('ex-go').disabled, $('ex-note').textContent];
                await tick(3);
                const field = $('ex-many-folder');
                const type = (v) => { field.value = v; field.dispatchEvent(new Event('input', { bubbles: true })); };
                type('a/b');
                out.badName = $('ex-go').disabled;
                type('Wedding');
                out.where = [$('ex-go').disabled, $('ex-note').textContent, field.isConnected];

                step = 'export';
                reads = 0;
                Export.clash = 'skip'; // (a half file isn't "already there" on Retry)
                await Export.go();
                out.reads = reads;
                const wed = async (l) => names(await (await usb(l)).getDirectoryHandle('Wedding'));
                out.on = [await wed('E'), await wed('F'), await wed('G')];
                const rows = () => [...document.querySelectorAll('.dp-row')].map(x => x.textContent);
                out.report = [$('dp-title').textContent, rows(), $('dp-acts').textContent];
                step = 'retry';
                broken = false;
                document.querySelector('[data-dp="retry"]').click();
                await wait(() => !ExportDrives.busy() && $('dp-title').textContent === 'Exported to 3 drives');
                out.again = [await wed('G'), rows()[2]];
                step = 'eject';
                document.querySelector('[data-dp="eject"]').click();
                await wait(() => window.__drives.length === 1);
                out.left = window.__drives.map(d => d.name).join() + !!$('drives-panel');

                // The project as a folder, one of them full
                step = 'folder';
                window.__drives = [['E', 'Anna'], ['F', 'Ben']].map(([l, n]) => ({ path: l + ':' + BS, name: `${n} (${l}:)`, kind: 'usb', total: 64e9, free: 60e9 }));
                await Places.refresh();
                let asked = null;
                JEditorNative.copyFolderTo = (p, dests, progress) => {
                    asked = [p, ...dests];
                    const done = (async () => { progress(0, 50, 100); return [{ to: dests[0] + 'Alpha' }, { error: 'The disk is full' }]; })();
                    done.copyId = 7;
                    return done;
                };
                await Export.openDrive({ drive: window.__drives[0], folder: Places.current() });
                await tick(1);
                await Export.go();
                out.folder = [asked.join(), $('dp-title').textContent, rows()];
                return out;
            } catch (e) { return { error: step + ': ' + e.message + ' ' + e.stack }; }
        });
        const J = JSON.stringify(r), five = 'photo1.jpg,photo2.jpg,photo3.jpg,photo4.jpg,photo5.jpg';
        check('several drives: To lists them, the one it was opened for ticked; with one ticked the sheet is as it was', !r.error && r.one.join('|') === '1000|Export to Anna (E:)|Export to Anna (E:)|true' && r.allShown && r.none[1] && /Tick the drives/.test(r.none[2]) && r.other.join('|') === '0100|Export to Ben (F:)|Ben (F:)', J);
        check('several drives: three ticked, Choose… off; one without the room is named; a folder name is checked', !r.error && r.three.join('|') === '1110|Export to 3 drives|Export to 3 drives|false|Choose…true' && r.small[0] && /Small \(H:\)/.test(r.small[1]) && r.badName && !r.where[0] && /“Wedding” on each drive/.test(r.where[1]) && r.where[2], J);
        check('several drives: 5 photos to 3 drives, one pulled out half way: the other two get all 5', !r.error && r.n === 5 && r.on[0] === five && r.on[1] === five && r.on[2] === 'photo1.jpg,photo2.jpg', J);
        check('... each photo read once, not once a drive', r.reads === 5, J);
        check('... the report names the one that failed, with Retry, and offers Eject all', !r.error && r.report[0] === 'Cleo (G:) failed' && /5 photos copied.*Done$/.test(r.report[1][0]) && /Failed: The drive was taken out\. 2 of 5 photos copied.*Retry$/.test(r.report[1][2]) && r.report[2] === 'Eject allDone', J);
        check('... Retry puts the rest on it, the half written one too; Eject all ejects those three', !r.error && r.again[0] === five && /5 photos copied/.test(r.again[1]) && r.left === 'Small (H:)false', J);
        check('several drives: a folder goes to each in one copy; one that\'s full is named, the other is done', !r.error && r.folder[0] === 'D:\\Orders\\Alpha,E:\\,F:\\' && r.folder[1] === 'Ben (F:) failed' && /Copied.*Done/.test(r.folder[2][0]) && /The disk is full/.test(r.folder[2][1]), J);
        check('several drives: Find anything has it', r.found === 'Export to USB drives or cards…', J);
        check('several drives: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('drives: a project copied to a USB drive, a card imported, a disc burned');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            let step = 'start';
            try {
                const out = {};
                const BS = String.fromCharCode(92);
                const dir = await makeOrder('Alpha', 3);
                await openOrder(dir);
                await Places.refresh();
                const f = (n) => app.files.find(x => x.name === n);
                // A flag and an edit, kept on the PC
                Flags.apply('star', [f('photo1.jpg')]);
                Edits.set([{ file: f('photo2.jpg'), edit: { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } } }], 'rotation');
                await Edits.flush();
                step = 'card button';
                await Places.drawCard();
                out.cardButton = !!document.querySelector('.sb-card [data-act="export"]') && !document.querySelector('.sb-card [data-act="todrive"]');
                // Copy: room checked, the photos copied (no .jeditor folder), a message with Eject
                step = 'copy';
                const choose0 = UI.choose, alert0 = UI.alert;
                UI.choose = async (o) => { out.asked = o.title; return 'alt'; };
                await Places.copyToDrive(Places.current(), { drive: window.__drives.find(d => d.kind === 'usb') });
                const usb = await opfs('usb-E');
                const copy = await usb.getDirectoryHandle('Alpha');
                out.copied = (await names(copy)).filter(n => n.endsWith('.jpg')).length === 3 && await has(copy, 'Ceremony', 'c1.jpg');
                out.noData = !(await has(copy, '.jeditor'));
                await wait(() => /Copied Alpha to USB drive \(E:\)/.test(toasts()));
                out.toast = toasts();
                out.askedText = out.asked;
                // Asked for: its flags and edits go too, in a .jeditor folder
                step = 'copy with data';
                await usb.removeEntry('Alpha', { recursive: true });
                await Places.copyToDrive(Places.current(), { drive: window.__drives.find(d => d.kind === 'usb'), withData: true });
                const copy2 = await usb.getDirectoryHandle('Alpha');
                out.data = await has(copy2, '.jeditor', 'flags.json') && await has(copy2, '.jeditor', 'edits.json');
                await wait(() => /Copied Alpha to USB drive \(E:\), flags and edits too/.test(toasts()));
                // Not enough room: says so, copies nothing
                step = 'room';
                window.__copies = [];
                UI.alert = async (o) => { out.roomAlert = o.title; };
                await Places.copyToDrive(Places.current(), { drive: { path: 'F:' + BS, name: 'Tiny (F:)', kind: 'usb', free: 1000, total: 2000 } });
                out.noCopy = !window.__copies.length;
                // Copy and eject
                step = 'eject';
                UI.choose = async () => 'ok';
                await usb.removeEntry('Alpha', { recursive: true });
                await Places.copyToDrive(Places.current(), { drive: window.__drives.find(d => d.kind === 'usb'), withData: true });
                await wait(() => window.__ejected);
                out.ejected = window.__ejected === 'E:' + BS;
                UI.choose = choose0;
                UI.alert = alert0;

                // Opened from the drive (on another PC, say): its flags and
                // edits are taken in, the .jeditor folder taken out
                step = 'opened from the drive';
                const copied = await (await opfs('usb-E')).getDirectoryHandle('Alpha');
                await openOrder(copied);
                await wait(() => !(window.__hasJeditor) && f('photo2.jpg') && f('photo2.jpg')._edit);
                out.carried = !!(f('photo2.jpg')._edit && f('photo2.jpg')._edit.q === 1) && !!(f('photo1.jpg')._flags && f('photo1.jpg')._flags.star);
                await wait(async () => !(await has(copied, '.jeditor')));
                out.jeditorGone = !(await has(copied, '.jeditor'));
                await openOrder(dir);

                // Photos selected, exported to the drive: just them are
                // copied, into a folder of their own; nothing else is
                // copied, and the project's photos all stay where they were
                step = 'selection to the drive';
                const $$ = (id) => document.getElementById(id);
                window.__ejected = null;
                // (the drive, back in after the eject above)
                if (!window.__drives.some(d => d.path === 'E:' + BS)) window.__drives = window.__drives.concat([{ path: 'E:' + BS, name: 'USB drive (E:)', kind: 'usb', total: 64e9, free: 1e9 }]);
                await Places.refresh();
                const usb2 = await opfs('usb-E');
                // The owner's case: photos selected from a folder in the
                // project ("edits"), exported to the top of the drive: there
                // as loose files, no project folder and no "edits" around them
                const eds = await dir.getDirectoryHandle('edits', { create: true });
                await write(eds, 'e1.jpg', await jpeg('#a52', 'edits 1'));
                await write(eds, 'e2.jpg', await jpeg('#25a', 'edits 2'));
                await openOrder(dir);
                await wait(() => app.files.some(x => x.relPath === 'edits/e2.jpg'));
                const fromEdits = app.files.filter(x => /^edits\//.test(x.relPath || ''));
                const topNow = (await names(usb2)).join();
                const ejectWas = Export.saved().eject;
                Export.remember({ eject: false });
                await Export.openDrive({ drive: window.__drives.find(d => d.path === 'E:' + BS), files: fromEdits });
                out.looseWhere = (document.querySelector('.ex-where') || {}).textContent;
                await Export.go();
                await wait(async () => await has(usb2, 'e2.jpg'));
                out.loose = await has(usb2, 'e1.jpg') && await has(usb2, 'e2.jpg')
                    && (await names(usb2)).join() === [...topNow.split(',').filter(Boolean), 'e1.jpg', 'e2.jpg'].sort().join()
                    && !(await has(usb2, 'edits')) && !(await has(usb2, 'Alpha', 'edits'));
                Export.remember({ eject: ejectWas });
                const before = (await names(dir)).sort().join();
                const topBefore = (await names(usb2)).join();
                const pick = [f('photo1.jpg'), app.files.find(x => x.relPath === 'Ceremony/c1.jpg')];
                // Export → USB drive or card: the drive, then where on it (the sheet)
                await Export.open({ files: pick, tab: 'usb' });
                out.selLead = /Exports the 2 selected photos/.test($$('ex-body').textContent) && !$$('ex-with-data');
                await Export.go();
                await wait(() => Export.sheet);
                out.sheet = $$('ex-title').textContent + ' / ' + $$('ex-tabs').classList.contains('hidden') + ' / ' +
                    (document.querySelector('.ex-what') || {}).textContent + ' / ' + (document.querySelector('.ex-where') || {}).textContent;
                // New folder: made where it's going, and gone into
                const promptWas = UI.prompt;
                UI.prompt = async () => 'Holiday';
                await Export.newWhere();
                UI.prompt = promptWas;
                out.newFolder = (document.querySelector('.ex-where') || {}).textContent + ' / ' + await has(usb2, 'Holiday');
                // Choose… somewhere not on the drive: said, and Where stays
                const alertWas = UI.alert;
                let said = null;
                UI.alert = async (o) => { said = o.title; };
                window.__pick = 'D:' + BS + 'Orders';
                await Export.chooseWhere();
                window.__pick = null;
                UI.alert = alertWas;
                out.notOnDrive = said + ' / ' + (document.querySelector('.ex-where') || {}).textContent;
                // (After, folded as in the window: Eject when done is in it)
                Export.toggleSec('after');
                document.getElementById('ex-eject').checked = false;
                await Export.changed(document.getElementById('ex-eject'));
                await Export.go();
                const hol = await usb2.getDirectoryHandle('Holiday');
                await wait(async () => (await names(hol)).length >= 2);
                // Straight into the folder chosen: no folder named after the project
                out.selCopied = (await names(hol)).join() === 'c1.jpg,photo1.jpg'
                    && (await names(usb2)).join() === [...topBefore.split(',').filter(Boolean), 'Holiday'].sort().join();
                out.selUntouched = (await names(dir)).sort().join() === before && app.files.length === 6
                    && await has(dir, 'photo2.jpg') && await has(dir, 'Ceremony', 'c1.jpg');
                out.selNoEject = !window.__ejected;
                // Next time on that drive, Where starts where it was left
                await Export.openDrive({ drive: window.__drives.find(d => d.path === 'E:' + BS), files: pick });
                out.remembered = (document.querySelector('.ex-where') || {}).textContent;
                Export.close();
                // A folder (the project): itself, as it is, where it's put
                await Export.openDrive({ drive: window.__drives.find(d => d.path === 'E:' + BS), folder: Places.current() });
                out.folderWhat = (document.querySelector('.ex-what') || {}).textContent + ' / ' + !!$$('ex-with-data');
                await Export.go();
                await wait(async () => await has(hol, 'Alpha', 'Ceremony', 'c1.jpg'));
                out.folderCopied = await has(hol, 'Alpha', 'photo1.jpg') && await has(hol, 'Alpha', 'Ceremony', 'c1.jpg');
                Export.remember({ eject: true }); // (as it was: Export remembers it)

                // A camera's card plugged in: offered to import
                step = 'card';
                const card = await opfs('usb-G');
                const dcim = await (await card.getDirectoryHandle('DCIM', { create: true })).getDirectoryHandle('100CANON', { create: true });
                for (let i = 1; i <= 3; i++) await write(dcim, `IMG_000${i}.JPG`, await jpeg('hsl(' + i * 90 + ',60%,50%)', 'card ' + i));
                await write(dcim, 'MVI_0004.MOV', new Blob([new Uint8Array(100)]));
                window.__drives = window.__drives.concat([{ path: 'G:' + BS, name: 'EOS_DIGITAL (G:)', kind: 'usb', total: 32e9, free: 30e9 }]);
                window.__tree['G:' + BS] = { path: 'G:' + BS, name: 'G:' + BS, parent: null, folders: [{ name: 'DCIM', path: 'G:' + BS + 'DCIM' }], photos: 0, more: false };
                dispatchEvent(new Event('jeditor-drives'));
                await wait(() => /a camera's card — import its photos\?/.test(toasts()));
                out.offered = /EOS_DIGITAL \(G:\): a camera's card/.test(toasts());
                // Imported into this project, by day
                step = 'import';
                const going = Import.open({ path: 'G:' + BS, name: 'EOS_DIGITAL (G:)' });
                await wait(() => !document.getElementById('import-panel').classList.contains('hidden'));
                out.summary = document.getElementById('import-summary').textContent;
                document.getElementById('import-to-here').checked = true;
                document.getElementById('import-to-here').dispatchEvent(new Event('change'));
                document.getElementById('import-by-date').checked = false;
                document.getElementById('import-eject').checked = false;
                out.goLabel = document.getElementById('import-go').textContent;
                document.getElementById('import-go').click();
                await going;
                const after = await names(dir);
                out.imported = ['IMG_0001.JPG', 'IMG_0002.JPG', 'IMG_0003.JPG'].every(n => after.includes(n)) && !after.includes('MVI_0004.MOV');
                await wait(() => /Imported 3 photos from EOS_DIGITAL/.test(toasts()));
                out.importToast = /Imported 3 photos/.test(toasts());
                // Again: nothing new
                step = 'again';
                const again = Import.open({ path: 'G:' + BS, name: 'EOS_DIGITAL (G:)' });
                await wait(() => !document.getElementById('import-panel').classList.contains('hidden'));
                out.nothingNew = document.getElementById('import-go').disabled && /Nothing new/.test(document.getElementById('import-go').textContent) && /0 not imported before/.test(document.getElementById('import-summary').textContent);
                document.getElementById('import-cancel').click();
                await again;

                // A disc burned: in Export, the burner and its blank disc, fits;
                // edits offered to save first; the title asked; burned, with
                // one status (the window, no toasts), and the result
                step = 'burn';
                window.__burners = [{ id: 'b1', name: 'HL-DT-ST DVDRAM', drive: 'F:' + BS, media: 'DVD-R', blank: true, open: false, rewritable: false, free: 4.7e9, canWrite: true }];
                UI.choose = choose0;
                const $ = (id) => document.getElementById(id);
                Disc.open(Places.current());
                await wait(() => $('ex-label') && /Fits on this DVD-R/.test($('ex-body').textContent));
                out.burnAsked = $('ex-body').textContent;
                out.burnPrompt = $('ex-title').textContent + ' / ' + $('ex-label').value + ' / ' + $('ex-go').textContent;
                out.burnFormats = [...document.querySelectorAll('[name="ex-disc-fmt"]')].map(r => r.value + (r.checked ? '*' : '')).join();
                out.burnMore = document.querySelector('[data-sec="disc-more"]').textContent;
                $('ex-label').value = 'Alpha 2026';
                $('ex-label').dispatchEvent(new Event('input', { bubbles: true }));
                $('ex-save-first').click(); // burned as they are
                window.__burnHold = new Promise(r => { window.__burnGo = r; });
                $('ex-go').click();
                await wait(() => !$('burn-panel').classList.contains('hidden') && /Writing/.test($('bn-body').textContent) && /60%/.test($('bn-body').textContent));
                out.burning = $('bn-title').textContent + ' / ' + $('bn-body').textContent;
                out.burnStage = document.querySelector('.bn-stages .now').textContent;
                out.noToastWhileBurning = !/burn/i.test(toasts()) || toasts();
                // Closed, it carries on in the pill; the pill brings it back
                $('bn-close').click();
                await wait(() => !$('loading-indicator').classList.contains('hidden'));
                out.pill = $('loading-text').textContent;
                $('loading-indicator').click();
                out.backFromPill = !$('burn-panel').classList.contains('hidden') && $('loading-indicator').classList.contains('hidden');
                window.__burnGo();
                await wait(() => window.__burnt && /is on the DVD-R/.test($('bn-title').textContent));
                out.burnt = window.__burnt;
                out.burnOpts = window.__burns[0];
                out.result = $('bn-title').textContent + ' / ' + $('bn-body').textContent;
                document.querySelector('[data-bn="done"]').click();
                out.closedDone = $('burn-panel').classList.contains('hidden') && !Disc.busy();
                out.noToastAfter = !/Burnt|Burned/.test(toasts());

                // Too big for one: split by whole folders, in order, copies;
                // between discs, a prompt for the next blank one
                step = 'split';
                window.__burns = [];
                window.__burnt = null;
                window.__burnHold = null;
                const GB = 1024 * 1024 * 1024;
                window.__burnFiles = [
                    { rel: 'Reception/r1.jpg', bytes: 2.5 * GB }, { rel: 'Reception/r2.jpg', bytes: 2 * GB },
                    { rel: 'Ceremony/c1.jpg', bytes: 3 * GB }, { rel: 'Portraits/p1.jpg', bytes: 1.5 * GB }, { rel: 'top.jpg', bytes: 100 }
                ];
                Disc.open(Places.current());
                await wait(() => /it needs 3 DVDs/.test($('ex-body').textContent));
                out.split = [...document.querySelectorAll('.ex-disc')].map(d => d.textContent).join(' | ');
                out.splitHint = $('ex-label-hint').textContent;
                document.querySelector('[data-sec="disc-more"]').click();
                document.querySelector('[data-act="copies-n"][data-d="1"]').click();
                out.splitGo = $('ex-go').textContent + ' / ' + $('ex-note').textContent;
                window.__burnHold = new Promise(r => { window.__burnGo = r; });
                const blank = window.__burners;
                $('ex-go').click();
                await wait(() => window.__burns.length === 1);
                // (out of the drive when it's done)
                window.__burners = [{ ...blank[0], media: 'none', blank: false, free: 0, canWrite: false }];
                window.__burnGo();
                window.__burnHold = null;
                await wait(() => Disc.job && Disc.job.phase === 'next' && /Waiting for a blank disc/.test($('bn-body').textContent));
                out.next = $('bn-title').textContent + ' / ' + $('bn-body').textContent;
                out.nextWaits = document.querySelector('[data-bn="go"]').disabled;
                // A blank disc goes in: Burn lights up (it doesn't start by itself)
                window.__burners = blank;
                await Disc.look();
                out.nextReady = !document.querySelector('[data-bn="go"]').disabled && window.__burns.length === 1;
                document.querySelector('[data-bn="go"]').click();
                await wait(() => window.__burns.length === 2 && Disc.job.phase === 'next');
                document.querySelector('[data-bn="stop-here"]').click();
                await wait(() => Disc.job.phase === 'done');
                out.stopped = $('bn-title').textContent + ' / ' + $('bn-body').textContent + ' / ' + $('bn-actions').textContent;
                out.splitBurns = window.__burns.map(b => `${b.label}:${(b.items || []).join('+')}:${b.eject}`).join(' | ');
                document.querySelector('[data-bn="done"]').click();
                window.__burnFiles = null;

                // A blank disc shows under This PC with its room; a click burns onto it
                step = 'sidebar';
                window.__drives.push({ path: 'F:' + BS, name: 'Blank DVD-R (F:)', kind: 'cd', total: 4.7e9, free: 4.7e9, media: 'DVD-R', blank: true });
                await Places.refresh();
                await Places.draw();
                const row = [...document.querySelectorAll('.sb-row')].find(x => x.dataset.path === 'F:' + BS);
                out.discRow = row ? row.textContent : null;
                out.discNoCaret = !!row && !row.querySelector('.fr-caret:not(.fr-spacer)');
                row.querySelector('[data-act="burn"]').click();
                await wait(() => !$('export-panel').classList.contains('hidden') && $('ex-label'));
                out.discRowOpens = document.querySelector('[name="ex-burner"]:checked').value === 'b1';
                $('ex-cancel').click();
                window.__drives.pop();

                // No blank disc: says so
                step = 'no disc';
                window.__burners = [{ id: 'b1', name: 'HL-DT-ST DVDRAM', drive: 'F:' + BS, media: 'none', blank: false, free: 0, canWrite: false }];
                Disc.open(Places.current());
                await wait(() => /No disc/.test($('ex-body').textContent));
                out.noDisc = $('ex-go').disabled + ' ' + $('ex-note').textContent;
                $('ex-cancel').click();

                // The plan by itself: whole folders in order, a folder bigger
                // than a disc by its photos; titles numbered within 16 characters
                step = 'plan';
                const p = Disc.plan([
                    { rel: 'B/1.jpg', bytes: 400 * 1024 * 1024 }, { rel: 'A/1.jpg', bytes: 300 * 1024 * 1024 },
                    { rel: 'C/1.jpg', bytes: 600 * 1024 * 1024 }, { rel: 'C/2.jpg', bytes: 600 * 1024 * 1024 }
                ], 1000 * 1024 * 1024);
                out.plan = p.discs.map(d => d.names.join('+') + '=' + d.items.join(',')).join(' | ');
                out.labels = [Disc.label('Johnson-Martin Wedding', 2, 3), Disc.label('Smith: Wedding!', 1, 1), Disc.label('', 1, 1)].join(' | ');
                out.tooBig = Disc.plan([{ rel: 'x.tif', bytes: 2000 * 1024 * 1024 }], 1000 * 1024 * 1024).tooBig;
                return out;
            } catch (e) { return { error: step + ': ' + e.message + ' ' + e.stack }; }
        });
        check('drives: the project card has one Export button (USB drive, disc, copies)', r.cardButton, JSON.stringify(r));
        check('drives: a project copied to a USB drive in one step, no .jeditor folder on it, Eject offered', r.copied && r.noData && /Copy Alpha to USB drive/.test(r.asked || '') && /Eject/.test(r.toast || '') && !/flags and edits/.test(r.toast || ''), JSON.stringify(r));
        check('drives: its flags and edits go too (a .jeditor folder) only when asked for', r.data, JSON.stringify(r));
        check('drives: not enough room says so, and nothing\'s copied; Copy and eject ejects', /Not enough room on Tiny/.test(r.roomAlert || '') && r.noCopy && r.ejected, JSON.stringify(r));
        check('drives: opened from the drive, the project\'s flags and edits are taken in', r.carried && r.jeditorGone, JSON.stringify(r));
        check('drives: photos selected → Export to the drive, a sheet: what goes, Where (the top of the drive), no tabs', r.selLead && /^Export to USB drive \(E:\) \/ true \/ 2 photos(, about [\d.]+ \w+)? \/ USB drive \(E:\)$/.test(r.sheet), JSON.stringify(r));
        check('drives: New folder makes one there and goes into it; Choose… off the drive is said, Where stays', r.newFolder === 'USB drive (E:) › Holiday / true' && r.notOnDrive === 'Choose a folder on USB drive (E:) / USB drive (E:) › Holiday', JSON.stringify(r));
        check('drives: photos selected from a folder in the project ("edits") land as loose files at the top of the drive: no project folder, no "edits" folder', r.looseWhere === 'USB drive (E:)' && r.loose, JSON.stringify(r));
        check('drives: the photos go straight into the folder chosen, nothing else made; the project is untouched', r.selCopied && r.selUntouched && r.selNoEject, JSON.stringify(r));
        check('drives: Where starts at the last folder used on that drive', r.remembered === 'USB drive (E:) › Holiday', JSON.stringify(r));
        check('drives: a folder goes in as itself, with what\'s inside, where it\'s put', /^Folder “Alpha” \(6 photos\)/.test(r.folderWhat) && r.folderCopied, JSON.stringify(r));
        check('import: a camera\'s card plugged in is offered to import', r.offered, JSON.stringify(r));
        check('import: its photos (not its videos) copied into the project; nothing new the second time', r.imported && r.importToast && /Import 3 photos/.test(r.goLabel || '') && /3 photos/.test(r.summary || '') && r.nothingNew, JSON.stringify(r));
        check('burn: in Export, the burner and its blank disc, fits, edits offered first, the title asked; two ways to use the disc (players to start with); the rest folded away',
            /Write edits to file for the 1 edited photo first/.test(r.burnAsked || '') && /Blank DVD-R/.test(r.burnAsked || '') && r.burnPrompt === 'Export Alpha / Alpha / Burn to the DVD-R' &&
            r.burnFormats === 'player*,open' && /More options.*1 copy · best for this disc · checked after · ejected/.test(r.burnMore || ''), JSON.stringify(r));
        check('burn: one status while it burns: the window with its stages and progress, no toasts; closed, the pill, which brings it back',
            /^Burning Alpha/.test(r.burning || '') && r.burnStage === 'Writing' && /about|working out/.test(r.burning || '') && r.noToastWhileBurning === true &&
            /^Burning Alpha · 60%/.test(r.pill || '') && r.backFromPill, JSON.stringify(r));
        check('burn: burned with the title, closed for players, checked, ejected; the result says so, and Done ends it',
            r.burnt && r.burnt.label === 'Alpha 2026' && r.burnt.path === 'D:\\Orders\\Alpha' && r.burnt.eject === true &&
            r.burnOpts.close === true && r.burnOpts.verify === true && r.burnOpts.speed === 'best' && r.burnOpts.items === null &&
            /Alpha is on the DVD-R/.test(r.result || '') && /burned and checked/.test(r.result || '') && r.closedDone && r.noToastAfter, JSON.stringify(r));
        check('burn: too big for one disc, split by whole folders in order (a folder too big by its photos), numbered titles, copies counted',
            /Disc 1 .*Ceremony \| Disc 2 .*Portraits, Reception, part 1 \| Disc 3 .*Reception, part 2, Photos not in a folder/.test(r.split || '') &&
            r.splitHint === '"Alpha 1" … "Alpha 3"' && /^Burn 6 discs \/ You'll need 6 blank DVDs/.test(r.splitGo || ''), JSON.stringify(r));
        check('burn: between discs, the next blank one asked for, with what to write on the last; Burn only once one is in; Stop here; the rest offered after',
            /^Disc 2 of 6/.test(r.next || '') && /Put a blank DVD-R in F: for Alpha 2 \(set 1 of 2\)/.test(r.next || '') && /Alpha · 1 of 3/.test(r.next || '') && r.nextWaits && r.nextReady &&
            /Burning stopped/.test(r.stopped || '') && /Burn the rest \(4\)/.test(r.stopped || '') &&
            r.splitBurns === 'Alpha 1:Ceremony:true | Alpha 2:Portraits+Reception/r1.jpg:true', JSON.stringify(r));
        check('burn: a blank disc shows under This PC with its room, opens nothing, and a click burns the project onto it',
            /Blank DVD-R \(F:\)/.test(r.discRow || '') && /free/.test(r.discRow || '') && r.discNoCaret && r.discRowOpens, JSON.stringify(r));
        check('burn: the plan, titles: whole folders in name order, a folder bigger than a disc by its photos; 16 characters with the number; a file too big says so',
            r.plan === 'A+B=A,B | C, part 1=C/1.jpg | C, part 2=C/2.jpg' && r.labels === 'Johnson-Martin 2 | Smith Wedding | Photos' && r.tooBig === 'x.tif', JSON.stringify(r));
        check('burn: no blank disc in the drive says so, and Burn waits', /^true Put a blank disc in/.test(r.noDisc || ''), JSON.stringify(r));
        check('drives suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('export: one window for a USB drive, a disc and copies');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl);
        const r = await page.evaluate(async () => {
            const out = {};
            const $ = (id) => document.getElementById(id);
            const BS = String.fromCharCode(92);
            const opfs = async (n) => (await navigator.storage.getDirectory()).getDirectoryHandle(n, { create: true });
            for (const n of ['usb-E']) try { await (await navigator.storage.getDirectory()).removeEntry(n, { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await makeOrder('Beta', 3);
            await openOrder(dir);
            await Places.refresh();
            // (the project's own, not a copy of it in "Beta export")
            const f = (n) => app.files.find(x => (x.relPath || x.name) === n);
            Flags.apply('star', [f('photo2.jpg'), f('photo3.jpg')]);
            window.__burners = [{ id: 'b1', name: 'HL-DT-ST DVDRAM', drive: 'F:' + BS, media: 'DVD-R', blank: true, free: 4.7e9, canWrite: true }];
            // From the project card: the USB drive to start with, room shown
            await Places.drawCard();
            document.querySelector('.sb-card [data-act="export"]').click();
            await wait(() => !$('export-panel').classList.contains('hidden') && /Disc|DVD/.test($('ex-tabs').textContent));
            out.tabs = [...$('ex-tabs').querySelectorAll('button')].map(b => b.textContent + (b.classList.contains('active') ? '*' : '')).join(', ');
            out.usb = $('ex-body').textContent.replace(/\s+/g, ' ').trim();
            out.usbGo = $('ex-go').textContent;
            // On to where on the drive: the sheet, the project as a folder
            $('ex-go').click();
            await wait(() => Export.sheet);
            out.sheetBody = $('ex-body').textContent.replace(/\s+/g, ' ').trim();
            out.withDataOff = $('ex-with-data') && !$('ex-with-data').checked;
            // Copy, not ejected after: no more questions
            $('ex-eject').click();
            const choose0 = UI.choose;
            UI.choose = async () => { out.askedAgain = true; return null; };
            $('ex-go').click();
            await wait(() => /Copied Beta to USB drive/.test(toasts()));
            UI.choose = choose0;
            const beta = await (await opfs('usb-E')).getDirectoryHandle('Beta').catch(() => null);
            out.copied = !!beta;
            out.noJeditor = !!beta && !(await beta.getDirectoryHandle('.jeditor').then(() => true, () => false));
            out.ejected = window.__ejected || null;
            // Copies of the selected photos, smaller, into the project's export folder
            const pill = (k) => $('ex-body').querySelector(`[data-pill="${k}"]`);
            const menu = (k) => { pill(k).click(); return [...document.querySelectorAll('#context-menu button')]; };
            const choose = (k, re) => menu(k).find(b => re.test(b.textContent)).click();
            const exBody = () => $('ex-body');
            const sec = (k) => { const h = exBody().querySelector(`[data-sec="${k}"]`); if (h.getAttribute('aria-expanded') !== 'true') h.click(); };
            const type = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('input', { bubbles: true })); };
            const set = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('change', { bubbles: true })); };
            Export.open({ files: [f('photo1.jpg')] });
            out.copiesTab = [...$('ex-tabs').querySelectorAll('button.active')].map(b => b.textContent).join();
            // No presets come with it: only the way to save one. Sections, closed, each saying what it's set to
            out.noPresets = !exBody().querySelector('input[name="ex-preset"]') && !!exBody().querySelector('[data-act="save-preset"]') && !exBody().querySelector('.ex-prev');
            out.secs = [...exBody().querySelectorAll('.ex-sec-head')].map(b => `${b.querySelector('b').textContent}: ${b.querySelector('em').textContent}` + (b.getAttribute('aria-expanded') === 'true' ? '*' : '')).join(' | ');
            out.sum = $('ex-note').querySelector('.ex-sum').textContent;
            sec('where');
            out.folder = $('ex-folder').value;
            sec('which');
            out.which = [...exBody().querySelectorAll('input[name="ex-which"]')].map(i => i.parentElement.textContent.trim() + (i.checked ? '*' : '')).join(' | ');
            // (Other…: a size typed)
            const prompt0 = UI.prompt;
            UI.prompt = async () => '100';
            sec('size');
            set('ex-size', 'other');
            await wait(() => $('ex-size') && $('ex-size').value === '100');
            UI.prompt = prompt0;
            out.copiesGo = $('ex-go').textContent;
            $('ex-go').click();
            await wait(() => /Exported 1 to "Beta export"/.test(toasts()));
            const exported = await (await dir.getDirectoryHandle('Beta export')).getFileHandle('photo1.jpg').then(h => h.getFile());
            const bmp = await createImageBitmap(exported);
            out.size = Math.max(bmp.width, bmp.height);
            // In the project: listed as its photos, and they stay
            await wait(() => app.files.some(x => x.relPath === 'Beta export/photo1.jpg'));
            await new Promise(r => setTimeout(r, 1500));
            out.listed = !Watch.skipDir('Beta export') && app.files.some(x => x.relPath === 'Beta export/photo1.jpg');
            // Remembered: the settings and their size, not the drive
            out.kept = JSON.parse(localStorage.getItem('jeditor.export'));
            // Again into the same folder: asked, as the system's file copy does. Keep both: the copy numbered
            const chooseWas = UI.choose;
            let asked = null, say = 'ok';
            UI.choose = async (o) => { asked = o; return say; };
            Export.open({ files: [f('photo1.jpg')] });
            out.asksFirst = Export.clash;
            $('ex-go').click();
            await wait(() => /Exported 1 to "Beta export"/.test(toasts()) && !$('export-panel').classList.contains('hidden') === false);
            const listExport = async () => { const a = []; for await (const k of (await dir.getDirectoryHandle('Beta export')).keys()) a.push(k); return a.sort().join(); };
            // Read once the writing's done: while a file is still being
            // written the browser keeps a .crswap beside it (seen on CI)
            const inExport = async () => { let l = await listExport(); for (let i = 0; i < 50 && /\.crswap/.test(l); i++) { await new Promise(r => setTimeout(r, 100)); l = await listExport(); } return l; };
            await wait(async () => /\(2\)/.test(await inExport()));
            out.both = await inExport();
            out.asked = asked && `${asked.title} | ${asked.ok} | ${asked.alt} | ${!!asked.check}`;
            // Replace: written over, nothing new. Cancel: nothing written
            say = 'alt';
            asked = null;
            Export.open({ files: [f('photo1.jpg')] });
            $('ex-go').click();
            await wait(() => asked);
            await new Promise(r => setTimeout(r, 500));
            out.replaced = await inExport();
            say = null;
            Export.open({ files: [f('photo1.jpg')] });
            $('ex-go').click();
            await wait(() => /Export canceled/.test(toasts()));
            out.canceled = await inExport();
            UI.choose = chooseWas;
            Export.open({ files: [f('photo1.jpg')] });
            sec('where');
            set('ex-clash', 'skip');
            $('ex-go').click();
            await wait(() => /1 skipped/.test(toasts()));
            out.skipped = await inExport();
            // The settings saved as a preset of your own: picked, its name in the folder's; a setting changed and it's no longer picked; picked again, its settings are back; removed
            Export.open({ tab: 'copies' });
            UI.prompt = async () => 'Small';
            exBody().querySelector('[data-act="save-preset"]').click();
            await wait(() => exBody().querySelector('input[name="ex-preset"]:checked'));
            UI.prompt = prompt0;
            sec('where');
            out.preset = exBody().querySelector('input[name="ex-preset"]:checked').value + ' / ' + $('ex-folder').value;
            sec('meta');
            set('ex-meta', 'nogps');
            out.presetOff = !exBody().querySelector('input[name="ex-preset"]:checked') && Export.meta === 'nogps';
            exBody().querySelector('input[name="ex-preset"]').click();
            out.presetBack = Export.meta === 'all' && Export.size === 100 && Export.clash === 'skip' && !!exBody().querySelector('input[name="ex-preset"]:checked');
            out.whereMenu = menu('where').some(b => /Leave them out/.test(b.textContent));
            app.closeContextMenu();
            // The preview: off to start with, shown when asked, remembered
            exBody().querySelector('[data-act="preview"]').click();
            out.preview = !!exBody().querySelector('.ex-prev') && $('ex-prev-name').textContent + ' ' + JSON.parse(localStorage.getItem('jeditor.export')).preview;
            exBody().querySelector('[data-act="preview"]').click();
            type('ex-folder', 'a/b');
            out.badName = $('ex-go').disabled && /can't contain/.test($('ex-note').textContent);
            $('ex-cancel').click();
            // The starred, onto the USB drive, named in pieces
            Export.open({ tab: 'copies' });
            exBody().querySelector('[data-act="drop-preset"]').click();
            out.presetGone = !exBody().querySelector('input[name="ex-preset"]') && !JSON.parse(localStorage.getItem('jeditor.export')).presets.length;
            sec('which');
            exBody().querySelector('input[name="ex-which"][value="star"]').click();
            sec('where');
            set('ex-clash', 'both');
            choose('where', /USB drive/);
            sec('naming');
            type('ex-pattern', '{project} {n}');
            out.eg = exBody().querySelector('.ex-eg').textContent;
            out.starGo = $('ex-go').textContent;
            out.starSum = $('ex-note').querySelector('.ex-sum').textContent;
            // Eject when done, for copies onto a drive too (off, remembered from the copy above: on again)
            sec('after');
            out.copiesEjectOff = !!$('ex-eject') && !$('ex-eject').checked;
            $('ex-eject').click();
            $('ex-go').click();
            await wait(() => /Exported 2 to USB drive/.test(toasts()));
            const onUsb = await (await opfs('usb-E')).getDirectoryHandle('Beta export');
            const names = [];
            for await (const k of onUsb.keys()) names.push(k);
            out.onUsb = names.sort().join();
            await wait(() => window.__ejected);
            out.copiesEjected = window.__ejected;
            out.keptWhere = JSON.parse(localStorage.getItem('jeditor.export')).where;
            // The selection pill's Export opens it on Copies (in jEditor's
            // own look it's a button on the pill, not in its ⋯ menu)
            app.selection = new Set([f('photo1.jpg'), f('photo2.jpg')]);
            app.updateSelectionUI();
            out.inMore = app.selectionMoreItems().some(i => /^Export/.test(i[0] || ''));
            out.menu = $('btn-sel-export').getAttribute('aria-label') || $('btn-sel-export').title;
            $('btn-sel-export').click();
            out.fromMenu = $('ex-title').textContent + ' / ' + $('ex-go').textContent;
            $('ex-cancel').click();
            out.closed = $('export-panel').classList.contains('hidden');
            // Right-click a USB drive in the sidebar: Export or Copy the project to it
            // (E: plugged back in: Eject when done took it out above)
            if (!window.__drives.some(d => d.path === 'E:' + BS)) {
                window.__drives = window.__drives.concat([{ path: 'E:' + BS, name: 'USB drive (E:)', kind: 'usb', total: 64e9, free: 1e9 }]);
                await Places.refresh();
            }
            const rowFor = (p, name) => { const r = document.createElement('div'); r.dataset.path = p; r.innerHTML = '<span class="fr-name"></span>'; r.firstChild.textContent = name; return r; };
            const usbItems = Places.rowItems(rowFor('E:' + BS, 'USB drive (E:)'));
            out.usbMenu = usbItems.map(i => i[0]).filter(t => /Beta/.test(t)).join(' | ');
            usbItems.find(i => /^Export Beta to/.test(i[0]))[1]();
            await wait(() => !$('export-panel').classList.contains('hidden'));
            out.fromDrive = $('ex-title').textContent + ' / ' + (document.querySelector('.ex-where') || {}).textContent + ' / ' + $('ex-tabs').classList.contains('hidden');
            $('ex-cancel').click();
            // A disc drive: Burn, with its burner chosen
            window.__burners = [{ id: 'b0', name: 'Other burner', drive: 'G:' + BS, media: 'DVD-R', blank: true, free: 4.7e9, canWrite: true },
                { id: 'b1', name: 'HL-DT-ST DVDRAM', drive: 'F:' + BS, media: 'DVD-R', blank: true, free: 4.7e9, canWrite: true }];
            Places.drives = Places.drives.concat([{ path: 'F:' + BS, name: 'Blank DVD-R (F:)', kind: 'cd', media: 'DVD-R', blank: true, total: 4.7e9, free: 4.7e9 }]);
            const discItems = Places.rowItems(rowFor('F:' + BS, 'Blank DVD-R (F:)'));
            out.discMenu = discItems.map(i => i[0]).filter(t => /Beta/.test(t)).join(' | ');
            // (an open disc: added to; a closed one: nothing to burn onto)
            Places.drives = Places.drives.slice(0, -1).concat([{ path: 'F:' + BS, name: 'Smith 1 (F:)', kind: 'cd', media: 'DVD-R', open: true, total: 4.7e9, free: 2e9 }]);
            out.openMenu = Places.rowItems(rowFor('F:' + BS, 'Smith 1 (F:)')).map(i => i[0]).filter(t => /Beta/.test(t)).join(' | ');
            Places.drives = Places.drives.slice(0, -1).concat([{ path: 'F:' + BS, name: 'Smith 1 (F:)', kind: 'cd', media: 'DVD-R', total: 4.7e9, free: 0 }]);
            out.closedMenu = Places.rowItems(rowFor('F:' + BS, 'Smith 1 (F:)')).map(i => i[0]).filter(t => /Beta/.test(t)).join(' | ');
            discItems.find(i => /^Burn Beta/.test(i[0]))[1]();
            await wait(() => !$('export-panel').classList.contains('hidden') && $('ex-body').querySelector('input[name="ex-burner"]'));
            out.burnerPicked = $('ex-body').querySelector('input[name="ex-burner"]:checked').value;
            $('ex-cancel').click();
            return out;
        });
        check('export: the project card opens one window: Copies, USB drive or card, CD or DVD (no Save tab without edits)', r.tabs === 'Copies, USB drive or card*, CD or DVD', r.tabs);
        check('... USB: the drive, its room and whether it fits; on to where on it, with Eject after offered', /USB drive \(E:\)/.test(r.usb) && /free of/.test(r.usb) && /Fits/.test(r.usb) && r.usbGo === 'Export to USB drive (E:)…' && /Folder “Beta”/.test(r.sheetBody) && /Eject when done/.test(r.sheetBody), JSON.stringify([r.usb, r.usbGo, r.sheetBody]));
        check('... its flags and edits: an option, off to start with; no .jeditor folder on the drive', r.withDataOff && r.noJeditor, JSON.stringify([r.withDataOff, r.noJeditor]));
        check('... copied in one step (no more questions), not ejected when that\'s off', r.copied && !r.askedAgain && !r.ejected, JSON.stringify(r));
        check('... Copies: no presets of its own, the sections of an export window (location, naming, file settings, sizing, metadata, after) closed and saying their settings, the line by the buttons, the folder named after the project', r.copiesTab === 'Copies' && r.noPresets &&
            r.secs === 'Photos: 1 selected | Export location: Beta export, in this project | File naming: Original names · photo1.jpg | File settings: Original format | Image sizing: Full size | Metadata: All metadata | After export: Do nothing' &&
            /^1 photo, about .+, into Beta export in this project\.$/.test(r.sum) && r.folder === 'Beta export', JSON.stringify([r.noPresets, r.secs, r.sum, r.folder]));
        check('... the photo selected, a size typed, into "Beta export", listed in the project', /The photo selected\*/.test(r.which) && /2 picked/.test(r.which) && r.copiesGo === 'Export 1 photo' && r.size === 100 && r.listed, JSON.stringify(r));
        check('... a name already there is asked about: keep both (the copy numbered), replace, or cancel', r.asksFirst === 'ask' && r.asked === '“photo1.jpg” is already there | Keep both | Replace | false'
            && r.both === 'photo1 (2).jpg,photo1.jpg' && r.replaced === r.both && r.canceled === r.both, JSON.stringify([r.asksFirst, r.asked, r.both, r.replaced, r.canceled]));
        check('... or, set to skip, the photo is skipped', r.skipped === r.both, r.skipped);
        check('... the settings saved as a preset of your own: in the folder\'s name, off when a setting changes, back when picked, removed', r.preset === 'Small / Beta – Small' && r.presetOff && r.presetBack && r.presetGone, JSON.stringify([r.preset, r.presetOff, r.presetBack, r.presetGone]));
        check('... the preview is off to start with, shown when asked and remembered', /^\S+\.jpg true$/.test(String(r.preview)), String(r.preview)); // (the first of the photos it would export)
        check('... the starred onto the USB drive, named in pieces with an example, in their own folder', r.starGo === 'Export 2 photos' && /on USB drive/.test(r.starSum) && /Beta 001\.jpg, Beta 002\.jpg/.test(r.eg) && r.onUsb === 'Beta 001.jpg,Beta 002.jpg', JSON.stringify([r.starGo, r.starSum, r.eg, r.onUsb]));
        check('... Eject when done for copies onto a drive (remembered), and it ejects', r.copiesEjectOff && r.copiesEjected === 'E:\\', JSON.stringify([r.copiesEjectOff, r.copiesEjected]));
        check('... Leave out is in Where; a bad folder name stops it', r.whereMenu && r.badName, JSON.stringify([r.whereMenu, r.badName]));
        check('... the settings are remembered, a drive isn\'t', !r.kept.preset && r.kept.custom.size === 100 && r.keptWhere === 'project', JSON.stringify(r.kept));
        check('... Export on the selection pill opens it, on the selection (and isn\'t in its ⋯ too)', /Export/.test(r.menu || '') && !r.inMore && r.fromMenu === 'Export 2 photos / Export 2 photos' && r.closed, JSON.stringify([r.menu, r.inMore, r.fromMenu]));
        check('right-click a USB drive: Export the project to it, opening Export to the drive, the top of it to start with', r.usbMenu === 'Export Beta to USB drive (E:)…' && r.fromDrive === 'Export to USB drive (E:) / USB drive (E:) / true', JSON.stringify([r.usbMenu, r.fromDrive]));
        check('right-click a disc: Burn the project to this disc, with that drive\'s burner; Add to an open disc; nothing for a closed one',
            r.discMenu === 'Burn Beta to this disc…' && r.openMenu === 'Add Beta to this disc…' && r.closedMenu === '' && r.burnerPicked === 'b1', JSON.stringify([r.discMenu, r.openMenu, r.closedMenu, r.burnerPicked]));
        check('export: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    console.log('an app with only the core (as the Mac app will start)');
    {
        const context = await browser.newContext();
        const { page, errors } = await newPage(context, baseUrl, { platform: 'mac', features: ['reveal'] });
        const r = await page.evaluate(async () => {
            const out = {};
            const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
            const dir = await makeOrder('Mac Order', 3);
            await openOrder(dir);
            app.setView('grid');
            out.buttons = ['btn-scan', 'btn-camera', 'sb-places', 'sb-card', 'start-places', 'upd-log', 'set-backdrop-row', 'scan-panel', 'cam-panel']
                .filter(id => shown(document.getElementById(id)));
            out.pages = app.settingsPages();
            out.windows = Windows.others.length === 0 && !document.querySelector('.fr-row[draggable]');
            // Nothing says Explorer, Recycle Bin or this PC; no word left as {files}
            const texts = [];
            const walk = (el) => {
                if (el.classList && el.classList.contains('host-missing')) return;
                for (const a of ['title', 'aria-label', 'data-native-text', 'data-native-title']) if (el.getAttribute && el.getAttribute(a)) texts.push(el.getAttribute(a));
                for (const c of el.childNodes) c.nodeType === 3 ? texts.push(c.nodeValue) : c.nodeType === 1 && c.tagName !== 'SCRIPT' && walk(c);
            };
            walk(document.body);
            out.windowsWords = texts.filter(t => /Explorer|Recycle Bin|this PC|\{(files|computer|bin)\}|Ctrl\+(?!wheel)/.test(t)).map(t => t.trim().slice(0, 80));
            out.trashTitle = document.getElementById('btn-trash').title;
            out.cacheLabel = document.querySelector('[for="cust-folder-cache"] small').textContent;
            // Deleting: no Recycle Bin, so jEditor's trash; Ctrl+Z restores
            await app.moveToTrash([app.files.find(f => f.name === 'photo2.jpg')]);
            out.recycled = window.__calls.filter(c => c.startsWith('recycle'));
            out.trashed = await names(await (await store()).getDirectoryHandle('trash'));
            out.toast = toasts();
            await app.undo();
            out.back = await names(dir);
            app.clearSelection();
            app.toggleInfoPanel(true);
            await wait(() => /Kept on this Mac/.test(document.getElementById('info-list').textContent));
            out.info = /Kept on this Mac/.test(document.getElementById('info-list').textContent);
            out.say = Host.say('Show in {files}');
            return out;
        });
        check('what it can\'t do isn\'t shown: scanning, camera, sidebar places, updates, the log, the window backdrop', r.buttons.length === 0 && !r.pages.includes('updates'), JSON.stringify([r.buttons, r.pages]));
        check('no windows to drag photos or folders to', r.windows);
        check('its own words: no Explorer, Recycle Bin, this PC or Ctrl+, and no {placeholder} left', r.windowsWords.length === 0 && r.say === 'Show in Finder', JSON.stringify(r.windowsWords));
        check('the order\'s data is kept by the app ("this Mac")', /this Mac/.test(r.cacheLabel) && r.info, JSON.stringify([r.cacheLabel, r.info]));
        check('deleting uses jEditor\'s trash (no Recycle Bin asked for) and says so, with the Mac\'s keys (⌘Z)', r.recycled.length === 0 && r.trashed.join() === 'photo2.jpg' && /Moved 1 to jEditor's trash — ⌘Z to restore/.test(r.toast) && /jEditor's trash/.test(r.trashTitle), JSON.stringify([r.recycled, r.trashed, r.toast, r.trashTitle]));
        check('... and Ctrl+Z restores it', r.back.includes('photo2.jpg'), r.back.join());
        check('core app suite: no JS errors', errors.length === 0, errors.join('; '));
        await context.close();
    }

    await browser.close();
    server.close();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
