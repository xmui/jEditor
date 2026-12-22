// jEditor for Mac and Linux: the jEditor UI (../app, or Resources/app in
// the built app) in an Electron window. Electron is Chromium, as WebView2 is on
// Windows, so the UI runs as it does there and in Chrome.
//
// The page edits files through the File System Access API. The browser's
// own way to get a folder handle is its picker, which can't be given a
// path, so this app makes one for any path by dropping that folder onto
// the page (Input.dispatchDragEvent over the DevTools protocol): Chromium
// hands the page a real handle, as for a folder dragged in from Finder,
// and the permission check below grants it without asking. bridge.js, in
// the page, takes the drop and gives jEditor the handle.
//
//   jEditor.app [folder]         open that folder
//   --ui <folder>                run the UI from that folder (or JEDITOR_UI)
//   --user-data <folder>         a different profile
//   --smoke-test <folder>        open it, edit, check on disk, exit 0 or 1

const { app, BrowserWindow, Menu, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, screen, session, shell } = require('electron');
const crypto = require('crypto');
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const places = require('./places');
const move = require('./move');
const toolbar = require('./native'); // null without the native module
const photos = require('./photos'); // the Photos library (photos.library: null without one)
const fsHost = require('./fs-host'); // the files behind the page's own handles (handles.js)

// macOS 26's own toolbar, in Liquid Glass, for the window's top row (the
// page's pills mirror into it, and with the sidebar open its own buttons,
// beside the lights: the owner's pick A, 21 November); before 26, or
// without the module, the page keeps its own row. JEDITOR_NATIVE_TOOLBAR=0:
// the page's own row anyway
const NATIVE_TOOLBAR = process.platform === 'darwin' && !!toolbar && toolbar.supported() && process.env.JEDITOR_NATIVE_TOOLBAR !== '0';
global.jeditorToolbar = NATIVE_TOOLBAR ? toolbar : null; // for the tests (test/mac.test.js)

// The Linux app is this one with Linux's words (app/host.js), drives
// (places.js) and updates (an AppImage replaced in place). JEDITOR_PLATFORM:
// the other one's (the tests run on Linux, as the Mac app or this one)
const LINUX = (process.env.JEDITOR_PLATFORM || (process.platform === 'linux' ? 'linux' : 'mac')) === 'linux';
// Where this AppImage is: it updates itself in place
const APPIMAGE = process.env.APPIMAGE || null;
// Installed from the .deb or the Arch package: updated with the system's
// own installer, after asking for the password (pkexec), or null.
// JEDITOR_LINUX_PACKAGE: say which, for the tests
function linuxPackage() {
    if (!LINUX || APPIMAGE) return null;
    if (process.env.JEDITOR_LINUX_PACKAGE) return process.env.JEDITOR_LINUX_PACKAGE;
    try { if (fs.existsSync('/var/lib/dpkg/info/jeditor.list')) return 'deb'; } catch (e) { /* no dpkg */ }
    try { if (fs.readdirSync('/var/lib/pacman/local').some(d => /^jeditor-\d/.test(d))) return 'pacman'; } catch (e) { /* no pacman */ }
    return null;
}
const PACKAGE = linuxPackage();

// Settings, recent folders and the projects' data are stored under this
// origin: it must never change
const SCHEME = 'app';
const HOST = 'jeditor';
const ORIGIN = `${SCHEME}://${HOST}`;

protocol.registerSchemesAsPrivileged([
    { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

// ---- Command line ----
function parseArgs(argv) {
    const out = { folder: null, ui: process.env.JEDITOR_UI || null, smoke: null, userData: null };
    // After the executable; `electron .` (not the built app) also passes
    // this folder, wherever among Chromium's own switches
    const args = argv.slice(1).filter(a => app.isPackaged || path.resolve(a) !== __dirname);
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === '--ui') out.ui = args[++i];
        else if (a === '--smoke-test') out.smoke = args[++i];
        else if (a === '--user-data') out.userData = args[++i];
        else if (!a.startsWith('-') && !out.folder) out.folder = a;
    }
    return out;
}

const opts = parseArgs(process.argv);
// The page's folder handles made by the app (handles.js, fs-host.js), in
// place of Chromium's own: the file layer WebKit will need, proven here
// first. Off unless asked for (docs/plans/lighter-desktop.md, step 1)
const HOST_HANDLES = process.env.JEDITOR_HOST_HANDLES === '1' || process.argv.includes('--host-handles');
if (opts.userData) app.setPath('userData', path.resolve(opts.userData));

const UI = opts.ui ? path.resolve(opts.ui)
    : app.isPackaged ? path.join(process.resourcesPath, 'app')
    : path.join(__dirname, '..', 'app');
const DEV = !app.isPackaged || !!opts.ui;

// ---- Settings this app keeps (window place, last folder picked) ----
const settingsFile = () => path.join(app.getPath('userData'), 'mac.json');
let settings = {};
try { settings = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch (e) { /* first run */ }
const saveSettings = () => {
    try { fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch (e) { log('warn', 'Settings not saved: ' + e.message); }
};

function log(level, text) {
    const line = `${new Date().toISOString()} ${level} ${text}`;
    (level === 'error' ? console.error : console.log)(line);
}

// ---- Windows: one project each ----
// webContents id → { win, ready, queue (folders to open once it's ready),
// state (what it shows: { name, path, folders }), focusedAt }
const windows = new Map();
// For the tests (test/mac.test.js): where each window's traffic lights were put
global.jeditorLights = () => [...windows.values()].map(r => r.lights || null);
let started = false;
const early = []; // folders from Finder before there's a window

const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const records = () => [...windows.values()];
const lastFocused = () => records().sort((a, b) => b.focusedAt - a.focusedAt)[0] || null;

function show(rec) {
    if (rec.win.isMinimized()) rec.win.restore();
    rec.win.show();
    rec.win.focus();
}

function flush(rec) {
    if (!rec.ready) return;
    while (rec.queue.length) rec.win.webContents.send('jeditor', { type: 'openFolder', ...rec.queue.shift() });
}

// Folders to open: from the command line, Finder, the Dock, Open in a new
// window. Already open in a window: that one comes forward. Else a window
// with nothing open takes it, or a new one opens.
function openFolder(p, { smoke = false, fresh = false } = {}) {
    let dir = path.resolve(p);
    try {
        if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir); // a photo: its folder
    } catch (e) {
        log('warn', `Not opened (${e.code || e.message}): ${dir}`);
        return null;
    }
    if (!started) { early.push(dir); return null; }
    const there = records().find(r => same(r.state && r.state.path, dir) || r.queue.some(q => same(q.path, dir)));
    if (there && !smoke) { show(there); return there; }
    // (still loading counts: what's queued opens once it's ready)
    const empty = !fresh && records().find(r => !(r.state && r.state.path) && !r.queue.length);
    const rec = empty || createWindow();
    rec.queue.push({ path: dir, smoke });
    flush(rec);
    if (!smoke) show(rec);
    return rec;
}

// Finder's Open With and the Dock icon; may come before the app is ready
app.on('open-file', (e, p) => {
    e.preventDefault();
    openFolder(p);
});

if (!opts.smoke && !app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', (e, argv) => {
        const again = parseArgs(argv);
        if (again.folder) openFolder(again.folder);
        else if (lastFocused()) show(lastFocused());
        else createWindow();
    });
    app.whenReady().then(start);
}

// A Mac app stays open with no windows (the Dock brings one back); not
// so elsewhere (Electron runs these tests on Linux too)
app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || opts.smoke) app.quit();
});

