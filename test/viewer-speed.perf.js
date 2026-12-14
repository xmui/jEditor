// Times the photo view in the web page: how long each photo takes to go
// from its thumbnail to full quality, browsing a folder of camera-sized
// JPEGs the way people do (a steady step, a quick run of presses, going
// back, a jump far away). Not part of npm test: run it by hand before and
// after a change to the viewer's loading (under xvfb-run -a on Linux).
//
//   node test/viewer-speed.perf.js            cold (nothing cached), then warm
//   LATENCY=60 node test/viewer-speed.perf.js each file read waits 60 ms first,
//                                             as on a network drive
//   N=48 node test/viewer-speed.perf.js       how many photos (default 40)
//   EARLY=1 node test/viewer-speed.perf.js   browse straight away, while the
//                                             folder's thumbnails are still made
//   NOSCALE=1 node test/viewer-speed.perf.js  big JPEGs decoded in full, as
//                                             where the browser can't decode
//                                             them scaled (no ImageDecoder)
//
// The folder is made once in the system's temp folder (PHOTOS=… puts it
// elsewhere): 24-megapixel JPEGs, a few made and the rest hard links under
// their own names, and every fifth one a small JPEG shown as it is.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright-core');
const { createServer } = require('../scripts/serve.js');
const { launchOptions, QUIET_FIRST_OPEN } = require('./page-helpers');

const N = +(process.env.N || 40);
const BASE = process.env.PHOTOS || path.join(os.tmpdir(), 'jeditor-viewer-speed');
const FOLDER = path.join(BASE, `folder-${N}`);
const VIEW = { width: 1440, height: 900 };

function makePhotos() {
    if (fs.existsSync(path.join(FOLDER, '.done'))) return;
    fs.mkdirSync(FOLDER, { recursive: true });
    const py = `
import io, os, sys
import numpy as np
from PIL import Image
out, n = sys.argv[1], int(sys.argv[2])
rng = np.random.default_rng(1)
def photo(w, h, k):
    x = np.linspace(0, 1, w, dtype=np.float32)[None, :]
    y = np.linspace(0, 1, h, dtype=np.float32)[:, None]
    r = (80 + 120 * x + 40 * np.sin(y * 6 + k)) + rng.normal(0, 9, (h, w))
    g = (60 + 100 * y + 50 * np.cos(x * 5 + k)) + rng.normal(0, 9, (h, w))
    b = (90 + 80 * (1 - x) * y + 30 * k % 60) + rng.normal(0, 9, (h, w))
    return Image.fromarray(np.clip(np.stack([r, g, b], -1), 0, 255).astype(np.uint8))
keep = out.rstrip('/') + '-seeds'
os.makedirs(keep, exist_ok=True)
seeds = [os.path.join(keep, 'seed%d.jpg' % k) for k in range(4)]
for k, s in enumerate(seeds):
    photo(6000, 4000, k).save(s, 'JPEG', quality=90)
small = os.path.join(keep, 'small.jpg')
photo(1800, 1200, 9).save(small, 'JPEG', quality=88)
for i in range(n):
    src = small if i % 5 == 4 else seeds[i % 4]
    os.link(src, os.path.join(out, 'IMG_%04d.jpg' % (i + 1)))
open(os.path.join(out, '.done'), 'w').close()
`;
    execFileSync(process.env.PYTHON || 'python3', ['-c', py, FOLDER, String(N)], { stdio: 'inherit' });
}

// The folder dropped onto the page (Chromium's own drag and drop, over the
// DevTools protocol): a real folder handle, reading the disk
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
    await page.evaluate(() => window.__dropped);
}

