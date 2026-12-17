// Windows (the Windows app): a project in each, side by side.
//
// New window (Ctrl+Shift+N, or Ctrl+click a project in the sidebar) opens
// another jEditor window; Split puts this one and another side by side.
// Photos dragged from one window onto a folder in the other (or the photos
// there) move into it, or are copied with Ctrl; M lists the other windows'
// folders too. The app moves the files; Ctrl+Z puts them back. Each window
// tells the app what it shows, for the others' Move to.

const Windows = {
    TYPE: 'application/x-jeditor-paths', // photos dragged out of a window: their paths
    others: [],

    native() { return FolderCache.native(); },

    init(app) {
        this.app = app;
        if (!Host.has('windows')) return;
        // Another window moved photos in or out: look again
        addEventListener('jeditor-files', () => { if (app.dirHandle) Watch.request({ full: true }); });
        document.addEventListener('keydown', (e) => {
            if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
                e.preventDefault();
                this.newWindow();
            }
        });
        this.initDrop();
        this.initNativeDrag();
    },

    newWindow(path) {
        return this.native().newWindow(path || null).catch(e => this.app.showToast('Couldn\'t open a window: ' + e.message, 4000));
    },

    split() {
        return this.native().split().catch(e => this.app.showToast('Couldn\'t split: ' + e.message, 4000));
    },

    // ---- What this window shows, for the others ----

    publish() {
        if (!Host.has('windows')) return;
        clearTimeout(this._publish);
        this._publish = setTimeout(async () => {
            const app = this.app;
            // A read-only one (the Photos library) isn't somewhere to move photos to
            const path = app.dirHandle && !app.fixedFiles ? await FolderCache.orderPath(app).catch(() => null) : null;
            this.native().setState({
                name: app.dirHandle ? app.dirHandle.name : null,
                path,
                folders: path ? Folders.ordered() : []
            });
        }, 300);
    },

    async refreshOthers() {
        try { this.others = await this.native().windows(); } catch (e) { this.others = []; }
        return this.others;
    },

    // ---- Paths ----

    root() {
        const app = this.app;
        return FolderCache._pathFor === app.dirHandle ? FolderCache._path : null;
    },

    join(root, rel) {
        // A drive's top folder keeps its backslash (E:\, not E:). Joined as
        // the app's paths are: "\" on Windows, "/" on a Mac
        if (!rel) return String(root);
        const sep = String(root).includes('\\') ? '\\' : '/';
        return String(root).replace(/[\\/]$/, '') + sep + rel.split('/').join(sep);
    },

    pathOf(file) {
        const root = this.root();
        return root ? this.join(root, file.relPath || file.name) : null;
    },

    // Folders.dragStart: the dragged photos' paths go with them, for a drop
    // in another window
    addDragData(e, files) {
        if (!Host.has('windows')) return;
        const paths = files.map(f => this.pathOf(f)).filter(Boolean);
        if (paths.length) e.dataTransfer.setData(this.TYPE, JSON.stringify(paths));
    },

    // ---- Photos from another window ----

    foreign(e) {
        if (Folders.dragging || !this.app.dirHandle || this.app.fixedFiles || !e.dataTransfer) return false;
        const types = [...e.dataTransfer.types];
        return types.includes(this.TYPE) || (!!this.nativeDrag && types.includes('Files'));
    },

    // Photos another window handed to the app as files (Folders.dragOut):
    // the app tells every window their paths, so a drop here takes them as
    // photos, as a drag between windows always has. { paths, names, at }
    nativeDrag: null,

    // The files dropped are those photos (by name: a drop doesn't tell its
    // paths at once), from a drag started not long ago
    nativeOurs(e) {
        const n = this.nativeDrag;
        if (!n || !e.dataTransfer) return false;
        const names = [...(e.dataTransfer.files || [])].map(f => f.name);
        return Date.now() - n.at < 10 * 60000 && names.length === n.names.length && names.every((x, i) => x === n.names[i]);
    },

    initNativeDrag() {
        const base = (p) => String(p).split(/[\\/]/).pop();
        addEventListener('jeditor-photo-drag', (e) => {
            const paths = (e.detail && e.detail.paths) || [];
            this.nativeDrag = paths.length ? { paths, names: paths.map(base), at: Date.now() } : null;
        });
        const clear = () => { this.nativeDrag = null; };
        addEventListener('jeditor-photo-drag-end', clear);
        // (the Mac and Linux apps don't say when it's over: the pointer here
        // again with no button held, or this window chosen, is after it)
        addEventListener('pointermove', (e) => { if (this.nativeDrag && !(e.buttons & 1)) clear(); }, true);
        addEventListener('pointerdown', clear, true);
        addEventListener('focus', clear, true);
    },

    // A folder row or folder tile → its folder; elsewhere in the grid → the
    // folder being shown
    target(e) {
        const t = e.target.closest && e.target.closest('[data-folder-path]');
        if (t) return { el: t, folder: t.dataset.folderPath };
        if (e.target.closest && e.target.closest('#grid-view')) return { el: null, folder: Folders.scope === null ? '' : Folders.scope };
        return null;
    },

    initDrop() {
        document.addEventListener('dragover', (e) => {
            if (!this.foreign(e)) return;
            const t = this.target(e);
            const copy = e.ctrlKey || e.altKey;
            Folders.setDropTarget(t && t.el, copy);
            e.preventDefault();
            // (a drag handed to the app allows copying only: moved or not is ours to say)
            const handed = !![...e.dataTransfer.types].includes('Files');
            e.dataTransfer.dropEffect = t ? (copy || handed ? 'copy' : 'move') : 'none';
        }, true);
        document.addEventListener('drop', (e) => {
            if (!this.foreign(e)) return;
            let paths = [];
            if ([...e.dataTransfer.types].includes(this.TYPE)) {
                try { paths = JSON.parse(e.dataTransfer.getData(this.TYPE) || '[]'); } catch (err) { /* not ours */ }
            } else if (this.nativeOurs(e)) {
                paths = this.nativeDrag.paths;
            } else {
                // Files from somewhere else after all: the page's, as any others
                this.nativeDrag = null;
                Folders.setDropTarget(null);
                return;
            }
            this.nativeDrag = null;
            e.preventDefault();
            e.stopPropagation();
            Folders.setDropTarget(null);
            const t = this.target(e);
            if (t && paths.length) this.receive(paths, t.folder, e.ctrlKey || e.altKey);
        }, true);
        document.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget && !Folders.dragging) Folders.setDropTarget(null);
        });
    },

    // Photos (paths, in another project) into a folder of this one
    async receive(paths, folder, copy) {
        const app = this.app;
        const root = await FolderCache.orderPath(app).catch(() => null);
        if (!root) {
            app.showToast('jEditor can\'t tell where this project is on disk', 4000);
            return;
        }
        return this.send(paths, root, folder, copy, app.dirHandle.name);
    },

    // Photos (paths) into a folder of a project (its path), from either side
    async send(paths, root, folder, copy, projectName) {
        const app = this.app;
        const dest = this.join(root, folder);
        // (those already in that folder: left where they are, never a copy
        // of a photo beside itself; none left, nothing happens or is said)
        const key = (p) => String(p).replace(/[\\/]+$/, '').toLowerCase().replace(/\//g, '\\');
        const dir = (p) => String(p).replace(/[\\/][^\\/]*$/, '');
        paths = paths.filter(p => key(dir(p)) !== key(dest));
        if (!paths.length) return [];
        let items;
        try {
            items = await this.native().transfer(paths, dest, copy);
        } catch (e) {
            app.showToast(`Couldn't ${copy ? 'copy' : 'move'} them: ${e.message}`, 5000);
            return;
        }
        const done = items.filter(i => i.to);
        const failed = items.filter(i => !i.to);
        const where = folder ? `${projectName} / ${folder.split('/').join(' / ')}` : projectName;
        if (done.length) app.pushUndo({ type: 'transfer', items: done.map(i => ({ from: i.from, to: i.to })), copy, where });
        if (done.length) {
            app.showToast(`${copy ? 'Copied' : 'Moved'} ${done.length} photo${done.length === 1 ? '' : 's'} into ${where} — Ctrl+Z undoes it`, 4000, null, null, { type: 'success', kind: 'move' });
        }
        if (failed.length) {
            app.showToast(`${failed.length} couldn't be ${copy ? 'copied' : 'moved'}: ${failed[0].error}`, 5000);
        }
        if (app.dirHandle) Watch.request({ full: true });
        return items;
    },

    // Redo: moved or copied again from where they are, into the folder
    // they went to (a free name there if theirs is taken now)
    async again(entry) {
        const byDir = new Map();
        for (const it of entry.items) {
            const dir = String(it.to).replace(/[\\/][^\\/]*$/, '');
            if (!byDir.has(dir)) byDir.set(dir, []);
            byDir.get(dir).push(it.from);
        }
        for (const [dir, paths] of byDir) {
            const items = await this.send(paths, dir, '', entry.copy, entry.where);
            if (!items) throw new Error('they couldn\'t be ' + (entry.copy ? 'copied' : 'moved') + ' again');
        }
    },

    async undo(entry) {
        const errors = await this.native().undoTransfer(entry.items, entry.copy);
        const failed = errors.filter(Boolean);
        if (this.app.dirHandle) Watch.request({ full: true });
        if (failed.length) this.app.showToast(`Couldn't undo ${failed.length}: ${failed[0]}`, 5000);
        else this.app.showToast(`Undid ${entry.copy ? 'copying' : 'moving'} ${entry.items.length} photo${entry.items.length === 1 ? '' : 's'}`, 3000, null, null, { kind: 'undo' });
    }
};
