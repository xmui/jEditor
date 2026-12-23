#!/usr/bin/env node
// What's kept with a project (edits.json, flags.json, the notes) when it
// can't be read, in headless Chromium: a file replaced while it's being
// read, one that can't be read at all, and a damaged one. None of them may
// be taken for "nothing kept", and nothing may be written over them. Run
// by `npm test`; on its own:
//   node test/kept.test.js [name …]     (only the sections named)

const { chromium } = require('playwright-core');
const { createServer } = require('../scripts/serve.js');
const { launchOptions, newPage } = require('./page-helpers.js');

let passed = 0, failed = 0;
function check(name, ok, detail = '') {
    if (ok) { passed++; console.log(`  ok    ${name}`); }
    else { failed++; console.log(`  FAIL  ${name}${detail ? ' — ' + detail : ''}`); }
}

const only = process.argv.slice(2);
const wanted = (name) => !only.length || only.includes(name);

const PAGE = `
    window.sleep = (ms) => new Promise(res => setTimeout(res, ms));
    window.until = async (fn, n = 200) => { for (let i = 0; i < n && !(await fn()); i++) await sleep(50); return !!(await fn()); };
    window.TURN = { q: 1, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } };
    window.photo = (n) => app.files.find(f => f.name === n);
    window.put = async (dir, name, what) => { const w = await (await dir.getFileHandle(name, { create: true })).createWritable(); await w.write(what); await w.close(); };
    window.text = async (dir, name) => { try { return await (await window.realGetFile.call(await dir.getFileHandle(name))).text(); } catch (e) { return null; } };
    window.names = async (dir) => { const out = []; for await (const [n] of dir.entries()) out.push(n); return out.sort(); };
    // A project of three photos, on a real disk (the browser's own), with
    // what's kept for it: { 'edits.json': '…' }
    window.project = async (name, kept = {}) => {
        const opfs = await navigator.storage.getDirectory();
        try { await opfs.removeEntry(name, { recursive: true }); } catch (e) { /* fresh */ }
        const dir = await opfs.getDirectoryHandle(name, { create: true });
        for (const n of ['a.jpg', 'b.jpg', 'c.jpg']) await put(dir, n, new Blob([await makeRealJpeg(120, 80)]));
        const root = await dir.getDirectoryHandle('.jeditor', { create: true });
        for (const [n, v] of Object.entries(kept)) await put(root, n, v);
        return { dir, root };
    };
    window.openIt = async (dir) => {
        window.showDirectoryPicker = async () => dir;
        await app.browseFolder();
        await until(() => app.files.length >= 3 && app.dirHandle === dir && Edits.loaded && Edits._loadedFor === dir && Flags._loadedFor === dir);
        await Edits.loaded;
        await until(() => Notes.p && Notes.p.ready);
        await sleep(100);
    };
    // Reading a file: 'replaced' (saved again between being got and being
    // read, as many times as given: what's got really can't be read any
    // more) or 'refused' (every time, until it's cleared)
    window.realGetFile = FileSystemFileHandle.prototype.getFile;
    window.trouble = { name: null, times: 0, refuse: false, hits: 0 };
    FileSystemFileHandle.prototype.getFile = async function () {
        const t = window.trouble;
        const f = await realGetFile.call(this);
        if (this.name !== t.name) return f;
        if (t.refuse) { t.hits++; f.text = f.arrayBuffer = async () => { throw new DOMException('The requested file could not be read', 'NotReadableError'); }; return f; }
        if (t.times > 0) {
            t.times--; t.hits++;
            const was = await f.text();
            const w = await this.createWritable(); await w.write(was + ' '); await w.close();
        }
        return f;
    };
    window.said = () => [...document.querySelectorAll('.dialog-overlay:not(.hidden) .dialog, #toast-stack .toast')].map(e => e.textContent.replace(/\\s+/g, ' ').trim()).join(' | ');
    window.answer = async () => { for (let i = 0; i < 5 && UI.isOpen(); i++) { document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await sleep(150); } };
    window.KEPT = JSON.stringify({ version: 1, keep: true, edits: { 'a.jpg': TURN, 'b.jpg': { ...TURN, q: 2 } }, backfilled: true });
    window.edited = () => app.files.filter(f => f._edit).map(f => f.name + ':' + f._edit.q).sort().join(' ');
    window.keptEdits = (s) => { try { return Object.entries(JSON.parse(s).edits).map(([n, e]) => n + ':' + e.q).sort().join(' '); } catch (e) { return 'unreadable: ' + String(s).slice(0, 40); } };
`;

