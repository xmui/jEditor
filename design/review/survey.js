// The consistency survey: opens every surface in surfaces.js in light and
// dark, takes a picture of each, and counts every button height, corner
// radius, text size, gap, color, shadow and icon style in use. For the
// before and after of the design work, and to grow into a test.
//
//   node design/review/survey.js out/            everything
//   node design/review/survey.js out/ Adjust     one area, or part of a name
//   SCALE=2 node design/review/survey.js out/    pictures at twice the pixels
//   TWEAK=try.js node design/review/survey.js …  runs try.js in the page first, to try a change
//   SURFACES=my.js …                             another list of surfaces
//
// Writes out/shots/<n>-<light|dark>.png, out/survey.json and out/survey.md.
// The app it opens is the page with a pretend Windows app behind it, the
// one test/native.test.js uses. Inter stands in for Segoe UI.
const path = require('path'), fs = require('fs');
const REPO = path.resolve(__dirname, '../..');
const { chromium } = require(REPO + '/node_modules/playwright-core');
const { launchOptions } = require(REPO + '/test/page-helpers.js');
const { createServer } = require(REPO + '/scripts/serve.js');
const surfaces = require(process.env.SURFACES || './surfaces.js');
const TWEAK = process.env.TWEAK ? fs.readFileSync(process.env.TWEAK, 'utf8') : '';
const [OUT = 'design/review/out', only = ''] = process.argv.slice(2);
const SCALE = Number(process.env.SCALE || 1), WORKERS = Number(process.env.WORKERS || 5);
const PH = process.env.PHOTOS || path.join(REPO, 'design/themes/photos');

// The pretend app, from the native tests, so there's one of it
const src = fs.readFileSync(REPO + '/test/native.test.js', 'utf8');
const FAKE = eval(src.slice(src.indexOf('const FAKE_NATIVE = `') + 20, src.indexOf('\n`;', src.indexOf('const FAKE_NATIVE = `')) + 2));
const names = ['Forest', 'Fjord', 'Canyon', 'Pass', 'Storm', 'Pug', 'Camp', 'Falls', 'Valley', 'River', 'Alley', 'Cliffs', 'Jellyfish', 'Strawberries', 'Lake', 'Sunset', 'Greenwood', 'Peaks', 'Cafe'];

