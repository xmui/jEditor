// Times what someone feels, all over the app, with real clicks, keys and
// drags: starting, opening a project, first thumbnails, scrolling, opening
// a photo, next and previous, zoom and pan, turning, going into and out of
// Crop, Adjust and Paint, an Adjust slider, a brush stroke, undo, search,
// export, and memory after going round and round. On a small project and a
// big one. Not part of npm test: run it by hand, before and after.
//
//   node test/feel.perf.js                    both projects, cold (nothing cached)
//   ONLY=small node test/feel.perf.js         (or big)
//   STEPS=slider,undo node test/feel.perf.js  just those (part of the name)
//   WARM=1                                    then again, thumbnails cached
//   RUNS=3                                    each project so many times, the median
//   CPUPROFILE=slider                         where the time of those steps goes
//   TRACE=slider                              and what the browser did (layout, paint, GPU)
//   JSON=out.json                             the numbers, kept
//   BIG=3000 SMALL=60 RAWS=200                how many photos
//
// Each line: how long until it showed, then the longest the page was stuck
// (a frame that came late: over 50 ms is felt, under 17 is smooth), and how
// long it was busy in tasks over 50 ms.
//
// The page in headless Chromium, with no graphics card: WebGL, blur and
// compositing run on the processor, so anything drawn costs more here than
// on a real computer, and the apps' engine isn't in it. Good for before and
// after; not how fast it feels on the owner's PC (test/grid-speed.perf.js
// times the Windows app itself).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright-core');
const { createServer } = require('../scripts/serve.js');
const { launchOptions, QUIET_FIRST_OPEN } = require('./page-helpers');

const N = { small: +(process.env.SMALL || 60), big: +(process.env.BIG || 3000), raws: +(process.env.RAWS || 200) };
const RUNS = +(process.env.RUNS || 1);
const STEPS = (process.env.STEPS || '').split(',').filter(Boolean);
const PROFILE = (process.env.CPUPROFILE || '').split(',').filter(Boolean);
const TRACE = (process.env.TRACE || '').split(',').filter(Boolean);
const BASE = process.env.PHOTOS || path.join(os.tmpdir(), 'jeditor-feel');
const VIEW = { width: 1440, height: 900 };
const PORT = 39541;

function folder(which) {
    const raws = which === 'big' ? N.raws : 6, jpegs = N[which] - raws;
    const dir = path.join(BASE, `${which}-${jpegs}-${raws}`);
    if (!fs.existsSync(dir)) execFileSync(process.env.PYTHON || 'python3', [path.join(__dirname, 'grid-speed-photos.py'), dir, jpegs, 0, raws].map(String), { stdio: 'ignore' });
    return dir;
}

// The folder dropped onto a tab of its own: a real handle, reading the disk,
// that the app's tab gets from there
async function dropFolder(page, cdp, dir) {
    await page.evaluate(() => {
        window.__dropped = new Promise((resolve) => {
            const take = (e) => {
                e.preventDefault(); e.stopImmediatePropagation();
                if (e.type !== 'drop') return;
                for (const t of ['dragenter', 'dragover', 'drop']) removeEventListener(t, take, true);
                const item = [...e.dataTransfer.items].find(i => i.kind === 'file');
                item.getAsFileSystemHandle().then(h => { window.__folder = h; resolve(); });
            };
            for (const t of ['dragenter', 'dragover', 'drop']) addEventListener(t, take, true);
        });
    });
    const data = { items: [], files: [dir], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 4, y: 4, data });
    await page.evaluate(async () => {
        await window.__dropped;
        const db = await new Promise(r => { const q = indexedDB.open('feel', 1); q.onupgradeneeded = () => q.result.createObjectStore('s'); q.onsuccess = () => r(q.result); });
        await new Promise(r => { const t = db.transaction('s', 'readwrite'); t.objectStore('s').put(window.__folder, 'dir'); t.oncomplete = r; });
        db.close();
    });
}

