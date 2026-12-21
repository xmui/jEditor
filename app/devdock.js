// Scan and Camera's place on screen (scan.js, camera.js): a dock down the
// window's right edge, solid as the sidebar is (docked is solid, floating
// is glass), that makes room rather than covering the photos. What goes
// in it stays scan.js's and camera.js's; this only places it.
//
//   full      the scanner's or the camera's controls, with the switch
//             between them at the top. Its edge drags to resize it
//             (double-click: its own width again), and that's remembered;
//             the glass preview and the bigger live view, which are wider,
//             remember one of their own
//   rail      › folds it to a slim rail: its status, its one big
//             button (Scan, Stop, Shoot) and how many came in. Adjust,
//             Paint and Crop always have the rail, beside their own panel
//   pop out   (the Windows app: Host.has('popout')) the whole panel, its
//             switch included, moves into a window of its own that stays on
//             top of every app and snaps to the screen's edges
//             (src/MiniForm.cs), to keep going with jEditor minimized. The
//             dock and its rail go, and the photos take the room. Its ⧉, or
//             its own close button, docks it again. Minimizing jEditor while
//             it's working pops it out by itself, and bringing jEditor back
//             docks it again (right-click Pop out: on or off)
//
// There's one panel: the scanner or the camera, never both. The switch goes
// from one to the other, and waits while one is working.
//
// The popped-out window is a page of jEditor's own (mini.html) that the
// panel itself is moved into, not a copy, so there's one scan and one
// camera, whichever place shows them. find() looks for its parts in both.