// ---- The UI, served at app://jeditor/ ----
// Read straight from disk: a file that can't be read is said in the log
// (a script missing would leave jEditor half started)
const TYPES = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
    '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json'
};
async function fileResponse(file, body) {
    try {
        const data = body !== undefined ? body : await fs.promises.readFile(file);
        return new Response(data, { headers: { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' } });
    } catch (e) {
        log('error', `Couldn't serve ${file}: ${e.message}`);
        return new Response('Not found', { status: 404 });
    }
}

function serve() {
    protocol.handle(SCHEME, async (req) => {
        const url = new URL(req.url);
        if (url.host !== HOST) return new Response('Not found', { status: 404 });
        let rel = decodeURIComponent(url.pathname);
        if (rel === '/__host/bridge.js') return fileResponse(path.join(__dirname, 'bridge.js'));
        // The app's own handles: with the switch, always; without it, when
        // the hand-off of Chromium's doesn't arrive (bridge.js: handleFor)
        if (rel === '/__host/handles.js') return fileResponse(path.join(__dirname, 'handles.js'));
        // A file's bytes, for a handle's getFile()
        if (rel === '/__fs') return fsHost.respond(url.searchParams.get('p') || '', req.headers.get('range'));
        if (rel.startsWith('/__photos/')) return (await photos.respond(url)) || new Response('Not found', { status: 404 });
        if (rel === '/') rel = '/index.html';
        const file = path.join(UI, rel);
        if (!file.startsWith(UI + path.sep)) return new Response('Not found', { status: 404 });
        if (rel === '/index.html') {
            // bridge.js (and with the switch, handles.js) runs before jEditor's own scripts
            let html;
            try { html = await fs.promises.readFile(file, 'utf8'); } catch (e) { return fileResponse(file); }
            const ours = '<script src="/__host/handles.js"></script>\n    <script src="/__host/bridge.js"></script>';
            return fileResponse(file, html.replace(/<script\b/, ours + '\n    <script'));
        }
        return fileResponse(file);
    });
}

// The page is ours: it may use the file system (and the rest) without
// asking; nothing else is ever loaded in the window
function permissions() {
    const ours = (origin) => typeof origin === 'string' && origin.startsWith(ORIGIN);
    session.defaultSession.setPermissionCheckHandler((wc, permission, origin) => ours(origin));
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => callback(ours(details.requestingUrl || wc.getURL())));
}

// ---- A folder handle for a path: drop the folder onto the page ----
let minting = Promise.resolve();
// Can jEditor read the folder? macOS's privacy settings (Desktop,
// Documents, Downloads, a drive) can say no: after an update in place the
// app is new to macOS, and what was allowed may not be any more. Said in
// plain words, with where to allow it, rather than a drop that never comes
async function canRead(dir) {
    try {
        await fs.promises.readdir(dir);
    } catch (e) {
        if (e.code === 'EPERM' || e.code === 'EACCES') {
            throw new Error(`macOS isn't letting jEditor see what's in “${path.basename(dir)}”. Allow jEditor in System Settings → Privacy & Security → Files and Folders (or Full Disk Access), then open it again.`);
        }
        throw e;
    }
}

function mint(wc, dir) {
    const run = minting.then(async () => {
        if (!fs.statSync(dir).isDirectory()) throw new Error('Not a folder: ' + dir);
        await canRead(dir);
        const dbg = wc.debugger;
        const attached = !dbg.isAttached();
        if (attached) dbg.attach('1.3');
        try {
            // JEDITOR_MINT_FAIL: the drop never comes, as on the owner's
            // friend's fresh Mac (the tests; bridge.js falls back)
            if (process.env.JEDITOR_MINT_FAIL === '1') return;
            const data = { items: [], files: [dir], dragOperationsMask: 1 };
            // In the middle of the page, not its corner: the top is the
            // window's title strip (and on macOS 26 its own toolbar)
            const win = BrowserWindow.fromWebContents(wc);
            const b = win ? win.getContentBounds() : { width: 400, height: 300 };
            const x = Math.round(b.width / 2), y = Math.round(b.height / 2);
            for (const type of ['dragEnter', 'dragOver', 'drop']) {
                await dbg.sendCommand('Input.dispatchDragEvent', { type, x, y, data });
            }
        } finally {
            if (attached) dbg.detach();
        }
    });
    minting = run.catch(() => { });
    return run;
}

// ---- Updates: the newest release's .dmg ----
// From jEditor's GitHub releases (JEDITOR_RELEASES: another address, for
// the tests). The .dmg is downloaded and checked against GitHub's SHA-256;
// then jEditor puts the app in it in place of itself and opens again
// (macBundle, replaceBundle), with no Developer ID needed: the new app is
// checked whole (codesign --verify) before it goes in. Where it can't
// (run from the Downloads folder or the .dmg, or Applications isn't
// writable) the .dmg opens in Finder and jEditor quits, to be dragged in.
const RELEASES = process.env.JEDITOR_RELEASES || 'https://api.github.com/repos/xmui/jEditor/releases/latest';
// Every release and beta, newest first (Settings → Updates → Beta builds)
const ALL_RELEASES = process.env.JEDITOR_RELEASES_ALL || 'https://api.github.com/repos/xmui/jEditor/releases?per_page=30';
let latest = null;

function currentVersion() {
    const m = /APP_VERSION = '([0-9.]+)'/.exec(fs.readFileSync(path.join(UI, 'version.js'), 'utf8'));
    return m ? m[1] : '0.0.0';
}

// What this build is: the release it was built for (scripts/set-build.js),
// else v<version>
function currentTag() {
    const m = /APP_BUILD = '([^']+)'/.exec(fs.readFileSync(path.join(UI, 'version.js'), 'utf8'));
    return m ? m[1] : 'v' + currentVersion();
}

