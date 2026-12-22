// Export: one window for taking photos off this computer (the project
// card's Export, ⋯ on the selection bar, a folder's right-click menu).
//
//   USB drive or card  the whole project copied onto one, as it is on
//                      disk (its flags and edits too only if asked: a
//                      .jeditor folder in the copy), and the drive ejected
//                      after if you like (the apps: places.js's copyToDrive)
//   CD or DVD          the whole project burned onto a disc, or split
//                      across as many as it needs, by whole folders; for
//                      CD/DVD players (closed) or like a USB flash drive
//                      (left open); copies, speed and a check after folded
//                      away (the Windows app: disc.js)
//   Copies             copies of the photos (all, the selected ones, the
//                      starred or the edited), as set in sections that
//                      open and close (where, file naming, format, size,
//                      metadata, colour, after), edits in them, into a
//                      folder named after the project ("Summer 2024
//                      export"), in it, on a USB drive or in a folder
//                      chosen (app.exportCopies); the settings can be
//                      saved as a preset of your own
//
// Each says what goes and whether it fits before anything starts, and
// follows drives and discs as they're put in.

const Export = {
    KEY: 'jeditor.export', // the last choices: { tab, size, where }
    // As they are, or another format (AVIF and JPEG XL where the codecs load: codec.js)
    FORMATS: [['same', 'Original format'], ['jpeg', 'JPEG'], ['png', 'PNG (lossless)'], ['tiff', 'TIFF (lossless, for print)'], ['webp', 'WebP'], ['avif', 'AVIF (smallest)'], ['jxl', 'JPEG XL']],
    SIZES: [[0, 'Full size'], [4000, '4000 px'], [3000, '3000 px'], [2048, '2048 px (for the web)'], [1600, '1600 px'], [1080, '1080 px (social media)']],
    TABS: [['copies', 'Copies'], ['usb', 'USB drive or card'], ['disc', 'CD or DVD']],

    el(id) { return document.getElementById(id); },
    native() { return FolderCache.native(); },

    init(app) {
        this.app = app;
        const panel = this.el('export-panel');
        if (!panel) return;
        this.el('ex-close').addEventListener('click', () => this.close());
        this.el('ex-cancel').addEventListener('click', () => this.close());
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) this.close(); });
        panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && !UI.isOpen()) { e.preventDefault(); this.close(); }
            e.stopPropagation();
        });
        this.el('ex-tabs').addEventListener('click', (e) => {
            const b = e.target.closest('[data-tab]');
            if (b) this.show(b.dataset.tab);
        });
        // Choices in the body: radios and fields, by name
        const body = this.el('ex-body');
        body.addEventListener('change', (e) => this.changed(e.target));
        body.addEventListener('input', (e) => { if (e.target.matches('input[type="text"], input[type="number"]')) this.changed(e.target); });
        body.addEventListener('click', (e) => {
            const b = e.target.closest('[data-act]');
            if (!b) return;
            const act = b.dataset.act;
            if (act === 'burners') this.loadBurners();
            else if (act === 'copies-n') this.setDiscCopies(this.discCopies + (+b.dataset.d || 0));
            else if (act === 'burn-show') { this.close(); Disc.show(); }
            // (its menu stays open: a click anywhere else closes menus)
            else if (act === 'pill') { e.stopPropagation(); this.pillMenu(b); }
            else if (act === 'sec') this.toggleSec(b.dataset.sec);
            else if (act === 'token') this.addToken(b.dataset.token);
            else if (act === 'save-preset') this.savePreset();
            else if (act === 'drop-preset') this.dropPreset();
            else if (act === 'preview') { this.preview = !this.preview; this.remember({ preview: this.preview }); this.render(); }
            else if (act === 'where-choose') this.chooseWhere();
            else if (act === 'where-new') this.newWhere();
        });
        this.el('ex-go').addEventListener('click', () => this.go());
        // A drive plugged in or taken out while it's open
        addEventListener('jeditor-drives', () => {
            if (!this.isOpen()) return;
            if (this.tab === 'disc') this.loadBurners();
            else setTimeout(() => this.render(), 800);
        });
    },

    isOpen() {
        const p = this.el('export-panel');
        return !!p && !p.classList.contains('hidden');
    },

    saved() {
        try { return JSON.parse(localStorage.getItem(this.KEY) || '{}') || {}; } catch (e) { return {}; }
    },

    remember(o) {
        try { localStorage.setItem(this.KEY, JSON.stringify({ ...this.saved(), ...o })); } catch (e) { /* private */ }
    },

    // The tabs this app has: a project on disk to copy or burn, and the
    // features for it
    tabs() {
        const path = this.path;
        return this.TABS.filter(([t]) => t === 'copies' ? !!this.app.dirHandle
            : t === 'usb' ? !!path && Host.has('places')
            : !!path && Host.has('burn'));
    },

    // { path, files, tab, drive, where }: the project (its path, in an app),
    // the photos chosen (Copies starts with them), the tab, a drive (or a
    // disc's drive) to pick, where Copies go ('drive:' + a drive's path)
    async open({ path = Host.has('places') ? Places.current() : null, files = null, tab = null, drive = null, where = null, sheet = null } = {}) {
        const app = this.app;
        if (!app.dirHandle && !path) {
            app.showToast('Open a project first', 3000);
            return;
        }
        this.path = path || null;
        this.files = files && files.length ? files.filter(Boolean) : null;
        this.sheet = sheet; // Export to a drive (openDrive), or the window's tabs
        this.open_ = new Set();
        const saved = this.saved();
        this.which = this.files ? 'selected' : 'all';
        // Onto a drive: the selection when there is one, never more unless asked
        this.usbWhat = this.files ? 'selected' : 'all';
        this.loadCopies(saved);
        Codec.ready().then(ok => { this.codecs = ok; if (this.isOpen() && this.tab === 'copies') this.render(); });
        this.where = where || (saved.where === 'project' || !saved.where ? 'project' : saved.where);
        this.chosen = null;
        this.drive = drive;
        this.eject = saved.eject !== false;
        this.withData = saved.withData === true; // off to start with
        this.saveFirst = true;
        this.label = Places.baseName(path || (app.dirHandle && app.dirHandle.name) || '');
        this.burnerList = null;
        this.burnFiles = null;
        // The disc's choices: how it's used, copies, speed, a check after
        this.discFmt = saved.discFmt === 'open' ? 'open' : 'player';
        this.discCopies = 1;
        this.speed = Disc.SPEEDS.some(x => x[0] === saved.speed) ? saved.speed : 'best';
        this.verify = saved.verify !== false;
        this.erase = false;
        const tabs = this.tabs().map(t => t[0]);
        if (!tabs.length) return;
        const usual = tabs;
        this.tab = tabs.includes(tab) ? tab : this.files && tabs.includes('copies') ? 'copies' : usual.includes(saved.tab) ? saved.tab
            : usual.includes('usb') ? 'usb' : usual[0] || tabs[0]; // (a project on disk: onto a drive, as before)
        this.el('export-panel').classList.remove('hidden');
        this.render();
        this.el('ex-go').focus();
        if (Host.has('places') && !Places.drives) Places.refresh().then(() => this.render()).catch(() => { });
        if (tabs.includes('disc')) this.loadBurners();
    },

    close() {
        this.el('export-panel').classList.add('hidden');
        this.el('export-panel').classList.remove('ex-wide', 'ex-sheet');
        this.files = null;
        this.sheet = null;
    },

    show(tab) {
        this.tab = tab;
        this.remember({ tab });
        this.render();
    },

    name() {
        return this.path ? Places.baseName(this.path) : (this.app.dirHandle ? this.app.dirHandle.name : '');
    },

    // The project's photos' size, when it's the one open (else not known)
    projectBytes() {
        if (this.path && Host.has('places') && Places.key(this.path) !== Places.key(Places.current())) return 0;
        return this.app.files.reduce((n, f) => n + (f.size || 0), 0);
    },

    usb() {
        return Host.has('places') ? Places.usbDrives(this.path) : [];
    },

    // (looked at again: the list stays while it looks)
    async loadBurners() {
        if (!Array.isArray(this.burnerList)) {
            this.burnerList = 'loading';
            this.render();
        }
        try {
            this.burnerList = await Disc.burners();
        } catch (e) {
            this.burnerList = { error: e.message };
        }
        if (this.isOpen()) this.render();
    },

    // The photos Copies would export. All, the starred and the edited are
    // the project's own: not the copies exported into it before (the
    // selected are whatever is selected)
    copies() {
        if (this.which === 'selected' && this.files) return this.files;
        const into = this.copiesFolders();
        const files = into.length ? this.app.files.filter(f => !into.some(d => (f.relPath || '').toLowerCase().startsWith(d + '/'))) : this.app.files;
        if (this.which === 'star') return files.filter(f => Flags.has(f, 'star'));
        if (this.which === 'edited') return files.filter(f => f._edit);
        return files;
    },

    esc(t) {
        return String(t).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    },

    fmt(n) { return this.app.formatBytes(n); },

    // A drive or disc as a choice: its name, room left (a bar) and whether
    // what goes fits
    item(name, value, checked, { type = 'radio', label = '', icon = '', sub = '', used = null, fits = null } = {}) {
        return `<label class="ex-item"><input type="${type}" name="${name}" value="${this.esc(value)}"${checked ? ' checked' : ''}>` +
            `<span class="ex-icon">${icon}</span><span class="ex-name"><span>${this.esc(label)}</span><small>${this.esc(sub)}</small></span>` +
            (used !== null ? `<span class="ex-bar${used > 90 ? ' low' : ''}"><span style="width:${used}%"></span></span>` : '') +
            (fits === null ? '' : `<span class="ex-fit ${fits ? 'ok' : 'no'}">${fits ? 'Fits' : 'Not enough room'}</span>`) + '</label>';
    },

    render() {
        if (!this.isOpen()) return;
        if (this.sheet) return this.renderSheet();
        this.el('export-panel').classList.remove('ex-sheet');
        const tabs = this.tabs();
        if (!tabs.some(t => t[0] === this.tab)) this.tab = tabs[0][0];
        this.el('ex-tabs').innerHTML = tabs.map(([t, label]) =>
            `<button data-tab="${t}" class="${t === this.tab ? 'active' : ''}" role="tab" aria-selected="${t === this.tab}">${label}</button>`).join('');
        this.el('ex-tabs').classList.toggle('hidden', tabs.length < 2);
        const body = this.el('ex-body');
        const keep = document.activeElement && body.contains(document.activeElement) ? document.activeElement.name || document.activeElement.id : null;
        const r = this.tab === 'usb' ? this.usbBody() : this.tab === 'disc' ? this.discBody() : this.copiesBody();
        this.el('ex-title').textContent = `Export ${this.files ? `${this.files.length.toLocaleString()} photo${this.files.length === 1 ? '' : 's'}` : this.name()}`;
        const scroll = body.scrollTop;
        body.innerHTML = r.html;
        body.scrollTop = scroll;
        // (wider with the preview beside the sections)
        this.el('export-panel').classList.toggle('ex-wide', this.tab === 'copies' && !!this.preview);
        this.ready = r.ready;
        const go = this.el('ex-go');
        go.textContent = r.go;
        go.disabled = !r.ready;
        // (Copies' summary has the folder's name in bold: built here, escaped)
        if (this.tab === 'copies') this.el('ex-note').innerHTML = r.note || '';
        else this.el('ex-note').textContent = r.note || '';
        if (keep) {
            const again = body.querySelector(`[name="${keep}"]:checked, #${CSS.escape(keep)}`);
            if (again && again.type !== 'radio') again.focus();
        }
        if (this.tab === 'copies' && this.preview) this.drawPreview();
    },

    // ---- USB drive or card ----

    usbBody() {
        const drives = this.usb();
        // Photos selected: just them (copied, as they are on disk), unless
        // the whole project is asked for. The rest are never touched
        const sel = this.files && this.usbWhat === 'selected' ? this.files : null;
        const bytes = sel ? sel.reduce((n, f) => n + (f.size || 0), 0) : this.projectBytes();
        const need = bytes ? Math.ceil(bytes * 1.02) + 8 * 1024 * 1024 : 0;
        const n = sel ? sel.length : this.app.files.length;
        if (drives.length && !drives.some(d => Places.key(d.path) === Places.key(this.drive || ''))) {
            // The one with the most room, to start with
            this.drive = drives.slice().sort((a, b) => (b.free || 0) - (a.free || 0))[0].path;
        }
        let html = sel
            ? `<p class="ex-lead">Exports the ${n === 1 ? 'selected photo' : `${n.toLocaleString()} selected photos`}${bytes ? ` (${this.fmt(bytes)})` : ''} onto a USB drive or memory card: next, where on it. The other photos aren't copied, and nothing in the project changes.</p>`
            : `<p class="ex-lead">Copies ${this.esc(this.name())}${bytes ? ` (${n.toLocaleString()} photos, ${this.fmt(bytes)})` : ''} onto a USB drive or memory card, as a folder of that name, as it is on disk: next, where on it.</p>`;
        if (this.files) {
            const k = this.files.length;
            html += '<div class="ex-row" role="radiogroup" aria-label="What to copy">' +
                `<label class="ex-check"><input type="radio" name="ex-usb-what" value="selected"${sel ? ' checked' : ''}> ${k === 1 ? 'The selected photo' : `The ${k.toLocaleString()} selected photos`}</label>` +
                `<label class="ex-check"><input type="radio" name="ex-usb-what" value="all"${sel ? '' : ' checked'}> All of ${this.esc(this.name())}</label></div>`;
        }
        if (!drives.length) {
            html += '<div class="ex-empty">Plug in a USB drive or a memory card: it shows up here.</div>';
            return { html, ready: false, go: 'Copy' };
        }
        html += '<div class="ex-list" role="radiogroup" aria-label="Drive">';
        for (const d of drives) {
            const used = d.total ? Math.min(100, Math.max(0, Math.round((1 - d.free / d.total) * 100))) : null;
            const fits = need && d.free ? need <= d.free : null;
            html += this.item('ex-drive', d.path, Places.key(d.path) === Places.key(this.drive), {
                label: d.name, icon: Places.icons.usb, used, fits,
                sub: d.total ? `${this.fmt(d.free)} free of ${this.fmt(d.total)}` : ''
            });
        }
        html += '</div>';
        // (where on it, Eject when done and its flags and edits: the sheet, next)
        const d = drives.find(x => Places.key(x.path) === Places.key(this.drive));
        const fits = !(need && d && d.free && need > d.free);
        return {
            html, ready: !!d && fits,
            go: d ? `Export to ${d.name}…` : 'Export…',
            note: d && !fits ? `${sel ? 'They need' : `${this.name()} needs`} ${this.fmt(need)}; ${d.name} has ${this.fmt(d.free)} free.` : ''
        };
    },

    // Eject when done: one choice for a drive or a disc, remembered
    ejectBox() {
        return `<label class="ex-check"><input type="checkbox" id="ex-eject"${this.eject ? ' checked' : ''}> Eject when done</label>`;
    },

    // ---- CD or DVD ----
    //
    // The burner and what's in it, how many discs the project needs (split
    // by whole folders, in order), how the disc is used, its title, and the
    // rest folded away: copies of each disc, speed, a check after, eject

    // The project's files, looked at once each time it opens (disc.js plan)
    loadBurnFiles() {
        const path = this.path;
        if (this.burnFiles && this.burnFiles.path === path) return;
        const got = this.burnFiles = { path, files: null, error: null };
        Disc.files(path).then(f => { got.files = f; }).catch(e => { got.error = e.message; })
            .finally(() => { if (this.burnFiles === got && this.isOpen() && this.tab === 'disc') this.render(); });
    },

    setDiscCopies(n) {
        this.discCopies = Math.max(1, Math.min(10, Math.round(n) || 1));
        this.render();
    },

    // What's in a burner, in a few words
    burnerSays(x) {
        if (x.media === 'none') return 'No disc: put in a blank CD or DVD';
        if (x.blank) return `Blank ${x.media}, ${this.fmt(x.free)} free`;
        if (x.open && x.free) return `${x.media} with room for more, ${this.fmt(x.free)} free`;
        if (x.rewritable) return `${x.media} with files on it`;
        return `The ${x.media} in it is closed: put in a blank one`;
    },

    discBody() {
        const b = this.burnerList;
        const again = `<button type="button" class="btn ghost sm" data-act="burners">Look again</button>`;
        if (Disc.busy()) return { html: `<div class="ex-empty">A disc is burning. <button type="button" class="btn ghost sm" data-act="burn-show">Show it</button></div>`, ready: false, go: 'Burn' };
        if (b === 'loading' || b === null) return { html: '<div class="ex-empty">Looking for a disc burner…</div>', ready: false, go: 'Burn' };
        if (b.error) return { html: `<div class="ex-empty">Couldn't look for a disc burner: ${this.esc(b.error)} ${again}</div>`, ready: false, go: 'Burn' };
        if (!b.length) return { html: `<div class="ex-empty">${this.esc(Host.say('{computer} has no drive that can burn CDs or DVDs.').replace(/^./, c => c.toUpperCase()))} Copy it to a USB drive instead.</div>`, ready: false, go: 'Burn' };
        this.loadBurnFiles();
        // The burner asked for (a disc's drive, right-clicked), or one with a blank disc
        const asked = this.drive && b.find(x => x.drive && Places.key(x.drive) === Places.key(this.drive));
        if (asked) { this.burner = asked.id; this.drive = null; }
        if (!b.some(x => x.id === this.burner)) this.burner = (b.find(x => x.canWrite) || b[0]).id;
        let html = '<div class="ex-list" role="radiogroup" aria-label="Burner">';
        for (const x of b) {
            html += this.item('ex-burner', x.id, x.id === this.burner, {
                label: `${x.name}${x.drive ? ` (${x.drive.replace(/[\\/]+$/, '')})` : ''}`, icon: Places.icons.cd, sub: this.burnerSays(x)
            });
        }
        html += `</div>`;
        const pick = b.find(x => x.id === this.burner);
        // A rewritable disc with files on it: erased first, if asked
        const wiped = !!pick && pick.rewritable && !pick.blank && !pick.open && pick.media !== 'none';
        const erase = wiped && this.erase;
        const usable = !!pick && (pick.canWrite || erase);
        const f = this.burnFiles || {};
        let plan = null, note = '', ready = false;
        if (!usable) {
            html += `<div class="ex-row">${again}</div>`;
            note = wiped ? `Erase the ${pick.media} first to burn onto it.` : 'Put a blank disc in, then Look again.';
        } else if (f.error) {
            note = `Couldn't look at ${this.name()}: ${f.error}`;
        } else if (!f.files) {
            html += '<div class="ex-sum"><span class="ex-sum-big">Working out how many discs it needs…</span></div>';
        } else if (!f.files.length) {
            note = `${this.name()} has no files to burn.`;
        } else {
            const room = Disc.roomOf(pick, erase);
            plan = Disc.plan(f.files, room);
            const n = plan.discs.length;
            if (plan.tooBig) note = `${plan.tooBig} is bigger than a ${pick.media} can hold. Use a bigger disc, or a USB drive.`;
            else if (n > 1 && pick.open) note = `There's room for ${this.fmt(pick.free)} on this ${pick.media}, and ${this.name()} has ${this.fmt(plan.bytes)}. Put in a blank disc to split it across discs.`;
            else ready = true;
            if (!plan.tooBig) html += this.discSummary(plan, pick, room);
        }
        if (wiped) html += `<label class="ex-check"><input type="checkbox" id="ex-erase"${this.erase ? ' checked' : ''}> Erase the ${this.esc(pick.media)} first: what's on it now goes</label>`;
        // How the disc is used
        const fmts = [
            ['player', 'With a CD/DVD player', 'Closed when it\'s done. Opens on any computer, TV or player.'],
            ['open', 'Like a USB flash drive', 'Left open, so you can add more later. Best on Windows PCs.']
        ];
        html += '<div class="ex-fmt" role="radiogroup" aria-label="How the disc is used">' + fmts.map(([k, t, sub]) =>
            `<label><input type="radio" name="ex-disc-fmt" value="${k}"${this.discFmt === k ? ' checked' : ''}><span><b>${t}</b><small>${sub}</small></span></label>`).join('') + '</div>';
        // (what "open" means, said only when it's chosen)
        if (this.discFmt === 'open') html += '<p class="ex-lead">Not every player reads an open disc. Deleting from it only hides a file and doesn\'t give its room back, except on a rewritable (RW) disc, which can be erased and used again.</p>';
        // Its title, numbered when it takes more than one disc
        const count = plan && !plan.tooBig ? plan.discs.length : 1;
        this.discPlanCount = count;
        html += `<label class="ex-field">Disc title <span class="ex-title-row"><input id="ex-label" class="field" type="text" maxlength="40" spellcheck="false" value="${this.esc(this.label)}"><small class="ex-hint" id="ex-label-hint">${this.esc(this.titleHint(count))}</small></span></label>`;
        const edits = Edits.count();
        if (edits) html += `<label class="ex-check"><input type="checkbox" id="ex-save-first"${this.saveFirst ? ' checked' : ''}> Write edits to file${edits === 1 ? '' : 's'} for the ${edits.toLocaleString()} edited photo${edits === 1 ? '' : 's'} first (else the disc gets them as they are)</label>`;
        html += this.discMore(count);
        const total = count * this.discCopies;
        const kind = pick ? Disc.plural(pick.media, total) : 'discs';
        return {
            html, ready,
            go: !ready ? 'Burn' : total === 1 ? `Burn to the ${pick.media}` : `Burn ${total} discs`,
            note: note || (ready && total > 1 ? `You'll need ${total} blank ${kind}. Each comes out when it's done.` : '')
        };
    },

    // "Fits on this DVD-R", or how many discs and what's on each
    discSummary(plan, pick, room) {
        const n = plan.discs.length;
        if (n <= 1) {
            const used = Math.min(100, Math.round(plan.bytes * 100 / Math.max(1, room)));
            return `<div class="ex-sum one"><span class="ex-sum-big">Fits on this ${this.esc(pick.media)}</span><span class="ex-bar"><span style="width:${used}%"></span></span><small>${this.fmt(plan.bytes)} of ${this.fmt(room)}</small></div>`;
        }
        let html = `<div class="ex-sum"><span class="ex-sum-big">${this.esc(this.name())} is ${this.fmt(plan.bytes)}: it needs ${n} ${Disc.plural(pick.media, n)}</span><div class="ex-discs">`;
        plan.discs.forEach((d, i) => {
            const used = Math.min(100, Math.round(d.size * 100 / Math.max(1, room)));
            html += `<div class="ex-disc" title="${this.esc(d.names.join(', '))}"><b>Disc ${i + 1} <small>${this.fmt(d.bytes)}</small></b><small>${this.esc(d.names.join(', '))}</small><span class="ex-bar"><span style="width:${used}%"></span></span></div>`;
        });
        return html + '</div><small>Whole folders, in order. A folder too big for one disc is split by its photos.</small></div>';
    },

    // Under the title: the names the discs get
    titleHint(count) {
        const one = Disc.label(this.label, 1, count);
        if (count > 1) return `"${one}" … "${Disc.label(this.label, count, count)}"`;
        return one !== this.label.trim() ? `On the disc: "${one}"` : '';
    },

    // Copies, speed, a check after, eject: folded away, saying what they're set to
    discMore(count) {
        const open = this.open_.has('disc-more');
        const chev = '<svg class="i sm ex-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
        const speed = Disc.SPEEDS.find(x => x[0] === this.speed)[1];
        const says = [`${this.discCopies} cop${this.discCopies === 1 ? 'y' : 'ies'}`, speed.toLowerCase(), this.verify ? 'checked after' : 'not checked', this.eject ? 'ejected' : 'left in'].join(' · ');
        let html = `<div class="ex-secs"><div class="ex-sec${open ? ' open' : ''}"><button type="button" class="ex-sec-head" data-act="sec" data-sec="disc-more" aria-expanded="${open}">${chev}<b>More options</b><em>${open ? '' : this.esc(says)}</em></button>`;
        if (open) {
            const sets = this.discCopies > 1 ? (count > 1 ? `${this.discCopies} sets of ${count}: ${this.discCopies * count} discs` : `${this.discCopies} discs`) : '';
            html += '<div class="ex-sec-body">' +
                `<div class="ex-row"><span class="ex-lbl">Copies of each disc</span><span class="ex-step"><button type="button" class="btn ghost icon sm" data-act="copies-n" data-d="-1" aria-label="One fewer"${this.discCopies <= 1 ? ' disabled' : ''}>−</button><input id="ex-copies" type="number" min="1" max="10" value="${this.discCopies}" aria-label="Copies of each disc"><button type="button" class="btn ghost icon sm" data-act="copies-n" data-d="1" aria-label="One more"${this.discCopies >= 10 ? ' disabled' : ''}>+</button></span><small>${sets}</small></div>` +
                `<div class="ex-row"><label class="ex-lbl" for="ex-speed">Speed</label><select id="ex-speed" class="field">${Disc.SPEEDS.map(([k, t]) => `<option value="${k}"${k === this.speed ? ' selected' : ''}>${t}</option>`).join('')}</select></div>` +
                `<label class="ex-check"><input type="checkbox" id="ex-verify"${this.verify ? ' checked' : ''}> Check each disc after burning <small>(reads every photo back, a few minutes a DVD)</small></label>` +
                this.ejectBox() + '</div>';
        }
        return html + '</div></div>';
    },

    // ---- Copies ----
    //
    // Sections that open and close, each saying what it's set to while
    // it's closed, so the whole export can be read without opening one:
    // Photos, Where, File naming, Format, Size, Metadata, Colour, After
    // export. No presets come with it; the settings as they stand can be
    // saved as one of your own, and picked again. A preview of the first
    // photo can be shown beside them (off to start with). The line by the
    // buttons says how many photos, about how big, and where they go.

    // What the built-in presets set, before there were only your own: the
    // one last used is carried over as the settings (loadCopies)
    OLD_PRESETS: {
        full: { format: 'same', quality: 92, size: 0, meta: 'all', colour: 'keep' },
        email: { format: 'jpeg', quality: 80, size: 2048, meta: 'nogps', colour: 'srgb' },
        web: { format: 'jpeg', quality: 90, size: 3000, meta: 'nogps', colour: 'srgb' },
        social: { format: 'jpeg', quality: 85, size: 1080, meta: 'nogps', colour: 'srgb' },
        print: { format: 'jpeg', quality: 95, size: 0, meta: 'all', colour: 'keep' },
        archive: { format: 'tiff', quality: 92, size: 0, meta: 'all', colour: 'keep' }
    },
    QUALITIES: [100, 95, 90, 85, 80, 70, 60],
    METAS: [['all', 'All metadata'], ['nogps', 'All except location'], ['none', 'None']],
    COLOURS: [['keep', 'Same as the photo (its own profile)'], ['srgb', 'sRGB (screens and the web)']],
    CLASHES: [['ask', 'Ask what to do'], ['both', 'Choose a new name (keep both)'], ['replace', 'Overwrite'], ['skip', 'Skip']],
    // The pieces a name is made of (script.js exportName fills them in)
    TOKENS: [['name', 'Name'], ['project', 'Project'], ['date', 'Date'], ['n', 'Number']],
    // Named and ordered as in the export windows people know (Lightroom's,
    // Capture One's, Photoshop's Export As): where, the name, the file, its
    // size, its metadata, what happens after
    SECS: [['which', 'Photos'], ['where', 'Export location'], ['naming', 'File naming'], ['format', 'File settings'], ['size', 'Image sizing'], ['meta', 'Metadata'], ['after', 'After export']],
    // The settings a preset keeps
    SET: ['format', 'quality', 'size', 'meta', 'colour', 'pattern', 'clash'],
    DEFAULTS: { format: 'same', quality: 90, size: 0, meta: 'all', colour: 'keep', pattern: '{name}', clash: 'ask' },

    // Copies' settings, from what was saved (open)
    loadCopies(saved) {
        const old = this.OLD_PRESETS[saved.preset];
        this.custom = { ...this.DEFAULTS, ...(saved.custom || {}), ...(old || {}) };
        // (before it could ask, a new name was what it started with: now it asks, once carried over)
        if (!saved.asks) { this.custom.clash = 'ask'; this.remember({ asks: true }); }
        // (before presets: the size and format chosen)
        if (!saved.preset && !saved.custom && (saved.size || (saved.format && saved.format !== 'same'))) Object.assign(this.custom, { size: saved.size || 0, format: saved.format || 'same' });
        // (names were kept or numbered after the folder)
        if (saved.names === 'number' && !(saved.custom && saved.custom.pattern)) this.custom.pattern = '{project} {n}';
        this.presets = Array.isArray(saved.presets) ? saved.presets.filter(p => p && typeof p.name === 'string' && p.set) : [];
        this.preset = this.presets.some(p => p.name === saved.mine) ? saved.mine : null;
        // (a quality the list has: 92, the old Full quality's, is shown as 90)
        if (!this.QUALITIES.includes(this.custom.quality)) this.custom.quality = this.QUALITIES.reduce((a, b) => Math.abs(b - this.custom.quality) < Math.abs(a - this.custom.quality) ? b : a);
        for (const k of this.SET) this[k] = this.custom[k];
        if (this.codecs === false && Codec.of('x.' + this.format)) this.format = 'png';
        // Copies in the project are listed in it, as photos of its own,
        // unless the menu says to leave them out (the owner, 2.0.0: "if u
        // export photos into the same folder or a folder inside the project
        // they should show up")
        this.leaveOut = saved.leaveOut === true;
        this.reveal = saved.reveal === true;
        this.preview = saved.preview === true; // off to start with
        this.folder = null; // named after the project (or the preset) until it's typed
    },

    // One of your presets picked: its settings
    applyPreset(name) {
        const p = this.presets.find(x => x.name === name);
        if (!p) return;
        for (const k of this.SET) this[k] = k in p.set ? p.set[k] : this.DEFAULTS[k];
        // (TIFF without the codecs: PNG, lossless too)
        if (this.codecs === false && Codec.of('x.' + this.format)) this.format = 'png';
        this.preset = name;
        for (const k of this.SET) this.custom[k] = this[k];
        this.remember({ mine: name, custom: this.custom, preset: null });
    },

    // A setting changed: remembered, and no longer a preset as it was saved
    setCopy(k, v) {
        this[k] = v;
        if (this.SET.includes(k)) {
            this.preset = null;
            for (const x of this.SET) this.custom[x] = this[x];
            this.remember({ mine: null, custom: this.custom, preset: null });
        }
    },

    // The settings as they stand, kept under a name of your own
    async savePreset() {
        const name = await UI.prompt({ title: 'Save as preset', message: 'These settings (format, size, metadata, color and file naming) are kept under this name, to pick again.', input: { label: 'Name', placeholder: 'Client proofs', value: this.preset || '' }, ok: 'Save' });
        const n = typeof name === 'string' ? name.trim().slice(0, 40) : '';
        if (!n) return;
        const set = {};
        for (const k of this.SET) set[k] = this[k];
        this.presets = this.presets.filter(p => p.name.toLowerCase() !== n.toLowerCase()).concat([{ name: n, set }]);
        this.preset = n;
        this.remember({ presets: this.presets, mine: n });
        if (this.isOpen()) this.render();
    },

    dropPreset() {
        const n = this.preset;
        if (!n) return;
        this.presets = this.presets.filter(p => p.name !== n);
        this.preset = null;
        this.remember({ presets: this.presets, mine: null });
        this.render();
        this.app.showToast(`Removed the preset ${n}`, 3000);
    },

    folderName() {
        if (this.folder !== null) return this.folder;
        const name = this.name() || 'Photos';
        return this.preset ? `${name} – ${this.preset}` : `${name} export`;
    },

    lossy(v = this.format) { return ['jpeg', 'webp', 'avif', 'jxl'].includes(v); },

    whereLabel() {
        if (this.where === 'chosen' && this.chosen) return this.chosen.label.split(/[\\/]/).filter(Boolean).pop() || this.chosen.label;
        const d = this.where.startsWith('drive:') && this.usb().find(x => 'drive:' + x.path === this.where);
        return d ? d.name : 'In this project';
    },

    toggleSec(k) {
        if (this.open_.has(k)) this.open_.delete(k); else this.open_.add(k);
        this.render();
        const head = this.el('ex-body').querySelector(`[data-sec="${k}"]`);
        if (head) head.focus();
    },

    // A piece put at the end of the name
    addToken(t) {
        const p = this.pattern || '';
        this.setCopy('pattern', (p && !/[\s\-_]$/.test(p) ? p + ' ' : p) + `{${t}}`);
        this.render();
    },

    // What a photo will be called (as script.js exportName makes it; the
    // extension is its own unless the format changes it)
    exampleName(f, i, total) {
        const app = this.app;
        const ext = this.format === 'same' ? (Raw.is(f.name) || Codec.isHeif(f.name) ? '.jpg' : (f.name.match(/\.[^.]+$/) || [''])[0]) : '.' + Codec.ext(this.format);
        const own = f.name.replace(/\.[^.]+$/, '') + ext;
        return app.exportName(this.pattern, { own, i, total, project: this.name(), date: f.lastModified || Date.now() });
    },

    patternProblem() {
        const p = (this.pattern || '').trim();
        if (!p) return 'Give the copies a name: add a piece, such as Name.';
        if (/[\\/:*?"<>|\u0000-\u001f]/.test(p.replace(/\{(name|project|date|n)\}/g, ''))) return 'A file name can\'t contain \\ / : * ? " < > |';
        return '';
    },

    // What each section is set to, said in a few words (shown while it's closed)
    says(k, { n, starred, edited }) {
        const files = this.app.files;
        if (k === 'which') return this.which === 'selected' ? `${n.toLocaleString()} selected` : this.which === 'star' ? `The ${starred.toLocaleString()} picked`
            : this.which === 'edited' ? `The ${edited.toLocaleString()} edited` : `All ${files.length.toLocaleString()}`;
        if (k === 'where') return `${this.folderName()}, ${this.where === 'project' ? 'in this project' : this.where === 'chosen' ? `in ${this.whereLabel()}` : `on ${this.whereLabel()}`}`;
        if (k === 'naming') {
            const first = this.copies()[0];
            const eg = first && !this.patternProblem() ? this.exampleName(first, 0, n) : '';
            return (this.pattern === '{name}' ? 'Original names' : 'Renamed') + (eg ? ` · ${eg}` : '');
        }
        if (k === 'format') {
            const f = this.FORMATS.find(([x]) => x === this.format);
            const label = (f ? f[1] : this.format).replace(/ \(.*\)$/, '');
            const srgb = this.colour === 'srgb' ? ', sRGB' : '';
            return (this.format === 'same' ? 'Original format' : this.lossy() ? `${label}, ${this.quality}%` : `${label}, lossless`) + srgb;
        }
        if (k === 'size') return this.size ? `Long edge ${this.size.toLocaleString()} px, not enlarged` : 'Full size';
        if (k === 'meta') return this.meta === 'all' ? 'All metadata' : this.meta === 'nogps' ? 'All except location' : 'None';
        if (k === 'after') {
            const a = [];
            if (this.reveal && this.canReveal()) a.push(Host.say('Show the folder in {files}'));
            if (this.where.startsWith('drive:') && this.eject) a.push('Eject the drive');
            return a.join(', ') || 'Do nothing';
        }
        return '';
    },

    // The folder can be shown after: an app that can, and a place it knows the path of
    canReveal() {
        return Host.has('reveal') && Host.has('places');
    },

    secBody(k, { formats, starred, edited }) {
        const sel = (id, label, opts, v) => `<label class="ex-row"><span>${label}</span><select id="${id}" class="field">` +
            opts.map(([x, l]) => `<option value="${x}"${String(x) === String(v) ? ' selected' : ''}>${this.esc(l)}</option>`).join('') + '</select></label>';
        const pill = (key, label, title) => `<button type="button" class="btn secondary ex-pill" data-act="pill" data-pill="${key}" aria-haspopup="menu" title="${title}"><span>${this.esc(label)}</span><svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></button>`;
        if (k === 'which') {
            const files = this.app.files;
            const opt = (v, label) => `<label class="ex-opt"><input type="radio" name="ex-which" value="${v}"${this.which === v ? ' checked' : ''}> ${this.esc(label)}</label>`;
            return '<div class="ex-opts">' + (this.files ? opt('selected', `The ${this.files.length === 1 ? 'photo' : `${this.files.length.toLocaleString()} photos`} selected`) : '') +
                opt('all', `All ${files.length.toLocaleString()} in the project`) + (starred ? opt('star', `The ${starred.toLocaleString()} picked`) : '') +
                (edited ? opt('edited', `The ${edited.toLocaleString()} edited`) : '') + '</div>';
        }
        if (k === 'where') {
            return `<div class="ex-row"><span>Export to</span>${pill('where', this.whereLabel(), 'Where, and whether the project lists them')}</div>` +
                `<label class="ex-row"><span>Subfolder</span><input id="ex-folder" class="field" type="text" spellcheck="false" maxlength="200" value="${this.esc(this.folderName())}"></label>` +
                sel('ex-clash', 'Existing files', this.CLASHES, this.clash);
        }
        if (k === 'naming') {
            const list = this.copies();
            const eg = list.slice(0, 2).map((f, i) => `<code>${this.esc(this.exampleName(f, i, list.length))}</code>`).join(', ');
            return `<input id="ex-pattern" class="field" type="text" spellcheck="false" maxlength="120" value="${this.esc(this.pattern)}" aria-label="File name, in pieces">` +
                '<div class="ex-tokens">' + this.TOKENS.map(([t, l]) => `<button type="button" class="btn secondary sm" data-act="token" data-token="${t}" title="Add {${t}} to the name">+ ${l}</button>`).join('') + '</div>' +
                `<p class="ex-eg">${this.patternProblem() ? this.esc(this.patternProblem()) : `For example ${eg}${list.length > 2 ? ' …' : ''}`}</p>`;
        }
        if (k === 'format') return sel('ex-format', 'Image format', formats, this.format) + (this.lossy() ? sel('ex-quality', 'Quality', this.QUALITIES.map(q => [q, `${q}%`]), this.quality) : '') +
            sel('ex-colour', 'Color space', this.COLOURS, this.colour);
        if (k === 'size') {
            const sizes = this.SIZES.some(([v]) => v === this.size) ? this.SIZES : this.SIZES.concat([[this.size, `${this.size.toLocaleString()} px`]]);
            return sel('ex-size', 'Resize to fit', sizes.map(([v, l]) => [v, v ? `Long edge: ${l}` : l]).concat([['other', 'Long edge: other…']]), this.size) + '<p class="ex-eg">Not enlarged: a photo smaller than this is left at its own size.</p>';
        }
        if (k === 'meta') return sel('ex-meta', 'Include', this.METAS, this.meta);
        if (k === 'after') {
            return (this.canReveal() ? `<label class="ex-check"><input type="checkbox" id="ex-reveal"${this.reveal ? ' checked' : ''}> ${Host.say('Show the folder in {files}')}</label>` : '') +
                (this.where.startsWith('drive:') ? this.ejectBox() : '') +
                (!this.canReveal() && !this.where.startsWith('drive:') ? '<p class="ex-eg">Nothing to do after here: a drive can be ejected, and the apps can show the folder.</p>' : '');
        }
        return '';
    },

    copiesBody() {
        const files = this.app.files;
        const starred = files.filter(f => Flags.has(f, 'star')).length;
        const edited = files.filter(f => f._edit).length;
        if (this.which === 'star' && !starred) this.which = 'all';
        if (this.which === 'edited' && !edited) this.which = 'all';
        const formats = this.FORMATS.filter(([v]) => this.codecs !== false || !Codec.of('x.' + v));
        if (!formats.some(([v]) => v === this.format)) this.format = this.codecs === false && Codec.of('x.' + this.format) ? 'png' : 'same';
        const drives = this.usb();
        if (this.where.startsWith('drive:') && !drives.some(d => 'drive:' + d.path === this.where)) this.where = 'project';
        if (this.where === 'chosen' && !this.chosen) this.where = 'project';
        const list = this.copies();
        const n = list.length;
        const ctx = { n, starred, edited, formats };
        const chev = '<svg class="i sm ex-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
        // Your presets (none: only the way to save one), and the preview's switch
        let html = '<div class="ex-top">';
        if (this.presets.length) {
            html += '<div class="ex-presets" role="radiogroup" aria-label="Your presets">' +
                this.presets.map(p => `<label title="Use these settings"><input type="radio" name="ex-preset" value="${this.esc(p.name)}"${p.name === this.preset ? ' checked' : ''}><span>${this.esc(p.name)}</span></label>`).join('') + '</div>';
        }
        html += `<button type="button" class="btn ghost sm" data-act="save-preset" title="Keep these settings under a name, to pick again">Save as preset…</button>` +
            (this.preset ? `<button type="button" class="btn ghost sm" data-act="drop-preset" title="Remove the preset ${this.esc(this.preset)}">Remove preset</button>` : '') +
            `<button type="button" class="btn ghost sm ex-prev-btn" data-act="preview" aria-pressed="${!!this.preview}" title="A preview of the first photo beside the settings">${this.preview ? 'Hide preview' : 'Show preview'}</button></div>`;
        html += '<div class="ex-cols"><div class="ex-secs">';
        for (const [k, label] of this.SECS) {
            const open = this.open_.has(k);
            html += `<div class="ex-sec${open ? ' open' : ''}"><button type="button" class="ex-sec-head" data-act="sec" data-sec="${k}" aria-expanded="${open}">${chev}<b>${label}</b><em>${open ? '' : this.esc(this.says(k, ctx))}</em></button>` +
                (open ? `<div class="ex-sec-body">${this.secBody(k, ctx)}</div>` : '') + '</div>';
        }
        html += '</div>';
        if (this.preview) {
            html += '<div class="ex-prev"><div class="ex-prev-pic"><img id="ex-prev-img" alt=""></div><div id="ex-prev-name" class="ex-prev-name"></div><small id="ex-prev-size"></small></div>';
        }
        html += '</div>';
        // How many, about how big, and where: the line by the buttons
        const bytes = this.format === 'same' && !this.size ? list.reduce((t, f) => t + (f.size || 0), 0) : 0;
        const into = this.where === 'project' ? ' in this project' : this.where === 'chosen' ? ` in ${this.esc(this.whereLabel())}` : ` on ${this.esc(this.whereLabel())}`;
        const problem = this.folderProblem() || this.patternProblem();
        const edits = list.filter(f => f._edit).length;
        const raws = list.filter(f => Raw.is(f.name)).length;
        const notes = [];
        if (edits) notes.push(`${edits.toLocaleString()} edited: exported with their edits`);
        if (raws && (this.format === 'same' || this.format === 'jpeg')) notes.push(`${raws.toLocaleString()} RAW as JPEG`);
        this.copiesNote = `<span class="ex-sum"><b>${n.toLocaleString()} photo${n === 1 ? '' : 's'}</b>${bytes ? `, about ${this.fmt(bytes)}` : ''}, into <b class="ex-sum-folder">${this.esc(this.folderName())}</b>${into}.</span> ` +
            this.esc((notes.length ? notes.join(' · ') + '. ' : '') + 'The originals aren\'t changed.');
        return {
            html, ready: n > 0 && !problem,
            go: `Export ${n.toLocaleString()} photo${n === 1 ? '' : 's'}`,
            note: problem ? this.esc(problem) : this.copiesNote
        };
    },

    // The preview: the first photo, what it'll be called and how big
    drawPreview() {
        const list = this.copies(), f = list[0];
        const img = this.el('ex-prev-img');
        if (!img) return;
        if (!f) { img.removeAttribute('src'); this.el('ex-prev-name').textContent = 'No photos'; this.el('ex-prev-size').textContent = ''; return; }
        if (f.thumbnailUrl) img.src = f.thumbnailUrl; else img.removeAttribute('src');
        this.el('ex-prev-name').textContent = this.patternProblem() ? f.name : this.exampleName(f, 0, list.length);
        const d = f._dims;
        let size = '';
        if (d && d.w && d.h) {
            const k = this.size ? Math.min(1, this.size / Math.max(d.w, d.h)) : 1;
            size = `${Math.round(d.w * k).toLocaleString()} × ${Math.round(d.h * k).toLocaleString()} px`;
        }
        this.el('ex-prev-size').textContent = [size, list.length > 1 ? `1 of ${list.length.toLocaleString()}` : ''].filter(Boolean).join(' · ');
    },

    folderProblem() {
        const name = this.folderName().trim();
        if (!name) return 'Give the folder a name.';
        if (/[\\/:*?"<>|\u0000-\u001f]/.test(name) || /^\.+$/.test(name)) return 'A folder name can\'t contain \\ / : * ? " < > |';
        if (name.toLowerCase() === FolderCache.DIR.toLowerCase()) return 'That name is jEditor\'s own.';
        return '';
    },

    // Copies' folders in a project, left out of it: not listed when it's
    // opened or rescanned, as "jEditor Export" never was. Kept per project
    // (its path in an app, its name in a browser), by name.
    LEFT_OUT: 'jeditor-export-left-out',
    projectKey() {
        const app = this.app;
        return (Host.has('places') && Places.current() ? Places.key(Places.current()) : app && app.dirHandle && app.dirHandle.name) || '';
    },
    leftOut() {
        try { return JSON.parse(localStorage.getItem(this.LEFT_OUT) || '{}') || {}; } catch (e) { return {}; }
    },
    setLeftOut(folder, on) {
        const all = this.leftOut(), k = this.projectKey(), name = folder.toLowerCase();
        const names = new Set(all[k] || []);
        if (on) names.add(name); else names.delete(name);
        if (names.size) all[k] = [...names]; else delete all[k];
        try { localStorage.setItem(this.LEFT_OUT, JSON.stringify(all)); } catch (e) { /* private */ }
        this._leftOut = null;
    },
    // The folders in a project copies were exported into ('mine export',
    // 'sub/deep'), lower case, kept per project as the left-out ones are
    INTO: 'jeditor-export-into',
    copiesFolders() {
        try { return (JSON.parse(localStorage.getItem(this.INTO) || '{}') || {})[this.projectKey()] || []; } catch (e) { return []; }
    },
    addCopiesFolder(path) {
        let all = {};
        try { all = JSON.parse(localStorage.getItem(this.INTO) || '{}') || {}; } catch (e) { /* none */ }
        const k = this.projectKey(), p = path.toLowerCase();
        const list = all[k] || [];
        if (!list.includes(p)) all[k] = [...list, p];
        try { localStorage.setItem(this.INTO, JSON.stringify(all)); } catch (e) { /* private */ }
    },

    // (asked for each folder listed: from a copy, read once per project)
    isLeftOut(name) {
        if (!this.app) return false;
        const k = this.projectKey();
        if (!this._leftOut || this._leftOut.k !== k) this._leftOut = { k, names: new Set(this.leftOut()[k] || []) };
        return this._leftOut.names.size > 0 && this._leftOut.names.has(name.toLowerCase());
    },

    // A pill's menu, under it
    pillMenu(b) {
        const k = b.dataset.pill, app = this.app;
        const tick = (on, label) => (on ? '✓ ' : '') + label;
        let items = [];
        if (k === 'where') {
            const where = (v) => () => { this.where = v; this.remember({ where: v.startsWith('drive:') ? 'project' : v }); this.render(); };
            items.push([tick(this.where === 'project', 'In this project'), where('project')]);
            for (const d of this.usb()) items.push([tick(this.where === 'drive:' + d.path, `${d.name}${d.free ? ` — ${this.fmt(d.free)} free` : ''}`), where('drive:' + d.path)]);
            if (Host.has('places') || typeof window.showDirectoryPicker === 'function') {
                if (this.chosen) items.push([tick(this.where === 'chosen', this.chosen.label), where('chosen')]);
                items.push(['A folder you choose…', async () => {
                    const chosen = await this.chooseFolder();
                    if (chosen) { this.chosen = chosen; this.where = 'chosen'; }
                    this.render();
                }]);
            }
            // Copies in the project: listed in it, or not (Rescan doesn't list them)
            if (this.where === 'project') {
                items.push(['—']);
                items.push([tick(this.leaveOut, 'Leave them out of the project (Rescan doesn\'t list them)'), () => { this.leaveOut = !this.leaveOut; this.remember({ leaveOut: this.leaveOut }); }]);
            }
        }
        const r = b.getBoundingClientRect();
        app.openContextMenu(items, r.left, r.bottom + 4);
    },

    // ---- Choices ----

    async changed(t) {
        if (t.name === 'ex-to') return this.tickDrive(t.value, t.checked);
        if (t.id === 'ex-many-folder') {
            // (only the line by the buttons changes: the field keeps its caret)
            this.sheet.folderName = t.value;
            const r = this.sheetBody();
            this.ready = r.ready;
            this.el('ex-go').disabled = !r.ready;
            this.el('ex-note').textContent = r.note || '';
            return;
        }
        if (t.name === 'ex-drive') this.drive = t.value;
        else if (t.name === 'ex-usb-what') this.usbWhat = t.value === 'all' ? 'all' : 'selected';
        else if (t.name === 'ex-burner') { this.burner = t.value; this.erase = false; }
        else if (t.name === 'ex-disc-fmt') { this.discFmt = t.value; this.remember({ discFmt: t.value }); }
        else if (t.id === 'ex-erase') this.erase = t.checked;
        else if (t.id === 'ex-copies') { if (t.type === 'number' && t.value === '') return; this.setDiscCopies(+t.value); return; }
        else if (t.id === 'ex-speed') { this.speed = t.value; this.remember({ speed: t.value }); }
        else if (t.id === 'ex-verify') { this.verify = t.checked; this.remember({ verify: t.checked }); }
        else if (t.id === 'ex-eject') { this.eject = t.checked; this.remember({ eject: t.checked }); return; }
        else if (t.id === 'ex-with-data') { this.withData = t.checked; this.remember({ withData: t.checked }); }
        else if (t.id === 'ex-save-first') { this.saveFirst = t.checked; return; }
        else if (t.id === 'ex-label') {
            // (the names the discs get, under it: the field keeps its caret)
            this.label = t.value;
            const hint = this.el('ex-label-hint');
            if (hint) hint.textContent = this.titleHint(this.discPlanCount || 1);
            return;
        }
        else if (t.id === 'ex-reveal') { this.reveal = t.checked; this.remember({ reveal: t.checked }); return; }
        else if (t.name === 'ex-preset') this.applyPreset(t.value);
        else if (t.name === 'ex-which') this.which = t.value;
        else if (t.id === 'ex-clash') this.setCopy('clash', t.value);
        else if (t.id === 'ex-folder' || t.id === 'ex-pattern') {
            if (t.id === 'ex-folder') this.folder = t.value;
            else this.setCopy('pattern', t.value);
            // Only the line by the buttons and the example change: the field keeps its caret
            const problem = this.folderProblem() || this.patternProblem();
            this.copiesBody(); // (the line again, with the name as typed)
            this.ready = this.copies().length > 0 && !problem;
            this.el('ex-go').disabled = !this.ready;
            this.el('ex-note').innerHTML = problem ? this.esc(problem) : this.copiesNote;
            if (t.id === 'ex-pattern') {
                const list = this.copies(), eg = this.el('ex-body').querySelector('.ex-eg');
                if (eg) eg.innerHTML = this.patternProblem() ? this.esc(this.patternProblem())
                    : 'For example ' + list.slice(0, 2).map((f, i) => `<code>${this.esc(this.exampleName(f, i, list.length))}</code>`).join(', ') + (list.length > 2 ? ' …' : '');
                if (this.preview) this.drawPreview();
            }
            return;
        }
        else if (t.id === 'ex-meta') this.setCopy('meta', t.value);
        else if (t.id === 'ex-colour') this.setCopy('colour', t.value);
        else if (t.id === 'ex-format') this.setCopy('format', t.value);
        else if (t.id === 'ex-quality') this.setCopy('quality', +t.value);
        else if (t.id === 'ex-size') {
            if (t.value !== 'other') this.setCopy('size', +t.value);
            else {
                const v = await UI.prompt({ title: 'Size', input: { label: 'Longest side in pixels', value: String(this.size || 2000), inputMode: 'numeric' }, ok: 'Use' });
                const px = parseInt(v, 10);
                if (px >= 16) this.setCopy('size', px);
            }
        }
        this.render();
    },

    // A folder for Copies: Explorer's (Finder's) window in an app, the
    // browser's own picker in a browser → { handle, label }
    async chooseFolder() {
        try {
            if (Host.has('places')) {
                const path = await this.native().pickPath('Export the copies into', null);
                if (!path) return null;
                return { handle: await this.native().folderHandle(path), label: path };
            }
            const handle = await window.showDirectoryPicker({ id: 'jeditor-export', mode: 'readwrite' });
            return { handle, label: handle.name };
        } catch (e) {
            if (e && e.name !== 'AbortError') this.app.showToast(`Couldn't use that folder: ${e.message}`, 4000);
            return null;
        }
    },

    // A folder's place in the open project (['Sub', 'Smith export']), or
    // null when it isn't in it
    async inProject(dir) {
        const root = this.app.dirHandle;
        if (!root || !dir || typeof root.resolve !== 'function') return null;
        try {
            const parts = await root.resolve(dir);
            return parts && parts.length ? parts : null;
        } catch (e) { return null; }
    },

    // ---- Export to a drive (the sheet) ----
    //
    // Photos selected, or a folder (the project, or a folder of it), onto a
    // USB drive or card, put where you say: Where is the top of the drive to
    // start with, or the last folder used on that drive; Choose… picks
    // another on it, New folder makes one there and goes into it. Photos go
    // straight into that folder, never into one jEditor names for them (an
    // export of a few photos put them in a folder named after the project:
    // the owner's "edits"); a folder goes in as itself, named as it is, with
    // what's inside as it is. Copies' settings (naming, format, size, what
    // it carries) are its sections, folded as in the window. Names taken
    // follow Existing files (photos) or keep both (a folder: "Italy 2024
    // (2)"); nothing is written over without asking. Dragging onto a drive
    // in the sidebar skips this: the top of the drive (folders.js, places.js).
    //
    // With more than one drive in (severalDrives), To lists them, the one it
    // was opened for ticked. Tick several and the same goes onto each at once
    // (export-drives.js): to its top, or a folder of one name made on each.
    SHEET_SECS: ['naming', 'format', 'size', 'meta', 'after'],

    // { drive, files } or { drive, folder (a path) }
    async openDrive({ drive, files = null, folder = null } = {}) {
        if (!drive) return;
        const dest = await this.startOn(drive);
        const path = folder || (Host.has('places') ? Places.current() : null);
        await this.open({ path, files, tab: 'copies', where: 'drive:' + drive.path, sheet: { drive, kind: files && files.length ? 'photos' : 'folder', folder: path, dest, to: new Set([Places.key(drive.path)]), folderName: '' } });
    },

    // Where it starts on a drive: the last folder used there, or its top
    async startOn(drive) {
        const native = this.native();
        const last = (this.saved().onDrive || {})[Places.key(drive.path)];
        if (!last || !Places.within(last, drive.path)) return drive.path;
        const there = await Promise.resolve(native && native.exists ? native.exists([last]) : [false]).catch(() => [false]);
        return there && there[0] ? last : drive.path;
    },

    // The drives in To, when there's a choice of them
    toDrives() {
        const drives = Host.has('severalDrives') ? this.usb() : [];
        return drives.length > 1 ? drives : [];
    },

    ticked() {
        return this.toDrives().filter(d => this.sheet.to.has(Places.key(d.path)));
    },

    // A drive ticked or not. One left: it's that drive's sheet, as ever
    async tickDrive(path, on) {
        const s = this.sheet;
        const k = Places.key(path);
        if (on) s.to.add(k); else s.to.delete(k);
        const now = this.ticked();
        if (now.length === 1 && Places.key(now[0].path) !== Places.key(s.drive.path)) {
            s.drive = now[0];
            s.dest = now[0].path;
            const dest = await this.startOn(now[0]);
            if (this.sheet !== s) return;
            if (s.drive === now[0]) s.dest = dest;
        }
        this.render();
    },

    toList(need) {
        const drives = this.toDrives();
        if (!drives.length) return '';
        return '<div class="ex-list ex-to" role="group" aria-label="To">' + drives.map(d => {
            const used = d.total ? Math.min(100, Math.max(0, Math.round((1 - d.free / d.total) * 100))) : null;
            return this.item('ex-to', d.path, this.sheet.to.has(Places.key(d.path)), {
                type: 'checkbox', label: d.name, icon: Places.icons.usb, used, fits: need && d.free && need > d.free ? false : null,
                sub: d.total ? `${this.fmt(d.free)} free of ${this.fmt(d.total)}` : ''
            });
        }).join('') + '</div>';
    },

    // The drive as it is now (its room), if it's still plugged in
    sheetDrive() {
        const d = this.sheet.drive;
        return this.usb().find(x => Places.key(x.path) === Places.key(d.path)) || (Places.drives ? null : d);
    },

    // "USB drive (E:) › Photos › 2024"
    destLabel() {
        const s = this.sheet, d = s.drive;
        const root = d.path.replace(/[\\/]+$/, ''), at = s.dest.replace(/[\\/]+$/, '');
        const rel = at.length > root.length ? at.slice(root.length).split(/[\\/]/).filter(Boolean) : [];
        return [d.name, ...rel].join(' › ');
    },

    // The folder's photos: the project's, a folder of it's, or not known
    folderCount() {
        const s = this.sheet, app = this.app;
        const proj = Places.current && Places.current();
        if (!proj || !Places.within(s.folder, proj)) return null;
        const root = proj.replace(/[\\/]+$/, ''), at = s.folder.replace(/[\\/]+$/, '');
        const rel = at.length > root.length ? at.slice(root.length).split(/[\\/]/).filter(Boolean).join('/') : '';
        const files = rel ? app.files.filter(f => (f.relPath || '').toLowerCase().startsWith(rel.toLowerCase() + '/')) : app.files;
        return { n: files.length, bytes: files.reduce((t, f) => t + (f.size || 0), 0), project: !rel };
    },

    renderSheet() {
        const s = this.sheet;
        const panel = this.el('export-panel');
        panel.classList.add('ex-sheet');
        panel.classList.remove('ex-wide');
        this.el('ex-tabs').classList.add('hidden');
        const several = this.ticked().length;
        this.el('ex-title').textContent = `Export to ${several > 1 ? `${several} drives` : s.drive.name}`;
        const body = this.el('ex-body');
        const keep = document.activeElement && body.contains(document.activeElement) ? document.activeElement.id : null;
        const r = this.sheetBody();
        const scroll = body.scrollTop;
        body.innerHTML = r.html;
        body.scrollTop = scroll;
        this.ready = r.ready;
        const go = this.el('ex-go');
        go.textContent = r.go;
        go.disabled = !r.ready;
        this.el('ex-note').textContent = r.note || '';
        if (keep) { const again = body.querySelector('#' + CSS.escape(keep)); if (again) again.focus(); }
    },

    sheetBody() {
        const s = this.sheet;
        const choice = this.toDrives(), to = this.ticked();
        const many = to.length > 1;
        const d = many ? to[0] : this.sheetDrive();
        if (!d && !choice.length) return { html: `<div class="ex-empty">${this.esc(s.drive.name)} isn't plugged in any more. Plug it in again, or close this.</div>`, ready: false, go: 'Export' };
        const photos = s.kind === 'photos';
        let what, bytes = 0;
        if (photos) {
            const n = this.files.length;
            bytes = this.files.reduce((t, f) => t + (f.size || 0), 0);
            what = `${n.toLocaleString()} photo${n === 1 ? '' : 's'}`;
        } else {
            const c = this.folderCount();
            if (c) bytes = c.bytes;
            what = `Folder “${Places.baseName(s.folder)}”${c ? ` (${c.n.toLocaleString()} photo${c.n === 1 ? '' : 's'})` : ''}`;
        }
        const need = bytes && (!photos || (this.format === 'same' && !this.size)) ? Math.ceil(bytes * 1.02) + 8 * 1024 * 1024 : 0;
        const small = (choice.length ? to : [d]).filter(x => need && x.free && need > x.free);
        const fits = !small.length;
        let html = `<p class="ex-lead ex-what"><b>${this.esc(what)}</b>${bytes ? `, about ${this.fmt(bytes)}` : ''}</p>`;
        html += this.toList(need);
        if (choice.length && !to.length) return { html, ready: false, go: 'Export', note: 'Tick the drives it goes to.' };
        if (many) html += '<div class="ex-row ex-where-row"><label for="ex-many-folder">Where</label>' +
            `<input type="text" id="ex-many-folder" class="field" value="${this.esc(s.folderName)}" placeholder="The top of each drive" spellcheck="false" autocomplete="off">` +
            '<span class="ex-where-acts"><button type="button" class="btn secondary sm" disabled title="Choose… picks a folder on one drive: tick just one for it">Choose…</button></span></div>' +
            '<p class="ex-eg">Leave it empty, or name a folder: it\'s made on each drive. Choose… is for one drive.</p>';
        else html += `<div class="ex-row ex-where-row"><span>Where</span><span class="ex-where" title="${this.esc(s.dest)}">${this.esc(this.destLabel())}</span>` +
            '<span class="ex-where-acts"><button type="button" class="btn secondary sm" data-act="where-choose" title="Another folder on the drive">Choose…</button>' +
            '<button type="button" class="btn secondary sm" data-act="where-new" title="A new folder here, to export into">New folder</button></span></div>';
        if (photos) {
            const sel = `<label class="ex-row"><span>Existing files</span><select id="ex-clash" class="field">` +
                this.CLASHES.map(([x, l]) => `<option value="${x}"${x === this.clash ? ' selected' : ''}>${this.esc(l)}</option>`).join('') + '</select></label>';
            html += sel;
            const formats = this.FORMATS.filter(([v]) => this.codecs !== false || !Codec.of('x.' + v));
            const ctx = { n: this.files.length, starred: 0, edited: 0, formats };
            const chev = '<svg class="i sm ex-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
            html += '<div class="ex-secs">';
            for (const [k, label] of this.SECS) {
                if (!this.SHEET_SECS.includes(k) || (many && k === 'after')) continue;
                const open = this.open_.has(k);
                html += `<div class="ex-sec${open ? ' open' : ''}"><button type="button" class="ex-sec-head" data-act="sec" data-sec="${k}" aria-expanded="${open}">${chev}<b>${label}</b><em>${open ? '' : this.esc(this.says(k, ctx))}</em></button>` +
                    (open ? `<div class="ex-sec-body">${this.secBody(k, ctx)}</div>` : '') + '</div>';
            }
            html += '</div>';
        } else {
            if (!many) html += this.ejectBox();
            const c = this.folderCount();
            if (c && c.project) html += `<label class="ex-check"><input type="checkbox" id="ex-with-data"${this.withData ? ' checked' : ''}> Take its flags and edits too, for jEditor on another computer</label>`;
        }
        const name = many ? s.folderName.trim() : '';
        const problem = (photos ? this.patternProblem() : null) || (name ? Places.nameProblem(name, '') : null);
        const into = many ? (name ? `“${name}” on each drive` : 'the top of each drive') : this.destLabel();
        const note = !fits ? small.length > 1 ? `It needs about ${this.fmt(need)}: ${small.map(x => x.name).join(', ')} haven't the room.`
            : `It needs about ${this.fmt(need)}; ${small[0].name} has ${this.fmt(small[0].free)} free.`
            : problem ? problem
            : photos ? `Into ${into}. The originals aren't changed.`
            : `Into ${into}, as a folder named “${Places.baseName(s.folder)}”, as it is on disk. A folder there with that name is kept: this one goes beside it.`;
        return { html, ready: fits && !problem, go: many ? `Export to ${to.length} drives` : `Export to ${d.name}`, note };
    },

    // Choose…: another folder on the drive
    async chooseWhere() {
        const s = this.sheet, native = this.native();
        if (!s || !native) return;
        const path = await native.pickPath(`Export to ${s.drive.name}`, s.dest).catch(() => null);
        if (!path || !this.sheet) return;
        if (!Places.within(path, s.drive.path)) {
            UI.alert({ title: `Choose a folder on ${s.drive.name}`, message: `That folder isn't on ${s.drive.name}. To export somewhere else, use Export → Copies.` });
            return;
        }
        s.dest = path;
        this.render();
    },

    // New folder: made where it's going now, and gone into
    async newWhere() {
        const s = this.sheet, native = this.native();
        if (!s || !native) return;
        const name = await UI.prompt({ title: 'New folder', message: `In ${this.destLabel()}`, input: { label: 'Name', value: '' }, ok: 'Make' });
        if (!this.sheet || name === null || name === undefined) return;
        const n = String(name).trim();
        const problem = Places.nameProblem(n, '');
        if (problem) { UI.alert({ title: 'Couldn\'t make the folder', message: problem }); return; }
        try {
            const here = await native.folderHandle(s.dest);
            const taken = await here.getDirectoryHandle(n).then(() => true, () => false);
            if (taken) { UI.alert({ title: `There's already a folder called “${n}” here`, message: 'Choose… goes into it, or give the new one another name.' }); return; }
            await here.getDirectoryHandle(n, { create: true });
        } catch (e) {
            UI.alert({ title: 'Couldn\'t make the folder', message: e.message });
            return;
        }
        s.dest = s.dest.replace(/[\\/]+$/, '') + Places.sep(s.dest) + n;
        this.render();
    },

    async goDrive() {
        const s = this.sheet, app = this.app;
        const to = this.ticked();
        if (to.length > 1) {
            const o = { drives: to, folderName: s.folderName.trim() };
            if (s.kind === 'photos') Object.assign(o, { files: this.files.slice(), opts: { maxEdge: this.size || 0, format: this.format, quality: this.quality,
                meta: this.meta, colour: this.colour, pattern: this.pattern, project: this.name() }, clash: this.clash });
            else Object.assign(o, { folder: s.folder, withData: this.withData });
            if (ExportDrives.busy()) return ExportDrives.show();
            this.close();
            return ExportDrives.start(o);
        }
        const d = this.sheetDrive();
        if (!d) return;
        // Remembered for this drive: Where starts there next time
        this.remember({ onDrive: { ...(this.saved().onDrive || {}), [Places.key(d.path)]: s.dest } });
        const eject = this.eject;
        if (s.kind === 'photos') {
            let dir;
            try {
                dir = await this.native().folderHandle(s.dest);
            } catch (e) {
                UI.alert({ title: 'Couldn\'t export there', message: e.message });
                return;
            }
            const list = this.files.slice();
            const opts = { maxEdge: this.size || 0, dir, where: this.destLabel(), format: this.format, quality: this.quality, meta: this.meta, colour: this.colour,
                pattern: this.pattern, project: this.name(), clash: this.clash };
            this.close();
            const r = await app.exportCopies(list, opts);
            if (eject && r && r.done && !r.failed) await Places.eject(d.path, d.name);
        } else {
            const folder = s.folder, dest = s.dest, withData = this.withData;
            this.close();
            await Places.copyToDrive(folder, { drive: d, eject, withData, into: dest });
        }
    },

    async go() {
        if (!this.ready) return;
        const app = this.app;
        if (this.sheet) return this.goDrive();
        if (this.tab === 'usb') {
            // On to where on the drive (the sheet): the photos selected, or
            // the project as a folder
            const drive = this.usb().find(d => Places.key(d.path) === Places.key(this.drive));
            const sel = this.files && this.usbWhat === 'selected' ? this.files : null;
            if (drive) await this.openDrive({ drive, files: sel, folder: sel ? null : this.path });
        } else if (this.tab === 'disc') {
            const pick = Array.isArray(this.burnerList) && this.burnerList.find(x => x.id === this.burner);
            const files = this.burnFiles && this.burnFiles.files;
            if (!pick || !files) return;
            const erase = this.erase && pick.rewritable && !pick.blank && !pick.open;
            const plan = Disc.plan(files, Disc.roomOf(pick, erase));
            const o = {
                path: this.path, pick, plan, title: this.label, copies: this.discCopies, speed: this.speed, verify: this.verify,
                close: this.discFmt !== 'open', eject: this.eject, erase, saveEdits: this.saveFirst
            };
            this.close();
            await Disc.start(o);
        } else {
            let list = this.copies();
            const folder = this.folderName().trim();
            let dir = null, where = `"${folder}"`, drive = null;
            try {
                let root;
                if (this.where === 'chosen' && this.chosen) {
                    root = this.chosen.handle;
                    where = `"${folder}" in ${this.chosen.label}`;
                } else if (this.where.startsWith('drive:')) {
                    drive = this.usb().find(d => 'drive:' + d.path === this.where);
                    root = await this.native().folderHandle(drive.path);
                    where = `${drive.name}, "${folder}"`;
                } else {
                    root = app.dirHandle;
                    // Left out of the project (Rescan doesn't list them), or not
                    Export.setLeftOut(folder, this.leaveOut);
                }
                dir = await root.getDirectoryHandle(folder, { create: true });
            } catch (e) {
                UI.alert({ title: 'Couldn\'t export there', message: e.message });
                return;
            }
            // Into the project (a folder in it chosen, or in it by name):
            // the copies are listed as its photos, so a folder of theirs
            // left out before is listed again. Remembered as a copies'
            // folder, so the next export of all of them doesn't copy them
            const inside = await this.inProject(dir);
            if (inside) {
                const at = inside.join('/');
                if (!(this.where === 'project' && this.leaveOut)) for (const name of inside) if (Export.isLeftOut(name)) Export.setLeftOut(name, false);
                Export.addCopiesFolder(at);
                list = list.filter(f => !(f.relPath || '').toLowerCase().startsWith(at.toLowerCase() + '/'));
            }
            const eject = this.eject;
            const opts = { maxEdge: this.size || 0, dir, where, format: this.format, quality: this.quality, meta: this.meta, colour: this.colour,
                pattern: this.pattern, project: this.name(), clash: this.clash };
            // Shown after, where the app knows the folder's path
            const show = this.reveal && this.canReveal() ? await this.native().folderPath(dir).catch(() => null) : null;
            this.close();
            const r = await app.exportCopies(list, opts);
            // Onto a drive, ejected after if asked (not when some failed: it's left to look at)
            if (drive && eject && r && r.done && !r.failed) await Places.eject(drive.path, drive.name);
            else if (show && r && r.done) this.native().reveal(show);
        }
    }
};
