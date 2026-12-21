// Folders: collating an order into labelled folders. Navigating them,
// moving and copying photos between them, and making, renaming and
// deleting folders.
//
// The grid shows one scope at a time:
//   null     All photos, whatever folder they're in (the default)
//   ''       the photos directly in the opened folder
//   'A/B'    the photos directly in subfolder A/B
// Single view and the film strip page through the same photos.
//
// Every folder found while scanning is kept in `map` (empty ones too), so
// the rail can show the whole tree. Photos are moved with
// FileSystemHandle.move() — a rename on disk, instant even for big scans —
// or copied and the original removed where moving isn't supported. Name
// clashes are asked about before anything is touched, so a canceled move
// changes nothing. A move, its replaced photos (to .jeditor/trash) and any
// folder made for it are undone together with one Ctrl+Z.

const Folders = {
    scope: null,
    lastScope: '',
    map: new Map(), // path → { handle } ('' is the opened folder)
    opened: new Set(), // folders opened out in the tree; the rest are folded (the owner: folded to start with)
    lastDest: null,
    dragging: null,
    CONCURRENCY: 4,
    DRAG_TYPE: 'application/x-jeditor-photos',

    el(id) { return document.getElementById(id); },

    init(app) {
        if (this._inited) return;
        this._inited = true;
        this.app = app;
        this.initRail();
        this.initBar();
        this.initPicker();
        this.initClash();
        this.initPrompt();
        this.initDrag();
        // The folder pill gives way to the center pill as its name changes
        const center = document.querySelector('.file-info');
        if (center && typeof ResizeObserver === 'function') new ResizeObserver(() => this.fitBar()).observe(center);
        window.addEventListener('resize', () => this.fitBar());
        // Narrow enough that the sidebar would cover the photo, or wide again
        if (window.matchMedia) {
            const narrow = matchMedia('(max-width: 767px)');
            const again = () => { if (this.app && this.app.viewMode === 'single') this.render(); };
            if (narrow.addEventListener) narrow.addEventListener('change', again);
        }
    },

    // A new folder was opened: forget the old one's folders
    reset() {
        this.map = new Map();
        this.scope = null;
        this.lastScope = '';
        this.opened = new Set();
        this.lastDest = null;
    },

    // ---- Paths ----

    dirOf(f) {
        const r = f.relPath || f.name;
        const i = r.lastIndexOf('/');
        return i === -1 ? '' : r.slice(0, i);
    },
    parentOf(p) {
        const i = p.lastIndexOf('/');
        return i === -1 ? '' : p.slice(0, i);
    },
    baseName(p) {
        return p.slice(p.lastIndexOf('/') + 1);
    },
    join(a, b) {
        return a ? `${a}/${b}` : b;
    },
    // Is folder p (or a photo's folder) inside folder `root`, or root itself?
    within(p, root) {
        return root === '' || p === root || p.startsWith(root + '/');
    },
    rootName() {
        return (this.app.dirHandle && this.app.dirHandle.name) || 'Folder';
    },
    // Display name: the folder's own name, or the order's for the root
    nameOf(p) {
        return p ? this.baseName(p) : this.rootName();
    },
    // Display path: "Wedding / Ceremony"
    label(p) {
        return p ? p.split('/').join(' / ') : this.rootName();
    },

    register(path, handle = null) {
        const rec = this.map.get(path);
        if (rec) {
            if (handle) rec.handle = handle;
        } else {
            this.map.set(path, { handle });
        }
        if (path) {
            const parent = this.parentOf(path);
            if (!this.map.has(parent)) this.register(parent);
        }
    },

    // The folder with this path, matched ignoring case (as on Windows and
    // macOS). Returns its path as known, or null.
    find(path) {
        const want = path.toLowerCase();
        for (const k of this.map.keys()) if (k.toLowerCase() === want) return k;
        return null;
    },

    children(path) {
        const out = [];
        for (const k of this.map.keys()) {
            if (k !== '' && k !== path && this.parentOf(k) === path) out.push(k);
        }
        return out.sort((a, b) => this.app.NAME_ORDER.compare(this.baseName(a), this.baseName(b)));
    },

    // Folders in tree order (depth-first, by name)
    ordered() {
        const out = [];
        const walk = (p) => {
            out.push(p);
            this.children(p).forEach(walk);
        };
        if (this.map.has('')) walk('');
        return out;
    },

    // Bytes of the photos directly in each folder
    sizes() {
        const c = new Map();
        for (const f of this.app.files) {
            const d = this.dirOf(f);
            c.set(d, (c.get(d) || 0) + (f.size || 0));
        }
        return c;
    },

    // Photos directly in each folder
    counts() {
        const c = new Map();
        for (const f of this.app.files) {
            const d = this.dirOf(f);
            c.set(d, (c.get(d) || 0) + 1);
        }
        return c;
    },

    // Folders only work on a folder opened with read/write access
    enabled() {
        return !!this.app.dirHandle;
    },

    hasSubfolders() {
        return this.map.size > 1;
    },

    canEdit() {
        if (!this.app.ensureWritable({ files: true })) return false;
        if (!this.app.dirHandle) {
            this.app.showToast('Folders need a folder opened with Open folder');
            return false;
        }
        return true;
    },

    // The photos the grid, film strip and arrow keys go through
    // (narrowed further by a flag filter or search, see flags.js)
    viewFiles() {
        if (Dupes.inGrid) return Dupes.gridFiles();
        const files = this.app.files;
        if (this.scope === null || !this.enabled()) return Flags.narrow(files);
        return Flags.narrow(files.filter(f => this.dirOf(f) === this.scope));
    },

    inView(file) {
        if (Dupes.inGrid) return !!file && Dupes.inGridView(file);
        return !!file && (this.scope === null || !this.enabled() || this.dirOf(file) === this.scope) &&
            (!Flags.active() || Flags.passes(file));
    },

    // ---- Scope ----

    setScope(path) {
        const app = this.app;
        if (path !== null && !this.map.has(path)) path = '';
        if (path !== null) {
            this.lastScope = path;
            // Opening a folder unfolds the tree down to it
            for (let p = this.parentOf(path); p; p = this.parentOf(p)) this.opened.add(p);
        }
        const changed = path !== this.scope;
        this.scope = path;
        app._infoTarget = null;
        app.selection.clear();
        const view = this.viewFiles();
        if (!this.inView(app.currentFile) && view.length) app.currentFile = view[0];
        app.renderThumbnails();
        app.renderGrid({ sync: true });
        if (changed) app.elements.gridView.scrollTop = 0;
        if (view.length) {
            app.setCurrent(app.currentFile);
        } else {
            this.showEmptyHeader();
        }
        if (app.viewMode === 'grid' && view.length && app.currentFile) app.selection.add(app.currentFile);
        app.updateSelectionUI();
        if (app.viewMode === 'single' && changed) {
            if (view.length) app.loadFile(app.currentFile);
            else app.setView('grid');
        }
    },

    showEmptyHeader() {
        const app = this.app;
        app.elements.fileName.textContent = this.nameOf(this.scope);
        app.elements.fileCount.textContent = 'No photos';
    },

    // ---- Layout: rail, top bar, folder tiles, folder chips ----

    // The single view keeps the sidebar: in jEditor's own look (a theme lays
    // out its own), on a window wide enough for it and the photo
    besideSingle() {
        return !document.documentElement.dataset.skin && !(window.matchMedia && matchMedia('(max-width: 767px)').matches);
    },

    // Adjust and Paint start with it folded away, so the photo gets the
    // room (2.0, audit C1); Ctrl+B there opens it, and each mode remembers
    // its own (uiPrefs.railIn). Photos keeps folderRail
    railOpen() {
        // Full screen: stepped aside for now (script.js: syncFullscreen)
        if (this.aside) return false;
        const p = this.app.uiPrefs || {};
        const mode = typeof Modes !== 'undefined' && Modes.current ? Modes.current() : 'photos';
        if (mode !== 'photos') return !!(p.railIn && p.railIn[mode]);
        const pref = p.folderRail;
        return typeof pref === 'boolean' ? pref : this.hasSubfolders();
    },

    toggleRail() {
        this.setRail(!this.railOpen());
    },

    // Shown or hidden, and remembered: by Ctrl+B, the button, or its edge
    // dragged in until it snaps hidden (script.js: SIDE_HIDES)
    setRail(on) {
        // Brought back in full screen (Ctrl+B, the button): as it was
        if (this.aside) {
            this.aside = false;
            if (on === this.railOpen()) {
                this.render();
                if (on) this.app.slideSide(this.el('folder-rail'), true);
                return;
            }
        }
        if (on === this.railOpen()) return;
        const mode = typeof Modes !== 'undefined' && Modes.current ? Modes.current() : 'photos';
        if (mode !== 'photos') this.app.uiPrefs.railIn = { ...(this.app.uiPrefs.railIn || {}), [mode]: on };
        else this.app.uiPrefs.folderRail = on;
        this.app.saveUiPrefs();
        const was = !this.el('folder-rail').classList.contains('hidden');
        this.render();
        const now = !this.el('folder-rail').classList.contains('hidden');
        if (was !== now) this.app.slideSide(this.el('folder-rail'), now);
    },

    render() {
        if (!this.app) return;
        const ui = this.app.elements.mainInterface;
        const on = this.enabled() && this.app.viewMode === 'grid';
        // The sidebar stays open in the single view too, the photo beside it
        // (jEditor's own look, docked: style.css), where there's room for both
        const beside = !on && this.enabled() && this.app.viewMode === 'single' && this.besideSingle();
        const rail = (on || beside) && this.railOpen();
        ui.classList.toggle('folders-on', on);
        ui.classList.toggle('rail-open', rail);
        this.el('folder-bar').classList.toggle('hidden', !on);
        this.el('folder-rail').classList.toggle('hidden', !rail);
        // Hidden where it would show: the line at the window's edge that
        // drags it back out (script.js: initSidebarResize)
        // (Adjust and Paint have their own, over them)
        for (const e of document.querySelectorAll('.side-edge[data-side="rail"]')) e.classList.toggle('hidden', !(on || beside) || rail);
        // What this window shows, for the others' Move to: in any view, not
        // just the grid's (a project left in single view was missing there)
        if (typeof Windows !== 'undefined') Windows.publish();
        if (typeof Modes !== 'undefined') Modes.render();
        if (!on && !rail) return;
        const counts = this.counts();
        if (rail) {
            this.renderRail(counts);
            Flags.renderList();
            if (typeof Places !== 'undefined') Places.apply();
        }
        if (!on) return;
        this.renderBar(counts);
        Flags.syncSearchUI();
        this.fitBar();
    },

    // As wide as it needs, up to the center pill
    fitBar() {
        const bar = this.el('folder-bar');
        let center = document.querySelector('.file-info');
        // The file pill given up for room (fit.js): up to the header buttons
        if (center && center.offsetParent === null) center = document.getElementById('header-controls');
        if (!center || bar.classList.contains('hidden')) return;
        const room = center.getBoundingClientRect().left - bar.getBoundingClientRect().left - 12;
        if (room <= 0) return;
        // The pills follow the UI size setting (CSS zoom): room is in screen pixels
        const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
        bar.style.setProperty('--bar-room', `${Math.max(150, Math.floor(room / zoom))}px`);
        // Short labels when the long ones would be cut off
        bar.classList.remove('tight');
        bar.classList.toggle('tight', room / zoom < 230 || bar.scrollWidth > bar.clientWidth + 1);
    },

    folderIcon(cls = '') {
        return `<svg class="${cls}" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>`;
    },

    initRail() {
        const tree = this.el('folder-tree');
        tree.addEventListener('click', (e) => {
            const row = e.target.closest('.fr-row');
            if (!row) return;
            if (e.target.closest('.fr-caret')) {
                const p = row.dataset.folderPath;
                if (this.opened.has(p)) this.opened.delete(p);
                else this.opened.add(p);
                this.render();
                return;
            }
            this.setScope(row.dataset.scope === 'all' ? null : row.dataset.folderPath);
        });
        // Rows are focusable: Enter or Space opens the folder
        tree.addEventListener('keydown', (e) => {
            const row = e.target.closest && e.target.closest('.fr-row');
            if (!row || (e.key !== 'Enter' && e.key !== ' ')) return;
            e.preventDefault();
            e.stopPropagation();
            row.click();
        });
        this.el('fr-new').addEventListener('click', () => this.newFolder());
        this.el('fr-total').addEventListener('click', () => this.app.toggleInfoPanel(true, { folder: this.scope }));
    },

    renderRail(counts) {
        const tree = this.el('folder-tree');
        const total = this.app.files.length;
        const sizes = this.sizes();
        const fmt = (n) => this.app.formatBytes(n);
        const rows = [];
        const esc = (s) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        rows.push(`<div tabindex="0" role="button" class="fr-row fr-all${this.scope === null ? ' active' : ''}" data-scope="all" title="Every photo in the project, whatever folder it's in">` +
            `<span class="fr-caret fr-spacer"></span>` +
            `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>` +
            `<span class="fr-name">All photos</span><span class="fr-count">${total.toLocaleString()}</span></div>`);
        const walk = (p, depth) => {
            const kids = this.children(p);
            const n = counts.get(p) || 0;
            const open = p === '' || this.opened.has(p);
            let inside = 0, insideBytes = 0;
            for (const [d, c] of counts) if (d !== p && this.within(d, p)) { inside += c; insideBytes += sizes.get(d) || 0; }
            const bytes = sizes.get(p) || 0;
            const title = `${this.label(p)}: ${n} photo${n === 1 ? '' : 's'} here (${fmt(bytes)})` +
                (inside ? ` · ${(n + inside).toLocaleString()} including subfolders (${fmt(bytes + insideBytes)})` : '');
            const caret = kids.length && p !== ''
                ? `<button class="fr-caret${open ? ' open' : ''}" title="${open ? 'Fold' : 'Unfold'}" tabindex="-1"><svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`
                : '<span class="fr-caret fr-spacer"></span>';
            // (where the app has the sidebar, a folder drags onto a drive there: places.js)
            rows.push(`<div tabindex="0" role="button" class="fr-row${this.scope === p ? ' active' : ''}${n ? '' : ' empty'}${p === '' ? ' fr-root' : ''}"${Host.has('places') ? ' draggable="true"' : ''} ` +
                `data-folder-path="${esc(p)}" style="--depth:${depth}" title="${esc(title)}">` +
                caret + this.folderIcon('fr-icon') +
                `<span class="fr-name">${esc(this.nameOf(p))}</span><span class="fr-count">${n ? n.toLocaleString() : ''}</span></div>`);
            if (open) kids.forEach(k => walk(k, depth + 1));
        };
        if (this.map.has('')) walk('', 0);
        // Only when it's changed: this runs on every change of view, and
        // building the same rows again was most of the wait going back to the grid
        const html = rows.join('');
        const same = tree._html === html && tree.childElementCount > 0;
        if (!same) tree.innerHTML = tree._html = html;
        // The total at the bottom: what's being shown (the whole order in All photos)
        const scopeFiles = this.scope === null ? this.app.files : this.app.files.filter(f => this.within(this.dirOf(f), this.scope));
        let bytes = 0;
        for (const f of scopeFiles) bytes += f.size || 0;
        const totalEl = this.el('fr-total');
        const totalText = `${scopeFiles.length.toLocaleString()} photo${scopeFiles.length === 1 ? '' : 's'} · ${fmt(bytes)}`;
        if (totalEl.textContent !== totalText) totalEl.textContent = totalText;
        totalEl.title = (this.scope === null ? 'The whole project' : `${this.label(this.scope)}, including subfolders`) + ' — click for details';
        if (same) return; // and the list stays where it was scrolled to
        const active = tree.querySelector('.fr-row.active');
        if (active && (active.offsetTop < tree.scrollTop || active.offsetTop > tree.scrollTop + tree.clientHeight - 30)) {
            tree.scrollTop = active.offsetTop - tree.clientHeight / 2;
        }
    },

    initBar() {
        this.el('fb-rail').addEventListener('click', () => this.toggleRail());
        this.el('fb-all').addEventListener('click', () => this.setScope(null));
        this.el('fb-folders').addEventListener('click', () => {
            if (this.scope === null) this.setScope(this.map.has(this.lastScope) ? this.lastScope : '');
        });
        this.el('fb-crumbs').addEventListener('click', (e) => {
            const b = e.target.closest('[data-folder-path]');
            if (b) this.setScope(b.dataset.folderPath);
        });
    },

    renderBar(counts) {
        const all = this.scope === null;
        this.el('fb-all').classList.toggle('active', all);
        this.el('fb-folders').classList.toggle('active', !all);
        const rail = this.el('fb-rail');
        rail.classList.toggle('active', this.railOpen());
        rail.title = this.railOpen() ? 'Hide the folder list' : 'Show the folder list';
        const crumbs = this.el('fb-crumbs');
        crumbs.innerHTML = '';
        if (all) return;
        const parts = this.scope ? this.scope.split('/') : [];
        const paths = [''];
        parts.forEach((_, i) => paths.push(parts.slice(0, i + 1).join('/')));
        paths.forEach((p, i) => {
            if (i) {
                const sep = document.createElement('span');
                sep.className = 'fb-sep';
                sep.textContent = '›';
                crumbs.appendChild(sep);
            }
            const b = document.createElement('button');
            b.className = 'fb-crumb' + (p === this.scope ? ' current' : '');
            b.dataset.folderPath = p;
            b.textContent = this.nameOf(p);
            crumbs.appendChild(b);
        });
    },

    // Folder tiles at the start of the grid: the current folder's subfolders
    folderTiles() {
        if (!this.enabled() || this.scope === null) return [];
        const counts = this.counts();
        return this.children(this.scope).map(p => {
            const tile = document.createElement('div');
            tile.className = 'folder-tile';
            tile.dataset.folderPath = p;
            const n = counts.get(p) || 0;
            tile.title = `${this.label(p)} — ${n} photo${n === 1 ? '' : 's'}`;
            const mosaic = document.createElement('div');
            mosaic.className = 'ft-mosaic';
            const sample = [];
            for (const f of this.app.files) {
                if (this.within(this.dirOf(f), p)) sample.push(f);
                if (sample.length === 4) break;
            }
            mosaic.dataset.n = sample.length;
            if (!sample.length) mosaic.innerHTML = this.folderIcon('ft-empty');
            sample.forEach(f => {
                const img = document.createElement('img');
                img.alt = '';
                img.decoding = 'async';
                img.src = f.thumbnailUrl || this.app.BLANK_THUMB;
                const angle = this.app.getDisplayRotation(f, 'thumb');
                if (angle) img.style.transform = `rotate(${angle}deg)`;
                if (!f.thumbnailUrl) this.app.loadImageThumbnail(f, img);
                mosaic.appendChild(img);
            });
            const label = document.createElement('div');
            label.className = 'ft-label';
            label.innerHTML = this.folderIcon();
            const name = document.createElement('span');
            name.className = 'ft-name';
            name.textContent = this.baseName(p);
            const count = document.createElement('span');
            count.className = 'ft-count';
            count.textContent = n ? n.toLocaleString() : '';
            label.append(name, count);
            tile.append(mosaic, label);
            tile.onclick = () => this.setScope(p);
            return tile;
        });
    },

    // In All photos, each tile names the folder its photo is in
    addChip(tile, file) {
        if (this.scope !== null || !this.enabled() || !this.hasSubfolders()) return;
        const d = this.dirOf(file);
        if (!d) return;
        const chip = document.createElement('span');
        chip.className = 'tile-folder';
        chip.textContent = this.baseName(d);
        chip.title = this.label(d);
        tile.appendChild(chip);
    },

    // ---- Folders on disk ----

    async handleFor(path) {
        if (path === '') return this.app.dirHandle;
        const rec = this.map.get(path);
        if (rec && rec.handle) return rec.handle;
        const parent = await this.handleFor(this.parentOf(path));
        const h = await parent.getDirectoryHandle(this.baseName(path));
        this.register(path, h);
        return h;
    },

    nameProblem(name) {
        if (!name) return 'Type a name';
        if (/[\\/:*?"<>|\u0000-\u001f]/.test(name)) return 'A folder name can\'t contain \\ / : * ? " < > |';
        if (name.startsWith('.')) return 'A folder name can\'t start with a dot';
        if (/[. ]$/.test(name)) return 'A folder name can\'t end with a dot or a space';
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(name)) return `“${name}” is a name Windows reserves`;
        if (name.toLowerCase() === 'jeditor export') return '“jEditor Export” is where Export puts copies';
        if (name.toLowerCase() === 'jeditor converted') return '“jEditor Converted” is where Convert puts copies';
        if (name.length > 200) return 'That name is too long';
        return null;
    },

    // Make the folder `typed` inside `base`. `typed` may hold several
    // levels ("Wedding/Speeches"); folders that exist already are used.
    async createPath(base, typed) {
        const segs = typed.split('/').map(s => s.trim()).filter(Boolean);
        if (!segs.length) throw new Error('Type a name');
        for (const s of segs) {
            const problem = this.nameProblem(s);
            if (problem) throw new Error(problem);
        }
        let path = base;
        const created = [];
        for (const s of segs) {
            const known = this.find(this.join(path, s));
            if (known !== null) {
                path = known;
                continue;
            }
            const parent = await this.handleFor(path);
            const next = this.join(path, s);
            let h = null;
            try { h = await parent.getDirectoryHandle(s); } catch (e) { /* new */ }
            if (!h) {
                h = await parent.getDirectoryHandle(s, { create: true });
                created.push(next);
            }
            this.register(next, h);
            path = next;
        }
        return { path, created };
    },

    // Remove a folder that has nothing in it, on disk or in the app
    async removeIfEmpty(path) {
        if (!path || this.app.files.some(f => this.within(this.dirOf(f), path))) return false;
        const h = await this.handleFor(path);
        if (typeof h.values === 'function') {
            for await (const entry of h.values()) if (entry) return false;
        }
        const parent = await this.handleFor(this.parentOf(path));
        await parent.removeEntry(this.baseName(path));
        this.forget(path);
        return true;
    },

    forget(path) {
        for (const k of [...this.map.keys()]) if (k && this.within(k, path)) this.map.delete(k);
        for (const k of [...this.opened]) if (this.within(k, path)) this.opened.delete(k);
        if (this.lastDest !== null && this.within(this.lastDest, path)) this.lastDest = null;
        if (this.within(this.lastScope, path)) this.lastScope = this.parentOf(path);
        if (this.scope !== null && this.within(this.scope, path)) this.scope = this.parentOf(path);
    },

    // Where a new folder goes: inside the folder being looked at
    newFolderParent() {
        return this.scope === null ? '' : this.scope;
    },

    async newFolder(parent = this.newFolderParent()) {
        if (!this.canEdit()) return;
        const where = parent === '' ? this.rootName() : this.label(parent);
        const name = await this.prompt({
            title: 'New folder',
            hint: `In ${where}`,
            ok: 'Create',
            check: (v) => {
                const problem = this.nameProblem(v);
                if (problem) return problem;
                return this.find(this.join(parent, v)) !== null ? `“${v}” is already there` : null;
            }
        });
        if (name === null) return;
        try {
            const { path, created } = await this.createPath(parent, name);
            if (created.length) this.app.pushUndo({ type: 'folder-create', paths: created });
            if (parent) this.opened.add(parent);
            this.afterChange();
            this.flash(path);
            this.app.showToast(`Made “${this.baseName(path)}”`, 2000, null, null, { kind: 'move' });
        } catch (e) {
            console.error('New folder failed:', e);
            this.app.showToast('Couldn\'t make the folder: ' + e.message, 4000);
        }
    },

    async renameFolder(path) {
        if (!path || !this.canEdit()) return;
        const parent = this.parentOf(path);
        const old = this.baseName(path);
        const name = await this.prompt({
            title: 'Rename folder',
            value: old,
            ok: 'Rename',
            check: (v) => {
                const problem = this.nameProblem(v);
                if (problem) return problem;
                const taken = this.find(this.join(parent, v));
                return taken !== null && taken !== path ? `“${v}” is already there` : null;
            }
        });
        if (name === null || name === old) return;
        try {
            const newPath = await this.renameDir(path, name);
            this.app.pushUndo({ type: 'folder-rename', path: newPath, name: old });
            this.afterChange();
            this.flash(newPath);
        } catch (e) {
            console.error('Folder rename failed:', e);
            this.app.showToast('Couldn\'t rename the folder: ' + e.message, 4000);
            this.afterChange();
        }
    },

    async deleteFolder(path) {
        if (!path || !this.canEdit()) return;
        if (this.app.files.some(f => this.within(this.dirOf(f), path))) {
            this.app.showToast(`“${this.baseName(path)}” still has photos in it — move them out first`, 4000);
            return;
        }
        try {
            if (!(await this.removeIfEmpty(path))) {
                this.app.showToast(`“${this.baseName(path)}” still has other files or folders in it`, 4000);
                return;
            }
            this.app.pushUndo({ type: 'folder-delete', path });
            this.afterChange();
            this.app.showToast(`Deleted the empty folder “${this.baseName(path)}”`, 2500, null, null, { kind: 'move' });
        } catch (e) {
            console.error('Folder delete failed:', e);
            this.app.showToast('Couldn\'t delete the folder: ' + e.message, 4000);
        }
    },

    // Rename a folder on disk and follow it everywhere: its photos, the
    // folders inside it, the caches. Returns the new path.
    async renameDir(path, name) {
        const app = this.app;
        const parentPath = this.parentOf(path);
        const oldName = this.baseName(path);
        const newPath = this.join(parentPath, name);
        const inside = app.files.filter(f => this.within(this.dirOf(f), path));
        await Promise.all(inside.map(f => f._rotationQueue).filter(Boolean));
        const parent = await this.handleFor(parentPath);
        let h = await this.handleFor(path);
        // A case-only change goes through a temporary name, or Windows
        // would see the same folder
        const caseOnly = oldName.toLowerCase() === name.toLowerCase();
        const steps = caseOnly ? [`.jeditor-renaming-${Date.now().toString(36)}`, name] : [name];
        let cur = oldName;
        let moved = typeof h.move === 'function';
        for (const step of steps) {
            if (!moved) break;
            try {
                await h.move(parent, step);
                cur = step;
            } catch (e) {
                moved = false; // folders can't be moved here: copy instead
            }
        }
        // Copying a folder to its own name in other case would copy it onto
        // itself, then delete it: never for a case-only change
        if (caseOnly && cur === oldName) throw new Error('a photo in it may be open in another program');
        if (!moved || cur !== name) {
            const src = await parent.getDirectoryHandle(cur);
            await this.copyTree(src, parent, name);
            await parent.removeEntry(cur, { recursive: true });
        }

        // Everything under the old path now lives under the new one
        const remap = (p) => newPath + p.slice(path.length);
        const recs = [...this.map.keys()].filter(k => k && this.within(k, path));
        recs.forEach(k => this.map.delete(k));
        recs.forEach(k => this.map.set(remap(k), { handle: null }));
        this.opened = new Set([...this.opened].map(k => this.within(k, path) ? remap(k) : k));
        if (this.scope !== null && this.within(this.scope, path)) this.scope = remap(this.scope);
        if (this.within(this.lastScope, path) && this.lastScope) this.lastScope = remap(this.lastScope);
        if (this.lastDest !== null && this.within(this.lastDest, path)) this.lastDest = remap(this.lastDest);
        // Handles of the old path can be stale: look every photo up again
        for (const f of inside) {
            const from = { rel: f.relPath, size: f.size, mtime: f.lastModified };
            const dir = remap(this.dirOf(f));
            f.relPath = this.join(dir, f.name);
            try {
                f.parentDir = await this.handleFor(dir);
                f.handle = await f.parentDir.getFileHandle(f.name);
            } catch (e) {
                console.warn('Lost track of', f.relPath, e);
            }
            this.carryCaches(from, { rel: f.relPath, size: f.size, mtime: f.lastModified }, true);
        }
        return newPath;
    },

    async copyTree(src, destParent, name) {
        const dest = await destParent.getDirectoryHandle(name, { create: true });
        const entries = [];
        for await (const e of src.values()) entries.push(e);
        for (const e of entries) {
            if (e.kind === 'directory') await this.copyTree(e, dest, e.name);
            else await this.transferFile(e, src, dest, e.name);
        }
    },

    // Move a file into another folder: a rename on disk where possible,
    // otherwise copied and the original removed. Returns its handle.
    async transferFile(handle, fromDir, toDir, name) {
        if (typeof handle.move === 'function') {
            try {
                await handle.move(toDir, name);
                return handle;
            } catch (e) {
                if (e && e.name === 'NotFoundError') throw e; // the photo is gone
            }
        }
        const data = await handle.getFile();
        const nh = await toDir.getFileHandle(name, { create: true });
        const w = await nh.createWritable();
        await w.write(data);
        await w.close();
        await fromDir.removeEntry(handle.name);
        return nh;
    },

    // Cached thumbnails and previews are filed under the photo's path:
    // bring them along so a moved photo isn't made again from the scan
    async carryCaches(from, to, removeOld) {
        const app = this.app;
        if (!from.rel || from.rel === to.rel && from.size === to.size && from.mtime === to.mtime) return;
        try {
            if (from.size > app.THUMB_FAST_PATH_BYTES) {
                const oldKey = `${from.rel}|${from.size}|${from.mtime}`;
                const blob = await app.idbGetThumb(oldKey) || await FolderCache.getThumb(app, oldKey);
                if (blob) {
                    const newKey = `${to.rel}|${to.size}|${to.mtime}`;
                    app.idbPutThumb(newKey, blob);
                    FolderCache.putThumb(app, newKey, blob);
                    if (removeOld) app.idbDelete('thumbs', oldKey);
                }
            }
            const edge = app.previewEdge();
            const oldP = `p|${from.rel}|${from.size}|${from.mtime}|${edge}`;
            const rec = await app.idbGet('previews', oldP);
            if (rec) {
                app.idbPutPreview(`p|${to.rel}|${to.size}|${to.mtime}|${edge}`, rec);
                if (removeOld) app.idbDelete('previews', oldP);
            }
        } catch (e) { /* caches are best-effort */ }
    },

    async settle(f) {
        if (f._rotationQueue) await f._rotationQueue;
        while (f.isBusy) await new Promise(r => setTimeout(r, 30));
    },

    async moveOne(f, destDir, dest, name) {
        await this.settle(f);
        const from = { rel: f.relPath || f.name, size: f.size, mtime: f.lastModified };
        f.handle = await this.transferFile(f.handle, f.parentDir || this.app.dirHandle, destDir, name);
        f.name = name;
        f.parentDir = destDir;
        f.relPath = this.join(dest, name);
        // Flags or edits left by a photo that once had this path aren't this one's
        Flags.orphans.delete(f.relPath);
        if (Edits.orphans) Edits.orphans.delete(f.relPath);
        try {
            const d = await Host.stat(f.handle);
            f.size = d.size;
            f.lastModified = d.lastModified;
        } catch (e) { /* keep the old numbers */ }
        this.carryCaches(from, { rel: f.relPath, size: f.size, mtime: f.lastModified }, true);
    },

    async copyOne(f, destDir, dest, name) {
        await this.settle(f);
        const data = await f.handle.getFile();
        const nh = await destDir.getFileHandle(name, { create: true });
        const w = await nh.createWritable();
        await w.write(data);
        await w.close();
        const nd = await nh.getFile();
        const copy = {
            name,
            relPath: this.join(dest, name),
            parentDir: destDir,
            handle: nh,
            size: nd.size,
            lastModified: nd.lastModified
        };
        if (f.dateTaken !== undefined) copy.dateTaken = f.dateTaken;
        // An edit not saved yet comes along (edits.js), as the thumbnail shows it
        if (f._edit) {
            copy._edit = { ...f._edit, size: copy.size };
            Edits.saveSoon();
        }
        // Same bytes, same thumbnail
        if (f.thumbnailUrl) {
            try {
                copy.thumbnailUrl = URL.createObjectURL(await (await fetch(f.thumbnailUrl)).blob());
                copy.thumbLag = f.thumbLag || 0;
            } catch (e) { /* made when needed */ }
        }
        this.carryCaches({ rel: f.relPath || f.name, size: f.size, mtime: f.lastModified },
            { rel: copy.relPath, size: copy.size, mtime: copy.lastModified }, false);
        return copy;
    },

    // "IMG_0042.jpg" → "IMG_0042 (2).jpg", the first one that's free
    freeName(name, taken) {
        const m = name.match(/^(.*?)(\.[^.]*)?$/);
        const base = m[1].replace(/ \(\d+\)$/, '');
        const ext = m[2] || '';
        for (let i = 2; ; i++) {
            const cand = `${base} (${i})${ext}`;
            if (!taken.has(cand.toLowerCase())) return cand;
        }
    },

    async pool(items, fn) {
        let next = 0;
        const worker = async () => {
            while (next < items.length) {
                const i = next++;
                await fn(items[i], i);
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.CONCURRENCY, items.length) }, worker));
    },

    // Move (or copy) photos into the folder `dest`. Returns the undo entry,
    // or null when nothing changed.
    // drop: dropped there (a drag): those already in it are left out,
    // copied or not, and with none left nothing's said
    async relocate(files, dest, { copy = false, created = [], drop = false } = {}) {
        const app = this.app;
        if (!this.canEdit()) return null;
        let list = [...new Set(files.filter(Boolean))];
        const total = list.length;
        if (!copy || drop) list = list.filter(f => this.dirOf(f) !== dest);
        if (!list.length) {
            if (total && !drop) app.showToast(total === 1 ? `It's already in ${this.nameOf(dest)}` : `They're already in ${this.nameOf(dest)}`);
            return null;
        }
        let destDir;
        try {
            if (typeof app.dirHandle.queryPermission === 'function' && !(await app.verifyPermission(app.dirHandle, true))) {
                app.showToast('jEditor needs permission to change this folder');
                return null;
            }
            destDir = await this.handleFor(dest);
        } catch (e) {
            console.error('Folder unavailable:', e);
            app.showToast('Couldn\'t open the folder: ' + e.message, 4000);
            return null;
        }

        // Plan first: every name clash is answered before anything moves
        const onDisk = new Set();
        try {
            if (typeof destDir.values === 'function') {
                for await (const e of destDir.values()) onDisk.add(e.name.toLowerCase());
            }
        } catch (e) { /* treat as empty */ }
        const there = new Map(app.files.filter(f => this.dirOf(f) === dest).map(f => [f.name.toLowerCase(), f]));
        for (const k of there.keys()) onDisk.add(k);
        const batch = new Set(list);
        const taken = new Set(onDisk);
        const claimed = new Set(); // names the batch itself takes
        let clashes = 0;
        {
            const seen = new Set(onDisk);
            for (const f of list) {
                const k = f.name.toLowerCase();
                if (seen.has(k)) clashes++;
                seen.add(k);
            }
        }
        const plan = [], replace = [];
        let always = null, asked = 0, skipped = 0;
        for (const f of list) {
            const k = f.name.toLowerCase();
            if (!taken.has(k)) {
                taken.add(k);
                claimed.add(k);
                plan.push({ f, name: f.name });
                continue;
            }
            asked++;
            const existing = there.get(k);
            const canReplace = !claimed.has(k) && !!existing && existing !== f && !batch.has(existing);
            let choice = always;
            if (!choice || (choice === 'replace' && !canReplace)) {
                const answer = await this.askClash({ file: f, existing: claimed.has(k) ? null : existing, dest, copy, canReplace, rest: clashes - asked, keepName: this.freeName(f.name, taken) });
                if (!answer) return null; // cancelled: nothing has changed
                choice = answer.choice;
                if (answer.all) always = choice;
            }
            if (choice === 'skip') {
                skipped++;
            } else if (choice === 'replace' && canReplace) {
                replace.push(existing);
                claimed.add(k);
                plan.push({ f, name: f.name, replaces: existing });
            } else {
                const name = this.freeName(f.name, taken);
                taken.add(name.toLowerCase());
                claimed.add(name.toLowerCase());
                plan.push({ f, name });
            }
        }
        if (!plan.length) {
            app.showToast(`Nothing ${copy ? 'copied' : 'moved'} — ${skipped} skipped`);
            return null;
        }

        const prevView = app.viewFiles();
        const prevCur = app.currentFile;
        const verb = copy ? 'Copying' : 'Moving';
        const many = plan.length > 1;
        if (many) app.beginTask('relocate', `${verb} 0/${plan.length}`);
        const items = [], copies = [];
        let trash = [], failed = 0, done = 0;
        try {
            // Replaced photos go to the trash first, freeing their names
            if (replace.length) {
                trash = await this.trashQuietly(replace);
                const out = new Set(replace.filter(f => !trash.some(t => t.file === f)));
                for (const p of plan) {
                    if (p.replaces && out.has(p.replaces)) { p.skip = true; failed++; }
                }
            }
            await this.pool(plan.filter(p => !p.skip), async (p) => {
                try {
                    if (copy) {
                        const c = await this.copyOne(p.f, destDir, dest, p.name);
                        copies.push(c);
                        items.push({ file: c, src: p.f }); // (the photo copied: Redo copies it again)
                    } else {
                        const fromDir = this.dirOf(p.f), fromName = p.f.name;
                        await this.moveOne(p.f, destDir, dest, p.name);
                        items.push({ file: p.f, fromDir, fromName });
                    }
                } catch (e) {
                    console.error(`${verb} failed for`, p.f.name, e);
                    failed++;
                }
                done++;
                if (many && (done % 10 === 0 || done === plan.length)) app.updateTask('relocate', `${verb} ${done}/${plan.length}`);
            });
        } finally {
            if (many) app.endTask('relocate');
        }
        if (copies.length) app.files.push(...copies);

        let entry = null;
        if (items.length || trash.length || created.length) {
            entry = { type: 'relocate', copy, dest, items, trash, created };
            app.pushUndo(entry);
        }
        this.lastDest = dest;
        if (copies.length) app.sortFiles(false);
        this.afterChange(prevView, prevCur);

        const n = items.length;
        let msg = `${copy ? 'Copied' : 'Moved'} ${n} photo${n === 1 ? '' : 's'} to ${this.nameOf(dest)}`;
        const notes = [];
        if (trash.length) notes.push(`${trash.length} replaced (old ones in the trash)`);
        if (skipped) notes.push(`${skipped} skipped`);
        if (notes.length) msg += ` — ${notes.join(', ')}`;
        if (n) {
            entry.toast = `relocate-${Date.now()}`;
            app.showToast(msg, 5000, entry.toast, {
                label: 'Undo',
                run: () => {
                    const stack = app._undoStack || [];
                    if (stack[stack.length - 1] === entry) app.undo();
                    else app.showToast('Something else changed since — use Ctrl+Z');
                }
            }, { kind: 'move' });
        }
        if (failed) app.showToast(`Couldn't ${copy ? 'copy' : 'move'} ${failed} photo${failed === 1 ? '' : 's'}`, 4000);
        return entry;
    },

    // Photos into the trash (the Recycle Bin in the Windows app) without an
    // undo step of their own (the move that replaced them undoes them)
    async trashQuietly(files) {
        const app = this.app;
        const items = [];
        for (const f of files) await this.settle(f);
        const binned = await app.recycleFiles(files);
        files = files.filter(f => {
            const r = binned.get(f);
            if (r && r.token) items.push({ file: f, recycled: r.token });
            else if (r && !r.noBin) console.error('Recycle failed for', f.name, r.error || 'gone');
            return !r || r.noBin;
        });
        if (!files.length) {
            app.removeFilesFromApp(items.map(it => it.file));
            return items;
        }
        const trashDir = await FolderCache.trashDir(app);
        const taken = new Set();
        try { for await (const e of trashDir.values()) taken.add(e.name.toLowerCase()); } catch (e) { /* empty */ }
        const stamp = Date.now();
        for (let i = 0; i < files.length; i++) {
            const f = files[i];
            try {
                let trashName = f.name;
                if (taken.has(trashName.toLowerCase())) trashName = `${stamp}_r${i}_${f.name}`;
                taken.add(trashName.toLowerCase());
                await app.trashOne(f, trashDir, trashName);
                items.push({ file: f, trashDir, trashName });
            } catch (e) {
                console.error('Trash failed for', f.name, e);
            }
        }
        app.removeFilesFromApp(items.map(it => it.file));
        return items;
    },

    async undo(entry) {
        const app = this.app;
        if (entry.type === 'relocate') {
            // Its "Undo" toast is spent
            const toast = entry.toast && document.querySelector(`.toast[data-key="${entry.toast}"]`);
            if (toast) toast.remove();
            const prevView = app.viewFiles(), prevCur = app.currentFile;
            let failed = 0;
            if (entry.copy) {
                const gone = [];
                for (const it of entry.items) {
                    try {
                        await this.settle(it.file);
                        await (it.file.parentDir || app.dirHandle).removeEntry(it.file.name);
                        gone.push(it.file);
                    } catch (e) {
                        console.error('Undo copy failed for', it.file.name, e);
                        failed++;
                    }
                }
                app.removeFilesFromApp(gone);
            } else {
                await this.pool(entry.items, async (it) => {
                    try {
                        const dir = await this.handleFor(it.fromDir);
                        await this.moveOne(it.file, dir, it.fromDir, it.fromName);
                    } catch (e) {
                        console.error('Undo move failed for', it.file.name, e);
                        failed++;
                    }
                });
            }
            if (entry.trash && entry.trash.length) await app.restoreManyFromTrash(entry.trash);
            for (const p of [...(entry.created || [])].reverse()) {
                try { await this.removeIfEmpty(p); } catch (e) { /* keep it */ }
            }
            app.sortFiles(false);
            this.afterChange(prevView, prevCur);
            if (failed) throw new Error(`${failed} photo${failed === 1 ? '' : 's'} could not be put back`);
            const n = entry.items.length;
            app.showToast(entry.copy
                ? `Removed ${n} cop${n === 1 ? 'y' : 'ies'}`
                : `Put ${n} photo${n === 1 ? '' : 's'} back`, 3000, null, null, { kind: 'undo' });
        } else if (entry.type === 'folder-out') {
            await this.undoOut(entry);
        } else if (entry.type === 'folder-create') {
            let kept = 0;
            for (const p of [...entry.paths].reverse()) {
                try { if (!(await this.removeIfEmpty(p))) kept++; } catch (e) { kept++; }
            }
            this.afterChange();
            app.showToast(kept ? 'The new folder has things in it now, so it was kept' : 'Removed the new folder', 3000, null, null, { kind: 'undo' });
        } else if (entry.type === 'folder-rename') {
            await this.renameDir(entry.path, entry.name);
            this.afterChange();
            app.showToast('Folder name put back', 3000, null, null, { kind: 'undo' });
        } else if (entry.type === 'folder-delete') {
            await this.createPath('', entry.path);
            this.afterChange();
            app.showToast(`Folder “${this.baseName(entry.path)}” is back`, 3000, null, null, { kind: 'undo' });
        } else if (entry.type === 'folder-make') {
            // Redo of a new folder: made again (what it made, for its undo)
            const made = [];
            for (const p of entry.paths) made.push(...(await this.createPath('', p)).created);
            this.afterChange();
            return made;
        } else if (entry.type === 'folder-remove') {
            // Redo of deleting a folder: only while it's still empty
            if (app.files.some(f => this.within(this.dirOf(f), entry.path)) || !(await this.removeIfEmpty(entry.path))) {
                throw new Error(`“${this.baseName(entry.path)}” has things in it now`);
            }
            this.afterChange();
        }
    },

    // After photos or folders changed: redraw, keeping the current photo
    // (or the nearest one) and the scroll position
    afterChange(prevView = null, prevCur = null) {
        const app = this.app;
        if (this.scope !== null && !this.map.has(this.scope)) this.scope = '';
        const view = app.viewFiles();
        const inView = new Set(view);
        // Nothing out of sight stays selected: Delete must never hit
        // photos you can't see
        for (const f of [...app.selection]) if (!inView.has(f)) app.selection.delete(f);
        let cur = app.currentFile;
        if (!cur || !inView.has(cur)) {
            cur = null;
            const list = prevView || [];
            const i = list.indexOf(prevCur || app.currentFile);
            for (let j = i + 1; j < list.length && !cur && i !== -1; j++) if (inView.has(list[j])) cur = list[j];
            for (let j = i - 1; j >= 0 && !cur; j--) if (inView.has(list[j])) cur = list[j];
            if (!cur) cur = view[0] || null;
        }
        const grid = app.elements.gridView;
        const top = grid.scrollTop;
        app.renderThumbnails();
        app.renderGrid({ sync: true });
        grid.scrollTop = top;
        if (cur) {
            if (app.viewMode === 'single' && cur !== app.currentFile) app.loadFile(cur);
            else app.setCurrent(cur);
        } else if (app.viewMode === 'single') {
            app.setView('grid');
        } else {
            this.showEmptyHeader();
        }
        app.updateSelectionUI();
    },

    flash(path) {
        requestAnimationFrame(() => {
            document.querySelectorAll(`[data-folder-path="${CSS.escape(path)}"]`).forEach(el => {
                el.classList.remove('flash');
                void el.offsetWidth;
                el.classList.add('flash');
            });
        });
    },

    // ---- Menus ----

    contextItems(path) {
        const app = this.app;
        const sel = [...app.selection].filter(f => this.inView(f));
        const items = [['Open', () => this.setScope(path)], ['Folder info', () => app.toggleInfoPanel(true, { folder: path })]];
        if (sel.length) {
            const here = sel.every(f => this.dirOf(f) === path);
            items.push(['—']);
            const what = sel.length === 1 ? 'photo' : `${sel.length.toLocaleString()} photos`;
            if (!here) items.push([`Move ${what} here`, () => this.relocate(sel, path)]);
            items.push([`Copy ${what} here`, () => this.relocate(sel, path, { copy: true })]);
        }
        items.push(['—'], ['New folder inside…', () => this.newFolder(path)]);
        if (Blank.can()) items.push(['New blank image…', () => Blank.open(path)]);
        if (app.files.some(f => this.within(this.dirOf(f), path))) items.push(['Convert…', () => Convert.open({ folder: path })]);
        if (path) items.push(['Rename folder…', () => this.renameFolder(path)]);
        // Where it is on disk, as a drive's or the project's menu has it
        const root = typeof Places !== 'undefined' && Places.current();
        if (typeof root === 'string' && root && path) {
            const sep = root.includes('\\') ? '\\' : '/';
            const abs = root.replace(/[\\/]$/, '') + sep + path.split('/').join(sep);
            items.push(['—']);
            if (Host.has('reveal')) items.push([Host.say('Show in {files}'), () => Host.get().reveal(abs)]);
            const pinned = Places.isPinned(abs);
            items.push([pinned ? 'Unpin' : 'Pin to the sidebar', () => pinned ? Places.unpin(abs) : Places.pin(abs, path.split('/').pop())]);
        }
        if (path) {
            const empty = !app.files.some(f => this.within(this.dirOf(f), path)) && !this.children(path).length;
            if (empty) items.push(['—'], ['Delete folder', () => this.deleteFolder(path), true]);
        }
        return items;
    },

    // The photos a Move to… / Copy to… acts on
    targets() {
        const app = this.app;
        if (app.viewMode === 'grid' && app.selection.size) return [...app.selection];
        return app.currentFile && this.inView(app.currentFile) ? [app.currentFile] : [];
    },

    // ---- Move to… picker ----

    // Hide a dialog and let go of the keyboard: focus left on a hidden
    // input would swallow the next shortcut
    hideModal(id) {
        const panel = this.el(id);
        panel.classList.add('hidden');
        if (panel.contains(document.activeElement)) document.activeElement.blur();
    },

    isModalOpen() {
        return ['folder-picker', 'folder-clash', 'folder-prompt'].some(id => !this.el(id).classList.contains('hidden'));
    },

    initPicker() {
        const panel = this.el('folder-picker');
        const input = this.el('fp-filter');
        input.addEventListener('input', () => { this.pickerHi = 0; this.renderPicker(true); });
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) this.closePicker(); });
        this.el('fp-close').addEventListener('click', () => this.closePicker());
        panel.querySelectorAll('.fp-mode button').forEach(b => b.addEventListener('click', () => {
            this.pickerMode = b.dataset.mode;
            this.renderPicker();
            input.focus();
        }));
        this.el('fp-where').addEventListener('click', (e) => {
            const b = e.target.closest('[data-path]');
            if (!b) return;
            if (b.dataset.path === '\u0000back') this.browseUp();
            else this.browseTo(b.dataset.path || null);
            input.focus();
        });
        this.el('fp-list').addEventListener('click', (e) => {
            const row = e.target.closest('.fp-row');
            if (!row || row.classList.contains('disabled')) return;
            this.choose(this.pickerItems[+row.dataset.i]);
        });
        panel.addEventListener('keydown', (e) => {
            const items = this.pickerItems || [];
            const move = (d) => {
                if (!items.some(it => !it.disabled)) return;
                let i = this.pickerHi;
                do { i = (i + d + items.length) % items.length; } while (items[i].disabled);
                this.pickerHi = i;
                this.renderPicker();
            };
            if (e.key === 'Escape') { e.preventDefault(); this.closePicker(); }
            else if (e.key === 'Backspace' && this.browse && !input.value) { e.preventDefault(); this.browseUp(); }
            else if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
            else if (e.key === 'Enter') {
                e.preventDefault();
                const it = items[this.pickerHi];
                if (it && !it.disabled) this.choose(it);
            }
            e.stopPropagation();
        });
    },

    openPicker(files, mode = 'move') {
        if (!this.canEdit()) return;
        files = files.filter(Boolean);
        if (!files.length) {
            this.app.showToast('Select some photos first');
            return;
        }
        this.pickerFiles = files;
        this.pickerMode = mode;
        this.pickerHi = -1;
        this.browse = null;
        const input = this.el('fp-filter');
        input.value = '';
        this.el('folder-picker').classList.remove('hidden');
        this.renderPicker(true);
        input.focus();
        // The other windows' folders, once known
        if (typeof Windows !== 'undefined' && Host.has('windows')) {
            Windows.refreshOthers().then(() => {
                if (this.pickerFiles === files && !this.el('folder-picker').classList.contains('hidden')) this.renderPicker();
            });
        }
    },

    closePicker() {
        this.hideModal('folder-picker');
        this.pickerFiles = null;
        this.browse = null;
    },

    pickerList() {
        if (this.browse) return this.browseList();
        const q = this.el('fp-filter').value.trim();
        const ql = q.toLowerCase().replace(/\s*\/\s*/g, '/');
        const copy = this.pickerMode === 'copy';
        const from = new Set(this.pickerFiles.map(f => this.dirOf(f)));
        const counts = this.counts();
        let folders = this.ordered().map(p => ({
            kind: 'folder', path: p,
            depth: p ? p.split('/').length : 0,
            count: counts.get(p) || 0,
            current: from.size === 1 && from.has(p),
            disabled: !copy && from.size === 1 && from.has(p)
        }));
        const items = [];
        if (ql) {
            const score = (p) => {
                const name = this.nameOf(p).toLowerCase(), path = p.toLowerCase();
                if (name === ql || path === ql) return 0;
                if (name.startsWith(ql)) return 1;
                if (path.startsWith(ql)) return 2;
                if (name.includes(ql) || path.includes(ql)) return 3;
                return -1;
            };
            folders = folders.map(f => ({ ...f, score: score(f.path) })).filter(f => f.score >= 0)
                .sort((a, b) => a.score - b.score);
            folders.forEach(f => { f.depth = 0; f.flat = true; });
            // Offer to make it, unless that folder exists already
            const bases = this.scope ? [this.scope, ''] : [''];
            for (const base of bases) {
                const typed = q.split('/').map(s => s.trim()).filter(Boolean).join('/');
                if (!typed || this.find(this.join(base, typed)) !== null) continue;
                const problem = typed.split('/').map(s => this.nameProblem(s)).find(Boolean) || null;
                items.push({ kind: 'create', parent: base, name: typed, problem, disabled: !!problem });
            }
        }
        // Folders of the projects open in other windows
        const others = [];
        if (typeof Windows !== 'undefined' && Host.has('windows')) {
            for (const w of Windows.others) {
                for (const p of w.folders || []) {
                    const label = p ? `${w.name} / ${p.split('/').join(' / ')}` : w.name;
                    if (ql && !label.toLowerCase().replace(/\s*\/\s*/g, '/').includes(ql)) continue;
                    others.push({ kind: 'window', win: w, path: p, label, depth: 0 });
                }
            }
        }
        return items.concat(folders, others, this.elsewhereItems(ql));
    },

    renderPicker(resetHi = false) {
        const n = this.pickerFiles.length;
        const copy = this.pickerMode === 'copy';
        this.el('fp-title').textContent = `${copy ? 'Copy' : 'Move'} ${n === 1 ? `“${this.pickerFiles[0].name}”` : `${n} photos`} to…`;
        this.el('folder-picker').querySelectorAll('.fp-mode button').forEach(b =>
            b.classList.toggle('active', b.dataset.mode === this.pickerMode));
        this.el('fp-foot').textContent = this.browse
            ? `↑↓ choose · Enter opens a folder, or ${copy ? 'copies' : 'moves'} them into this one · Backspace goes up · type a name for a new folder here`
            : `↑↓ choose · Enter ${copy ? 'copies' : 'moves'} · type a new name to make a folder (“Wedding/Speeches” makes one inside another)`;
        this.renderWhere();
        this.el('fp-filter').placeholder = this.browse
            ? (this.browse.path ? 'Find a folder here, or type a name for a new one' : 'Find a drive or folder')
            : 'Find a folder, or type a name for a new one';
        const items = this.pickerList();
        this.pickerItems = items;
        if (resetHi || this.pickerHi < 0 || this.pickerHi >= items.length || (items[this.pickerHi] && items[this.pickerHi].disabled)) {
            let hi = -1;
            const q = this.el('fp-filter').value.trim();
            if (!q && this.lastDest !== null && !this.browse) hi = items.findIndex(it => it.kind === 'folder' && it.path === this.lastDest && !it.disabled);
            // Browsing: the first folder (Move here is a click or two away)
            if (hi === -1 && !q && this.browse && this.browse.path) hi = items.findIndex(it => it.kind === 'nav');
            if (hi === -1 && q && this.browse) {
                // Browsing: a folder of that name, else making it
                hi = items.findIndex(it => it.kind === 'nav' && it.label.toLowerCase() === q.toLowerCase());
                if (hi === -1) hi = items.findIndex(it => it.kind === 'newhere' && !it.disabled);
            }
            if (hi === -1 && q) {
                // A typed name that matches a folder exactly picks it;
                // otherwise making the new folder comes first
                hi = items.findIndex(it => it.kind === 'folder' && it.score === 0 && !it.disabled);
            }
            if (hi === -1) hi = items.findIndex(it => !it.disabled);
            this.pickerHi = hi;
        }
        const list = this.el('fp-list');
        list.innerHTML = '';
        if (!items.length) {
            const empty = document.createElement('div');
            empty.className = 'fp-empty';
            empty.textContent = this.browse && this.browse.loading ? 'Looking…' : this.browse && this.browse.error ? this.browse.error : 'No folders match';
            list.appendChild(empty);
            return;
        }
        items.forEach((it, i) => {
            const row = document.createElement('div');
            row.className = 'fp-row' + (i === this.pickerHi ? ' hi' : '') + (it.disabled ? ' disabled' : '') +
                (it.kind === 'create' || it.kind === 'newhere' ? ' create' : '') + (it.kind === 'head' ? ' head' : '') + (it.kind === 'here' ? ' here' : '');
            row.dataset.i = i;
            row.setAttribute('role', 'option');
            row.style.setProperty('--depth', it.depth || 0);
            if (it.kind === 'head') {
                row.textContent = it.label;
                row.setAttribute('role', 'presentation');
            } else if (it.kind === 'window') {
                row.innerHTML = this.folderIcon('fp-icon') + '<span class="fp-name"></span><span class="fp-meta"></span>';
                row.querySelector('.fp-name').textContent = it.label;
                row.querySelector('.fp-meta').textContent = 'other window';
            } else if (it.label !== undefined) {
                // Elsewhere: a place outside the project, or a way to find one
                row.innerHTML = (it.kind === 'newhere' ? '<span class="fp-plus">+</span>' : it.icon || this.folderIcon('fp-icon')) + '<span class="fp-name"></span><span class="fp-meta"></span>';
                row.querySelector('.fp-name').textContent = it.label;
                row.querySelector('.fp-meta').textContent = it.meta || '';
                if (it.title) row.title = it.title;
            } else if (it.kind === 'create') {
                const where = it.parent === '' ? this.rootName() : this.nameOf(it.parent);
                row.innerHTML = `<span class="fp-plus">+</span><span class="fp-name"></span><span class="fp-meta"></span>`;
                row.querySelector('.fp-name').textContent = `New folder “${it.name.split('/').join(' / ')}”`;
                row.querySelector('.fp-meta').textContent = it.problem || `in ${where}`;
            } else {
                row.innerHTML = this.folderIcon('fp-icon') + '<span class="fp-name"></span><span class="fp-meta"></span>';
                row.querySelector('.fp-name').textContent = it.flat ? this.label(it.path) : this.nameOf(it.path);
                row.querySelector('.fp-meta').textContent = it.current ? 'here now' : (it.count ? it.count.toLocaleString() : '');
            }
            list.appendChild(row);
        });
        const hiEl = list.querySelector('.fp-row.hi');
        if (hiEl) hiEl.scrollIntoView({ block: 'nearest' });
    },

    async choose(item) {
        const files = this.pickerFiles;
        const copy = this.pickerMode === 'copy';
        if (!files) return;
        if (item.kind === 'browse') return this.browseTo(null);
        if (item.kind === 'nav') return this.browseTo(item.path);
        if (item.kind === 'path' || item.kind === 'here') return this.sendOut(item.path);
        if (item.kind === 'pick') {
            const path = await this.native().pickPath(`${copy ? 'Copy' : 'Move'} ${files.length === 1 ? `“${files[0].name}”` : `${files.length} photos`} to`, this.outPlaces()[0] || null).catch(() => null);
            if (path && this.pickerFiles === files) this.sendOut(path);
            return;
        }
        if (item.kind === 'newhere') {
            let made;
            try {
                made = await this.native().makeFolder(this.browse.path, item.name);
            } catch (e) {
                this.app.showToast('Couldn\'t make the folder: ' + e.message, 4000);
                return;
            }
            return this.sendOut(made);
        }
        if (item.kind === 'pickweb') {
            let dir;
            try {
                dir = await window.showDirectoryPicker({ id: 'jeditor-move-to', mode: 'readwrite' });
            } catch (e) {
                return; // not chosen
            }
            if (this.pickerFiles === files) this.sendToHandle(dir);
            return;
        }
        if (item.kind === 'window') {
            // Into the project in another window
            this.closePicker();
            // A rotation still being written lands before the file goes
            for (const f of files) await this.settle(f);
            const paths = files.map(f => Windows.pathOf(f)).filter(Boolean);
            if (paths.length) await Windows.send(paths, item.win.path, item.path, copy, item.win.name);
            return;
        }
        let dest = item.path, created = [];
        if (item.kind === 'create') {
            try {
                ({ path: dest, created } = await this.createPath(item.parent, item.name));
            } catch (e) {
                this.app.showToast('Couldn\'t make the folder: ' + e.message, 4000);
                return;
            }
        }
        this.closePicker();
        const entry = await this.relocate(files, dest, { copy, created });
        if (!entry && created.length) {
            // Nothing moved, but the folder was asked for: keep it
            this.app.pushUndo({ type: 'folder-create', paths: created });
            this.afterChange();
        }
        if (created.length) this.flash(dest);
    },

    // ---- Elsewhere: any folder, outside the project ----
    // The apps (places): folders moved or copied to lately, the drives,
    // pinned folders and the folders on them to browse (the picker becomes
    // a folder browser: Move here, or a new folder there), and the
    // system's own folder dialog. A browser: its own folder picker. A
    // folder inside the project is a move within it, as above.

    KEY_OUT: 'jeditor.moveOut', // the last folders outside the project moved or copied to

    native() { return FolderCache.native(); },

    outPlaces() {
        try { return JSON.parse(localStorage.getItem(this.KEY_OUT) || '[]') || []; } catch (e) { return []; }
    },

    rememberPlace(path) {
        const list = [path, ...this.outPlaces().filter(p => Places.key(p) !== Places.key(path))].slice(0, 5);
        try { localStorage.setItem(this.KEY_OUT, JSON.stringify(list)); } catch (e) { /* private */ }
    },

    elsewhereItems(ql) {
        const items = [];
        if (Host.has('places')) {
            const root = Windows.root();
            for (const path of this.outPlaces()) {
                if (root && Places.within(path, root)) continue;
                if (ql && !path.toLowerCase().replace(/[\\/]+/g, '/').includes(ql)) continue;
                items.push({ kind: 'path', path, label: Places.placeName(path), meta: Places.parentOf(path) || path, title: path });
            }
            items.push({ kind: 'browse', label: Host.say('Other folders on {computer}…'), meta: 'drives, pinned folders' });
            items.push({ kind: 'pick', label: 'Choose a folder…', meta: Host.say('{files}\'s window') });
        } else if (typeof window.showDirectoryPicker === 'function') {
            items.push({ kind: 'pickweb', label: 'Choose a folder…', meta: 'anywhere' });
        }
        return items.length ? [{ kind: 'head', label: 'Elsewhere', disabled: true }, ...items] : [];
    },

    // The browser's rows: Move here (a folder) or the places to start from
    // (none chosen yet), then its folders, and a new folder typed
    browseList() {
        const b = this.browse;
        const copy = this.pickerMode === 'copy';
        const q = this.el('fp-filter').value.trim();
        const ql = q.toLowerCase();
        const items = [];
        if (b.path) items.push({ kind: 'here', path: b.path, label: `${copy ? 'Copy' : 'Move'} here: ${Places.placeName(b.path)}`, meta: b.path, title: b.path, icon: '<span class="fp-plus">↵</span>' });
        let last = null;
        for (const f of b.folders || []) {
            if (ql && !f.name.toLowerCase().includes(ql)) continue;
            if (f.group && f.group !== last) items.push({ kind: 'head', label: f.group, disabled: true });
            last = f.group;
            items.push({ kind: 'nav', path: f.path, label: f.name, meta: f.meta || '', icon: f.icon, title: f.path });
        }
        if (b.path && q && !(b.folders || []).some(f => f.name.toLowerCase() === ql)) {
            const problem = this.nameProblem(q);
            items.push({ kind: 'newhere', name: q, label: `New folder “${q}”`, meta: problem || `in ${Places.placeName(b.path)}`, disabled: !!problem });
        }
        return items;
    },

    // Into a folder (null: the places to start from)
    async browseTo(path) {
        const files = this.pickerFiles;
        const b = this.browse = { path, folders: [], loading: true };
        this.el('fp-filter').value = '';
        this.renderPicker(true);
        try {
            if (path) {
                const l = await this.native().listDir(path);
                b.parent = l.parent || null;
                b.folders = (l.folders || []).map(f => ({ name: f.name, path: f.path }));
            } else {
                b.folders = await this.startPlaces();
            }
        } catch (e) {
            b.error = `Couldn't open it: ${e.message}`;
        }
        b.loading = false;
        if (this.browse === b && this.pickerFiles === files) this.renderPicker(true);
    },

    browseUp() {
        const b = this.browse;
        if (!b) return;
        if (!b.path) { this.browse = null; this.renderPicker(true); return; }
        // A drive's top folder: back to the places to start from
        this.browseTo(b.parent && Places.key(b.parent) !== Places.key(b.path) ? b.parent : null);
    },

    // Drives, the usual folders, pinned folders and the projects folder
    async startPlaces() {
        const places = await this.native().places().catch(() => ({ drives: [], home: [] }));
        const out = [];
        const seen = new Set();
        const add = (group, name, path, icon, meta = '') => {
            if (!path || seen.has(Places.key(path))) return;
            seen.add(Places.key(path));
            out.push({ group, name, path, icon, meta });
        };
        const fmt = (n) => this.app.formatBytes(n);
        for (const d of (places.drives || []).slice().sort((a, b) => a.path.localeCompare(b.path))) {
            add('Drives', d.name, d.path, `<span class="fp-icon">${Places.icons[d.kind] || Places.icons.disk}</span>`, d.total ? `${fmt(d.free)} free` : '');
        }
        const dir = Places.projectsDir();
        if (dir) add('Folders', Places.baseName(dir), dir, `<span class="fp-icon">${Places.icons.project}</span>`, 'projects');
        for (const p of Places.pins()) add('Folders', p.name, p.path, `<span class="fp-icon">${Places.icons.pin}</span>`, 'pinned');
        for (const h of places.home || []) add('Folders', h.name, h.path, null);
        return out;
    },

    // The where bar while browsing: ← and the path, each part a link
    renderWhere() {
        const bar = this.el('fp-where');
        const b = this.browse;
        bar.classList.toggle('hidden', !b);
        if (!b) return;
        const esc = (t) => String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        let html = `<button class="btn ghost icon sm" data-path="\u0000back" title="Back (Backspace)" aria-label="Back"><svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg></button>`;
        html += `<button class="fp-crumb" data-path="">${esc(Host.say('{computer}').replace(/^this /, 'This '))}</button>`;
        if (b.path) {
            const sep = Places.sep(b.path);
            const parts = b.path.split(/[\\/]/).filter(Boolean);
            let acc = '';
            parts.forEach((part, i) => {
                acc = i === 0 ? (b.path.startsWith('/') ? '/' + part : part + sep) : acc.replace(/[\\/]$/, '') + sep + part;
                html += `<span class="fp-sep">›</span><button class="fp-crumb" data-path="${esc(acc)}">${esc(part)}</button>`;
            });
        }
        bar.innerHTML = html;
    },

    // Into a folder outside the project, by path (the apps): moved or
    // copied there by the app, Ctrl+Z puts them back. One inside the
    // project is a move within it
    async sendOut(dest) {
        const files = this.pickerFiles;
        const copy = this.pickerMode === 'copy';
        if (!files) return;
        this.closePicker();
        const root = Windows.root();
        if (root && Places.within(dest, root)) {
            const rel = dest.replace(/[\\/]+$/, '').slice(root.replace(/[\\/]+$/, '').length).split(/[\\/]/).filter(Boolean).join('/');
            const known = this.find(rel);
            if (known !== null) return this.relocate(files, known, { copy });
        }
        for (const f of files) await this.settle(f);
        const paths = files.map(f => Windows.pathOf(f)).filter(Boolean);
        if (!paths.length) {
            this.app.showToast('jEditor can\'t tell where these photos are on disk', 4000);
            return;
        }
        const items = await Windows.send(paths, dest, '', copy, Places.placeName(dest));
        if (items && items.some(i => i.to)) this.rememberPlace(dest);
    },

    // A browser: into a folder chosen with its own picker. Ctrl+Z puts
    // them back (or removes the copies)
    async sendToHandle(dir) {
        const files = this.pickerFiles;
        const copy = this.pickerMode === 'copy';
        if (!files) return;
        this.closePicker();
        return this.sendFiles(dir, files, copy);
    },

    // (Redo too: the same photos into the same folder)
    async sendFiles(dir, files, copy) {
        const app = this.app;
        const inside = await app.dirHandle.resolve(dir).catch(() => null);
        if (inside) {
            const known = this.find(inside.join('/'));
            if (known !== null) return this.relocate(files, known, { copy });
        }
        const taken = new Set();
        try { for await (const k of dir.keys()) taken.add(k.toLowerCase()); } catch (e) { /* none */ }
        const items = [];
        let failed = 0, why = '';
        for (const f of files) {
            await this.settle(f);
            const name = taken.has(f.name.toLowerCase()) ? this.freeName(f.name, taken) : f.name;
            taken.add(name.toLowerCase());
            const fromDir = f.parentDir || app.dirHandle;
            try {
                if (copy) {
                    const data = await f.handle.getFile();
                    const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
                    await w.write(data);
                    await w.close();
                } else {
                    await this.transferFile(f.handle, fromDir, dir, name);
                }
                items.push({ name, fromDir, fromName: f.name, fromRel: this.dirOf(f) });
            } catch (e) {
                failed++;
                why = why || e.message;
            }
        }
        const n = items.length;
        if (n) {
            app.pushUndo({ type: 'folder-out', dir, items, copy, where: dir.name });
            app.showToast(`${copy ? 'Copied' : 'Moved'} ${n} photo${n === 1 ? '' : 's'} into ${dir.name} — Ctrl+Z undoes it`, 4000, null, null, { type: 'success', kind: 'move' });
        }
        if (failed) app.showToast(`${failed} couldn't be ${copy ? 'copied' : 'moved'}: ${why}`, 5000);
        if (!copy && n) Watch.request({ full: true });
    },

    async undoOut(entry) {
        const app = this.app;
        let failed = 0;
        for (const it of entry.items) {
            try {
                if (entry.copy) await entry.dir.removeEntry(it.name);
                else {
                    const h = await entry.dir.getFileHandle(it.name);
                    await this.transferFile(h, entry.dir, it.fromDir, it.fromName);
                }
            } catch (e) {
                failed++;
            }
        }
        if (!entry.copy) Watch.request({ full: true });
        if (failed) throw new Error(`${failed} photo${failed === 1 ? '' : 's'} could not be put back`);
        const n = entry.items.length;
        app.showToast(entry.copy ? `Removed ${n} cop${n === 1 ? 'y' : 'ies'}` : `Put ${n} photo${n === 1 ? '' : 's'} back`, 3000, null, null, { kind: 'undo' });
    },

    // ---- Name clash ----

    initClash() {
        const panel = this.el('folder-clash');
        const answer = (choice) => {
            const resolve = this._clashResolve;
            this._clashResolve = null;
            this.hideModal('folder-clash');
            if (resolve) resolve(choice ? { choice, all: this.el('fc-all').checked } : null);
        };
        this.el('fc-keep').addEventListener('click', () => answer('keep'));
        this.el('fc-skip').addEventListener('click', () => answer('skip'));
        this.el('fc-replace').addEventListener('click', () => answer('replace'));
        this.el('fc-cancel').addEventListener('click', () => answer(null));
        panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); answer(null); }
            else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { e.preventDefault(); answer('keep'); }
            e.stopPropagation();
        });
    },

    askClash({ file, existing, dest, copy, canReplace, rest, keepName }) {
        const fmt = (f) => {
            const parts = [this.app.formatBytes(f.size)];
            if (f.lastModified) parts.push(new Date(f.lastModified).toLocaleDateString());
            return parts.join(' · ');
        };
        this.el('fc-title').textContent = `“${file.name}” is already in ${this.nameOf(dest)}`;
        const setImg = (img, f) => {
            img.src = (f && f.thumbnailUrl) || this.app.BLANK_THUMB;
            const angle = f ? this.app.getDisplayRotation(f, 'thumb') : 0;
            img.style.transform = angle ? `rotate(${angle}deg)` : '';
        };
        setImg(this.el('fc-new-img'), file);
        this.el('fc-new-cap').textContent = `${copy ? 'Copying' : 'Moving'} · ${fmt(file)}`;
        const old = this.el('fc-old');
        old.classList.toggle('hidden', !existing);
        if (existing) {
            setImg(this.el('fc-old-img'), existing);
            this.el('fc-old-cap').textContent = `Already there · ${fmt(existing)}`;
        }
        this.el('fc-keep').title = `The ${copy ? 'copy' : 'moved photo'} is named “${keepName}”`;
        this.el('fc-keep-note').textContent = `Keep both saves this one as “${keepName}”.`;
        const replace = this.el('fc-replace');
        replace.classList.toggle('hidden', !canReplace);
        replace.title = Host.say('The photo that\'s there now goes to the trash (Ctrl+Z brings it back)');
        this.el('fc-all').checked = false;
        this.el('fc-all-row').classList.toggle('hidden', !(rest > 0));
        this.el('fc-rest').textContent = rest === 1 ? 'the 1 other name clash' : `the ${rest} other name clashes`;
        this.el('folder-clash').classList.remove('hidden');
        this.el('fc-keep').focus();
        return new Promise(resolve => { this._clashResolve = resolve; });
    },

    // ---- Name prompt (new folder, rename folder) ----

    initPrompt() {
        const panel = this.el('folder-prompt');
        const input = this.el('fpr-input');
        const done = (ok) => {
            const v = input.value.trim();
            if (ok && this._promptCheck) {
                const problem = this._promptCheck(v);
                if (problem) {
                    this.el('fpr-error').textContent = problem;
                    return;
                }
            }
            const resolve = this._promptResolve;
            this._promptResolve = null;
            this.hideModal('folder-prompt');
            if (resolve) resolve(ok ? v : null);
        };
        input.addEventListener('input', () => {
            const v = input.value.trim();
            const problem = v && this._promptCheck ? this._promptCheck(v) : null;
            this.el('fpr-error').textContent = problem || '';
            this.el('fpr-ok').disabled = !v || !!problem;
        });
        this.el('fpr-ok').addEventListener('click', () => done(true));
        this.el('fpr-cancel').addEventListener('click', () => done(false));
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) done(false); });
        panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); done(false); }
            else if (e.key === 'Enter') { e.preventDefault(); done(true); }
            e.stopPropagation();
        });
    },

    prompt({ title, value = '', hint = '', ok = 'OK', check = null }) {
        this.el('fpr-title').textContent = title;
        this.el('fpr-hint').textContent = hint;
        this.el('fpr-ok').textContent = ok;
        this.el('fpr-error').textContent = '';
        this._promptCheck = check;
        const input = this.el('fpr-input');
        input.value = value;
        this.el('fpr-ok').disabled = !value;
        this.el('folder-prompt').classList.remove('hidden');
        input.focus();
        input.select();
        return new Promise(resolve => { this._promptResolve = resolve; });
    },

    // ---- Drag & drop ----

    dragStart(e, file) {
        const app = this.app;
        // (text picked in the name being edited on the tile, not the photo:
        // a drag of it went on to the system's drag of the file, and the
        // window stopped drawing till it ended, blank under the glass)
        if (e.target && e.target.closest && e.target.closest('.rename-inline, input, textarea')) {
            e.preventDefault();
            return;
        }
        if (!this.enabled() || app.fixedFiles) {
            e.preventDefault();
            return;
        }
        if (!app.selection.has(file)) {
            app.selection = new Set([file]);
            app.setCurrent(file);
            app.updateSelectionUI();
        }
        this.dragging = [...app.selection];
        // In the apps that can (dragOut): a real file drag, so they can be
        // dropped in Explorer, Finder or another app as well as here
        if (this.dragOut(e, file)) return;
        e.dataTransfer.effectAllowed = 'copyMove';
        e.dataTransfer.setData(this.DRAG_TYPE, String(this.dragging.length));
        if (typeof Windows !== 'undefined') Windows.addDragData(e, this.dragging); // for a drop in another window
        // The stack: up to three of their thumbnails fanned out, with how many
        const ghost = this.makeGhost(this.dragging, file);
        const stack = this.stackCanvas(this.dragging, file);
        if (stack) {
            ghost.textContent = '';
            ghost.className = 'drag-ghost drag-stack';
            ghost.appendChild(stack);
            e.dataTransfer.setDragImage(ghost, stack.width / 2, stack.height / 2);
        } else e.dataTransfer.setDragImage(ghost, 40, 40);
        document.body.classList.add('dragging-photos');
    },

    // The photos handed to the app as files (Host.has('dragOut')): it
    // starts the system's own drag of them, and this window and the others
    // (Windows.nativeDrag) still take them as photos where they're dropped
    // in jEditor. True: the page's own drag is called off
    dragOut(e, lead) {
        if (typeof Host === 'undefined' || !Host.has('dragOut') || !window.JEditorNative || !JEditorNative.dragOut) return false;
        const paths = this.dragging.map(f => Windows.pathOf(f));
        if (!paths.length || paths.some(p => !p)) return false;
        e.preventDefault();
        this.handed = { names: this.dragging.map(f => f.name), at: Date.now() };
        document.body.classList.add('dragging-photos');
        // Its picture: the stack of their thumbnails with how many, as in the
        // window (the system's own drag showed its plain file icon instead)
        // scale: its pixels to one of the window's, so it's the same size on
        // a sharp screen (a Mac's Retina)
        let icon = null, scale = 1;
        try {
            const c = this.stackCanvas(this.dragging, lead);
            if (c) { icon = c.toDataURL('image/png'); scale = c.width / this.STACK; }
        } catch (err) { /* a thumbnail it can't read: the app's own picture */ }
        // Over when it's dropped here, the app says so, or the pointer's
        // back with no button held (Electron doesn't say when it's over)
        const over = (ev) => { if (ev.type !== 'pointermove' || !(ev.buttons & 1)) this.dragEnd(); };
        this._nativeEnd = () => ['pointermove', 'pointerdown', 'focus'].forEach(t => window.removeEventListener(t, over, true));
        ['pointermove', 'pointerdown', 'focus'].forEach(t => window.addEventListener(t, over, true));
        Promise.resolve(JEditorNative.dragOut(paths, icon, scale)).catch(() => this.dragEnd());
        return true;
    },

    // A drop of files while the photos were handed to the app: they're ours
    // if they're the same photos (by name: a drop doesn't tell its paths at
    // once), and from a drag started not long ago
    ours(e) {
        const n = this.handed;
        if (!n || !e.dataTransfer) return false;
        const names = [...(e.dataTransfer.files || [])].map(f => f.name);
        return Date.now() - n.at < 10 * 60000 && names.length === n.names.length && names.every((x, i) => x === n.names[i]);
    },

    dragEnd() {
        if (this._nativeEnd) { this._nativeEnd(); this._nativeEnd = null; }
        this.handed = null;
        this.dragging = null;
        clearTimeout(this._unfoldTimer);
        this.setDropTarget(null);
        if (typeof Places !== 'undefined' && Places.setDrop) Places.setDrop(null);
        document.body.classList.remove('dragging-photos');
        const g = this.el('drag-ghost');
        if (g) g.remove();
    },

    // The dragged photos' picture: up to three thumbnails (those already
    // drawn: a drag can't wait), the first on top, the others fanned out
    // behind it, with the count on a badge when there's more than one.
    // A canvas, so the system's own drag can carry it too → null if none
    STACK: 112,
    stackCanvas(files, lead) {
        const app = this.app;
        const ready = (f) => {
            for (const holder of [f._gridEl, f._stripEl]) {
                const img = holder && holder.querySelector('img');
                if (img && img.complete && img.naturalWidth && img.src !== app.BLANK_THUMB) return img;
            }
            return null;
        };
        const shown = [lead, ...files.filter(f => f !== lead)].map(f => [f, ready(f)]).filter(([, img]) => img).slice(0, 3);
        if (!shown.length) return null;
        const S = this.STACK, dpr = Math.min(2, window.devicePixelRatio || 1);
        const c = document.createElement('canvas');
        c.width = c.height = Math.round(S * dpr);
        c.style.width = c.style.height = S + 'px';
        const g = c.getContext('2d');
        g.scale(dpr, dpr);
        const box = S * 0.68;
        // Back to front: the lead last, on top
        shown.slice().reverse().forEach(([f, img], i, all) => {
            const depth = all.length - 1 - i;
            const turn = (app.getDisplayRotation(f, 'thumb') || 0) * Math.PI / 180;
            const tilt = depth * -7 * Math.PI / 180;
            const k = box / Math.max(img.naturalWidth, img.naturalHeight);
            const w = img.naturalWidth * k, h = img.naturalHeight * k;
            g.save();
            g.translate(S / 2 - depth * 4, S / 2 + depth * 2);
            g.rotate(tilt + turn);
            g.shadowColor = 'rgba(0,0,0,0.35)';
            g.shadowBlur = 6;
            g.shadowOffsetY = 2;
            g.fillStyle = '#fff';
            g.fillRect(-w / 2 - 3, -h / 2 - 3, w + 6, h + 6);
            g.shadowColor = 'transparent';
            g.drawImage(img, -w / 2, -h / 2, w, h);
            g.restore();
        });
        if (files.length > 1) {
            const text = files.length > 999 ? '999+' : String(files.length);
            g.font = `600 ${Math.round(S * 0.12)}px system-ui, sans-serif`;
            const r = Math.max(S * 0.11, g.measureText(text).width / 2 + 6);
            const x = S - r - 4, y = r + 4;
            // (the accent, as the badge on the window's own drag was)
            g.fillStyle = getComputedStyle(document.body).getPropertyValue('--accent').trim() || '#2563eb';
            g.beginPath();
            g.arc(x, y, r, 0, Math.PI * 2);
            g.fill();
            g.fillStyle = '#fff';
            g.textAlign = 'center';
            g.textBaseline = 'middle';
            g.fillText(text, x, y + 1);
        }
        return c;
    },

    makeGhost(files, lead) {
        let g = this.el('drag-ghost');
        if (g) g.remove();
        g = document.createElement('div');
        g.id = 'drag-ghost';
        g.className = 'drag-ghost';
        const shown = [lead, ...files.filter(f => f !== lead)].slice(0, 3).reverse();
        shown.forEach((f, i) => {
            const img = document.createElement('img');
            img.src = f.thumbnailUrl || this.app.BLANK_THUMB;
            const tilt = (shown.length - 1 - i) * 6;
            img.style.transform = `rotate(${this.app.getDisplayRotation(f, 'thumb') - tilt}deg)`;
            g.appendChild(img);
        });
        if (files.length > 1) {
            const badge = document.createElement('span');
            badge.className = 'drag-count';
            badge.textContent = files.length;
            g.appendChild(badge);
        }
        document.body.appendChild(g);
        return g;
    },

    // Dropped where they all are already: nothing, copied or moved (no
    // "keep both" copies of a photo beside itself, no message: the drag
    // just ends). Copy to… still copies into the same folder, asked for
    canDropOn(path, copy) {
        if (path === undefined || !this.dragging) return false;
        if (!this.map.has(path)) return false;
        return this.dragging.some(f => this.dirOf(f) !== path);
    },

    setDropTarget(el, copy = false) {
        if (this._dropEl && this._dropEl !== el) {
            this._dropEl.classList.remove('drop-target');
            delete this._dropEl.dataset.dropLabel;
        }
        this._dropEl = el;
        if (el) {
            el.classList.add('drop-target');
            // From another window the photos can't be counted until they're dropped
            const n = this.dragging ? this.dragging.length : 1;
            const where = el.dataset.folderPath ? el.dataset.folderPath.split('/').pop() : (this.app.dirHandle ? this.app.dirHandle.name : '');
            el.dataset.dropLabel = `${copy ? 'Copy' : 'Move'} ${n === 1 ? '' : n + ' '}${where ? 'to ' + where : 'here'}`;
        }
    },

    // Moved or copied, as the system does it: Ctrl copies and Shift moves
    // (on a Mac, Option copies and ⌘ moves); else on the same drive they
    // move and onto another drive or card they're copied
    willCopy(e, sameDrive) {
        const mac = typeof Host !== 'undefined' && Host.platform() === 'mac';
        if (mac ? e.altKey : e.ctrlKey) return true;
        if (mac ? e.metaKey : e.shiftKey) return false;
        return !sameDrive;
    },

    initDrag() {
        // (the project's own folders are on its drive: moved, unless a key says copy)
        const isCopy = (e) => this.willCopy(e, true);
        // Capture phase: the page's own drag handlers stop propagation
        // A place in the sidebar (a drive, a pinned folder, a project's
        // folder): moved there on the project's drive, copied onto another
        // (the keys can say otherwise)
        const place = (e) => typeof Places !== 'undefined' && Host.has('places') ? Places.photoDropAt(e) : null;
        const isMove = (e, at) => !this.willCopy(e, Places.sameDrive(Places.current(), at.copy));
        document.addEventListener('dragover', (e) => {
            if (!this.dragging) return;
            const at = !(e.target.closest && e.target.closest('[data-folder-path]')) && place(e);
            if (at) {
                this.setDropTarget(null);
                const move = isMove(e, at);
                Places.setDrop({ ...at, photos: this.dragging.length, move });
                e.preventDefault();
                // (handed to the app, the system's drag allows copying only,
                // so a drop in Explorer never takes them out of the project:
                // whether they're moved here is ours to say, by the keys)
                e.dataTransfer.dropEffect = move && !this.handed ? 'move' : 'copy';
                return;
            }
            if (typeof Places !== 'undefined') Places.setDrop(null);
            const copy = isCopy(e);
            const t = e.target.closest && e.target.closest('[data-folder-path]');
            const ok = !!t && this.canDropOn(t.dataset.folderPath, copy);
            this.setDropTarget(ok ? t : null, copy);
            // (handed to the app: anywhere else is the page's, as for any files)
            if (this.handed && !ok) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = ok ? (copy || this.handed ? 'copy' : 'move') : 'none';
            // Hovering a folded folder unfolds it
            if (ok && t.classList.contains('fr-row') && !this.opened.has(t.dataset.folderPath) && this.children(t.dataset.folderPath).length) {
                if (this._unfoldFor !== t.dataset.folderPath) {
                    clearTimeout(this._unfoldTimer);
                    this._unfoldFor = t.dataset.folderPath;
                    this._unfoldTimer = setTimeout(() => {
                        this.opened.add(this._unfoldFor);
                        this.render();
                    }, 700);
                }
            } else {
                clearTimeout(this._unfoldTimer);
                this._unfoldFor = null;
            }
        }, true);
        // Capture phase too: before the page's open-a-dropped-folder handler
        document.addEventListener('drop', (e) => {
            if (!this.dragging) return;
            // Handed to the app, and these aren't those photos (it ended
            // without our hearing): files from outside, as any others
            if (this.handed && !this.ours(e)) { this.dragEnd(); return; }
            const files = this.dragging;
            const at = !(e.target.closest && e.target.closest('[data-folder-path]')) && place(e);
            if (at) {
                e.preventDefault();
                e.stopPropagation();
                const move = isMove(e, at);
                this.dragEnd();
                Places.dropPhotos(files, at.copy, { move });
                return;
            }
            const copy = isCopy(e);
            const t = e.target.closest && e.target.closest('[data-folder-path]');
            const path = t && t.dataset.folderPath;
            const ok = !!t && this.canDropOn(path, copy);
            if (this.handed && !ok) { this.dragEnd(); e.preventDefault(); e.stopPropagation(); return; }
            e.preventDefault();
            e.stopPropagation();
            this.dragEnd();
            if (ok) this.relocate(files, path, { copy, drop: true });
        }, true);
        document.addEventListener('dragend', () => { if (this.dragging) this.dragEnd(); });
        // The app's drag of them is over (the Windows app says so)
        window.addEventListener('jeditor-photo-drag-end', () => { if (this.handed) this.dragEnd(); });
    }
};
