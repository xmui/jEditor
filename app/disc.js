// Burning a project onto CDs or DVDs (the Windows app: Burn.cs, with
// Windows' own IMAPI2).
//
// The Export window's CD or DVD (export.js) chooses the burner, says how
// many discs the project needs (plan: split by whole folders, in order; a
// folder bigger than a disc by its photos), the disc's title (numbered
// when there's more than one: title), how it's used (for CD/DVD players,
// closed; or like a USB flash drive, left open), and the few options
// folded away: copies of each disc, speed, checking each disc after, eject.
//
// This burns them: one status while it does, the burn window (stages, a
// bar, the time left, the discs), or the task pill when the window's
// closed (a click brings it back). Between discs it asks for the next
// blank one and what to write on the last; at the end it says how it went,
// with each disc that couldn't be burned or checked offered again.

const Disc = {
    SECTOR: 2048,
    // A disc's speed of 1× in bytes a second, for "8×"
    ONE_X: { CD: 153600, DVD: 1385000, BD: 4495000 },
    // What a rewritable disc holds once it's erased (it can't say before)
    HOLDS: { CD: 700 * 1024 * 1024, DVD: 4700372992, 'DVD DL': 8547991552, BD: 25025314816 },
    SPEEDS: [['best', 'Best for this disc'], ['fast', 'Fastest'], ['safe', 'Slower and safer']],
    STAGES: [['preparing', 'Preparing'], ['erasing', 'Erasing'], ['writing', 'Writing'], ['finishing', 'Finishing'], ['checking', 'Checking']],

    native() { return FolderCache.native(); },
    el(id) { return document.getElementById(id); },
    esc(t) { return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); },
    fmt(n) { return this.app.formatBytes(n); },

    init(app) {
        this.app = app;
        this.job = null;
        const panel = this.el('burn-panel');
        if (!panel) return;
        this.el('bn-close').addEventListener('click', () => this.hide());
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) this.hide(); });
        panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !UI.isOpen()) { e.preventDefault(); this.hide(); }
            e.stopPropagation();
        });
        panel.addEventListener('click', (e) => {
            const b = e.target.closest('[data-bn]');
            if (b && !b.disabled) this.act(b.dataset.bn, b.dataset.at);
        });
        // A disc put in while it waits for the next one
        addEventListener('jeditor-drives', () => { if (this.job && this.job.phase === 'next') this.look(); });
    },

    // The Export window's CD or DVD, or the burn going on
    open(path = Places.current(), drive = null) {
        if (this.job) return this.show();
        if (path && Host.has('burn')) Export.open({ path, tab: 'disc', drive });
    },

    // A burn going on (its result not yet closed)
    busy() { return !!this.job; },

    // The burners and what's in each: [{ id, name, drive, media, blank,
    // open, rewritable, canWrite, free }]
    async burners() { return this.native().burners(); },

    // The project's files that go on a disc: [{ rel, bytes }]
    async files(path) { return this.native().burnList(path); },

    // ---- Splitting a project across discs ----

    // CD, DVD, DVD DL or BD, from a disc's name ("DVD+R DL" → "DVD DL")
    kind(media) {
        const m = String(media || '').toUpperCase();
        const base = m.startsWith('BD') ? 'BD' : m.startsWith('CD') ? 'CD' : m.includes('DVD') ? 'DVD' : '';
        return base === 'DVD' && /\bDL\b/.test(m) ? 'DVD DL' : base;
    },

    // "DVDs", "CDs", "Blu-ray discs", "discs"
    plural(media, n) {
        const k = this.kind(media).replace(' DL', '');
        if (n === 1) return k === 'BD' ? 'Blu-ray disc' : k || 'disc';
        return k === 'BD' ? 'Blu-ray discs' : k ? k + 's' : 'discs';
    },

    // A file's room on a disc: whole sectors, and one more for its entries
    // in the disc's three file systems
    onDisc(bytes) { return Math.ceil(bytes / this.SECTOR) * this.SECTOR + this.SECTOR; },

    // A disc's room for files, less a margin for its file systems
    room(free) { return Math.max(0, Math.floor(free * 0.99) - 8 * 1024 * 1024); },

    // The room on the disc in a burner, or what a rewritable one will hold
    // once it's erased
    roomOf(b, erase = false) {
        if (!b) return 0;
        if (b.blank || b.open) return b.free;
        return erase && b.rewritable ? this.HOLDS[this.kind(b.media)] || 0 : 0;
    },

    // The project in groups, in its order: each folder at its top (in name
    // order), then the photos not in a folder
    groups(files) {
        const order = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
        const by = new Map();
        for (const f of files) {
            const i = f.rel.indexOf('/');
            const name = i < 0 ? null : f.rel.slice(0, i);
            const key = name === null ? '' : 'd:' + name;
            if (!by.has(key)) by.set(key, { name, bytes: 0, size: 0, files: [] });
            const g = by.get(key);
            g.files.push(f);
            g.bytes += f.bytes;
            g.size += this.onDisc(f.bytes);
        }
        for (const g of by.values()) g.files.sort((a, b) => order(a.rel, b.rel));
        const folders = [...by.values()].filter(g => g.name !== null).sort((a, b) => order(a.name, b.name));
        return by.has('') ? folders.concat(by.get('')) : folders;
    },

    // The discs a project needs, each filled in order with whole folders,
    // a folder bigger than a disc split by its photos (from the room left
    // on the disc before). → { discs: [{ items, names, bytes, size }],
    // bytes } or { tooBig: a file bigger than a disc }. items: a folder
    // whole by its name, else files by their path; names: what's on it,
    // for people ("Reception, part 2")
    plan(files, free) {
        const room = this.room(free);
        const discs = [];
        let cur = null;
        const fresh = () => { cur = { items: [], names: [], bytes: 0, size: 0 }; discs.push(cur); };
        const label = (g) => g.name === null ? 'Photos not in a folder' : g.name;
        for (const g of this.groups(files)) {
            if (!cur || cur.size + g.size > room) {
                if (g.size <= room) fresh();
            }
            if (g.size <= room) {
                cur.items.push(...(g.name === null ? g.files.map(f => f.rel) : [g.name]));
                cur.names.push(label(g));
                cur.bytes += g.bytes;
                cur.size += g.size;
                continue;
            }
            // Bigger than a disc: by its photos
            const parts = [];
            for (const f of g.files) {
                const s = this.onDisc(f.bytes);
                if (s > room) return { discs: [], bytes: 0, tooBig: f.rel };
                if (!cur || cur.size + s > room) fresh();
                if (parts[parts.length - 1] !== cur) { parts.push(cur); cur.names.push(null); }
                cur.items.push(f.rel);
                cur.bytes += f.bytes;
                cur.size += s;
            }
            parts.forEach((d, i) => { d.names[d.names.lastIndexOf(null)] = parts.length > 1 ? `${label(g)}, part ${i + 1}` : label(g); });
        }
        return { discs, bytes: discs.reduce((n, d) => n + d.bytes, 0) };
    },

    // A disc's title as a disc keeps it: letters, digits, spaces, - and _
    clean(title) {
        return String(title || '').replace(/[^\p{L}\p{N} _-]/gu, '').replace(/\s+/g, ' ').trim();
    },

    // Disc n of count's title: 16 characters at most, numbered when
    // there's more than one ("Johnson-Martin W 2")
    label(title, n = 1, count = 1) {
        const t = this.clean(title) || 'Photos';
        if (count <= 1) return t.slice(0, 16).trim();
        const tail = ' ' + n;
        return t.slice(0, 16 - tail.length).trim() + tail;
    },

    // ---- Burning ----

    // o: { path, pick (the burner), plan, title, copies, speed, verify,
    // close (for CD/DVD players), eject, erase, saveEdits }
    async start(o) {
        if (this.job) return this.show();
        if (o.saveEdits && Edits.count() && !(await Edits.saveAll({ overwrite: true }))) return;
        const count = o.plan.discs.length;
        const queue = [];
        for (let set = 1; set <= o.copies; set++) for (let d = 0; d < count; d++) queue.push({ set, disc: d, status: 'waiting' });
        this.job = {
            ...o, name: Places.baseName(o.path), count, queue, at: 0, phase: 'burning', media: o.pick.media,
            drive: String(o.pick.drive || '').replace(/[\\/]+$/, ''), began: Date.now(), times: [], needDisc: false
        };
        this.show();
        this.run();
    },

    async run() {
        const job = this.job;
        job.stop = false;
        for (;;) {
            const i = job.queue.findIndex(q => q.status === 'waiting');
            if (i < 0 || job.stop) break;
            job.at = i;
            const q = job.queue[i];
            // After the first, each disc needs a blank one put in
            if (job.needDisc) {
                job.phase = 'next';
                this.show();
                if (!(await this.waitForDisc())) break;
            }
            job.phase = 'burning';
            this.render();
            this.say();
            await this.burnOne(q);
            job.needDisc = true;
            if (q.status === 'failed' || q.status === 'stopped') break;
        }
        job.phase = 'done';
        job.ended = Date.now();
        this.app.endTask('burn');
        this.show();
        if (typeof Places !== 'undefined' && Places.drivesChanged) Places.drivesChanged();
    },

    async burnOne(q) {
        const job = this.job;
        q.status = 'burning';
        Object.assign(job, { stage: 'preparing', done: 0, total: 0, rate: 0, samples: [] });
        const d = job.plan.discs[q.disc];
        const last = !job.queue.some(x => x !== q && x.status === 'waiting');
        const began = Date.now();
        try {
            const p = this.native().burn(job.pick.id, job.path, {
                label: this.label(job.title, q.disc + 1, job.count),
                items: job.count > 1 ? d.items : null,
                close: job.close, speed: job.speed, verify: job.verify, erase: job.erase,
                eject: last ? job.eject : true
            }, (stage, done, total) => this.progress(stage, done, total));
            job.burnId = p.burnId;
            const r = await p;
            if (r.cancelled) q.status = 'stopped';
            else {
                q.different = r.different || [];
                q.notChecked = r.notChecked;
                q.status = q.different.length ? 'different' : r.checked ? 'checked' : 'done';
                job.times.push(Date.now() - began);
            }
        } catch (e) {
            q.status = 'failed';
            q.error = e.message;
        }
        job.burnId = null;
    },

    // How far the disc has got: the stage, and the bytes for writing and
    // checking, with the speed over the last few seconds for the time left
    progress(stage, done, total) {
        const job = this.job;
        if (!job) return;
        if (stage !== job.stage) job.samples = [];
        Object.assign(job, { stage, done, total });
        const now = Date.now();
        if (total) {
            job.samples.push([now, done]);
            while (job.samples.length > 2 && now - job.samples[0][0] > 10000) job.samples.shift();
            const [t0, d0] = job.samples[0];
            if (now - t0 > 1500) job.rate = (done - d0) / ((now - t0) / 1000);
        } else job.rate = 0;
        this.paint();
        this.say();
    },

    // The disc going on as a number of all of them, and how many in all
    place(q = this.job.queue[this.job.at]) {
        return { n: this.job.queue.indexOf(q) + 1, of: this.job.queue.length };
    },

    pct() {
        const job = this.job;
        return job.total ? Math.min(100, Math.floor(job.done * 100 / job.total)) : null;
    },

    // "6 min", "40 s", "1 h 5 min"
    span(sec) {
        sec = Math.max(0, Math.round(sec));
        if (sec < 10) return 'a few seconds';
        if (sec < 60) return `${Math.round(sec / 5) * 5} s`;
        const min = Math.round(sec / 60);
        return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`;
    },

    left() {
        const job = this.job;
        return job.total && job.rate > 0 ? (job.total - job.done) / job.rate : null;
    },

    // Waits for a blank disc (looked for every few seconds, and when
    // Windows says a disc went in) and for Burn: never starts on its own,
    // as the last one may be being labeled. → false for Stop here
    waitForDisc() {
        const job = this.job;
        job.ready = false;
        job.why = '';
        job.looked = false;
        this.look();
        job.timer = setInterval(() => this.look(), 2500);
        return new Promise(resolve => {
            job.answer = (go) => {
                clearInterval(job.timer);
                job.answer = null;
                resolve(go);
            };
        });
    },

    async look() {
        const job = this.job;
        if (!job || job.phase !== 'next' || job.looking) return;
        job.looking = true;
        try {
            const b = (await this.burners()).find(x => x.id === job.pick.id);
            const need = job.plan.discs[job.queue[job.at].disc].size;
            job.ready = false;
            job.why = '';
            if (b && b.media !== 'none') {
                const usable = b.blank || (job.erase && b.rewritable && !b.open);
                if (!usable) job.why = `The ${b.media} in ${job.drive || 'the drive'} isn't blank. Put in a blank one.`;
                else if (this.room(this.roomOf(b, job.erase)) < need) job.why = `The ${b.media} is too small for this disc, which needs ${this.fmt(need)}. Put in a bigger one.`;
                else { job.ready = true; job.media = b.media; }
            }
        } catch (e) {
            job.why = `Couldn't look at the drive: ${e.message}`;
        } finally {
            job.looking = false;
            job.looked = true;
        }
        if (job.phase === 'next') this.render();
    },

    // ---- The window, and the pill when it's closed ----

    shown() {
        const p = this.el('burn-panel');
        return !!p && !p.classList.contains('hidden');
    },

    show() {
        if (!this.job) return;
        this.app.endTask('burn');
        const p = this.el('burn-panel');
        const was = this.shown();
        p.classList.remove('hidden');
        this.render();
        if (!was) {
            const b = this.el('bn-actions').querySelector('.btn.primary:not(:disabled)') || this.el('bn-close');
            b.focus();
        }
    },

    // Closed, it carries on in the pill; the result closed ends it
    hide() {
        this.el('burn-panel').classList.add('hidden');
        if (!this.job) return;
        if (this.job.phase === 'done') { this.job = null; return; }
        this.say();
    },

    // The pill, while the window's closed: "Disc 2 of 6 · 64% · 6 min"
    say() {
        const job = this.job;
        if (!job || this.shown() || job.phase === 'done') return;
        let text;
        if (job.phase === 'next') text = `Waiting for disc ${this.place().n} of ${this.place().of}`;
        else {
            const pct = this.pct(), left = this.left();
            const what = job.stage === 'writing' || job.stage === 'checking'
                ? [pct === null ? null : `${job.stage === 'checking' ? 'checking ' : ''}${pct}%`, left === null ? null : this.span(left)].filter(Boolean).join(' · ')
                : (this.STAGES.find(s => s[0] === job.stage) || [0, 'Preparing'])[1].toLowerCase();
            text = job.queue.length > 1 ? `Disc ${this.place().n} of ${this.place().of} · ${what}` : `Burning ${job.name} · ${what}`;
        }
        this.app.updateTask('burn', text, () => this.show());
    },

    render() {
        const job = this.job;
        if (!job || !this.shown()) return;
        const title = this.el('bn-title'), body = this.el('bn-body'), note = this.el('bn-note'), acts = this.el('bn-actions');
        const { n, of } = this.place();
        const btn = (k, label, cls = 'secondary', off = false) => `<button type="button" class="btn ${cls}" data-bn="${k}"${off ? ' disabled' : ''}>${label}</button>`;
        if (job.phase === 'burning') {
            title.textContent = of > 1 ? `Burning disc ${n} of ${of}` : `Burning ${job.name}`;
            body.innerHTML = this.burningBody();
            note.textContent = 'Close this and it carries on, in the pill at the bottom.';
            const more = job.queue.some(q => q.status === 'waiting');
            acts.innerHTML = (more ? btn('stop-after', job.stop ? 'Stopping after this disc' : 'Stop after this disc', 'secondary', job.stop) : '') + btn('cancel', 'Cancel');
        } else if (job.phase === 'next') {
            title.textContent = `Disc ${n} of ${of}`;
            body.innerHTML = this.nextBody();
            const togo = job.queue.filter(q => q.status === 'waiting').length;
            const each = job.times.length ? job.times.reduce((a, b) => a + b, 0) / job.times.length / 1000 : 0;
            note.textContent = `${n - 1} of ${of} done${each ? ` · about ${this.span(each * togo)} to go` : ''}`;
            acts.innerHTML = btn('stop-here', 'Stop here') + btn('go', `Burn disc ${n}`, 'primary', !job.ready);
        } else {
            title.textContent = this.headline();
            body.innerHTML = this.doneBody();
            note.textContent = '';
            const rest = job.queue.filter(q => q.status === 'waiting').length;
            acts.innerHTML = (rest ? btn('rest', `Burn the rest (${rest})`) : '') + btn('done', 'Done', 'primary');
        }
    },

    // Only the moving parts, as the burn goes
    paint() {
        if (!this.shown() || this.job.phase !== 'burning') return;
        const body = this.el('bn-body');
        if (!body.querySelector('.bn-bar')) return this.render();
        body.innerHTML = this.burningBody();
    },

    discLine(q) {
        const job = this.job;
        return `Disc ${q.disc + 1}${job.count > 1 ? ` of ${job.count}` : ''}${job.copies > 1 ? ` (set ${q.set} of ${job.copies})` : ''}`;
    },

    burningBody() {
        const job = this.job, q = job.queue[job.at];
        const label = this.label(job.title, q.disc + 1, job.count);
        const stages = this.STAGES.filter(([k]) => k !== 'erasing' || job.stage === 'erasing').filter(([k]) => k !== 'checking' || job.verify);
        const at = stages.findIndex(([k]) => k === job.stage);
        const pct = this.pct(), left = this.left();
        const x = job.rate > 0 && (job.stage === 'writing') && this.ONE_X[this.kind(job.media).replace(' DL', '')]
            ? Math.max(1, Math.round(job.rate / this.ONE_X[this.kind(job.media).replace(' DL', '')])) : null;
        let html = `<p class="bn-sub">${this.esc(label)}${job.copies > 1 ? ` (set ${q.set} of ${job.copies})` : ''} · ${this.esc(job.media)}${job.drive ? ` in ${this.esc(job.drive)}` : ''}</p>`;
        html += '<ol class="bn-stages">' + stages.map(([k, name], i) =>
            `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"${i === at ? ' aria-current="step"' : ''}><span class="bn-dot" aria-hidden="true"></span>${name}</li>`).join('') + '</ol>';
        html += `<div class="bn-bar${pct === null ? ' busy' : ''}" role="progressbar" aria-label="${this.esc((stages[at] || [0, ''])[1])}"${pct === null ? '' : ` aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"`}><span style="width:${pct === null ? 100 : pct}%"></span></div>`;
        const say = {
            preparing: 'Getting the photos ready for the disc',
            erasing: 'Erasing what was on the disc',
            finishing: job.close ? 'Closing the disc, so any player can read it' : 'Finishing the disc, left open for more',
            writing: '', checking: ''
        }[job.stage] || '';
        html += `<div class="bn-nums">${pct === null
            ? `<span>${say}…</span>`
            : `<span><b>${pct}%</b> · ${this.fmt(job.done)} of ${this.fmt(job.total)}</span><span>${left === null ? 'working out the time left' : `about <b>${this.span(left)}</b> left`}${x ? ` · ${x}×` : ''}</span>`}</div>`;
        if (job.queue.length > 1) html += this.queueList();
        return html;
    },

    // The discs: done, this one, the rest waiting
    queueList() {
        const job = this.job;
        const tick = '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
        let html = '<ul class="bn-queue">';
        const waiting = [];
        job.queue.forEach((q, i) => {
            if (q.status === 'waiting') { waiting.push(i + 1); return; }
            const name = this.esc(this.label(job.title, q.disc + 1, job.count));
            const set = job.copies > 1 ? ` (set ${q.set} of ${job.copies})` : '';
            if (q.status === 'burning') html += `<li class="now">${Places.icons.cd}${name}${set} · ${job.stage === 'checking' ? 'checking' : 'burning'}</li>`;
            else if (q.status === 'checked' || q.status === 'done') html += `<li class="ok">${tick}${name}${set} · burned${q.status === 'checked' ? ' and checked' : ''}</li>`;
            else html += `<li class="warn">${Places.icons.cd}${name}${set}: ${this.problem(q)}</li>`;
        });
        if (waiting.length) html += `<li>${Places.icons.cd}${waiting.length === 1 ? `Disc ${waiting[0]} of ${job.queue.length}` : `Discs ${waiting[0]} to ${waiting[waiting.length - 1]}`} · waiting</li>`;
        return html + '</ul>';
    },

    problem(q) {
        if (q.status === 'different') return `${q.different.length.toLocaleString()} file${q.different.length === 1 ? ' is' : 's are'} different on the disc`;
        if (q.status === 'failed') return `couldn't be burned: ${this.esc(q.error || '')}`;
        if (q.status === 'stopped') return 'stopped part way: the disc may not work';
        return '';
    },

    nextBody() {
        const job = this.job;
        const { n, of } = this.place();
        const prev = job.queue.slice(0, job.at).reverse().find(q => q.status !== 'waiting');
        const tick = '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
        let html = '';
        const named = (q) => this.esc(this.label(job.title, q.disc + 1, job.count)) + (job.copies > 1 ? ` (set ${q.set} of ${job.copies})` : '');
        if (prev) {
            const ok = prev.status === 'checked' || prev.status === 'done';
            html += `<p class="bn-line ${ok ? 'ok' : 'warn'}">${ok ? tick : ''}${named(prev)} ${ok ? `burned${prev.status === 'checked' ? ' and checked' : ''}` : this.problem(prev)}. It's out of the drive.</p>`;
        }
        html += `<div class="bn-ask">${Places.icons.cd}<b>Put a blank ${this.esc(job.media || 'disc')} in ${this.esc(job.drive || 'the drive')} for ${named(job.queue[job.at])}</b>`;
        if (prev && (job.count > 1 || job.copies > 1)) {
            html += `<span>Write on the one that just came out:</span><span class="bn-pen">${this.esc(this.clean(job.title) || job.name)}${job.count > 1 ? ` · ${prev.disc + 1} of ${job.count}` : ''}</span>`;
        }
        html += `<small${job.why ? ' class="bn-why"' : ''}>${job.why ? this.esc(job.why) : job.ready ? 'Ready. Burn when you are.' : 'Waiting for a blank disc…'}</small></div>`;
        return html;
    },

    headline() {
        const job = this.job;
        const q = job.queue;
        const good = q.filter(x => x.status === 'checked' || x.status === 'done');
        const failed = q.find(x => x.status === 'failed');
        if (failed && !good.length) return `Couldn't burn ${job.name}`;
        if (good.length === q.length) {
            const what = this.plural(job.media, job.count);
            if (q.length === 1) return `${job.name} is on the ${job.media}`;
            return job.copies > 1 ? `${job.name} is on ${job.copies} sets of ${job.count} ${what}` : `${job.name} is on ${job.count} ${what}`;
        }
        if (q.some(x => x.status === 'stopped') || q.some(x => x.status === 'waiting')) return 'Burning stopped';
        return `${job.name}: ${good.length} of ${q.length} discs burned`;
    },

    doneBody() {
        const job = this.job;
        const tick = '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
        const again = (i) => `<button type="button" class="btn secondary sm" data-bn="again" data-at="${i}">Burn it again</button>`;
        const good = job.queue.filter(q => q.status === 'checked' || q.status === 'done');
        let html = good.length === job.queue.length && good.length > 1 ? `<p class="bn-tag">${good.length} discs</p>` : '';
        html += '<ul class="bn-queue">';
        // The good ones a set to a line; each with a problem on its own, offered again
        for (let set = 1; set <= job.copies; set++) {
            const ok = job.queue.filter(q => q.set === set && (q.status === 'checked' || q.status === 'done'));
            if (ok.length) {
                const all = ok.every(q => q.status === 'checked');
                const which = job.count > 1 ? `disc${ok.length === 1 ? '' : 's'} ${ok.map(q => q.disc + 1).join(', ')}` : 'the disc';
                html += `<li class="ok">${tick}${job.copies > 1 ? `Set ${set} · ` : ''}${job.copies > 1 || job.count > 1 ? which : this.esc(this.label(job.title))} · burned${all ? ' and checked' : ''}</li>`;
            }
        }
        job.queue.forEach((q, i) => {
            if (['different', 'failed', 'stopped'].includes(q.status)) html += `<li class="warn">${Places.icons.cd}<span>${this.discLine(q)}: ${this.problem(q)}</span>${again(i)}</li>`;
        });
        const waiting = job.queue.filter(q => q.status === 'waiting');
        if (waiting.length) html += `<li>${Places.icons.cd}${waiting.length} not burned yet</li>`;
        html += '</ul>';
        const unchecked = job.queue.find(q => q.notChecked);
        const notes = [];
        if (job.ended && good.length) notes.push(`Took ${this.span((job.ended - job.began) / 1000)}.`);
        if (job.count > 1 && good.length) {
            const t = this.clean(job.title) || job.name;
            notes.push(`Label them "${t} 1 of ${job.count}", ${Array.from({ length: job.count - 1 }, (_, i) => `"${i + 2} of ${job.count}"`).join(', ')}.`);
        }
        if (unchecked) notes.push(`Not checked: ${unchecked.notChecked}.`);
        const diff = job.queue.find(q => q.status === 'different');
        if (diff) notes.push(`Different: ${diff.different.slice(0, 3).map(r => this.esc(r)).join(', ')}${diff.different.length > 3 ? ' …' : ''}.`);
        if (notes.length) html += `<p class="bn-small">${notes.join(' ')}</p>`;
        return html;
    },

    async act(k, at) {
        const job = this.job;
        if (!job) return;
        if (k === 'stop-after') { job.stop = true; this.render(); }
        else if (k === 'cancel') {
            const ok = await UI.confirm({
                title: 'Stop burning?', danger: true, ok: 'Stop burning', cancel: 'Keep burning',
                message: job.stage === 'preparing' ? 'Nothing is on the disc yet.' : 'A disc stopped part way usually can\'t be used again.'
            });
            if (ok && this.job === job && job.burnId) { job.stop = true; this.native().cancelBurn(job.burnId); }
        }
        else if (k === 'stop-here' && job.answer) job.answer(false);
        else if (k === 'go' && job.answer && job.ready) job.answer(true);
        else if (k === 'done') this.hide();
        else if (k === 'rest' && job.phase === 'done') { job.phase = 'burning'; this.run(); }
        else if (k === 'again' && job.phase === 'done') {
            const q = job.queue[+at];
            if (!q) return;
            // The same disc again, next
            job.queue.splice(+at, 1);
            const first = job.queue.findIndex(x => x.status === 'waiting');
            job.queue.splice(first < 0 ? job.queue.length : first, 0, { set: q.set, disc: q.disc, status: 'waiting' });
            job.needDisc = true;
            job.phase = 'burning';
            this.run();
        }
    }
};
