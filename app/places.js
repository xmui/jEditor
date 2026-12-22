// The sidebar's places (the apps): projects, pinned folders and the
// drives on this PC. In the sidebar under the open project's folders, and
// on the start screen (All projects…).
//
// The sidebar (docked, 2.0.0): the open project's name is the heading over
// its folders, and a click on it opens the project picker (Picker, below):
// find any project as you type, your recent ones first. Under the folders,
// Recents (the last projects opened, the open one left out, as it's the
// heading), then Pinned and the drives, each with the room left on it.
// Right-click a project's name (the heading, or a row in Recents or the
// picker) for Rename… in place, Show in Explorer and the rest.
//
// On the start screen's All projects… (start-places):
//
//   Projects   every project in your projects folder (chosen the first
//              time, changed from the section's header), the pinned ones
//              first, then newest first, with how many photos and when it
//              last changed. Three show; Show more lists the rest. Search
//              and New project are icons in the heading. Then recent
//              projects opened from elsewhere.
//   Pinned     folders pinned here that aren't projects. They open out
//              like Explorer's.
//   This PC    the drives. A USB drive plugged in while jEditor is open is
//              marked New, and can be ejected from here. A disc in a drive
//              shows with its room, a blank one too (a click burns the
//              project onto it: disc.js). On a Mac (Locations)
//              the Photos library too (photosLibrary): it opens out like a
//              drive to Favourites, Recently added and the albums, and each
//              opens as the project, read-only.
//
// Clicking a folder opens it as the project, straight away; the caret opens
// it out to show what's inside. A drive opens out when clicked.
// Above it all in the sidebar, the open project's card: its name, where it
// is, how many photos, Scan, and Show in Explorer (in jEditor's own look,
// just its name: the rest is in its … and its right-click menu).