const DevDock = {
    // { popOnMin: false } when turned off; { width, wide }: dragged to, px
    KEY: 'jeditor.devDock',
    NARROWEST: 280, // px; the widest is half the window
    KINDS: ['scan', 'cam'],
    // The popped-out window's sizes: the scanner's and the camera's setup and
    // the photos coming in, the live view, and the glass preview (or the
    // live view made bigger). Resized, each is remembered
    POP: { small: [400, 560], live: [620, 740], wide: [1100, 780] },

    win: null, // the window it's popped out into
    auto: false, // popped out by minimizing jEditor
    count: { scan: 0, cam: 0 }, // came in since it was opened

    // One of its parts, in the dock or popped out
    find(id) {
        return document.getElementById(id) || (this.popDoc && this.popDoc.getElementById(id)) || null;
    },

    el(id) { return this.find(id); },
    all(sel) { return [...(this.dock || this.el('dev-dock')).querySelectorAll(sel)]; },
    panel(k) { return this.el(k === 'scan' ? 'scan-panel' : 'cam-panel'); },
    owner(k) { return k === 'scan' ? Scan : Camera; },
    other(k) { return k === 'scan' ? 'cam' : 'scan'; },

    init(app) {
        this.app = app;
        const dock = this.dock = this.el('dev-dock');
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
            if (r.checked) this.owner(r.value).open();
            this.sync(); // it may have stayed (no project open)
        }));
        dock.querySelectorAll('[data-show]').forEach(b => b.addEventListener('click', () => {
            this.setRail(false);
            this.show();
        }));
        dock.querySelectorAll('[data-go]').forEach(b => b.addEventListener('click', () => this.go(b.dataset.go)));
        for (const k of this.KINDS) {
            const pop = this.el(`${k}-pop`);
            if (!pop) continue;
            pop.addEventListener('click', () => { if (this.win) this.popIn(); else this.popOut(); });
            pop.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                e.stopPropagation();
                if (this.win) return;
                const on = this.popOnMin();
                app.openContextMenu([
                    ['Pop out now', () => this.popOut()],
                    ['Pop out when jEditor is minimized', () => this.setPopOnMin(!on), false, on]
                ], e.clientX, e.clientY);
            });
        }
        this.initGrip(dock);
        // The Windows app says when its window is minimized or back (bridge.js)
        addEventListener('jeditor-minimized', (e) => this.minimized(!!(e.detail && e.detail.minimized)));
        addEventListener('pagehide', () => this.popIn({ quiet: true }));
        // Its width (style.css: --dock-now) changes what's beside it: the
        // grid, the photo, a mode's canvas, which follow the window's size
        this.width = 0;
        new ResizeObserver(() => this.resized()).observe(dock);
        this.watchSizes(window);
        // Its look follows jEditor's while it's popped out
        new MutationObserver(() => { if (this.popDoc) this.dress(this.popDoc); }).observe(document.documentElement, { attributes: true });
        // A question it asks is jEditor's own: its window comes forward
        const ask = document.getElementById('ui-dialog');
        if (ask) new MutationObserver(() => {
            if (this.popDoc && !ask.classList.contains('hidden')) this.showApp();
        }).observe(ask, { attributes: true, attributeFilter: ['class'] });
        this.sync();
    },

    // ---- What shows where ----

    isOpen(k) {
        const p = this.panel(k);
        return !!p && !p.classList.contains('hidden') && !p.classList.contains('host-missing');
    },

    // The one that's open, if either is
    open() { return this.KINDS.find(k => this.isOpen(k)) || null; },

    // Adjust, Paint, Crop or Duplicates is open: the dock is a rail there
    inMode() { return !!document.querySelector('.mode-screen:not(.hidden)'); },

    isRail() { return !!this.rail || this.inMode(); },

    // Its controls can be seen: docked in full, or popped out
    showing(k) { return this.isOpen(k) && (!!this.win || !this.isRail()); },

    // The panel is about to be this one's (scan.js and camera.js open()):
    // the other is closed, unless it's working: then that's shown instead
    take(k) {
        const o = this.other(k);
        if (!this.isOpen(o)) return true;
        if (!this.busy(o)) {
            this.owner(o).close();
            if (!this.isOpen(o)) return true;
        }
        this.app.showToast(this.busyText(o), 3500);
        this.show();
        return false;
    },

    busyText(k) { return k === 'scan' ? 'Stop the scan first, then switch to the camera' : 'Disconnect the camera first, then switch to the scanner'; },

    // Shown in full (scan.js and camera.js open())
    show() {
        this.rail = false;
        if (this.win) try { this.win.focus(); } catch (e) { /* closed */ }
        this.sync();
    },

    // › folds it to the rail; ‹ (or the device in the rail) opens it again
    setRail(on) {
        this.rail = !!on && !this.win;
        this.sync();
    },

    sync() {
        const dock = this.dock;
        if (!dock) return;
        const root = document.documentElement;
        const k = this.open();
        // Closed: it starts counting again, and isn't left popped out
        for (const x of this.KINDS) if (x !== k) this.count[x] = 0;
        if (!k && this.win) this.popIn({ quiet: true });
        const on = !!k && !this.win;
        if (dock.classList.contains('hidden') === !!k) dock.classList.toggle('hidden', !k);
        root.classList.toggle('dock-on', on);
        root.classList.toggle('dock-folded', on && this.isRail());
        // The switch, where there's a scanner and a camera to switch between
        const tabs = this.el('dock-tabs');
        tabs.classList.toggle('hidden', !(Host.has('scan') && Host.has('camera')));
        const busy = !!k && this.busy(k);
        for (const r of tabs.querySelectorAll('input')) {
            if (r.checked !== (r.value === k)) r.checked = r.value === k;
            const wait = busy && r.value !== k;
            if (r.disabled !== wait) r.disabled = wait;
            const why = wait ? this.busyText(k) : '';
            if (r.parentElement.title !== why) r.parentElement.title = why;
        }
        for (const x of this.KINDS) {
            if (!this.panel(x)) continue;
            this.syncRail(x, x === k);
            this.syncButton(x);
        }
        if (this.popDoc) this.syncPop(k);
        // The live view only while it can be seen (frames cost the camera time)
        const live = this.showing('cam');
        if (live !== this._live) {
            this._live = live;
            if (typeof Camera !== 'undefined' && Camera.session) Camera.syncLive();
        }
    },

    // What's beside the dock follows the window's size: told when the
    // room it has changes
    resized() {
        const w = this.win || this.dock.classList.contains('hidden') ? 0 : this.dock.offsetWidth;
        if (w === this.width) return;
        this.width = w;
        dispatchEvent(new Event('resize'));
    },

    // The toolbar's Scan or Camera button: a dot while it's popped out
    // (clicking it brings that window forward)
    syncButton(k) {
        const b = this.el(k === 'scan' ? 'btn-scan' : 'btn-camera');
        if (b) b.classList.toggle('dock-elsewhere', !!this.win && this.isOpen(k));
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

    // For Find anything (palette.js): [id, name, other words, run]. Opening
    // either also goes to it from the other; what the open one does now,
    // and popping it out or in, are there in every mode, as its rail is
    commands(opens) {
        const out = [], k = this.open();
        if (opens && Host.has('scan')) out.push(['dock.scan', 'Scan…', 'scanner scanning switch to the scanner', () => Scan.open()]);
        if (opens && Host.has('camera')) out.push(['dock.camera', 'Camera…', 'tether capture shoot switch to the camera', () => Camera.open()]);
        if (!k) return out;
        const b = this.primary(k);
        if (b && !b.disabled) {
            const [id, name] = k === 'scan' ? (this.stops(k) ? ['dock.stop', 'Stop scanning'] : ['dock.go', 'Start scanning'])
                : b.id === 'cam-take' ? ['dock.shoot', 'Take photo']
                    : this.stops(k) ? ['dock.stop', 'Disconnect the camera'] : ['dock.go', 'Connect the camera'];
            out.push([id, name, 'scan capture shoot camera tether', () => this.go(k)]);
        }
        if (Host.has('popout')) {
            if (this.win) out.push(['dock.popin', 'Pop in Scan and Camera', 'dock back into jeditor', () => this.popIn()]);
            else out.push(['dock.popout', 'Pop out Scan and Camera', 'window on top', () => this.popOut()]);
        }
        return out;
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
        const row = this.dock.querySelector(`[data-kind="${k}"]`);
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
        const p = this.panel(this.open() || 'scan');
        return p.dataset.state === 'preview' || p.classList.contains('big') ? 'wide' : 'width';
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
    },

    // The buttons float over what's in the dock: how much room they take
    // (two rows when it's narrow), for what runs under them; and the glass
    // fitted to its room (scan-preview.js). Watched by the window it's in:
    // jEditor's own does no layout while it's minimized
    watchSizes(win) {
        if (this._sizes) this._sizes.disconnect();
        this._sizes = new win.ResizeObserver((entries) => {
            for (const { target } of entries) {
                if (target.id === 'scan-pv-stage') ScanPreview.fit();
                else if (target.offsetHeight) target.parentElement.style.setProperty('--foot-h', `${target.offsetHeight}px`);
            }
        });
        this.all('.scan-dock-foot, #scan-pv-stage').forEach(f => this._sizes.observe(f));
    },

    // ---- Pop out ----

    popOnMin() { return this.prefs().popOnMin !== false; },

    setPopOnMin(on) {
        this.setPref('popOnMin', !!on);
        this.app.showToast(on ? 'Scan and Camera pop out when jEditor is minimized' : 'Scan and Camera stay in jEditor when it\'s minimized', 3000);
    },

    // Into a window of its own that stays on top (mini.html, which the
    // panel is moved into once it's there: miniReady)
    popOut({ auto = false } = {}) {
        const k = this.open();
        if (!Host.has('popout') || !k) return false;
        if (this.win) {
            try { this.win.focus(); } catch (e) { /* closed */ }
            return true;
        }
        this.popName = this.popSizeName(k);
        const [w, h] = this.popSize(this.popName);
        // The app makes it its own kind of window: on top, out of the
        // taskbar, snapped to the screen's edges (src/MiniForm.cs)
        const win = window.open('mini.html', 'jeditor-mini-panel', `popup,width=${w},height=${h}`);
        if (!win) return false;
        this.win = win;
        this.auto = auto;
        // Gone without saying (pagehide): docked again all the same
        this._gone = setInterval(() => { if (win.closed && this.win === win) this.popIn({ closed: true }); }, 500);
        this.sync();
        return true;
    },

    // mini.html has loaded: the panel moves in
    miniReady(win) {
        if (this.win !== win) { try { win.close(); } catch (e) { /* gone */ } return; }
        const d = this.popDoc = win.document;
        this.dress(d);
        d.body.className = 'mini-body';
        this.home = document.createComment('dev-dock');
        this.dock.before(this.home);
        this.dock.classList.add('popped');
        d.body.appendChild(this.dock);
        this.watchSizes(win);
        // Its own close button docks it again
        win.addEventListener('pagehide', () => { if (this.win === win) this.popIn({ closed: true }); });
        // Resized by hand: that size is remembered
        let due = 0;
        win.addEventListener('resize', () => {
            clearTimeout(due);
            due = setTimeout(() => {
                if (this.win !== win || !win.innerWidth) return;
                const [w, h] = this.popSize(this.popName);
                if (Math.abs(win.innerWidth - w) > 2 || Math.abs(win.innerHeight - h) > 2) this.setPref('pop', { ...this.prefs().pop, [this.popName]: [win.innerWidth, win.innerHeight] });
            }, 300);
        });
        // F12 takes a photo here too
        d.addEventListener('keydown', (e) => {
            if (e.key !== 'F12' || !Camera.connected) return;
            e.preventDefault();
            Camera.shoot();
        });
        this.sync();
        this.resized();
    },

    // Back into the dock, at the width it had. `quiet`: jEditor isn't
    // brought forward (it's closing, or the scanner or camera was closed)
    popIn({ quiet = false, closed = false } = {}) {
        const win = this.win;
        if (!win) return;
        this.win = null;
        this.auto = false;
        clearInterval(this._gone);
        if (this.popDoc) {
            for (const b of this.all('.dock-pop')) {
                b.title = 'Pop out: keeps working with jEditor minimized';
                b.setAttribute('aria-label', 'Pop out');
            }
            this.popDoc = null;
            this.dock.classList.remove('popped');
            this.home.replaceWith(this.dock);
            this.watchSizes(window);
        }
        if (!closed) try { win.close(); } catch (e) { /* gone */ }
        this.rail = false;
        this.sync();
        this.resized();
        if (!quiet) this.showApp();
    },

    // jEditor's own window, back from minimized and in front
    showApp() {
        const native = window.JEditorNative;
        if (native && native.showWindow) native.showWindow();
    },

    // The window minimized (true) or back (false): what's working pops
    // out with it, and back in again
    minimized(min) {
        const k = this.open();
        if (min) {
            if (k && !this.win && this.popOnMin() && this.busy(k)) this.popOut({ auto: true });
        } else if (this.win && this.auto) this.popIn({ quiet: true });
    },

    // ---- The popped-out window ----

    // jEditor's look: light or dark, the accent, the density, the platform
    dress(d) {
        const html = d.documentElement;
        for (const a of [...document.documentElement.attributes]) {
            const v = a.name === 'class' ? a.value.split(/\s+/).filter(c => c && !c.startsWith('dock-')).join(' ') : a.value;
            if ((a.name === 'class' || a.name === 'style' || a.name.startsWith('data-')) && html.getAttribute(a.name) !== v) html.setAttribute(a.name, v);
        }
        for (const a of [...html.attributes]) if (a.name.startsWith('data-') && !document.documentElement.hasAttribute(a.name)) html.removeAttribute(a.name);
    },

    popSizeName(k) {
        const p = this.panel(k);
        if (p.dataset.state === 'preview' || p.classList.contains('big')) return 'wide';
        return k === 'cam' && p.dataset.state !== 'setup' ? 'live' : 'small';
    },

    popSize(name) {
        const own = (this.prefs().pop || {})[name];
        const [w, h] = Array.isArray(own) ? own : this.POP[name];
        return [Math.min(w, screen.availWidth), Math.min(h, screen.availHeight - 40)];
    },

    // Its title, and as big as what it shows now needs: it grows for the
    // glass preview and the live view, as the old windows did
    syncPop(k) {
        const title = k === 'cam' ? 'Camera' : 'Scan';
        if (this.popDoc.title !== title) this.popDoc.title = title;
        for (const b of this.all('.dock-pop')) {
            const t = 'Back into jEditor';
            if (b.title !== t) { b.title = t; b.setAttribute('aria-label', t); }
        }
        const name = this.popSizeName(k);
        if (name === this.popName) return;
        this.popName = name;
        const [w, h] = this.popSize(name);
        const native = window.JEditorNative;
        if (native && native.popSize) native.popSize(w, h);
    }
};

// For mini.html, which finds it on the window that opened it (a const
// isn't a property of the window)
window.DevDock = DevDock;
