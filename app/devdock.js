// Scan and Camera's place on screen (scan.js, camera.js): a dock down the
// window's right edge, solid as the sidebar is (docked is solid, floating
// is glass), that makes room rather than covering the photos. What goes
// in it stays scan.js's and camera.js's; this only places it.
//
//   full      the scanner's or the camera's controls; with both open, a
//             switch between them at the top. Its edge drags to resize it
//             (double-click: its own width again), and that's remembered;
//             the glass preview and the bigger live view, which are wider,
//             remember one of their own
//   rail      › folds it to a slim rail: each one's status, its one big
//             button (Scan, Stop, Shoot) and how many came in. Adjust,
//             Paint and Crop always have the rail, beside their own panel
//   pop out   (the Windows app: Host.has('popout')) each one moves into a
//             small window of its own that stays on top of every app and
//             snaps to the screen's edges (src/MiniForm.cs), to keep going
//             with jEditor minimized. It's the same few things: what it
//             sees (the live view, the glass kept, the last scan), where
//             the photos go, the count, Show each new photo and the one
//             button. Its ⧈, or its
//             own close button, docks it again. Minimizing jEditor while
//             one is working pops it out by itself, and bringing jEditor
//             back docks it again (right-click Pop out: on or off)
//
// The pieces are in one place at a time: popped out, the dock no longer
// has it, and its toolbar button shows a dot. The popped-out window is a
// page of jEditor's own (mini.html) that this page fills and keeps up to
// date, so there's one scan and one camera, whichever place shows them.