// In the page: the frames and long tasks since start(), and conditions
function METER() {
    const m = window.__meter = { gaps: [], longs: [], on: false };
    new PerformanceObserver(l => { if (m.on) for (const e of l.getEntries()) m.longs.push(e.duration); }).observe({ type: 'longtask' });
    m.start = () => {
        m.gaps = []; m.longs = []; m.on = true; m.t0 = performance.now(); m.shown = null;
        const run = m.run = {};
        let last = performance.now();
        const tick = () => { const t = performance.now(); if (m.run !== run) return; m.gaps.push(t - last); last = t; requestAnimationFrame(tick); };
        requestAnimationFrame(tick);
    };
    // Until it's true, looked at each frame, and that frame drawn
    m.until = (fn, max = 15000) => new Promise(res => {
        const look = () => {
            let ok = false;
            try { ok = fn(); } catch (e) { /* not yet */ }
            if (ok) requestAnimationFrame(() => setTimeout(() => { m.shown = performance.now() - m.t0; res(true); }, 0));
            else if (performance.now() - m.t0 > max) { m.shown = Infinity; res(false); } else requestAnimationFrame(look);
        };
        look();
    });
    m.stop = () => {
        m.on = false; m.run = null;
        const g = m.gaps.slice().sort((a, b) => a - b);
        return { shown: m.shown, worst: g.length ? g[g.length - 1] : 0, median: g[g.length >> 1] || 0, frames: g.length, busy: m.longs.reduce((a, b) => a + b, 0) };
    };
    // Conditions the steps wait for
    m.is = {
        photo: () => { const i = app.elements.currentImage; return !app.elements.imageContainer.classList.contains('hidden') && i.complete && i.naturalWidth > 0; },
        full: () => m.full === app.currentFile,
        tiles: () => {
            const box = app.elements.gridView.getBoundingClientRect();
            const v = [...document.querySelectorAll('#grid-view .grid-item')].filter(t => { const r = t.getBoundingClientRect(); return r.height && r.bottom > box.top && r.top < box.bottom; });
            return v.length > 0 && v.every(t => { const i = t.querySelector(':scope > img'); return i && i.src !== app.BLANK_THUMB && i.complete && i.naturalWidth > 0; });
        },
        grid: () => app.viewMode === 'grid' && !!document.querySelector('#grid-view .grid-item') && app.elements.gridView.clientHeight > 0,
        adjust: () => Adjust.ready, paint: () => PaintEditor.ready, crop: () => app.cropState.active && CropEditor.ready,
        photos: () => Modes.current() === 'photos' && !Adjust.isOpen && !PaintEditor.isOpen
    };
    const swap = app.swapDisplay.bind(app);
    app.swapDisplay = (el, kind, file) => { if (kind === 'full') m.full = file; return swap(el, kind, file); };
}

// Where the time went: each function's own time, the most first
function hot(profile, n = 14) {
    const self = new Map(), by = new Map(profile.nodes.map(x => [x.id, x]));
    profile.samples.forEach((id, i) => {
        const f = by.get(id).callFrame;
        const k = `${f.functionName || '(anonymous)'} ${f.url.split('/').pop()}:${f.lineNumber + 1}`;
        self.set(k, (self.get(k) || 0) + profile.timeDeltas[i] / 1000);
    });
    return [...self].filter(([k]) => !/^\((idle|program)\)/.test(k)).sort((a, b) => b[1] - a[1]).slice(0, n);
}

// What the browser itself did meanwhile, on the page's main thread and the
// graphics process (its own time: what's inside another isn't counted twice)
async function traced(cdp, fn) {
    const events = [];
    const got = (e) => events.push(...e.value);
    cdp.on('Tracing.dataCollected', got);
    await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'toplevel', 'gpu', 'viz', 'cc'] } });
    await fn();
    const done = new Promise(r => cdp.once('Tracing.tracingComplete', r));
    await cdp.send('Tracing.end');
    await done;
    cdp.off('Tracing.dataCollected', got);
    const names = new Map(events.filter(e => e.ph === 'M' && e.name === 'thread_name').map(e => [`${e.pid}/${e.tid}`, e.args.name]));
    const rows = [];
    for (const want of ['CrRendererMain', 'CrGpuMain', 'VizCompositorThread']) {
        const self = new Map();
        for (const [k, n] of names) {
            if (n !== want) continue;
            const list = events.filter(e => e.ph === 'X' && `${e.pid}/${e.tid}` === k).sort((a, b) => a.ts - b.ts || b.dur - a.dur);
            const open = [];
            for (const e of list) {
                while (open.length && open[open.length - 1].end <= e.ts) open.pop();
                if (open.length) self.set(open[open.length - 1].name, (self.get(open[open.length - 1].name) || 0) - e.dur / 1000);
                self.set(e.name, (self.get(e.name) || 0) + (e.dur || 0) / 1000);
                open.push({ name: e.name, end: e.ts + (e.dur || 0) });
            }
        }
        rows.push([want, [...self].sort((a, b) => b[1] - a[1]).slice(0, 9)]);
    }
    return rows;
}

