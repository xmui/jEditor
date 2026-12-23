#!/usr/bin/env node
// jEditor test suite: boots the real app in headless Chromium and exercises
// sorting, selection identity, EXIF-based lossless rotation, the bulk-rotate
// race regression, and the standalone (file://) build.
//
// Requires a Chromium-based browser. Resolution order:
//   1. CHROME_PATH env var
//   2. Known local Chromium paths
//   3. Installed Google Chrome (playwright channel)

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright-core');
const { createServer } = require('../scripts/serve.js');
const { launchOptions, PAGE_HELPERS, newPage, floatingBoxes, overTopBar } = require('./page-helpers.js');

const ROOT = path.join(__dirname, '..');

let passed = 0, failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok    ${name}`); }
    else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

// Synthetic scans with known answers, for the photo finder (scenes.js)
const PHOTO_SCENES = fs.readFileSync(path.join(__dirname, 'scenes.js'), 'utf8');

(async () => {
    // ---- 0. PWA static checks: manifest, icons, service worker assets ----
    console.log('PWA manifest & assets');
    {
        const APP = path.join(ROOT, 'app');
        const pngSize = (p) => {
            const b = fs.readFileSync(p);
            return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
        };
        const manifest = JSON.parse(fs.readFileSync(path.join(APP, 'manifest.json'), 'utf8'));
        check('manifest is installable (standalone + start_url + id)',
            manifest.display === 'standalone' && manifest.start_url === './' && manifest.id === './');

        let iconsOk = true, iconDetail = [];
        for (const icon of manifest.icons) {
            const p = path.join(APP, icon.src);
            const ok = fs.existsSync(p) && pngSize(p) === icon.sizes;
            if (!ok) iconsOk = false;
            iconDetail.push(`${icon.src}=${fs.existsSync(p) ? pngSize(p) : 'MISSING'} (declared ${icon.sizes})`);
        }
        check('manifest icons exist with truthful sizes', iconsOk, iconDetail.join('; '));
        check('has a maskable icon', manifest.icons.some(i => (i.purpose || '').includes('maskable')));

        // Every asset the service worker precaches must actually exist,
        // otherwise cache.addAll rejects and the PWA never works offline
        const sw = fs.readFileSync(path.join(APP, 'sw.js'), 'utf8');
        const assets = [...sw.matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);
        const missing = assets.filter(a => a !== '' && !fs.existsSync(path.join(APP, a)));
        check('all service-worker precache assets exist', missing.length === 0, missing.join(', '));
        check('service worker cache version follows app version',
            sw.includes("importScripts('./version.js')") && sw.includes('APP_VERSION'));
    }

    // Build the standalone file first so we can test it too
    execSync('node scripts/build-standalone.js', { cwd: ROOT, stdio: 'inherit' });

    const server = createServer();
    await new Promise(r => server.listen(0, r));
    const baseUrl = `http://localhost:${server.address().port}`;

    const browser = await chromium.launch(launchOptions());

    // ---- 0b. Web app build (GitHub Pages): one self-contained page ----
    console.log('web app build');
    {
        const os = require('os');
        const http = require('http');
        const SITE = fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-site-'));
        execSync(`node scripts/build-standalone.js --site "${SITE}"`, { cwd: ROOT, stdio: 'pipe' });
        const index = fs.readFileSync(path.join(SITE, 'index.html'), 'utf8');
        check('site page has every script and style inlined', !/<script src=|<link rel="stylesheet"/.test(index) && index.includes('const Renamer'));
        const swSrc = fs.readFileSync(path.join(SITE, 'sw.js'), 'utf8');
        const precache = JSON.parse(swSrc.match(/const ASSETS = (\[[^]*?\]);/)[1]);
        const missing = precache.filter(a => a !== './' && !fs.existsSync(path.join(SITE, a)));
        check('site service worker precaches only files it has', missing.length === 0 && precache.includes('./index.html'), missing.join(', '));

        const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.png': 'image/png' };
        const siteServer = http.createServer((req, res) => {
            const p = decodeURIComponent(req.url.split('?')[0]);
            const f = path.join(SITE, p.endsWith('/') ? 'index.html' : p);
            fs.readFile(f, (e, d) => {
                if (e) { res.writeHead(404); return res.end(); }
                res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
                res.end(d);
            });
        });
        await new Promise(r => siteServer.listen(0, r));
        const { page, issues } = await newPage(browser, `http://localhost:${siteServer.address().port}/`);
        const r = await page.evaluate(async () => {
            const reg = await Promise.race([navigator.serviceWorker.ready, new Promise(res => setTimeout(() => res(null), 8000))]);
            let cached = [];
            if (reg) {
                for (let i = 0; i < 40 && !cached.length; i++) {
                    const keys = await caches.keys();
                    if (keys.length) cached = (await (await caches.open(keys[0])).keys()).map(q => new URL(q.url).pathname);
                    if (!cached.length) await new Promise(res => setTimeout(res, 100));
                }
            }
            return {
                loaded: typeof app !== 'undefined' && typeof CropEditor !== 'undefined' && typeof Renamer !== 'undefined' && typeof FolderCache !== 'undefined',
                title: document.getElementById('app-title').textContent,
                sw: !!reg, cachedIndex: cached.some(p => p.endsWith('/index.html'))
            };
        });
        check('site boots with no errors', issues.errors.length === 0 && issues.failedRequests.length === 0 && r.loaded,
            issues.errors.concat(issues.failedRequests).join('; '));
        check('site installs its service worker and caches the page', r.sw && r.cachedIndex, JSON.stringify(r));
        await page.close();
        siteServer.close();
        fs.rmSync(SITE, { recursive: true, force: true });
    }

    // ---- 1. Boot: served app loads clean ----
    console.log('boot (http)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        check('no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        check('no failed requests', issues.failedRequests.length === 0, issues.failedRequests.join('; '));
        check('crop editor + metadata modules loaded', await page.evaluate(() =>
            typeof CropEditor !== 'undefined' && typeof CropGeom !== 'undefined' && typeof ImageMeta !== 'undefined'));
        check('app initialized', await page.evaluate(() => typeof app !== 'undefined'));
        const web = await page.evaluate(() => {
            const shown = (el) => !!el && getComputedStyle(el).display !== 'none';
            return {
                host: Host.platform(),
                appOnly: ['btn-scan', 'btn-camera', 'sb-places', 'sb-card', 'start-places', 'upd-log', 'set-backdrop-row'].filter(id => shown(document.getElementById(id))),
                updates: app.settingsPages().includes('updates'),
                placeholders: /\{(files|computer|bin)\}/.test(document.body.innerHTML),
                trashTitle: document.getElementById('btn-trash').title
            };
        });
        check('in a browser: nothing the apps alone can do is shown', web.host === 'web' && web.appOnly.length === 0 && !web.updates, JSON.stringify(web));
        check('... and the words are filled in ("the trash in .jeditor")', !web.placeholders && /moves to the trash in \.jeditor/.test(web.trashTitle), web.trashTitle);

        const pkgVersion = require(path.join(ROOT, 'package.json')).version;
        const v = await page.evaluate(() => ({
            appVersion: typeof APP_VERSION !== 'undefined' ? APP_VERSION : null,
            title: document.getElementById('app-title')?.textContent || ''
        }));
        check('APP_VERSION matches package.json', v.appVersion === pkgVersion, `${v.appVersion} vs ${pkgVersion}`);
        check('version and build shown on start screen', v.title === `jEditor Web · ${pkgVersion}`, v.title);
        const get = await page.evaluate(async () => ({
            devices: [
                Start.device({ platform: 'Win32', userAgent: 'Mozilla/5.0 (Windows NT 10.0)' }),
                Start.device({ platform: 'MacIntel', userAgent: 'Macintosh', maxTouchPoints: 0 }),
                Start.device({ platform: 'MacIntel', userAgent: 'Macintosh', maxTouchPoints: 5 }),
                Start.device({ platform: 'iPhone', userAgent: 'iPhone OS 18' }),
                Start.device({ platform: 'Linux x86_64', userAgent: 'X11; Linux x86_64' }),
                Start.device({ platform: 'Linux armv8l', userAgent: 'Linux; Android 15' })
            ].join(),
            shown: !document.getElementById('start-get').classList.contains('hidden'),
            here: Start.device(),
            first: document.querySelector('#start-get .btn.primary')?.getAttribute('href') || '',
            others: document.querySelector('.start-get-others')?.textContent || '',
            mac: (() => { Start.renderGet('mac'); return [...document.querySelectorAll('#start-get .btn')].map(e => e.getAttribute('href') || e.dataset.copy); })(),
            ios: (() => { Start.renderGet('ios'); return document.querySelector('.start-get-head').textContent + ' | ' + !!document.querySelector('#start-get .btn.primary'); })(),
            android: await (async () => {
                Start.installPrompt = null;
                Start.renderGet('android');
                const without = document.querySelector('.start-get-head').textContent;
                // Chrome's install prompt, kept for the button
                const e = new Event('beforeinstallprompt');
                e.prompt = () => { window.prompted = true; };
                e.userChoice = Promise.resolve({ outcome: 'accepted' });
                Start.installPrompt = e;
                Start.renderGet('android');
                const button = document.querySelector('#start-get .btn.primary');
                const label = button ? button.textContent : '';
                if (button) button.click();
                await new Promise(r => setTimeout(r, 50));
                return { without, label, prompted: !!window.prompted, after: !!document.querySelector('#start-get .btn.primary') };
            })()
        }));
        check('the web version knows the computer it\'s on (an iPad is the Mac with touch)', get.devices === 'windows,mac,ios,ios,linux,android', get.devices);
        check('... and offers that app first, then the others', get.shown && get.here === 'linux' && get.first.endsWith(`/releases/latest/download/jEditor-${pkgVersion}-linux.AppImage`) && /Also for Windows and Mac/.test(get.others), JSON.stringify(get));
        check('... an Android phone gets Install jEditor (Chrome\'s prompt), or where to find it', /Add to Home screen \(or Install app\)/.test(get.android.without) && get.android.label === 'Install jEditor' && get.android.prompted && !get.android.after, JSON.stringify(get.android));
        check('... a Mac gets the .dmg and the Homebrew command; an iPhone or iPad gets Add to Home Screen', get.mac[0].endsWith(`jEditor-${pkgVersion}-mac.dmg`) && get.mac.some(t => /brew tap xmui\/jeditor/.test(t)) && /Add to Home Screen/.test(get.ios) && /false$/.test(get.ios), JSON.stringify([get.mac, get.ios]));
        await page.close();
    }

    // ---- 1b. What's New (changelog) ----
    console.log("what's new");
    {
        const { loadChangelog, notesFor } = require('../scripts/release-notes.js');
        const log = loadChangelog();
        const pkgVersion = require(path.join(ROOT, 'package.json')).version;
        check('changelog has an entry for this version, at the top', log[0] && log[0].version === pkgVersion,
            `top: ${log[0] && log[0].version}, package.json: ${pkgVersion} — add an entry to app/changelog.js`);
        const num = (v) => v.split('.').map(Number);
        const newer = (a, b) => { const x = num(a), y = num(b); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
        check('changelog is newest first, one entry per version', log.every((e, i) => i === 0 || newer(log[i - 1].version, e.version)));
        check('changelog entries have a date and items', log.every(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date) &&
            Array.isArray(e.items) && e.items.length && e.items.every(t => typeof t === 'string' && t.trim())));
        const notes = notesFor(pkgVersion, log);
        check('release notes come from the changelog', !!notes && notes.startsWith('- ' + log[0].items[0]));
        const made = notesFor('3.0.0', [
            { version: '3.0.0', items: ['three'] }, { version: '2.1.0', beta: true, items: ['two one'] },
            { version: '2.0.0', beta: true, items: ['two'] }, { version: '1.0.0', items: ['one'] }]);
        check('a release\'s notes take in the betas before it, never released, and stop at the last release',
            /^- three\n[^]*2\.1\.0 beta[^]*- two one[^]*2\.0\.0 beta[^]*- two\n$/.test(made) && !made.includes('- one'), made);

        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            out.startLink = document.getElementById('btn-whatsnew-start').textContent;
            document.getElementById('btn-whatsnew-start').click();
            // The newest set, 2.1's (highlights.js): on the web, without the
            // cards about what only the apps have (drives, discs); the keys
            // move along, See all is the list
            const sheet = document.querySelector('#highlights .hl-sheet');
            const key = (k) => sheet.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
            const dots = () => document.querySelectorAll('#highlights .hl-dots button');
            const acts = () => [...document.querySelectorAll('#highlights .hl-acts button')].map(x => x.textContent).join('|');
            out.set21 = Highlights.isOpen() && Highlights.set.version === '2.1' && !app.isWhatsNewOpen();
            out.web21 = Highlights.CARDS.map(c => c.art || 'more').join();
            out.cards21 = dots().length;
            const has = Host.has;
            Host.has = () => true;
            out.apps21 = Highlights.CARDS.map(c => c.art || 'more').join();
            // ...and each line there says what the apps do (Explorer or Finder, the drive)
            Highlights.go(0);
            out.appsDrag = sheet.textContent.includes('as files');
            Host.has = has;
            Highlights.go(0);
            out.webDrag = !sheet.textContent.includes('as files') && sheet.textContent.includes('to copy');
            key('ArrowRight'); key('ArrowRight');
            out.moved = Highlights.i === 2 && document.querySelector('#highlights .hl-dots [aria-selected="true"]') === dots()[2];
            key('ArrowLeft');
            out.back = Highlights.i === 1;
            // No folder open: nothing for Show me to light up
            out.noShow = !document.querySelector('#highlights [data-hl="show"]');
            // Show me's places are there to light up (the last that's always in the page)
            out.spots = Highlights.CARDS_21.filter(c => c.spot).map(c => !!document.querySelector(c.spot.target[c.spot.target.length - 1]) && typeof c.spot.text() === 'string');
            Highlights.go(1);
            out.keysShown = document.querySelectorAll('#highlights .hl-body kbd').length > 0 && !sheet.textContent.includes('{key');
            Highlights.go(Highlights.CARDS.length - 1);
            out.lastBtns = acts();
            // The last card's numbers are counted from the changelog's 2.1
            // lines, each of which says what it is (a line added later too)
            const counted = (v) => {
                const e = CHANGELOG.find(x => x.version === v);
                const n = (k) => e.kinds.filter(x => x === k).length;
                return [[...document.querySelectorAll('#highlights .hl-more li i')].map(x => +x.textContent).join(), [n('big'), n('polish')].join(),
                    e.kinds.every(k => ['card', 'big', 'polish'].includes(k)), e.items.every(t => typeof t === 'string'), e.items.length, n('big') + n('polish') + n('card')];
            };
            out.counts = counted('2.1.0');
            // 2.0's seven, as they were: the tour's card offers the tour
            Highlights.open(0, '2.0');
            out.cards20 = Highlights.set.version === '2.0' && dots().length === 7;
            Highlights.go(5);
            out.tourBtn = !!document.querySelector('#highlights [data-hl="tour"]');
            out.keysShown20 = document.querySelectorAll('#highlights .hl-body kbd').length > 0 && !sheet.textContent.includes('{key');
            Highlights.go(6);
            out.lastBtns20 = acts();
            out.counts20 = counted('2.0.0');
            key('Escape');
            out.escCloses = !Highlights.isOpen();
            // Opened again, it's the newest
            app.openWhatsNew();
            out.newestAgain = Highlights.set.version === '2.1';
            Highlights.go(Highlights.CARDS.length - 1);
            document.querySelector('#highlights [data-hl="all"]').click();
            out.open = app.isWhatsNewOpen() && !Highlights.isOpen();
            const secs = [...document.querySelectorAll('#whatsnew-list section')];
            out.sections = secs.length;
            out.firstIsCurrent = !!secs[0].querySelector('.wn-tag.current') && secs[0].textContent.includes(APP_VERSION);
            out.keys = document.querySelectorAll('#whatsnew-list kbd').length;
            out.noRawBackticks = !document.getElementById('whatsnew-list').textContent.includes('`');
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            out.closed = !app.isWhatsNewOpen();
            out.inMore = app.uiPrefs.placement.whatsnew === 'more' && !!app.headerButton('whatsnew');
            // Shown by itself once: 2.1's after 2.0.x, 2.0's after 1.x (and from 1.x straight to 2.1)
            out.first = [['1.51.0', '2.0.0'], ['2.0.0', '2.1.0'], [null, '2.0.0'], ['1.50.1', '1.51.0'], ['2.0.0', '2.0.1'], ['1.51.0', '2.0.1'],
                ['2.0.1', '2.1.0'], ['2.1.0', '2.1.1'], ['1.51.0', '2.1.0'], ['2.1.0', '2.2.0']].map(([a, b]) => Highlights.firstTime(a, b) || '-').join();
            // In a theme: the list, as before
            document.documentElement.dataset.skin = 'test';
            app.openWhatsNew();
            out.themeList = app.isWhatsNewOpen() && !Highlights.isOpen();
            app.toggleWhatsNew(false);
            delete document.documentElement.dataset.skin;
            // Show me: one stop of the tour, with Done and no "1 of 1"
            Tour.spot({ id: 'test', view: 'home', target: ['#btn-whatsnew-start'], side: 'above', title: 'Here', text: () => 'It is here.' });
            // The card fills once the place is ready (Tour.go waits for it)
            for (let t = 0; t < 60 && !document.querySelector('.tour-card .tour-foot'); t++) await new Promise(res => setTimeout(res, 50));
            const tc = document.querySelector('.tour-card');
            out.spot = Tour.running && !!tc && !tc.querySelector('.tour-step') && [...tc.querySelectorAll('.tour-foot button')].map(x => x.textContent).join() === 'Done';
            tc && tc.querySelector('.tour-foot [data-act="end"]').click();
            out.spotEnds = !Tour.running && !document.querySelector('.tour-card');
            return out;
        });
        // First visit: no notice. After an update: one notice, once.
        const notice = () => page.evaluate(async () => {
            await new Promise(res => setTimeout(res, 900));
            const t = document.querySelector('#toast-stack [data-key="whatsnew"]');
            return t ? t.textContent : null;
        });
        await page.evaluate(() => localStorage.removeItem('jeditor.seenVersion'));
        await page.reload({ waitUntil: 'networkidle' });
        const firstVisit = await notice();
        // From 1.x to 2.x: the 2.0 cards, by themselves, and no notice
        await page.evaluate(() => localStorage.setItem('jeditor.seenVersion', '1.11.0'));
        await page.reload({ waitUntil: 'networkidle' });
        const fromOne = await page.evaluate(async () => {
            const toast = await new Promise(res => setTimeout(() => res(document.querySelector('#toast-stack [data-key="whatsnew"]')), 900));
            for (let t = 0; t < 20 && !Highlights.isOpen(); t++) await new Promise(res => setTimeout(res, 50));
            const cards = Highlights.isOpen() && Highlights.set.version === '2.0';
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return cards && !toast;
        });
        // From 2.0.x to 2.1: 2.1's cards, by themselves
        await page.evaluate(() => localStorage.setItem('jeditor.seenVersion', '2.0.1'));
        await page.reload({ waitUntil: 'networkidle' });
        const fromTwo = await page.evaluate(async () => {
            const toast = await new Promise(res => setTimeout(() => res(document.querySelector('#toast-stack [data-key="whatsnew"]')), 900));
            for (let t = 0; t < 20 && !Highlights.isOpen(); t++) await new Promise(res => setTimeout(res, 50));
            const cards = Highlights.isOpen() && Highlights.set.version === '2.1';
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            return cards && !toast;
        });
        // Any other update: the notice (as from 2.x to a later 2.x)
        await page.evaluate(() => {
            localStorage.setItem('jeditor.seenVersion', '1.11.0');
            Highlights.firstTime = () => false;
            app.checkForUpdateNotice();
        });
        const afterUpdate = await notice();
        const marked = await page.evaluate(() => {
            document.querySelector('#toast-stack [data-key="whatsnew"] .toast-action').click();
            const tags = [...document.querySelectorAll('#whatsnew-list section')].map(sec => {
                const t = sec.querySelector('.wn-tag');
                return t ? t.textContent : '';
            });
            return { open: app.isWhatsNewOpen(), tags: tags.slice(0, CHANGELOG.findIndex(e => e.version === '1.11.0') + 1) };
        });
        await page.reload({ waitUntil: 'networkidle' });
        const nextVisit = await notice();
        // An older cached copy, then this version again: still not repeated
        await page.evaluate(() => localStorage.setItem('jeditor.seenVersion', '99.0.0'));
        await page.reload({ waitUntil: 'networkidle' });
        const afterNewer = await notice();
        const keptNewest = await page.evaluate(() => localStorage.getItem('jeditor.seenVersion'));
        const windowTitle = await page.title();

        check('start screen links to What\'s New', r.startLink.includes(require(path.join(ROOT, 'package.json')).version), r.startLink);
        check("What's new opens 2.1's cards; the arrows move along, Esc closes, See all opens the list", r.set21 && r.moved && r.back && r.escCloses && r.newestAgain && /^See all \d+ changes\|Start$/.test(r.lastBtns), JSON.stringify(r));
        check("2.1's cards: five and And more in the apps; on the web, none about drives or discs, and no dragging out",
            r.apps21 === 'drag,drive,projects,viewer,burn,more' && r.web21 === 'drag,projects,viewer,more' && r.cards21 === 4 && r.appsDrag && r.webDrag, JSON.stringify(r));
        const countsOk = (c, btns) => !!c && c[0] === c[1] && c[2] && c[3] && c[4] === c[5] && btns.startsWith(`See all ${c[4]} changes`);
        check("What's new's last card counts its release's changelog lines by kind (big, polish), every 2.1 and 2.0 line has a kind, and See all gives the total",
            countsOk(r.counts, r.lastBtns) && countsOk(r.counts20, r.lastBtns20), JSON.stringify([r.counts, r.lastBtns, r.counts20, r.lastBtns20]));
        check("2.0's seven cards are still there: keys as key caps, the start card offers the tour", r.cards20 && r.keysShown20 && r.tourBtn, JSON.stringify(r));
        check("What's new's cards: keys as key caps; Show me only with a folder open, and each of 2.1's has a place to light up", r.keysShown && r.noShow && r.spots.length === 4 && r.spots.every(Boolean), JSON.stringify(r));
        check("cards come by themselves once: 2.1's after 2.0.x, 2.0's after 1.x (and from 1.x straight to 2.1), never for a patch",
            r.first === '2.0,2.1,-,-,-,2.0,2.1,-,2.0,-', r.first);
        check("in a theme What's new is the list; Show me is one stop of the tour, with Done", r.themeList && r.spot && r.spotEnds, JSON.stringify(r));
        check("What's New lists every version, this one marked", r.open && r.sections === log.length && r.firstIsCurrent, JSON.stringify(r));
        check("What's New shows `keys` as key caps", r.keys > 0 && r.noRawBackticks);
        check("Esc closes What's New; control sits in More", r.closed && r.inMore);
        check("from 1.x, the 2.0 cards come by themselves, with no notice", fromOne, String(fromOne));
        check("from 2.0.x, 2.1's cards come by themselves, with no notice", fromTwo, String(fromTwo));
        check('no update notice on a first visit', firstVisit === null, String(firstVisit));
        check('update notice once after an update, links to What\'s New', afterUpdate && afterUpdate.includes('Updated to') && marked.open && nextVisit === null,
            `${afterUpdate} / ${nextVisit}`);
        check('notice never repeats for a version already announced', afterNewer === null && keptNewest === '99.0.0', `${afterNewer} / ${keptNewest}`);
        check('version in the window title', windowTitle === `jEditor ${pkgVersion}`, windowTitle);
        check('versions since the last one used are marked New',
            marked.tags[0] === 'This version' && marked.tags.slice(1, -1).every(t => t === 'New') && marked.tags[marked.tags.length - 1] === '',
            JSON.stringify(marked.tags));
        check("what's new suite: no JS errors", issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 1c. Tooltips (tips.js): one tip in jEditor's look for every hint ----
    console.log('tooltips');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.waitForTimeout(400);
        // Two buttons with hints on the home page (one with no words on it,
        // the other with words of its own), and a spot with no hint
        const at = await page.evaluate(() => {
            const vis = (el) => { const r = el.getBoundingClientRect(); return r.width > 4 && r.height > 4 && r.top >= 0 && r.bottom <= innerHeight && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[title]') === el; };
            const all = [...document.querySelectorAll('button[title]')].filter(b => !b.disabled && vis(b));
            // a: a button with only a picture on it, its hint its only name
            const a = all.find(x => !x.textContent.trim());
            const b = all.find(x => x !== a && x.textContent.trim());
            if (a) a.removeAttribute('aria-label');
            const mid = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
            let none = null;
            for (let y = 20; y < innerHeight && !none; y += 37) for (let x = 20; x < innerWidth && !none; x += 41) {
                const el = document.elementFromPoint(x, y);
                if (el && !el.closest('[title], button, a, input')) none = { x, y };
            }
            if (!a || !b || !none) return null;
            a.dataset.tt = 'a'; b.dataset.tt = 'b';
            return { a: mid(a), b: mid(b), none, aTitle: a.title, bTitle: b.title };
        });
        check('tooltips: the home page has hinted buttons to point at', !!at, JSON.stringify(at));
        if (at) {
            const state = () => page.evaluate(() => {
                const t = document.getElementById('tip'), a = document.querySelector('[data-tt="a"]'), b = document.querySelector('[data-tt="b"]');
                const r = t && t.getBoundingClientRect();
                return { on: !!t && t.classList.contains('on'), text: t ? t.querySelector('.tip-t')?.textContent : '', key: t ? (t.querySelector('.tip-k')?.textContent || '') : '',
                    inside: !!r && r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight,
                    aTitle: a.getAttribute('title'), aLabel: a.getAttribute('aria-label'), bTitle: b.getAttribute('title'), bDesc: b.getAttribute('aria-describedby') };
            });
            const [aName] = await page.evaluate((t) => Tips.split(t), at.aTitle);
            const [bName] = await page.evaluate((t) => Tips.split(t), at.bTitle);
            await page.mouse.move(at.none.x, at.none.y);
            await page.mouse.move(at.a.x, at.a.y, { steps: 3 });
            await page.waitForTimeout(200);
            const early = await state();
            await page.waitForTimeout(700);
            const a1 = await state();
            check('tooltips: a moment after pointing, the tip shows the hint, inside the window', !early.on && a1.on && a1.text === aName && a1.inside, JSON.stringify({ early, a1 }));
            check('tooltips: no system tip meanwhile (the title is lifted); the button keeps its name as its aria-label', a1.aTitle === null && a1.aLabel === at.aTitle, JSON.stringify(a1));
            await page.mouse.move(at.b.x, at.b.y, { steps: 3 });
            await page.waitForTimeout(150);
            const b1 = await state();
            check('tooltips: the next one comes at once; the first gets its title back and loses the borrowed name', b1.on && b1.text === bName && b1.aTitle === at.aTitle && b1.aLabel === null, JSON.stringify(b1));
            check('tooltips: a button with its own name gets the tip as its description', b1.bDesc === 'tip', JSON.stringify(b1));
            // A hint that changes while it shows; its key goes quietly at the right
            await page.evaluate(() => { document.querySelector('[data-tt="b"]').title = 'Changed (Ctrl+Shift+Q)'; });
            await page.waitForTimeout(80);
            const b2 = await state();
            check('tooltips: a hint changed while it shows is followed, its key at the right', b2.on && b2.text === 'Changed' && b2.key === 'Ctrl+Shift+Q' && b2.bTitle === null, JSON.stringify(b2));
            // A press hides it, and it stays hidden on that button
            await page.mouse.down();
            const down = await state();
            await page.mouse.up();
            await page.waitForTimeout(700);
            const up = await state();
            check('tooltips: gone while a button is held, and not back on the same control', !down.on && !up.on, JSON.stringify({ down, up }));
            await page.mouse.move(at.none.x, at.none.y, { steps: 3 });
            await page.waitForTimeout(100);
            const off = await state();
            check('tooltips: pointing away puts each hint back', !off.on && off.bTitle === 'Changed (Ctrl+Shift+Q)' && off.aTitle === at.aTitle, JSON.stringify(off));
            // Not while a menu is open
            await page.evaluate(() => app.openContextMenu([['Test', () => {}]], 2, 2));
            await page.waitForTimeout(800);
            await page.mouse.move(at.a.x, at.a.y, { steps: 3 });
            await page.waitForTimeout(800);
            const menu = await state();
            await page.evaluate(() => app.closeContextMenu());
            await page.mouse.move(at.none.x, at.none.y, { steps: 3 });
            check('tooltips: none while a menu is open', !menu.on, JSON.stringify(menu));
            // The keyboard's focus shows it too; leaving puts the hint back
            await page.waitForTimeout(800);
            await page.evaluate(() => { UI._pointer = false; document.querySelector('[data-tt="a"]').focus(); });
            await page.waitForTimeout(800);
            const kb = await state();
            await page.evaluate(() => document.querySelector('[data-tt="a"]').blur());
            const kbOff = await state();
            check('tooltips: keyboard focus shows the tip; moving on puts the hint back', kb.on && kb.text === aName && !kbOff.on && kbOff.aTitle === at.aTitle, JSON.stringify({ kb, kbOff }));
            // In a theme, the system's own tips
            await page.evaluate(() => { document.documentElement.dataset.skin = 'test'; });
            await page.mouse.move(at.a.x, at.a.y, { steps: 3 });
            await page.waitForTimeout(900);
            const skin = await state();
            await page.mouse.move(at.none.x, at.none.y);
            await page.evaluate(() => { delete document.documentElement.dataset.skin; });
            check('tooltips: in a theme, the system\'s tips (titles left alone)', !skin.on && skin.aTitle === at.aTitle, JSON.stringify(skin));
        }
        // Keys at the end of a hint, and words in brackets that aren't keys
        const split = await page.evaluate(() => [
            'Rotate left ([)', 'Settings (Ctrl+,)', 'Redo (Ctrl+Shift+Z or Ctrl+Y)', 'Undo (⌘Z)', 'Take a photo (F12)', 'Zoom out (−)',
            'Swap width and height (portrait ⇄ landscape)', 'Scan again (after changing the prints)', 'Close'].map(t => Tips.split(t).join('|')));
        check('tooltips: a key in brackets at the end goes at the right; other brackets stay in the words', split.join(';') ===
            'Rotate left|[;Settings|Ctrl+,;Redo|Ctrl+Shift+Z or Ctrl+Y;Undo|⌘Z;Take a photo|F12;Zoom out|−;Swap width and height (portrait ⇄ landscape)|;Scan again (after changing the prints)|;Close|', split.join(';'));
        check('tooltips suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 1d. Hints show once (tips.js: Hints) ----
    // The owner (22 November): no hints that state the obvious; the ones
    // kept teach something hidden and show once, then never again
    console.log('hints: only what is hidden, once');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            // The window's edges and the sidebar's grip: no hint popping up as the pointer passes
            out.edgeTitles = document.querySelectorAll('.side-edge[title], .side-grip[title]').length;
            localStorage.removeItem('jeditor.hintsSeen');
            Hints.now.clear();
            // Shown the first time, and while that moment lasts; then never again
            out.first = Hints.show('t.key');
            out.during = Hints.show('t.key');
            Hints.end('t.');
            out.after = Hints.show('t.key');
            // A panel's line with data-hint-once: remembered once it's been on screen
            const p = document.createElement('p');
            p.dataset.hintOnce = 't.line';
            p.textContent = 'Something hidden';
            p.style.cssText = 'position: fixed; left: 40px; top: 40px; z-index: 9999';
            document.body.appendChild(p);
            Hints.watch();
            for (let i = 0; i < 40 && !Hints.seen().has('t.line'); i++) await new Promise(res => setTimeout(res, 25));
            out.lineSeen = Hints.seen().has('t.line');
            Hints.now.clear();
            const q = document.createElement('p');
            q.dataset.hintOnce = 't.line';
            q.textContent = 'Something hidden';
            q.style.cssText = p.style.cssText;
            document.body.appendChild(q);
            Hints.watch();
            out.lineHidden = getComputedStyle(q).display === 'none';
            // Settings → Messages → Show tips again
            document.getElementById('hints-reset').click();
            out.reset = !Hints.seen().has('t.key') && Hints.show('t.key') && getComputedStyle(q).display !== 'none';
            p.remove(); q.remove();
            localStorage.removeItem('jeditor.hintsSeen');
            return out;
        });
        check('no hint on the window\'s edges or the sidebar\'s grip (the sidebar-drag one)', r.edgeTitles === 0, JSON.stringify(r));
        check('a hint shows the first time, stays for that moment, then never again', r.first && r.during && !r.after, JSON.stringify(r));
        check('a panel\'s line that shows once: remembered once on screen, hidden from then on', r.lineSeen && r.lineHidden, JSON.stringify(r));
        check('Settings → Messages → Show tips again brings them back', r.reset, JSON.stringify(r));
        check('hints: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 2. Sort + selection identity ----
    console.log('sort & selection identity');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            // Tiny real PNG so thumbnail loading works without errors
            const canvas = document.createElement('canvas');
            canvas.width = 2; canvas.height = 1;
            const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
            const png = new Uint8Array(await blob.arrayBuffer());

            app.files = [
                makeFakeFile('b.png', png, 'image/png', 200, 2000),
                makeFakeFile('a.png', png, 'image/png', 300, 1000),
                makeFakeFile('c.png', png, 'image/png', 100, 3000)
            ];
            const [b, a, c] = app.files;
            app.currentFile = b;
            app.selection = new Set([b, c]);
            app.renderGrid();
            app.renderThumbnails();

            const sel = document.getElementById('sort-mode');
            sel.value = 'size_asc';
            sel.dispatchEvent(new Event('change'));

            const gridClasses = [...document.getElementById('grid-view').children].map(el =>
                `${el._file.name}:${el.classList.contains('selected') ? 'S' : '-'}${el.classList.contains('active') ? 'A' : '-'}`);

            return {
                order: app.files.map(f => f.name).join(','),
                current: app.currentFile.name,
                selection: [...app.selection].map(f => f.name).sort().join(','),
                gridClasses: gridClasses.join(' ')
            };
        });
        check('size sort order', r.order === 'c.png,b.png,a.png', r.order);
        check('current photo follows sort', r.current === 'b.png', r.current);
        check('selection follows sort', r.selection === 'b.png,c.png', r.selection);
        check('grid classes track files', r.gridClasses === 'c.png:S- b.png:SA a.png:--', r.gridClasses);
        // A tie (scans saved in the same second): by name, whatever the
        // last sort left
        const tie = await page.evaluate(async () => {
            const png = new Uint8Array(await (await new Promise(res => { const c = document.createElement('canvas'); c.width = c.height = 1; c.toBlob(res, 'image/png'); })).arrayBuffer());
            app.files = ['s3.png', 's1.png', 's10.png', 's2.png'].map((n, i) => makeFakeFile(n, png, 'image/png', 400 - i * 100, 5000));
            const sel = document.getElementById('sort-mode');
            const sortBy = (v) => { sel.value = v; sel.dispatchEvent(new Event('change')); return app.files.map(f => f.name).join(); };
            sortBy('size_asc');
            return [sortBy('date_asc'), sortBy('date_desc')];
        });
        check('tied dates sort by name, not the last sort', tie[0] === 's1.png,s2.png,s3.png,s10.png' && tie[1] === tie[0], tie.join(' | '));
        await page.close();
    }

    // ---- 3. EXIF orientation unit tests ----
    console.log('EXIF orientation');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            // Four CW quarter turns must return to the start for all 8 values
            out.groupCycles = [1, 2, 3, 4, 5, 6, 7, 8].every(o => {
                let x = o;
                for (let i = 0; i < 4; i++) x = app.composeOrientation(x, 90);
                return x === o;
            });
            out.cw = [app.composeOrientation(1, 90), app.composeOrientation(6, 90), app.composeOrientation(3, 90)].join(',');
            out.ccw = app.composeOrientation(1, -90);
            out.r180 = app.composeOrientation(1, 180);

            // Patch path: JPEG with EXIF orientation 3 rotated CW -> 8
            const withExif = makeJpegBytes([app.buildOrientationExif(3)]);
            const patched = app.rotateJpegLossless(new Uint8Array(withExif).buffer, 90);
            out.patched = readOrientation(new Uint8Array(await patched.arrayBuffer()));

            // Insert path: JPEG without EXIF gets a new APP1 with orientation 6
            const bare = makeJpegBytes();
            const inserted = app.rotateJpegLossless(new Uint8Array(bare).buffer, 90);
            const insertedBytes = new Uint8Array(await inserted.arrayBuffer());
            out.inserted = readOrientation(insertedBytes);
            out.insertedStillJpeg = insertedBytes[0] === 0xFF && insertedBytes[1] === 0xD8;
            return out;
        });
        check('orientation group cycles (4×90° = identity)', r.groupCycles);
        check('CW composition 1→6→3→8', r.cw === '6,3,8', r.cw);
        check('CCW composition 1→8', r.ccw === 8, String(r.ccw));
        check('180° composition 1→3', r.r180 === 3, String(r.r180));
        check('patches existing EXIF orientation (3 + 90° = 8)', r.patched === 8, String(r.patched));
        check('inserts EXIF into bare JPEG (orientation 6)', r.inserted === 6, String(r.inserted));
        check('inserted file still starts with SOI', r.insertedStillJpeg);
        await page.close();
    }

    // ---- 4. Lossless rotation end-to-end + bulk race regression ----
    console.log('rotation pipeline');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const jpegA = makeFakeFile('a.jpg', makeJpegBytes(), 'image/jpeg');
            const jpegB = makeFakeFile('b.jpg', makeJpegBytes(), 'image/jpeg');
            app.files = [jpegA, jpegB];
            app.viewMode = 'grid';
            app.dirHandle = null;

            // Single lossless rotation
            await app.rotateImage(jpegA, 90, true);
            out.aOrientation = readOrientation(jpegA.handle.bytes);
            out.aWrites = jpegA.handle.writes;
            out.aType = jpegA.handle.writtenType;
            out.aSizeUpdated = jpegA.size === jpegA.handle.bytes.length;

            // Race regression: selecting another photo mid-bulk-rotate must NOT rotate it
            app.selection = new Set([jpegA]);
            const pending = app.rotateBulk(90);
            app.selection.clear();
            app.selection.add(jpegB); // simulates clicking another photo while rotating
            await pending;
            out.bWrites = jpegB.handle.writes;
            out.aWritesAfterBulk = jpegA.handle.writes;
            out.loadingHidden = document.getElementById('loading-indicator').classList.contains('hidden');
            return out;
        });
        check('JPEG rotated losslessly via EXIF (orientation 6)', r.aOrientation === 6, String(r.aOrientation));
        check('written as image/jpeg', r.aType === 'image/jpeg', String(r.aType));
        check('sort metadata refreshed after save', r.aSizeUpdated);
        check('bulk rotate: photo clicked mid-rotation is untouched', r.bWrites === 0, `writes=${r.bWrites}`);
        check('bulk rotate: selected photo was rotated', r.aWritesAfterBulk === 2, `writes=${r.aWritesAfterBulk}`);
        check('loading indicator cleared', r.loadingHidden);
        await page.close();
    }

    // ---- 4a. Turn upright: each photo its own turn, one undo step ----
    console.log('turn upright');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const files = ['c.jpg', 'd.jpg', 'e.jpg'].map(n => makeFakeFile(n, makeJpegBytes(), 'image/jpeg'));
            app.files = files;
            app.viewMode = 'grid';
            app.dirHandle = null;
            // What the network would say: c a quarter turn right, d left, e unsure
            const said = { 'c.jpg': { turns: 1, sure: 0.97 }, 'd.jpg': { turns: 3, sure: 0.95 }, 'e.jpg': { turns: 2, sure: 0.4 } };
            const real = Upright.guess;
            let n = 0;
            Upright.guess = async () => said[files[n++].name];
            out.loaded = !!Upright.load();
            const steps = (app._undoStack || []).length;
            out.turned = await app.turnUpright(files);
            Upright.guess = real;
            out.orient = files.slice(0, 2).map(f => readOrientation(f.handle.bytes)).join();
            out.eWrites = files[2].handle.writes;
            out.oneStep = (app._undoStack || []).length === steps + 1;
            // The real network, on a photo: an answer for one of the four turns
            const c = document.createElement('canvas');
            c.width = 120; c.height = 80;
            const g = c.getContext('2d');
            g.fillStyle = '#7ab'; g.fillRect(0, 0, 120, 40);
            g.fillStyle = '#585'; g.fillRect(0, 40, 120, 40);
            const blob = await new Promise(res => c.toBlob(res));
            const ans = await Upright.guess(blob);
            out.real = ans && [0, 1, 2, 3].includes(ans.turns) && ans.sure > 0.25 && ans.sure <= 1;
            // ... looked at in a worker (the window keeps up), the same answer as here
            out.inWorker = !!Upright.worker;
            const here = await Upright.guessHere(blob);
            out.same = !!here && here.turns === ans.turns && Math.abs(here.sure - ans.sure) < 1e-6;
            return out;
        });
        check('turn upright: the network is there', r.loaded);
        check('turn upright: each photo turned its own way; an unsure one left as it is', r.turned === 2 && r.orient === '6,8' && r.eWrites === 0, JSON.stringify(r));
        check('turn upright: one undo step for them all', r.oneStep);
        check('turn upright: the network answers for a photo', r.real, JSON.stringify(r));
        check('turn upright: the network looks in a worker, with the same answer as on the window\'s thread', r.inWorker && r.same, JSON.stringify([r.inWorker, r.same]));
        await page.close();
    }

    // ---- 4b. Snappy previews: instant stacking, background saves, no re-decode ----
    console.log('instant previews & stacking');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const f = makeFakeFile('stack.jpg', makeJpegBytes(), 'image/jpeg');
            app.files = [f];
            app.viewMode = 'grid';
            app.dirHandle = null;

            // Two rapid clicks: preview must show 180° immediately, before any save lands
            const p1 = app.rotateImage(f, 90);
            const p2 = app.rotateImage(f, 90);
            out.instantPreview = app.getDisplayRotation(f, 'thumb');
            await Promise.all([p1, p2]);
            out.diskOrientation = readOrientation(f.handle.bytes);     // 1 +90 +90 → 3
            out.previewAfterSave = app.getDisplayRotation(f, 'thumb'); // still 180 via lag
            out.lag = f.thumbLag;
            out.settled = (f.pendingRotation || 0) === 0 && (f.savingRotation || 0) === 0;

            // Right then left cancels out on screen instantly and nets zero on disk
            const g = makeFakeFile('netzero.jpg', makeJpegBytes(), 'image/jpeg');
            app.files = [f, g];
            const q = app.rotateImage(g, 90);
            app.rotateImage(g, -90);
            out.netZeroInstant = app.getDisplayRotation(g, 'thumb');
            await q;
            out.netZeroDisk = readOrientation(g.handle.bytes); // 6 then back to 1
            out.netZeroPreview = app.getDisplayRotation(g, 'thumb');
            return out;
        });
        check('two quick rotates preview 180° instantly', r.instantPreview === 180, String(r.instantPreview));
        check('disk lands at orientation 3 (180°)', r.diskOrientation === 3, String(r.diskOrientation));
        check('preview unchanged after save (no reload)', r.previewAfterSave === 180 && r.lag === 180, `${r.previewAfterSave}/${r.lag}`);
        check('queue fully drained', r.settled);
        check('right+left cancels instantly on screen', r.netZeroInstant === 0, String(r.netZeroInstant));
        check('right+left nets zero on disk', r.netZeroDisk === 1 && r.netZeroPreview === 0, `${r.netZeroDisk}/${r.netZeroPreview}`);
        await page.close();
    }

    // ---- 4c. Stacked toasts ----
    console.log('stacked toasts');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            app.showToast('Rotating 3 photos…', 0, 'op1');
            app.showToast('Rotating 5 photos…', 0, 'op2');
            const stacked = document.querySelectorAll('#toast-stack .toast').length;
            const texts = [...document.querySelectorAll('#toast-stack .toast')].map(t => t.textContent);
            app.showToast('Rotated 3 photos', 60, 'op1'); // update in place, then auto-dismiss
            const stillStacked = document.querySelectorAll('#toast-stack .toast').length;
            const updatedText = document.querySelector('#toast-stack [data-key="op1"]').textContent;
            await new Promise(r => setTimeout(r, 600));
            const afterDismiss = document.querySelectorAll('#toast-stack .toast').length;
            return { stacked, texts, stillStacked, updatedText, afterDismiss };
        });
        check('two concurrent operations stack', r.stacked === 2, JSON.stringify(r.texts));
        check('progress toast updates in place', r.stillStacked === 2 && r.updatedText === 'Rotated 3 photos', r.updatedText);
        check('finished toast dismisses, sticky one stays', r.afterDismiss === 1, String(r.afterDismiss));
        await page.close();
    }

    // ---- 5. Non-JPEG fallback: PNG re-encode preserves type, swaps dimensions ----
    console.log('PNG rotation fallback');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 2; canvas.height = 1;
            const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
            const png = new Uint8Array(await blob.arrayBuffer());
            const file = makeFakeFile('p.png', png, 'image/png');
            app.files = [file];
            app.viewMode = 'grid';
            app.dirHandle = null;

            await app.rotateImage(file, 90, true);
            const bitmap = await createImageBitmap(new Blob([file.handle.bytes]));
            const gif = makeFakeFile('g.gif', png, 'image/gif');
            await app.rotateImage(gif, 90, true);
            return {
                type: file.handle.writtenType,
                dims: `${bitmap.width}x${bitmap.height}`,
                gifWrites: gif.handle.writes
            };
        });
        check('PNG stays PNG', r.type === 'image/png', String(r.type));
        check('dimensions swapped (2x1 → 1x2)', r.dims === '1x2', r.dims);
        check('GIF rotation refused (would lose animation)', r.gifWrites === 0, `writes=${r.gifWrites}`);
        await page.close();
    }

    // ---- 5a. File info: status chip, info panel, EXIF metadata ----
    console.log('file info');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};

            // Build a JPEG with a full EXIF block: Make, ExifIFD → DateTimeOriginal
            const buildExifJpeg = (make, dateStr) => {
                const makeBytes = [...make].map(c => c.charCodeAt(0)).concat([0]);
                const dateBytes = [...dateStr].map(c => c.charCodeAt(0)).concat([0]); // 20 bytes
                const makeOff = 38;                       // after header+IFD0
                const exifIfdOff = makeOff + makeBytes.length;
                const dateOff = exifIfdOff + 2 + 12 + 4;
                const tiffLen = dateOff + dateBytes.length;
                const buf = new ArrayBuffer(tiffLen);
                const v = new DataView(buf);
                v.setUint16(0, 0x4D4D);                   // big-endian
                v.setUint16(2, 0x002A);
                v.setUint32(4, 8);                        // IFD0 at 8
                v.setUint16(8, 2);                        // 2 entries
                let e = 10;
                v.setUint16(e, 0x010F); v.setUint16(e + 2, 2); // Make, ASCII
                v.setUint32(e + 4, makeBytes.length); v.setUint32(e + 8, makeOff);
                e += 12;
                v.setUint16(e, 0x8769); v.setUint16(e + 2, 4); // ExifIFD pointer, LONG
                v.setUint32(e + 4, 1); v.setUint32(e + 8, exifIfdOff);
                v.setUint32(e + 12, 0);                   // next IFD
                makeBytes.forEach((b, i) => v.setUint8(makeOff + i, b));
                v.setUint16(exifIfdOff, 1);               // ExifIFD: 1 entry
                const d = exifIfdOff + 2;
                v.setUint16(d, 0x9003); v.setUint16(d + 2, 2); // DateTimeOriginal, ASCII
                v.setUint32(d + 4, dateBytes.length); v.setUint32(d + 8, dateOff);
                v.setUint32(d + 12, 0);
                dateBytes.forEach((b, i) => v.setUint8(dateOff + i, b));

                const tiff = new Uint8Array(buf);
                const payloadLen = 6 + tiff.length;
                const seg = [0xFF, 0xE1, (payloadLen + 2) >> 8, (payloadLen + 2) & 0xFF,
                    0x45, 0x78, 0x69, 0x66, 0x00, 0x00, ...tiff];
                return [0xFF, 0xD8, ...seg, 0xFF, 0xDA, 0x00, 0x02, 0xFF, 0xD9];
            };

            const jpegBytes = buildExifJpeg('TestCam Inc.', '2024:06:15 13:45:00');
            const info = app.readJpegExifInfo(new Uint8Array(jpegBytes).buffer);
            out.make = info && info.make;
            out.taken = info && info.dateTaken &&
                `${info.dateTaken.getFullYear()}-${info.dateTaken.getMonth() + 1}-${info.dateTaken.getDate()}`;

            // Status chip shows location + name for the current file
            const canvas = document.createElement('canvas');
            canvas.width = 4; canvas.height = 4;
            const png = new Uint8Array(await (await new Promise(res => canvas.toBlob(res, 'image/png'))).arrayBuffer());
            const file = makeFakeFile('photo.png', png, 'image/png');
            file.relPath = 'vacation/photo.png';
            app.dirHandle = { name: 'Photos' };
            app.files = [file];
            document.getElementById('main-interface').classList.remove('hidden');
            await app.loadFile(file);
            // No path chip at the bottom left any more (the owner's ask):
            // the name is in the header, the location in Info
            out.noChip = !document.getElementById('status-bar');

            // Info panel opens and lists name + formatted size
            app.toggleInfoPanel(true);
            await new Promise(r => setTimeout(r, 200));
            out.panelOpen = !document.getElementById('info-panel').classList.contains('hidden');
            out.panelText = document.getElementById('info-list').textContent;
            return out;
        });
        check('EXIF Make parsed', r.make === 'TestCam Inc.', String(r.make));
        check('EXIF DateTimeOriginal parsed', r.taken === '2024-6-15', String(r.taken));
        check('no path chip at the bottom left', r.noChip);
        check('info panel opens', r.panelOpen);
        check('info panel lists name, location and size', r.panelText.includes('photo.png') &&
            r.panelText.includes('Photos/vacation') && /\d+ B|KB|MB/.test(r.panelText), r.panelText);
        await page.close();
    }

    // ---- 5b. Thumbnail pipeline: worker generation, caching, precache ----
    console.log('thumbnail pipeline');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};

            // Noisy PNG well above the fast-path threshold forces real generation
            const canvas = document.createElement('canvas');
            canvas.width = 900; canvas.height = 600;
            const ctx = canvas.getContext('2d');
            const noise = ctx.createImageData(900, 600);
            for (let i = 0; i < noise.data.length; i++) noise.data[i] = (Math.random() * 256) | 0;
            ctx.putImageData(noise, 0, 0);
            const big = await new Promise(res => canvas.toBlob(res, 'image/png'));
            out.originalSize = big.size;
            const bytes = new Uint8Array(await big.arrayBuffer());

            const file = makeFakeFile('big.png', bytes, 'image/png');
            app.files = [file];

            out.workerAvailable = !!app.getThumbWorker();

            const url = await app.ensureThumbnail(file, { urgent: true });
            out.urlSet = file.thumbnailUrl === url && url.startsWith('blob:');
            const thumb = await (await fetch(url)).blob();
            out.thumbSize = thumb.size;
            out.thumbType = thumb.type;
            const bmp = await createImageBitmap(thumb);
            out.thumbWidth = bmp.width;

            // Cache hit: same URL, resolved instantly
            out.cached = (await app.ensureThumbnail(file, { urgent: true })) === url;

            // Precache generates the rest in the background
            const file2 = makeFakeFile('big2.png', bytes, 'image/png');
            app.files = [file, file2];
            app.precacheThumbnails();
            await app.ensureThumbnail(file2, {});
            out.precached = !!file2.thumbnailUrl;

            // Grid re-render paints cached thumbs synchronously (no observer round-trip)
            app.renderGrid();
            const tileImgs = [...document.querySelectorAll('#grid-view .grid-item img')];
            out.instantPaint = tileImgs.every(img => img.src.startsWith('blob:'));
            out.cachedNoSpinner = !document.querySelector('#grid-view .grid-item.thumb-loading');

            // A tile still waiting shows a spinner until its picture loads
            // (on screen: lazy tiles in a hidden grid don't load)
            document.getElementById('main-interface').classList.remove('hidden');
            document.getElementById('grid-view').classList.remove('hidden');
            const file3 = makeFakeFile('big3.png', bytes, 'image/png');
            app.files = [file, file2, file3];
            app.renderGrid();
            const tile3 = file3._gridEl;
            out.spinnerWhileLoading = tile3.classList.contains('thumb-loading');
            await app.loadImageThumbnail(file3, tile3.querySelector('img'));
            for (let i = 0; i < 50 && tile3.classList.contains('thumb-loading'); i++) await new Promise(r => setTimeout(r, 20));
            out.spinnerCleared = !tile3.classList.contains('thumb-loading');
            return out;
        });
        check('worker available (off-main-thread generation)', r.workerAvailable);
        check('thumbnail downscaled to 320px', r.thumbWidth === 320, String(r.thumbWidth));
        check('thumbnail much smaller than original', r.thumbSize < r.originalSize / 3, `${r.thumbSize} vs ${r.originalSize}`);
        check('PNG stays PNG (transparency-safe)', r.thumbType === 'image/png', r.thumbType);
        check('second request is a cache hit', r.cached && r.urlSet);
        check('precache fills remaining files', r.precached);
        check('re-render paints cached thumbs immediately', r.instantPaint);
        check('cached tiles show no loading spinner', r.cachedNoSpinner);
        check('loading tile shows a spinner, cleared once its thumbnail loads', r.spinnerWhileLoading && r.spinnerCleared,
            `${r.spinnerWhileLoading}/${r.spinnerCleared}`);
        await page.close();
    }

    // ---- 5c. Triage suite: undo, trash, rename, sort persistence, menus ----
    console.log('triage suite');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            document.getElementById('main-interface').classList.remove('hidden');

            // --- Undo a rotation ---
            const a = makeFakeFile('a.jpg', makeJpegBytes(), 'image/jpeg');
            const originalLen = a.handle.bytes.length;
            app.files = [a];
            app.viewMode = 'grid';
            app.dirHandle = null;
            await app.rotateImage(a, 90);
            out.rotated = readOrientation(a.handle.bytes) === 6;
            const top = app._undoStack[app._undoStack.length - 1];
            out.noCopyKept = top.type === 'rotate' && !top.blob && top.deg === 90;
            await app.undo();
            out.undoneOrientation = readOrientation(a.handle.bytes); // rotated back: upright (1)
            out.undoNotStacked = app._undoStack.length === 0;        // the reverse isn't itself undoable

            // Re-encoded rotations (PNG) keep the original bytes and restore them exactly
            const pc = document.createElement('canvas');
            pc.width = 3; pc.height = 2;
            const pngBytes = new Uint8Array(await (await new Promise(res => pc.toBlob(res, 'image/png'))).arrayBuffer());
            const pf = makeFakeFile('p.png', pngBytes, 'image/png');
            app.files = [a, pf];
            await app.rotateImage(pf, 90);
            await app.undo();
            out.pngRestored = pf.handle.bytes.length === pngBytes.length && pf.handle.bytes.every((v, i) => v === pngBytes[i]);

            // Undo memory is capped: big file copies push old ones out
            const savedCap = app.UNDO_MAX_BYTES;
            app.UNDO_MAX_BYTES = 1000;
            app._undoStack = [];
            for (let i = 0; i < 5; i++) app.pushUndo({ type: 'bytes', file: pf, blob: new Blob([new Uint8Array(400)]) });
            app.pushUndo({ type: 'rotate', file: a, deg: 90 });
            out.undoCapped = app.undoBytes() <= 1000 && app._undoStack.length < 6 &&
                app._undoStack[app._undoStack.length - 1].type === 'rotate';
            app.UNDO_MAX_BYTES = savedCap;
            app._undoStack = [];
            app.files = [a];

            // --- Trash + restore ---
            const root = makeDir('Photos');
            const f1 = makeFakeFile('one.jpg', makeJpegBytes(), 'image/jpeg');
            const f2 = makeFakeFile('two.jpg', makeJpegBytes(), 'image/jpeg');
            f1.parentDir = root; f2.parentDir = root;
            root._files.set('one.jpg', f1.handle);
            root._files.set('two.jpg', f2.handle);
            app.dirHandle = root;
            app.files = [f1, f2];
            app.currentFile = f1;
            await app.moveToTrash([f1]);
            const trash = await (await root.getDirectoryHandle('.jeditor')).getDirectoryHandle('trash');
            out.trashedCount = app.files.length;                    // 1
            out.inTrash = trash._files.size;                        // 1
            out.removedFromRoot = !root._files.has('one.jpg');
            await app.undo();
            out.restoredCount = app.files.length;                   // 2
            out.trashEmpty = trash._files.size === 0;
            out.backInRoot = root._files.has('one.jpg');

            // --- Batch rename + undo ---
            // move() renames the directory entry too, like the real FS API
            const mkMove = (h) => async function (n) {
                root._files.delete(this.name);
                this.name = n;
                root._files.set(n, this);
            };
            f1.handle.move = mkMove(f1.handle);
            f2.handle.move = mkMove(f2.handle);
            Renamer.open(app, [f1, f2]);
            Renamer.mode = 'new';
            document.getElementById('rename-pattern').value = 'trip_{#}';
            document.getElementById('rename-order').value = 'name';
            await Renamer.refresh();
            await Renamer.apply();
            out.renamed = app.files.map(f => f.name).sort().join(',');
            await app.undo();
            out.renameUndone = app.files.map(f => f.name).sort().join(',');

            // --- Sort persistence ---
            localStorage.removeItem('jeditor.sortMode');
            const sel = document.getElementById('sort-mode');
            sel.value = 'size_desc';
            sel.dispatchEvent(new Event('change'));
            await new Promise(r2 => setTimeout(r2, 50));
            out.persisted = localStorage.getItem('jeditor.sortMode');

            // --- Capture-date sort ---
            f1.dateTaken = new Date(2020, 0, 1).getTime();
            f2.dateTaken = new Date(2024, 0, 1).getTime();
            app.sortMode = 'taken_desc';
            app.sortFiles(false);
            out.takenOrder = app.files.map(f => f.name).join(',');

            // --- Export copies (original size) ---
            UI.prompt = async () => ''; // the in-app Export dialog, answered "full size"
            await app.exportCopies([f2]);
            const exp = await root.getDirectoryHandle('jEditor Export');
            out.exported = exp._files.size === 1;

            // --- Context menu ---
            let clicked = false;
            app.openContextMenu([['Do Thing', () => { clicked = true; }], ['—'], ['Other', () => { }]], 20, 20);
            const menu = document.getElementById('context-menu');
            out.menuButtons = menu.querySelectorAll('button').length;   // 2
            out.menuDividers = menu.querySelectorAll('.ctx-divider').length; // 1
            menu.querySelector('button').click();
            out.menuActionRan = clicked;
            out.menuClosed = !document.getElementById('context-menu');

            // A row with a menu of its own, and a command's key at its right
            let turned = '';
            app.openContextMenu([['Open', () => { }, false, undefined, 'view.open'], ['Turn and flip', [['Left', () => { turned = 'left'; }, false, undefined, 'edit.rotateLeft'], ['—'], ['Right', () => { turned = 'right'; }]]]], 20, 60);
            const menu2 = document.getElementById('context-menu');
            const more = menu2.querySelector('button.ctx-more');
            const key = (el, k) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            out.subKey = menu2.querySelector('button .ctx-key').textContent;
            out.subShut = !document.getElementById('context-fly') && more.getAttribute('aria-expanded') === 'false';
            more.focus();
            key(more, 'ArrowRight');
            const fly = document.getElementById('context-fly');
            out.subOpen = !!fly && fly.querySelectorAll('button').length === 2 && document.activeElement === fly.querySelector('button') && more.getAttribute('aria-expanded') === 'true';
            // Beside its row, in the window
            const fr = fly.getBoundingClientRect(), mr = menu2.getBoundingClientRect();
            out.subBeside = (fr.left >= mr.right - 4 || fr.right <= mr.left + 4) && fr.left >= 0 && fr.right <= innerWidth;
            key(document.activeElement, 'ArrowLeft');
            out.subBack = !document.getElementById('context-fly') && document.activeElement === more;
            more.click();
            document.getElementById('context-fly').querySelectorAll('button')[1].click();
            out.subRan = turned === 'right' && !document.getElementById('context-menu') && !document.getElementById('context-fly');
            // A photo's own menu: the six under one row
            const tile = document.querySelector('#grid-view .grid-item:not(.folder-tile)');
            const items = tile && tile.offsetParent ? app.contextItemsFor(tile, false) : app.contextItemsFor(null, true);
            const sub = items.find(it => it[0] === 'Turn and flip');
            out.subPhoto = !!sub && sub[1].filter(it => typeof it[1] === 'function').length === 6 && !items.some(it => it[0] === 'Rotate left');
            // The menu's flag row: a line under it says what the symbol
            // pointed at does, and its key (as Finder's tags); no tooltips
            const box = Flags.menuRow([app.files[0]], { say: true });
            document.body.appendChild(box);
            const say = () => box.querySelector('.ctx-flags-say').textContent;
            const rej = box.querySelector('.ctx-flag.fl-reject');
            const idle = say();
            rej.dispatchEvent(new MouseEvent('mouseenter'));
            const pointed = say();
            box.querySelector('.ctx-flags').dispatchEvent(new MouseEvent('mouseleave'));
            const back = say();
            box.querySelector('.ctx-flag.fl-red').focus();
            const focused = say();
            out.flagSay = { idle, pointed, back, focused, labels: [...box.querySelectorAll('.ctx-flag')].every(b => b.getAttribute('aria-label') && !b.title) };
            box.remove();

            // --- Ctrl+wheel grid zoom ---
            const before = document.getElementById('grid-size-slider').value;
            document.getElementById('grid-view').dispatchEvent(
                new WheelEvent('wheel', { ctrlKey: true, deltaY: -100, cancelable: true }));
            out.zoomChanged = document.getElementById('grid-size-slider').value !== before;
            // Its icons are buttons: a step smaller, a step bigger; in the
            // pill's text colour, the size of the selection pill's (the owner)
            const sl = document.getElementById('grid-size-slider'), v0 = +sl.value;
            document.getElementById('btn-grid-smaller').click();
            const v1 = +sl.value;
            document.getElementById('btn-grid-bigger').click();
            const big = document.getElementById('btn-grid-bigger'), cs = getComputedStyle(big), pill = getComputedStyle(document.getElementById('grid-controls'));
            out.sizeButtons = { steps: [v0, v1, +sl.value], grid: getComputedStyle(document.getElementById('grid-view')).getPropertyValue('--grid-item-size').trim(), color: cs.color === getComputedStyle(document.body).color || cs.color === pill.color, w: big.getBoundingClientRect().width, h: pill.height };
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            // The selection pill goes the way it came: at its width, a fade
            // and slide down, then hidden (the owner: it popped)
            app.setView('grid');
            await sleep(100);
            const bar = document.getElementById('selection-bar');
            app.selection = new Set([app.files[0]]);
            app.updateSelectionUI();
            await sleep(450);
            const barW = Math.round(bar.getBoundingClientRect().width);
            app.clearSelection();
            const going = bar.classList.contains('leaving') && !bar.classList.contains('hidden') && Math.round(bar.getBoundingClientRect().width) === barW;
            await sleep(500);
            out.barOut = { motion: Motion.on(), going, gone: bar.classList.contains('hidden') && !bar.classList.contains('leaving') };
            // Opened from the grid, the viewer's buttons don't grow with the
            // photo: out of sight while it does, then they fade in
            app.currentFile = app.files[0];
            app.updateSelectionUI();
            app.setView('single');
            const ctl = document.querySelector('#image-container > .controls'), ic = app.elements.imageContainer;
            out.ctlZoom = { motion: Motion.on(), during: ic.classList.contains('zooming') && getComputedStyle(ctl).opacity === '0' };
            await sleep(Motion.ZOOM + 700);
            out.ctlZoom.after = !ic.classList.contains('zooming') && +getComputedStyle(ctl).opacity > 0.95;
            app.setView('grid');
            await sleep(400);

            return out;
        });
        check('JPEG rotation undone by rotating back (no file copy held)', r.rotated && r.noCopyKept && r.undoneOrientation === 1 && r.undoNotStacked,
            JSON.stringify({ copy: r.noCopyKept, o: r.undoneOrientation, stacked: !r.undoNotStacked }));
        check('re-encoded rotation undo restores the exact bytes', r.pngRestored);
        check('undo memory is capped', r.undoCapped);
        check('trash removes from folder and app', r.trashedCount === 1 && r.inTrash === 1 && r.removedFromRoot);
        check('undo restores from trash', r.restoredCount === 2 && r.trashEmpty && r.backInRoot);
        check('batch rename applies pattern', r.renamed === 'trip_1.jpg,trip_2.jpg', r.renamed);
        check('batch rename undo restores names', r.renameUndone === 'one.jpg,two.jpg', r.renameUndone);
        check('sort mode persisted to localStorage', r.persisted === 'size_desc', String(r.persisted));
        check('capture-date sort orders by dateTaken', r.takenOrder === 'two.jpg,one.jpg', r.takenOrder);
        check('export writes a copy to jEditor Export', r.exported);
        check('context menu renders and runs actions', r.menuButtons === 2 && r.menuDividers === 1 && r.menuActionRan && r.menuClosed);
        check('... a row\'s own menu opens beside it (right arrow, a click), goes back on the left arrow and runs its commands; a command shows its key',
            r.subShut && r.subOpen && r.subBeside && r.subBack && r.subRan && r.subKey === 'Enter', JSON.stringify([r.subShut, r.subOpen, r.subBeside, r.subBack, r.subRan, r.subKey]));
        check('... a photo\'s six turn and flip commands are under Turn and flip', r.subPhoto);
        check('... the flag row says what the symbol pointed at does, with its key',
            r.flagSay.idle === 'Flag and label' && /^Reject/.test(r.flagSay.pointed) && r.flagSay.back === 'Flag and label' && /^Red label/.test(r.flagSay.focused) && r.flagSay.labels, JSON.stringify(r.flagSay));
        check('ctrl+wheel zooms the grid', r.zoomChanged);
        check('the selection pill leaves the way it came (at its width, a fade and slide), then it\'s hidden', (r.barOut.going || !r.barOut.motion) && r.barOut.gone, JSON.stringify(r.barOut));
        check('opened from the grid, the viewer\'s buttons wait out of sight while the photo grows, then fade in', (r.ctlZoom.during || !r.ctlZoom.motion) && r.ctlZoom.after, JSON.stringify(r.ctlZoom));
        check('the size pill\'s icons are buttons, a step smaller and bigger, as clear as the other pills\' icons', r.sizeButtons.steps[1] === r.sizeButtons.steps[0] - 20 && r.sizeButtons.steps[2] === r.sizeButtons.steps[0] && r.sizeButtons.grid === `${r.sizeButtons.steps[0]}px` && r.sizeButtons.color, JSON.stringify(r.sizeButtons));
        await page.close();
    }

    // ---- 5d. UI customization, task pill, strip/status layout ----
    console.log('UI customization & task pill');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            localStorage.removeItem('jeditor.ui');

            // Default pill (2.0): Scan, Camera, Crop and Info (Scan and Camera
            // only in the apps); the rest in "More"
            const hc = document.getElementById('header-controls');
            const visible = [...hc.querySelectorAll('[data-hc]')]
                .filter(b => !b.classList.contains('hc-extra') && !b.classList.contains('hidden') && getComputedStyle(b).display !== 'none')
                .map(b => b.dataset.hc);
            out.defaultMain = visible.join(',');
            // Settings (the gear) last, just before ⋯
            const gear = document.getElementById('btn-customize');
            out.gearLast = gear.nextElementSibling === document.getElementById('btn-more');
            const extras = [...hc.querySelectorAll('.hc-extra')].map(b => b.dataset.hc);
            out.defaultExtras = extras.join(',');
            out.extrasHiddenCollapsed = getComputedStyle(document.getElementById('btn-toggle-fit')).display === 'none';
            document.getElementById('btn-more').click();
            out.extrasShownExpanded = getComputedStyle(document.getElementById('btn-toggle-fit')).display !== 'none';
            document.getElementById('btn-more').click();

            // Right-click on the pill: which it shows, ticked
            hc.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 40 }));
            const rows = [...document.querySelectorAll('#context-menu button')];
            const ticked = rows.filter(b => b.getAttribute('aria-checked') === 'true').map(b => b.textContent.trim());
            const heading = document.querySelector('#context-menu .ctx-heading');
            rows.find(b => b.textContent.trim() === 'Rescan folder').click();
            const onPill = app.uiPrefs.placement.refresh === 'main' && !document.getElementById('btn-refresh').classList.contains('hc-extra');
            app.uiPrefs.placement.refresh = 'more';
            app.applyUiPrefs();
            out.pillMenu = !!heading && heading.textContent === 'Show in the pill' && ticked.includes('Crop and straighten') && ticked.includes('Info') && !ticked.includes('Rescan folder')
                && rows.some(b => b.textContent.trim() === 'Customize…') && onPill;

            // Saved before 2.0: View, Rescan and History were on it; a
            // Full screen put there by hand stays
            const before = { ...app.defaultUiPrefs(), pill: undefined, order: ['scan', 'camera', 'info', 'view', 'refresh', 'crop', 'history'] };
            before.placement = { ...before.placement, view: 'main', refresh: 'main', history: 'main', fullscreen: 'main' };
            localStorage.setItem('jeditor.ui', JSON.stringify(before));
            app.loadUiPrefs();
            const pl = app.uiPrefs.placement;
            out.migrated = pl.view === 'more' && pl.refresh === 'more' && pl.history === 'more' && pl.fullscreen === 'main'
                && app.uiPrefs.order.indexOf('crop') < app.uiPrefs.order.indexOf('info');
            localStorage.removeItem('jeditor.ui');
            // Saved before Settings joined the pill (pill 2): it goes on, at
            // the end; once that's done (pill 3), taken off it stays off
            const two = { ...app.defaultUiPrefs(), pill: 2, order: ['scan', 'camera', 'crop', 'customize', 'info'] };
            two.placement = { ...two.placement, customize: 'more' };
            localStorage.setItem('jeditor.ui', JSON.stringify(two));
            app.loadUiPrefs();
            out.gearMigrated = app.uiPrefs.placement.customize === 'main' && app.uiPrefs.order[app.uiPrefs.order.length - 1] === 'customize';
            localStorage.setItem('jeditor.ui', JSON.stringify({ ...two, pill: 3 }));
            app.loadUiPrefs();
            out.gearStaysOff = app.uiPrefs.placement.customize === 'more';
            localStorage.removeItem('jeditor.ui');
            app.uiPrefs = app.defaultUiPrefs();
            app.applyUiPrefs();

            // Placement + order + vertical + scale via prefs
            app.uiPrefs.placement.fullscreen = 'main';
            app.uiPrefs.placement.refresh = 'hidden';
            app.uiPrefs.order = ['crop', 'info', 'view', 'refresh', 'history', 'fit', 'strip', 'fullscreen', 'customize'];
            app.uiPrefs.vertical = true;
            app.uiPrefs.scale = 1.2;
            app.saveUiPrefs();
            app.applyUiPrefs();
            out.reordered = [...hc.querySelectorAll('[data-hc]')].map(b => b.dataset.hc).slice(0, 3).join(',');
            out.refreshHidden = document.getElementById('btn-refresh').classList.contains('hidden');
            out.fullscreenMain = !document.getElementById('btn-fullscreen').classList.contains('hc-extra');
            out.vertical = hc.classList.contains('vertical');
            out.persisted = JSON.parse(localStorage.getItem('jeditor.ui')).scale === 1.2;
            out.scaleApplied = getComputedStyle(hc).zoom;

            // Thumbnail fit contain by default
            localStorage.removeItem('jeditor.ui');
            app.loadUiPrefs();
            app.applyUiPrefs();
            out.containDefault = document.getElementById('grid-view').classList.contains('thumb-contain');

            // Strip height
            app.setStripHeight(120);
            out.stripVar = getComputedStyle(document.documentElement).getPropertyValue('--strip-height').trim();

            // Info icon actually has its dot
            out.infoDot = document.getElementById('btn-info').innerHTML.includes('cy="8"');

            // Task pill: current task + hover list, stacking
            app.beginTask('t1', 'Rotating 3 photos…');
            app.beginTask('t2', 'Exporting 2/5');
            const pill = document.getElementById('loading-indicator');
            out.pillVisible = !pill.classList.contains('hidden');
            out.pillLabel = document.getElementById('loading-text').textContent;
            out.taskRows = document.querySelectorAll('#task-list .task-row').length;
            app.endTask('t1');
            out.afterOneEnd = document.getElementById('loading-text').textContent;
            // Readable whatever the photo looks like (it sits beside the photo)
            const contrast = () => {
                const cs = getComputedStyle(pill);
                const lum = (c) => { const m = c.match(/[\d.]+/g).map(Number); return 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]; };
                // See-through glass: its band keeps the words readable (6b measures it on screen)
                if (Number((cs.backgroundColor.match(/[\d.]+/g) || [])[3] ?? 1) < 0.5) return /contrast\(/.test(cs.backdropFilter) && /brightness\(/.test(cs.backdropFilter) ? 255 : 0;
                return Math.abs(lum(cs.backgroundColor) - lum(cs.color));
            };
            document.documentElement.dataset.theme = 'light';
            out.pillContrastLight = contrast();
            document.documentElement.dataset.theme = 'dark';
            out.pillContrastDark = contrast();
            app.endTask('t2');
            out.pillHidden = pill.classList.contains('hidden');
            return out;
        });
        check('default pill: Crop and Info (Scan and Camera too in the apps), then Settings, then More', r.defaultMain === 'crop,info,customize' && r.gearLast, JSON.stringify([r.defaultMain, r.gearLast]));
        check('the pill\'s right-click: what it shows, ticked; one picked goes on it; Customize… goes to Settings', r.pillMenu, JSON.stringify(r.pillMenu));
        check('2.0\'s pill, once: the view switch, Rescan and History move to More, Crop before Info; other choices stay', r.migrated, JSON.stringify(r.migrated));
        // (Adjust and Paint too: the mode switch has them)
        check('extras live in More (view, rescan, adjust, paint, history, fit, strip, fullscreen, dupes, convert, keys, whatsnew)', r.defaultExtras === 'view,refresh,adjust,paint,history,fit,strip,fullscreen,dupes,convert,keys,whatsnew', r.defaultExtras);
        check('Settings on the pill, once (pill 3): moved there and to its end, before More; taken off after, it stays off', r.gearMigrated && r.gearStaysOff, JSON.stringify([r.gearMigrated, r.gearStaysOff]));
        check('More expander shows/hides extras', r.extrasHiddenCollapsed && r.extrasShownExpanded);
        // (Adjust, newer than that saved order, goes after Crop, and Paint after it)
        check('reorder + hide + promote via prefs', r.reordered === 'crop,info,notes' && r.refreshHidden && r.fullscreenMain,
            JSON.stringify({ o: r.reordered, h: r.refreshHidden, f: r.fullscreenMain }));
        check('vertical pill + scale + persistence', r.vertical && r.persisted && parseFloat(r.scaleApplied) === 1.2,
            JSON.stringify({ v: r.vertical, p: r.persisted, z: r.scaleApplied }));
        check('thumbnail fit (contain) on by default', r.containDefault);
        check('strip height adjustable', r.stripVar === '120px', r.stripVar);
        check('info icon has its dot', r.infoDot);
        check('task pill shows current task with count', r.pillVisible && r.pillLabel === 'Exporting 2/5 (+1)' && r.taskRows === 2,
            JSON.stringify({ l: r.pillLabel, rows: r.taskRows }));
        check('task pill readable over light and dark photos', r.pillContrastLight > 150 && r.pillContrastDark > 150,
            JSON.stringify({ light: r.pillContrastLight, dark: r.pillContrastDark }));
        check('task pill updates and clears', r.afterOneEnd === 'Exporting 2/5' && r.pillHidden,
            JSON.stringify({ a: r.afterOneEnd, hid: r.pillHidden }));
        await page.close();
    }

    // ---- 6. Appearance: theme, density, glass, surround; glass never follows the photo ----
    console.log('appearance settings');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const root = document.documentElement;
            const css = (v) => getComputedStyle(root).getPropertyValue(v).trim();
            localStorage.removeItem('jeditor.ui');
            app.loadUiPrefs();
            app.applyUiPrefs();
            out.defaults = [root.dataset.theme, root.dataset.density, root.dataset.glass, root.dataset.surround].join(',');
            out.systemTheme = matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
            out.themePref = app.uiPrefs.theme;

            // Settings opens on Ctrl+, from the start screen, and its radios apply at once
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', ctrlKey: true, bubbles: true }));
            out.opened = app.isSettingsOpen();
            const pick = (name, value) => {
                const r = document.querySelector(`input[name="${name}"][value="${value}"]`);
                r.checked = true;
                r.dispatchEvent(new Event('change', { bubbles: true }));
            };
            pick('set-theme', 'light');
            pick('set-density', 'comfortable');
            pick('set-glass', 'opaque');
            pick('set-surround', 'grey');
            out.applied = [root.dataset.theme, root.dataset.density, root.dataset.glass, root.dataset.surround].join(',');
            out.lightText = css('--text-1') === '#171717';
            out.comfortable = css('--fs-body') === '14px';
            out.subtleGlass = css('--glass-filter') === 'none';
            out.surround = getComputedStyle(document.getElementById('main-view')).backgroundColor;
            out.saved = JSON.parse(localStorage.getItem('jeditor.ui'));
            // A page at a time: General first (as in macOS); Messages on a click, and it's
            // where Settings opens next time; no Updates page outside the Windows app
            const shownPage = () => [...document.querySelectorAll('#settings-panel .settings-section')].filter(x => getComputedStyle(x).display !== 'none').map(x => x.dataset.page).join();
            out.firstPage = shownPage();
            document.querySelector('.settings-nav [data-page="messages"]').click();
            out.messagesPage = shownPage() + ' ' + document.querySelector('.settings-nav [data-page="messages"]').getAttribute('aria-selected');
            out.noUpdates = getComputedStyle(document.querySelector('.settings-nav [data-page="updates"]')).display === 'none';
            // Esc closes it
            document.getElementById('settings-panel').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            out.closed = !app.isSettingsOpen();
            app.toggleCustomizePanel(true);
            out.reopenedOn = shownPage();
            // Arrow keys move between pages (Auto crop's is hidden: an experiment, off)
            const tab = document.querySelector('.settings-nav [data-page="messages"]');
            tab.focus();
            tab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
            out.arrowPage = shownPage() + ' ' + (document.activeElement && document.activeElement.dataset.page);
            app.showSettingsPage('appearance');
            app.toggleCustomizePanel(false);

            // Window background is the Windows app's: hidden here, and the window stays solid
            out.backdropHidden = ['set-backdrop-row', 'set-transparency-row'].every(id => getComputedStyle(document.getElementById(id)).display === 'none');
            out.solidWindow = !root.classList.contains('backdrop') && getComputedStyle(document.body).backgroundColor === 'rgb(232, 232, 232)';
            out.oldGlass = ['rich', 'subtle', 'off', 'liquid'].map(g => { localStorage.setItem('jeditor.ui', JSON.stringify({ glass: g })); app.loadUiPrefs(); return app.uiPrefs.glass; }).join();
            out.glassOptions = [...document.querySelectorAll('input[name="set-glass"]')].map(i => i.value).join();
            localStorage.setItem('jeditor.ui', JSON.stringify({ backdrop: 'glass', transparency: 500 }));
            app.loadUiPrefs();
            out.badBackdrop = [app.uiPrefs.backdrop, app.uiPrefs.transparency].join();

            // The glass no longer follows the photo: no sampler, no classes
            out.noSampler = typeof app.analyzeImageBrightness === 'undefined' && typeof app.applyGlass === 'undefined';
            out.noGlassClasses = !document.body.className.includes('glass-light');

            localStorage.removeItem('jeditor.ui');
            app.loadUiPrefs();
            app.applyUiPrefs();
            return out;
        });
        check('appearance defaults: the system\'s light or dark, compact, crystal glass, theme surround', r.defaults === `${r.systemTheme},compact,crystal,auto` && r.themePref === 'system', r.defaults);
        check('glass saved before carries over: rich (the old default) is Crystal, Subtle and Off are Opaque; Off is gone from Settings',
            r.oldGlass === 'crystal,opaque,opaque,liquid' && r.glassOptions === 'crystal,liquid,clear,opaque,lens', JSON.stringify([r.oldGlass, r.glassOptions]));
        check('Ctrl+, opens Settings; Esc closes it', r.opened && r.closed, JSON.stringify({ o: r.opened, c: r.closed }));
        check('Settings: a page at a time, General first; a click (or the arrow keys) changes page, and it opens on the last page used', r.firstPage === 'general' && r.messagesPage === 'messages true' && r.noUpdates && r.reopenedOn === 'messages' && r.arrowPage === 'projects projects', JSON.stringify([r.firstPage, r.messagesPage, r.noUpdates, r.reopenedOn, r.arrowPage]));
        check('theme, density, glass and surround apply and are remembered',
            r.applied === 'light,comfortable,opaque,grey' && r.lightText && r.comfortable && r.subtleGlass &&
            r.surround === 'rgb(118, 118, 118)' && r.saved.theme === 'light' && r.saved.density === 'comfortable' &&
            r.saved.glass === 'opaque' && r.saved.surround === 'grey', JSON.stringify(r));
        check('the glass is fixed: it no longer follows the photo', r.noSampler && r.noGlassClasses);
        {
            // Settings → Glass strength (the owner, 22 November): 25% to start
            // with (26 November; 75% before, and a saved 75 is moved to 25
            // once), live, remembered; off for Opaque, which has none
            const g = await page.evaluate(async () => {
                const out = {};
                const root = document.documentElement;
                localStorage.removeItem('jeditor.ui');
                app.loadUiPrefs(); app.applyUiPrefs();
                out.start = app.uiPrefs.glassStrength;
                out.want = [String(app.glassK(25)), String(app.glassK(30)), app.glassK(0), app.glassK(100)];
                out.k0 = root.style.getPropertyValue('--glass-k');
                const range = document.getElementById('cust-glass-strength');
                range.value = '30';
                range.dispatchEvent(new Event('input', { bubbles: true }));
                out.k = root.style.getPropertyValue('--glass-k');
                out.label = document.getElementById('cust-glass-strength-out').textContent;
                out.filter30 = getComputedStyle(root).getPropertyValue('--glass-filter').trim();
                out.saved = JSON.parse(localStorage.getItem('jeditor.ui') || '{}').glassStrength;
                app.uiPrefs.glass = 'opaque'; app.applyUiPrefs();
                out.offForOpaque = range.disabled;
                app.uiPrefs.glass = 'crystal'; app.uiPrefs.glassStrength = 75; app.applyUiPrefs();
                out.onAgain = !range.disabled;
                out.filter75 = getComputedStyle(root).getPropertyValue('--glass-filter').trim();
                // Saved before 2.0's 25%: the old start (75) moves to 25, once;
                // any other strength, or a 75 chosen since, stays
                const loaded = (saved) => { localStorage.setItem('jeditor.ui', JSON.stringify(saved)); app.loadUiPrefs(); return app.uiPrefs.glassStrength; };
                out.moved = [loaded({ glassStrength: 75 }), loaded({ glassStrength: 60 }), loaded({ glassStrength: 75, glassV: 2 }), loaded({ glassStrength: 100 })].join();
                localStorage.removeItem('jeditor.ui');
                app.loadUiPrefs(); app.applyUiPrefs();
                return out;
            });
            check('Settings → Glass strength: 25% to start with, changes the glass live and is remembered; off with Opaque glass',
                g.start === 25 && g.k0 === g.want[0] && g.k === g.want[1] && g.want[2] === 0 && g.want[3] === 1 && g.label === '30%' && g.saved === 30 && g.filter30 !== g.filter75 && g.offForOpaque && g.onAgain, JSON.stringify(g));
        check('... saved before 2.0, the old 75% start moves to 25% once; a strength chosen otherwise stays', g.moved === '25,60,75,100', g.moved);
        }
        check('window background: not in a browser, solid; bad saved values ignored',
            r.backdropHidden && r.solidWindow && r.badBackdrop === 'none,50', JSON.stringify(r));
        check('appearance suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('liquid glass (liquid.js)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const cdp = await page.context().newCDPSession(page);
        const media = (features) => cdp.send('Emulation.setEmulatedMedia', { features });
        const state = () => page.evaluate(async () => {
            await new Promise(r => setTimeout(r, 150));
            const el = document.getElementById('lg-probe');
            const cs = getComputedStyle(el);
            return { bends: document.documentElement.classList.contains('liquid-bends'), filter: cs.backdropFilter, bg: cs.backgroundColor };
        });
        await media([{ name: 'prefers-reduced-transparency', value: 'no-preference' }, { name: 'prefers-contrast', value: 'no-preference' }]);
        // A message that comes and goes: liquid.js finds it when it's added
        await page.evaluate(() => {
            app.uiPrefs.glass = 'liquid'; app.applyUiPrefs();
            const t = document.createElement('div');
            t.id = 'lg-probe'; t.className = 'toast'; t.textContent = 'Probe';
            t.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:44px;display:block;opacity:1;transform:none';
            document.body.appendChild(t);
        });
        const on = await state();
        const map = await page.evaluate(() => {
            const f = document.querySelector('svg filter[id^="lg-"]');
            return f && [f.getAttribute('x'), f.getAttribute('width'), f.getAttribute('color-interpolation-filters'), !!f.querySelector('feDisplacementMap')].join();
        });
        await page.evaluate(() => { app.uiPrefs.glass = 'crystal'; app.applyUiPrefs(); });
        const crystal = await state();
        await page.evaluate(() => { app.uiPrefs.glass = 'liquid'; app.applyUiPrefs(); });
        await media([{ name: 'prefers-reduced-transparency', value: 'reduce' }]);
        const reduced = await state();
        await media([{ name: 'prefers-contrast', value: 'more' }]);
        const contrast = await state();
        await media([]);
        const skinned = await page.evaluate(async () => {
            document.documentElement.dataset.skin = 'xp';
            await new Promise(r => setTimeout(r, 50));
            const b = document.documentElement.classList.contains('liquid-bends');
            delete document.documentElement.dataset.skin;
            return b;
        });
        check('Liquid bends what\'s under its edges: an SVG filter of its own size in front of the blur', on.bends && /^url\("#lg-\d+"\) blur/.test(on.filter) && map === '0,1,sRGB,true', JSON.stringify([on, map]));
        check('only Liquid bends', !crystal.bends && !/url/.test(crystal.filter), JSON.stringify(crystal));
        check('Reduce transparency and Increase contrast: no bend, the glass solid', [reduced, contrast].every(x => !x.bends && x.filter === 'none' && /^rgb\(/.test(x.bg)), JSON.stringify([reduced, contrast]));
        check('a theme on: no bend', !skinned);
        // The corners: the bend turns round them, with no crease. Read
        // back from the maps (red: how far across, green: how far down)
        const corners = await page.evaluate(async () => {
            await new Promise(r => setTimeout(r, 300));
            const read = async (w, h, r, bezel) => {
                const im = new Image();
                im.src = Liquid.map(w, h, r, bezel);
                await im.decode();
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const g = c.getContext('2d');
                g.drawImage(im, 0, 0);
                return (x, y) => [...g.getImageData(x, y, 1, 1).data.slice(0, 2)].map(v => v - 128);
            };
            // A sidebar (16px corners, the band 24px): a step either side
            // of the diagonal, 18px in from the corner, the bend about the
            // same and both ways (it was across on one side, down on the other)
            const rail = await read(290, 400, 16, 24);
            const a = rail(18, 19), b = rail(19, 18);
            // A pill (the probe, 44px high): its band and bend short of its
            // middle, so the middle, where its words are, stays still
            const key = Liquid.parts.get(document.getElementById('lg-probe')) || '';
            const [, bezel, depth] = (key.match(/b(\d+)d(\d+)/) || []).map(Number);
            const pill = await read(300, 44, 22, bezel);
            return { a, b, bezel, depth, middle: pill(150, 22) };
        });
        const near = (p, q) => p.every((v, i) => Math.abs(v - q[i]) <= 12);
        check('Liquid: the bend turns round a corner with no crease (sidebar, menu)', corners.a.every(v => v > 5) && near(corners.a, corners.b), JSON.stringify(corners));
        check('Liquid: a pill\'s middle stays still, its ends bent no further than its middle', corners.bezel <= 17 && corners.depth <= 13 && corners.middle.every(v => v === 0), JSON.stringify(corners));
        await page.evaluate(() => document.getElementById('lg-probe').remove());
        check('liquid glass: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // The thumbnail size in each theme: the themes lay the grid out their
    // own way, and once set their tiles' size without the slider's
    console.log('themes: the thumbnail size changes the tiles');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        // Themes are the desktop apps': a stand-in app with them, which
        // answers anything else with nothing (as design/themes/audit.js)
        await page.addInitScript(() => {
            const answers = { platform: 'windows', features: ['themes'], titleBar() {}, windowAction() {}, setState() {}, watchLog() {} };
            window.JEditorNative = new Proxy(answers, { get: (t, k) => k in t ? t[k] : (typeof k === 'string' && !k.startsWith('on') ? async () => [] : undefined) });
        });
        await page.reload({ waitUntil: 'networkidle' });
        await page.evaluate(PAGE_HELPERS);
        await page.evaluate(async () => {
            const dir = makeDir('Sizes');
            for (let i = 1; i <= 12; i++) {
                const h = makeHandle(`t${i}.jpg`, await makeRealJpeg(300, 200, { color: `hsl(${i * 30},60%,50%)` }), 'image/jpeg');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            Experiments.set('themes', true);
        });
        for (const theme of ['xp/royale', 'snow/finder', 'mac84/finder']) {
            const r = await page.evaluate(async (theme) => {
                const wait = (ms) => new Promise(res => setTimeout(res, ms));
                Themes.choose(theme);
                await wait(300);
                const skin = document.documentElement.dataset.skin;
                if (document.body.dataset.view === 'single') document.getElementById('btn-toggle-view').click();
                await wait(300);
                const slider = document.getElementById('grid-size-slider');
                const tile = () => Math.round(document.querySelector('#grid-view .grid-item').getBoundingClientRect().width);
                const set = async (v) => { slider.value = v; slider.dispatchEvent(new Event('input', { bubbles: true })); await wait(100); return tile(); };
                const out = { skin, start: await set(150) };
                out.big = await set(300);
                out.small = await set(80);
                // Ctrl+wheel (a mouse's notches), up: bigger
                const grid = document.getElementById('grid-view');
                for (let i = 0; i < 3; i++) grid.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
                await wait(100);
                out.wheel = tile();
                await set(150);
                return out;
            }, theme);
            check(`${theme}: the size slider and Ctrl+wheel change the thumbnails`, r.skin === theme.split('/')[0] && r.big > r.start + 40 && r.small < r.start - 30 && r.wheel > r.small + 20, JSON.stringify(r));
        }
        check('themes, thumbnail size: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // The ring, the tick, the flags and the shadow sit on the photo, not on
    // the corners of the square round it (script.js: fitTile)
    console.log('the accent shows where you are');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(() => {
            const out = {};
            // A color as the browser paints it
            const px = (c) => { const x = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d'); x.fillStyle = c; x.fillRect(0, 0, 1, 1); return [...x.getImageData(0, 0, 1, 1).data].slice(0, 3); };
            const lum = (v) => v.map(n => (n /= 255) <= 0.03928 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4).reduce((t, n, i) => t + n * [0.2126, 0.7152, 0.0722][i], 0);
            // The parts as the page makes them, with no photo open
            const make = (outer, inner, html) => { const o = document.createElement('div'); o.className = outer; o.innerHTML = html; document.body.appendChild(o); return o.querySelector(inner); };
            const tool = make('paint-tools', '.paint-tool', '<button class="paint-tool" aria-pressed="true"></button>');
            const mode = make('folder-rail', '.on', '<div class="mode-row"><div class="mode-seg"><button class="on"></button></div></div>');
            tool.style.transition = mode.style.transition = 'none';
            for (const theme of ['light', 'dark']) {
                app.uiPrefs.theme = theme;
                app.applyAppearance();
                const cs = getComputedStyle(tool), a = lum(px(cs.color)), b = lum(px(cs.backgroundColor));
                const c = px(getComputedStyle(mode).color);
                out[theme] = { icon: px(cs.color).join(), contrast: +((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)).toFixed(1), modeIsBlue: c[2] > c[0] + 40 };
            }
            return out;
        });
        check('the tool in hand: white on the accent, light and dark', ['light', 'dark'].every(t => r[t].icon === '255,255,255' && r[t].contrast >= 4.5), JSON.stringify(r));
        check('the mode you\'re in is the accent', r.light.modeIsBlue && r.dark.modeIsBlue, JSON.stringify(r));
        check('accent: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('Adjust: a calm panel, its parts in line');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1400, height: 900 });
        const r = await page.evaluate(async () => {
            const wait = (ms) => new Promise(res => setTimeout(res, ms));
            const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
            document.getElementById('main-interface').classList.remove('hidden');
            app.files = [makeFakeFile('a.jpg', await makeRealJpeg(600, 400), 'image/jpeg')];
            app.renderThumbnails();
            app.openSingle(app.files[0]);
            await wait(300);
            await app.enterAdjust();
            for (let i = 0; i < 100 && !Adjust.ready; i++) await wait(30);
            const $ = (id) => document.getElementById(id), box = (e) => e.getBoundingClientRect(), out = {};
            const say = async (density) => {
                app.uiPrefs.density = density;
                app.applyAppearance();
                await wait(150);
                const rows = [...document.querySelectorAll('#adj-light .adj-row')];
                return { panel: Math.round(box($('adj-panel')).width), row: Math.round(box(rows[1]).top - box(rows[0]).top) };
            };
            out.comfortable = await say('comfortable');
            out.compact = await say('compact');
            // The levels' end handles: whole, at the histogram's own edges, and dragged from there
            const cv = $('adj-levels'), h = box($('adj-hist')), c = box(cv);
            out.levels = near(Adjust.levelAt(cv, h.left), 0, 0.01) && near(Adjust.levelAt(cv, h.right), 1, 0.01) && h.left - c.left >= 6 && c.right - h.right >= 6 && c.right <= box($('adj-panel')).right;
            // A wheel's lightness under its own wheel
            document.querySelector('.adj-sec[data-reset="grading"]').open = true;
            await wait(100);
            out.wheels = [...document.querySelectorAll('#adj-wheels .adj-wheel')].map(w => { const a = box(w.querySelector('canvas')), b = box(w.querySelector('.adj-range')); return near(a.left + a.width / 2, b.left + b.width / 2, 3) && b.width > 50; });
            // Light to dark: the curve is drawn again
            document.querySelector('.adj-sec[data-reset="curve"]').open = true;
            app.uiPrefs.theme = 'light'; app.applyAppearance(); await wait(150);
            const a = $('adj-curve').toDataURL();
            app.uiPrefs.theme = 'dark'; app.applyAppearance(); await wait(150);
            out.redrawn = a !== $('adj-curve').toDataURL();
            return out;
        });
        check('Compact: the panel is slimmer and its sliders closer; Comfortable keeps its sizes', r.compact.panel === 280 && r.compact.row === 26 && r.comfortable.panel === 300 && r.comfortable.row === 32, JSON.stringify(r));
        check('the levels\' end handles are whole and at the histogram\'s edges', r.levels, JSON.stringify(r));
        check('a wheel\'s lightness slider is under its wheel', r.wheels.length > 2 && r.wheels.every(Boolean), JSON.stringify(r));
        check('light to dark: the curve is drawn again', r.redrawn, JSON.stringify(r));
        check('calm panel: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('Paint: its panel matches Adjust\'s');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1400, height: 900 });
        const r = await page.evaluate(async () => {
            const wait = (ms) => new Promise(res => setTimeout(res, ms));
            document.getElementById('main-interface').classList.remove('hidden');
            app.files = [makeFakeFile('a.jpg', await makeRealJpeg(600, 400), 'image/jpeg')];
            app.renderThumbnails();
            app.openSingle(app.files[0]);
            await wait(300);
            Modes.go('paint');
            const rows = () => [...document.querySelectorAll('#paint-layer-list .paint-layer')];
            for (let i = 0; i < 100 && !rows().length; i++) await wait(50);
            document.getElementById('paint-layer-add').click();
            await wait(200);
            const box = (e) => e.getBoundingClientRect(), mid = (e) => box(e).top + box(e).height / 2;
            const out = { width: Math.round(box(document.getElementById('paint-panel')).width), rows: rows().map(l => Math.round(box(l).height)) };
            // The eye, the thumbnail and the name on one line
            out.line = Math.max(...rows().map(l => { const at = [l.querySelector('.paint-eye svg'), l.querySelector('canvas'), l.querySelector('.paint-layer-name')].map(mid); return Math.max(...at) - Math.min(...at); }));
            out.one = rows().filter(l => getComputedStyle(l).backgroundColor !== 'rgba(0, 0, 0, 0)').length;
            const round = () => [...document.querySelectorAll('.paint-swatch, #paint-palette button')].every(b => getComputedStyle(b).borderRadius === '50%' && Math.abs(box(b).width - box(b).height) < 1);
            out.round = round();
            // ...with a wider system font too (Linux)
            const wide = document.createElement('style');
            wide.textContent = '.paint-colors .btn { font-family: "DejaVu Sans", Verdana, sans-serif !important; font-size: 13px !important; }';
            document.head.append(wide);
            out.roundWide = round();
            const row = document.querySelector('.paint-colors');
            out.fits = row.scrollWidth <= row.clientWidth;
            return out;
        });
        check('a layer is one line, the one you\'re on the only one filled in', r.rows.length >= 3 && r.rows.every(h => h === 38) && r.line <= 1.5 && r.one === 1, JSON.stringify(r));
        check('as wide as Adjust\'s, its colors round', r.width === 280 && r.round && r.roundWide && r.fits, JSON.stringify(r));
        check('Paint\'s panel: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('one set of timings, and nothing small to hit');
    {
        // Every quick move in style.css is one of tokens.css's three times
        // (what's left: loops, the guide's little films, the wheel's own zoom)
        const css = fs.readFileSync(path.join(ROOT, 'app', 'style.css'), 'utf8');
        const loose = css.split('\n').filter(l => /^\s*transition:/.test(l) && /\d(ms|s)\b/.test(l.replace(/opacity 0\.05s ease|visibility 0s|var\([^)]*\)/g, '')) && !/0\.08s|0\.6s|380ms/.test(l));
        check('transitions take their time from tokens.css', loose.length === 0, loose.map(l => l.trim()).join(' | '));
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1400, height: 900 });
        const r = await page.evaluate(async () => {
            const wait = (ms) => new Promise(res => setTimeout(res, ms));
            document.getElementById('main-interface').classList.remove('hidden');
            app.files = [makeFakeFile('a.jpg', await makeRealJpeg(600, 400), 'image/jpeg')];
            app.renderThumbnails();
            app.openSingle(app.files[0]);
            await wait(300);
            await app.enterAdjust();
            for (let i = 0; i < 100 && !Adjust.ready; i++) await wait(30);
            await wait(200);
            const box = (e) => e.getBoundingClientRect(), out = {};
            // How far up and down from its middle a click still gets it
            const reach = (e) => { const b = box(e), x = b.left + b.width / 2, y = b.top + b.height / 2; let n = 0; for (const s of [-1, 1]) for (let d = 0; d < 20 && e.contains(document.elementFromPoint(x, y + s * d)); d += 0.5) n += 0.5; return n; };
            out.modes = [...document.querySelectorAll('.mode-row.float .mode-seg > button, #mode-seg > button')].filter(b => box(b).width).map(reach);
            out.slider = reach(document.querySelector('#adj-light .adj-range'));
            // The highlight: under the part you're in, and glides to the next
            const tabs = document.getElementById('adj-panes'), hl = tabs.querySelector('.seg-glide');
            const off = () => { const on = box(tabs.querySelector('[aria-selected="true"]')), h = box(hl); return Math.abs(h.left - on.left) + Math.abs(h.width - on.width); };
            out.first = off();
            tabs.querySelector('[data-pane="heal"]').click();
            await wait(400);
            out.next = off();
            out.times = getComputedStyle(hl).transitionDuration;
            return out;
        });
        check('small controls take a click 24 px tall', r.modes.length === 3 && r.modes.every(n => n >= 23.5) && r.slider >= 23.5, JSON.stringify(r));
        check('Adjust\'s highlight is under the part you\'re in, and glides to the next', r.first < 1.5 && r.next < 1.5 && /0\.18s/.test(r.times), JSON.stringify(r));
        check('timings: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('the film strip shows whole photos at their own shapes');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        // A small folder, and a huge one (only the photos in view are built)
        for (const n of [30, 1200]) {
            const r = await page.evaluate(async (n) => {
                const wait = (ms) => new Promise(res => setTimeout(res, ms));
                const near = (a, b, d = 1.5) => Math.abs(a - b) <= d;
                app.uiPrefs.thumbContain = true;
                app.uiPrefs.stripHeight = 0;
                app.applyUiPrefs();
                const bytes = [await makeRealJpeg(300, 200), await makeRealJpeg(200, 300), await makeRealJpeg(400, 200)];
                app.files = Array.from({ length: n }, (_, i) => makeFakeFile(`s${String(i).padStart(4, '0')}.jpg`, bytes[i % 3], 'image/jpeg'));
                document.getElementById('main-interface').classList.remove('hidden');
                app.sortFiles(false);
                app.renderThumbnails();
                const f = app.files, strip = document.getElementById('thumbnail-strip');
                const at = (i) => f[i]._stripEl;
                const loaded = async () => { for (let k = 0; k < 100; k++) { await wait(50); const v = [...strip.querySelectorAll('.thumb-item')].filter(e => { const b = e.getBoundingClientRect(); return b.right > 0 && b.left < innerWidth; }); if (v.length && v.every(e => { const i = e.querySelector('img'); return i && i.naturalWidth; })) break; } await wait(80); };
                const middle = (i) => { const b = at(i).getBoundingClientRect(), s = strip.getBoundingClientRect(); return b.left + b.width / 2 - s.left - s.width / 2; };
                const out = { n, windowed: !!app._stripWin };
                app.openSingle(f[15]);
                await loaded();
                const h = at(15).offsetHeight;
                out.height = strip.offsetHeight;
                out.shapes = near(at(15).offsetWidth, h * 1.5) && near(at(16).offsetWidth, h / 1.5) && near(at(17).offsetWidth, h * 2);
                out.middle = near(middle(15), 0, 3);
                // Scrolled by hand: photos taking their shape don't move the ones in view
                strip.scrollLeft = 0;
                await loaded();
                strip.scrollLeft = at(1).offsetLeft + 4; // (the first one just out of view)
                await wait(80);
                const mark = at(4), was = mark.getBoundingClientRect().left;
                f[0]._thumbShape = 1;
                at(0).querySelector('img').remove();
                app.setStripShape(at(0), 1);
                await wait(80);
                out.still = near(mark.getBoundingClientRect().left, was, 1.5) && near(at(0).offsetWidth, h);
                // Turned on its side: its item turns too, and the photo fills it
                app.openSingle(f[15]);
                await loaded();
                app.turnThumb(at(15).querySelector('img'), 90);
                f[15].pendingRotation = 90;
                app.applyPreviewRotation(f[15]);
                await wait(300);
                const b = at(15).getBoundingClientRect(), i = at(15).querySelector('img').getBoundingClientRect();
                out.turned = near(b.width, h / 1.5) && near(i.width, b.width) && near(i.height, b.height) && near(i.left, b.left) && near(middle(15), 0, 3);
                f[15].pendingRotation = 0;
                app.applyPreviewRotation(f[15]);
                // Filled squares, and back
                app.toggleThumbnailFit();
                await wait(150);
                out.squares = near(at(16).offsetWidth, h) && near(at(17).offsetWidth, h) && near(middle(15), 0, 3);
                app.toggleThumbnailFit();
                await wait(150);
                out.whole = near(at(17).offsetWidth, h * 2) && near(middle(15), 0, 3);
                // Dragged taller, then its usual height again
                app.setStripHeight(120);
                await wait(150);
                out.tall = strip.offsetHeight === 120 && near(at(17).offsetWidth, 208, 2);
                app.elements.stripResize.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
                await wait(150);
                out.usual = strip.offsetHeight === out.height && app.uiPrefs.stripHeight === 0;
                // The last one
                app.openSingle(f[n - 1]);
                await loaded();
                const e = at(n - 1).getBoundingClientRect(), s = strip.getBoundingClientRect();
                out.last = at(n - 1).classList.contains('active') && e.right <= s.right && e.right > s.right - 40;
                return out;
            }, n);
            const ok = ['shapes', 'middle', 'still', 'turned', 'squares', 'whole', 'tall', 'usual', 'last'].filter(k => !r[k]);
            check(`${n} photos: each at its own shape, the open one in the middle, and steady as they load`, !ok.length && r.height === 56 && r.windowed === (n > 1000), JSON.stringify(r));
        }
        check('film strip: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('menus: compact ones are as tight as the pills');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const say = (density) => {
                app.uiPrefs.density = density;
                app.applyAppearance();
                app.openContextMenu([['Crop and straighten', () => {}], ['Ticked', () => {}, false, true], ['Not ticked', () => {}, false, false]], 200, 120);
                document.getElementById('context-menu').style.animation = 'none';
                const rows = [...document.querySelectorAll('#context-menu > button')];
                const words = rows.map(b => { const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT); const g = document.createRange(); g.selectNodeContents(w.nextNode()); return Math.round(g.getBoundingClientRect().left); });
                const out = { heights: rows.map(b => Math.round(b.getBoundingClientRect().height)), spread: Math.max(...words) - Math.min(...words) };
                app.closeContextMenu();
                return out;
            };
            return { compact: say('compact'), comfortable: say('comfortable') };
        });
        check('a row is 30 px in Compact, 44 in Comfortable', r.compact.heights.every(h => h === 30) && r.comfortable.heights.every(h => h === 44), JSON.stringify(r));
        check('... with a ticked row\'s words under the others\'', r.compact.spread <= 3 && r.comfortable.spread <= 3, JSON.stringify(r));
        check('menus: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('grid: what marks a photo is on the photo itself');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (f) => { for (let i = 0; i < 150 && !f(); i++) await sleep(20); };
            const dir = makeDir('Shapes');
            for (const [n, w, h] of [['tall.jpg', 200, 300], ['wide.jpg', 300, 150]]) dir._files.set(n, makeHandle(n, await makeRealJpeg(w, h, { color: '#37a' }), 'image/jpeg'));
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            const file = (n) => app.files.find(f => f.name === n), tile = (n) => file(n)._gridEl;
            await until(() => app.files.length === 2 && tile('tall.jpg') && tile('tall.jpg')._shape && tile('wide.jpg')._shape);
            const box = (n) => {
                const t = tile(n).getBoundingClientRect(), i = tile(n).querySelector('img').getBoundingClientRect(), b = tile(n).querySelector('.tile-flags');
                const f = b && b.getBoundingClientRect();
                return { shape: +(i.width / i.height).toFixed(2), full: Math.abs(Math.max(i.width, i.height) - t.width) < 1, flag: f && [Math.round(i.right - f.right), Math.round(f.top - i.top)].join() };
            };
            for (const n of ['tall.jpg', 'wide.jpg']) { file(n)._flags = { star: true }; Flags.decorate(tile(n), file(n)); }
            app.selection = new Set([file('tall.jpg')]);
            app.updateSelectionUI();
            await sleep(300);
            const out = { tall: box('tall.jpg'), wide: box('wide.jpg') };
            const img = tile('tall.jpg').querySelector('img');
            out.ring = getComputedStyle(img).outlineStyle === 'solid' && getComputedStyle(tile('tall.jpg')).boxShadow === 'none';
            // Turned on its side while the turned one is made
            app.turnThumb(img, 90);
            await sleep(300);
            out.turned = box('tall.jpg');
            app.turnThumb(img, 0);
            await sleep(300);
            out.back = box('tall.jpg');
            // Squares filled: the square's corners are the photo's
            app.elements.gridView.classList.remove('thumb-contain');
            await sleep(50);
            out.filled = box('tall.jpg');
            return out;
        });
        check('grid: a photo fills its square one way and keeps its own shape', r.tall.shape === 0.67 && r.wide.shape === 2 && r.tall.full && r.wide.full, JSON.stringify(r));
        check('grid: the flags are in the photo\'s corner, the ring round the photo', r.tall.flag === '6,6' && r.wide.flag === '6,6' && r.ring, JSON.stringify(r));
        check('grid: they follow a photo turned on its side, and back', r.turned.shape === 1.5 && r.turned.flag === '6,6' && r.back.shape === 0.67 && r.back.flag === '6,6', JSON.stringify(r));
        check('grid: with squares filled they\'re in the square\'s corner', r.filled.shape === 1 && r.filled.flag === '6,6', JSON.stringify(r));
        check('grid marks: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('motion: a photo selected bounces (motion.js)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const r = await page.evaluate(async () => {
            const out = {};
            const files = Array.from({ length: 12 }, (_, i) => makeFakeFile(`m${i}.jpg`, makeJpegBytes(), 'image/jpeg'));
            app.files = files;
            app.dirHandle = null;
            app.setView('grid');
            app.renderGrid({ sync: true });
            await new Promise(r => setTimeout(r, 100));
            let n = 0;
            const real = Motion.bounce;
            Motion.bounce = function (el) { n++; return real.call(this, el); };
            const select = (list) => { app.selection = new Set(list); app.updateSelectionUI(); const got = n; n = 0; return got; };
            out.on = Motion.on();
            out.one = select([files[0]]);
            out.added = select([files[0], files[1]]); // Ctrl-click: only the new one
            out.moved = select([files[2]]); // the arrow keys
            out.all = select(files); // Select all: calm
            select([]);
            out.range = select(files.slice(0, 8)); // a long Shift range: calm
            select([]);
            document.documentElement.dataset.motion = 'off';
            out.off = select([files[3]]);
            document.documentElement.dataset.motion = 'on';
            const tile = files[4]._gridEl;
            select([]);
            tile.click();
            out.clickOnce = tile.getAnimations().length; // a click that selects it bounces it once, not twice
            Motion.bounce = real;
            return out;
        });
        check('a photo selected bounces, by click, keys or Ctrl-click: only the ones just selected', r.on && r.one === 1 && r.added === 1 && r.moved === 1 && r.clickOnce === 1, JSON.stringify(r));
        check('Select all and a long Shift range stay calm; none with Animations off', r.all === 0 && r.range === 0 && r.off === 0, JSON.stringify(r));
        check('motion: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('motion: a photo opened from the grid zooms out of its tile, and back (motion.js)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = makeDir('Zoom');
            for (let i = 0; i < 6; i++) {
                const h = makeHandle(`z${i}.jpg`, await makeRealJpeg(300, 200, { color: `hsl(${i * 50},60%,50%)` }), 'image/jpeg');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            await new Promise(r => setTimeout(r, 600));
            const box = app.elements.imageContainer;
            const ghosts = () => [...document.body.children].filter(e => e.style.zIndex === '50' && e.style.position === 'fixed').length;
            const hidden = () => document.querySelectorAll('#grid-view img[style*="hidden"]').length;
            const f = app.viewFiles()[3];
            app.openSingle(f);
            out.opens = box.getAnimations().length;
            await new Promise(r => setTimeout(r, 300));
            out.openDone = box.getAnimations().length;
            app.setView('grid');
            out.back = ghosts() === 1 && hidden() === 1;
            // Space pressed again and again: one zoom at a time, nothing left behind
            for (let i = 0; i < 9; i++) app.toggleView();
            out.mid = ghosts() + box.getAnimations().length;
            await new Promise(r => setTimeout(r, 300));
            out.after = ghosts() + hidden() + box.getAnimations().length;
            app.setView('grid');
            await new Promise(r => setTimeout(r, 300));
            document.documentElement.dataset.motion = 'off';
            app.openSingle(f);
            app.setView('grid');
            out.off = ghosts() + box.getAnimations().length;
            document.documentElement.dataset.motion = 'on';
            return out;
        });
        check('a photo opened from the grid zooms out of its tile, and back down into it', r.opens === 1 && r.openDone === 0 && r.back, JSON.stringify(r));
        check('grid zoom: repeated presses never pile up, and leave nothing behind; none with Animations off', r.mid <= 1 && r.after === 0 && r.off === 0, JSON.stringify(r));
        check('grid zoom: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('motion: the mode switch shows one chip; Animations off stops every transition; nothing eases its layout (style.css)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        const r = await page.evaluate(async () => {
            const out = {};
            const files = Array.from({ length: 12 }, (_, i) => makeFakeFile(`c${i}.jpg`, makeJpegBytes(), 'image/jpeg'));
            app.files = files;
            app.dirHandle = null;
            app.setView('grid');
            app.renderGrid({ sync: true });
            await new Promise(r => setTimeout(r, 200));
            const root = document.documentElement;
            // Gliding, the chip is the glide alone, not the button under it too
            const seg = document.querySelector('.mode-row .mode-seg.glides');
            const on = seg && seg.querySelector('button.on');
            out.glides = !!on;
            out.onClear = !!on && getComputedStyle(on).backgroundColor === 'rgba(0, 0, 0, 0)';
            // Info: the grid makes room at once, not over the frames of a slide
            app.toggleInfoPanel(true);
            out.gridEased = getComputedStyle(app.elements.gridView).transitionProperty.includes('margin');
            app.toggleInfoPanel(false);
            // Adjust's and Paint's screen moves beside the sidebar at once
            const screen = document.querySelector('.mode-screen');
            out.screenEased = !!screen && getComputedStyle(screen).transitionProperty.includes('left');
            // Animations off: the durations every transition is built on are 0
            root.dataset.motion = 'off';
            const s = getComputedStyle(root);
            out.off = ['--dur-fast', '--dur-base', '--dur-slow'].map(v => s.getPropertyValue(v).trim());
            root.dataset.motion = 'on';
            return out;
        });
        check('the floating mode switch shows one chip as it glides, not the button lit under it too', r.glides && r.onClear, JSON.stringify(r));
        check('Info and the sidebar move the grid, Adjust and Paint at once, not by easing their layout', !r.gridEased && !r.screenEased, JSON.stringify(r));
        check('Animations off sets every duration to 0', r.off.every(v => v === '0ms'), JSON.stringify(r));
        check('mode switch chip: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 6b. Words on glass: readable over any photo (tokens.css) ----
    // The glass holds what's behind it in a band, so its words keep 4.5:1
    // and a dimmed control 3:1 over a white photo or a black one, light and
    // dark, without a halo (2.0, the owner: Paint's pills and Layers over a
    // white canvas couldn't be read). Measured on screen: the glass drawn
    // with the words hidden, against each one's own colour
    console.log('words on glass, over white and black');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(async () => {
            const dir = makeDir('Glass');
            for (const [name, color] of [['1-white.png', '#fff'], ['2-black.png', '#000']]) {
                const c = document.createElement('canvas'); c.width = 1600; c.height = 1000;
                const g = c.getContext('2d'); g.fillStyle = color; g.fillRect(0, 0, c.width, c.height);
                const blob = await new Promise(r => c.toBlob(r, 'image/png'));
                const h = makeHandle(name, new Uint8Array(await blob.arrayBuffer()), 'image/png');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
        });
        const PARTS = { 'the name': '#paint-file', 'the size': '#paint-dims', 'the hint': '#paint-options .paint-hint', 'Layers': '.paint-layers-sec .paint-sec-head > span', 'Move up (dimmed)': '#paint-layer-up', 'Undo (dimmed)': '#paint-undo', 'the zoom': '#paint-zoom-1' };
        const lows = [];
        for (const glass of ['crystal', 'liquid']) for (const theme of ['light', 'dark']) for (const i of [0, 1]) {
            const boxes = await page.evaluate(async ([glass, theme, i, PARTS]) => {
                app.uiPrefs.glass = glass; app.uiPrefs.theme = theme; app.uiPrefs.glassStrength = 100; app.applyUiPrefs();
                if (Modes.current() !== 'photos') { Modes.go('photos'); for (let k = 0; k < 100 && Modes.current() !== 'photos'; k++) await new Promise(r => setTimeout(r, 50)); }
                app.setView('single'); app.loadIndex(i);
                await new Promise(r => setTimeout(r, 400));
                Modes.go('paint');
                for (let k = 0; k < 200 && !(Modes.current() === 'paint' && PaintEditor.ready); k++) await new Promise(r => setTimeout(r, 50));
                PaintEditor.setTool('hand'); PaintEditor.zoomTo(2);
                await new Promise(r => setTimeout(r, 700));
                const out = {};
                for (const [name, sel] of Object.entries(PARTS)) {
                    const el = document.querySelector(sel);
                    if (!el || !el.getClientRects().length) continue;
                    const r = el.getBoundingClientRect();
                    let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity;
                    const m = getComputedStyle(el).color.match(/[\d.]+/g).map(Number);
                    out[name] = { x: r.x, y: r.y, w: r.width, h: r.height, rgb: m.slice(0, 3), a: (m[3] ?? 1) * o, icon: !!el.querySelector('svg') && !el.textContent.trim(), dimmed: el.disabled };
                }
                const st = document.createElement('style'); st.id = 'hide-words';
                st.textContent = '#paint-editor *, .mode-row * { color: transparent !important; transition: none !important; } #paint-editor svg, .mode-row svg { visibility: hidden !important; }';
                document.head.appendChild(st);
                return out;
            }, [glass, theme, i, PARTS]);
            await page.waitForTimeout(120);
            const shot = (await page.screenshot()).toString('base64');
            const res = await page.evaluate(async ([b64, boxes]) => {
                document.getElementById('hide-words').remove();
                const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
                const c = new OffscreenCanvas(bm.width, bm.height); const g = c.getContext('2d'); g.drawImage(bm, 0, 0);
                const k = bm.width / innerWidth;
                const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
                const L = (p) => 0.2126 * lin(p[0]) + 0.7152 * lin(p[1]) + 0.0722 * lin(p[2]);
                const out = {};
                for (const [name, b] of Object.entries(boxes)) {
                    // The glass right behind it: the worst of the middle of its box (a
                    // round button's corners are off the pill, in a pill's rounded end)
                    const d = g.getImageData(Math.round((b.x + b.w * 0.25) * k), Math.round((b.y + b.h * 0.25) * k), Math.max(1, Math.round(b.w * 0.5 * k)), Math.max(1, Math.round(b.h * 0.5 * k))).data;
                    let worst = Infinity;
                    for (let j = 0; j < d.length; j += 16) {
                        const bg = [d[j], d[j + 1], d[j + 2]];
                        const fg = b.rgb.map((v, n) => v * b.a + bg[n] * (1 - b.a));
                        const l1 = L(fg), l2 = L(bg);
                        worst = Math.min(worst, (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05));
                    }
                    out[name] = { cr: +worst.toFixed(2), need: b.icon || b.dimmed ? 3 : 4.5 };
                }
                return out;
            }, [shot, boxes]);
            for (const [name, v] of Object.entries(res)) if (v.cr < v.need) lows.push(`${name} ${v.cr}:1 (${glass}, ${theme}, over ${i ? 'black' : 'white'})`);
            if (!Object.keys(res).length) lows.push(`nothing measured (${glass}, ${theme}, ${i})`);
        }
        check('Glass strength 100%: words on glass keep 4.5:1, icons and dimmed controls 3:1, even against the lightest glass behind them, over a white and a black photo (Crystal and Liquid, light and dark)', lows.length === 0, lows.join('; '));
        // Settings → Glass strength at 75%: the words keep
        // 4.5:1 over any photo with no shadow behind them (the owner, 23
        // November: none there). Each word's own color against the glass
        // right under its letters, as drawn (WCAG's measure)
        const clear = [];
        const WORDS = { 'the name': '#paint-file', 'the size': '#paint-dims', 'the hint': '#paint-options .paint-hint', 'Layers': '.paint-layers-sec .paint-sec-head > span', 'the zoom': '#paint-zoom-1' };
        for (const glass of ['crystal', 'liquid']) for (const theme of ['light', 'dark']) for (const i of [0, 1]) {
            const boxes = await page.evaluate(async ([glass, theme, i, WORDS]) => {
                app.uiPrefs.glass = glass; app.uiPrefs.theme = theme; app.uiPrefs.glassStrength = 75; app.applyUiPrefs();
                if (Modes.current() !== 'photos') { Modes.go('photos'); for (let k = 0; k < 100 && Modes.current() !== 'photos'; k++) await new Promise(r => setTimeout(r, 50)); }
                app.setView('single'); app.loadIndex(i);
                await new Promise(r => setTimeout(r, 400));
                Modes.go('paint');
                for (let k = 0; k < 200 && !(Modes.current() === 'paint' && PaintEditor.ready); k++) await new Promise(r => setTimeout(r, 50));
                PaintEditor.setTool('hand'); PaintEditor.zoomTo(2);
                await new Promise(r => setTimeout(r, 700));
                const out = {};
                for (const [name, sel] of Object.entries(WORDS)) {
                    const el = document.querySelector(sel);
                    if (!el || !el.getClientRects().length) continue;
                    const r = el.getBoundingClientRect();
                    let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity;
                    const m = getComputedStyle(el).color.match(/[\d.]+/g).map(Number);
                    out[name] = { x: r.x, y: r.y, w: r.width, h: r.height, rgb: m.slice(0, 3), a: (m[3] ?? 1) * o };
                }
                return out;
            }, [glass, theme, i, WORDS]);
            await page.waitForTimeout(120);
            const a = (await page.screenshot()).toString('base64');
            await page.evaluate(() => { const st = document.createElement('style'); st.id = 'hide-words'; st.textContent = '#paint-editor * { color: transparent !important; transition: none !important; }'; document.head.appendChild(st); });
            await page.waitForTimeout(120);
            const b = (await page.screenshot()).toString('base64');
            const res = await page.evaluate(async ([a, b, boxes]) => {
                document.getElementById('hide-words').remove();
                const load = async (s) => { const bm = await createImageBitmap(await (await fetch('data:image/png;base64,' + s)).blob()); const c = new OffscreenCanvas(bm.width, bm.height); const g = c.getContext('2d'); g.drawImage(bm, 0, 0); return g.getImageData(0, 0, bm.width, bm.height); };
                const A = await load(a), B = await load(b), k = A.width / innerWidth;
                const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
                const L = (d, i) => 0.2126 * lin(d[i]) + 0.7152 * lin(d[i + 1]) + 0.0722 * lin(d[i + 2]);
                const out = {};
                for (const [name, r] of Object.entries(boxes)) {
                    const px = []; let max = 0;
                    for (let y = Math.round(r.y * k); y < Math.round((r.y + r.h) * k); y++) for (let x = Math.round(r.x * k); x < Math.round((r.x + r.w) * k); x++) {
                        const i = (y * A.width + x) * 4, d = Math.abs(A.data[i] - B.data[i]) + Math.abs(A.data[i + 1] - B.data[i + 1]) + Math.abs(A.data[i + 2] - B.data[i + 2]);
                        if (d > 30) { px.push([d, i]); if (d > max) max = d; }
                    }
                    // (the glass under the letters, lightest or darkest as matters: its 90th percentile away from the text)
                    const fgL = ((c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2])(r.rgb.map(v => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }));
                    const under = px.map(([, i]) => L(B.data, i)).sort((p, q) => Math.abs(q - fgL) - Math.abs(p - fgL));
                    if (under.length) {
                        const bg = under[Math.floor(under.length * 0.9)];
                        out[name] = +((Math.max(fgL, bg) + 0.05) / (Math.min(fgL, bg) + 0.05)).toFixed(2);
                    }
                }
                return out;
            }, [a, b, boxes]);
            for (const [name, cr] of Object.entries(res)) if (cr < 4.5) clear.push(`${name} ${cr}:1 (${glass}, ${theme}, over ${i ? 'black' : 'white'})`);
            if (!Object.keys(res).length) clear.push(`nothing measured (${glass}, ${theme}, ${i})`);
        }
        // No shadow behind them at 75% and up; a faint one below
        const shadows = await page.evaluate(() => {
            const at = (v) => { app.uiPrefs.glassStrength = v; app.applyUiPrefs(); const t = getComputedStyle(document.getElementById('paint-file')).textShadow; return t === 'none' || (t.match(/rgba?\([^)]*\)/g) || []).every(c => /,\s*0\)$/.test(c)); };
            const out = { at75: at(75), at100: at(100), at50: !at(50), at0: !at(0) };
            app.uiPrefs.glassStrength = 75; app.applyUiPrefs();
            return out;
        });
        check('Glass strength 75%: words on glass 4.5:1 against what\'s right under them, with no shadow (Crystal and Liquid, light and dark, over white and black)', clear.length === 0, clear.join('; '));
        check('no shadow behind the words on glass from 75% up; a faint one only below', shadows.at75 && shadows.at100 && shadows.at50 && shadows.at0, JSON.stringify(shadows));
        check('words on glass: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7a. Lossless rotation for scanner JPEGs (EXIF without Orientation) ----
    console.log('lossless rotation: EXIF without orientation');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const jpeg = await makeRealJpeg(40, 20, { exif: true });
            const blob = app.rotateJpegLossless(jpeg.buffer.slice(0), 90);
            const bytes = new Uint8Array(await blob.arrayBuffer());
            out.orientation = readOrientation(bytes);
            const info = app.readJpegExifInfo(bytes.buffer);
            out.make = info && info.make;
            out.taken = !!(info && info.dateTaken);
            // Compressed image data is untouched (lossless)
            const tail = (b) => { const s = ImageMeta.jpegSegments(b); return b.subarray(s[s.length - 1].start); };
            const a = tail(jpeg), b = tail(bytes);
            out.sameData = a.length === b.length && a.every((v, i) => v === b[i]);
            const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
            out.dims = `${bmp.width}x${bmp.height}`;
            // XMP tiff:Orientation follows the EXIF value
            const xmp = await makeRealJpeg(40, 20, { xmpOrientation: 1 });
            const xb = new Uint8Array(await app.rotateJpegLossless(xmp.buffer.slice(0), 90).arrayBuffer());
            out.xmp = /tiff:Orientation="6"/.test(new TextDecoder('latin1').decode(xb));

            // A file that already has an orientation tag is rotated by
            // writing just those bytes in place (plus the XMP digit)
            const tagged = await makeRealJpeg(40, 20, { exif: true, xmpOrientation: 1 });
            const tf = makeFakeFile('t.jpg', tagged, 'image/jpeg');
            app.files = [tf];
            app.dirHandle = null;
            await app.rotateImage(tf, 90);                 // adds the tag: full rewrite
            const afterFirst = new Uint8Array(tf.handle.bytes);
            await app.rotateImage(tf, 90);                 // tag exists: in place
            const afterSecond = tf.handle.bytes;
            const diff = [];
            for (let i = 0; i < afterSecond.length; i++) if (afterFirst[i] !== afterSecond[i]) diff.push(i);
            out.inPlace = tf.handle.inPlaceWrites >= 1 && afterSecond.length === afterFirst.length &&
                diff.length <= 3 && readOrientation(afterSecond) === 3 &&
                /tiff:Orientation="3"/.test(new TextDecoder('latin1').decode(afterSecond));

            // A CMYK original's ICC profile must not be carried onto RGB output
            const cmyk = await makeRealJpeg(40, 20, { icc: true });
            const sof = ImageMeta.jpegSegments(cmyk).find(sg => sg.marker === 0xC0);
            cmyk[sof.start + 9] = 4; // header now says 4 components (parse-level test)
            const fresh = new Blob([await makeRealJpeg(40, 20, {})], { type: 'image/jpeg' });
            const moved = new Uint8Array(await (await ImageMeta.transplant(cmyk, fresh, 'image/jpeg', 40, 20)).arrayBuffer());
            out.cmykSafe = !ImageMeta.canCarryProfile('image/jpeg', cmyk) && !ImageMeta.hasJpegIcc(moved) &&
                ImageMeta.canCarryProfile('image/jpeg', await makeRealJpeg(40, 20, { icc: true }));
            return out;
        });
        check('orientation tag added to existing EXIF (6)', r.orientation === 6, String(r.orientation));
        check('other EXIF survives (Make, DateTimeOriginal)', r.make === 'TestCam' && r.taken, String(r.make));
        check('compressed image data byte-identical', r.sameData);
        check('browser shows it rotated (40x20 → 20x40)', r.dims === '20x40', r.dims);
        check('XMP orientation kept in agreement', r.xmp);
        check('CMYK color profile not copied onto RGB output', r.cmykSafe);
        check('second rotation writes only the orientation bytes in place', r.inPlace);
        await page.close();
    }

    // ---- 7b. Crop & Straighten editor ----
    console.log('crop & straighten');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(() => Experiments.set('auto-crop', true)); // an experiment, off to start with
        const r = await page.evaluate(async () => {
            const out = {};
            const ed = CropEditor;
            const open = async (file) => {
                app.files = [file];
                app.currentFile = file;
                app.viewMode = 'single';
                document.getElementById('main-interface').classList.remove('hidden');
                await app.enterCrop();
            };

            // Regression: rotate, then crop — the crop must keep the rotation
            const src = await makeRealJpeg(400, 200, { exif: true, dpi: 300, icc: true });
            const f = makeFakeFile('scan.jpg', src, 'image/jpeg');
            app.dirHandle = null;
            await app.rotateImage(f, 90);
            await open(f);
            out.editorDims = `${ed.W}x${ed.H}`;
            ed.setRect({ x0: -100, y0: -200, x1: 50, y1: 200 });
            await app.saveCrop();
            const saved = new Uint8Array(f.handle.bytes);
            const bmp = await createImageBitmap(new Blob([saved], { type: 'image/jpeg' }));
            out.savedDims = `${bmp.width}x${bmp.height}`;
            out.closed = !ed.isOpen && !app.cropState.active;

            // Metadata survives the re-encode
            const info = app.readJpegExifInfo(saved.buffer);
            out.make = info && info.make;
            out.taken = !!(info && info.dateTaken);
            const dpi = ImageMeta.readDpi(saved);
            out.dpi = dpi && Math.round(dpi.x);
            out.icc = ImageMeta.hasJpegIcc(saved);
            out.orientationReset = readOrientation(saved);

            // Undo brings the original (rotated) bytes back
            await app.undo();
            out.undone = readOrientation(f.handle.bytes) === 6;

            // Straighten: corners of the result are image, never empty
            const g = makeFakeFile('red.jpg', await makeRealJpeg(400, 300, { color: '#ff0000' }), 'image/jpeg');
            await open(g);
            ed.setAngle(7);
            out.fitsAt7 = CropGeom.fits(ed.rect, ed.W, ed.H, ed.cs(), 0);
            await app.saveCrop();
            const rb = await createImageBitmap(new Blob([g.handle.bytes], { type: 'image/jpeg' }));
            const c = document.createElement('canvas');
            c.width = rb.width; c.height = rb.height;
            const ctx = c.getContext('2d');
            ctx.drawImage(rb, 0, 0);
            const px = (x, y) => ctx.getImageData(x, y, 1, 1).data;
            out.cornersRed = [[0, 0], [rb.width - 1, 0], [0, rb.height - 1], [rb.width - 1, rb.height - 1]]
                .every(([x, y]) => { const d = px(x, y); return d[0] > 200 && d[1] < 70 && d[2] < 70; });
            out.straightenedSmaller = rb.width < 400 && rb.height < 300;

            // Rotating the angle back restores what was drawn
            const h = makeFakeFile('back.jpg', await makeRealJpeg(400, 300, {}), 'image/jpeg');
            await open(h);
            const full = { ...ed.rect };
            ed.setAngle(12);
            const shrunk = ed.rect.x1 - ed.rect.x0 < full.x1 - full.x0;
            ed.setAngle(0);
            out.angleRoundTrip = shrunk && Math.abs(ed.rect.x0 - full.x0) < 1e-6 && Math.abs(ed.rect.y1 - full.y1) < 1e-6;

            // Aspect preset: 8×10 on a landscape photo → 5:4
            ed.setAspect('4:5');
            const o = ed.outputRect();
            out.aspect = o.w / o.h;
            ed.swapOrientation();
            const o2 = ed.outputRect();
            out.swapped = o2.w / o2.h;
            ed.setAspect('free');
            ed.selectAll();

            // Level tool: a line 10% off horizontal levels to −5.71°
            out.level = ed.levelAngle({ x: 0, y: 0 }, { x: 100, y: 10 });
            out.plumb = ed.levelAngle({ x: 0, y: 0 }, { x: 5, y: 100 });

            // Quarter turn only → lossless EXIF rotation, not a re-encode
            ed.rotateQuarter(1);
            await app.saveCrop();
            // The rotation is written in the background: wait for it, not a fixed time
            for (let i = 0; i < 150 && readOrientation(h.handle.bytes) !== 6; i++) await new Promise(res => setTimeout(res, 20));
            out.quarterLossless = readOrientation(h.handle.bytes) === 6;

            // "Previous" reapplies the last crop
            const k = makeFakeFile('k.jpg', await makeRealJpeg(400, 300, {}), 'image/jpeg');
            await open(k);
            ed.setRect({ x0: -150, y0: -100, x1: 50, y1: 100 });
            app.rememberCrop(ed.snapshot());
            ed.reset();
            ed.usePrevious();
            out.previous = Math.abs(ed.rect.x0 + 150) < 1e-6 && Math.abs(ed.rect.x1 - 50) < 1e-6;
            app.cancelCrop();

            {
                // Bulk crop: one crop on many, relative to each photo's size and
                // way round, its aspect kept exactly; one Ctrl+Z for them all
                const likeSrc = CropEditor.headless(400, 300);
                likeSrc.aspectKey = '4:5';
                likeSrc.landscape = true;
                likeSrc.angle = 2;
                likeSrc.applyAspectToRect({ x0: -180, y0: -120, x1: 180, y1: 120 });
                const like = likeSrc.snapshot();
                const ratio = (h) => { const o = h.outputRect(); return o.w / o.h; };
                const big = CropEditor.likeOn(800, 600, like), tall = CropEditor.likeOn(300, 400, like);
                out.likeBig = Math.abs(ratio(big) - 1.25) < 0.01 && Math.abs((big.rect.x1 - big.rect.x0) / (likeSrc.rect.x1 - likeSrc.rect.x0) - 2) < 0.01 && big.angle === 2;
                out.likeTall = Math.abs(ratio(tall) - 0.8) < 0.01 && tall.q === 0;
                const bulkRoot = makeDir('Bulk');
                const b1 = makeFakeFile('b1.jpg', await makeRealJpeg(400, 300, {}), 'image/jpeg');
                const b2 = makeFakeFile('b2.jpg', await makeRealJpeg(300, 400, {}), 'image/jpeg');
                const b1Before = b1.handle.bytes;
                for (const f of [b1, b2]) { f.parentDir = bulkRoot; bulkRoot._files.set(f.name, f.handle); }
                const savedDir = app.dirHandle;
                app.dirHandle = bulkRoot;
                app.files = [b1, b2];
                app._undoStack = [];
                const nBulk = await app.cropLike([b1, b2], like);
                const dimsOf = async (f) => { const bm = await createImageBitmap(new Blob([f.handle.bytes])); const d = [bm.width, bm.height]; bm.close(); return d; };
                const [w1, h1] = await dimsOf(b1), [w2, h2] = await dimsOf(b2);
                out.bulkCropped = nBulk === 2 && Math.abs(w1 / h1 - 1.25) < 0.02 && Math.abs(w2 / h2 - 0.8) < 0.02 && app._undoStack.length === 1;
                await app.undo();
                out.bulkUndone = b1.handle.bytes.length === b1Before.length && (await dimsOf(b2)).join() === '300,400';
                // Adjust's Sync: the source's kept crop as edits, nothing set
                b1._edit = { q: 0, angle: 2, aspectKey: '4:5', landscape: true, n: like.n, adj: { exposure: 0.5 } };
                const undos = app._undoStack.length;
                const items = await app.cropEditsLike(b1, [b1, b2]);
                const e2 = items && items[0] && items[0].edit;
                out.syncCrop = items.length === 1 && items[0].file === b2 && !b2._edit && app._undoStack.length === undos &&
                    e2.angle === 2 && Math.abs((e2.n.x1 - e2.n.x0) * 300 / ((e2.n.y1 - e2.n.y0) * 400) - 0.8) < 0.02;
                delete b1._edit;
                app.dirHandle = savedDir;
            }

            // Save & Next opens the editor on the following photo
            const n1 = makeFakeFile('n1.jpg', await makeRealJpeg(300, 200, {}), 'image/jpeg');
            const n2 = makeFakeFile('n2.jpg', await makeRealJpeg(300, 200, {}), 'image/jpeg');
            app.files = [n1, n2];
            app.currentFile = n1;
            await app.enterCrop();
            ed.setRect({ x0: -100, y0: -50, x1: 100, y1: 50 });
            await app.saveCrop({ next: true });
            for (let i = 0; i < 100 && !(ed.ready && ed.file === n2); i++) await new Promise(res => setTimeout(res, 20));
            out.next = app.currentFile === n2 && ed.isOpen && ed.file === n2 && n1.handle.writes === 1;
            app.cancelCrop();

            // PNG keeps pHYs (DPI) through a crop
            const p = makeFakeFile('p.png', await makeRealPng(60, 40, 300), 'image/png');
            await open(p);
            ed.setRect({ x0: -20, y0: -10, x1: 20, y1: 10 });
            await app.saveCrop();
            const pd = ImageMeta.readDpi(p.handle.bytes);
            out.pngDpi = pd && Math.round(pd.x);
            out.pngType = p.handle.writtenType;

            // ---- Frame-centered editing (Lightroom / Photos style) ----
            // A print on a scanner bed: busy blocks, tilted 3° clockwise
            const scanJpeg = async (tilt, bed) => {
                const c = document.createElement('canvas');
                c.width = 1200; c.height = 900;
                const g = c.getContext('2d');
                g.fillStyle = bed; g.fillRect(0, 0, 1200, 900);
                g.save(); g.translate(560, 430); g.rotate(tilt * Math.PI / 180);
                let seed = 7;
                const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
                for (let y = 0; y < 480; y += 40) for (let x = 0; x < 720; x += 40) {
                    g.fillStyle = `hsl(${Math.floor(rnd() * 360)},55%,${25 + Math.floor(rnd() * 40)}%)`;
                    g.fillRect(x - 360, y - 240, 40, 40);
                }
                g.restore();
                return new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
            };
            const stage = () => document.getElementById('crop-canvas').getBoundingClientRect();
            const ptr = (type, x, y, mods = {}) => ed.canvas.dispatchEvent(new PointerEvent(type, {
                clientX: stage().left + x, clientY: stage().top + y, button: 0, pointerId: 1, bubbles: true, ...mods
            }));
            const frame = () => {
                const a = ed.toScreen(ed.rect.x0, ed.rect.y0), b = ed.toScreen(ed.rect.x1, ed.rect.y1);
                return [a.x, a.y, b.x, b.y];
            };
            const sameFrame = (f, g) => f.every((v, i) => Math.abs(v - g[i]) < 0.5);

            // Auto: straightens and crops to the print; no bed in the result
            const sc = makeFakeFile('scan.jpg', await scanJpeg(3, '#f2f0ec'), 'image/jpeg');
            await open(sc);
            out.autoFound = ed.autoDetect({ quiet: true });
            out.autoAngle = ed.angle;
            const ao = ed.outputRect();
            out.autoSize = [ao.w, ao.h];
            await app.saveCrop();
            const ab = await createImageBitmap(new Blob([sc.handle.bytes], { type: 'image/jpeg' }));
            const ac = document.createElement('canvas');
            ac.width = ab.width; ac.height = ab.height;
            const actx = ac.getContext('2d');
            actx.drawImage(ab, 0, 0);
            // every pixel along the saved edges is print, not the pale bed
            const edgePx = [];
            for (let x = 0; x < ab.width; x += 7) edgePx.push([x, 0], [x, ab.height - 1]);
            for (let y = 0; y < ab.height; y += 7) edgePx.push([0, y], [ab.width - 1, y]);
            out.autoNoBed = edgePx.every(([x, y]) => {
                const d = actx.getImageData(x, y, 1, 1).data;
                return d[0] + d[1] + d[2] < 600;
            });

            // A photo with no scanner border: Auto declines and changes nothing
            const plain = makeFakeFile('plain.jpg', await makeRealJpeg(400, 300, { color: '#3366aa' }), 'image/jpeg');
            await open(plain);
            const before = JSON.stringify(ed.rect);
            out.autoDeclines = ed.autoDetect({ quiet: true }) === false && JSON.stringify(ed.rect) === before && ed.angle === 0;
            app.cancelCrop();

            // Turning pivots on the crop's centre: the same spot on the photo
            // stays in the middle of the frame
            const pv = makeFakeFile('pivot.jpg', await scanJpeg(0, '#f2f0ec'), 'image/jpeg');
            await open(pv);
            ed.setRect({ x0: 100, y0: -50, x1: 400, y1: 150 });
            ed.settle(false);
            const spot = ed.toImage({ x: 250, y: 50 });
            ed.setAngle(6);
            const c6 = ed.toImage({ x: (ed.rect.x0 + ed.rect.x1) / 2, y: (ed.rect.y0 + ed.rect.y1) / 2 });
            out.pivot = Math.hypot(c6.x - spot.x, c6.y - spot.y) < 0.5 && CropGeom.fits(ed.rect, ed.W, ed.H, ed.cs(), 0);
            ed.setAngle(0);

            // Resting view: the crop fills the stage
            ed.setRect({ x0: -200, y0: -150, x1: 200, y1: 150 });
            ed.settle(false);
            const st0 = stage(), f0 = frame();
            out.fills = Math.abs((f0[2] - f0[0]) - (st0.width - 2 * ed.PAD)) < 1 || Math.abs((f0[3] - f0[1]) - (st0.height - 2 * ed.PAD)) < 1;
            out.centred = Math.abs((f0[0] + f0[2]) / 2 - st0.width / 2) < 1 && Math.abs((f0[1] + f0[3]) / 2 - st0.height / 2) < 1;

            // Drag inside: the photo moves, the frame stays
            const mx = (f0[0] + f0[2]) / 2, my = (f0[1] + f0[3]) / 2;
            const r0 = { ...ed.rect };
            ptr('pointerdown', mx, my); ptr('pointermove', mx + 30, my + 20); ptr('pointerup', mx + 30, my + 20);
            out.panFrameStill = sameFrame(frame(), f0);
            out.panMovedPhoto = ed.rect.x0 < r0.x0 - 1 && ed.rect.y0 < r0.y0 - 1;

            // Drag outside: rotates; the frame stays put
            ed.settle(false);
            const f1 = frame();
            ptr('pointerdown', f1[2] + 30, my); ptr('pointermove', f1[2] + 30, my + 60); ptr('pointerup', f1[2] + 30, my + 60);
            out.rotateDrag = ed.angle > 1 && ed.angle < 45;
            ed.settle(false);
            out.rotateFrameStill = sameFrame(frame(), f1) || Math.abs((frame()[2] - frame()[0]) - (f1[2] - f1[0])) < 1;

            // Ctrl+drag draws a level line
            ed.setAngle(0);
            ed.settle(false);
            ptr('pointerdown', 100, 100, { ctrlKey: true }); ptr('pointermove', 300, 120, { ctrlKey: true }); ptr('pointerup', 300, 120, { ctrlKey: true });
            out.ctrlLevel = Math.abs(ed.angle + 5.71) < 0.05;

            // Undo inside the editor; a run of nudges is one step
            ed.history = []; ed.future = [];
            ed.setAngle(0);
            ed.nudgeAngle(0.1); ed.nudgeAngle(0.1); ed.nudgeAngle(0.1);
            out.nudged = Math.abs(ed.angle - 0.3) < 1e-9;
            ed.undo();
            out.undoNudges = ed.angle === 0;
            ed.redo();
            out.redo = Math.abs(ed.angle - 0.3) < 1e-9;

            // Resize from a handle, then the view glides back to filling the stage
            ed.setAngle(0);
            ed.setRect(ed.fullRect());
            ed.settle(false);
            const f2 = frame();
            ptr('pointerdown', f2[0], f2[1]); ptr('pointermove', f2[0] + 80, f2[1] + 60); ptr('pointerup', f2[0] + 80, f2[1] + 60);
            out.resized = ed.rect.x0 > -ed.W / 2 + 10 && ed.rect.y0 > -ed.H / 2 + 10;
            for (let i = 0; i < 150 && (ed._anim || ed.drag); i++) await new Promise(res => setTimeout(res, 20)); // the glide
            const f3 = frame(), st3 = stage();
            out.settled = Math.abs((f3[0] + f3[2]) / 2 - st3.width / 2) < 1 && Math.abs((f3[1] + f3[3]) / 2 - st3.height / 2) < 1;

            // Loupe: while a handle is dragged, a close-up of that corner in
            // a top corner away from the pointer; off, none
            ed.setLoupe(true);
            ed.setRect({ x0: -150, y0: -100, x1: 150, y1: 100 });
            ed.settle(false);
            const f4 = frame();
            ptr('pointerdown', f4[0], f4[1]); ptr('pointermove', f4[0] + 10, f4[1] + 8);
            const lf = ed.loupeFocus(), lb = ed.loupeBox(), o4 = ed.outputRect();
            out.loupe = !!lf && lf.x === o4.x0 && lf.y === o4.y0 && !!lb && lb.x > stage().width / 2
                && ed.loupeScale(ed.view().s) >= 2 * ed.view().s;
            ed.setLoupe(false);
            out.loupeOff = ed.loupeFocus() === null && document.getElementById('crop-loupe').getAttribute('aria-pressed') === 'false';
            ed.setLoupe(true);
            ptr('pointerup', f4[0] + 10, f4[1] + 8);
            out.loupeGone = ed.loupeFocus() === null;

            // Zoom: the wheel zooms about the pointer; the view stays zoomed
            // through a resize; Fit (and a new aspect) rest on the crop again
            ed.setRect({ x0: -150, y0: -100, x1: 150, y1: 100 });
            ed.fitView(false);
            const home = ed.view().s, f5 = frame();
            const wheel = (x, y, dy) => ed.canvas.dispatchEvent(new WheelEvent('wheel', { clientX: stage().left + x, clientY: stage().top + y, deltaY: dy, bubbles: true, cancelable: true }));
            const under = ed.toOutput(f5[2], f5[3]);
            wheel(f5[2], f5[3], -300);
            const anchored = ed.toOutput(f5[2], f5[3]);
            out.zoomIn = ed.zoomed && ed.view().s > home * 1.5 && Math.hypot(anchored.x - under.x, anchored.y - under.y) < 0.5
                && /^\d+%$/.test(document.getElementById('crop-zoom-fit').textContent);
            const vz = { ...ed.view() }, f6 = frame();
            ptr('pointerdown', f6[2], f6[3]); ptr('pointermove', f6[2] - 20, f6[3] - 20); ptr('pointerup', f6[2] - 20, f6[3] - 20);
            out.zoomKept = ed.rect.x1 < 149 && ed.zoomed && ed.view().s === vz.s && ed.view().cx === vz.cx;
            // Space held: dragging moves the view, not the crop
            const r6 = JSON.stringify(ed.rect);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ' ' }));
            ptr('pointerdown', 300, 200); ptr('pointermove', 260, 180); ptr('pointerup', 260, 180);
            window.dispatchEvent(new KeyboardEvent('keyup', { key: ' ' }));
            out.spacePan = JSON.stringify(ed.rect) === r6 && Math.abs(ed.view().cx - vz.cx - 40 / vz.s) < 1e-6;
            ed.fitView(false);
            out.zoomFit = !ed.zoomed && Math.abs(ed.view().s - home) < 1e-6 && document.getElementById('crop-zoom-fit').textContent === 'Fit';
            ed.zoomBy(2);
            ed.zoomBy(0.5);
            out.zoomBackRests = !ed.zoomed;
            ed.zoomBy(2);
            ed.setAspect('1:1');
            out.aspectFits = !ed.zoomed;
            ed.setAspect('free');

            // Polish: corners grabbed from a little outside the frame; a
            // small frame keeps a middle to move the photo by; turning by
            // hand catches at level; a quarter turn is seen turning and
            // ends where it should
            ed.setRect({ x0: -150, y0: -100, x1: 150, y1: 100 });
            ed.fitView(false);
            const f7 = frame();
            out.cornerReach = ed.hit({ x: f7[2] + 18, y: f7[3] + 18 }) === 'se' && ed.hit({ x: f7[0] - 12, y: (f7[1] + f7[3]) / 2 }) === 'w'
                && ed.hit({ x: f7[2] + 40, y: f7[3] + 40 }) === 'outside';
            const tiny = ed.view();
            const tc = { x: (f7[0] + f7[2]) / 2, y: (f7[1] + f7[3]) / 2 };
            out.smallMiddle = ed.hit(tc, { s: tiny.s / 12, cx: tiny.cx, cy: tiny.cy }) === 'inside';
            ed.setAngle(2);
            const c7 = ed.toScreen((ed.rect.x0 + ed.rect.x1) / 2, (ed.rect.y0 + ed.rect.y1) / 2);
            const r7 = Math.hypot(f7[2] - f7[0], f7[3] - f7[1]) / 2 + 30;
            const at7 = (deg) => [c7.x + r7 * Math.cos(deg * Math.PI / 180), c7.y + r7 * Math.sin(deg * Math.PI / 180)];
            ptr('pointerdown', ...at7(0)); ptr('pointermove', ...at7(-1.9)); ptr('pointerup', ...at7(-1.9));
            out.snapLevel = ed.angle === 0;
            ed.setAngle(0);
            const q7 = ed.q;
            ed.rotateQuarter(1);
            const spun = !!ed._spin && Math.abs(ed._spin.rot + Math.PI / 2) < 1e-9;
            await new Promise(res => setTimeout(res, ed.SPIN_MS + 150));
            out.spin = spun && ed._spin === null && ed.q === (q7 + 1) % 4;
            ed.rotateQuarter(-1);
            app.cancelCrop();

            // Close-ups draw from the full-size photo, not the screen-sized
            // working copy
            const big = makeFakeFile('big.jpg', await makeRealJpeg(2800, 1900, {}), 'image/jpeg');
            await open(big);
            const small = ed.preview.width < ed.W;
            ed.zoomBy(4);
            for (let i = 0; i < 100 && !ed.detail; i++) await new Promise(res => setTimeout(res, 20));
            out.detail = small && !!ed.detail && ed.detail.width === 2800 && ed.source(ed.view().s) === ed.detail;
            app.cancelCrop();
            out.detailDropped = !ed.detail;

            // "Every photo": Auto runs as the editor opens
            ed.setAutoEach(true);
            const sc2 = makeFakeFile('scan2.jpg', await scanJpeg(-2, '#0e0e0e'), 'image/jpeg');
            await open(sc2);
            out.autoEach = Math.abs(ed.angle - 2) < 0.15 && ed.history.length === 0;
            ed.setAutoEach(false);
            app.cancelCrop();

            // Auto crop's test set (crop-log.js): each crop saved after Auto
            // keeps the scan and a label; one cropped by hand, a log line
            const opfs = await navigator.storage.getDirectory();
            await opfs.removeEntry(CropLog.DIR, { recursive: true }).catch(() => { });
            const saveAfter = async (name, bytes, act) => {
                await open(makeFakeFile(name, bytes, 'image/jpeg'));
                await act();
                await app.saveCrop();
                await CropLog._queue;
            };
            const plainJpeg = async () => {
                const c = document.createElement('canvas');
                c.width = 900; c.height = 600;
                const g = c.getContext('2d');
                for (let y = 0; y < 600; y += 30) for (let x = 0; x < 900; x += 30) {
                    g.fillStyle = `hsl(${(x * 7 + y * 3) % 360},50%,${30 + (x + y) % 40}%)`;
                    g.fillRect(x, y, 30, 30);
                }
                return new Uint8Array(await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer());
            };
            const inset = (k) => { const r = ed.rect; ed.setRect({ x0: r.x0 + k, y0: r.y0 + k, x1: r.x1 - k, y1: r.y1 - k }); };
            await saveAfter('logA.jpg', await scanJpeg(-2, '#0e0e0e'), () => ed.autoDetect({ quiet: true }));
            await saveAfter('logB.jpg', await scanJpeg(1, '#0e0e0e'), () => { ed.autoDetect({ quiet: true }); inset(25); });
            await saveAfter('logC.jpg', await plainJpeg(), () => { ed.autoDetect({ quiet: true }); inset(40); });
            await saveAfter('logD.jpg', await plainJpeg(), () => inset(40));
            const dir = await opfs.getDirectoryHandle(CropLog.DIR);
            const names = [];
            for await (const [n] of dir.entries()) names.push(n);
            out.logNames = names.sort();
            const label = async (n) => JSON.parse(await (await (await dir.getFileHandle(n)).getFile()).text());
            const json = names.filter(n => n.endsWith('.json'));
            out.logLabels = await Promise.all(json.map(label));
            const lines = (await (await (await dir.getFileHandle('log.jsonl')).getFile()).text()).trim().split('\n').map(l => JSON.parse(l));
            out.logLines = lines.map(l => `${l.file}:${l.result}`);
            const scanB = names.find(n => /logB\.jpg$/.test(n));
            const keptB = scanB && new Uint8Array(await (await (await dir.getFileHandle(scanB)).getFile()).arrayBuffer());
            out.logBytes = !!keptB && keptB.length > 1000 && keptB[0] === 0xff && keptB[1] === 0xd8;
            await CropLog.refresh();
            out.logCount = document.getElementById('crop-log-count').textContent;
            // A scan's dpi ({ x, y } from its file) gives the tolerance; a
            // crop turned a quarter is the same crop, from another corner
            const Q = [[10, 20], [610, 20], [610, 420], [10, 420]];
            const judged = CropLog.judge({ dpi: { x: 600, y: 600 }, auto: { found: true, crop: Q }, saved: { none: false, crop: Q.map(([x, y]) => [x + 2, y]) } });
            out.logDpi = judged.result === 'accepted' && CropLog.dpiOf({ x: 600, y: 600 }) === 600;
            out.logTurned = CropLog.apart(Q, [Q[3], Q[0], Q[1], Q[2]]) === 0 && CropLog.apart(Q, Q.map(([x, y]) => [x + 30, y])) === 30;
            // Off: nothing more kept
            CropLog.setEnabled(false);
            await saveAfter('logE.jpg', await scanJpeg(0, '#0e0e0e'), () => ed.autoDetect({ quiet: true }));
            let after = 0;
            for await (const _ of dir.entries()) after++;
            out.logOff = after === names.length;
            CropLog.setEnabled(true);
            // Clear: all of it gone
            const realConfirm = UI.confirm;
            UI.confirm = async () => true;
            await CropLog.clear();
            UI.confirm = realConfirm;
            out.logCleared = await opfs.getDirectoryHandle(CropLog.DIR).then(() => false, () => true);
            return out;
        });
        check('rotate-then-crop: editor sees the rotated photo (200x400)', r.editorDims === '200x400', r.editorDims);
        check('rotate-then-crop: saved crop keeps the rotation (150x400)', r.savedDims === '150x400', r.savedDims);
        check('editor closes after save', r.closed);
        check('crop keeps EXIF (Make, DateTimeOriginal)', r.make === 'TestCam' && r.taken, String(r.make));
        check('crop keeps DPI (300)', r.dpi === 300, String(r.dpi));
        check('crop keeps the ICC color profile', r.icc);
        check('crop resets EXIF orientation to 1 (pixels baked upright)', r.orientationReset === 1, String(r.orientationReset));
        check('undo restores the pre-crop file', r.undone);
        check('straightened crop fits inside the rotated image', r.fitsAt7);
        check('straightened output has no empty corners', r.cornersRed && r.straightenedSmaller);
        check('straighten then back to 0° restores the crop', r.angleRoundTrip);
        check('8×10 preset gives 5:4 on landscape', Math.abs(r.aspect - 1.25) < 0.01, String(r.aspect));
        check('swap orientation gives 4:5', Math.abs(r.swapped - 0.8) < 0.01, String(r.swapped));
        check('level tool: near-horizontal line → −5.71°', Math.abs(r.level + 5.71) < 0.01, String(r.level));
        check('level tool: near-vertical line → plumb (+2.86°)', Math.abs(r.plumb - 2.86) < 0.01, String(r.plumb));
        check('quarter turn without crop saves losslessly', r.quarterLossless);
        check('"Previous" reapplies the last crop', r.previous);
        check('Bulk crop keeps the aspect, scaled to a bigger photo, with its tilt', r.likeBig);
        check('Bulk crop turns the frame for a photo the other way round', r.likeTall);
        check('Bulk crop crops each selected photo the same way', r.bulkCropped);
        check('One Ctrl+Z puts a bulk crop back', r.bulkUndone);
        check('Sync gets the crop as edits for the others, nothing set', r.syncCrop);
        check('Save & Next moves on and reopens the editor', r.next);
        check('PNG crop stays PNG and keeps DPI', r.pngType === 'image/png' && r.pngDpi === 300, `${r.pngType} ${r.pngDpi}`);
        check('Auto straightens a tilted print (−3°)', r.autoFound && Math.abs(r.autoAngle + 3) < 0.15, String(r.autoAngle));
        {
            const L = r.logLabels || [], by = (f) => L.find(l => l.file === f) || {};
            const A = by('logA.jpg'), B = by('logB.jpg'), C = by('logC.jpg');
            check('test set: a scan saved with Auto\'s crop is kept as accepted, with where Auto put the print', A.result === 'accepted' && A.auto && A.auto.found && A.auto.corners.length === 4 && A.saved.crop.length === 4 && A.W === 1200, JSON.stringify(A));
            check('test set: a scan cropped tighter after Auto is kept as corrected, with how far', B.result === 'corrected' && B.diff > 20, JSON.stringify(B && { result: B.result, diff: B.diff }));
            check('test set: Auto finding nothing, then a crop by hand, is kept as missed', C.result === 'missed' && C.auto && C.auto.found === false, JSON.stringify(C && C.result));
            check('test set: the scans themselves are kept, as they were before the save', r.logBytes && r.logNames.filter(n => /^\d{8}T\d{6}-log[ABC]\.jpg$/.test(n)).length === 3 && L.length === 3, r.logNames.join());
            check('test set: every crop is in the log; one done without Auto has no scan', (r.logLines || []).join() === 'logA.jpg:accepted,logB.jpg:corrected,logC.jpg:missed,logD.jpg:manual' && !r.logNames.some(n => /logD/.test(n)), (r.logLines || []).join());
            check('test set: Settings shows how many are kept', /^3 scans kept · /.test(r.logCount), r.logCount);
            check('test set: a scan with a dpi saved with Auto\'s crop is accepted; its dpi is kept as a number', r.logDpi);
            check('test set: a crop turned a quarter isn\'t counted as moved', r.logTurned);
            check('test set: off keeps nothing; Clear removes it all', r.logOff && r.logCleared, JSON.stringify([r.logOff, r.logCleared]));
        }
        check('Auto crops to the print (720×480, no bed)', r.autoNoBed && Math.abs(r.autoSize[0] - 720) < 12 && Math.abs(r.autoSize[1] - 480) < 12, JSON.stringify(r.autoSize));
        check('Auto declines a photo with no scanner border', r.autoDeclines);
        check('straightening pivots on the crop center', r.pivot);
        check('resting view: crop centered and filling the stage', r.fills && r.centred);
        check('drag inside moves the photo, not the frame', r.panFrameStill && r.panMovedPhoto);
        check('drag outside the frame rotates', r.rotateDrag && r.rotateFrameStill, String(r.rotateDrag));
        check('Ctrl+drag draws a level line', r.ctrlLevel);
        check('editor undo: a run of nudges is one step; redo', r.nudged && r.undoNudges && r.redo);
        check('handle resize, then the view re-centers', r.resized && r.settled);
        check('loupe: a close-up of the dragged corner, away from the pointer; can be turned off', r.loupe && r.loupeOff && r.loupeGone, JSON.stringify([r.loupe, r.loupeOff, r.loupeGone]));
        check('zoom: the wheel zooms about the pointer, and it stays zoomed through a resize', r.zoomIn && r.zoomKept, JSON.stringify([r.zoomIn, r.zoomKept]));
        check('zoom: Space+drag moves the view, not the crop', r.spacePan);
        check('zoom: Fit, zooming back, or a new aspect rest on the crop again', r.zoomFit && r.zoomBackRests && r.aspectFits, JSON.stringify([r.zoomFit, r.zoomBackRests, r.aspectFits]));
        check('crop polish: corners reach outside the frame; a small frame keeps its middle', r.cornerReach && r.smallMiddle, JSON.stringify([r.cornerReach, r.smallMiddle]));
        check('crop polish: turning by hand catches at level; a quarter turn is seen turning', r.snapLevel && r.spin, JSON.stringify([r.snapLevel, r.spin]));
        check('close-ups use the full-size photo, dropped on close', r.detail && r.detailDropped, JSON.stringify([r.detail, r.detailDropped]));
        check('"Every photo" runs Auto as each photo opens', r.autoEach);
        check('crop suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7c. Keyboard shortcuts: exact matching, rebinding, panel ----
    console.log('keyboard shortcuts');
    {
        const { page } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            localStorage.removeItem('jeditor.keys');
            app.loadKeyBindings();
            const f = makeFakeFile('a.jpg', await makeRealJpeg(40, 30, {}), 'image/jpeg');
            app.files = [f];
            app.currentFile = f;
            app.dirHandle = null;
            document.getElementById('main-interface').classList.remove('hidden');
            app.setView('single');
            const press = (key, mods = {}, target = window) =>
                target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));

            // Ctrl+C is not C
            press('c', { ctrlKey: true });
            out.ctrlCIgnored = !app.cropState.active;

            // Rebind: Shift+G → grid view, and it persists
            app.assignKey('view.grid', 'Shift+G');
            press('G', { shiftKey: true });
            out.rebound = app.viewMode === 'grid';
            out.persisted = JSON.parse(localStorage.getItem('jeditor.keys'))['view.grid'].includes('Shift+G');

            // Conflict: giving I to "Single view" takes it from File Info
            app.assignKey('view.single', 'I');
            out.conflictMoved = !app.keyBindings['view.info'].includes('I');
            press('i');
            out.newBindingWorks = app.viewMode === 'single';

            // Panel: record a new key with the + button
            press('?');
            out.panelOpen = app.isShortcutsOpen();
            // Short names (the rest in a tooltip), keys as the menus write them
            const labels = [...document.querySelectorAll('.sc-label')];
            out.short = labels.every(l => !/: /.test(l.textContent)) && labels.some(l => l.title && l.title.startsWith(l.textContent + ':'));
            out.keyStyle = [...document.querySelectorAll('.sc-key')].every(k => !/ \+ /.test(k.textContent)) && [...document.querySelectorAll('.sc-key')].some(k => /^(Ctrl|⌘)\+/.test(k.textContent));
            const row = [...document.querySelectorAll('.sc-row')].find(x => x.textContent.startsWith('Full screen'));
            row.querySelector('.sc-add').click();
            press('k');
            out.recorded = app.keyBindings['view.fullscreen'].includes('K');
            // Typing in the filter never triggers shortcuts
            const filter = document.getElementById('shortcuts-filter');
            filter.focus();
            press('g', {}, filter);
            out.typingSafe = app.viewMode === 'single';
            press('Escape');
            out.panelClosed = !app.isShortcutsOpen();

            app.resetKeys();
            out.reset = app.keyBindings['view.info'].join() === 'I' && app.keyBindings['view.grid'].join() === 'G';
            out.format = app.formatCombo('Ctrl+Shift+ArrowLeft').replace('⌘', 'Ctrl') + '|' + app.formatCombo('+');
            return out;
        });
        check('Ctrl+C does not start crop', r.ctrlCIgnored);
        check('rebound key works and persists', r.rebound && r.persisted);
        check('assigning a used key moves it', r.conflictMoved && r.newBindingWorks);
        check('? opens the shortcuts panel', r.panelOpen);
        check('shortcuts: short names with the rest in a tooltip; keys written Ctrl+C, as in the menus', r.short && r.keyStyle, JSON.stringify([r.short, r.keyStyle]));
        check('+ records a new key', r.recorded);
        check('typing in the filter is not a shortcut', r.typingSafe);
        check('Esc closes the panel', r.panelClosed);
        check('reset all restores defaults', r.reset);
        check('key combos format for display', r.format === 'Ctrl + Shift + ←|+', r.format);
        await page.close();

        // Profiles: Lightroom Classic's keys, changes kept per profile, own profiles
        const { page: pp } = await newPage(browser, `${baseUrl}/index.html`);
        const rp = await pp.evaluate(async () => {
            const out = {};
            for (const k of Object.keys(localStorage)) if (k.startsWith('jeditor.key')) localStorage.removeItem(k);
            app.loadKeyBindings();
            // No key does two things in one place, in any built-in profile
            out.clashes = [];
            for (const id of Object.keys(app.KEY_PROFILES)) {
                const keys = app.keyProfileDefaults(id), seen = new Map();
                for (const [aid, ctx] of app.KEY_ACTIONS) for (const k of keys[aid]) {
                    const at = ctx + ' ' + k;
                    if (seen.has(at)) out.clashes.push(`${id}: ${k} → ${seen.get(at)} and ${aid}`);
                    seen.set(at, aid);
                }
            }
            app.setKeyProfile('lightroom');
            const kb = app.keyBindings;
            out.lr = kb['edit.crop'].join() === 'R' && kb['flag.red'].join() === '6' && kb['view.single'].join() === 'E'
                && kb['edit.rotateLeft'].join() === 'Ctrl+[' && kb['app.refresh'].join() === 'F5' && kb['flag.star'].join() === 'P';
            // A change in Lightroom's stays there
            app.assignKey('view.grid', 'Shift+G');
            out.lrSaved = JSON.parse(localStorage.getItem('jeditor.keys.lightroom'))['view.grid'].includes('Shift+G')
                && !localStorage.getItem('jeditor.keys');
            app.setKeyProfile('jeditor');
            out.back = app.keyBindings['edit.crop'].join() === 'C' && app.keyBindings['view.grid'].join() === 'G';
            app.setKeyProfile('lightroom');
            out.kept = app.keyBindings['view.grid'].includes('Shift+G');
            app.loadKeyBindings();
            out.remembered = app.keyProfile === 'lightroom';
            // Reset goes back to Lightroom's keys, not jEditor's
            app.resetKeys();
            out.reset = app.keyBindings['view.grid'].join() === 'G' && app.keyBindings['edit.crop'].join() === 'R';
            // The panel: both profiles listed; a new one from the keys in use
            app.toggleShortcutsPanel(true);
            const sel = document.getElementById('shortcuts-profile');
            out.listed = [...sel.options].map(o => o.textContent).join() === 'jEditor,Lightroom Classic' && sel.value === 'lightroom';
            out.noRename = document.getElementById('shortcuts-profile-rename').classList.contains('hidden');
            const made = app.newKeyProfile();
            await new Promise(r => setTimeout(r, 50));
            document.getElementById('uid-input').value = 'Ana';
            document.getElementById('uid-ok').click();
            await made;
            out.made = app.keyProfiles().some(p => p.name === 'Ana' && p.id === app.keyProfile)
                && app.keyBindings['edit.crop'].join() === 'R' && sel.value === app.keyProfile
                && !document.getElementById('shortcuts-profile-rename').classList.contains('hidden');
            // Picking from the list switches
            sel.value = 'jeditor';
            sel.dispatchEvent(new Event('change'));
            out.picked = app.keyProfile === 'jeditor' && app.keyBindings['edit.crop'].join() === 'C';
            app.toggleShortcutsPanel(false);
            for (const k of Object.keys(localStorage)) if (k.startsWith('jeditor.key')) localStorage.removeItem(k);
            return out;
        });
        check('shortcut profiles: no key does two things', !rp.clashes.length, rp.clashes.join('; '));
        check('Lightroom Classic profile has Lightroom\'s keys', rp.lr);
        check('a change is kept in its own profile', rp.lrSaved && rp.back && rp.kept, JSON.stringify(rp));
        check('the profile in use is remembered', rp.remembered);
        check('reset goes back to the profile\'s own keys', rp.reset);
        check('the panel lists profiles; a new one copies the keys in use', rp.listed && rp.noRename && rp.made, JSON.stringify(rp));
        check('picking a profile in the panel switches to it', rp.picked);
        await pp.close();

        // '\\' turns photos 180°: the current one, the grid selection, and in crop
        const { page: p180, issues: i180 } = await newPage(browser, `${baseUrl}/index.html`);
        const r180 = await p180.evaluate(async () => {
            const out = {};
            localStorage.removeItem('jeditor.keys');
            app.loadKeyBindings();
            // Rotation messages are off to start with (Settings → Messages): on, to check this one
            app.uiPrefs.toasts.rotate = true;
            const press = (key) => window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
            const a = makeFakeFile('a.jpg', makeJpegBytes(), 'image/jpeg');
            const b = makeFakeFile('b.jpg', makeJpegBytes(), 'image/jpeg');
            const c = makeFakeFile('c.jpg', makeJpegBytes(), 'image/jpeg');
            app.files = [a, b, c];
            app.currentFile = a;
            app.dirHandle = null;
            document.getElementById('main-interface').classList.remove('hidden');
            app.setView('single');
            const settle = async (f) => { for (let i = 0; i < 100 && (f._rotationQueue || f.pendingRotation); i++) await new Promise(res => setTimeout(res, 20)); };
            press('\\');
            await settle(a);
            out.single = readOrientation(a.handle.bytes) === 3;
            app.setView('grid');
            app.selection = new Set([b, c]);
            press('\\');
            await settle(b); await settle(c);
            out.grid = readOrientation(b.handle.bytes) === 3 && readOrientation(c.handle.bytes) === 3;
            out.toast = [...document.querySelectorAll('.toast')].some(t => t.textContent.includes('180°'));
            // Undo pressed while the batch is still saving: still the whole batch
            app.selection = new Set([b, c]);
            const again = app.rotateBulk(90);
            await app.undo();
            await again;
            await settle(b); await settle(c);
            out.undoMidBatch = readOrientation(b.handle.bytes) === 3 && readOrientation(c.handle.bytes) === 3;
            await app.undo();
            await settle(b); await settle(c);
            out.undo = readOrientation(b.handle.bytes) === 1 && readOrientation(c.handle.bytes) === 1;
            // In the crop editor: upside down, the same crop
            app.setView('single');
            const f = makeFakeFile('crop.jpg', await makeRealJpeg(400, 300, {}), 'image/jpeg');
            app.files = [f];
            app.currentFile = f;
            await app.enterCrop();
            CropEditor.setRect({ x0: -150, y0: -100, x1: 50, y1: 100 });
            const before = { ...CropEditor.rect };
            press('\\');
            const r = CropEditor.rect;
            out.crop = CropEditor.q === 2 && Math.abs((r.x1 - r.x0) - (before.x1 - before.x0)) < 1e-6 && Math.abs(r.x0 + before.x1) < 1e-6;
            CropEditor.undo();
            out.cropUndo = CropEditor.q === 0;
            app.cancelCrop();
            out.listed = app.KEY_ACTIONS.some(k => k[0] === 'edit.rotate180' && k[4].includes('\\'));
            return out;
        });
        check('\\ turns the current photo 180° (losslessly)', r180.single);
        check('\\ turns the grid selection 180°, says so; one undo for the whole selection', r180.grid && r180.toast && r180.undo, JSON.stringify(r180));
        check('undo pressed while a selection is still rotating undoes all of it', r180.undoMidBatch, JSON.stringify(r180));
        check('\\ turns the crop upside down (same crop); editor undo', r180.crop && r180.cropUndo);
        check('180° listed in the shortcuts panel', r180.listed);
        check('rotate 180 suite: no JS errors', i180.errors.length === 0, i180.errors.join('; '));
        await p180.close();
    }

    // ---- 7d. Opening a folder, instant navigation, grid & read-only fixes ----
    console.log('slideshow: the photo on black, a control that fades');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('slides', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('slides', { create: true });
            const bytes = await makeRealJpeg(120, 80);
            for (let i = 1; i <= 3; i++) {
                const w = await (await dir.getFileHandle(`S_${i}.jpg`, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            await sleep(100);
            document.getElementById('fo-ok')?.click();
            app.setView('grid');
            const $ = (id) => document.getElementById(id);
            const key = (k) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            app.startSlideshow();
            await sleep(50);
            const cs = getComputedStyle($('image-container'));
            out.box = [cs.position, cs.top, cs.left, cs.right, cs.bottom, cs.backgroundColor, cs.display];
            out.black = document.body.classList.contains('slideshow') && cs.backgroundColor === 'rgb(0, 0, 0)'
                && cs.position === 'fixed' && [cs.top, cs.left, cs.right, cs.bottom].every(v => v === '0px');
            out.noChrome = getComputedStyle(document.querySelector('#image-container > .controls')).display === 'none';
            const ctl = $('slide-ctl');
            out.hidden = !!ctl && !ctl.classList.contains('show');
            document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
            out.shows = ctl.classList.contains('show');
            out.buttons = [...ctl.querySelectorAll('button')].map(b => b.getAttribute('aria-label')).join();
            // Space pauses (and the control stays), the speed steps 3, 5, 10
            const first = app.currentFile;
            key(' ');
            out.paused = app._slide.paused && !app._slideshowTimer && ctl.querySelector('[data-slide="pause"]').getAttribute('aria-label') === 'Play';
            ctl.querySelector('[data-slide="speed"]').click();
            out.speed = ctl.querySelector('[data-slide="speed"]').textContent === '5 s' && app._slide.ms === 5000;
            // The right arrow steps, through a fade (once the next photo is
            // decoded: it's waited for)
            key('ArrowRight');
            for (let i = 0; i < 100 && !$('current-image').classList.contains('slide-out'); i++) await sleep(10);
            out.fading = $('current-image').classList.contains('slide-out');
            await sleep(300);
            out.stepped = app.currentFile !== first && document.body.classList.contains('slideshow');

            // The next photo not decoded yet: it waits on the one it's on,
            // and the next comes up at full quality, never its thumbnail
            const shown = [];
            const swap0 = app.swapDisplay;
            app.swapDisplay = function (el, kind, file) { shown.push(kind); return swap0.apply(this, arguments); };
            const now = app.currentFile;
            const view = app.viewFiles();
            const nxt = view[(view.indexOf(now) + 1) % view.length];
            app.dropDecoded(nxt);
            let release;
            const gate = new Promise(res => { release = res; });
            const decode0 = app.decodeFull;
            app.decodeFull = function (f) { return f === nxt ? gate.then(() => decode0.call(app, f)) : decode0.call(app, f); };
            key('ArrowRight');
            await sleep(300);
            out.waited = app.currentFile === now && !$('current-image').classList.contains('slide-out');
            release();
            for (let i = 0; i < 100 && app.currentFile !== nxt; i++) await sleep(20);
            await sleep(100);
            out.full = app.currentFile === nxt && !shown.includes('thumb') && shown.includes('full') && app._displayKind === 'full';
            app.decodeFull = decode0;
            app.swapDisplay = swap0;
            // Any other key ends it, and everything's back
            key('x');
            out.ended = !document.body.classList.contains('slideshow') && !$('slide-ctl') && !app._slide && !app._slideshowTimer;
            // A click on the photo ends it too
            app.startSlideshow();
            $('current-image').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
            out.clicked = !app._slide;
            return out;
        });
        check('slideshow: the photo alone, full window, on black; the floating pill hidden', r.black && r.noChrome, JSON.stringify(r));
        check('slideshow: its control shows when the mouse moves: previous, pause, next, speed, end', r.hidden && r.shows && r.buttons === 'Previous,Pause,Next,Seconds on each photo,End the slideshow', r.buttons);
        check('slideshow: Space pauses, the speed steps to 5 s, the arrow steps through a fade', r.paused && r.speed && r.fading && r.stepped, JSON.stringify(r));
        check('slideshow: any other key ends it, and so does a click on the photo', r.ended && r.clicked, JSON.stringify(r));
        check('slideshow: it waits for the next photo, which comes in at full quality, never its thumbnail first', r.waited && r.full, JSON.stringify(r));
        check('slideshow: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('find anything: Ctrl+K (palette.js)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            localStorage.removeItem('jeditor.palette');
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('palette', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('palette', { create: true });
            const bytes = await makeRealJpeg(120, 80);
            const put = async (d, name) => {
                const w = await (await d.getFileHandle(name, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            };
            for (let i = 1; i <= 4; i++) await put(dir, `IMG_000${i}.jpg`);
            await put(await dir.getDirectoryHandle('Ceremony', { create: true }), 'vows.jpg');
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            await sleep(100);
            document.getElementById('fo-ok')?.click();
            app.setView('grid');
            const f = (n) => app.files.find(x => x.name === n);
            app.selection = new Set([f('IMG_0001.jpg'), f('IMG_0002.jpg')]);
            app.updateSelectionUI();
            const input = document.getElementById('palette-input');
            const type = (q) => { input.value = q; input.dispatchEvent(new Event('input')); };
            const press = (key, opts = {}) => input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...opts }));
            const first = () => document.querySelector('#palette-list .palette-row.on .palette-name')?.textContent;
            const heads = () => [...document.querySelectorAll('#palette-list .palette-head')].map(h => h.textContent);

            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
            out.opens = Palette.isOpen() && document.activeElement === input;
            out.selected = document.getElementById('palette-for').textContent;
            out.suggests = heads()[0];
            type('rtl'); out.letters = first();
            type('delte'); out.typo = first();
            type('remove'); out.also = first();
            type('vows'); out.photo = first() + ' ' + heads().join(',');
            type('cerem'); out.folder = heads().includes('Folders') && [...document.querySelectorAll('#palette-list .palette-row[data-kind=folder] .palette-name')].some(n => n.textContent === 'Ceremony');
            // No match: says what was looked for, with one way on
            type('zzqx');
            out.none = document.querySelector('#palette-list .palette-none-what')?.textContent;
            document.querySelector('#palette-list [data-go="all"]').click();
            out.all = heads().join() === 'Every command' && document.querySelectorAll('#palette-list .palette-row[data-kind=cmd]').length > 20 && input.value === '';
            type('rotate left'); out.says = document.querySelector('#palette-list .palette-row.on .palette-sub')?.textContent;
            out.key = document.querySelector('#palette-list .palette-row.on .palette-key')?.textContent;
            // Enter runs it on the selection, and closes
            const calls = [];
            const rotate = app.rotateBulk;
            app.rotateBulk = function (deg) { calls.push(deg); };
            press('Enter');
            app.rotateBulk = rotate;
            out.ran = JSON.stringify(calls) === '[-90]' && !Palette.isOpen();
            // Picked: it comes first next time, under Recent
            Palette.open();
            out.recent = heads()[0] + ': ' + first();
            press('ArrowDown');
            out.moved = first() !== 'Rotate left';
            press('Escape');
            out.escape = !Palette.isOpen();
            // Not over another dialog
            UI.confirm({ title: 'Sure?', message: 'A test' });
            await sleep(50);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
            out.notOver = !Palette.isOpen();
            document.querySelector('#ui-dialog .btn:not(.primary)')?.click();
            await sleep(50);
            // On the start page: projects and the commands that work there
            out.menus = Themes.MENUS.Edit.some(m => m[1] === 'app.palette') && app.KEY_ACTIONS.some(a => a[0] === 'app.palette' && a[4][0] === 'Ctrl+K');
            // In the guide and the tour; during the tour Esc closes it, not the tour
            out.guide = Guide.CARDS.some(c => c[2] === 'Find anything' && c[4].includes('app.palette'));
            await Tour.start();
            await Tour.go(Tour.steps.findIndex(x => x.id === 'find'));
            await sleep(200);
            out.stop = Tour.steps[Tour.i].id === 'find' && /Ctrl/.test(document.querySelector('.tour-card').textContent);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
            out.inTour = Palette.isOpen();
            press('Escape');
            out.tourStays = !Palette.isOpen() && Tour.running;
            Tour.end();
            return out;
        });
        check('find anything: no match says "Nothing matches “zzqx”", and Show every command lists them all', r.none === 'Nothing matches \u201czzqx\u201d' && r.all, JSON.stringify([r.none, r.all]));
        check('Ctrl+K opens Find anything, its box ready to type in', r.opens, JSON.stringify(r));
        check('find anything: says what is selected, and suggests what fits it', r.selected === '2 selected' && r.suggests === 'For the 2 selected', JSON.stringify(r));
        check('find anything: letters in order, a typo and other words for it all match', r.letters === 'Rotate left' && r.typo === 'Move to trash' && r.also === 'Move to trash', JSON.stringify(r));
        check('find anything: finds photos (in subfolders too) and folders', r.photo.startsWith('vows.jpg') && r.folder, JSON.stringify(r));
        check('find anything: commands say what they act on, and show their key', r.says === '2 selected' && r.key === '[', JSON.stringify(r));
        check('find anything: Enter runs the command on the selection and closes', r.ran, JSON.stringify(r));
        check('find anything: what was picked comes first next time; arrows move; Esc closes', r.recent === 'Recent: Rotate left' && r.moved && r.escape, JSON.stringify(r));
        check('find anything: never opens over another dialog', r.notOver, JSON.stringify(r));
        check('find anything: in the menus and the shortcuts list', r.menus, JSON.stringify(r));
        check('find anything: a card in the guide, and a stop in the tour where Ctrl+K works', r.guide && r.stop && r.inTour, JSON.stringify(r));
        check('find anything: during the tour, Esc closes it and the tour carries on', r.tourStays, JSON.stringify(r));
        check('find anything: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // The top bar names the photo you're on and where it is, whatever way
    // you got to it in the grid (it kept the last one, or the page's own
    // "filename.jpg 1 / 50")
    console.log('grid: the top bar shows the current photo');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (f) => { for (let i = 0; i < 100 && !f(); i++) await sleep(20); };
            const root = makeDir('Order'), sub = makeDir('Smith');
            const put = async (d, n) => { const h = makeHandle(n, await makeRealJpeg(90, 60, { color: 'teal' }), 'image/jpeg'); d._files.set(n, h); };
            for (const n of ['a1.jpg', 'a2.jpg', 'a3.jpg']) await put(root, n);
            for (const n of ['s1.jpg', 's2.jpg']) await put(sub, n);
            root._dirs.set('Smith', sub);
            root.values = async function* () { yield* root._files.values(); yield* root._dirs.values(); };
            sub.values = async function* () { yield* sub._files.values(); };
            const bar = () => `${document.getElementById('file-name-text').textContent} ${document.getElementById('file-count').textContent}`;
            await app.openDirectory(root, { scope: 'Smith' });
            await until(() => app.viewMode === 'grid' && !app.isLoading);
            out.atFolder = bar();
            Folders.setScope('');
            app.contextItemsFor(app.files.find(f => f.name === 'a2.jpg')._gridEl, false);
            out.rightClicked = bar();
            app.removeFilesFromApp([app.currentFile]);
            out.nextAfterDelete = bar();
            return out;
        });
        check('opened at one of its folders, the top bar has that folder\'s first photo', r.atFolder === 's1.jpg 1 / 2', JSON.stringify(r));
        check('a photo right-clicked in the grid is the one in the top bar', r.rightClicked === 'a2.jpg 2 / 3', JSON.stringify(r));
        check('the current photo deleted in the grid: the top bar has the next one', r.nextAfterDelete === 'a3.jpg 2 / 2', JSON.stringify(r));
        check('no page errors', issues.errors.length === 0, issues.errors.join(' | '));
        await page.close();
    }

    console.log('viewer: open, instant navigation, grid, read-only');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const dir = makeDir('Order');
            for (let i = 1; i <= 4; i++) {
                const h = makeHandle(`s${i}.jpg`, await makeRealJpeg(300, 200, { color: `hsl(${i * 80},60%,50%)` }), 'image/jpeg');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 50 && app._displayKind !== 'full'; i++) await new Promise(res => setTimeout(res, 20));
            const img = document.getElementById('current-image');
            out.visible = !document.getElementById('image-container').classList.contains('hidden') &&
                img.naturalWidth === 300 && app.viewMode === 'single';

            // Neighbor is pre-decoded: next photo is on screen synchronously
            const next = app.files[1];
            for (let i = 0; i < 50 && !(next._decodedEl && next._decodedEl._decoded); i++) await new Promise(res => setTimeout(res, 20));
            app.navigate(1);
            out.instant = document.getElementById('current-image') === next._decodedEl && app._displayKind === 'full';

            // Refresh doesn't duplicate
            await app.refreshFolder();
            out.noDupes = app.files.length === 4;

            // Grid Up/Down follows the real column count
            app.setView('grid');
            document.getElementById('grid-view').style.setProperty('--grid-item-size', '300px');
            const cols = getComputedStyle(document.getElementById('grid-view')).gridTemplateColumns.split(' ').length;
            out.cols = app.getGridColumnCount() === cols;

            // Read-only: edits refused up front
            app.readOnlyMode = true;
            const before = app.files[0].handle.writes;
            const res = await app.rotateImage(app.files[0], 90);
            out.readOnly = res === false && app.files[0].handle.writes === before &&
                [...document.querySelectorAll('.toast')].some(t => /read-only/.test(t.textContent));
            app.readOnlyMode = false;
            const snap = app.perfSnapshot().join('\n');
            out.perf = /Undo: \d+ steps/.test(snap) && /Images decoded/.test(snap) && /Photo load/.test(snap);
            // Off in Settings to start with: the shortcut does nothing
            app.toggleDebugConsole();
            out.debugOff = !document.getElementById('debug-console').classList.contains('open');
            app.uiPrefs.debugConsole = true;
            app.toggleDebugConsole();
            out.perfShown = /Thumbnails:/.test(document.getElementById('debug-perf').textContent);
            app.toggleDebugConsole();
            app.uiPrefs.debugConsole = false;
            app.selection = new Set([app.files[0]]);
            app.updateSelectionUI();
            out.selectionText = document.getElementById('selection-count').textContent;
            // The pill (jEditor's own look): the count, then Rotate, Move to,
            // Export and Delete as icons, then More, which has Rename
            const shown = [...document.querySelectorAll('#selection-bar > button')].filter(b => b.getClientRects().length)
                .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left).map(b => b.id);
            out.pill = shown.join();
            out.pillWords = getComputedStyle(document.querySelector('#selection-count .sel-word')).display === 'none';
            out.moreRename = app.selectionMoreItems().some(it => /^Rename 1…$/.test(it[0])) && !app.selectionMoreItems().some(it => /^Export/.test(it[0]));
            // Leaving the grid clears the tiles' highlight too, so photos
            // selected earlier don't light up when the grid comes back
            app.setView('grid');
            app.selection = new Set(app.files.slice(0, 3));
            app.updateSelectionUI();
            app.setView('single');
            out.noStaleRings = !document.querySelector('#grid-view .grid-item.selected');
            app.setView('grid');
            out.onlyCurrentRinged = [...document.querySelectorAll('#grid-view .grid-item.selected')].map(t => t._file).join() === String(app.currentFile);
            return out;
        });
        check('opening a folder shows the photo (no blank screen)', r.visible);
        check('next photo swaps in instantly (pre-decoded)', r.instant);
        check('refresh adds no duplicates', r.noDupes);
        check('grid Up/Down uses the real column count', r.cols);
        check('read-only photos refuse edits with a message', r.readOnly);
        check('selection count reads "1 selected"', r.selectionText === '1 selected', r.selectionText);
        check('selection pill: the count, Rotate, Move to, Export, Delete, then More (with Rename); icons only', r.pill === 'btn-clear-selection,btn-rotate-left-bulk,btn-move-to,btn-sel-export,btn-trash,btn-export' && r.pillWords && r.moreRename, JSON.stringify([r.pill, r.pillWords, r.moreRename]));
        check('back in the grid, only the current photo is selected (no stale rings)', r.noStaleRings && r.onlyCurrentRinged,
            JSON.stringify({ stale: !r.noStaleRings, only: r.onlyCurrentRinged }));
        check('debug console is off until turned on in Settings', r.debugOff);
        check('debug console shows a performance readout', r.perf && r.perfShown);
        check('viewer suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7d2. Review fixes: the ends of a folder, a folder left mid-thumbnail, redo ----
    console.log('viewer & thumbnails: folder ends, folder switch, redo');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const png = new Uint8Array(await (await new Promise(res => { const c = document.createElement('canvas'); c.width = c.height = 1; c.toBlob(res, 'image/png'); })).arrayBuffer());
            // On the first photo, the last is its neighbour (Left wraps to
            // it): its decode is kept, one in the middle goes
            app.files = Array.from({ length: 12 }, (_, i) => makeFakeFile(`p${i}.png`, png, 'image/png'));
            for (const f of app.files) { f.fullImageUrl = URL.createObjectURL(new Blob([png])); f._decodedEl = { _decoded: true }; }
            app.currentFile = app.files[0];
            app.cleanupObjectURLs();
            const kept = (i) => !!app.files[i].fullImageUrl && !!app.files[i]._decodedEl;
            out.ends = [kept(1), kept(11), kept(8), kept(7), kept(5)];

            // A thumbnail still being made when another folder opens: not
            // asked of that folder, nor cached as this photo's
            // Noise, so it's over the size that serves as its own thumbnail
            const nc = document.createElement('canvas'); nc.width = nc.height = 200;
            const nd = nc.getContext('2d').createImageData(200, 200);
            for (let i = 0; i < nd.data.length; i++) nd.data[i] = (i % 4 === 3) ? 255 : Math.random() * 256;
            nc.getContext('2d').putImageData(nd, 0, 0);
            const big = new Uint8Array(await (await new Promise(res => nc.toBlob(res, 'image/png'))).arrayBuffer());
            out.bigEnough = big.length > app.THUMB_FAST_PATH_BYTES;
            const fe = makeFakeFile('scan0001.png', big, 'image/png');
            app.files = [fe];
            const was = app.dirHandle, idbGet = app.idbGetThumb, idbPut = app.idbPutThumb, fcGet = FolderCache.getThumb, fcPut = FolderCache.putThumb;
            let release, puts = 0, asked = 0;
            const gate = new Promise(res => { release = res; });
            app.dirHandle = makeDir('Order A');
            app.idbGetThumb = async () => { await gate; return null; };
            app.idbPutThumb = () => { puts++; };
            FolderCache.getThumb = async () => { asked++; return null; };
            FolderCache.putThumb = () => { puts++; };
            const made = app.makeThumbnail(fe);
            await new Promise(res => setTimeout(res, 20));
            app.dirHandle = makeDir('Order B');
            release();
            await made;
            out.switched = [puts, asked, !!fe.thumbnailUrl];
            // ...and made as usual when nothing changed
            app.idbGetThumb = async () => null;
            await app.makeThumbnail(fe);
            out.same = [puts > 0, !!fe.thumbnailUrl];
            Object.assign(app, { dirHandle: was, idbGetThumb: idbGet, idbPutThumb: idbPut });
            Object.assign(FolderCache, { getThumb: fcGet, putThumb: fcPut });

            // Redo's "still here": those open, in their order
            const a = makeFakeFile('a.png', png, 'image/png'), b = makeFakeFile('b.png', png, 'image/png'), gone = makeFakeFile('c.png', png, 'image/png');
            app.files = [b, a];
            out.still = app.stillHere([a, gone, b]).map(f => f.name).join();
            app.files = [];
            return out;
        });
        check('the first photo keeps the last one decoded (its neighbor round the end)', r.ends.join() === 'true,true,true,false,false', r.ends.join());
        check('a thumbnail from a folder just left isn\'t cached or asked of the new one', r.switched.join() === '0,0,false', r.switched.join());
        check('...and is made and cached when the folder stays', r.bigEnough && r.same.join() === 'true,true', JSON.stringify([r.bigEnough, r.same]));
        check('redo finds the photos still open', r.still === 'a.png,b.png', r.still);
        check('review fixes: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- Previews take turns: the photo on screen first (makePreview) ----
    console.log('previews take turns: the photo on screen first');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const png = new Uint8Array([137, 80, 78, 71]);
            const fs = Array.from({ length: 20 }, (_, i) => makeFakeFile(`p${i}.png`, png, 'image/png'));
            app.files = fs;
            app.currentFile = fs[0];
            // Each job waits until it's let go; what started, and in which slot
            const started = [], open = new Map(), stopped = [];
            const run = (f) => (slot) => new Promise((res, rej) => {
                started.push(app.files.indexOf(f));
                open.set(f, () => res({ blob: new Blob(['x']), w: 1, h: 1 }));
                if (slot.signal) slot.signal.addEventListener('abort', () => stopped.push(app.files.indexOf(f)));
            });
            const settle = (p) => p.then(() => 'made', (e) => (e && e.cancelled ? 'dropped' : 'failed'));
            // The photos either side and ahead: they leave a slot free
            const bg = app.previewSlots() - 1;
            const near = [1, 19, 2, 3].slice(0, bg + 1);
            const ns = near.map(i => settle(app.makePreview(fs[i], run(fs[i]), 'test')));
            await sleep(0);
            out.oneFree = started.join() === near.slice(0, bg).join();
            // The photo on screen starts at once, in the slot left free
            fs[0]._previewPinned = false;
            const cur = settle(app.makePreview(fs[0], run(fs[0]), 'test'));
            await sleep(0);
            out.currentAtOnce = started.join() === near.slice(0, bg).concat(0).join();
            out.wantStopped = near.slice(0, bg).concat(0).sort((a, b) => a - b).join();
            out.waiting = app.previewWaiting();
            // Asked for by something else (Duplicates, Adjust): kept, whatever's on screen
            fs[15]._previewPinned = true;
            const pinned = settle(app.makePreview(fs[15], run(fs[15]), 'test'));
            // Moved far on: the photo there jumps the queue; those near the
            // old one are dropped, running or not
            app.currentFile = fs[10];
            const far = settle(app.makePreview(fs[10], run(fs[10]), 'test'));
            await sleep(0);
            out.farFirst = started.includes(10) && (!started.includes(15) || started.indexOf(10) < started.indexOf(15));
            out.stopped = stopped.sort((a, b) => a - b).join();
            out.dropped = (await Promise.all([...ns, cur])).every(x => x === 'dropped');
            open.get(fs[10])();
            out.far = await far;
            await sleep(0);
            out.notWaiting = !app.previewWaiting();
            // ...and the kept one goes on and is made
            await sleep(0);
            if (open.has(fs[15])) open.get(fs[15])();
            out.pinned = await pinned;

            // Each photo that wasn't ready says in the log how long it took and why
            const edge = app.previewEdge();
            const big = makeFakeFile('slow.jpg', await makeRealJpeg(edge * 2, Math.round(edge * 1.5), {}), 'image/jpeg');
            app.files = [big];
            app.currentFile = big;
            app.dirHandle = null;
            document.getElementById('main-interface').classList.remove('hidden');
            app.setView('single');
            for (let i = 0; i < 200 && !(app._displayKind === 'full' && app._displayFile === big); i++) await sleep(25);
            const lines = [...document.querySelectorAll('#debug-log div')].map(d => d.textContent);
            out.logLine = lines.find(l => / View: slow\.jpg /.test(l)) || lines.slice(-3).join(' | ');
            return out;
        });
        check('previews for the photos either side and ahead leave a slot free', r.oneFree, JSON.stringify(r));
        check('...the photo on screen starts at once, and the folder\'s thumbnails wait for it', r.currentAtOnce && r.waiting, JSON.stringify(r));
        check('moved on: the new photo goes first; previews near the old one are dropped and stopped', r.farFirst && r.dropped && r.stopped === r.wantStopped, JSON.stringify(r));
        check('...the new photo\'s preview is made, and nothing\'s waiting after it', r.far === 'made' && r.notWaiting, JSON.stringify(r));
        check('a preview asked for by Adjust, Crop or Duplicates is never dropped', r.pinned === 'made', JSON.stringify(r));
        check('the log says how long a photo took to show at full quality, and where the time went',
            /View: slow\.jpg \d+×\d+ \d+ ms.*\(made: .*worker \d+.*shown \d+\)/.test(r.logLine), r.logLine);
        check('previews take turns: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7e. Screen-sized previews for big scans ----
    console.log('screen-sized previews');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const edge = app.previewEdge();
            const big = makeFakeFile('big.jpg', await makeRealJpeg(edge * 2, Math.round(edge * 1.5), { exif: true }), 'image/jpeg');
            app.files = [big];
            app.currentFile = big;
            app.dirHandle = null;
            document.getElementById('main-interface').classList.remove('hidden');
            app.setView('single');
            for (let i = 0; i < 200 && app._displayKind !== 'full'; i++) await new Promise(res => setTimeout(res, 25));
            const img = document.getElementById('current-image');
            out.isPreview = img._isPreview === true && Math.max(img.naturalWidth, img.naturalHeight) <= edge;
            // A screen-sized photo is shown from the original, without a worker decode first
            let workerCalls = 0;
            const gen = app.generatePreview.bind(app);
            app.generatePreview = (...a) => { workerCalls++; return gen(...a); };
            const small = makeFakeFile('small.jpg', await makeRealJpeg(Math.round(edge * 0.7), Math.round(edge * 0.5), {}), 'image/jpeg');
            const src = await app.getDisplaySource(small);
            out.smallDirect = workerCalls === 0 && src.isPreview === false && src.w === Math.round(edge * 0.7);
            app.generatePreview = gen;
            out.origDims = big._dims && big._dims.w === edge * 2;
            out.cached = !!(await app.idbGet('previews', big._preview.key));

            // Rotation on a preview still shows instantly
            await app.rotateImage(big, 90);
            out.rotatedShown = /rotate\(90deg\)/.test(document.getElementById('current-image').style.transform);

            // Zooming past fit swaps in the original
            app.zoomBy(2);
            for (let i = 0; i < 200 && document.getElementById('current-image')._isPreview; i++) await new Promise(res => setTimeout(res, 25));
            const full = document.getElementById('current-image');
            out.upgraded = !full._isPreview && Math.max(full.naturalWidth, full.naturalHeight) === edge * 2;
            out.zoomKept = app.zoom === 2 && /scale\(/.test(full.style.transform);

            // Crop still renders at full resolution from the original
            app.zoomBy(0);
            await app.enterCrop();
            out.cropDims = `${CropEditor.W}x${CropEditor.H}`;
            app.cancelCrop();

            // Double-click: in to 100% on the clicked spot, again back to fit.
            // Start and measure only when nothing is still in flight: the
            // earlier rotation's save, the original replacing the preview,
            // the zoom animation (a busy CI machine runs all of these late)
            const steady = async () => {
                let el = null;
                for (let i = 0; i < 200; i++) {
                    await new Promise(res => setTimeout(res, 25));
                    el = document.getElementById('current-image');
                    if (!big._rotationQueue && !big.pendingRotation && !big.savingRotation && el.complete &&
                        (app.zoom <= 1 || !el._isPreview) && !el.getAnimations().some(an => an.playState === 'running')) break;
                }
                await Promise.all(el.getAnimations().map(an => an.finished.catch(() => {})));
                return el;
            };
            const dbl = (x, y) => document.getElementById('current-image')
                .dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: x, clientY: y }));
            const view = await steady();
            const b0 = view.getBoundingClientRect();
            // Mouse events carry whole pixels
            const px = Math.round(b0.left + b0.width * 0.3), py = Math.round(b0.top + b0.height * 0.6);
            dbl(px, py);
            const shown = await steady();
            // 100%: the original's pixels one-to-one with screen pixels — its
            // on-screen size is its pixel size (whichever way round it is)
            const sb = shown.getBoundingClientRect();
            out.dblZoom = Math.abs(Math.max(sb.width, sb.height) - Math.max(shown.naturalWidth, shown.naturalHeight)) < 2 && !shown._isPreview;
            const b1 = shown.getBoundingClientRect();
            const ux = (px - b0.left) / b0.width, uy = (py - b0.top) / b0.height;
            out.dblDrift = Math.hypot(b1.left + b1.width * ux - px, b1.top + b1.height * uy - py);
            out.dblState = JSON.stringify({ zoom: app.zoom, pan: [app.panX, app.panY], swapped: shown !== view,
                preview: !!shown._isPreview, t0: view.style.transform, t1: shown.style.transform });
            dbl(px + 30, py + 30);
            out.dblFit = app.zoom === 1 && app.panX === 0 && app.panY === 0;

            // Wheel: zooms on the pointer, up to 3200% of the photo's pixels,
            // sharp squares from 200%
            const wheel = (x, y, dy) => document.getElementById('current-image')
                .dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: x, clientY: y, deltaY: dy }));
            const w0 = (await steady()).getBoundingClientRect();
            const wx = Math.round(w0.left + w0.width * 0.7), wy = Math.round(w0.top + w0.height * 0.4);
            for (let i = 0; i < 6; i++) wheel(wx, wy, -100);
            const zoomedEl = await steady();
            const w1 = zoomedEl.getBoundingClientRect();
            const wux = (wx - w0.left) / w0.width, wuy = (wy - w0.top) / w0.height;
            out.wheelDrift = Math.hypot(w1.left + w1.width * wux - wx, w1.top + w1.height * wuy - wy);
            out.wheelZoomed = app.zoom > 2;
            for (let i = 0; i < 80; i++) wheel(wx, wy, -100);
            const one = app.oneToOneZoom();
            out.maxPct = Math.round(app.zoom / one * 100);
            out.pixelatedAtMax = document.getElementById('current-image').classList.contains('pixelated');
            out.readout = document.getElementById('zoom-level').textContent;
            app.zoomTo(one * 1.5);
            out.sharpAt150 = document.getElementById('current-image').classList.contains('pixelated');
            app.zoomTo(one * 0.8);
            out.smoothAt80 = !document.getElementById('current-image').classList.contains('pixelated');
            window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
            out.keyFit = app.zoom === 1 && app.panX === 0 && !document.getElementById('current-image').classList.contains('pixelated');

            // An edit kept in jEditor: shown from a
            // screen-sized copy, and zoomed in, from the photo's own pixels
            // with the edit on them
            const until = async (fn, ms) => { const t = Date.now(); while (!fn() && Date.now() - t < ms) await new Promise(r => setTimeout(r, 50)); };
            const ef = app.currentFile;
            ef._edit = Edits.turned(ef._edit, 1);
            app.editChanged(ef);
            await until(() => app._displayFile === ef && app.elements.currentImage._isPreview && ef._edited && app.elements.currentImage._url === ef._edited.url, 10000);
            const shownEdge = Math.max(app.elements.currentImage.naturalWidth, app.elements.currentImage.naturalHeight);
            app.zoomTo(app.maxZoom());
            await until(() => !app.elements.currentImage._isPreview, 20000);
            const ei = app.elements.currentImage;
            app.updateImageTransform();
            out.editedZoom = JSON.stringify({ preview: !!ei._isPreview, shownEdge, big: Math.max(ei.naturalWidth, ei.naturalHeight), sharp: ei.classList.contains('pixelated'), edit: !!ef._edit });
            out.editedFull = !ei._isPreview && Math.max(ei.naturalWidth, ei.naturalHeight) > shownEdge * 1.5 && ei.classList.contains('pixelated');
            delete ef._edit;
            app.editChanged(ef);
            return { ...out, expectCrop: `${Math.round(edge * 1.5)}x${edge * 2}` };
        });
        check('big scan shows a screen-sized preview', r.isPreview);
        check('original dimensions reported for the preview', r.origDims);
        check('screen-sized photo skips the preview worker', r.smallDirect);
        check('preview cached in IndexedDB', r.cached);
        check('rotating a previewed photo shows instantly', r.rotatedShown);
        check('zooming in swaps to the full-resolution original', r.upgraded && r.zoomKept);
        check('crop works at original resolution after rotation', r.cropDims === r.expectCrop, `${r.cropDims} vs ${r.expectCrop}`);
        check('double-click zooms to 100% on the clicked spot', r.dblZoom && r.dblDrift < 2, `drift ${r.dblDrift}px ${r.dblState}`);
        check('double-click again zooms back to fit', r.dblFit);
        check('wheel zoom keeps the spot under the pointer', r.wheelZoomed && r.wheelDrift < 2, `drift ${r.wheelDrift}px`);
        check('zoom goes up to 3200% of the photo\'s pixels, and no further', r.maxPct === 3200 && r.readout === '3200%', `${r.maxPct}% / ${r.readout}`);
        check('past 100% pixels are sharp squares (no smoothing); smoothed when shrunk', r.pixelatedAtMax && r.sharpAt150 && r.smoothAt80);
        check('0 zooms back to fit', r.keyFit);
        check('a photo with an edit not saved yet zooms in to its own pixels, sharp', r.editedFull, r.editedZoom);
        check('preview suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7f. Duplicate finder & culling ----
    console.log('duplicates');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            // Deterministic "photo": random blocks from a seed
            const scene = async (seed, w, h, { brighten = 0, rotate = false } = {}) => {
                const c = document.createElement('canvas');
                c.width = rotate ? h : w; c.height = rotate ? w : h;
                const g = c.getContext('2d');
                if (rotate) { g.translate(h, 0); g.rotate(Math.PI / 2); }
                let x = seed;
                const rnd = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
                g.fillStyle = `hsl(${seed * 50 % 360},40%,${30 + brighten}%)`;
                g.fillRect(0, 0, w, h);
                for (let i = 0; i < 14; i++) {
                    g.fillStyle = `hsl(${rnd() * 360},60%,${20 + rnd() * 50 + brighten}%)`;
                    g.fillRect(rnd() * w, rnd() * h, w * (0.1 + rnd() * 0.4), h * (0.1 + rnd() * 0.4));
                }
                return new Uint8Array(await (await new Promise(res => c.toBlob(res, 'image/jpeg', 0.9))).arrayBuffer());
            };
            const dir = makeDir('Order 88');
            const add = (name, bytes) => { const h = makeHandle(name, bytes, 'image/jpeg'); dir._files.set(name, h); };
            const a = await scene(7, 600, 400);
            add('a.jpg', a);
            add('a_copy.jpg', a.slice());
            add('a_rescan.jpg', await scene(7, 900, 600, { brighten: 6, rotate: true }));
            add('b.jpg', await scene(21, 600, 400));
            add('c.jpg', await scene(42, 600, 400));
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();

            const press = (key, mods = {}) =>
                window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...mods }));
            press('d');
            for (let i = 0; i < 200 && !(Dupes.groups && Dupes.groups.length && document.querySelector('.dupe-card')); i++) {
                await new Promise(res => setTimeout(res, 25));
            }
            out.open = Dupes.isOpen;
            out.groups = Dupes.groups.map(g => g.files.map(f => f.name).sort().join('+'));
            let g = Dupes.groups[0];
            out.best = g && g.best.name;
            out.exact = g && [...g.exact].map(f => f.name).sort().join('+');
            out.cards = document.querySelectorAll('.dupe-card').length;

            // Similarity is rotation-invariant; unrelated photos don't match
            const fa = app.files.find(f => f.name === 'a.jpg')._fp;
            const fr = app.files.find(f => f.name === 'a_rescan.jpg')._fp;
            const fb = app.files.find(f => f.name === 'b.jpg')._fp;
            out.simRescan = Dupes.similarity(fa, fr).map(v => v.toFixed(2)).join('/');
            out.simOther = Dupes.similarity(fa, fb).map(v => v.toFixed(2)).join('/');
            out.rescanMatches = Dupes.isMatch(fa, fr, Dupes.SENSITIVITY.normal);
            out.otherRejected = !Dupes.isMatch(fa, fb, Dupes.SENSITIVITY.loose);

            // Show in grid (G): only the group, its extras selected, a chip;
            // the chip shows everything again
            out.startMarked = Dupes.markedFiles().map(f => f.name).sort().join('+');
            press('g');
            out.grid = {
                closed: !Dupes.isOpen,
                view: app.viewFiles().map(f => f.name).join('+'),
                heads: document.querySelectorAll('#grid-view .dupe-grid-head').length,
                keep: [...document.querySelectorAll('#grid-view .dupe-tile-keep')].map(b => b.parentElement._file.name).join(),
                selected: [...app.selection].map(f => f.name).sort().join('+'),
                chip: document.getElementById('fb-dupes-chip').textContent
            };
            document.getElementById('fb-dupes-chip').click();
            out.gridBack = app.viewFiles().length === 5 && !Dupes.inGrid &&
                document.getElementById('fb-dupes-chip').classList.contains('hidden') && !document.querySelector('#grid-view .dupe-grid-head');
            press('d');
            for (let i = 0; i < 200 && !(Dupes.groups && Dupes.groups.length && document.querySelector('.dupe-card')); i++) {
                await new Promise(res => setTimeout(res, 25));
            }
            g = Dupes.groups[0];

            // Cull: keep suggested (K), trash the rest (Enter)
            press('k');
            out.marked = g.marked.size;
            press('Enter');
            for (let i = 0; i < 100 && app.files.length !== 3; i++) await new Promise(res => setTimeout(res, 20));
            out.left = app.files.map(f => f.name).sort().join(',');
            out.doneMessage = document.getElementById('dupes-stage').textContent;
            press('Escape');
            out.closed = !Dupes.isOpen;
            await app.undo();
            out.restored = app.files.length === 5;
            return out;
        });
        check('D opens the duplicate finder', r.open);
        check('finds one group: copy + rotated re-scan', JSON.stringify(r.groups) === '["a.jpg+a_copy.jpg+a_rescan.jpg"]', JSON.stringify(r.groups));
        console.log(`  info  similarity (layout/detail): re-scan ${r.simRescan}, unrelated ${r.simOther}`);
        check('rotation-invariant match (re-scan matches, other photo does not)', r.rescanMatches && r.otherRejected, `${r.simRescan} / ${r.simOther}`);
        check('suggests the highest-resolution copy', r.best === 'a_rescan.jpg', String(r.best));
        check('exact copies flagged', r.exact === 'a.jpg+a_copy.jpg', String(r.exact));
        check('every group\'s cards rendered', r.cards === 3, String(r.cards));
        check('every group starts with all but the suggested keeper marked', r.startMarked === 'a.jpg+a_copy.jpg', r.startMarked);
        check('Show in grid: only the group, keeper first, under a heading with a Keep badge', r.grid.closed && /^a_rescan\.jpg\+(a\.jpg\+a_copy\.jpg|a_copy\.jpg\+a\.jpg)$/.test(r.grid.view) && r.grid.heads === 1 && r.grid.keep === 'a_rescan.jpg', JSON.stringify(r.grid));
        check('Show in grid: the marked photos come selected, the chip counts them all', r.grid.selected === 'a.jpg+a_copy.jpg' && /^Duplicates \(3\)/.test(r.grid.chip), JSON.stringify(r.grid));
        check('the Duplicates chip shows every photo again', r.gridBack);
        check('K marks all but the suggested keeper', r.marked === 2, String(r.marked));
        check('Enter trashes marked photos', r.left === 'a_rescan.jpg,b.jpg,c.jpg', r.left);
        check('finished state reported', /All done/.test(r.doneMessage), r.doneMessage);
        check('Esc closes; Ctrl+Z restores the trashed duplicates', r.closed && r.restored);
        check('duplicates suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7g. Duplicates: scanner beds, tilt, no chaining ----
    console.log('duplicates: scan-order cases');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            Dupes.init(app);
            // A "photo": deterministic blocks from a seed
            const photo = (seed) => {
                const c = document.createElement('canvas');
                c.width = 600; c.height = 400;
                const g = c.getContext('2d');
                let x = seed;
                const rnd = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648;
                g.fillStyle = `hsl(${seed * 50 % 360},40%,35%)`;
                g.fillRect(0, 0, 600, 400);
                for (let i = 0; i < 18; i++) {
                    g.fillStyle = `hsl(${rnd() * 360},60%,${20 + rnd() * 50}%)`;
                    g.fillRect(rnd() * 600, rnd() * 400, 60 + rnd() * 200, 40 + rnd() * 150);
                }
                return c;
            };
            // Scan it: a small print on a big white bed, tilted, optionally turned
            const scan = (src, { tilt = 0, quarter = 0, margin = 0.25 } = {}) => {
                const W = 1200, H = 900;
                const c = document.createElement('canvas');
                c.width = quarter % 2 ? H : W; c.height = quarter % 2 ? W : H;
                const g = c.getContext('2d');
                g.fillStyle = '#f4f2ee';
                g.fillRect(0, 0, c.width, c.height);
                g.translate(c.width / 2, c.height / 2);
                g.rotate(quarter * Math.PI / 2 + tilt * Math.PI / 180);
                const pw = W * (1 - 2 * margin), ph = H * (1 - 2 * margin);
                g.drawImage(src, -pw / 2, -ph / 2, pw, ph);
                return Dupes.fingerprintFromCanvas(c);
            };
            const A = photo(3), B = photo(11), C = photo(29);
            const a1 = scan(A, { tilt: -1.5 });
            const a2 = scan(A, { tilt: 3, quarter: 1, margin: 0.2 }); // re-scan: turned, placed differently
            const b1 = scan(B, { tilt: 1 });
            const c1 = scan(C, { tilt: -2 });
            const sens = Dupes.SENSITIVITY.normal;
            out.rescan = Dupes.isMatch(a1, a2, sens);
            out.bedsIgnored = !Dupes.isMatch(a1, b1, sens) && !Dupes.isMatch(b1, c1, sens) && !Dupes.isMatch(a1, c1, Dupes.SENSITIVITY.loose);
            out.sims = [Dupes.similarity(a1, a2), Dupes.similarity(a1, b1)].map(p => p.map(v => v.toFixed(2)).join('/')).join(' vs ');

            // A featureless frame never near-matches
            const blank = document.createElement('canvas');
            blank.width = 600; blank.height = 400;
            const bg = blank.getContext('2d');
            bg.fillStyle = '#777'; bg.fillRect(0, 0, 600, 400);
            out.weak = Dupes.fingerprintFromCanvas(blank).weak;

            // No chaining: x~y and y~z but not x~z must not become one group
            const files = ['x.jpg', 'y.jpg', 'z.jpg'].map(n => makeFakeFile(n, [1], 'image/jpeg', 1 + n.charCodeAt(0)));
            const saved = { fp: Dupes.fingerprint, match: Dupes.isMatch };
            Dupes.fingerprint = async (f) => ({ name: f.name });
            const rel = new Set(['x.jpg|y.jpg', 'y.jpg|z.jpg']);
            Dupes.isMatch = (p, q) => rel.has(p.name + '|' + q.name) || rel.has(q.name + '|' + p.name);
            const groups = await Dupes.findGroups(files, sens);
            Dupes.fingerprint = saved.fp;
            Dupes.isMatch = saved.match;
            out.noChain = groups.length === 1 && groups[0].files.length === 2;
            return out;
        });
        console.log(`  info  bed scans (layout/detail): re-scan ${r.sims}`);
        check('re-scan turned and re-placed on the bed still matches', r.rescan);
        check('unrelated prints on a white bed do not match', r.bedsIgnored);
        check('featureless frames are flagged weak', r.weak);
        check('look-alikes cannot chain unrelated photos into one group', r.noChain);
        check('scan-order duplicates: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7g2. A button clicked doesn't stay highlighted ----
    // Clicked, a button kept the keyboard: the next key (Esc, an arrow to
    // the next photo) showed its keyboard ring, and it stayed. Dialogs and
    // menus opened from the keyboard still give it back.
    console.log('a button clicked doesn\'t stay highlighted');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(async () => {
            const dir = makeDir('Sticky');
            for (let i = 1; i <= 3; i++) dir._files.set(`s${i}.jpg`, makeHandle(`s${i}.jpg`, await makeRealJpeg(300, 200, { color: `hsl(${i * 80},60%,50%)` }), 'image/jpeg'));
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            await new Promise(r => setTimeout(r, 400));
        });
        const ring = () => page.evaluate(() => [...document.querySelectorAll(':focus-visible')].map(e => e.id || e.className).join());
        // The view switch is in More in 2.0's pill: on the pill for this
        await page.evaluate(() => { app.uiPrefs.placement.view = 'main'; app.applyUiPrefs(); });
        const stuck = [];
        for (const [id, key] of [['btn-info', 'Escape'], ['btn-toggle-view', 'ArrowRight'], ['btn-export', 'Escape'], ['fb-all', 'Escape']]) {
            const b = await page.$('#' + id);
            if (!b || !(await b.isVisible())) { stuck.push(id + ': not shown'); continue; }
            await b.click();
            await page.waitForTimeout(300);
            await page.keyboard.press(key);
            await page.waitForTimeout(300);
            const r = await ring();
            if (r) stuck.push(`${id}, then ${key}: ${r}`);
            await page.evaluate(() => { app.setView('grid'); app.toggleInfoPanel(false); });
            await page.waitForTimeout(200);
        }
        check('a button clicked, then a key: no keyboard ring left on it', stuck.length === 0, stuck.join('; '));
        // From the keyboard (Tab to it, then pressed: a key last, a click
        // with no pointer): Export's menu, closed with Esc, gives the button
        // its focus back
        await page.focus('#btn-export');
        await page.keyboard.press('Shift');
        await page.evaluate(() => document.getElementById('btn-export').click());
        await page.waitForTimeout(300);
        const opened = await page.evaluate(() => !!document.getElementById('context-menu'));
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const back = await page.evaluate(() => document.activeElement && document.activeElement.id);
        check('... opened from the keyboard, a menu gives the focus back on Esc', opened && back === 'btn-export', JSON.stringify([opened, back]));
        check('sticky highlight: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7h. Rotating a photo shown from its original file (real disk files) ----
    console.log('rotate while showing the original file');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            // Real files in the browser's private file system: a File from
            // getFile() stops being readable once the file is written, like on disk
            const root = await navigator.storage.getDirectory();
            try { await root.removeEntry('snap', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await root.getDirectoryHandle('snap', { create: true });
            for (const [name, color] of [['a.jpg', '#c33'], ['b.jpg', '#36c'], ['c.jpg', '#3a3']]) {
                const fh = await dir.getFileHandle(name, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([await makeRealJpeg(1800, 1200, { color })], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            // Rotate straight away, while the photo may still be loading
            app.rotateCurrent(90);
            app.rotateCurrent(90);
            const a = app.files[0];
            while (a._rotationQueue) await a._rotationQueue;
            await new Promise(res => setTimeout(res, 300));
            const ok = () => {
                const img = document.getElementById('current-image');
                return img.complete && img.naturalWidth > 0;
            };
            out.afterRotate = ok();
            // Away and back: the photo is loaded again from the changed file
            app.navigate(1);
            await new Promise(res => setTimeout(res, 300));
            app.navigate(1);
            await new Promise(res => setTimeout(res, 300));
            app.openSingle(a);
            for (let i = 0; i < 100 && !(app._displayFile === a && app._displayKind === 'full'); i++) await new Promise(res => setTimeout(res, 20));
            out.afterReturn = ok() && app._displayFile === a;
            out.noBroken = ![...document.querySelectorAll('img')].some(i => i.src.startsWith('blob:') && i.complete && i.naturalWidth === 0);
            return out;
        });
        check('photo stays visible when rotated while loading', r.afterRotate);
        check('rotated photo loads again after navigating away and back', r.afterReturn);
        check('no broken images anywhere', r.noBroken);
        check('snapshot suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i. Batch rename ----
    console.log('batch rename');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            document.getElementById('main-interface').classList.remove('hidden');
            const root = makeDir('Order');
            const move = (h) => async function (n) {
                if (h._failOn === n) throw new Error('locked');
                root._files.delete(this.name);
                this.name = n;
                root._files.set(n, this);
            };
            const add = (name, taken) => {
                const f = makeFakeFile(name, makeJpegBytes(), 'image/jpeg');
                f.parentDir = root;
                f.handle.name = name;
                f.handle.move = move(f.handle);
                f.dateTaken = taken;
                root._files.set(name, f.handle);
                return f;
            };
            const files = [add('IMG_0003.jpg', 300), add('IMG_0001.jpg', 100), add('IMG_0002.jpg', 200)];
            app.dirHandle = root;
            app.files = [...files];
            app.sortMode = 'name_asc';
            app.sortFiles(false);
            const names = () => app.files.map(f => f.name).sort().join(',');
            const set = (id, v) => { document.getElementById(id).value = v; };
            const run = async (opts) => {
                Renamer.open(app, opts.files || []);
                Renamer.mode = opts.mode || 'new';
                Renamer.syncMode();
                for (const [k, v] of Object.entries(opts.fields || {})) set(k, v);
                document.getElementById('rename-case').checked = !!opts.matchCase;
                await Renamer.refresh();
                return Renamer.rows;
            };

            // New names numbered by date taken, zero-padded
            let rows = await run({ fields: { 'rename-pattern': 'Smith_{###}', 'rename-order': 'taken', 'rename-dir': 'asc', 'rename-start': 1, 'rename-step': 1 } });
            out.preview = rows.map(x => x.oldName + '>' + x.newName).join(' ');
            out.previewShown = document.querySelectorAll('.rename-row').length === 3;
            await Renamer.apply();
            out.renamed = names();
            out.closed = !Renamer.isOpen;

            // Shift the whole sequence by one (new names overlap old ones)
            await run({ fields: { 'rename-pattern': 'Smith_{###}', 'rename-order': 'name', 'rename-start': 2 } });
            await Renamer.apply();
            out.shifted = names();
            out.noTempLeft = ![...root._files.keys()].some(n => n.startsWith('.jeditor'));

            // Undo puts the whole batch back
            await app.undo();
            out.undone = names();

            // Find & replace on the existing names, with a number token
            await run({ mode: 'replace', fields: { 'rename-find': 'smith_', 'rename-replace': 'Order88-', 'rename-order': 'name', 'rename-start': 1 } });
            out.replaceNoCase = Renamer.rows.map(x => x.newName).join(',');
            await run({ mode: 'replace', matchCase: true, fields: { 'rename-find': 'smith_', 'rename-replace': 'X' } });
            out.replaceCaseNoMatch = Renamer.rows.every(x => x.newName === x.oldName);

            // {date} token
            files[0].dateTaken = new Date(2024, 4, 9, 14, 5, 6).getTime();
            rows = await run({ files: [files[0]], fields: { 'rename-pattern': '{date}_{time}' } });
            out.dateToken = rows[0].newName;

            // Problems block the rename: duplicates, invalid, clash with another photo
            rows = await run({ fields: { 'rename-pattern': 'same' } });
            out.dupBlocked = rows.every(x => /Same name/.test(x.error)) && document.getElementById('rename-apply').disabled &&
                /add \{###\}/.test(document.getElementById('rename-summary').textContent);
            rows = await run({ fields: { 'rename-pattern': 'bad:name_{#}' } });
            out.invalidBlocked = rows.every(x => x.error) && document.getElementById('rename-apply').disabled;
            const other = app.files.find(f => f.name === 'Smith_002.jpg');
            rows = await run({ files: [app.files.find(f => f.name === 'Smith_001.jpg')], fields: { 'rename-pattern': 'smith_002' } });
            out.clashBlocked = /already has this name/.test(rows[0].error || '') && !!other;
            Renamer.close();

            // Case-only rename works (two passes)
            const one = app.files.find(f => f.name === 'Smith_001.jpg');
            out.caseOnly = await app.renameMany([{ file: one, newName: 'SMITH_001.jpg' }]) && one.name === 'SMITH_001.jpg';

            // A failure part-way puts every name back
            const before = names();
            const victim = app.files.find(f => f.name === 'Smith_003.jpg');
            victim.handle._failOn = 'Z_3.jpg';
            const ok = await app.renameMany(app.files.map((f, i) => ({ file: f, newName: `Z_${i + 1}.jpg` })).sort((a, b) => a.newName.localeCompare(b.newName)));
            out.rollback = ok === false && names() === before && ![...root._files.keys()].some(n => n.startsWith('.jeditor'));
            return out;
        });
        check('preview numbers by date taken, zero-padded', r.preview === 'IMG_0001.jpg>Smith_001.jpg IMG_0002.jpg>Smith_002.jpg IMG_0003.jpg>Smith_003.jpg' && r.previewShown, r.preview);
        check('rename applies and closes', r.renamed === 'Smith_001.jpg,Smith_002.jpg,Smith_003.jpg' && r.closed, r.renamed);
        check('shifting a sequence onto its own names works', r.shifted === 'Smith_002.jpg,Smith_003.jpg,Smith_004.jpg' && r.noTempLeft, r.shifted);
        check('undo restores the whole batch', r.undone === 'Smith_001.jpg,Smith_002.jpg,Smith_003.jpg', r.undone);
        check('find & replace (case-insensitive by default)', r.replaceNoCase === 'Order88-001.jpg,Order88-002.jpg,Order88-003.jpg', r.replaceNoCase);
        check('match case respected', r.replaceCaseNoMatch);
        check('{date}_{time} from capture date', r.dateToken === '2024-05-09_14-05-06.jpg', r.dateToken);
        check('duplicate names blocked with a hint', r.dupBlocked);
        check('invalid characters blocked', r.invalidBlocked);
        check('clash with another photo blocked', r.clashBlocked);
        check('case-only rename', r.caseOnly);
        check('failure part-way puts names back', r.rollback);
        check('rename suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i2. Renaming one photo, in place; the grid keeps its place ----
    console.log('rename one photo in place');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('renameorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('renameorder', { create: true });
            const bytes = await makeRealJpeg(120, 80);
            for (let i = 0; i < 200; i++) {
                const fh = await dir.getFileHandle(`p${String(i).padStart(3, '0')}.jpg`, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.sortMode = 'name_asc';
            app.sortFiles();
            app.setView('grid');
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const grid = app.elements.gridView;
            const inView = (el) => {
                const a = el.getBoundingClientRect(), g = grid.getBoundingClientRect();
                return !!el.isConnected && a.bottom > g.top && a.top < g.bottom;
            };
            const key = (k, target = document.activeElement || document.body) =>
                target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            const field = () => document.querySelector('.rename-inline input');

            // One photo selected, half way down: F2 edits its name on its tile.
            // goTo scrolls there smoothly: in full Chrome that takes a few
            // hundred ms, so wait for it to end (not two frames: the
            // position read mid-scroll was the test's, not the rename's)
            const f = app.files[120];
            app.goTo(f);
            for (let i = 0, last = -1, still = 0; i < 200 && still < 5; i++) {
                await frames();
                still = grid.scrollTop === last && f._gridEl && inView(f._gridEl) ? still + 1 : 0;
                last = grid.scrollTop;
            }
            out.oneSelected = app.selection.size === 1 && app.selection.has(f);
            key('F2', document.body);
            await frames();
            const input = field();
            out.onTile = !!input && f._gridEl.contains(input) && !Renamer.isOpen;
            out.nameOnly = !!input && input.selectionStart === 0 && input.selectionEnd === 'p120'.length && input.value === 'p120.jpg';
            const top = grid.scrollTop;
            out.scrolled = top > 200;

            // Esc leaves it
            key('Escape', input);
            await frames();
            out.escLeaves = !field() && f.name === 'p120.jpg';

            // A clash is said under the field, and nothing changes
            key('F2', document.body);
            await frames();
            field().value = 'p121.jpg';
            key('Enter', field());
            await frames();
            const note = document.querySelector('.rename-inline-note');
            out.clashSaid = !!field() && note && !note.classList.contains('hidden') && /already has this name/.test(note.textContent) && f.name === 'p120.jpg';

            // Enter renames; the ending left off is put back. The sort moves
            // it to the end, the grid stays put, and it stays selected
            field().value = 'zz renamed';
            key('Enter', field());
            for (let i = 0; i < 100 && f.name !== 'zz renamed.jpg'; i++) await new Promise(res => setTimeout(res, 20));
            await frames();
            out.renamed = f.name === 'zz renamed.jpg' && app.files[app.files.length - 1] === f && !field();
            out.onDisk = await dir.getFileHandle('zz renamed.jpg').then(() => true, () => false);
            out.stillSelected = app.selection.size === 1 && app.selection.has(f) && f._gridEl && f._gridEl.classList.contains('selected');
            out.renamedInView = !!f._gridEl && inView(f._gridEl);
            out.topAfter = grid.scrollTop;
            out.notTop = grid.scrollTop > 200;

            // Undo puts it back, and the grid doesn't jump to the top either
            const g = app.files[100];
            app.goTo(g);
            for (let i = 0, last = -1, still = 0; i < 200 && still < 5; i++) {
                await frames();
                still = grid.scrollTop === last ? still + 1 : 0;
                last = grid.scrollTop;
            }
            const beforeUndo = grid.scrollTop;
            await app.undo();
            await frames();
            out.undone = f.name === 'p120.jpg' && grid.scrollTop > 200;

            // The Rename tool from the field (Rename several…)
            key('F2', document.body);
            await frames();
            document.querySelector('.rename-inline-several').click();
            await frames();
            out.several = Renamer.isOpen && !field();
            Renamer.close();

            // Two selected: F2 opens the Rename tool
            app.selection = new Set([app.files[10], app.files[11]]);
            app.updateSelectionUI();
            key('F2', document.body);
            await frames();
            out.twoTool = Renamer.isOpen && !field();
            Renamer.close();

            // The viewer: the name pill becomes the field
            app.openSingle(app.files[5]);
            await frames();
            const h = app.files[5];
            key('F2', document.body);
            await frames();
            const pill = app.elements.fileNameBtn;
            out.onPill = !!field() && pill.classList.contains('hidden') && field().closest('.on-pill') && !Renamer.isOpen;
            field().value = 'a first.jpg';
            key('Enter', field());
            for (let i = 0; i < 100 && h.name !== 'a first.jpg'; i++) await new Promise(res => setTimeout(res, 20));
            await frames();
            out.pillRenamed = h.name === 'a first.jpg' && !pill.classList.contains('hidden') &&
                document.getElementById('file-name-text').textContent === 'a first.jpg' && app.currentFile === h;
            // Clicking the name does the same
            pill.click();
            await frames();
            out.pillClick = !!field() && !Renamer.isOpen;
            key('Escape', field());
            await frames();

            // In the grid too, clicking the name in the top bar edits it
            // there (not on the photo's tile, nor in the Rename tool)
            app.setView('grid');
            await frames();
            pill.click();
            await frames();
            out.gridPill = !!field() && !!field().closest('.on-pill') && !document.querySelector('.grid-item .rename-inline') && !Renamer.isOpen;
            if (field()) key('Escape', field());
            await frames();
            app.openSingle(h);
            await frames();

            // Adjust's top bar: Rename edits the name in its own pill, not
            // in the Rename tool
            await app.enterAdjust(h);
            for (let i = 0; i < 100 && document.getElementById('adjust-editor').classList.contains('hidden'); i++) await new Promise(res => setTimeout(res, 20));
            await frames();
            app.batchRename([h]);
            await frames();
            out.adjustPill = !!field() && document.getElementById('adjust-editor').contains(field()) && !Renamer.isOpen;
            if (field()) key('Escape', field());
            await frames();
            out.adjustBack = !document.getElementById('adj-file').classList.contains('hidden');
            await Modes.go('photos');
            await frames();

            // Info's name too
            app.toggleInfoPanel(true);
            await new Promise(res => setTimeout(res, 100));
            const dd = document.querySelector('#info-list dd.info-name');
            if (dd) dd.click();
            await frames();
            out.onInfo = !!dd && !!field() && dd.contains(field());
            if (field()) key('Escape', field());
            app.toggleInfoPanel(false);
            return out;
        });
        check('F2 on one selected photo edits its name on its tile, not the Rename tool', r.oneSelected && r.onTile, JSON.stringify(r));
        check('the name is picked out without its ending', r.nameOnly);
        check('Esc leaves the name as it was', r.escLeaves);
        check('a name another photo has is said under the field, and nothing changes', r.clashSaid);
        check('Enter renames (on disk too), the ending put back', r.renamed && r.onDisk);
        check('after a rename the grid keeps its place, and the photo stays selected and in view', r.scrolled && r.notTop && r.stillSelected && r.renamedInView, JSON.stringify(r));
        check('undoing a rename doesn\'t send the grid to the top', r.undone);
        check('Rename several… opens the Rename tool', r.several);
        check('two or more selected: F2 opens the Rename tool', r.twoTool);
        check('in the viewer, the name pill becomes the field; Enter renames', r.onPill && r.pillRenamed && r.pillClick);
        check('in the grid, clicking the name in the top bar edits it there, not on the tile', r.gridPill, JSON.stringify(r));
        check('in Adjust, Rename edits the name in Adjust\'s own pill, not in a popup', r.adjustPill && r.adjustBack, JSON.stringify(r));
        check('Info\'s name renames in place', r.onInfo);
        check('rename in place: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i3. The film strip is the viewer's, never the grid's ----
    console.log('film strip never on the grid');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            const dir = await opfs.getDirectoryHandle('striporder', { create: true });
            const bytes = await makeRealJpeg(120, 80);
            for (let i = 0; i < 6; i++) {
                const w = await (await dir.getFileHandle(`s${i}.jpg`, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const strip = app.elements.thumbnailStrip;
            const shows = () => getComputedStyle(strip).display !== 'none' && strip.getClientRects().length > 0;
            app.openSingle(app.files[1]);
            await frames();
            out.inViewer = shows();
            // Off in the viewer, back to the grid, on again there (as leaving
            // full screen in the grid does): not on the grid
            app.toggleThumbnailStrip();
            app.setView('grid');
            await frames();
            app.toggleThumbnailStrip();
            await frames();
            out.toggledInGrid = !shows();
            // Even shown by something else (a stale class): not on the grid
            strip.classList.remove('hidden');
            await frames();
            out.stale = !shows();
            // And back in the viewer, as it was set
            app.openSingle(app.files[2]);
            await frames();
            out.backInViewer = shows();
            return out;
        });
        check('film strip: in the viewer', r.inViewer, JSON.stringify(r));
        check('film strip: turned on in the grid, it waits for the viewer', r.toggledInGrid && r.backInViewer, JSON.stringify(r));
        check('film strip: never shown over the grid', r.stale, JSON.stringify(r));
        check('film strip suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i4. A turned photo's thumbnails turn too, built later or not ----
    console.log('turned photos: grid and strip thumbnails follow');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('turnorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('turnorder', { create: true });
            // Wide photos: turned, their thumbnails are tall
            for (let i = 0; i < 6; i++) {
                const bytes = await makeRealJpeg(240, 120, { color: `hsl(${i * 50},60%,50%)` });
                const w = await (await dir.getFileHandle(`t${i}.jpg`, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            keepEdits(true);
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            for (let i = 0; i < 100 && !app.files.every(f => f.thumbnailUrl); i++) await sleep(50);
            // Tall, as it shows: its picture's own shape, and a quarter turn on it
            const tall = (img) => {
                if (!img || !img.naturalWidth || img.src === app.BLANK_THUMB) return null;
                const m = /rotate\((-?\d+)deg\)/.exec(img.style.transform || '');
                const quarter = m ? Math.abs(+m[1] / 90) % 2 === 1 : false;
                return (img.naturalHeight > img.naturalWidth) !== quarter;
            };
            const settle = async (get) => { for (let i = 0; i < 100; i++) { const v = get(); if (v === true) return true; await sleep(50); } return get(); };
            const f = app.files[3];
            // Its tiles not built when it's turned (a big folder builds only
            // those near the view): taken out, as the window does
            f._gridEl.remove();
            if (f._stripEl) f._stripEl.remove();
            app.selection = new Set([f]);
            app.updateSelectionUI();
            app.keyHandlers()['edit.rotateRight']();
            await sleep(300);
            // Built again later: the turned photo, not the old pixels
            app.renderGrid({ sync: true });
            app.renderThumbnails();
            await frames();
            out.grid = await settle(() => tall(f._gridEl && f._gridEl.querySelector(':scope > img')));
            app.openSingle(f);
            await frames();
            out.strip = await settle(() => tall(f._stripEl && f._stripEl.querySelector('img')));
            // And the thumbnail kept for it (Home, Info) is the turned one
            const t = new Image();
            t.src = f.thumbnailUrl;
            await t.decode().catch(() => { });
            out.kept = t.naturalHeight > t.naturalWidth;
            // Turned again with its tile on screen: it follows too
            app.setView('grid');
            await frames();
            app.selection = new Set([f]);
            app.keyHandlers()['edit.rotateRight']();
            await sleep(300);
            out.again = await settle(() => tall(f._gridEl && f._gridEl.querySelector(':scope > img')) === false ? true : null) === true;
            return out;
        });
        check('turned photo: its grid tile, built later, shows it turned', r.grid === true, JSON.stringify(r));
        check('turned photo: its film strip thumbnail shows it turned', r.strip === true, JSON.stringify(r));
        check('turned photo: the thumbnail kept for it (Home, Info) is the turned one', r.kept === true, JSON.stringify(r));
        check('turned photo: turned again on screen, the tile follows', r.again === true, JSON.stringify(r));
        check('turned photos suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i5. Stepping fast through photos: the film strip keeps up ----
    console.log('film strip: stepping fast through photos');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1400, height: 900 });
        const r = await page.evaluate(async () => {
            const out = {};
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            document.getElementById('main-interface').classList.remove('hidden');
            const bytes = makeJpegBytes();
            app.files = Array.from({ length: 1200 }, (_, i) => makeFakeFile(`p${String(i).padStart(5, '0')}.jpg`, bytes, 'image/jpeg'));
            app.sortFiles(false);
            app.renderThumbnails();
            app.openSingle(app.files[100]);
            await frames();
            await frames();
            const strip = app.elements.thumbnailStrip;
            out.windowed = !!app._stripWin;
            // A key held: 30 steps with no frame between them
            for (let i = 0; i < 30; i++) app.navigate(1);
            out.oneFrame = !!app._stripRaf; // (centered once, in the next frame)
            await frames();
            const f = app.files[130];
            const el = f._stripEl;
            out.current = app.currentFile === f;
            out.highlight = !!el && el.isConnected && el.classList.contains('active') && strip.querySelectorAll('.thumb-item.active').length === 1;
            out.centered = !!el && Math.abs(el.offsetLeft - strip.scrollLeft - (strip.clientWidth - el.offsetWidth) / 2) < 3;
            return out;
        });
        check('film strip: a key held through a huge folder, the strip catches up in one frame: the photo highlighted alone, centered', r.windowed && r.oneFrame && r.current && r.highlight && r.centered, JSON.stringify(r));
        check('film strip stepping suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7i6. After a rename the window still draws; drops where they are do nothing; the drag's stack ----
    console.log('rename, then the window still draws; drag and drop in place');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('drawsorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('drawsorder', { create: true });
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            for (let i = 0; i < 6; i++) {
                const bytes = await makeRealJpeg(200, 140, { color: `hsl(${i * 50},60%,50%)` });
                const w = await (await (i < 4 ? dir : sub).getFileHandle(`d${i}.jpg`, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            for (let i = 0; i < 100 && !app.files.every(f => f.thumbnailUrl); i++) await sleep(50);
            const key = (k, target) => target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
            const field = () => document.querySelector('.rename-inline input');
            // Drawn: the window's parts there, nothing over them all
            const draws = () => {
                const vis = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && +getComputedStyle(el).opacity > 0;
                const over = [...document.querySelectorAll('.dialog-overlay')].filter(vis).map(e => e.id);
                const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
                const ok = vis(app.elements.mainInterface) && !over.length && !!mid && app.elements.mainInterface.contains(mid);
                if (app.viewMode === 'grid') return ok && vis(app.elements.gridView) && [...app.elements.gridView.querySelectorAll('.grid-item > img')].filter(i => i.naturalWidth && i.src !== app.BLANK_THUMB).length >= 4;
                return ok && vis(app.elements.currentImage) && app.elements.currentImage.naturalWidth > 0;
            };
            // The top bar, in the viewer
            app.openSingle(app.files[1]);
            await sleep(300);
            app.elements.fileNameBtn.click();
            await frames();
            field().value = 'top bar renamed';
            key('Enter', field());
            for (let i = 0; i < 100 && !app.files.some(f => f.name === 'top bar renamed.jpg'); i++) await sleep(20);
            await sleep(300);
            out.viewerDraws = draws();
            app.setView('grid');
            await sleep(300);
            out.gridAfterViewer = draws();
            // The grid: F2 on a tile; picking its text doesn't drag the photo
            const f = app.files.find(x => x.name === 'd0.jpg');
            app.goTo(f);
            await frames();
            key('F2', document.body);
            await frames();
            out.tileUndraggable = f._gridEl.draggable === false;
            const ds = new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() });
            field().dispatchEvent(ds);
            out.noDragFromField = ds.defaultPrevented && !Folders.dragging;
            field().value = 'grid renamed';
            key('Enter', field());
            for (let i = 0; i < 100 && f.name !== 'grid renamed.jpg'; i++) await sleep(20);
            await sleep(300);
            out.gridDraws = draws();
            out.tileDraggable = f._gridEl.draggable === true;
            app.openSingle(f);
            await sleep(300);
            out.viewerAfterGrid = draws();
            app.setView('grid');
            await sleep(200);

            // Dropped where they are: nothing, copied or moved, nothing said
            const top = app.files.filter(x => !x.relPath.includes('/')).slice(0, 2);
            Folders.dragging = top;
            out.cantDropHome = !Folders.canDropOn('', false) && !Folders.canDropOn('', true) && Folders.canDropOn('Ceremony', true);
            Folders.dragging = null;
            const toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
            const before = toasts();
            const n0 = app.files.length;
            const done = await Folders.relocate(top, '', { copy: true, drop: true });
            await sleep(200);
            const onDisk = []; for await (const [k] of dir.entries()) onDisk.push(k);
            out.dropNothing = done === null && app.files.length === n0 && !onDisk.some(k => / \(\d+\)\./.test(k)) && toasts() === before;

            // The drag's picture: the stack of them, with how many
            const c = Folders.stackCanvas(app.files.slice(0, 3), app.files[0]);
            out.stack = !!c && c.width >= 100;
            const one = Folders.stackCanvas([app.files[0]], app.files[0]);
            out.stackOne = !!one;
            return out;
        });
        check('after renaming from the top bar, the viewer and the grid still draw', r.viewerDraws && r.gridAfterViewer, JSON.stringify(r));
        check('renaming on a tile: its text can\'t drag the photo off; after, the grid and the viewer still draw, the tile draggable again', r.tileUndraggable && r.noDragFromField && r.gridDraws && r.tileDraggable && r.viewerAfterGrid, JSON.stringify(r));
        check('photos dropped in the folder they\'re in: nothing happens (no copy, no message), copied or moved', r.cantDropHome && r.dropNothing, JSON.stringify(r));
        check('the drag\'s picture: their thumbnails stacked, with the count', r.stack && r.stackOne, JSON.stringify(r));
        check('rename and drop suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7j. The .jeditor folder: trash, shared thumbnail + duplicate cache, clean up ----
    console.log('.jeditor folder cache');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const openFolder = () => page.evaluate(async () => {
            const root = await navigator.storage.getDirectory();
            const dir = await root.getDirectoryHandle('cacheorder', { create: true });
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            while (app.files.some(f => !f.thumbnailUrl)) await new Promise(res => setTimeout(res, 50));
            await FolderCache.flush();
        });
        // First computer: make a folder of photos big enough to get cached thumbnails
        await page.evaluate(async () => {
            const root = await navigator.storage.getDirectory();
            try { await root.removeEntry('cacheorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await root.getDirectoryHandle('cacheorder', { create: true });
            for (let i = 0; i < 4; i++) {
                const c = document.createElement('canvas');
                c.width = 900; c.height = 600;
                const g = c.getContext('2d');
                const noise = g.createImageData(900, 600);
                for (let k = 0; k < noise.data.length; k++) noise.data[k] = (Math.random() * 255) | 0;
                g.putImageData(noise, 0, 0);
                g.fillStyle = `hsl(${i * 90},70%,50%)`;
                g.fillRect(100 + i * 50, 100, 400, 300);
                const fh = await dir.getFileHandle(`p${i}.jpg`, { create: true });
                const w = await fh.createWritable();
                await w.write(await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9)));
                await w.close();
            }
        });
        await openFolder();
        const first = await page.evaluate(async () => {
            const out = {};
            const dir = await window.showDirectoryPicker();
            const thumbs = await (await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('cache')).getDirectoryHandle('thumbs');
            let n = 0;
            for await (const e of thumbs.values()) n++;
            out.thumbsSaved = n;
            out.photosScanned = app.files.length; // .jeditor itself isn't scanned
            // Duplicate scan saves fingerprints with the folder
            app.openDupes();
            while (!(Dupes.groups && document.querySelector('.dupe-card, .dupes-message')) || app._tasks.has('dupes')) await new Promise(r => setTimeout(r, 50));
            Dupes.close();
            await new Promise(r => setTimeout(r, 200));
            const fpFile = await (await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('cache')).getFileHandle('fingerprints.json');
            out.fingerprintsSaved = Object.keys(JSON.parse(await (await fpFile.getFile()).text()).entries).length;
            return out;
        });

        // "Another computer": no browser cache, same folder
        await page.evaluate(() => new Promise(res => { const r = indexedDB.deleteDatabase('jeditor'); r.onsuccess = r.onerror = r.onblocked = res; }));
        await page.reload({ waitUntil: 'networkidle' });
        await page.evaluate(PAGE_HELPERS);
        await page.evaluate(() => {
            window._generated = 0;
            const gen = app.generateThumbnailBlob.bind(app);
            app.generateThumbnailBlob = (d) => { window._generated++; return gen(d); };
            window._fpComputed = 0;
            const fp = Dupes.fingerprintFromCanvas.bind(Dupes);
            Dupes.fingerprintFromCanvas = (c) => { window._fpComputed++; return fp(c); };
        });
        await openFolder();
        const second = await page.evaluate(async () => {
            const out = { thumbsGenerated: window._generated };
            app.openDupes();
            while (!(Dupes.groups && document.querySelector('.dupe-card, .dupes-message')) || app._tasks.has('dupes')) await new Promise(r => setTimeout(r, 50));
            Dupes.close();
            out.fingerprintsComputed = window._fpComputed;

            // Delete goes to .jeditor/trash; undo brings it back
            const dir = await window.showDirectoryPicker();
            await app.moveToTrash([app.files[0]]);
            const trash = await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('trash');
            let inTrash = 0;
            for await (const e of trash.values()) inTrash++;
            out.trashed = inTrash === 1 && app.files.length === 3;
            await app.undo();
            out.restored = app.files.length === 4;
            // In the grid the next photo is selected, so Delete goes on from there
            app.setView('grid');
            const [, b, c] = app.viewFiles();
            app.currentFile = b; app.selection = new Set([b]); app.updateSelectionUI();
            await app.moveToTrash([b]);
            out.nextSelected = app.selection.size === 1 && app.selection.has(c) && app.currentFile === c
                && !document.getElementById('selection-bar').classList.contains('hidden');
            await app.undo();
            app.selection = new Set(); app.updateSelectionUI();
            out.restored = out.restored && app.files.length === 4;

            // A batch: moved into the trash (no bytes rewritten), several at a
            // time; a name already in the trash gets a unique one
            const sizes = new Map(app.files.map(f => [f.name, f.size]));
            const parked = await trash.getFileHandle(app.files[1].name, { create: true }); // same name already in the trash
            const pw = await parked.createWritable(); await pw.write('old'); await pw.close();
            let writes = 0;
            const cw = FileSystemFileHandle.prototype.createWritable;
            FileSystemFileHandle.prototype.createWritable = function (...a) { writes++; return cw.apply(this, a); };
            app.currentFile = app.files[1];
            const batch = app.files.slice(0, 3);
            await app.moveToTrash(batch);
            FileSystemFileHandle.prototype.createWritable = cw;
            const trashNames = [];
            for await (const e of trash.values()) trashNames.push(e.name);
            const leftOnDisk = [];
            for await (const e of dir.values()) if (e.kind === 'file') leftOnDisk.push(e.name);
            out.batchMoved = writes === 0 && trashNames.length === 4 && leftOnDisk.length === 1 && app.files.length === 1;
            out.batchCurrent = app.currentFile === app.files[0];
            await app.undo();
            const back = [];
            for await (const e of dir.values()) if (e.kind === 'file') back.push(e.name);
            const intact = await Promise.all(app.files.map(async f => (await f.handle.getFile()).size === sizes.get(f.name)));
            out.batchRestored = app.files.length === 4 && back.length === 4 && intact.every(Boolean);
            await trash.removeEntry(parked.name);

            // A rotated photo's thumbnail is kept under its new version;
            // the old one is pruned
            const rf = app.files[0];
            const keyOf = (d) => `${rf.relPath || rf.name}|${d.size}|${d.lastModified}`;
            const oldKey = keyOf(await rf.handle.getFile());
            await app.rotateImage(rf, 90);
            while (rf._cacheFrom || rf._carryPromise) await new Promise(r => setTimeout(r, 20));
            const newKey = keyOf(await rf.handle.getFile());
            await FolderCache.flush();
            app.pruneFolderCache();
            await new Promise(r => setTimeout(r, 400));
            const thumbs = await (await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('cache')).getDirectoryHandle('thumbs');
            const names = [];
            for await (const e of thumbs.values()) names.push(e.name);
            out.prunedTo = names.length;
            out.prunedOld = !names.includes(FolderCache.hash(oldKey) + '.img') && names.includes(FolderCache.hash(newKey) + '.img');

            // Clean up removes .jeditor entirely (after confirming)
            await app.moveToTrash([app.files[1]]);
            UI.confirm = async () => true;
            await app.cleanUpFolder();
            let gone = false;
            try { await dir.getDirectoryHandle('.jeditor'); } catch (e) { gone = true; }
            out.cleanedUp = gone && !(app._undoStack || []).some(e => e.type === 'trash') && app.files.length === 3;

            // Setting off: nothing is written to the folder
            app.uiPrefs.folderCache = false;
            app.files.forEach(f => { delete f.thumbnailUrl; });
            FolderCache.putThumb(app, 'x|1|1', new Blob(['x']));
            await FolderCache.flush();
            let created = true;
            try { await dir.getDirectoryHandle('.jeditor'); } catch (e) { created = false; }
            out.offWritesNothing = !created;
            app.uiPrefs.folderCache = true;
            return out;
        });
        check('.jeditor caches a thumbnail per photo', first.thumbsSaved === 4 && first.photosScanned === 4, JSON.stringify(first));
        check('duplicate fingerprints saved with the folder', first.fingerprintsSaved === 4, String(first.fingerprintsSaved));
        check('another computer: thumbnails come from the folder', second.thumbsGenerated === 0, String(second.thumbsGenerated));
        check('another computer: duplicate scan reuses fingerprints', second.fingerprintsComputed === 0, String(second.fingerprintsComputed));
        check('delete goes to .jeditor/trash; undo restores', second.trashed && second.restored);
        check('deleting the selection in the grid selects the next photo', second.nextSelected);
        check('batch delete moves files (no copying), keeps a unique trash name', second.batchMoved && second.batchCurrent);
        check('undo restores the whole batch intact', second.batchRestored);
        check('rotated photo: old cached thumbnail pruned, new one kept', second.prunedTo === 4 && second.prunedOld, String(second.prunedTo));
        check('clean up removes .jeditor and its undo steps', second.cleanedUp);
        check('cache setting off writes nothing', second.offWritesNothing);
        check('folder cache suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7k. Rotations keep the caches: reopening doesn't remake thumbnails/previews ----
    console.log('caches kept through rotations');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const root = await navigator.storage.getDirectory();
            try { await root.removeEntry('carryorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await root.getDirectoryHandle('carryorder', { create: true });
            const edge = app.previewEdge();
            // Noise keeps the files big enough to be cached; a different
            // block per photo makes orientation mistakes visible
            const sizes = [[Math.round(edge * 1.5), edge], [900, 600], [900, 600]];
            for (let i = 0; i < sizes.length; i++) {
                const [w, h] = sizes[i];
                const c = document.createElement('canvas');
                c.width = w; c.height = h;
                const g = c.getContext('2d');
                const noise = g.createImageData(w, h);
                for (let k = 0; k < noise.data.length; k++) noise.data[k] = (Math.random() * 120) | 0;
                g.putImageData(noise, 0, 0);
                g.fillStyle = `hsl(${i * 120},90%,60%)`;
                g.fillRect(0, 0, w * 0.4, h * 0.3);
                const fh = await dir.getFileHandle(`r${i}.jpg`, { create: true });
                const wr = await fh.createWritable();
                await wr.write(await new Promise(res => c.toBlob(res, 'image/jpeg', 0.9)));
                await wr.close();
            }
            window.showDirectoryPicker = async () => dir;
            const open = async () => {
                await app.browseFolder();
                while (app.files.some(f => !f.thumbnailUrl)) await new Promise(res => setTimeout(res, 50));
            };
            const settled = async () => {
                await new Promise(res => setTimeout(res, 50));
                while (app.files.some(f => f.isBusy || f.pendingRotation || f.savingRotation || f._cacheFrom || f._carryPromise)) {
                    await new Promise(res => setTimeout(res, 50));
                }
            };
            await open();
            await app.getDisplaySource(app.files[0]); // its preview is cached
            // Rotate all right, then the others again (stacked): 90, 270, 0
            app.setView('grid');
            app.selection = new Set(app.files);
            app.rotateBulk(90);
            app.selection = new Set(app.files.slice(1));
            app.rotateBulk(180);
            app.rotateImage(app.files[2], 90);
            await settled();

            // Reopen ("check the results"): nothing is made again
            let made = 0;
            const genThumb = app.generateThumbnailBlob.bind(app), genPreview = app.generatePreview.bind(app);
            app.generateThumbnailBlob = (...a) => { made++; return genThumb(...a); };
            app.generatePreview = (...a) => { made++; return genPreview(...a); };
            await open();
            const src = await app.getDisplaySource(app.files[0]);
            out.madeAgain = made;
            app.generateThumbnailBlob = genThumb;
            app.generatePreview = genPreview;

            // ...and what's cached matches a fresh one from the rotated file
            const px = async (blob) => {
                const b = await createImageBitmap(blob);
                const c = new OffscreenCanvas(12, 12);
                c.getContext('2d').drawImage(b, 0, 0, 12, 12);
                const res = { w: b.width, h: b.height, d: c.getContext('2d').getImageData(0, 0, 12, 12).data };
                b.close();
                return res;
            };
            const same = (a, b) => {
                let s = 0;
                for (let i = 0; i < a.d.length; i += 4) s += Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]);
                // Same way round, same picture (a turned thumbnail keeps its
                // short side, a new one is made 320 wide: sizes differ)
                return (a.w > a.h) === (b.w > b.h) && Math.abs(a.w / a.h - b.w / b.h) < 0.02 && s / (a.d.length / 4) / 3 < 8;
            };
            out.thumbs = [];
            for (const f of app.files) {
                const data = await f.handle.getFile();
                out.thumbs.push(same(await px(await (await fetch(f.thumbnailUrl)).blob()), await px(await genThumb(data))) && !f.thumbLag);
            }
            const fresh = await genPreview(await app.files[0].handle.getFile(), edge);
            out.preview = src.isPreview && same(await px(src.blob), await px(fresh.blob)) && src.w === fresh.w && src.h === fresh.h;
            out.portrait = src.w < src.h;

            // A change that isn't a rotation (crop, undo of a re-encode)
            // carries nothing over
            const f = app.files[1];
            const before = await f.handle.getFile();
            f._cacheFrom = { size: before.size, lastModified: before.lastModified, saved: f._savedRotationTotal || 0 };
            const wr = await f.handle.createWritable();
            await wr.write(await (await fetch(app.files[2].thumbnailUrl)).blob());
            await wr.close();
            await app.carryCache(f);
            const after = await f.handle.getFile();
            out.noCarryOnOtherWrites = !(await app.idbGetThumb(`${f.relPath || f.name}|${after.size}|${after.lastModified}`)) && f._cacheFrom === null;
            f._cacheFrom = { size: 1, lastModified: 1, saved: 0 };
            await app.afterFileChanged(f);
            out.resetOnChange = f._cacheFrom === null;
            return out;
        });
        check('reopening after rotating makes no thumbnails or previews again', r.madeAgain === 0, String(r.madeAgain));
        check('kept thumbnails match the rotated photos (90°, 270°, 0°)', r.thumbs.every(Boolean), JSON.stringify(r.thumbs));
        check('kept preview matches the rotated photo, original size swapped', r.preview && r.portrait);
        check('a change that isn\'t a rotation keeps nothing', r.noCarryOnOtherWrites && r.resetOnChange);
        check('rotation cache suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7l. Big JPEGs decode at a fraction of their size: same result ----
    console.log('fast decoding of big JPEGs');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const edge = app.previewEdge();
            const W = Math.round(edge * 2.5), H = Math.round(edge * 1.7);
            const c = new OffscreenCanvas(W, H);
            const g = c.getContext('2d');
            g.fillStyle = '#2050c0'; g.fillRect(0, 0, W, H);
            g.fillStyle = '#e03020'; g.fillRect(0, 0, W * 0.3, H * 0.3);  // top-left marker
            g.fillStyle = '#30c040'; g.fillRect(W * 0.7, H * 0.7, W * 0.3, H * 0.3);
            const base = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
            const px = async (blob, w) => {
                const b = await createImageBitmap(blob);
                const h = Math.round(w * b.height / b.width);
                const cv = new OffscreenCanvas(w, h);
                const cg = cv.getContext('2d', { willReadFrequently: true });
                cg.drawImage(b, 0, 0, w, h);
                const res = { w: b.width, h: b.height, d: cg.getImageData(0, 0, w, h).data };
                b.close();
                return res;
            };
            const close = (a, b) => {
                if (a.d.length !== b.d.length) return false;
                let s = 0;
                for (let i = 0; i < a.d.length; i += 4) s += Math.abs(a.d[i] - b.d[i]) + Math.abs(a.d[i + 1] - b.d[i + 1]) + Math.abs(a.d[i + 2] - b.d[i + 2]);
                return s / (a.d.length / 4) / 3 < 6;
            };
            const out = [];
            for (const deg of [0, 90, 180, 270]) {
                const blob = deg ? app.rotateJpegLossless(await base.arrayBuffer(), deg) : base;
                const file = new File([blob], `t${deg}.jpg`, { type: 'image/jpeg' });
                const ref = await createImageBitmap(file); // full decode, orientation applied
                const refC = new OffscreenCanvas(ref.width, ref.height);
                refC.getContext('2d').drawImage(ref, 0, 0);
                const refBlob = await refC.convertToBlob({ type: 'image/png' });
                const [rw, rh] = [ref.width, ref.height];
                ref.close();
                const thumb = await px(await app.generateThumbnailBlob(file), 32);
                const prev = await app.generatePreview(file, edge);
                const p = await px(prev.blob, 32);
                const want = await px(refBlob, 32);
                out.push({
                    deg,
                    thumb: thumb.w === app.THUMB_WIDTH && Math.abs(thumb.h - app.THUMB_WIDTH * rh / rw) <= 1 && close(thumb, want),
                    preview: prev.w === rw && prev.h === rh && Math.max(p.w, p.h) === edge && close(p, want)
                });
            }
            return out;
        });
        check('big JPEG thumbnails: right way round, size and picture (0/90/180/270°)', r.every(x => x.thumb), JSON.stringify(r));
        check('big JPEG previews: right way round, size and picture, original size reported', r.every(x => x.preview), JSON.stringify(r));
        check('fast decoding suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7m. Folders: navigate, move, copy, collate ----
    console.log('folders');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1300, height: 800 });
        const r = await page.evaluate(async () => {
            const out = {};
            // Real files in the browser's private file system, where photos
            // move with FileSystemHandle.move() as they do on disk
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('collate', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('collate', { create: true });
            const put = async (d, name, color) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([await makeRealJpeg(300, 200, { color })], { type: 'image/jpeg' }));
                await w.close();
            };
            for (const [n, c] of [['a.jpg', '#c33'], ['b.jpg', '#3c3'], ['c.jpg', '#33c'], ['d.jpg', '#cc3']]) await put(dir, n, c);
            const wed = await dir.getDirectoryHandle('Wedding', { create: true });
            await put(wed, 'b.jpg', '#888');
            await put(wed, 'w1.jpg', '#c3c');
            const cer = await wed.getDirectoryHandle('Ceremony', { create: true });
            await put(cer, 'c1.jpg', '#3cc');
            await wed.getDirectoryHandle('Reception', { create: true }); // empty
            // Everything on disk, outside jEditor's own folder
            const disk = async (d = dir, p = '') => {
                const names = [];
                for await (const e of d.values()) {
                    if (e.kind === 'directory') {
                        if (e.name === '.jeditor') continue;
                        names.push(p + e.name + '/');
                        names.push(...await disk(e, p + e.name + '/'));
                    } else names.push(p + e.name);
                }
                return names.sort();
            };
            const f = (rel) => app.files.find(x => x.relPath === rel);
            const tiles = () => [...document.querySelectorAll('#grid-view .grid-item')].map(t => t._file.relPath).join(',');
            window.showDirectoryPicker = async () => dir;
            try { localStorage.removeItem('jeditor.ui'); } catch (e) { /* private */ }
            app.loadUiPrefs();
            await app.browseFolder();
            app.setView('grid');

            // Every folder is known, empty ones too; All photos is the start
            out.folders = Folders.ordered().join('|');
            out.allFirst = Folders.scope === null && app.viewFiles().length === 7 && document.querySelectorAll('#grid-view .grid-item').length === 7;
            out.railShown = !document.getElementById('folder-rail').classList.contains('hidden') &&
                !document.getElementById('folder-bar').classList.contains('hidden');
            out.chips = [...document.querySelectorAll('#grid-view .grid-item')].filter(t => t.querySelector('.tile-folder'))
                .map(t => t.querySelector('.tile-folder').textContent).sort().join(',');
            out.railRows = [...document.querySelectorAll('#folder-tree .fr-row')].map(r => r.querySelector('.fr-name').textContent + ':' + r.querySelector('.fr-count').textContent).join('|');
            // Folded to start with (the owner's ask); its caret opens it out
            document.querySelector('#folder-tree .fr-row[data-folder-path="Wedding"] .fr-caret').click();
            out.railOpen = [...document.querySelectorAll('#folder-tree .fr-row')].map(r => r.querySelector('.fr-name').textContent + ':' + r.querySelector('.fr-count').textContent).join('|');

            // One folder at a time: its photos, its subfolders as tiles
            Folders.setScope('Wedding');
            out.wedTiles = tiles();
            out.wedFolders = [...document.querySelectorAll('#grid-view .folder-tile')].map(t => t.dataset.folderPath).join(',');
            out.crumbs = [...document.querySelectorAll('#fb-crumbs .fb-crumb')].map(b => b.textContent).join('>');
            app.goTo(f('Wedding/w1.jpg'));
            app.navigate(1); // wraps inside the folder
            out.wraps = app.currentFile.relPath === 'Wedding/b.jpg' && document.getElementById('file-count').textContent === '1 / 2';
            app.setView('single');
            out.strip = document.querySelectorAll('#thumbnail-strip .thumb-item').length;
            app.navigate(1);
            out.singleStays = app.currentFile.relPath === 'Wedding/w1.jpg';
            app.setView('grid');
            // An empty folder: no photos, single view refused
            Folders.setScope('Wedding/Reception');
            out.emptyGrid = document.getElementById('grid-view').classList.contains('grid-empty') && app.viewFiles().length === 0;
            app.setView('single');
            out.emptyNoSingle = app.viewMode === 'grid';
            // Backspace goes up a folder
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
            out.up = Folders.scope === 'Wedding';

            // Move from the order's own folder into Wedding: on disk, in the app, undoable
            Folders.setScope('');
            app.selection = new Set([f('a.jpg'), f('c.jpg')]);
            app.setCurrent(f('a.jpg'));
            app.updateSelectionUI();
            const a = f('a.jpg');
            let entry = await Folders.relocate([...app.selection], 'Wedding');
            out.moved = (await disk()).join(',');
            out.movedApp = a.relPath === 'Wedding/a.jpg' && (await a.handle.getFile()).size > 0;
            out.leftView = tiles() === 'b.jpg,d.jpg' && app.selection.size === 0 && app.currentFile.relPath === 'b.jpg';
            out.toastUndo = [...document.querySelectorAll('.toast')].some(t => /Moved 2 photos to Wedding/.test(t.textContent) && t.querySelector('.toast-action'));
            await app.undo();
            out.undone = (await disk()).join(',');
            out.undoneApp = a.relPath === 'a.jpg' && tiles() === 'a.jpg,b.jpg,c.jpg,d.jpg';

            // Name clash: asked first. Cancel changes nothing
            let asked = null;
            Folders.askClash = async (q) => { asked = q; return null; };
            entry = await Folders.relocate([f('b.jpg'), f('d.jpg')], 'Wedding');
            out.cancelled = entry === null && asked && asked.file.name === 'b.jpg' && asked.canReplace &&
                f('d.jpg') && (await disk()).includes('d.jpg');
            // Keep both: numbered name
            Folders.askClash = async () => ({ choice: 'keep', all: false });
            await Folders.relocate([f('b.jpg')], 'Wedding');
            out.keepBoth = (await disk()).includes('Wedding/b (2).jpg') && !!f('Wedding/b (2).jpg') && !!f('Wedding/b.jpg');
            await app.undo();
            out.keepBothUndone = (await disk()).includes('b.jpg') && !(await disk()).includes('Wedding/b (2).jpg');
            // Replace: the photo that was there goes to the trash, undo brings both back
            Folders.askClash = async () => ({ choice: 'replace', all: false });
            const old = f('Wedding/b.jpg');
            await Folders.relocate([f('b.jpg')], 'Wedding');
            const trash = await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('trash');
            const inTrash = [];
            for await (const e of trash.values()) inTrash.push(e.name);
            out.replaced = !app.files.includes(old) && inTrash.includes('b.jpg') && !(await disk()).includes('b.jpg') && (await disk()).includes('Wedding/b.jpg');
            await app.undo();
            out.replaceUndone = app.files.includes(old) && old.relPath === 'Wedding/b.jpg' && !!f('b.jpg') && (await disk()).includes('b.jpg');
            delete Folders.askClash; // the real dialog again

            // Copy: both places, undo removes the copy only
            await Folders.relocate([f('d.jpg')], 'Wedding/Ceremony', { copy: true });
            out.copied = (await disk()).includes('d.jpg') && (await disk()).includes('Wedding/Ceremony/d.jpg') && app.files.length === 8;
            await app.undo();
            out.copyUndone = !(await disk()).includes('Wedding/Ceremony/d.jpg') && app.files.length === 7;

            // The picker: M, type a new name, Enter makes the folder and moves
            app.selection = new Set([f('d.jpg')]);
            app.updateSelectionUI();
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'm', bubbles: true }));
            out.pickerOpen = Folders.isModalOpen();
            const input = document.getElementById('fp-filter');
            input.value = 'Xmas 85';
            input.dispatchEvent(new Event('input'));
            out.pickerCreate = Folders.pickerItems[Folders.pickerHi].kind === 'create';
            input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            for (let i = 0; i < 400 && !f('Xmas 85/d.jpg'); i++) await new Promise(res => setTimeout(res, 20));
            out.pickerMoved = (await disk()).includes('Xmas 85/d.jpg') && !Folders.isModalOpen() && document.activeElement !== input;
            await app.undo(); // one step: the move and the folder made for it
            out.pickerUndone = (await disk()).includes('d.jpg') && !(await disk()).includes('Xmas 85/') && !Folders.map.has('Xmas 85');
            // Bad names are refused
            out.badName = !!Folders.nameProblem('a:b') && !!Folders.nameProblem('.hidden') && !!Folders.nameProblem('con') && !Folders.nameProblem('Xmas 85');
            out.freeName = Folders.freeName('IMG (2).jpg', new Set(['img (2).jpg'])) === 'IMG (3).jpg';

            // Rename a folder with photos and a subfolder in it; undo
            Folders.setScope('Wedding/Ceremony');
            const c1 = f('Wedding/Ceremony/c1.jpg');
            const newPath = await Folders.renameDir('Wedding', 'Bride & Groom');
            app.pushUndo({ type: 'folder-rename', path: newPath, name: 'Wedding' });
            Folders.afterChange();
            out.renamed = (await disk()).includes('Bride & Groom/Ceremony/c1.jpg') && !(await disk()).includes('Wedding/') &&
                c1.relPath === 'Bride & Groom/Ceremony/c1.jpg' && Folders.scope === 'Bride & Groom/Ceremony' &&
                (await c1.handle.getFile()).size > 0;
            await app.undo();
            out.renameUndone = (await disk()).includes('Wedding/Ceremony/c1.jpg') && c1.relPath === 'Wedding/Ceremony/c1.jpg' && Folders.scope === 'Wedding/Ceremony';

            // Delete: only an empty folder, undoable
            await Folders.deleteFolder('Wedding/Reception');
            out.deleted = !(await disk()).includes('Wedding/Reception/') && !Folders.map.has('Wedding/Reception');
            await app.undo();
            out.deleteUndone = (await disk()).includes('Wedding/Reception/') && Folders.map.has('Wedding/Reception');
            await Folders.deleteFolder('Wedding');
            out.notEmptyKept = (await disk()).includes('Wedding/');

            // Moved photos keep their cached thumbnail and preview
            const blob = new Blob([new Uint8Array(10)], { type: 'image/jpeg' });
            await app.idbPutThumb('x.jpg|99999|5', blob);
            await app.idbPutPreview(`p|x.jpg|99999|5|${app.previewEdge()}`, { blob, w: 1, h: 1 });
            await Folders.carryCaches({ rel: 'x.jpg', size: 99999, mtime: 5 }, { rel: 'F/x.jpg', size: 99999, mtime: 5 }, true);
            out.cacheCarried = !!(await app.idbGetThumb('F/x.jpg|99999|5')) && !(await app.idbGetThumb('x.jpg|99999|5')) &&
                !!(await app.idbGet('previews', `p|F/x.jpg|99999|5|${app.previewEdge()}`));

            // Hiding the folder list leaves the bar; remembered
            Folders.setScope('');
            Folders.toggleRail();
            out.railHidden = document.getElementById('folder-rail').classList.contains('hidden') &&
                !document.getElementById('folder-bar').classList.contains('hidden') && JSON.parse(localStorage.getItem('jeditor.ui')).folderRail === false;
            Folders.toggleRail();
            // Full screen (the owner's pick F2): the sidebar and the film strip
            // step aside, and come back as they were; Ctrl+B brings the
            // sidebar back in full screen, and that's kept
            {
                const wait = () => new Promise(r => setTimeout(r, 60));
                const strip = () => !document.getElementById('thumbnail-strip').classList.contains('hidden');
                const rail = () => !document.getElementById('folder-rail').classList.contains('hidden');
                app.setView('single');
                await wait();
                const before = [strip(), rail()];
                document.documentElement.classList.add('fullscreen');
                await wait();
                const inFull = [strip(), rail()];
                document.documentElement.classList.remove('fullscreen');
                await wait();
                const after = [strip(), rail()];
                app.setView('grid');
                await wait();
                document.documentElement.classList.add('fullscreen');
                await wait();
                const gridAside = !rail();
                Folders.toggleRail();
                const back = rail();
                document.documentElement.classList.remove('fullscreen');
                await wait();
                out.full = { before, inFull, after, gridAside, back, kept: rail() && JSON.parse(localStorage.getItem('jeditor.ui')).folderRail === true };
            }
            // Rename All in a folder renames that folder's photos only
            Folders.setScope('Wedding');
            Renamer.open(app, []);
            out.renameScope = Renamer.scope().map(x => x.relPath).sort().join(',') + '|' + document.getElementById('rename-scope-all-label').textContent;
            Renamer.close();
            Folders.setScope('');
            app.clearSelection();
            out.menu = Folders.contextItems('Wedding/Reception').map(i => i[0]).join('|');
            app.selection = new Set([f('b.jpg'), f('d.jpg')]);
            out.menuSel = Folders.contextItems('Wedding').map(i => i[0]).slice(0, 5).join('|');
            // Grid rows never overlap, however wide the tiles stretch
            Folders.setScope(null);
            // (big enough for two rows of the seven, the grid as wide as it is beside the sidebar)
            document.getElementById('grid-view').style.setProperty('--grid-item-size', `${Math.ceil(document.getElementById('grid-view').clientWidth / 5)}px`);
            await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const gridTiles = [...document.querySelectorAll('#grid-view .grid-item')];
            const cols = app.getGridColumnCount();
            const r1 = gridTiles[0].getBoundingClientRect(), r2 = gridTiles[cols].getBoundingClientRect();
            out.rowGap = Math.round(r2.top - r1.bottom);
            out.square = Math.abs(r1.width - r1.height) < 1;
            document.getElementById('grid-view').style.removeProperty('--grid-item-size');
            return out;
        });
        check('folders: every folder found, empty ones too', r.folders === '|Wedding|Wedding/Ceremony|Wedding/Reception', r.folders);
        check('folders: All photos first, with the folder list and bar', r.allFirst && r.railShown);
        check('folders: All photos labels each photo with its folder', r.chips === 'Ceremony,Wedding,Wedding', r.chips);
        check('folders: list shows the tree with photo counts, its folders folded to start with; a caret opens one out', r.railRows === 'All photos:7|collate:4|Wedding:2' && r.railOpen === 'All photos:7|collate:4|Wedding:2|Ceremony:1|Reception:', JSON.stringify([r.railRows, r.railOpen]));
        check('folders: a folder shows its own photos and subfolder tiles', r.wedTiles === 'Wedding/b.jpg,Wedding/w1.jpg' && r.wedFolders === 'Wedding/Ceremony,Wedding/Reception', `${r.wedTiles} / ${r.wedFolders}`);
        check('folders: breadcrumb', r.crumbs === 'collate>Wedding', r.crumbs);
        check('folders: arrows stay in the folder (grid and single view)', r.wraps && r.singleStays && r.strip === 2, `strip=${r.strip}`);
        check('folders: empty folder shows a hint and no single view', r.emptyGrid && r.emptyNoSingle);
        check('folders: Backspace goes up a folder', r.up);
        check('folders: move to a folder on disk', r.moved === 'Wedding/,Wedding/Ceremony/,Wedding/Ceremony/c1.jpg,Wedding/Reception/,Wedding/a.jpg,Wedding/b.jpg,Wedding/c.jpg,Wedding/w1.jpg,b.jpg,d.jpg' && r.movedApp, r.moved);
        check('folders: moved photos leave the view, nothing hidden stays selected', r.leftView);
        check('folders: toast offers Undo', r.toastUndo);
        check('folders: undo puts photos back', r.undone === 'Wedding/,Wedding/Ceremony/,Wedding/Ceremony/c1.jpg,Wedding/Reception/,Wedding/b.jpg,Wedding/w1.jpg,a.jpg,b.jpg,c.jpg,d.jpg' && r.undoneApp, r.undone);
        check('folders: name clash is asked first; cancel changes nothing', r.cancelled);
        check('folders: keep both numbers the name; undo', r.keepBoth && r.keepBothUndone);
        check('folders: replace sends the old photo to the trash; undo restores both', r.replaced && r.replaceUndone);
        check('folders: copy to a folder; undo removes only the copy', r.copied && r.copyUndone);
        check('folders: M opens the picker; a new name makes the folder and moves', r.pickerOpen && r.pickerCreate && r.pickerMoved);
        check('folders: one undo removes the move and the new folder', r.pickerUndone);
        check('folders: bad folder names refused; free names numbered', r.badName && r.freeName);
        check('folders: rename a folder (photos and subfolders follow); undo', r.renamed && r.renameUndone);
        check('folders: delete an empty folder; undo; folders with photos are kept', r.deleted && r.deleteUndone && r.notEmptyKept);
        check('folders: moved photos keep their cached thumbnail and preview', r.cacheCarried);
        check('folders: folder list can be hidden (remembered)', r.railHidden);
        check('folders: full screen: the sidebar and the film strip step aside and come back as they were; Ctrl+B brings the sidebar back', r.full && r.full.before[0] && !r.full.inFull[0] && !r.full.inFull[1] && String(r.full.after) === String(r.full.before) && r.full.gridAside && r.full.back && r.full.kept, JSON.stringify(r.full));
        check('folders: Rename All in a folder covers that folder only', r.renameScope === 'Wedding/b.jpg,Wedding/w1.jpg|All photos in Wedding (2)', r.renameScope);
        check('folders: folder menu', r.menu === 'Open|Folder info|—|New folder inside…|New blank image…|Rename folder…|—|Delete folder', r.menu);
        check('folders: grid rows keep their gap (tiles never overlap)', r.rowGap === 12 && r.square, `gap=${r.rowGap}`);
        check('folders: folder menu moves or copies the selection there', r.menuSel === 'Open|Folder info|—|Move 2 photos here|Copy 2 photos here', r.menuSel);

        // Drag photos onto a folder in the list (Ctrl copies), never opening
        // them as a dropped folder
        await page.evaluate(() => {
            Folders.setScope('');
            app.selection = new Set([app.files.find(x => x.relPath === 'a.jpg')]);
            app.updateSelectionUI();
        });
        const tile = page.locator('#grid-view .grid-item').first();
        await tile.dragTo(page.locator('#folder-tree .fr-row[data-folder-path="Wedding/Reception"]'));
        await page.waitForFunction(() => app.files.some(x => x.relPath === 'Wedding/Reception/a.jpg'), null, { timeout: 5000 }).catch(() => { });
        const dragged = await page.evaluate(() => ({
            moved: app.files.some(x => x.relPath === 'Wedding/Reception/a.jpg'),
            kept: app.files.length === 7 && !Folders.dragging && !document.body.classList.contains('drag-over')
        }));
        await page.keyboard.down('Control');
        await page.locator('#grid-view .grid-item').first().dragTo(page.locator('#folder-tree .fr-row[data-folder-path="Wedding/Ceremony"]'));
        await page.keyboard.up('Control');
        await page.waitForFunction(() => app.files.length === 8, null, { timeout: 5000 }).catch(() => { });
        const copied = await page.evaluate(() => app.files.length === 8 && app.files.some(x => x.relPath === 'Wedding/Ceremony/b.jpg') && app.files.some(x => x.relPath === 'b.jpg'));
        check('folders: drag onto a folder moves', dragged.moved && dragged.kept, JSON.stringify(dragged));
        check('folders: Ctrl+drag copies', copied);
        check('folders suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7m2. The sidebar hides: its edge dragged in snaps it hidden, and a line at the window's edge drags it back ----
    console.log('sidebar hides');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1300, height: 800 });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.evaluate(async () => {
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('hides', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('hides', { create: true });
            const put = async (d, name, color) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([await makeRealJpeg(300, 200, { color })], { type: 'image/jpeg' }));
                await w.close();
            };
            await put(dir, 'a.jpg', '#c33');
            await put(dir, 'b.jpg', '#3c3');
            await put(await dir.getDirectoryHandle('Wedding', { create: true }), 'w1.jpg', '#c3c');
            window.showDirectoryPicker = async () => dir;
            try { localStorage.removeItem('jeditor.ui'); } catch (e) { /* private */ }
            app.loadUiPrefs();
            await app.browseFolder();
            app.setView('grid');
        });
        const st = () => page.evaluate(() => {
            const rail = document.getElementById('folder-rail'), edge = document.getElementById('rail-edge');
            const ui = JSON.parse(localStorage.getItem('jeditor.ui')) || {};
            return {
                open: !rail.classList.contains('hidden'),
                drawn: getComputedStyle(rail).display !== 'none', // still sliding out
                w: Math.round(rail.getBoundingClientRect().width),
                edge: !edge.classList.contains('hidden'),
                edgeBox: (({ left, width, height }) => [left, width, height].join(' '))(edge.getBoundingClientRect()),
                cursor: getComputedStyle(edge).cursor,
                pref: ui.folderRail, width: (ui.sides || {}).rail,
            };
        });
        const settle = () => page.waitForTimeout(350);
        const s0 = await st();
        const x0 = s0.w; // the sidebar's edge
        // Wider, as before
        await page.mouse.move(x0, 400); await page.mouse.down();
        await page.mouse.move(300, 400, { steps: 4 }); await page.mouse.up();
        const wide = await st();
        // In: it stops at its narrowest (200), then past half of that it's gone
        await page.mouse.move(300, 400); await page.mouse.down();
        await page.mouse.move(120, 400, { steps: 4 });
        const narrow = await st();
        await page.mouse.move(80, 400, { steps: 2 });
        const snapped = await st();
        // ...and out again without letting go brings it back
        await page.mouse.move(150, 400, { steps: 2 });
        const backOut = await st();
        await page.mouse.move(40, 400, { steps: 2 }); await page.mouse.up();
        await settle();
        const hidden = await st();
        // The line at the window's edge: a short drag isn't enough, a longer one shows it
        await page.mouse.move(2, 400); await page.mouse.down();
        await page.mouse.move(60, 400, { steps: 3 });
        const short = await st();
        await page.mouse.move(260, 400, { steps: 3 }); await page.mouse.up();
        await settle();
        const dragged = await st();
        // Ctrl+B and the button still do it, at the width it had
        await page.keyboard.press('Control+b'); await settle();
        const keyHid = await st();
        await page.click('#mode-row-side'); await settle();
        const btnShown = await st();
        // Hidden is remembered, and the line is there in the single view too
        await page.keyboard.press('Control+b'); await settle();
        const kept = await page.evaluate(() => { app.loadUiPrefs(); Folders.render(); return Folders.railOpen(); });
        await page.evaluate(() => app.setView('single'));
        const single = await st();
        await page.evaluate(() => app.setView('grid'));
        // Animations off: it just hides, with nothing left sliding
        await page.keyboard.press('Control+b'); await settle();
        await page.evaluate(() => { app.uiPrefs.motion = 'off'; app.applyUiPrefs(); });
        await page.mouse.move((await st()).w, 400); await page.mouse.down();
        await page.mouse.move(40, 400, { steps: 4 });
        const still = await st();
        await page.mouse.up();

        check('sidebar hides: its edge still drags it wider', s0.open && !s0.edge && wide.w === 300 && wide.width === 300, JSON.stringify([s0, wide]));
        check('sidebar hides: dragged in, it stops at its narrowest', narrow.open && narrow.w === 200, JSON.stringify(narrow));
        check('sidebar hides: past half its narrowest it snaps hidden, sliding out', !snapped.open && snapped.drawn && snapped.pref === false, JSON.stringify(snapped));
        check('sidebar hides: dragged back out in the same drag, it\'s back', backOut.open && backOut.w === 200 && backOut.pref === true, JSON.stringify(backOut));
        check('sidebar hides: hidden, it keeps the width it had before the drag', !hidden.open && !hidden.drawn && hidden.pref === false && hidden.width === 300, JSON.stringify(hidden));
        check('sidebar hides: a thin line at the window\'s edge, with a resize pointer', hidden.edge && hidden.edgeBox === '0 6 800' && hidden.cursor === 'ew-resize', JSON.stringify(hidden));
        check('sidebar hides: dragging from the line brings it out, as wide as dragged', !short.open && dragged.open && !dragged.edge && Math.abs(dragged.w - 258) <= 2 && dragged.pref === true, JSON.stringify([short, dragged]));
        check('sidebar hides: Ctrl+B and the button still hide and show it', !keyHid.open && keyHid.edge && btnShown.open && btnShown.w === dragged.w, JSON.stringify([keyHid, btnShown]));
        check('sidebar hides: hidden is remembered, and the line is in the single view too', kept === false && !single.open && single.edge, JSON.stringify([kept, single]));
        check('sidebar hides: with Animations off it just hides', !still.open && !still.drawn && still.edge, JSON.stringify(still));
        check('sidebar hides: no page errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }


    console.log('folders: any folder, in a browser');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            for (const n of ['outweb', 'elsewhere']) try { await opfs.removeEntry(n, { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('outweb', { create: true });
            const away = await opfs.getDirectoryHandle('elsewhere', { create: true });
            const put = async (d, name, color) => {
                const w = await (await d.getFileHandle(name, { create: true })).createWritable();
                await w.write(new Blob([await makeRealJpeg(300, 200, { color })], { type: 'image/jpeg' }));
                await w.close();
            };
            await put(dir, 'a.jpg', '#c33');
            await put(dir, 'b.jpg', '#3c3');
            await put(away, 'a.jpg', '#333'); // taken there: the copy is a (2)
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            const names = async (d) => { const n = []; for await (const k of d.keys()) n.push(k); return n.sort().join(','); };
            const rows = () => [...document.querySelectorAll('#fp-list .fp-row')].map(r => (r.classList.contains('head') ? '#' : '') + r.textContent.trim());
            const f = (n) => app.files.find(x => x.name === n);
            window.showDirectoryPicker = async () => away;
            // Copy: into the folder chosen, under a free name
            Folders.openPicker([f('a.jpg')], 'copy');
            out.rows = rows().join(' | ');
            [...document.querySelectorAll('#fp-list .fp-row')].find(r => /Choose a folder/.test(r.textContent)).click();
            // Done copying (Ctrl+Z can undo it), not just started: the name
            // is there as soon as the copy begins
            await new Promise(res => { const t = setInterval(() => { if ((app._undoStack || []).some(e => e.type === 'folder-out')) { clearInterval(t); res(); } }, 50); });
            out.copied = await names(away);
            await app.undo();
            out.uncopied = await names(away);
            // Move: out of the project; Ctrl+Z brings it back
            Folders.openPicker([f('b.jpg')], 'move');
            [...document.querySelectorAll('#fp-list .fp-row')].find(r => /Choose a folder/.test(r.textContent)).click();
            await new Promise(res => { const t = setInterval(() => { if (!f('b.jpg')) { clearInterval(t); res(); } }, 50); });
            out.moved = [await names(away), await names(dir)];
            await app.undo();
            await new Promise(res => { const t = setInterval(() => { if (f('b.jpg')) { clearInterval(t); res(); } }, 50); });
            out.back = [await names(away), (await names(dir)).replace(/,?\.jeditor/, '')];
            return out;
        });
        check('any folder (browser): Move to… offers its own folder picker, under Elsewhere', /#Elsewhere \| .*Choose a folder…/.test(r.rows) && !/Other folders/.test(r.rows), r.rows);
        check('... a copy goes there under a free name; Ctrl+Z removes it', r.copied === 'a (2).jpg,a.jpg' && r.uncopied === 'a.jpg', JSON.stringify([r.copied, r.uncopied]));
        check('... a move takes it out of the project; Ctrl+Z puts it back', r.moved[0] === 'a.jpg,b.jpg' && !/b\.jpg/.test(r.moved[1]) && r.back[0] === 'a.jpg' && /b\.jpg/.test(r.back[1]), JSON.stringify([r.moved, r.back]));
        check('any folder (browser): no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7n. Recent orders on the start screen ----
    console.log('recent orders');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            await Recents.tx('readwrite', s => s.clear());
            const opfs = await navigator.storage.getDirectory();
            const make = async (name) => {
                try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
                const d = await opfs.getDirectoryHandle(name, { create: true });
                const fh = await d.getFileHandle('a.jpg', { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([await makeRealJpeg(200, 150)], { type: 'image/jpeg' }));
                await w.close();
                return d;
            };
            const open = async (d) => { window.showDirectoryPicker = async () => d; await app.browseFolder(); await Recents.saving; };
            const names = async () => (await Recents.list()).map(x => x.name).join(',');
            const shown = () => [...document.querySelectorAll('#recent-list .recent-name')].map(x => x.textContent).join(',');
            await Recents.render();
            out.hiddenWhenEmpty = document.getElementById('recents').classList.contains('hidden') && !document.getElementById('home-empty').classList.contains('hidden');
            const a = await make('rec A'), b = await make('rec B');
            await open(a);
            await open(b);
            out.order = await names();
            // Opening one again moves it to the top, once
            await open(await opfs.getDirectoryHandle('rec A'));
            out.reopened = await names();
            await Recents.render();
            out.shown = shown() === out.reopened && !document.getElementById('recents').classList.contains('hidden') &&
                [...document.querySelectorAll('#recent-list .recent-when')].every(x => x.textContent === 'Today');
            // Keeps the newest six
            for (let i = 1; i <= 6; i++) await open(await make(`rec ${i}`));
            out.capped = await names();
            // Click reopens it, at the start
            Folders.setScope(null);
            // A click while the last folder is still loading is ignored (Recents.open), so it's let finish
            for (let i = 0; i < 250 && app.isLoading; i++) await new Promise(res => setTimeout(res, 20));
            const target = [...document.querySelectorAll('#recent-list li')].find(li => li.querySelector('.recent-name').textContent === 'rec 3');
            target.querySelector('.recent-open').click();
            // (until it has opened: Recent is told at the end of the open,
            // after its photos are listed, so waiting for them alone left a
            // slow run looking at Recent before rec 3 was put in it)
            for (let i = 0; i < 250 && !(app.dirHandle && app.dirHandle.name === 'rec 3' && app.files.length && !app.isLoading); i++) await new Promise(res => setTimeout(res, 20));
            for (let i = 0; i < 100 && !(await names()).startsWith('rec 3,'); i++) { await Recents.saving; await new Promise(res => setTimeout(res, 20)); }
            out.clicked = app.dirHandle.name === 'rec 3' && app.files.length === 1 && (await names()).startsWith('rec 3,');
            // × forgets it (the folder stays)
            // The table shows four: rec 3 (just opened), rec 6, rec 5, rec 4; the list keeps six
            out.onTable = shown() === 'rec 3,rec 6,rec 5,rec 4';
            out.emptyGone = document.getElementById('home-empty').classList.contains('hidden');
            const li = [...document.querySelectorAll('#recent-list li')].find(x => x.querySelector('.recent-name').textContent === 'rec 4');
            li.querySelector('.recent-remove').click();
            for (let i = 0; i < 50 && shown().includes('rec 4'); i++) await new Promise(res => setTimeout(res, 20));
            out.removed = !(await names()).includes('rec 4') && !shown().includes('rec 4') && !!(await opfs.getDirectoryHandle('rec 4'));
            // A photo opened on its own in Adjust or Paint: one print called Recent, first on the table
            const before3 = await names();
            await Recents.rememberPhoto(await (await opfs.getDirectoryHandle('rec 5')).getFileHandle('a.jpg'), 'adjust');
            const first = document.querySelector('#recent-list li');
            out.single = first.classList.contains('single') && first.querySelector('.recent-name').textContent === 'Recent' &&
                /^a\.jpg · Today$/.test(first.querySelector('.recent-sub').textContent) && first.querySelectorAll('.recent-print').length === 1 &&
                document.querySelectorAll('#recent-list li').length === 4 && (await names()) === before3;
            // ... until a folder is opened after it
            await open(await opfs.getDirectoryHandle('rec 6'));
            out.singleGone = !document.querySelector('#recent-list li.single');
            // A folder that's gone says so and offers to remove it
            await opfs.removeEntry('rec 2', { recursive: true });
            const rec2 = (await Recents.list()).find(x => x.name === 'rec 2');
            const before = app.dirHandle;
            await Recents.open(rec2);
            out.missing = app.dirHandle === before && [...document.querySelectorAll('.toast')].some(t => /Couldn't find “rec 2”/.test(t.textContent) && t.querySelector('.toast-action'));
            out.when = [Recents.when(Date.now()), Recents.when(Date.now() - 86400000), Recents.when(new Date(2020, 2, 4).getTime())].join('|');
            return out;
        });
        check('recent: an empty table shows ghost prints until a folder has been opened', r.hiddenWhenEmpty);
        check('recent: newest first', r.order === 'rec B,rec A', r.order);
        check('recent: opening one again moves it to the top, once', r.reopened === 'rec A,rec B', r.reopened);
        check('recent: on the home page\'s table, with when', r.shown);
        check('recent: keeps the newest six', r.capped === 'rec 6,rec 5,rec 4,rec 3,rec 2,rec 1', r.capped);
        check('recent: click reopens the folder', r.clicked);
        check('recent: the table shows the newest four (and no ghost prints)', r.onTable && r.emptyGone, r.capped);
        check('recent: × removes it from the list only', r.removed);
        check('recent: a photo opened on its own lies first, as one print called Recent', r.single, JSON.stringify(r));
        check('... and comes off once a folder is opened after it', r.singleGone);
        check('recent: a folder that has gone says so', r.missing);
        check('recent: dates read Today / Yesterday / Mar 4, 2020', /^Today\|Yesterday\|Mar 4, 2020$/.test(r.when), r.when);
        check('recent suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7n2. The Open a folder card, moving the projects folder, Clear cache ----
    console.log('open a folder card, moving folders');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const wait = async (fn) => { for (let i = 0; i < 150 && !fn(); i++) await new Promise(res => setTimeout(res, 20)); return fn(); };
            const shown = (id) => !document.getElementById(id).classList.contains('hidden');
            await Recents.tx('readwrite', s => s.clear());
            const opfs = await navigator.storage.getDirectory();
            const make = async (name) => {
                try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
                const d = await opfs.getDirectoryHandle(name, { create: true });
                const w = await (await d.getFileHandle('a.jpg', { create: true })).createWritable();
                await w.write(new Blob([await makeRealJpeg(200, 150)], { type: 'image/jpeg' }));
                await w.close();
                return d;
            };
            const pick = async (d) => { window.showDirectoryPicker = async () => d; await app.browseFolder(); await Recents.saving; };
            await pick(await make('card Summer'));
            await pick(await make('card Lake'));

            // The tile opens the card: search, the drop place, Browse, recents
            document.getElementById('btn-browse-folder').click();
            await wait(() => document.querySelectorAll('#oc-recents .oc-recent').length === 2);
            out.open = shown('open-card') && document.activeElement === document.getElementById('oc-search') &&
                [...document.querySelectorAll('#oc-recents .oc-name')].map(x => x.textContent).join(',') === 'card Lake,card Summer' &&
                !!document.getElementById('oc-drop') && !document.querySelector('#oc-list .oc-library');
            // Search filters as you type; Enter opens the first
            const s = document.getElementById('oc-search');
            s.value = 'sum';
            s.dispatchEvent(new Event('input'));
            out.search = [...document.querySelectorAll('#oc-recents .oc-name')].map(x => x.textContent).join(',') === 'card Summer';
            s.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
            await wait(() => app.dirHandle && app.dirHandle.name === 'card Summer' && app.files.length);
            out.enter = !shown('open-card') && app.dirHandle.name === 'card Summer';
            // Escape closes it; Browse… is the folder picker
            document.getElementById('btn-browse-folder').click();
            document.getElementById('oc-search').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            out.escape = !shown('open-card');
            let browsed = 0;
            window.showDirectoryPicker = async () => { browsed++; throw new DOMException('no', 'AbortError'); };
            document.getElementById('btn-browse-folder').click();
            document.getElementById('oc-browse').click();
            await wait(() => browsed);
            out.browse = browsed === 1 && !shown('open-card');

            // An app with the projects folder and the move (a stand-in)
            const moves = [];
            let room = 10e9, fail = null;
            const store = await opfs.getDirectoryHandle('card-data', { create: true });
            const thumbs = await (await (await store.getDirectoryHandle(FolderCache.storeName('D:\\Projects\\Hendersons'), { create: true }))
                .getDirectoryHandle('cache', { create: true })).getDirectoryHandle('thumbs', { create: true });
            const tw = await (await thumbs.getFileHandle('x.img', { create: true })).createWritable();
            await tw.write(new Blob([await makeRealJpeg(40, 30)], { type: 'image/jpeg' }));
            await tw.close();
            let picked = 'E:\\New';
            window.JEditorNative = {
                features: ['places', 'folderMove'],
                dataDir: async () => store,
                places: async () => ({ drives: [], home: [] }),
                listProjects: async (dir) => dir === 'D:\\Projects' ? [{ name: 'Hendersons', path: 'D:\\Projects\\Hendersons', modified: Date.now() }, { name: 'Okafor', path: 'D:\\Projects\\Okafor', modified: Date.now() - 86400000 }] : [],
                countPhotos: async (paths) => ({ counts: paths.map(() => 7), limit: 1000 }),
                pickPath: async () => picked,
                folderSize: async (path, dest) => ({ folders: 2, files: 9, bytes: 48.2 * 2 ** 30, free: room, drive: 'E:', sameDrive: false, refused: null }),
                moveFolder: (path, dest, progress) => { moves.push([path, dest]); progress(1, 2, 1); return Promise.resolve(fail || { moved: 2, left: [] }); },
                cancelCopy: () => { },
                reveal: () => { }
            };
            Places.set(Places.KEY_DIR, 'D:\\Projects');
            const answer = async (id) => { await wait(() => shown('ui-dialog')); const text = document.getElementById('ui-dialog').textContent; document.getElementById(id).click(); return text; };

            // The card lists the projects, with their pictures and counts
            OpenCard.open();
            await wait(() => document.querySelectorAll('#oc-list .oc-row').length === 2 && document.querySelector('#oc-list img.oc-pic'));
            const rows = [...document.querySelectorAll('#oc-list .oc-row')];
            out.projects = rows.map(x => x.querySelector('.oc-name').textContent).join(',') === 'Hendersons,Okafor' &&
                rows[0].querySelectorAll('img.oc-pic').length === 1 && rows[1].querySelectorAll('.oc-pic.ghost').length === 3;
            await wait(() => /7 photos/.test(rows[0].textContent) || /7 photos/.test(document.querySelector('#oc-list .oc-row').textContent));
            out.counts = /7 photos · Today/.test(document.querySelector('#oc-list .oc-row').textContent);
            // Its foot: where the projects are, and a small link to change it
            const foot = document.getElementById('oc-foot');
            out.foot = !foot.classList.contains('hidden') && /Projects folder:\s*D:\\Projects/.test(foot.textContent) && document.getElementById('oc-change').textContent === 'Change…';
            OpenCard.close();

            // Not enough room: the numbers, and nothing moved
            room = 31.5 * 2 ** 30;
            let flow = FolderMove.changeProjects();
            out.ask = /2 projects/.test(await answer('uid-ok'));
            out.noRoom = /48\.2 GB.*31\.5 GB free\. Nothing was moved.*16\.7 GB/s.test(await answer('uid-ok'));
            await flow;
            out.noRoomKept = !moves.length && Places.projectsDir() === 'D:\\Projects';
            // Leave: the folder changes, nothing moves
            room = 100 * 2 ** 30;
            flow = FolderMove.changeProjects();
            await answer('uid-alt');
            await flow;
            out.left = !moves.length && Places.projectsDir() === 'E:\\New';
            // Move: asked, confirmed with how it's kept safe, then moved
            picked = 'F:\\Moved';
            flow = FolderMove.changeProjects();
            await answer('uid-ok');
            out.confirm = /checked file by file.*nothing is lost/s.test(await answer('uid-ok'));
            await flow;
            out.moved = moves.length === 1 && moves[0][0] === 'E:\\New' && moves[0][1] === 'F:\\Moved' && Places.projectsDir() === 'F:\\Moved';
            // Failing before anything moved: the folder stays, and it says nothing was lost
            fail = { moved: 0, left: [], error: 'Hendersons: the drive went away' };
            picked = 'G:\\Other';
            flow = FolderMove.changeProjects();
            await answer('uid-ok');
            await answer('uid-ok');
            out.failed = /Nothing was moved.*Nothing was lost/s.test(await answer('uid-ok'));
            await flow;
            out.failedKept = Places.projectsDir() === 'F:\\Moved';

            // Clear cache: the thumbnails go, and recents become ghost stacks
            await Recents.tx('readwrite', s => s.getAll()).then(() => null);
            const recs = await Recents.list();
            await Recents.tx('readwrite', s => recs.forEach(x => s.put({ ...x, thumbs: [new Blob(['x'], { type: 'image/jpeg' })] })));
            await Recents.render();
            out.before = !document.querySelector('#recent-list li.ghosted');
            flow = FolderMove.clearCache();
            out.clearAsk = /Clear the cache/.test(await answer('uid-ok'));
            await flow;
            const gone = await store.getDirectoryHandle(FolderCache.storeName('D:\\Projects\\Hendersons')).then(h => h.getDirectoryHandle('cache')).then(() => false, () => true);
            const li = document.querySelector('#recent-list li');
            out.cleared = gone && li.classList.contains('ghosted') && getComputedStyle(li.querySelector('.recent-sub')).display === 'none' &&
                getComputedStyle(li.querySelector('.recent-name')).display !== 'none';
            delete window.JEditorNative;
            Places.set(Places.KEY_DIR, null);
            await opfs.removeEntry('card-data', { recursive: true });
            return out;
        });
        check('open card: the tile opens it, with search, the drop place and recents', r.open, JSON.stringify(r));
        check('open card: search filters as you type, and Enter opens the first', r.search && r.enter);
        check('open card: Escape closes it, and Browse… is the folder picker', r.escape && r.browse);
        check('open card: lists the projects folder\'s projects, with cached pictures or ghost frames', r.projects);
        check('open card: each project says how many photos and when', r.counts);
        check('open card: its foot says where the projects folder is, with a link to change it', r.foot);
        check('move: asks to move or leave, with the count', r.ask);
        check('move: not enough room shows the numbers and moves nothing', r.noRoom && r.noRoomKept);
        check('move: Leave changes the folder and moves nothing', r.left);
        check('move: Move confirms how it\'s kept safe, then moves', r.confirm && r.moved);
        check('move: a failed move keeps the old folder and says nothing was lost', r.failed && r.failedKept);
        check('clear cache: removes the thumbnails, and recents show as ghost stacks with only the name', r.before && r.clearAsk && r.cleared);

        // The first-time questions (first-open.js)
        const f = await page.evaluate(async () => {
            const out = {};
            const wait = async (fn) => { for (let i = 0; i < 150 && !fn(); i++) await new Promise(res => setTimeout(res, 20)); return fn(); };
            const shown = (id) => !!document.getElementById(id) && !document.getElementById(id).classList.contains('hidden');
            const opfs = await navigator.storage.getDirectory();
            const make = async (name) => {
                try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
                const d = await opfs.getDirectoryHandle(name, { create: true });
                const w = await (await d.getFileHandle('a.jpg', { create: true })).createWritable();
                await w.write(new Blob([await makeRealJpeg(200, 150)], { type: 'image/jpeg' }));
                await w.close();
                return d;
            };
            const openIt = async (d) => { window.showDirectoryPicker = async () => d; await app.browseFolder(); await wait(() => app.dirHandle === d && !app.isLoading); };
            // (the welcome not asked yet; a project's own question about
            // saving stays off here: edit.test.js savequestion has it)
            localStorage.setItem('jeditor.firstOpen', JSON.stringify({ askSaving: false }));
            // No welcome: in a browser (no projects folder to ask about)
            // the first Open a folder goes straight to the card
            document.getElementById('btn-browse-folder').click();
            await wait(() => shown('open-card'));
            out.noQuestion = !document.getElementById('first-open') && shown('open-card');
            OpenCard.close();
            // A folder opened, or dragged in, asks nothing either
            await openIt(await make('fo First'));
            await new Promise(res => setTimeout(res, 300));
            out.firstFolder = !shown('ui-dialog') && !document.getElementById('first-open');
            // Edits are kept in jEditor unless Settings → Saving turns it off
            const kept = app.uiPrefs.keepEdits;
            delete app.uiPrefs.keepEdits;
            out.keptByDefault = Edits.keeping() === true && Edits.on() === true;
            keepEdits(false);
            out.offWritesStraightAway = Edits.on() === false;
            app.uiPrefs.keepEdits = kept;
            // The apps' welcome (where your projects are) says how saving works, and asks nothing about it
            const welcome = FirstOpen.welcome();
            await wait(() => document.getElementById('first-open'));
            const fo = document.getElementById('first-open');
            out.welcome = !fo.querySelector('input[type="radio"]') && /Write edits to file/.test(fo.textContent) && /Export makes edited copies/.test(fo.textContent);
            document.getElementById('fo-ok').click();
            await welcome;
            out.welcomeGone = !document.getElementById('first-open') && FirstOpen.asked();
            // A prompt with a switch (New project's name dialog) answers both
            const p = UI.prompt({ title: 'New project', input: { label: 'Name' }, check: { label: 'A switch', value: true } });
            document.getElementById('uid-input').value = 'Smith';
            const hasSwitch = shown('uid-check') && document.getElementById('uid-check-box').checked;
            document.getElementById('uid-ok').click();
            const got = await p;
            out.prompt = got && got.value === 'Smith' && got.checked === true && hasSwitch;
            const q = UI.prompt({ title: 'x' });
            out.plainPrompt = !shown('uid-check');
            UI.answer(false);
            await q;
            return out;
        });
        check('first open: nothing is asked about saving, opening or dragging in a folder', f.noQuestion && f.firstFolder, JSON.stringify(f));
        check('first open: edits are kept in jEditor unless Settings turns it off', f.keptByDefault && f.offWritesStraightAway, JSON.stringify(f));
        check('first open: the apps\' welcome says how saving works, with no choice to make', f.welcome && f.welcomeGone, JSON.stringify(f));
        check('ui: a prompt can carry a switch', f.prompt && f.plainPrompt);
        check('open card suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7o. Zooming the grid keeps your place ----
    console.log('grid zoom keeps your place');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1300, height: 820 });
        const r = await page.evaluate(async () => {
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('zoomorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('zoomorder', { create: true });
            const bytes = await makeRealJpeg(240, 160);
            for (let i = 0; i < 240; i++) {
                const fh = await dir.getFileHandle(`p${String(i).padStart(3, '0')}.jpg`, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const grid = app.elements.gridView;
            const f = app.files[130];
            let out0;
            app.goTo(f);
            await frames();
            // Where it sits, once the bounce of being selected (motion.js) is
            // over (not the scroll-driven ease at the edges, which has no end)
            const still = () => Promise.all(f._gridEl.getAnimations().filter(a => a.timeline === document.timeline).map(a => a.finished));
            await still();
            const top = () => Math.round(f._gridEl.getBoundingClientRect().top);
            // Put it 400px down and wait for the layout to hold still there
            for (let i = 0; i < 20 && top() !== 400; i++) {
                grid.scrollTop += f._gridEl.getBoundingClientRect().top - 400;
                await frames();
            }
            out0 = top();
            const out = { tops: [out0], cols: [app.getGridColumnCount()] };
            const wheel = (dy) => grid.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, ctrlKey: true, bubbles: true, cancelable: true }));
            for (let i = 0; i < 3; i++) { wheel(100); await frames(); }
            out.tops.push(top()); out.cols.push(app.getGridColumnCount());
            for (let i = 0; i < 6; i++) { wheel(-100); await frames(); }
            out.tops.push(top()); out.cols.push(app.getGridColumnCount());
            const slider = app.elements.gridSizeSlider;
            slider.value = 100;
            slider.dispatchEvent(new Event('input'));
            await frames();
            await new Promise(res => setTimeout(res, 200)); // off-screen tiles settle
            out.tops.push(top());
            // Highlighted photo out of sight: the middle of the view stays
            grid.scrollTop = 0;
            await frames();
            const a = app.gridAnchor();
            out.fallback = a.el !== f._gridEl;
            slider.value = 260;
            slider.dispatchEvent(new Event('input'));
            await frames();
            out.fallbackMoved = Math.round(a.el.getBoundingClientRect().top - a.top);
            // Rescan (R) with new photos sorting in before it: the highlighted one stays put
            app.goTo(f);
            await frames();
            await still();
            for (let i = 0; i < 20 && top() !== 300; i++) {
                grid.scrollTop += f._gridEl.getBoundingClientRect().top - 300;
                await frames();
            }
            for (let i = 0; i < 20; i++) {
                const fh = await dir.getFileHandle(`a${String(i).padStart(3, '0')}.jpg`, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            await app.refreshFolder();
            await frames();
            out.rescan = Math.round(f._gridEl.getBoundingClientRect().top);
            out.rescanFiles = app.files.length;
            out.stillCurrent = app.currentFile === f && f._gridEl.classList.contains('active');
            return out;
        });
        check('grid zoom: the highlighted photo stays put (wheel and slider)', r.tops.every(t => Math.abs(t - 400) <= 1), r.tops.join(','));
        check('grid zoom: really changed the columns', r.cols[1] > r.cols[0] && r.cols[2] < r.cols[0], r.cols.join(','));
        check('grid zoom: otherwise the middle of the view stays put', r.fallback && Math.abs(r.fallbackMoved) <= 1, String(r.fallbackMoved));
        check('rescan: the highlighted photo stays put when new photos come in', r.rescanFiles === 260 && Math.abs(r.rescan - 300) <= 1 && r.stillCurrent, `${r.rescan} (${r.rescanFiles})`);
        // The grid narrower or wider (the folder list shown or hidden, the
        // window made smaller): other columns, the same photo in sight
        const frames = () => page.evaluate(() => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res))));
        const placeTop = () => page.evaluate(() => Math.round(app.currentFile._gridEl.getBoundingClientRect().top));
        await page.waitForTimeout(300);
        const w = { cols: [await page.evaluate(() => app.getGridColumnCount())], tops: [await placeTop()] };
        await page.evaluate(() => Folders.toggleRail());
        await frames(); await page.waitForTimeout(100);
        w.cols.push(await page.evaluate(() => app.getGridColumnCount())); w.tops.push(await placeTop());
        await page.evaluate(() => Folders.toggleRail());
        await frames(); await page.waitForTimeout(100);
        // The place noted after a scroll (120ms on) landing between a change
        // of width and the grid seeing it (a window resized): not taken
        // from the new layout
        await page.evaluate(() => {
            const g = app.elements.gridView;
            g.style.paddingRight = (parseFloat(getComputedStyle(g).paddingRight) + 260) + 'px';
            app.rememberGridPlace();
        });
        await frames(); await page.waitForTimeout(100);
        w.cols.push(await page.evaluate(() => app.getGridColumnCount())); w.tops.push(await placeTop());
        await page.evaluate(() => { app.elements.gridView.style.paddingRight = ''; });
        await frames(); await page.waitForTimeout(100);
        await page.setViewportSize({ width: 820, height: 820 });
        await frames(); await page.waitForTimeout(100);
        w.cols.push(await page.evaluate(() => app.getGridColumnCount())); w.tops.push(await placeTop());
        // The size slider is there, and can be used, while a photo is
        // selected (in the grid one nearly always is)
        const sl = await page.evaluate(() => {
            const s = app.elements.gridSizeSlider, r = s.getBoundingClientRect();
            const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return { selected: app.selection.size, bar: !document.getElementById('selection-bar').classList.contains('hidden'), w: Math.round(r.width), opacity: getComputedStyle(document.getElementById('grid-controls')).opacity, hit: hit === s };
        });
        check('grid: the size slider shows beside the selection bar, and takes a click', sl.selected === 1 && sl.bar && sl.w > 40 && sl.opacity === '1' && sl.hit, JSON.stringify(sl));
        check('grid narrower or wider: the highlighted photo stays put',new Set(w.cols).size === 3 && w.tops.every(t => Math.abs(t - w.tops[0]) <= 1), JSON.stringify(w));
        check('grid zoom suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7o2. An arrow key held in the grid ----
    console.log('grid: an arrow key held');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.evaluate(async () => {
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('heldorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('heldorder', { create: true });
            const bytes = await makeRealJpeg(240, 160);
            for (let i = 0; i < 300; i++) {
                const w = await (await dir.getFileHandle(`h${String(i).padStart(3, '0')}.jpg`, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            app.goTo(app.files[0]);
        });
        await page.waitForTimeout(800);
        // Every frame while the key repeats: the tiles in view drawn whole,
        // the highlighted one in view, the animations not piling up
        await page.evaluate(() => {
            const grid = app.elements.gridView;
            window.__held = { faded: 0, out: 0, anims: 0, frames: 0, jump: 0, woosh: 0 };
            const look = () => {
                const h = window.__held, gr = grid.getBoundingClientRect();
                h.frames++;
                if (grid.classList.contains('grid-jump')) h.jump++;
                for (const t of grid.querySelectorAll('.grid-item')) {
                    const r = t.getBoundingClientRect();
                    // (at the edges they ease in and out, on purpose)
                    if (r.top < gr.top + 190 || r.bottom > gr.bottom - 190) continue;
                    if (+getComputedStyle(t).opacity < 0.95) h.faded++;
                }
                const el = app.currentFile._gridEl, r = el && el.getBoundingClientRect();
                if (!r || r.top < gr.top - 1 || r.bottom > gr.bottom + 1) h.out++;
                // (a loading tile's spinner isn't motion: one each, not piling up;
                // the easing as it scrolls is counted on its own)
                h.anims = Math.max(h.anims, document.getAnimations().filter(a => a.playState === 'running' && a.effect && a.effect.target && a.effect.target.closest && a.effect.target.closest('#grid-view') && !['spin', 'thumb-spinner-in', 'tile-woosh'].includes(a.animationName)).length);
                // The easing as it scrolls, on while the key is held
                if (Motion.held && grid.getAnimations({ subtree: true }).some(a => a.animationName === 'tile-woosh')) h.woosh = (h.woosh || 0) + 1;
                if (window.__looking) requestAnimationFrame(look);
            };
            window.__looking = true;
            requestAnimationFrame(look);
        });
        await page.keyboard.down('ArrowDown');
        for (let i = 0; i < 30; i++) { await page.keyboard.down('ArrowDown'); await page.waitForTimeout(33); }
        await page.keyboard.up('ArrowDown');
        const during = await page.evaluate(() => { window.__looking = false; return { ...window.__held, at: app.viewFiles().indexOf(app.currentFile) }; });
        await page.waitForTimeout(400);
        const after = await page.evaluate(() => ({ jump: app.elements.gridView.classList.contains('grid-jump'), held: Motion.held }));
        check('grid, a key held: it moves on, every tile in view drawn whole (no row faded to black)', during.at > 20 && during.faded === 0 && during.frames > 10, JSON.stringify(during));
        check('grid, a key held: the highlighted photo stays in view, the bounces don\'t pile up', during.out === 0 && during.anims <= 2 && during.woosh === 0, JSON.stringify(during));
        check('grid, a key let go: the easing comes back', !after.jump && !after.held, JSON.stringify(after));
        check('key held suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7p. Toasts: typed, merged, hover keeps them, click dismisses ----
    console.log('toasts');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const all = () => [...document.querySelectorAll('#toast-stack .toast:not(.leaving)')];
            app.showToast('Nothing to undo', 3000);
            app.showToast('Nothing to undo', 3000);
            app.showToast('Nothing to undo', 3000);
            out.merged = all().length === 1 && all()[0].querySelector('.toast-count').textContent === '×3';
            app.showToast('Delete failed: in use', 3000);
            app.showToast('Saved 100 × 80', 3000);
            out.types = all().map(t => [...t.classList].find(c => c.startsWith('t-'))).join(',');
            out.icons = all().every(t => t.querySelector('.toast-icon svg'));
            // Hovering keeps a toast with a button up past its time
            const t = app.showToast('Moved 2 photos to X', 150, null, { label: 'Undo', run() { } });
            out.passThrough = getComputedStyle(all()[0]).pointerEvents === 'none' && getComputedStyle(t).pointerEvents === 'auto';
            t.dispatchEvent(new MouseEvent('mouseenter'));
            await new Promise(res => setTimeout(res, 400));
            out.held = t.isConnected && !t.classList.contains('leaving');
            t.dispatchEvent(new MouseEvent('mouseleave'));
            await new Promise(res => setTimeout(res, 1000));
            out.goneAfter = !t.isConnected;
            // Click dismisses
            const c = app.showToast('Made “X”', 10000, null, { label: 'Undo', run() { } });
            c.click();
            await new Promise(res => setTimeout(res, 400));
            out.clicked = !c.isConnected;
            // No more than five at once
            for (let i = 0; i < 8; i++) app.showToast('Message ' + i, 5000);
            out.capped = all().length <= 5;
            return out;
        });
        check('toasts: the same message again counts ×3 instead of stacking', r.merged);
        check('toasts: typed (error, success) with an icon each', r.types.includes('t-error') && r.types.includes('t-success') && r.icons, r.types);
        check('toasts: plain ones let clicks through; one with a button stays up while hovered', r.passThrough && r.held && r.goneAfter, JSON.stringify(r));
        check('toasts: click dismisses; at most five at once', r.clicked && r.capped, JSON.stringify(r));
        check('toast suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7q. Watching the folder: new, removed and edited photos ----
    console.log('watching the folder');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await sleep(30); return fn(); };
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('watchorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('watchorder', { create: true });
            const put = async (d, name, bytes) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            };
            const bytes = await makeRealJpeg(240, 160);
            for (const n of ['b.jpg', 'd.jpg', 'f.jpg', 'h.jpg']) await put(dir, n, bytes);
            const sub = await dir.getDirectoryHandle('Wedding', { create: true });
            await put(sub, 'w1.jpg', bytes);
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            await until(() => Watch.observer || Watch._pollTimer);
            out.watching = Watch.observer ? 'observer' : 'poll';
            const kept = app.files.find(f => f.name === 'd.jpg')._gridEl;

            // A scanner saves two new photos: they slot in, nothing else is rebuilt
            await put(dir, 'c.jpg', bytes);
            await put(dir, 'e.jpg', await makeRealJpeg(240, 160, { color: '#c33' }));
            if (!Watch.observer) Watch.request({ full: true });
            await until(() => app.files.length === 7);
            const order = [...app.elements.gridView.querySelectorAll('.grid-item')].map(t => t._file.name).join(',');
            out.added = app.files.length === 7 && order === app.viewFiles().map(f => f.name).join(',');
            out.inPlace = app.files.find(f => f.name === 'd.jpg')._gridEl === kept && kept.isConnected;
            out.glow = app.files.find(f => f.name === 'c.jpg')._gridEl.classList.contains('is-new');
            // No message for them: they just appear (a scanner adds them one by one)
            await new Promise(r => setTimeout(r, 800));
            out.toast = ![...document.querySelectorAll('.toast')].some(t => /new photo/.test(t.textContent));
            Watch.showNew(['c.jpg', 'e.jpg'].map(n => app.files.find(f => f.name === n)));
            out.shown = ['c.jpg', 'e.jpg'].every(n => app.selection.has(app.files.find(f => f.name === n)));

            // A scanner writing a photo: first the start of it, then the
            // rest. It's added once it's whole, with a real thumbnail.
            const full = await makeRealJpeg(400, 300, { color: '#2a8' });
            const partFh = await dir.getFileHandle('g.jpg', { create: true });
            let w = await partFh.createWritable();
            await w.write(new Blob([full.slice(0, 300)]));
            await w.close();
            if (!Watch.observer) Watch.request({ full: true });
            await sleep(700);
            out.notYet = !app.files.some(f => f.name === 'g.jpg');
            w = await partFh.createWritable();
            await w.write(new Blob([full]));
            await w.close();
            if (!Watch.observer) Watch.request({ full: true });
            await until(() => app.files.some(f => f.name === 'g.jpg'), 6000);
            const g = app.files.find(f => f.name === 'g.jpg');
            out.wholeSize = !!g && g.size === full.length;
            await until(() => g && g.thumbnailUrl, 4000);
            out.thumb = await new Promise(res => {
                if (!g || !g.thumbnailUrl) return res(false);
                const im = new Image();
                im.onload = () => res(im.naturalWidth > 0);
                im.onerror = () => res(false);
                im.src = g.thumbnailUrl;
            });
            await dir.removeEntry('g.jpg');
            if (!Watch.observer) Watch.request({ full: true });
            await until(() => !app.files.some(f => f.name === 'g.jpg'));
            // Whole files are told apart from half-written ones
            const jpgDone = await Watch.complete(new File([full], 'x.jpg', { lastModified: Date.now() }));
            const jpgHalf = await Watch.complete(new File([full.slice(0, 500)], 'x.jpg', { lastModified: Date.now() }));
            const oldHalf = await Watch.complete(new File([full.slice(0, 500)], 'x.jpg', { lastModified: Date.now() - 60000 }));
            out.complete = jpgDone && !jpgHalf && oldHalf;

            // Removed outside jEditor: gone from the grid
            await dir.removeEntry('h.jpg');
            if (!Watch.observer) Watch.request({ full: true });
            await until(() => !app.files.some(f => f.name === 'h.jpg'));
            out.removed = !app.files.some(f => f.name === 'h.jpg') && app.files.length === 6;

            // A new folder with a photo in it
            const extra = await dir.getDirectoryHandle('Reception', { create: true });
            await put(extra, 'r1.jpg', bytes);
            if (!Watch.observer) Watch.request({ full: true });
            await until(() => app.files.some(f => f.relPath === 'Reception/r1.jpg'));
            out.newFolder = Folders.map.has('Reception') && app.files.some(f => f.relPath === 'Reception/r1.jpg');

            // Edited in another program: R notices (in the background)
            const b = app.files.find(f => f.name === 'b.jpg');
            const before = b.size;
            await put(dir, 'b.jpg', await makeRealJpeg(300, 200, { color: '#39c' }));
            await app.refreshFolder();
            await until(() => b.size !== before);
            out.edited = b.size !== before;

            // R while the project is still opening waits for it (the load
            // reads every photo); pressed several times in a row, each new
            // photo comes in once
            await put(dir, 'r2.jpg', bytes);
            await put(dir, 'r3.jpg', bytes);
            app.isLoading = true;
            await app.refreshFolder();
            app.isLoading = false;
            out.waitedForLoad = !app.files.some(f => f.relPath === 'r2.jpg') && /Still opening/.test([...document.querySelectorAll('.toast')].map(t => t.textContent).join(' '));
            const presses = [];
            for (let i = 0; i < 4; i++) presses.push(app.refreshFolder());
            await Promise.all(presses);
            await sleep(400);
            await app.refreshFolder();
            out.noDoubles = ['r2.jpg', 'r3.jpg'].every(n => app.files.filter(f => f.relPath === n).length === 1)
                && new Set(app.files.map(f => f.relPath)).size === app.files.length
                && app.elements.gridView.querySelectorAll('.grid-item').length === app.viewFiles().length;
            // (gone again, for the counts below)
            await dir.removeEntry('r2.jpg');
            await dir.removeEntry('r3.jpg');
            await app.refreshFolder();
            await until(() => !app.files.some(f => /^r[23]\.jpg$/.test(f.relPath)));

            // Nothing changed: up to date, quickly
            const t0 = performance.now();
            await app.refreshFolder();
            out.rescanMs = Math.round(performance.now() - t0);
            out.upToDate = [...document.querySelectorAll('.toast')].some(t => /up to date/.test(t.textContent));

            // jEditor's own rename and trash aren't mistaken for outside changes
            const d = app.files.find(f => f.name === 'd.jpg');
            await app.renameFile(d, 'd2.jpg');
            await app.moveToTrash([app.files.find(f => f.name === 'f.jpg')]);
            await sleep(900);
            await app.refreshFolder();
            out.ownOps = app.files.length === 6 && app.files.includes(d) && d.name === 'd2.jpg' &&
                !app.files.some(f => f.name === 'f.jpg') && !app.files.some(f => f.name === 'd.jpg');

            // Switched off: no watching
            app.uiPrefs.autoCheck = false;
            Watch.start();
            out.off = !Watch.observer && !Watch._pollTimer;

            // Deleting a photo that's already gone (deleted in File Explorer
            // before jEditor noticed): it just leaves the grid
            await put(dir, 'x1.jpg', bytes);
            await app.refreshFolder();
            const x1 = app.files.find(f => f.name === 'x1.jpg');
            await dir.removeEntry('x1.jpg');
            await app.moveToTrash([x1]);
            const toasts = () => [...document.querySelectorAll('.toast')].map(t => t.textContent);
            out.goneDelete = !app.files.includes(x1) && toasts().some(t => /already deleted elsewhere/.test(t)) &&
                !toasts().some(t => /Couldn't delete/.test(t));

            // One file that never finishes deleting doesn't hold up the rest
            await put(dir, 'x2.jpg', bytes);
            await put(dir, 'x3.jpg', bytes);
            await app.refreshFolder();
            const x2 = app.files.find(f => f.name === 'x2.jpg'), x3 = app.files.find(f => f.name === 'x3.jpg');
            const realTrashOne = app.trashOne;
            app.trashOne = function (f, ...rest) { return f === x2 ? new Promise(() => { }) : realTrashOne.call(this, f, ...rest); };
            app.TRASH_TIMEOUT_MS = 300;
            const started = Date.now();
            await app.moveToTrash([x2, x3]);
            app.trashOne = realTrashOne;
            app.TRASH_TIMEOUT_MS = 30000;
            out.hungDelete = Date.now() - started < 3000 && !app.files.includes(x3) && app.files.includes(x2) &&
                !(app._tasks && app._tasks.has('trash'));

            // An edit of ours that never ends stops holding up folder checks
            app.uiPrefs.autoCheck = true;
            Watch.start();
            await until(() => Watch.observer || Watch._pollTimer);
            const stuck = { hang: () => new Promise(() => { }) };
            Watch.guard(stuck, ['hang']);
            Watch.STALE_OP_MS = 400;
            stuck.hang();
            await dir.removeEntry('x2.jpg');
            Watch.request({ full: true });
            await until(() => !app.files.includes(x2), 5000);
            out.staleOp = !app.files.includes(x2);
            Watch.STALE_OP_MS = 90000;
            return out;
        });
        console.log(`  info  watching with: ${r.watching}; rescan of an unchanged order: ${r.rescanMs} ms`);
        check('watch: new photos slot into the grid in sort order', r.added, JSON.stringify(r));
        check('watch: existing tiles aren\'t rebuilt; new ones glow', r.inPlace && r.glow);
        check('watch: no message for new photos; showing them selects them', r.toast && r.shown);
        check('watch: a photo still being written waits, then comes in whole with a real thumbnail', r.notYet && r.wholeSize && r.thumb && r.complete, JSON.stringify(r));
        check('watch: photos removed outside jEditor go', r.removed);
        check('watch: a new folder and its photos show up', r.newFolder);
        check('rescan: photos edited elsewhere are picked up', r.edited);
        check('rescan: R while the project is still opening waits for it, saying so; pressed several times, each new photo comes in once', r.waitedForLoad && r.noDoubles, JSON.stringify([r.waitedForLoad, r.noDoubles]));
        check('rescan: an unchanged order is up to date', r.upToDate && r.rescanMs < 2000, String(r.rescanMs));
        check('watch: jEditor\'s own rename and trash aren\'t seen as outside changes', r.ownOps);
        check('watch: can be switched off', r.off);
        check('delete: a photo already deleted elsewhere just leaves the grid', r.goneDelete, JSON.stringify(r));
        check('delete: one file that never finishes doesn\'t hold up the rest', r.hungDelete, JSON.stringify(r));
        check('watch: an edit that never ends stops holding up folder checks', r.staleOp, JSON.stringify(r));
        check('watch suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- Exported into the project: its photos, and they stay ----
    // (the owner, 2.0.0: "if u export photos into the same folder or a
    // folder inside the project they should show up and they do for a
    // second but are removed")
    console.log('export into the project');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, ms = 5000) => { const t0 = Date.now(); while (!fn() && Date.now() - t0 < ms) await sleep(30); return fn(); };
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('exportorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('exportorder', { create: true });
            const bytes = await makeRealJpeg(240, 160);
            for (const n of ['a.jpg', 'b.jpg']) {
                const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            const sub = await dir.getDirectoryHandle('Sub', { create: true });
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            await until(() => app.files.length === 2);
            const paths = () => app.files.map(f => f.relPath || f.name).sort().join(',');
            // Every photo in the project, through the window, to where it says
            const exportTo = async (set) => {
                Export.open({ tab: 'copies' });
                await sleep(100);
                set();
                Export.which = 'all';
                Export.ready = true;
                await Export.go();
            };
            // Seen at once, and still there a few seconds later (not just for a moment)
            const stays = async (want) => {
                await until(() => want.every(p => app.files.some(f => f.relPath === p)));
                const seen = want.every(p => app.files.some(f => f.relPath === p));
                await sleep(2500);
                return seen && want.every(p => app.files.some(f => f.relPath === p));
            };
            // 1. In this project, as it starts (not left out)
            out.notLeftOut = !Export.leaveOut;
            await exportTo(() => { Export.where = 'project'; Export.folder = 'Mine'; });
            out.project = await stays(['Mine/a.jpg', 'Mine/b.jpg']);
            // 2. The project's own folder, chosen: only its own photos copied, not the copies in it
            await exportTo(() => { Export.chosen = { handle: dir, label: 'exportorder' }; Export.where = 'chosen'; Export.folder = 'Again'; });
            out.same = await stays(['Again/a.jpg', 'Again/b.jpg']);
            // 3. A folder inside it, chosen
            await exportTo(() => { Export.chosen = { handle: sub, label: 'Sub' }; Export.where = 'chosen'; Export.folder = 'Deep'; });
            out.sub = await stays(['Sub/Deep/a.jpg', 'Sub/Deep/b.jpg']);
            // Only the project's own two each time: nothing numbered, no copies of copies
            out.noCopiesOfCopies = !/\(\d+\)|Again\/Mine|Deep\/Again/.test(paths()) && app.files.length === 8;
            // 4. A folder left out before, exported into again from inside: listed again
            Export.setLeftOut('Old', true);
            const old = await sub.getDirectoryHandle('Old', { create: true });
            await exportTo(() => { Export.chosen = { handle: old, label: 'Old' }; Export.where = 'chosen'; Export.folder = 'In'; });
            out.leftOutBefore = await stays(['Sub/Old/In/a.jpg']) && !Export.isLeftOut('Old');
            const all = paths();
            // Rescan: all still there
            await app.refreshFolder();
            await sleep(800);
            out.rescan = paths() === all;
            // Opened again: all there, counted, each with its own thumbnail
            await app.browseFolder();
            await until(() => app.files.length === all.split(',').length);
            await sleep(1500);
            out.reopened = paths() === all;
            const copy = app.files.find(f => f.relPath === 'Sub/Deep/a.jpg');
            await until(() => copy && copy.thumbnailUrl, 5000);
            out.thumb = !!(copy && copy.thumbnailUrl && copy._gridEl && copy._gridEl.isConnected);
            // Left out on purpose (the menu): Rescan doesn't list them
            await exportTo(() => { Export.where = 'project'; Export.leaveOut = true; Export.folder = 'Hidden'; });
            await app.refreshFolder();
            await sleep(800);
            out.leftOutOnPurpose = Watch.skipDir('Hidden') && !app.files.some(f => (f.relPath || '').startsWith('Hidden/'));
            Export.setLeftOut('Hidden', false);
            out.paths = paths();
            return out;
        });
        check('export into the project: listed in it to start with (not left out), and the copies stay', r.notLeftOut && r.project, JSON.stringify(r));
        check('... into the project\'s own folder, chosen: they stay', r.same, JSON.stringify(r));
        check('... into a folder inside it: they stay', r.sub, JSON.stringify(r));
        check('... the copies already there aren\'t copied again', r.noCopiesOfCopies, r.paths);
        check('... a folder left out before is listed again once exported into', r.leftOutBefore, JSON.stringify(r));
        check('... still there after Rescan, and after opening the project again, with thumbnails', r.rescan && r.reopened && r.thumb, JSON.stringify(r));
        check('... and Leave them out of the project still leaves them out', r.leftOutOnPurpose, JSON.stringify(r));
        check('export into the project: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- Show on thumbnails: flags, edited, unsaved, each hidden on its own ----
    // (the owner, 2.0.0: "also add the ability to hide flags in the grid like edited")
    console.log('show on thumbnails');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const open = async () => page.evaluate(async () => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            const dir = await opfs.getDirectoryHandle('marksorder', { create: true });
            const bytes = await makeRealJpeg(240, 160);
            for (const n of ['a.jpg', 'b.jpg', 'c.jpg']) {
                if (await dir.getFileHandle(n).then(() => true, () => false)) continue;
                const w = await (await dir.getFileHandle(n, { create: true })).createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            keepEdits(true); // (edits kept in jEditor: the unsaved ones counted, their dots amber)
            await app.browseFolder();
            app.setView('grid');
            for (let i = 0; i < 100 && app.files.length < 3; i++) await sleep(30);
        });
        await open();
        const r = await page.evaluate(async () => {
            const out = {};
            const frame = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const f = (n) => app.files.find(x => x.name === n);
            const turn = { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } };
            Flags.apply('star', [f('a.jpg')]);
            Edits.set([{ file: f('b.jpg'), edit: turn }, { file: f('c.jpg'), edit: { ...turn, q: 2 } }], 'turn');
            Unsaved.exported([f('c.jpg')], 'a folder'); // c: edited, saved; b: edited, unsaved
            await frame();
            const shows = (el) => !!el && getComputedStyle(el).display !== 'none';
            const look = () => {
                const flag = f('a.jpg')._gridEl.querySelector('.tile-flags');
                const unsaved = f('b.jpg')._gridEl.querySelector('.tile-edit'), edited = f('c.jpg')._gridEl.querySelector('.tile-edit');
                return { flag: shows(flag), edited: shows(edited), unsaved: shows(unsaved),
                    amber: shows(unsaved) && getComputedStyle(unsaved).backgroundColor !== getComputedStyle(edited).backgroundColor };
            };
            out.start = look();
            // View → Show on thumbnails: each ticked, each its own
            const rows = MenuBar.items('View').find(it => it.label === 'Show on thumbnails');
            out.menu = rows && rows.enabled && rows.items.map(it => it.label + (it.checked ? '*' : '')).join();
            rows.items.find(it => it.label === 'Flags').run();
            await frame();
            out.noFlags = look();
            // Hidden, flags still work: the filter finds the starred one
            out.stillFlagged = Flags.has(f('a.jpg'), 'star') && app.files.filter(x => Flags.has(x, 'star')).length === 1;
            app.setThumbMark('edited', false);
            await frame();
            out.noEdited = look();
            app.setThumbMark('unsaved', false);
            await frame();
            out.none = look();
            app.setThumbMark('edited', true);
            await frame();
            out.editedNotUnsaved = look();
            out.menuAfter = MenuBar.items('View').find(it => it.label === 'Show on thumbnails').items.map(it => it.label + (it.checked ? '*' : '')).join();
            // Settings → Toolbar & keys has the same switches
            app.toggleCustomizePanel(true);
            out.settings = ['flags', 'edited', 'unsaved'].map(k => document.getElementById('cust-mark-' + k).checked).join();
            document.getElementById('cust-mark-flags').click();
            out.settingsFlag = app.uiPrefs.thumbMarks.flags === true;
            app.toggleCustomizePanel(false);
            return out;
        });
        // Remembered: the same after the page is opened again
        await page.reload({ waitUntil: 'networkidle' });
        await page.evaluate(PAGE_HELPERS);
        await open();
        const again = await page.evaluate(async () => {
            await new Promise(res => setTimeout(res, 300));
            return { prefs: app.uiPrefs.thumbMarks, classes: ['flags', 'edited', 'unsaved'].map(k => document.documentElement.classList.contains('no-mark-' + k)).join() };
        });
        check('thumbnails: flags, the edited dot and the amber unsaved one all show to start with', r.start.flag && r.start.edited && r.start.unsaved && r.start.amber, JSON.stringify(r.start));
        check('thumbnails: View → Show on thumbnails has Flags, Edited and Unsaved, ticked', r.menu === 'Flags*,Edited*,Unsaved*', r.menu);
        check('... Flags off: no flags on the thumbnails, the dots still there, and flags still work', !r.noFlags.flag && r.noFlags.edited && r.noFlags.unsaved && r.stillFlagged, JSON.stringify(r));
        check('... Edited off: the edited dot gone, the unsaved one kept; both off: no dots', !r.noEdited.edited && r.noEdited.unsaved && !r.none.edited && !r.none.unsaved, JSON.stringify(r));
        check('... Unsaved off (Edited on): an unsaved edit has the plain dot, not the amber one', r.editedNotUnsaved.edited && r.editedNotUnsaved.unsaved && !r.editedNotUnsaved.amber && r.menuAfter === 'Flags,Edited*,Unsaved', JSON.stringify(r));
        check('... Settings → Toolbar & keys has the same switches', r.settings === 'false,true,false' && r.settingsFlag, JSON.stringify(r));
        check('... remembered', again.prefs.flags === true && again.prefs.edited === true && again.prefs.unsaved === false && again.classes === 'false,false,true', JSON.stringify(again));
        check('show on thumbnails: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7r. Flags and search ----
    console.log('flags and search');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const key = (k, opts = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...opts }));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('flagorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('flagorder', { create: true });
            const bytes = await makeRealJpeg(200, 140);
            const put = async (d, name) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable();
                await w.write(new Blob([bytes], { type: 'image/jpeg' }));
                await w.close();
            };
            for (let i = 1; i <= 6; i++) await put(dir, `IMG_000${i}.jpg`);
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            await put(sub, 'vows.jpg');
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            const f = (n) => app.files.find(x => x.name === n);
            const sel = (...names) => { app.selection = new Set(names.map(f)); app.updateSelectionUI(); };

            sel('IMG_0001.jpg', 'IMG_0002.jpg');
            key('p');
            // Needs rescan is Shift+X since 2.0 (X rejects)
            sel('IMG_0002.jpg', 'vows.jpg');
            key('X', { shiftKey: true });
            sel('IMG_0003.jpg');
            key('3');
            // X rejects (the tile dims); P on it picks it, and the reject goes
            sel('IMG_0005.jpg');
            key('x');
            out.rejected = Flags.has(f('IMG_0005.jpg'), 'reject') && f('IMG_0005.jpg')._gridEl.classList.contains('rejected') && !!f('IMG_0005.jpg')._gridEl.querySelector('.tf-reject');
            key('p');
            out.pickNotReject = Flags.has(f('IMG_0005.jpg'), 'star') && !Flags.has(f('IMG_0005.jpg'), 'reject') && !f('IMG_0005.jpg')._gridEl.classList.contains('rejected');
            key('u');
            out.cleared5 = !Flags.any(f('IMG_0005.jpg'));
            out.flags = Flags.has(f('IMG_0001.jpg'), 'star') && Flags.has(f('IMG_0002.jpg'), 'star') && Flags.has(f('IMG_0002.jpg'), 'rescan') &&
                Flags.has(f('vows.jpg'), 'rescan') && Flags.has(f('IMG_0003.jpg'), 'green');
            out.badges = !!f('IMG_0002.jpg')._gridEl.querySelector('.tile-flags .tf-star') && !!f('IMG_0002.jpg')._gridEl.querySelector('.tf-rescan');
            // P again on the same photos takes the star off; Ctrl+Z puts it back
            sel('IMG_0001.jpg');
            key('p');
            out.toggled = !Flags.has(f('IMG_0001.jpg'), 'star');
            key('z', { ctrlKey: true });
            await sleep(50);
            out.undone = Flags.has(f('IMG_0001.jpg'), 'star');
            // 3 again takes the green label off
            sel('IMG_0003.jpg');
            key('4');
            out.colourSwap = Flags.has(f('IMG_0003.jpg'), 'blue') && !Flags.has(f('IMG_0003.jpg'), 'green');

            // Saved with the order
            await sleep(700);
            const read = async () => JSON.parse(await (await (await (await dir.getDirectoryHandle('.jeditor')).getFileHandle('flags.json')).getFile()).text()).flags;
            const saved = await read();
            out.saved = saved['IMG_0002.jpg'] && saved['IMG_0002.jpg'].star && saved['Ceremony/vows.jpg'].rescan && saved['IMG_0003.jpg'].color === 'blue';

            // A rename carries the flags; they're saved under the new name
            await app.renameFile(f('IMG_0001.jpg'), 'Smith_01.jpg');
            await sleep(700);
            const afterRename = await read();
            out.renamed = !!(afterRename['Smith_01.jpg'] && afterRename['Smith_01.jpg'].star && !afterRename['IMG_0001.jpg']);

            // Opened again: flags come back
            await app.openDirectory(dir);
            await sleep(200);
            out.reloaded = Flags.has(f('Smith_01.jpg'), 'star') && Flags.has(f('vows.jpg'), 'rescan');
            app.setView('grid');

            // The filter: only flagged photos; Ctrl+A selects just those
            Flags.setFilter('star');
            out.filter = app.viewFiles().map(x => x.name).sort().join(',');
            key('a', { ctrlKey: true });
            out.selectAll = app.selection.size === 2;
            out.chip = !document.getElementById('fb-filter-chip').classList.contains('hidden');
            out.list = [...document.querySelectorAll('#flag-list [data-flag-filter]')].map(r => r.dataset.flagFilter).join(',');
            Flags.setFilter(null);

            // Search: words in the name or folder, and is: for flags
            Flags.setQuery('ceremony');
            out.searchFolder = app.viewFiles().map(x => x.name).join(',');
            Flags.setQuery('img 000');
            out.searchWords = app.viewFiles().length;
            Flags.setQuery('is:rescan');
            out.searchFlag = app.viewFiles().map(x => x.name).sort().join(',');
            Flags.setQuery('nothing-like-this');
            out.noMatch = app.viewFiles().length === 0 && app.elements.gridView.classList.contains('grid-no-match');
            // Its Clear search button shows everything again
            const clearBtn = app.elements.gridView.querySelector('.grid-empty-box .btn');
            out.clearLabel = clearBtn && clearBtn.textContent;
            if (clearBtn) clearBtn.click();
            out.cleared = app.viewFiles().length === 7 && !Flags.query && !app.elements.gridView.classList.contains('grid-no-match');
            // Ctrl+F opens Find anything (the folder pill's search box is gone)
            key('f', { ctrlKey: true });
            out.focus = Palette.isOpen() && !document.getElementById('fb-search');
            Palette.close();

            // The rescan list
            out.listText = Flags.listText(app.files.filter(x => Flags.has(x, 'rescan')), 'rescan');

            // Clean Up removes the flags too
            UI.confirm = async () => true;
            await app.cleanUpFolder();
            out.cleanedUp = !app.files.some(x => x._flags);
            return out;
        });
        check('flags: P, Shift+X and 1–5 set pick, rescan and color on the selection', r.flags && r.badges, JSON.stringify(r));
        check('flags: X rejects and dims the tile; P picks it instead; U clears', r.rejected && r.pickNotReject && r.cleared5, JSON.stringify([r.rejected, r.pickNotReject, r.cleared5]));
        check('flags: P again unstars; Ctrl+Z undoes; a new color replaces the old', r.toggled && r.undone && r.colourSwap);
        check('flags: saved in .jeditor/flags.json, keyed by path', r.saved);
        check('flags: a rename carries them; saved under the new name', r.renamed);
        check('flags: come back when the order is opened again', r.reloaded);
        check('flags: filter shows only those photos, Ctrl+A selects just them', r.filter === 'IMG_0002.jpg,Smith_01.jpg' && r.selectAll && r.chip, r.filter);
        check('flags: the folder list has a Flags section with counts', r.list.startsWith('star,rescan,blue') && r.list.endsWith('none'), r.list);
        check('search: by folder, by words, by is:flag; no match says so, and its Clear search button shows everything', r.searchFolder === 'vows.jpg' && r.searchWords === 5 && r.searchFlag === 'IMG_0002.jpg,vows.jpg' && r.noMatch && r.cleared,
            `${r.searchFolder} / ${r.searchWords} / ${r.searchFlag}`);
        check('search: Ctrl+F opens Find anything', r.focus);
        check('flags: rescan list names each photo with its folder', /Needs rescan \(2\)/.test(r.listText) && r.listText.includes('Ceremony/vows.jpg'), r.listText);
        check('flags: Clean Up Folder removes them', r.cleanedUp);
        check('flags suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s. Batch Auto crop ----
    console.log('batch auto crop');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('cropbatch', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('cropbatch', { create: true });
            // Two scans with a tilted print on a light bed, one plain photo
            const scan = async (color, tilt) => {
                const c = document.createElement('canvas');
                c.width = 900; c.height = 700;
                const g = c.getContext('2d');
                g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, 900, 700);
                g.save(); g.translate(450, 350); g.rotate(tilt * Math.PI / 180);
                g.fillStyle = color; g.fillRect(-280, -200, 560, 400);
                g.restore();
                return new Blob([await (await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92))).arrayBuffer()], { type: 'image/jpeg' });
            };
            const files = { 'scan1.jpg': await scan('#2a6', 3), 'scan2.jpg': await scan('#a33', -2), 'plain.jpg': new Blob([await makeRealJpeg(400, 300)], { type: 'image/jpeg' }) };
            const originals = {};
            for (const [n, b] of Object.entries(files)) {
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(b); await w.close();
                originals[n] = new Uint8Array(await b.arrayBuffer());
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            app.selection = new Set(app.files);
            app.updateSelectionUI();
            // Auto crop is an experiment, off to start with: nowhere to be
            // seen, and Shift+A does nothing
            const hidden = (id) => document.getElementById(id).closest('.exp-off') !== null;
            const shows = () => ({
                bar: !hidden('btn-auto-crop'),
                editor: !hidden('crop-auto') && !hidden('crop-auto-each'),
                settings: !document.querySelector('[data-page="autocrop"][role="tab"]').classList.contains('exp-off'),
                scan: !hidden('scan-autocrop'),
                menu: app.buildContextItems({ _file: app.files[0] }, false).some(it => /^Auto crop/.test(it[0] || '')),
                themeMenu: Themes.menuItems('Picture', { all: true }).some(it => it[0] === 'Auto crop'),
                shortcut: app.actionOn('edit.autoCrop') && app.actionOn('crop.auto'),
                listed: (app.renderShortcutsPanel(), /Auto crop the selection/.test(document.getElementById('shortcuts-list').textContent))
            });
            out.expDefault = Experiments.on('auto-crop');
            out.offShows = shows();
            out.findStays = !hidden('scan-pv-find'); // the owner's exception: Find prints stays
            const offBytes = (await (await dir.getFileHandle('scan1.jpg')).getFile()).size;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', shiftKey: true, bubbles: true }));
            await new Promise(res => setTimeout(res, 300));
            out.offNothing = !app._autoCropping && !(app._undoStack || []).some(e => e.type === 'auto-crop') &&
                (await (await dir.getFileHandle('scan1.jpg')).getFile()).size === offBytes && CropEditor.autoEach() === false;
            Experiments.set('auto-crop', true);
            app.selection = new Set(app.files);
            out.onShows = shows();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', shiftKey: true, bubbles: true }));
            for (let i = 0; i < 200 && (app._autoCropping || !app._undoStack || !app._undoStack.some(e => e.type === 'auto-crop')); i++) await new Promise(res => setTimeout(res, 50));
            const dims = async (n) => {
                const bmp = await createImageBitmap(await (await dir.getFileHandle(n)).getFile());
                const d = [bmp.width, bmp.height]; bmp.close(); return d;
            };
            out.scan1 = await dims('scan1.jpg');
            out.scan2 = await dims('scan2.jpg');
            out.plain = await dims('plain.jpg');
            out.toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /Auto-cropped/.test(t)) || '';
            const backups = await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('originals');
            out.backups = 0;
            for await (const e of backups.values()) out.backups++;
            // One Ctrl+Z puts both back, byte for byte
            await app.undo();
            const same = async (n) => {
                const now = new Uint8Array(await (await (await dir.getFileHandle(n)).getFile()).arrayBuffer());
                return now.length === originals[n].length && now.every((v, i) => v === originals[n][i]);
            };
            out.restored = await same('scan1.jpg') && await same('scan2.jpg');
            // (its own copies gone; the photos as cropped kept for Redo instead)
            out.backupsAfter = 0;
            out.redoCopies = 0;
            for await (const e of backups.values()) { if (/-redo-/.test(e.name)) out.redoCopies++; else out.backupsAfter++; }

            // Auto crop's test set (crop-log.js): a photo batch Auto crop
            // cropped, then fixed in the editor, is a test scan of the
            // original, with the crop put back onto it
            await opfs.removeEntry(CropLog.DIR, { recursive: true }).catch(() => { });
            {
                const b = await scan('#36c', 1.5);
                const fh = await dir.getFileHandle('scan3.jpg', { create: true });
                const w = await fh.createWritable(); await w.write(b); await w.close();
                originals['scan3.jpg'] = new Uint8Array(await b.arrayBuffer());
            }
            await app.browseFolder();
            app.setView('grid');
            app.selection = new Set(app.files);
            app.updateSelectionUI();
            const runs = (app._undoStack || []).length;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', shiftKey: true, bubbles: true }));
            for (let i = 0; i < 200 && (app._autoCropping || (app._undoStack || []).length === runs); i++) await new Promise(res => setTimeout(res, 50));
            app.selection.clear();
            const f = (n) => app.files.find(x => x.name === n);
            const ed = CropEditor;
            const edit = async (n, act) => {
                app.currentFile = f(n);
                app.setView('single');
                await app.enterCrop();
                for (let i = 0; i < 100 && !ed.ready; i++) await new Promise(res => setTimeout(res, 20));
                await act();
            };
            const inset = (k) => { const r = ed.rect; ed.setRect({ x0: r.x0 + k, y0: r.y0 + k, x1: r.x1 - k, y1: r.y1 - k }); };
            // Fixed: 20 px in on every side
            await edit('scan1.jpg', () => inset(20));
            out.fixedSize = [ed.outputRect().w, ed.outputRect().h];
            await app.saveCrop();
            // Saved as it was (Save, nothing changed); and a photo batch Auto
            // crop left alone, saved as it is: not a test
            await edit('scan2.jpg', () => { });
            await app.saveCrop();
            await edit('plain.jpg', () => { });
            await app.saveCrop();
            await CropLog._queue;
            // Fixed before this was kept: a log line only, as it used to be;
            // Recover makes it a test scan
            await edit('scan3.jpg', () => inset(30));
            const legacy = CropLog.entry(app, ed, f('scan3.jpg'));
            CropLog.setEnabled(false);
            await app.saveCrop();
            CropLog.setEnabled(true);
            await CropLog.write(legacy);
            await CropLog.recover();
            const log = await opfs.getDirectoryHandle(CropLog.DIR);
            const names = [];
            for await (const [n] of log.entries()) names.push(n);
            out.logNames = names.sort();
            const read = async (n) => (await (await log.getFileHandle(n)).getFile());
            const label = async (re) => { const n = names.find(x => re.test(x) && x.endsWith('.json')); return n ? JSON.parse(await (await read(n)).text()) : null; };
            const kept = async (re) => { const n = names.find(x => re.test(x) && !x.endsWith('.json')); return n ? new Uint8Array(await (await read(n)).arrayBuffer()) : null; };
            const sameBytes = (a, b) => !!a && a.length === b.length && a.every((v, i) => v === b[i]);
            out.l1 = await label(/scan1\.jpg/);
            out.l2 = await label(/scan2\.jpg/);
            out.l3 = await label(/scan3\.jpg/);
            out.scans = sameBytes(await kept(/scan1\.jpg/), originals['scan1.jpg']) && sameBytes(await kept(/scan2\.jpg/), originals['scan2.jpg']) && sameBytes(await kept(/scan3\.jpg/), originals['scan3.jpg']);
            await CropLog.refresh();
            out.count = document.getElementById('crop-log-count').textContent;
            out.lines = (await (await read('log.jsonl')).text()).trim().split('\n').map(l => JSON.parse(l)).map(l => `${l.file}:${l.result}${l.recovered ? ':recovered' : ''}`);
            return out;
        });
        const inside = (d) => d[0] < 900 && d[1] < 700 && d[0] > 450 && d[1] > 300;
        check('auto crop: each scan is cropped to its print', inside(r.scan1) && inside(r.scan2), `${r.scan1} / ${r.scan2}`);
        check('auto crop: a photo with no print edge is left alone', r.plain.join('x') === '400x300', r.plain.join('x'));
        check('auto crop experiment: off to start with', r.expDefault === false);
        check('auto crop experiment off: hidden everywhere (bar, editor, settings, scan, menus, shortcuts)', Object.values(r.offShows).every(v => v === false), JSON.stringify(r.offShows));
        check('auto crop experiment off: Shift+A does nothing', r.offNothing);
        check('auto crop experiment off: Find prints stays in the scan window', r.findStays);
        check('auto crop experiment on: all back', Object.values(r.onShows).every(v => v === true), JSON.stringify(r.onShows));
        check('auto crop: says what it did, with Undo', /Auto-cropped 2 photos — no print found on 1/.test(r.toast), r.toast);
        check('auto crop: originals kept in .jeditor/originals; one Ctrl+Z restores every byte (and keeps the cropped ones to redo)', r.backups === 2 && r.restored && r.backupsAfter === 0 && r.redoCopies === 2, JSON.stringify(r));
        {
            // scan1's print: 560 × 400 at (450, 350), turned 3°; the fix took
            // 20 px off each side of Auto's crop
            const L = r.l1 || {}, q = (L.saved && L.saved.crop) || [];
            const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
            const mid = q.length === 4 ? [(q[0][0] + q[2][0]) / 2, (q[0][1] + q[2][1]) / 2] : [0, 0];
            const turn = q.length === 4 ? Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) * 180 / Math.PI : 0;
            const fs = r.fixedSize || [];
            check('test set: a batch Auto crop fixed in the editor is kept as corrected, on the original scan', L.result === 'corrected' && L.batch === true && L.W === 900 && L.H === 700 && L.auto && L.auto.found, JSON.stringify(L));
            check('test set: its crop is put back onto the scan: where it was, the size saved, turned with the print',
                Math.abs(mid[0] - 450) < 4 && Math.abs(mid[1] - 350) < 4 && Math.abs(len(q[0], q[1]) - fs[0]) < 1.5 && Math.abs(len(q[1], q[2]) - fs[1]) < 1.5 && Math.abs(turn - 3) < 0.3 && L.diff > 25 && L.diff < 32,
                JSON.stringify({ mid, turn, sides: q.length === 4 && [len(q[0], q[1]), len(q[1], q[2])], fs, diff: L.diff }));
            check('test set: a batch Auto crop saved as it was is kept as accepted', r.l2 && r.l2.result === 'accepted' && r.l2.batch && r.l2.W === 900, JSON.stringify(r.l2));
            check('test set: Recover turns a crop fixed before this into a test scan, from the originals', r.l3 && r.l3.result === 'corrected' && r.l3.batch && r.l3.recovered && r.l3.W === 900, JSON.stringify(r.l3));
            check('test set: the scans kept are the originals, byte for byte', r.scans && /^3 scans kept/.test(r.count), (r.logNames || []).join() + ' ' + r.count);
            check('test set: the log has each, the recovered one in place; a photo batch Auto crop left alone isn\'t a test',
                (r.lines || []).join() === 'scan1.jpg:corrected,scan2.jpg:accepted,scan3.jpg:corrected:recovered', (r.lines || []).join());
        }
        check('auto crop suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s0. The photo finder (photo-find.js) ----
    console.log('photo finder');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(PHOTO_SCENES);
        const r = await page.evaluate(() => {
            const S = Scenes, out = {};
            const lid = '#ecebe6';
            const all = (name, bed, prints, opts, W = 1000, H = 1200) => {
                const c = S.draw(W, H, bed, prints, opts);
                const found = PhotoFind.all(c, W, H);
                out[name] = { n: found.length, err: Math.max(...prints.map(p => Math.min(...found.map(f => S.err(f.corners, p)), 999))) };
            };
            all('three', lid, [{ x: 300, y: 260, w: 360, h: 240, angle: 3 }, { x: 800, y: 300, w: 240, h: 360, angle: -5 }, { x: 420, y: 800, w: 420, h: 300, angle: 0, kind: 'dark' }], { gradient: 0.12, noise: 6, dust: true });
            all('whiteBorder', '#f7f7f5', [{ x: 500, y: 450, w: 400, h: 300, angle: -1.5, border: 18, borderColor: '#ffffff' }], { noise: 4 });
            all('darkOnBlack', '#0a0a0a', [{ x: 500, y: 500, w: 380, h: 280, angle: 4, kind: 'dark' }], { noise: 6 });
            all('touching', lid, [{ x: 330, y: 400, w: 300, h: 220, angle: 0 }, { x: 631, y: 400, w: 300, h: 220, angle: 0 }], { noise: 5 });
            all('six', lid, [0, 1, 2, 3, 4, 5].map(i => ({ x: 200 + (i % 2) * 450, y: 180 + Math.floor(i / 2) * 380, w: 360, h: 250, angle: (i - 2.5) * 1.6 })), { noise: 6, dust: true });
            all('shaded', lid, [{ x: 400, y: 450, w: 400, h: 300, angle: -2 }, { x: 600, y: 950, w: 300, h: 200, angle: 1 }], { gradient: 0.35, noise: 6 });
            all('panorama', lid, [{ x: 500, y: 400, w: 900, h: 280, angle: 1 }], { noise: 5 });
            const feeder = (g, W, H) => { g.fillStyle = '#fbfbfb'; g.fillRect(0, 0, W, H); g.fillStyle = '#b4c3d2'; g.fillRect(0, 0, W, 580); };
            const fp = { x: 450, y: 285, w: 380, h: 560, angle: 1.5 };
            const f = PhotoFind.single(S.draw(850, 1400, feeder, [fp], { noise: 8 }), 850, 1400, { feeder: true });
            out.feeder = f ? S.err(f.corners, fp) : 999;
            const sky = S.draw(900, 600, '#888', [{ x: 450, y: 300, w: 900, h: 600, angle: 0, kind: 'sky' }], {});
            const plain = S.draw(900, 600, '#888', [{ x: 450, y: 300, w: 900, h: 600, angle: 0 }], {});
            out.notScans = !PhotoFind.single(sky, 900, 600, { strict: true }) && !PhotoFind.single(plain, 900, 600, { strict: true });
            // The map-to-boxes finder, fitted at full detail (crop-boxes.js)
            const bp = { x: 1350, y: 1560, w: 1500, h: 1080, angle: 2.3 };
            const bf = CropAuto.find(S.draw(2700, 3300, lid, [bp], { noise: 6, dust: true }), 2700, 3300, { scan: true, boxes: true });
            out.boxes = bf ? S.err(bf.corners, bp) : 999;
            out.boxesNotScans = !CropBoxes.single(sky, 900, 600, { strict: true }) && !CropBoxes.single(plain, 900, 600, { strict: true });
            return out;
        });
        const ok = (k, n, e) => r[k] && r[k].n === n && r[k].err <= e;
        check('finder: prints on a shaded, dusty lid, tilted, a dark one too', ok('three', 3, 4) && ok('shaded', 2, 4) && ok('darkOnBlack', 1, 5), JSON.stringify([r.three, r.shaded, r.darkOnBlack]));
        check('finder: a white-bordered print on a white lid, border and all', ok('whiteBorder', 1, 6), JSON.stringify(r.whiteBorder));
        check('finder: prints laid touching are told apart; a panorama stays whole', ok('touching', 2, 4) && ok('panorama', 1, 4), JSON.stringify([r.touching, r.panorama]));
        check('finder: six prints at once', ok('six', 6, 4), JSON.stringify(r.six));
        check('finder: a feeder page (two backgrounds), tilted', r.feeder <= 4, String(r.feeder));
        check('finder: ordinary photos (one with a plain sky) aren\'t taken for scans', r.notScans);
        check('finder: map to boxes, fitted at full detail: a tilted print to within 2 px; not a photo', r.boxes <= 2 && r.boxesNotScans, JSON.stringify([r.boxes, r.boxesNotScans]));
        check('finder suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s1. Auto crop on a sheet-feeder page ----
    console.log('feeder auto crop');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(() => Experiments.set('auto-crop', true)); // an experiment, off to start with
        const r = await page.evaluate(async () => {
            const out = {};
            let seed = 11;
            const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
            // Like a FastFoto page: the photo at the leading edge, the bluish
            // backing beside it, white fill where the page runs on past it
            const page = (tilt) => {
                const c = document.createElement('canvas');
                c.width = 850; c.height = 1400;
                const g = c.getContext('2d');
                g.fillStyle = '#fbfbfb'; g.fillRect(0, 0, 850, 1400);
                const img = g.getImageData(0, 0, 850, 580);
                for (let i = 0; i < img.data.length; i += 4) {
                    const n = (rnd() - 0.5) * 14;
                    img.data[i] = 180 + n; img.data[i + 1] = 195 + n; img.data[i + 2] = 210 + n;
                }
                g.putImageData(img, 0, 0);
                g.save(); g.translate(450, 285); g.rotate(tilt * Math.PI / 180);
                for (let y = 0; y < 560; y += 28) for (let x = 0; x < 380; x += 38) {
                    g.fillStyle = `hsl(${Math.floor(rnd() * 360)},50%,${10 + Math.floor(rnd() * 50)}%)`;
                    g.fillRect(x - 190, y - 280, 38, 28);
                }
                g.restore();
                return c;
            };
            const crop = (det, W, H) => {
                const ed = CropEditor.headless(W, H);
                ed.aspectKey = 'free';
                ed.fitToPrint(det);
                const o = ed.outputRect();
                const ctr = ed.toImage({ x: (o.x0 + o.x1) / 2, y: (o.y0 + o.y1) / 2 });
                return { w: o.w, h: o.h, cx: Math.round(ctr.x + W / 2), cy: Math.round(ctr.y + H / 2), angle: ed.angle };
            };
            const straight = page(0);
            out.flatbedMisses = !CropAuto.detect(straight, 850, 1400);
            const d0 = CropAuto.find(straight, 850, 1400, { feeder: true });
            out.straight = d0 && crop(d0, 850, 1400);
            const tilted = page(1.5);
            const d1 = CropAuto.find(tilted, 850, 1400, { feeder: true });
            out.tilted = d1 && crop(d1, 850, 1400);
            // The crop editor's Auto (no hint) knows such a page too
            out.unhinted = !!CropAuto.find(straight, 850, 1400);
            // ...but leaves an ordinary photo alone, even one with a plain
            // dark band along the bottom
            const photo = document.createElement('canvas');
            photo.width = 900; photo.height = 600;
            const pg = photo.getContext('2d');
            for (let y = 0; y < 600; y += 30) for (let x = 0; x < 900; x += 30) {
                pg.fillStyle = `hsl(${Math.floor(rnd() * 360)},40%,${20 + Math.floor(rnd() * 50)}%)`;
                pg.fillRect(x, y, 30, 30);
            }
            pg.fillStyle = '#050505'; pg.fillRect(0, 420, 900, 180);
            out.photoAlone = !CropAuto.find(photo, 900, 600);
            // The feeder's finder too: a photo that fills the scan (the
            // feeder cut it to the print) has no backing beside it
            out.photoAloneFeeder = !CropAuto.detectFeeder(photo, 900, 600);
            // A print a hair taller than the scan: cut off top and bottom,
            // a grainy strip of bed down each side (left wider than right),
            // too little of the scan's edge for the bed to be known as one;
            // the photo's lower left pale and bluish, much the bed's color
            const cutOff = (tilt) => {
                const c = document.createElement('canvas');
                c.width = 1000; c.height = 620;
                const g = c.getContext('2d');
                const img = g.createImageData(1000, 620);
                for (let i = 0; i < img.data.length; i += 4) {
                    const n = (rnd() - 0.5) * 30;
                    img.data[i] = 182 + n; img.data[i + 1] = 194 + n; img.data[i + 2] = 232 + n; img.data[i + 3] = 255;
                }
                g.putImageData(img, 0, 0);
                g.save(); g.translate(485, 310); g.rotate(tilt * Math.PI / 180);
                for (let y = 0; y < 700; y += 25) for (let x = 0; x < 880; x += 40) {
                    const pale = x < 300 && y > 450;
                    g.fillStyle = pale ? `hsl(${215 + Math.floor(rnd() * 20)},30%,${70 + Math.floor(rnd() * 15)}%)`
                        : `hsl(${Math.floor(rnd() * 360)},45%,${15 + Math.floor(rnd() * 65)}%)`;
                    g.fillRect(x - 440, y - 350, 40, 25);
                }
                g.restore();
                return c;
            };
            const c0 = CropAuto.find(cutOff(0), 1000, 620);
            out.cut = c0 && crop(c0, 1000, 620);
            const c1 = CropAuto.find(cutOff(-1.2), 1000, 620);
            out.cutTilted = c1 && crop(c1, 1000, 620);
            return out;
        });
        const near = (c, w, h) => c && c.w > w - 30 && c.w <= w && c.h > h - 30 && c.h <= h && Math.abs(c.cx - 450) <= 8 && Math.abs(c.cy - 280) <= 10;
        check('feeder page: the flatbed finder can\'t see the photo (two backgrounds)', r.flatbedMisses);
        check('feeder page: Auto crop finds the photo, background trimmed off', near(r.straight, 380, 560), JSON.stringify(r.straight));
        check('feeder page: a tilted photo is straightened and cropped', near(r.tilted, 380, 560) && Math.abs(r.tilted.angle + 1.5) < 0.4, JSON.stringify(r.tilted));
        check('feeder page: found without the hint too; an ordinary photo is left alone', r.unhinted && r.photoAlone, JSON.stringify([r.unhinted, r.photoAlone]));
        check('feeder finder: a photo that fills the scan, with a plain band across it, isn\'t cropped to the band', r.photoAloneFeeder);
        const cut = r.cut, ct = r.cutTilted;
        check('a print cut off top and bottom by the scan: the bed strips either side come off',
            cut && cut.w > 860 && cut.w <= 880 && cut.h >= 610 && Math.abs(cut.cx - 485) <= 4 && cut.angle === 0, JSON.stringify(cut));
        check('...and tilted: straightened, no bed left in', ct && Math.abs(ct.angle - 1.2) < 0.3 && ct.w > 850 && ct.w <= 880 && Math.abs(ct.cx - 485) <= 6, JSON.stringify(ct));
        check('feeder auto crop suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s0. Settings → Messages ----
    console.log('settings: messages');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            localStorage.removeItem('jeditor.ui');
            app.loadUiPrefs();
            const shown = (re) => [...document.querySelectorAll('.toast')].some(t => re.test(t.textContent));
            // Rotation messages are off to start with; the others are on
            out.defaults = !app.toastOn('rotate') && app.toastOn('flags') && app.toastOn('delete');
            app.showToast('Turned 1 photo right', 3000, null, null, { kind: 'rotate' });
            app.showToast('Starred a.jpg', 3000, null, null, { kind: 'flags' });
            out.rotateHidden = !shown(/Turned 1 photo/);
            out.flagsShown = shown(/Starred a\.jpg/);
            // Errors always show, whatever their kind
            app.showToast('Rotation failed: file in use', 3000, null, null, { kind: 'rotate', type: 'error' });
            out.errorShown = shown(/Rotation failed/);
            // The switches in Settings: one per kind, as set; changing one is kept
            app.toggleCustomizePanel(true);
            const sw = (k) => document.querySelector(`input[data-toast="${k}"]`);
            // (the web has no scanning or camera, so not that one)
            const listed = app.TOAST_KINDS.filter(([, , , , needs]) => !needs || needs.some(f => Host.has(f)));
            out.switches = document.querySelectorAll('#cust-toasts input[data-toast]').length === listed.length && listed.length === app.TOAST_KINDS.length - 1
                && !sw('scan') && !sw('rotate').checked && sw('flags').checked;
            sw('flags').checked = false;
            sw('flags').dispatchEvent(new Event('change'));
            sw('rotate').checked = true;
            sw('rotate').dispatchEvent(new Event('change'));
            app.toggleCustomizePanel(false);
            const saved = JSON.parse(localStorage.getItem('jeditor.ui')).toasts;
            out.saved = saved.flags === false && saved.rotate === true;
            app.loadUiPrefs();
            out.kept = !app.toastOn('flags') && app.toastOn('rotate');
            app.showToast('Starred b.jpg', 3000, null, null, { kind: 'flags' });
            out.flagsNowHidden = !shown(/Starred b\.jpg/);
            localStorage.removeItem('jeditor.ui');
            return out;
        });
        check('messages: rotation off to start with, the rest on; a kind turned off doesn\'t show', r.defaults && r.rotateHidden && r.flagsShown, JSON.stringify(r));
        check('messages: errors show even when their kind is off', r.errorShown);
        check('messages: a switch per kind in Settings (not Scanning and the camera on the web); changes are saved and kept', r.switches && r.saved && r.kept && r.flagsNowHidden, JSON.stringify(r));
        check('messages suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s1. Kept rotations turn on screen first ----
    console.log('kept rotations turn on screen');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, n = 200) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(25); };
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('keptturn', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('keptturn', { create: true });
            for (const n of ['a.jpg', 'b.jpg']) {
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(400, 300)], { type: 'image/jpeg' })); await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            keepEdits(true);
            const a = app.files.find(x => x.name === 'a.jpg');
            app.setView('grid');
            await until(() => { const i = a._gridEl && a._gridEl.querySelector(':scope > img'); return i && i.src && i.src !== app.BLANK_THUMB && i.naturalWidth; });
            // Grid: the tile's own picture turns (no blank, no spinner), then
            // the redrawn thumbnail takes its place, straight
            const tile = a._gridEl.querySelector(':scope > img');
            const before = tile.src;
            app.selection = new Set([a]);
            app.updateSelectionUI();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
            out.tileTurning = a._gridEl.querySelector(':scope > img') === tile && /rotate\(90deg\)/.test(tile.style.transform);
            await until(() => tile.src !== before);
            await sleep(60);
            out.tileDone = a._gridEl.querySelector(':scope > img') === tile && !tile.style.transform && tile.naturalHeight > tile.naturalWidth;
            // Single view: the photo turns, isn't dimmed, then the redrawn one
            // replaces it with no turn left over
            app.openSingle(a);
            await until(() => app._displayFile === a && app._displayKind === 'full');
            const shown = app.elements.currentImage;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }));
            out.viewTurning = app.elements.currentImage === shown && /rotate\(90deg\)/.test(shown.style.transform) && shown.style.opacity !== '0.3';
            await until(() => app.elements.currentImage !== shown && app._displayKind === 'full');
            const now = app.elements.currentImage;
            out.viewDone = /rotate\(0deg\)/.test(now.style.transform) && now.naturalWidth > now.naturalHeight && !a._turnHeldView;
            out.kept = a._edit && a._edit.q === 2;
            return out;
        });
        // A narrow window, with and without the folder list: every pill in
        // the window, none over another (fit.js gives up parts in turn)
        const fit = [];
        // A pill with more on it than the 2.0 default (people add buttons:
        // the view switch, Rescan, History), so a narrow window still has to
        // put some into More
        const placed = await page.evaluate(() => {
            const was = { ...app.uiPrefs.placement };
            for (const k of ['view', 'refresh', 'history']) app.uiPrefs.placement[k] = 'main';
            app.applyUiPrefs();
            return was;
        });
        for (const w of [1300, 900, 700, 480]) {
            await page.setViewportSize({ width: w, height: 700 });
            for (const rail of [true, false]) {
                fit.push(await page.evaluate(async ({ w, rail }) => {
                    app.setView('grid');
                    if (Folders.railOpen() !== rail) Folders.toggleRail();
                    app.selection = new Set(app.files.slice(0, 2));
                    app.updateSelectionUI();
                    const frames = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
                    await new Promise(res => setTimeout(res, 300));
                    await frames();
                    const shown = (el) => el && el.offsetParent !== null && getComputedStyle(el).display !== 'none';
                    const apart = (a, b) => a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
                    const check = (ids) => {
                        const els = ids.map(id => document.getElementById(id) || document.querySelector(id)).filter(shown);
                        const r = els.map(e => e.getBoundingClientRect());
                        const bad = [];
                        r.forEach((a, i) => {
                            if (a.left < -1 || a.right > innerWidth + 1) bad.push(els[i].id || els[i].className + ' off screen');
                            for (let j = i + 1; j < r.length; j++) if (!apart(a, r[j])) bad.push((els[i].id || els[i].className) + ' over ' + (els[j].id || els[j].className));
                        });
                        return bad;
                    };
                    const out = { w, rail, fit: document.getElementById('main-interface').dataset.fit };
                    // The folder list beside the grid (wide windows): the selection bar keeps to the grid
                    const railBox = rail && innerWidth >= 768 ? document.getElementById('folder-rail').getBoundingClientRect() : null;
                    out.bad = [...check(['folder-bar', '.file-info', 'header-controls']), ...check(['selection-bar', 'grid-controls'])];
                    if (railBox && document.getElementById('selection-bar').getBoundingClientRect().left < railBox.right) out.bad.push('selection bar over the folder list');
                    // Short of room the folder pill doesn't cut its buttons off
                    const fb = document.getElementById('folder-bar');
                    if (fb.scrollWidth > fb.clientWidth + 1) out.bad.push('folder pill cut off');
                    out.squeezed = document.querySelectorAll('#header-controls [data-squeezed]').length;
                    out.more = shown(document.getElementById('btn-more'));
                    // More opened: its buttons on rows underneath, never out over the file pill
                    document.getElementById('btn-more').click();
                    await frames();
                    out.bad.push(...check(['.file-info', 'header-controls']).map(b => 'More open: ' + b));
                    document.getElementById('btn-more').click();
                    await frames();
                    // Single view: the file pill and the buttons
                    app.openSingle(app.files[0]);
                    await new Promise(res => setTimeout(res, 200));
                    await frames();
                    out.bad.push(...check(['.file-info', 'header-controls']).map(b => 'single: ' + b));
                    // A message beside the prev / rotate / next pill goes up a row rather than into it
                    app.showToast('Rotated 3 photos to the right', 3000);
                    await new Promise(res => setTimeout(res, 150));
                    await frames();
                    const t = document.getElementById('toast-stack').lastElementChild.getBoundingClientRect();
                    const c = document.querySelector('#image-container .controls').getBoundingClientRect();
                    if (!apart(t, c)) out.bad.push('single: message over the controls');
                    out.name = shown(document.querySelector('.file-info'));
                    app.setView('grid');
                    return out;
                }, { w, rail }));
            }
        }
        check('narrow windows: no pill over another or off screen, top or bottom, with or without the folder list', fit.every(f => f.bad.length === 0), JSON.stringify(fit.filter(f => f.bad.length)));
        // (480 with the sidebar closed is the tightest: the mode's chip joins
        // the folder pill. With it open, over the grid, the 40 px pills fit)
        await page.evaluate((was) => { app.uiPrefs.placement = was; app.applyUiPrefs(); }, placed);
        check('... wide, nothing given up; at 480 header buttons go into More, which shows; the file pill stays in single view', !fit[1].fit && fit[7].squeezed > 0 && fit.every(f => f.more && f.name), JSON.stringify(fit.map(f => [f.w, f.rail, f.fit, f.squeezed, f.more])));
        // The grid left alone: fitting the pills once, not every frame (its
        // own try at the folder pill's short labels used to wake it again)
        await page.setViewportSize({ width: 1300, height: 700 });
        const idleFits = await page.evaluate(async () => {
            app.setView('grid');
            await new Promise(res => setTimeout(res, 500));
            const run = Fit.run;
            let n = 0;
            Fit.run = function () { n++; return run.apply(this, arguments); };
            await new Promise(res => setTimeout(res, 1000));
            Fit.run = run;
            return n;
        });
        check('the grid left alone: the pills aren\'t fitted again and again', idleFits <= 1, `${idleFits} runs in a second`);
        check('kept rotation: the grid tile turns its own picture, then the redrawn one replaces it straight', r.tileTurning && r.tileDone, JSON.stringify(r));
        check('kept rotation: the big photo turns (not dimmed), then the redrawn one has no turn left over', r.viewTurning && r.viewDone && r.kept, JSON.stringify(r));
        check('kept rotation suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s1b. A huge folder: only the tiles near the view are built ----
    console.log('huge folder');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        const r = await page.evaluate(async () => {
            let step = 'start';
            try { return await (async () => {
            const out = {};
            const frame = () => new Promise(res => requestAnimationFrame(() => setTimeout(res, 0)));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('huge', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('huge', { create: true });
            const c = document.createElement('canvas');
            c.width = c.height = 24;
            c.getContext('2d').fillRect(0, 0, 24, 24);
            const jpeg = await new Promise(res => c.toBlob(res, 'image/jpeg'));
            const put = async (d, name) => {
                const w = await (await d.getFileHandle(name, { create: true })).createWritable();
                await w.write(jpeg);
                await w.close();
            };
            const N = 1500;
            await Promise.all(Array.from({ length: N }, (_, i) => put(dir, `P${String(i).padStart(4, '0')}.jpg`)));
            const sub = await dir.getDirectoryHandle('Sub', { create: true });
            for (let i = 0; i < 3; i++) await put(sub, `S${i}.jpg`);
            step = 'open';
            app.viewMode = 'grid';
            await app.openDirectory(dir);
            const grid = app.elements.gridView, strip = app.elements.thumbnailStrip;
            const files = () => app.viewFiles();
            await frame();

            // Where each sample photo's tile is, every tile built, then windowed
            const samples = [0, 1, 7, 333, 750, 1001, N - 1];
            const layout = async () => {
                const pos = [];
                for (const i of samples) {
                    const el = app.revealInGrid(files()[i]);
                    pos.push(el ? Math.round(app.gridY(el)) : null);
                }
                return { pos, height: grid.scrollHeight };
            };
            // Each scope: everything, and the top folder (its subfolder tile first)
            for (const scope of [null, '']) {
                step = 'layout ' + scope;
                Folders.setScope(scope);
                app.GRID_WINDOW_MIN = Infinity;
                app.renderGrid({ sync: true });
                await frame();
                const full = await layout();
                app.GRID_WINDOW_MIN = 1000;
                app.renderGrid({ sync: true });
                await frame();
                const win = await layout();
                out['layout' + scope] = { full, win, same: JSON.stringify(full) === JSON.stringify(win), folders: grid.querySelectorAll('.folder-tile').length };
            }
            Folders.setScope(null);
            await frame();
            out.tiles = grid.querySelectorAll('.grid-item').length;

            // Scrolled to the middle: the tiles there are built, in order
            step = 'scroll';
            grid.scrollTop = grid.scrollHeight / 2;
            await frame();
            await frame();
            const shown = [...grid.querySelectorAll('.grid-item')].filter(t => {
                const b = t.getBoundingClientRect(), g = grid.getBoundingClientRect();
                return b.bottom > g.top && b.top < g.bottom;
            });
            const idx = shown.map(t => files().indexOf(t._file));
            out.middle = shown.length > 0 && idx.every((v, k) => k === 0 || v === idx[k - 1] + 1) && idx[0] > 500;

            // Select all: tiles built later come selected
            step = 'select';
            app.selection = new Set(files());
            app.updateSelectionUI();
            grid.scrollTop = 0;
            await frame();
            await frame();
            out.selected = app.selection.size === N + 3 && [...grid.querySelectorAll('.grid-item')].every(t => t.classList.contains('selected'));

            // The arrow keys to a photo far below: its tile is built and on screen
            step = 'goTo';
            app.goTo(files()[1400]);
            await frame();
            const t = files()[1400]._gridEl;
            out.goTo = !!t && t.isConnected && t.classList.contains('active');

            // The viewer: the film strip holds a window too, with the photo in it
            step = 'viewer';
            app.openSingle(files()[1200]);
            await frame();
            await frame();
            const s = files()[1200]._stripEl;
            out.strip = strip.querySelectorAll('.thumb-item').length < 200 && !!s && s.isConnected && s.classList.contains('active');
            // (where the strip has worked out it is, though most of the ones before it aren't built)
            const mid = s && s.offsetLeft + s.offsetWidth / 2 - strip.scrollLeft;
            out.stripPlace = !!s && Math.abs(s.offsetLeft - app._stripWin.base - app.stripOffsets()[1200]) < 1 && Math.abs(mid - strip.clientWidth / 2) < 2;
            app.loadIndex(app.getCurrentIndex() + 1);
            await frame();
            out.stripNext = !!files()[1201]._stripEl && files()[1201]._stripEl.classList.contains('active') && !s.classList.contains('active');
            app.setView('grid');
            await frame();
            await frame();
            const back = files()[1201]._gridEl;
            const g = grid.getBoundingClientRect(), b = back && back.getBoundingClientRect();
            out.back = !!b && b.top >= g.top && b.bottom <= g.bottom;

            // A photo deleted, and new ones arriving: the window is built again
            step = 'remove';
            const gone = files()[1201];
            app.removeFilesFromApp([gone]);
            await frame();
            out.removed = !(gone._gridEl && gone._gridEl.isConnected) && !!files()[1201]._gridEl && files()[1201]._gridEl.isConnected;
            step = 'arrive';
            await put(dir, 'P1200a.jpg');
            await Watch.rescan();
            await frame();
            const arrived = app.files.find(f => f.name === 'P1200a.jpg');
            out.arrived = !!arrived && files().indexOf(arrived) === 1201 && grid.querySelectorAll('.grid-item').length < 400;

            // The tiles' easing as it scrolls (style.css) runs on scrolling
            // along, a wheel's step a frame, but not on a fast fling (more
            // than half a screen a frame): it cost ~30 ms a frame there.
            // It comes back once the grid settles
            step = 'fling';
            const wooshOff = () => grid.classList.contains('grid-jump');
            const scrollBy = async (dy, n) => {
                let off = 0;
                for (let i = 0; i < n; i++) { grid.scrollTop += dy; await frame(); if (wooshOff()) off++; }
                return off;
            };
            grid.scrollTop = 0;
            await new Promise(res => setTimeout(res, 400));
            const slow = await scrollBy(120, 12);
            const fast = await scrollBy(Math.round(grid.clientHeight * 0.6), 6);
            await new Promise(res => setTimeout(res, 400));
            out.fling = [slow, fast, wooshOff()];
            return out;
            })(); } catch (e) { return { error: step + ': ' + e.message }; }
        });
        check('huge folder: windowed grid lays every photo out where the full grid does (all photos, and under a subfolder tile)', r.layoutnull && r.layoutnull.same && r.layout && r.layout.same && r.layout.folders === 1, JSON.stringify(r));
        check('... only the tiles near the view are built', r.tiles > 0 && r.tiles < 400, String(r.tiles));
        check('... scrolled to the middle, the tiles there are built, in order', r.middle);
        check('... Select all: tiles built later come selected', r.selected);
        check('... the arrow keys to a photo far below build its tile', r.goTo);
        check('... the film strip holds a window too, the photo in it and in its place; Next moves the highlight', r.strip && r.stripPlace && r.stripNext);
        check('... back to the grid, the photo is on screen', r.back);
        check('... the tiles ease in as it scrolls along, not on a fast fling, and again once it settles', r.fling && r.fling[0] === 0 && r.fling[1] >= 5 && r.fling[2] === false, JSON.stringify(r.fling));
        check('... a deleted photo, and a new one arriving, rebuild the window', r.removed && r.arrived, JSON.stringify(r));
        check('huge folder: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s2. Edits kept in jEditor; Write edits to file ----
    console.log('keep edits in jEditor');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(() => Experiments.set('auto-crop', true)); // an experiment, off to start with
        const r = await page.evaluate(async () => {
            let step = 'start';
            try { return await (async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, n = 200) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(50); };
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('keptedits', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('keptedits', { create: true });
            const scan = async (color, tilt) => {
                const c = document.createElement('canvas');
                c.width = 900; c.height = 700;
                const g = c.getContext('2d');
                g.fillStyle = '#f4f4f2'; g.fillRect(0, 0, 900, 700);
                g.save(); g.translate(450, 350); g.rotate(tilt * Math.PI / 180);
                g.fillStyle = color; g.fillRect(-280, -200, 560, 400);
                g.restore();
                return new Blob([await (await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92))).arrayBuffer()], { type: 'image/jpeg' });
            };
            const files = { 'scan1.jpg': await scan('#2a6', 3), 'scan2.jpg': await scan('#a33', -2), 'plain.jpg': new Blob([await makeRealJpeg(400, 300)], { type: 'image/jpeg' }) };
            const originals = {};
            for (const [n, b] of Object.entries(files)) {
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(b); await w.close();
                originals[n] = new Uint8Array(await b.arrayBuffer());
            }
            const bytes = async (d, n) => new Uint8Array(await (await (await d.getFileHandle(n)).getFile()).arrayBuffer());
            const same = async (n) => {
                const now = await bytes(dir, n);
                return now.length === originals[n].length && now.every((v, i) => v === originals[n][i]);
            };
            const untouched = async () => await same('scan1.jpg') && await same('scan2.jpg') && await same('plain.jpg');
            const dims = async (d, n) => {
                const bmp = await createImageBitmap(await (await d.getFileHandle(n)).getFile());
                const x = [bmp.width, bmp.height]; bmp.close(); return x;
            };
            const kept = async () => {
                try { return JSON.parse(await (await (await (await dir.getDirectoryHandle('.jeditor')).getFileHandle('edits.json')).getFile()).text()); } catch (e) { return null; }
            };
            const f = (n) => app.files.find(x => x.name === n);
            // No bar counting what's waiting (Lightroom's way): the pencils show it
            const noNag = () => !document.getElementById('edits-bar') && !document.querySelector('.sb-card-pending, .sb-card-save');

            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            out.barOffAtFirst = noNag();

            // Kept, as Settings → Saving has it to start with; ticked in the grid's menu
            step = 'Kept, ticked in the grid\'s menu';
            keepEdits(true);
            out.menuTicked = (app.buildContextItems(null, false).find(it => it[0] === 'Keep edits in jEditor') || [])[3] === true;
            out.on = Edits.on() && noNag();

            // Batch Auto crop: kept as edits, nothing written
            step = 'Batch Auto crop: kept as edits, nothing written';
            const opfsRoot = await navigator.storage.getDirectory();
            await opfsRoot.removeEntry(CropLog.DIR, { recursive: true }).catch(() => { });
            app.selection = new Set(app.files);
            app.updateSelectionUI();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', shiftKey: true, bubbles: true }));
            await until(() => !app._autoCropping && f('scan1.jpg')._edit && f('scan2.jpg')._edit);
            out.autoKept = !!f('scan1.jpg')._edit && !!f('scan2.jpg')._edit && !f('plain.jpg')._edit && await untouched();
            out.autoToast = [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /Auto-cropped/.test(t)) || '';
            out.badges = !!f('scan1.jpg')._gridEl.querySelector('.tile-edit') && !f('plain.jpg')._gridEl.querySelector('.tile-edit');
            out.barCount = Edits.count();
            out.noNagEdited = noNag();
            out.saveInMenu = !!app.buildContextItems(null, false).find(it => it[0] === 'Write edits to files (2 edited)');
            // Shown as it will be saved: the thumbnail and preview are of the print
            step = 'Shown as it will be saved: the thumbnail and preview are of the print';
            await until(() => f('scan1.jpg').thumbnailUrl && !f('scan1.jpg')._thumbStale);
            const tb = await createImageBitmap(await (await fetch(f('scan1.jpg').thumbnailUrl)).blob());
            out.thumbAspect = tb.width / tb.height;
            await until(() => f('scan1.jpg')._gridEl.querySelector(':scope > img').src === f('scan1.jpg').thumbnailUrl, 40);
            out.tileShows = f('scan1.jpg')._gridEl.querySelector(':scope > img').src === f('scan1.jpg').thumbnailUrl;
            const shown = await app.getDisplaySource(f('scan1.jpg'));
            out.shown = [shown.w, shown.h];

            // Recrop: the editor opens on the whole photo, at the kept crop
            step = 'Recrop: the editor opens on the whole photo, at the kept crop';
            const edit1 = { ...f('scan1.jpg')._edit };
            app.selection.clear();
            app.currentFile = f('scan1.jpg');
            app.setView('single');
            await app.enterCrop();
            await until(() => CropEditor.ready);
            const ed = CropEditor;
            out.editorWhole = ed.W === 900 && ed.H === 700;
            out.editorAtKept = Math.abs(ed.angle - edit1.angle) < 1e-6 && Math.abs(ed.snapshot().n.x0 - edit1.n.x0) < 1e-3;
            out.doneLabel = document.getElementById('crop-save').textContent;
            ed.setAngle(0);
            ed.setRect({ x0: -300, y0: -200, x1: 300, y1: 200 });
            await app.saveCrop();
            out.recropped = !!f('scan1.jpg')._edit && f('scan1.jpg')._edit.angle === 0 && await untouched();
            // Auto's crop went with the kept edit: a test scan (crop-log.js)
            await CropLog._queue;
            {
                const log = await opfsRoot.getDirectoryHandle(CropLog.DIR);
                for await (const [n, h] of log.entries()) {
                    if (/scan1\.jpg\.json$/.test(n)) out.keptLabel = JSON.parse(await (await h.getFile()).text());
                    else if (/scan1\.jpg$/.test(n)) out.keptScan = (await h.getFile()).size === originals['scan1.jpg'].length;
                }
            }
            const re = await app.getDisplaySource(f('scan1.jpg'));
            out.recropShown = [re.w, re.h];

            // A turn is kept too; Ctrl+Z takes it back
            step = 'A turn is kept too; Ctrl+Z takes it back';
            await app.rotateImage(f('plain.jpg'), 90);
            const turned = await app.getDisplaySource(f('plain.jpg'));
            out.turned = f('plain.jpg')._edit && f('plain.jpg')._edit.q === 1 && turned.w === 300 && turned.h === 400 && await untouched();
            await app.undo();
            out.turnUndone = !f('plain.jpg')._edit;
            await app.rotateImage(f('plain.jpg'), -90);

            // Kept with the project: open it again and they're back
            step = "Kept with the project: open it again and they're back";
            // (straight away, the last change maybe not written yet: it is
            // before the project is read again)
            await app.openDirectory(dir);
            // (kept edits can come a moment after the photos)
            await until(() => app.files.length === 3 && Edits.count() === 3);
            out.reloaded = Edits.on() && !!f('scan1.jpg')._edit && f('scan1.jpg')._edit.angle === 0 && !!f('plain.jpg')._edit && f('plain.jpg')._edit.q === 3 && noNag();

            // Export copies: every photo, the edited ones with their edits
            step = 'Export copies: every photo, the edited ones with their edits';
            await until(() => Edits.count() === 3);
            // (the Export window has no Save tab any more: copies, of every photo, into a folder named here)
            Export.open({});
            out.saveWindow = [...document.querySelectorAll('#ex-tabs button')].map(b => b.dataset.tab).join(', ') + ' / ' + Export.tab + ' / ' + Export.which;
            Export.folder = 'jEditor Export';
            Export.render();
            document.getElementById('ex-go').click();
            const exported = async () => { try { const d = await dir.getDirectoryHandle('jEditor Export'); let n = 0; for await (const e of d.values()) n++; return n === 3; } catch (e) { return false; } };
            await until(exported);
            await until(() => !app._tasks || !app._tasks.size);
            const exp = await dir.getDirectoryHandle('jEditor Export');
            out.exported = [await dims(exp, 'scan1.jpg'), await dims(exp, 'scan2.jpg'), await dims(exp, 'plain.jpg')];
            out.exportLeavesEdits = Edits.count() === 3 && await untouched();

            // Write edits to file: Ctrl+S on the selection
            step = 'Write edits to file';
            await until(() => Edits.count() === 3 && !app._savingEdits);
            app.setView('grid');
            app.selection = new Set(app.files);
            app.updateSelectionUI();
            out.selMenu = !!app.buildContextItems(f('scan1.jpg')._gridEl, false).find(it => it[0] === 'Write edits to files (3)');
            // It asks first: into the originals, or as copies, with Don't ask again
            const choose0 = UI.choose;
            let askedWrite = null;
            UI.choose = async (o) => { askedWrite = o; return { answer: 'ok', checked: false }; };
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true }));
            await until(() => app._savingEdits, 40);
            await until(() => !app._savingEdits, 1200);
            UI.choose = choose0;
            out.askedWrite = !!askedWrite && askedWrite.ok === 'Apply to the originals' && askedWrite.alt === 'Save as copies' &&
                !!askedWrite.check && /Don't ask again/.test(askedWrite.check.label) && /kept in jEditor either way/.test(askedWrite.message) && app.uiPrefs.writeEdits !== 'originals';
            app.selection.clear();
            app.updateSelectionUI();
            out.saved = [await dims(dir, 'scan1.jpg'), await dims(dir, 'scan2.jpg'), await dims(dir, 'plain.jpg')];
            out.plainLossless = readOrientation(await bytes(dir, 'plain.jpg')) === 8;
            out.savedClears = Edits.count() === 0 && !f('scan1.jpg')._gridEl.querySelector('.tile-edit') && noNag();
            const backups = await (await dir.getDirectoryHandle('.jeditor')).getDirectoryHandle('originals');
            out.backups = 0;
            for await (const e of backups.values()) out.backups++;

            // One Ctrl+Z: the photos back, the edits kept again
            step = 'One Ctrl+Z: the photos back, the edits kept again';
            // (a lossless turn undone keeps its orientation tag: the same
            // picture, not quite the same bytes)
            await app.undo();
            const upright = (await dims(dir, 'plain.jpg')).join('x') === '400x300';
            out.undoSave = await same('scan1.jpg') && await same('scan2.jpg') && upright && Edits.count() === 3;

            // Save as copies, Don't ask again: an edited copy next to the
            // photo (Export's plain name gets " edited"), the photo and its
            // edit as they were; next time it doesn't ask
            step = 'Save as copies';
            let askedCopies = 0;
            UI.choose = async () => { askedCopies++; return { answer: 'alt', checked: true }; };
            const copied = await app.saveOverOriginal([f('scan2.jpg')]);
            out.copyDims = await dims(dir, 'scan2 edited.jpg').catch(() => null);
            out.copies = copied && askedCopies === 1 && app.uiPrefs.writeEdits === 'copies' &&
                !!out.copyDims && await same('scan2.jpg') && !!f('scan2.jpg')._edit && Edits.count() === 3;
            out.copiesNoAsk = await app.askWriteEdits([f('scan1.jpg')]) === 'copies' && askedCopies === 1;
            UI.choose = choose0;
            app.toggleCustomizePanel(true);
            out.copiesSetting = document.getElementById('cust-write-edits').value === 'copies';
            const sel = document.getElementById('cust-write-edits');
            sel.value = 'ask';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            out.copiesSetting = out.copiesSetting && app.uiPrefs.writeEdits === 'ask';
            app.toggleCustomizePanel(false);

            // Settings → Saving: Clear… takes every kept edit off, after asking; the photos stay
            step = 'Settings: Clear edits stored in jEditor';
            app.toggleCustomizePanel(true);
            out.settings = document.getElementById('cust-keep-edits').checked && !document.getElementById('set-edits-clear').disabled &&
                /3 edits kept for keptedits/.test(document.getElementById('set-edits-count').textContent);
            const confirm0 = UI.confirm;
            let asked = '';
            UI.confirm = async (o) => { asked = o.title + ' ' + o.message; return true; };
            document.getElementById('set-edits-clear').click();
            await until(() => Edits.count() === 0);
            UI.confirm = confirm0;
            await Edits.flush();
            out.cleared = /Clear 3 edits stored for keptedits/.test(asked) && /stay exactly as they are/.test(asked) && Edits.count() === 0 && noNag() &&
                await same('scan1.jpg') && (await dims(dir, 'plain.jpg')).join('x') === '400x300' && !Object.keys(((await kept()) || { edits: {} }).edits).length;
            out.clearedSettings = document.getElementById('set-edits-clear').disabled;
            // Keeping turned off: a turn goes straight into the photo
            step = 'Keeping turned off';
            document.getElementById('cust-keep-edits').click();
            app.toggleCustomizePanel(false);
            await app.rotateImage(f('plain.jpg'), 90);
            await until(async () => (await dims(dir, 'plain.jpg')).join('x') === '300x400');
            out.off = !Edits.on() && !f('plain.jpg')._edit && (await dims(dir, 'plain.jpg')).join('x') === '300x400' && app.uiPrefs.keepEdits === false;
            return out;
            })(); } catch (err) { return { crash: `${step}: ${err.message}`, toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ') }; }
        });
        check('kept edits: the steps all ran', !r.crash, `${r.crash} — toasts: ${r.toasts}`);
        if (r.crash) { await page.close(); } else {
        const inside = (d) => d[0] < 900 && d[1] < 700 && d[0] > 450 && d[1] > 300;
        check('kept edits: kept to start with, ticked in the grid\'s menu, no bar counting edits', r.barOffAtFirst && r.menuTicked && r.on, JSON.stringify(r));
        check('kept edits: batch Auto crop keeps crops as edits, nothing written', r.autoKept && /check them, then Export/.test(r.autoToast), r.autoToast);
        check('kept edits: a dot on edited photos, nothing nagging; Write edits to files on the grid\'s right-click', r.badges && r.barCount === 2 && r.noNagEdited && r.saveInMenu, JSON.stringify([r.barCount, r.noNagEdited, r.saveInMenu]));
        check('kept edits: thumbnail and viewer show the photo as it will be saved', r.thumbAspect > 1.33 && r.tileShows && inside(r.shown), `${r.thumbAspect} ${r.tileShows} ${r.shown}`);
        check('kept edits: recrop opens on the whole photo at the kept crop', r.editorWhole && r.editorAtKept && r.doneLabel === 'Done');
        check('kept edits: a new crop replaces the kept one, still nothing written', r.recropped && r.recropShown.join('x') === '600x400', String(r.recropShown));
        check('kept edits: a batch Auto crop changed in the editor is an Auto crop test (corrected), with the photo as the scan', r.keptLabel && r.keptLabel.result === 'corrected' && r.keptLabel.auto && r.keptLabel.auto.found && r.keptLabel.W === 900 && r.keptScan, JSON.stringify(r.keptLabel && { result: r.keptLabel.result, W: r.keptLabel.W, scan: r.keptScan }));
        check('kept edits: a turn is kept too; Ctrl+Z takes it back', r.turned && r.turnUndone);
        check('kept edits: still there when the project is opened again', r.reloaded);
        check('kept edits: Export has no Save tab; it makes copies of every photo', /^copies/.test(r.saveWindow) && !/save/.test(r.saveWindow) && /\/ copies \/ all$/.test(r.saveWindow), r.saveWindow);
        check('kept edits: export copies all photos with their edits, photos untouched', r.exported[0].join('x') === '600x400' && inside(r.exported[1]) && r.exported[2].join('x') === '300x400' && r.exportLeavesEdits, JSON.stringify(r.exported));
        check('kept edits: Ctrl+S on the selection saves over the originals (a turn losslessly), originals kept', r.selMenu && r.saved[0].join('x') === '600x400' && inside(r.saved[1]) && r.saved[2].join('x') === '300x400' && r.plainLossless && r.savedClears && r.backups === 2, JSON.stringify(r.saved) + ' ' + r.backups);
        check('kept edits: Ctrl+Z after saving puts the photos back with the edits kept', r.undoSave);
        check('kept edits: Write edits to file asks: Apply to the originals or Save as copies, with Don\'t ask again', r.askedWrite, JSON.stringify(r.askedWrite));
        check('kept edits: Save as copies writes an edited copy next to the photo ("scan2 edited.jpg"), the photo and its edit untouched', r.copies && inside(r.copyDims), JSON.stringify([r.copies, r.copyDims]));
        check('kept edits: Don\'t ask again is kept, and Settings → Projects → Saving shows it and puts Ask back', r.copiesNoAsk && r.copiesSetting, JSON.stringify([r.copiesNoAsk, r.copiesSetting]));
        check('kept edits: Settings → Saving → Clear… asks, then takes every kept edit off and leaves the photos', r.settings && r.cleared && r.clearedSettings, JSON.stringify([r.settings, r.cleared, r.clearedSettings]));
        check('kept edits: with Keep edits in jEditor off, a turn goes straight into the photo', r.off);
        check('kept edits suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
        }
    }

    // ---- 7s2b. Pictures on the system clipboard ----
    console.log('copy and paste pictures');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseUrl });
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, n = 200) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(50); };
            const size = async (blob) => { const b = await createImageBitmap(blob); const s = [b.width, b.height]; b.close(); return s; };
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('clipimg', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('clipimg', { create: true });
            const fh = await dir.getFileHandle('scan.jpg', { create: true });
            const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(600, 400)], { type: 'image/jpeg' })); await w.close();
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            await until(() => app.files.length === 1 && !app.isLoading);
            const f = app.files[0];
            // Turned a quarter, not saved yet: copied as it looks
            Edits.set([{ file: f, edit: { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } } }], 'test');
            app.openSingle(f);
            await sleep(300);
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true }));
            let copied = null;
            await until(async () => {
                try {
                    for (const item of await navigator.clipboard.read()) if (item.types.includes('image/png')) copied = await item.getType('image/png');
                } catch (e) { /* not yet */ }
                return copied;
            });
            out.copied = copied ? await size(copied) : null;
            out.photoUntouched = (await size(await fh.getFile())).join() === '600,400';
            // A picture from another app: Pasted.png in the project, open in Paint
            const c = document.createElement('canvas');
            c.width = 120; c.height = 80;
            c.getContext('2d').fillStyle = '#c33';
            c.getContext('2d').fillRect(0, 0, 120, 80);
            const png = await new Promise(res => c.toBlob(res, 'image/png'));
            const dt = new DataTransfer();
            dt.items.add(new File([png], 'image.png', { type: 'image/png' }));
            document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
            await until(() => Modes.current() === 'paint' && PaintEditor.file && PaintEditor.file.name === 'Pasted.png');
            out.inPaint = Modes.current() === 'paint' && !!PaintEditor.file && PaintEditor.file.name;
            out.pasted = await size(await (await dir.getFileHandle('Pasted.png')).getFile()).catch(() => null);
            await Modes.go('photos');
            return out;
        });
        check('Ctrl+C copies the photo as it looks (turned, not saved yet), leaving the file as it is', r.copied && r.copied.join() === '400,600' && r.photoUntouched, JSON.stringify(r));
        check('a picture pasted from another app is saved as Pasted.png in the project and opened in Paint', r.inPaint === 'Pasted.png' && r.pasted && r.pasted.join() === '120,80', JSON.stringify(r));
        check('copy and paste pictures: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7s3. Undo history ----
    console.log('undo history');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('history', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('history', { create: true });
            for (const n of ['a.jpg', 'b.jpg', 'c.jpg']) {
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(120, 80)], { type: 'image/jpeg' })); await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            const f = (n) => app.files.find(x => x.name === n);
            const key = (k, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));

            // In the pill's More (2.0), and on H
            out.button = !!document.querySelector('#header-controls [data-hc="history"]:not(.hidden)');
            key('h');
            out.empty = History.isOpen() && !document.getElementById('history-empty').classList.contains('hidden');
            key('Escape');
            out.closed = !History.isOpen();

            // Four steps: a pick, a rename, a red label, a rotation
            Flags.apply('star', [f('a.jpg')]);
            await app.renameFile(f('b.jpg'), 'Smith_02.jpg');
            Flags.apply('red', [f('c.jpg')]);
            await app.rotateImage(f('c.jpg'), 90);
            document.getElementById('btn-history').click();
            const rows = () => [...document.querySelectorAll('#history-list .history-row')];
            out.rows = rows().map(r => r.querySelector('.history-what').textContent + ':' + r.querySelector('.history-detail').textContent);

            // Back to before the rename: asks first, then undoes three steps
            let asked = null;
            UI.confirm = async (o) => { asked = o; return false; };
            rows()[2].click();
            await sleep(50);
            out.askedFirst = !!asked && asked.title === 'Go back 3 steps?' && asked.items.length === 3 && rows().length === 4 && !!f('Smith_02.jpg');
            UI.confirm = async (o) => { asked = o; return true; };
            rows()[2].click();
            for (let i = 0; i < 100 && (History._running || rows().length !== 1); i++) await sleep(50);
            out.wentBack = rows().length === 1 && !!f('b.jpg') && !Flags.has(f('c.jpg'), 'red') && Flags.has(f('a.jpg'), 'star') && !f('c.jpg').pendingRotation;
            out.toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /Went back/.test(t)) || '';
            out.left = rows().map(r => r.querySelector('.history-what').textContent).join();
            // Info closes it
            app.toggleInfoPanel(true);
            out.infoCloses = !History.isOpen();
            return out;
        });
        check('history: in the toolbar (its More) and H opens it; empty says so; Esc closes', r.button && r.empty && r.closed, JSON.stringify(r));
        check('history: every step, newest first, with what and which photo', JSON.stringify(r.rows) === JSON.stringify(['Rotation:c.jpg', 'Red label:c.jpg', 'Rename:b.jpg → Smith_02.jpg', 'Pick:a.jpg']), JSON.stringify(r.rows));
        check('history: clicking a step asks first, naming what is undone', r.askedFirst);
        check('history: then goes back to before it, saying so once', r.wentBack && /Went back 3 steps/.test(r.toast) && r.left === 'Pick', r.toast + ' ' + r.left);
        check('history: Info closes it', r.infoCloses);
        check('history suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t. A subfolder of an order opened before ----
    console.log('subfolder of a known order');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('parentorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('parentorder', { create: true });
            const bytes = await makeRealJpeg(200, 140);
            const put = async (d, name) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([bytes], { type: 'image/jpeg' })); await w.close();
            };
            await put(dir, 'a.jpg');
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            await put(sub, 'c1.jpg');
            await put(sub, 'c2.jpg');
            await dir.getDirectoryHandle('.jeditor', { create: true });
            Recents.list = async () => [{ id: 'p', name: 'parentorder', handle: dir, openedAt: 1 }];
            window.showDirectoryPicker = async () => sub;
            const opening = app.browseFolder();
            for (let i = 0; i < 50 && !Recents.isPromptOpen(); i++) await new Promise(res => setTimeout(res, 20));
            out.asked = Recents.isPromptOpen() && /inside the project “parentorder”/.test(document.getElementById('op-text').textContent) &&
                document.getElementById('op-order').textContent === 'Open parentorder at Ceremony' && document.getElementById('op-folder').textContent === 'Cancel';
            document.getElementById('op-order').click();
            await opening;
            await new Promise(res => setTimeout(res, 300));
            out.order = app.dirHandle === dir && Folders.scope === 'Ceremony' && app.viewMode === 'grid' &&
                app.viewFiles().length === 2 && app.files.length === 3;
            out.noNewJeditor = await sub.getDirectoryHandle('.jeditor').then(() => false, () => true);
            // Cancel: never a second project for the same photos; what's open stays
            const again = app.browseFolder();
            for (let i = 0; i < 50 && !Recents.isPromptOpen(); i++) await new Promise(res => setTimeout(res, 20));
            document.getElementById('op-folder').click();
            await again;
            await new Promise(res => setTimeout(res, 200));
            out.cancelled = app.dirHandle === dir && app.files.length === 3 && !(await sub.getDirectoryHandle('.jeditor').then(() => true, () => false));

            // ---- A folder with a project inside it ----
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const dialog = () => !document.getElementById('ui-dialog').classList.contains('hidden') ? document.getElementById('uid-text').textContent : '';
            const waitDialog = async () => { for (let i = 0; i < 100 && !dialog(); i++) await sleep(20); return dialog(); };
            const forgot = [];
            Recents.forget = async (id) => { forgot.push(id); };
            Recents.list = async () => [{ id: 'c', name: 'Ceremony', handle: sub, openedAt: 2 }];
            window.showDirectoryPicker = async () => dir;
            // Cancel: nothing opens
            await app.closeFolder();
            let opening2 = app.browseFolder();
            const said = await waitDialog();
            out.insideAsked = /has “Ceremony” in it/.test(said) && document.getElementById('uid-ok').textContent === 'Open parentorder as one project' &&
                document.getElementById('uid-alt').textContent === 'Open Ceremony';
            document.getElementById('uid-cancel').click();
            await opening2;
            out.insideCancel = !app.dirHandle;
            // The inner one
            opening2 = app.browseFolder();
            await waitDialog();
            document.getElementById('uid-alt').click();
            await opening2;
            for (let i = 0; i < 100 && app.dirHandle !== sub; i++) await sleep(20);
            out.innerOpened = app.dirHandle === sub && app.files.length === 2;
            // One project: the inner one off Recent, its .jeditor merged
            opening2 = app.browseFolder();
            await waitDialog();
            document.getElementById('uid-ok').click();
            await opening2;
            for (let i = 0; i < 100 && !(app.dirHandle === dir && forgot.length); i++) await sleep(20);
            for (let i = 0; i < 100 && await sub.getDirectoryHandle('.jeditor').then(() => true, () => false); i++) await sleep(20);
            out.whole = app.dirHandle === dir && app.files.length === 3 && forgot.join() === 'c' &&
                !(await sub.getDirectoryHandle('.jeditor').then(() => true, () => false));
            return out;
        });
        check('subfolder: opening a folder inside a known order offers the order', r.asked);
        check('subfolder: the order opens at that folder; no second .jeditor', r.order && r.noNewJeditor, JSON.stringify(r));
        check('subfolder: or Cancel, which opens nothing (no second project for the same photos)', r.cancelled, JSON.stringify(r));
        check('a project inside: asked, with Open it, One project or Cancel; Cancel opens nothing', r.insideAsked && r.insideCancel, JSON.stringify(r));
        check('a project inside: Open it opens the inner one', r.innerOpened);
        check('a project inside: one project takes it in (merged, off Recent)', r.whole, JSON.stringify(r));
        check('subfolder suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t2. A subfolder's own .jeditor is merged into the order's ----
    console.log('nested .jeditor merged');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('nestorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('nestorder', { create: true });
            const bytes = await makeRealJpeg(200, 140);
            const put = async (d, name, data = bytes) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([data])); await w.close();
            };
            await put(dir, 'a.jpg');
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            await put(sub, 'c1.jpg');
            await put(sub, 'c2.jpg');
            // Ceremony was opened on its own once: flags, a deleted photo, a cache
            const own = await sub.getDirectoryHandle('.jeditor', { create: true });
            await put(own, 'flags.json', JSON.stringify({ version: 1, flags: { 'c1.jpg': { star: true }, 'gone.jpg': { rescan: true } } }));
            await put(await own.getDirectoryHandle('trash', { create: true }), 'old.jpg');
            await put(await (await own.getDirectoryHandle('cache', { create: true })).getDirectoryHandle('thumbs', { create: true }), 'x.img', 'x');
            // The order already has a trashed photo with the same name
            const top = await dir.getDirectoryHandle('.jeditor', { create: true });
            await put(await top.getDirectoryHandle('trash', { create: true }), 'Ceremony - old.jpg');
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 100; i++) {
                if (await sub.getDirectoryHandle('.jeditor').then(() => false, () => true)) break;
                await sleep(30);
            }
            out.removed = await sub.getDirectoryHandle('.jeditor').then(() => false, () => true);
            const trash = [];
            for await (const e of (await top.getDirectoryHandle('trash')).values()) trash.push(e.name);
            out.trash = trash.sort().join(',');
            out.flag = Flags.has(app.files.find(f => f.relPath === 'Ceremony/c1.jpg'), 'star');
            await sleep(700);
            const saved = JSON.parse(await (await (await top.getFileHandle('flags.json')).getFile()).text()).flags;
            out.saved = !!(saved['Ceremony/c1.jpg'] && saved['Ceremony/c1.jpg'].star && saved['Ceremony/gone.jpg'] && saved['Ceremony/gone.jpg'].rescan);
            out.photos = app.files.length === 3;
            out.toast = [...document.querySelectorAll('.toast')].map(t => t.textContent).find(t => /Merged/.test(t)) || '';
            return out;
        });
        check('nested .jeditor: merged into the order\'s and removed', r.removed && r.photos, JSON.stringify(r));
        check('nested .jeditor: its deleted photos move to the order\'s trash, named after the folder', r.trash === 'Ceremony - old (2).jpg,Ceremony - old.jpg', r.trash);
        check('nested .jeditor: its flags join the order\'s under the folder\'s path', r.flag && r.saved);
        check('nested .jeditor: says so', /Merged the \.jeditor folder in “Ceremony” into this project's \(2 flags, 1 deleted photo\)/.test(r.toast), r.toast);
        check('nested .jeditor suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t2b. jEditor's own folders never open as a project ----
    console.log('data folders never open');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('dataorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('dataorder', { create: true });
            const bytes = await makeRealJpeg(200, 140);
            const put = async (d, name, data = bytes) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([data])); await w.close();
            };
            await put(dir, 'a.jpg');
            const own = await dir.getDirectoryHandle('.jeditor', { create: true });
            await put(own, 'edits.json', JSON.stringify({ version: 1, edits: {} }));
            const paint = await own.getDirectoryHandle('paint', { create: true });
            await put(paint, 'layer.png', bytes);
            // The Windows app's cache, chosen inside the project
            const cache = await dir.getDirectoryHandle('jEditor cache', { create: true });
            await put(cache, 'thumb.png', bytes);
            const dialog = () => !document.getElementById('ui-dialog').classList.contains('hidden') ? document.getElementById('uid-text').textContent : '';
            const waitDialog = async () => { for (let i = 0; i < 100 && !dialog(); i++) await sleep(20); return dialog(); };

            // Not known yet: refused, nothing opened
            Recents.list = async () => [];
            window.showDirectoryPicker = async () => own;
            let opening = app.browseFolder();
            out.unknownSaid = /where jEditor keeps/.test(await waitDialog());
            document.getElementById('uid-ok').click();
            await opening;
            out.unknownRefused = app.dirHandle !== own && !app.files.some(f => /layer/.test(f.name));

            // Known: the project is offered, and opens
            Recents.list = async () => [{ id: 'd', name: 'dataorder', handle: dir, openedAt: 1 }];
            opening = app.browseFolder();
            const said = await waitDialog();
            out.offered = /“dataorder”/.test(said) && document.getElementById('uid-ok').textContent === 'Open dataorder';
            document.getElementById('uid-ok').click();
            await opening;
            for (let i = 0; i < 100 && app.dirHandle !== dir; i++) await sleep(20);
            await sleep(200);
            out.opened = app.dirHandle === dir;
            // Neither .jeditor nor the cache folder shows as a folder or photos
            out.hidden = !app.files.some(f => /layer|thumb/.test(f.name)) && !Folders.map.has('jEditor cache') && !Folders.map.has('.jeditor')
                && ![...document.querySelectorAll('#grid-view .folder-tile, #grid-view [data-folder]')].some(el => /jEditor cache|\.jeditor/.test(el.textContent));

            // A folder inside .jeditor, dropped: refused too, the project offered
            window.showDirectoryPicker = async () => paint;
            opening = app.browseFolder();
            out.innerSaid = /“dataorder”/.test(await waitDialog());
            document.getElementById('uid-cancel').click();
            await opening;
            out.innerRefused = app.dirHandle === dir;

            // Never on Recent
            const before = (await Recents.all()).length;
            await Recents.save(own);
            out.notRemembered = (await Recents.all()).length === before;
            out.names = ['.jeditor', '.jeditor-trash', 'jEditor cache'].every(n => FolderCache.isDataName(n)) && !FolderCache.isDataName('Ceremony');
            return out;
        });
        check('data folders: .jeditor not known: refused, saying what it is', r.unknownSaid && r.unknownRefused, JSON.stringify(r));
        check('data folders: the project it belongs to is offered, and opens', r.offered && r.opened, JSON.stringify(r));
        check('data folders: .jeditor and jEditor cache aren\'t shown in the project', r.hidden);
        check('data folders: a folder inside .jeditor is refused too', r.innerSaid && r.innerRefused);
        check('data folders: never kept on Recent', r.notRemembered && r.names);
        check('data folders suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t3. Single view: the controls above the film strip fade away ----
    console.log('single view controls fade');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const dir = makeDir('Fade');
            for (let i = 1; i <= 3; i++) {
                const h = makeHandle(`f${i}.jpg`, await makeRealJpeg(300, 200), 'image/jpeg');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            app.CONTROLS_IDLE_MS = 150;
            await app.browseFolder();
            app.setView('single');
            const el = app.singleControls();
            out.shownFirst = !el.classList.contains('idle');
            await sleep(400);
            out.fades = el.classList.contains('idle');
            const move = (x, y) => document.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
            const rect = el.getBoundingClientRect();
            move(rect.left + rect.width / 2, rect.top + rect.height / 2);
            out.back = !el.classList.contains('idle');
            await sleep(400);
            out.staysWhileNear = !el.classList.contains('idle');
            move(rect.left + rect.width / 2, 60);
            await sleep(400);
            out.fadesAfterLeaving = el.classList.contains('idle');
            // Customize controls can turn them off altogether
            const box = document.getElementById('cust-single-controls');
            box.checked = false;
            box.dispatchEvent(new Event('change'));
            out.off = getComputedStyle(el).display === 'none' && app.uiPrefs.singleControls === false;
            move(rect.left + rect.width / 2, rect.top + rect.height / 2);
            out.staysOff = getComputedStyle(el).display === 'none';
            app.setView('grid');
            app.setView('single');
            out.offAfterViews = getComputedStyle(el).display === 'none';
            box.checked = true;
            box.dispatchEvent(new Event('change'));
            out.onAgain = getComputedStyle(el).display !== 'none' && !el.classList.contains('idle');
            return out;
        });
        check('single view controls: shown, then fade after a few seconds', r.shownFirst && r.fades, JSON.stringify(r));
        check('single view controls: back while the pointer is there, fade once it leaves', r.back && r.staysWhileNear && r.fadesAfterLeaving, JSON.stringify(r));
        check('single view controls: can be turned off in Customize controls, and on again', r.off && r.staysOff && r.offAfterViews && r.onAgain, JSON.stringify(r));
        check('single view controls suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4. Folder details and storage size ----
    console.log('folder details');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('infoorder', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('infoorder', { create: true });
            const put = async (d, name, data) => {
                const fh = await d.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([data])); await w.close();
            };
            const jpg = await makeRealJpeg(200, 140);
            await put(dir, 'a.jpg', jpg);
            await put(dir, 'b.jpg', jpg);
            await put(dir, 'c.png', await makeRealPng(120, 80, 300));
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            await put(sub, 'c1.jpg', jpg);
            const trash = await (await dir.getDirectoryHandle('.jeditor', { create: true })).getDirectoryHandle('trash', { create: true });
            await put(trash, 'gone.jpg', new Uint8Array(5000));
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.setView('grid');
            const rows = () => {
                const dts = [...document.querySelectorAll('#info-list dt')].map(x => x.textContent);
                const dds = [...document.querySelectorAll('#info-list dd')].map(x => x.textContent);
                return Object.fromEntries(dts.map((k, i) => [k.trim(), dds[i]]));
            };
            const title = () => document.querySelector('#info-panel h3').textContent;
            const total = app.files.reduce((n, f) => n + f.size, 0);

            // I in the grid: the order
            app.selection = new Set([app.files[0]]);
            app.updateSelectionUI();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
            await sleep(50);
            let r1 = rows();
            out.order = title() === 'Project' && r1.Photos === '4' && r1.Size === app.formatBytes(total) && r1.Folders === '1' && /JPEG 3 · PNG 1/.test(r1.Types);
            for (let i = 0; i < 50 && rows()['.jeditor'] === 'Adding up…'; i++) await sleep(30);
            r1 = rows();
            out.own = r1['.jeditor'] === app.formatBytes(5000) && /1 photo/.test(r1.Trash || '');
            // The grid scrolls on under Info, its scroll bar at the window's
            // right edge; the tiles keep clear of the card (the owner, 24 November)
            {
                const grid = document.getElementById('grid-view'), ui = document.getElementById('main-interface');
                const gr = grid.getBoundingClientRect(), panel = document.getElementById('info-panel').getBoundingClientRect();
                const tiles = [...grid.querySelectorAll('.grid-item')].map(t => t.getBoundingClientRect().right);
                out.gridUnder = ui.classList.contains('info-open') && Math.abs(gr.right - ui.getBoundingClientRect().right) <= 1
                    && tiles.length > 0 && Math.max(...tiles) <= panel.left;
                out.gridUnderWhy = JSON.stringify({ grid: gr.right, ui: ui.getBoundingClientRect().right, panel: panel.left, tiles: Math.max(...tiles) });
            }
            // Several selected: the selection
            app.selection = new Set(app.files.slice(0, 2));
            app.updateSelectionUI();
            await sleep(50);
            out.selection = title() === 'Selection' && rows().Photos === '2';
            // A folder, with the whole order underneath
            Folders.setScope('Ceremony');
            app.selection.clear();
            app.updateSelectionUI();
            await sleep(50);
            const r2 = rows();
            out.folder = title() === 'Folder' && r2.Name === 'Ceremony' && r2.Photos === '1' && /4 photos/.test(r2['Whole project'] || '');
            out.railTotal = document.getElementById('fr-total').textContent === `1 photo · ${app.formatBytes(app.files.find(f => f.name === 'c1.jpg').size)}`;
            // Folder Info from the folder menu, then single view shows the photo
            Folders.setScope(null);
            Folders.contextItems('Ceremony').find(i => i[0] === 'Folder info')[1]();
            await sleep(50);
            out.menu = title() === 'Folder' && rows().Name === 'Ceremony';
            app.setView('single');
            await sleep(80);
            out.single = title() === 'File info' && rows().Name === app.currentFile.name;
            // The glass card: the flags to click, the photo moved over beside it
            await sleep(100);
            const extra = document.getElementById('info-extra');
            out.card = !!extra && !extra.hidden && !!extra.querySelector('.info-flags .ctx-flag.fl-star')
                && document.getElementById('main-interface').classList.contains('info-open')
                && parseFloat(getComputedStyle(document.getElementById('image-container')).paddingRight) >= 300;
            extra.querySelector('.ctx-flag.fl-star').click();
            await sleep(50);
            out.cardFlag = Flags.has(app.currentFile, 'star') && !!document.querySelector('#info-extra .ctx-flag.fl-star.on');
            Flags.apply('star', [app.currentFile]);
            // It stops above the film strip, with room, as Adjust's card;
            // the photo starts under the top pills, never under them
            const strip = document.getElementById('thumbnail-strip');
            const ib = document.getElementById('info-panel').getBoundingClientRect();
            const room = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gutter'));
            out.cardRoom = room >= 10 && !strip.classList.contains('hidden') && ib.bottom <= strip.getBoundingClientRect().top - Math.min(12, room);
            const pillB = document.querySelector('header .file-info').getBoundingClientRect().bottom;
            out.underPills = app.viewBox().top >= pillB + 8
                && document.getElementById('current-image').getBoundingClientRect().top >= pillB + 8;
            // Zoomed in, it fills the window to the top, under the pills
            const ic = document.getElementById('image-container'), ci = document.getElementById('current-image');
            ci.classList.add('follow');
            const vb = app.viewBox();
            app.zoomTo(2 * Math.max(vb.width / ci.offsetWidth, vb.height / ci.offsetHeight));
            await sleep(50);
            const icR = ic.getBoundingClientRect(), ciR = ci.getBoundingClientRect();
            out.zoomTop = icR.top < pillB && ciR.top <= icR.top + 1 && ciR.right >= icR.right - 1;
            app.zoomTo(1);
            await sleep(50);
            ci.classList.remove('follow');
            out.fitAgain = ci.getBoundingClientRect().top >= pillB + 8;
            app.toggleInfoPanel(false);
            out.cardShut = !document.getElementById('main-interface').classList.contains('info-open');
            out.gb = app.formatBytes(3 * 1024 * 1024 * 1024) === '3.00 GB';
            return out;
        });
        check('folder details: I in the grid shows the project: photos, size, folders, types', r.order, JSON.stringify(r));
        check('folder details: how much room .jeditor takes, trash counted', r.own, JSON.stringify(r));
        check('folder details: with Info open the grid scrolls under it, its scroll bar at the window\'s edge, the tiles clear of it', r.gridUnder, r.gridUnderWhy);
        check('folder details: a selection, a folder with the whole project, Folder Info in the menu', r.selection && r.folder && r.menu, JSON.stringify(r));
        check('folder details: total under the folder list; single view still shows the photo', r.railTotal && r.single && r.gb, JSON.stringify(r));
        check('Info is a glass card: the photo moves over beside it; its flags change the photo\'s', r.card && r.cardFlag && r.cardShut, JSON.stringify([r.card, r.cardFlag, r.cardShut]));
        check('... it stops above the film strip with room round it; the photo fits under the top pills', r.cardRoom && r.underPills, JSON.stringify([r.cardRoom, r.underPills]));
        check('... zoomed in, the photo fills the window to the top and under Info, under the pills; back at Fit, clear of them again', r.zoomTop && r.fitAgain, JSON.stringify([r.zoomTop, r.fitAgain]));
        check('folder details suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4a0. Adjust's and Paint's panel: its edge drags it ----
    // A real drag on the panel's inner edge makes it wider, in Adjust and
    // Paint. The panel floats over the photo and lay over most of its own
    // edge, so a drag there did nothing (the owner, beta 173)
    console.log('sidebars: Adjust\'s and Paint\'s panel edge drags it');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 760 });
        await page.evaluate(async () => {
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('paneledge', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('paneledge', { create: true });
            for (let i = 1; i <= 2; i++) { const fh = await dir.getFileHandle(`p${i}.jpg`, { create: true }); const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(600, 400)])); await w.close(); }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 60 && app.files.length < 2; i++) await new Promise(r => setTimeout(r, 50));
        });
        const misses = [];
        for (const mode of ['adjust', 'paint']) {
            await page.evaluate(async (m) => { await Modes.go(m); app.setSideWidth(m, null); app.showPanel(m, true); }, mode);
            await page.waitForTimeout(1200);
            const g = await page.evaluate((m) => {
                const e = document.querySelector(`.${m === 'adjust' ? 'adj' : 'paint'}-body > .side-grip`);
                const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
                const top = document.elementFromPoint(x, y);
                return { x, y, onTop: top === e, top: top ? (top.id || String(top.className)) : '', w: document.getElementById(m === 'adjust' ? 'adj-panel' : 'paint-panel').getBoundingClientRect().width };
            }, mode);
            await page.mouse.move(g.x, g.y);
            await page.mouse.down();
            for (let i = 1; i <= 10; i++) await page.mouse.move(g.x - 6 * i, g.y);
            await page.mouse.up();
            await page.waitForTimeout(200);
            const w = await page.evaluate((m) => document.getElementById(m === 'adjust' ? 'adj-panel' : 'paint-panel').getBoundingClientRect().width, mode);
            if (!g.onTop) misses.push(`${mode}: ${g.top} lies over its edge`);
            if (w < g.w + 40) misses.push(`${mode}: ${Math.round(g.w)} → ${Math.round(w)}`);
            await page.evaluate((m) => { app.setSideWidth(m, null); app.saveUiPrefs(); }, mode);
        }
        check('sidebars: a drag on Adjust\'s and Paint\'s panel edge widens it, nothing over the edge', misses.length === 0, misses.join('; '));
        check('panel edge suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4a1. Settings → Toolbar: Adjust's and Paint's buttons ----
    // Which of their buttons are on their pill (the rest under ⋯): the same
    // setting the Mac's Customize Toolbar sheet changes (mac/bridge.js)
    console.log('settings: Adjust\'s and Paint\'s toolbar buttons');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 760 });
        const r = await page.evaluate(async () => {
            const out = {};
            app.toggleCustomizePanel(true);
            if (app.showSettingsPage) app.showSettingsPage('toolbar');
            const rows = [...document.querySelectorAll('#mode-bar-list li')];
            out.rows = rows.map(li => li.querySelector('.cust-name').textContent + '=' + li.querySelector('select').value).join('|');
            const reset = rows.find(li => li.dataset.key === 'adjust:reset').querySelector('select');
            reset.value = 'main';
            reset.dispatchEvent(new Event('change'));
            const undo = document.querySelector('#mode-bar-list li[data-key="paint:undo"] select');
            undo.value = 'more';
            undo.dispatchEvent(new Event('change'));
            out.pref = JSON.stringify(app.uiPrefs.modeBar);
            out.resetOn = document.getElementById('adj-reset').classList.contains('on-bar');
            out.undoOff = document.getElementById('paint-undo').classList.contains('off-bar');
            const saved = JSON.parse(localStorage.getItem('jeditor.ui'));
            out.saved = JSON.stringify(saved.modeBar);
            document.getElementById('cust-reset').click();
            out.reset = JSON.stringify(app.uiPrefs.modeBar);
            app.toggleCustomizePanel(false);
            return out;
        });
        check('settings: Toolbar lists Adjust\'s and Paint\'s buttons, Before, Undo and Redo on to start with', r.rows === 'Adjust: Before and after=main|Adjust: Reset=more|Adjust: Copy adjustments=more|Adjust: Paste adjustments=more|Paint: Undo=main|Paint: Redo=main', r.rows);
        check('... a change there puts a button on its pill or under ⋯, and is kept', r.pref === '{"adjust":["before","reset"],"paint":["redo"]}' && r.resetOn && r.undoOff && r.saved === r.pref, JSON.stringify(r));
        check('... Reset toolbar layout puts them back', r.reset === '{"adjust":["before"],"paint":["undo","redo"]}', r.reset);
        check('mode bar settings: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4a. Home: Settings clicks, every time ----
    // Real clicks on Home's Settings: right after jEditor starts, with the
    // window settling as it opens (a resize just after the click), back on
    // Home with Ctrl+Shift+H, and after What's new is closed. A resize just
    // as its menu opened closed it again, so the click seemed to do nothing
    // (the owner, beta 173: "sometimes won't click", on several systems)
    console.log('home: Settings clicks, every time');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1280, height: 800 });
        const gear = () => page.evaluate(() => {
            const b = document.getElementById('btn-settings-start');
            const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            const top = document.elementFromPoint(x, y);
            return { x, y, onTop: !!top && b.contains(top), top: top ? `${top.tagName}#${top.id}.${[...top.classList].join('.')}` : '' };
        });
        const menuOpen = () => page.evaluate(() => !!document.getElementById('context-menu'));
        const misses = [];
        const tryIt = async (name, after) => {
            const g = await gear();
            if (!g.onTop) misses.push(`${name}: ${g.top} lies over it`);
            await page.mouse.click(g.x, g.y);
            if (after) await after();
            await page.waitForTimeout(300);
            if (!await menuOpen()) misses.push(`${name}: no menu`);
            await page.keyboard.press('Escape');
            await page.waitForTimeout(150);
        };
        await tryIt('just started, the window settling', () => page.setViewportSize({ width: 1260, height: 790 }));
        await page.evaluate(async () => {
            const dir = makeDir('Settle');
            for (let i = 1; i <= 2; i++) { const f = makeFakeFile(`p${i}.jpg`, makeJpegBytes(), 'image/jpeg'); dir._files.set(`p${i}.jpg`, f.handle); }
            await app.openDirectory(dir);
        });
        await page.waitForTimeout(600);
        await page.keyboard.press('Control+Shift+H');
        await page.waitForFunction(() => !document.getElementById('drop-zone').classList.contains('hidden'), null, { timeout: 10000 }).catch(() => null);
        await tryIt('back on Home (Ctrl+Shift+H)');
        await page.evaluate(() => document.getElementById('btn-whatsnew-start').click());
        await page.waitForTimeout(500);
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        await tryIt('What\'s new closed');
        // ...and the window resized a while after, it closes, as before
        const g = await gear();
        await page.mouse.click(g.x, g.y);
        await page.waitForTimeout(800);
        await page.setViewportSize({ width: 1280, height: 800 });
        await page.waitForTimeout(200);
        const closedLater = !await menuOpen();
        check('home: Settings opens its menu on a real click: just started (the window settling), back on Home, after What\'s new', misses.length === 0, misses.join('; '));
        check('... a resize a while after it opened still closes it', closedLater);
        check('home Settings suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4b. Home: a project clicked opens ----
    // A project opened once lies on the home page as a stack; jEditor
    // opened again, a real click on it (the mouse, so whatever lies over
    // it would take the click instead) opens it in the viewer
    console.log('home: a project clicked opens');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1280, height: 860 });
        await page.evaluate(async () => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('homeclick', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('homeclick', { create: true });
            const fh = await dir.getFileHandle('a.jpg', { create: true });
            const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(400, 300)])); await w.close();
            // (and two for the guard below: the page's helpers are gone after the reload)
            for (const name of ['guard-stuck', 'guard-failing']) {
                try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
                const d = await opfs.getDirectoryHandle(name, { create: true });
                const gh = await d.getFileHandle('x.jpg', { create: true });
                const gw = await gh.createWritable(); await gw.write(new Blob([await makeRealJpeg(200, 150)])); await gw.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 60 && app.files.length < 1; i++) await sleep(50);
            await sleep(400); // (kept in Recent)
        });
        await page.reload();
        await page.waitForFunction(() => typeof app !== 'undefined' && !!document.querySelector('#recent-list .recent-open'), null, { timeout: 10000 }).catch(() => null);
        await page.waitForTimeout(300);
        const at = await page.evaluate(() => {
            const b = document.querySelector('#recent-list .recent-open');
            if (!b) return null;
            const r = b.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
            const top = document.elementFromPoint(x, y);
            return { x, y, onTop: !!top && b.contains(top), top: top ? `${top.tagName}#${top.id}.${[...top.classList].join('.')}` : '' };
        });
        if (at) await page.mouse.click(at.x, at.y);
        const opened = at && await page.waitForFunction(() => !app.isLoading && app.files.length === 1 && document.body.dataset.view === 'single'
            && !document.getElementById('main-interface').classList.contains('hidden'), null, { timeout: 10000 }).then(() => true).catch(() => false);
        check('home: the project is a stack on the page, nothing over it', !!at && at.onTop, JSON.stringify(at));
        check('... clicked, it opens in the viewer', !!opened, JSON.stringify(await page.evaluate(() => ({ files: app.files.length, view: document.body.dataset.view, loading: app.isLoading }))));
        // Looking for the project a folder is in can't hold an open up: stuck
        // for ever, or failing (something an older jEditor kept), the folder
        // still opens on its own
        const guard = await page.evaluate(async () => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            const mk = (name) => opfs.getDirectoryHandle(name);
            const was = { containing: Recents.containing, ms: Recents.CONTAINING_MS };
            const opened = async (d) => {
                window.showDirectoryPicker = async () => d;
                const t = performance.now();
                // (not awaited: stuck, it would never come back)
                app.browseFolder();
                for (let i = 0; i < 60 && !(app.dirHandle === d && !app.isLoading && app.files.length === 1); i++) await sleep(50);
                return app.dirHandle === d && app.files.length === 1 && Math.round(performance.now() - t);
            };
            Recents.CONTAINING_MS = 300;
            Recents.containing = () => new Promise(() => { });
            const stuck = await opened(await mk('guard-stuck'));
            Recents.containing = async () => { throw new Error('an old record'); };
            const failing = await opened(await mk('guard-failing'));
            Recents.containing = was.containing;
            Recents.CONTAINING_MS = was.ms;
            app._openGen = (app._openGen || 0) + 1; // (one left stuck, without the guard, stops)
            return { stuck, failing };
        });
        check('... looking for its project stuck or failing, a folder still opens', !!guard.stuck && !!guard.failing && guard.stuck < 3000, JSON.stringify(guard));
        // In the apps folders are told apart by their paths (network drives:
        // Z:, \\server\share), never by asking the folders, which on Z: in
        // WebView2 158 never answered (the owner's log, 22 November)
        const paths = await page.evaluate(async () => {
            const out = {};
            const w = (a, b) => JSON.stringify(Recents.within(a, b));
            out.within = [
                w('Z:\\Archive Scan Jobs', 'z:/archive scan jobs/vandenberg/Ceremony') === '["vandenberg","Ceremony"]',
                w('Z:\\Archive Scan Jobs\\', 'Z:\\Archive Scan Jobs\\vandenberg') === '["vandenberg"]',
                w('Z:\\', 'Z:\\Lab Temp\\11-19') === '["Lab Temp","11-19"]',
                w('\\\\server\\share\\Jobs', '\\\\SERVER\\share\\jobs\\Smith') === '["Smith"]',
                w('Z:\\Archive', 'Z:\\Archive2\\x') === 'null',
                w('Z:\\Archive', 'Z:\\Archive') === 'null',
                w('Z:\\Archive', 'Y:\\Archive\\x') === 'null',
                w('/Users/me/Orders', '/Users/me/Orders/Smith') === '["Smith"]',
                w(undefined, 'Z:\\x') === 'null'
            ];
            // The apps (a stand-in): the folders' paths from the app, and
            // folders that never answer when asked
            const asked = [];
            const never = (name) => ({
                kind: 'directory', name,
                resolve: () => { asked.push('resolve'); return new Promise(() => { }); },
                isSameEntry: () => { asked.push('isSameEntry'); return new Promise(() => { }); }
            });
            const jobs = never('Archive Scan Jobs'), lab = never('Lab Temp'), old = never('Old');
            const van = never('vandenberg'), day = never('11-19');
            const where = new Map([[jobs, 'Z:\\Archive Scan Jobs'], [lab, 'Z:\\Lab Temp'], [van, 'Z:\\Archive Scan Jobs\\vandenberg'], [day, 'Z:\\Lab Temp\\11-19']]);
            const was = { native: FolderCache.native, list: Recents.list };
            FolderCache.native = () => ({ folderPath: async (h) => where.get(h) || null });
            Recents.list = async () => [
                { id: '1', name: 'Archive Scan Jobs', handle: jobs, path: 'Z:\\Archive Scan Jobs', openedAt: 3 },
                { id: '2', name: 'Old', handle: old, openedAt: 2 }, // (kept before paths were)
                { id: '3', name: 'Lab Temp', handle: lab, path: 'Z:\\Lab Temp', openedAt: 1 }
            ];
            try {
                const t = performance.now();
                const a = await Recents.containing(van);
                const b = await Recents.containing(day);
                const c = await Recents.containing(jobs);
                const same = await Recents.sameFolder({ name: 'Lab Temp', handle: lab, path: 'z:/lab temp/' }, never('Lab Temp'), 'Z:\\Lab Temp');
                out.found = !!a && a.rec.id === '1' && a.path === 'vandenberg' && !!b && b.rec.id === '3' && b.path === '11-19' && c === null && same;
                out.ms = Math.round(performance.now() - t);
            } finally {
                FolderCache.native = was.native;
                Recents.list = was.list;
            }
            out.asked = asked;
            return out;
        });
        check('... paths: inside a project on a mapped drive, a share or a disk, any case or slash; never a look-alike', paths.within.every(Boolean), JSON.stringify(paths.within));
        check('... the apps: its project found by path at once, the folders never asked (they don\'t answer on a network drive)', paths.found && paths.asked.length === 0 && paths.ms < 500, JSON.stringify(paths));
        // A Recent project clicked in the apps opens by its path, as Open
        // folder does: the handle kept for it is never asked (its permission
        // and listing never answered on Z: in WebView2 158: the owner's
        // beta 154, a click that did nothing). One kept before paths were
        // finds its path from the folders the app has seen by that name
        const recent = await page.evaluate(async () => {
            const asked = [], opened = [], lines = [];
            const never = (name) => ({
                kind: 'directory', name,
                queryPermission: () => { asked.push('queryPermission'); return new Promise(() => { }); },
                requestPermission: () => { asked.push('requestPermission'); return new Promise(() => { }); },
                values: () => { asked.push('values'); return { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => { }) }) }; },
                isSameEntry: () => { asked.push('isSameEntry'); return new Promise(() => { }); },
                resolve: () => { asked.push('resolve'); return new Promise(() => { }); }
            });
            const was = { native: FolderCache.native, tx: Recents.tx };
            const saved = [];
            FolderCache.native = () => ({
                openPath: async (p) => { opened.push(p); return true; },
                pathsNamed: async (n) => n === 'vandenberg' ? ['Z:\\Archive Scan Jobs\\vandenberg'] : n === 'Twice' ? ['Z:\\a\\Twice', 'Y:\\Twice'] : [],
                folderPath: async () => null,
                log: (level, text) => lines.push(text)
            });
            const old = { id: 'b', name: 'vandenberg', handle: never('vandenberg') };
            Recents.tx = async (mode, fn) => {
                const req = fn({ get: (id) => ({ result: id === 'b' ? old : undefined }), put: (r) => saved.push(r.path) });
                if (req && req.onsuccess) req.onsuccess();
                return req ? req.result : true;
            };
            try {
                await Recents.open({ id: 'a', name: 'Smith', handle: never('Smith'), path: '\\\\mc-S1-labnas1\\general\\Smith' });
                await Recents.open(old);
            } finally {
                FolderCache.native = was.native;
                Recents.tx = was.tx;
            }
            return { asked, opened, saved, clicked: lines.filter(l => /clicked/.test(l)).length };
        });
        check('... the apps: a Recent project opens by its path (a share, or found for one kept before), its kept handle never asked', recent.asked.length === 0
            && JSON.stringify(recent.opened) === JSON.stringify(['\\\\mc-S1-labnas1\\general\\Smith', 'Z:\\Archive Scan Jobs\\vandenberg'])
            && JSON.stringify(recent.saved) === JSON.stringify(['Z:\\Archive Scan Jobs\\vandenberg']) && recent.clicked === 2, JSON.stringify(recent));
        // Recent kept on disk too (the apps): the page's storage cleared (the
        // owner had to clear it, and lost every project), Recent comes back:
        // the first time from each project's order.json in the app's
        // storage, then from recent.json, which follows Recent (a project
        // taken off stays off). Projects on Z: and a share, opened by path
        const durable = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('appstore', { recursive: true }); } catch (e) { /* fresh */ }
            const store = await opfs.getDirectoryHandle('appstore', { create: true });
            const write = async (dir, name, data) => {
                const fh = await dir.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(JSON.stringify(data)); await w.close();
            };
            await write(await store.getDirectoryHandle('vandenberg-1a2b', { create: true }), 'order.json', { path: 'Z:\\Archive Scan Jobs\\vandenberg', name: 'vandenberg', openedAt: 2000 });
            await write(await store.getDirectoryHandle('11-19-3c4d', { create: true }), 'order.json', { path: '\\\\mc-S1-labnas1\\general\\Lab Temp\\11-19', name: '11-19', openedAt: 1000 });
            await store.getDirectoryHandle('not-a-project', { create: true });
            const opened = [];
            const was = FolderCache.native;
            FolderCache.native = () => ({
                dataDir: async () => store,
                openPath: async (p) => { opened.push(p); return true; },
                folderPath: async () => null,
                pathsNamed: async () => [],
                log: () => { }
            });
            const wipe = async () => { const all = await Recents.all(); await Recents.tx('readwrite', s => all.forEach(r => s.delete(r.id))); };
            const disk = async () => { try { return JSON.parse(await (await (await store.getFileHandle('recent.json')).getFile()).text()).folders.map(f => f.name); } catch (e) { return null; } };
            try {
                // (a folder opened just before, guard-failing, may still be
                // being added to Recent: after the wipe it came back. Its
                // open adds it a little after its photos are listed, so
                // Recents.saving can still be empty here: wait for it there)
                for (let i = 0; i < 400 && !(await Recents.list()).some(r => r.name === 'guard-failing'); i++) await sleep(50);
                if (Recents.saving) await Recents.saving;
                await wipe();
                out.first = await Recents.restore();
                const list = await Recents.list();
                out.names = list.map(r => r.name);
                out.paths = list.every(r => r.path && !r.handle);
                out.disk = await disk();
                await Recents.render();
                await sleep(50);
                out.stacks = document.querySelectorAll('#recent-list .recent-open').length;
                await Recents.open(list[0]);
                out.opened = opened.slice();
                // Taken off Recent: off the file too, and stays off
                await Recents.forget(list.find(r => r.name === '11-19').id);
                out.afterForget = await disk();
                await wipe();
                out.second = await Recents.restore();
                out.namesAgain = (await Recents.list()).map(r => r.name);
                // Reset jEditor (reset.js) forgets it on disk too: nothing comes back
                await Recents.clearDisk();
                await wipe();
                out.afterReset = await Recents.restore();
            } finally {
                FolderCache.native = was;
                await wipe();
                await Recents.render();
            }
            return out;
        });
        check('... Recent kept on disk: wiped from the page, its projects come back (the first time from their folders in the app\'s storage), opened by path', durable.first === 2
            && JSON.stringify(durable.names) === '["vandenberg","11-19"]' && durable.paths && JSON.stringify(durable.disk) === '["vandenberg","11-19"]' && durable.stacks === 2
            && JSON.stringify(durable.opened) === JSON.stringify(['Z:\\Archive Scan Jobs\\vandenberg']), JSON.stringify(durable));
        check('... then from recent.json, which follows Recent: a project taken off stays off', JSON.stringify(durable.afterForget) === '["vandenberg"]'
            && durable.second === 1 && JSON.stringify(durable.namesAgain) === '["vandenberg"]', JSON.stringify(durable));
        check('... Reset jEditor forgets it on disk too (Recents.clearDisk): nothing comes back, not even from the projects\' folders', durable.afterReset === 0, JSON.stringify(durable));
        // Taken off Recent while something's still being kept for it, each held
        // up on purpose: its pictures being made, its open being added, and
        // two writes of recent.json at once. It came back (a flaky run here
        // showed it: guard-failing, back after the wipe)
        const late = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            const store = await opfs.getDirectoryHandle('appstore', { create: true });
            const names = async () => (await Recents.list()).map(r => r.name).join();
            const disk = async () => JSON.parse(await (await (await store.getFileHandle('recent.json')).getFile()).text()).folders.map(f => f.name).join();
            const gate = () => { const g = { held: 0 }; g.wait = new Promise(res => { g.open = res; }); return g; };
            const reached = async (g) => { for (let i = 0; i < 100 && !g.held; i++) await sleep(20); return g.held > 0; };
            const dir = app.dirHandle, was = { native: FolderCache.native, same: Recents.sameFolder, list: Recents.list };
            const id = async () => (await Recents.list())[0].id;
            FolderCache.native = () => ({ dataDir: async () => store, folderPath: async () => 'Z:\\late', log: () => { } });
            try {
                if (Recents.saving) await Recents.saving;
                await Recents.save(dir);
                out.start = await names();
                // Its pictures, found their stack, then it's taken off
                for (let i = 0; i < 100 && !app.files[0].thumbnailUrl; i++) await sleep(50);
                let g = gate();
                Recents.sameFolder = async function (...a) { const r = await was.same.apply(this, a); g.held++; await g.wait; return r; };
                const thumbs = Recents.putThumbs(dir, [app.files[0].thumbnailUrl]);
                out.held = [await reached(g)];
                Recents.sameFolder = was.same;
                await Recents.forget(await id());
                g.open();
                await thumbs;
                out.pictures = await names();
                // Opened again, being added, then taken off
                await Recents.save(dir);
                g = gate();
                Recents.sameFolder = async function (...a) { const r = await was.same.apply(this, a); g.held++; await g.wait; return r; };
                const adding = Recents.remember(dir);
                out.held.push(await reached(g));
                Recents.sameFolder = was.same;
                await Recents.forget(await id());
                g.open();
                await adding;
                await Recents.saving;
                out.adding = await names();
                out.addingDisk = await disk();
                // ...and opened after it was taken off: kept
                await Recents.remember(dir);
                out.again = await names();
                // An older write of the list, held up with it still in
                g = gate();
                Recents.list = async function () { const l = await was.list.call(this); g.held++; await g.wait; return l; };
                const older = Recents.writeDisk();
                out.held.push(await reached(g));
                Recents.list = was.list;
                const off = Recents.forget(await id());
                await sleep(300);
                g.open();
                await Promise.all([older, off]);
                out.disk = await disk();
            } finally {
                Recents.sameFolder = was.same;
                Recents.list = was.list;
                await Recents.saving;
                FolderCache.native = was.native;
            }
            return out;
        });
        check('... taken off Recent while its pictures are being kept: it stays off', late.start === 'guard-failing' && late.held[0] && late.pictures === '', JSON.stringify(late));
        check('... or while its open is still being added: off, on disk too; opened again after, it\'s kept', late.held[1] && late.adding === '' && late.addingDisk === '' && late.again === 'guard-failing', JSON.stringify(late));
        check('... two writes of recent.json at once: the last one\'s list is what\'s kept', late.held[2] && late.disk === '', JSON.stringify(late));
        check('home suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t4c. Unsaved edits (unsaved.js) ----
    // "12 unsaved": photos edited since they were last saved over the
    // original or exported. Edit: counted; Export: not; edit again: counted;
    // Write edits to file: not; Ctrl+Z of it: counted. In the corner with
    // the sidebar closed, at its bottom when it's open; Show these photos
    // filters the grid; the exported mark is kept with the project; nothing
    // counted when edits go into the photos as they're made
    console.log('unsaved edits');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1280, height: 860 });
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const frame = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
            const opfs = await navigator.storage.getDirectory();
            keepEdits(true); // (test pages start with edits going into the photos)
            try { await opfs.removeEntry('unsavedproj', { recursive: true }); } catch (e) { /* fresh */ }
            try { await opfs.removeEntry('unsaved-out', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('unsavedproj', { create: true });
            const outDir = await opfs.getDirectoryHandle('unsaved-out', { create: true });
            for (const n of ['a.jpg', 'b.jpg', 'c.jpg']) {
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([await makeRealJpeg(240, 160)])); await w.close();
            }
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 60 && app.files.length < 3; i++) await sleep(50);
            app.setView('grid');
            await sleep(200);
            const pill = document.getElementById('unsaved-pill'), side = document.getElementById('unsaved-side');
            const shown = (el) => !el.classList.contains('hidden') && el.getClientRects().length > 0;
            const state = () => ({ n: Unsaved.files().length, pill: shown(pill) ? pill.textContent : null, side: shown(side) ? side.textContent : null });
            const turn = { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } };
            const [a, b] = app.files;
            if (Folders.railOpen()) Folders.toggleRail();
            await sleep(300);
            out.none = state();
            // Edited: counted, its thumbnail's dot amber
            Edits.set([{ file: a, edit: turn }, { file: b, edit: { ...turn, q: 2 } }], 'turn');
            await frame();
            out.edited = state();
            out.dot = !!(a._gridEl && a._gridEl.querySelector('.tile-edit.unsaved'));
            // Selected, the dot's beside the check, not under it (the design review)
            app.selection = new Set([a]); app.updateSelectionUI();
            await frame();
            const dotR = a._gridEl.querySelector('.tile-edit').getBoundingClientRect(), tileR = a._gridEl.getBoundingClientRect();
            out.beside = a._gridEl.classList.contains('selected') && dotR.left - tileR.left >= 28;
            app.selection.clear(); app.updateSelectionUI();
            // The pill: bottom left, on the bottom row with the selection
            // pill (the owner's arrow), not over it
            await Promise.all(pill.getAnimations().map(an => an.finished.catch(() => { }))); // (it slides in)
            const pr = pill.getBoundingClientRect(), gc = document.getElementById('grid-controls').getBoundingClientRect();
            out.corner = pr.left < 40 && Math.abs((pr.top + pr.bottom) / 2 - (gc.top + gc.bottom) / 2) < 3;
            // ...and its look: the size slider's pill (height, glass, shadow, type)
            const pc = getComputedStyle(pill), cc = getComputedStyle(document.getElementById('grid-controls'));
            out.same = ['height', 'borderRadius', 'backgroundColor', 'borderTopColor', 'boxShadow', 'backdropFilter', 'fontSize', 'fontWeight'].filter(k => pc[k] !== cc[k]);
            // Exported: not counted, the dot back to plain
            await app.exportCopies([a], { dir: outDir, where: 'a folder', maxEdge: 0 });
            await frame();
            out.exported = state();
            out.dotPlain = !!(a._gridEl && a._gridEl.querySelector('.tile-edit:not(.unsaved)'));
            // Kept with the project: the edits read again, a is still exported
            await Edits.save();
            await Edits.load();
            await frame();
            out.reloaded = [Unsaved.is(app.files.find(f => f.name === 'a.jpg')), Unsaved.is(app.files.find(f => f.name === 'b.jpg'))];
            // Edited again: counted again
            const a2 = app.files.find(f => f.name === 'a.jpg');
            Edits.set([{ file: a2, edit: { ...turn, q: 3 } }], 'turn');
            await frame();
            out.again = state();
            // Written into the file: not counted; Ctrl+Z (the original back): counted
            await app.saveEdits([a2]);
            await sleep(300);
            await frame();
            out.written = state();
            await app.undo();
            await sleep(300);
            await frame();
            out.undone = state();
            // The sidebar open: the count at its bottom, not in the corner
            Folders.toggleRail();
            await sleep(400);
            out.inRail = state();
            const rr = document.getElementById('folder-rail').getBoundingClientRect(), sr = side.getBoundingClientRect();
            out.railBottom = sr.left >= rr.left && sr.right <= rr.right && rr.bottom - sr.bottom < 40;
            Folders.toggleRail();
            await sleep(300);
            // Adjust and Paint have Done: no pill there, the sidebar closed
            await app.enterAdjust(app.files.find(f => f.name === 'b.jpg'));
            await sleep(500);
            out.adjust = shown(pill);
            await Modes.go('photos');
            await sleep(400);
            if (app.viewMode !== 'grid') app.setView('grid');
            await sleep(200);
            // The menu: Save over originals · Export… · Show these photos
            pill.click();
            await sleep(100);
            out.menu = [...document.querySelectorAll('#context-menu .ctx-item, #context-menu [role="menuitem"]')].map(e => e.textContent.trim()).filter(Boolean);
            app.closeContextMenu();
            await Unsaved.show();
            await sleep(100);
            out.shown = app.viewFiles().map(f => f.name).sort();
            Flags.setFilter(null);
            // Exported, as Info says: when and where, and edited since
            const aNow = app.files.find(f => f.name === 'a.jpg');
            out.describe = [Unsaved.describe(aNow), Unsaved.describe(app.files.find(f => f.name === 'c.jpg'))];
            // Show exported photos: in the menu, and the grid filtered to them
            pill.click();
            await sleep(100);
            out.menu2 = [...document.querySelectorAll('#context-menu .ctx-item, #context-menu [role="menuitem"]')].map(e => e.textContent.trim()).filter(Boolean);
            app.closeContextMenu();
            await Unsaved.show('exported');
            await sleep(100);
            out.shownExported = app.viewFiles().map(f => f.name).sort();
            Flags.setFilter(null);
            // Exports made before jEditor kept track: a copy in the project's
            // export folder newer than its edits.json marks that photo; one
            // older doesn't
            const bNow = app.files.find(f => f.name === 'b.jpg');
            const exp = await dir.getDirectoryHandle('unsavedproj export', { create: true });
            const ch = await exp.getFileHandle('b.jpg', { create: true });
            const cw = await ch.createWritable(); await cw.write(new Blob([new Uint8Array([1, 2, 3])])); await cw.close();
            const copyAt = (await ch.getFile()).lastModified;
            delete bNow._exportedEdit; delete bNow._exported;
            out.older = await Unsaved.backfill(null, copyAt + 60000);
            out.newer = await Unsaved.backfill(null, copyAt - 60000);
            out.backfilled = [Unsaved.is(bNow), Unsaved.describe(bNow)];
            // ...and it's looked for once, by itself, when a project's edits are read
            await Edits.save();
            const ej = async () => JSON.parse(await (await (await (await FolderCache.root(app, false)).getFileHandle('edits.json')).getFile()).text());
            const before = await ej();
            delete before.backfilled;
            const root = await FolderCache.root(app, false);
            await FolderCache.writeJson(root, 'edits.json', before);
            await Edits.load();
            for (let i = 0; i < 60 && !(await ej()).backfilled; i++) await sleep(100);
            const after = await ej();
            out.kept = [!!after.backfilled, !!(after.exports && after.exports['a.jpg'] && after.exports['a.jpg'].at && after.exports['a.jpg'].where === 'a folder')];
            // Into the photos as they're made: nothing counted, no pill
            keepEdits(false);
            Unsaved.update();
            out.off = state();
            keepEdits(true);
            return out;
        });
        const s = (x) => JSON.stringify(x);
        check('unsaved: nothing edited, nothing shown; edited, "2 unsaved" bottom left, on the bottom row with the size slider, and an amber dot',
            r.none.n === 0 && !r.none.pill && !r.none.side && r.edited.n === 2 && r.edited.pill === '2 unsaved' && r.dot && r.corner, s([r.none, r.edited, r.dot, r.corner]));
        check('... a selected tile shows its dot beside the check', r.beside, s(r.beside));
        check('... the same height and look as the pills beside it', Array.isArray(r.same) && r.same.length === 0, s(r.same));
        check('... exported: no longer counted, its dot plain; kept with the project', r.exported.n === 1 && r.exported.pill === '1 unsaved' && r.dotPlain && s(r.reloaded) === '[false,true]', s([r.exported, r.dotPlain, r.reloaded]));
        check('... edited again: counted again; written into the file: not; Ctrl+Z of that: counted', r.again.n === 2 && r.written.n === 1 && r.undone.n === 2, s([r.again, r.written, r.undone]));
        check('... the sidebar open: at its bottom, not in the corner', r.inRail.side === '2 unsaved' && !r.inRail.pill && r.railBottom, s([r.inRail, r.railBottom]));
        check('... no pill in Adjust (it has Done)', r.adjust === false, s(r.adjust));
        check('... its menu: Save over originals, Export…, Show these photos (the grid filtered to them)',
            /Save over originals/.test(s(r.menu)) && /Export…/.test(s(r.menu)) && /Show these 2 photos/.test(s(r.menu)) && s(r.shown) === '["a.jpg","b.jpg"]', s([r.menu, r.shown]));
        check('... edits going into the photos as they\'re made: nothing counted, nothing shown', r.off.n === 0 && !r.off.pill && !r.off.side, s(r.off));
        check('... exported: when and where (and edited since), for Info; never exported: nothing', /to a folder · edited since$/.test(r.describe[0] || '') && r.describe[1] === null, s(r.describe));
        check('... Show exported photos, in its menu, filters the grid to them', /Show exported photos \(1\)/.test(s(r.menu2)) && s(r.shownExported) === '["a.jpg"]', s([r.menu2, r.shownExported]));
        check('... exports from before: a copy newer than the project\'s edits marks its photo exported (with its folder); an older one doesn\'t', r.older === 0 && r.newer === 1
            && r.backfilled[0] === false && /to "unsavedproj export"$/.test(r.backfilled[1] || ''), s([r.older, r.newer, r.backfilled]));
        check('... looked for once by itself, and the export record kept with the project (when and where)', r.kept[0] && r.kept[1], s(r.kept));
        check('unsaved suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7t5. The photo centered in the room it has ----
    // At Fit, the photo is in the middle of the free area across (between
    // the sidebar and Info's card) and up and down has the same room above
    // as below (above the strip), clear of the pills (or macOS's toolbar). With the sidebar and Info open and shut, after Left/Right and
    // a resize, and under the Mac's native toolbar; zoomed, the spot under
    // the pointer stays put
    console.log('photo centered');
    for (const mac of [false, true]) {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1400, height: 900 });
        if (mac) await page.evaluate(() => { document.documentElement.dataset.platform = 'mac'; document.documentElement.classList.add('native-toolbar'); });
        const r = await page.evaluate(async (mac) => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('centered', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('centered', { create: true });
            const put = async (name, data) => {
                const fh = await dir.getFileHandle(name, { create: true });
                const w = await fh.createWritable(); await w.write(new Blob([data])); await w.close();
            };
            await put('a.jpg', await makeRealJpeg(1200, 800));
            await put('b.jpg', await makeRealJpeg(600, 900));
            await put('c.png', await makeRealPng(1600, 400, 300));
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            for (let i = 0; i < 50 && app.files.length < 3; i++) await sleep(50);
            // (the photo's element is swapped as photos change: looked up each time)
            const img = () => document.getElementById('current-image'), ic = document.getElementById('image-container');
            // How tall macOS's toolbar is (--top-row is a calc: resolved
            // on a probe)
            const toolbar = () => {
                const d = document.createElement('div');
                d.style.cssText = 'position:fixed;visibility:hidden;height:var(--top-row)';
                document.body.appendChild(d);
                const h = d.getBoundingClientRect().height;
                d.remove();
                return h;
            };
            window.__toolbar = toolbar;
            // The free area, from what's round it, not from viewBox
            const free = () => {
                const c = ic.getBoundingClientRect();
                let top = c.top, right = c.right;
                if (mac) top = Math.max(top, toolbar());
                else {
                    const pill = document.querySelector('header .file-info');
                    if (pill && pill.offsetParent) top = Math.max(top, pill.getBoundingClientRect().bottom);
                }
                const info = document.getElementById('main-interface').classList.contains('info-open') && document.getElementById('info-panel');
                if (info) right = Math.min(right, info.getBoundingClientRect().left);
                return { left: c.left, top, right, bottom: c.bottom, ctop: c.top };
            };
            // Its center against the free area's (with the gutter kept
            // under the pills), and never over its edges
            const gutter = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--gutter')) || 20;
            const off = [];
            const measure = async (label) => {
                for (let i = 0; i < 80; i++) { await sleep(25); const ci = img(); if (ci && ci.complete && ci.offsetWidth && !ci.getAnimations().length) break; }
                await sleep(300); // the card's slide and the photo's own easing
                const p = img().getBoundingClientRect(), f = free();
                // Across: the middle of the room. Up and down: the same room
                // above (from the window's top, or macOS's toolbar) as below
                // (the strip, or the window's bottom), clear of the pills, and
                // never on the bottom edge (the owner, 22 November)
                const dx = (p.left + p.right) / 2 - (f.left + f.right) / 2;
                const above = p.top - f.ctop, below = f.bottom - p.bottom;
                if (Math.abs(dx) > 1.5 || Math.abs(above - below) > 2 || p.top < f.top + gutter - 1 || below < gutter - 1 || p.left < f.left - 1 || p.right > f.right + 1)
                    off.push(`${label} (${app.currentFile && app.currentFile.name}): off by ${Math.round(dx)} across; ${Math.round(above)} above, ${Math.round(below)} below`);
            };
            app.openSingle(app.files[0]);
            await measure('opened');
            Folders.toggleRail();
            await measure('sidebar toggled');
            Folders.toggleRail();
            await measure('sidebar back');
            app.toggleInfoPanel(true);
            await measure('Info open');
            for (let k = 0; k < 2; k++) {
                window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
                await measure(`Right ${k + 1}, Info open`);
            }
            app.toggleInfoPanel(false);
            await measure('Info shut');
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
            await measure('Left');
            // Zoomed on a spot: what's under it stays there
            const ci = img();
            ci.classList.add('follow');
            const p0 = ci.getBoundingClientRect();
            const x = p0.left + p0.width * 0.3, y = p0.top + p0.height * 0.7;
            const fx = (x - p0.left) / p0.width, fy = (y - p0.top) / p0.height;
            app.zoomTo(3, x, y);
            await sleep(60);
            const p1 = ci.getBoundingClientRect();
            const zoomed = Math.abs(p1.left + fx * p1.width - x) < 1.5 && Math.abs(p1.top + fy * p1.height - y) < 1.5;
            app.zoomTo(1, null, null, { reset: true });
            ci.classList.remove('follow');
            await measure('back at Fit');

            // Moved by hand at Fit (the owner: "move it around with a hand
            // no matter what zoom"): it stays where it's put, through a
            // wheel zoom too, and goes back to the middle at Fit (0) and on
            // the next photo
            const hand = {};
            const at = () => { const r = img().getBoundingClientRect(); return { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 }; };
            const c0 = at();
            hand.cursor = getComputedStyle(ic).cursor === 'grab';
            img().classList.add('follow');
            ic.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: c0.x, clientY: c0.y }));
            document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: c0.x + 120, clientY: c0.y - 40 }));
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            await sleep(250); // (the photo's own short easing)
            const c1 = at();
            hand.moved = Math.abs(c1.x - c0.x - 120) < 1.5 && Math.abs(c1.y - c0.y + 40) < 1.5 && app.zoom === 1;
            // a little zoom about the photo's middle: still there
            app.zoomTo(1.2, c1.x, c1.y);
            await sleep(250); // (the photo's own short easing)
            const c2 = at();
            hand.kept = Math.abs(c2.x - c1.x) < 1.5 && Math.abs(c2.y - c1.y) < 1.5;
            app.zoomBy(0);
            await sleep(250); // (the photo's own short easing)
            const c3 = at();
            hand.fit = Math.abs(c3.x - c0.x) < 1.5 && Math.abs(c3.y - c0.y) < 1.5 && app.zoom === 1;
            ic.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: c0.x, clientY: c0.y }));
            document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: c0.x - 90, clientY: c0.y }));
            document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            await measure('the next photo, after moving one by hand');
            hand.next = app.panX === 0 && app.panY === 0 && app.zoom === 1;
            img().classList.remove('follow');

            // Settings → Photo fills the window height: top to the strip,
            // the pills over the photo
            const box = document.getElementById('cust-fill-height');
            box.checked = true;
            box.dispatchEvent(new Event('change'));
            await sleep(350);
            const fr = img().getBoundingClientRect(), cr = ic.getBoundingClientRect();
            const tall = fr.height >= fr.width;
            hand.fill = document.documentElement.classList.contains('fit-fill') && (tall ? Math.abs(fr.top - cr.top) < 1.5 && Math.abs(fr.bottom - cr.bottom) < 1.5 : Math.abs((fr.top + fr.bottom) / 2 - (cr.top + cr.bottom) / 2) < 1.5);
            box.checked = false;
            box.dispatchEvent(new Event('change'));
            await sleep(350);
            await measure('Photo fills the window height off again');
            return { off, zoomed, hand };
        }, mac);
        await page.setViewportSize({ width: 900, height: 640 });
        const resized = await page.evaluate(async (mac) => {
            await new Promise(res => setTimeout(res, 500));
            const p = document.getElementById('current-image').getBoundingClientRect(), vb = app.viewBox();
            const top = mac ? window.__toolbar() : document.querySelector('header .file-info').getBoundingClientRect().bottom;
            return Math.abs((p.left + p.right) / 2 - (vb.left + vb.width / 2)) < 1.5 && Math.abs((p.top + p.bottom) / 2 - (vb.top + vb.height / 2)) < 1.5
                && vb.top - top >= 8 && vb.top - top <= 30
                // (as much room below as above)
                && Math.abs((vb.top - document.getElementById('image-container').getBoundingClientRect().top) - (document.getElementById('image-container').getBoundingClientRect().bottom - (vb.top + vb.height))) < 1.5;
        }, mac);
        const where = mac ? 'under the Mac\'s toolbar' : 'below the pills';
        check(`the photo is centered in the room it has, ${where}, as much room below as above: sidebar, Info, Left/Right`, r.off.length === 0, r.off.join('; '));
        check(`... after a resize too, ${where}; zoomed, the spot under the pointer stays put`, resized && r.zoomed, JSON.stringify([resized, r.zoomed]));
        check(`... moved by hand at Fit it stays (a zoom too), back in the middle at Fit and on the next photo; the hand cursor (${mac ? 'Mac' : 'Windows'})`, r.hand.cursor && r.hand.moved && r.hand.kept && r.hand.fit && r.hand.next, JSON.stringify(r.hand));
        check(`... Photo fills the window height: top to the strip, under the pills (${mac ? 'Mac' : 'Windows'})`, r.hand.fill, JSON.stringify(r.hand));
        check(`photo centered suite (${mac ? 'Mac' : 'Windows'}): no JS errors`, issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7u. Accent color ----
    console.log('accent color');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
            const out = {};
            app.setAccent('#16a34a');
            out.green = css('--accent-color') === '#16a34a' && css('--on-accent') === '#fff';
            await new Promise(res => setTimeout(res, 400)); // the button's color transition
            out.button = getComputedStyle(document.getElementById('btn-browse-folder')).backgroundColor;
            out.saved = JSON.parse(localStorage.getItem('jeditor.ui')).accent === '#16a34a';
            app.setAccent('#facc15');
            out.lightText = css('--on-accent') === '#111';
            document.querySelector('#cust-accent [data-accent="#2563eb"]').click();
            out.reset = app.uiPrefs.accent === null && css('--accent-color') === '#2563eb';
            return out;
        });
        check('accent: a color changes every accent element', r.green && r.button === 'rgb(22, 163, 74)', r.button);
        check('accent: remembered; dark text on a light accent; blue resets', r.saved && r.lightText && r.reset, JSON.stringify(r));
        check('accent suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- Export → Copies: quality, metadata, colour, numbered names ----
    console.log('export copies: without the location, quality, numbered');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('exportopts', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('exportopts', { create: true });
            // A JPEG whose EXIF has a GPS IFD: N 51° 30' 12.34"
            const t = new Uint8Array(80), v = new DataView(t.buffer);
            t.set([0x49, 0x49, 42, 0]); v.setUint32(4, 8, true);
            v.setUint16(8, 1, true); v.setUint16(10, 0x8825, true); v.setUint16(12, 4, true); v.setUint32(14, 1, true); v.setUint32(18, 26, true);
            v.setUint16(26, 2, true);
            v.setUint16(28, 1, true); v.setUint16(30, 2, true); v.setUint32(32, 2, true); t[36] = 0x4E;
            v.setUint16(40, 2, true); v.setUint16(42, 5, true); v.setUint32(44, 3, true); v.setUint32(48, 56, true);
            [[51, 1], [30, 1], [1234, 100]].forEach(([a, b], k) => { v.setUint32(56 + k * 8, a, true); v.setUint32(60 + k * 8, b, true); });
            const jpeg = ImageMeta.withExifJpeg(await makeRealJpeg(400, 300), t);
            const fh = await dir.getFileHandle('trip.jpg', { create: true });
            const w = await fh.createWritable(); await w.write(new Blob([jpeg], { type: 'image/jpeg' })); await w.close();
            await app.openDirectory(dir);
            for (let i = 0; i < 100 && !app.files.length; i++) await new Promise(res => setTimeout(res, 30));
            const f = app.files[0];
            // The GPS IFD's entries in a file's EXIF, and whether 1234/100 is still in it
            const gps = (bytes) => {
                const x = ImageMeta.exifOf(bytes);
                if (!x) return 'none';
                const d = new DataView(x.buffer, x.byteOffset, x.byteLength);
                const n0 = d.getUint16(d.getUint32(4, true), true);
                for (let k = 0; k < n0; k++) {
                    const e = d.getUint32(4, true) + 2 + k * 12;
                    if (d.getUint16(e, true) === 0x8825) return d.getUint16(d.getUint32(e + 8, true), true);
                }
                return 'no gps ifd';
            };
            const has1234 = (bytes) => { for (let i = 0; i + 4 <= bytes.length; i++) if (bytes[i] === 0xD2 && bytes[i + 1] === 4 && bytes[i + 2] === 0 && bytes[i + 3] === 0) return true; return false; };
            const read = async (d, name) => new Uint8Array(await (await (await d.getFileHandle(name)).getFile()).arrayBuffer());
            out.before = [gps(jpeg), has1234(jpeg)];
            // As it is, without the location: the same length, its GPS emptied
            const a = await dir.getDirectoryHandle('A', { create: true });
            await app.exportCopies([f], { maxEdge: 0, dir: a, where: 'A', meta: 'nogps' });
            const aBytes = await read(a, 'trip.jpg');
            out.asIs = [aBytes.length === jpeg.length, gps(aBytes), has1234(aBytes)];
            // For the web: smaller, at 80%, numbered, still without it
            const b = await dir.getDirectoryHandle('B', { create: true });
            await app.exportCopies([f], { maxEdge: 100, dir: b, where: 'B', format: 'jpeg', quality: 80, meta: 'nogps', colour: 'srgb', pattern: 'Trip {n}' });
            const bBytes = await read(b, 'Trip 001.jpg');
            const bmp = await createImageBitmap(new Blob([bBytes]));
            out.web = [bmp.width, gps(bBytes), has1234(bBytes)];
            // At 60% it's smaller than at 100%
            const c = await dir.getDirectoryHandle('C', { create: true });
            await app.exportCopies([f], { maxEdge: 300, dir: c, where: 'C', format: 'jpeg', quality: 100, pattern: 'Hi {n}' });
            await app.exportCopies([f], { maxEdge: 300, dir: c, where: 'C', format: 'jpeg', quality: 60, pattern: 'Lo {n}' });
            out.quality = (await read(c, 'Lo 001.jpg')).length < (await read(c, 'Hi 001.jpg')).length;
            // No metadata at all
            const d = await dir.getDirectoryHandle('D', { create: true });
            await app.exportCopies([f], { maxEdge: 0, dir: d, where: 'D', meta: 'none' });
            out.none = gps(await read(d, 'trip.jpg'));
            // Left out of the project: not listed when it's rescanned
            Export.setLeftOut('B', true);
            out.leftOut = Watch.skipDir('B') && !Watch.skipDir('A');
            Export.setLeftOut('B', false);
            out.backIn = !Watch.skipDir('B');
            return out;
        });
        check('export copies: as it is, without the location: same size, GPS emptied, its values gone', r.before[0] === 2 && r.before[1] && r.asIs[0] && r.asIs[1] === 0 && !r.asIs[2], JSON.stringify(r));
        check('export copies: for the web: smaller, numbered, without the location', r.web[0] === 100 && r.web[1] === 0 && !r.web[2], JSON.stringify(r));
        check('export copies: the quality chosen is used; None leaves no metadata', r.quality && r.none === 'none', JSON.stringify(r));
        check('export copies: a folder left out isn\'t listed, and can be put back', r.leftOut && r.backIn, JSON.stringify(r));
        check('export copies suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7v. The guide (guide.js): F1, topics, cards, search, keys as they're set ----
    console.log('guide');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        await page.waitForTimeout(300);
        await page.keyboard.press('F1');
        await page.waitForTimeout(100);
        const r = await page.evaluate(async () => {
            const out = {};
            const box = () => document.getElementById('guide');
            const titles = () => [...box().querySelectorAll('.guide-card h3')].map(h => h.textContent);
            const keyRows = () => [...box().querySelectorAll('.guide-keyrow')];
            const topic = (id) => box().querySelector(`[data-topic="${id}"]`).click();
            out.opensOnHome = !!box() && Guide.isOpen && document.activeElement && document.activeElement.id === 'guide-search';
            out.startHere = titles().join('|') === Guide.CARDS.filter(c => c[0].split(' ').includes('start')).map(c => c[2]).join('|')
                && box().querySelectorAll('.guide-card .gclip').length === titles().length && keyRows().length === 0;
            out.current = box().querySelector('[data-topic="start"]').getAttribute('aria-current') === 'true';
            topic('paint');
            out.paint = titles().includes('Layers') && !titles().includes('Crop and straighten');
            // Scan and Camera only where the app has them (none here: a browser)
            topic('files');
            out.noScan = !titles().includes('Scan') && !titles().includes('Shoot from the camera') && titles().includes('Convert to save room');
            topic('keys');
            out.keys = titles().length === 0 && keyRows().length > 20 && box().querySelectorAll('.guide-keylist h4').length > 3;
            const q = document.getElementById('guide-search');
            q.value = 'crop';
            q.dispatchEvent(new Event('input'));
            out.search = titles().includes('Crop and straighten') && titles().includes('Crop many in a row') && !titles().includes('Layers')
                && keyRows().length > 0
                && keyRows().length === app.KEY_ACTIONS.filter(([id, , g, l]) => (app.keyBindings[id] || []).length && /crop/i.test(`${g} ${l}`)).length;
            q.value = 'zzqx';
            q.dispatchEvent(new Event('input'));
            out.nothing = !!box().querySelector('.guide-none');
            // A shortcut changed in Toolbar & keys shows as it's set now
            app.removeKey('edit.crop', 'C');
            app.assignKey('edit.crop', 'K');
            topic('crop');
            const crop = [...box().querySelectorAll('.guide-card')].find(c => c.querySelector('h3').textContent === 'Crop and straighten');
            out.followsKeys = !!crop && [...crop.querySelectorAll('kbd')].map(k => k.textContent).join('') === 'K';
            out.cleared = q.value === '';
            return out;
        });
        await page.keyboard.press('Escape');
        await page.waitForTimeout(50);
        const closed = await page.evaluate(() => !document.getElementById('guide') && !Guide.isOpen);
        await page.keyboard.press('F1');
        await page.waitForTimeout(50);
        const again = await page.evaluate(() => Guide.isOpen && document.getElementById('guide-search').value === '');
        // Watch the tour again: the guide closes and the tour starts
        const tour = await page.evaluate(() => {
            document.querySelector('#guide [data-tour]').click();
            const ok = !Guide.isOpen && Tour.running && !!document.querySelector('.tour-card');
            Tour.end();
            return ok;
        });
        check('guide: F1 opens it on the home page, at Start here, with a clip on every card', r.opensOnHome && r.startHere && r.current, JSON.stringify(r));
        check('guide: each topic shows its cards; Scan and Camera only where the app has them', r.paint && r.noScan, JSON.stringify(r));
        check('guide: Keyboard shortcuts lists every key, in groups', r.keys, JSON.stringify(r));
        check('guide: the search finds cards and keys, and says when nothing matches', r.search && r.nothing, JSON.stringify(r));
        check('guide: shows the keys as they\'re set now; a topic clears the search', r.followsKeys && r.cleared, JSON.stringify(r));
        check('guide: Esc closes it, F1 opens it again, Watch the tour again starts the tour', closed && again && tour);
        check('guide suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // ---- 7w. The welcome tour (tour.js) ----
    console.log('welcome tour');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.setViewportSize({ width: 1200, height: 800 });
        await page.waitForTimeout(800);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (f, ms = 4000) => { for (let t = 0; t < ms / 50 && !f(); t++) await sleep(50); return f(); };
            // First run: offered on the empty table; Not now puts it away for good
            out.offered = !!document.querySelector('.tour-offer') && document.getElementById('home-empty').classList.contains('tour-offering');
            document.querySelector('.tour-offer [data-later]').click();
            out.later = !document.querySelector('.tour-offer') && JSON.parse(localStorage.getItem('jeditor.tour')).offered === true
                && !document.getElementById('home-empty').classList.contains('tour-offering');
            Tour.offer();
            out.once = !document.querySelector('.tour-offer');
            // From the home page, with nothing open: it starts with a folder
            Tour.start();
            await until(() => !Tour.busy);
            out.firstOpen = Tour.steps[0].id === 'open' && /Start with a folder/.test(document.querySelector('.tour-card').textContent);
            // In a browser there's no Scan or Camera stop
            out.noScan = !Tour.steps.some(s => s.id === 'scan' || s.id === 'camera');
            // Opening a folder carries it on
            const dir = makeDir('Tour');
            for (let i = 1; i <= 3; i++) {
                const h = makeHandle(`t${i}.jpg`, await makeRealJpeg(300, 200), 'image/jpeg');
                dir._files.set(h.name, h);
            }
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            out.carriesOn = await until(() => Tour.steps[Tour.i].id === 'modes' && !Tour.busy);
            out.lit = parseFloat(document.querySelector('.tour-hole').style.width) > 0;
            out.count = document.querySelector('.tour-step').textContent === `2 of ${Tour.steps.length}`;
            // Six stops at most (audit A12); the modes are shown in the grid
            out.six = Tour.steps.length <= 6;
            out.sidebar = document.body.dataset.view === 'grid';
            // Next: the film strip, in single view
            document.querySelector('.tour-card [data-act="next"]').click();
            await until(() => Tour.steps[Tour.i].id === 'strip' && !Tour.busy);
            out.single = document.body.dataset.view === 'single' && parseFloat(document.querySelector('.tour-hole').style.width) > 0;
            // On to Crop, and Back goes back
            document.querySelector('.tour-card [data-act="next"]').click();
            await until(() => Tour.steps[Tour.i].id === 'crop' && !Tour.busy);
            document.querySelector('.tour-card [data-act="back"]').click();
            out.back = await until(() => Tour.steps[Tour.i].id === 'strip' && !Tour.busy);
            // The end, in a browser: what the apps also have, and the download
            Tour.go(Tour.steps.length - 1);
            await until(() => !Tour.busy && Tour.steps[Tour.i].end);
            const card = document.querySelector('.tour-card');
            const dl = [...card.querySelectorAll('a')].find(a => a.textContent === 'Download the full version');
            out.webEnd = card.querySelectorAll('.tour-gaps li').length >= 2 && card.querySelectorAll('.tour-gaps li').length <= 5
                && !!dl && /github\.com\/xmui\/jEditor\/releases/.test(dl.href);
            return out;
        });
        // Esc ends it, back to Photos as it was
        await page.keyboard.press('Escape');
        await page.waitForTimeout(300);
        const ended = await page.evaluate(() => !Tour.running && !document.querySelector('.tour-hole') && !document.querySelector('.tour-card') && !document.body.classList.contains('touring'));
        check('tour: offered once on first run, and Not now keeps it away', r.offered && r.later && r.once, JSON.stringify(r));
        check('tour: with nothing open it starts with a folder, and goes on once one is open', r.firstOpen && r.carriesOn && r.lit && r.count, JSON.stringify(r));
        check('tour: six stops at most; takes the app to each stop\'s view (the grid, one photo), and Back goes back', r.six && r.sidebar && r.single && r.back, JSON.stringify(r));
        check('tour: in a browser, no Scan or Camera stop, and it ends with what the apps also have and the download', r.noScan && r.webEnd, JSON.stringify(r));
        check('tour: Esc ends it', ended);
        check('tour suite: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // The Mac's top bar, kept clear (style.css: --top-safe): the page as the
    // Mac app shows it, with macOS 26's own toolbar over its top, or the
    // traffic lights in its top row. Everything that floats over the page
    // (dialogs, the guide, Find anything, menus, a message, the tour's card
    // at every stop) stays out of them, at the window's narrowest and
    // shortest too. (Needs fixing, 2026-11-08: the tour went up under the
    // toolbar, and it kept happening on the Mac, one overlay at a time.)
    // The real windows are measured on a Mac too (mac.test.js).
    console.log('the Mac\'s top bar, kept clear (simulated)');
    {
        const over = [];
        let errors = [];
        for (const chrome of ['toolbar', 'lights']) {
            for (const [width, height] of [[1280, 800], [640, 480]]) {
                const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
                await page.setViewportSize({ width, height });
                await page.evaluate(async (chrome) => {
                    localStorage.setItem('jeditor.tour', JSON.stringify({ offered: true }));
                    document.documentElement.dataset.platform = 'mac';
                    document.documentElement.classList.toggle('native-toolbar', chrome === 'toolbar');
                    const dir = makeDir('Top bar');
                    for (let i = 1; i <= 3; i++) {
                        const h = makeHandle(`t${i}.jpg`, await makeRealJpeg(300, 200), 'image/jpeg');
                        dir._files.set(h.name, h);
                    }
                    dir.values = async function* () { yield* dir._files.values(); };
                    window.showDirectoryPicker = async () => dir;
                    await app.browseFolder();
                }, chrome);
                await page.waitForFunction(() => !app.isLoading && app.files.length === 3, null, { timeout: 15000 });
                // Where the Mac puts them: the toolbar, 52px (AppKit's); the
                // lights, 14px tall and 54 wide, as bridge.js places them
                const bars = await page.evaluate((chrome) => {
                    if (chrome === 'toolbar') return [{ name: 'the toolbar', left: 0, top: 0, right: innerWidth, bottom: 52 }];
                    const css = getComputedStyle(document.documentElement), px = (n) => parseFloat(css.getPropertyValue(n)) || 0;
                    const gutter = px('--gutter'), x = Math.max(12, gutter), y = px('--mac-drag') + gutter + px('--ctl-lg') / 2 - 7;
                    return [{ name: 'the traffic lights', left: x, top: y, right: x + 54, bottom: y + 14 }];
                }, chrome);
                const boxes = await floatingBoxes(page);
                for (const o of overTopBar(boxes, bars)) over.push(`${chrome}, ${width}×${height}: ${o}`);
                if (boxes.length < 14) over.push(`${chrome}, ${width}×${height}: only ${boxes.length} measured (${boxes.map(b => b.name).join(', ')})`);
                errors = errors.concat(issues.errors);
                await page.close();
            }
        }
        check('Mac top bar: dialogs, the guide, Find anything, menus, messages and the tour\'s card stay clear of the toolbar and the traffic lights', over.length === 0, over.slice(0, 8).join('; '));
        check('Mac top bar: no JS errors', errors.length === 0, errors.join('; '));
    }

    // ---- 7. file:// — direct open and standalone build ----
    console.log('beta builds and experiments');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const labels = ['v1.42.0-beta.3', 'v1.41.0-2', 'v1.41.0', 'nonsense'].map(t => Updates.label(t)).join('|');
            app.toggleCustomizePanel(true);
            app.showSettingsPage('experimental');
            const page = document.getElementById('set-page-experimental');
            // Adjust and Paint aren't experiments any more
            const listed = page.classList.contains('active') && !document.getElementById('exp-adjust') && !document.getElementById('exp-paint');
            // One being made: off until turned on, and it stays on
            const saved = Experiments.LIST;
            Experiments.LIST = [{ id: 'trial', title: 'Trial', text: 'Being made', beta: true }];
            Experiments.render();
            const off = Experiments.on('trial');
            let heard = null;
            addEventListener('jeditor-experiments', (e) => { heard = e.detail; }, { once: true });
            document.getElementById('exp-trial').click();
            app.loadUiPrefs();
            const kept = Experiments.on('trial') && app.uiPrefs.experiments.trial === true;
            const unknown = Experiments.on('nothing');
            // A beta has its experiments on to start with
            delete app.uiPrefs.experiments.trial;
            window.APP_BUILD = 'v9.9.0-beta.1';
            const betaOn = Experiments.betaBuild() && Experiments.on('trial');
            delete window.APP_BUILD;
            // Coming soon (Themes, paused): listed and greyed out, off in a
            // beta too, a choice saved before set aside; only code turns it on
            Experiments.LIST = [{ id: 'later', title: 'Later', text: 'Paused', beta: true, soon: true }];
            app.uiPrefs.experiments = { ...app.uiPrefs.experiments, later: true };
            app.saveUiPrefs();
            window.APP_BUILD = 'v9.9.0-beta.1';
            Experiments.render();
            const sw = document.getElementById('exp-later');
            const soon = { listed: !!sw, greyed: !!sw && sw.disabled && !sw.checked && /Coming soon/.test(sw.closest('.set-row').textContent),
                off: !Experiments.on('later') };
            Experiments.set('later', true);
            soon.tried = Experiments.on('later');
            Experiments.set('later', false);
            soon.offAgain = !Experiments.on('later');
            app.loadUiPrefs();
            soon.notSaved = app.uiPrefs.experiments.later === true; // the old choice, untouched
            delete app.uiPrefs.experiments.later;
            app.saveUiPrefs();
            delete window.APP_BUILD;
            soon.themes = !!saved.find(x => x.id === 'themes' && x.soon);
            Experiments.LIST = saved;
            Experiments.render();
            app.toggleCustomizePanel(false);
            return { labels, listed, off, heard, kept, unknown, betaOn, soon };
        });
        check('a beta says which ("1.42.0 beta 3"); a re-release, its version', r.labels === '1.42.0 beta 3|1.41.0|1.41.0|nonsense', r.labels);
        check('Settings → Experimental: Adjust and Paint no longer listed; one being made is on to start with in a beta', r.listed && r.betaOn, JSON.stringify(r));
        check('Settings → Experimental: Themes is coming soon, grayed out and off (betas too); only the tests turn it on', Object.values(r.soon).every(Boolean), JSON.stringify(r.soon));
        check('an experiment is off until turned on; on, it says so and stays on', !r.off && r.heard && r.heard.id === 'trial' && r.heard.on && r.kept && !r.unknown, JSON.stringify(r));
        check('no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    // The menu bar (menubar.js): every command with its key. Windows: the
    // page draws it, shown when Alt is tapped; the Mac: sent to the menu bar
    console.log('menu bar');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.addInitScript(() => {
            const answers = { platform: 'windows', features: ['menuBar'], titleBar() {}, windowAction() {}, setState() {}, watchLog() {}, setMenus: undefined };
            window.JEditorNative = new Proxy(answers, { get: (t, k) => k in t ? t[k] : (typeof k === 'string' && !k.startsWith('on') ? async () => [] : undefined) });
        });
        await page.reload({ waitUntil: 'networkidle' });
        await page.evaluate(PAGE_HELPERS);
        const wait = (ms) => new Promise(r => setTimeout(r, ms));
        const out = {};
        // No project yet: there, with what needs one greyed out
        out.hidden = await page.evaluate(() => document.getElementById('menu-bar').classList.contains('hidden'));
        await page.keyboard.press('Alt');
        await wait(100);
        // Made as the name pill is (the same glass, height, corners and
        // type), sliding in as the name pill's Done does
        out.likeName = await page.evaluate(() => {
            const bar = getComputedStyle(document.getElementById('menu-bar')), name = getComputedStyle(document.querySelector('.file-info'));
            const same = ['height', 'borderTopLeftRadius', 'backgroundColor', 'fontSize', 'fontWeight', 'boxShadow'].filter(k => bar[k] !== name[k]);
            return { same, anim: bar.animationName };
        });
        Object.assign(out, await page.evaluate(() => {
            const bar = document.getElementById('menu-bar');
            const names = [...bar.querySelectorAll('.menu-bar-item')].map(b => b.textContent).join();
            MenuBar.openMenu('Photo');
            const rows = [...document.querySelectorAll('#context-menu button')];
            return { shown: !bar.classList.contains('hidden'), names, focused: document.activeElement.closest('#context-menu, #menu-bar') !== null,
                greyed: rows.length > 10 && rows.every(b => b.disabled) };
        }));
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        out.closed = await page.evaluate(() => document.getElementById('menu-bar').classList.contains('hidden') && !document.getElementById('context-menu'));
        // A project open: the commands run, with their keys
        await page.evaluate(async () => {
            const dir = makeDir('Menus');
            for (let i = 1; i <= 3; i++) dir._files.set(`m${i}.jpg`, makeHandle(`m${i}.jpg`, await makeRealJpeg(300, 200, { color: `hsl(${i * 90},60%,50%)` }), 'image/jpeg'));
            dir.values = async function* () { yield* dir._files.values(); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
        });
        await page.keyboard.press('F10');
        await wait(100);
        Object.assign(out, await page.evaluate(async () => {
            MenuBar.openMenu('View');
            const rows = [...document.querySelectorAll('#context-menu button')];
            const single = rows.find(b => b.textContent.startsWith('Single photo'));
            const r = { keyShown: !!single && !single.disabled && single.querySelector('.ctx-key').textContent === 'S' };
            // Right goes to the next menu
            document.getElementById('context-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
            r.next = MenuBar.openName === 'Photo';
            const label = [...document.querySelectorAll('#context-menu button')].find(b => b.textContent.startsWith('Color label'));
            r.submenu = !!label && label.classList.contains('ctx-more');
            MenuBar.openMenu('View');
            [...document.querySelectorAll('#context-menu button')].find(b => b.textContent.startsWith('Single photo')).click();
            await new Promise(res => setTimeout(res, 300));
            r.ran = document.body.dataset.view === 'single' && document.getElementById('menu-bar').classList.contains('hidden');
            // Settings is in Edit here (the Mac has it in its app menu)
            r.settings = MenuBar.items('Edit', { inPage: true }).some(it => it.label === 'Settings…') && !MenuBar.items('Edit').some(it => it.label === 'Settings…');
            // Sort: jEditor's menu, not the system's list; a field, ticked, then which way
            const sel = document.getElementById('sort-mode');
            sel.value = 'name_asc';
            sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
            const sortRows = [...document.querySelectorAll('#context-menu button')];
            r.sortMenu = sortRows.map(b => (b.getAttribute('aria-checked') === 'true' ? '✓' : '') + b.textContent).join('|');
            sortRows.find(b => b.textContent === 'Date taken').click();
            r.sortTaken = sel.value === 'taken_desc' && app.sortMode === 'taken_desc';
            r.sortSub = MenuBar.items('View').find(it => it.label === 'Sort by').items.filter(it => it.checked).map(it => it.label).join();
            sel.value = 'name_asc';
            sel.dispatchEvent(new Event('change', { bubbles: true }));
            return r;
        }));
        await page.keyboard.press('Alt+ArrowUp');
        await wait(100);
        out.altCombo = await page.evaluate(() => document.getElementById('menu-bar').classList.contains('hidden'));
        // With the real mouse: a menu's name opens it and shuts it again, and
        // the next name opens that one (the press that closes a menu off it
        // leaves the open one's name to its own click)
        await page.keyboard.press('F10');
        await wait(100);
        const name = (n) => page.evaluate((n) => { const b = [...document.querySelectorAll('#menu-bar .menu-bar-item')].find(x => x.textContent === n); const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, n);
        const clickName = async (n) => { const at = await name(n); await page.mouse.click(at.x, at.y); await wait(100); };
        const openOne = () => page.evaluate(() => document.getElementById('context-menu') ? MenuBar.openName : null);
        await clickName('Photo');
        out.mouseOpen = await openOne();
        await clickName('Photo');
        out.mouseShut = await openOne();
        // Shut, the bar goes too (it shows on Alt or F10): show it again
        if (await page.evaluate(() => !MenuBar.isOpen())) { await page.keyboard.press('F10'); await wait(100); }
        // With one open, pointing at the next name opens that one (as in
        // Windows); a click on it then shuts it
        await clickName('Photo');
        const edit = await name('Edit');
        await page.mouse.move(edit.x, edit.y);
        await wait(100);
        out.mouseNext = await openOne();
        await clickName('Edit');
        out.mouseNextShut = await openOne();
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await wait(100);
        // Centered where the name pill is (the owner: "with the sidebar up
        // the alt menu is off center"): the sidebar open or shut, while it's
        // shown, the window sized, and in Adjust over its own name pill
        {
            const mid = () => page.evaluate(() => {
                const c = (el) => { const r = el.getBoundingClientRect(); return Math.round(r.left + r.width / 2); };
                const pill = MenuBar.namePill();
                return { up: MenuBar.isOpen(), bar: c(document.getElementById('menu-bar')), pill: pill ? c(pill) : null, which: pill ? (pill.closest('#adjust-editor') ? 'adjust' : 'photos') : null, rail: Folders.railOpen() };
            });
            const rail = (open) => page.evaluate((open) => { if (Folders.railOpen() !== open) Folders.toggleRail(); }, open);
            await page.evaluate(() => app.setView('single'));
            // (shut first: F10 toggles it, and the checks above can leave it up)
            await page.evaluate(() => MenuBar.close());
            await rail(true);
            await wait(400);
            await page.keyboard.press('F10');
            await wait(100);
            out.center = { open: await mid() };
            // shut and opened again while the bar is up: it follows
            await rail(false);
            await wait(400);
            out.center.shut = await mid();
            await rail(true);
            await wait(400);
            out.center.reopened = await mid();
            await page.setViewportSize({ width: 1100, height: 760 });
            await wait(300);
            out.center.sized = await mid();
            await page.keyboard.press('Escape');
            await wait(100);
            // In Adjust, over Adjust's name pill
            await page.evaluate(async () => { Modes.go('adjust'); for (let i = 0; i < 100 && !(Adjust.ready); i++) await new Promise(r => setTimeout(r, 50)); });
            await wait(300);
            await page.evaluate(() => MenuBar.close());
            await page.keyboard.press('F10');
            await wait(100);
            out.center.adjust = await mid();
            await page.keyboard.press('Escape');
            await page.evaluate(async () => { Modes.go('photos'); await new Promise(r => setTimeout(r, 300)); });
            await page.setViewportSize({ width: 1280, height: 800 });
            await wait(200);
        }
        // The Mac: the same menus, sent to the menu bar, and one chosen there runs
        Object.assign(out, await page.evaluate(async () => {
            let sent = null, own = null;
            window.JEditorNative.setMenus = (m, o) => { sent = m; own = o && o.own; };
            Themes._menuKey = '';
            const ok = MenuBar.system();
            const photo = sent && sent.find(m => m.label === 'Photo');
            const grid = sent && sent.find(m => m.label === 'View').items.find(it => it.label === 'Grid');
            const label = photo && photo.items.find(it => it.label === 'Color label');
            if (grid) Themes.runMenu(grid.id);
            await new Promise(res => setTimeout(res, 300));
            delete window.JEditorNative.setMenus;
            return { mac: ok && own === true && sent.map(m => m.label).join() === 'File,Edit,View,Photo,Help' && grid.key === 'G' && grid.enabled,
                macSub: !!label && label.items.length === 5, macRan: document.body.dataset.view === 'grid' };
        }));
        check('menu bar: the pill Alt shows is made as the name pill is, and slides in', out.likeName && out.likeName.same.length === 0 && out.likeName.anim === 'menu-bar-in', JSON.stringify(out.likeName));
        check('menu bar: hidden until Alt is tapped; File, Edit, View, Photo and Help', out.hidden && out.shown && out.names === 'File,Edit,View,Photo,Help' && out.focused, JSON.stringify(out));
        check('menu bar: with no project, what needs one is there but grayed out; Esc closes the menu, then the bar', out.greyed && out.closed, JSON.stringify(out));
        check('menu bar: F10 too; each command shows its key and runs, then the bar goes; right goes to the next menu', out.keyShown && out.next && out.ran && out.submenu, JSON.stringify(out));
        check('menu bar, with the mouse: a name opens its menu and shuts it again; pointing at the next opens that one, a click shuts it', out.mouseOpen === 'Photo' && out.mouseShut === null && out.mouseNext === 'Edit' && out.mouseNextShut === null, JSON.stringify([out.mouseOpen, out.mouseShut, out.mouseNext, out.mouseNextShut]));
        check('Sort: jEditor\'s menu (the field ticked, then which way in words); picking Date taken sorts newest first; View ▸ Sort by agrees', out.sortMenu === '✓Name|Date taken|Date modified|Size|✓A to Z|Z to A' && out.sortTaken && out.sortSub === 'Date taken,Newest first', JSON.stringify([out.sortMenu, out.sortTaken, out.sortSub]));
        check('menu bar: centered where the name pill is, the sidebar open, shut and opened again while it\'s up, the window sized, and in Adjust over its own pill',
            !!out.center && ['open', 'shut', 'reopened', 'sized', 'adjust'].every(k => out.center[k] && out.center[k].up && out.center[k].pill !== null && Math.abs(out.center[k].bar - out.center[k].pill) <= 1) && out.center.open.rail && !out.center.shut.rail && out.center.open.bar !== out.center.shut.bar && out.center.adjust.which === 'adjust', JSON.stringify(out.center));
        check('menu bar: Settings in Edit on Windows; Alt with another key leaves it alone', out.settings && out.altCombo, JSON.stringify(out));
        check('menu bar: the Mac gets the same menus with their keys, color labels as a menu of their own, and runs the one chosen', out.mac && out.macSub && out.macRan, JSON.stringify(out));
        check('menu bar: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('photos picked, not a folder (Safari on iPhone and iPad)');
    {
        const page = await browser.newPage({ acceptDownloads: true });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        // Safari: no way to open a folder
        await page.addInitScript(() => { Object.defineProperty(window, 'showDirectoryPicker', { value: undefined, configurable: true }); });
        await page.goto(`${baseUrl}/index.html`, { waitUntil: 'networkidle' });
        await page.evaluate(PAGE_HELPERS);
        const start = await page.evaluate(() => ({ available: Picked.available(), button: document.getElementById('btn-browse-folder').textContent.trim() }));
        check('without folders, Open photos picks photos instead', start.available && start.button === 'Open photos', JSON.stringify(start));
        const jpeg = Buffer.from(await page.evaluate(async () => [...await makeRealJpeg(64, 48, { exif: true })]));
        await page.setInputFiles('#picked-input', [
            { name: 'IMG_0001.jpg', mimeType: 'image/jpeg', buffer: jpeg },
            { name: 'IMG_0002.jpg', mimeType: 'image/jpeg', buffer: jpeg },
            { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not a photo') }
        ]);
        await page.waitForFunction(() => app.files.length === 2 && !app.isLoading, null, { timeout: 10000 });
        const opened = await page.evaluate(() => ({ names: app.files.map(f => f.name).join(), pill: document.getElementById('picked-bar').classList.contains('hidden'), view: !document.getElementById('main-interface').classList.contains('hidden') }));
        check('the photos open (not the other file), with nothing to save yet', opened.names === 'IMG_0001.jpg,IMG_0002.jpg' && opened.pill && opened.view, JSON.stringify(opened));
        const turned = await page.evaluate(async () => {
            await app.rotateImage(app.files[0], 90, true);
            const h = app.files[0].handle;
            return { edited: h.edited, orientation: readOrientation(new Uint8Array(await (await h.getFile()).arrayBuffer())), pill: document.getElementById('picked-count').textContent, shown: !document.getElementById('picked-bar').classList.contains('hidden') };
        });
        check('a turn is kept (losslessly, in place), and Save offers it', turned.edited && turned.orientation === 6 && turned.shown && turned.pill === '1 edited photo', JSON.stringify(turned));
        await page.evaluate(() => {
            navigator.canShare = () => true;
            navigator.share = async ({ files }) => { window.shared = await Promise.all(files.map(async f => [f.name, f.size])); };
        });
        await page.click('#picked-save');
        await page.waitForFunction(() => window.shared, null, { timeout: 5000 }).catch(() => { });
        const shared = await page.evaluate(() => ({ shared: window.shared, hidden: document.getElementById('picked-bar').classList.contains('hidden') }));
        check('Save hands it to the share sheet (Save to Photos or Files), and it\'s saved', JSON.stringify(shared.shared && shared.shared.map(x => x[0])) === '["IMG_0001.jpg"]' && shared.hidden, JSON.stringify(shared));
        // No share sheet: several photos download as a zip
        await page.evaluate(async () => {
            delete navigator.canShare; delete navigator.share;
            Object.defineProperty(navigator, 'canShare', { value: undefined, configurable: true });
            await app.rotateImage(app.files[0], 90, true);
            await app.rotateImage(app.files[1], 270, true);
        });
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#picked-save')]);
        const zipPath = await download.path();
        const zip = fs.readFileSync(zipPath);
        const entries = [];
        for (let o = 0; zip.readUInt32LE(o) === 0x04034b50;) {
            const size = zip.readUInt32LE(o + 18), n = zip.readUInt16LE(o + 26);
            const name = zip.toString('utf8', o + 30, o + 30 + n), data = zip.subarray(o + 30 + n, o + 30 + n + size);
            entries.push({ name, ok: require('zlib').crc32(data) === zip.readUInt32LE(o + 14), size });
            o += 30 + n + size;
        }
        const eocd = zip.readUInt32LE(zip.length - 22) === 0x06054b50 && zip.readUInt16LE(zip.length - 12) === 2;
        check('with no share sheet, several photos download as one zip', download.suggestedFilename() === 'jEditor photos.zip' && eocd && entries.map(e => e.name).join() === 'IMG_0001.jpg,IMG_0002.jpg' && entries.every(e => e.ok && e.size > 0), JSON.stringify([download.suggestedFilename(), entries]));
        const dupes = await page.evaluate(async () => {
            const f = async (n) => new File([new Uint8Array(await (await app.files[0].handle.getFile()).arrayBuffer())], n, { type: 'image/jpeg' });
            await Picked.open([await f('image.jpg'), await f('image.jpg')]);
            return app.files.map(x => x.name).sort().join();
        });
        check('two photos with the same name both open', dupes === 'image (2).jpg,image.jpg', dupes);
        check('no JS errors', errors.length === 0, errors.join('; '));
        await page.close();
    }

    // Home's Scan or Capture with no project open (the owner, 26 November:
    // "it just says pick a folder"): Scan or Capture, then where to (the
    // Open a folder card, with New project…), then straight into it
    console.log('home: Scan or Capture into a project');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        const r = await page.evaluate(async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, n = 100) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(50); };
            // As the Windows app has them (scanning and tethering)
            const has = Host.has.bind(Host);
            let feats = ['scan', 'camera'];
            Host.has = (n) => feats.includes(n) || has(n);
            const opened = [];
            Scan.open = () => { opened.push('scan:' + (app.dirHandle && app.dirHandle.name)); };
            Camera.open = () => { opened.push('camera:' + (app.dirHandle && app.dirHandle.name)); };
            const opfs = await navigator.storage.getDirectory();
            const order = async (name) => {
                try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
                return opfs.getDirectoryHandle(name, { create: true });
            };
            const tile = document.getElementById('start-capture');
            const card = () => document.getElementById('open-card');
            const shown = () => card() && !card().classList.contains('hidden');

            // Both: Scan or Capture first
            Start.capture(tile);
            await sleep(50);
            out.menu = [...document.querySelectorAll('#context-menu [role^="menuitem"]')].map(b => b.textContent.trim()).join('|');
            [...document.querySelectorAll('#context-menu [role^="menuitem"]')].find(b => /Scan/.test(b.textContent)).click();
            await until(shown);
            out.scanCard = shown() && document.getElementById('oc-title').textContent;
            out.newShown = !document.getElementById('oc-new').classList.contains('hidden') === Host.has('places');
            // Browse… picks a folder: it opens, and Scan opens on it
            const empty = await order('Scan here');
            window.showDirectoryPicker = async () => empty;
            document.getElementById('oc-browse').click();
            await until(() => opened.length);
            out.scanned = opened.join();
            out.open = app.dirHandle && app.dirHandle.name;
            await app.closeFolder();

            // Picker cancelled: nothing follows a folder opened later
            opened.length = 0;
            feats = ['scan'];
            Start.capture(tile);
            await until(shown);
            window.showDirectoryPicker = async () => { throw new DOMException('cancelled', 'AbortError'); };
            document.getElementById('oc-browse').click();
            await sleep(200);
            const other = await order('Just open');
            window.showDirectoryPicker = async () => other;
            await app.browseFolder();
            await until(() => app.dirHandle && app.dirHandle.name === 'Just open');
            await sleep(200);
            out.cancelled = opened.length === 0 && app.dirHandle.name === 'Just open';
            await app.closeFolder();

            // Capture: a recent folder from the card, then Camera
            feats = ['scan', 'camera'];
            opened.length = 0;
            Start.capture(tile);
            await sleep(50);
            [...document.querySelectorAll('#context-menu [role^="menuitem"]')].find(b => /camera/.test(b.textContent)).click();
            await until(shown);
            out.camCard = document.getElementById('oc-title').textContent;
            await until(() => card().querySelector('[data-oc="recent"]'));
            const rec = [...card().querySelectorAll('[data-oc="recent"]')].find(b => /Scan here/.test(b.textContent));
            if (rec) rec.click();
            await until(() => opened.length, 200);
            out.captured = opened.join();

            // With a project open, straight in (no card)
            opened.length = 0;
            feats = ['scan'];
            Start.capture(tile);
            await sleep(50);
            out.direct = opened.join() + (shown() ? ' +card' : '');
            // The normal Open a folder card has none of it
            await app.closeFolder();
            await OpenCard.open();
            out.plain = document.getElementById('oc-title').textContent === 'Open a folder' && document.getElementById('oc-new').classList.contains('hidden');
            OpenCard.close();
            return out;
        });
        check('home: Scan or Capture asks which first, when there are both', r.menu === 'Scan…|Capture with a camera…', r.menu);
        check('... then where to: the Open a folder card, as Scan into a project', r.scanCard === 'Scan into a project', String(r.scanCard));
        check('... with New project… where projects can be made', r.newShown);
        check('... a folder picked there opens, and Scan opens on it', r.scanned === 'scan:Scan here' && r.open === 'Scan here', JSON.stringify(r));
        check('... the picker cancelled, a folder opened later doesn\'t start a scan', r.cancelled, JSON.stringify(r));
        check('... Capture: a recent folder from the card, and Camera opens on it', r.camCard === 'Capture into a project' && r.captured === 'camera:Scan here', JSON.stringify(r));
        check('... with a project open, Scan opens at once (no card)', r.direct === 'scan:Scan here', r.direct);
        check('... and Open a folder is as it was', r.plain);
        check('home Scan or Capture: no JS errors', !issues.errors.length, issues.errors.join(' | '));
        await page.close();
    }

    console.log('adjust (develop.js, adjust.js)');
    {
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        // The maths, on the GPU and the CPU
        const m = await page.evaluate(async () => {
            const out = {};
            out.compact = JSON.stringify(Develop.clean({ exposure: 0.5, contrast: 0, levels: { rgb: [0, 1, 1, 0, 1], r: [0.1, 1, 0.9, 0, 1] }, curve: { rgb: [[0, 0], [1, 1]] }, hsl: { sat: [0, 0, 0, 0, 0, 0, 0, 0] } }));
            out.none = Develop.clean({ exposure: 0, curve: { rgb: [[0, 0], [0.5, 0.5], [1, 1]] } }) === null && !Develop.active({});
            out.clamped = JSON.stringify(Develop.clean({ exposure: 9, tint: -400, levels: { rgb: [0.8, 50, 0.2, 0, 1] } }));
            const id = Develop.tables({}).channels;
            out.identity = [...Array(256).keys()].every(i => Math.abs(id[i * 4] - i / 255) < 1e-6 && Math.abs(id[i * 4 + 2] - i / 255) < 1e-6);
            // +1 EV doubles the light: mid grey 0.5 → toGamma(2 · toLinear(0.5))
            const ev = Develop.tables({ exposure: 1 }).channels;
            out.exposure = Math.abs(ev[128 * 4] - Develop.toGamma(2 * Develop.toLinear(128 / 255))) < 1e-5;
            // A curve never turns back, however its points sit
            const f = Develop.spline([[0, 0], [0.2, 0.6], [0.25, 0.62], [1, 1]]);
            let mono = true, prev = -1;
            for (let i = 0; i <= 200; i++) { const y = f(i / 200); if (y < prev - 1e-9) mono = false; prev = y; }
            out.monotone = mono && Math.abs(f(0.2) - 0.6) < 1e-9;
            // The same picture from the GPU and the CPU (colour table too)
            const c = document.createElement('canvas');
            c.width = 300; c.height = 200;
            const g = c.getContext('2d');
            const img = g.createImageData(300, 200);
            for (let i = 0; i < img.data.length; i += 4) {
                img.data[i] = (i * 7) % 256; img.data[i + 1] = (i * 13) % 256; img.data[i + 2] = (i * 29) % 256; img.data[i + 3] = 255;
            }
            g.putImageData(img, 0, 0);
            const adj = { exposure: 0.4, contrast: 30, shadows: 40, temp: -20, vibrance: 25, saturation: 10, curve: { g: [[0, 0], [0.5, 0.6], [1, 1]] }, hsl: { hue: [20, 0, 0, 0, 0, -30, 0, 0], sat: [0, 0, 0, 40, 0, 0, 0, 0], lum: [0, 0, 0, 0, 0, 30, 0, 0] } };
            const gpu = document.createElement('canvas');
            gpu.width = 300; gpu.height = 200;
            gpu.getContext('2d').drawImage(c, 0, 0);
            out.hasGpu = !!Develop.gpu();
            Develop.applyCanvas(gpu, adj);
            const a = gpu.getContext('2d').getImageData(0, 0, 300, 200).data;
            const b = Develop.applyCPU(new Uint8ClampedArray(img.data), Develop.tables(adj));
            let worst = 0;
            for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
            out.gpuCpu = worst;
            // In tiles: the same
            const tiled = document.createElement('canvas');
            tiled.width = 300; tiled.height = 200;
            tiled.getContext('2d').drawImage(c, 0, 0);
            Develop.TILE = 64;
            Develop.applyCanvas(tiled, adj);
            Develop.TILE = 2048;
            const t = tiled.getContext('2d').getImageData(0, 0, 300, 200).data;
            out.tiles = t.every((v, i) => Math.abs(v - a[i]) <= 1);
            // Auto color takes a cast off
            const cast = new Uint8ClampedArray(64 * 64 * 4);
            for (let i = 0; i < cast.length; i += 4) { const v = (i / 4) % 64 * 2; cast[i] = 110 + v; cast[i + 1] = 90 + v * 0.8; cast[i + 2] = 60 + v * 0.5; cast[i + 3] = 255; }
            const fixed = Develop.applyCPU(cast, Develop.tables(Develop.auto(cast, null, { colour: true })), new Uint8ClampedArray(cast.length));
            const mean = (px, k) => { let s = 0; for (let i = k; i < px.length; i += 4) s += px[i]; return s / (px.length / 4); };
            const spread = (px) => Math.max(mean(px, 0), mean(px, 1), mean(px, 2)) - Math.min(mean(px, 0), mean(px, 1), mean(px, 2));
            out.cast = [Math.round(spread(cast)), Math.round(spread(fixed))];
            // White balance picked from a warm grey makes it grey; a clipped
            // or black patch can't tell
            const warm = new Uint8ClampedArray(9 * 4);
            for (let i = 0; i < warm.length; i += 4) { warm[i] = 140; warm[i + 1] = 128; warm[i + 2] = 112; warm[i + 3] = 255; }
            const wb = Develop.neutralWB(warm);
            const wbOut = Develop.applyCPU(warm, Develop.tables(wb), new Uint8ClampedArray(warm.length));
            const clipped = warm.slice(); clipped[0] = 255;
            out.wbPick = [wb.temp, wb.tint, Math.round(spread(wbOut)), Develop.neutralWB(clipped), Develop.neutralWB(new Uint8ClampedArray(36).fill(5))];
            // Grading, looks, vignette and grain: the GPU and the CPU agree too
            out.fxWorst = 0;
            for (const fx of [{ grade: { s: [200, 60, -10], h: [40, 40, 10] }, gradeBalance: 30 }, { look: 'instant', lookAmount: 150 }, { vignette: -60, vigRound: 40 }, { vignette: 50, vigRound: -60 }, { grain: 70, grainSize: 60 }, { grain: 60, grainColor: 80 }, { halation: 80 }, { look: 'cinestill800t' }, { look: 'trix' }]) {
                const cv = document.createElement('canvas');
                cv.width = 300; cv.height = 200;
                cv.getContext('2d').drawImage(c, 0, 0);
                Develop.TILE = 128;
                Develop.applyCanvas(cv, fx);
                Develop.TILE = 2048;
                const gp = cv.getContext('2d').getImageData(0, 0, 300, 200).data;
                const T = Develop.tables(fx);
                const glow = T.fx && T.fx.hal[0] ? Develop.canvasGlow(c, T) : null;
                const cp = Develop.applyCPU(new Uint8ClampedArray(img.data), T, new Uint8ClampedArray(img.data.length), { x: 0, y: 0, w: 300, W: 300, H: 200, glow });
                for (let i = 0; i < gp.length; i++) out.fxWorst = Math.max(out.fxWorst, Math.abs(gp[i] - cp[i]));
            }
            out.defaults = JSON.stringify(Develop.clean({ vigMid: 50, grainSize: 25, lookAmount: 80, gradeBlend: 50, look: 'nope', grade: { s: [400, 0, 0], h: [370, 20, 0] } }));
            // A vignette darkens the corners, not the middle
            const grey = new Uint8ClampedArray(100 * 100 * 4).fill(128);
            const v = Develop.applyCPU(grey, Develop.tables({ vignette: -80 }), new Uint8ClampedArray(grey.length), { x: 0, y: 0, w: 100, W: 100, H: 100 });
            out.vignette = [v[(50 * 100 + 50) * 4], v[0]];
            // Every film's settings are kept whole
            out.looksWhole = Develop.LOOKS.every(l => { const c = Develop.clean(l.adj); return c && Object.keys(l.adj).every(k => k in c); });
            out.processes = [...new Set(Develop.LOOKS.map(l => l.process))].join();
            // Black and white films see colours their own way: Acros (orthopanchromatic)
            // darkens reds and lightens blues, SFX (extended red) the opposite
            const filmGrey = (look, rgb) => Develop.applyCPU(new Uint8ClampedArray([...rgb, 255]), Develop.tables({ look }), new Uint8ClampedArray(4));
            const red = [200, 40, 40], blue = [40, 60, 200];
            const ac = [filmGrey('acros', red), filmGrey('acros', blue)], sf = [filmGrey('sfx', red), filmGrey('sfx', blue)];
            out.mono = ac[0][0] === ac[0][1] && ac[0][1] === ac[0][2] && ac[0][0] < sf[0][0] && ac[1][0] > sf[1][0];
            // Halation: a red glow round a light in the dark, none far away
            const hc = document.createElement('canvas');
            hc.width = 400; hc.height = 300;
            const hg = hc.getContext('2d');
            hg.fillStyle = '#000'; hg.fillRect(0, 0, 400, 300);
            hg.fillStyle = '#fff'; hg.beginPath(); hg.arc(200, 150, 6, 0, 7); hg.fill();
            Develop.applyCanvas(hc, { halation: 100 });
            const near = hg.getImageData(211, 150, 1, 1).data, far = hg.getImageData(20, 20, 1, 1).data;
            out.halation = [...near.slice(0, 3), far[0]];
            // Detail. Sharpening: more contrast across an edge
            const edge = new Uint8ClampedArray(40 * 10 * 4);
            for (let i = 0; i < 400; i++) { const v = i % 40 < 20 ? 80 : 170; edge.set([v, v, v, 255], i * 4); }
            const sh = Develop.applyDetail(edge.slice(), 40, 10, Develop.detail(Develop.full({ sharpen: 100 })));
            out.sharpen = [sh[(5 * 40 + 19) * 4], sh[(5 * 40 + 20) * 4], sh[(5 * 40 + 5) * 4]];
            // Noise reduction: a noisy flat patch smoother, a strong edge kept
            const noisy = new Uint8ClampedArray(60 * 60 * 4);
            for (let i = 0; i < 3600; i++) {
                const base = i % 60 < 30 ? 60 : 200, nz = ((i * 2654435761) >>> 0) % 21 - 10, c = ((i * 40503) >>> 0) % 31 - 15;
                noisy.set([base + nz + c, base + nz - c, base + nz, 255], i * 4);
            }
            const chroma = (px, k, from, to) => { let a = [], s2 = 0; for (let y = 10; y < 50; y++) for (let x = from; x < to; x++) a.push(px[(y * 60 + x) * 4 + k] - px[(y * 60 + x) * 4 + 1]); const m = a.reduce((p, q) => p + q, 0) / a.length; for (const v of a) s2 += (v - m) ** 2; return Math.sqrt(s2 / a.length); };
            const lum = (px, from, to) => { let a = []; for (let y = 10; y < 50; y++) for (let x = from; x < to; x++) a.push(px[(y * 60 + x) * 4 + 2]); const m = a.reduce((p, q) => p + q, 0) / a.length; return Math.sqrt(a.reduce((p, q) => p + (q - m) ** 2, 0) / a.length); };
            const nr = Develop.applyDetail(noisy.slice(), 60, 60, Develop.detail(Develop.full({ noise: 80 })));
            const cn = Develop.applyDetail(noisy.slice(), 60, 60, Develop.detail(Develop.full({ colorNoise: 100 })));
            out.noise = [Math.round(lum(noisy, 2, 26)), Math.round(lum(nr, 2, 26)), nr[(30 * 60 + 27) * 4 + 2] < 90 && nr[(30 * 60 + 32) * 4 + 2] > 170];
            out.colorNoise = [Math.round(chroma(noisy, 0, 2, 26)), Math.round(chroma(cn, 0, 2, 26))];
            // In blocks with margins, the same as all at once; left out of small previews
            const big = document.createElement('canvas');
            big.width = 300; big.height = 200;
            big.getContext('2d').drawImage(c, 0, 0);
            const big2 = document.createElement('canvas');
            big2.width = 300; big2.height = 200;
            big2.getContext('2d').drawImage(c, 0, 0);
            const det = { sharpen: 80, sharpMask: 30, noise: 50, colorNoise: 40 };
            Develop.TILE = 64;
            Develop.applyCanvas(big, det);
            Develop.TILE = 2048;
            Develop.applyCanvas(big2, det);
            const b1 = big.getContext('2d').getImageData(0, 0, 300, 200).data, b2 = big2.getContext('2d').getImageData(0, 0, 300, 200).data;
            let worstTile = 0;
            for (let i = 0; i < b1.length; i++) worstTile = Math.max(worstTile, Math.abs(b1[i] - b2[i]));
            out.detailTiles = worstTile;
            const small = document.createElement('canvas');
            small.width = 300; small.height = 200;
            small.getContext('2d').drawImage(c, 0, 0);
            out.previewSkips = Develop.applyCanvas(small, { sharpen: 150 }, { scale: 0.3 }) && small.getContext('2d').getImageData(0, 0, 300, 200).data.every((v, i) => v === img.data[i]);
            // Masks: each kind the same on the GPU and the CPU, in tiles
            out.maskWorst = 0;
            for (const mk of [{ type: 'linear', linear: [0.1, 0.5, 0.6, 0.5], adj: { exposure: 1.5, saturation: -60 } }, { type: 'radial', radial: [0.5, 0.5, 0.3, 0.2, 0.4, 0.5], invert: true, adj: { exposure: -1, temp: 40 } }, { type: 'brush', brush: [{ size: 0.2, feather: 0.5, flow: 1, pts: [0.2, 0.3, 0.7, 0.6] }, { size: 0.05, feather: 0, flow: 1, erase: true, pts: [0.4, 0.4, 0.5, 0.5] }], adj: { exposure: 1, vibrance: 50 } }]) {
                const adjM = { masks: [mk] };
                const cv = document.createElement('canvas');
                cv.width = 300; cv.height = 200;
                cv.getContext('2d').drawImage(c, 0, 0);
                Develop.TILE = 64;
                Develop.applyCanvas(cv, adjM);
                Develop.TILE = 2048;
                const gp = cv.getContext('2d').getImageData(0, 0, 300, 200).data;
                const cp = Develop.applyCPU(new Uint8ClampedArray(img.data), Develop.tables(adjM), new Uint8ClampedArray(img.data.length), { x: 0, y: 0, w: 300, W: 300, H: 200 });
                for (let i = 0; i < gp.length; i++) out.maskWorst = Math.max(out.maskWorst, Math.abs(gp[i] - cp[i]));
            }
            // A mask stays on its spot of the photo when the photo is cropped
            const flat = document.createElement('canvas');
            flat.width = 400; flat.height = 200;
            const fg2 = flat.getContext('2d');
            fg2.fillStyle = '#606060'; fg2.fillRect(0, 0, 400, 200);
            const spot = { masks: [{ type: 'radial', radial: [0.25, 0.5, 0.15, 0.15, 0, 0.1], adj: { exposure: 2 } }] };
            const whole = document.createElement('canvas');
            whole.width = 400; whole.height = 200;
            whole.getContext('2d').drawImage(flat, 0, 0);
            Develop.applyCanvas(whole, spot);
            const ed = CropEditor.fromSnapshot(400, 200, { q: 0, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0, y1: 0.5 } });
            const left = ed.drawOutput(flat);
            Develop.applyCanvas(left, spot, { map: Develop.cropMap(ed, 400, 200) });
            const at = (cv, x, y) => cv.getContext('2d').getImageData(x, y, 1, 1).data[0];
            out.maskCrop = [at(whole, 100, 100), at(left, 100, 100), at(whole, 300, 100), at(left, 180, 100)];
            out.maskClean = JSON.stringify(Develop.cleanMasks([{ type: 'radial', radial: [0.5, 0.5, 0, 50, 0, 2], adj: { exposure: 9, nope: 3 } }, { type: 'linear', linear: [0.2, 0.2, 0.2, 0.2] }, { type: 'brush', brush: [] }, { type: 'what' }]));
            // The colour table (~15 ms to make) is made once for its colour
            // settings: not again as Exposure is dragged, nor for a tab of
            // looks drawn again (a slider let go, a 250–450 ms pause before)
            const made = () => { let n = 0; const mk = Develop.makeColourLut; Develop.makeColourLut = function (...a) { n++; return mk.apply(this, a); }; return { n: () => n, done: () => { Develop.makeColourLut = mk; } }; };
            let lc = made();
            const sat = Develop.tables({ saturation: 20, exposure: 0.3 }).lut;
            const sat2 = Develop.tables({ saturation: 20, exposure: 0.7, contrast: 10 }).lut;
            const sat3 = Develop.tables({ saturation: 25, exposure: 0.7 }).lut;
            out.lutKept = [lc.n(), sat === sat2, sat3 !== sat2, Math.abs(sat3[400] - sat2[400]) > 0];
            lc.done();
            const tab = Develop.LOOKS.filter(l => l.process === 'C-41');
            for (const l of tab) Develop.tables({ exposure: 0.2, look: l.id });
            lc = made();
            for (const l of tab) Develop.tables({ exposure: 0.4, look: l.id });
            out.lutKept.push(tab.length, lc.n());
            lc.done();
            return out;
        });
        check('adjust: the color table is made once for its color settings (dragging Exposure, a tab of looks drawn again)',
            String(m.lutKept) === `2,true,true,true,${m.lutKept[4]},0` && m.lutKept[4] >= 5, JSON.stringify(m.lutKept));
        check('adjust: settings kept compact, nothing left is none, out of range brought in',
            m.compact === '{"exposure":0.5,"levels":{"r":[0.1,1,0.9,0,1]}}' && m.none && m.clamped === '{"exposure":5,"tint":-100,"levels":{"rgb":[0.8,9.99,0.81,0,1]}}', JSON.stringify(m));
        check('adjust: no settings change nothing; +1 EV doubles the light; curves never turn back', m.identity && m.exposure && m.monotone, JSON.stringify(m));
        check('adjust: the GPU and the CPU agree (within a level), in tiles too', m.hasGpu && m.gpuCpu <= 1 && m.tiles, JSON.stringify(m));
        check('adjust: Auto color takes the cast off a faded print', m.cast[0] > 40 && m.cast[1] < 8, JSON.stringify(m.cast));
        check('adjust: white balance picked from a warm gray makes it gray; a clipped or black patch is left alone', m.wbPick[0] < 0 && m.wbPick[2] <= 2 && m.wbPick[3] === null && m.wbPick[4] === null, JSON.stringify(m.wbPick));
        check('adjust: grading, looks, vignette and grain agree on the GPU and the CPU, in tiles', m.fxWorst <= 1, JSON.stringify(m.fxWorst));
        check('adjust: settings at their defaults, an unknown look and an empty wheel aren\'t kept', m.defaults === '{"grade":{"h":[10,20,0]}}', m.defaults);
        check('adjust: a vignette darkens the corners and leaves the middle', m.vignette[0] === 128 && m.vignette[1] < 60, JSON.stringify(m.vignette));
        check('adjust: films by process (C-41, E-6, ECN-2, B&W), every one\'s settings kept whole', m.looksWhole && m.processes === 'C-41,E-6,ECN-2,B&W,Creative', JSON.stringify([m.looksWhole, m.processes]));
        check('adjust: black-and-white films see color their own way (Acros darkens reds, SFX lightens them)', m.mono, JSON.stringify(m.mono));
        check('adjust: sharpening adds contrast at an edge, not on flat ground', m.sharpen[0] < 80 && m.sharpen[1] > 170 && m.sharpen[2] === 80, JSON.stringify(m.sharpen));
        check('adjust: noise reduction smooths a noisy patch and keeps the edge; color noise takes out color blotches', m.noise[1] < m.noise[0] / 2 && m.noise[2] && m.colorNoise[1] < m.colorNoise[0] / 2, JSON.stringify([m.noise, m.colorNoise]));
        check('adjust: detail in blocks is the same as all at once, and left out of small previews', m.detailTiles <= 1 && m.previewSkips, JSON.stringify([m.detailTiles, m.previewSkips]));
        check('adjust: masks (linear, radial, brush with erase) agree on the GPU and the CPU, in tiles', m.maskWorst <= 1, JSON.stringify(m.maskWorst));
        check('adjust: a mask stays on its spot of the photo when it\'s cropped', m.maskCrop[0] > 150 && Math.abs(m.maskCrop[0] - m.maskCrop[1]) <= 1 && m.maskCrop[2] === 96 && m.maskCrop[3] === 96, JSON.stringify(m.maskCrop));
        check('adjust: masks are checked (sizes and sliders in range, empty or unknown ones dropped)', m.maskClean === '[{"type":"radial","invert":false,"adj":{"exposure":5},"radial":[0.5,0.5,0.002,10,0,1]}]', m.maskClean);
        check('adjust: halation puts a red glow round a light, nothing far from it', m.halation[0] > 40 && m.halation[0] > m.halation[1] * 2 && m.halation[3] === 0, JSON.stringify(m.halation));

        const r = await page.evaluate(async () => {
            let step = 'start';
            try { return await (async () => {
            const out = {};
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const until = async (fn, n = 200) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(50); };
            const key = (k, o = {}) => window.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
            const opfs = await navigator.storage.getDirectory();
            try { await opfs.removeEntry('adjusted', { recursive: true }); } catch (e) { /* fresh */ }
            const dir = await opfs.getDirectoryHandle('adjusted', { create: true });
            const photo = async (shade) => {
                const c = document.createElement('canvas');
                c.width = 640; c.height = 480;
                const g = c.getContext('2d');
                const grad = g.createLinearGradient(0, 0, 640, 0);
                grad.addColorStop(0, `rgb(${shade - 40},${shade - 50},${shade - 60})`);
                grad.addColorStop(1, `rgb(${shade + 40},${shade + 30},${shade + 20})`);
                g.fillStyle = grad; g.fillRect(0, 0, 640, 480);
                return new Blob([await (await new Promise(res => c.toBlob(res, 'image/jpeg', 0.92))).arrayBuffer()], { type: 'image/jpeg' });
            };
            const originals = {};
            for (const [n, s] of [['a.jpg', 100], ['b.jpg', 120]]) {
                const b = await photo(s);
                const fh = await dir.getFileHandle(n, { create: true });
                const w = await fh.createWritable(); await w.write(b); await w.close();
                originals[n] = new Uint8Array(await b.arrayBuffer());
            }
            const bytes = async (d, n) => new Uint8Array(await (await (await d.getFileHandle(n)).getFile()).arrayBuffer());
            const same = async (n) => { const now = await bytes(dir, n); return now.length === originals[n].length && now.every((v, i) => v === originals[n][i]); };
            const kept = async () => {
                try { return JSON.parse(await (await (await (await dir.getDirectoryHandle('.jeditor')).getFileHandle('edits.json')).getFile()).text()); } catch (e) { return null; }
            };
            const brightness = async (blob) => {
                const bmp = await createImageBitmap(blob);
                const c = document.createElement('canvas'); c.width = 64; c.height = 48;
                const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 64, 48); bmp.close();
                const px = g.getImageData(0, 0, 64, 48).data;
                let s = 0; for (let i = 0; i < px.length; i += 4) s += px[i] + px[i + 1] + px[i + 2];
                return s / (px.length / 4) / 3;
            };
            const f = (n) => app.files.find(x => x.name === n);
            const blobOf = async (src) => src.blob || await (await fetch(src.url)).blob();
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            app.openSingle(f('a.jpg'));
            const before = await brightness(await blobOf(await app.getDisplaySource(f('a.jpg'))));

            // Part of jEditor in a release, nothing to turn on: the mode
            // switch (modes.js) offers it, top left in single view, and the
            // right-click menu
            step = 'shown';
            out.onShown = Modes.shown().some(m => m[0] === 'adjust') && !!document.querySelector('#mode-row:not(.hidden) [data-mode="adjust"]') && app.buildContextItems(null, true).some(it => it[0] === 'Adjust…');

            // E opens Adjust on the photo
            step = 'E opens Adjust';
            key('e');
            await until(() => Adjust.ready);
            out.open = Adjust.isOpen && !document.getElementById('adjust-editor').classList.contains('hidden') && !!Adjust.gl && !!Adjust.hist && Adjust.hist.n > 0;
            const histBefore = Adjust.hist.l.reduce((s, v, i) => s + v * i, 0) / Adjust.hist.n;
            // A slider, as dragged: the photo and histogram follow
            const slider = document.getElementById('adj-exposure');
            slider.value = '1'; slider.dispatchEvent(new Event('input'));
            slider.dispatchEvent(new Event('change'));
            await sleep(80);
            const histAfter = Adjust.hist.l.reduce((s, v, i) => s + v * i, 0) / Adjust.hist.n;
            out.live = histAfter > histBefore + 20 && document.querySelector('#adj-exposure').closest('.adj-row').querySelector('.adj-num').value === '1.00';
            // Ctrl+Z inside Adjust undoes the slider; Ctrl+Shift+Z redoes it
            key('z', { ctrlKey: true });
            out.undoInside = Adjust.a.exposure === 0;
            key('Z', { ctrlKey: true, shiftKey: true });
            out.redoInside = Adjust.a.exposure === 1;
            // A step of a slider touches its own row and nothing else in the
            // panel (words put in again, the same, had the browser restyle
            // much of the window at every step); and a number typed that
            // comes to what it was is put right
            step = 'slider step';
            const exp = document.getElementById('adj-exposure'), expRow = exp.closest('.adj-row');
            const seen = new MutationObserver(() => {});
            seen.observe(Adjust.root, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style'] });
            exp.value = '1.5'; exp.dispatchEvent(new Event('input')); exp.dispatchEvent(new Event('change'));
            const touched = seen.takeRecords();
            seen.disconnect();
            const others = [...new Set(touched.filter(m => !expRow.contains(m.target)).map(m => m.target.id || m.target.className || m.target.nodeName))];
            out.sliderStep = Adjust.a.exposure === 1.5 && touched.length > 0 && !others.length || 'also changed: ' + others.join(', ');
            const expNum = expRow.querySelector('.adj-num');
            expNum.value = ''; Adjust.sync();
            out.numberBack = expNum.value === '1.50';
            key('z', { ctrlKey: true });
            out.sliderStepUndone = Adjust.a.exposure === 1 && expNum.value === '1.00' && exp.value === '1';
            // A look: one line in Basic, its menu the films by process; one
            // chosen goes on, with an amount, and None takes it off
            step = 'looks';
            document.getElementById('adj-look-pick').click();
            await sleep(30);
            const menu = document.getElementById('context-menu');
            out.lookMenu = !!menu && /None/.test(menu.textContent) && Develop.PROCESSES.every(([, label]) => menu.textContent.includes(label));
            app.closeContextMenu();
            const bw = Adjust.lookItems().find(i => i[0] === 'B&W');
            const trix = bw && bw[1].find(i => /Tri-X/.test(i[0]));
            if (trix) trix[1]();
            await sleep(60);
            out.lookOn = Adjust.result().look === 'trix' && !document.getElementById('adj-look-amount').classList.contains('hidden') && /Tri-X/.test(document.getElementById('adj-look-name').textContent)
                && Adjust.lookItems().find(i => i[0] === 'B&W')[1].find(i => /Tri-X/.test(i[0]))[3] === true;
            Adjust.lookItems()[0][1]();
            await sleep(30);
            out.lookOff = !Adjust.result().look && document.getElementById('adj-look-name').textContent === 'None';
            // A look's own sliders: picking one opens them; a change shows it
            // as modified, kept with the photo, and Reset puts it back
            step = 'look dial';
            Adjust.lookItems().find(i => i[0] === 'B&W')[1].find(i => /Tri-X/.test(i[0]))[1]();
            await sleep(40);
            const dial = document.getElementById('adj-look-dial');
            out.dialOpen = !dial.classList.contains('hidden') && dial.open;
            const lc = document.getElementById('adj-look-contrast');
            lc.value = '40'; lc.dispatchEvent(new Event('input')); lc.dispatchEvent(new Event('change'));
            await sleep(40);
            out.dialled = Adjust.result().lookAdj && Adjust.result().lookAdj.contrast === 40 && /modified/.test(document.getElementById('adj-look-name').textContent)
                && Adjust.result().look === 'trix';
            const fadeIn = document.getElementById('adj-look-fade');
            fadeIn.value = '12'; fadeIn.dispatchEvent(new Event('input')); fadeIn.dispatchEvent(new Event('change'));
            out.faded = Adjust.result().lookAdj.curve.rgb[0][0] === 0 && Math.abs(Adjust.result().lookAdj.curve.rgb[0][1] - 0.12) < 1e-6;
            const resetIt = Adjust.lookItems().find(i => /^Reset .*Tri-X/.test(i[0]));
            if (resetIt) resetIt[1]();
            out.dialReset = !!resetIt && !Adjust.result().lookAdj && !/modified/.test(document.getElementById('adj-look-name').textContent);
            // Your own looks: saved under a name, listed under Your looks,
            // put on with their settings; right-click renames, duplicates
            // or deletes, and a photo done with one keeps it
            step = 'own looks';
            try { localStorage.removeItem('jeditor.looks'); } catch (e) { /* none */ }
            lc.value = '25'; lc.dispatchEvent(new Event('input')); lc.dispatchEvent(new Event('change'));
            const promptL = UI.prompt;
            UI.prompt = async () => 'My Tri-X';
            await Adjust.saveLook();
            UI.prompt = promptL;
            const mine = Adjust.ownLooks();
            out.saved = mine.length === 1 && mine[0].name === 'My Tri-X' && mine[0].adj.contrast === 25;
            const items = Adjust.lookItems();
            const heading = items.findIndex(i => i[0] === 'Your looks' && i[1] === null);
            const row = items.find(i => i[0] === 'My Tri-X');
            out.listed = heading > 0 && !!row && Array.isArray(row[5]) && row[5].map(i => i[0]).join('|') === 'Rename…|Duplicate|Delete';
            Adjust.lookItems()[0][1]();
            row[1]();
            await sleep(40);
            const ra = Adjust.result();
            out.ownOn = ra.look === 'own:' + mine[0].id && ra.lookName === 'My Tri-X' && ra.lookAdj.contrast === 25 && document.getElementById('adj-look-name').textContent === 'My Tri-X';
            row[5][1][1]();
            out.duplicated = Adjust.ownLooks().length === 2;
            for (const o of Adjust.ownLooks()) Adjust.ownLookItems(o)[2][1]();
            out.deleted = Adjust.ownLooks().length === 0 && Adjust.result().look === 'own:' + mine[0].id && !Adjust.lookItems().some(i => i[0] === 'Your looks');
            Adjust.lookItems()[0][1]();
            await sleep(30);
            // A grading wheel: dragged out to the right is red, strong
            step = 'wheel';
            const grading = [...document.querySelectorAll('details.adj-sec')].find(d => /Color grading/.test(d.querySelector('summary').textContent));
            grading.open = true;
            await sleep(30);
            const wheel = document.querySelector('.adj-wheel canvas');
            const wr = wheel.getBoundingClientRect();
            const pe = (type, x, y) => wheel.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, bubbles: true }));
            pe('pointerdown', wr.left + wr.width * 0.95, wr.top + wr.height / 2);
            pe('pointerup', wr.left + wr.width * 0.95, wr.top + wr.height / 2);
            const g = Adjust.result().grade.s;
            out.wheel = (g[0] < 5 || g[0] > 355) && g[1] === 100;
            // Presets: saved under a name, and put on again
            step = 'presets';
            const prompt0 = UI.prompt;
            UI.prompt = async () => 'Red shadows';
            await Adjust.savePreset();
            UI.prompt = prompt0;
            Adjust.reset();
            const pr = Adjust.presets().find(p => p.name === 'Red shadows');
            Adjust.setAll(pr.adj);
            out.preset = Adjust.result().grade.s[1] === 100 && Adjust.result().exposure === 1;
            Adjust.resetSection('grading');
            // Masks: a linear gradient drawn on the photo, a brush painted
            step = 'masks';
            const msec = document.getElementById('adj-masks-sec');
            msec.open = true;
            msec.dispatchEvent(new Event('toggle'));
            await sleep(30);
            const ov = document.getElementById('adj-overlay');
            const or = ov.getBoundingClientRect();
            const pd = (type, fx, fy) => ov.dispatchEvent(new PointerEvent(type, { clientX: or.left + or.width * fx, clientY: or.top + or.height * fy, pointerId: 1, bubbles: true }));
            document.querySelector('[data-add-mask="linear"]').click();
            pd('pointerdown', 0.5, 0.1); pd('pointermove', 0.5, 0.3); pd('pointermove', 0.5, 0.5); pd('pointerup', 0.5, 0.5);
            const lin = Adjust.result() && Adjust.result().masks && Adjust.result().masks[0];
            out.linearDrawn = !!lin && lin.type === 'linear' && Math.abs(lin.linear[1] - 0.1) < 0.02 && Math.abs(lin.linear[3] - 0.5) < 0.02;
            document.querySelector('[data-add-mask="brush"]').click();
            pd('pointerdown', 0.2, 0.7); pd('pointermove', 0.4, 0.7); pd('pointermove', 0.6, 0.72); pd('pointerup', 0.6, 0.72);
            const sl = document.getElementById('adj-mask-exposure');
            sl.value = '1.5'; sl.dispatchEvent(new Event('input')); sl.dispatchEvent(new Event('change'));
            await sleep(60);
            const ms = Adjust.result().masks;
            out.brushPainted = ms.length === 2 && ms[1].type === 'brush' && ms[1].brush[0].pts.length >= 4 && ms[1].adj.exposure === 1.5;
            out.maskList = document.querySelectorAll('.adj-mask-item').length === 2;
            Adjust.resetSection('masks');
            out.masksReset = !(Adjust.result() || {}).masks;
            msec.open = false;
            msec.dispatchEvent(new Event('toggle'));
            // Detail: the 1:1 view, from the full photo, moved by a click
            step = 'detail';
            document.getElementById('adj-detail-sec').open = true;
            document.getElementById('adj-detail-sec').dispatchEvent(new Event('toggle'));
            await until(() => Adjust.fullCanvas && document.getElementById('adj-loupe').width > 1);
            const lr0 = { ...Adjust._loupeRect };
            const cr = Adjust.canvas.getBoundingClientRect();
            document.getElementById('adj-stage').dispatchEvent(new PointerEvent('pointerdown', { clientX: cr.left + cr.width * 0.2, clientY: cr.top + cr.height * 0.3, bubbles: true }));
            out.loupe = Adjust.fullCanvas.width === 640 && Adjust._loupeRect.x < lr0.x && !document.getElementById('adj-loupe-box').classList.contains('hidden');
            document.getElementById('adj-detail-sec').open = false;
            document.getElementById('adj-detail-sec').dispatchEvent(new Event('toggle'));
            // Texture, Clarity and Dehaze: in Presence, above Vibrance; a
            // slider sets its own setting
            const presRows = [...document.querySelectorAll('#adj-color .adj-range')].map(x => x.id);
            out.presence = presRows.join() === 'adj-texture,adj-clarity,adj-dehaze,adj-vibrance,adj-saturation';
            const clar = document.getElementById('adj-clarity');
            clar.value = 40;
            clar.dispatchEvent(new Event('input'));
            clar.dispatchEvent(new Event('change'));
            out.presence = out.presence && Adjust.result().clarity === 40;
            Adjust.undo();
            out.presence = out.presence && !Adjust.result()?.clarity;
            // Descreen, in Restore: a photo that isn't printed has no dots
            // to find, so it stays off (and its sliders hidden)
            step = 'descreen';
            Adjust.showPane('restore');
            const dsTools = document.getElementById('adj-descreen-tools');
            const dsHidden0 = dsTools.classList.contains('hidden');
            document.getElementById('adj-descreen').click();
            await until(() => !Adjust._descreening);
            await new Promise(r => setTimeout(r, 50));
            out.descreenOff = dsHidden0 && !Adjust.a.descreen && dsTools.classList.contains('hidden');
            // Turned on (as a found screen does): its sliders show
            Adjust.setAll({ ...Adjust.result(), descreen: 100, screen: 6 });
            out.descreenOn = !dsTools.classList.contains('hidden') && Adjust.result().descreen === 100 && Adjust.result().screen === 6;
            Adjust.undo();
            out.descreenUndone = !Adjust.a.descreen && dsTools.classList.contains('hidden');
            // Scratches, in Restore: a drag along one is a line there (a
            // click is still red-eye); undo takes it off
            step = 'scratch';
            const scratchOv = document.getElementById('adj-spot-overlay');
            const scratchBox = scratchOv.getBoundingClientRect();
            const spotsBefore = (Adjust.a.spots || []).length;
            const scratchPtr = (type, fx, fy) => scratchOv.dispatchEvent(new PointerEvent(type, { clientX: scratchBox.left + scratchBox.width * fx, clientY: scratchBox.top + scratchBox.height * fy, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 7, bubbles: true }));
            scratchPtr('pointerdown', 0.2, 0.3);
            for (let k = 1; k <= 10; k++) scratchPtr('pointermove', 0.2 + 0.05 * k, 0.3 + 0.02 * k);
            scratchPtr('pointerup', 0.7, 0.5);
            const scratchSpot = (Adjust.a.spots || [])[spotsBefore];
            out.scratchLine = !scratchOv.classList.contains('hidden') && (Adjust.a.spots || []).length === spotsBefore + 1 && !!scratchSpot && scratchSpot.t === 'line' && scratchSpot.pts.length >= 4
                && !!(Adjust.result().spots || []).find(x => x.t === 'line');
            Adjust.undo();
            out.scratchUndone = (Adjust.a.spots || []).length === spotsBefore;
            Adjust.showPane('edit');
            // White balance picked from the photo: W (or Pick grey), a click on
            // something grey; Esc stops picking without leaving Adjust
            step = 'white balance';
            const pick = document.getElementById('adj-wb-pick');
            const colorSec = pick.closest('details');
            pick.click();
            out.pickOn = Adjust.picking && pick.getAttribute('aria-pressed') === 'true' && colorSec.open;
            key('Escape');
            out.pickEsc = !Adjust.picking && Adjust.isOpen;
            key('w');
            const temp0 = Adjust.a.temp;
            const wr2 = Adjust.canvas.getBoundingClientRect();
            document.getElementById('adj-stage').dispatchEvent(new PointerEvent('pointerdown', { clientX: wr2.left + wr2.width / 2, clientY: wr2.top + wr2.height / 2, button: 0, bubbles: true }));
            await sleep(60);
            const mid = Adjust.base.getContext('2d').getImageData(Adjust.base.width / 2 - 2, Adjust.base.height / 2 - 2, 5, 5).data;
            const midOut = Develop.applyCPU(mid, Develop.tables({ temp: Adjust.a.temp, tint: Adjust.a.tint }), new Uint8ClampedArray(mid.length));
            const avg = (px, k) => { let t = 0; for (let i = k; i < px.length; i += 4) t += px[i]; return t / (px.length / 4); };
            const midSpread = Math.max(avg(midOut, 0), avg(midOut, 1), avg(midOut, 2)) - Math.min(avg(midOut, 0), avg(midOut, 1), avg(midOut, 2));
            out.picked = !Adjust.picking && Adjust.a.temp < 0 && midSpread <= 3 && pick.getAttribute('aria-pressed') === 'false';
            out.wb = [Adjust.a.temp, Adjust.a.tint, Math.round(midSpread)];
            key('z', { ctrlKey: true });
            out.pickUndone = Adjust.a.temp === temp0 && Adjust.a.exposure === 1;
            // Before and after (\\)
            key('\\');
            await sleep(50);
            out.beforeShown = Adjust.before && !document.getElementById('adj-before-tag').classList.contains('hidden');
            key('\\');
            // Done (Enter): kept with the photo, the file isn't touched
            step = 'Done';
            key('Enter');
            await until(async () => (await kept()) && (await kept()).edits['a.jpg']);
            const k1 = await kept();
            out.kept = !Adjust.isOpen && f('a.jpg')._edit && f('a.jpg')._edit.adj.exposure === 1 && k1.edits['a.jpg'].adj.exposure === 1 && await same('a.jpg');
            out.noBar = !document.getElementById('edits-bar');
            const shown = await app.getDisplaySource(f('a.jpg'));
            out.shownBrighter = (await brightness(await blobOf(shown))) > before + 25;
            await until(() => f('a.jpg').thumbnailUrl && !f('a.jpg')._thumbStale);
            out.thumbBrighter = (await brightness(await (await fetch(f('a.jpg').thumbnailUrl)).blob())) > before + 25;
            out.pencil = !!document.querySelector('#file-edit:not(.hidden)');

            // A turn on an adjusted photo is kept with it too
            step = 'turn';
            await app.rotateImage(f('a.jpg'), 90);
            out.turnKept = f('a.jpg')._edit.q === 1 && f('a.jpg')._edit.adj.exposure === 1 && await same('a.jpg');
            // Ctrl+Z: the turn back; again: the adjustment gone
            await app.undo();
            await app.undo();
            out.undone = !f('a.jpg')._edit;
            // Back, with saturation off too, for the next steps
            Edits.set([{ file: f('a.jpg'), edit: Edits.withAdj(null, { exposure: 1, saturation: -100 }) }], 'adjustments');

            // Copy and paste onto another photo (grid selection)
            step = 'paste';
            app.setView('grid');
            app.selection = new Set([f('a.jpg')]);
            app.currentFile = f('a.jpg');
            app.updateSelectionUI();
            key('C', { ctrlKey: true, shiftKey: true });
            app.selection = new Set([f('b.jpg')]);
            app.currentFile = f('b.jpg');
            app.updateSelectionUI();
            key('V', { ctrlKey: true, shiftKey: true });
            out.pasted = f('b.jpg')._edit && f('b.jpg')._edit.adj.saturation === -100 && await same('b.jpg');

            // Opened again: the adjustments are still there
            step = 'reopen';
            await Edits.flush();
            await app.browseFolder();
            await until(() => app.files.length === 2 && f('a.jpg') && f('a.jpg')._edit);
            out.reopened = f('a.jpg')._edit.adj.exposure === 1 && f('b.jpg')._edit.adj.saturation === -100;

            // Export: copies with the adjustments, the originals left alone
            step = 'export';
            const prompt = UI.prompt;
            UI.prompt = async () => '';
            await app.exportCopies([f('b.jpg')]);
            UI.prompt = prompt;
            const ex = await (await (await dir.getDirectoryHandle('jEditor Export')).getFileHandle('b.jpg')).getFile();
            const exPx = await (async () => {
                const bmp = await createImageBitmap(ex);
                const c = document.createElement('canvas'); c.width = 8; c.height = 8;
                const g = c.getContext('2d'); g.drawImage(bmp, 0, 0, 8, 8); bmp.close();
                return g.getImageData(4, 4, 1, 1).data;
            })();
            out.exported = Math.max(Math.abs(exPx[0] - exPx[1]), Math.abs(exPx[1] - exPx[2])) <= 3 && await same('b.jpg');

            // Write edits to file: written into the photo, the edit gone
            step = 'save into photo';
            const choose = UI.choose;
            UI.choose = async () => 'ok';
            await Edits.saveAll({ list: [f('b.jpg')] });
            UI.choose = choose;
            out.saved = !f('b.jpg')._edit && !(await same('b.jpg')) && !!f('a.jpg')._edit;
            // From inside Adjust: ⋯ has it, and Ctrl+S keeps what's there,
            // leaves Adjust and saves over the original
            step = 'save over from Adjust';
            app.openSingle(f('a.jpg'));
            await app.enterAdjust();
            await until(() => Adjust.ready);
            out.adjustMenu = !!Adjust.moreItems().find(it => it[0] === 'Write edits to file');
            const choose1 = UI.choose;
            let askedInAdjust = false;
            UI.choose = async (o) => { askedInAdjust = /Apply to the original/.test(o.ok); return { answer: 'ok', checked: false }; };
            key('s', { ctrlKey: true });
            await until(() => !Adjust.isOpen && app._savingEdits, 40);
            await until(() => !app._savingEdits && !f('a.jpg')._edit, 400);
            UI.choose = choose1;
            out.savedFromAdjust = askedInAdjust && !Adjust.isOpen && !f('a.jpg')._edit && !(await same('a.jpg'));
            return out;
            })(); } catch (e) { return { error: step + ': ' + e.message }; }
        });
        check('adjust: part of jEditor in a release, nothing to turn on (the mode switch and the menu offer it)', r.onShown, JSON.stringify(r));
        check('adjust: E opens it on the GPU, with a histogram', r.open, JSON.stringify(r));
        check('adjust: sliders change the photo and its histogram live; Ctrl+Z / Ctrl+Shift+Z inside; \\ shows before', r.live && r.undoInside && r.redoInside && r.beforeShown, JSON.stringify(r));
        check('adjust: a step of a slider changes only its own row in the panel, and its number is always put right', r.sliderStep === true && r.numberBack && r.sliderStepUndone, JSON.stringify([r.sliderStep, r.numberBack, r.sliderStepUndone]));
        check('adjust: Look is one line whose menu has the films by process; one chosen goes on (with Amount), None takes it off', r.lookMenu && r.lookOn && r.lookOff, JSON.stringify(r));
        check('adjust: picking a look opens its sliders; Contrast and Fade change the look, shown as modified, and Reset puts it back', r.dialOpen && r.dialled && r.faded && r.dialReset, JSON.stringify(r));
        check('adjust: Save as a look keeps the look as dialled in under Your looks, with rename, duplicate and delete on its right-click; a photo done with it keeps it', r.saved && r.listed && r.ownOn && r.duplicated && r.deleted, JSON.stringify(r));
        check('adjust: a grading wheel takes a hue and strength; presets save and put settings back', r.wheel && r.preset, JSON.stringify(r));
        check('adjust: Detail shows the full photo at 1:1, where you click', r.loupe, JSON.stringify(r));
        check('adjust: Texture, Clarity and Dehaze are in Presence above Vibrance, and set their own settings; undo takes them off', r.presence, JSON.stringify(r.presence));
        check('adjust: in Restore, a drag along a scratch puts a line there; undo takes it off', r.scratchLine && r.scratchUndone, JSON.stringify([r.scratchLine, r.scratchUndone]));
        check('adjust: Descreen finds no dots in a photo that isn\'t printed; on, its sliders show; undo takes it off', r.descreenOff && r.descreenOn && r.descreenUndone, JSON.stringify([r.descreenOff, r.descreenOn, r.descreenUndone]));
        check('adjust: Pick gray (W) sets the white balance from a click on the photo, one Ctrl+Z; Esc stops picking', r.pickOn && r.pickEsc && r.picked && r.pickUndone, JSON.stringify(r));
        check('adjust: masks drawn and painted on the photo, with their own sliders', r.linearDrawn && r.brushPainted && r.maskList && r.masksReset, JSON.stringify(r));
        check('adjust: Done keeps it with the photo (edits.json), the file untouched, no Save bar', r.kept && r.noBar, JSON.stringify(r));
        check('adjust: the viewer and the thumbnail show it adjusted, with the pencil', r.shownBrighter && r.thumbBrighter && r.pencil, JSON.stringify(r));
        check('adjust: an adjusted photo\'s turn is kept with it; Ctrl+Z takes both back', r.turnKept && r.undone, JSON.stringify(r));
        check('adjust: Ctrl+Shift+C / V copy the adjustments onto other photos', r.pasted, JSON.stringify(r));
        check('adjust: still there when the project is opened again', r.reopened, JSON.stringify(r));
        check('adjust: Export writes them, Write edits to file writes them into the photo', r.exported && r.saved, JSON.stringify(r));
        check('adjust: ⋯ has Write edits to file, and Ctrl+S in Adjust saves over it', r.adjustMenu && r.savedFromAdjust, JSON.stringify([r.adjustMenu, r.savedFromAdjust]));

        // Without a project (photos picked on a phone): Done writes the photo
        const p = await page.evaluate(async () => {
            const sleep = (ms) => new Promise(res => setTimeout(res, ms));
            const bytes = new Uint8Array(await makeRealJpeg(200, 150, { color: '#555' }));
            await Picked.open([new File([bytes], 'phone.jpg', { type: 'image/jpeg' })]);
            app.openSingle(app.files[0]);
            await app.enterAdjust();
            for (let i = 0; i < 100 && !Adjust.ready; i++) await sleep(30);
            Adjust.a.exposure = 1.5;
            Adjust.changed();
            await app.saveAdjust();
            const h = app.files[0].handle;
            for (let i = 0; i < 100 && !h.edited; i++) await sleep(30);
            const now = new Uint8Array(await (await h.getFile()).arrayBuffer());
            return { edited: h.edited, changed: now.length !== bytes.length || now.some((v, i) => v !== bytes[i]), noEdit: !app.files[0]._edit, closed: !Adjust.isOpen };
        });
        check('adjust: without a project, Done writes the adjustments into the photo', p.edited && p.changed && p.noEdit && p.closed, JSON.stringify(p));
        check('adjust: no JS errors', issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    }

    console.log('file:// support');
    for (const [label, target] of [
        ['app/index.html', path.join(ROOT, 'app', 'index.html')],
        ['standalone.html', path.join(ROOT, 'standalone.html')]
    ]) {
        const { page, issues } = await newPage(browser, 'file://' + target);
        const r = await page.evaluate(() => ({
            cropper: typeof CropEditor !== 'undefined' && typeof ImageMeta !== 'undefined',
            app: typeof app !== 'undefined',
            dropZoneVisible: !document.getElementById('drop-zone').classList.contains('hidden'),
            fsApi: typeof window.showDirectoryPicker
        }));
        check(`${label}: no JS errors`, issues.errors.length === 0, issues.errors.join('; '));
        check(`${label}: crop editor + app loaded`, r.cropper && r.app);
        check(`${label}: drop zone shown`, r.dropZoneVisible);

        // Thumbnail generation must also work from file:// (blob worker or fallback)
        const thumbOk = await page.evaluate(async () => {
            const canvas = document.createElement('canvas');
            canvas.width = 500; canvas.height = 400;
            const ctx = canvas.getContext('2d');
            const noise = ctx.createImageData(500, 400);
            for (let i = 0; i < noise.data.length; i++) noise.data[i] = (Math.random() * 256) | 0;
            ctx.putImageData(noise, 0, 0);
            const blob = await new Promise(res => canvas.toBlob(res, 'image/png'));
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const file = makeFakeFile('t.png', bytes, 'image/png');
            app.files = [file];
            const url = await app.ensureThumbnail(file, { urgent: true }).catch(() => null);
            return !!url && !!file.thumbnailUrl;
        });
        check(`${label}: thumbnails generate`, thumbOk);
        if (label === 'standalone.html') {
            check('standalone: no network requests fail', issues.failedRequests.length === 0, issues.failedRequests.join('; '));
        }
        console.log(`  info  ${label}: showDirectoryPicker is ${r.fsApi}`);
        await page.close();
    }

    await browser.close();
    server.close();

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
