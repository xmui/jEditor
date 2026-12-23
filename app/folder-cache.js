// What jEditor keeps for an order, besides the photos:
//
//   trash/                   deleted photos, where there's no Recycle Bin
//                            (Ctrl+Z restores)
//   cache/thumbs/<hash>.img  grid / film-strip thumbnails
//   cache/fingerprints.json  duplicate-finder data
//   flags.json               flags (flags.js)
//   notes.md                 the project's notes (notes.js); notes.json when
//                            they're a Notes.md in its folder instead
//   sortkeys.json            each photo's date taken, for the sort (sort-keys.js)
//   originals/               photos as they were before a batch Auto crop
//
// In the Windows app this is kept on the PC, not in the order: in jEditor's
// storage (%LOCALAPPDATA%\jEditor\orders), one folder per order named
// after it and its path, with order.json saying which folder it belongs to
// (the stored orders list, stored.js). Order folders hold only photos.
// Deleted photos go to the Recycle Bin there (script.js), so trash/ is only
// for drives without one (network and USB drives).
//
// Elsewhere (Chrome, the tests) it's a .jeditor folder inside the order, as
// it always was. A .jeditor found in an order opened in the app is moved
// out into the app's storage and removed (absorbNested).
//
// Screen-sized previews aren't stored here: at ~0.4 MB each they'd add
// ~800 MB to a 2000-photo order. Everything is best-effort: a cache that
// can't be read or written is simply skipped. "Clean up" removes it all
// when an order is finished.