(async () => {
    const server = createServer();
    await new Promise(r => server.listen(0, r));
    const baseUrl = `http://localhost:${server.address().port}`;
    const browser = await chromium.launch(launchOptions());
    const section = async (name, run) => {
        if (!wanted(name)) return;
        console.log(name);
        const { page, issues } = await newPage(browser, `${baseUrl}/index.html`);
        await page.evaluate(PAGE);
        await run(page);
        check(`${name}: no page errors`, issues.errors.length === 0, issues.errors.join('; '));
        await page.close();
    };
    const s = (x) => JSON.stringify(x);

    // ---- Replaced while it's read ----
    await section('replaced', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir, root } = await project('replaced', { 'edits.json': KEPT });
            Object.assign(trouble, { name: 'edits.json', times: 2, hits: 0 });
            await openIt(dir);
            out.hits = trouble.hits;
            out.open = edited();
            out.said = said();
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await Edits.flush();
            out.after = keptEdits(await text(root, 'edits.json'));
            // A save still under way when it's read again: waited for
            Edits.set([{ file: photo('c.jpg'), edit: { ...TURN, q: 3 } }], 'turn');
            await Edits.load();
            out.saving = edited();
            return out;
        });
        check('edits.json saved again while it\'s read: read once more, the edits are there, nothing\'s said', r.hits >= 1 && r.open === 'a.jpg:1 b.jpg:2' && !/edits/i.test(r.said), s(r));
        check('... and the next save has them all', r.after === 'a.jpg:1 b.jpg:2 c.jpg:1', s(r));
        check('... a save under way when it\'s read is waited for', r.saving === 'a.jpg:1 b.jpg:2 c.jpg:3', s(r));
    });

    // ---- Can't be read at all ----
    await section('refused', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir, root } = await project('refused', { 'edits.json': KEPT });
            const paint = await root.getDirectoryHandle('paint', { create: true });
            await put(paint, 'p1-l1-1.png', new Blob([new Uint8Array([1])]));
            await sleep(1200); // (older than the open: tidy would take it)
            localStorage.setItem('jeditor.saveChoices', JSON.stringify({ 'name:refused': { keep: true, at: 1 } }));
            Object.assign(trouble, { name: 'edits.json', refuse: true, hits: 0 });
            await openIt(dir);
            await Edits.flush();
            await sleep(300);
            out.hits = trouble.hits;
            out.said = said();
            out.opened = await text(root, 'edits.json') === KEPT;
            out.paint = await names(paint);
            await answer();
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await Edits.flush();
            out.edit = await text(root, 'edits.json') === KEPT;
            // The project left and opened again, still refused; then another
            // edit once it can be read: all of them
            Edits.set([{ file: photo('c.jpg'), edit: { ...TURN, q: 3 } }], 'turn');
            trouble.refuse = false;
            await Edits.flush();
            await sleep(100);
            out.back = edited();
            out.after = keptEdits(await text(root, 'edits.json'));
            // Left while it can't be read, with an edit made: put with the
            // others if it can be by then, and never over them
            trouble.refuse = true;
            await openIt((await project('elsewhere')).dir);
            await openIt(dir);
            await answer();
            Edits.set([{ file: photo('a.jpg'), edit: { ...TURN, q: 3 } }], 'turn');
            await Edits.flush();
            trouble.refuse = false;
            app.cleanupURLs();
            await Edits._final;
            out.left = keptEdits(await text(root, 'edits.json'));
            return out;
        });
        check('edits.json that can\'t be read: said, in plain words', r.hits >= 2 && /couldn’t|couldn't/i.test(r.said) && /edits/.test(r.said) && !/json|NotReadable/i.test(r.said), s(r));
        check('... opening the project leaves it as it was, and its paint layers', r.opened && s(r.paint) === '["p1-l1-1.png"]', s(r));
        check('... and an edit made then isn\'t written over it', r.edit, s(r));
        check('... once it can be read: the edits are back, with the new one, and all kept', r.back === 'a.jpg:1 b.jpg:2 c.jpg:3' && r.after === r.back, s(r));
        check('... left before that: what was made goes in with the others', r.left === 'a.jpg:3 b.jpg:2 c.jpg:3', s(r));
    });

    // ---- Damaged ----
    await section('damaged', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const bad = KEPT.slice(0, 90);
            const { dir, root } = await project('damaged', { 'edits.json': bad });
            const paint = await root.getDirectoryHandle('paint', { create: true });
            await put(paint, 'p1-l1-1.png', new Blob([new Uint8Array([1])]));
            await sleep(1200);
            await openIt(dir);
            await sleep(300);
            out.said = said();
            await answer();
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await Edits.flush();
            const all = await names(root);
            out.files = all;
            const aside = all.find(n => /^edits-damaged/.test(n));
            out.aside = !!aside && await text(root, aside) === bad;
            out.after = keptEdits(await text(root, 'edits.json'));
            await openIt((await project('elsewhere')).dir);
            await openIt(dir);
            await sleep(300);
            out.again = edited();
            out.paint = await names(paint);
            return out;
        });
        check('a damaged edits.json: said, in plain words', /damaged/.test(r.said) && /edits/.test(r.said) && !/json/i.test(r.said), s(r));
        check('... a copy is kept as it was, and new edits are kept again', r.aside && r.after === 'c.jpg:1' && r.again === 'c.jpg:1', s(r));
        check('... its paint layers stay', s(r.paint) === '["p1-l1-1.png"]', s(r));
    });

    // ---- No file: nothing kept, as ever ----
    await section('none', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir, root } = await project('none');
            await openIt(dir);
            out.said = said();
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await Edits.flush();
            out.after = keptEdits(await text(root, 'edits.json'));
            // An empty one (jEditor closed as it was first made)
            const e = await project('empty', { 'edits.json': '' });
            await openIt(e.dir);
            out.saidEmpty = said();
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await Edits.flush();
            out.empty = keptEdits(await text(e.root, 'edits.json'));
            return out;
        });
        check('no edits.json, or an empty one: no edits, nothing said, and it\'s written', !/couldn|damaged/i.test(r.said + r.saidEmpty) && r.after === 'c.jpg:1' && r.empty === 'c.jpg:1', s(r));
    });

    // ---- An edit made while it's still being read ----
    await section('slow', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir, root } = await project('slow', { 'edits.json': KEPT });
            let go;
            const wait = new Promise(res => { go = res; });
            const was = FileSystemFileHandle.prototype.getFile;
            FileSystemFileHandle.prototype.getFile = async function () { if (this.name === 'edits.json') await wait; return was.call(this); };
            window.showDirectoryPicker = async () => dir;
            await app.browseFolder();
            await until(() => app.files.length === 3 && !app.isLoading);
            Edits.set([{ file: photo('c.jpg'), edit: TURN }], 'turn');
            await sleep(300);
            out.during = await text(root, 'edits.json') === KEPT;
            go();
            await Edits.loaded;
            await Edits.flush();
            FileSystemFileHandle.prototype.getFile = was;
            out.shown = edited();
            out.after = keptEdits(await text(root, 'edits.json'));
            return out;
        });
        check('an edit made while edits.json is still being read: it waits, then all are kept', r.during && r.shown === 'a.jpg:1 b.jpg:2 c.jpg:1' && r.after === r.shown, s(r));
    });

    // ---- Flags and notes ----
    await section('flags', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const FL = JSON.stringify({ version: 1, flags: { 'a.jpg': { star: true }, 'b.jpg': { color: 'red' } } });
            const flags = () => app.files.filter(f => Flags.any(f)).map(f => f.name).sort().join(' ');
            const kept = (t) => { try { return Object.keys(JSON.parse(t).flags).sort().join(' '); } catch (e) { return String(t); } };
            const { dir, root } = await project('flags', { 'flags.json': FL });
            Object.assign(trouble, { name: 'flags.json', times: 2, hits: 0 });
            await openIt(dir);
            out.replaced = [trouble.hits, flags()];
            await openIt((await project('elsewhere')).dir);
            await put(root, 'flags.json', FL);
            Object.assign(trouble, { refuse: true, times: 0 });
            await openIt(dir);
            await sleep(200);
            out.said = said();
            await answer();
            photo('c.jpg')._flags = { star: true };
            Flags._dirty = true;
            await Flags.save();
            out.refused = await text(root, 'flags.json') === FL;
            trouble.refuse = false;
            Flags._dirty = true;
            await Flags.save();
            out.after = [flags(), kept(await text(root, 'flags.json'))];
            const bad = FL.slice(0, 40);
            const d = await project('flagsbad', { 'flags.json': bad });
            await openIt(d.dir);
            await answer();
            photo('c.jpg')._flags = { star: true };
            Flags._dirty = true;
            await Flags.save();
            const aside = (await names(d.root)).find(n => /^flags-damaged/.test(n));
            out.damaged = [!!aside && await text(d.root, aside) === bad, kept(await text(d.root, 'flags.json'))];
            return out;
        });
        check('flags.json saved again while it\'s read: the flags are there', r.replaced[0] >= 1 && r.replaced[1] === 'a.jpg b.jpg', s(r));
        check('... can\'t be read: said, and not written over', /flags/.test(r.said) && r.refused, s(r));
        check('... once it can be: they\'re back, with the new one', s(r.after) === '["a.jpg b.jpg c.jpg","a.jpg b.jpg c.jpg"]', s(r));
        check('... damaged: a copy is kept, and new flags are kept again', s(r.damaged) === '[true,"c.jpg"]', s(r));
    });

    await section('notes', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir, root } = await project('notes', { [Notes.FILE]: 'Two rolls, one torn' });
            Object.assign(trouble, { name: Notes.FILE, times: 2, hits: 0 });
            await openIt(dir);
            out.replaced = [trouble.hits, Notes.p.text.trim()];
            await openIt((await project('elsewhere')).dir);
            await put(root, Notes.FILE, 'Two rolls, one torn');
            Object.assign(trouble, { refuse: true, times: 0 });
            await openIt(dir);
            Notes.typed('Call them Friday');
            await Notes.flush();
            out.refused = await text(root, Notes.FILE);
            out.foot = document.getElementById('notes-at').textContent;
            trouble.refuse = false;
            Notes.typed('Call them on Friday');
            await Notes.flush();
            out.after = await text(root, Notes.FILE);
            return out;
        });
        check('the notes saved again while they\'re read: they\'re there', r.replaced[0] >= 1 && r.replaced[1] === 'Two rolls, one torn', s(r));
        check('... can\'t be read: not written over, and the notes say they aren\'t saved', r.refused === 'Two rolls, one torn' && /Not saved/.test(r.foot), s(r));
        check('... once they can be: both are kept', /Two rolls, one torn[^]*Call them on Friday/.test(r.after), s(r));
    });

    // ---- A project inside this one: taken in, then its .jeditor removed ----
    await section('nested', async (page) => {
        const r = await page.evaluate(async () => {
            const out = {};
            const { dir } = await project('nested');
            const sub = await dir.getDirectoryHandle('Ceremony', { create: true });
            const jd = await sub.getDirectoryHandle('.jeditor', { create: true });
            await put(sub, 'd.jpg', new Blob([await makeRealJpeg(120, 80)]));
            await put(jd, 'edits.json', JSON.stringify({ version: 1, edits: { 'd.jpg': TURN } }));
            Object.assign(trouble, { name: 'edits.json', refuse: true });
            await openIt(dir);
            await sleep(1500);
            out.stays = await text(jd, 'edits.json');
            await answer();
            trouble.refuse = false;
            await openIt((await project('elsewhere')).dir);
            await openIt(dir);
            await until(async () => !(await names(sub)).includes('.jeditor'), 60);
            out.taken = edited();
            out.gone = !(await names(sub)).includes('.jeditor');
            return out;
        });
        check('a folder\'s own edits that can\'t be read aren\'t deleted with its .jeditor', !!r.stays, s(r));
        check('... and are taken in once they can be', r.taken === 'd.jpg:1' && r.gone, s(r));
    });

    await browser.close();
    server.close();
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
