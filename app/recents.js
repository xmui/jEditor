// Recent folders on the home page, as stacks of prints on a table (start.js).
//
// A folder handle can be kept in IndexedDB and used again later, so a
// recent folder reopens without the folder picker. Chrome may ask once
// more for permission to edit it ("Allow jEditor to edit files in…?")
// after a restart. Kept with each: the handle, the name, when it was
// opened, how many photos it had, and four small pictures (the grid's
// own thumbnails, made smaller) for its stack.
//
// A photo opened on its own in Adjust or Paint is kept too, as one print
// called Recent: only the last one, and shown only while it's the last
// thing opened.

const Recents = {
    MAX: 6,
    SHOWN: 4,       // on the table
    THUMBS: 4,      // pictures kept for a stack
    THUMB: 240,     // their size, at most, in pixels
    DB: 'jeditor-recents',

    el(id) { return document.getElementById(id); },

    // Folders can only be reopened where they can be picked
    supported() {
        return typeof window.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined';
    },

    db() {
        if (this._db !== undefined) return this._db;
        this._db = new Promise((resolve) => {
            try {
                const req = indexedDB.open(this.DB, 1);
                req.onupgradeneeded = () => req.result.createObjectStore('folders', { keyPath: 'id' });
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
        return this._db;
    },

    async tx(mode, fn) {
        const db = await this.db();
        if (!db) return null;
        return new Promise((resolve) => {
            try {
                const t = db.transaction('folders', mode);
                const result = fn(t.objectStore('folders'));
                t.oncomplete = () => resolve(result && 'result' in result ? result.result : true);
                t.onerror = t.onabort = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
    },

    // Change one that's in Recent, as it is now (fn: it → what to keep),
    // read and written in one go. One taken off meanwhile stays off: written
    // back from a copy read earlier, it returned. → whether it was there
    async update(id, fn) {
        return !!(await this.tx('readwrite', s => {
            const req = s.get(id);
            req.onsuccess = () => { if (req.result) s.put(fn(req.result)); };
            return req;
        }));
    },

    // Folders and the photo, newest first
    async all() {
        const all = await this.tx('readonly', s => s.getAll());
        return (all || []).sort((a, b) => b.openedAt - a.openedAt);
    },

    // Folders, newest first
    async list() {
        // (jEditor's own folders, if one got in before: never a project)
        return (await this.all()).filter(r => r.kind !== 'photo' && !FolderCache.isDataName(r.name));
    },

    // What lies on the table: the last folders, with the photo first if
    // it was the last thing opened
    async table() {
        const all = await this.all();
        const folders = this.shown(all.filter(r => r.kind !== 'photo' && !FolderCache.isDataName(r.name)));
        const first = all[0] && all[0].kind === 'photo' ? [all[0]] : [];
        return first.concat(folders).slice(0, this.SHOWN);
    },

    // Those shown in Recent and on Home: not one from a flash drive (a stick,
    // a card) unless that drive is ticked to show them (places.js flashOf).
    // Kept from it while it was ticked, they're hidden again, not forgotten.
    shown(list) {
        if (typeof Places === 'undefined' || !Host.has('flashDrives')) return list;
        return list.filter(r => {
            if (r.flash && !Places.flashShown(r.flash)) return false;
            const d = r.path ? Places.flashOf(r.path) : null;
            return !d || Places.flashShown(d.id);
        });
    },

    // A folder was opened: it goes to the top (once, however it was opened).
    // One at a time, so folders opened in quick succession keep their order.
    remember(handle) {
        this.saving = (this.saving || Promise.resolve()).then(() => this.save(handle)).catch(() => { });
        this.saving.then(() => this.keepThumbs(handle));
        return this.saving;
    },

    // A photo opened on its own (in Adjust or Paint): the one Recent print
    rememberPhoto(handle, mode) {
        this.saving = (this.saving || Promise.resolve()).then(() => this.savePhoto(handle, mode)).catch(() => { });
        this.saving.then(() => this.keepThumbs(null));
        return this.saving;
    },

    async savePhoto(handle, mode) {
        if (!this.supported() || !handle || handle.kind !== 'file') return;
        // From a flash drive, not ticked to be kept: not the Recent print
        const at = typeof Places !== 'undefined' && Host.has('flashDrives') ? await this.pathOf(handle) : null;
        const flash = at ? Places.flashOf(at) : null;
        if (flash && !Places.flashShown(flash.id)) return;
        const all = await this.all();
        const openedAt = Math.max(Date.now(), all.length ? all[0].openedAt + 1 : 0);
        const rec = { id: `photo-${openedAt}`, kind: 'photo', name: handle.name, handle, mode: mode || null, openedAt };
        await this.tx('readwrite', s => {
            all.filter(r => r.kind === 'photo').forEach(r => s.delete(r.id));
            s.put(rec);
        });
        this._last = rec.id;
        await this.render();
    },

    // The stack's pictures: the grid's thumbnails of the first photos,
    // made smaller. In the background, after the folder has opened, so
    // opening never waits for it. They're asked for first (not left to the
    // grid's background run, which on a network drive took longer than
    // this waited: no pictures were kept, and the stack stayed a ghost);
    // what's there after a few seconds is kept, and the rest when it comes.
    // In the apps they're kept on disk too (keepThumbsOnDisk), as Recent is.
    THUMBS_FIRST_MS: 4000,
    THUMBS_WAIT_MS: 60000,

    async keepThumbs(handle) {
        const app = this.app;
        if (!app || !this.supported()) return;
        const opened = app.dirHandle;
        // (none at the top, only in its folders: the first of those)
        const files = () => {
            const view = app.viewFiles ? app.viewFiles() : app.files || [];
            return (view.length ? view : app.files || []).slice(0, this.THUMBS);
        };
        const still = () => app.dirHandle === opened && (!handle || opened === handle);
        if (handle && opened !== handle) return;
        if (typeof app.ensureThumbnail === 'function') for (const f of files()) Promise.resolve(app.ensureThumbnail(f, { urgent: true })).catch(() => { });
        let kept = 0;
        const start = Date.now();
        for (;;) {
            if (!still()) return;
            // (not one of old pixels, turned or edited since: script.js remakes it)
            const ok = (f) => f.thumbnailUrl && !f._thumbStale;
            const ready = files().filter(ok).length;
            const all = ready === files().length;
            const late = Date.now() - start >= this.THUMBS_WAIT_MS;
            if (ready > kept && (all || late || Date.now() - start >= this.THUMBS_FIRST_MS)) {
                kept = await this.putThumbs(handle, files().filter(ok).map(f => f.thumbnailUrl), still) || kept;
            }
            if (all || late) return;
            await new Promise(r => setTimeout(r, 250));
        }
    },

    // Shrunk (their URLs taken now: another project opened meanwhile
    // takes them back) and kept on the folder's stack → how many
    async putThumbs(handle, urls, still = () => true) {
        const app = this.app;
        const thumbs = [];
        for (const url of urls) {
            if (!still()) return 0;
            // (a project being opened takes the URLs back before it's the open one)
            if (!(app.files || []).some(f => f.thumbnailUrl === url)) continue;
            const small = await this.shrink(url).catch(() => null);
            if (small) thumbs.push(small);
        }
        if (!thumbs.length || !still()) return 0;
        const count = (app.files || []).length;
        const rec = (await this.all()).find(r => handle ? r.kind !== 'photo' && r.handle === handle : r.kind === 'photo');
        let target = rec;
        if (!target && handle) {
            // (the same folder, opened by another handle)
            const path = await this.pathOf(handle);
            for (const r of await this.list()) {
                if (await this.sameFolder(r, handle, path)) { target = r; break; }
            }
        }
        if (!target) return 0;
        // (taken off Recent while its pictures were made: it stays off)
        if (!await this.update(target.id, r => ({ ...r, thumbs, count }))) return 0;
        if (target.path) await this.keepThumbsOnDisk(target.path, thumbs, 'store');
        await this.render();
        return thumbs.length;
    },

    // ---- The stacks' pictures on disk (the apps) ----
    //
    // In the project's own folder in jEditor's storage (cache/home/0.jpg…,
    // beside its thumbnails: folder-cache.js), so a stack whose pictures the
    // page's storage lost (or never had: Recent back from recent.json) gets
    // them back from there. Clear cache takes them with the rest of cache/.

    async homeDir(path, create) {
        const dir = await this.diskDir();
        if (!dir || !path) return null;
        try {
            // (the project's own folder there made only for the open one:
            // others' pictures never make one again, after Remove cache, say)
            const store = await dir.getDirectoryHandle(FolderCache.storeName(path), { create: create === 'store' });
            const cache = await store.getDirectoryHandle('cache', { create });
            return await cache.getDirectoryHandle('home', { create });
        } catch (e) {
            return null;
        }
    },

    // create: 'store' for the open project's (its folder there made if need be)
    async keepThumbsOnDisk(path, thumbs, create = true) {
        try {
            const dir = await this.homeDir(path, create);
            if (!dir) return;
            for (let i = 0; i < thumbs.length; i++) {
                const w = await (await dir.getFileHandle(`${i}.jpg`, { create: true })).createWritable();
                await w.write(thumbs[i]);
                await w.close();
            }
            for (let i = thumbs.length; i < this.THUMBS; i++) await dir.removeEntry(`${i}.jpg`).catch(() => { });
        } catch (e) {
            console.warn('Recent: couldn\'t keep the stack\'s pictures on disk', e);
        }
    },

    // → [Blob], in order ([] when there are none)
    async thumbsOnDisk(path) {
        const dir = await this.homeDir(path, false);
        const out = [];
        if (!dir) return out;
        for (let i = 0; i < this.THUMBS; i++) {
            try {
                const f = await (await dir.getFileHandle(`${i}.jpg`)).getFile();
                // (a copy: the File stops being readable if it's written again)
                out.push(new Blob([await f.arrayBuffer()], { type: 'image/jpeg' }));
            } catch (e) { break; }
        }
        return out;
    },

    // Stacks shown with no pictures: theirs from disk, if kept there (each
    // looked for once a session)
    async thumbsBack(recs) {
        this._lookedFor = this._lookedFor || new Set();
        let found = false;
        const app = this.app;
        for (const rec of recs) {
            if (this._lookedFor.has(rec.id)) continue;
            // (the open project's are kept as it's open: keepThumbs)
            if (app && app.dirHandle && (rec.handle === app.dirHandle || (rec.path && typeof Places !== 'undefined' && Places.current && Places.current() && Places.key(Places.current()) === Places.key(rec.path)))) continue;
            this._lookedFor.add(rec.id);
            let thumbs = rec.path ? await this.thumbsOnDisk(rec.path).catch(() => []) : [];
            let empty = false;
            // None kept anywhere (a project not opened since, its cache lost,
            // or left before its first photos' thumbnails were made): made
            // now from the folder itself, as the grid would, and kept
            if (!thumbs.length) {
                const made = await this.makeThumbs(rec).catch(() => null);
                if (made && made.offline) { (this._offline = this._offline || new Set()).add(rec.id); found = true; }
                thumbs = (made && made.thumbs) || [];
                empty = !!(made && made.empty);
                if (thumbs.length && rec.path) await this.keepThumbsOnDisk(rec.path, thumbs);
            }
            if (!thumbs.length && !empty) continue;
            const now = (await this.all()).find(r => r.id === rec.id);
            if (!now || (now.thumbs && now.thumbs.length)) continue;
            if (await this.update(rec.id, r => ({ ...r, thumbs, empty: !thumbs.length && empty }))) found = true;
        }
        if (found) await this.render();
    },

    // A stack's pictures from its folder, its project not open: the first
    // photos at its top, or, with none there, one level into its folders.
    // → { thumbs }, { empty } (no photos at all), { offline } (the folder
    // can't be reached: a drive not plugged in), or null (not allowed to
    // look, in a browser, till it's opened again)
    async makeThumbs(rec) {
        const app = this.app;
        const native = FolderCache.native();
        let dir = null;
        if (native && rec.path) {
            dir = await this.within_(Promise.resolve(native.folderHandle(rec.path)), 3000, null);
            if (!dir) return { offline: true };
        } else if (rec.handle) {
            const ok = typeof rec.handle.queryPermission !== 'function' || await rec.handle.queryPermission({ mode: 'read' }).catch(() => 'denied') === 'granted';
            if (!ok) return null;
            dir = rec.handle;
        }
        if (!dir) return null;
        const by = (a, b) => (app.NAME_ORDER ? app.NAME_ORDER.compare(a[0], b[0]) : a[0].localeCompare(b[0]));
        const list = async (d) => {
            const files = [], dirs = [];
            for await (const [n, h] of d.entries()) {
                if (n.startsWith('.')) continue;
                if (h.kind === 'file' && app.isImage(n)) files.push([n, h]);
                else if (h.kind === 'directory' && !FolderCache.isDataName(n) && !(typeof Watch !== 'undefined' && Watch.skipDir(n))) dirs.push([n, h]);
            }
            return { files: files.sort(by), dirs: dirs.sort(by) };
        };
        const top = await list(dir);
        const picks = top.files.slice(0, this.THUMBS).map(([n, h]) => ({ h, rel: n }));
        for (const [dn, dh] of top.dirs) {
            if (picks.length >= this.THUMBS) break;
            const inner = await list(dh).catch(() => ({ files: [] }));
            for (const [n, h] of inner.files) {
                if (picks.length >= this.THUMBS) break;
                picks.push({ h, rel: dn + '/' + n });
            }
        }
        if (!picks.length) return { empty: true };
        const thumbs = [];
        for (const p of picks) {
            const t = await this.thumbOf(p, rec.path).catch(() => null);
            if (t) thumbs.push(t);
        }
        return { thumbs };
    },

    // One photo's small picture: the apps' engine reads a RAW's or a
    // HEIC's (and a JPEG's, quickly); the rest are decoded here
    async thumbOf({ h, rel }, path) {
        const name = rel.split('/').pop();
        const special = (typeof Raw !== 'undefined' && Raw.is(name)) || /\.hei[cf]$/i.test(name);
        if (Host.has('engine') && path && (special || /\.jpe?g$/i.test(name))) {
            try {
                const r = await fetch(Host.get().engineThumb(path, rel, this.THUMB * 2));
                if (r.status === 200) return await this.shrinkBlob(await r.blob());
            } catch (e) { /* the page's own way */ }
        }
        const file = await h.getFile();
        if (typeof Codec !== 'undefined' && Codec.decoded(name)) {
            const b = await Codec.thumbnail(file, this.THUMB * 2, /\.(tiff?|jxl)$/i.test(name)).catch(() => null);
            if (b) return this.shrinkBlob(b);
        }
        if (special) return null; // (not readable here: the next photo's)
        return this.shrinkBlob(file);
    },

    // A thumbnail's URL → a small JPEG
    async shrink(url) {
        return this.shrinkBlob(await (await fetch(url)).blob());
    },

    async shrinkBlob(blob) {
        const bmp = await createImageBitmap(blob);
        try {
            const k = Math.min(1, this.THUMB / Math.max(bmp.width, bmp.height));
            const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
            const c = document.createElement('canvas');
            c.width = w;
            c.height = h;
            c.getContext('2d').drawImage(bmp, 0, 0, w, h);
            return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.82));
        } finally {
            bmp.close();
        }
    },

    // ---- Paths (the apps) ----
    //
    // In the apps a folder's path on disk is known (the app tells: bridge.js
    // folderPath), so a recent folder keeps it (rec.path) and folders are
    // told apart by their paths: no asking the files themselves, which on a
    // network drive (Z:, \\server\share) can take seconds or, in WebView2
    // 158, never answer at all (resolve and isSameEntry on Z:, the owner's
    // "can't open any previously opened project", 22 November).

    PATH_MS: 1500,

    // → its path, or null (the web, or the app can't tell in time)
    async pathOf(handle) {
        const native = typeof FolderCache !== 'undefined' && FolderCache.native();
        if (!native || typeof native.folderPath !== 'function' || !handle) return null;
        let timer = null;
        const late = new Promise(res => { timer = setTimeout(() => res(null), this.PATH_MS); });
        try {
            return await Promise.race([Promise.resolve(native.folderPath(handle)).catch(() => null), late]) || null;
        } finally {
            clearTimeout(timer);
        }
    },

    // A path to compare: Windows' any case, either slash, no trailing one
    // (but a drive's own: Z:\)
    pathKey(p) {
        if (typeof p !== 'string' || !p) return null;
        const win = /^[a-z]:|^[\\/]{2}/i.test(p);
        let k = win ? p.replace(/\//g, '\\').toLowerCase() : p;
        const sep = win ? '\\' : '/';
        while (k.length > 1 && k.endsWith(sep) && !(win && /^[a-z]:\\$/.test(k))) k = k.slice(0, -1);
        return { key: k, sep };
    },

    // Inside base (not base itself) → the folders between, else null
    within(base, path) {
        const b = this.pathKey(base), p = this.pathKey(path);
        if (!b || !p || b.sep !== p.sep || p.key === b.key) return null;
        const prefix = b.key.endsWith(b.sep) ? b.key : b.key + b.sep;
        if (!p.key.startsWith(prefix)) return null;
        // (the real names, as the path has them)
        return path.replace(/\//g, p.sep).slice(prefix.length).split(p.sep).filter(Boolean);
    },

    // The same folder: by path when both have one, else asked (never for
    // long: a folder that doesn't answer isn't this one)
    async sameFolder(rec, handle, path) {
        if (!rec) return false;
        if (rec.handle && rec.handle === handle) return true;
        const a = this.pathKey(rec.path), b = this.pathKey(path);
        if (a && b) return a.key === b.key;
        if (!rec.handle) return false; // (kept on disk only: by its path or not at all)
        // (a record kept before paths were: asked, if it's even the same name)
        if (rec.name !== handle.name) return false;
        let timer = null;
        const late = new Promise(res => { timer = setTimeout(() => res(false), this.PATH_MS); });
        try {
            return !!(await Promise.race([rec.handle.isSameEntry(handle).catch(() => false), late]));
        } finally {
            clearTimeout(timer);
        }
    },

    async save(handle) {
        if (!this.supported() || !handle || handle.kind !== 'directory') return;
        if (FolderCache.isDataName(handle.name)) return; // jEditor's own: never a project
        const list = await this.list();
        const path = await this.pathOf(handle);
        let same = null;
        for (const rec of list) {
            if (await this.sameFolder(rec, handle, path)) { same = rec; break; }
        }
        const openedAt = Math.max(Date.now(), list.length ? list[0].openedAt + 1 : 0);
        // The Photos library (an album, or all of it) is kept by its path
        // alone: its handle is the app's, made again when it's opened
        const library = typeof handle.photosLibrary === 'string';
        if (library && !path) return;
        // On a flash drive (a stick, a card): not kept, unless it's ticked to be
        const flash = typeof Places !== 'undefined' ? Places.flashOf(path) : null;
        if (flash && !Places.flashShown(flash.id)) return;
        const rec = { ...(same || {}), id: same ? same.id : `${openedAt}-${Math.random().toString(36).slice(2, 8)}`, name: handle.name, handle: library ? null : handle, ...(path ? { path } : {}), ...(flash ? { flash: flash.id } : {}), openedAt };
        const stale = list.filter(r => r !== same).slice(this.MAX - 1);
        await this.tx('readwrite', s => {
            s.put(rec);
            stale.forEach(r => s.delete(r.id));
        });
        await this.writeDisk();
        await this.render();
    },

    // The same folder under a new name (renamed in the sidebar: places.js),
    // where it was in the list
    async replace(id, handle) {
        if (!handle) return;
        const path = await this.pathOf(handle);
        if (!await this.update(id, r => ({ ...r, handle, name: handle.name, ...(path ? { path } : {}) }))) return;
        await this.writeDisk();
        await this.render();
    },

    async forget(id) {
        const rec = (await this.all()).find(r => r.id === id);
        // Opened just before, it may still be being added (save): taken off
        // again once that's done. In the same line, so opening it after
        // this keeps it
        if (rec && rec.kind !== 'photo') this.saving = (this.saving || Promise.resolve()).then(() => this.stayOff(rec)).catch(() => { });
        await this.tx('readwrite', s => s.delete(id));
        await this.writeDisk();
        this.render();
    },

    async stayOff(rec) {
        const back = [];
        for (const r of await this.list()) {
            if (r.id === rec.id || await this.sameFolder(r, rec.handle || { name: rec.name }, rec.path)) back.push(r.id);
        }
        if (!back.length) return;
        await this.tx('readwrite', s => back.forEach(id => s.delete(id)));
        await this.writeDisk();
        await this.render();
    },

    // ---- Kept on disk too (the apps) ----
    //
    // The folders in Recent are also kept in a file of the app's own, in
    // its storage on the computer (recent.json, beside each project's
    // folder there: bridge.js dataDir), with their paths. The page's own
    // storage (IndexedDB) can be cleared (Clear cache, a WebView2 update,
    // a reset of the browser's data); Recent comes back from the file, its
    // folders opened by their paths (open). The owner, 22 November:
    // "ideally we never want our users to have to re add their projects".
    // Before the file was kept, each project's folder there still had its
    // order.json (path, name, when it was opened: folder-cache.js), so a
    // Recent lost before then comes back from those, once.

    FILE: 'recent.json',
    DISK_MS: 4000,

    async diskDir() {
        const native = typeof FolderCache !== 'undefined' && FolderCache.native();
        if (!native || typeof native.dataDir !== 'function') return null;
        return this.within_(native.dataDir(), this.DISK_MS, null);
    },

    // Write what's in Recent now (folders with a path; never the photo).
    // One write at a time, each of the list as it is at its turn: two at
    // once, the older list could land last, with a project taken off in it
    writeDisk() {
        return this.diskTurn(() => this.writeList());
    },

    diskTurn(fn) {
        this.writing = (this.writing || Promise.resolve()).then(fn);
        return this.writing;
    },

    async writeList() {
        try {
            const dir = await this.diskDir();
            if (!dir) return;
            const folders = (await this.list()).filter(r => typeof r.path === 'string' && r.path)
                .map(r => ({ id: r.id, name: r.name, path: r.path, openedAt: r.openedAt, ...(r.count ? { count: r.count } : {}) }));
            const fh = await dir.getFileHandle(this.FILE, { create: true });
            const w = await fh.createWritable();
            await w.write(JSON.stringify({ version: 1, folders }));
            await w.close();
        } catch (e) {
            console.warn('Recent: couldn\'t keep the list on disk', e);
        }
    },

    // Reset jEditor (reset.js): Recent forgotten on disk too, or it would
    // come back from the file at the next start. Recent is then rebuilt from
    // nothing (an empty file, so not from the projects' order.json either)
    clearDisk() {
        return this.diskTurn(() => this.writeEmpty());
    },

    async writeEmpty() {
        try {
            const dir = await this.diskDir();
            if (!dir) return;
            const fh = await dir.getFileHandle(this.FILE, { create: true });
            const w = await fh.createWritable();
            await w.write(JSON.stringify({ version: 1, folders: [] }));
            await w.close();
        } catch (e) {
            console.warn('Recent: couldn\'t forget the list on disk', e);
        }
    },

    // → [{ id, name, path, openedAt, count? }], or null (no file yet)
    async readDisk(dir) {
        let text;
        try {
            text = await (await (await dir.getFileHandle(this.FILE)).getFile()).text();
        } catch (e) {
            return null;
        }
        try {
            const data = JSON.parse(text);
            return (Array.isArray(data && data.folders) ? data.folders : []).filter(f => f && typeof f.path === 'string' && f.path && typeof f.name === 'string');
        } catch (e) {
            return []; // (a broken file: nothing from it, and it's written again)
        }
    },

    // Each project's folder in the app's storage: its order.json
    async fromOrders(dir) {
        const out = [];
        try {
            for await (const [, h] of dir.entries()) {
                if (h.kind !== 'directory') continue;
                try {
                    const o = JSON.parse(await (await (await h.getFileHandle('order.json')).getFile()).text());
                    if (o && typeof o.path === 'string' && o.path) out.push({ name: typeof o.name === 'string' && o.name ? o.name : o.path.split(/[\\/]/).filter(Boolean).pop(), path: o.path, openedAt: Number(o.openedAt) || 0 });
                } catch (e) { /* not a project's folder */ }
                if (out.length >= 500) break;
            }
        } catch (e) { /* storage not readable */ }
        return out.sort((a, b) => b.openedAt - a.openedAt).slice(0, this.MAX);
    },

    // At start: what's on disk and not in Recent goes back in (by path, with
    // no handle: opened by its path). → how many came back
    async restore() {
        if (!this.supported()) return 0;
        const dir = await this.diskDir();
        if (!dir) return 0;
        let kept = await this.readDisk(dir);
        const first = kept === null;
        if (first) kept = await this.fromOrders(dir);
        const have = await this.list();
        const keys = new Set(have.map(r => (this.pathKey(r.path) || {}).key).filter(Boolean));
        const add = [];
        for (const f of kept) {
            const k = this.pathKey(f.path);
            if (!k || keys.has(k.key)) continue;
            keys.add(k.key);
            add.push({ id: typeof f.id === 'string' && f.id ? f.id : `disk-${Math.round(f.openedAt) || 0}-${Math.random().toString(36).slice(2, 8)}`, name: f.name, path: f.path, openedAt: Number(f.openedAt) || 0, ...(f.count ? { count: f.count } : {}) });
        }
        // (no more than Recent keeps)
        const room = Math.max(0, this.MAX - have.length);
        const back = add.sort((a, b) => b.openedAt - a.openedAt).slice(0, room);
        if (back.length) await this.tx('readwrite', s => back.forEach(r => s.put(r)));
        if (first || back.length) await this.writeDisk();
        if (back.length) this.note(`Recent: ${back.length} project${back.length === 1 ? '' : 's'} back from ${first ? 'their folders in jEditor\'s storage' : this.FILE}`);
        return back.length;
    },

    // Clear cache (folder-move.js): the stacks' pictures go, so they lie
    // on the table as ghost stacks until they're made again
    async clearThumbs() {
        for (const r of await this.all()) if (r.thumbs && r.thumbs.length) await this.update(r.id, now => ({ ...now, thumbs: [] }));
        await this.render();
    },

    // "Today", "Yesterday", "Monday", "Oct 3", "Oct 3, 2025"
    when(ts) {
        const d = new Date(ts), now = new Date();
        const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
        const days = Math.round((day(now) - day(d)) / 86400000);
        if (days <= 0) return 'Today';
        if (days === 1) return 'Yesterday';
        if (days < 7) return d.toLocaleDateString(undefined, { weekday: 'long' });
        const opts = { month: 'short', day: 'numeric' };
        if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
        return d.toLocaleDateString(undefined, opts);
    },

    // The apps: stacks whose folder isn't there now (a drive not plugged
    // in, a network share away) dimmed, their pictures still shown
    async markOffline(list, ul) {
        const native = FolderCache.native();
        const recs = list.filter(r => r.kind !== 'photo' && r.path);
        if (!native || typeof native.exists !== 'function' || !recs.length) return;
        const there = await this.within_(Promise.resolve(native.exists(recs.map(r => r.path))), 3000, null);
        if (!Array.isArray(there)) return;
        recs.forEach((r, i) => {
            const li = ul.querySelector(`li[data-id="${CSS.escape(r.id)}"]`);
            if (li) li.classList.toggle('offline', !there[i] || (this._offline && this._offline.has(r.id)));
        });
    },

    async render() {
        const box = this.el('recents');
        if (!box) return;
        const list = this.supported() ? await this.table() : [];
        const ul = this.el('recent-list');
        for (const url of this._urls || []) URL.revokeObjectURL(url);
        this._urls = [];
        ul.innerHTML = '';
        list.forEach(rec => {
            const photo = rec.kind === 'photo';
            const li = document.createElement('li');
            li.className = photo ? 'single' : 'stack';
            li.dataset.id = rec.id;
            const open = document.createElement('button');
            open.className = 'recent-open';
            open.title = `Open ${rec.name}`;
            // The prints: the top one last (drawn over the others)
            const pile = document.createElement('span');
            pile.className = 'recent-pile';
            pile.setAttribute('aria-hidden', 'true');
            const thumbs = (rec.thumbs || []).slice(0, photo ? 1 : this.THUMBS);
            if (thumbs.length) {
                for (let i = thumbs.length - 1; i >= 0; i--) {
                    const print = document.createElement('span');
                    print.className = 'recent-print';
                    const img = document.createElement('img');
                    const url = URL.createObjectURL(thumbs[i]);
                    this._urls.push(url);
                    img.src = url;
                    img.alt = '';
                    img.decoding = 'async';
                    print.appendChild(img);
                    pile.appendChild(print);
                }
            } else if (rec.empty && !photo) {
                // An empty folder: a plain folder picture, never a blank
                li.classList.add('ghosted', 'empty-folder');
                const print = document.createElement('span');
                print.className = 'recent-print ghost folder';
                print.innerHTML = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/></svg>';
                pile.appendChild(print);
            } else {
                // No pictures kept (not made yet, or the cache was cleared):
                // ghost prints, a stack like any other; the name is under it
                li.classList.add('ghosted');
                for (let i = 0; i < (photo ? 1 : 3); i++) {
                    const print = document.createElement('span');
                    print.className = 'recent-print ghost';
                    pile.appendChild(print);
                }
            }
            const label = document.createElement('span');
            label.className = 'recent-label';
            const name = document.createElement('span');
            name.className = 'recent-name';
            name.textContent = photo ? 'Recent' : rec.name;
            const when = document.createElement('span');
            when.className = 'recent-when';
            when.textContent = this.when(rec.openedAt);
            const meta = photo ? rec.name : rec.count ? `${rec.count.toLocaleString()} photo${rec.count === 1 ? '' : 's'}` : '';
            // "Yesterday · 214 photos", "Lighthouse.jpg · Today"
            const sub = document.createElement('span');
            sub.className = 'recent-sub';
            if (meta) {
                const m = document.createElement('span');
                m.className = 'recent-meta';
                m.textContent = meta;
                if (photo) sub.append(m, ' · ', when);
                else sub.append(when, ' · ', m);
            } else sub.append(when);
            label.append(name, sub);
            open.append(pile, label);
            open.addEventListener('click', () => this.open(rec));
            const remove = document.createElement('button');
            remove.className = 'recent-remove';
            remove.title = photo ? 'Take it off the table (the photo isn\'t touched)' : 'Take it off the table (the folder isn\'t touched)';
            remove.setAttribute('aria-label', `Remove ${rec.name} from Recent`);
            remove.textContent = '×';
            remove.addEventListener('click', () => this.forget(rec.id));
            li.append(open, remove);
            ul.appendChild(li);
        });
        box.classList.toggle('hidden', !list.length);
        const empty = this.el('home-empty');
        if (empty) empty.classList.toggle('hidden', !!list.length);
        // Ghost stacks get their pictures: kept on disk (the apps), else
        // made from the folder; a folder that can't be reached (a drive not
        // plugged in) shows what it had, dimmed
        const bare = list.filter(r => r.kind !== 'photo' && !r.empty && !(r.thumbs && r.thumbs.length));
        if (bare.length) this.thumbsBack(bare).catch(() => { });
        this.markOffline(list, ul).catch(() => { });
    },

    // A step, in the apps' log (and the debug log): a click that goes
    // nowhere shows where it stopped
    note(text) {
        if (this.app && this.app.log) this.app.log(text);
        try {
            const n = typeof FolderCache !== 'undefined' && FolderCache.native();
            if (n && typeof n.log === 'function') n.log('info', text);
        } catch (e) { /* the debug log has it */ }
    },

    // A promise, or `fallback` after ms (a network drive that never answers)
    within_(promise, ms, fallback) {
        let timer = null;
        const late = new Promise(res => { timer = setTimeout(() => res(fallback), ms); });
        return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
    },

    async open(rec) {
        const app = this.app;
        this.note(`Recent: ${rec && rec.name} clicked${app && app.isLoading ? ' (another folder is still opening)' : ''}`);
        if (!app || app.isLoading) return;
        const h = rec.handle;
        // The apps: opened by its path, as Open folder does (a fresh handle
        // from the app), never through the one kept here. On a network drive
        // (Z:, \\server\share) in WebView2 158 the kept one's permission
        // and listing never answered: the click did nothing (the owner's
        // beta 154, 22 November)
        // The Photos library (an album, or all of it): opened as the sidebar
        // opens it, asking macOS first; it isn't a folder to open by its path
        if (rec.path && typeof Places !== 'undefined' && Places.isLibrary(rec.path)) {
            if (typeof Modes !== 'undefined') Modes.next = 'photos';
            await Places.open(rec.path);
            return;
        }
        const native = typeof FolderCache !== 'undefined' && FolderCache.native();
        if (rec.kind !== 'photo' && native && typeof native.openPath === 'function') {
            let path = rec.path || null;
            // Kept before paths were: the one folder the app has seen by
            // this name (asking the folder itself is what never answered)
            if (!path && typeof native.pathsNamed === 'function') {
                const seen = await this.within_(native.pathsNamed(rec.name), 3000, []);
                if (Array.isArray(seen) && seen.length === 1) path = seen[0];
                else this.note(`Recent: ${Array.isArray(seen) ? seen.length : 0} folders named ${rec.name} seen`);
            }
            if (path) {
                // Kept with its path from now on (so Recent knows it again)
                if (!rec.path) await this.update(rec.id, r => ({ ...r, path }));
                if (typeof Modes !== 'undefined') Modes.next = 'photos';
                const ok = await this.within_(native.openPath(path), 15000, 'late');
                // (a big folder still opening, where the app waits for it: fine)
                if (ok === 'late' && (app.isLoading || app.dirHandle)) return;
                this.note(`Recent: ${path} ${ok === true ? 'opening' : ok === 'late' ? 'didn\'t answer in 15 s' : 'not found'}`);
                if (ok === true) return;
                app.showToast(ok === 'late' ? `“${rec.name}” isn't answering: is its drive connected?`
                    : `Couldn't find “${rec.name}” — it may have been moved, renamed or deleted, or its drive isn't connected`, 6000, null,
                    ok === 'late' ? null : { label: 'Remove', run: () => this.forget(rec.id) });
                return;
            }
            this.note(`Recent: no path for ${rec.name}; opening it as kept`);
        }
        if (!h) {
            app.showToast(`Couldn't open “${rec.name}” here`, 4000, null, { label: 'Remove', run: () => this.forget(rec.id) });
            return;
        }
        try {
            // Asked within the click, while Chrome still allows a prompt
            if (typeof h.queryPermission === 'function' && await h.queryPermission({ mode: 'readwrite' }) !== 'granted' &&
                await h.requestPermission({ mode: 'readwrite' }) !== 'granted') {
                app.showToast(`jEditor needs permission to open ${rec.name}`, 4000);
                return;
            }
            // Still there? (moved, renamed or deleted since; a drive that
            // doesn't answer counts as not there)
            const there = rec.kind === 'photo' ? h.getFile()
                : (async () => { for await (const entry of h.values()) if (entry) break; })();
            if (await this.within_(there.then(() => true), 10000, 'late') === 'late') throw new Error('no answer in 10 s');
        } catch (e) {
            console.warn('Recent folder unavailable:', e);
            app.showToast(`Couldn't find “${rec.name}” — it may have been moved, renamed or deleted`, 5000, null,
                { label: 'Remove', run: () => this.forget(rec.id) });
            return;
        }
        // Straight to the grid, whatever mode it was left in
        if (typeof Modes !== 'undefined') Modes.next = 'photos';
        if (rec.kind === 'photo') await app.openFileHandles([h]);
        else await app.openDirectory(h);
    },

    // ---- A folder inside an order opened before ----
    //
    // A browser can't look up from a folder to the one it's in, so a
    // subfolder of an order can't tell it's part of one. But the orders
    // here can tell whether a folder is inside them (resolve), so opening
    // Smith Order/Ceremony after Smith Order offers to open the order at
    // Ceremony instead: one .jeditor (trash, cache, flags) for the whole
    // order, rather than a second one inside Ceremony.

    // → { rec, path } or null. The closest order that already has a
    // .jeditor, else the outermost one.
    CONTAINING_MS: 4000,

    async containing(handle) {
        if (!this.supported() || !handle || handle.kind !== 'directory') return null;
        const hits = [];
        // The apps: by path, never asking the folders (see pathOf)
        if (FolderCache.native()) {
            const path = await this.pathOf(handle);
            if (!path) return null;
            for (const rec of await this.list()) {
                const parts = rec.handle ? this.within(rec.path, path) : null;
                if (parts && parts.length) hits.push({ rec, path: parts.join('/') });
            }
            if (!hits.length) return null;
            hits.sort((a, b) => a.path.split('/').length - b.path.split('/').length);
            return hits[0];
        }
        for (const rec of await this.list()) {
            try {
                if (!rec.handle || typeof rec.handle.resolve !== 'function') continue;
                const parts = await rec.handle.resolve(handle);
                if (parts && parts.length) hits.push({ rec, path: parts.join('/') });
            } catch (e) { /* not comparable */ }
        }
        if (!hits.length) return null;
        hits.sort((a, b) => a.path.split('/').length - b.path.split('/').length);
        // The Windows app keeps no .jeditor in the folders: the closest project
        if (FolderCache.native()) return hits[0];
        for (const hit of hits) {
            try {
                await hit.rec.handle.getDirectoryHandle(FolderCache.DIR);
                return hit;
            } catch (e) { /* none there, or no access yet */ }
        }
        return hits[hits.length - 1];
    },

    // ---- Projects inside a folder being opened ----
    //
    // Opening Smith Order when Smith Order/Ceremony was opened as a project
    // of its own: two projects would keep flags and edits for the same
    // photos. So it asks: open Ceremony, or open Smith Order as one project,
    // taking Ceremony's flags, edits, trash and paint into it (absorbNested;
    // in the apps from the app's storage, where Ceremony's are kept) and
    // Ceremony off Recent. → [{ name, rel, rec, store }]
    async inside(handle) {
        if (!this.supported() || !handle || handle.kind !== 'directory') return [];
        const found = new Map();
        const native = FolderCache.native();
        const path = native ? await this.pathOf(handle) : null;
        for (const rec of await this.list().catch(() => [])) {
            let parts = null;
            if (path && rec.path) parts = this.within(path, rec.path);
            else if (!native && rec.handle && typeof handle.resolve === 'function') {
                try { parts = await handle.resolve(rec.handle); } catch (e) { parts = null; }
            }
            if (parts && parts.length && !parts.some(p => FolderCache.isDataName(p))) {
                const rel = parts.join('/');
                found.set(rel, { name: rec.name, rel, rec, path: rec.path || null, store: null });
            }
        }
        // The apps: what's kept for projects inside it, opened or not lately
        if (path && native && typeof native.dataDir === 'function') {
            try {
                const all = await this.within_(native.dataDir(), 2000, null);
                if (!all) throw new Error('no storage');
                for await (const [key, h] of all.entries()) {
                    if (h.kind !== 'directory') continue;
                    const info = await FolderCache.storedFor(h);
                    const parts = info && this.within(path, info.path);
                    if (!parts || !parts.length) continue;
                    const rel = parts.join('/');
                    const hit = found.get(rel) || { name: info.name, rel, rec: null, path: info.path };
                    hit.store = h;
                    found.set(rel, hit);
                }
            } catch (e) { /* nothing kept to look through */ }
        }
        return [...found.values()].sort((a, b) => a.rel.localeCompare(b.rel));
    },

    // Ask about them; → 'whole' (open it as one project, taking them in),
    // 'inner' (opened the inner one instead) or null (nothing opened)
    async offerInside(handle, inner) {
        const first = inner[0];
        const more = inner.length - 1;
        const answer = await UI.choose({
            title: 'A project inside this one',
            message: `“${handle.name}” has “${first.rel.split('/').join(' / ')}” in it, which is a project of its own` +
                (more ? `, and ${more} more` : '') + '. Open it, or open the whole folder as one project? ' +
                'Then its flags and edits join the whole folder\'s, so the photos are kept in one project, not two.',
            ok: `Open ${handle.name} as one project`,
            alt: `Open ${first.name}`,
            cancel: 'Cancel'
        });
        if (answer === 'ok') return 'whole';
        if (answer !== 'alt') return null;
        const native = FolderCache.native();
        if (first.path && native && typeof native.openPath === 'function') {
            if (!await native.openPath(first.path).catch(() => false)) this.app.showToast(`Couldn't open ${first.name}`, 4000);
            return 'inner';
        }
        const h = first.rec && first.rec.handle;
        if (!h) return null;
        try {
            if (typeof h.queryPermission === 'function' && await h.queryPermission({ mode: 'readwrite' }) !== 'granted' &&
                await h.requestPermission({ mode: 'readwrite' }) !== 'granted') return null;
        } catch (e) { return null; }
        await this.app.openDirectory(h);
        return 'inner';
    },

    // Ask; → { handle, path } to open the order at the folder, 'cancel'
    // (nothing opens: never a second project for the same photos), or null
    // when it isn't inside one
    async offerOrder(handle) {
        // Looking through what was opened before never holds an open up: if
        // it fails (something kept by an older jEditor it can't read) or
        // takes more than a few seconds, the folder opens on its own
        let timer = null;
        const late = new Promise(res => { timer = setTimeout(() => res('late'), this.CONTAINING_MS); });
        const hit = await Promise.race([this.containing(handle).catch((e) => {
            console.warn('Recents: couldn\'t look for the project a folder is in', e);
            return null;
        }), late]);
        clearTimeout(timer);
        if (hit === 'late') {
            console.warn('Recents: looking for the project a folder is in took too long; opening just the folder');
            return null;
        }
        if (!hit) return null;
        const label = hit.path.split('/').join(' / ');
        this.el('op-text').textContent = `“${handle.name}” is inside the project “${hit.rec.name}”, so it opens as part of it, at ${label}: ` +
            'its photos\' flags and edits are kept by one project, not two. ' +
            `(To make “${handle.name}” a project of its own, take “${hit.rec.name}” off Recent first.)`;
        this.el('op-order').textContent = `Open ${hit.rec.name} at ${handle.name}`;
        const panel = this.el('order-prompt');
        panel.classList.remove('hidden');
        this.el('op-order').focus();
        const yes = await new Promise((resolve) => { this._orderResolve = resolve; });
        if (!yes) return 'cancel';
        const h = hit.rec.handle;
        try {
            // Still inside the click on "Open the order", so Chrome may ask
            if (typeof h.queryPermission === 'function' && await h.queryPermission({ mode: 'readwrite' }) !== 'granted' &&
                await h.requestPermission({ mode: 'readwrite' }) !== 'granted') {
                this.app.showToast(`No permission to open ${hit.rec.name}`, 4000);
                return 'cancel';
            }
        } catch (e) {
            this.app.showToast(`Couldn't open ${hit.rec.name}`, 4000);
            return 'cancel';
        }
        return { handle: h, path: hit.path };
    },

    initPrompt() {
        const panel = this.el('order-prompt');
        if (!panel) return;
        const done = (yes) => {
            panel.classList.add('hidden');
            const r = this._orderResolve;
            this._orderResolve = null;
            if (r) r(yes);
        };
        this.el('op-order').addEventListener('click', () => done(true));
        this.el('op-folder').addEventListener('click', () => done(false));
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) done(false); });
        panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); done(false); }
            e.stopPropagation();
        });
    },

    isPromptOpen() {
        const panel = this.el('order-prompt');
        return !!panel && !panel.classList.contains('hidden');
    },

    init(app) {
        this.app = app;
        this.initPrompt();
        this.render();
        // (the apps: what the page's storage lost, back from disk)
        this.restored = this.restore().then(n => { if (n) this.render(); return n; }).catch(() => 0);
    }
};