const FolderCache = {
    DIR: '.jeditor',
    LEGACY_TRASH: '.jeditor-trash',
    FP_VERSION: 2,

    // The app's storage for orders' data, or null (in a browser)
    native() {
        return window.JEditorNative || null;
    },

    // Whether a photo can be moved (FileSystemHandle.move) into the order's
    // data. Not in the Windows app: there the data is in jEditor's storage
    // under AppData, and Chromium won't move a file there. It shows "Can't
    // open this file … contains system files", and the move fails whichever
    // button is pressed. Copying there is allowed, and it's another drive
    // anyway (only network and USB photos come here), so it's no slower.
    canMoveIn() {
        return !this.native();
    },

    reset() {
        this._root = null;
        this._touched = null;
        this._rootFor = null;
        this._thumbs = null;
        this._writes = [];
        this._writing = this._writing || 0; // in-flight writes still finish
        this._fpMap = null;
    },

    enabled(app) {
        return !!app.dirHandle && !app.readOnlyMode && !(app.uiPrefs && app.uiPrefs.folderCache === false);
    },

    // Everything cached here belongs to one folder: start over when another
    // folder is opened. Called first by every entry point.
    sync(app) {
        if (this._rootFor !== app.dirHandle) {
            this.reset();
            this._rootFor = app.dirHandle;
        }
    },

    async root(app, create = true) {
        this.sync(app);
        if (this._root) return this._root;
        if (!app.dirHandle) return null;
        this._rootFailed = null;
        try {
            this._root = this.native() ? await this.orderStore(app, create)
                : await app.dirHandle.getDirectoryHandle(this.DIR, { create });
        } catch (e) {
            if (!this.isMissing(e)) this._rootFailed = e;
            return null;
        }
        return this._root;
    },

    // ---- Reading what's kept (edits.json, flags.json, the notes) ----
    //
    // Only a file that isn't there means nothing is kept. One that couldn't
    // be read (saved again just then: NotReadableError, or held by another
    // program) or is damaged is never taken for an empty one: whoever reads
    // it mustn't write over it, or what's in it is lost.

    isMissing(e) {
        return !!e && e.name === 'NotFoundError';
    },

    // A file's words, tried again for about a second (saved again while it
    // was being read, it reads the next time) → { text, file }, or null when
    // it isn't there. Throws when it can't be read
    async readText(dir, name) {
        for (let wait = 30; ; wait *= 2) {
            try {
                const file = await (await dir.getFileHandle(name)).getFile();
                return { text: await file.text(), file };
            } catch (e) {
                if (this.isMissing(e)) return null;
                if (wait > 500) throw e;
            }
            await new Promise(r => setTimeout(r, wait));
        }
    },

    // The open project's edits.json or flags.json →
    // { state, data, at, root, text }. state: 'ok', 'none' (not there:
    // missing, or an empty file never finished being made), 'damaged' (text: what's in
    // it), 'failed' (couldn't be read) or 'nowhere' (jEditor can't tell
    // where the project is, and orderPath has said so)
    async readKept(app, name) {
        const dir = app.dirHandle;
        const root = await this.root(app, false);
        if (!root) {
            if (this._rootFailed) return { state: 'failed' };
            return { state: this.native() && this._pathFor !== dir ? 'nowhere' : 'none' };
        }
        let got;
        try {
            got = await this.readText(root, name);
        } catch (e) {
            console.warn(`Reading ${name} failed:`, e);
            return { state: 'failed', root };
        }
        if (!got || !got.text) return { state: 'none', missing: !got, root };
        try {
            const data = JSON.parse(got.text);
            if (data && typeof data === 'object') return { state: 'ok', data, at: got.file.lastModified, root };
        } catch (e) { /* damaged */ }
        return { state: 'damaged', at: got.file.lastModified, root, text: got.text };
    },

    // A damaged file copied beside itself as it is, so a new one can be
    // written: edits.json → edits-damaged-1766000000000.json (one for each
    // time it was written). True once the copy is there
    async setAside(got, name) {
        try {
            const as = name.replace(/\.json$/, `-damaged-${got.at}.json`);
            const there = await this.readText(got.root, as);
            if (there && there.text === got.text) return true;
            const w = await (await got.root.getFileHandle(as, { create: true })).createWritable();
            await w.write(got.text);
            await w.close();
            return true;
        } catch (e) {
            console.warn(`Keeping a copy of the damaged ${name} failed:`, e);
            return false;
        }
    },

    // Damaged ones set aside (their paint layers stay too: edits.js)
    async hasAside(root, name) {
        const start = name.replace(/\.json$/, '-damaged-');
        for await (const [n] of root.entries()) if (n.startsWith(start)) return true;
        return false;
    },

    // ---- The order's folder in the app's storage ----

    // The open order's path on disk (the app tells; see src/bridge.js).
    // Null if it can't: a folder it never saw, nothing is kept for it.
    async orderPath(app) {
        const dir = app.dirHandle;
        if (this._pathFor === dir) return this._path;
        if (!dir || !this.native()) return null;
        let path = null;
        try {
            path = await this.native().folderPath(dir);
        } catch (e) { /* unknown: try again next time */ }
        if (app.dirHandle !== dir) return null;
        if (!path) {
            if (this._unknown !== dir) {
                this._unknown = dir;
                app.showToast('jEditor can\'t tell where this folder is, so its flags and edits history aren\'t kept. Open it with Open folder instead.', 8000);
            }
            return null;
        }
        if (/^[a-z]:$/i.test(path)) path += '\\'; // a whole drive
        this._pathFor = dir;
        this._path = path;
        return path;
    },

    // "Smith Order-1a2b3c4d5e6f7a8b": readable, and one per path
    storeName(path) {
        const name = path.split(/[\\/]/).filter(Boolean).pop() || 'Order';
        const safe = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 60).trim() || 'Order';
        return `${safe}-${this.hash(path.toLowerCase())}`;
    },

    async orderStore(app, create) {
        const path = await this.orderPath(app);
        if (!path) return null;
        const all = await this.native().dataDir();
        const dir = await all.getDirectoryHandle(this.storeName(path), { create });
        // Which folder this is for, and when it was last opened
        if (this._touched !== app.dirHandle) {
            this._touched = app.dirHandle;
            await this.writeJson(dir, 'order.json', { path, name: app.dirHandle.name, openedAt: Date.now() }).catch(() => { });
        }
        return dir;
    },

    async writeJson(dir, name, data) {
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(JSON.stringify(data));
        await w.close();
    },

    async trashDir(app) {
        const root = await this.root(app, true);
        if (!root) throw new Error('No folder access');
        return root.getDirectoryHandle('trash', { create: true });
    },

    async thumbsDir(app, create) {
        if (this._thumbs) return this._thumbs;
        const root = await this.root(app, create);
        if (!root) return null;
        try {
            const cache = await root.getDirectoryHandle('cache', { create });
            this._thumbs = await cache.getDirectoryHandle('thumbs', { create });
        } catch (e) {
            return null;
        }
        return this._thumbs;
    },

    // Stable short file name for a cache key (two FNV-1a hashes → 16 hex)
    hash(key) {
        let a = 0x811c9dc5, b = 0x01000193 ^ key.length;
        for (let i = 0; i < key.length; i++) {
            const c = key.charCodeAt(i);
            a = Math.imul(a ^ c, 0x01000193) >>> 0;
            b = Math.imul(b ^ c, 0x5bd1e995) >>> 0;
        }
        return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
    },

    // ---- thumbnails ----

    async getThumb(app, key) {
        this.sync(app);
        if (!this.enabled(app)) return null;
        try {
            const dir = await this.thumbsDir(app, false);
            if (!dir) return null;
            const file = await (await dir.getFileHandle(this.hash(key) + '.img')).getFile();
            // A copy: the File would become unreadable if the cache file
            // were ever rewritten
            return new Blob([await file.arrayBuffer()], { type: file.type || 'image/jpeg' });
        } catch (e) {
            return null; // not cached
        }
    },

    // Queued, one at a time, so a folder's worth of thumbnails being saved
    // never competes with what's on screen
    putThumb(app, key, blob) {
        this.sync(app);
        if (!this.enabled(app) || !blob) return;
        this._writes.push({ key, blob });
        this.pump(app);
    },

    pump(app) {
        while (this._writing < 1 && this._writes.length) {
            const job = this._writes.shift();
            this._writing++;
            (async () => {
                try {
                    const dir = await this.thumbsDir(app, true);
                    if (!dir) return;
                    const name = this.hash(job.key) + '.img';
                    try {
                        await dir.getFileHandle(name);
                        return; // already saved
                    } catch (e) { /* not yet */ }
                    const fh = await dir.getFileHandle(name, { create: true });
                    const w = await fh.createWritable();
                    await w.write(job.blob);
                    await w.close();
                } catch (e) { /* best-effort */ }
            })().finally(() => {
                this._writing--;
                this.pump(app);
            });
        }
    },

    async flush() {
        while ((this._writes && this._writes.length) || this._writing) await new Promise(r => setTimeout(r, 20));
    },

    // Remove cached thumbnails of photos that changed or are gone
    async prune(app, validKeys) {
        if (!this.enabled(app)) return 0;
        const keep = new Set([...validKeys].map(k => this.hash(k) + '.img'));
        const dir = await this.thumbsDir(app, false);
        if (!dir) return 0;
        const stale = [];
        try {
            for await (const e of dir.values()) if (e.kind === 'file' && !keep.has(e.name)) stale.push(e.name);
        } catch (e) { return 0; }
        for (const name of stale) {
            try { await dir.removeEntry(name); } catch (e) { /* in use elsewhere */ }
        }
        return stale.length;
    },

    // ---- duplicate-finder fingerprints ----

    async loadFingerprints(app) {
        this.sync(app);
        if (this._fpMap) return this._fpMap;
        this._fpMap = new Map();
        if (!this.enabled(app)) return this._fpMap;
        try {
            const root = await this.root(app, false);
            const cache = root && await root.getDirectoryHandle('cache');
            const file = cache && await (await cache.getFileHandle('fingerprints.json')).getFile();
            const data = JSON.parse(await file.text());
            if (data.version === this.FP_VERSION && data.grid === Dupes.GRID && data.q === Dupes.Q) {
                for (const [k, v] of Object.entries(data.entries || {})) this._fpMap.set(k, v);
            }
        } catch (e) { /* none yet */ }
        return this._fpMap;
    },

    async saveFingerprints(app, entries) {
        if (!this.enabled(app)) return;
        try {
            const root = await this.root(app, true);
            const cache = await root.getDirectoryHandle('cache', { create: true });
            const fh = await cache.getFileHandle('fingerprints.json', { create: true });
            const w = await fh.createWritable();
            await w.write(JSON.stringify({ version: this.FP_VERSION, grid: Dupes.GRID, q: Dupes.Q, entries: Object.fromEntries(entries) }));
            await w.close();
            this._fpMap = new Map(entries);
        } catch (e) { /* best-effort */ }
    },

    // ---- how much room .jeditor takes ----

    // → { bytes, trash: {n, bytes}, cache: {n, bytes}, originals: {n, bytes} }
    // or null when there's no .jeditor. Files are read for their size only.
    async usage(app) {
        const root = await this.root(app, false);
        if (!root) return null;
        await this.flush();
        return this.measure(root);
    },

    // The same for any order's folder (the stored orders list)
    async measure(root) {
        const out = { bytes: 0, trash: { n: 0, bytes: 0 }, cache: { n: 0, bytes: 0 }, originals: { n: 0, bytes: 0 }, other: { n: 0, bytes: 0 } };
        const walk = async (dir, bucket) => {
            const subs = [], files = [];
            for await (const e of dir.values()) (e.kind === 'directory' ? subs : files).push(e);
            for (let i = 0; i < files.length; i += 32) {
                const sizes = await Promise.all(files.slice(i, i + 32).map(e => e.getFile().then(f => f.size, () => 0)));
                for (const n of sizes) {
                    bucket.n++;
                    bucket.bytes += n;
                }
            }
            for (const d of subs) await walk(d, bucket);
        };
        try {
            for await (const e of root.values()) {
                const bucket = out[e.name] && e.kind === 'directory' ? out[e.name] : out.other;
                if (e.kind === 'directory') await walk(e, bucket);
                else {
                    bucket.n++;
                    bucket.bytes += await e.getFile().then(f => f.size, () => 0);
                }
            }
        } catch (e) { /* partial is fine */ }
        out.bytes = out.trash.bytes + out.cache.bytes + out.originals.bytes + out.other.bytes;
        return out;
    },

    // ---- jEditor's own folders never open as a project ----
    //
    // .jeditor (and everything in it), the old .jeditor-trash, and the
    // Windows app's "jEditor cache" folder, which can be chosen anywhere,
    // even inside a project: they hold flags, edits, paint and thumbnails,
    // not photos of yours. Dragged in, opened, picked from Recent or given
    // on the command line, they're refused, with the project they belong
    // to offered instead when it can be told. They're never listed in the
    // sidebar, the grid or the projects lists either (Watch.skipDir).

    CACHE_IN: 'jEditor cache', // (folder-move.js, src/Shell.cs)

    isDataName(name) {
        return name === this.DIR || name === this.LEGACY_TRASH || name === this.CACHE_IN || /^\.jeditor-/.test(name || '');
    },

    // A project's stored data (order.json, the app's storage) → its path
    async storedFor(dir) {
        try {
            const info = JSON.parse(await (await (await dir.getFileHandle('order.json')).getFile()).text());
            return info && typeof info.path === 'string' ? { name: info.name || info.path.split(/[\\/]/).filter(Boolean).pop(), path: info.path } : null;
        } catch (e) {
            return null;
        }
    },

    // → null, or { project: { name, path, handle } | null }: what it is part of
    async dataFolderOf(handle) {
        if (!handle || handle.kind !== 'directory') return null;
        const native = this.native();
        // The apps: by its path
        const path = native && typeof Recents !== 'undefined' ? await Recents.pathOf(handle) : null;
        if (path) {
            const parts = path.split(/[\\/]/);
            const at = parts.findIndex(p => this.isDataName(p));
            if (at > 0 && parts[at] !== this.CACHE_IN) {
                const proj = parts.slice(0, at).join(path.includes('\\') ? '\\' : '/');
                return { project: { name: parts[at - 1], path: /^[a-z]:$/i.test(proj) ? proj + '\\' : proj, handle: null } };
            }
            if (at >= 0) return { project: await this.storeProject(parts.slice(at + 1)[0], handle, at === parts.length - 1) };
            // The cache where it was at first, or chosen under another name
            // (never for long: an app that doesn't answer has no cache to compare)
            const cache = typeof native.cacheDir === 'function' ? await Recents.within_(native.cacheDir(), 2000, null) : null;
            const same = cache && cache.path && (Recents.pathKey(cache.path) || {}).key === (Recents.pathKey(path) || {}).key;
            const inside = same ? [] : cache && cache.path ? Recents.within(cache.path, path) : null;
            if (inside) return { project: inside.length ? await this.storeProject(inside[0], null, false) : null };
        } else if (this.isDataName(handle.name)) {
            // A browser: by its name, and the project it's in if one opened
            // before has it
            return { project: await this.recentHolding(handle) };
        }
        if (this.isDataName(handle.name)) return { project: null };
        // A project's stored data, copied out of the app's storage
        const stored = await this.storedFor(handle);
        if (stored) return { project: { ...stored, handle: null } };
        // Inside a .jeditor of a project opened before (a browser)
        if (!path) {
            const hit = await this.recentHolding(handle, true);
            if (hit) return { project: hit };
        }
        return null;
    },

    // The project a stored-data folder (by its name in the cache) is for
    async storeProject(key, handle, isRoot) {
        if (isRoot || !key) return null;
        const native = this.native();
        try {
            const all = await Recents.within_(native.dataDir(), 2000, null);
            if (!all) throw new Error('no storage');
            const dir = await all.getDirectoryHandle(key);
            const p = await this.storedFor(dir);
            return p ? { ...p, handle: null } : null;
        } catch (e) { /* not in the storage here */ }
        const p = handle ? await this.storedFor(handle) : null;
        return p ? { ...p, handle: null } : null;
    },

    // A browser: the project opened before that has this folder in its
    // .jeditor (inner: only when it's inside one, not the .jeditor itself)
    async recentHolding(handle, inner = false) {
        if (typeof Recents === 'undefined' || !Recents.supported()) return null;
        for (const rec of await Recents.list().catch(() => [])) {
            try {
                if (!rec.handle || typeof rec.handle.resolve !== 'function') continue;
                const parts = await rec.handle.resolve(handle);
                if (!parts || !parts.length) continue;
                const at = parts.findIndex(p => this.isDataName(p));
                if (at < 0 || (inner && at === parts.length - 1 && !this.isDataName(handle.name))) continue;
                if (at >= 0) return { name: rec.name, path: rec.path || null, handle: rec.handle, rel: parts.slice(0, at).join('/') };
            } catch (e) { /* not comparable */ }
        }
        return null;
    },

    // Opening `handle`: true when it's one of jEditor's own folders, and
    // was refused (the project it's for opened instead, if asked)
    async refuseData(app, handle) {
        let hit = null;
        try {
            hit = await this.dataFolderOf(handle);
        } catch (e) {
            console.warn('Couldn\'t tell whether a folder is jEditor\'s own', e);
        }
        if (!hit) return false;
        const p = hit.project;
        const message = `“${handle.name}” is where jEditor keeps ` + (p ? `the flags, edits and thumbnails of “${p.name}”` : 'a project\'s flags, edits and thumbnails') +
            ', not photos, so it doesn\'t open as a project.' + (p ? ' Open the project instead?' : ' Open the project folder it belongs to.');
        app.log(`Not opened: ${handle.name} is jEditor's own folder` + (p ? ` (for ${p.name})` : ''));
        if (!p || !(p.handle || (p.path && this.native() && typeof this.native().openPath === 'function'))) {
            await UI.alert({ title: 'jEditor\'s own folder', message });
            return true;
        }
        const yes = await UI.confirm({ title: 'jEditor\'s own folder', message, ok: `Open ${p.name}`, cancel: 'Cancel' });
        if (!yes) return true;
        if (p.handle) {
            try {
                if (typeof p.handle.queryPermission === 'function' && await p.handle.queryPermission({ mode: 'readwrite' }) !== 'granted' &&
                    await p.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') return true;
            } catch (e) { return true; }
            await app.openDirectory(p.handle);
        } else {
            const ok = await this.native().openPath(p.path).catch(() => false);
            if (!ok) app.showToast(`Couldn't open ${p.name}: it isn't where it was`, 4000);
        }
        return true;
    },

    // The apps' projects lists, without jEditor's own folders
    keepProjects(list) {
        return Array.isArray(list) ? list.filter(p => !this.isDataName(p && p.name)) : list;
    },

    // ---- a subfolder's own .jeditor ----
    //
    // Opening Smith Order/Ceremony on its own gives Ceremony a .jeditor.
    // When the whole order is opened later, that one is merged into the
    // order's and removed, so the order has one: its trash and Auto crop
    // originals move across (named after the subfolder, so nothing clashes),
    // its flags join the order's under the subfolder's path, and its cache
    // goes (it's rebuilt when needed). If anything can't be moved, that
    // .jeditor stays where it is.

    async absorbNested(app, nested) {
        const dir = app.dirHandle;
        // The project's own edits and flags first: theirs join them, and if
        // those couldn't be read, these wait where they are for next time
        if (Edits.loaded) await Edits.loaded;
        if (app.dirHandle !== dir || Edits._unread || Flags._unread) return;
        // One of theirs, null if it isn't there. Not readable or damaged it
        // throws, and that .jeditor stays (nothing's moved yet)
        const theirs = async (h, name) => {
            const got = await this.readText(h, name);
            return got && got.text ? JSON.parse(got.text) : null;
        };
        let flags = 0, trashed = 0, merged = 0, kept = 0, edits = 0;
        for (const { path, parent, handles } of nested) {
            for (const h of handles) {
                if (app.dirHandle !== dir) return; // another folder opened meanwhile
                try {
                    let ok = true;
                    if (h.name === this.LEGACY_TRASH) {
                        const r = await this.moveAll(app, h, 'trash', path);
                        trashed += r.moved;
                        ok = r.ok;
                    } else {
                        const theirFlags = await theirs(h, Flags.FILE);
                        const theirEdits = await theirs(h, Edits.FILE);
                        flags += Flags.mergeFrom(path, (theirFlags && theirFlags.flags) || {});
                        for (const sub of ['trash', 'originals', Paint.DIR]) {
                            let from;
                            try { from = await h.getDirectoryHandle(sub); } catch (e) { continue; }
                            const r = await this.moveAll(app, from, sub, path, { keep: sub === Paint.DIR });
                            if (sub === 'trash') trashed += r.moved;
                            ok = ok && r.ok;
                        }
                        await Notes.mergeFrom(path, h);
                        // Kept edits (crops, adjustments, paint: its layers moved first)
                        edits += Edits.mergeFrom(path, (theirEdits && theirEdits.edits) || {});
                    }
                    if (!ok) { kept++; continue; }
                    // (theirs written with the project's before they go)
                    await Edits.flush();
                    await Flags.save();
                    if (Edits._unread || Flags._unread) { kept++; continue; }
                    await parent.removeEntry(h.name, { recursive: true });
                    merged++;
                } catch (e) {
                    console.warn(`Couldn't merge ${path}/${h.name}:`, e);
                    kept++;
                }
            }
        }
        if (!merged && !kept) return;
        if (nested.every(n => n.path === '')) {
            // The order's own .jeditor, moved out into the app's storage
            if (merged) app.showToast(Host.say('Moved this order\'s .jeditor folder out of the order: its flags, edits, deleted photos and Auto crop originals are now kept by jEditor on {computer}'), 6000, null, null, { type: 'success' });
            if (kept) app.showToast('Couldn\'t move everything out of this project\'s .jeditor folder — it\'s left where it is', 5000);
            return;
        }
        const where = nested.length === 1 ? `“${nested[0].path.split('/').pop()}”` : `${nested.length} subfolders`;
        const what = [];
        if (flags) what.push(`${flags} flag${flags === 1 ? '' : 's'}`);
        if (edits) what.push(`${edits} edit${edits === 1 ? '' : 's'}`);
        if (trashed) what.push(`${trashed} deleted photo${trashed === 1 ? '' : 's'}`);
        if (merged) {
            // (a project inside, opened on its own in the apps: kept by the app, not in a .jeditor)
            const from = nested.every(n => n.stored) ? `what was kept for ${where}` : `the .jeditor folder in ${where}`;
            app.showToast(`Merged ${from} into this project's` + (what.length ? ` (${what.join(', ')})` : ''), 5000, null, null, { type: 'success' });
        }
        if (kept) app.showToast(`Couldn't merge ${kept} .jeditor folder${kept === 1 ? '' : 's'} inside this project — left where ${kept === 1 ? 'it is' : 'they are'}`, 5000);
    },

    // Move every file in `from` into .jeditor/<sub>, as "<subfolder> - name"
    // (keep: under its own name, one already there by that name being the
    // same file: paint layers, whose names are unique)
    async moveAll(app, from, sub, path, { keep = false } = {}) {
        const root = await this.root(app, true);
        if (!root) return { moved: 0, ok: false };
        const to = await root.getDirectoryHandle(sub, { create: true });
        const taken = new Set();
        for await (const e of to.values()) taken.add(e.name.toLowerCase());
        const prefix = path && !keep ? path.split('/').join(' - ') + ' - ' : ''; // '' = the order's own
        let moved = 0, ok = true;
        const entries = [];
        for await (const e of from.values()) entries.push(e);
        for (const e of entries) {
            if (e.kind !== 'file') { ok = false; continue; } // unexpected: leave it be
            let name = prefix + e.name;
            if (keep && taken.has(name.toLowerCase())) {
                await from.removeEntry(e.name).catch(() => { ok = false; });
                continue;
            }
            const dot = name.lastIndexOf('.');
            for (let n = 2; taken.has(name.toLowerCase()); n++) {
                name = dot > 0 ? `${prefix}${e.name.slice(0, e.name.lastIndexOf('.'))} (${n})${e.name.slice(e.name.lastIndexOf('.'))}` : `${prefix}${e.name} (${n})`;
            }
            try {
                let done = false;
                if (typeof e.move === 'function' && this.canMoveIn()) {
                    try { await e.move(to, name); done = true; } catch (err) { /* copy instead */ }
                }
                if (!done) {
                    const data = await e.getFile();
                    const nh = await to.getFileHandle(name, { create: true });
                    const w = await nh.createWritable();
                    await w.write(data);
                    await w.close();
                    await from.removeEntry(e.name);
                }
                taken.add(name.toLowerCase());
                moved++;
            } catch (err) {
                console.warn('Couldn\'t move', e.name, err);
                ok = false;
            }
        }
        return { moved, ok };
    },

    // ---- clean up ----

    // How many photos are in the trash (new and old location)
    async trashCount(app) {
        let n = 0;
        const count = async (dir) => {
            try { for await (const e of dir.values()) if (e.kind === 'file') n++; } catch (e) { /* none */ }
        };
        try { const root = await this.root(app, false); if (root) await count(await root.getDirectoryHandle('trash')); } catch (e) { /* none */ }
        try { await count(await app.dirHandle.getDirectoryHandle(this.LEGACY_TRASH)); } catch (e) { /* none */ }
        return n;
    },

    // Take a folder of ours away, all of it → whether it was there. One of
    // its files still being written (Home's pictures of the project are, a
    // little after it opens) locks it: that's waited for. It never just
    // stays with nothing said: flags, edits and notes were to go
    REMOVE_MS: 8000,
    async remove(dir, name) {
        const until = Date.now() + this.REMOVE_MS;
        for (;;) {
            try {
                await dir.removeEntry(name, { recursive: true });
                return true;
            } catch (e) {
                if (e.name === 'NotFoundError') return false;
                if (Date.now() > until) throw new Error('some of it is still in use. Try again in a moment');
                await new Promise(r => setTimeout(r, 100));
            }
        }
    },

    // Delete the order's data (trash, cache, flags, originals): its folder
    // in the app's storage, and any .jeditor or old .jeditor-trash in it
    async cleanUp(app) {
        await this.flush();
        let removed = false;
        if (this.native()) {
            const path = await this.orderPath(app);
            if (path) {
                if (await this.remove(await this.native().dataDir(), this.storeName(path))) removed = true;
            }
        }
        for (const name of [this.DIR, this.LEGACY_TRASH]) {
            if (await this.remove(app.dirHandle, name)) removed = true;
        }
        this.reset();
        this._rootFor = app.dirHandle;
        return removed;
    }
};
