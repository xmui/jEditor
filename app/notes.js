// Notes: a scratchpad for the open project (an order's number, sizes, who
// to call), as plain text that can be Markdown. The notes button at the top
// right (a dot on it when there are notes), N, or Notes in the project's ⋯
// opens it: a card at the right, as Info is, saved as you type.
//
// Where they're kept, for each project (the card's ⋯):
//
//   in jEditor    notes.md with the project's other data (folder-cache.js):
//                 not in the photo folder. How it starts
//   as a file     Notes.md at the top of the project's folder (notes.json
//                 says so: { file: true }). Changed there by another app,
//                 it's read again; changed in both places, it asks before
//                 anything is written over
//
// Exports and copies don't take them, unless they're the file and the whole
// folder is copied. Find anything (palette.js) looks in them.

const Notes = {
    FILE: 'notes.md',
    SET: 'notes.json',
    NAME: 'Notes.md',
    SAVE_MS: 500, // after the last key
    LOOK_MS: 2000, // how often the file's looked at while the card's open

    p: null, // the open project's: { dir, root, text, saved, file, at, stamp, ready, chain }
    preview: false,

    el(id) { return document.getElementById(id); },

    init(app) {
        this.app = app;
        this.panel = this.el('notes-panel');
        this.box = this.el('notes-text');
        if (!this.panel) return;
        this.el('btn-notes').addEventListener('click', () => this.toggle());
        this.el('notes-close').addEventListener('click', () => this.toggle(false));
        this.el('notes-eye').addEventListener('click', () => this.setPreview(!this.preview));
        this.el('notes-more').addEventListener('click', (e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            app.openContextMenu(this.menuItems(), r.right - 260, r.bottom + 4);
        });
        this.box.addEventListener('input', () => this.typed(this.box.value));
        this.panel.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') { e.preventDefault(); this.toggle(false); }
            // (Find anything, and Settings, work from here too)
            if (!((e.ctrlKey || e.metaKey) && ['k', ','].includes(e.key.toLowerCase()))) e.stopPropagation();
        });
        // Back from another app: the file may have changed there
        addEventListener('focus', () => this.look());
        document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') this.flush(); else this.look(); });
        addEventListener('pagehide', () => this.flush());
        this.sync();
    },

    // A project that can have notes is open
    can() {
        const a = this.app;
        return !!(a && a.dirHandle && !a.readOnlyMode);
    },

    // They can be a file in the folder (not in the Photos library)
    canFile() {
        return this.can() && !this.app.fixedFiles;
    },

    // Typed and not written yet: the window waits for it as it closes (modes.js)
    waiting() { return !!(this.p && this.p.ready && this.p.text !== this.p.saved && !this.p.error); },

    has() { return !!(this.p && this.p.text.trim()); },

    // ---- With the project ----

    // (from script.js, once a project's photos are listed)
    load() {
        const app = this.app;
        if (!this.panel) return Promise.resolve();
        if (this.p && this.p.dir === app.dirHandle) return this.p.loaded;
        this.reset();
        if (!this.can()) return Promise.resolve();
        const p = this.p = { dir: app.dirHandle, root: null, text: '', saved: '', file: false, at: 0, stamp: null, ready: false, chain: Promise.resolve(), error: null };
        p.loaded = (async () => {
            if (this._last) await this._last; // the last project's last words: it may be this one
            const got = await this.fetch(p);
            if (got) this.took(p, got);
        })().catch((e) => {
            // Not taken for "no notes": nothing's written until they're read
            console.warn('Notes:', e);
            p.unread = true;
            p.error = this.UNREAD;
        }).then(() => { p.ready = true; if (this.p === p) this.sync(true); });
        this.sync(true);
        return p.loaded;
    },

    UNREAD: 'this project\'s notes couldn\'t be read just now. They\'re safe, and it tries again as you type',

    // The project's notes as they're kept, wherever that is (null: none)
    async fetch(p) {
        if (!p.root && this.app.dirHandle === p.dir) {
            const root = await FolderCache.root(this.app, false);
            if (!root && FolderCache._rootFailed) throw FolderCache._rootFailed;
            p.root = root;
        }
        if (!p.root && this.app.dirHandle !== p.dir) throw new Error('another project is open');
        const set = p.root && await this.read(p.root, this.SET);
        try { p.file = !!(set && JSON.parse(set.text).file); } catch (e) { /* in jEditor */ }
        return p.file ? this.read(p.dir, this.NAME) : p.root && this.read(p.root, this.FILE);
    },

    // The project's being left: what's typed is written where it goes
    reset() {
        if (this.p) this._last = this.flush();
        clearTimeout(this._timer);
        this.p = null;
        this.sync(true);
    },

    // Its data's been removed (Clean up, Stored projects): the notes kept in
    // jEditor go with it. A Notes.md in the folder stays, and stays in use
    async clear() {
        const p = this.p;
        if (!p) return;
        clearTimeout(this._timer);
        p.root = null;
        if (p.file) await this.keepSet(p).catch(() => { });
        else Object.assign(p, { text: '', saved: '', at: 0, unread: false, error: null });
        this.sync(true);
    },

    // ---- Reading and writing ----

    async read(dir, name) {
        const got = await FolderCache.readText(dir, name); // (throws if it can't be read)
        if (!got) return null; // not there
        const f = got.file;
        return { text: got.text.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n'), at: f.lastModified, stamp: f.lastModified + ':' + f.size };
    },

    async put(dir, name, text) {
        const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
        await w.write(text);
        await w.close();
    },

    took(p, got) {
        Object.assign(p, { text: got.text, saved: got.text, at: got.at, stamp: got.stamp });
    },

    // The project's data folder, made when there's something to keep. Only
    // while it's the project that's open (FolderCache.root is that one's)
    async rootOf(p) {
        if (!p.root && this.app.dirHandle === p.dir) p.root = await FolderCache.root(this.app, true);
        if (!p.root) throw new Error('there\'s nowhere to keep them');
        return p.root;
    },

    async keepSet(p) {
        const root = await this.rootOf(p);
        if (p.file) await this.put(root, this.SET, JSON.stringify({ file: true }));
        else await root.removeEntry(this.SET).catch(() => { });
    },

    typed(text) {
        const p = this.p;
        if (!p || !p.ready) return;
        p.text = text;
        // (its folder found now, so it can still be written once it's left)
        if (!p.root) this.rootOf(p).catch(() => { });
        clearTimeout(this._timer);
        this._timer = setTimeout(() => this.save(p), this.SAVE_MS);
        this.syncDot();
        Modes.holdClose();
    },

    // What's typed, written now → when it has been
    flush() {
        clearTimeout(this._timer);
        return this.p && this.p.ready ? this.save(this.p) : Promise.resolve();
    },

    // One at a time, so an older one can't land last
    save(p) {
        p.chain = p.chain.then(() => this.write(p)).then(() => { p.error = null; }, (e) => {
            console.warn('Saving the notes failed:', e);
            p.error = (e && e.message) || String(e);
        }).then(() => {
            if (this.p === p) this.syncFoot();
            Modes.holdClose();
        });
        return p.chain;
    },

    async write(p) {
        if (p.unread) {
            // Not read yet: read now, and what's typed goes under it
            let got;
            try { got = await this.fetch(p); } catch (e) { throw new Error(this.UNREAD); }
            p.unread = false;
            if (got) {
                const typed = p.text;
                this.took(p, got);
                if (typed.trim()) p.text = this.both(got.text, typed);
            }
            if (this.p === p) this.sync(true);
        }
        if (p.text === p.saved) return;
        if (p.file) {
            const now = await this.read(p.dir, this.NAME);
            // Changed there since, and here too
            if (now && now.stamp !== p.stamp && now.text !== p.saved && now.text !== p.text) await this.settle(p, now);
            const text = p.text;
            if (!now || now.text !== text) await this.put(p.dir, this.NAME, text);
            const then = await this.read(p.dir, this.NAME);
            Object.assign(p, { saved: text, at: Date.now(), stamp: then && then.stamp });
        } else {
            const root = await this.rootOf(p), text = p.text;
            if (text) await this.put(root, this.FILE, text);
            else await root.removeEntry(this.FILE).catch(() => { });
            Object.assign(p, { saved: text, at: Date.now() });
        }
        this.app._usage = null;
    },

    both(first, then) {
        return [first.trimEnd(), then.trim()].filter(Boolean).join('\n\n') + '\n';
    },

    // Notes.md changed in another app while it was changed here. Closed
    // without an answer, or with the project gone, both are kept
    async settle(p, now) {
        let a = null;
        if (this.p === p) {
            a = await UI.choose({
                title: `${this.NAME} was changed in another app`,
                message: 'You\'ve changed the notes here too. Keep both puts yours under the ones in the file.',
                ok: 'Use mine', alt: 'Use the file\'s', cancel: 'Keep both'
            });
        }
        if (a === 'ok') return;
        p.text = a === 'alt' ? now.text : this.both(now.text, p.text);
        if (this.p === p) this.sync(true);
    },

    // The file, looked at again: changed only there, it's read again
    look() {
        const p = this.p;
        if (p && p.ready && p.unread) return this.save(p); // (which reads them)
        if (!p || !p.ready || !p.file || p.looking) return Promise.resolve();
        p.looking = true;
        p.chain = p.chain.then(async () => {
            const now = await this.read(p.dir, this.NAME);
            if (this.p !== p || !now || now.stamp === p.stamp) return;
            if (p.text !== p.saved) return this.write(p);
            this.took(p, now);
            this.sync(true);
        }).catch((e) => console.warn('Notes:', e)).then(() => { p.looking = false; });
        return p.chain;
    },

    // Notes from a .jeditor found in the project (folder-cache.js:
    // absorbNested), path: the folder in it that it was in ('' its own)
    async mergeFrom(path, dir) {
        const p = this.p;
        if (!p || !this.panel) return;
        await p.loaded;
        if (p.unread) throw new Error(this.UNREAD);
        const got = await this.read(dir, this.FILE), set = await this.read(dir, this.SET);
        if (this.p !== p) throw new Error('another project is open');
        let file = false;
        try { file = !!(set && JSON.parse(set.text).file); } catch (e) { /* no */ }
        if (path === '' && file && !p.file && !p.text) {
            p.file = true;
            await this.keepSet(p);
            const there = await this.read(p.dir, this.NAME);
            if (there) this.took(p, there);
        } else {
            const text = got ? got.text : '';
            if (!text.trim() || p.text.includes(text.trim())) return this.sync(true);
            p.text = this.both(p.text, path ? `## ${path}\n\n${text}` : text);
            await this.save(p);
            if (p.error) throw new Error(p.error);
        }
        this.sync(true);
    },

    // ---- Kept in jEditor, or as a file ----

    async toFile() {
        const p = this.p;
        if (!p || p.file || !this.canFile() || !this.app.ensureWritable({ files: true })) return;
        await this.flush();
        if (p.unread) return this.app.showToast(`Couldn't save ${this.NAME}: ${this.UNREAD}`, 5000);
        try {
            const there = await this.read(p.dir, this.NAME);
            if (there && there.text.trim() && there.text !== p.text) {
                if (!p.text.trim()) p.text = there.text;
                else {
                    const a = await UI.choose({
                        title: `There's already a ${this.NAME} in the folder`,
                        message: 'Join them puts the notes kept here under the ones in the file.',
                        ok: 'Join them', alt: 'Replace the file'
                    });
                    if (!a || this.p !== p) return;
                    if (a === 'ok') p.text = this.both(there.text, p.text);
                }
            }
            await this.put(p.dir, this.NAME, p.text);
            const now = await this.read(p.dir, this.NAME);
            p.file = true;
            Object.assign(p, { saved: p.text, stamp: now && now.stamp, at: p.at || Date.now() });
            await this.keepSet(p);
            await p.root.removeEntry(this.FILE).catch(() => { });
            this.app.showToast(`The notes are ${this.NAME} in the project's folder now`, 3000, null, null, { type: 'success' });
        } catch (e) {
            // (nothing's lost: they're still in jEditor)
            p.file = false;
            this.app.showToast(`Couldn't save ${this.NAME}: ${e.message}`, 5000);
        }
        if (this.p === p) this.sync(true);
    },

    async toKept() {
        const p = this.p;
        if (!p || !p.file) return;
        await this.look();
        await this.flush();
        const a = await UI.choose({
            title: 'Keep the notes in jEditor?',
            message: `They're kept with the project's other data from now on. ${this.NAME} can stay in the folder as it is, or be removed.`,
            ok: `Keep ${this.NAME}`, alt: `Remove ${this.NAME}`
        });
        if (!a || this.p !== p) return;
        try {
            const root = await this.rootOf(p);
            if (p.text) await this.put(root, this.FILE, p.text);
            p.file = false;
            await this.keepSet(p);
            Object.assign(p, { saved: p.text, stamp: null });
            if (a === 'alt') await p.dir.removeEntry(this.NAME).catch(() => { });
        } catch (e) {
            p.file = true;
            this.app.showToast(`Couldn't keep the notes in jEditor: ${e.message}`, 5000);
        }
        this.sync(true);
    },

    menuItems() {
        const p = this.p, file = !!(p && p.file);
        return [
            ['Where they\'re saved', null],
            ['Keep in jEditor', () => this.toKept(), false, !file],
            ...(this.canFile() ? [['Save as a file in the folder', () => this.toFile(), false, file]] : []),
            ...(file && Host.has('reveal') ? [['—'], [Host.say('Show in {files}'), async () => {
                const at = await FolderCache.native().folderPath(p.dir).catch(() => null);
                if (at) FolderCache.native().reveal(at.replace(/[\\/]+$/, '') + (at.includes('\\') ? '\\' : '/') + this.NAME);
            }]] : [])
        ];
    },

    // ---- The card ----

    isOpen() { return !!this.panel && !this.panel.classList.contains('hidden'); },

    // find: words to show in them (Find anything)
    toggle(open = !this.isOpen(), { find = '' } = {}) {
        if (!this.panel || (open && !this.can())) return;
        const had = this.panel.contains(document.activeElement);
        this.panel.classList.toggle('hidden', !open);
        this.el('main-interface').classList.toggle('notes-open', open);
        const b = this.el('btn-notes');
        b.setAttribute('aria-expanded', String(open));
        clearInterval(this._looks);
        if (open) {
            if (this.app._infoOpen) this.app.toggleInfoPanel(false);
            if (typeof History !== 'undefined' && History.isOpen()) History.toggle(false);
            this._looks = setInterval(() => { if (document.visibilityState === 'visible') this.look(); }, this.LOOK_MS);
            this.look();
            if (find) this.preview = false;
            this.sync(true);
            const go = () => {
                if (!this.isOpen()) return;
                (this.preview ? this.el('notes-view') : this.box).focus({ preventScroll: true });
                const at = find ? this.box.value.toLowerCase().indexOf(find.toLowerCase()) : -1;
                if (at >= 0) this.box.setSelectionRange(at, at + find.length);
            };
            if (this.p && !this.p.ready) this.p.loaded.then(go); else go();
        } else {
            this.flush();
            if (had) b.focus({ preventScroll: true });
        }
        requestAnimationFrame(() => dispatchEvent(new Event('resize')));
    },

    setPreview(on) {
        this.preview = on;
        this.sync(true);
        (on ? this.el('notes-view') : this.box).focus({ preventScroll: true });
    },

    // The button (there with a project open), its dot, and the card.
    // text: the words changed from outside the box
    sync(text = false) {
        if (!this.panel) return;
        this.el('btn-notes').classList.toggle('no-project', !this.can());
        this.syncDot();
        if (!this.can() && this.isOpen()) this.toggle(false);
        const p = this.p, box = this.box;
        box.disabled = !p || !p.ready;
        if (text && p && box.value !== p.text) {
            // (the caret stays where it was, as near as it can)
            const [a, b] = [box.selectionStart, box.selectionEnd], top = box.scrollTop;
            box.value = p.text;
            if (document.activeElement === box) box.setSelectionRange(a, b);
            box.scrollTop = top;
        } else if (!p) box.value = '';
        const view = this.el('notes-view'), eye = this.el('notes-eye');
        box.classList.toggle('hidden', this.preview);
        view.classList.toggle('hidden', !this.preview);
        eye.setAttribute('aria-pressed', String(this.preview));
        eye.title = this.preview ? 'Edit' : 'Preview';
        eye.setAttribute('aria-label', eye.title);
        if (this.preview) view.innerHTML = p && p.text.trim() ? this.html(p.text) : '<p class="notes-none">No notes yet</p>';
        this.syncFoot();
    },

    syncDot() {
        const b = this.el('btn-notes'), on = this.has();
        b.classList.toggle('has-notes', on);
        const words = (this.p && this.p.text.trim().replace(/\s+/g, ' ').slice(0, 80)) || '';
        b.setAttribute('aria-label', on ? 'Notes (this project has some)' : 'Notes');
        b.title = `Notes for this project${Palette.keyOf('view.notes') ? ` (${Palette.keyOf('view.notes')})` : ''}${words ? `: ${words}` : ''}`;
    },

    syncFoot() {
        const p = this.p;
        const at = p && p.at && p.text ? new Date(p.at) : null;
        const day = at && (at.toDateString() === new Date().toDateString() ? 'today' : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
        const foot = this.el('notes-at');
        foot.textContent = p && p.error ? `Not saved: ${p.error}`
            : (at ? `Edited ${day}, ${at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '') + (p && p.file ? `${at ? ' · ' : ''}${this.NAME}` : '');
        foot.classList.toggle('bad', !!(p && p.error));
    },

    // ---- Preview: the Markdown people write in notes ----

    esc(s) { return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }[c])); },

    // Bold, italics, struck out, code and links, in words already escaped.
    // Code and links are set aside first, so nothing inside them is changed
    inline(s) {
        const kept = [];
        const keep = (h) => `\u0000${kept.push(h) - 1}\u0000`;
        const link = (url, words) => keep(`<a href="${url}" target="_blank" rel="noopener noreferrer">${words}</a>`);
        return this.esc(s.replace(/\u0000/g, ''))
            .replace(/`([^`]+)`/g, (m, c) => keep(`<code>${c}</code>`))
            .replace(/\[([^\]]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, (m, words, url) => link(url, words))
            .replace(/https?:\/\/[^\s<]*[^\s<.,;:!?)]/g, (url) => link(url, url))
            .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (m, a, b) => `<strong>${a || b}</strong>`)
            .replace(/(^|[^\w*])\*([^\s*][^*]*?)\*(?!\w)|(^|[^\w_])_([^\s_][^_]*?)_(?!\w)/g, (m, x, a, y, b) => `${x || y || ''}<em>${a || b}</em>`)
            .replace(/~~(.+?)~~/g, '<s>$1</s>')
            .replace(/\u0000(\d+)\u0000/g, (m, i) => kept[+i].replace(/\u0000(\d+)\u0000/g, (n, j) => kept[+j]));
    },

    html(text) {
        const out = [];
        let list = null, para = [], code = null;
        const endPara = () => { if (para.length) out.push(`<p>${para.map(l => this.inline(l)).join('<br>')}</p>`); para = []; };
        const endList = () => { if (list) out.push(`</${list}>`); list = null; };
        for (const line of text.split('\n')) {
            if (code) {
                if (/^\s*```/.test(line)) { out.push(`<pre>${this.esc(code.join('\n'))}</pre>`); code = null; } else code.push(line);
                continue;
            }
            let m;
            if (/^\s*```/.test(line)) { endPara(); endList(); code = []; continue; }
            if (!line.trim()) { endPara(); endList(); continue; }
            if ((m = line.match(/^(#{1,6})\s+(.*?)\s*#*$/))) { endPara(); endList(); const n = Math.min(6, m[1].length + 3); out.push(`<h${n} class="notes-h${Math.min(3, m[1].length)}">${this.inline(m[2])}</h${n}>`); continue; }
            if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { endPara(); endList(); out.push('<hr>'); continue; }
            if ((m = line.match(/^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/))) {
                endPara();
                const kind = m[1] ? 'ul' : 'ol';
                if (list !== kind) { endList(); out.push(kind === 'ol' && m[2] !== '1' ? `<ol start="${+m[2]}">` : `<${kind}>`); list = kind; }
                const t = m[3].match(/^\[([ xX])\]\s+(.*)$/);
                out.push(t ? `<li class="notes-task"><input type="checkbox" disabled${t[1] === ' ' ? '' : ' checked'}> ${this.inline(t[2])}</li>` : `<li>${this.inline(m[3])}</li>`);
                continue;
            }
            endList();
            if ((m = line.match(/^>\s?(.*)$/))) { endPara(); out.push(`<blockquote>${this.inline(m[1])}</blockquote>`); continue; }
            para.push(line);
        }
        endPara();
        endList();
        if (code) out.push(`<pre>${this.esc(code.join('\n'))}</pre>`);
        return out.join('');
    }
};