async function round(which, profileDir) {
    const dir = folder(which);
    const o = launchOptions();
    const context = await chromium.launchPersistentContext(profileDir, { executablePath: o.executablePath, channel: o.channel, args: [...o.args, '--enable-precise-memory-info', '--js-flags=--expose-gc'], viewport: VIEW });
    const helper = context.pages()[0] || await context.newPage();
    await helper.goto(`http://localhost:${PORT}/version.js`);
    await dropFolder(helper, await context.newCDPSession(helper), dir);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(QUIET_FIRST_OPEN);
    // Edits kept in jEditor, as it comes: the photos aren't written
    await page.addInitScript(() => { try { const ui = JSON.parse(localStorage.getItem('jeditor.ui') || '{}'); localStorage.setItem('jeditor.ui', JSON.stringify({ ...ui, keepEdits: true, hugeFolder: 0 })); } catch (e) { /* none */ } });
    // Editing the folder: allowed, without asking (headless, the browser's
    // question can't be seen, and no click or key gets through till it's
    // answered). The project's own data goes in the page's storage instead,
    // so nothing is written beside the photos
    await page.addInitScript(() => {
        const D = FileSystemDirectoryHandle.prototype, dirIn = D.getDirectoryHandle;
        FileSystemHandle.prototype.queryPermission = FileSystemHandle.prototype.requestPermission = async () => 'granted';
        D.getDirectoryHandle = async function (name, o) {
            if (name !== '.jeditor') return dirIn.call(this, name, o);
            return dirIn.call(await navigator.storage.getDirectory(), 'feel-data', o);
        };
    });
    const cdp = await context.newCDPSession(page);
    const out = {};
    const put = (name, r) => { out[name] = r; console.log(`  ${name.padEnd(46)} ${r.text || `${isFinite(r.shown) && r.shown !== null ? Math.round(r.shown) : '  —'} ms`.padStart(9) + `   stuck ${String(Math.round(r.worst)).padStart(4)} ms   busy ${String(Math.round(r.busy)).padStart(5)} ms`}`); };
    const wanted = (name) => !STEPS.length || STEPS.some(s => name.includes(s));
    // act: real input. done: a name in __meter.is, or a function; both may be none
    const step = async (name, act, done = null, o = {}) => {
        if (!TRACE.some(p => name.includes(p))) return one(name, act, done, o);
        const rows = await traced(cdp, () => one(name, act, done, o));
        for (const [thread, list] of rows) console.log(`      ${thread}: ${list.map(([k, ms]) => `${k} ${Math.round(ms)}`).join(', ')}`);
    };
    const one = async (name, act, done, { settle = 400, arg } = {}) => {
        const prof = PROFILE.some(p => name.includes(p));
        if (prof) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start'); }
        await page.evaluate(() => __meter.start());
        const wait = done && page.evaluate(({ done, src, arg }) => new Promise(r => setTimeout(r, 0)).then(() => __meter.until(src ? () => (0, eval)(`(${src})`)(arg) : __meter.is[done])), typeof done === 'string' ? { done } : { src: String(done), arg });
        // (the act is in the page's own queue after the wait has begun)
        await act();
        if (wait) await wait; else await page.evaluate(() => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)))).then(() => page.evaluate(() => { __meter.shown = performance.now() - __meter.t0; }));
        const r = await page.evaluate(() => __meter.stop());
        if (wanted(name)) put(name, r);
        if (prof) {
            const { profile } = await cdp.send('Profiler.stop');
            for (const [k, ms] of hot(profile)) console.log(`      ${String(Math.round(ms)).padStart(6)} ms  ${k}`);
        }
        await page.waitForTimeout(settle);
        return r;
    };
    const key = (k) => () => page.keyboard.press(k);
    const box = (sel) => page.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel);

    // Starting
    const t0 = Date.now();
    await page.goto(`http://localhost:${PORT}/`, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof app !== 'undefined' && !!app.elements && !!app.elements.gridView);
    const nav = await page.evaluate(() => { const n = performance.getEntriesByType('navigation')[0], p = performance.getEntriesByName('first-contentful-paint')[0]; return { load: n.loadEventEnd, paint: p ? p.startTime : 0 }; });
    if (wanted('start')) put('start: Home on screen', { shown: nav.paint, worst: 0, busy: 0, text: `${Math.round(nav.paint)} ms (all loaded: ${Math.round(nav.load)} ms, ${Date.now() - t0} ms in all)` });
    await page.waitForTimeout(800);
    await page.evaluate(`(${METER})()`);

    // Opening the project
    await page.evaluate(async () => {
        const db = await new Promise(r => { const q = indexedDB.open('feel', 1); q.onsuccess = () => r(q.result); });
        const h = await new Promise(r => { const q = db.transaction('s').objectStore('s').get('dir'); q.onsuccess = () => r(q.result); });
        db.close();
        window.showDirectoryPicker = async () => h;
    });
    await step('open project: first photo, sharp', () => page.evaluate(() => { app.browseFolder(); }), 'full', { settle: 0 });
    await step('to the grid: first screen of thumbnails', key('g'), 'tiles', { settle: 300 });
    if (await page.evaluate(() => app.viewMode !== 'grid')) throw new Error('G didn\'t open the grid');
    await page.mouse.move(700, 450);
    await step('grid: scroll while thumbnails are made', async () => { for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, 240); await page.waitForTimeout(16); } }, 'tiles');
    const tAll = Date.now();
    await page.waitForFunction(() => app.files.length && app.files.every(f => f.thumbnailUrl || f._thumbRetries > 3), null, { timeout: 900000, polling: 200 });
    if (wanted('thumbnails')) put('thumbnails: all made, after that', { text: `${((Date.now() - tAll) / 1000).toFixed(1)} s` });
    await page.waitForTimeout(500);
    await step('grid: scroll, all made', async () => { for (let i = 0; i < 40; i++) { await page.mouse.wheel(0, i < 20 ? 300 : -300); await page.waitForTimeout(16); } }, 'tiles');
    await page.evaluate(() => { app.elements.gridView.scrollTop = 0; });
    await page.waitForTimeout(300);

    // Select, flag, search
    await step('grid: click a photo', async () => { const b = await page.evaluate(() => { const t = document.querySelectorAll('#grid-view .grid-item')[1].getBoundingClientRect(); return [t.left + t.width / 2, t.top + t.height / 2]; }); await page.mouse.click(...b); }, () => app.selection.size === 1);
    await step('grid: flag it (star)', () => page.evaluate(() => { app.keyHandlers()['flag.star'](); }));
    await step('grid: select all', key('Control+a'), () => app.selection.size === app.viewFiles().length);
    await step('grid: flag all of them', () => page.evaluate(() => { app.keyHandlers()['flag.green'](); }));
    await step('grid: undo that', key('Control+z'));
    await step('grid: turn all of them', () => page.evaluate(() => { app.keyHandlers()['edit.rotateRight'](); }));
    await step('grid: undo the turn', key('Control+z'));
    await page.evaluate(() => { app.clearSelection(); });
    await step('search: typed, results shown', () => page.evaluate(() => Flags.setQuery('img_0001')), () => app.viewFiles().length < app.files.length && app.viewFiles().length > 0);
    await step('search: cleared', () => page.evaluate(() => Flags.setQuery('')), () => app.viewFiles().length === app.files.length);
    await step('Find anything: opens', key('Control+k'), () => !!document.querySelector('.palette') && document.querySelector('.palette').getClientRects().length > 0);
    await step('Find anything: typing "crop"', async () => { await page.keyboard.type('crop', { delay: 30 }); });
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);
    await step('Settings: opens', () => page.evaluate(() => app.keyHandlers()['app.settings']()));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(300);

    // The viewer
    await step('viewer: open a photo', () => page.evaluate(() => { app.openSingle(app.viewFiles()[2]); }), 'photo', { settle: 0 });
    await step('viewer: ...sharp', async () => { }, 'full', { settle: 800 });
    await step('viewer: next (looked at 0.8 s), sharp', key('ArrowRight'), 'full', { settle: 800 });
    await step('viewer: next again, sharp', key('ArrowRight'), 'full', { settle: 800 });
    await step('viewer: previous, sharp', key('ArrowLeft'), 'full', { settle: 800 });
    await step('viewer: arrow held (20 photos), sharp', async () => { for (let i = 0; i < 20; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(20); } }, 'full', { settle: 800 });
    const stage = await box('#image-container');
    const cx = stage.x + stage.w / 2, cy = stage.y + stage.h / 2;
    await page.mouse.move(cx, cy);
    await step('viewer: zoom in with the wheel', async () => { for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, -120); await page.waitForTimeout(16); } });
    await step('viewer: drag it about', async () => { await page.mouse.down(); for (let i = 0; i < 30; i++) { await page.mouse.move(cx + 6 * i, cy + 3 * i); await page.waitForTimeout(10); } await page.mouse.up(); });
    await page.evaluate(() => app.keyHandlers()['view.zoomFit']());
    await page.waitForTimeout(400);
    await step('viewer: turn it', () => page.evaluate(() => { app.keyHandlers()['edit.rotateRight'](); }));
    await step('viewer: undo the turn', key('Control+z'));

    // Crop
    await step('crop: opens', () => page.evaluate(() => { app.enterCrop(); }), 'crop');
    await step('crop: drag the angle', () => page.evaluate(async () => { for (let i = 0; i < 40; i++) { CropEditor.setAngle(i / 10, { flash: true }); await new Promise(requestAnimationFrame); } }));
    await step('crop: cancel, back to the photo', () => page.evaluate(() => { app.cancelCrop(); }), () => !app.cropState.active);

    // Adjust
    await step('adjust: opens', () => page.evaluate(() => { Modes.go('adjust'); }), 'adjust', { settle: 800 });
    const slide = async (sel, name) => {
        const b = await page.evaluate((s) => { const e = document.querySelector(s); if (!e) return null; const d = e.closest('details'); if (d) d.open = true; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; }, sel);
        if (!b) { console.log(`  (no ${sel})`); return; }
        const was = await page.evaluate((s) => document.querySelector(s).value, sel);
        await step(name, async () => { const y = b.y + b.h / 2; await page.mouse.move(b.x + b.w / 2, y); await page.mouse.down(); for (let i = 0; i < 40; i++) { await page.mouse.move(b.x + b.w / 2 + i * b.w / 100, y); await page.waitForTimeout(10); } await page.mouse.up(); });
        if (await page.evaluate((s) => document.querySelector(s).value, sel) === was) console.log(`  (${sel} never moved: the time above means nothing)`);
    };
    for (const k of ['exposure', 'saturation', 'sharpen']) await slide('#adj-' + k, `adjust: drag ${k}`);
    await step('adjust: undo', key('Control+z'));
    await step('adjust: next photo', () => page.evaluate(() => { window.__was = Adjust.file; Modes.stepBy(1); }), () => Adjust.ready && Adjust.file !== window.__was, { settle: 800 });
    await step('adjust: back to Photos', () => page.evaluate(() => { Modes.go('photos'); }), 'photos', { settle: 800 });

    // Paint
    await step('paint: opens', () => page.evaluate(() => { Modes.go('paint'); }), 'paint', { settle: 800 });
    await page.evaluate(() => { PaintEditor.setTool('brush'); });
    const stroke = async (dy) => { await page.mouse.move(cx - 200, cy + dy); await page.mouse.down(); for (let i = 0; i < 60; i++) { await page.mouse.move(cx - 200 + i * 6, cy + dy + 60 * Math.sin(i / 8)); await page.waitForTimeout(8); } await page.mouse.up(); };
    await step('paint: a brush stroke', () => stroke(0));
    await step('paint: a second stroke', () => stroke(80));
    await step('paint: undo', key('Control+z'));
    await step('paint: redo', key('Control+Shift+z'));
    await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
    await page.keyboard.press('Control+z'); await page.waitForTimeout(200);
    await step('paint: back to Photos', () => page.evaluate(() => { Modes.go('photos'); }), 'photos', { settle: 800 });

    await step('back to the grid', key('g'), 'grid');
    if (await page.evaluate(() => app.viewMode !== 'grid')) await step('back to the grid (button)', () => page.evaluate(() => app.setView('grid')), 'grid');

    // Export 8 photos
    await step('export 8 photos, turned', () => page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const d = await root.getDirectoryHandle('feel-out', { create: true });
        const fs = app.viewFiles().slice(0, 8);
        Edits.set(fs.map(file => ({ file, edit: { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } } })), 'turn');
        await app.exportCopies(fs, { dir: d, where: 'a folder', maxEdge: 0 });
        await root.removeEntry('feel-out', { recursive: true });
    }));

    // Memory: looked at 40 photos, in and out of Adjust and Paint, and home
    if (wanted('memory')) {
        const mem = async () => { await page.evaluate(() => { if (window.gc) { gc(); gc(); } }); await page.waitForTimeout(500); const m = await cdp.send('Performance.enable').then(() => cdp.send('Performance.getMetrics')); const v = Object.fromEntries(m.metrics.map(x => [x.name, x.value])); let rss = 0; for (const p of fs.readdirSync('/proc').filter(x => /^\d+$/.test(x))) { try { const c = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8'); if (c.includes(profileDir) || (c.includes('--type=') && c.includes('chrom'))) rss += +(/VmRSS:\s+(\d+)/.exec(fs.readFileSync(`/proc/${p}/status`, 'utf8')) || [0, 0])[1]; } catch (e) { /* gone */ } } return { heap: v.JSHeapUsedSize / 1e6, nodes: v.Nodes, listeners: v.JSEventListeners, rss: rss / 1e3 }; };
        const a = await mem();
        for (let r = 0; r < 4; r++) {
            await page.evaluate((r) => { app.openSingle(app.viewFiles()[3 + r * 10]); }, r);
            for (let i = 0; i < 10; i++) { await page.keyboard.press('ArrowRight'); await page.waitForTimeout(150); }
            await page.evaluate(async () => { const until = async (f) => { for (let i = 0; i < 400 && !f(); i++) await new Promise(q => setTimeout(q, 25)); }; await Modes.go('adjust'); await until(() => Adjust.ready); await Modes.go('photos'); await until(__meter.is.photos); await Modes.go('paint'); await until(() => PaintEditor.ready); await Modes.go('photos'); await until(__meter.is.photos); app.setView('grid'); });
            await page.waitForTimeout(400);
        }
        const b = await mem();
        put('memory: after 40 photos, 4 × Adjust and Paint', { a, b, text: `heap ${Math.round(a.heap)} → ${Math.round(b.heap)} MB, elements ${a.nodes} → ${b.nodes}, listeners ${a.listeners} → ${b.listeners}, processes ${Math.round(a.rss)} → ${Math.round(b.rss)} MB` });
    }
    if (errors.length) console.log('  ERRORS: ' + [...new Set(errors)].join(' | '));
    await context.close();
    return out;
}

async function main() {
    const server = createServer();
    await new Promise(r => server.listen(PORT, r));
    const all = {};
    try {
        for (const which of ['small', 'big']) {
            if (process.env.ONLY && process.env.ONLY !== which) continue;
            const runs = [];
            for (let i = 0; i < RUNS; i++) {
                const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-feel-profile-'));
                try {
                    console.log(`\n== ${which} (${N[which]} photos), cold${RUNS > 1 ? `, run ${i + 1}` : ''} ==`);
                    runs.push(await round(which, profileDir));
                    if (process.env.WARM) { console.log(`\n== ${which}, warm ==`); all[which + ' warm'] = await round(which, profileDir); }
                } finally { fs.rmSync(profileDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
            }
            const mid = (k, f) => { const v = runs.map(r => r[k] && r[k][f]).filter(x => typeof x === 'number').sort((a, b) => a - b); return v[v.length >> 1]; };
            all[which] = Object.fromEntries(Object.keys(runs[0]).map(k => [k, { ...runs[0][k], ...(runs[0][k].text ? {} : { shown: mid(k, 'shown'), worst: mid(k, 'worst'), busy: mid(k, 'busy') }) }]));
            if (RUNS > 1) { console.log(`\n== ${which}, the median of ${RUNS} ==`); for (const [k, r] of Object.entries(all[which])) if (!r.text) console.log(`  ${k.padEnd(46)} ${String(Math.round(r.shown)).padStart(6)} ms   stuck ${String(Math.round(r.worst)).padStart(4)} ms   busy ${String(Math.round(r.busy)).padStart(5)} ms`); }
        }
    } finally { server.close(); }
    if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify(all, null, 1));
}

main().catch(e => { console.error(e); process.exit(1); });
