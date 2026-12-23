// Export to several drives at once (severalDrives; Export's sheet with more
// than one ticked: export.js): the same photos, or folder, onto each, for
// handing them to several people on USB sticks.
//
// Each photo's copy is made once and written to every drive, three at a
// time; a folder is read once by the app (copyFolderTo). A drive that fails
// (pulled out, full, no answer) is left there and the others go on. A window
// shows how far each one's got; hidden, it carries on in the pill, and comes
// back at the end to say how each went: Retry for one that failed (what's
// not on it yet), and Eject all.

const ExportDrives = {
    AT_ONCE: 3,
    job: null,

    el(id) { return document.getElementById(id); },
    esc(t) { return Export.esc(t); },
    busy() { return !!(this.job && this.job.running); },

    // { drives, folderName ('': the top), files, opts, clash } for photos;
    // { drives, folderName, folder (a path), withData } for a folder
    async start(o) {
        this.job = {
            ...o, app: Export.app, running: false, stop: false,
            rule: { clash: o.clash }, // (a "for all" answers for every drive)
            // done: the photos on it (their places in files); half: one being
            // written, and its name there
            to: o.drives.map(drive => ({ drive, state: 'going', part: 0, done: new Set(), skipped: 0, bad: 0, written: new Set(), half: new Map(), error: null }))
        };
        this.show();
        await this.run(this.job.to);
    },

    // Onto these: all of them, or one again (Retry)
    async run(targets) {
        const job = this.job, app = job.app;
        job.running = true;
        job.stop = false;
        for (const t of targets) Object.assign(t, { state: 'going', error: null, bad: 0, part: 0 });
        app.beginTask('export-drives', this.pill(), () => this.show());
        this.draw();
        try {
            for (const t of targets) {
                try { t.dir = await this.folderOn(t); } catch (e) { this.fail(t, e); }
            }
            if (job.files) await this.photos(targets);
            else await this.folder(targets);
        } catch (e) {
            for (const t of targets) if (t.state === 'going') this.fail(t, e);
        }
        for (const t of targets) if (t.state === 'going') t.state = job.stop ? 'stopped' : t.bad ? 'failed' : 'done';
        job.running = false;
        app.endTask('export-drives');
        Places.drivesChanged();
        this.show();
    },

    fail(t, e) {
        t.state = 'failed';
        t.error = String((e && e.message) || e || 'It stopped answering').replace(/\.$/, '');
        this.draw();
    },

    // The folder on a drive it goes into, made if it isn't there. On Retry
    // the drive has to be the same one, not another in its place
    async folderOn(t) {
        const now = Places.usbDrives().find(d => Places.key(d.path) === Places.key(t.drive.path));
        if (!now) throw new Error('It isn\'t plugged in');
        if (t.drive.id && now.id && t.drive.id !== now.id) throw new Error('Another drive is plugged in there now');
        const top = await Export.native().folderHandle(t.drive.path);
        return this.job.folderName ? top.getDirectoryHandle(this.job.folderName, { create: true }) : top;
    },

    path(t) {
        const p = t.drive.path, name = this.job.folderName;
        return name ? p.replace(/[\\/]+$/, '') + Places.sep(p) + name : p;
    },

    // do_ on each, three at a time; one that throws fails, by itself
    async each(targets, do_) {
        const queue = targets.filter(t => t.state === 'going');
        const lane = async () => {
            for (let t = queue.shift(); t; t = queue.shift()) {
                try { await do_(t); } catch (e) { this.fail(t, e); }
            }
        };
        await Promise.all(Array.from({ length: this.AT_ONCE }, lane));
    },

    // A write that never ends (a drive gone bad) doesn't hold up the others:
    // a minute, and more for a big photo
    async inTime(work, bytes) {
        let timer;
        const late = new Promise((_, no) => { timer = setTimeout(() => no(new Error('It stopped answering')), 60000 + bytes / 500); });
        try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
    },

    async photos(targets) {
        const job = this.job, app = job.app, files = job.files;
        const sent = new Set();
        const wanted = (i) => targets.filter(t => t.state === 'going' && !t.done.has(i));
        const copies = app.exportAhead(files, async (f, i) => {
            const copy = await app.exportMake(f, { ...job.opts, i, total: files.length });
            // Read here, once: a file as it is on disk would be read again for each drive
            copy.out = new Blob([await copy.out.arrayBuffer()], { type: copy.out.type });
            return copy;
        }, (i) => wanted(i).length > 0);
        for (const [i, f] of files.entries()) {
            const to = wanted(i);
            if (job.stop) break;
            if (!to.length) continue;
            let copy = null;
            try {
                copy = await copies.take(i);
            } catch (e) {
                console.error('Export failed:', f.name, e);
                for (const t of to) t.bad++;
                continue;
            }
            // Its name on each: one at a time, as it can ask
            const go = [];
            for (const t of to) {
                try {
                    // (half written there when it failed: that one again, not "already there")
                    if (t.half.has(i)) { t.written.add(t.half.get(i).toLowerCase()); go.push([t, t.half.get(i)]); continue; }
                    const name = await app.exportPlace({ dir: t.dir, where: t.drive.name, written: t.written, rule: job.rule }, copy.name, files.length - i - 1);
                    if (name === null) { job.stop = true; break; }
                    if (name === false) { t.skipped++; t.done.add(i); } else go.push([t, name]);
                } catch (e) { this.fail(t, e); }
            }
            if (job.stop) break;
            const names = new Map(go);
            await this.each(go.map(g => g[0]), async (t) => {
                t.half.set(i, names.get(t));
                await this.inTime(app.exportWrite(t.dir, names.get(t), copy.out), copy.out.size);
                t.half.delete(i);
                t.done.add(i);
                sent.add(f);
                this.draw();
            });
            this.draw();
        }
        copies.stop();
        if (sent.size) Unsaved.exported([...sent], targets.filter(t => t.done.size).map(t => t.drive.name).join(', '));
    },

    async folder(targets) {
        const job = this.job, native = Export.native();
        // Everything kept written first, so the copies have it all
        clearTimeout(Flags._saveTimer);
        await Promise.all([Edits.flush(), Flags.save()].map(p => p.catch(() => { })));
        const to = targets.filter(t => t.state === 'going');
        const said = (t, done, total) => { t.part = total ? done / total : 1; this.draw(); };
        const jobs = job.copies = new Set();
        const ended = async (t, r) => {
            if (r.error) return this.fail(t, new Error(r.error));
            if (job.withData) await Places.carryData(job.folder, r.to).catch((e) => console.warn('Couldn\'t put the project\'s data with the copy:', e));
            t.part = 1;
            t.state = 'done';
        };
        if (native.copyFolderTo) {
            const work = native.copyFolderTo(job.folder, to.map(t => this.path(t)), (i, done, total) => said(to[i], done, total));
            jobs.add(work.copyId);
            const r = await work;
            if (r.cancelled) job.stop = true;
            else for (const [i, t] of to.entries()) await ended(t, r[i]);
        } else {
            await this.each(to, async (t) => {
                if (job.stop) return;
                const work = native.copyFolder(job.folder, this.path(t), (done, total) => said(t, done, total));
                jobs.add(work.copyId);
                const r = await work;
                if (!r.cancelled) await ended(t, r);
            });
        }
    },

    halt() {
        const job = this.job;
        job.stop = true;
        for (const id of job.copies || []) Export.native().cancelCopy(id);
        this.draw();
    },

    async ejectAll() {
        const job = this.job;
        this.close();
        for (const t of job.to) if (Places.usbDrives().some(d => Places.key(d.path) === Places.key(t.drive.path))) await Places.eject(t.drive.path, t.drive.name);
    },

    // ---- The window ----

    show() {
        if (!this.job) return;
        let box = this.el('drives-panel');
        if (!box) {
            box = document.createElement('div');
            box.id = 'drives-panel';
            box.className = 'dialog-overlay focus-quiet';
            box.innerHTML = '<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="dp-title">' +
                '<div class="dialog-head"><h2 id="dp-title" class="dialog-title"></h2></div>' +
                '<div class="dialog-body"><div id="dp-list" class="ex-list" aria-live="polite"></div></div>' +
                '<div class="dialog-foot"><span></span><span class="dialog-actions" id="dp-acts"></span></div></div>';
            document.body.appendChild(box);
            box.addEventListener('click', (e) => {
                const b = e.target.closest('[data-dp]');
                if (!b) return;
                const act = b.dataset.dp;
                if (act === 'stop') this.halt();
                else if (act === 'hide' || act === 'done') this.close();
                else if (act === 'eject') this.ejectAll();
                else if (act === 'retry' && !this.busy()) this.run([this.job.to[+b.dataset.i]]);
            });
            box.addEventListener('keydown', (e) => {
                if (e.key === 'Escape') { e.preventDefault(); this.close(); }
                e.stopPropagation();
            });
        }
        this._was = null;
        this.draw();
        const first = box.querySelector('#dp-acts .primary');
        if (first) first.focus();
    },

    // (while it's going, it goes on: the pill brings the window back)
    close() {
        const box = this.el('drives-panel');
        if (box) box.remove();
    },

    pill() {
        const job = this.job;
        const parts = job.to.map(t => this.partOf(t));
        return `Exporting to ${job.to.length} drives, ${Math.floor(100 * parts.reduce((a, b) => a + b, 0) / parts.length)}%`;
    },

    partOf(t) {
        return t.state === 'done' ? 1 : this.job.files ? t.done.size / this.job.files.length : t.part;
    },

    says(t) {
        const job = this.job;
        const n = job.files && job.files.length, k = t.done.size - t.skipped;
        const photos = (x) => `${x.toLocaleString()} photo${x === 1 ? '' : 's'}`;
        const left = t.skipped ? `, ${t.skipped} skipped (already there)` : '';
        const got = n ? `${k.toLocaleString()} of ${photos(n)}` : '';
        if (t.state === 'going') return n ? got : `${Math.floor(t.part * 100)}%`;
        if (t.state === 'done') return n ? `${photos(k)} copied${left}` : 'Copied';
        if (t.state === 'stopped') return n ? `Stopped: ${got} copied${left}` : 'Stopped: nothing was left on it';
        const why = t.error || `${photos(t.bad)} couldn't be exported`;
        return `Failed: ${why}${n ? `. ${got} copied${left}` : ''}`;
    },

    title() {
        const job = this.job, n = job.to.length;
        if (job.running) return job.stop ? 'Stopping…' : `Exporting to ${n} drives…`;
        const failed = job.to.filter(t => t.state === 'failed');
        if (failed.length) return failed.length === n ? 'The export failed' : `${failed.map(t => t.drive.name).join(', ')} failed`;
        return job.to.some(t => t.state === 'stopped') ? 'Export stopped' : `Exported to ${n} drives`;
    },

    draw() {
        const job = this.job;
        if (job.running) job.app.updateTask('export-drives', this.pill(), () => this.show());
        const box = this.el('drives-panel');
        if (!box) return;
        this.el('dp-title').textContent = this.title();
        this.el('dp-list').innerHTML = job.to.map((t, i) =>
            `<div class="ex-item dp-row ${t.state}"><span class="ex-icon">${Places.icons.usb}</span>` +
            `<span class="ex-name"><span>${this.esc(t.drive.name)}</span><small>${this.esc(this.says(t))}</small></span>` +
            (t.state === 'going' ? `<span class="ex-bar"><span style="width:${Math.round(this.partOf(t) * 100)}%"></span></span>`
                : t.state === 'done' ? '<span class="ex-fit ok">Done</span>'
                    : job.running ? '' : `<button type="button" class="btn secondary sm" data-dp="retry" data-i="${i}">${t.state === 'stopped' ? 'Carry on' : 'Retry'}</button>`) + '</div>').join('');
        // (the buttons only when they change: a press isn't lost to a redraw)
        const now = job.running ? (job.stop ? 'stopping' : 'going') : 'over';
        if (this._was === now) return;
        this._was = now;
        this.el('dp-acts').innerHTML = now === 'over'
            ? '<button type="button" class="btn secondary" data-dp="eject">Eject all</button><button type="button" class="btn primary" data-dp="done">Done</button>'
            : `<button type="button" class="btn secondary" data-dp="stop"${job.stop ? ' disabled' : ''}>Stop</button><button type="button" class="btn primary" data-dp="hide">Hide</button>`;
    }
};