// Runs in the page: what's on screen inside `sel`
const measure = (sel) => {
    const out = { controls: [], text: [], radii: [], shadows: [], colors: [], gaps: [], icons: [], contrast: [] };
    const roots = [...document.querySelectorAll(sel)].filter(r => r.getClientRects().length && getComputedStyle(r).visibility !== 'hidden');
    const rgb = (c) => { const m = c.match(/^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/); return m ? [+m[1], +m[2], +m[3], m[4] === undefined ? 1 : +m[4]] : null; };
    const hex = (c) => { const v = rgb(c); return !v ? c.slice(0, 40) : v[3] === 0 ? '' : '#' + v.slice(0, 3).map(n => Math.round(n).toString(16).padStart(2, '0')).join('') + (v[3] < 1 ? `/${Math.round(v[3] * 100)}` : ''); };
    const lum = (v) => { const f = v.slice(0, 3).map(n => { n /= 255; return n <= .03928 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; }); return .2126 * f[0] + .7152 * f[1] + .0722 * f[2]; };
    const say = (el) => (el.id ? '#' + el.id : '.' + String(el.className.baseVal ?? el.className).split(' ')[0]) + ' ' + (el.innerText || el.title || el.getAttribute('aria-label') || '').trim().split('\n')[0].slice(0, 28);
    const seen = new Set();
    for (const root of roots) for (const el of [root, ...root.querySelectorAll('*')]) {
        if (seen.has(el)) continue; seen.add(el);
        const cs = getComputedStyle(el), r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || cs.visibility === 'hidden' || +cs.opacity === 0 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue;
        if (el.closest('details:not([open])') && !el.closest('summary')) continue;
        if (el.tagName === 'svg') {
            const d = [...el.querySelectorAll('path, line, circle, rect, polyline, polygon')];
            const st = d.find(x => getComputedStyle(x).stroke !== 'none');
            const vb = (el.getAttribute('viewBox') || '').split(' ')[2] || r.width;
            const sw = st ? getComputedStyle(st).strokeWidth : '0';
            // (a stroke worked out with calc() isn't resolved for us)
            let px = parseFloat(sw);
            if (isNaN(px)) { const t = document.createElement('i'); t.style.cssText = `position:fixed;display:block;width:${sw}`; document.body.append(t); px = parseFloat(getComputedStyle(t).width); t.remove(); }
            const w = px * r.width / vb;
            out.icons.push(`${Math.round(r.width)}px ${st ? w.toFixed(1) + ' line' : 'filled'}`);
            continue;
        }
        if (el.closest('svg')) continue;
        const bg = hex(cs.backgroundColor), line = parseFloat(cs.borderTopWidth) > 0 ? hex(cs.borderTopColor) : '';
        const boxed = bg || line || cs.boxShadow !== 'none' || cs.backgroundImage !== 'none';
        if (el.matches('button, select, [role=button], input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]):not([type=hidden])') && !el.closest('.paint-palette, .accent-swatches, .theme-gallery')) {
            const words = (el.innerText || el.value || '').trim();
            const kind = el.matches('select') ? 'select' : el.matches('input') ? 'field' : words ? 'button' : 'icon button';
            const v = rgb(cs.backgroundColor), strong = v && v[3] > .9 && Math.max(...v.slice(0, 3)) - Math.min(...v.slice(0, 3)) > 60;
            const look = strong ? 'solid color' : bg && line ? 'fill and line' : bg ? 'fill' : line ? 'line' : 'bare';
            if (!el.matches('[role^=menuitem], .grid-item')) out.controls.push({ kind, h: Math.round(r.height), w: Math.round(r.width), radius: Math.min(Math.round(parseFloat(cs.borderTopLeftRadius)) || 0, Math.round(r.height / 2)), look, font: cs.fontSize + '/' + cs.fontWeight, what: say(el) });
        }
        if (boxed && r.width > 6) {
            const rad = parseFloat(cs.borderTopLeftRadius) || 0;
            out.radii.push(rad >= Math.min(r.width, r.height) / 2 - 1 && rad > 0 ? 'pill' : Math.round(rad) + 'px');
        }
        if (cs.boxShadow !== 'none') out.shadows.push(cs.boxShadow);
        if (bg) out.colors.push(bg); if (line) out.colors.push(line);
        if (/flex|grid/.test(cs.display) && el.children.length > 1 && cs.columnGap !== 'normal') out.gaps.push(cs.columnGap);
        for (const p of ['paddingTop', 'paddingLeft']) if (parseFloat(cs[p])) out.gaps.push(cs[p]);
        if ([...el.childNodes].some(n => n.nodeType === 3 && n.nodeValue.trim())) {
            out.text.push(`${parseFloat(cs.fontSize)}px/${cs.fontWeight}`);
            out.colors.push(hex(cs.color));
            // Contrast, only over a solid background (glass is judged by eye)
            let a = el, b = null; while (a) { const v = rgb(getComputedStyle(a).backgroundColor); if (v && v[3] > 0) { b = v[3] >= .98 ? v : null; break; } a = a.parentElement; }
            const f = rgb(cs.color);
            if (b && f && !el.closest('[disabled], [aria-disabled=true]')) {
                const fg = f.slice(0, 3).map((n, i) => n * f[3] + b[i] * (1 - f[3])), [x, y] = [lum(fg), lum(b)], c = (Math.max(x, y) + .05) / (Math.min(x, y) + .05);
                if (c < 4.5) out.contrast.push(`${c.toFixed(1)} ${say(el)}`);
            }
        }
    }
    out.shown = roots.length > 0;
    return out;
};

