// Spot removal in Adjust (adjust.js; the maths in retouch.js): heal or
// clone circles over specks, dust, scratches and blemishes, like
// Lightroom's Spot Removal, and a dust finder for scans.
//
//   Click a speck: a spot there, its source picked from nearby where the
//     surroundings match best. Drag from a speck instead to choose where
//     it's copied from yourself.
//   Drag a spot to move it, its source (the dashed circle) to copy from
//     somewhere else, its edge to make it bigger or smaller.
//   Right-click a spot, or Delete, to take it away. Shift-click (or
//     Ctrl-click) picks more than one, and Delete or a right-click takes
//     them all off, as one step to undo.
//   H (or Show marks) hides every mark, to see the photo as it will be.
//   Find dust puts a heal spot on every speck it finds (Sensitivity: how
//     faint a speck it looks for); Clear found takes those off again.
//   In Restore, a click takes a speck off (Dust and scratches) or makes a
//     red eye dark (Red-eye), and a drag along a scratch or crease takes it
//     off (a line, its width fitted to the scratch: Size sets it when it's
//     chosen); Find scratches puts a line on every one it finds.
//
// Places are on the photo as it is on disk (Develop.cropMap), as masks'
// are, so a crop later doesn't move them.

const AdjustSpots = {
    sel: -1,
    picked: new Set(), // more spots chosen with it (Shift-click)
    tool: 'heal',
    pane: 'heal',      // Heal or Restore (usePane)
    restoreTool: 'dust', // what a click in Restore does: 'dust' or 'eye'
    size: 2,          // % of the photo's height (the diameter)
    feather: 40,
    opacity: 100,
    dust: 30,         // the finder's sensitivity: low, so it marks only what it's sure of
    show: true,

    el(id) { return document.getElementById(id); },

    init(ed) {
        this.ed = ed;
        this.cv = this.el('adj-spot-overlay');
        this.sec = this.el('adj-spots-sec');
        try {
            const kept = JSON.parse(localStorage.getItem('jeditor.spotTool') || 'null');
            if (kept && typeof kept === 'object') {
                if (kept.tool === 'clone') this.tool = 'clone';
                if (kept.restore === 'eye') this.restoreTool = 'eye';
                for (const k of ['size', 'feather', 'opacity']) if (typeof kept[k] === 'number') this[k] = kept[k];
                // (sens: the finder's, since it was made stricter; an older dust isn't kept)
                if (typeof kept.sens === 'number') this.dust = kept.sens;
            }
        } catch (e) { /* private mode */ }
        const tool = (key, label, min, max, step, get, set, title) => {
            const row = ed.slider(key, label, { range: { min, max, step, def: get() }, get, set, title });
            (ed.extraRows || (ed.extraRows = [])).push(row);
            return row;
        };
        // The tool's settings, and the selected spot's
        const spot = (fn) => { const s = this.current(); if (s) fn(s); };
        const rows = this.el('adj-spot-tools');
        const alt = ed.altName();
        const sizeTip = `The brush's size; ${alt} + scroll on the photo too. Double-click resets ([ or ])`;
        const softTip = `How soft its edge is. Double-click resets (Shift+[ or Shift+])`;
        rows.appendChild(tool('spot-size', 'Size', 0.2, 20, 0.1, () => this.size, (v) => {
            this.size = v;
            spot(s => { s.r = v / 200; });
            this.remember();
        }, sizeTip));
        rows.appendChild(tool('spot-feather', 'Feather', 0, 100, 1, () => this.feather, (v) => {
            this.feather = v;
            spot(s => { s.f = v / 100; });
            this.remember();
        }, softTip));
        rows.appendChild(tool('spot-opacity', 'Opacity', 5, 100, 1, () => this.opacity, (v) => {
            this.opacity = v;
            spot(s => { s.o = v / 100; });
            this.remember();
        }));

        // Red-eye is the spot tool in Restore (usePane); Heal has Heal and Clone
        this.el('adj-eye-tools').appendChild(tool('eye-size', 'Size', 0.2, 20, 0.1, () => this.size, (v) => {
            this.size = v;
            spot(s => { s.r = v / 200; });
            this.remember();
        }, sizeTip));
        // Beside it, how sure Find dust and scratches must be: low to start
        // with, as it's better to miss a speck than mark the photo's own
        this.sensRow = tool('dust-sens', 'Sensitivity', 0, 100, 1, () => this.dust, (v) => { this.dust = v; this.remember(); },
            'How faint a speck or scratch Find dust and scratches takes: low marks only what it\'s sure of. Double-click resets');
        this.el('adj-eye-tools').appendChild(this.sensRow);
        for (const t of ['heal', 'clone']) {
            this.el(`adj-spot-${t}`).addEventListener('click', (e) => {
                e.currentTarget.blur();
                this.tool = t;
                const s = this.current();
                // a red-eye spot has no source, so it stays one
                if (s && s.t !== t && (s.t === 'eye') === (t === 'eye')) { ed.pushHistory(); s.t = t; ed.changed(); }
                this.remember();
                this.sync();
            });
        }
        // Restore: what a click does, a speck of dust or a red eye
        for (const t of ['dust', 'eye']) {
            this.el(`adj-restore-${t}`).addEventListener('click', (e) => {
                e.currentTarget.blur();
                this.restoreTool = t;
                if (this.pane === 'restore') {
                    this.tool = t === 'eye' ? 'eye' : 'heal';
                    this.sel = -1;
                    this.picked.clear();
                }
                this.remember();
                this.sync();
            });
        }
        for (const id of ['adj-spot-show', 'adj-restore-show']) this.el(id).addEventListener('change', (e) => this.toggleShow(e.target.checked, false));
        this.el('adj-spot-delete').addEventListener('click', (e) => { e.currentTarget.blur(); this.removeChosen(); });
        this.el('adj-dust-find').addEventListener('click', (e) => { e.currentTarget.blur(); this.findDust(); });
        this.el('adj-dust-clear').addEventListener('click', (e) => { e.currentTarget.blur(); this.clearFound(); });

        // One section drawing on the photo at a time: masks or spots
        const masks = this.el('adj-masks-sec');
        this.sec.addEventListener('toggle', () => {
            ed.root.classList.toggle('adj-spots-open', this.sec.open);
            if (this.sec.open && masks && masks.open) masks.open = false;
            this.sync();
        });
        if (masks) masks.addEventListener('toggle', () => { if (masks.open && this.sec.open) this.sec.open = false; });

        const cv = this.cv;
        cv.addEventListener('pointerdown', (e) => this.down(e));
        cv.addEventListener('pointermove', (e) => this.move(e));
        cv.addEventListener('pointerup', (e) => this.up(e));
        cv.addEventListener('pointercancel', (e) => this.up(e));
        cv.addEventListener('pointerleave', () => { this.hover = null; this.draw(); });
        cv.addEventListener('contextmenu', (e) => {
            e.preventDefault();
            const hit = this.hit(this.point(e));
            if (!hit) return;
            // One of several chosen: all of them
            const chosen = this.chosen();
            if (chosen.length > 1 && chosen.includes(this.spots()[hit.i])) this.removeChosen();
            else this.remove(hit.i);
        });
        // Delete or Backspace: the spots chosen
        document.addEventListener('keydown', (e) => {
            if (!this.active() || !this.chosen().length || (e.key !== 'Delete' && e.key !== 'Backspace')) return;
            if (e.target && /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
            e.preventDefault();
            e.stopPropagation();
            this.removeChosen();
        }, true);
    },

    // ---- The brush (Adjust's brush keys, adjust.js) ----

    // Out whenever the section is: a click makes a spot the brush's size
    brushOn() {
        return this.active() && !this.drag;
    },

    getBrush() {
        return { size: this.size, soft: this.feather };
    },

    setBrush({ size, soft }) {
        if (size != null) this.size = Math.round(Math.min(20, Math.max(0.2, size)) * 10) / 10;
        if (soft != null) this.feather = Math.round(Math.min(100, Math.max(0, soft)));
        this.remember();
        this.ed.sync();
        this.draw();
    },

    // Restore's tool is Dust and scratches (a heal spot, or a line when
    // dragged) or Red-eye; Heal's is Heal or Clone (whichever was used
    // last): a spot chosen in one isn't carried to the other
    usePane(id) {
        const restore = id === 'restore';
        if (restore === (this.pane === 'restore')) return;
        this.sel = -1;
        this.picked.clear();
        this.drag = null;
        if (restore) {
            this.healTool = this.tool;
            this.pane = 'restore';
            this.tool = this.restoreTool === 'eye' ? 'eye' : 'heal';
        } else {
            this.pane = 'heal';
            this.tool = this.healTool || 'heal';
        }
        this.sync();
    },

    remember() {
        const tool = this.pane === 'restore' ? (this.healTool || 'heal') : this.tool;
        try { localStorage.setItem('jeditor.spotTool', JSON.stringify({ tool, restore: this.restoreTool, size: this.size, feather: this.feather, opacity: this.opacity, sens: this.dust })); } catch (e) { /* private mode */ }
    },

    // The marks on the photo shown or hidden (H, Show marks), to see the
    // photo as it will be; the spots stay and still work
    toggleShow(on = !this.show, say = true) {
        this.show = !!on;
        for (const id of ['adj-spot-show', 'adj-restore-show']) { const c = this.el(id); if (c) c.checked = this.show; }
        if (say) this.ed.app.showToast(this.show ? 'Marks shown (H)' : 'Marks hidden: the photo as it will be (H)', 1400, 'adj-marks', null, { kind: 'adjust' });
        this.draw();
    },

    // Opened on a photo
    reset() {
        this.sel = -1;
        this.picked.clear();
        this.drag = null;
        this._Y = null;
        this.sync();
    },

    active() {
        return !!(this.sec && this.sec.open && this.ed.ready);
    },

    spots() {
        const a = this.ed.a;
        if (!a) return [];
        if (!a.spots) a.spots = [];
        return a.spots;
    },

    current() {
        return this.spots()[this.sel] || null;
    },

    remove(i) {
        if (!this.spots()[i]) return;
        this.ed.pushHistory();
        const [gone] = this.spots().splice(i, 1);
        this.picked.delete(gone);
        this.sel = -1;
        this.sync();
        this.ed.changed();
    },

    // The spots chosen: the one being worked on and those Shift-clicked
    chosen() {
        const list = this.spots(), out = [...this.picked].filter(s => list.includes(s));
        const s = this.current();
        if (s && !out.includes(s)) out.push(s);
        return out;
    },

    // Every spot chosen, taken off as one step
    removeChosen() {
        const gone = new Set(this.chosen());
        if (!gone.size) return;
        this.ed.pushHistory();
        this.ed.a.spots = this.spots().filter(s => !gone.has(s));
        this.sel = -1;
        this.picked.clear();
        this.sync();
        this.ed.changed();
        if (gone.size > 1) this.ed.app.showToast(`Took off ${gone.size} spots (Ctrl+Z puts them back)`, 1800, null, null, { kind: 'adjust' });
    },

    // Shift-click (or Ctrl-click) on a spot: in or out of the ones chosen
    pick(i) {
        const list = this.spots(), s = list[i], cur = this.current();
        if (!s) return;
        if (s === cur) {
            // out: another chosen one takes its place
            const next = [...this.picked].find(x => list.includes(x));
            this.picked.delete(next);
            this.sel = next ? list.indexOf(next) : -1;
        } else if (this.picked.has(s)) {
            this.picked.delete(s);
        } else {
            if (cur) this.picked.add(cur);
            this.sel = i;
        }
        this.sync();
    },

    // What the finders put on: n dust spots and m scratches, in words
    foundWords(n, m) {
        return [n ? `${n} dust spot${n === 1 ? '' : 's'}` : '', m ? `${m} scratch${m === 1 ? '' : 'es'}` : ''].filter(Boolean).join(' and ');
    },

    clearFound() {
        const found = this.spots().filter(s => s.d);
        if (!found.length) { this.ed.app.showToast('Nothing found to clear'); return; }
        const m = found.filter(s => s.t === 'line').length;
        this.ed.pushHistory();
        this.ed.a.spots = this.spots().filter(s => !s.d);
        this.sel = -1;
        this.picked.clear();
        this.sync();
        this.ed.changed();
        this.ed.app.showToast(`Cleared ${this.foundWords(found.length - m, m)}`, 1600, null, null, { kind: 'adjust' });
    },

    // The working copy's brightness, small (picking sources)
    luma() {
        if (this._Y) return this._Y;
        const base = this.ed.base;
        const s = Math.min(1, 1200 / Math.max(base.width, base.height));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(base.width * s));
        c.height = Math.max(1, Math.round(base.height * s));
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(base, 0, 0, c.width, c.height);
        const img = g.getImageData(0, 0, c.width, c.height);
        this._Y = { Y: Retouch.luma(img), W: c.width, H: c.height };
        c.width = c.height = 0;
        return this._Y;
    },

    // Find dust and scratches, together: a heal spot on every speck, a line
    // along every hair and scratch (Retouch.findDust, findScratches), at
    // one Sensitivity. What was found before goes; spots of your own stay
    async findDust() {
        const ed = this.ed, app = ed.app;
        if (!ed.ready || this._finding) return;
        this._finding = true;
        app.beginTask('dust', 'Finding dust and scratches…');
        try {
            await new Promise(r => setTimeout(r, 30));
            const base = ed.base;
            const img = base.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, base.width, base.height);
            const keep = this.spots().filter(s => !s.d);
            const dust = Retouch.findDust(img, { sensitivity: this.dust, keep });
            const room = Retouch.MAX_SPOTS - keep.length - dust.length;
            const lines = room > 0 ? Retouch.findScratches(img, { sensitivity: this.dust, keep: keep.concat(dust), max: Math.min(30, room) }) : [];
            if (!ed.ready) return;
            const found = dust.concat(lines);
            const had = this.spots().length - keep.length;
            if (!found.length && !had) {
                app.showToast('No dust or scratches found. Click a speck to take it off, or try a higher Sensitivity', 3000);
                return;
            }
            ed.pushHistory();
            ed.a.spots = keep.concat(found).slice(0, Retouch.MAX_SPOTS);
            this.sel = -1;
            this.picked.clear();
            this.putBack = new Set();
            this.sync();
            ed.changed();
            const m = found.filter(s => s.t === 'line').length;
            app.showToast(found.length ? `Found ${this.foundWords(found.length - m, m)}: look them over in the panel` : 'Nothing found this time', 3000, null, null, { kind: 'adjust' });
        } catch (e) {
            console.error('Finding dust failed:', e);
            app.showToast('Couldn\'t look for dust: ' + e.message, 3000);
        } finally {
            this._finding = false;
            app.endTask('dust');
        }
    },

    // ---- Smart click ----
    //
    // A click in Restore: the finder looks round it (a small piece of the
    // photo), and the mark is fitted to what's there: a spot the speck's own
    // size, a line along a hair. Nothing there: a spot as the tool makes it

    smartAt(p) {
        const base = this.ed.base, W = base.width, H = base.height;
        const R = Math.round(Math.max(48, H * 0.05));
        const cx = Math.round(p.u * W), cy = Math.round(p.v * H);
        const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), x1 = Math.min(W, cx + R), y1 = Math.min(H, cy + R);
        if (x1 - x0 < 16 || y1 - y0 < 16) return null;
        const img = base.getContext('2d', { willReadFrequently: true }).getImageData(x0, y0, x1 - x0, y1 - y0);
        const w = img.width, h = img.height;
        // (its sizes are in heights of the piece: the photo's, scaled)
        const found = Retouch.findDust(img, { sensitivity: Math.max(this.dust, 70), maxSize: 0.016 * H / h, max: 40, faces: false });
        const reach = Math.max(6, H * 0.006);
        let best = null, bestD = Infinity;
        for (const f of found) {
            const d = f.t === 'line' ? Retouch.nearLine(f.pts, (cx - x0) / w, (cy - y0) / h, w, h)
                : Math.max(0, Math.hypot(f.x * w - (cx - x0), f.y * h - (cy - y0)) - f.r * h);
            if (d <= reach && d < bestD) { best = f; bestD = d; }
        }
        if (!best) return null;
        // From the piece's 0–1 to the photo's
        const u = (x) => (x * w + x0) / W, v = (y) => (y * h + y0) / H;
        const s = { ...best, x: u(best.x), y: v(best.y), sx: u(best.sx), sy: v(best.sy), r: best.r * h / H };
        delete s.d;
        if (best.pts) s.pts = best.pts.map((c, k) => (k % 2 ? v(c) : u(c)));
        return s;
    },

    // ---- Looking over what was found ----
    //
    // A close-up of each spot and line found, biggest first: a click takes
    // one off (it wasn't dust) or puts it back, pointing at one rings it on
    // the photo

    grid() {
        const box = this.el('adj-found-grid');
        if (!box) return;
        const list = this.spots();
        const back = this.putBack || (this.putBack = new Set());
        for (const x of back) if (list.includes(x)) back.delete(x);
        const found = list.filter(s => s.d).concat([...back]);
        box.classList.toggle('hidden', !found.length || this.pane !== 'restore');
        const key = found.map(s => `${s.x},${s.y},${list.includes(s)}`).join('|');
        if (key === this._gridKey) return;
        this._gridKey = key;
        box.textContent = '';
        const base = this.ed.base;
        const MOST = 60;
        found.sort((a, b) => b.r - a.r).slice(0, MOST).forEach((s) => {
            const b = document.createElement('button');
            b.type = 'button';
            const on = list.includes(s);
            b.className = 'adj-found-pic' + (on ? '' : ' off');
            b.title = on ? (s.t === 'line' ? 'A scratch or hair taken off: click if it isn\'t one' : 'A speck taken off: click if it isn\'t dust') : 'Put back: click to take it off again';
            const c = document.createElement('canvas');
            c.width = c.height = 44;
            const at = s.t === 'line' ? [s.pts[Math.floor(s.pts.length / 4) * 2], s.pts[Math.floor(s.pts.length / 4) * 2 + 1]] : [s.x, s.y];
            const R = Math.max(8, s.r * base.height * 2.4);
            if (base) c.getContext('2d').drawImage(base, at[0] * base.width - R, at[1] * base.height - R, R * 2, R * 2, 0, 0, 44, 44);
            b.appendChild(c);
            b.addEventListener('click', (e) => { e.currentTarget.blur(); this.toggleFound(s); });
            b.addEventListener('pointerenter', () => { this.pointed = s; this.draw(); });
            b.addEventListener('pointerleave', () => { this.pointed = null; this.draw(); });
            box.appendChild(b);
        });
        if (found.length > MOST) {
            const more = document.createElement('span');
            more.className = 'adj-found-more';
            more.textContent = `+${found.length - MOST}`;
            box.appendChild(more);
        }
    },

    // One found: off (it isn't dust) or back on, a step to undo
    toggleFound(s) {
        const ed = this.ed, list = this.spots();
        ed.pushHistory();
        if (list.includes(s)) {
            list.splice(list.indexOf(s), 1);
            this.putBack.add(s);
        } else {
            this.putBack.delete(s);
            list.push(s);
        }
        this.sel = -1;
        this.picked.clear();
        this.sync();
        ed.changed();
    },

    sync() {
        if (!this.sec) return;
        // (undone or redone: the spots are new copies, so none is chosen)
        for (const x of this.picked) if (!this.spots().includes(x)) this.picked.delete(x);
        const s = this.current();
        if (s) {
            // a spot chosen takes the tool over, within its own tool: Heal
            // and Clone, or Red-eye (a line is no tool to click with)
            if (s.t !== 'line' && (s.t === 'eye') === (this.tool === 'eye')) this.tool = s.t;
            this.size = Math.round(s.r * 200 * 10) / 10;
            this.feather = Math.round(s.f * 100);
            this.opacity = Math.round(s.o * 100);
        }
        for (const t of ['heal', 'clone']) this.el(`adj-spot-${t}`).setAttribute('aria-pressed', String(this.tool === t));
        for (const t of ['dust', 'eye']) this.el(`adj-restore-${t}`).setAttribute('aria-pressed', String(this.restoreTool === t));
        const n = this.chosen().length;
        this.el('adj-spot-delete').disabled = !n;
        this.el('adj-spot-delete').textContent = n > 1 ? `Delete ${n}` : 'Delete';
        const list = this.spots(), found = list.filter(x => x.d), m = found.filter(x => x.t === 'line').length;
        this.el('adj-dust-clear').disabled = !found.length;
        this.el('adj-spot-count').textContent = !list.length ? '' : `${list.length} spot${list.length === 1 ? '' : 's'}` + (found.length - m ? `, ${found.length - m} found as dust` : '') + (m ? `, ${m} found as scratch${m === 1 ? '' : 'es'}` : '');
        this.el('adj-spot-hint').textContent = n > 1 ? `${n} chosen: Delete takes them off. Shift-click adds or leaves one out`
            : s ? 'Drag the spot, its source (dashed) or its edge; right-click or Delete takes it off. Shift-click chooses more'
                : 'Click a speck to heal it, or drag from it to where to copy from';
        if (this.sensRow) this.sensRow.classList.toggle('hidden', this.restoreTool === 'eye');
        this.el('adj-restore-hint').textContent = n > 1 ? `${n} chosen: Delete takes them off. Shift-click adds or leaves one out`
            : this.restoreTool === 'eye' ? 'Click an eye that\'s red from a flash. Drag along a scratch to take it off'
                : s ? 'Drag it to move it; right-click or Delete takes it off. Shift-click chooses more'
                    : 'Click a speck and the spot fits it; click a spot to take it off; drag along a scratch. H hides the marks';
        this.cv.classList.toggle('hidden', !this.active());
        this.grid();
        this.place();
        this.draw();
    },

    // ---- Where things are ----

    place() {
        const ed = this.ed;
        if (!ed.ready) return;
        // Over the part of the photo on the stage (zoomed in, the photo
        // is far bigger): ox, oy where that part is on it
        const o = ed.overlayRect();
        const dpr = window.devicePixelRatio || 1;
        Object.assign(this.cv.style, { left: `${o.left}px`, top: `${o.top}px`, width: `${o.w}px`, height: `${o.h}px` });
        const w = Math.max(1, Math.round(o.w * dpr)), h = Math.max(1, Math.round(o.h * dpr));
        if (this.cv.width !== w) this.cv.width = w;
        if (this.cv.height !== h) this.cv.height = h;
        this.cssW = o.cw;
        this.cssH = o.ch;
        this.visW = o.w;
        this.visH = o.h;
        this.ox = o.ox;
        this.oy = o.oy;
    },

    toPhoto(x, y) {
        const m = this.ed.map.m, a = (x + (this.ox || 0)) / this.cssW, b = (y + (this.oy || 0)) / this.cssH;
        return { u: m[0] * a + m[1] * b + m[2], v: m[3] * a + m[4] * b + m[5] };
    },

    fromPhoto(u, v) {
        const m = this.ed.map.m;
        const det = m[0] * m[4] - m[1] * m[3];
        const du = u - m[2], dv = v - m[5];
        const a = (m[4] * du - m[1] * dv) / det, b = (-m[3] * du + m[0] * dv) / det;
        return { x: a * this.cssW - (this.ox || 0), y: b * this.cssH - (this.oy || 0) };
    },

    point(e) {
        const r = this.cv.getBoundingClientRect();
        const x = e.clientX - r.left, y = e.clientY - r.top;
        return { x, y, ...this.toPhoto(x, y) };
    },

    // Photo heights to overlay px
    heightPx() {
        const a = this.fromPhoto(0.5, 0.5), b = this.fromPhoto(0.5, 0.6);
        return Math.hypot(b.x - a.x, b.y - a.y) * 10;
    },

    // The spot (or its source, or its edge) under p, the selected first
    hit(p) {
        const list = this.spots(), hp = this.heightPx();
        const order = list.map((s, i) => i).sort((a, b) => (b === this.sel) - (a === this.sel) || b - a);
        for (const i of order) {
            const s = list[i], R = Math.max(5, s.r * hp);
            if (s.t === 'line') {
                if (this.lineDist(s, p) <= R) return { i, part: 'spot' };
                continue;
            }
            const d = this.fromPhoto(s.x, s.y), src = this.fromPhoto(s.sx, s.sy);
            const dd = Math.hypot(p.x - d.x, p.y - d.y);
            if (Math.abs(dd - R) <= 5 && R > 10) return { i, part: 'edge' };
            if (dd <= R) return { i, part: 'spot' };
            if (s.t !== 'eye' && this.show && Math.hypot(p.x - src.x, p.y - src.y) <= R) return { i, part: 'source' };
        }
        return null;
    },

    // A line's points on the overlay
    linePts(s) {
        const out = [];
        for (let k = 0; k + 1 < s.pts.length; k += 2) out.push(this.fromPhoto(s.pts[k], s.pts[k + 1]));
        return out;
    },

    // How far p (overlay px) is from a line
    lineDist(s, p) {
        const P = this.linePts(s);
        let best = Infinity;
        for (let k = 0; k + 1 < P.length; k++) {
            const a = P[k], b = P[k + 1], dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
            best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t));
        }
        return best;
    },

    // A drag along a scratch (the overlay points it went through): a line
    // there, as wide as the scratch under it
    makeLine(path) {
        // (simplified in heights of the photo, so across and down count alike)
        const asp = this.ed.map.asp;
        const pts = Retouch.simplify(path.map(q => [q.u * asp, q.v]), 0.0006, Retouch.LINE_POINTS)
            .flatMap(([u, v]) => [u / asp, v]);
        const L = this.luma();
        const r = Retouch.fitLine(L.Y, L.W, L.H, pts) || Math.max(Retouch.MIN_R, 2 / L.H);
        return { t: 'line', x: pts[0], y: pts[1], sx: pts[0], sy: pts[1], r, f: 0.3, o: 1, pts };
    },

    // ---- Placing and dragging ----

    down(e) {
        if (!this.active() || e.button === 2) return;
        const ed = this.ed, p = this.point(e);
        e.preventDefault();
        e.stopPropagation();
        try { this.cv.setPointerCapture(e.pointerId); } catch (err) { /* not a live pointer */ }
        const hit = this.hit(p);
        const more = e.shiftKey || e.ctrlKey || e.metaKey;
        if (more) {
            // Choosing more than one: no new spot, nothing moved
            if (hit) this.pick(hit.i);
            return;
        }
        this.picked.clear();
        if (hit && this.pane === 'restore' && hit.part === 'spot') {
            // In Restore a click on one takes it off; a drag moves it
            this.drag = { kind: 'spot', start: p, wait: true, i: hit.i };
            return;
        }
        if (hit) {
            ed.pushHistory();
            // Last, so dragging it does only it again (Adjust.retouchedBase)
            const list = this.spots();
            const [s] = list.splice(hit.i, 1);
            list.push(s);
            this.sel = list.length - 1;
            this.drag = { kind: hit.part, start: p, orig: { ...s, pts: s.pts && s.pts.slice() } };
            this.sync();
            ed.changed();
            return;
        }
        if (this.spots().length >= Retouch.MAX_SPOTS) {
            ed.app.showToast(`Up to ${Retouch.MAX_SPOTS} spots on a photo`);
            return;
        }
        // A new spot, its source from where the pointer's let go
        this.drag = { kind: 'new', start: p, moved: false };
    },

    move(e) {
        if (!this.active()) return;
        const p = this.point(e);
        this.hover = p;
        const d = this.drag;
        if (!d) { this.draw(); return; }
        if (d.kind === 'new' && this.pane === 'restore') {
            // In Restore, a drag is along a scratch
            if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 5) return;
            d.moved = true;
            d.path = d.path || [d.start];
            const last = d.path[d.path.length - 1];
            if (Math.hypot(p.x - last.x, p.y - last.y) >= 3) d.path.push(p);
            this.draw();
            return;
        }
        if (d.kind === 'new') {
            if (!d.moved && Math.hypot(p.x - d.start.x, p.y - d.start.y) < 5) return;
            if (!d.moved) {
                d.moved = true;
                this.ed.pushHistory();
                this.spots().push(this.make(d.start, d.start));
                this.sel = this.spots().length - 1;
            }
            const s = this.current();
            // a red-eye spot stays where it was put, with no source
            if (s.t !== 'eye') {
                s.sx = p.u;
                s.sy = p.v;
            }
            this.ed.changed();
            return;
        }
        if (d.wait) {
            if (Math.hypot(p.x - d.start.x, p.y - d.start.y) < 4) return;
            // dragged after all: chosen, and moved from here
            this.ed.pushHistory();
            const list = this.spots();
            const [m] = list.splice(d.i, 1);
            list.push(m);
            this.sel = list.length - 1;
            d.wait = false;
            d.orig = { ...m, pts: m.pts && m.pts.slice() };
        }
        const s = this.current();
        if (!s) return;
        const du = p.u - d.start.u, dv = p.v - d.start.v;
        if (d.kind === 'spot' && s.t === 'line') {
            s.pts = d.orig.pts.map((v, k) => v + (k % 2 ? dv : du));
            s.x = s.sx = s.pts[0];
            s.y = s.sy = s.pts[1];
        } else if (d.kind === 'spot') { s.x = d.orig.x + du; s.y = d.orig.y + dv; if (s.t === 'eye') { s.sx = s.x; s.sy = s.y; } }
        if (d.kind === 'source') { s.sx = d.orig.sx + du; s.sy = d.orig.sy + dv; }
        if (d.kind === 'edge') {
            const c = this.fromPhoto(s.x, s.y);
            s.r = Math.min(Retouch.MAX_R, Math.max(Retouch.MIN_R, Math.hypot(p.x - c.x, p.y - c.y) / this.heightPx()));
        }
        this.ed.changed();
    },

    up(e) {
        const d = this.drag;
        this.drag = null;
        if (this.cv.hasPointerCapture && this.cv.hasPointerCapture(e.pointerId)) this.cv.releasePointerCapture(e.pointerId);
        if (d && d.wait) {
            // A click on a spot in Restore: taken off
            this.remove(d.i);
            this.ed.app.showToast('Taken off (Ctrl+Z puts it back)', 1400, 'adj-spot-off', null, { kind: 'adjust' });
            this.ed.sync();
            return;
        }
        if (d && d.kind === 'new' && d.path) {
            const path = d.path.concat(this.point(e));
            if (path.length >= 2) {
                this.ed.pushHistory();
                this.spots().push(this.makeLine(path));
                this.sel = this.spots().length - 1;
            }
        } else if (d && d.kind === 'new' && !d.moved) {
            // A click: in Restore, the finder looks round it first (smart
            // click); else the source picked for it
            const smart = this.pane === 'restore' && this.tool !== 'eye' ? this.smartAt(d.start) : null;
            this.ed.pushHistory();
            const s = smart || this.make(d.start, null);
            this.spots().push(s);
            this.sel = this.spots().length - 1;
            if (this.pane === 'restore' && this.tool !== 'eye') {
                this.ed.app.showToast(smart ? (smart.t === 'line' ? 'A hair found there: a line along it' : 'A speck found there: a spot just its size') : 'Nothing found there: a spot the Size of the brush',
                    1600, 'adj-smart', null, { kind: 'adjust' });
            }
        }
        // Dragged onto itself: nothing to copy, so gone
        const s = this.current();
        if (s && s.t !== 'eye' && s.t !== 'line' && Math.hypot((s.sx - s.x) * this.ed.map.asp, s.sy - s.y) < s.r * 0.5) {
            this.spots().splice(this.sel, 1);
            this.sel = -1;
        }
        this.sync();
        this.ed.sync();
        this.ed.changed();
    },

    // A spot at p, copied from q (null: the best place nearby). On a
    // speck bigger than the tool, as big as the speck (up to 4 times)
    make(p, q) {
        // Red-eye: the circle where it's clicked, nothing copied
        if (this.tool === 'eye') return { t: 'eye', x: p.u, y: p.v, r: this.size / 200, sx: p.u, sy: p.v, f: this.feather / 100, o: this.opacity / 100 };
        const L = this.luma();
        let r = this.size / 200;
        const fit = Retouch.fitSpeck(L.Y, L.W, L.H, p.u, p.v, r * 4);
        if (fit && fit > r) r = fit;
        let src = q ? { sx: q.u, sy: q.v } : null;
        if (!src) src = Retouch.autoSource(L.Y, L.W, L.H, p.u, p.v, r);
        return { t: this.tool, x: p.u, y: p.v, r, sx: src.sx, sy: src.sy, f: this.feather / 100, o: this.opacity / 100 };
    },

    // ---- Drawing ----

    draw() {
        if (!this.cv || !this.active()) return;
        const ctx = this.cv.getContext('2d');
        const dpr = this.cv.width / Math.max(1, this.visW);
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this.cv.width, this.cv.height);
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        const hp = this.heightPx();
        const circle = (c, R, dash, color, width) => {
            ctx.setLineDash(dash);
            for (const [col, wd] of [['rgba(0,0,0,0.6)', width + 1.5], [color, width]]) {
                ctx.strokeStyle = col;
                ctx.lineWidth = wd;
                ctx.beginPath();
                ctx.arc(c.x, c.y, R, 0, Math.PI * 2);
                ctx.stroke();
            }
            ctx.setLineDash([]);
        };
        const stroke = (P, width, color, dash = []) => {
            ctx.setLineDash(dash);
            ctx.lineCap = ctx.lineJoin = 'round';
            ctx.strokeStyle = color;
            ctx.lineWidth = width;
            ctx.beginPath();
            P.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y)));
            ctx.stroke();
            ctx.setLineDash([]);
        };
        this.spots().forEach((s, i) => {
            const selected = i === this.sel || this.picked.has(s);
            // Hidden (H): none, but the one being dragged
            if (!this.show && !(i === this.sel && this.drag)) return;
            const R = Math.max(3, s.r * hp);
            if (s.t === 'line') {
                // its width, faintly, and its middle
                const P = this.linePts(s), color = selected ? '#fff' : s.d ? '#ffd166' : 'rgba(255,255,255,0.8)';
                stroke(P, 2 * R + 2, 'rgba(0,0,0,0.35)');
                stroke(P, 2 * R, selected ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.14)');
                stroke(P, selected ? 2 : 1.25, color);
                return;
            }
            const d = this.fromPhoto(s.x, s.y);
            const color = selected ? '#fff' : s.d ? '#ffd166' : 'rgba(255,255,255,0.8)';
            circle(d, R, [], color, selected || s === this.pointed ? 2.5 : 1.25);
            if (s === this.pointed) circle(d, R + 5, [], '#fff', 1.5);
            if (s.t !== 'eye' && (selected || (this.show && R > 6))) {
                const src = this.fromPhoto(s.sx, s.sy);
                circle(src, R, [4, 3], color, selected ? 1.5 : 1);
                if (selected) {
                    // From the source to the spot
                    const dx = d.x - src.x, dy = d.y - src.y, len = Math.hypot(dx, dy) || 1;
                    if (len > 2 * R) {
                        ctx.setLineDash([2, 3]);
                        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
                        ctx.lineWidth = 1;
                        ctx.beginPath();
                        ctx.moveTo(src.x + dx / len * R, src.y + dy / len * R);
                        ctx.lineTo(d.x - dx / len * R, d.y - dy / len * R);
                        ctx.stroke();
                        ctx.setLineDash([]);
                    }
                }
            }
        });
        // A scratch being dragged along
        if (this.drag && this.drag.path) {
            const P = this.drag.path.concat(this.hover ? [this.hover] : []);
            stroke(P, 3, 'rgba(0,0,0,0.6)');
            stroke(P, 1.5, '#fff', [4, 3]);
        }
        // The cursor: a thin ring the brush's size, black and white so it
        // shows on any photo, nothing in the middle; over a spot in Restore,
        // a dashed red one (a click takes it off)
        // While its size is being changed (Adjust's brush keys), the ring
        // shows where it was, with its softness (dashed) inside
        const at = this.ringAt || (this.hover && !this.drag ? this.hover : null);
        if (at) {
            const over = this.ringAt ? null : this.hit(this.hover);
            if (!over) {
                const R = Math.max(3, this.size / 200 * hp);
                const rings = [[R, []]];
                if (this.ringSoft && this.feather) rings.push([Math.max(1, R * (1 - this.feather / 100)), [3, 3]]);
                for (const [r, dash] of rings) {
                    ctx.setLineDash(dash);
                    for (const [col, wd] of [['rgba(0,0,0,0.7)', 2.5], ['#fff', 1]]) {
                        ctx.strokeStyle = col; ctx.lineWidth = wd;
                        ctx.beginPath(); ctx.arc(at.x, at.y, r, 0, Math.PI * 2); ctx.stroke();
                    }
                }
                ctx.setLineDash([]);
            } else if (this.pane === 'restore' && over.part === 'spot' && this.show) {
                const s = this.spots()[over.i];
                const c = s.t === 'line' ? this.hover : this.fromPhoto(s.x, s.y);
                circle(c, Math.max(6, s.r * hp) + 4, [4, 3], '#ff5a5f', 1.5);
            }
        }
    }
};