const Places = {
    KEY_DIR: 'jeditor.projectsFolder',
    KEY_PINS: 'jeditor.pins',
    KEY_FLASH: 'jeditor.flashShown', // flash drives shown in Recent and Home: their volume ids
    KEY_CLOSED: 'jeditor.sidebarClosed',
    SHOWN: 3, // projects listed before "Show more"
    RECENT: 4, // projects under Recents in the sidebar

    expanded: new Set(), // folders opened out (paths, lowercase)
    listings: new Map(), // path → its folders (listDir)
    counts: new Map(),   // path → photos in it and below
    fresh: new Set(),    // drives plugged in since jEditor started, not yet looked at
    query: '',
    showAll: false,
    searching: false, // the search box shown (the icon in the heading)
    drives: null,
    projects: null,      // the projects folder's folders

    icons: {
        folder: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>',
        project: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/></svg>',
        pin: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 17v5"/><path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16h14v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z"/></svg>',
        usb: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="7" y="9" width="10" height="13" rx="2"/><path d="M9 9V3h6v6"/><path d="M11 5.5h.01M13 5.5h.01"/></svg>',
        disk: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="13" width="20" height="8" rx="2"/><path d="M5.5 13 8 4h8l2.5 9"/><path d="M17 17h.01"/></svg>',
        network: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="7" rx="2"/><path d="M7 6.5h.01"/><path d="M12 10v5"/><path d="M4 19h16"/><circle cx="12" cy="17" r="2"/></svg>',
        export: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V3"/><path d="m7 8 5-5 5 5"/><path d="M20 15v4a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-4"/></svg>',
        photos: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7.5" r="3.5"/><circle cx="12" cy="16.5" r="3.5"/><circle cx="7.5" cy="12" r="3.5"/><circle cx="16.5" cy="12" r="3.5"/></svg>',
        album: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 3h10"/><circle cx="9" cy="10" r="1.5"/><path d="m21 15-4-4-9 8"/></svg>',
        heart: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/></svg>',
        clock: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
        cd: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2"/></svg>',
        caret: '<svg width="10" height="10" viewBox="0 0 10 10"><path d="M3 1.5 6.5 5 3 8.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        chev: '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>',
        eject: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 15h14L12 7z"/><path d="M5 19h14"/></svg>',
        scan: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 13h16"/><path d="M6 13V5a1 1 0 0 1 1-1h7l4 4v5"/><path d="M5 17h14a1 1 0 0 1 1 1v1a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1v-1a1 1 0 0 1 1-1z"/></svg>',
        reveal: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h7v7"/><path d="M10 14 21 3"/><path d="M21 14v7H3V3h7"/></svg>',
        split: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/></svg>',
        plus: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
        search: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
        down: '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>',
        rename: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z"/><path d="m15 5 4 4"/></svg>',
        more: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><circle cx="5" cy="12" r="1.25" fill="currentColor"/><circle cx="12" cy="12" r="1.25" fill="currentColor"/><circle cx="19" cy="12" r="1.25" fill="currentColor"/></svg>'
    },

    el(id) { return document.getElementById(id); },
    native() { return FolderCache.native(); },
    key(p) { return String(p || '').toLowerCase(); },
    // Paths are the app's own: "D:\\Orders" on Windows, "/Volumes/…" on a Mac
    sep(p) { return String(p || '').includes('\\') ? '\\' : '/'; },
    // A drive's top folder (a row in This PC / Locations), not a folder on it
    isDrive(path) {
        return (this.drives || []).some(d => this.key(d.path).replace(/[\\/]+$/, '') === this.key(path).replace(/[\\/]+$/, '')) ||
            /^[a-z]:\\?$/i.test(path) || /^\\\\[^\\]+\\[^\\]+\\?$/.test(path);
    },
    // Opens in a new window: Ctrl+click on Windows, ⌘-click on a Mac (where
    // Ctrl+click is the right-click), or the middle button
    newWindowClick(e) {
        return Host.has('windows') && (e.button === 1 || (Host.mac() ? e.metaKey : e.ctrlKey));
    },
    // The Photos library (an album's path is "photos-library:<id>"; the
    // whole library's is "photos-library:")
    LIBRARY: 'photos-library:',
    isLibrary(path) { return String(path || '').startsWith(this.LIBRARY); },
    esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },

    init(app) {
        this.app = app;
        if (!Host.has('places')) return;
        this.boxes = [this.el('sb-places'), this.el('start-places')].filter(Boolean);
        for (const box of this.boxes) {
            box.addEventListener('click', (e) => this.onClick(e));
            // A double-click on a folder you're browsing opens it as the project
            box.addEventListener('dblclick', (e) => {
                const main = e.target.closest('.sb-main[data-act="toggle"]');
                const row = main && main.closest('.sb-row');
                if (row && row.dataset.path) this.open(row.dataset.path);
            });
            box.addEventListener('auxclick', (e) => { if (e.button === 1) this.onClick(e); });
            // Right-click a folder: open, rename, show in Explorer, pin
            box.addEventListener('contextmenu', (e) => {
                const row = e.target.closest('.sb-row');
                // The Projects or Recents heading: New project…
                if (!row && e.target.closest('.sb-sec[data-sec="projects"], .sb-sec[data-sec="recents"]')) {
                    e.preventDefault();
                    e.stopPropagation();
                    return this.app.openContextMenu([['New project…', () => this.newProject()]], e.clientX, e.clientY);
                }
                if (!row || !row.dataset.path || row.querySelector('.sb-rename')) return;
                e.preventDefault();
                e.stopPropagation();
                const items = this.rowItems(row);
                if (items.length) this.app.openContextMenu(items, e.clientX, e.clientY);
            });
            // Esc in the search box: emptied and hidden
            box.addEventListener('keydown', (e) => {
                if (e.key !== 'Escape' || !e.target.classList.contains('sb-search')) return;
                e.preventDefault();
                e.stopPropagation();
                this.searching = false;
                this.query = '';
                this.draw();
            });
            box.addEventListener('input', (e) => {
                if (!e.target.classList.contains('sb-search')) return;
                this.query = e.target.value;
                this.boxes.forEach(b => { const s = b.querySelector('.sb-search'); if (s && s !== e.target) s.value = this.query; });
                this.drawProjects();
            });
        }
        this.el('sb-card').addEventListener('click', (e) => {
            const b = e.target.closest('button[data-act]');
            if (!b || e.target.closest('.sb-rename')) return;
            if (b.dataset.act === 'more') {
                e.stopPropagation();
                const r = b.getBoundingClientRect();
                this.app.openContextMenu(this.cardItems(), r.left, r.bottom + 4);
            } else if (b.dataset.act === 'picker') {
                e.stopPropagation();
                Picker.toggle(b);
            } else this.cardAction(b.dataset.act);
        });
        // Right-click the project: everything its buttons do
        this.el('sb-card').addEventListener('contextmenu', (e) => {
            if (!this.app.dirHandle || e.target.closest('.sb-rename')) return;
            e.preventDefault();
            e.stopPropagation();
            Picker.close();
            this.app.openContextMenu(this.cardItems(), e.clientX, e.clientY);
        });
        // Right-click the sidebar's empty space: a new project, and a new
        // folder in the open one
        this.el('folder-rail').addEventListener('contextmenu', (e) => {
            if (e.defaultPrevented || e.target.closest('.fr-row, .sb-row, .sb-card, .mode-seg, button, input')) return;
            e.preventDefault();
            const items = [['New project…', () => this.newProject()]];
            if (this.app.dirHandle) items.push(['New folder…', () => Folders.newFolder('')]);
            this.app.openContextMenu(items, e.clientX, e.clientY);
        });
        Picker.init(this);
        this.initDrag();
        addEventListener('jeditor-drives', () => this.drivesChanged());
        this.refresh();
    },

    // ---- Stored choices ----

    get(key, fallback) {
        try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v === null ? fallback : v; } catch (e) { return fallback; }
    },
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private */ }
    },
    projectsDir() { return this.get(this.KEY_DIR, null); },
    pins() { return this.get(this.KEY_PINS, []); },

    // ---- Flash drives (flashDrives: the apps) ----
    //
    // A USB stick or a memory card (the app says: flash, with the volume's
    // own id, the same whatever letter or name it gets) comes and goes, so
    // what's opened from one isn't kept in Recent or on Home, unless that
    // drive's right-click menu has Show in Recents and Home ticked. Hard
    // drives, inside the computer or plugged in, are kept as any folder is.
    // Ticked off again, what was kept from it is hidden, not forgotten.
    flashOf(path) {
        if (!path || !Host.has('flashDrives')) return null;
        return (this.drives || []).find(d => d.flash && d.id && this.within(path, d.path)) || null;
    },
    flashShown(id) { return this.get(this.KEY_FLASH, []).includes(id); },
    setFlashShown(id, on) {
        const ids = this.get(this.KEY_FLASH, []).filter(x => x !== id);
        if (on) ids.push(id);
        this.set(this.KEY_FLASH, ids);
        if (typeof Recents !== 'undefined') Recents.render();
        this.draw();
    },
    closed() { return new Set(this.get(this.KEY_CLOSED, [])); },

    // ---- Loading ----

    // Everything again: drives, pins, the projects list
    async refresh() {
        const native = this.native();
        const dir = this.projectsDir();
        const [places, projects] = await Promise.all([
            native.places().catch(() => ({ drives: [], home: [] })),
            dir ? native.listProjects(dir).then(l => FolderCache.keepProjects(l), () => null) : Promise.resolve(null)
        ]);
        if (this.drives === null) this.known = new Set(places.drives.map(d => this.key(d.path)));
        this.drives = places.drives;
        this.projects = projects;
        await this.draw();
    },

    async listing(path) {
        const k = this.key(path);
        if (!this.listings.has(k)) {
            try {
                const l = await this.native().listDir(path);
                // jEditor's own folders (.jeditor, the cache) aren't shown
                if (l && Array.isArray(l.folders)) l.folders = l.folders.filter(f => !FolderCache.isDataName(f.name));
                this.listings.set(k, l);
            } catch (e) {
                this.listings.set(k, { folders: [], gone: true });
            }
        }
        return this.listings.get(k);
    },

    // ---- Drawing ----

    async draw() {
        if (!this.boxes || !this.boxes.length) return;
        // A slower draw started earlier doesn't overwrite a newer one
        const gen = this._drawGen = (this._drawGen || 0) + 1;
        // The open project's path first: it heads the sidebar, not in Recents
        if (this.app.dirHandle) this._currentPath = await FolderCache.orderPath(this.app).catch(() => this._currentPath);
        const html = await this.html();
        if (gen !== this._drawGen) return;
        for (const box of this.boxes) {
            // (a name being renamed in place is kept until it's done)
            if (box.querySelector('.sb-rename')) continue;
            const search = box.querySelector('.sb-search');
            const focused = search && document.activeElement === search;
            const pos = focused ? search.selectionStart : 0;
            box.innerHTML = box.id === 'sb-places' ? html.sidebar : html.start;
            if (focused) {
                const s = box.querySelector('.sb-search');
                s.focus();
                s.setSelectionRange(pos, pos);
            }
        }
        this.drawCard();
        this.loadCounts();
    },

    // Only the projects list (typing in search)
    async drawProjects() {
        const html = await this.projectRows();
        for (const box of this.boxes) {
            const list = box.querySelector('.sb-projects');
            if (list) list.innerHTML = html;
        }
        this.loadCounts();
    },

    async html() {
        const closed = this.closed();
        const section = (id, title, extra, body) =>
            `<div class="sb-sec${closed.has(id) ? ' closed' : ''}" data-sec="${id}">` +
            `<button class="sb-sec-btn" data-act="section" data-sec="${id}" aria-expanded="${!closed.has(id)}"><span class="sb-sec-caret">${this.icons.caret}</span>${title}</button>${extra}</div>` +
            (closed.has(id) ? '' : `<div class="sb-sec-body">${body}</div>`);

        const dir = this.projectsDir();
        const dirName = dir ? (dir.split(/[\\/]/).filter(Boolean).pop() || dir) : '';
        // The search box: shown by its icon in the heading, or while there's something in it
        const searching = this.searching || !!this.query;
        const projects = dir
            ? `<input class="field sm sb-search" type="search" placeholder="Search projects" value="${this.esc(this.query)}" aria-label="Search projects" spellcheck="false" autocomplete="off"${searching ? '' : ' hidden'}>` +
              `<div class="sb-projects">${await this.projectRows()}</div>`
            : `<button class="btn secondary sb-choose" data-act="choose" title="${FolderMove.ADVICE}">Choose your projects folder…</button>`;
        const elsewhere = await this.elsewhereRows();

        const pins = await this.pinRows(), pinsAll = await this.pinRows({ every: true });
        const drives = await this.driveRows() + await this.libraryRows();
        // Nothing pinned yet: no section (the pin by a folder's name adds one)
        const pc = section('pc', Host.platform() === 'windows' ? 'This PC' : 'Locations', '', drives || '<p class="sb-help">No drives found</p>');
        const rest = (pins ? section('pinned', 'Pinned', '', pins) : '') + pc;
        const restAll = (pinsAll ? section('pinned', 'Pinned', '', pinsAll) : '') + pc;
        // The sidebar: the last projects opened, then Show all… (the picker)
        const recent = await this.recentRows();
        return {
            start: section('projects', 'Projects',
                dir ? `<button class="sb-sec-link" data-act="choose" title="${this.esc(dir)} — click to choose another folder">${this.esc(dirName)}</button>` +
                    `<button class="sb-sec-icon${searching ? ' on' : ''}" data-act="search" title="Search projects" aria-label="Search projects" aria-pressed="${searching}">${this.icons.search}</button>` +
                    `<button class="sb-sec-icon" data-act="newproject" title="New project: a new folder in ${this.esc(dirName)}, opened" aria-label="New project">${this.icons.plus}</button>` : '',
                projects + (elsewhere ? `<div class="sb-sub">Opened from elsewhere</div>${elsewhere}` : '')) + rest,
            sidebar: (recent ? section('recents', 'Recents', '', recent +
                `<button class="sb-all" data-act="picker" title="Every project, to find one by name">Show all…</button>`) : '') + restAll
        };
    },

    // The last projects opened, newest first (the open one left out: it's
    // the heading). withCurrent: it first. every: the projects folder's
    // others after them (the picker's All projects… and search)
    async recentProjects({ withCurrent = false, every = false } = {}) {
        const cur = this.key(this.current());
        const out = [], seen = new Set(cur && !withCurrent ? [cur] : []);
        if (cur && withCurrent) {
            seen.add(cur);
            out.push({ path: this.current(), name: this.app.dirHandle.name, current: true });
        }
        const recents = Recents.shown(await Recents.list().catch(() => []));
        for (const r of recents) {
            const path = (r.path || await this.native().folderPath(r.handle).catch(() => null));
            if (!path || seen.has(this.key(path))) continue;
            seen.add(this.key(path));
            out.push({ path, name: r.name, recent: r.id, at: r.openedAt });
        }
        for (const p of every ? this.projects || [] : []) {
            if (seen.has(this.key(p.path))) continue;
            seen.add(this.key(p.path));
            out.push({ path: p.path, name: p.name, at: p.modified });
        }
        return out;
    },

    async recentRows() {
        const list = (await this.recentProjects()).slice(0, this.RECENT);
        return list.map(p => this.row({
            path: p.path, name: p.name, icon: this.icons.project, count: true, cls: 'sb-recent',
            title: `${p.path} — opened ${this.when(p.at).toLowerCase()}`, attrs: p.recent ? ` data-recent="${this.esc(p.recent)}"` : ''
        })).join('');
    },

    // When: "Today", "Yesterday", "Mon", "Oct 3"
    when(ms) {
        return Recents.when(ms);
    },

    current() {
        return this.app.dirHandle ? this._currentPath : null;
    },

    row({ path, name, icon, depth = 0, caret = false, open = false, meta = '', count = false, cls = '', title = '', act = 'open', pin = null, extra = '', drive = false, sub = '', attrs = '' }) {
        const k = this.key(path);
        const cur = this.key(this.current()) === k;
        const countText = count ? this.countText(path) : '';
        // A folder drags (onto a drive copies it, onto the sidebar pins it); a drive doesn't
        return `<div class="fr-row sb-row${cur ? ' active' : ''} ${cls}"${drive ? '' : ' draggable="true"'} style="--depth:${depth}" data-path="${this.esc(path)}"${attrs}>` +
            (caret ? `<button class="fr-caret${open ? ' open' : ''}" data-act="toggle" tabindex="-1" title="${open ? 'Fold' : 'Show what\'s inside'}">${this.icons.caret}</button>` : '<span class="fr-caret fr-spacer"></span>') +
            `<button class="sb-main" data-act="${act}" title="${this.esc((title || path) + (act === 'open' && Host.has('windows') ? Host.say(' — Ctrl+click opens it in a new window') : ''))}"><span class="sb-icon">${icon}</span>${sub ? `<span class="sb-text"><span class="fr-name">${this.esc(name)}</span>${sub}</span>` : `<span class="fr-name">${this.esc(name)}</span>`}</button>` +
            extra +
            (pin !== null ? `<button class="sb-pin${pin ? ' on' : ''}" data-act="${pin ? 'unpin' : 'pin'}" title="${pin ? 'Unpin' : 'Pin to the sidebar'}">${this.icons.pin}</button>` : '') +
            (meta ? `<span class="sb-meta">${this.esc(meta)}</span>` : '') +
            (count ? `<span class="fr-count" data-count="${this.esc(path)}">${countText}</span>` : '') +
            `</div>`;
    },

    // A folder and, if opened out, what's inside it. Clicking a project
    // (opts.project) opens it; any other folder only opens out, so browsing
    // (a drive, the folder all the projects are in) never loads one by
    // mistake: Open (or a double-click) makes it the project
    async tree(path, name, depth, opts = {}) {
        const open = this.expanded.has(this.key(path));
        const row = { ...(opts.row || {}) };
        if (!opts.project) {
            row.act = 'toggle';
            row.extra = `<button class="sb-open" data-act="open" title="${this.esc(Host.say(`Open ${name} as the project (or double-click it${Host.has('windows') ? '; Ctrl+click: in a new window' : ''})`))}">Open</button>` + (row.extra || '');
        }
        let html = this.row({ path, name, icon: opts.icon || this.icons.folder, depth, caret: true, open, count: opts.count !== false, ...row });
        if (open) {
            const l = await this.listing(path);
            const kids = (l.folders || []).slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            for (const k of kids) html += await this.tree(k.path, k.name, depth + 1, { row: { pin: this.isPinned(k.path) } });
            if (!kids.length) html += `<div class="sb-empty" style="--depth:${depth + 1}">${l.gone ? 'Not there any more' : 'No folders inside'}</div>`;
        }
        return html;
    },

    async projectRows() {
        if (!this.projects) {
            return this.projectsDir() ? '<p class="sb-help">The projects folder isn\'t there. Is the drive connected?</p>' : '';
        }
        const q = this.query.trim().toLowerCase();
        // The pinned ones first (each lot newest first, as they come)
        const all = this.projects.filter(p => this.isPinned(p.path)).concat(this.projects.filter(p => !this.isPinned(p.path)));
        const list = q ? all.filter(p => p.name.toLowerCase().includes(q)) : all;
        const shown = q || this.showAll ? list : list.slice(0, this.SHOWN);
        let html = '';
        for (const p of shown) {
            html += await this.tree(p.path, p.name, 0, { project: true, icon: this.icons.project, row: { meta: this.when(p.modified), pin: this.isPinned(p.path) } });
        }
        if (!list.length) html += `<p class="sb-help">${q ? 'No project matches' : 'No projects in this folder yet'}</p>`;
        // Show more, and Show less once it's open
        if (!q && list.length > this.SHOWN) html += `<button class="link-btn sb-more${this.showAll ? ' open' : ''}" data-act="all" aria-expanded="${this.showAll}" title="${this.showAll ? `The first ${this.SHOWN}` : `All ${list.length.toLocaleString()} projects`}">${this.showAll ? 'Show less' : 'Show more'}${this.icons.down}</button>`;
        return html;
    },

    // Recent projects that aren't in the projects folder
    async elsewhereRows() {
        const dir = this.key(this.projectsDir());
        const recents = Recents.shown(await Recents.list().catch(() => []));
        const out = [];
        for (const r of recents) {
            const path = (r.path || await this.native().folderPath(r.handle).catch(() => null));
            // (inside the projects folder: listed there already)
            if (!path || (dir && this.within(path, dir) && this.key(path).replace(/[\\/]+$/, '') !== dir.replace(/[\\/]+$/, ''))) continue;
            out.push(this.row({ path, name: r.name, icon: this.icons.project, meta: this.when(r.openedAt), count: true }));
            if (out.length >= 5) break;
        }
        return out.join('');
    },

    isPinned(path) {
        return this.pins().some(p => this.key(p.path) === this.key(path));
    },

    async pinRows({ every = false } = {}) {
        const seen = new Set();
        let html = '';
        // (a pinned project is first in Projects: not again here. The
        // sidebar has no Projects list, so there it's here: every)
        const projects = new Set(every ? [] : (this.projects || []).map(p => this.key(p.path)));
        for (const p of this.pins()) {
            seen.add(this.key(p.path));
            if (projects.has(this.key(p.path))) continue;
            html += await this.tree(p.path, p.name, 0, { icon: this.icons.pin, row: { pin: true, cls: 'sb-pinned' } });
        }
        return html;
    },

    async driveRows() {
        const drives = (this.drives || []).slice().sort((a, b) => a.path.localeCompare(b.path));
        let html = '';
        for (const d of drives) {
            const k = this.key(d.path);
            const usb = d.kind === 'usb';
            const fmt = (n) => this.app.formatBytes(n);
            // Each drive says how much room it has left, under its name, with
            // a bar of how full it is (low, in red: under a tenth free)
            const used = d.total ? Math.min(100, Math.max(0, Math.round((1 - d.free / d.total) * 100))) : 0;
            // (a disc: only one with room for more says how much)
            const disc = d.kind === 'cd';
            const sub = d.total > 0 && (!disc || d.blank || d.open)
                ? `<span class="sb-free${d.free < d.total / 10 && !disc ? ' low' : ''}"><span class="sb-free-bar"><span style="width:${used}%"></span></span>${this.short(d.free)} free</span>`
                : '';
            const extra = (this.fresh.has(k) ? '<span class="sb-new-badge">New</span>' : '') +
                (usb ? `<button class="sb-eject" data-act="eject" title="Eject ${this.esc(d.name)}">${this.icons.eject}</button>` : '');
            // A blank disc has nothing to open out: a click burns the project onto it
            if (disc && d.blank) {
                html += this.row({ path: d.path, name: d.name, icon: this.icons.cd, act: 'burn', drive: true, sub, extra,
                    title: Host.has('burn') && this.current() ? `Burn ${this.app.dirHandle.name} to this disc` : `${d.name} — ${fmt(d.free)} free` });
                continue;
            }
            html += await this.tree(d.path, d.name, 0, {
                icon: this.icons[d.kind] || this.icons.disk, count: false,
                row: { act: 'toggle', cls: usb ? 'sb-usb' : disc ? 'sb-cd' : '', extra, sub, drive: true, title: `${d.name}${d.total ? ` — ${fmt(d.free)} free of ${fmt(d.total)}` : ''}` }
            });
        }
        return html;
    },

    // The Photos library, under the drives: opened out, its albums. The
    // first time it's opened out macOS asks whether jEditor may see it.
    async libraryRows() {
        if (!Host.has('photosLibrary')) return '';
        const root = this.LIBRARY;
        const open = this.expanded.has(this.key(root));
        let html = this.row({
            path: root, name: 'Photos library', icon: this.icons.photos, caret: true, open, act: 'toggle', drive: true,
            title: 'The Photos library: its albums, to look through (read-only)',
            extra: `<button class="sb-open" data-act="open" title="Open the whole Photos library (or double-click it)">Open</button>`
        });
        if (!open) return html;
        const native = this.native();
        let status = await native.photosAccess(false).catch(() => 'denied');
        if (status === 'ask' && this._libraryAsked !== true) {
            this._libraryAsked = true;
            status = await native.photosAccess(true).catch(() => 'denied');
        }
        if (status !== 'granted' && status !== 'limited') {
            return html + `<div class="sb-empty" style="--depth:1">${status === 'ask' ? 'macOS hasn\'t said yet whether jEditor may see it' : 'jEditor isn\'t allowed to see it'} · <button class="sb-sec-link" data-act="library-settings">${status === 'ask' ? 'Allow…' : 'Open Settings'}</button></div>`;
        }
        if (!this.libraryList) {
            try { this.libraryList = await native.photosCollections(); } catch (e) { this.libraryList = []; }
        }
        const names = { favourites: 'Favorites', recent: 'Recently added' };
        const icons = { favourites: this.icons.heart, recent: this.icons.clock };
        for (const c of this.libraryList) {
            html += this.row({
                path: root + c.id, name: names[c.kind] || c.name, icon: icons[c.kind] || this.icons.album, depth: 1, drive: true,
                meta: c.count ? c.count.toLocaleString() : '', title: `${names[c.kind] || c.name}: ${c.count.toLocaleString()} photo${c.count === 1 ? '' : 's'} (read-only)`
            });
        }
        if (!this.libraryList.length) html += `<div class="sb-empty" style="--depth:1">No albums</div>`;
        return html;
    },

    // An album of the Photos library (its path), opened as the project
    async openLibrary(path) {
        // May jEditor see it? macOS asks the first time; once it's said
        // no, System Settings is where to allow it
        const native = this.native();
        let status = await native.photosAccess(false).catch(() => 'denied');
        if (status === 'ask') status = await native.photosAccess(true).catch(() => 'denied');
        if (status !== 'granted' && status !== 'limited') {
            const go = await UI.confirm({
                title: 'jEditor isn\'t allowed to see the Photos library',
                message: 'Allow it in System Settings → Privacy & Security → Photos, then open it again.',
                ok: 'Open Settings', cancel: 'Not now'
            });
            if (go) await native.openPermissionSettings('photos').catch(() => { });
            return;
        }
        // Allowed just now: its albums, as they are
        if (!this.libraryList) {
            try { this.libraryList = await native.photosCollections(); } catch (e) { this.libraryList = null; }
            this.draw();
        }
        const id = path.slice(this.LIBRARY.length);
        const c = (this.libraryList || []).find(x => x.id === id);
        const name = !id ? 'Photos library' : c ? ({ favourites: 'Favorites', recent: 'Recently added' }[c.kind] || c.name) : 'Album';
        try {
            await this.app.openDirectory(await this.native().photosAlbum(id, name), { library: true });
        } catch (e) {
            UI.alert({ title: 'Couldn\'t open it', message: e.message });
        }
    },

    // "12 GB", "850 MB": short enough for a row
    short(n) {
        if (!(n >= 0)) return '';
        const gb = n / (1024 * 1024 * 1024);
        if (gb >= 1000) return `${(gb / 1024).toFixed(1)} TB`;
        if (gb >= 10) return `${Math.round(gb)} GB`;
        if (gb >= 1) return `${gb.toFixed(1)} GB`;
        return `${Math.round(n / (1024 * 1024))} MB`;
    },

    // ---- Photo counts, filled in as they come ----

    loadCounts() {
        // Rows built before counts came in (a draw waits on the lists) get
        // the ones known now: only the missing ones are counted below
        this.fillCounts();
        clearTimeout(this._countTimer);
        this._countTimer = setTimeout(async () => {
            const want = new Set();
            for (const box of this.boxes) {
                box.querySelectorAll('[data-count]').forEach(s => { if (!this.counts.has(this.key(s.dataset.count))) want.add(s.dataset.count); });
            }
            const paths = [...want];
            for (let i = 0; i < paths.length; i += 12) {
                const chunk = paths.slice(i, i + 12);
                let r;
                try { r = await this.native().countPhotos(chunk); } catch (e) { return; }
                this.limit = r.limit;
                chunk.forEach((p, j) => this.counts.set(this.key(p), r.counts[j]));
                this.fillCounts();
            }
        }, 50);
    },

    fillCounts() {
        for (const box of this.boxes) {
            box.querySelectorAll('[data-count]').forEach(s => {
                const t = this.countText(s.dataset.count);
                if (t) s.textContent = t;
            });
        }
    },

    // Photos in a folder: counting stops at the limit ("1,000+"), but the
    // open project's are all known, so it has its real number
    countText(path) {
        const k = this.key(path);
        if (k === this.key(this.current()) && !this.app.isLoading && this.app.files.length) return this.app.files.length.toLocaleString();
        const c = this.counts.get(k);
        if (c === undefined || c < 0) return '';
        return c >= (this.limit || 1000) ? `${c.toLocaleString()}+` : c.toLocaleString();
    },

    // ---- The open project's card ----

    async drawCard() {
        const card = this.el('sb-card');
        const app = this.app;
        if (!card || card.querySelector('.sb-rename')) return;
        if (!app.dirHandle) {
            card.innerHTML = '';
            return;
        }
        const where = await FolderCache.orderPath(app).catch(() => null);
        this._currentPath = where;
        // (renamed in place since: kept until it's done)
        if (card.querySelector('.sb-rename') || !app.dirHandle) return;
        // The Photos library: the album's name, nothing to rename, show or export
        const path = this.isLibrary(where) ? null : where;
        let bytes = 0;
        for (const f of app.files) bytes += f.size || 0;
        const n = app.files.length;
        card.innerHTML =
            // The name: a click opens the project picker (to switch project,
            // or find one); a right-click renames it, and the rest
            `<button class="sb-card-name" data-act="picker" aria-haspopup="dialog" aria-expanded="false" title="${this.esc(app.dirHandle.name)} — switch project, or find one (right-click to rename it)">${this.icons.project}<span>${this.esc(app.dirHandle.name)}</span><span class="sb-card-chev">${this.icons.chev}</span></button>` +
            // jEditor's own look keeps the card to its name: its buttons are
            // in this menu (cardItems). The themes show the buttons instead
            `<button class="btn ghost icon sm sb-card-more" data-act="more" title="More: ${Host.has('scan') ? 'scan, ' : ''}${path && Host.has('reveal') ? Host.words().files + ', ' : ''}export" aria-label="More" aria-haspopup="menu">${this.icons.more}</button>` +
            (path ? `<div class="sb-card-path" title="${this.esc(path)}">${this.esc(path)}</div>` : '') +
            (app.library ? `<div class="sb-card-path">Photos library</div>` : '') +
            `<div class="sb-card-meta">${n.toLocaleString()} photo${n === 1 ? '' : 's'} · ${app.formatBytes(bytes)}</div>` +
            `<div class="sb-card-btns">` +
            (Host.has('scan') ? `<button class="btn primary sm" data-act="scan">${this.icons.scan}Scan</button>` : '') +
            (path && Host.has('reveal') ? `<button class="btn secondary sm" data-act="reveal" title="${Host.say('Show in {files}')}">${this.icons.reveal}${Host.words().files}</button>` : '') +
            (Host.has('windows') ? `<button class="btn ghost icon sm" data-act="split" title="Split: this project and another window side by side">${this.icons.split}</button>` : '') +
            (path ? `<button class="btn ghost icon sm sb-card-pin${this.isPinned(path) ? ' on' : ''}" data-act="pin" title="${this.isPinned(path) ? 'Unpin' : 'Pin to the sidebar'}">${this.icons.pin}</button>` : '') +
            `</div>` +
            // Taking it off this computer: a USB drive, a disc, copies (export.js)
            (path ? `<button class="btn secondary sm sb-card-export" data-act="export" title="Copy it to a USB drive or card${Host.has('burn') ? ', burn it to a disc' : ''}, or export copies of the photos">${this.icons.export}Export<span>${Host.has('places') ? 'USB drive' : ''}${Host.has('burn') ? ' · disc' : ''} · copies</span></button>` : '');
        // The current project is marked in the lists
        for (const box of this.boxes) {
            box.querySelectorAll('.sb-row').forEach(r => r.classList.toggle('active', this.key(r.dataset.path) === this.key(where)));
        }
    },

    // The card's buttons as a menu: the "…" by its name, or a right-click.
    // Rename… first, as Finder's, then taking it elsewhere, then the rest
    cardItems() {
        const path = this.isLibrary(this._currentPath) ? null : this._currentPath, items = [];
        if (path) items.push(['Rename…', () => this.cardAction('rename')]);
        if (path && Host.has('reveal')) items.push([Host.say('Show in {files}'), () => this.cardAction('reveal')]);
        if (items.length) items.push(['—']);
        if (Host.has('scan')) items.push(['Scan…', () => this.cardAction('scan')]);
        if (path) items.push(['Export…', () => this.cardAction('export')]);
        if (Notes.can()) items.push(['Notes…', () => Notes.toggle(true), false, undefined, 'view.notes']);
        items.push(['—'], ...Edits.menuItems(), ['—']);
        if (Host.has('windows')) items.push(['Side by side with another window', () => this.cardAction('split')]);
        if (path) items.push([this.isPinned(path) ? 'Unpin' : 'Pin to the sidebar', () => this.cardAction('pin')]);
        while (items.length && items[items.length - 1][0] === '—') items.pop();
        return items;
    },

    cardAction(act) {
        const path = this.isLibrary(this._currentPath) ? null : this._currentPath;
        if (act === 'scan') Scan.open();
        else if (act === 'rename' && path) this.renameInPlace(this.el('sb-card').querySelector('.sb-card-name'), path);
        else if (act === 'split') Windows.split();
        else if (act === 'export' && path) Export.open({ path });
        else if (act === 'reveal' && path) this.native().reveal(path);
        else if (act === 'pin' && path) {
            if (this.isPinned(path)) this.unpin(path);
            else this.pin(path, this.app.dirHandle.name);
        }
    },

    // Called as the sidebar draws (Folders.render), and on going back to
    // the start screen: a different project redraws the lists
    apply() {
        if (!Host.has('places') || !this.boxes) return;
        if (this._dir !== this.app.dirHandle) {
            this._dir = this.app.dirHandle;
            this.counts.clear(); // counted again: scans and moves change them
            this.draw();
        } else {
            this.drawCard();
        }
    },

    // ---- Clicks ----

    async onClick(e) {
        const b = e.target.closest('button[data-act]');
        if (!b) return;
        const act = b.dataset.act;
        const row = b.closest('.sb-row');
        const path = row && row.dataset.path;
        if (act === 'section') return this.toggleSection(b.dataset.sec);
        if (act === 'choose') return this.chooseFolder();
        if (act === 'newproject') return this.newProject();
        if (act === 'library-settings') return this.librarySettings();
        if (act === 'all') { this.showAll = !this.showAll; return this.drawProjects(); }
        if (act === 'search') return this.toggleSearch(b);
        if (act === 'picker') { e.stopPropagation(); return Picker.toggle(b, { all: true }); }
        if (!path) return;
        if (act === 'open' && this.newWindowClick(e)) return Windows.newWindow(path); // in a window of its own
        if (act === 'open') return this.open(path);
        if (act === 'toggle') {
            const k = this.key(path);
            if (this.expanded.has(k)) this.expanded.delete(k);
            else { this.expanded.add(k); this.listings.delete(k); if (this.isLibrary(path)) this.libraryList = null; }
            this.fresh.delete(k);
            return this.draw();
        }
        if (act === 'burn') return this.burnTo(path);
        if (act === 'pin') return this.pin(path, row.querySelector('.fr-name').textContent);
        if (act === 'unpin') return this.unpin(path);
        if (act === 'eject') return this.eject(path, row.querySelector('.fr-name').textContent);
    },

    // The search icon: the box shown and typed in, or hidden and emptied
    async toggleSearch(b) {
        this.searching = !(this.searching || this.query);
        if (!this.searching) this.query = '';
        // (the section opens if it's folded)
        const closed = this.closed();
        if (this.searching && closed.has('projects')) { closed.delete('projects'); this.set(this.KEY_CLOSED, [...closed]); }
        await this.draw();
        if (!this.searching) return;
        const s = ([...this.boxes].find(x => x.contains(b)) || this.boxes[0]).querySelector('.sb-search');
        if (s) s.focus();
    },

    toggleSection(id) {
        const closed = this.closed();
        if (closed.has(id)) closed.delete(id); else closed.add(id);
        this.set(this.KEY_CLOSED, [...closed]);
        this.draw();
    },

    // A new projects folder, through the move flow (folder-move.js)
    chooseFolder() { return FolderMove.changeProjects(); },

    async setProjectsDir(path) {
        this.set(this.KEY_DIR, path);
        this.showAll = false;
        this.query = '';
        const closed = this.closed();
        closed.delete('projects');
        this.set(this.KEY_CLOSED, [...closed]);
        await this.refresh();
    },

    // Not allowed to see the Photos library: macOS asks again, or (once
    // it's said no) System Settings → Privacy & Security → Photos
    async librarySettings() {
        const native = this.native();
        const status = await native.photosAccess(true).catch(() => 'denied');
        if (status !== 'granted' && status !== 'limited') await native.openPermissionSettings('photos').catch(() => { });
        this.libraryList = null;
        this.draw();
    },

    // A sidebar folder's right-click menu
    rowItems(row) {
        const path = row.dataset.path;
        // The Photos library's: only opening it (it isn't a folder)
        if (this.isLibrary(path)) return this.key(path) === this.key(this.current()) ? [] : [['Open as the project', () => this.open(path)]];
        const name = row.querySelector('.fr-name').textContent;
        // A project under Recents: open it, rename it, show it, or take it off the list
        if (row.classList.contains('sb-recent')) return this.projectItems(path, { recent: row.dataset.recent, rename: () => this.renameInPlace(row, path) });
        const drive = this.isDrive(path);
        const pinned = this.pins().some(p => this.key(p.path) === this.key(path));
        const items = [];
        if (this.key(path) !== this.key(this.current())) items.push(['Open as the project', () => this.open(path)]);
        if (Host.has('windows')) items.push(['Open in a new window', () => Windows.newWindow(path)]);
        if (!drive) items.push(['—'], ['Rename…', () => this.renameInPlace(row, path)]);
        if (Host.has('reveal')) items.push(['—'], [Host.say('Show in {files}'), () => this.native().reveal(path)]);
        items.push([pinned ? 'Unpin' : 'Pin to the sidebar', () => pinned ? this.unpin(path) : this.pin(path, name)]);
        // The open project onto a USB drive or card (copies of its photos, or
        // the whole folder as it is), or burned to a disc (added to an open
        // one); a card's photos imported
        const here = (this.drives || []).find(d => this.key(d.path).replace(/[\\/]+$/, '') === this.key(path).replace(/[\\/]+$/, ''));
        const usb = here && here.kind === 'usb' ? here : null;
        const cur = this.current(), proj = this.app.dirHandle && this.app.dirHandle.name;
        if (usb) {
            items.push(['—']);
            // Where on it, in Export's sheet: the photos selected, or the
            // project as a folder (Copies, another format: the Export window)
            const sel = [...this.app.selection].filter(Boolean);
            if (cur && sel.length && !this.within(cur, usb.path)) {
                items.push([`Export ${sel.length === 1 ? 'the selected photo' : `${sel.length.toLocaleString()} selected photos`} to ${usb.name}…`, () => Export.openDrive({ drive: usb, files: sel })]);
            }
            if (cur && proj && !this.within(cur, usb.path)) {
                items.push([`Export ${proj} to ${usb.name}…`, () => Export.openDrive({ drive: usb, folder: cur })]);
            }
            items.push(['Import photos from here…', () => Import.open({ path: usb.path, name: usb.name })]);
            // A stick or a card: what's opened from it kept in Recent and on Home, or not
            if (usb.flash && usb.id && Host.has('flashDrives')) {
                const on = this.flashShown(usb.id);
                items.push(['—'], ['Show in Recents and Home', () => this.setFlashShown(usb.id, !on), false, on]);
            }
        }
        if (here && here.kind === 'cd' && cur && proj && Host.has('burn') && (here.blank || here.open)) items.push(['—'], [`${here.open ? 'Add' : 'Burn'} ${proj} to this disc…`, () => this.burnTo(here.path)]);
        if (!drive) items.push(['—'], ['Export: USB drive' + (Host.has('burn') ? ', disc' : '') + ', copies…', () => Export.open({ path })]);
        // The open project's photos in another format
        if (!drive && this.app.files.length && this.key(path) === this.key(this.current())) items.push(['Convert…', () => Convert.open({ folder: '' })]);
        // A project in the projects folder's list: a new one beside it
        if (row.closest('.sb-projects') && row.style.getPropertyValue('--depth').trim() === '0') items.push(['—'], ['New project…', () => this.newProject()]);
        return items;
    },

    // A project's right-click menu, in Recents and the picker: short
    projectItems(path, { recent = null, rename = null } = {}) {
        const items = [];
        if (this.key(path) !== this.key(this.current())) items.push(['Open', () => this.open(path)]);
        if (Host.has('windows')) items.push(['Open in a new window', () => Windows.newWindow(path)]);
        if (items.length) items.push(['—']);
        items.push(['Rename…', rename || (() => this.renameFolder(path))]);
        if (Host.has('reveal')) items.push([Host.say('Show in {files}'), () => this.native().reveal(path)]);
        if (recent) items.push(['—'], ['Remove from Recents', () => this.forgetRecent(recent)]);
        items.push(['—'], ['New project…', () => this.newProject()]);
        return items;
    },

    // Off the Recents list (and the home page's table); the folder isn't touched
    async forgetRecent(id) {
        await Recents.forget(id);
        await this.draw();
        Picker.redraw();
    },

    // Rename in place, as Finder does: the name becomes a field, chosen,
    // ready to type over. Enter renames (renameFolder), Esc or a click away
    // leaves it as it was. `el` is the row or the project's heading.
    renameInPlace(el, path) {
        const label = el && el.querySelector('.fr-name, .sb-pick-name, .sb-card-name > span');
        if (!label) return;
        // The field lies over the name, in the row's own box (never inside a button)
        const host = el.matches('button') ? el.parentElement : el;
        if (host.querySelector(':scope > .sb-rename')) return;
        const old = this.baseName(path);
        const input = document.createElement('input');
        input.className = 'sb-rename';
        input.value = old;
        input.spellcheck = false;
        input.setAttribute('aria-label', `Rename ${old}`);
        const lr = label.getBoundingClientRect(), hr = host.getBoundingClientRect();
        input.style.left = `${lr.left - hr.left + host.scrollLeft}px`;
        input.style.top = `${lr.top - hr.top + host.scrollTop + lr.height / 2}px`;
        input.style.width = `${Math.max(80, el.getBoundingClientRect().right - lr.left - 6)}px`;
        const drag = el.getAttribute('draggable');
        let done = false;
        const finish = (name) => {
            if (done) return;
            done = true;
            input.remove();
            label.style.visibility = '';
            if (drag !== null) el.setAttribute('draggable', drag);
            if (name !== null && name.trim() !== old) this.renameFolder(path, name);
            else this.draw();
        };
        input.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Enter') { e.preventDefault(); finish(input.value); }
            else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
        });
        input.addEventListener('blur', () => finish(null));
        // Clicks in it stay in it: the row under it isn't opened
        for (const t of ['click', 'dblclick', 'mousedown', 'pointerdown', 'contextmenu']) input.addEventListener(t, (e) => e.stopPropagation());
        el.setAttribute('draggable', 'false');
        label.style.visibility = 'hidden';
        host.appendChild(input);
        input.focus();
        input.select();
    },

    // What's wrong with a new name for a folder, or null
    nameProblem(name, old) {
        if (!name) return 'A name is needed';
        if (/[\\/:*?"<>|]/.test(name)) return 'A name can\'t have \\ / : * ? " < > or | in it';
        if (/^\.+$/.test(name) || /[. ]$/.test(name)) return 'A name can\'t end with a dot or a space';
        return null;
    },

    // Rename a project or folder. Its data (flags, kept edits, thumbnails)
    // goes with it (the app moves it); the open project, if it's this one
    // or inside it, is closed first and opened again after, and pins, the
    // projects folder and Recents follow too. Undo puts the old name back.
    // No name: it's asked for (a window).
    async renameFolder(path, name = null, { undo = false } = {}) {
        const parts = path.split(/[\\/]/).filter(Boolean);
        const old = parts[parts.length - 1] || path;
        if (name === null) {
            name = await UI.prompt({
                title: 'Rename',
                message: 'Its flags, kept edits and thumbnails stay with it.',
                input: { label: 'New name', value: old },
                ok: 'Rename'
            });
        }
        if (name === null || !name.trim() || name.trim() === old) return null;
        name = name.trim();
        const problem = this.nameProblem(name, old);
        if (problem) {
            UI.alert({ title: `Couldn't rename ${old}`, message: problem });
            return null;
        }
        const k = this.key(path).replace(/[\\/]+$/, '');
        const under = (p) => p && (this.key(p) === k || this.key(p).startsWith(k + this.sep(path)));
        const moved = (p, to) => to + p.slice(k.length);
        const cur = this.current();
        const reopen = under(cur) ? cur : null;
        if (reopen) await this.app.closeFolder();
        let to;
        try {
            to = await this.native().renameFolder(path, name);
        } catch (e) {
            if (reopen) await this.native().openPath(reopen).catch(() => { });
            UI.alert({ title: `Couldn't rename ${old}`, message: e.message });
            return null;
        }
        // Everything that pointed at it, at its new name
        this.set(this.KEY_PINS, this.pins().map(p => under(p.path) ? { ...p, path: moved(p.path, to), name: this.key(p.path) === k ? name : p.name } : p));
        const dir = this.projectsDir();
        if (under(dir)) this.set(this.KEY_DIR, moved(dir, to));
        this.expanded = new Set([...this.expanded].map(e => under(e) ? this.key(moved(e, to)) : e));
        this.listings.clear();
        await this.followRecents(under, (p) => moved(p, to));
        if (reopen) await this.native().openPath(moved(reopen, to)).catch(() => { });
        await this.refresh();
        if (undo) {
            this.app.showToast(`Name put back: ${name}`, 3000, null, null, { kind: 'undo' });
        } else {
            this.app.pushUndo({ type: 'project-rename', path: to, name: old });
            this.app.showToast(`Renamed ${old} to ${name}`, 4000, null, { label: 'Undo', run: () => this.app.undo() }, { kind: 'rename' });
        }
        return to;
    },

    // Recents (the sidebar's, the picker's, the home page's table) at the
    // new name, a project inside the renamed folder too
    async followRecents(under, moved) {
        if (typeof Recents === 'undefined' || !Recents.supported()) return;
        for (const r of await Recents.list().catch(() => [])) {
            const was = (r.path || await this.native().folderPath(r.handle).catch(() => null));
            if (!was || !under(was)) continue;
            const now = moved(was);
            const handle = await this.native().folderHandle(now).catch(() => null);
            if (handle) await Recents.replace(r.id, handle);
        }
    },

    // Undo (script.js): the old name back
    undoRename(entry) {
        return this.renameFolder(entry.path, entry.name, { undo: true });
    },

    // New project, from the home page's tile, the sidebar and the project
    // picker alike: which kind, in one small question. A folder for photos
    // (newFolder) or a blank canvas (Paint's New canvas window). Only one
    // of them here (Paint off; or no projects folder to make one in, as in
    // a browser): that one, without asking
    async newProject() {
        const canvas = typeof Modes !== 'undefined' && typeof Blank !== 'undefined' && (!Modes.app || Modes.on('paint'));
        const folder = Host.has('places');
        if (canvas && folder) {
            const how = await UI.choose({
                title: 'New project',
                message: 'What do you want to start with?',
                items: [
                    'A folder for photos: an empty project, ready to scan, shoot or copy photos into.',
                    'A blank canvas: a size and a background, opened in Paint.'
                ],
                ok: 'A folder for photos',
                alt: 'A blank canvas'
            });
            if (how === 'alt') return Modes.paintStart();
            if (how !== 'ok') return;
            return this.newFolder();
        }
        return canvas ? Modes.paintStart() : this.newFolder();
    },

    // A new folder in the projects folder, opened as the project
    async newFolder() {
        const dir = this.projectsDir();
        if (!dir) return this.chooseFolder();
        const dirName = dir.split(/[\\/]/).filter(Boolean).pop() || dir;
        const r = await UI.prompt({
            title: 'New project',
            message: `A new folder in ${dirName}, opened as the project, ready to scan or shoot into.`,
            input: { label: 'Name', placeholder: 'Smith Order' },
            ok: 'Create'
        });
        const name = typeof r === 'string' ? r : r && r.value;
        if (!name || !name.trim()) return;
        try {
            const path = await this.native().makeFolder(dir, name.trim());
            this.listings.clear();
            await this.open(path);
            this.refresh();
        } catch (e) {
            UI.alert({ title: 'Couldn\'t make the project', message: e.message });
        }
    },

    async open(path) {
        // Already open, and on screen (not a library or folder whose open
        // came to nothing, which is opened again)
        const app = this.app;
        if (this.key(path) === this.key(this.current()) && app.files.length && !app.elements.mainInterface.classList.contains('hidden')) return;
        if (this.isLibrary(path)) return this.openLibrary(path);
        const ok = await this.native().openPath(path).catch(() => false);
        if (!ok) {
            this.app.showToast(`Couldn't open ${path}: it isn't there any more`, 4000);
            this.listings.clear();
            this.refresh();
        }
    },

    // ---- Dragging folders: onto a drive or folder copies it there, onto
    // the rest of the sidebar pins it ----

    DRAG_TYPE: 'application/x-jeditor-folder',

    baseName(p) {
        const parts = String(p).split(/[\\/]/).filter(Boolean);
        return parts[parts.length - 1] || p;
    },

    // A drive's own name ("USB drive (E:)"), else the folder's
    placeName(path) {
        const d = (this.drives || []).find(x => this.key(x.path) === this.key(path));
        return d ? d.name : this.baseName(path);
    },

    within(path, parent) {
        const p = this.key(path).replace(/[\\/]+$/, ''), q = this.key(parent).replace(/[\\/]+$/, '');
        return p === q || p.startsWith(q + this.sep(parent));
    },

    parentOf(path) {
        return String(path).replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '');
    },

    initDrag() {
        // What can be dragged: a folder in the sidebar's lists, and a folder
        // of the open project (its folder list); folders from Explorer too
        const start = (e) => {
            const row = e.target.closest && e.target.closest('.sb-row[data-path], #folder-tree .fr-row[data-folder-path]');
            // (not a drive itself)
            if (!row || (this.drives || []).some(d => this.key(d.path) === this.key(row.dataset.path)) || this.isLibrary(row.dataset.path)) return;
            const path = row.dataset.path !== undefined ? row.dataset.path : this.projectPath(row.dataset.folderPath);
            if (!path) return;
            this.dragging = path;
            e.dataTransfer.effectAllowed = 'copy';
            e.dataTransfer.setData(this.DRAG_TYPE, path);
            document.body.classList.add('dragging-folder');
        };
        const end = () => {
            this.dragging = null;
            this.setDrop(null);
            document.body.classList.remove('dragging-folder', 'sb-drop');
        };
        const tree = this.el('folder-tree');
        for (const el of [...this.boxes, tree].filter(Boolean)) {
            el.addEventListener('dragstart', start);
            el.addEventListener('dragend', end);
        }
        // Only folders and files from Explorer, or a folder from here
        const wanted = (e) => !Folders.dragging && !this.app._dragKey && !!e.dataTransfer &&
            (this.dragging || [...e.dataTransfer.types].includes('Files'));
        for (const box of this.boxes) {
            box.addEventListener('dragover', (e) => {
                if (!wanted(e)) return;
                const drop = this.dropAt(e);
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = drop ? 'copy' : 'none';
                this.setDrop(drop);
                document.body.classList.add('sb-drop');
            });
            box.addEventListener('dragleave', (e) => {
                if (e.relatedTarget && box.contains(e.relatedTarget)) return;
                this.setDrop(null);
                document.body.classList.remove('sb-drop');
            });
            box.addEventListener('drop', (e) => {
                if (!wanted(e)) return;
                e.preventDefault();
                e.stopPropagation();
                document.body.classList.remove('drag-over', 'sb-drop');
                const drop = this.dropAt(e);
                const from = this.dragging;
                end();
                if (!drop) return;
                if (from) this.dropFolders([from], [], drop);
                else this.dropFromOutside(e.dataTransfer, drop);
            });
        }
    },

    // A folder of the open project, by its path in the project
    projectPath(rel) {
        const root = this.current();
        if (!root || rel === undefined) return null;
        const sep = this.sep(root);
        return rel ? root.replace(/[\\/]+$/, '') + sep + rel.split('/').join(sep) : root;
    },

    // Where a drop lands: { copy: folder } on a row, { pin: true } elsewhere
    // in the sidebar's lists; null where it can't go
    dropAt(e) {
        const row = e.target.closest && e.target.closest('.sb-row[data-path]');
        const from = this.dragging;
        if (row) {
            const dest = row.dataset.path;
            if (this.isLibrary(dest)) return null; // read-only
            if (from && (this.within(dest, from) || this.key(this.parentOf(from)) === this.key(dest.replace(/[\\/]+$/, '')))) return null;
            return { copy: dest, el: row };
        }
        if (from && this.isPinned(from)) return null;
        return { pin: true, el: e.currentTarget };
    },

    setDrop(drop) {
        if (this._dropEl && (!drop || this._dropEl !== drop.el)) {
            this._dropEl.classList.remove('sb-drop-target', 'sb-pin-target');
            delete this._dropEl.dataset.dropLabel;
        }
        this._dropEl = drop ? drop.el : null;
        if (!drop) return;
        drop.el.classList.add(drop.copy ? 'sb-drop-target' : 'sb-pin-target');
        // (photos from the grid: copied, or moved with Shift; how many)
        const what = drop.photos ? `${drop.move ? 'Move' : 'Copy'} ${drop.photos === 1 ? '' : drop.photos + ' '}to` : 'Copy to';
        drop.el.dataset.dropLabel = drop.copy ? `${what} ${this.placeName(drop.copy)}` : 'Pin to the sidebar';
    },

    // The drive a path is on, as the system counts it: a drive letter, a
    // network share, or (Mac and Linux) the drive in the list it's on,
    // else the computer's own. For the system's rule when dragging photos:
    // on the same drive they move, onto another one they're copied
    driveOf(path) {
        const p = String(path || '');
        let m = /^([A-Za-z]:)/.exec(p);
        if (m) return m[1].toUpperCase();
        m = /^[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)/.exec(p);
        if (m) return ('//' + m[1] + '/' + m[2]).toLowerCase();
        const d = (this.drives || []).filter(x => x.path && this.within(p, x.path)).sort((a, b) => b.path.length - a.path.length)[0];
        return d ? this.key(d.path).replace(/[\\/]+$/, '') : '/';
    },

    sameDrive(a, b) {
        return !!a && !!b && this.driveOf(a) === this.driveOf(b);
    },

    // Photos dragged from the grid or the film strip (Folders.dragging):
    // the place under the pointer they'd go to, or null. Any folder row in
    // the sidebar's lists (a project, a pinned folder, a drive, a folder in
    // them); not the Photos library, which is Photos' to fill
    photoDropAt(e) {
        const row = e.target.closest && e.target.closest('.sb-row[data-path]');
        if (!row || !this.boxes.some(b => b.contains(row))) return null;
        const dest = row.dataset.path;
        if (!dest || this.isLibrary(dest)) return null;
        return { copy: dest, el: row };
    },

    // The photos into a place: moved or copied (Folders' drop says which,
    // by the system's rule and the keys held), each under a free name,
    // with one step of Undo. In the open project, as its own folder list
    // moves them (their flags and edits go with them)
    async dropPhotos(files, dest, { move = false } = {}) {
        const app = this.app;
        const root = this.current();
        if (root && this.within(dest, root)) {
            const rel = dest.replace(/[\\/]+$/, '').slice(root.replace(/[\\/]+$/, '').length).replace(/^[\\/]+/, '').split(/[\\/]/).filter(Boolean).join('/');
            // Dropped where they all are already: nothing, and nothing said
            if (files.every(f => Folders.dirOf(f) === rel)) return;
            if (!Folders.map.has(rel)) {
                app.showToast(`jEditor can't find ${this.placeName(dest)} in this project`, 3000);
                return;
            }
            await Folders.relocate(files, rel, { copy: !move, drop: true });
            return;
        }
        const paths = files.map(f => Windows.pathOf(f)).filter(Boolean);
        if (!paths.length) {
            app.showToast('jEditor can\'t tell where these photos are on disk', 4000);
            return;
        }
        await Windows.send(paths, dest, '', !move, this.placeName(dest));
        this.listings.delete(this.key(dest));
        this.counts.delete(this.key(dest));
        this.draw();
    },

    // From Explorer: folders (copied, or pinned) and photos (copied)
    async dropFromOutside(dt, drop) {
        const items = [...(dt.items || [])].filter(i => i.kind === 'file');
        const files = [...(dt.files || [])];
        if (!files.length) return;
        const kinds = await Promise.all(items.map(i => typeof i.getAsFileSystemHandle === 'function'
            ? i.getAsFileSystemHandle().then(h => h && h.kind).catch(() => null) : null));
        const paths = await this.native().pathsOf(files).catch(() => []);
        const folders = [], photos = [];
        paths.forEach((p, i) => {
            if (!p) return;
            if (kinds[i] === 'directory') folders.push(p);
            else if (this.app.isImage(p)) photos.push(p);
        });
        this.dropFolders(folders, photos, drop);
    },

    async dropFolders(folders, photos, drop) {
        const app = this.app;
        if (drop.pin) {
            for (const f of folders) this.pin(f, this.baseName(f));
            if (folders.length) app.showToast(folders.length === 1 ? `Pinned ${this.baseName(folders[0])}` : `Pinned ${folders.length} folders`, 2500, null, null, { type: 'success' });
            return;
        }
        for (const f of folders) await this.copyInto(f, drop.copy);
        if (photos.length) {
            const items = await this.native().transfer(photos, drop.copy, true).catch(e => [{ error: e.message }]);
            const ok = items.filter(i => i.to).length;
            app.showToast(ok ? `Copied ${ok} photo${ok === 1 ? '' : 's'} to ${this.placeName(drop.copy)}` : `Couldn't copy the photos: ${(items[0] || {}).error || 'not copied'}`, 4000, null, null, { type: ok ? 'success' : 'error' });
            this.listings.delete(this.key(drop.copy));
            this.counts.delete(this.key(drop.copy));
            this.draw();
        }
    },

    // A whole folder copied into another, with how far it's got (and Stop)
    // (quiet: no "Copied" message, for whoever asked to say it; the copy's
    // path, or null if it didn't happen)
    async copyInto(src, dest, { quiet = false } = {}) {
        const app = this.app;
        const name = this.baseName(src), where = this.placeName(dest);
        const key = 'copy-' + (this._copyN = (this._copyN || 0) + 1);
        let job = null;
        const stop = { label: 'Stop', run: () => { if (job) this.native().cancelCopy(job.copyId); } };
        let toast = null;
        const say = (pct) => { toast = app.showToast(`Copying ${name} to ${where}…${pct === null ? '' : ` ${pct}%`}`, 0, key, stop, { type: 'progress' }); };
        say(null);
        let last = -1;
        job = this.native().copyFolder(src, dest, (done, total) => {
            const pct = total ? Math.min(100, Math.floor(done * 100 / total)) : 100;
            if (pct !== last) { last = pct; say(pct); }
        });
        let r;
        try {
            r = await job;
        } catch (e) {
            if (toast) app.dismissToast(toast);
            UI.alert({ title: `Couldn't copy ${name} to ${where}`, message: e.message });
            return null;
        }
        if (r.cancelled) {
            app.showToast(`Stopped copying ${name}: nothing was left on ${where}`, 4000, key, null, { type: 'info' });
            return null;
        }
        if (quiet) { if (toast) app.dismissToast(toast); }
        else app.showToast(`Copied ${name} to ${where}`, 6000, key, Host.has('reveal') ? { label: 'Show', run: () => this.native().reveal(r.to) } : null, { type: 'success' });
        // What's in it, and the drive's free space, again
        this.listings.delete(this.key(dest));
        this.counts.delete(this.key(dest));
        this.expanded.add(this.key(dest));
        this.drivesChanged();
        return r.to;
    },

    // ---- A project onto a USB drive or card, in one step ----
    //
    // The drive chosen (if there's more than one), room checked, the folder
    // copied as it is on disk, and the drive ejected after if you like. Its
    // flags and kept edits stay on this computer: they go with it (a
    // .jeditor folder in the copy, taken in wherever it's opened next) only
    // when that's asked for, in the Export window.

    usbDrives(except = null) {
        return (this.drives || []).filter(d => d.kind === 'usb' && !(except && this.within(except, d.path)));
    },

    // `eject` (true or false): chosen already, in the Export window;
    // `withData`: its flags and edits too, in a .jeditor folder in the copy
    // `into`: a folder on the drive it goes in (Export's sheet), else its top
    async copyToDrive(src = this.current(), { drive = null, at = null, eject = null, withData = false, into = null } = {}) {
        const app = this.app;
        if (!src) return;
        if (!this.drives) await this.refresh().catch(() => { });
        const drives = this.usbDrives(src);
        if (!drive) {
            if (!drives.length) {
                UI.alert({ title: 'No USB drive or card', message: 'Plug in a USB drive or a memory card, then try again.' });
                return;
            }
            if (drives.length > 1) {
                // Which one: a menu of them, with room on each
                const p = at || { x: innerWidth / 2 - 120, y: innerHeight / 3 };
                app.openContextMenu(drives.map(d => [`${d.name} — ${this.short(d.free)} free`, () => this.copyToDrive(src, { drive: d, eject, withData })]), p.x, p.y);
                return;
            }
            drive = drives[0];
        }
        const name = this.baseName(src);
        const open = this.key(src) === this.key(this.current());
        // How big it is: the open project's photos, or counted by the app
        let bytes = 0;
        if (open) for (const f of app.files) bytes += f.size || 0;
        const need = bytes ? Math.ceil(bytes * 1.02) + 8 * 1024 * 1024 : 0;
        if (need && drive.free && need > drive.free) {
            UI.alert({ title: `Not enough room on ${drive.name}`, message: `${name} needs ${app.formatBytes(need)}, and ${drive.name} has ${app.formatBytes(drive.free)} free.` });
            return;
        }
        const how = eject !== null ? (eject ? 'ok' : 'alt') : await UI.choose({
            title: `Copy ${name} to ${drive.name}?`,
            message: (bytes ? `${app.formatBytes(bytes)} of photos; ${app.formatBytes(drive.free)} free on ${drive.name}. ` : '') +
                'The photos are copied as they are on disk.',
            ok: 'Copy and eject',
            alt: 'Copy'
        });
        if (!how) return;
        // Everything kept written first, so the copy has it all
        clearTimeout(Flags._saveTimer);
        await Promise.all([Edits.flush(), Flags.save()].map(p => p.catch(() => { })));
        const to = await this.copyInto(src, into || drive.path, { quiet: true });
        if (!to) return;
        const carried = withData && await this.carryData(src, to).catch((e) => { console.warn('Couldn\'t put the project\'s data with the copy:', e); return false; });
        if (how === 'ok') {
            await this.eject(drive.path, drive.name);
            return to;
        }
        app.showToast(`Copied ${name} to ${drive.name}` + (carried ? ', flags and edits too' : ''), 6000, null,
            { label: 'Eject', run: () => this.eject(drive.path, drive.name) }, { type: 'success' });
        return to;
    },

    // The project's data (flags, kept edits and their paint) into a .jeditor
    // folder in its copy at `to`: true if there was any
    async carryData(src, to) {
        const native = this.native();
        if (!native || typeof native.folderHandle !== 'function') return false;
        let store = null;
        if (this.key(src) === this.key(this.current())) store = await FolderCache.root(this.app, false);
        else {
            const all = await native.dataDir();
            try { store = await all.getDirectoryHandle(FolderCache.storeName(src)); } catch (e) { store = null; }
        }
        if (!store) return false;
        const dest = await native.folderHandle(to);
        let jd = null;
        const into = async () => jd || (jd = await dest.getDirectoryHandle(FolderCache.DIR, { create: true }));
        const copyFile = async (from, dir, name) => {
            const data = await (await from.getFileHandle(name)).getFile();
            const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
            await w.write(data);
            await w.close();
        };
        let any = false;
        for (const name of [Flags.FILE, Edits.FILE]) {
            try {
                await store.getFileHandle(name);
            } catch (e) { continue; }
            await copyFile(store, await into(), name);
            any = true;
        }
        try {
            const from = await store.getDirectoryHandle(Paint.DIR);
            const pd = await (await into()).getDirectoryHandle(Paint.DIR, { create: true });
            for await (const [n, h] of from.entries()) if (h.kind === 'file') await copyFile(from, pd, n);
        } catch (e) { /* no paint */ }
        return any;
    },

    pin(path, name) {
        const pins = this.pins().filter(p => this.key(p.path) !== this.key(path));
        pins.push({ path, name });
        this.set(this.KEY_PINS, pins);
        const closed = this.closed();
        closed.delete('pinned');
        this.set(this.KEY_CLOSED, [...closed]);
        this.draw();
    },

    unpin(path) {
        this.set(this.KEY_PINS, this.pins().filter(p => this.key(p.path) !== this.key(path)));
        this.draw();
    },

    async eject(path, name) {
        const app = this.app;
        // The open project on that drive goes first: Windows won't eject a drive in use
        const cur = this.current();
        if (cur && this.key(cur).startsWith(this.key(path))) {
            const ok = await UI.confirm({
                title: `Close ${app.dirHandle.name} and eject ${name}?`,
                message: 'The open project is on this drive, so it closes first. Edits are already saved.',
                ok: 'Close and eject'
            });
            if (!ok) return;
            await app.closeFolder();
        }
        app.beginTask('eject', `Ejecting ${name}…`);
        const r = await this.native().eject(path).catch(e => ({ ok: false, error: e.message }));
        app.endTask('eject');
        if (r.ok) app.showToast(`${name} can be taken out now`, 4000, null, null, { type: 'success' });
        else app.showToast(`Couldn't eject ${name}: ${r.error}`, 5000);
        this.drivesChanged();
    },

    // The open project onto the disc in a drive (Export's CD or DVD, that
    // drive chosen), or the burn going on
    burnTo(drive) {
        if (!Host.has('burn')) return;
        if (Disc.busy()) return Disc.show();
        const cur = this.current();
        if (!cur) return this.app.showToast('Open a project, then burn it to this disc', 3000);
        Export.open({ path: cur, tab: 'disc', drive });
    },

    // ---- Drives coming and going ----

    async drivesChanged() {
        const places = await this.native().places().catch(() => null);
        if (!places) return;
        const now = new Set(places.drives.map(d => this.key(d.path)));
        for (const d of places.drives) {
            const k = this.key(d.path);
            if (this.known && !this.known.has(k) && d.kind !== 'cd') {
                this.fresh.add(k);
                this.app.showToast(`${d.name} plugged in`, 10000, 'drive-' + k, { label: 'Show', run: () => this.reveal(d.path) }, { type: 'info' });
                // A camera's card: offered to import (import.js)
                Import.isCard(d).then(card => {
                    if (card) this.app.showToast(`${d.name}: a camera's card — import its photos?`, 15000, 'drive-' + k, { label: 'Import…', run: () => Import.open({ path: d.path, name: d.name }) }, { type: 'info' });
                });
            }
        }
        this.known = now;
        for (const k of [...this.expanded]) if (![...now].some(d => k.startsWith(d))) this.expanded.delete(k);
        for (const k of [...this.fresh]) if (!now.has(k)) this.fresh.delete(k);
        this.drives = places.drives;
        this.listings.clear();
        await this.draw();
        // A camera's card in: the home page's second tile is Import (start.js)
        const found = await Promise.all(places.drives.filter(d => d.kind !== 'cd').map(async d => (await Import.isCard(d)) ? d : null));
        if (typeof Start !== 'undefined' && Start.setCard) Start.setCard(found.find(Boolean) || null);
    },

    // A drive, opened out in the sidebar (or on the start screen)
    async reveal(path) {
        const app = this.app;
        const k = this.key(path);
        this.expanded.add(k);
        this.fresh.delete(k);
        const closed = this.closed();
        closed.delete('pc');
        this.set(this.KEY_CLOSED, [...closed]);
        if (app.dirHandle) {
            if (app.viewMode !== 'grid') app.setView('grid');
            if (!Folders.railOpen()) Folders.toggleRail();
        }
        await this.draw();
        for (const box of this.boxes) {
            const row = [...box.querySelectorAll('.sb-row')].find(r => this.key(r.dataset.path) === k);
            if (row && row.offsetParent) row.scrollIntoView({ block: 'nearest' });
        }
    }
};