(async () => {
    fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true });
    const server = createServer(); await new Promise(r => server.listen(0, r));
    const base = `http://localhost:${server.address().port}`;
    const files = fs.readdirSync(PH).filter(f => /\.jpe?g$/.test(f)).slice(0, 19);
    const photos = files.map(f => fs.readFileSync(path.join(PH, f)).toString('base64'));
    const list = surfaces.map((s, i) => ({ n: String(i + 1).padStart(3, '0'), area: s[0], name: s[1], start: s[2], setup: s[3], sel: s[4], o: s[5] || {} }))
        .filter(s => !only || s.area === only || `${s.area} ${s.name}`.includes(only));
    const queue = list.filter(s => !s.o.na), browser = await chromium.launch(launchOptions());
    const worker = async () => {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: SCALE, colorScheme: 'light' });
        await ctx.addInitScript(FAKE);
        await ctx.addInitScript(() => {
            const n = window.JEditorNative;
            n.features = n.features.concat(['menuBar', 'systemFonts', 'appReset', 'themes', 'dragOut']);
            for (const k of ['titleBar', 'windowAction', 'permissionsSeen', 'setMenus']) if (k !== 'setMenus' && !n[k]) n[k] = () => { };
            // Opening a project by its path: what the app does, by way of the folder picker
            n.openPath = async (p) => { const h = await n.folderHandle(p); window.showDirectoryPicker = async () => h; app.browseFolder(); return true; };
            window.__drives = [{ path: 'C:\\', name: 'Local disk (C:)', kind: 'disk', total: 1e12, free: 5e11 }, { path: 'E:\\', name: 'USB drive (E:)', kind: 'usb', total: 64e9, free: 41e9 }];
            window.__burners = [{ id: 'b1', name: 'HL-DT-ST DVDRAM', drive: 'F:\\', media: 'DVD-R', blank: true, open: false, rewritable: false, free: 4.7e9, canWrite: true }];
            document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = ':root { --font-ui: "Inter" !important; } body { font-family: "Inter"; }'; document.head.append(s); });
        });
        const page = await ctx.newPage();
        page.setDefaultTimeout(8000);
        await page.goto(base + '/index.html');
        await page.evaluate(async ({ photos, names }) => {
            const root = await navigator.storage.getDirectory(), disk = await root.getDirectoryHandle('disk', { create: true });
            const put = async (dir, name, b64) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(Uint8Array.from(atob(b64), c => c.charCodeAt(0))); await w.close(); };
            const trip = await disk.getDirectoryHandle('Summer trip', { create: true }), coast = await trip.getDirectoryHandle('Coast', { create: true });
            for (let i = 0; i < photos.length; i++) await put(i < 15 ? trip : coast, `${String(i + 1).padStart(2, '0')} ${names[i]}.jpg`, photos[i]);
            for (const [d, n] of [['Family', 5], ['Scans 1998', 4], ['Empty', 0]]) { const h = await disk.getDirectoryHandle(d, { create: true }); for (let i = 0; i < n; i++) await put(h, `img${i}.jpg`, photos[(i * 3 + d.length) % photos.length]); }
        }, { photos, names });
        for (let s; (s = queue.shift());) {
            s.errors = []; const err = (e) => s.errors.push(e.message); page.on('pageerror', err);
            try {
                await page.evaluate(async (first) => {
                    localStorage.clear();
                    // (edits kept by the surface before)
                    try { await (await navigator.storage.getDirectory()).removeEntry('appdata', { recursive: true }); } catch (e) { /* none, or in use */ }
                    if (!first) {
                        localStorage.setItem('jeditor.whatsNewSeen', '9.9.9');
                        localStorage.setItem('jeditor.firstOpen', JSON.stringify({ asked: true, ask: false, askSaving: false }));
                        localStorage.setItem('jeditor.tour', JSON.stringify({ offered: true }));
                    }
                }, s.start === 'first');
                await page.goto(base + '/index.html');
                await page.waitForFunction(() => typeof app !== 'undefined' && app.elements);
                if (s.start === 'grid' || s.start === 'photo') await page.evaluate(async (photo) => {
                    Places.set(Places.KEY_DIR, 'D:\\Orders'); await Places.refresh();
                    await Places.open('D:\\Orders\\Summer trip');
                    for (let i = 0; i < 100 && (!app.files || !app.files.length || app.files.some(f => !f.thumbnailUrl)); i++) await new Promise(r => setTimeout(r, 50));
                    if (photo) app.openSingle(app.files[1]); else app.setView('grid');
                    await new Promise(r => setTimeout(r, 500));
                    app.clearSelection();
                }, s.start === 'photo');
                await page.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
                await page.mouse.move(640, 798);
                await page.evaluate(`(async () => { ${s.setup} })()`);
                if (s.o.hover) { await page.hover(s.o.hover); await page.waitForTimeout(700); }
                await page.waitForTimeout(s.o.wait || 700);
                if (TWEAK) { await page.evaluate(`(async () => { ${TWEAK} })()`); await page.waitForTimeout(300); }
                // (no fades: a color measured half way to the next theme's is neither)
                await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' });
                for (const theme of ['light', 'dark']) {
                    await page.evaluate((t) => { app.uiPrefs.theme = t; app.applyAppearance(); }, theme);
                    await page.waitForTimeout(350);
                    s[theme] = await page.evaluate(measure, s.sel);
                    await page.screenshot({ path: path.join(OUT, 'shots', `${s.n}-${theme}.png`) });
                }
            } catch (e) { s.error = e.message.split('\n')[0]; }
            page.off('pageerror', err);
        }
        await ctx.close();
    };
    await Promise.all(Array.from({ length: Math.min(WORKERS, queue.length) }, worker));
    await browser.close(); server.close();
    // Counted: how many of each, and on how many surfaces
    const tally = (pick, theme = 'light') => {
        const m = new Map();
        for (const s of list) if (s[theme]) for (const v of pick(s[theme])) { const e = m.get(v) || { n: 0, on: new Set() }; e.n++; e.on.add(s.name); m.set(v, e); }
        return [...m].map(([v, e]) => ({ value: v, count: e.n, surfaces: e.on.size, where: [...e.on].slice(0, 4) })).sort((a, b) => b.count - a.count);
    };
    const T = {
        'Heights, buttons with words': tally(m => m.controls.filter(c => c.kind === 'button').map(c => c.h)),
        'Heights, icon buttons': tally(m => m.controls.filter(c => c.kind === 'icon button').map(c => c.h)),
        'Heights, fields and lists': tally(m => m.controls.filter(c => /field|select/.test(c.kind)).map(c => c.h)),
        'Button looks': tally(m => m.controls.map(c => `${c.kind}: ${c.look}, corner ${c.radius >= c.h / 2 - 1 ? 'pill' : c.radius}`)),
        'Text in buttons': tally(m => m.controls.filter(c => c.kind === 'button').map(c => c.font)),
        'Text sizes and weights': tally(m => m.text), 'Corner radii': tally(m => m.radii), 'Spacing': tally(m => m.gaps),
        'Shadows, light': tally(m => m.shadows), 'Colors, light': tally(m => m.colors.filter(Boolean)), 'Colors, dark': tally(m => m.colors.filter(Boolean), 'dark'),
        'Icons': tally(m => m.icons), 'Low contrast, light': tally(m => m.contrast), 'Low contrast, dark': tally(m => m.contrast, 'dark')
    };
    fs.writeFileSync(path.join(OUT, 'survey.json'), JSON.stringify({ list, tallies: T }, null, 1));
    let md = '# Survey\n\n| # | Area | Surface | Light | Dark |\n|---|---|---|---|---|\n';
    for (const s of list) md += `| ${s.n} | ${s.area} | ${s.name} | ${s.o.na || s.error || (s.light?.shown ? '✓' : 'not on screen')} | ${s.o.na ? '' : s.dark?.shown ? '✓' : '—'} |\n`;
    for (const [k, rows] of Object.entries(T)) md += `\n## ${k}: ${rows.length} different\n\n${rows.slice(0, 40).map(r => `- ${r.value} × ${r.count} (${r.surfaces}: ${r.where.join('; ')})`).join('\n')}\n`;
    fs.writeFileSync(path.join(OUT, 'survey.md'), md);
    for (const s of list) if (!s.o.na && (s.error || !s.light?.shown || s.errors.length)) console.log(s.n, s.area, s.name, '|', s.error || (s.light?.shown ? '' : 'NOT SHOWN'), s.errors.slice(0, 2).join('; '));
    for (const [k, rows] of Object.entries(T)) console.log(`${k}: ${rows.length}`);
})();