const DevDock = {
    // { popOnMin: false } when turned off; { width, wide }: dragged to, px
    KEY: 'jeditor.devDock',
    NARROWEST: 280, // px; the widest is half the window
    KINDS: ['scan', 'cam'],
    MINI: { scan: [260, 340], cam: [300, 336] }, // the popped-out window's size

    popped: {}, // kind → the window it's popped out into
    auto: {}, // kind → popped out by minimizing jEditor
    count: { scan: 0, cam: 0 }, // came in since it was opened
    active: 'scan',

    el(id) { return document.getElementById(id); },
    panel(k) { return this.el(k === 'scan' ? 'scan-panel' : 'cam-panel'); },

    init(app) {
        this.app = app;
        const dock = this.el('dev-dock');
        if (!dock || !(Host.has('scan') || Host.has('camera'))) return;
        // Anything the panels change (what they show, their state, what
        // came in, the live view) is passed on to the rail and the
        // popped-out window, once per change
        const later = () => {
            if (this._due) return;
            this._due = true;
            queueMicrotask(() => { this._due = false; this.sync(); });
        };
        const watch = new MutationObserver(later);
        for (const k of this.KINDS) {
            const p = this.panel(k);
            if (p) watch.observe(p, { attributes: true, attributeFilter: ['class', 'data-state', 'disabled', 'src', 'value'], subtree: true, childList: true, characterData: true });
        }
        // Adjust, Paint, Crop or Duplicates opened or closed: the rail there
        document.querySelectorAll('.mode-screen').forEach(m => watch.observe(m, { attributes: true, attributeFilter: ['class'] }));
        this.el('dock-open').addEventListener('click', () => this.setRail(false));
        dock.querySelectorAll('input[name="dock-tab"]').forEach(r => r.addEventListener('change', () => {
            if (r.checked) this.show(r.value);
        }));
        dock.querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => {
            this.setRail(false);
            this.show(b.dataset.show);
        }));
        dock.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => this.go(b.dataset.go)));
        for (const k of this.KINDS) {
            const pop = this.el(`${k}-pop`);
            if (!pop) continue;
            pop.addEventListener('click', () => this.popOut(k));
            pop.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                const on = this.popOnMin();
                app.openContextMenu([
                    ['Pop out now', () => this.popOut(k)],
                    ['Pop out when jEditor is minimized', () => this.setPopOnMin(!on), false, on]
                ], e.clientX, e.clientY);
            });
        }
        this.initGrip(dock);
        // The Windows app says when its window is minimized or back (bridge.js)
        addEventListener('jeditor-minimized', (e) => this.minimized(!!(e.detail && e.detail.minimized)));
        addEventListener('pagehide', () => this.KINDS.forEach(k => this.popIn(k, { quiet: true })));
        // Its width (style.css: --dock-now) changes what's beside it: the
        // grid, the photo, a mode's canvas, which follow the window's size
        this.width = 0;
        new ResizeObserver(() => {
            const w = dock.classList.contains('hidden') ? 0 : dock.offsetWidth;
            if (w === this.width) return;
            this.width = w;
            dispatchEvent(new Event('resize'));
        }).observe(dock);
        this.sync();
    },

    // ---- What shows where ----

    isOpen(k) {
        const p = this.panel(k);
        return !!p && !p.classList.contains('hidden') && !p.classList.contains('host-missing');
    },

    docked(k) { return this.isOpen(k) && !this.popped[k]; },

    // Adjust, Paint, Crop or Duplicates is open: the dock is a rail there
    inMode() { return !!document.querySelector('.mode-screen:not(.hidden)'); },

    isRail() { return !!this.rail || this.inMode(); },

    // Its controls can be seen: docked in full and chosen, or popped out
    showing(k) {
        if (this.popped[k]) return this.isOpen(k);
        return this.docked(k) && !this.isRail() && this.active === k;
    },

    // Shown in full, and chosen (scan.js and camera.js open())
    show(k) {
        this.active = k;
        if (this.popped[k]) {
            try { this.popped[k].focus(); } catch (e) { /* closed */ }
        }
        this.sync();
    },

    // › folds it to the rail; ‹ (or a device in the rail) opens it again
    setRail(on) {
        this.rail = !!on;
        this.sync();
    },

    sync() {
        const dock = this.el('dev-dock');
        if (!dock) return;
        const root = document.documentElement;
        for (const k of this.KINDS) {
            // Closed: it starts counting again, and isn't left popped out
            if (!this.isOpen(k)) {
                this.count[k] = 0;
                if (this.popped[k]) this.popIn(k, { quiet: true });
            }
        }
        const docked = this.KINDS.filter(k => this.docked(k));
        if (!docked.includes(this.active) && docked.length) this.active = docked[0];
        const on = docked.length > 0;
        if (dock.classList.contains('hidden') === on) dock.classList.toggle('hidden', !on);
        root.classList.toggle('dock-on', on);
        root.classList.toggle('dock-folded', on && this.isRail());
        const tabs = this.el('dock-tabs');
        tabs.classList.toggle('hidden', docked.length < 2);
        const tab = tabs.querySelector(`input[value="${this.active}"]`);
        if (tab && !tab.checked) tab.checked = true;
        for (const k of this.KINDS) {
            const p = this.panel(k);
            if (!p) continue;
            const away = !docked.includes(k) || k !== this.active;
            if (p.classList.contains('dock-away') !== away) p.classList.toggle('dock-away', away);
            this.syncRail(k, docked.includes(k));
            this.syncButton(k);
            if (this.popped[k] && this.popped[k]._mini) this.syncMini(k);
        }
        // The live view only while it can be seen (frames cost the camera time)
        const live = this.showing('cam');
        if (live !== this._live) {
            this._live = live;
            if (typeof Camera !== 'undefined' && Camera.session) Camera.syncLive();
        }
    },

    // The toolbar's Scan or Camera button: a dot while it's popped out
    // (clicking it brings that window forward)
    syncButton(k) {
        const b = this.el(k === 'scan' ? 'btn-scan' : 'btn-camera');
        if (b) b.classList.toggle('dock-elsewhere', !!this.popped[k]);
    },

    // ---- The one big button: what the panel's own main button does now ----

    // The panel's button that does the main thing in this state
    primary(k) {
        const p = this.panel(k);
        const state = p.dataset.state;
        if (k === 'scan') return this.el(state === 'scanning' || p.classList.contains('waiting') ? 'scan-stop' : 'scan-go');
        return this.el(state === 'setup' ? 'cam-go' : state === 'live' ? 'cam-take' : 'cam-stop');
    },

    // Working: scanning or previewing, or the camera connected
    busy(k) {
        const p = this.panel(k);
        if (k === 'scan') return p.dataset.state === 'scanning' || p.classList.contains('waiting');
        return p.dataset.state === 'live' || p.dataset.state === 'connecting';
    },

    go(k) {
        const b = this.primary(k);
        if (b && !b.disabled) b.click();
    },

    // What the big button says (Stop, Scan more, Take photo…)
    goText(k) {
        const b = this.primary(k);
        if (!b) return '';
        const t = b.textContent.trim();
        return k === 'cam' && b.id === 'cam-take' ? `${t} (F12)` : t;
    },

    stops(k) { const b = this.primary(k); return !!b && /stop$/.test(b.id); },

    syncRail(k, shown) {
        const row = this.el('dock-rail').querySelector(`[data-kind="${k}"]`);
        if (!row) return;
        if (row.hidden === shown) row.hidden = !shown;
        if (!shown) return;
        row.dataset.busy = this.busy(k) ? '1' : '';
        const go = row.querySelector('[data-go]');
        const b = this.primary(k);
        const text = this.goText(k);
        if (go.title !== text) { go.title = text; go.setAttribute('aria-label', text); }
        go.disabled = !b || b.disabled;
        go.classList.toggle('stop', this.stops(k));
        const n = this.count[k];
        row.querySelector('[data-count]').textContent = n ? `${n} in` : '';
    },

    // A photo came in (scan.js, camera.js: addThumb)
    came(k) {
        this.count[k]++;
        this.sync();
    },

    // ---- What's remembered ----

    prefs() {
        try { return JSON.parse(localStorage.getItem(this.KEY) || '{}') || {}; } catch (e) { return {}; }
    },

    // undefined forgets one
    setPref(name, value) {
        try { localStorage.setItem(this.KEY, JSON.stringify({ ...this.prefs(), [name]: value })); } catch (e) { /* private */ }
    },

    // ---- Its width ----

    // The glass previewed, or the live view made bigger: a width of its own
    // (style.css: --dock-w)
    widthName() {
        const p = this.panel(this.active);
        return p && (p.dataset.state === 'preview' || p.classList.contains('big')) ? 'wide' : 'width';
    },

    // px, or null for the dock's own width
    setWidth(name, px) {
        const root = document.documentElement.style;
        if (px === null) root.removeProperty(`--dock-user-${name}`);
        else root.setProperty(`--dock-user-${name}`, `${px}px`);
    },

    // Its left edge: drag to resize, double-click for its own width. The
    // photos follow as it moves (the ResizeObserver in init)
    initGrip(dock) {
        const saved = this.prefs();
        for (const name of ['width', 'wide']) if (saved[name] >= this.NARROWEST) this.setWidth(name, saved[name]);
        const grip = this.el('dock-grip');
        let name = null, startX = 0, startW = 0, px = null;
        const move = (e) => {
            const w = startW + startX - e.clientX;
            // Not until it's moved: a click or a double-click isn't a width
            if (px === null && Math.abs(w - startW) < 2) return;
            px = Math.round(Math.max(this.NARROWEST, Math.min(innerWidth / 2, w)));
            this.setWidth(name, px);
        };
        const end = () => {
            grip.classList.remove('dragging');
            document.body.style.cursor = '';
            removeEventListener('pointermove', move);
            removeEventListener('pointerup', end);
            removeEventListener('pointercancel', end);
            if (px !== null) this.setPref(name, px);
        };
        grip.addEventListener('pointerdown', (e) => {
            if (e.button !== 0) return;
            e.preventDefault();
            name = this.widthName();
            startX = e.clientX;
            startW = dock.offsetWidth;
            px = null;
            try { grip.setPointerCapture(e.pointerId); } catch (err) { /* not a live pointer */ }
            grip.classList.add('dragging');
            document.body.style.cursor = 'ew-resize';
            addEventListener('pointermove', move);
            addEventListener('pointerup', end);
            addEventListener('pointercancel', end);
        });
        grip.addEventListener('dblclick', () => {
            const n = this.widthName();
            this.setWidth(n, null);
            this.setPref(n, undefined);
        });
        // The buttons float over what's in the dock: how much room they
        // take (two rows when it's narrow), for what runs under them
        const feet = new ResizeObserver((entries) => {
            for (const { target } of entries) if (target.offsetHeight) target.parentElement.style.setProperty('--foot-h', `${target.offsetHeight}px`);
        });
        dock.querySelectorAll('.scan-dock-foot').forEach(f => feet.observe(f));
    },

    // ---- Pop out ----

    popOnMin() { return this.prefs().popOnMin !== false; },

    setPopOnMin(on) {
        this.setPref('popOnMin', !!on);
        this.app.showToast(on ? 'Scan and Camera pop out when jEditor is minimized' : 'Scan and Camera stay in jEditor when it\'s minimized', 3000);
    },

    // Into a small window that stays on top (mini.html, filled from here)
    popOut(k, { auto = false } = {}) {
        if (!Host.has('popout') || !this.isOpen(k)) return false;
        if (this.popped[k]) {
            try { this.popped[k].focus(); } catch (e) { /* closed */ }
            return true;
        }
        const [w, h] = this.MINI[k];
        // The app makes it its own kind of window: on top, out of the
        // taskbar, snapped to the screen's edges (src/MiniForm.cs)
        const win = window.open(`mini.html?${k}`, `jeditor-mini-${k}`, `popup,width=${w},height=${h}`);
        if (!win) return false;
        this.popped[k] = win;
        this.auto[k] = auto;
        // mini.html says when it's there (miniReady); until then, its spot
        this.sync();
        return true;
    },

    // mini.html has loaded: filled from here
    miniReady(win) {
        const k = this.KINDS.find(x => this.popped[x] === win);
        if (!k) { try { win.close(); } catch (e) { /* gone */ } return; }
        this.buildMini(k, win);
        // Its own close button docks it again
        win.addEventListener('pagehide', () => {
            if (this.popped[k] === win) this.popIn(k, { closed: true });
        });
        this.sync();
    },

    // Back into the dock. `quiet`: not brought forward (jEditor is closing,
    // or the scanner or camera was closed)
    popIn(k, { quiet = false, closed = false } = {}) {
        const win = this.popped[k];
        if (!win) return;
        delete this.popped[k];
        delete this.auto[k];
        if (!closed) try { win.close(); } catch (e) { /* gone */ }
        if (quiet) return;
        this.active = k;
        this.rail = false;
        this.sync();
        // From the popped-out window: jEditor comes back with it
        const native = window.JEditorNative;
        if (native && native.showWindow) native.showWindow();
    },

    // The window minimized (true) or back (false): what's working pops
    // out with it, and back in again
    minimized(min) {
        if (min) {
            if (!this.popOnMin()) return;
            for (const k of this.KINDS) if (this.docked(k) && this.busy(k)) this.popOut(k, { auto: true });
        } else {
            for (const k of this.KINDS) {
                if (!this.popped[k] || !this.auto[k]) continue;
                this.popIn(k, { quiet: true });
                this.active = k; // shown again, as it was
            }
            this.sync();
        }
    },

    // ---- The popped-out window ----

    ICONS: {
        in: '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><path d="M15 9v6H9"/><path d="M15 15 7 7"/></svg>'
    },

    buildMini(k, win) {
        const d = win.document;
        const html = d.documentElement;
        // jEditor's look: light or dark, the accent, the density, the platform
        for (const a of [...document.documentElement.attributes]) {
            if (a.name === 'class') html.className = a.value.split(/\s+/).filter(c => c && !c.startsWith('dock-')).join(' ');
            else if (a.name.startsWith('data-') || a.name === 'style') html.setAttribute(a.name, a.value);
        }
        d.title = k === 'scan' ? 'Scan' : 'Camera';
        const body = d.body;
        body.className = 'mini-body';
        body.innerHTML = `
            <div class="mini" data-kind="${k}">
                <div class="mini-head">
                    <span class="dock-dot" aria-hidden="true"></span>
                    <span class="mini-name"></span>
                    <span class="mini-state"></span>
                    <button type="button" class="btn ghost icon sm mini-in" title="Back into jEditor" aria-label="Back into jEditor">${this.ICONS.in}</button>
                </div>
                <div class="mini-view"><img class="mini-img" alt="" draggable="false"><div class="mini-kept scan-kept-bed" aria-hidden="true"></div><span class="mini-note"></span></div>
                <div class="mini-status" role="status"></div>
                <div class="mini-meta"><span class="mini-dest"></span><span class="mini-count"></span></div>
                <label class="scan-live-show mini-show" title="Opens each photo large in jEditor as it comes in"><span>Show each new photo</span><input type="checkbox" class="switch"></label>
                <button type="button" class="btn primary mini-go"></button>
            </div>`;
        const q = (s) => body.querySelector(s);
        win._mini = { root: q('.mini'), q };
        q('.mini-in').addEventListener('click', () => this.popIn(k));
        q('.mini-go').addEventListener('click', () => this.go(k));
        // The same switch as the panel's (scan.js, camera.js: setShow)
        q('.mini-show input').addEventListener('change', (e) => {
            const own = this.el(`${k}-show-live`);
            own.checked = e.target.checked;
            own.dispatchEvent(new Event('change'));
        });
        // Double-click what it sees: back into jEditor, to change things there
        q('.mini-view').addEventListener('dblclick', () => this.popIn(k));
        // F12 takes a photo here too
        d.addEventListener('keydown', (e) => {
            if (e.key === 'F12' && k === 'cam') {
                e.preventDefault();
                Camera.shoot();
            }
        });
        this.syncMini(k);
    },

    syncMini(k) {
        const win = this.popped[k];
        const m = win && win._mini;
        if (!m) return;
        const { q } = m;
        const p = this.panel(k);
        const state = p.dataset.state;
        const set = (sel, text) => { const e = q(sel); if (e.textContent !== text) e.textContent = text; };
        m.root.dataset.busy = this.busy(k) ? '1' : '';
        m.root.dataset.state = state;
        set('.mini-name', this.deviceName(k));
        set('.mini-state', this.stateText(k));
        // What it sees
        const img = q('.mini-img'), kept = q('.mini-kept');
        let src = '', note = '', keptHtml = '';
        if (k === 'cam') {
            const frame = this.el('cam-frame');
            src = frame.getAttribute('src') || '';
            note = src ? '' : (this.el('cam-view-note').textContent || (state === 'setup' ? 'Not connected' : ''));
        } else {
            const keptBox = this.el('scan-kept');
            if (keptBox && !keptBox.classList.contains('hidden') && state !== 'scanning') keptHtml = this.el('scan-kept-bed').innerHTML;
            else {
                const last = this.el('scan-strip').querySelector('figure:last-child img');
                src = last ? last.src : '';
            }
            if (!src && !keptHtml) note = state === 'scanning' ? 'Scanning…' : 'Nothing scanned yet';
        }
        if ((img.getAttribute('src') || '') !== src) { if (src) img.src = src; else img.removeAttribute('src'); }
        img.hidden = !src;
        if (kept.innerHTML !== keptHtml) {
            kept.innerHTML = keptHtml;
            kept.style.aspectRatio = keptHtml ? this.el('scan-kept-bed').style.aspectRatio : '';
        }
        kept.hidden = !keptHtml;
        set('.mini-note', note);
        const status = this.el(k === 'scan' ? 'scan-status' : 'cam-status');
        set('.mini-status', status ? status.textContent : '');
        q('.mini-status').classList.toggle('error', !!status && status.classList.contains('error'));
        const folder = this.el(k === 'scan' ? 'scan-folder' : 'cam-folder').value;
        set('.mini-dest', `Into ${Folders.label(folder)}`);
        set('.mini-count', this.count[k] ? `${this.count[k]} in` : '');
        const show = q('.mini-show input'), own = this.el(`${k}-show-live`);
        if (own && show.checked !== own.checked) show.checked = own.checked;
        const go = q('.mini-go'), b = this.primary(k);
        set('.mini-go', this.goText(k));
        go.disabled = !b || b.disabled;
        go.classList.toggle('primary', !this.stops(k));
        go.classList.toggle('secondary', this.stops(k));
    },

    // The scanner's or the camera's name, as its list says it
    deviceName(k) {
        const sel = this.el(k === 'scan' ? 'scan-device' : 'cam-device');
        const o = sel && sel.selectedOptions[0];
        return o && o.value ? o.textContent.replace(/\s*\(.*\)$/, '') : (k === 'scan' ? 'Scanner' : 'Camera');
    },

    stateText(k) {
        const p = this.panel(k);
        const s = p.dataset.state;
        if (k === 'scan') {
            if (p.classList.contains('waiting')) return 'Previewing';
            return { scanning: 'Scanning', done: 'Done', preview: 'Preview' }[s] || 'Ready';
        }
        return { live: 'Live', connecting: 'Connecting…' }[s] || 'Not connected';
    }
};

// For mini.html, which finds it on the window that opened it (a const
// isn't a property of the window)
window.DevDock = DevDock;