// "v1.18.1" < "v1.18.1-2" < "v1.19.0-beta.1" < "v1.19.0-beta.2" < "v1.19.0":
// [major, minor, patch, which beta (Infinity: not a beta), -N]
function parseTag(tag) {
    const m = /(\d+)\.(\d+)\.(\d+)(?:-(beta\.)?(\d+))?/.exec(String(tag));
    if (!m) return [0, 0, 0, Infinity, 0];
    return m[4] ? [+m[1], +m[2], +m[3], +m[5], 0] : [+m[1], +m[2], +m[3], Infinity, m[5] ? +m[5] : 1];
}
function isNewer(tag, than) {
    const a = parseTag(tag), b = parseTag(than);
    for (let i = 0; i < 5; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
}

// The jEditor.app this is running as, or null (not a built app);
// JEDITOR_APP_BUNDLE: another, for the tests
function macBundle() {
    if (LINUX) return null;
    if (process.env.JEDITOR_APP_BUNDLE) return process.env.JEDITOR_APP_BUNDLE;
    if (!app.isPackaged || process.platform !== 'darwin') return null;
    const b = path.resolve(app.getPath('exe'), '..', '..', '..');
    return b.endsWith('.app') ? b : null;
}

// It can be replaced where it is: not run from a quarantined copy (macOS
// runs those from a hidden read-only place, App Translocation) or a .dmg,
// and its folder is writable
function canReplace(bundle) {
    if (!bundle || /\/AppTranslocation\//.test(bundle) || bundle.startsWith('/Volumes/')) return false;
    try {
        fs.accessSync(path.dirname(bundle), fs.constants.W_OK);
        fs.accessSync(bundle, fs.constants.W_OK);
        return true;
    } catch (e) {
        return false;
    }
}

function run(cmd, args) {
    return new Promise((resolve, reject) => execFile(cmd, args, { timeout: 180000 }, (err, out, errOut) => {
        if (err) reject(new Error(`${path.basename(cmd)}: ${String(errOut || err.message).trim().split('\n').pop()}`));
        else resolve(out);
    }));
}

// The font families installed here, for Paint's Text tool: the Mac's from
// AppKit (through osascript), Linux's from fontconfig. Asked once, then kept.
let fontList = null;
function systemFonts() {
    if (!fontList) {
        const jxa = "ObjC.import('AppKit'); $.NSFontManager.sharedFontManager.availableFontFamilies.js.map(f => f.js).join('\\n')";
        fontList = (process.platform === 'darwin' ? run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', jxa]) : run('fc-list', [':', 'family']))
            .then(out => [...new Set(String(out).split('\n').map(l => l.split(',')[0].trim()).filter(Boolean))])
            .catch((e) => { fontList = null; log('warn', 'Fonts: ' + e.message); return []; });
    }
    return fontList;
}

// The app in the .dmg, copied in beside this one, checked, then swapped in
async function replaceBundle(dmg, bundle) {
    const mnt = fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-update-'));
    const staged = path.join(path.dirname(bundle), `.${path.basename(bundle, '.app')}-update.app`);
    fs.rmSync(staged, { recursive: true, force: true });
    await run('hdiutil', ['attach', '-nobrowse', '-readonly', '-noautoopen', '-mountpoint', mnt, dmg]);
    try {
        const name = fs.readdirSync(mnt).find(n => n.endsWith('.app'));
        if (!name) throw new Error('there\'s no app in the update');
        await run('ditto', [path.join(mnt, name), staged]);
    } finally {
        await run('hdiutil', ['detach', mnt, '-force']).catch(() => { });
        fs.rmSync(mnt, { recursive: true, force: true });
    }
    try {
        // Whole, as it was built and signed
        await run('codesign', ['--verify', '--deep', '--strict', staged]);
    } catch (e) {
        fs.rmSync(staged, { recursive: true, force: true });
        throw new Error('the new app didn\'t check out (' + e.message + ')');
    }
    const old = `${bundle}.old`;
    fs.rmSync(old, { recursive: true, force: true });
    fs.renameSync(bundle, old);
    try {
        fs.renameSync(staged, bundle);
    } catch (e) {
        fs.renameSync(old, bundle);
        throw e;
    }
    fs.rm(old, { recursive: true, force: true }, () => { });
}

// This app's download in a release: the .dmg, the AppImage, or the
// package it was installed from
const ASSET = !LINUX ? /^jEditor-.*-mac\.dmg$/i : PACKAGE === 'deb' ? /^jEditor-.*-linux\.deb$/i : PACKAGE === 'pacman' ? /^jEditor-.*-linux\.pacman$/i : /^jEditor-.*-linux\.AppImage$/i;
const appAsset = (json) => (json.assets || []).find(a => ASSET.test(a.name || ''));

// The package installed with the system's installer, as root: pkexec asks
// for the password (JEDITOR_PKEXEC: another, for the tests)
async function installPackage(file) {
    const pkexec = process.env.JEDITOR_PKEXEC || '/usr/bin/pkexec';
    if (!fs.existsSync(pkexec)) throw new Error('there\'s no pkexec here to ask for the password');
    const tool = PACKAGE === 'pacman' ? ['/usr/bin/pacman', '-U', '--noconfirm', file]
        : fs.existsSync('/usr/bin/apt-get') ? ['/usr/bin/apt-get', 'install', '-y', '--allow-downgrades', file] : ['/usr/bin/dpkg', '-i', file];
    await run(pkexec, tool);
}

async function fetchJson(url) {
    const res = await net.fetch(url, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'jEditor' } });
    if (res.status === 404) throw new Error('No releases yet');
    if (!res.ok) throw new Error(`GitHub said ${res.status}`);
    return res.json();
}

// beta: the newest release or beta with this app in it
async function checkUpdate({ beta = false } = {}) {
    let json;
    if (beta) {
        const all = (await fetchJson(ALL_RELEASES)).filter(r => r && !r.draft && r.tag_name && appAsset(r));
        json = all.reduce((best, r) => (!best || isNewer(r.tag_name, best.tag_name) ? r : best), null);
        if (!json) throw new Error('No releases yet');
    } else {
        json = await fetchJson(RELEASES);
    }
    const tag = json.tag_name;
    const dmg = appAsset(json);
    if (!tag || !dmg) throw new Error(`Release ${tag || '?'} has no ${LINUX ? 'Linux' : 'Mac'} app to download`);
    const current = currentTag();
    latest = {
        tag, name: dmg.name, url: dmg.browser_download_url, size: dmg.size || 0,
        sha256: typeof dmg.digest === 'string' && dmg.digest.startsWith('sha256:') ? dmg.digest.slice(7).toLowerCase() : null
    };
    return { current, tag, version: parseTag(tag).slice(0, 3).join('.'), notes: json.body || '', size: latest.size, newer: isNewer(tag, current) };
}

async function installUpdate(wc) {
    if (!latest) await checkUpdate();
    if (!isNewer(latest.tag, currentTag())) throw new Error('This is already the newest version');
    const res = await net.fetch(latest.url);
    if (!res.ok) throw new Error(`The download failed (${res.status})`);
    const total = +res.headers.get('content-length') || latest.size;
    // The AppImage is written beside this one, then put in its place; the
    // Mac's .dmg to a temporary folder when it's opened here, else Downloads
    const bundle = macBundle();
    const inPlace = !LINUX && canReplace(bundle) && process.platform === 'darwin';
    const temp = inPlace || PACKAGE;
    const file = LINUX && !PACKAGE ? APPIMAGE : path.join(temp ? fs.mkdtempSync(path.join(os.tmpdir(), 'jeditor-update-')) : app.getPath('downloads'), latest.name);
    if (!file) throw new Error('This copy of jEditor can\'t update itself: download the new one from GitHub');
    const part = file + '.part';
    const out = fs.createWriteStream(part);
    const hash = crypto.createHash('sha256');
    let got = 0, told = 0;
    try {
        for await (const chunk of res.body) {
            hash.update(chunk);
            got += chunk.length;
            if (!out.write(chunk)) await new Promise(r => out.once('drain', r));
            if (got - told >= 1 << 20 || got === total) {
                told = got;
                wc.send('jeditor', { type: 'updateProgress', received: got, total });
            }
        }
        await new Promise((resolve, reject) => out.end(err => (err ? reject(err) : resolve())));
    } catch (e) {
        out.destroy();
        fs.rmSync(part, { force: true });
        throw new Error('The download stopped: ' + e.message);
    }
    if (latest.sha256 && hash.digest('hex') !== latest.sha256) {
        fs.rmSync(part, { force: true });
        throw new Error('The download was damaged (its checksum doesn\'t match). Try again.');
    }
    if (PACKAGE) {
        fs.renameSync(part, file);
        try {
            await installPackage(file);
            fs.rm(path.dirname(file), { recursive: true, force: true }, () => { });
            log('info', `Updated to ${latest.tag} (${PACKAGE})`);
            setTimeout(() => { app.relaunch(); quitNow(); }, 1200);
            return { ok: true, inPlace: true, file, received: got, total };
        } catch (e) {
            // Not installed (the password asked for and not given, say):
            // the package in Downloads, opened with the software installer
            log('warn', 'Couldn\'t install the update: ' + e.message);
            const dl = path.join(app.getPath('downloads'), latest.name);
            fs.copyFileSync(file, dl);
            fs.rm(path.dirname(file), { recursive: true, force: true }, () => { });
            await shell.openPath(dl);
            return { ok: true, inPlace: false, why: 'it wasn\'t installed: ' + e.message, file: dl, received: got, total };
        }
    }
    if (LINUX) {
        fs.chmodSync(part, 0o755);
        fs.renameSync(part, file);
        log('info', 'Updated: ' + file);
        setTimeout(() => { app.relaunch({ execPath: file, args: process.argv.slice(1) }); quitNow(); }, 1500);
        return { ok: true, file, received: got, total };
    }
    fs.renameSync(part, file);
    if (inPlace) {
        try {
            await replaceBundle(file, bundle);
            fs.rm(path.dirname(file), { recursive: true, force: true }, () => { });
            log('info', `Updated in place to ${latest.tag}: ${bundle}`);
            setTimeout(() => { app.relaunch(); quitNow(); }, 1200);
            return { ok: true, inPlace: true, file: bundle, received: got, total };
        } catch (e) {
            // Then the way that always works: the .dmg, in Finder
            log('warn', 'Couldn\'t update in place: ' + e.message);
            const dl = path.join(app.getPath('downloads'), latest.name);
            fs.copyFileSync(file, dl);
            fs.rm(path.dirname(file), { recursive: true, force: true }, () => { });
            return openDmg(dl, got, total, e.message);
        }
    }
    return openDmg(file, got, total, bundle ? 'move jEditor into Applications to have it update itself' : null);
}

// The .dmg opened in Finder, and jEditor quits so it can be replaced
async function openDmg(file, got, total, why) {
    const err = await shell.openPath(file);
    if (err) throw new Error('Downloaded to ' + file + ', but it didn\'t open: ' + err);
    log('info', 'Update opened: ' + file);
    setTimeout(() => quitNow(), 1500); // so it can be replaced
    // (and how much came: the last updateProgress can arrive after this)
    return { ok: true, inPlace: false, why, file, received: got, total };
}

// ---- The Mac's privacy settings (app/permissions.js) ----
// macOS asks before an app reads Desktop, Documents, Downloads or a drive,
// once each; Full Disk Access ends the asking. A folder that was never
// asked about can't be checked without asking, so a row is only checked
// once it has been (settings.asked). JEDITOR_SKIP_PERMISSIONS: the window
// doesn't open on its own (the tests).
const PRIVACY = {
    files: 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders',
    full: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
    photos: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Photos'
};
const readable = (p) => fs.promises.readdir(p).then(() => true, () => false);

// Only an app with Full Disk Access can read the privacy database itself
async function fullDiskAccess() {
    if (process.platform !== 'darwin') return false;
    try {
        await (await fs.promises.open(path.join(os.homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db'), 'r')).close();
        return true;
    } catch (e) {
        return false;
    }
}

const homeFolders = () => ['desktop', 'documents', 'downloads'].map(k => app.getPath(k)).filter(p => fs.existsSync(p));
const removableDrives = async () => (await places.drives()).filter(d => d.path !== '/' && d.kind !== 'network').map(d => d.path);

async function permissionRows() {
    const asked = settings.asked || {};
    const full = await fullDiskAccess();
    const check = async (id, paths) => {
        if (full) return 'granted';
        if (!asked[id]) return 'ask';
        return (await Promise.all(paths.map(readable))).every(Boolean) ? 'granted' : 'denied';
    };
    const drives = await removableDrives();
    // The Photos library has its own question, Full Disk Access or not
    const library = photos.permissionState();
    return [
        { id: 'folders', state: await check('folders', homeFolders()) },
        { id: 'volumes', state: !drives.length && !full ? 'later' : await check('volumes', drives) },
        ...(library ? [{ id: 'photos', state: library }] : []),
        { id: 'full', state: full ? 'granted' : 'off' }
    ];
}

// The system's own question comes up as each is first read
async function askPermission(id) {
    if (id === 'photos') return askPhotos();
    const paths = id === 'folders' ? homeFolders() : id === 'volumes' ? await removableDrives() : [];
    for (const p of paths) await readable(p);
    settings.asked = { ...(settings.asked || {}), [id]: true };
    saveSettings();
}

// macOS's question for the Photos library → its answer ('granted', 'limited', 'denied', …)
async function askPhotos() {
    const lib = photos.library;
    if (!lib) return 'denied';
    const now = lib.authStatus();
    if (now !== 'ask') return now;
    if (!photos.mayAsk(app.isPackaged)) {
        log('warn', 'Photos library: only the built app can ask for access (it has NSPhotoLibraryUsageDescription)');
        return now;
    }
    return lib.requestAuth();
}

// ---- What the page asks for (bridge.js) ----
const smokeSteps = {};

async function handle(rec, type, data) {
    const wc = rec.win.webContents;
    switch (type) {
        case 'pickFolder': {
            const r = await dialog.showOpenDialog(rec.win, {
                title: data.title || 'Open a folder of photos',
                defaultPath: data.defaultPath || settings.lastPicked || app.getPath('pictures'),
                buttonLabel: 'Open',
                properties: ['openDirectory', 'createDirectory']
            });
            if (r.canceled || !r.filePaths[0]) return { cancelled: true };
            settings.lastPicked = path.dirname(r.filePaths[0]);
            saveSettings();
            return { path: r.filePaths[0] };
        }
        case 'mint':
            await mint(wc, data.path);
            return { ok: true };
        case 'exists':
            return { exists: (data.paths || []).map(p => { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }) };
        case 'reveal':
            shell.showItemInFolder(data.path);
            return { ok: true };
        case 'permissions':
            return { rows: await permissionRows(), firstRun: !settings.permissionsSeen && !process.env.JEDITOR_SKIP_PERMISSIONS };
        case 'askPermission':
            await askPermission(data.id);
            return { ok: true };
        case 'openPermissionSettings':
            await shell.openExternal(data.id === 'full' ? PRIVACY.full : data.id === 'photos' ? PRIVACY.photos : PRIVACY.files);
            return { ok: true };
        // The Photos library (photos.js): whether jEditor may see it (ask:
        // macOS asks now), what's in it, and an album's photos
        case 'photosAccess':
            return { status: data.ask ? await askPhotos() : (photos.library ? photos.library.authStatus() : 'denied') };
        case 'photosLibrary':
            if (!photos.library) throw new Error('No Photos library here');
            return { collections: await photos.library.collections() };
        case 'photosAssets':
            if (!photos.library) throw new Error('No Photos library here');
            return { assets: await photos.library.assets(String(data.id || '')) };
        // An edit saved back: the photo as jEditor made it, a Photos edit on
        // the current version (photos.mm: save)
        case 'photosSave': {
            if (!photos.library) throw new Error('No Photos library here');
            const bytes = data.bytes instanceof Uint8Array ? data.bytes : new Uint8Array(data.bytes || []);
            if (!bytes.length) throw new Error('Nothing to save');
            return await photos.library.save(String(data.id || ''), bytes);
        }
        // Photos on disk put into the library, in an album of that name
        case 'photosAdd': {
            if (!photos.library) throw new Error('No Photos library here');
            const paths = (Array.isArray(data.paths) ? data.paths : []).map(String).filter(p => path.isAbsolute(p) && fs.existsSync(p));
            if (!paths.length) throw new Error('Those photos aren\'t on this Mac');
            return await photos.library.add(paths, String(data.album || ''));
        }
        case 'permissionsSeen':
            settings.permissionsSeen = true;
            saveSettings();
            return { ok: true };
        case 'checkUpdate':
            return checkUpdate({ beta: !!data.beta });
        case 'resetApp':
            return resetApp(rec, !!data.full);
        case 'installUpdate':
            return installUpdate(wc);
        case 'ready':
            rec.ready = true;
            rec.holdClose = rec.closeHeard = false;
            rec.closeAsked = 0;
            flush(rec);
            return { ok: true };
        case 'theme':
            nativeTheme.themeSource = data.dark ? 'dark' : 'light';
            // (on a Mac the window stays clear, for its material)
            if (data.background && process.platform !== 'darwin') rec.win.setBackgroundColor(data.background);
            return { ok: true };
        case 'holdClose':
            rec.holdClose = !!data.on;
            return { ok: true };
        case 'closeHeard':
            rec.closeHeard = true;
            return { ok: true };
        case 'closeWindow':
            rec.closeAsked = 0;
            rec.closeHeard = false;
            if (!data.ok) {
                quitting = false;
                // Kept open after all: no window takes its place (reframe)
                if (rec.replacement) { rec.replacement.win.destroy(); rec.replacement = null; }
                return { ok: true };
            }
            rec.closeOk = true;
            // (Quitting goes on: the other windows may ask too)
            setImmediate(() => (quitting ? app.quit() : rec.win.close()));
            return { ok: true };
        case 'toolbar':
            // What the native toolbar shows: the page's top row (bridge.js)
            if (NATIVE_TOOLBAR) {
                toolbar.update(rec.win.getNativeWindowHandle(), data);
                centreLights(rec);
                if (data.titleAt > 0) setTimeout(() => toolbarLead(rec), 150);
            }
            return { ok: NATIVE_TOOLBAR };
        case 'titleBar': {
            // A theme draws the title bar: its own buttons work the window,
            // so the traffic lights hide, and macOS 26's toolbar comes off
            // (back on, and filled again by the page, when it goes)
            const on = !!data.on;
            if (LINUX) {
                // Linux can't take a window's frame off once it's open: new
                // windows open to match, and this one is swapped for one
                settings.themed = on;
                saveSettings();
                if (on !== rec.frameless) reframe(rec, data.path || (rec.state && rec.state.path));
                return { ok: true };
            }
            if (process.platform !== 'darwin' || on === !!rec.themed) return { ok: true };
            rec.themed = on;
            rec.win.setWindowButtonVisibility(!on);
            if (NATIVE_TOOLBAR) {
                if (on) toolbar.detach(rec.win.getNativeWindowHandle());
                else attachToolbar(rec.win);
            }
            return { ok: true };
        }
        case 'menus':
            // A theme's menus for the menu bar (null: the app's own)
            rec.menus = Array.isArray(data.menus) ? data.menus : null;
            rec.menusOwn = !!data.own; // jEditor's own (menubar.js), not a theme's
            if (rec === lastFocused()) menu();
            return { ok: true };
        case 'windowAction':
            // The theme's title bar buttons
            if (data.action === 'minimize') rec.win.minimize();
            else if (data.action === 'maximize') {
                if (rec.win.isMaximized()) rec.win.unmaximize(); else rec.win.maximize();
            } else if (data.action === 'close') rec.win.close();
            return { ok: true };
        case 'lights':
            // The traffic lights, centred on the page's top row of pills
            if (process.platform === 'darwin' && !NATIVE_TOOLBAR && Number.isFinite(data.x) && Number.isFinite(data.y)) {
                rec.win.setWindowButtonPosition({ x: Math.round(data.x), y: Math.round(data.y) });
            }
            rec.lights = { x: data.x, y: data.y };
            return { ok: true, fullscreen: rec.win.isFullScreen() };
        // ---- The sidebar (places.js) ----
        case 'places': {
            const drives = await places.drives();
            return { drives, home: places.home(app) };
        }
        // Paint's Text tool: the font families installed here
        case 'fonts':
            return { fonts: await systemFonts() };
        case 'listDir': {
            if (!isDir(data.path)) return { error: 'Not a folder' };
            const drive = (await places.drives()).find(d => d.path === data.path);
            return places.listDir(data.path, drive && drive.name, !!data.libraries);
        }
        case 'listProjects':
            return { projects: await places.listProjects(data.path) };
        case 'makeFolder':
            return { path: await places.makeFolder(data.parent, data.name) };
        case 'renameFolder':
            return { path: await places.renameFolder(data.path, data.name) };
        case 'countPhotos': {
            const counts = await Promise.all((data.paths || []).map(p => (path.isAbsolute(p) ? places.count(p, !!data.libraries) : -1)));
            return { counts, limit: places.LIMIT };
        }
        case 'eject': {
            const why = await places.eject(data.path);
            log('info', `Eject ${data.path}: ${why || 'done'}`);
            drivesChanged();
            return why ? { ok: false, error: why } : { ok: true };
        }
        // ---- The page's own handles (HOST_HANDLES; handles.js) ----
        case 'fs':
            return fsHost.request(data.op, data.data);
        // May it read this folder? (bridge.js: handleFor, either way)
        case 'canRead':
            await canRead(String(data.path || ''));
            return { ok: true };
        case 'pickFiles': {
            const r = await dialog.showOpenDialog(rec.win, {
                defaultPath: settings.lastPicked || app.getPath('pictures'),
                properties: ['openFile', ...(data.multiple ? ['multiSelections'] : [])],
                filters: dialogFilters(data.types, !data.excludeAcceptAllOption)
            });
            if (r.canceled || !r.filePaths.length) return { cancelled: true };
            settings.lastPicked = path.dirname(r.filePaths[0]);
            saveSettings();
            return { paths: r.filePaths };
        }
        case 'pickSave': {
            const r = await dialog.showSaveDialog(rec.win, {
                defaultPath: path.join(settings.lastPicked || app.getPath('pictures'), data.suggestedName || ''),
                filters: dialogFilters(data.types, true)
            });
            return r.canceled || !r.filePath ? { cancelled: true } : { path: r.filePath };
        }
        case 'pickPath': {
            const r = await dialog.showOpenDialog(rec.win, {
                title: data.title || 'Choose a folder',
                defaultPath: data.start && isDir(data.start) ? data.start : app.getPath('pictures'),
                buttonLabel: 'Choose',
                properties: ['openDirectory', 'createDirectory']
            });
            return r.canceled || !r.filePaths[0] ? { cancelled: true } : { path: r.filePaths[0] };
        }
        case 'copyFolder': {
            const stop = { stopped: false };
            copies.set(data.copy, stop);
            let last = null;
            try {
                const to = await places.copyFolder(data.path, data.dest, (done, total) => {
                    last = { done, total };
                    wc.send('jeditor', { type: 'copyProgress', copy: data.copy, done, total });
                }, stop);
                log('info', `Copied ${data.path} to ${to}`);
                drivesChanged();
                // How far it got, with the answer too: IPC can bring the
                // last copyProgress after it
                return { to, ...(last || {}) };
            } catch (e) {
                if (e.stopped) return { cancelled: true };
                throw e;
            } finally {
                copies.delete(data.copy);
            }
        }
        case 'copyFolderTo': {
            // Into several at once (USB drives): each one's progress, how each went
            const stop = { stopped: false };
            copies.set(data.copy, stop);
            try {
                const results = await places.copyFolderTo(data.path, data.dests || [], (i, done, total) => {
                    wc.send('jeditor', { type: 'copyProgress', copy: data.copy, done, total, i });
                }, stop);
                for (const r of results) log('info', r.to ? `Copied ${data.path} to ${r.to}` : `Couldn't copy ${data.path}: ${r.error}`);
                drivesChanged();
                return { results };
            } catch (e) {
                if (e.stopped) return { cancelled: true };
                throw e;
            } finally {
                copies.delete(data.copy);
            }
        }
        case 'folderSize': {
            // What a move would take, and the room where it'd go (folderMove)
            const out = await move.size(data.path);
            if (!data.dest) return out;
            return { ...out, ...(await move.space(data.dest, data.path)), refused: move.refuse(data.path, data.dest) };
        }
        case 'moveFolder': {
            const stop = { stopped: false };
            copies.set(data.copy, stop);
            try {
                const r = await move.run(data.path, data.dest, (done, total, moved) => {
                    wc.send('jeditor', { type: 'copyProgress', copy: data.copy, done, total, moved });
                }, stop);
                log('info', `Moved ${r.moved} from ${data.path} to ${data.dest}${r.error ? ': ' + r.error : ''}`);
                drivesChanged();
                return r;
            } catch (e) {
                log('error', `Couldn't move ${data.path} to ${data.dest}: ${e.message}`);
                return { moved: 0, left: [], error: e.message };
            } finally {
                copies.delete(data.copy);
            }
        }
        case 'cancelCopy': {
            const stop = copies.get(data.copy);
            if (stop) stop.stopped = true;
            return { ok: true };
        }
        // ---- Windows ----
        case 'newWindow':
            if (data.path) {
                if (!isDir(data.path)) throw new Error('That folder isn\'t there');
                openFolder(data.path, { fresh: true });
            } else {
                show(createWindow());
            }
            return { ok: true };
        case 'split':
            split(rec);
            return { ok: true };
        case 'state':
            rec.state = { name: data.name || null, path: data.path || null, folders: Array.isArray(data.folders) ? data.folders : [] };
            return { ok: true };
        case 'windows':
            return {
                windows: records().filter(r => r !== rec && r.state && r.state.path)
                    .map(r => ({ id: r.win.webContents.id, name: r.state.name, path: r.state.path, folders: r.state.folders }))
            };
        case 'dragOut': {
            // Photos dragged out of jEditor as files (Folders.dragOut): the
            // system's own drag of them, from this window. Every window hears
            // their paths first, so a drop in another one takes them as photos
            const files = (data.paths || []).filter(p => typeof p === 'string' && path.isAbsolute(p) && isFile(p));
            if (!files.length) return { ok: false };
            let icon = null;
            try { if (typeof data.icon === 'string' && data.icon.startsWith('data:image/')) icon = nativeImage.createFromBuffer(Buffer.from(data.icon.slice(data.icon.indexOf(',') + 1), 'base64'), { scaleFactor: Math.max(1, Math.min(4, Number(data.scale) || 1)) }); } catch (e) { icon = null; }
            if (!icon || icon.isEmpty()) icon = nativeImage.createFromPath(path.join(UI, 'icon.png')).resize({ width: 64 });
            for (const r of records()) if (r.ready) r.win.webContents.send('jeditor', { type: 'photoDrag', paths: files });
            rec.win.webContents.startDrag({ file: files[0], files, icon });
            return { ok: true };
        }
        case 'transfer': {
            const items = await transfer(data.paths || [], data.dest, !!data.copy);
            log('info', `${data.copy ? 'Copied' : 'Moved'} ${items.filter(i => i.to).length} of ${items.length} into ${data.dest}`);
            filesChanged();
            return { items };
        }
        case 'undoTransfer': {
            const errors = await undoTransfer(data.items || [], !!data.copy);
            filesChanged();
            return { errors };
        }
        case 'log':
            log(data.level || 'info', data.text);
            return { ok: true };
        case 'smokeCheck': {
            // Looked at on disk, not taken from the page
            const file = path.join(opts.smoke, ...String(data.name || '').split('/'));
            const there = fs.existsSync(file);
            const ok = data.step === 'deleted' ? !there : data.step === 'restored' ? there : false;
            smokeSteps[data.step] = ok || `${data.name} is ${there ? '' : 'not '}there`;
            return { ok };
        }
        case 'smoke': {
            const steps = { ...data.steps, ...smokeSteps };
            // On macOS 26 (Darwin 25) the built app must have its native
            // toolbar: a module that didn't load would fall back silently
            if (process.platform === 'darwin' && parseInt(os.release(), 10) >= 25 && process.env.JEDITOR_NATIVE_TOOLBAR !== '0') {
                steps.nativeToolbar = NATIVE_TOOLBAR || `no native toolbar (${toolbar ? 'the module says it isn\'t supported' : 'the module didn\'t load'})`;
            }
            const failed = Object.entries(steps).filter(([, v]) => v !== true);
            const ok = data.ok && !failed.length && !(data.errors || []).length;
            console.log('smoke test ' + (ok ? 'passed' : 'FAILED') + '\n' + JSON.stringify({ steps, errors: data.errors || [], error: data.error || null }, null, 2));
            setTimeout(() => app.exit(ok ? 0 : 1), 100);
            return { ok: true };
        }
    }
    throw new Error('Unknown request: ' + type);
}

ipcMain.handle('jeditor', async (e, type, data) => {
    const rec = windows.get(e.sender.id);
    if (!rec || rec.win.webContents !== e.sender) throw new Error('Not a jEditor window');
    try {
        return await handle(rec, type, data || {});
    } catch (err) {
        return { error: err.message || String(err) };
    }
});

// The pickers' types ([{ description, accept: { mime: ['.ext'] } }]) as the dialogs' filters
function dialogFilters(types, all) {
    const out = (types || []).map(t => ({
        name: t.description || 'Files',
        extensions: Object.values(t.accept || {}).flat().map(e => String(e).replace(/^\./, '')).filter(Boolean)
    })).filter(f => f.extensions.length);
    if (all || !out.length) out.push({ name: 'All files', extensions: ['*'] });
    return out;
}

function isFile(p) {
    try { return fs.statSync(p).isFile(); } catch (e) { return false; }
}

function isDir(p) {
    try { return path.isAbsolute(p) && fs.statSync(p).isDirectory(); } catch (e) { return false; }
}

const copies = new Map(); // folder copies under way: the page's id → { stopped }

// A drive came or went, or its free space changed: every sidebar again
function drivesChanged() {
    for (const r of records()) if (r.ready) r.win.webContents.send('jeditor', { type: 'drivesChanged' });
}

// Every window looks again (photos moved in or out of its project)
function filesChanged() {
    for (const r of records()) if (r.ready) r.win.webContents.send('jeditor', { type: 'filesChanged' });
}

// This window on the left half of its screen, another on the right (the
// last one used, or a new one)
function split(rec) {
    const area = screen.getDisplayMatching(rec.win.getBounds()).workArea;
    const other = records().filter(r => r !== rec).sort((a, b) => b.focusedAt - a.focusedAt)[0] || createWindow();
    const half = Math.floor(area.width / 2);
    [[rec, area.x], [other, area.x + half]].forEach(([r, x]) => {
        if (r.win.isFullScreen()) r.win.setFullScreen(false);
        if (r.win.isMaximized()) r.win.unmaximize();
        // A small screen's half can be under the usual minimum width
        const [minW, minH] = r.win.getMinimumSize();
        if (half < minW) r.win.setMinimumSize(half, minH);
        r.win.setBounds({ x, y: area.y, width: half, height: area.height });
        r.win.show();
    });
    rec.win.focus();
}

// ---- Photos between projects (windows), by path ----
// "Smith.jpg" → "Smith (2).jpg" while the name is taken
function freeName(dir, name) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let to = path.join(dir, name);
    for (let n = 2; fs.existsSync(to); n++) to = path.join(dir, `${stem} (${n})${ext}`);
    return to;
}

async function moveFile(from, to) {
    try {
        await fs.promises.rename(from, to);
    } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        // Another disk: copied, then the original removed
        await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
        await fs.promises.unlink(from);
    }
}

// → [{ from, to } or { from, error }], each under a free name in dest
async function transfer(paths, dest, copy) {
    if (!isDir(dest)) throw new Error('The folder to put them in isn\'t there');
    const out = [];
    for (const from of paths) {
        try {
            if (!path.isAbsolute(from) || !fs.existsSync(from)) { out.push({ from, error: 'not there any more' }); continue; }
            if (same(path.dirname(from), dest)) { out.push({ from, error: 'already in that folder' }); continue; }
            const to = freeName(dest, path.basename(from));
            if (copy) await fs.promises.copyFile(from, to, fs.constants.COPYFILE_EXCL);
            else await moveFile(from, to);
            out.push({ from, to });
        } catch (e) {
            out.push({ from, error: e.message });
        }
    }
    return out;
}

// Undo: the moved ones go back; the copies are removed (they're copies)
async function undoTransfer(items, copy) {
    const out = [];
    for (const { from, to } of items) {
        try {
            if (copy) await fs.promises.unlink(to);
            else if (fs.existsSync(from)) { out.push('another file with that name is in its place'); continue; }
            else await moveFile(to, from);
            out.push(null);
        } catch (e) {
            out.push(e.message);
        }
    }
    return out;
}

// A key as the page binds it ('Ctrl+Shift+Z', 'Delete', '[', 'Ctrl++') as
// a menu shows it
function accelerator(key) {
    if (!key) return undefined;
    const parts = String(key).split('+');
    let k = parts.pop();
    if (k === '') { k = '+'; parts.pop(); }
    const NAMES = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down', Escape: 'Esc', ' ': 'Space', Space: 'Space', '+': 'Plus', Enter: 'Return' };
    const MODS = { Ctrl: 'CmdOrCtrl', Meta: 'Cmd', Cmd: 'Cmd', Alt: 'Alt', Shift: 'Shift' };
    if (parts.some(m => !MODS[m])) return undefined;
    return [...parts.map(m => MODS[m]), NAMES[k] || (k.length === 1 ? k.toUpperCase() : k)].join('+');
}

// ---- The window ----
// The menu bar: the app's own, or while a theme is on, the theme's menus
// with jEditor's commands (themes.js: systemMenus), from the window in
// front. Their keys are shown, not taken: the page answers them as ever,
// so a letter still types in a text field.
function menu() {
    const send = (action) => () => {
        const rec = lastFocused();
        if (rec) rec.win.webContents.send('jeditor', { type: 'menu', action });
        else if (action === 'open') createWindow();
    };
    const front = lastFocused();
    // (Linux: only jEditor's own; a theme draws its menus in the window)
    const themed = front && front.menus && (!LINUX || front.menusOwn) ? front.menus : null;
    const build = (keys) => Menu.buildFromTemplate([
        appMenu(),
        ...(themed ? themed.map(m => ({
            label: m.label,
            submenu: [
                ...(m.label === 'File' ? [{ label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => show(createWindow()) }, { type: 'separator' }] : []),
                ...m.items.map(function item(it) {
                    if (it === '—') return { type: 'separator' };
                    // A menu of its own (menubar.js: Colour label, Flip)
                    if (Array.isArray(it.items)) return { label: it.label, enabled: it.enabled !== false, submenu: it.items.map(item) };
                    // One the app runs itself (Open folder, ⌘O): its key is the app's
                    if (it.native) return { label: it.label, enabled: it.enabled !== false, click: send(it.native), ...(accelerator(it.key) ? { accelerator: accelerator(it.key) } : {}) };
                    return {
                        label: it.label, enabled: it.enabled !== false, click: send('theme:' + it.id),
                        ...(typeof it.checked === 'boolean' ? { type: 'checkbox', checked: it.checked } : {}),
                        ...(keys && accelerator(it.key) ? { accelerator: accelerator(it.key), registerAccelerator: false } : {})
                    };
                }),
                // jEditor's own (menubar.js): Close Window, and Reload (it asks
                // first if something isn't kept: the page's Modes.reload)
                ...(front.menusOwn && m.label === 'File' ? [{ type: 'separator' }, { role: 'close' }] : []),
                ...(front.menusOwn && m.label === 'View' ? [{ type: 'separator' }, ...customizeToolbar(), { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: send('reload') }, ...(DEV ? [{ role: 'toggleDevTools' }] : [])] : []),
                // Cut, copy and paste in text fields go by these on a Mac
                ...(m.label === 'Edit' ? [{ type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }] : [])
            ]
        })) : ownMenus(send)),
        { role: 'windowMenu' }
    ].sort((a, b) => (a.label === 'Help') - (b.label === 'Help')));
    let built;
    try { built = build(true); } catch (e) {
        log('warn', 'Menu keys left out: ' + e.message);
        built = build(false);
    }
    Menu.setApplicationMenu(built);
    menuFor = themed ? JSON.stringify(themed) : '';
}
let menuFor = '';

// View → Customize Toolbar…: Apple's sheet for macOS 26's toolbar, as a
// right-click on it opens (toolbar.mm); what it changes is Settings →
// Toolbar's (bridge.js). Not on the home page, where there's no toolbar
function customizeToolbar() {
    if (!NATIVE_TOOLBAR) return [];
    return [{
        label: 'Customize Toolbar…',
        click: () => {
            const w = BrowserWindow.getFocusedWindow() || (lastFocused() && lastFocused().win);
            if (w && !w.isDestroyed()) toolbar.customize(w.getNativeWindowHandle());
        }
    }, { type: 'separator' }];
}

function appMenu() {
    const send = (action) => () => {
        const rec = lastFocused();
        if (rec) rec.win.webContents.send('jeditor', { type: 'menu', action });
    };
    return LINUX ? {
        label: 'jEditor',
        submenu: [
            { label: 'Settings…', accelerator: 'Ctrl+,', click: send('settings') },
            { type: 'separator' },
            { role: 'quit' }
        ]
    } : {
        role: 'appMenu',
        submenu: [
            { role: 'about' },
            { type: 'separator' },
            { label: 'Settings…', accelerator: 'Cmd+,', click: send('settings') },
            { label: 'Permissions…', click: send('permissions') },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
        ]
    };
}

// jEditor's own look: the app's usual menus
function ownMenus(send) {
    return [
        {
            label: 'File',
            submenu: [
                { label: 'New Window', accelerator: 'CmdOrCtrl+Shift+N', click: () => show(createWindow()) },
                { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: send('open') },
                { type: 'separator' },
                { role: 'close' }
            ]
        },
        // Cut, copy, paste and undo in text fields; the page handles ⌘Z
        // and ⌘A on photos itself, before the menu sees them
        { role: 'editMenu' },
        {
            label: 'View',
            submenu: [
                ...customizeToolbar(),
                // Reload asks first if something isn't kept (the page's Modes.reload)
                { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: send('reload') },
                ...(DEV ? [{ role: 'toggleDevTools' }] : []),
                { type: 'separator' },
                { role: 'togglefullscreen' }
            ]
        }
    ];
}

// The traffic lights on the toolbar's row, centred on its items, as in the
// Mac's own windows: Electron's hidden title bar kept them where its own
// 28px bar would have them, a line above the toolbar's items (the owner,
// 21 November). Without the toolbar (the home page) they go back to where
// Electron puts them. (Not rec.lights: that's the page's row's, from
// bridge.js, for the lights' checks without this toolbar)
function centreLights(rec) {
    const d = toolbar.describe(rec.win.getNativeWindowHandle()) || {};
    const band = d.visible ? (d.toolbarHeight || 52) : 0;
    const at = band ? { x: 20, y: Math.round((band - 14) / 2) } : null;
    const key = at ? at.x + ',' + at.y : '';
    if (key === (rec.toolbarLights || '')) return;
    rec.toolbarLights = key;
    rec.win.setWindowButtonPosition(at);
}

// The sidebar open, its buttons beside the lights can be wider than it (the
// Mac's own are bigger than the page's): where they end, so the page makes
// the sidebar at least that wide and the title starts at its edge
// (bridge.js: toolbarLead; the space before the title at its narrowest)
function toolbarLead(rec) {
    if (rec.win.isDestroyed()) return;
    const d = toolbar.describe(rec.win.getNativeWindowHandle()) || {};
    if (!d.visible || !d.titleBox || !(d.titleBox.left > 0)) return;
    const width = Math.round(d.titleBox.left - (d.spaceWidth || 1) + 1 - 12);
    if (width === rec.toolbarLead) return;
    rec.toolbarLead = width;
    rec.win.webContents.send('jeditor', { type: 'toolbarLead', width });
}

// macOS 26's toolbar on a window: its items click the page's own controls
function attachToolbar(win) {
    toolbar.attach(win.getNativeWindowHandle(), (id, value) => {
        if (!win.isDestroyed()) win.webContents.send('jeditor', { type: 'toolbar', id, value });
    });
}

// Linux: a window with the system's frame swapped for one without (a theme
// put on), or back. The new one opens where it was, on the same project,
// and the old one closes as any window does (Keep your changes? first; if
// it stays open after all, the new one goes)
function reframe(rec, project) {
    const next = createWindow({ bounds: rec.win.getBounds(), maximized: rec.win.isMaximized() });
    if (project) next.queue.push({ path: project });
    rec.replacement = next;
    rec.win.close();
}

// `at`: where it opens ({ bounds, maximized }), for a window taking another's place
function createWindow(at = null) {
    const base = settings.bounds || { width: 1280, height: 860 };
    // A new window beside the others: a step down and right of the last
    const last = lastFocused();
    const bounds = at ? at.bounds : last ? { ...last.win.getBounds(), x: last.win.getBounds().x + 28, y: last.win.getBounds().y + 28 } : base;
    const mac = process.platform === 'darwin';
    // Linux: no frame while a theme is on (it draws the title bar)
    const frameless = LINUX && !!settings.themed;
    const win = new BrowserWindow({
        ...bounds,
        ...(frameless ? { frame: false } : {}),
        minWidth: 640,
        minHeight: 480,
        show: false,
        title: 'jEditor',
        // No title bar: the traffic lights sit in the page's top row, which
        // moves the window (style.css), and the Mac's own window material
        // shows through the start screen (the rest of the page is solid)
        ...(mac ? {
            // With the native toolbar, the traffic lights sit in it, centred on its row (centreLights)
            ...(NATIVE_TOOLBAR ? { titleBarStyle: 'hidden' } : { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 34 } }),
            vibrancy: 'under-window',
            visualEffectState: 'followWindow',
            backgroundColor: '#00000000'
        } : {
            backgroundColor: '#111111',
            // The menu bar shows with Alt; the window's icon for the taskbar
            autoHideMenuBar: true,
            icon: path.join(UI, 'icon.png')
        }),
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
            spellcheck: false,
            additionalArguments: [
                ...(NATIVE_TOOLBAR ? ['--jeditor-native-toolbar'] : []),
                ...(LINUX ? ['--jeditor-linux'] : []),
                ...(photos.library && !LINUX ? ['--jeditor-photos'] : []),
                ...(HOST_HANDLES ? ['--jeditor-host-handles'] : []),
                ...(LINUX && !APPIMAGE && !PACKAGE && !process.env.JEDITOR_RELEASES ? ['--jeditor-no-updates'] : [])
            ]
        }
    });
    if (NATIVE_TOOLBAR) {
        attachToolbar(win);
        // The title is the toolbar's (the photo), not the page's
        win.on('page-title-updated', (e) => e.preventDefault());
    }
    if (at ? at.maximized : !last && settings.maximized) win.maximize();
    const rec = { win, ready: false, queue: [], state: null, focusedAt: Date.now(), frameless };
    const id = win.webContents.id;
    windows.set(id, rec);

    // Nothing but jEditor in the window; links open in the browser
    win.webContents.on('will-navigate', (e, url) => {
        if (!url.startsWith(ORIGIN + '/')) e.preventDefault();
    });
    win.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https?:\/\//.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    win.webContents.on('did-start-loading', () => { rec.ready = false; });
    win.on('focus', () => {
        rec.focusedAt = Date.now();
        // The menu bar is the window in front's
        if ((rec.menus ? JSON.stringify(rec.menus) : '') !== menuFor) menu();
    });
    // Zoomed or not, for a theme's maximise button
    const zoomed = (maximized) => () => { if (rec.ready) win.webContents.send('jeditor', { type: 'windowState', maximized }); };
    win.on('maximize', zoomed(true));
    win.on('unmaximize', zoomed(false));
    // In full screen the traffic lights are gone, and so is their room
    const fullscreen = (on) => () => { if (rec.ready) win.webContents.send('jeditor', { type: 'fullscreen', on }); };
    win.on('enter-full-screen', fullscreen(true));
    win.on('leave-full-screen', fullscreen(false));

    win.on('close', (e) => {
        if (holdClose(rec)) { e.preventDefault(); return; }
        if (NATIVE_TOOLBAR) toolbar.detach(win.getNativeWindowHandle());
        // The last window closed is where the next first one opens
        settings.maximized = win.isMaximized();
        if (!settings.maximized && !win.isFullScreen()) settings.bounds = win.getBounds();
        saveSettings();
    });
    win.once('ready-to-show', () => {
        if (!opts.smoke) win.show();
    });
    win.on('closed', () => {
        windows.delete(id);
        if (rec.menus) setImmediate(menu); // the menu bar for the window in front now
    });

    win.loadURL(`${ORIGIN}/index.html`);
    return rec;
}