// ---- The project picker ----
//
// A click on the project's name in the sidebar (or Show all… under
// Recents). Find a project as you type, any of them: your recent ones and
// the projects folder's. Before anything's typed, Recents with the open one
// ticked, then All projects…, New project… and Open a folder…. ↑ ↓ and
// Enter, Esc to close. Right-click a project: Rename… in place and the rest.
const Picker = {
    el: null,
    anchor: null,
    query: '',
    all: false,     // All projects… (or Show all…): every project, by name
    list: [],       // [{ path, name, recent, current, at }]

    init(places) {
        this.places = places;
        const el = this.el = document.createElement('div');
        el.className = 'sb-picker';
        el.id = 'sb-picker';
        el.hidden = true;
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', 'Projects');
        el.innerHTML = `<label class="sb-picker-find">${places.icons.search}<input type="search" placeholder="Find a project" aria-label="Find a project" spellcheck="false" autocomplete="off"></label><div class="sb-picker-list" role="listbox"></div>`;
        document.body.appendChild(el);
        this.input = el.querySelector('input');
        this.box = el.querySelector('.sb-picker-list');
        this.input.addEventListener('input', () => { this.query = this.input.value; this.render(); });
        el.addEventListener('keydown', (e) => this.key(e));
        el.addEventListener('click', (e) => {
            const b = e.target.closest('[data-pick]');
            if (b) this.choose(b);
        });
        el.addEventListener('mousemove', (e) => {
            const b = e.target.closest('.sb-pick');
            if (b && !b.classList.contains('on')) this.mark(b);
        });
        el.addEventListener('contextmenu', (e) => {
            const b = e.target.closest('.sb-pick[data-path]');
            if (!b || e.target.closest('.sb-rename')) return;
            e.preventDefault();
            e.stopPropagation();
            const p = this.list.find(x => places.key(x.path) === places.key(b.dataset.path));
            places.app.openContextMenu(places.projectItems(b.dataset.path, {
                recent: p && p.recent,
                rename: () => places.renameInPlace(b, b.dataset.path)
            }), e.clientX, e.clientY);
        });
        // A click anywhere else closes it (not on its own right-click menu)
        document.addEventListener('mousedown', (e) => {
            if (this.isOpen() && !el.contains(e.target) && !(this.anchor && this.anchor.contains(e.target)) && !e.target.closest('#context-menu')) this.close();
        }, true);
        // The window made another size closes it (it was placed for the
        // last one); a resize event that leaves the size as it was doesn't
        // (the Mac's toolbar, redrawn, can send one)
        window.addEventListener('resize', () => {
            if (this.isOpen() && (innerWidth !== this._w || innerHeight !== this._h)) this.close();
        });
    },

    isOpen() { return !!this.el && !this.el.hidden; },

    toggle(anchor, { all = false } = {}) {
        if (this.isOpen() && this.anchor === anchor) return this.close();
        this.open(anchor, { all });
    },

    async open(anchor, { all = false } = {}) {
        if (!this.el) return;
        this.close();
        this.anchor = anchor;
        this.all = all;
        this.query = '';
        this.input.value = '';
        if (anchor) anchor.setAttribute('aria-expanded', 'true');
        this.el.hidden = false;
        this._w = innerWidth;
        this._h = innerHeight;
        this.place();
        this.input.focus({ preventScroll: true });
        await this.load();
    },

    close() {
        if (!this.isOpen()) return;
        this.el.hidden = true;
        this.box.innerHTML = '';
        const a = this.anchor;
        this.anchor = null;
        if (a) a.setAttribute('aria-expanded', 'false');
        if (a && a.isConnected && this.el.contains(document.activeElement)) a.focus({ preventScroll: true });
    },

    // Under what opened it, below the window's top and inside the window
    place() {
        const r = this.anchor ? this.anchor.getBoundingClientRect() : { left: 16, bottom: 80 };
        const top = Math.max(UI.topSafe ? UI.topSafe() + 8 : 8, r.bottom + 4);
        this.el.style.left = `${Math.max(8, Math.min(r.left, innerWidth - this.el.offsetWidth - 8))}px`;
        this.el.style.top = `${top}px`;
        this.el.style.maxHeight = `${Math.max(160, innerHeight - top - 12)}px`;
    },

    async load() {
        const gen = this._gen = (this._gen || 0) + 1;
        const list = await this.places.recentProjects({ withCurrent: true, every: true }).catch(() => []);
        if (gen !== this._gen || !this.isOpen()) return;
        this.list = list;
        this.render();
    },

    // Drawn again after a change (renamed, taken off Recents)
    async redraw() {
        if (this.isOpen()) await this.load();
    },

    // What's typed, matched: names starting with it first, then words
    // starting with it, then anywhere in the name
    matches(q) {
        const low = q.toLowerCase();
        const score = (n) => {
            const s = n.toLowerCase(), at = s.indexOf(low);
            if (at < 0) return -1;
            if (at === 0) return 3;
            return /[\s_\-.(]/.test(s[at - 1]) ? 2 : 1;
        };
        return this.list.map(p => ({ p, s: score(p.name) })).filter(x => x.s > 0)
            .sort((a, b) => b.s - a.s || a.p.name.localeCompare(b.p.name, undefined, { numeric: true, sensitivity: 'base' }))
            .map(x => x.p);
    },

    render() {
        const P = this.places, q = this.query.trim();
        const esc = (t) => P.esc(t);
        const bold = (name) => {
            if (!q) return esc(name);
            const at = name.toLowerCase().indexOf(q.toLowerCase());
            return at < 0 ? esc(name) : esc(name.slice(0, at)) + '<b>' + esc(name.slice(at, at + q.length)) + '</b>' + esc(name.slice(at + q.length));
        };
        const row = (p) => `<button class="sb-pick" role="option" data-pick="open" data-path="${esc(p.path)}" title="${esc(p.path)}">` +
            `<span class="sb-pick-tick">${p.current ? '✓' : ''}</span>${P.icons.project.replace('<svg ', '<svg class="i" ')}<span class="sb-pick-name">${bold(p.name)}</span>` +
            `<span class="sb-pick-count" data-count="${esc(p.path)}">${P.countText(p.path)}</span></button>`;
        const action = (id, label, title = '') => `<button class="sb-pick" data-pick="${id}"${title ? ` title="${esc(title)}"` : ''}><span class="sb-pick-tick"></span><span class="sb-pick-name">${esc(label)}</span></button>`;
        const sep = '<div class="sb-picker-sep" role="separator"></div>';
        const dir = P.projectsDir();
        const dirName = dir ? (dir.split(/[\\/]/).filter(Boolean).pop() || dir) : '';
        let html = '';
        if (q) {
            const found = this.matches(q).slice(0, 50);
            html += found.length ? found.map(row).join('') : `<div class="sb-picker-none">No project called “${esc(q)}”</div>`;
            html += sep + action('find', `Find “${q}” anywhere`, 'In Find anything: photos, folders and commands too');
        } else if (this.all) {
            const sorted = this.list.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
            html += `<div class="sb-picker-head">All projects${dir ? ` in <button data-pick="choose" title="${esc(dir)} — click to choose another folder">${esc(dirName)}</button>` : ''}</div>`;
            html += sorted.map(row).join('') || '<div class="sb-picker-none">No projects yet</div>';
            html += sep + action('new', 'New project…') + action('folder', 'Open a folder…') +
                (dir ? '' : action('choose', 'Choose your projects folder…', FolderMove.ADVICE));
        } else {
            const recent = this.list.filter(p => p.current || p.recent).slice(0, P.RECENT + 1);
            html += '<div class="sb-picker-head">Recents</div>' + recent.map(row).join('');
            html += sep + action('all', 'All projects…') + action('new', 'New project…') + action('folder', 'Open a folder…') +
                action('home', 'Home', `Home (${P.app.keyText((P.app.keyBindings['app.home'] || ['Ctrl+Shift+H'])[0])})`);
        }
        this.box.innerHTML = html;
        // Marked for Enter: the first match, or the last project before this one
        const first = [...this.box.querySelectorAll('.sb-pick')].find(b => !b.querySelector('.sb-pick-tick:not(:empty)')) || this.box.querySelector('.sb-pick');
        if (first) this.mark(first);
        this.place();
        this.count();
    },

    // The photos in each, counted by the app as they come
    async count() {
        const P = this.places, gen = this._gen;
        const want = [...this.box.querySelectorAll('[data-count]')].map(s => s.dataset.count).filter(p => !P.counts.has(P.key(p)));
        for (let i = 0; i < want.length; i += 12) {
            const chunk = want.slice(i, i + 12);
            let r;
            try { r = await P.native().countPhotos(chunk); } catch (e) { return; }
            P.limit = r.limit;
            chunk.forEach((p, j) => P.counts.set(P.key(p), r.counts[j]));
            if (gen !== this._gen || !this.isOpen()) return;
            this.box.querySelectorAll('[data-count]').forEach(s => { const t = P.countText(s.dataset.count); if (t) s.textContent = t; });
        }
    },

    mark(b) {
        this.box.querySelectorAll('.sb-pick.on').forEach(x => x.classList.remove('on'));
        if (b) b.classList.add('on');
    },

    key(e) {
        if (e.target.closest && e.target.closest('.sb-rename')) return;
        const items = [...this.box.querySelectorAll('.sb-pick')];
        const at = items.findIndex(b => b.classList.contains('on'));
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            this.close();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            e.stopPropagation();
            if (!items.length) return;
            const next = items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length];
            this.mark(next);
            next.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            if (items[at]) this.choose(items[at]);
        } else {
            // Typing goes to the search box, wherever the focus is in here
            e.stopPropagation();
        }
    },

    choose(b) {
        const P = this.places, act = b.dataset.pick;
        if (act === 'all') {
            this.all = true;
            this.input.focus({ preventScroll: true });
            return this.render();
        }
        const q = this.query.trim();
        this.close();
        if (act === 'open') return P.open(b.dataset.path);
        if (act === 'new') return P.newProject();
        if (act === 'choose') return P.chooseFolder();
        if (act === 'home') return P.app.goHome();
        if (act === 'folder') return OpenCard.available() ? FirstOpen.before(() => OpenCard.open()) : P.app.browseFolder();
        if (act === 'find' && typeof Palette !== 'undefined') {
            Palette.open();
            if (Palette.isOpen()) { Palette.input.value = q; Palette.search(); }
        }
    }
};