// In the page: open the folder, then browse it, timing each photo from the
// moment it's asked for to the moment it's on screen at full quality
async function browse(page, latency) {
    return page.evaluate(async ({ latency, verbose, early }) => {
        const sleep = (ms) => new Promise(r => setTimeout(r, ms));
        if (latency) {
            // A network drive: each read of a file waits first
            const get = FileSystemFileHandle.prototype.getFile;
            FileSystemFileHandle.prototype.getFile = async function () { await sleep(latency); return get.call(this); };
        }
        window.showDirectoryPicker = async () => window.__folder;
        await app.browseFolder();
        while (app.files.length === 0) await sleep(50);
        if (!early) {
            while (app.files.some(f => !f.thumbnailUrl)) await sleep(50);
            await sleep(300);
        }
        const view = () => app.viewFiles();
        if (verbose) {
            const gp = app.generatePreview.bind(app);
            app.generatePreview = async (d, e) => { const t = performance.now(); const r = await gp(d, e); console.log(`  preview made ${Math.round(performance.now() - t)} ms`); return r; };
        }
        const lines = [];
        if (verbose) for (const m of ['setCurrent', 'pumpPreviews', 'loadFile', 'updateActiveThumbnail', 'updateFileCount']) {
            const f = app[m].bind(app);
            app[m] = (...a) => { const t = performance.now(); const r = f(...a); const d = performance.now() - t; if (d > 15) lines.push(`View: (${m} took ${Math.round(d)} ms)`); return r; };
        }
        const log = app.log.bind(app);
        app.log = (m) => { if (String(m).startsWith('View:')) lines.push(m); return log(m); };
        const cached = { preview: app.files.filter(f => f._preview).length, decoded: app.files.filter(f => f._decodedEl).length, full: app.files.filter(f => f.fullImageUrl).length };
        // Each photo put on screen at full quality, and when
        const swaps = [];
        const swap = app.swapDisplay.bind(app);
        app.swapDisplay = (el, kind, file) => {
            if (kind === 'full' && file) swaps.push({ file, t: performance.now() });
            return swap(el, kind, file);
        };
        const results = [];
        const fullSince = (file, t0) => swaps.find(s => s.file === file && s.t >= t0);
        const waitFull = async (file, t0, max = 15000) => {
            while (!fullSince(file, t0) && performance.now() - t0 < max) await sleep(5);
            const s = fullSince(file, t0);
            return s ? s.t - t0 : Infinity;
        };
        const ask = (what, fn) => {
            if (verbose) { const t = performance.now(); void document.body.offsetWidth; const d = performance.now() - t; if (d > 15) lines.push(`View: (layout before ${what} took ${Math.round(d)} ms)`); }
            const t0 = performance.now();
            fn();
            return { what, file: app.currentFile, t0 };
        };
        const time = async (r) => {
            const ms = await waitFull(r.file, r.t0);
            results.push({ what: r.what, name: r.file.name, ms: Math.round(ms) });
            return ms;
        };
        // 1. The first photo
        await time(ask('open', () => app.openSingle(view()[0])));
        // 2. A steady step: look for 700 ms, then the next
        for (let k = 0; k < 12; k++) {
            await sleep(700);
            await time(ask('step', () => app.navigate(1)));
        }
        // 3. A quick run: eight presses 90 ms apart, then wait for the last
        let last;
        for (let k = 0; k < 8; k++) { last = ask('run', () => app.navigate(1)); await sleep(90); }
        await time({ ...last, what: 'run (landed)' });
        // 3b. An arrow held down: key repeat, 30 a second, for 20 photos
        for (let k = 0; k < 20; k++) { last = ask('held', () => app.navigate(1)); await sleep(33); }
        await time({ ...last, what: 'held (landed)' });
        // ...and a step on from there
        await sleep(700);
        await time(ask('step', () => app.navigate(1)));
        // 4. Back a few, steadily
        for (let k = 0; k < 3; k++) {
            await sleep(700);
            await time(ask('back', () => app.navigate(-1)));
        }
        // 5. A jump far away, then a step on from it
        await sleep(700);
        const far = view()[Math.floor(view().length * 0.75)];
        await time(ask('jump', () => app.openSingle(far)));
        await sleep(700);
        await time(ask('step', () => app.navigate(1)));
        cached.thumbsLeft = app.files.filter(f => !f.thumbnailUrl).length;
        return { results, cached, lines };
    }, { latency, verbose: !!process.env.VERBOSE, early: !!process.env.EARLY });
}

function summary(rs) {
    const ms = rs.map(r => r.ms).sort((a, b) => a - b);
    const q = (p) => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))];
    const slow = rs.filter(r => r.ms > 250).length;
    return `median ${q(0.5)} ms, 90% ${q(0.9)} ms, worst ${ms[ms.length - 1]} ms, ${slow} of ${rs.length} over 250 ms`;
}

async function main() {
    makePhotos();
    const server = createServer();
    await new Promise(r => server.listen(39533, r));
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-viewer-profile-'));
    const latency = +(process.env.LATENCY || 0);
    const all = {};
    try {
        for (const pass of ['cold', 'warm']) {
            const opts = launchOptions();
            const context = await chromium.launchPersistentContext(profile, {
                executablePath: opts.executablePath, args: opts.args, channel: opts.channel, viewport: VIEW
            });
            const page = context.pages()[0] || await context.newPage();
            page.on('pageerror', e => console.log('  PAGEERROR', e.message));
            if (process.env.VERBOSE) page.on('console', m => console.log('  ' + m.text()));
            await page.addInitScript(QUIET_FIRST_OPEN);
            if (process.env.NOSCALE) {
                // The image workers without ImageDecoder: every big JPEG decoded in full
                await page.addInitScript(() => {
                    const W = window.Worker;
                    window.Worker = function (url, opts) {
                        const shim = URL.createObjectURL(new Blob([`self.ImageDecoder = undefined; importScripts(${JSON.stringify(String(url))});`], { type: 'text/javascript' }));
                        return new W(shim, opts);
                    };
                    window.Worker.prototype = W.prototype;
                });
            }
            await page.goto('http://localhost:39533/', { waitUntil: 'networkidle' });
            await page.waitForFunction(() => typeof app !== 'undefined' && app.elements && app.elements.gridView);
            await dropFolder(page, await context.newCDPSession(page), FOLDER);
            const { results: rs, cached, lines } = await browse(page, latency);
            if (process.env.VERBOSE) {
                console.log('  cached after opening:', JSON.stringify(cached));
                for (const l of lines) console.log('  log: ' + l);
            }
            all[pass] = rs;
            console.log(`\n${pass}${latency ? ` (each read waits ${latency} ms)` : ''}: ${summary(rs)}`);
            for (const r of rs) console.log(`  ${r.what.padEnd(13)} ${r.name.padEnd(14)} ${String(r.ms).padStart(6)} ms`);
            await context.close();
        }
    } finally {
        server.close();
        fs.rmSync(profile, { recursive: true, force: true });
    }
    if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify(all, null, 1));
}

main().catch(e => { console.error(e); process.exit(1); });