// Closing while the page holds it (in Adjust or Paint: app/modes.js): the
// page asks "Keep your changes?" and answers closeWindow. A page that doesn't
// hear it (closeHeard) in a few seconds doesn't hold the window: closing
// again closes. Quitting for an update (quitNow) is never held.
let quitting = false, leaving = false;
app.on('before-quit', () => { quitting = true; });

function holdClose(rec) {
    if (!rec.holdClose || rec.closeOk || leaving || opts.smoke || !rec.ready) return false;
    if (rec.closeAsked && !rec.closeHeard && Date.now() - rec.closeAsked > 5000) return false;
    if (!rec.closeAsked) {
        rec.closeAsked = Date.now();
        rec.win.webContents.send('jeditor', { type: 'closing' });
    }
    return true;
}

// Settings → Troubleshooting (app/reset.js, the `appReset` feature). The
// page has removed what it keeps; here the browser's caches, for Reset
// jEditor this app's own files (RESET_FILES), then jEditor again. The page's
// own storage isn't wiped: each project's flags, edits and deleted photos are
// in it (jeditor-data), and the page has removed the rest
// This app's files a full reset forgets, in its userData folder: mac.json
// (the window's place, the folder picked last, what's been asked). A file of
// its own that holds what a fresh install wouldn't have goes here too (as in
// src/AppReset.cs: test/parity.test.js checks they match)
const RESET_FILES = ['mac.json'];
async function resetApp(rec, full) {
    const ses = rec.win.webContents.session;
    try {
        await ses.clearCache();
        await ses.clearStorageData({ storages: ['cachestorage', 'serviceworkers', 'shadercache'] });
    } catch (e) {
        log('warn', 'Reset: the browser\'s caches weren\'t cleared: ' + e.message);
    }
    if (full) {
        settings = {};
        for (const name of RESET_FILES) {
            try { fs.rmSync(path.join(app.getPath('userData'), name), { force: true }); } catch (e) { log('warn', `Reset: couldn't remove ${name}: ${e.message}`); }
        }
    }
    log('info', full ? 'Reset jEditor: starting again' : 'Cleared the cache: starting again');
    if (opts.smoke) return { ok: false };
    setTimeout(() => { app.relaunch(); quitNow(); }, 200);
    return { ok: true };
}

function quitNow() {
    leaving = true;
    app.quit();
}

function start() {
    serve();
    permissions();
    menu();
    started = true;
    places.watchDrives(drivesChanged);
    const first = createWindow();
    if (opts.smoke) {
        // The drop needs the window on screen, if only just
        first.win.showInactive();
        first.queue.push({ path: path.resolve(opts.smoke), smoke: true });
        setTimeout(() => {
            console.log('smoke test FAILED: timed out');
            app.exit(1);
        }, 120000);
    } else {
        for (const dir of [opts.folder, ...early].filter(Boolean)) openFolder(dir);
    }
}

// The Dock icon clicked with no window open
app.on('activate', () => {
    if (started && !windows.size) createWindow();
});
