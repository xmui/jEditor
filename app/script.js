const app = {
    dirHandle: null,
    files: [], // Array of { name, handle, size, lastModified, rotation }
    currentFile: null, // The file object currently displayed — files are identified by object, never by index
    viewMode: 'single', // 'single' or 'grid'
    selection: new Set(), // Set of file objects
    readOnlyMode: false, // When true, saving is disabled (legacy drag-drop)
    // An album of the Mac's Photos library is open (bridge.js: photosAlbum)
    get library() { return !!(this.dirHandle && typeof this.dirHandle.photosLibrary === 'string'); },
    // Its photos can be edited, but none added, moved, renamed or removed:
    // read-only, or the Photos library (that's for Photos)
    get fixedFiles() { return this.readOnlyMode || this.library; },
    cropState: { // True while the Crop & Straighten editor, or Adjust, owns the screen (crop.js, adjust.js)
        active: false,
        tool: null // 'adjust' while it's Adjust
    },
    zoom: 1, // Zoom level
    panX: 0, // Pan offset X
    panY: 0, // Pan offset Y
    isPanning: false, // Is user dragging to pan
    panStartX: 0,
    panStartY: 0,
    sortMode: 'name_asc', // Default sort mode


    elements: {
        dropZone: document.getElementById('drop-zone'),
        mainInterface: document.getElementById('main-interface'),
        imageContainer: document.getElementById('image-container'),
        gridView: document.getElementById('grid-view'),
        currentImage: document.getElementById('current-image'),
        fileName: document.getElementById('file-name-text'),
        fileNameBtn: document.getElementById('file-name'),
        fileCount: document.getElementById('file-count'),
        thumbnailStrip: document.getElementById('thumbnail-strip'),
        loading: document.getElementById('loading-indicator'),
        selectionBar: document.getElementById('selection-bar'),
        selectionCount: document.getElementById('selection-count'),
        btnToggleView: document.getElementById('btn-toggle-view'),
        btnCrop: document.getElementById('btn-crop'),
        btnInfo: document.getElementById('btn-info'),
        btnMore: document.getElementById('btn-more'),
        btnFullscreen: document.getElementById('btn-fullscreen'),
        btnCustomize: document.getElementById('btn-customize'),
        headerControls: document.getElementById('header-controls'),
        customizePanel: document.getElementById('settings-panel'),
        customizeList: document.getElementById('customize-list'),
        stripResize: document.getElementById('strip-resize'),
        taskList: document.getElementById('task-list'),
        infoPanel: document.getElementById('info-panel'),
        infoList: document.getElementById('info-list'),
        loadingText: document.getElementById('loading-text'),
        gridControls: document.getElementById('grid-controls'),
        gridSizeSlider: document.getElementById('grid-size-slider'),
        sortModeSelect: document.getElementById('sort-mode'),
        btnToggleStrip: document.getElementById('btn-toggle-strip')
    },

    init() {
        // Debug
        this.log('App Initializing... v' + (typeof APP_VERSION !== 'undefined' ? APP_VERSION : 'dev'));

        // What the app around jEditor can't do is hidden, and the page gets
        // this system's words (host.js). In an app: wording for how it keeps
        // things (storage on the computer rather than .jeditor)
        Host.apply();
        if (FolderCache.native()) {
            document.documentElement.classList.add('native');
            document.querySelectorAll('[data-native-text]').forEach(el => { el.textContent = el.dataset.nativeText; });
            document.querySelectorAll('[data-native-title]').forEach(el => { el.title = el.dataset.nativeTitle; });
        }

        // Show the version on the start screen
        this.checkForUpdateNotice();
        const title = document.getElementById('app-title');
        if (title && typeof APP_VERSION !== 'undefined') {
            // "jEditor 1.2.3": the version, quiet, beside Settings (the
            // name is the brand's, so it's there only to be read out)
            title.textContent = '';
            const name = document.createElement('span');
            name.className = 'sr-only';
            name.textContent = 'jEditor ';
            title.appendChild(name);
            const v = document.createElement('span');
            v.className = 'app-version';
            // A beta says which: "1.42.0 beta 3"
            v.textContent = Updates.label(typeof APP_BUILD !== 'undefined' ? APP_BUILD : 'v' + APP_VERSION);
            title.appendChild(v);
            document.title = 'jEditor ' + APP_VERSION; // the window's title bar
            document.getElementById('btn-whatsnew-start').textContent = `What's new in ${APP_VERSION}`;
        }
        // Which jEditor this is, and on the web the app for this computer
        Start.init();

        // Drag and Drop
        ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
            document.body.addEventListener(eventName, e => {
                e.preventDefault();
                e.stopPropagation();
            }, false);
        });

        // Files from outside only: not photos onto a folder, a toolbar
        // control being reordered in Settings, or text
        const fromOutside = (e) => !Folders.dragging && !this._dragKey &&
            !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
        document.body.addEventListener('dragenter', (e) => {
            // (not photos another window handed to the app: windows.js takes those)
            if (!fromOutside(e) || (typeof Windows !== 'undefined' && Windows.nativeDrag)) return;
            document.body.classList.add('drag-over');
            this.log('Drag Enter');
        });
        document.body.addEventListener('dragleave', (e) => {
            if (!e.relatedTarget) {
                document.body.classList.remove('drag-over');
                this.log('Drag Leave');
            }
        });
        document.body.addEventListener('drop', (e) => {
            document.body.classList.remove('drag-over');
            if (!fromOutside(e)) return;
            this.log('Drop Event Fired!');
            this.handleDrop(e);
        });

        // Controls
        document.getElementById('btn-prev').addEventListener('click', () => this.navigate(-1));
        document.getElementById('btn-next').addEventListener('click', () => this.navigate(1));
        document.getElementById('btn-rotate-left').addEventListener('click', () => this.rotateCurrent(-90));
        document.getElementById('btn-rotate-right').addEventListener('click', () => this.rotateCurrent(90));

        // View Toggle
        this.elements.btnToggleView.addEventListener('click', () => this.toggleView());
        this.elements.btnToggleStrip.addEventListener('click', () => this.toggleThumbnailStrip());

        // Bulk Controls
        document.getElementById('btn-rotate-left-bulk').addEventListener('click', () => this.rotateBulk(-90));
        document.getElementById('btn-rotate-right-bulk').addEventListener('click', () => this.rotateBulk(90));
        document.getElementById('btn-auto-crop').addEventListener('click', () => this.batchAutoCrop([...this.selection]));
        document.getElementById('btn-move-to').addEventListener('click', (e) => Folders.openPicker([...this.selection], e.shiftKey ? 'copy' : 'move'));
        document.getElementById('btn-batch-rename').addEventListener('click', () => this.batchRename([...this.selection]));
        document.getElementById('btn-sync').addEventListener('click', () => this.syncAdjust());
        // ⋯ on the selection bar: the less-used actions
        document.getElementById('btn-export').addEventListener('click', (e) => {
            e.stopPropagation();
            const r = e.currentTarget.getBoundingClientRect();
            this.openContextMenu(this.selectionMoreItems(), r.left, r.top - 8, { above: true });
        });
        document.getElementById('btn-trash').addEventListener('click', () => this.moveToTrash([...this.selection]));
        document.getElementById('btn-sel-export').addEventListener('click', () => Export.open({ files: [...this.selection] }));
        document.getElementById('btn-clear-selection').addEventListener('click', () => this.clearSelection());
        document.getElementById('btn-refresh').addEventListener('click', () => this.refreshFolder());
        this.elements.headerControls.addEventListener('contextmenu', (e) => this.pillMenu(e));

        // Crop Controls
        if (this.elements.btnCrop) this.elements.btnCrop.addEventListener('click', () => this.enterCrop());
        document.getElementById('btn-adjust').addEventListener('click', () => this.enterAdjust());
        document.getElementById('btn-paint').addEventListener('click', () => this.enterPaint());
        // Adjust is an experiment for now (experiments.js): its button and
        // menus show when it's on
        addEventListener('jeditor-experiments', () => this.applyExperiments());

        // File Info
        if (this.elements.btnInfo) this.elements.btnInfo.addEventListener('click', () => this.toggleInfoPanel());

        // Keyboard
        this.bindKeyboard();
        this.releaseClickedButtons();

        // Zoom
        this.elements.imageContainer.addEventListener('wheel', (e) => this.handleZoom(e));
        this.elements.imageContainer.addEventListener('dblclick', (e) => this.handleDoubleClickZoom(e));

        // Pan/Drag
        this.elements.imageContainer.addEventListener('mousedown', (e) => this.handlePanStart(e));
        document.addEventListener('mousemove', (e) => this.handlePanMove(e));
        document.addEventListener('mouseup', () => this.handlePanEnd());

        // Film strip: the wheel's up and down scroll it along. A sideways
        // trackpad swipe scrolls it itself (with its momentum); a mouse's
        // notches glide on a Mac (wheel.js)
        this.elements.thumbnailStrip.addEventListener('wheel', (e) => {
            const strip = this.elements.thumbnailStrip;
            if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
            e.preventDefault();
            const d = Wheel.pixels(e, strip);
            if (Host.mac() && Wheel.kind(e) === 'mouse') Wheel.glide(strip, 'x', d.y);
            else strip.scrollLeft += d.y;
        }, { passive: false });
        Wheel.install();

        // Thumbnail Fit Toggle
        document.getElementById('btn-toggle-fit').addEventListener('click', () => this.toggleThumbnailFit());

        // Browse Folder Button (uses modern File System Access API for write support)
        // The Open a folder card (open-card.js); straight to the picker where there's no card
        document.getElementById('btn-browse-folder').addEventListener('click', () => OpenCard.available() ? FirstOpen.before(() => OpenCard.open()) : this.browseFolder());

        // Grid Size Slider
        this.elements.gridSizeSlider.addEventListener('input', (e) => this.setGridSize(parseInt(e.target.value, 10)));
        // Its icons are buttons: a step smaller or bigger, as a notch of Ctrl+wheel
        for (const [id, by] of [['btn-grid-smaller', -20], ['btn-grid-bigger', 20]]) {
            const btn = document.getElementById(id);
            if (btn) btn.addEventListener('click', () => {
                const slider = this.elements.gridSizeSlider;
                const next = Math.max(80, Math.min(400, parseInt(slider.value, 10) + by));
                slider.value = next;
                this.setGridSize(next);
            });
        }
        // Off-screen tiles stand in at the real tile size (see syncGridTile)
        // (and a huge folder's grid builds the tiles the new size needs)
        // Narrower or wider (the window, the folder list): other columns,
        // and the photo the view was on stays where it was on screen
        // (the content box: the folder list makes room with padding)
        if (typeof ResizeObserver === 'function') new ResizeObserver((entries) => {
            const w = entries[entries.length - 1].contentRect.width;
            const place = w && this._gridW && w !== this._gridW ? this._gridPlace : null;
            this._gridW = w;
            this.syncGridTile();
            this.updateGridWindow({ force: true });
            if (place) this.restoreGridPlace(place);
            this.rememberGridPlace();
        }).observe(this.elements.gridView);
        this.elements.gridView.addEventListener('scroll', () => {
            this.updateGridWindow();
            clearTimeout(this._gridPlaceTimer);
            this._gridPlaceTimer = setTimeout(() => this.rememberGridPlace(), 120);
        }, { passive: true });
        this.elements.gridView.addEventListener('click', () => this.rememberGridPlace());
        // (load doesn't bubble, but the grid sees it on its way down)
        this.elements.gridView.addEventListener('load', (e) => { if (e.target._file) this.fitTile(e.target); }, true);
        this.elements.thumbnailStrip.addEventListener('load', (e) => this.fitStripItem(e.target), true);
        this.elements.thumbnailStrip.addEventListener('scroll', () => this.updateStripWindow(), { passive: true });
        if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
            const held = this.stripHeld();
            this.updateStripWindow({ force: true });
            if (held) this.centerStrip();
        }).observe(this.elements.thumbnailStrip);

        // Sort Control (persisted; capture-date sort loads EXIF dates first)
        this.elements.sortModeSelect.addEventListener('change', async (e) => {
            this.sortMode = e.target.value;
            try { localStorage.setItem('jeditor.sortMode', this.sortMode); } catch (err) { /* private mode */ }
            if (this.sortMode.startsWith('taken')) await this.ensureDatesTaken();
            this.sortFiles();
        });
        try {
            const saved = localStorage.getItem('jeditor.sortMode');
            if (saved && this.elements.sortModeSelect.querySelector(`option[value="${saved}"]`)) {
                this.sortMode = saved;
                this.elements.sortModeSelect.value = saved;
            }
        } catch (err) { /* private mode */ }

        // Click the file name to rename
        this.elements.fileNameBtn.addEventListener('click', () => this.promptRename(this.currentFile, 'pill'));

        // Ctrl+wheel zooms the grid: a notch a step; a trackpad's pinch (a
        // stream of small Ctrl+wheel events) by as much as the fingers move,
        // once a frame
        this.elements.gridView.addEventListener('wheel', (e) => {
            if (!e.ctrlKey) return;
            e.preventDefault();
            const slider = this.elements.gridSizeSlider;
            const now = this._gridPinch != null ? this._gridPinch : parseInt(slider.value, 10);
            const dy = Wheel.pixels(e).y;
            const notch = e.deltaMode !== 0 || Math.abs(dy) >= 50;
            const next = Math.max(80, Math.min(400, notch ? now - Math.sign(dy) * 20 : now * Math.exp(-dy * 0.01)));
            if (notch && this._gridPinch == null) {
                slider.value = next;
                this.setGridSize(next);
                return;
            }
            this._gridPinch = next;
            if (this._gridPinchRaf) return;
            this._gridPinchRaf = requestAnimationFrame(() => {
                this._gridPinchRaf = 0;
                const px = Math.round(this._gridPinch);
                this._gridPinch = null;
                if (px === parseInt(slider.value, 10)) return;
                slider.value = px;
                this.setGridSize(px);
            });
        }, { passive: false });

        Folders.init(this);
        Recents.init(this);
        AdjustSync.init(this);
        Stored.init(this);
        FolderMove.init(this);
        AppReset.init(this);
        SortKeys.init(this);
        OpenCard.init(this);
        Palette.init(this); // Find anything, Ctrl+K
        FirstOpen.init(this);
        CropLog.init(this);
        Updates.init(this);
        Experiments.init(this);
        Scan.init(this);
        Camera.init(this);
        DevDock.init(this);
        Places.init(this);
        Windows.init(this);
        Picked.init(this);
        Permissions.init(this);
        Flags.init(this);
        Edits.init(this);
        MetaEditor.init(this);
        // An edit saved back into the Photos library (bridge.js): said once,
        // quietly, however many photos a step saved
        window.addEventListener('jeditor-photos-saved', () => {
            this._photosSaved = (this._photosSaved || 0) + 1;
            clearTimeout(this._photosSavedT);
            this._photosSavedT = setTimeout(() => {
                const n = this._photosSaved;
                this._photosSaved = 0;
                this.showToast(n === 1 ? 'Saved to Photos' : `Saved ${n.toLocaleString()} photos to Photos`, 1600, 'photos-saved');
            }, 400);
        });
        Unsaved.init(this);
        Paint.init(this);
        Import.init(this);
        Disc.init(this);
        Export.init(this);
        Convert.init(this);
        Blank.init(this);
        Modes.init(this);
        Start.home(this);
        Themes.init(this);
        Fit.init();
        History.init(this);
        Notes.init(this);
        MenuBar.init(this);
        Tour.init();
        Watch.init(this);
        this.initContextMenu();
        this.initPasteImage();
        this.initRubberBand();
        this.initShortcutsPanel();

        // Any pointer interaction stops a running slideshow, but for its
        // own control
        document.addEventListener('pointerdown', (e) => {
            if (!(e.target.closest && e.target.closest('#slide-ctl'))) this.stopSlideshow();
        });

        // Header pill: More expander, fullscreen, settings
        this.elements.btnMore.addEventListener('click', () => {
            // Opened, it keeps its width: the rest go on rows underneath (style.css)
            const hc = this.elements.headerControls;
            if (!hc.classList.contains('expanded')) {
                if (typeof Fit !== 'undefined') Fit.run();
                const zoom = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui-scale')) || 1;
                hc.style.setProperty('--hc-w', `${hc.getBoundingClientRect().width / zoom}px`);
            }
            const open = this.elements.headerControls.classList.toggle('expanded');
            this.elements.btnMore.setAttribute('aria-expanded', String(open));
        });
        this.elements.btnFullscreen.addEventListener('click', () => this.toggleFullscreen());
        // Full screen, however it came (F, the Mac's green button): the
        // photo and its pills only (syncFullscreen)
        document.addEventListener('fullscreenchange', () => this.syncFullscreen());
        new MutationObserver(() => this.syncFullscreen()).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        this.elements.btnCustomize.addEventListener('click', () => this.toggleCustomizePanel());
        // The same gear in Adjust's and Paint's pill, before their ⋯
        for (const id of ['adj-settings', 'paint-settings']) {
            const b = document.getElementById(id);
            if (b) b.addEventListener('click', () => this.toggleCustomizePanel());
        }
        document.getElementById('btn-shortcuts').addEventListener('click', () => this.toggleShortcutsPanel());
        document.getElementById('btn-whatsnew').addEventListener('click', () => this.openWhatsNew());
        document.getElementById('btn-whatsnew-start').addEventListener('click', () => this.openWhatsNew());
        document.getElementById('btn-shortcuts-start').addEventListener('click', () => this.toggleShortcutsPanel(true));
        document.getElementById('whatsnew-close').addEventListener('click', () => this.toggleWhatsNew(false));
        document.getElementById('whatsnew-panel').addEventListener('mousedown', (e) => {
            if (e.target === e.currentTarget) this.toggleWhatsNew(false);
        });
        document.getElementById('btn-dupes').addEventListener('click', () => this.openDupes());
        document.getElementById('btn-convert').addEventListener('click', () => this.keyHandlers()['app.convert']());
        this.initSettings();

        this.initStripResize();
        this.initSidebarResize();
        this.initControlsAutoHide();

        // Apply saved layout (order, hidden buttons, orientation, scale,
        // strip height, thumbnail fit)
        this.loadUiPrefs();
        this.applyUiPrefs();
        this.applyBackdrop();
        addEventListener('jeditor-backdrop', (e) => this.setBackdropState(e.detail));
    },

    async verifyPermission(fileHandle, readWrite) {
        const options = {};
        if (readWrite) {
            options.mode = 'readwrite';
        }
        // A handle that can't be asked (WebKit's own) has the access it has
        if (typeof fileHandle.queryPermission !== 'function') return true;
        // Check if permission was already granted. If so, return true.
        if ((await fileHandle.queryPermission(options)) === 'granted') {
            return true;
        }
        // Request permission. If the user grants permission, return true.
        if ((await fileHandle.requestPermission(options)) === 'granted') {
            return true;
        }
        // The user didn't grant permission, so return false.
        return false;
    },

    async browseFolder() {
        try {
            // Check for File System Access API support
            if (!window.showDirectoryPicker) {
                // Safari and Firefox: photos, picked (picked.js)
                if (Picked.available()) Picked.choose();
                else this.showToast('Your browser does not support folder selection.');
                return;
            }

            this.log('Opening folder picker...');
            const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });

            this.log(`Folder selected: ${dirHandle.name}`);
            await this.openDirectory(dirHandle);
        } catch (err) {
            if (err.name === 'AbortError') this._afterOpen = null;
            if (err.name === 'AbortError') {
                // User canceled the picker
                this.log('Folder selection canceled');
                return;
            }
            console.error('Browse folder error:', err);
            UI.alert({ title: 'Couldn\'t open the folder', message: err.message });
        }
    },

    // A folder with projects inside it (Recents.inside): asked which to
    // open. → true to go on opening it (as one project, taking them in)
    async offerInside(dirHandle) {
        let inner = [];
        try {
            inner = await Recents.within_(Recents.inside(dirHandle), Recents.CONTAINING_MS, []);
        } catch (e) {
            this.reportOpenProblem('looking for projects inside it', e);
        }
        if (!inner.length) return true;
        this.endTask('scan'); // (a question, not a scan, while it's asked)
        const answer = await Recents.offerInside(dirHandle, inner);
        if (answer !== 'whole') return false;
        this._takeIn = { dir: dirHandle, inner };
        return true;
    },

    // Open a folder with read/write access: from the picker, or a recent
    // order. A folder inside an order opened before can open as part of
    // that order instead (scope: the folder to show, see Recents.offerOrder).
    // library: an album of the Mac's Photos library (bridge.js: photosAlbum),
    // read-only for now, never in Recent and not watched for changes.
    async openDirectory(dirHandle, { scope = null, library = false } = {}) {
        // jEditor's own folders (.jeditor, the cache) are never a project
        if (!library && await FolderCache.refuseData(this, dirHandle)) return;
        if (scope === null && !library) {
            let order = null;
            try {
                this._openStarted = performance.now();
                this.openStep(this._openGen, `${dirHandle && dirHandle.name}: is it inside a project opened before?`);
                order = await Recents.offerOrder(dirHandle);
            } catch (e) {
                // (never a reason not to open the folder itself)
                this.reportOpenProblem('offering the whole project', e);
            }
            if (order === 'cancel') return; // (nothing changed yet: what was open stays)
            if (order) return this.openDirectory(order.handle, { scope: order.path });
            // Projects inside it: one of them, or one project for all
            if (!(await this.offerInside(dirHandle))) return;
        }
        this._openScope = scope;
        // A newer open (or drop) supersedes this one: it stops where it is
        const gen = this._openGen = (this._openGen || 0) + 1;
        this.isLoading = true;
        if (scope !== null || library || !this._openStarted) this._openStarted = performance.now();
        try {
            // Flags changed just now are written to the project being left
            // (their save is on a timer, which would otherwise run here)
            if (this.dirHandle) { try { await Flags.save(); } catch (e) { /* best-effort */ } }
            if (gen !== this._openGen) return;
            // Reset state
            this.cleanupURLs();
            this.files = [];
            this.dirHandle = dirHandle;
            this.readOnlyMode = false; // Modern API supports writing; the Photos library's photos are edited in place (bridge.js: photosAlbum)

            this.beginTask('scan', 'Scanning folder…');
            this.elements.dropZone.classList.add('hidden');

            this.openStep(gen, `listing ${dirHandle.name}`);
            if (!(await this.scanDirectory(dirHandle, { ask: true }))) {
                this.openStep(gen, 'not opened (asked, or nothing to open)');
                return this.openCancelled(gen);
            }
            if (gen !== this._openGen) return;

            this.openStep(gen, `${this.files.length} photos listed; showing them`);
            const t = performance.now();
            await this.finalizeLoad();
            this.openStep(gen, 'open');
            this._openStarted = null;
            this.openTimes.finalize = Math.round(performance.now() - t);
            this.log(`Opened ${this.files.length} photos: listing ${this.openTimes.list} ms, sizes and dates ${this.openTimes.stat} ms, showing ${this.openTimes.finalize} ms`);
        } catch (err) {
            if (gen !== this._openGen) return;
            this.isLoading = false;
            this.reportOpenProblem('opening the folder', err);
            UI.alert({ title: 'Couldn\'t open the folder', message: err.message });
            this.elements.dropZone.classList.remove('hidden');
            this.endTask('scan');
        }
    },

    // Each step of an open, with how long it's been, in the debug log and
    // the desktop apps' log: an open that stops on someone's own PC shows
    // where (the owner's log, 22 November, had "Opening" and nothing after)
    openStep(gen, step) {
        if (gen !== this._openGen) return;
        const ms = Math.round(performance.now() - (this._openStarted || performance.now()));
        const line = `Open: ${step} (${ms} ms)`;
        this.log(line);
        try {
            const n = typeof FolderCache !== 'undefined' && FolderCache.native();
            if (n && typeof n.log === 'function') n.log('info', line);
        } catch (e) { /* the debug log has it */ }
    },

    // What went wrong opening a folder: the console, and the desktop apps'
    // log (their bridge.js writes what reportError raises), so an open that
    // fails on someone's own PC can be traced from their log
    reportOpenProblem(step, err) {
        console.error(`Open folder error (${step}):`, err);
        try {
            const e = err instanceof Error ? err : new Error(String(err));
            if (typeof reportError === 'function') reportError(Object.assign(new Error(`Open folder (${step}): ${e.message}`), { stack: e.stack }));
        } catch (e) { /* the console has it */ }
    },

    log(msg) {
        const d = new Date();
        const time = d.toLocaleTimeString() + '.' + d.getMilliseconds();
        const line = `[${time}] ${msg}`;
        // console.log(line); // console.log is fast, we can keep it
        const el = document.getElementById('debug-log');
        if (el) {
            const div = document.createElement('div');
            div.textContent = line;
            el.appendChild(div);

            // Performance: Limit to 100 lines
            if (el.childElementCount > 100) {
                el.removeChild(el.firstChild);
            }

            // Auto scroll
            el.parentElement.scrollTop = el.parentElement.scrollHeight;
        }
    },

    // ---- UI preferences and Settings ----
    //
    // Every header control can be shown in the pill, tucked into the "More"
    // section, or hidden entirely; the order is drag-reorderable in
    // Settings. Theme, density, glass, the color behind photos, accent,
    // toolbar size, orientation, film strip height and thumbnail fit are
    // preferences too. Everything persists in localStorage under 'jeditor.ui'.

    HC_LABELS: {
        scan: 'Scan',
        camera: 'Camera (tethered shooting)',
        info: 'Info',
        notes: 'Notes',
        view: 'Grid / single view',
        refresh: 'Rescan folder',
        crop: 'Crop and straighten',
        adjust: 'Adjust',
        paint: 'Paint',
        history: 'Undo history',
        fit: 'Thumbnail fit',
        strip: 'Film strip',
        fullscreen: 'Full screen',
        dupes: 'Find duplicates (WIP)',
        convert: 'Convert (format, quality, storage)',
        keys: 'Keyboard shortcuts',
        whatsnew: 'What\'s new',
        customize: 'Settings'
    },

    // Adjust's and Paint's own buttons that can be on their bar (the pill
    // at the top right; on the Mac, macOS 26's toolbar, whose Customize
    // Toolbar sheet changes this too: mac/bridge.js). Off it, each is still
    // under ⋯ and on its key. [key, the button's id, its name]
    MODE_BAR: {
        adjust: [['before', 'adj-before', 'Before and after'], ['reset', 'adj-reset', 'Reset'], ['copy', 'adj-copy', 'Copy adjustments'], ['paste', 'adj-paste', 'Paste adjustments']],
        paint: [['undo', 'paint-undo', 'Undo'], ['redo', 'paint-redo', 'Redo']]
    },

    // Allowed values for the appearance settings; the first is the default
    APPEARANCE: {
        theme: ['system', 'dark', 'light'], // 2.0: follows the system to start with (audit H4)
        density: ['compact', 'comfortable'],
        glass: ['crystal', 'liquid', 'clear', 'opaque', 'lens'], // Settings → Glass (tokens.css; liquid.js bends Liquid's edges)
        tint: ['none', 'accent', 'warm', 'cool', 'rose'], // Settings → Glass tint, over any glass
        motion: ['on', 'off'], // Settings → Animations (motion.js); the system's Reduce motion turns them off too
        surround: ['auto', 'black', 'grey', 'light'],
        backdrop: ['none', 'mica', 'acrylic'] // the Windows app only (applyBackdrop)
    },

    defaultUiPrefs() {
        return {
            // The pill at the top right (the owner's, 19 November): Scan,
            // Camera, Crop and Info, then More; the rest are in More, and
            // a right-click on the pill (or Settings) puts any of them on it
            order: ['scan', 'camera', 'crop', 'info', 'notes', 'view', 'refresh', 'adjust', 'paint', 'history', 'fit', 'strip', 'fullscreen', 'dupes', 'convert', 'keys', 'whatsnew', 'customize'],
            placement: { // 'main' | 'more' | 'hidden'
                scan: 'main', camera: 'main', info: 'main', notes: 'main', view: 'more', refresh: 'more', crop: 'main', adjust: 'more', paint: 'more', history: 'more',
                fit: 'more', strip: 'more', fullscreen: 'more', dupes: 'more', convert: 'more', keys: 'more', whatsnew: 'more', customize: 'main'
            },
            // Adjust's and Paint's bar (MODE_BAR): what's on it, in order
            modeBar: { adjust: ['before'], paint: ['undo', 'redo'] },
            vertical: false,
            scale: 1,
            stripHeight: 0, // px, once it's dragged; 0: the density's own (tokens.css)
            sides: {}, // each sidebar's width as dragged (SIDEBARS); none: its own
            panelsHidden: {}, // Adjust's and Paint's panel, dragged away (SIDE_HIDES): { adjust: true }
            thumbContain: true, // fit whole image in tiles by default
            thumbMarks: { flags: true, edited: true, unsaved: true }, // what thumbnails show (View → Show on thumbnails); hidden is only not shown
            folderCache: true, // keep thumbnails / duplicate data with the order's data (folder-cache.js)
            autoUpdate: true, // the Windows app looks for a new version once a day
            autoCheck: true, // pick up photos added, removed or edited outside jEditor
            openLibraries: false, // go inside photo apps' libraries (.photoslibrary, …) as folders (watch.js)
            hugeFolder: 2000, // ask before opening a folder of more photos than this; 0: never ask
            accent: null, // the accent colour (#rrggbb); null is the standard blue
            singleControls: true, // previous / rotate / next above the film strip in single view
            fillHeight: false, // Fit uses the whole height, under the pills (style.css: fit-fill)
            startIn: 'photos', // the landing page's Start in (modes.js): photos, adjust or paint
            writeEdits: 'ask', // Write edits to file: ask, 'originals' or 'copies' (askWriteEdits; Settings → Projects → Saving)
            modes: 1, // 1.43: Adjust and Paint are modes (modes.js), off the toolbar's main row
            pill: 3, // 2.0: the pill is Scan, Camera, Crop and Info (view, rescan and history in More); 3: Settings at its end, before ⋯
            theme: 'system',

            skin: '', // a theme (themes.js): 'xp/royale'; '' is jEditor's own look
            skinSettings: {}, // each theme's own settings, by theme
            density: 'compact',
            glass: 'crystal',
            tint: 'none',
            motion: 'on',
            surround: 'auto',
            backdrop: 'none', // Settings → Window background: none (solid), mica or acrylic
            transparency: 50, // how much of the window background shows through (10-100%)
            glassStrength: 25, // Settings → Glass strength: 0 the clearest glass, 100 the most held back (tokens.css: --glass-k); 25% the owner's pick for 2.0
            glassV: 2, // 2: 25% to start with (75% before): a saved 75 is moved to it once (loadUiPrefs)
            // Which messages show for things done (TOAST_KINDS); errors always do
            toasts: Object.fromEntries(this.TOAST_KINDS.map(([k, , on]) => [k, on]))
        };
    },

    // Messages for things done, each kind on or off in Settings → Messages:
    // [kind, label, on to start with, help, the features it's for (any one;
    // host.js), so an app without them, or the web, doesn't list it]
    TOAST_KINDS: [
        ['rotate', 'Rotating', false, 'Turned 1 photo right…'],
        ['flags', 'Flags and labels', true, 'Picked, rejected, needs rescan, color labels'],
        ['crop', 'Cropping and Auto crop', true, 'Saved, crop kept, auto cropped'],
        ['adjust', 'Adjusting', true, 'Adjustments kept, copied, pasted'],
        ['move', 'Moving, copying and folders', true, 'Moved to a folder, new folder'],
        ['delete', 'Deleting', true, 'Moved to {bin} (Ctrl+Z still restores)'],
        ['rename', 'Renaming', true, 'Renamed photos and folders'],
        ['undo', 'Undo', true, 'What Ctrl+Z put back'],
        ['scan', 'Scanning and the camera', true, 'Scanned, camera connected', ['scan', 'camera']],
        ['load', 'Photos loaded and found', true, 'Loaded, previews ready, new photos in the folder']
    ],

    toastOn(kind) {
        const t = this.uiPrefs && this.uiPrefs.toasts;
        return !t || t[kind] !== false;
    },

    loadUiPrefs() {
        this.uiPrefs = this.defaultUiPrefs();
        try {
            const saved = JSON.parse(localStorage.getItem('jeditor.ui') || 'null');
            if (saved) {
                if (Array.isArray(saved.order)) {
                    // keep unknown-key safety: only accept known keys, append missing
                    this.uiPrefs.order = this.mergeOrder(saved.order, this.uiPrefs.order);
                }
                if (saved.placement) {
                    for (const k of Object.keys(this.uiPrefs.placement)) {
                        if (['main', 'more', 'hidden'].includes(saved.placement[k])) {
                            this.uiPrefs.placement[k] = saved.placement[k];
                        }
                    }
                }
                if (saved.modeBar && typeof saved.modeBar === 'object') {
                    for (const [m, list] of Object.entries(this.MODE_BAR)) {
                        const known = list.map(([k]) => k);
                        if (Array.isArray(saved.modeBar[m])) this.uiPrefs.modeBar[m] = [...new Set(saved.modeBar[m].filter(k => known.includes(k)))];
                    }
                }
                if (typeof saved.vertical === 'boolean') this.uiPrefs.vertical = saved.vertical;
                if (saved.scale >= 0.8 && saved.scale <= 1.6) this.uiPrefs.scale = saved.scale;
                // (80 is what everyone had, dragged or not)
                if (saved.stripHeight >= 50 && saved.stripHeight <= 240 && saved.stripHeight !== 80) this.uiPrefs.stripHeight = saved.stripHeight;
                if (saved.sides && typeof saved.sides === 'object') {
                    for (const [k, [lo, hi]] of Object.entries(this.SIDEBARS)) {
                        if (saved.sides[k] >= lo && saved.sides[k] <= hi) this.uiPrefs.sides[k] = saved.sides[k];
                    }
                }
                if (saved.panelsHidden && typeof saved.panelsHidden === 'object') {
                    for (const k of ['adjust', 'paint']) if (saved.panelsHidden[k] === true) this.uiPrefs.panelsHidden[k] = true;
                }
                if (typeof saved.thumbContain === 'boolean') this.uiPrefs.thumbContain = saved.thumbContain;
                if (saved.thumbMarks && typeof saved.thumbMarks === 'object') {
                    for (const k of ['flags', 'edited', 'unsaved']) if (typeof saved.thumbMarks[k] === 'boolean') this.uiPrefs.thumbMarks[k] = saved.thumbMarks[k];
                }
                if (typeof saved.folderCache === 'boolean') this.uiPrefs.folderCache = saved.folderCache;
                if (typeof saved.autoCheck === 'boolean') this.uiPrefs.autoCheck = saved.autoCheck;
                if (typeof saved.openLibraries === 'boolean') this.uiPrefs.openLibraries = saved.openLibraries;
                if (Number.isInteger(saved.hugeFolder) && saved.hugeFolder >= 0) this.uiPrefs.hugeFolder = saved.hugeFolder;
                if (saved.toasts && typeof saved.toasts === 'object') {
                    for (const [k] of this.TOAST_KINDS) if (typeof saved.toasts[k] === 'boolean') this.uiPrefs.toasts[k] = saved.toasts[k];
                }
                if (typeof saved.autoUpdate === 'boolean') this.uiPrefs.autoUpdate = saved.autoUpdate;
                if (typeof saved.betaUpdates === 'boolean') this.uiPrefs.betaUpdates = saved.betaUpdates;
                if (saved.experiments && typeof saved.experiments === 'object') {
                    this.uiPrefs.experiments = Object.fromEntries(Object.entries(saved.experiments).filter(([, v]) => typeof v === 'boolean'));
                }
                if (typeof saved.accent === 'string' && /^#[0-9a-f]{6}$/i.test(saved.accent)) this.uiPrefs.accent = saved.accent;
                if (typeof saved.singleControls === 'boolean') this.uiPrefs.singleControls = saved.singleControls;
                if (typeof saved.fillHeight === 'boolean') this.uiPrefs.fillHeight = saved.fillHeight;
                if (typeof saved.folderRail === 'boolean') this.uiPrefs.folderRail = saved.folderRail;
                if (saved.railIn && typeof saved.railIn === 'object') {
                    this.uiPrefs.railIn = {};
                    for (const m of ['adjust', 'paint']) if (typeof saved.railIn[m] === 'boolean') this.uiPrefs.railIn[m] = saved.railIn[m];
                }
                if (['photos', 'adjust', 'paint'].includes(saved.startIn)) this.uiPrefs.startIn = saved.startIn;
                // The home page's Settings menu (start.js)
                if (typeof saved.keepEdits === 'boolean') this.uiPrefs.keepEdits = saved.keepEdits;
                if (['ask', 'originals', 'copies'].includes(saved.writeEdits)) this.uiPrefs.writeEdits = saved.writeEdits;
                if (['home', 'last', 'pick'].includes(saved.onOpen)) this.uiPrefs.onOpen = saved.onOpen;
                if (typeof saved.onOpenId === 'string') this.uiPrefs.onOpenId = saved.onOpenId;
                if (typeof saved.onOpenName === 'string') this.uiPrefs.onOpenName = saved.onOpenName;
                // Before the mode switch, Adjust and Paint had buttons on the main row: the switch has them now
                if (saved.modes !== 1) {
                    for (const k of ['adjust', 'paint']) if (this.uiPrefs.placement[k] === 'main') this.uiPrefs.placement[k] = 'more';
                }
                // 2.0's pill, once: the view switch, Rescan and History go to
                // More (the grid has its switch, the folder is watched, H opens
                // History), and Crop comes before Info. Anything else chosen stays
                if (!(saved.pill >= 2)) {
                    for (const k of ['view', 'refresh', 'history']) if (this.uiPrefs.placement[k] === 'main') this.uiPrefs.placement[k] = 'more';
                    const o = this.uiPrefs.order, c = o.indexOf('crop'), i = o.indexOf('info');
                    if (c > i && i >= 0) { o.splice(c, 1); o.splice(i, 0, 'crop'); }
                }
                // Settings (the gear) at the pill's end, just before ⋯, in
                // every mode (the owner's ask), once; taken off after, it stays off
                if (!(saved.pill >= 3)) {
                    this.uiPrefs.placement.customize = 'main';
                    const o = this.uiPrefs.order, k = o.indexOf('customize');
                    if (k >= 0) { o.splice(k, 1); o.push('customize'); }
                }
                if (saved.transparency >= 10 && saved.transparency <= 100) this.uiPrefs.transparency = saved.transparency;
                if (saved.glassStrength >= 0 && saved.glassStrength <= 100) this.uiPrefs.glassStrength = Math.round(saved.glassStrength);
                // 2.0: 25% to start with (the owner, 26 November). Anyone still on
                // the old 75% start gets it, once; a strength chosen otherwise stays
                if (!(saved.glassV >= 2) && this.uiPrefs.glassStrength === 75) this.uiPrefs.glassStrength = 25;
                // The theme (themes.js checks it's one it knows) and each theme's own settings
                if (typeof saved.skin === 'string' && /^[a-z0-9]+\/[a-z0-9]+$/.test(saved.skin)) this.uiPrefs.skin = saved.skin;
                if (saved.skinSettings && typeof saved.skinSettings === 'object') {
                    for (const [theme, kept] of Object.entries(saved.skinSettings)) {
                        if (!kept || typeof kept !== 'object') continue;
                        this.uiPrefs.skinSettings[theme] = Object.fromEntries(Object.entries(kept).filter(([, v]) => typeof v === 'string'));
                    }
                }
                // Glass as saved before: Subtle and Off are Opaque now, and
                // "rich", the old default (then Liquid), is the new default, Crystal
                const oldGlass = { rich: 'crystal', subtle: 'opaque', off: 'opaque' }[saved.glass];
                if (oldGlass) saved.glass = oldGlass;
                for (const [k, allowed] of Object.entries(this.APPEARANCE)) {
                    if (allowed.includes(saved[k])) this.uiPrefs[k] = saved[k];
                }
            }
        } catch (e) { /* corrupted prefs → defaults */ }
    },

    // A saved order of controls, with only known ones; a control added in a
    // newer version goes after the one before it in the standard order
    // (Camera after Scan), else at the end
    mergeOrder(saved, known) {
        const order = saved.filter(k => known.includes(k));
        for (const k of known) {
            if (order.includes(k)) continue;
            const i = known.indexOf(k);
            const before = i > 0 && order.includes(known[i - 1]) ? known[i - 1] : null;
            if (before) order.splice(order.indexOf(before) + 1, 0, k);
            else order.push(k);
        }
        return order;
    },

    saveUiPrefs() {
        try { localStorage.setItem('jeditor.ui', JSON.stringify(this.uiPrefs)); } catch (e) { /* private mode */ }
    },

    // Right-click on the pill: which buttons it shows, ticked; the rest stay
    // in More. Customize… goes to Settings, where they can be dragged into order
    pillMenu(e) {
        if (document.documentElement.dataset.skin) return;
        e.preventDefault();
        e.stopPropagation();
        const p = this.uiPrefs;
        const rows = [['Show in the pill', null]];
        for (const key of p.order) {
            const btn = this.headerButton(key);
            if (!btn || key === 'customize' || btn.classList.contains('host-missing') || btn.classList.contains('exp-off')) continue;
            const on = p.placement[key] === 'main';
            rows.push([this.HC_LABELS[key] || key, () => {
                p.placement[key] = on ? 'more' : 'main';
                this.saveUiPrefs();
                this.applyUiPrefs();
                if (this.renderCustomizePanel) this.renderCustomizePanel();
            }, false, on]);
        }
        rows.push(['—'], ['Customize…', () => { this.toggleCustomizePanel(true); if (this.showSettingsPage) this.showSettingsPage('toolbar'); }]);
        this.openContextMenu(rows, e.clientX, e.clientY);
    },

    // One of Adjust's or Paint's buttons on its bar or off it (Settings →
    // Toolbar, or the Mac's Customize Toolbar: bridge.js). On, it goes where
    // MODE_BAR has it among those on
    setModeBar(mode, key, on) {
        const all = this.MODE_BAR[mode].map(([k]) => k);
        const bar = this.uiPrefs.modeBar[mode].filter(k => k !== key);
        if (on) bar.push(key);
        this.uiPrefs.modeBar[mode] = on ? all.filter(k => bar.includes(k)) : bar;
        this.saveUiPrefs();
        this.applyUiPrefs();
    },

    headerButton(key) {
        return this.elements.headerControls.querySelector(`[data-hc="${key}"]`);
    },

    applyUiPrefs() {
        const p = this.uiPrefs || (this.uiPrefs = this.defaultUiPrefs());
        const container = this.elements.headerControls;

        // Controls added in newer versions go at the end of an older layout
        p.order = this.mergeOrder(p.order, this.defaultUiPrefs().order);

        // Reorder buttons (More button stays last)
        p.order.forEach(key => {
            const btn = this.headerButton(key);
            if (btn) container.insertBefore(btn, this.elements.btnMore);
        });
        // Placement classes
        let hasMore = false;
        p.order.forEach(key => {
            const btn = this.headerButton(key);
            if (!btn) return;
            const place = p.placement[key] || 'main';
            btn.classList.toggle('hidden', place === 'hidden');
            btn.classList.toggle('hc-extra', place === 'more');
            if (place === 'more') hasMore = true;
        });
        // No overflow items → no expander
        this.elements.btnMore.classList.toggle('hidden', !hasMore);
        // Adjust's and Paint's bar: what's on it (the rest is under ⋯)
        for (const [m, list] of Object.entries(this.MODE_BAR)) {
            const on = (p.modeBar && p.modeBar[m]) || [];
            for (const [k, id] of list) {
                const b = document.getElementById(id);
                if (b) { b.classList.toggle('on-bar', on.includes(k)); b.classList.toggle('off-bar', !on.includes(k)); }
            }
        }

        container.classList.toggle('vertical', !!p.vertical);
        document.documentElement.style.setProperty('--ui-scale', p.scale);
        this.applyStripHeight();
        for (const k of Object.keys(this.SIDEBARS)) this.setSideWidth(k, p.sides[k]);
        for (const k of ['adjust', 'paint']) this.showPanel(k, !(p.panelsHidden && p.panelsHidden[k]), { quiet: true });

        this.elements.gridView.classList.toggle('thumb-contain', !!p.thumbContain);
        this.elements.thumbnailStrip.classList.toggle('thumb-contain', !!p.thumbContain);
        document.getElementById('btn-toggle-fit').setAttribute('aria-pressed', String(!!p.thumbContain));
        // What the thumbnails show (style.css: no-mark-*): only shown or not
        for (const k of ['flags', 'edited', 'unsaved']) document.documentElement.classList.toggle('no-mark-' + k, !!p.thumbMarks && p.thumbMarks[k] === false);
        this.applyAccent(p.accent);
        const controls = this.singleControls();
        if (controls) controls.classList.toggle('off', p.singleControls === false);
        document.documentElement.classList.toggle('fit-fill', !!p.fillHeight);
        this.applyAppearance();
        this.applyExperiments({ panel: false });
        Themes.apply();
        // Start in, remembered, on the landing page
        if (typeof Modes !== 'undefined') Modes.renderStart();
        // More shows for buttons squeezed in for room too
        if (typeof Fit !== 'undefined') Fit.run();
    },

    // Theme, density, glass and the color behind photos: attributes on
    // <html> that tokens.css switches on
    // Settings → Glass strength (0-100) → how far each glass goes from its
    // clearest to its most held back (tokens.css: --glass-k, 0-1)
    glassK(strength) {
        const s = Math.max(0, Math.min(100, +strength || 0)) / 100;
        return +(1 - Math.pow(1 - s, 1.4)).toFixed(3);
    },

    applyAppearance() {
        const p = this.uiPrefs;
        const root = document.documentElement;
        if (!this._systemTheme && window.matchMedia) {
            this._systemTheme = window.matchMedia('(prefers-color-scheme: light)');
            const follow = () => { if (this.uiPrefs.theme === 'system') this.applyAppearance(); };
            if (this._systemTheme.addEventListener) this._systemTheme.addEventListener('change', follow);
        }
        // A theme (themes.js) is made for light or dark
        const theme = (typeof Themes !== 'undefined' && Themes.mode()) || (p.theme === 'system'
            ? (this._systemTheme && this._systemTheme.matches ? 'light' : 'dark')
            : p.theme);
        root.dataset.theme = theme;
        root.dataset.density = p.density;
        root.dataset.glass = p.glass;
        root.dataset.tint = p.tint;
        root.dataset.motion = p.motion;
        root.dataset.surround = p.surround;
        root.style.setProperty('--window-tint', `${100 - p.transparency}%`);
        // (on a gentle curve: 0 the clearest glass, 100 the most held back,
        // and 75, where it starts, enough to keep words 4.5:1 with no shadow)
        root.style.setProperty('--glass-k', String(this.glassK(p.glassStrength ?? 25)));
        // (Opaque glass has no strength to set)
        const gs = document.getElementById('cust-glass-strength');
        if (gs) gs.disabled = p.glass === 'opaque';
        const meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.content = theme === 'light' ? '#e8e8e8' : '#0b0b0b';
    },

    // Settings → Window background: Windows 11's Mica or Acrylic behind the
    // window. The app sets it (src/bridge.js); once it shows, html.backdrop
    // makes the page's own background see-through (tokens.css). Photos,
    // crop and duplicates stay solid. Not in a browser.
    async applyBackdrop() {
        const native = FolderCache.native();
        if (!Host.has('backdrop')) return;
        const seq = this._backdropSeq = (this._backdropSeq || 0) + 1;
        let state = null;
        try { state = await native.backdrop(this.uiPrefs.backdrop); } catch (e) { /* stays solid */ }
        if (seq === this._backdropSeq) this.setBackdropState(state); // else a newer pick is on its way
    },

    // { supported, transparency, applied } from the app
    setBackdropState(state) {
        this.backdropState = state || null;
        document.documentElement.classList.toggle('backdrop', !!(state && state.applied));
        this.syncBackdropControls();
    },

    syncBackdropControls() {
        const row = document.getElementById('set-backdrop-row');
        if (!row) return;
        const s = this.backdropState;
        const supported = !s || s.supported !== false;
        const help = document.getElementById('set-backdrop-help');
        if (!help.dataset.text) help.dataset.text = help.textContent;
        help.textContent = !supported ? 'Needs Windows 11, version 22H2 or later'
            : s && s.transparency === false ? 'Turn on Transparency effects in Windows Settings → Personalization → Colors to see it'
            : help.dataset.text;
        row.classList.toggle('unavailable', !supported);
        row.querySelectorAll('input').forEach(i => { i.disabled = !supported; });
        const shows = !!(s && s.applied);
        document.getElementById('set-transparency-row').classList.toggle('unavailable', !shows);
        document.getElementById('cust-transparency').disabled = !shows;
    },

    // Everything blue follows --accent-color; text on it (--on-accent)
    // turns dark when the color is light, so it stays readable
    DEFAULT_ACCENT: '#2563eb',

    applyAccent(hex) {
        const root = document.documentElement.style;
        if (!hex) {
            root.removeProperty('--accent-color');
            root.removeProperty('--on-accent');
            return;
        }
        const n = parseInt(hex.slice(1), 16);
        const lin = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
        const lum = 0.2126 * lin(n >> 16) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
        root.setProperty('--accent-color', hex);
        root.setProperty('--on-accent', lum > 0.45 ? '#111' : '#fff');
    },

    setAccent(hex) {
        this.uiPrefs.accent = !hex || hex.toLowerCase() === this.DEFAULT_ACCENT ? null : hex.toLowerCase();
        this.saveUiPrefs();
        this.applyAccent(this.uiPrefs.accent);
        this.syncAccentPicker();
    },

    syncAccentPicker() {
        const cur = (this.uiPrefs.accent || this.DEFAULT_ACCENT).toLowerCase();
        let preset = false;
        document.querySelectorAll('#cust-accent [data-accent]').forEach(b => {
            const on = b.dataset.accent === cur;
            if (on) preset = true;
            b.classList.toggle('active', on);
            b.setAttribute('aria-checked', String(on));
        });
        const pick = document.getElementById('cust-accent-pick');
        pick.value = cur;
        pick.parentElement.classList.toggle('active', !preset);
        pick.parentElement.style.setProperty('--sw', cur);
    },

    // ---- The Settings window ----

    initSettings() {
        const $ = (id) => document.getElementById(id);
        const panel = $('settings-panel');
        $('settings-close').addEventListener('click', () => this.toggleCustomizePanel(false));
        $('settings-done').addEventListener('click', () => this.toggleCustomizePanel(false));
        panel.addEventListener('mousedown', (e) => {
            if (e.target === panel) this.toggleCustomizePanel(false);
        });
        panel.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape' || this._recordingKey) return;
            e.preventDefault();
            e.stopPropagation();
            this.toggleCustomizePanel(false);
        });
        // A page at a time, chosen on the left (arrow keys move between them)
        const nav = panel.querySelector('.settings-nav');
        nav.addEventListener('click', (e) => {
            const b = e.target.closest('button[data-page]');
            if (b) this.showSettingsPage(b.dataset.page);
        });
        nav.addEventListener('keydown', (e) => {
            if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
            const tabs = this.settingsPages().map(id => nav.querySelector(`[data-page="${id}"]`));
            const i = tabs.indexOf(document.activeElement);
            const to = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1
                : (i + (e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
            e.preventDefault();
            this.showSettingsPage(tabs[to].dataset.page);
            tabs[to].focus();
        });

        // Appearance: one radio group per setting, applied as you pick
        for (const key of Object.keys(this.APPEARANCE)) {
            panel.querySelectorAll(`input[name="set-${key}"]`).forEach(r => r.addEventListener('change', () => {
                if (!r.checked) return;
                this.uiPrefs[key] = r.value;
                this.saveUiPrefs();
                this.applyAppearance();
                if (key === 'backdrop') this.applyBackdrop();
            }));
        }
        $('cust-glass-strength').addEventListener('input', (e) => {
            this.uiPrefs.glassStrength = parseInt(e.target.value, 10);
            $('cust-glass-strength-out').textContent = `${this.uiPrefs.glassStrength}%`;
            this.saveUiPrefs();
            this.applyAppearance();
        });
        $('cust-transparency').addEventListener('input', (e) => {
            this.uiPrefs.transparency = parseInt(e.target.value, 10);
            $('cust-transparency-out').textContent = `${this.uiPrefs.transparency}%`;
            this.saveUiPrefs();
            this.applyAppearance();
        });
        $('cust-accent').addEventListener('click', (e) => {
            const b = e.target.closest('[data-accent]');
            if (b) this.setAccent(b.dataset.accent);
        });
        $('cust-accent-pick').addEventListener('input', (e) => this.setAccent(e.target.value));
        $('cust-scale').addEventListener('input', (e) => {
            this.uiPrefs.scale = parseFloat(e.target.value);
            $('cust-scale-out').textContent = `${Math.round(this.uiPrefs.scale * 100)}%`;
            this.saveUiPrefs();
            this.applyUiPrefs();
        });

        // Messages: a switch per kind
        const toastList = $('cust-toasts');
        if (toastList) {
            for (const [kind, label, , help, needs] of this.TOAST_KINDS) {
                if (needs && !needs.some(f => Host.has(f))) continue;
                const row = document.createElement('div');
                row.className = 'set-row';
                const id = 'cust-toast-' + kind;
                const lab = document.createElement('label');
                lab.className = 'set-label';
                lab.htmlFor = id;
                lab.textContent = label;
                const small = document.createElement('small');
                small.textContent = Host.say(help);
                lab.appendChild(small);
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.id = id;
                input.className = 'switch';
                input.dataset.toast = kind;
                input.addEventListener('change', () => {
                    this.uiPrefs.toasts = { ...(this.uiPrefs.toasts || {}), [kind]: input.checked };
                    this.saveUiPrefs();
                });
                row.append(lab, input);
                toastList.appendChild(row);
            }
        }

        // Folder
        $('cust-on-open').addEventListener('change', (e) => Start.onOpenChanged(e.target.value));
        $('cust-keep-edits').addEventListener('change', (e) => Edits.setKeeping(e.target.checked));
        $('cust-ask-saving').addEventListener('change', (e) => FirstOpen.setAsking(e.target.checked));
        $('cust-write-edits').addEventListener('change', (e) => { this.uiPrefs.writeEdits = e.target.value; this.saveUiPrefs(); });
        $('set-edits-clear').addEventListener('click', async () => { await Edits.clearStored(); this.renderCustomizePanel(); });
        $('cust-auto-check').addEventListener('change', (e) => {
            this.uiPrefs.autoCheck = e.target.checked;
            this.saveUiPrefs();
            if (e.target.checked) Watch.start();
            else Watch.stop();
        });
        $('cust-open-libraries').addEventListener('change', (e) => {
            this.uiPrefs.openLibraries = e.target.checked;
            this.saveUiPrefs();
            if (this.dirHandle) this.refreshFolder();
        });
        $('cust-huge-folder').addEventListener('change', (e) => {
            const n = Math.round(Number(e.target.value));
            this.uiPrefs.hugeFolder = n > 0 ? n : 0;
            e.target.value = this.uiPrefs.hugeFolder || '';
            this.saveUiPrefs();
        });
        $('cust-folder-cache').addEventListener('change', (e) => {
            this.uiPrefs.folderCache = e.target.checked;
            this.saveUiPrefs();
        });
        $('cust-debug').addEventListener('change', (e) => {
            this.uiPrefs.debugConsole = e.target.checked;
            this.saveUiPrefs();
            if (!e.target.checked && $('debug-console').classList.contains('open')) this.toggleDebugConsole();
        });
        $('cust-cleanup').addEventListener('click', () => {
            this.toggleCustomizePanel(false);
            this.cleanUpFolder();
        });
        $('cust-stored').addEventListener('click', () => {
            this.toggleCustomizePanel(false);
            Stored.open();
        });

        // Toolbar buttons
        $('cust-single-controls').addEventListener('change', (e) => {
            this.uiPrefs.singleControls = e.target.checked;
            this.saveUiPrefs();
            this.applyUiPrefs();
            if (e.target.checked && this.viewMode === 'single') this.showControls(false);
        });
        for (const k of ['flags', 'edited', 'unsaved']) $('cust-mark-' + k).addEventListener('change', (e) => this.setThumbMark(k, e.target.checked));
        $('cust-fill-height').addEventListener('change', (e) => {
            this.uiPrefs.fillHeight = e.target.checked;
            this.saveUiPrefs();
            this.applyUiPrefs();
            if (this.viewMode === 'single') this.updateImageTransform();
        });
        $('cust-vertical').addEventListener('change', (e) => {
            this.uiPrefs.vertical = e.target.checked;
            this.saveUiPrefs();
            this.applyUiPrefs();
        });
        $('cust-reset').addEventListener('click', () => {
            const d = this.defaultUiPrefs();
            Object.assign(this.uiPrefs, { order: d.order, placement: d.placement, vertical: d.vertical, modeBar: d.modeBar });
            this.saveUiPrefs();
            this.applyUiPrefs();
            this.renderCustomizePanel();
        });
        $('cust-shortcuts').addEventListener('click', () => {
            this.toggleCustomizePanel(false);
            this.toggleShortcutsPanel(true);
        });

        // Grouped rows (the 2.0 refinement): each run of rows on a page in
        // a card of its own, as in macOS System Settings
        for (const sec of document.querySelectorAll('.settings-section, #set-folders')) {
            let card = null;
            for (const el of [...sec.children]) {
                if (!el.matches('.set-row:not(.set-row-end)')) { card = null; continue; }
                if (!card) {
                    card = document.createElement('div');
                    card.className = 'set-card';
                    el.before(card);
                }
                card.appendChild(el);
            }
        }
        for (const id of ['cust-toasts', 'exp-list']) if ($(id)) $(id).classList.add('set-card');
    },

    isSettingsOpen() {
        return !this.elements.customizePanel.classList.contains('hidden');
    },

    // Opens or closes Settings (the name is from when it was a small
    // "Customize" panel under the header)
    toggleCustomizePanel(force = null, page = null) {
        const panel = this.elements.customizePanel;
        const open = force !== null ? force : panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !open);
        this.elements.headerControls.classList.remove('expanded');
        if (open) {
            this.renderCustomizePanel();
            let last = null;
            try { last = localStorage.getItem('jeditor.settingsPage'); } catch (e) { /* private mode */ }
            this.showSettingsPage(page || last || 'general');
        }
    },

    // The Settings pages there are (Updates: the Windows app only)
    settingsPages() {
        return [...this.elements.customizePanel.querySelectorAll('.settings-nav button[data-page]')]
            .filter(b => getComputedStyle(b).display !== 'none')
            .map(b => b.dataset.page);
    },

    showSettingsPage(page) {
        const panel = this.elements.customizePanel;
        const pages = this.settingsPages();
        if (!pages.includes(page)) page = pages[0];
        panel.querySelectorAll('.settings-nav button[data-page]').forEach(b => {
            const on = b.dataset.page === page;
            b.setAttribute('aria-selected', String(on));
            b.tabIndex = on ? 0 : -1;
        });
        panel.querySelectorAll('.settings-section[data-page]').forEach(sec => sec.classList.toggle('active', sec.dataset.page === page));
        panel.querySelector('.settings-body').scrollTop = 0;
        try { localStorage.setItem('jeditor.settingsPage', page); } catch (e) { /* private mode */ }
    },

    renderCustomizePanel() {
        const $ = (id) => document.getElementById(id);
        const list = this.elements.customizeList;
        list.innerHTML = '';
        for (const key of Object.keys(this.APPEARANCE)) {
            const r = this.elements.customizePanel.querySelector(`input[name="set-${key}"][value="${this.uiPrefs[key]}"]`);
            if (r) r.checked = true;
        }
        $('cust-vertical').checked = !!this.uiPrefs.vertical;
        $('cust-debug').checked = !!this.uiPrefs.debugConsole;
        $('cust-folder-cache').checked = this.uiPrefs.folderCache !== false;
        $('cust-auto-check').checked = this.uiPrefs.autoCheck !== false;
        $('cust-keep-edits').checked = Edits.defaultKeeping();
        $('cust-ask-saving').checked = FirstOpen.asking();
        $('cust-write-edits').value = this.uiPrefs.writeEdits || 'ask';
        {
            // The open project's stored edits (edits.js)
            const n = Edits.canKeep() ? Edits.count() + Edits.orphans.size : 0;
            $('set-edits-clear').disabled = !n;
            $('set-edits-count').textContent = !Edits.canKeep() ? 'Kept for each project. Open one to clear its edits; the photos on disk stay as they are.'
                : n ? `${n.toLocaleString()} edit${n === 1 ? '' : 's'} kept for ${this.dirHandle.name}. Clearing them leaves the photos on disk as they are.`
                : `None kept for ${this.dirHandle.name}.`;
        }
        Start.drawOnOpen();
        FolderMove.draw();
        $('cust-open-libraries').checked = !!this.uiPrefs.openLibraries;
        $('cust-huge-folder').value = this.uiPrefs.hugeFolder || '';
        this.elements.customizePanel.querySelectorAll('input[data-toast]').forEach(i => { i.checked = this.toastOn(i.dataset.toast); });
        $('cust-cleanup').disabled = !this.dirHandle;
        Themes.render();
        CropLog.refresh();
        $('cust-single-controls').checked = this.uiPrefs.singleControls !== false;
        $('cust-fill-height').checked = !!this.uiPrefs.fillHeight;
        for (const k of ['flags', 'edited', 'unsaved']) $('cust-mark-' + k).checked = this.uiPrefs.thumbMarks[k] !== false;
        this.syncAccentPicker();
        $('cust-scale').value = this.uiPrefs.scale;
        $('cust-scale-out').textContent = `${Math.round(this.uiPrefs.scale * 100)}%`;
        $('cust-transparency').value = this.uiPrefs.transparency;
        $('cust-transparency-out').textContent = `${this.uiPrefs.transparency}%`;
        $('cust-glass-strength').value = this.uiPrefs.glassStrength;
        $('cust-glass-strength-out').textContent = `${this.uiPrefs.glassStrength}%`;
        this.syncBackdropControls();

        // Adjust's and Paint's bar: on it, or under ⋯
        {
            const ml = $('mode-bar-list');
            if (ml) {
                ml.innerHTML = '';
                for (const [m, list] of Object.entries(this.MODE_BAR)) {
                    for (const [k, , label] of list) {
                        const li = document.createElement('li');
                        li.dataset.key = `${m}:${k}`;
                        const name = document.createElement('span');
                        name.className = 'cust-name';
                        name.textContent = `${m === 'adjust' ? 'Adjust' : 'Paint'}: ${label}`;
                        const sel = document.createElement('select');
                        sel.className = 'field sm';
                        sel.setAttribute('aria-label', `Where ${label} goes in ${m === 'adjust' ? 'Adjust' : 'Paint'}`);
                        for (const [v, l] of [['main', 'Toolbar'], ['more', 'Under ⋯']]) {
                            const o = document.createElement('option');
                            o.value = v;
                            o.textContent = l;
                            sel.appendChild(o);
                        }
                        const bar = this.uiPrefs.modeBar[m];
                        sel.value = bar.includes(k) ? 'main' : 'more';
                        sel.onchange = () => this.setModeBar(m, k, sel.value === 'main');
                        li.append(name, sel);
                        ml.appendChild(li);
                    }
                }
            }
        }

        this.uiPrefs.order.forEach(key => {
            if ((key === 'scan' || key === 'camera') && !Host.has(key)) return; // only where the app can
            const li = document.createElement('li');
            li.draggable = true;
            li.dataset.key = key;

            const grip = document.createElement('span');
            grip.className = 'cust-grip';
            grip.innerHTML = '<svg class="i sm" viewBox="0 0 24 24" aria-hidden="true"><circle cx="9" cy="6" r="1" fill="currentColor"/><circle cx="15" cy="6" r="1" fill="currentColor"/><circle cx="9" cy="12" r="1" fill="currentColor"/><circle cx="15" cy="12" r="1" fill="currentColor"/><circle cx="9" cy="18" r="1" fill="currentColor"/><circle cx="15" cy="18" r="1" fill="currentColor"/></svg>';
            const name = document.createElement('span');
            name.className = 'cust-name';
            name.textContent = this.HC_LABELS[key] || key;
            const sel = document.createElement('select');
            sel.className = 'field sm';
            sel.setAttribute('aria-label', `Where ${this.HC_LABELS[key] || key} goes`);
            [['main', 'Toolbar'], ['more', 'Under More'], ['hidden', 'Hidden']].forEach(([v, l]) => {
                const o = document.createElement('option');
                o.value = v;
                o.textContent = l;
                sel.appendChild(o);
            });
            sel.value = this.uiPrefs.placement[key] || 'main';
            sel.onchange = () => {
                this.uiPrefs.placement[key] = sel.value;
                this.saveUiPrefs();
                this.applyUiPrefs();
            };

            li.appendChild(grip);
            li.appendChild(name);
            li.appendChild(sel);

            // Keyboard: Alt+↑ / Alt+↓ moves the focused row
            li.tabIndex = 0;
            li.addEventListener('keydown', (e) => {
                if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
                e.preventDefault();
                const order = this.uiPrefs.order;
                const from = order.indexOf(key);
                const to = from + (e.key === 'ArrowUp' ? -1 : 1);
                if (to < 0 || to >= order.length) return;
                order.splice(from, 1);
                order.splice(to, 0, key);
                this.saveUiPrefs();
                this.applyUiPrefs();
                this.renderCustomizePanel();
                const moved = this.elements.customizeList.querySelector(`li[data-key="${key}"]`);
                if (moved) moved.focus();
            });
            li.addEventListener('dragstart', (e) => {
                this._dragKey = key;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', key);
            });
            li.addEventListener('dragend', () => { this._dragKey = null; });
            li.addEventListener('dragover', (e) => e.preventDefault());
            li.addEventListener('drop', (e) => {
                e.preventDefault();
                if (!this._dragKey || this._dragKey === key) return;
                const order = this.uiPrefs.order;
                order.splice(order.indexOf(this._dragKey), 1);
                order.splice(order.indexOf(key), 0, this._dragKey);
                this._dragKey = null;
                this.saveUiPrefs();
                this.applyUiPrefs();
                this.renderCustomizePanel();
            });

            list.appendChild(li);
        });
    },

    // ---- Film strip resize (drag the top edge) ----

    initStripResize() {
        const handle = this.elements.stripResize;
        if (!handle) return;
        let startY = 0, startH = 0, dragging = false;
        handle.addEventListener('mousedown', (e) => {
            dragging = true;
            startY = e.clientY;
            startH = this.elements.thumbnailStrip.offsetHeight;
            document.body.style.cursor = 'ns-resize';
            e.preventDefault();
        });
        // Its usual height again, as a sidebar's edge does its width
        handle.addEventListener('dblclick', () => {
            this.uiPrefs.stripHeight = 0;
            this.applyStripHeight();
            this.saveUiPrefs();
        });
        window.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            this.setStripHeight(startH + (startY - e.clientY));
        });
        window.addEventListener('mouseup', () => {
            if (!dragging) return;
            dragging = false;
            document.body.style.cursor = '';
            this.saveUiPrefs();
        });
    },

    setStripHeight(px) {
        this.uiPrefs.stripHeight = Math.max(50, Math.min(240, Math.round(px)));
        this.applyStripHeight();
    },

    applyStripHeight() {
        const h = this.uiPrefs.stripHeight, root = document.documentElement.style;
        if (h) root.setProperty('--strip-height', `${h}px`);
        else root.removeProperty('--strip-height');
    },

    // ---- Sidebars resize (drag the inner edge) ----
    // The folder list (Photos), Adjust's panel and Paint's: [narrowest,
    // widest] in px. A width dragged to is --side-<name> on <html>, which
    // style.css and the themes take before their own; double-click goes
    // back to the sidebar's own width.

    // (The folder list's narrowest is what its top row needs: the modes,
    // its button and Find anything, beside the Mac's lights too; narrow,
    // its names end in … and its counts go: style.css)
    SIDEBARS: { rail: [200, 520], adjust: [260, 560], paint: [220, 560], notes: [240, 640] },

    // The sidebars that hide: dragged in past half its narrowest, one snaps
    // hidden, and a thin line is left at the window's edge (.side-edge,
    // data-for: its sidebar) to drag it back out from. Dragged out again
    // without letting go, it's back. Each says whether it's showing and how
    // to show or hide it; its width stays as it was before the drag.
    SIDE_HIDES: {
        rail: { open: () => Folders.railOpen(), set: (on) => Folders.setRail(on) },
        // Adjust's and Paint's panel, at the right: each mode remembers its own
        adjust: { open: () => !app.uiPrefs.panelsHidden.adjust, set: (on) => app.showPanel('adjust', on) },
        paint: { open: () => !app.uiPrefs.panelsHidden.paint, set: (on) => app.showPanel('paint', on) },
    },

    // Adjust's or Paint's panel shown or hidden (dragged away, or Tab), and
    // remembered for that mode. Hidden, a line at the window's right edge
    // drags it back out (index.html: .side-edge[data-for])
    showPanel(side, on, { quiet = false } = {}) {
        const editor = document.getElementById(side === 'adjust' ? 'adjust-editor' : 'paint-editor');
        const panel = document.getElementById(side === 'adjust' ? 'adj-panel' : 'paint-panel');
        if (!editor || !panel) return;
        const was = !editor.classList.contains('panel-hidden');
        if (on) delete this.uiPrefs.panelsHidden[side];
        else this.uiPrefs.panelsHidden[side] = true;
        editor.classList.toggle('panel-hidden', !on);
        for (const e of editor.querySelectorAll(`.side-edge[data-for="${panel.id}"]`)) e.classList.toggle('hidden', on);
        if (quiet) return;
        this.saveUiPrefs();
        if (was !== on) this.slideSide(panel, on);
    },

    initSidebarResize() {
        for (const grip of document.querySelectorAll('.side-grip[data-side], .side-edge')) {
            const side = grip.dataset.side;
            const edge = grip.classList.contains('side-edge'); // the line a hidden sidebar leaves
            const panel = edge ? document.getElementById(grip.dataset.for)
                : side === 'rail' ? grip.parentElement : grip.nextElementSibling;
            const dir = grip.dataset.edge === 'left' ? -1 : 1;
            const [lo] = this.SIDEBARS[side];
            const hides = this.SIDE_HIDES[side];
            let startX = 0, startW = 0, zoom = 1, widthWas, dragging = false;
            const move = (e) => {
                if (!dragging) return;
                const w = startW + dir * (e.clientX - startX) / zoom;
                if (hides) {
                    // Past half its narrowest it's gone; a little further
                    // out than that brings it back, so it can't flicker
                    const open = hides.open();
                    if (open && w < lo / 2) {
                        // Its width is remembered as it was before the drag,
                        // but it slides out as narrow as it was dragged
                        if (widthWas === undefined) delete this.uiPrefs.sides[side];
                        else this.uiPrefs.sides[side] = widthWas;
                        hides.set(false);
                        const slid = panel.getAnimations ? panel.getAnimations().map(a => a.finished.catch(() => { })) : [];
                        const back = () => { if (!hides.open()) this.setSideWidth(side, widthWas); };
                        if (slid.length) Promise.all(slid).then(back);
                        else back();
                        return;
                    }
                    if (!open && w >= lo / 2 + 12) hides.set(true);
                    else if (!open) return;
                }
                this.setSideWidth(side, w);
            };
            const end = () => {
                if (!dragging) return;
                dragging = false;
                grip.classList.remove('dragging');
                document.body.style.cursor = '';
                window.removeEventListener('pointermove', move);
                window.removeEventListener('pointerup', end);
                window.removeEventListener('pointercancel', end);
                this.saveUiPrefs();
            };
            grip.addEventListener('pointerdown', (e) => {
                if (e.button !== 0) return;
                zoom = parseFloat(getComputedStyle(panel).zoom) || 1;
                startX = e.clientX;
                startW = edge ? 0 : panel.getBoundingClientRect().width / zoom;
                widthWas = this.uiPrefs.sides[side];
                dragging = true;
                // On the window, not the grip: the grip goes with its sidebar
                // when that snaps hidden, and the drag carries on
                try { document.documentElement.setPointerCapture(e.pointerId); } catch (err) { /* not a live pointer */ }
                window.addEventListener('pointermove', move);
                window.addEventListener('pointerup', end);
                window.addEventListener('pointercancel', end);
                grip.classList.add('dragging');
                document.body.style.cursor = 'ew-resize';
                e.preventDefault();
            });
            if (!edge) grip.addEventListener('dblclick', () => {
                this.setSideWidth(side, null);
                this.saveUiPrefs();
            });
        }
    },

    // px, or null for the sidebar's own width
    setSideWidth(side, px) {
        const [lo, hi] = this.SIDEBARS[side];
        const root = document.documentElement.style;
        if (px === null || px === undefined) {
            delete this.uiPrefs.sides[side];
            root.removeProperty(`--side-${side}`);
            return;
        }
        this.uiPrefs.sides[side] = Math.max(lo, Math.min(hi, Math.round(px)));
        root.setProperty(`--side-${side}`, `${this.uiPrefs.sides[side]}px`);
    },

    // A sidebar just shown or hidden slides in from its edge of the window,
    // or out to it (style.css: side-in, side-out). In jEditor's own look
    // only, and not with Settings → Animations off or Reduce motion: then
    // it's simply there or gone.
    slideSide(panel, shown) {
        const root = document.documentElement;
        panel.classList.remove('side-in', 'side-out');
        if (root.dataset.skin || root.dataset.motion === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
        const cls = shown ? 'side-in' : 'side-out';
        void panel.offsetWidth; // a slide straight after another starts afresh
        panel.classList.add(cls);
        const done = (e) => {
            if (e.target !== panel) return;
            panel.classList.remove(cls);
            panel.removeEventListener('animationend', done);
            panel.removeEventListener('animationcancel', done);
        };
        panel.addEventListener('animationend', done);
        panel.addEventListener('animationcancel', done);
    },

    // Show on thumbnails: the flags, the edited dot, the unsaved dot, each
    // shown or not (View menu, Settings → Toolbar & keys). Only the marks:
    // flags, filters and the count work as ever
    setThumbMark(k, on) {
        this.uiPrefs.thumbMarks = { ...this.uiPrefs.thumbMarks, [k]: !!on };
        this.saveUiPrefs();
        this.applyUiPrefs();
        const el = document.getElementById('cust-mark-' + k);
        if (el) el.checked = !!on;
    },

    toggleThumbnailFit() {
        this.uiPrefs.thumbContain = !this.uiPrefs.thumbContain;
        this.saveUiPrefs();
        this.applyUiPrefs();
        // The film strip's photos: whole, or filled squares
        for (const f of this.files) if (f._stripEl) this.setStripShape(f._stripEl, this.stripShape(f));
        if (this._stripWin) this._stripWin.stale = true;
        this.centerStrip();
    },

    // ---- Task registry ----
    //
    // Every background job registers here. The pill (top-right) shows a
    // spinner plus the most recent task; hovering it lists every task. A
    // task with a window of its own (show: a disc burning) brings it back
    // when the pill is clicked.

    beginTask(key, label, show = null) {
        if (!this._tasks) this._tasks = new Map();
        if (!this._taskShow) this._taskShow = new Map();
        this._tasks.delete(key); // re-inserting moves it to "most recent"
        this._tasks.set(key, label);
        if (show) this._taskShow.set(key, show); else this._taskShow.delete(key);
        this.renderTasks();
    },

    updateTask(key, label, show = null) {
        if (this._tasks && this._tasks.has(key)) {
            this._tasks.set(key, label);
            if (show) this._taskShow.set(key, show);
            this.renderTasks();
        } else {
            this.beginTask(key, label, show);
        }
    },

    endTask(key) {
        if (this._taskShow) this._taskShow.delete(key);
        if (this._tasks && this._tasks.delete(key)) this.renderTasks();
    },

    // The pill clicked: the most recent task's window, if it has one
    showTask() {
        const keys = [...(this._tasks || new Map()).keys()];
        const show = this._taskShow && this._taskShow.get(keys[keys.length - 1]);
        if (show) show();
    },

    renderTasks() {
        const pill = this.elements.loading;
        const labelEl = this.elements.loadingText;
        const labels = [...(this._tasks || new Map()).values()];
        if (labels.length === 0) {
            pill.classList.add('hidden');
            return;
        }
        pill.classList.remove('hidden');
        const keys = [...this._tasks.keys()];
        const opens = !!(this._taskShow && this._taskShow.get(keys[keys.length - 1]));
        pill.classList.toggle('opens', opens);
        if (opens) { pill.tabIndex = 0; pill.title = 'Show it'; } else { pill.removeAttribute('tabindex'); pill.removeAttribute('title'); }
        if (!this._taskClick) {
            this._taskClick = true;
            pill.addEventListener('click', () => this.showTask());
            pill.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && pill.classList.contains('opens')) { e.preventDefault(); this.showTask(); } });
        }
        const current = labels[labels.length - 1];
        labelEl.textContent = labels.length > 1 ? `${current} (+${labels.length - 1})` : current;

        const list = this.elements.taskList;
        if (list) {
            list.innerHTML = '';
            labels.forEach(l => {
                const row = document.createElement('div');
                row.className = 'task-row';
                const spin = document.createElement('span');
                spin.className = 'task-spinner';
                const txt = document.createElement('span');
                txt.textContent = l;
                row.appendChild(spin);
                row.appendChild(txt);
                list.appendChild(row);
            });
        }
    },

    // ---- Single view: the controls above the film strip fade away ----
    //
    // A few seconds after they're shown, so the photo has the screen to
    // itself. They come back while the pointer is on or near where they
    // sit (or a button has keyboard focus), and fade again once it leaves.
    // Customize controls can turn them off altogether (uiPrefs.singleControls).

    CONTROLS_IDLE_MS: 2500,
    CONTROLS_NEAR_PX: 48,

    singleControls() {
        // Found once: the film strip they sit beside moves into Adjust and
        // Paint while those are open (modes.js), the controls don't
        if (!this._singleControls) this._singleControls = this.elements.thumbnailStrip.parentElement.querySelector('.controls');
        return this._singleControls;
    },

    initControlsAutoHide() {
        const el = this.singleControls();
        if (!el) return;
        document.addEventListener('pointermove', (e) => {
            if (this.viewMode !== 'single' || el.classList.contains('hidden') || el.classList.contains('off')) return;
            const r = el.getBoundingClientRect(), pad = this.CONTROLS_NEAR_PX;
            const near = e.clientX >= r.left - pad && e.clientX <= r.right + pad &&
                e.clientY >= r.top - pad && e.clientY <= r.bottom + pad;
            if (near) this.showControls();
            else if (this._controlsHeld) this.idleControls();
        }, { passive: true });
        // Touch: a tap on the photo brings them back for a while
        this.elements.imageContainer.addEventListener('pointerdown', (e) => {
            if (e.pointerType !== 'mouse' && this.viewMode === 'single') this.showControls(false);
        });
        el.addEventListener('focusin', () => this.showControls());
        el.addEventListener('focusout', () => this.idleControls());
    },

    // hold: stay up until idleControls (pointer near); otherwise fade later
    showControls(hold = true) {
        const el = this.singleControls();
        if (!el) return;
        el.classList.remove('idle');
        clearTimeout(this._controlsTimer);
        this._controlsHeld = hold;
        if (!hold) this.idleControls();
    },

    idleControls() {
        this._controlsHeld = false;
        clearTimeout(this._controlsTimer);
        this._controlsTimer = setTimeout(() => {
            const el = this.singleControls();
            if (el && !el.contains(document.activeElement)) el.classList.add('idle');
        }, this.CONTROLS_IDLE_MS);
    },

    // Shown or hidden for the session, in Photos, Adjust and Paint alike
    // (setView keeps it so; modes.js moves the strip into Adjust and Paint)
    // It's the viewer's (and Adjust's and Paint's): never over or under the
    // grid. Turned on or off while the grid shows (leaving full screen
    // there, say), only the setting changes, for the next photo opened
    toggleThumbnailStrip() {
        const strip = this.elements.thumbnailStrip;
        const show = !!this._stripOff;
        this._stripOff = !show;
        const inGrid = this.viewMode === 'grid' && (typeof Modes === 'undefined' || Modes.current() === 'photos');
        strip.classList.toggle('hidden', !show || inGrid);
        if (this.elements.stripResize) this.elements.stripResize.classList.toggle('hidden', !show || inGrid);
        this.elements.btnToggleStrip.setAttribute('aria-pressed', String(show));
        this.elements.btnToggleStrip.blur(); // Release focus to restore keyboard shortcuts
    },

    // Wheel / trackpad pinch: each notch zooms by the same factor, centered
    // on the pointer, from 10% of fit up to huge pixels
    handleZoom(e) {
        if (this.viewMode !== 'single') return;
        if (this.cropState.active) return; // Disable zoom while cropping
        e.preventDefault();
        let dy = e.deltaY;
        if (e.deltaMode === 1) dy *= 16;       // lines
        else if (e.deltaMode === 2) dy *= 400; // pages
        // On a Mac, as its own apps do (wheel.js): a pinch zooms, two fingers
        // move a zoomed photo about, a mouse's wheel zooms. Fingers follow at
        // once (no easing behind them)
        if (Host.mac()) {
            const kind = Wheel.kind(e);
            if (kind === 'pinch') {
                this.followFingers();
                this.zoomTo(this.zoom * Math.exp(-Math.max(-60, Math.min(60, dy)) * 0.01), e.clientX, e.clientY);
                return;
            }
            if (kind === 'trackpad') {
                if (!this.currentFile) return;
                this.followFingers();
                this.panX -= e.deltaX;
                this.panY -= e.deltaY;
                this.updateImageTransform();
                return;
            }
        }
        dy = Math.max(-300, Math.min(300, dy));
        this.zoomTo(this.zoom * Math.exp(-dy * 0.002), e.clientX, e.clientY);
    },

    // The photo moves with the fingers (or the mouse dragging it) as they
    // go, without the short easing the wheel's steps get; back to that a
    // moment after they stop
    followFingers() {
        const img = this.elements.currentImage;
        img.classList.add('follow');
        clearTimeout(this._followTimer);
        this._followTimer = setTimeout(() => { if (!this.isPanning) img.classList.remove('follow'); }, 160);
    },

    // ---- Zoom ----
    //
    // this.zoom is relative to fit (1 = the whole photo on screen). It goes
    // up to 3200% of the photo's own pixels, like Photoshop. Past 100% the
    // pixels are drawn as sharp squares, never smoothed; below it, scaling
    // down is smoothed (otherwise fine detail shimmers).

    MAX_PIXEL_ZOOM: 32,  // screen pixels per photo pixel, at most
    PIXELATED_FROM: 1,   // sharp pixels as soon as they're bigger than screen pixels

    // The zoom at which one photo pixel is one screen pixel (0 if unknown).
    // Measured on the image on screen, which is always the right way round
    // (a size remembered from before a rotation may not be); a screen-sized
    // preview is scaled up by how much bigger the original is.
    oneToOneZoom() {
        const img = this.elements.currentImage, f = this.currentFile;
        if (!f || this._displayFile !== f || !img.offsetWidth || !img.naturalWidth) return 0;
        let originalPerShown = 1;
        if (!this.showingOriginal()) {
            if (!f._dims) return 0;
            originalPerShown = Math.max(f._dims.w, f._dims.h) / Math.max(img.naturalWidth, img.naturalHeight);
        }
        return img.naturalWidth * originalPerShown / (this.layoutSize(img).w * this.currentFitScale());
    },

    // The photo's laid-out size, to the subpixel (offsetWidth is whole
    // pixels: at 3200% a quarter pixel there is eight on screen)
    layoutSize(img) {
        const cs = getComputedStyle(img);
        const w = parseFloat(cs.width), h = parseFloat(cs.height);
        return { w: w > 0 ? w : img.offsetWidth, h: h > 0 ? h : img.offsetHeight };
    },

    // The original file's pixels are on screen (not a preview or thumbnail)
    showingOriginal() {
        return this._displayKind === 'full' && !this.elements.currentImage._isPreview;
    },

    maxZoom() {
        return Math.max(8, (this.oneToOneZoom() || 1) * this.MAX_PIXEL_ZOOM);
    },

    // Zoom to `target`, keeping the screen point (x, y) where it is; the
    // middle of the view when no point is given. At every zoom, Fit too: a
    // photo moved by hand stays where it was put (the owner: "it should
    // stay where u move it then reset when u leave the photo"). Fit itself
    // (0, or double-click back) puts it back in the middle: reset
    zoomTo(target, x = null, y = null, { reset = false } = {}) {
        if (this.viewMode !== 'single' || this.cropState.active || !this.currentFile) return;
        const img = this.elements.currentImage;
        const box = this.viewBox();
        if (x === null) { x = box.left + box.width / 2; y = box.top + box.height / 2; }
        target = Math.max(0.1, Math.min(this.maxZoom(), target));
        if (reset || !img.offsetWidth) {
            this.zoom = target;
            this.panX = 0;
            this.panY = 0;
        } else {
            // Where the photo's center is: the container centers it, plus the
            // pan. Worked out rather than measured, so a zoom still animating
            // can't throw the anchor off (and exact to the subpixel)
            const cx = box.left + box.width / 2 + this.panX;
            const cy = box.top + box.height / 2 + this.panY;
            const s = this.zoom * this.currentFitScale();
            const size = this.layoutSize(img);
            const hw = size.w * s / 2, hh = size.h * s / 2;
            const dx = Math.max(-hw, Math.min(hw, x - cx)), dy = Math.max(-hh, Math.min(hh, y - cy));
            const k = target / this.zoom;
            this.panX += dx * (1 - k);
            this.panY += dy * (1 - k);
            this.zoom = target;
        }
        this.elements.imageContainer.style.cursor = 'grab';
        this.updateImageTransform();
        if (this.zoom > 1) this.ensureFullRes();
        this.showZoomLevel();
    },

    // A brief readout of the zoom: % of the photo's own pixels
    showZoomLevel() {
        const el = document.getElementById('zoom-level');
        if (!el) return;
        const one = this.oneToOneZoom();
        el.textContent = Math.abs(this.zoom - 1) < 0.005 ? 'Fit'
            : one ? `${Math.round(this.zoom / one * 100)}%` : `${this.zoom.toFixed(1)}×`;
        el.classList.add('visible');
        clearTimeout(this._zoomLevelTimer);
        this._zoomLevelTimer = setTimeout(() => el.classList.remove('visible'), 900);
    },

    // Double-click: at fit, zoom in to 100% (one photo pixel per screen
    // pixel, at least 2×) on the spot clicked; zoomed in or out, back to fit
    handleDoubleClickZoom(e) {
        if (this.viewMode !== 'single' || this.cropState.active || !this.currentFile) return;
        if (e.target.closest && e.target.closest('button, input, select, a')) return;
        const img = this.elements.currentImage;
        if (!img.offsetWidth) return;
        e.preventDefault();
        if (window.getSelection) window.getSelection().removeAllRanges();

        // At fit: in to 100% (at least 2×) on the spot clicked; otherwise back to fit
        const target = Math.abs(this.zoom - 1) < 0.01 ? Math.max(2, this.oneToOneZoom() || 2.5) : 1;

        // A gentler transition than the wheel's for the big jump
        img.classList.add('zoom-animate');
        clearTimeout(this._zoomAnimTimer);
        this._zoomAnimTimer = setTimeout(() => img.classList.remove('zoom-animate'), 260);
        this.zoomTo(target, e.clientX, e.clientY, { reset: target === 1 });
    },

    // CSS rotation on the photo: rotation saved to disk after these pixels
    // were read, plus what is still being written or queued
    currentCssRotation() {
        const img = this.elements.currentImage;
        const f = this.currentFile;
        const readAt = this._displayFile === f && img._savedAtRead !== undefined
            ? img._savedAtRead : (f._savedRotationTotal || 0);
        // A kept rotation (kept in jEditor, edits.js): the picture on screen turns
        // while the turned version is made (turnHeld), then that replaces it
        const held = this._displayFile === f ? (f._turnHeldView || 0) : 0;
        return ((f._savedRotationTotal || 0) - readAt) + (f.savingRotation || 0) + (f.pendingRotation || 0) + held;
    },

    // Kept rotations turn what's on screen first, as an immediate rotation
    // does, and the redrawn photo takes over once it's ready: without this
    // the photo just jumped (dimmed, then redrawn)
    turnHeld(files, deg) {
        for (const f of files) {
            f._turnHeld = (f._turnHeld || 0) + deg;
            for (const holder of [f._gridEl, f._stripEl]) {
                const img = holder && holder.isConnected && holder.querySelector(':scope > img');
                if (img && img.src && img.src !== this.BLANK_THUMB) this.turnThumb(img, f._turnHeld);
            }
            if (this.currentFile === f && this.viewMode === 'single' && this._displayFile === f) {
                f._turnHeldView = (f._turnHeldView || 0) + deg;
                this.updateImageTransform();
            }
        }
    },

    // With no photos at all, what needs a photo is greyed out rather than
    // live and doing nothing (audit A13)
    NEEDS_PHOTO: ['btn-info', 'btn-crop', 'btn-adjust', 'btn-paint', 'btn-toggle-view', 'btn-fullscreen', 'btn-dupes', 'btn-convert'],
    syncNoPhotos() {
        const none = !this.files.length;
        for (const id of this.NEEDS_PHOTO) {
            const b = document.getElementById(id);
            if (b) b.disabled = none;
        }
    },

    // An empty grid says why, with a button for the way out
    emptyState(files, folderTiles) {
        if (files.length || folderTiles.length) return null;
        const grid = this.elements.gridView.classList;
        const scan = Host.has('scan') && typeof Scan !== 'undefined';
        let text, actions = [];
        if (grid.contains('grid-no-match')) {
            text = 'No photos match the search or the flag filter.';
            actions.push(['Clear search', () => {
                if (Flags.filter) Flags.setFilter(null);
                Flags.setQuery('');
            }, true]);
        } else if (grid.contains('grid-empty-project')) {
            text = Host.say(scan
                ? 'No photos here yet. Scan into this project, or add photos in {files}: they show up as they arrive.'
                : 'No photos here yet. Add some in {files}, or drop them here, and they show up as they arrive.');
            if (scan) actions.push(['Scan', () => Scan.open(), true]);
            const path = typeof Places !== 'undefined' && Places.current();
            if (Host.has('reveal') && path) actions.push([Host.say('Show in {files}'), () => Host.get().reveal(path)]);
        } else if (grid.contains('grid-empty')) {
            text = 'No photos here yet. Drag photos onto this folder in the folder list, or select some in All photos and press M.';
            actions.push(['All photos', () => Folders.setScope(null)]);
        } else return null;
        const box = document.createElement('div');
        box.className = 'grid-empty-box';
        if (grid.contains('grid-empty-project')) {
            // A picture in the app's own line style: photos waiting
            box.insertAdjacentHTML('beforeend', '<svg class="grid-empty-art" viewBox="0 0 64 64" aria-hidden="true"><rect x="14" y="10" width="40" height="32" rx="5"/><rect x="8" y="18" width="40" height="32" rx="5"/><circle cx="20" cy="29" r="3.5"/><path d="m8 44 12-11 9 8 6-5 13 11"/></svg>');
        }
        const p = document.createElement('p');
        p.textContent = text;
        box.append(p);
        if (actions.length) {
            const row = document.createElement('div');
            row.className = 'grid-empty-actions';
            for (const [label, run, primary] of actions) {
                const b = document.createElement('button');
                b.className = `btn ${primary ? 'primary' : 'secondary'} sm`;
                b.textContent = label;
                b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
                row.append(b);
            }
            box.append(row);
        }
        return box;
    },

    // Where the viewer fits the photo: its box less the room left for the
    // top pills, the same below, and Info's card (style.css: padding,
    // --head-room). A zoomed photo still fills the whole box, to the top
    // and under the card
    viewBox() {
        const c = this.elements.imageContainer, r = c.getBoundingClientRect(), cs = getComputedStyle(c);
        const t = parseFloat(cs.paddingTop) || 0, rt = parseFloat(cs.paddingRight) || 0, b = parseFloat(cs.paddingBottom) || 0;
        return { left: r.left, top: r.top + t, width: Math.max(0, r.width - rt), height: Math.max(0, r.height - t - b) };
    },

    // At odd quarter-turns the CSS-rotated image would overflow the
    // container (layout still sees the unrotated box): the scale that fits it
    currentFitScale(r = this.currentCssRotation()) {
        const img = this.elements.currentImage;
        if (((r % 180) + 180) % 180 !== 90) return 1;
        const { width: cw, height: ch } = this.viewBox();
        const { w, h } = this.layoutSize(img);
        return cw && ch && w && h ? Math.min(cw / h, ch / w) : 1;
    },

    updateImageTransform() {
        if (!this.currentFile) return;
        const r = this.currentCssRotation();
        // Past 100%, the original's pixels as sharp squares (a preview
        // standing in until the original loads stays smooth)
        const img = this.elements.currentImage;
        const one = this.showingOriginal() ? this.oneToOneZoom() : 0;
        img.classList.toggle('pixelated', one > 0 && this.zoom / one > this.PIXELATED_FROM + 1e-6);
        this.elements.currentImage.style.transform =
            `translate(${this.panX}px, ${this.panY}px) rotate(${r}deg) scale(${this.zoom * this.currentFitScale(r)})`;
    },

    handlePanStart(e) {
        if (this.viewMode !== 'single') return;
        if (this.cropState.active) return;
        // At any zoom, Fit too (the owner: "u should be able to move it
        // around with a hand no matter what zoom"): the left button, on the
        // photo's stage, not on its buttons. (Dragging the photo at Fit only
        // started the browser's own image drag, which went nowhere)
        if (e.button !== 0 || !this.currentFile) return;
        if (e.target.closest && e.target.closest('button, input, select, a, .controls')) return;

        // Prevent default to avoid text selection and the image drag
        e.preventDefault();

        this.isPanning = true;
        this.elements.currentImage.classList.add('follow');
        this.panStartX = e.clientX - this.panX;
        this.panStartY = e.clientY - this.panY;
        this.elements.imageContainer.style.cursor = 'grabbing';
    },

    handlePanMove(e) {
        if (!this.isPanning) return;

        this.panX = e.clientX - this.panStartX;
        this.panY = e.clientY - this.panStartY;
        this.updateImageTransform();
    },

    handlePanEnd() {
        if (!this.isPanning) return;
        this.isPanning = false;
        this.elements.currentImage.classList.remove('follow');
        this.elements.imageContainer.style.cursor = 'grab';
    },

    async handleDrop(e) {
        document.body.classList.remove('drag-over');
        e.preventDefault();
        // The drop's handles, asked for now: a drop's data goes once anything is awaited
        const handlesOf = (items) => items.map(item => {
            if (item.kind !== 'file') return null;
            if (typeof item.getAsFileSystemHandle === 'function') return item.getAsFileSystemHandle();
            return Promise.resolve(item.webkitGetAsEntry());
        }).filter(p => p !== null);
        let early = null;
        // Dropped over Adjust or Paint: what was done there is kept first
        if (Modes.current() !== 'photos') {
            const dropped = [...e.dataTransfer.items];
            early = { items: dropped, handles: handlesOf(dropped) };
            if (!(await Modes.leave(true))) return;
        }

        try {
            this.log('Entering handleDrop...');

            // Safety reset
            if (this.isLoading) this.isLoading = false;
            this.isLoading = true;
            this._openGen = (this._openGen || 0) + 1; // an open in progress stops

            this.cleanupURLs();
            this.files = [];
            this.dirHandle = null;

            this.beginTask('scan', 'Loading dropped items…');

            if (this.elements.dropZone) {
                this.elements.dropZone.classList.add('hidden');
            }

            const items = early ? early.items : [...e.dataTransfer.items];
            if (!items || items.length === 0) throw new Error('No items dropped.');

            this.updateTask('scan', `Processing ${items.length} items…`);
            this.log(`Processing ${items.length} items...`);

            // Try modern File System Access API first (supports writing)
            // Capture all handles/entries synchronously before DataTransfer expires
            // Modern API first (it can write), else the legacy entries
            const handlePromises = early ? early.handles : handlesOf(items);

            const droppedHandles = await Promise.all(handlePromises);

            for (const handle of droppedHandles) {
                if (!handle) continue;
                try {
                    // Check if it's a modern FileSystemHandle
                    if (handle.kind === 'directory') {
                        // jEditor's own folder: refused (its project offered)
                        if (await FolderCache.refuseData(this, handle)) {
                            this.endTask('scan');
                            // (its project, if that was opened instead, stays)
                            if (!this.dirHandle) this.openCancelled(this._openGen);
                            return;
                        }
                        // Part of an order opened before? Maybe open that instead
                        const order = droppedHandles.length === 1 && await Recents.offerOrder(handle);
                        if (order === 'cancel') {
                            this.endTask('scan');
                            return this.openCancelled(this._openGen);
                        }
                        if (order) {
                            this.endTask('scan');
                            await this.openDirectory(order.handle, { scope: order.path });
                            return;
                        }
                        // Projects inside it: one of them, or one for all
                        if (droppedHandles.length === 1 && !(await this.offerInside(handle))) {
                            this.endTask('scan');
                            if (!this.dirHandle) this.openCancelled(this._openGen);
                            return;
                        }
                        // Request persistent permission immediately to avoid per-file prompts
                        await this.verifyPermission(handle, true);
                        this.dirHandle = handle;
                        this.readOnlyMode = false;
                        if (!(await this.scanDirectory(handle, { ask: true }))) return this.openCancelled(this._openGen);
                    } else if (handle.kind === 'file') {
                        this.readOnlyMode = false;
                        if (this.isImage(handle.name)) {
                            // Capture metadata so date/size sorting works for loose files
                            const fileData = await handle.getFile();
                            this.files.push({
                                name: handle.name,
                                handle: handle,
                                size: fileData.size,
                                lastModified: fileData.lastModified
                            });
                        }
                    }
                    // Check if it's a legacy FileSystemEntry
                    else if (handle.isDirectory) {
                        this.readOnlyMode = true;
                        await this.scanEntryLegacy(handle);
                    } else if (handle.isFile) {
                        this.readOnlyMode = true;
                        await this.scanFileEntryLegacy(handle);
                    }
                } catch (err) {
                    this.log('Drop item error: ' + err.message);
                }
            }

            await this.finalizeLoad();

        } catch (err) {
            console.error('Drop error:', err);
            UI.alert({ title: 'Couldn\'t open what was dropped', message: err.message });
            this.elements.dropZone.classList.remove('hidden');
            this.endTask('scan');
        } finally {
            this.isLoading = false;
        }
    },

    // Image files on their own, not a folder (Paint's Open a file): edited
    // in place, as dropped files are
    async openFileHandles(handles) {
        this._openGen = (this._openGen || 0) + 1;
        // One photo opened in Adjust or Paint: the Recent print on the home page
        const mode = typeof Modes !== 'undefined' ? Modes.next : null;
        this.isLoading = true;
        try {
            this.cleanupURLs();
            this.files = [];
            this.dirHandle = null;
            this.readOnlyMode = false;
            this.beginTask('scan', 'Opening…');
            this.elements.dropZone.classList.add('hidden');
            for (const h of handles) {
                if (!h || !this.isImage(h.name) || Raw.is(h.name) || Codec.isHeif(h.name)) continue;
                const f = await h.getFile();
                this.files.push({ name: h.name, handle: h, size: f.size, lastModified: f.lastModified });
            }
            await this.finalizeLoad();
            if (handles.length === 1 && this.files.length === 1 && ['adjust', 'paint'].includes(mode)) Recents.rememberPhoto(handles[0], mode);
        } catch (err) {
            console.error('Opening files failed:', err);
            UI.alert({ title: 'Couldn\'t open that', message: err.message });
            this.elements.dropZone.classList.remove('hidden');
            this.endTask('scan');
        } finally {
            this.isLoading = false;
        }
    },

    async finalizeLoad() {
        try {
            // The dates taken kept with the project (sort-keys.js), so a
            // project sorted by date taken opens in that order at once
            await SortKeys.loadFor(800);
            // Sort initial files
            this.sortFiles(false); // pass false to avoid re-rendering twice
            // Edits kept until saved: the thumbnails are made with them
            await Edits.loadFor(1500);
            // A folder's first time: whether it keeps edits until saved (first-open.js)
            setTimeout(() => FirstOpen.afterLoad(), 0);

            if (this.files.length > 0) {
                this.showToast(`Loaded ${this.files.length.toLocaleString()} photo${this.files.length === 1 ? '' : 's'}`, 2500, null, null, { kind: 'load' });
                this.showProject();

                // Force focus settings
                this.elements.mainInterface.setAttribute('tabindex', '-1');
                this.elements.mainInterface.focus();

                this.renderThumbnails();
                this.renderGrid(); // Prepare grid
                // setView shows the right container and loads the photo;
                // calling loadFile alone left #image-container hidden, so a
                // freshly opened folder showed a blank screen.
                this.selection.clear();
                this.currentFile = this.files[0];
                // Opened as part of an order: the grid, at the folder picked
                const scope = this._openScope;
                this._openScope = null;
                if (scope !== null && scope !== undefined && Folders.map.has(scope)) {
                    this.viewMode = 'grid';
                    Folders.lastScope = scope;
                    Folders.scope = scope;
                    this.currentFile = Folders.viewFiles()[0] || this.files[0];
                    if (!Folders.inView(this.currentFile)) Folders.scope = null;
                    this.renderThumbnails();
                    this.renderGrid();
                    this.setCurrent(this.currentFile); // the top bar too: only the viewer sets it by itself
                }
                this.setView(this.viewMode);

                // Warm the entire preview cache in the background so grid
                // scrolling only ever hits already-generated thumbnails
                this.precacheThumbnails();

                // Top of Recent on the start screen (the Photos library too:
                // a stack of its photos, opened again from there)
                if (this.dirHandle && (!this.fixedFiles || this.library)) Recents.remember(this.dirHandle);

                // Flags saved with the order, then keep an eye on the folder
                // (not the Photos library's: it isn't a folder)
                await Flags.load();
                Notes.load();
                if (!this.library) Watch.start();
                const nested = this._nestedJeditor || [];
                this._nestedJeditor = null;
                // Projects inside it, taken in (offerInside): kept by the app
                const taken = this._takeIn && this._takeIn.dir === this.dirHandle ? this._takeIn : null;
                this._takeIn = null;
                if (taken && !this.fixedFiles) {
                    const all = FolderCache.native() ? await Recents.within_(FolderCache.native().dataDir(), 2000, null) : null;
                    for (const t of taken.inner) {
                        if (t.store && all) nested.push({ path: t.rel, parent: all, handles: [t.store], stored: true });
                        if (t.rec) Recents.forget(t.rec.id).catch(() => { });
                    }
                }
                if (nested.length && this.dirHandle && !this.fixedFiles) FolderCache.absorbNested(this, nested);
                Modes.afterLoad();
            } else if (this.dirHandle && !this.fixedFiles) {
                // No photos yet: it opens anyway, to scan into, make folders
                // in, or fill from elsewhere (they show up as they land)
                this._openScope = null;
                this.selection.clear();
                this.currentFile = null;
                this.showProject();
                this.elements.mainInterface.setAttribute('tabindex', '-1');
                this.elements.mainInterface.focus();
                this.renderThumbnails();
                this.renderGrid();
                this.setView('grid');
                Folders.showEmptyHeader();
                Recents.remember(this.dirHandle);
                await Flags.load();
                Notes.load();
                Watch.start();
            } else {
                const library = this.library;
                // Back to home with nothing open, so opening it again (once
                // there's something in it, or access is allowed) isn't
                // taken for opening what's already open (places.js: open)
                this.showHome();
                UI.alert(library ? {
                    title: 'No photos found',
                    message: 'There are no photos in the Photos library that jEditor can see. If you only allowed some of them, choose more in System Settings → Privacy & Security → Photos.'
                } : {
                    title: 'No photos found',
                    message: 'There are no JPEG, PNG, WebP or GIF files in that folder or its subfolders. Choose another folder.'
                });
            }
        } catch (err) {
            console.error('Error finalizing load:', err);
            UI.alert({ title: 'Something went wrong opening the folder', message: String(err.message || err) });
            // The photos are on screen already: they stay, with home hidden.
            // Not yet: home, with nothing open
            if (this.elements.mainInterface.classList.contains('hidden')) this.showHome();
        } finally {
            this.endTask('scan');
            this.isLoading = false;
        }
    },

    async scanEntryLegacy(entry) {
        if (entry.isFile) {
            await this.scanFileEntryLegacy(entry);
        } else if (entry.isDirectory) {
            const reader = entry.createReader();
            const readEntries = () => new Promise((resolve, reject) => {
                reader.readEntries(resolve, reject);
            });

            try {
                let entries = [];
                let batch = await readEntries();
                while (batch.length > 0) {
                    entries = entries.concat(batch);
                    batch = await readEntries();
                }

                for (const child of entries) {
                    await this.scanEntryLegacy(child);
                }
            } catch (err) {
                console.warn('Error reading legacy dir:', err);
            }
        }
    },

    async scanFileEntryLegacy(entry) {
        if (!this.isImage(entry.name)) return;
        try {
            // Await metadata so files are registered BEFORE the initial sort/render
            const fileData = await new Promise((resolve, reject) => entry.file(resolve, reject));
            const wrapper = {
                kind: 'file',
                name: entry.name,
                size: fileData.size,
                lastModified: fileData.lastModified,
                getFile: () => new Promise((resolve, reject) => entry.file(resolve, reject)),
                createWritable: async () => {
                    throw new Error('Saving not supported in legacy mode. Please Use a modern browser or Drop Folder again.');
                }
            };
            this.files.push({
                name: entry.name,
                handle: wrapper,
                size: fileData.size,
                lastModified: fileData.lastModified
            });
        } catch (err) {
            this.log('Legacy metadata error: ' + err.message);
        }
    },

    // Load every photo in the folder and the folders inside it. Folders are
    // listed several at a time (see Watch.walk), which matters most on a
    // network drive where each listing is a round trip.
    // ask: a folder being opened, which asks first when it's huge (false:
    // not opened). openTimes: how long each step took, for the log and
    // test/huge-folder.perf.js
    async scanDirectory(dirHandle, { ask = false } = {}) {
        // Another folder opened meanwhile: this one stops adding photos
        const gen = this._openGen;
        // Paths already loaded, so nothing is added twice
        const seen = new Set(this.files.map(f => f.relPath || f.name));
        this.updateTask('scan', 'Scanning folder…');
        let t = performance.now();
        const listings = await Watch.walk([{ path: '', handle: dirHandle }], true);
        this.openTimes = { list: Math.round(performance.now() - t) };
        if (gen !== this._openGen) return true;
        const pending = [];
        // A subfolder opened on its own before has a .jeditor of its own:
        // merged into the order's once the folder is open (finalizeLoad). In
        // the Windows app the order's own .jeditor goes too: its contents
        // move into the app's storage on the PC (folder-cache.js).
        this._nestedJeditor = [];
        for (const [dir, l] of listings) {
            if (!l || l.failed) continue;
            if ((dir || FolderCache.native()) && l.own && l.own.length) this._nestedJeditor.push({ path: dir, parent: l.handle, handles: l.own });
            Folders.register(dir, l.handle);
            for (const [name, entry] of l.files) {
                const relPath = Folders.join(dir, name);
                if (seen.has(relPath)) continue;
                seen.add(relPath);
                pending.push({ entry, relPath, parentDir: l.handle });
            }
        }
        this.openStep(gen, `${pending.length} photos found in ${this.openTimes.list} ms; reading their sizes and dates`);
        if (ask && !(await this.askHuge(pending.length))) return false;
        // Size and date, read several at a time
        t = performance.now();
        const BATCH = 128;
        for (let i = 0; i < pending.length; i += BATCH) {
            const batch = pending.slice(i, i + BATCH);
            // A photo in the Photos library says its size and date without being read (peek)
            const datas = await Promise.all(batch.map(p => (typeof p.entry.peek === 'function' ? Promise.resolve(p.entry.peek()) : p.entry.getFile()).catch(() => null)));
            // A photo a scanner is writing right now is left for the folder
            // watch to add once it's whole (only just-changed files are checked)
            // (a library photo is always whole)
            const whole = await Promise.all(datas.map((d, j) => d && Date.now() - d.lastModified < Watch.SETTLED_MS
                ? Watch.whole(d, batch[j].entry, batch[j].entry.name) : true));
            if (gen !== this._openGen) return;
            batch.forEach(({ entry, relPath, parentDir }, j) => {
                const fileData = datas[j];
                if (!fileData || !whole[j]) return;
                this.files.push({
                    name: entry.name,
                    relPath,
                    parentDir,
                    handle: entry,
                    size: fileData.size,
                    lastModified: fileData.lastModified
                });
            });
            this.updateTask('scan', `Scanning folder… ${this.files.length} images`);
        }
        this.openTimes.stat = Math.round(performance.now() - t);
        return true;
    },

    // A folder of more photos than Settings → Projects says (2,000 to start
    // with) asks before it opens, as opening it takes a while: Open,
    // Cancel, or Don't ask again (which opens it)
    async askHuge(n) {
        const limit = this.uiPrefs.hugeFolder;
        if (!limit || n <= limit) return true;
        this.endTask('scan');
        const choice = await UI.choose({
            title: 'Open this folder?',
            message: `This folder has ${n.toLocaleString()} photos. Opening it may take a while. Open it anyway?`,
            ok: 'Open',
            alt: 'Don\'t ask again'
        });
        if (choice === 'alt') {
            this.uiPrefs.hugeFolder = 0;
            this.saveUiPrefs();
            const input = document.getElementById('cust-huge-folder');
            if (input) input.value = '';
        }
        if (!choice) return false;
        this.beginTask('scan', 'Scanning folder…');
        return true;
    },

    // The project on screen, home hidden: every way in (a folder, a project,
    // a drive, the Photos library, photos dropped) comes through here, so
    // home never stays over the grid (the owner's beta 173 on a Mac: the
    // Photos library's grid under the home page)
    showProject() {
        const sheet = document.getElementById('home-places');
        if (sheet) sheet.classList.add('hidden');
        this.elements.dropZone.classList.add('hidden');
        this.elements.mainInterface.classList.remove('hidden');
        // Picked on home to scan or capture into (start.js: capture): on
        // into Scan or Camera, once it's open
        const after = this._afterOpen;
        this._afterOpen = null;
        if (after && Date.now() - after.at < 5 * 60 * 1000 && this.dirHandle && !this.fixedFiles) {
            setTimeout(() => { if (after.mode === 'scan') Scan.open(); else Camera.open(); }, 0);
        }
    },

    // Home, with nothing open
    showHome() {
        this._afterOpen = null;
        this.files = [];
        this.dirHandle = null;
        this.currentFile = null;
        this.elements.mainInterface.classList.add('hidden');
        this.elements.dropZone.classList.remove('hidden');
        if (typeof Places !== 'undefined' && Places.apply) Places.apply();
    },

    // A huge folder not opened after all: back to the start screen
    openCancelled(gen) {
        if (gen !== this._openGen) return;
        this._afterOpen = null;
        this.isLoading = false;
        this.files = [];
        this.dirHandle = null;
        this.endTask('scan');
        this.elements.mainInterface.classList.add('hidden');
        this.elements.dropZone.classList.remove('hidden');
    },

    // R: new photos come in, photos removed elsewhere go, edited ones are
    // updated (see watch.js)
    async refreshFolder() {
        if (!this.dirHandle) return;
        this.log('Manual Refresh Started');
        await Watch.rescan();
    },

    // Legacy drag-and-drop gives read-only files. Say so up front instead
    // of letting an edit run and fail at the save.
    // files: it adds, moves, renames or removes photos, which the Photos
    // library's aren't (their edits are saved back into Photos)
    ensureWritable({ files = false } = {}) {
        if (files && this.library) {
            this.showToast('Photos in the Photos library are renamed, moved and deleted in Photos. Edits made here are saved back into it', 5000);
            return false;
        }
        if (!this.readOnlyMode) return true;
        this.showToast('These photos were opened read-only — use Open folder to edit and save', 4000);
        return false;
    },

    isImage(name) {
        return /\.(jpg|jpeg|png|webp|gif|avif|jxl|tiff?|heic|heif|hif)$/i.test(name) || Raw.is(name);
    },

    // The photo's bytes to decode: the file, a RAW's own JPEG (raw.js), or
    // a JPEG XL, HEIC or TIFF decoded where the engine can't (codec.js).
    // Never for writing: a RAW or a HEIC is never written
    async readImage(file) {
        const data = await file.handle.getFile();
        if (Codec.decoded(file.name)) return Codec.showable(data);
        if (!Raw.is(file.name)) return data;
        const jpeg = await Raw.preview(data);
        if (!jpeg) throw new Error('no preview found in this RAW file');
        return jpeg;
    },

    // Position of the current photo among the ones being shown (one
    // folder's, or all of them)
    getCurrentIndex() {
        return this.viewFiles().indexOf(this.currentFile);
    },

    // The photos the grid, film strip and arrow keys go through
    viewFiles() {
        return Folders.viewFiles();
    },

    // "3 / 48" in the header
    updateFileCount() {
        const view = this.viewFiles();
        const i = view.indexOf(this.currentFile);
        this.elements.fileCount.textContent = i === -1 ? `${view.length.toLocaleString()} photos` : `${i + 1} / ${view.length}`;
    },

    // Degrees of CSS rotation a thumbnail needs on top of its cached bitmap:
    // rotation already saved to disk but not baked into that bitmap (lag),
    // plus rotation currently being written, plus rotation still queued.
    // (The single view tracks the same per displayed element — see
    // updateImageTransform.)
    getDisplayRotation(file, kind = 'thumb') {
        if (!file) return 0;
        return (file.thumbLag || 0) + (file.savingRotation || 0) + (file.pendingRotation || 0);
    },

    // ---- File info ----

    // Full display path of a file: root folder + relative path when known
    getDisplayPath(file) {
        if (!file) return '';
        const rel = file.relPath || file.name;
        return this.dirHandle ? `${this.dirHandle.name}/${rel}` : rel;
    },

    formatBytes(n) {
        if (!(n >= 0)) return '—';
        if (n < 1024) return `${n} B`;
        if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
        if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 100 * 1024 * 1024 ? 2 : 1)} MB`;
        return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    },

    // Read Make / Model / DateTimeOriginal from a JPEG's EXIF block.
    // Returns { make, model, dateTaken: Date|null } or null.
    readJpegExifInfo(buffer) {
        try {
            const view = new DataView(buffer);
            if (view.byteLength < 4 || view.getUint16(0) !== 0xFFD8) return null;

            let offset = 2;
            let tiff = -1;
            while (offset + 4 <= view.byteLength) {
                const marker = view.getUint16(offset);
                if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA || marker === 0xFFD9) break;
                const size = view.getUint16(offset + 2);
                if (size < 2) break;
                if (marker === 0xFFE1 && offset + 10 <= view.byteLength &&
                    view.getUint32(offset + 4) === 0x45786966 && view.getUint16(offset + 8) === 0) {
                    tiff = offset + 10;
                    break;
                }
                offset += 2 + size;
            }
            if (tiff === -1) return null;
            return this.readTiffInfo(view, tiff);
        } catch (e) {
            return null;
        }
    },

    // The same from a TIFF block at `tiff` in `view` (any format's EXIF)
    readTiffInfo(view, tiff) {
        try {
            const bo = view.getUint16(tiff);
            const le = bo === 0x4949;
            if (!le && bo !== 0x4D4D) return null;
            if (view.getUint16(tiff + 2, le) !== 0x002A) return null;

            const readAscii = (entry) => {
                const count = view.getUint32(entry + 4, le);
                if (count === 0 || count > 512) return null;
                const at = count <= 4 ? entry + 8 : tiff + view.getUint32(entry + 8, le);
                if (at + count > view.byteLength) return null;
                let s = '';
                for (let i = 0; i < count; i++) {
                    const c = view.getUint8(at + i);
                    if (c === 0) break;
                    s += String.fromCharCode(c);
                }
                return s.trim() || null;
            };

            const scanIfd = (ifd, wanted, out) => {
                if (ifd + 2 > view.byteLength) return;
                const count = view.getUint16(ifd, le);
                for (let i = 0; i < count; i++) {
                    const entry = ifd + 2 + i * 12;
                    if (entry + 12 > view.byteLength) return;
                    const tag = view.getUint16(entry, le);
                    if (wanted.includes(tag)) out[tag] = entry;
                }
            };

            const ifd0 = {};
            scanIfd(tiff + view.getUint32(tiff + 4, le), [0x010F, 0x0110, 0x8769], ifd0);

            const result = {
                make: ifd0[0x010F] ? readAscii(ifd0[0x010F]) : null,
                model: ifd0[0x0110] ? readAscii(ifd0[0x0110]) : null,
                dateTaken: null
            };

            // A number (SHORT, LONG) or a fraction (RATIONAL, SRATIONAL)
            const readNum = (entry) => {
                const type = view.getUint16(entry + 2, le);
                if (type === 3) return view.getUint16(entry + 8, le);
                if (type === 4) return view.getUint32(entry + 8, le);
                if (type !== 5 && type !== 10) return null;
                const at = tiff + view.getUint32(entry + 8, le);
                if (at + 8 > view.byteLength) return null;
                const n = type === 5 ? view.getUint32(at, le) : view.getInt32(at, le);
                const d = type === 5 ? view.getUint32(at + 4, le) : view.getInt32(at + 4, le);
                return d ? n / d : null;
            };

            if (ifd0[0x8769]) {
                const exifIfd = {};
                // Taken; and for Info, how: exposure time, f-number, ISO,
                // exposure bias, focal length, lens
                scanIfd(tiff + view.getUint32(ifd0[0x8769] + 8, le), [0x9003, 0x829A, 0x829D, 0x8827, 0x9204, 0x920A, 0xA434], exifIfd);
                const num = (tag) => (exifIfd[tag] ? readNum(exifIfd[tag]) : null);
                result.exposure = num(0x829A);
                result.fNumber = num(0x829D);
                result.iso = num(0x8827);
                result.bias = num(0x9204);
                result.focal = num(0x920A);
                result.lens = exifIfd[0xA434] ? readAscii(exifIfd[0xA434]) : null;
                if (exifIfd[0x9003]) {
                    const raw = readAscii(exifIfd[0x9003]); // "YYYY:MM:DD HH:MM:SS"
                    const m = raw && raw.match(/^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
                    // "0000:00:00 00:00:00" is a camera with no clock set: no date
                    if (m && +m[1] >= 1900 && +m[2] >= 1 && +m[3] >= 1) result.dateTaken = new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
                }
            }
            return result;
        } catch (e) {
            return null;
        }
    },

    // EXIF metadata cached per file; only the file head is read
    async getExifInfo(file) {
        if (file._exif !== undefined) return file._exif;
        // A read in progress is shared, not answered with "none" meanwhile
        if (file._exifReading) return file._exifReading;
        file._exifReading = (async () => {
            let info = null;
            if (/\.jpe?g$/i.test(file.name)) {
                try {
                    const fileData = await file.handle.getFile();
                    const head = await fileData.slice(0, 256 * 1024).arrayBuffer();
                    info = this.readJpegExifInfo(head);
                } catch (e) { /* none */ }
            } else if (/\.(webp|avif|jxl|png|tiff?)$/i.test(file.name)) {
                // Their EXIF can be anywhere (a WebP's comes after the picture,
                // a TIFF's tags often after its pixels). A very big TIFF: its
                // start only
                try {
                    const data = await file.handle.getFile();
                    const tiff = ImageMeta.exifOf(new Uint8Array(await (data.size > 64 * 1024 * 1024 ? data.slice(0, 1024 * 1024) : data).arrayBuffer()));
                    if (tiff) info = this.readTiffInfo(new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength), 0);
                } catch (e) { /* none */ }
            }
            file._exif = info;
            file._exifReading = null;
            return info;
        })();
        return file._exifReading;
    },

    // The info panel (I): the photo in single view; in the grid, the folder
    // being shown, or the selection when several photos are selected.
    // target: { file } or { folder: path } to show one in particular (File
    // Info / Folder Info in the right-click menus) until the grid changes.
    toggleInfoPanel(forceOpen = null, target = null) {
        const panel = this.elements.infoPanel;
        if (!panel) return;
        const open = forceOpen !== null ? forceOpen : panel.classList.contains('hidden');
        // What's typed in Edit is saved as Info closes (meta-editor.js)
        if (!open && typeof MetaEditor !== 'undefined') MetaEditor.leave();
        panel.classList.toggle('hidden', !open);
        // The photo moves over to fit beside it (style.css: info-open)
        const ui = document.getElementById('main-interface');
        if (ui && ui.classList.contains('info-open') !== open) {
            ui.classList.toggle('info-open', open);
            requestAnimationFrame(() => dispatchEvent(new Event('resize')));
        }
        if (open && History.isOpen()) History.toggle(false);
        if (open && Notes.isOpen()) Notes.toggle(false);
        this._infoOpen = open;
        this._infoTarget = open ? target : null;
        if (open) this.refreshInfoPanel();
    },

    refreshInfoPanel() {
        if (!this._infoOpen) return;
        // Info's Edit (meta-editor.js): the form stays while it's the same photos
        const editing = typeof MetaEditor !== 'undefined';
        if (editing && MetaEditor.keeps(this.infoFiles())) return;
        if (editing) MetaEditor.button(this.infoFiles());
        const t = this._infoTarget;
        if (t && t.file && this.files.includes(t.file)) return this.fillInfoPanel(t.file);
        if (t && typeof t.folder === 'string') return this.fillFolderInfo({ folder: t.folder });
        if (this.viewMode === 'single') return this.fillInfoPanel(this.currentFile);
        if (this.selection.size > 1) return this.fillFolderInfo({ files: [...this.selection] });
        return this.fillFolderInfo({ folder: Folders.scope });
    },

    // The photos Info is about (null for a folder or the project)
    infoFiles() {
        const t = this._infoTarget;
        if (t && t.file) return this.files.includes(t.file) ? [t.file] : null;
        if (t && typeof t.folder === 'string') return null;
        if (this.viewMode === 'single') return this.currentFile ? [this.currentFile] : null;
        if (this.selection.size > 1) return [...this.selection];
        return null;
    },

    // Selection changes come in bursts (a click clears and adds): one refresh
    refreshInfoSoon() {
        if (!this._infoOpen || this._infoQueued) return;
        this._infoQueued = true;
        requestAnimationFrame(() => {
            this._infoQueued = false;
            this.refreshInfoPanel();
        });
    },

    // Back to following the grid (a click, a new folder) after File Info /
    // Folder Info picked something in particular
    releaseInfoTarget() {
        if (!this._infoTarget) return;
        this._infoTarget = null;
        this.refreshInfoSoon();
    },

    setInfoRows(title, rows) {
        const panel = this.elements.infoPanel;
        this.fillInfoExtra(null);
        panel.querySelector('h3').textContent = title;
        const list = this.elements.infoList;
        list.innerHTML = '';
        rows.forEach(([k, v, cls]) => {
            if (k === '—') {
                const hr = document.createElement('div');
                hr.className = 'info-sep';
                list.appendChild(hr);
                return;
            }
            const dt = document.createElement('dt');
            dt.textContent = k;
            const dd = document.createElement('dd');
            dd.textContent = v == null ? '—' : v;
            if (cls) dd.className = cls;
            // The project's notes: a click opens them
            if (cls === 'info-notes') {
                dd.textContent = '';
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'link-btn';
                b.textContent = v;
                b.addEventListener('click', () => Notes.toggle(true));
                dd.appendChild(b);
            }
            list.appendChild(dt);
            list.appendChild(dd);
        });
    },

    // Count, size, types, dates and flags of some photos
    photoStats(files) {
        let bytes = 0, largest = null, oldest = Infinity, newest = -Infinity;
        const types = new Map();
        const flags = { star: 0, rescan: 0, color: 0 };
        for (const f of files) {
            bytes += f.size || 0;
            if (!largest || (f.size || 0) > (largest.size || 0)) largest = f;
            if (f.lastModified) {
                if (f.lastModified < oldest) oldest = f.lastModified;
                if (f.lastModified > newest) newest = f.lastModified;
            }
            let ext = (f.name.match(/\.(\w+)$/) || [, '?'])[1].toUpperCase();
            if (ext === 'JPG') ext = 'JPEG';
            types.set(ext, (types.get(ext) || 0) + 1);
            const fl = f._flags;
            if (fl) {
                if (fl.star) flags.star++;
                if (fl.rescan) flags.rescan++;
                if (fl.color) flags.color++;
            }
        }
        return { n: files.length, bytes, largest, oldest, newest, types, flags };
    },

    statRows(st) {
        const day = (t) => new Date(t).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
        const rows = [];
        rows.push(['Size', this.formatBytes(st.bytes)]);
        if (st.n > 1) rows.push(['Average', this.formatBytes(Math.round(st.bytes / st.n))]);
        if (st.largest && st.n > 1) rows.push(['Largest', `${st.largest.name} (${this.formatBytes(st.largest.size)})`]);
        if (st.types.size) rows.push(['Types', [...st.types].sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n.toLocaleString()}`).join(' · ')]);
        if (isFinite(st.oldest)) rows.push(['Modified', day(st.oldest) === day(st.newest) ? day(st.oldest) : `${day(st.oldest)} – ${day(st.newest)}`]);
        const fl = [];
        if (st.flags.star) fl.push(`★ ${st.flags.star}`);
        if (st.flags.rescan) fl.push(`rescan ${st.flags.rescan}`);
        if (st.flags.color) fl.push(`labeled ${st.flags.color}`);
        if (fl.length) rows.push(['Flags', fl.join(' · ')]);
        return rows;
    },

    // folder: a path ('' the opened folder, null All photos); files: a selection
    async fillFolderInfo({ folder = null, files = null }) {
        const list = this.elements.infoList;
        if (!list) return;
        const token = (this._infoToken = (this._infoToken || 0) + 1);
        const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
        const rows = [];
        let title;
        const whole = folder === null || folder === '' || !this.dirHandle;
        if (files) {
            title = 'Selection';
            rows.push(['Photos', files.length.toLocaleString()]);
            rows.push(...this.statRows(this.photoStats(files)));
        } else {
            title = folder === null ? 'Project' : 'Folder';
            const name = folder === null ? Folders.rootName() : Folders.nameOf(folder);
            rows.push(['Name', name]);
            if (folder) rows.push(['Location', `${Folders.rootName()} / ${Folders.label(folder)}`]);
            const all = folder === null ? this.files : this.files.filter(f => Folders.within(Folders.dirOf(f), folder));
            const here = folder === null ? all : all.filter(f => Folders.dirOf(f) === folder);
            const subs = this.dirHandle ? [...Folders.map.keys()].filter(k => k !== '' && k !== folder && Folders.within(k, folder || '')).length : 0;
            if (here.length !== all.length) {
                rows.push(['Photos', `${here.length.toLocaleString()} here · ${all.length.toLocaleString()} with subfolders`]);
            } else {
                rows.push(['Photos', all.length.toLocaleString()]);
            }
            if (subs) rows.push(['Folders', subs.toLocaleString()]);
            const st = this.photoStats(all);
            rows.push(...this.statRows(st));
            if (here.length !== all.length) rows.splice(rows.findIndex(r => r[0] === 'Size') + 1, 0, ['Size here', this.formatBytes(this.photoStats(here).bytes)]);
            if (!whole) {
                rows.push(['—']);
                rows.push(['Whole project', `${plural(this.files.length, 'photo')} · ${this.formatBytes(this.photoStats(this.files).bytes)}`]);
            }
        }
        if (!files && whole && Notes.can()) rows.push(['Notes', Notes.has() ? 'Open' : 'Add', 'info-notes']);
        // The current filter or search, if any
        if (Flags.active()) rows.push(['Showing', `${this.viewFiles().length.toLocaleString()} matching the ${Flags.filter ? 'filter' : 'search'}`]);
        // What jEditor itself keeps in the folder (worked out in the background)
        const showOwn = !files && whole && this.dirHandle && !this.readOnlyMode;
        const label = FolderCache.native() ? Host.say('Kept on {computer}') : '.jeditor';
        if (showOwn) rows.push(['—'], [label, 'Adding up…', 'info-pending']);
        this.setInfoRows(title, rows);
        if (!showOwn) return;
        const own = await this.jeditorUsage();
        if (token !== this._infoToken) return;
        const i = rows.findIndex(r => r[0] === label);
        rows.splice(i, 1);
        if (!own || !own.bytes) {
            rows.splice(i, 0, [label, 'nothing']);
        } else {
            const parts = [[label, this.formatBytes(own.bytes)]];
            if (own.trash.n) parts.push(['  Trash', `${plural(own.trash.n, 'photo')} · ${this.formatBytes(own.trash.bytes)}`]);
            if (own.cache.bytes) parts.push(['  Cache', this.formatBytes(own.cache.bytes)]);
            if (own.originals.n) parts.push(['  Originals', `${plural(own.originals.n, 'photo')} · ${this.formatBytes(own.originals.bytes)}`]);
            rows.splice(i, 0, ...parts);
        }
        this.setInfoRows(title, rows);
    },

    // .jeditor's size, worked out at most every 30 s (it reads every cached
    // thumbnail's size, so not on every click)
    jeditorUsage() {
        const c = this._usage;
        if (c && c.dir === this.dirHandle && Date.now() - c.at < 30000) return c.value; // cleared by jEditor's own writes
        const value = FolderCache.usage(this);
        this._usage = { dir: this.dirHandle, at: Date.now(), value };
        return value;
    },

    async fillInfoPanel(file) {
        const list = this.elements.infoList;
        if (!list || !file) return;
        this.elements.infoPanel.querySelector('h3').textContent = 'File info';
        const token = (this._infoToken = (this._infoToken || 0) + 1);

        const rows = [];
        rows.push(['Name', file.name, 'info-name']);
        rows.push(['Location', this.getDisplayPath(file)]);
        rows.push(['Type', (file.name.match(/\.(\w+)$/) || [, '?'])[1].toUpperCase()]);
        rows.push(['Size', this.formatBytes(file.size)]);
        rows.push(['Modified', file.lastModified ? new Date(file.lastModified).toLocaleString() : '—']);

        const render = () => {
            if (token !== this._infoToken) return; // superseded by newer fill
            // Its name being edited here: filled again when that's done
            if (InlineRename.active && list.contains(InlineRename.active.wrap)) return;
            list.innerHTML = '';
            rows.forEach(([k, v, cls]) => {
                if (k === '—') {
                    const hr = document.createElement('div');
                    hr.className = 'info-sep';
                    list.appendChild(hr);
                    return;
                }
                const dt = document.createElement('dt');
                dt.textContent = k;
                const dd = document.createElement('dd');
                dd.textContent = v == null ? '—' : v;
                // The name: click to rename the photo, there
                if (cls === 'info-name' && this.dirHandle && !this.fixedFiles) {
                    dd.className = cls;
                    dd.title = 'Rename (F2)';
                    dd.addEventListener('click', () => { if (!dd.querySelector('.rename-inline')) this.promptRename(file, dd); });
                }
                list.appendChild(dt);
                list.appendChild(dd);
            });
        };
        render(); // paint the cheap fields immediately

        // Dimensions: reuse the already-decoded single-view image if it's this file
        try {
            let dims = null;
            const img = this.elements.currentImage;
            if (file._dims) {
                dims = `${file._dims.w} × ${file._dims.h}`;
            } else if (this._displayFile === file && this._displayKind === 'full' && img.naturalWidth > 0) {
                dims = `${img.naturalWidth} × ${img.naturalHeight}`;
            } else {
                const bmp = await createImageBitmap(await this.readImage(file));
                dims = `${bmp.width} × ${bmp.height}`;
                bmp.close();
            }
            rows.splice(3, 0, ['Dimensions', dims]);
        } catch (e) { /* skip dimensions */ }

        const exif = await this.getExifInfo(file);
        if (exif) {
            if (exif.dateTaken) rows.push(['Taken', exif.dateTaken.toLocaleString()]);
            const camera = [exif.make, exif.model].filter(Boolean).join(' ');
            if (camera) rows.push(['Camera', camera]);
            if (exif.lens) rows.push(['Lens', exif.lens]);
        }
        // Its title, caption, keywords and the rest, when it has them (meta-editor.js)
        const about = typeof MetaEditor !== 'undefined' ? await MetaEditor.rows(file).catch(() => []) : [];
        if (about.length) rows.unshift(...about, ['—']);
        // What's kept in jEditor for it, not yet in the file
        const edit = typeof Edits !== 'undefined' && Edits.get(file);
        if (edit) {
            const what = [Object.keys(edit).some(k => !['adj', 'paint'].includes(k)) && 'Crop or turn', edit.adj && 'Adjust', edit.paint && 'Paint'].filter(Boolean);
            const saved = typeof Unsaved !== 'undefined' && Unsaved.counting() && !Unsaved.is(file);
            rows.push(['Edits', `${what.join(', ') || 'Kept'} · ${saved ? 'exported, not in the file' : 'not saved or exported yet'}`]);
        }
        // When and where it was last exported (unsaved.js)
        const exported = typeof Unsaved !== 'undefined' && Unsaved.describe(file);
        if (exported) rows.push(['Exported', exported]);
        if (token !== this._infoToken) return;
        render();
        this.fillInfoExtra(file, exif);
    },

    // jEditor's own look: Info is a glass card, as Adjust's and Paint's
    // panels (the owner's addition, 19 November), with more in it than the
    // list: the histogram, the photo's flag and colour label (click to
    // change), how it was taken as chips, and Show in Explorer. A theme
    // keeps its plain list.
    fillInfoExtra(file, exif) {
        const panel = this.elements.infoPanel;
        let top = document.getElementById('info-extra'), foot = document.getElementById('info-foot');
        if (!top) {
            top = document.createElement('div');
            top.id = 'info-extra';
            top.className = 'info-extra';
            this.elements.infoList.before(top);
            foot = document.createElement('div');
            foot.id = 'info-foot';
            foot.className = 'info-foot';
            this.elements.infoList.after(foot);
        }
        top.textContent = '';
        foot.textContent = '';
        const own = !document.documentElement.dataset.skin;
        top.hidden = foot.hidden = !own || !file;
        if (!own || !file) return;
        // The histogram, from the picture on screen (or its thumbnail)
        const canvas = document.createElement('canvas');
        canvas.className = 'info-hist';
        canvas.width = 256;
        canvas.height = 72;
        top.appendChild(canvas);
        const img = this._displayFile === file && this.elements.currentImage.naturalWidth ? this.elements.currentImage : null;
        const draw = (src) => { try { this.drawInfoHistogram(canvas, src); } catch (e) { canvas.remove(); } };
        if (img) draw(img);
        else if (file.thumbnailUrl) { const t = new Image(); t.onload = () => draw(t); t.src = file.thumbnailUrl; }
        else canvas.remove();
        // Flag and colour label: the right-click menu's row
        if (this.dirHandle && !this.readOnlyMode && typeof Flags !== 'undefined') {
            const row = Flags.menuRow([file]);
            row.classList.add('info-flags');
            row.addEventListener('click', () => setTimeout(() => this.refreshInfoPanel(), 0));
            top.appendChild(row);
        }
        // How it was taken, as chips
        if (exif) {
            const chips = [];
            if (exif.focal) chips.push(`${Math.round(exif.focal)} mm`);
            if (exif.fNumber) chips.push(`ƒ/${+exif.fNumber.toFixed(1)}`);
            if (exif.exposure) chips.push(exif.exposure >= 1 ? `${+exif.exposure.toFixed(1)} s` : `1/${Math.round(1 / exif.exposure)} s`);
            if (exif.iso) chips.push(`ISO ${exif.iso}`);
            if (exif.bias) chips.push(`${exif.bias > 0 ? '+' : '−'}${Math.abs(+exif.bias.toFixed(1))} EV`);
            if (chips.length) {
                const box = document.createElement('div');
                box.className = 'info-chips';
                for (const c of chips) {
                    const s = document.createElement('span');
                    s.textContent = c;
                    box.appendChild(s);
                }
                top.appendChild(box);
            }
        }
        // Show in Explorer / Finder: the photo on disk (folders.js does the
        // same for a folder)
        const root = typeof Places !== 'undefined' && Places.current();
        let full = null;
        if (typeof Host !== 'undefined' && Host.has('reveal') && typeof root === 'string' && root) {
            const sep = root.includes('\\') ? '\\' : '/';
            full = root.replace(/[\\/]$/, '') + sep + (file.relPath || file.name).split('/').join(sep);
        }
        if (full) {
            const b = document.createElement('button');
            b.className = 'btn secondary';
            b.textContent = Host.say('Show in {files}');
            b.addEventListener('click', () => Host.get().reveal(full));
            foot.appendChild(b);
        }
    },

    // Red, green and blue, and their light, over 256 steps
    drawInfoHistogram(canvas, src) {
        const w = 160, h = Math.max(1, Math.round(160 * (src.naturalHeight || src.height) / (src.naturalWidth || src.width)));
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(src, 0, 0, w, h);
        const px = x.getImageData(0, 0, w, h).data;
        const bins = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
        for (let i = 0; i < px.length; i += 4) { bins[0][px[i]]++; bins[1][px[i + 1]]++; bins[2][px[i + 2]]++; }
        let max = 1;
        for (const b of bins) for (let i = 2; i < 254; i++) max = Math.max(max, b[i]);
        const g = canvas.getContext('2d');
        g.clearRect(0, 0, canvas.width, canvas.height);
        const t = document.documentElement.dataset.theme;
        const light = t === 'light' || (t !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches);
        g.globalCompositeOperation = light ? 'multiply' : 'screen';
        ['rgb(255 80 80 / 0.7)', 'rgb(80 220 120 / 0.7)', 'rgb(90 140 255 / 0.7)'].forEach((col, ch) => {
            g.fillStyle = col;
            g.beginPath();
            g.moveTo(0, canvas.height);
            for (let i = 0; i < 256; i++) g.lineTo(i, canvas.height - Math.min(1, bins[ch][i] / max) * (canvas.height - 2));
            g.lineTo(255, canvas.height);
            g.closePath();
            g.fill();
        });
    },

    // A thumbnail turned with CSS, its tile fitted to the shape it now has
    turnThumb(img, angle) {
        img.style.transform = angle ? `rotate(${angle}deg)` : '';
        img.classList.toggle('on-side', !!(Math.round(angle / 90) % 2));
        this.fitTile(img);
        this.fitStripItem(img);
    },

    // How much of its square tile a photo fills, across and down (--pw and
    // --ph, of 1), so the shadow, the ring and the flags sit on the photo
    // itself (style.css, "The grid"). Known from the last time for a tile
    // built again as you scroll, so it's right from the first frame.
    fitTile(img) {
        const tile = img.parentNode, f = img._file;
        if (!f || !tile || !tile.classList.contains('grid-item')) return;
        if (img.naturalWidth && img.src !== this.BLANK_THUMB) f._thumbShape = img.naturalWidth / img.naturalHeight;
        let shape = f._thumbShape;
        if (!shape) return;
        if (img.classList.contains('on-side')) shape = 1 / shape;
        if (shape === tile._shape) return;
        tile._shape = shape;
        tile.style.setProperty('--pw', Math.min(1, shape).toFixed(4));
        tile.style.setProperty('--ph', Math.min(1, 1 / shape).toFixed(4));
    },

    // The film strip shows each photo at its own shape, one height, side by
    // side (style.css: --shape). Known once its thumbnail loads, or from the
    // last time; until then it's as wide as most photos are (3:2)
    STRIP_SHAPE: 1.5,
    stripShape(f, shape = f._thumbShape) {
        if (!this.uiPrefs.thumbContain) return 1; // filled squares
        if (shape && Math.round(this.getDisplayRotation(f, 'thumb') / 90) % 2) shape = 1 / shape;
        return Math.max(0.4, Math.min(3, shape || this.STRIP_SHAPE));
    },
    fitStripItem(img) {
        const div = img.parentNode, f = div && div._file;
        if (!f || f._stripEl !== div) return;
        if (img.naturalWidth && img.src !== this.BLANK_THUMB) f._thumbShape = img.naturalWidth / img.naturalHeight;
        if (f._thumbShape) this.setStripShape(div, this.stripShape(f));
    },
    setStripShape(div, shape) {
        shape = +shape.toFixed(4);
        if (shape === (div._shape || this.STRIP_SHAPE)) return;
        if (div.isConnected && !document.documentElement.dataset.skin) this.holdStrip();
        div._shape = shape;
        div.style.setProperty('--shape', shape);
    },
    // Photos taking their shape don't move the ones you're looking at: where
    // the strip is, noted before the first of them, and put back once, in the
    // next frame
    holdStrip() {
        if (this._stripHold) return;
        const strip = this.elements.thumbnailStrip, win = this._stripWin;
        const hold = this._stripHold = {};
        // The open photo stays in the middle; or, scrolled since, the first
        // photo in view stays where it is
        if (!this.stripHeld()) {
            const x = strip.scrollLeft;
            if (win) {
                if (win.offs) hold.i = this.stripIndex(x - win.base);
                if (win.offs) hold.dx = win.base + win.offs[hold.i] - x;
            } else {
                hold.el = [...strip.children].find(el => el.offsetLeft + el.offsetWidth > x);
                if (hold.el) hold.dx = hold.el.offsetLeft - x;
            }
        }
        requestAnimationFrame(() => {
            this._stripHold = null;
            if (win !== this._stripWin) return; // (built again since)
            if (win) {
                win.offs = null;
                if (!strip.clientWidth) { win.stale = true; return; }
                this.stripSpacers();
            }
            if (hold.i != null) this.updateStripWindow({ left: win.base + this.stripOffsets()[hold.i] - hold.dx });
            else if (hold.el && hold.el.isConnected) strip.scrollLeft = hold.el.offsetLeft - hold.dx;
            else this.centerStrip();
        });
    },
    // Still where the open photo put it (centerStrip), not scrolled since
    stripHeld() {
        const strip = this.elements.thumbnailStrip;
        return this._stripAt != null && Math.abs(strip.scrollLeft - Math.min(this._stripAt, strip.scrollWidth - strip.clientWidth)) <= 2;
    },
    // A huge folder's strip: where each photo starts, from its first (a
    // theme's are squares, all one width: win.even)
    stripOffsets() {
        const win = this._stripWin;
        if (win.offs) return win.offs;
        const n = win.files.length, offs = win.offs = new Float64Array(n + 1);
        for (let i = 0; i < n; i++) {
            const f = win.files[i], el = f._stripEl;
            offs[i + 1] = offs[i] + (win.even ? win.pitch : win.h * (el ? el._shape || this.STRIP_SHAPE : this.stripShape(f)) + win.gap);
        }
        return offs;
    },
    // The photo at x of it
    stripIndex(x) {
        const offs = this.stripOffsets();
        let lo = 0, hi = offs.length - 2;
        while (lo < hi) {
            const mid = (lo + hi + 1) >> 1;
            if (offs[mid] <= x) lo = mid; else hi = mid - 1;
        }
        return lo;
    },
    // Where it is with its photo i in the middle
    stripCenter(i, w) {
        const win = this._stripWin, offs = this.stripOffsets();
        return win.base + offs[i] - (w - (offs[i + 1] - offs[i] - win.gap)) / 2;
    },
    // The room kept for the photos not built, before and after
    stripSpacers() {
        const win = this._stripWin, offs = this.stripOffsets();
        const size = (el, w) => {
            el.style.display = w > 0 ? '' : 'none';
            el.style.width = w > 0 ? `${w - win.gap}px` : '0px';
        };
        size(win.before, offs[win.start]);
        size(win.after, offs[win.files.length] - offs[win.end]);
    },

    // Instantly rotate every on-screen preview of a file via CSS
    applyPreviewRotation(file) {
        const angle = this.getDisplayRotation(file, 'thumb');
        const gridImg = file._gridEl && file._gridEl.querySelector('img');
        if (gridImg) this.turnThumb(gridImg, angle);
        const stripImg = file._stripEl && file._stripEl.querySelector('img');
        if (stripImg) this.turnThumb(stripImg, angle);
        if (this.currentFile === file) this.updateImageTransform();
    },

    // Output format when a file must be re-encoded (crop, or non-JPEG rotation)
    getSaveFormat(name) {
        if (/\.png$/i.test(name)) return { type: 'image/png', quality: undefined }; // lossless
        if (/\.webp$/i.test(name)) return { type: 'image/webp', quality: 0.95 };
        return { type: 'image/jpeg', quality: 0.95 };
    },

    // ---- Lossless JPEG rotation (EXIF orientation) ----
    //
    // Rotating a JPEG by decoding + re-encoding degrades quality on every
    // click and is slow. Instead we rewrite the EXIF orientation flag: a
    // byte-level patch with no decode at all. Browsers, OSes and photo apps
    // apply the flag when displaying.

    // Composing a 90° clockwise rotation onto each EXIF orientation value.
    // Values 1-8 form the dihedral group D4: 1→6→3→8→1 (pure rotations),
    // 2→7→4→5→2 (mirrored variants).
    ORIENTATION_ROTATE_CW: { 1: 6, 2: 7, 3: 8, 4: 5, 5: 2, 6: 3, 7: 4, 8: 1 },

    composeOrientation(current, deg) {
        let o = (current >= 1 && current <= 8) ? current : 1;
        const steps = (((deg / 90) % 4) + 4) % 4;
        for (let i = 0; i < steps; i++) o = this.ORIENTATION_ROTATE_CW[o];
        return o;
    },

    // Locate the EXIF orientation value in a JPEG buffer.
    // Returns { valueOffset, littleEndian } if the tag exists,
    // { insert: true } if the JPEG has no EXIF segment at all,
    // or null if this isn't a patchable JPEG (caller falls back to re-encode).
    findJpegOrientation(view) {
        if (view.byteLength < 4 || view.getUint16(0) !== 0xFFD8) return null;
        let offset = 2;
        while (offset + 4 <= view.byteLength) {
            const marker = view.getUint16(offset);
            if ((marker & 0xFF00) !== 0xFF00) return null; // corrupt stream
            // Reached image data without seeing an EXIF segment
            if (marker === 0xFFDA || marker === 0xFFD9) return { insert: true };
            const size = view.getUint16(offset + 2); // includes the two length bytes
            if (size < 2) return null;
            if (marker === 0xFFE1 && offset + 10 <= view.byteLength &&
                view.getUint32(offset + 4) === 0x45786966 /* 'Exif' */ &&
                view.getUint16(offset + 8) === 0x0000) {
                const tiff = offset + 10;
                if (tiff + 8 > view.byteLength) return null;
                const bo = view.getUint16(tiff);
                let littleEndian;
                if (bo === 0x4949) littleEndian = true;       // 'II'
                else if (bo === 0x4D4D) littleEndian = false; // 'MM'
                else return null;
                if (view.getUint16(tiff + 2, littleEndian) !== 0x002A) return null;
                const ifd0 = tiff + view.getUint32(tiff + 4, littleEndian);
                if (ifd0 + 2 > view.byteLength) return null;
                const count = view.getUint16(ifd0, littleEndian);
                for (let i = 0; i < count; i++) {
                    const entry = ifd0 + 2 + i * 12;
                    if (entry + 12 > view.byteLength) return null;
                    if (view.getUint16(entry, littleEndian) === 0x0112) {
                        if (view.getUint16(entry + 2, littleEndian) !== 3) return null; // not SHORT
                        return { valueOffset: entry + 8, littleEndian };
                    }
                }
                // EXIF exists but has no orientation tag (typical for
                // scanners): the tag gets added by relocating IFD0.
                return { relocate: { marker: 0xE1, start: offset, end: offset + 2 + size } };
            }
            offset += 2 + size;
        }
        return null;
    },

    // In-place edits that rotate a JPEG which already has an orientation
    // tag: [{ position, data }] for the tag (and any XMP tiff:Orientation in
    // the header), or null when the file needs a full rewrite.
    // op: the new orientation from the old one, in place of turning by deg
    // (a flip: flipOrientation)
    async orientationPatch(fileData, deg, op = null) {
        const head = new Uint8Array(await fileData.slice(0, 256 * 1024).arrayBuffer());
        const view = new DataView(head.buffer);
        const loc = this.findJpegOrientation(view);
        if (!loc || loc.valueOffset === undefined) return null;
        const cur = view.getUint16(loc.valueOffset, loc.littleEndian);
        const next = op ? op(cur) : this.composeOrientation(cur, deg);
        const tag = new Uint8Array(2);
        new DataView(tag.buffer).setUint16(0, next, loc.littleEndian);
        const edits = [{ position: loc.valueOffset, data: tag }];
        for (const seg of ImageMeta.jpegSegments(head, { partial: true }) || []) {
            if (!ImageMeta.isXmpSeg(head, seg)) continue;
            const text = new TextDecoder('latin1').decode(head.subarray(seg.start, seg.end));
            const re = /tiff:Orientation(="|>)([1-8])/g;
            let m;
            while ((m = re.exec(text))) {
                edits.push({ position: seg.start + m.index + m[0].length - 1, data: new Uint8Array([0x30 + next]) });
            }
        }
        return edits;
    },

    // Apply edits to a file without rewriting it from script. Returns false
    // (nothing changed) where positional writes aren't supported.
    async writeInPlace(handle, edits) {
        let w;
        try {
            w = await handle.createWritable({ keepExistingData: true });
            for (const e of edits) await w.write({ type: 'write', position: e.position, data: e.data });
            await w.close();
            return true;
        } catch (err) {
            if (w) { try { await w.abort(); } catch (e) { /* already closed */ } }
            this.log('In-place write unavailable, rewriting: ' + err.message);
            return false;
        }
    },

    // Minimal APP1 segment: "Exif\0\0" + TIFF header + one-entry IFD0 (Orientation)
    buildOrientationExif(orientation) {
        const buf = new ArrayBuffer(36); // 2 marker + 2 length + 6 'Exif\0\0' + 26 TIFF
        const v = new DataView(buf);
        let p = 0;
        v.setUint16(p, 0xFFE1); p += 2;
        v.setUint16(p, 34); p += 2;      // segment length (everything except the marker)
        v.setUint32(p, 0x45786966); p += 4; // 'Exif'
        v.setUint16(p, 0x0000); p += 2;
        v.setUint16(p, 0x4D4D); p += 2;  // big-endian TIFF
        v.setUint16(p, 0x002A); p += 2;
        v.setUint32(p, 8); p += 4;       // IFD0 offset
        v.setUint16(p, 1); p += 2;       // entry count
        v.setUint16(p, 0x0112); p += 2;  // Orientation tag
        v.setUint16(p, 3); p += 2;       // type SHORT
        v.setUint32(p, 1); p += 4;       // value count
        v.setUint16(p, orientation); p += 2;
        v.setUint16(p, 0); p += 2;       // value padding
        v.setUint32(p, 0); p += 4;       // next IFD: none
        return new Uint8Array(buf);
    },

    // Returns a rotated JPEG Blob without re-encoding, or null if the file
    // can't be patched (caller falls back to canvas re-encode). op: as in
    // orientationPatch
    rotateJpegLossless(buffer, deg, op = null) {
        const turn = (o) => op ? op(o) : this.composeOrientation(o, deg);
        const view = new DataView(buffer);
        const loc = this.findJpegOrientation(view);
        if (!loc) return null;
        let bytes = new Uint8Array(buffer);
        let orientation;
        if (loc.insert) {
            orientation = turn(1);
            const seg = this.buildOrientationExif(orientation);
            const out = new Uint8Array(bytes.length + seg.length);
            out.set(bytes.subarray(0, 2), 0);
            out.set(seg, 2);
            out.set(bytes.subarray(2), 2 + seg.length);
            bytes = out;
        } else if (loc.relocate) {
            orientation = turn(1);
            bytes = ImageMeta.insertExifOrientation(bytes, loc.relocate, orientation);
            if (!bytes) return null;
        } else {
            const current = view.getUint16(loc.valueOffset, loc.littleEndian);
            orientation = turn(current);
            view.setUint16(loc.valueOffset, orientation, loc.littleEndian);
        }
        // Keep an XMP tiff:Orientation (Lightroom writes one) in agreement
        const segs = ImageMeta.jpegSegments(bytes) || [];
        segs.filter(sg => ImageMeta.isXmpSeg(bytes, sg))
            .forEach(sg => ImageMeta.patchXmpOrientation(bytes, sg, orientation));
        return new Blob([bytes], { type: 'image/jpeg' });
    },

    // Fallback rotation: decode → rotate on canvas → re-encode in the file's
    // own format. createImageBitmap applies any EXIF orientation, so the
    // output is upright pixels with no EXIF (orientation 1 implied).
    async rotateByReencoding(fileData, name, normalizedDeg) {
        const { type, quality } = this.getSaveFormat(name);
        const original = new Uint8Array(await fileData.arrayBuffer());
        // EXIF orientation is applied by default ('from-image'); passing
        // that value explicitly throws on older Chrome/Edge
        const bitmap = await createImageBitmap(fileData, {
            colorSpaceConversion: ImageMeta.canCarryProfile(type, original) ? 'none' : 'default'
        });
        try {
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            const is90or270 = normalizedDeg === 90 || normalizedDeg === 270;
            canvas.width = is90or270 ? bitmap.height : bitmap.width;
            canvas.height = is90or270 ? bitmap.width : bitmap.height;
            ctx.translate(canvas.width / 2, canvas.height / 2);
            ctx.rotate(normalizedDeg * Math.PI / 180);
            ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
            const blob = await new Promise(r => canvas.toBlob(r, type, quality));
            if (!blob) return null;
            return ImageMeta.transplant(original, blob, type, canvas.width, canvas.height);
        } finally {
            bitmap.close();
        }
    },

    // ---- Flipping ----
    //
    // Flipped as it's seen: 'h' left to right, 'v' upside down. Like a
    // rotation: kept as an edit with the other edits when they wait for
    // Save (Edits.flip), otherwise written into the file straight away,
    // losslessly for a JPEG (EXIF orientation has mirrored values as well
    // as turns) and re-encoded otherwise. A selection is one Ctrl+Z.

    // A mirror left to right composed onto each EXIF orientation value
    // (see ORIENTATION_ROTATE_CW): 1↔2, 3↔4, 5↔6, 7↔8
    ORIENTATION_FLIP_H: { 1: 2, 2: 1, 3: 4, 4: 3, 5: 6, 6: 5, 7: 8, 8: 7 },

    // Flipped, then turned deg (a kept edit is a mirror, then its turn).
    // Upside down is left to right and half a turn
    flipOrientation(current, axis, deg = 0) {
        const o = this.ORIENTATION_FLIP_H[(current >= 1 && current <= 8) ? current : 1];
        return this.composeOrientation(o, (axis === 'v' ? 180 : 0) + deg);
    },

    flipCurrent(axis) {
        return this.currentFile ? this.flipFiles([this.currentFile], axis) : Promise.resolve(false);
    },

    flipBulk(axis) {
        return this.selection.size ? this.flipFiles([...this.selection], axis) : Promise.resolve(false);
    },

    async flipFiles(files, axis) {
        if (!files.length || !this.ensureWritable()) return false;
        const list = files.filter(f => !/\.gif$/i.test(f.name));
        if (list.length < files.length) this.showToast('Skipped GIFs (flipping would lose the animation)');
        if (!list.length) return false;
        const how = axis === 'v' ? 'upside down' : 'left to right';
        const said = (fs) => fs.length === 1 ? fs[0].name : `${fs.length.toLocaleString()} photos`;
        // Kept with the other edits until they're saved
        const kept = list.filter(f => Edits.keeps(f));
        if (kept.length) {
            if (this.editsSaving()) return false;
            Edits.flip(kept, axis);
        }
        const now = list.filter(f => !kept.includes(f));
        if (!now.length) {
            this.showToast(`Flipped ${said(kept)} ${how}`, 1600, null, null, { kind: 'rotate' });
            return true;
        }
        // One undo step for them all (in the history now, filled as each is written)
        let finished;
        const group = { type: 'group', label: axis === 'v' ? 'flip upside down' : 'flip', items: [], count: now.length, done: new Promise(r => { finished = r; }) };
        this.pushUndo(group);
        const key = 'flip-' + (this._batchSeq = (this._batchSeq || 0) + 1);
        this.beginTask(key, `Flipping ${said(now)}…`);
        let ok = true, next = 0;
        const worker = async () => {
            while (next < now.length) {
                const f = now[next++];
                try {
                    group.items.push(await this.flipOnDisk(f, axis));
                } catch (e) {
                    console.error('Flip failed:', e);
                    ok = false;
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(4, now.length) }, worker));
        } finally {
            this.endTask(key);
            finished();
        }
        if (!group.items.length) {
            this._undoStack = (this._undoStack || []).filter(e => e !== group);
            History.changed();
        }
        this.showToast(ok ? `Flipped ${said(list)} ${how}` : 'Some photos could not be flipped: they may be in use', 2000, null, null, ok ? { kind: 'rotate' } : {});
        return ok;
    },

    // Written into the file: flipped, then turned deg. The undo item comes
    // back: { type: 'flip' } (done again, which undoes it: a flip, turned
    // or not, is its own opposite) or the original bytes when re-encoded
    async flipOnDisk(f, axis, { deg = 0 } = {}) {
        // After a rotation being written; rotations wait for this in turn
        while (f._rotationQueue || f._flipping) await (f._rotationQueue || f._flipping).catch(() => { });
        let release;
        f._flipping = new Promise(r => { release = r; });
        f.isBusy = true;
        try {
            const verify = () => this.verifyPermission(this.dirHandle || f.handle, true);
            const data = await f.handle.getFile();
            const isJpeg = /\.jpe?g$/i.test(f.name);
            const op = (o) => this.flipOrientation(o, axis, deg);
            const entry = { type: 'flip', file: f, axis, deg, label: 'flip' };
            // The orientation tag rewritten where it is: nothing else read
            if (isJpeg) {
                const patch = await this.orientationPatch(data, 0, op);
                if (patch) {
                    await verify();
                    if (await this.writeInPlace(f.handle, patch)) return entry;
                }
            }
            const buf = await data.arrayBuffer();
            let blob = null, undo = entry;
            if (isJpeg) {
                try { blob = this.rotateJpegLossless(buf, 0, op); } catch (e) { this.log('Lossless flip unavailable, re-encoding: ' + e.message); }
            }
            if (!blob) {
                undo = { type: 'bytes', file: f, blob: new Blob([buf], { type: data.type }), label: 'flip' };
                blob = await this.flipByReencoding(data, f.name, axis, deg);
            }
            if (!blob) throw new Error('could not encode the photo');
            await verify();
            const w = await f.handle.createWritable();
            await w.write(blob);
            await w.close();
            return undo;
        } finally {
            f.isBusy = false;
            // New pixels on disk: previews made again (a turn asked for
            // meanwhile is still to come)
            const pending = f.pendingRotation || 0;
            try { await this.afterFileChanged(f); } catch (e) { /* shown when it's read next */ }
            if (pending) {
                f.pendingRotation = pending;
                this.applyPreviewRotation(f);
            }
            f._flipping = null;
            release();
        }
    },

    // Decoded, flipped (then turned deg) and re-encoded in the file's own
    // format, with its metadata
    async flipByReencoding(fileData, name, axis, deg = 0) {
        const { type, quality } = this.getSaveFormat(name);
        const original = new Uint8Array(await fileData.arrayBuffer());
        const bitmap = await createImageBitmap(fileData, {
            colorSpaceConversion: ImageMeta.canCarryProfile(type, original) ? 'none' : 'default'
        });
        try {
            const d = ((deg % 360) + 360) % 360;
            const canvas = document.createElement('canvas');
            canvas.width = d % 180 ? bitmap.height : bitmap.width;
            canvas.height = d % 180 ? bitmap.width : bitmap.height;
            const ctx = canvas.getContext('2d');
            ctx.translate(canvas.width / 2, canvas.height / 2);
            ctx.rotate(d * Math.PI / 180);
            if (axis === 'v') ctx.scale(1, -1);
            else ctx.scale(-1, 1);
            ctx.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
            const blob = await new Promise(r => canvas.toBlob(r, type, quality));
            if (!blob) return null;
            return ImageMeta.transplant(original, blob, type, canvas.width, canvas.height);
        } finally {
            bitmap.close();
        }
    },

    // Natural name order (IMG_2 before IMG_10). One collator, reused:
    // localeCompare with options builds a new one for every comparison,
    // which made sorting 2000 photos ~30× slower.
    NAME_ORDER: new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }),

    sortFiles(render = true, { sync = false } = {}) {
        const mode = this.sortMode;

        this.files.sort((a, b) => {
            let valA, valB;

            if (mode.startsWith('name')) {
                valA = a.name;
                valB = b.name;
            } else if (mode.startsWith('date')) {
                valA = a.lastModified || 0;
                valB = b.lastModified || 0;
            } else if (mode.startsWith('size')) {
                valA = a.size || 0;
                valB = b.size || 0;
            } else if (mode.startsWith('taken')) {
                valA = a.dateTaken ?? a.lastModified ?? 0;
                valB = b.dateTaken ?? b.lastModified ?? 0;
            }

            const cmp = typeof valA === 'string' ? this.NAME_ORDER.compare(valA, valB) : valA - valB;
            if (cmp) return mode.endsWith('asc') ? cmp : -cmp;
            // A tie (a batch of scans saved in the same second, the same
            // name in two folders): by name, then folder, always the same
            // way, rather than in whatever order the last sort left them
            return this.NAME_ORDER.compare(a.name, b.name) || this.NAME_ORDER.compare(a.relPath || '', b.relPath || '');
        });

        // Selection and currentFile hold file objects, so nothing to remap —
        // the same photos stay selected/active regardless of order.
        if (render) {
            this.renderThumbnails();
            this.renderGrid({ sync });
            this.updateActiveThumbnail();
            this.updateSelectionUI();
            if (this.getCurrentIndex() !== -1) this.updateFileCount();
        }
    },

    // The home page, from anywhere (Ctrl+Shift+H, File → Home page, the
    // project picker): out of Adjust or Paint first, as Done does (what was
    // done is kept), then the project closes. A crop being made isn't
    // thrown away: it asks for Enter or Esc, as switching modes does
    async goHome() {
        if (this.elements.mainInterface.classList.contains('hidden') || this.isLoading) return;
        if (this.cropState.active && this.cropState.tool !== 'adjust' && this.cropState.tool !== 'paint') {
            this.showToast('Finish cropping first (Enter, or Esc)', 2000);
            return;
        }
        this.closeContextMenu();
        this.stopSlideshow();
        if (typeof Modes !== 'undefined' && Modes.current() !== 'photos') {
            await Modes.go('photos');
            if (Modes.current() !== 'photos') return;
        }
        await this.closeFolder();
    },

    // Back to the start screen, with everything saved (before ejecting the
    // drive the project is on: nothing of it may stay open). Photos opened
    // without a project (dropped, or picked on a phone) close the same way
    async closeFolder() {
        if (!this.dirHandle && !this.files.length) return;
        try { await Flags.save(); } catch (e) { /* best-effort */ }
        try { await Edits.flush(); } catch (e) { /* best-effort */ }
        await Notes.flush();
        await FolderCache.flush();
        this.cleanupURLs();
        FolderCache.reset();
        this.files = [];
        this.selection = new Set();
        this.currentFile = null;
        this.dirHandle = null;
        this.elements.gridView.innerHTML = '';
        this.elements.thumbnailStrip.innerHTML = '';
        this._gridWin = this._stripWin = null;
        this.elements.mainInterface.classList.add('hidden');
        this.elements.dropZone.classList.remove('hidden');
        Places.apply();
        Windows.publish();
    },

    cleanupURLs() {
        // Drop queued thumbnail work for the folder being replaced
        if (this._thumbQueue) this._thumbQueue.length = 0;
        // Its jobs were just dropped, so "Preparing previews" can't finish: it goes
        this._precacheGen = (this._precacheGen || 0) + 1;
        this.endTask('precache');
        Folders.reset();
        Watch.stop();
        Flags.reset();
        Edits.reset();
        Notes.reset();

        // Revoke all existing object URLs to free memory
        if (this.files) {
            this.files.forEach(file => {
                if (file.thumbnailUrl) {
                    URL.revokeObjectURL(file.thumbnailUrl);
                    delete file.thumbnailUrl;
                }
                if (file.fullImageUrl) {
                    URL.revokeObjectURL(file.fullImageUrl);
                    delete file.fullImageUrl;
                }
                delete file._decodedEl;
                if (file._edited) {
                    URL.revokeObjectURL(file._edited.url);
                    delete file._edited;
                }
                if (file._editedFull) {
                    URL.revokeObjectURL(file._editedFull.url);
                    delete file._editedFull;
                }
                if (file._preview) {
                    URL.revokeObjectURL(file._preview.url);
                    delete file._preview;
                }
            });
        }
        this._decodedFiles = new Set();
        if (this.elements.currentImage.src && this.elements.currentImage.src.startsWith('blob:')) {
            // We don't want to revoke the src if it's currently being used by a file.fullImageUrl 
            // that we want to keep. But since we clear all fullImageUrls above, it is safe.
            URL.revokeObjectURL(this.elements.currentImage.src);
        }
    },

    // The film strip (single view). Items load their thumbnail as they
    // scroll into sight.
    renderThumbnails() {
        // Read before the items go: a windowed strip keeps its place
        const scrollWas = this._stripWin ? this.elements.thumbnailStrip.scrollLeft : null;
        this.elements.thumbnailStrip.innerHTML = '';
        this._stripWin = null;
        const frag = document.createDocumentFragment();
        if (this._stripObserver) this._stripObserver.disconnect();
        this._stripObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (!entry.isIntersecting) return;
                const div = entry.target;
                this.loadStripThumbnail(div._file, div);
                this._stripObserver.unobserve(div);
            });
        }, { root: this.elements.thumbnailStrip, rootMargin: '0px 400px' });

        this._activeStripEl = null;
        const files = this.viewFiles();
        if (files.length >= this.GRID_WINDOW_MIN) {
            // A huge folder: only the items near the view, as in the grid
            const spacer = () => {
                const s = document.createElement('div');
                s.className = 'strip-spacer';
                s.setAttribute('aria-hidden', 'true');
                return s;
            };
            this._stripWin = { files, before: spacer(), after: spacer(), start: 0, end: 0, tiles: new Map(), pitch: 0 };
            this.elements.thumbnailStrip.append(this._stripWin.before, this._stripWin.after);
            this.updateStripWindow({ force: true, left: scrollWas });
        } else {
            files.forEach((file) => frag.appendChild(this.makeStripItem(file)));
            this.elements.thumbnailStrip.appendChild(frag);
        }
        this.updateActiveThumbnail();
    },

    // The film strip's window (see GRID_WINDOW_MIN): the items in and near
    // the view, and spacers as wide as the rest
    updateStripWindow({ force = false, left = null } = {}) {
        const win = this._stripWin;
        if (!win) return;
        const strip = this.elements.thumbnailStrip;
        if (!strip.clientWidth) { win.stale = true; return; }
        const even = !!document.documentElement.dataset.skin;
        if (win.stale || win.even !== even) { win.stale = false; force = true; }
        if (force && left === null) left = strip.scrollLeft;
        const files = win.files, n = files.length;
        // Items taken down for a rebuild (force) that are wanted again: put
        // back as they are, not made again
        let spare = null;
        const make = (i) => {
            let el = spare && spare.get(files[i]);
            if (el) spare.delete(files[i]);
            else {
                // (as wide as the room kept for it, until its picture's here)
                const offs = this.stripOffsets();
                el = this.makeStripItem(files[i]);
                if (!win.even) this.setStripShape(el, (offs[i + 1] - offs[i] - win.gap) / win.h);
            }
            win.tiles.set(files[i], el);
            return el;
        };
        const drop = (f) => {
            const el = win.tiles.get(f);
            if (!el) return;
            win.tiles.delete(f);
            if (this._stripObserver) this._stripObserver.unobserve(el);
            el.remove();
            if (f._stripEl === el) f._stripEl = null;
            if (this._activeStripEl === el) this._activeStripEl = null;
        };
        if (force) {
            spare = new Map(win.tiles);
            win.tiles.clear();
            for (const el of spare.values()) el.remove();
            win.start = win.end = 0;
            win.gap = parseFloat(getComputedStyle(strip).columnGap) || 0;
            win.before.style.display = '';
            win.before.style.width = '0px';
            win.after.style.display = 'none';
            win.base = win.before.offsetLeft;
            win.even = even;
            win.h = Math.max(8, strip.clientHeight - 16);
            if (!win.pitch) win.pitch = win.h + win.gap;
            win.offs = null;
        }
        const place = () => {
            const x = (left !== null ? left : strip.scrollLeft) - win.base;
            const first = this.stripIndex(x), last = this.stripIndex(x + strip.clientWidth);
            const screen = last - first + 1;
            if (!force && win.end > win.start && win.start <= Math.max(0, first - (screen >> 1)) && win.end - 1 >= Math.min(n - 1, last + (screen >> 1))) return false;
            const from = Math.max(0, Math.min(n - 1, first - screen));
            return { start: from, end: Math.min(n, Math.max(from, last + screen) + 1) };
        };
        const apply = ({ start, end }) => {
            const o0 = win.start, o1 = win.end;
            for (let i = o0; i < o1; i++) if (i < start || i >= end) drop(files[i]);
            const lo = Math.max(start, o0), hi = Math.min(end, o1);
            const front = document.createDocumentFragment(), back = document.createDocumentFragment();
            if (lo >= hi) {
                for (let i = start; i < end; i++) back.appendChild(make(i));
            } else {
                for (let i = start; i < lo; i++) front.appendChild(make(i));
                for (let i = hi; i < end; i++) back.appendChild(make(i));
            }
            win.before.after(front);
            win.after.before(back);
            win.start = start;
            win.end = end;
            this.stripSpacers();
        };
        const want = place();
        if (want) {
            apply(want);
            // A theme's real spacing, measured when it's built again (not as it
            // moves: a layout read in the middle of its writes, every time)
            if (win.even && (force || !win.measured)) {
                const a = win.tiles.get(files[win.start]), b = win.tiles.get(files[win.start + 1]);
                const pitch = a && b ? b.offsetLeft - a.offsetLeft : a ? a.offsetWidth + win.gap : 0;
                if (pitch > 0) win.measured = true;
                if (pitch > 0 && Math.abs(pitch - win.pitch) > 0.5) {
                    win.pitch = pitch;
                    win.offs = null;
                    force = true;
                    apply(place());
                }
            }
        }
        // The ones not wanted again go for good
        if (spare) for (const [f, el] of spare) { if (this._stripObserver) this._stripObserver.unobserve(el); if (f._stripEl === el) f._stripEl = null; if (this._activeStripEl === el) this._activeStripEl = null; }
        if (left !== null) strip.scrollLeft = left;
    },

    // A photo's film strip item, built (and scrolled to) if the window
    // hasn't got it
    revealInStrip(file) {
        const win = this._stripWin;
        if (!win || !file) return file ? file._stripEl : null;
        if (win.stale) this.updateStripWindow();
        if (file._stripEl && file._stripEl.isConnected) return file._stripEl;
        const strip = this.elements.thumbnailStrip;
        const i = win.files.indexOf(file);
        if (i < 0 || !strip.clientWidth) return null;
        strip.scrollLeft = Math.max(0, this.stripCenter(i, strip.clientWidth));
        this.updateStripWindow();
        return file._stripEl && file._stripEl.isConnected ? file._stripEl : null;
    },

    makeStripItem(file) {
        const div = document.createElement('div');
        div.className = 'thumb-item';
        div._file = file;
        file._stripEl = div;
        this.setStripShape(div, this.stripShape(file));
        // Built as the window moves: it starts highlighted if it's the one
        if (file === this.currentFile) {
            div.classList.add('active');
            this._activeStripEl = div;
        }
        Flags.decorate(div, file);
        Edits.decorate(div, file);
        // The same in Photos, Adjust and Paint: that photo, in this mode
        // (modes.js; in Adjust, Ctrl and Shift pick photos for Sync)
        div.onclick = (e) => typeof Modes !== 'undefined' && Modes.app ? Modes.stripClick(file, e) : this.openSingle(file);
        if (typeof Modes !== 'undefined' && Modes.app) Modes.wireStripItem(div, file);
        if (this._stripObserver) this._stripObserver.observe(div);
        return div;
    },

    async loadStripThumbnail(file, div, force = false) {
        if (!file) return;
        try {
            // Reuse the internal logic effectively but target the div background or an img inside
            // To keep style simple, let's add an img inside
            const img = document.createElement('img');
            img.style.width = '100%';
            img.style.height = '100%';
            img.style.objectFit = 'cover';
            img.style.pointerEvents = 'none'; // let click pass to div
            img.style.transition = 'transform var(--dur-fast) var(--ease-out)'; // snappy rotation previews
            div.appendChild(img);
            if (force || !file.thumbnailUrl) this.showThumbSpinner(div, img);

            await this.loadImageThumbnail(file, img, force);
        } catch (e) { /* ignore */ }
    },

    // Highlight the current photo in the film strip and center it. Touches
    // only the old and new thumbnail: looping over every strip item and
    // scrollIntoView (which re-lays out the page) cost ~100 ms per step in a
    // 2000-photo folder.
    //
    // The highlight moves now; the strip is centered on it once a frame,
    // however fast the photos go by (a key held), reading the layout once
    // before writing. Done on every step, right after the photo swapped,
    // its offsetLeft asked for a whole layout each time, and a huge
    // folder's window was moved in the middle of it: 30–250 ms a step
    updateActiveThumbnail() {
        const el = this.currentFile && this.currentFile._stripEl;
        if (this._activeStripEl && this._activeStripEl !== el) this._activeStripEl.classList.remove('active');
        this._activeStripEl = el && el.isConnected ? el : null;
        if (this._activeStripEl) el.classList.add('active');
        if (this._stripRaf) return;
        this._stripRaf = requestAnimationFrame(() => {
            this._stripRaf = 0;
            this.centerStrip();
        });
    },

    centerStrip() {
        const strip = this.elements.thumbnailStrip;
        const file = this.currentFile;
        if (!file || strip.classList.contains('hidden')) return;
        // Reads first (one layout, if any), then the writes
        const w = strip.clientWidth;
        if (!w) return;
        const win = this._stripWin;
        let target;
        if (win) {
            if (win.stale) this.updateStripWindow();
            // Where it is, worked out: its item may not be built yet
            const i = win.files.indexOf(file);
            if (i < 0 || !win.pitch) return;
            target = this.stripCenter(i, w);
        } else {
            const el = file._stripEl;
            if (!el || !el.isConnected) return;
            target = el.offsetLeft - (w - el.offsetWidth) / 2;
        }
        target = this._stripAt = Math.max(0, Math.round(target));
        if (Math.abs(strip.scrollLeft - target) > 1) strip.scrollLeft = target;
        if (win) {
            this.updateStripWindow({ left: target });
            // (built just now: makeStripItem marks the current one)
            const el = file._stripEl;
            if (el && el.isConnected && el !== this._activeStripEl) {
                if (this._activeStripEl) this._activeStripEl.classList.remove('active');
                el.classList.add('active');
                this._activeStripEl = el;
            }
        }
    },

    // Grid View with Lazy Loading. sync: every tile now, so a re-render
    // after a move keeps the scroll position.
    renderGrid({ sync = false } = {}) {
        Unsaved.soon(); // (the photos shown changed: opened, deleted, filtered)
        // Read before the tiles go: a windowed grid keeps its place
        const scrollWas = this._gridWin ? this.elements.gridView.scrollTop : null;
        this.elements.gridView.innerHTML = '';
        this._shownSelected = new Set();
        this._activeGridEl = null;

        // Tiles load once and keep their thumbnail; leaving the viewport no
        // longer blanks them (re-decoding on re-entry was a scroll-jank source)
        // Each urgent request goes to the front of the queue, so the ones
        // nearest the middle of the screen are asked for last, to be made
        // first (in DOM order, the rows below the view came first, and a
        // jump in a big folder waited seconds for the photos on screen)
        const observer = new IntersectionObserver((entries) => {
            const mid = window.innerHeight / 2;
            const far = (e) => Math.abs(e.boundingClientRect.top + e.boundingClientRect.height / 2 - mid);
            entries.filter(e => e.isIntersecting && e.target._file)
                .sort((a, b) => far(b) - far(a))
                .forEach(entry => {
                    const img = entry.target;
                    observer.unobserve(img);
                    this.loadImageThumbnail(img._file, img); // urgent: jumps the precache queue
                });
        }, { root: null, rootMargin: '1000px' });
        this.elements.gridView._observer = observer; // Stash for refreshThumbnailUI

        this.syncGridTile();
        // Subfolders of the folder being shown come first
        const files = this.viewFiles();
        const folderTiles = Folders.folderTiles();
        this.elements.gridView.append(...folderTiles);
        this.elements.gridView.classList.toggle('grid-empty', !files.length && !folderTiles.length && Folders.scope !== null && this.files.length > 0);
        // A project with no photos at all yet
        this.elements.gridView.classList.toggle('grid-empty-project', !this.files.length && !folderTiles.length);
        this.syncNoPhotos();
        this.elements.gridView.classList.toggle('grid-no-match', !files.length && Flags.active());
        const empty = this.emptyState(files, folderTiles);
        if (empty) this.elements.gridView.append(empty);
        Folders.render();

        // A huge folder: only the tiles near the view are built (gridWindow)
        this._gridWin = null;
        if (files.length >= this.GRID_WINDOW_MIN) {
            this._gridRenderToken = (this._gridRenderToken || 0) + 1;
            this.gridRendering = false;
            const spacer = () => {
                const s = document.createElement('div');
                s.className = 'grid-spacer';
                s.setAttribute('aria-hidden', 'true');
                return s;
            };
            const win = this._gridWin = {
                files, folders: folderTiles.length, observer,
                before: spacer(), after: spacer(),
                start: 0, end: 0, tiles: new Map(), pitch: 0
            };
            this.elements.gridView.append(win.before, win.after);
            this.updateGridWindow({ force: true, top: scrollWas });
            return;
        }

        // Chunked render: big folders paint the first screenfuls immediately
        // and append the rest during idle time. (gridRendering: tiles are
        // still being added, so photos can't be slotted in one by one yet.)
        const CHUNK = sync ? Infinity : 500;
        const token = (this._gridRenderToken = (this._gridRenderToken || 0) + 1);
        this.gridRendering = true;
        const renderChunk = (start) => {
            if (token !== this._gridRenderToken) return; // superseded re-render
            const frag = document.createDocumentFragment();
            const end = Math.min(start + CHUNK, files.length);
            for (let i = start; i < end; i++) {
                // Duplicates in the grid: each group under its heading
                const head = Dupes.inGrid && Dupes.gridHeading(files[i]);
                if (head) frag.appendChild(head);
                frag.appendChild(this.makeGridTile(files[i], observer));
            }
            this.elements.gridView.appendChild(frag);
            if (end >= files.length) this.gridRendering = false;
            if (end < files.length) {
                if (typeof requestIdleCallback === 'function') requestIdleCallback(() => renderChunk(end));
                else setTimeout(() => renderChunk(end), 16);
            }
        };
        renderChunk(0);
    },

    // A folder this big (shown at once) gets a windowed grid: only the tiles
    // in and near the view are built. Laying out 10,000 tiles cost ~200 ms
    // a frame while scrolling, and Select all, search and coming back from
    // a photo each touched every tile. Spacers stand in for the rows above
    // and below at their real height, so the scroll bar and every position
    // are as if all were there. Smaller folders build every tile, as before.
    GRID_WINDOW_MIN: 1000,

    // Content position (px from the grid's top edge, scrolled or not)
    gridY(el) {
        const grid = this.elements.gridView;
        return el.getBoundingClientRect().top - grid.getBoundingClientRect().top + grid.scrollTop;
    },

    // Builds the tiles the view needs, and drops the rest. force: start
    // over (a new grid, other columns, another tile size). top: the scroll
    // position to keep (the grid was just rebuilt, and is short until now).
    updateGridWindow({ force = false, top = null } = {}) {
        const win = this._gridWin;
        if (!win) return;
        const grid = this.elements.gridView;
        // Hidden (the viewer): done when it shows (resize observer, revealInGrid)
        if (!grid.clientWidth) { win.stale = true; return; }
        if (win.stale) { win.stale = false; force = true; }
        const files = win.files, n = files.length;
        const cols = this.getGridColumnCount();
        if (cols !== win.cols) force = true;
        // Read now: once the tiles go, the grid is too short to keep it
        if (force && top === null) top = grid.scrollTop;
        // Tiles taken down for a rebuild (force) that are wanted again: put
        // back as they are, not built anew. A drag of the size slider (or a
        // pinch) rebuilt every tile on each step, and that was most of it.
        let spare = null;
        const make = (i) => {
            let el = spare && spare.get(files[i]);
            if (el) spare.delete(files[i]);
            else el = this.makeGridTile(files[i], win.observer);
            win.tiles.set(files[i], el);
            return el;
        };
        const drop = (f) => {
            const el = win.tiles.get(f);
            if (!el) return;
            win.tiles.delete(f);
            const img = el.querySelector(':scope > img');
            if (img) win.observer.unobserve(img);
            el.remove();
            if (f._gridEl === el) f._gridEl = null;
            if (this._activeGridEl === el) this._activeGridEl = null;
        };
        if (force) {
            spare = new Map(win.tiles);
            win.tiles.clear();
            for (const el of spare.values()) el.remove();
            win.start = win.end = 0;
            win.cols = cols;
            // Photos sharing a row with the subfolder tiles are always there
            win.head = Math.min(n, win.folders ? Math.ceil(win.folders / cols) * cols - win.folders : 0);
            const frag = document.createDocumentFragment();
            for (let i = 0; i < win.head; i++) frag.appendChild(make(i));
            win.before.before(frag);
            win.gap = parseFloat(getComputedStyle(grid).rowGap) || 0;
            // The first windowed row starts where the top spacer does
            win.before.style.display = '';
            win.before.style.height = '0px';
            win.after.style.display = 'none';
            win.base = this.gridY(win.before);
            if (!win.pitch) win.pitch = (parseFloat(getComputedStyle(grid).gridTemplateColumns) || 150) + win.gap;
        }
        const head = win.head, rows = Math.ceil((n - head) / cols);
        const place = (pitch) => {
            const y = (top !== null ? top : grid.scrollTop) - win.base;
            const screen = Math.max(1, Math.ceil(grid.clientHeight / pitch));
            const first = Math.floor(y / pitch), last = Math.floor((y + grid.clientHeight) / pitch);
            // Still a half screen built either side: nothing to do
            const r0 = (win.start - head) / cols, r1 = (win.end - head) / cols - 1;
            if (!force && win.end > win.start && r0 <= Math.max(0, first - (screen >> 1)) && r1 >= Math.min(rows - 1, last + (screen >> 1))) return false;
            const from = Math.max(0, Math.min(rows - 1, first - screen));
            const to = Math.max(from, Math.min(rows - 1, last + screen));
            return { start: head + from * cols, end: Math.min(n, head + (to + 1) * cols) };
        };
        const apply = ({ start, end }) => {
            const o0 = win.start, o1 = win.end;
            for (let i = o0; i < o1; i++) if (i < start || i >= end) drop(files[i]);
            const lo = Math.max(start, o0), hi = Math.min(end, o1);
            const front = document.createDocumentFragment(), back = document.createDocumentFragment();
            if (lo >= hi) {
                for (let i = start; i < end; i++) back.appendChild(make(i));
            } else {
                for (let i = start; i < lo; i++) front.appendChild(make(i));
                for (let i = hi; i < end; i++) back.appendChild(make(i));
            }
            win.before.after(front);
            win.after.before(back);
            win.start = start;
            win.end = end;
            const above = (start - head) / cols, below = rows - Math.ceil((end - head) / cols);
            const size = (s, k) => {
                s.style.display = k > 0 ? '' : 'none';
                s.style.height = k > 0 ? `${k * win.pitch - win.gap}px` : '0px';
            };
            size(win.before, above);
            size(win.after, below);
        };
        const want = place(win.pitch);
        if (want) {
            apply(want);
            // The real row height, now there are tiles to measure (a theme
            // can give tiles a caption)
            const a = files[win.start] && win.tiles.get(files[win.start]);
            // Over every row built, not one: a row's height isn't quite the
            // column's width when that's a fraction of a pixel (the docked
            // sidebar's 232 px leaves one), and a hundredth of a pixel a
            // row is pixels by the end of a huge folder
            const span = Math.floor((win.end - 1 - win.start) / cols);
            const b = span > 0 && win.tiles.get(files[win.start + span * cols]);
            const pitch = a && b ? (this.gridY(b) - this.gridY(a)) / span : a ? a.offsetHeight + win.gap : 0;
            if (pitch > 0 && Math.abs(pitch - win.pitch) > 0.001) {
                win.pitch = pitch;
                force = true; // spacers redone at the right height
                apply(place(pitch));
            }
        }
        // The ones not wanted again go for good
        if (spare) for (const [f, el] of spare) { win.tiles.set(f, el); drop(f); }
        if (top !== null) grid.scrollTop = top;
    },

    // A photo's grid tile, built (and scrolled to) if the window hasn't got
    // it: for whatever needs the tile itself, to scroll it into view say
    revealInGrid(file) {
        const win = this._gridWin;
        if (!win || !file) return file ? file._gridEl : null;
        if (win.stale) this.updateGridWindow();
        if (file._gridEl && file._gridEl.isConnected) return file._gridEl;
        const i = win.files.indexOf(file);
        const grid = this.elements.gridView;
        if (i < 0 || !grid.clientWidth) return null;
        const row = Math.floor((i - win.head) / win.cols);
        grid.scrollTop = Math.max(0, win.base + row * win.pitch - (grid.clientHeight - win.pitch) / 2);
        this.updateGridWindow();
        return file._gridEl && file._gridEl.isConnected ? file._gridEl : null;
    },

    // Transparent stand-in while a tile's thumbnail is on its way
    BLANK_THUMB: 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAyNCAyNCI+PC9zdmc+',

    // Spinner on a tile until its image has a real picture (or failed).
    // Keyed to the image's own load event, so it stays up through decoding
    // rather than vanishing a beat before the photo appears.
    showThumbSpinner(tile, img) {
        const done = () => {
            if (img.src === this.BLANK_THUMB) return;
            tile.classList.remove('thumb-loading');
            img.removeEventListener('load', done);
            img.removeEventListener('error', done);
        };
        tile.classList.add('thumb-loading');
        img.addEventListener('load', done);
        img.addEventListener('error', done);
        if (img.complete && img.naturalWidth && img.src !== this.BLANK_THUMB) done();
    },

    makeGridTile(file, observer) {
        const div = document.createElement('div');
        div.className = 'grid-item';
        div.dataset.name = file.name; // a theme's tile caption (themes.js)
        div._file = file;
        file._gridEl = div;
        // Tiles are built in chunks: each one starts in the right state
        if (this.selection.has(file)) {
            div.classList.add('selected');
            (this._shownSelected || (this._shownSelected = new Set())).add(file);
        }
        if (file === this.currentFile) {
            div.classList.add('active');
            this._activeGridEl = div;
        }

        const img = document.createElement('img');
        img._file = file;
        img.alt = file.name;
        img.loading = 'lazy';
        img.decoding = 'async';

        if (file.thumbnailUrl && !file._thumbStale) {
            // Cached: paint immediately, no observer round-trip (not one
            // of old pixels, turned or edited since: it's made again first)
            img.src = file.thumbnailUrl;
            const angle = this.getDisplayRotation(file, 'thumb');
            if (angle) this.turnThumb(img, angle);
        } else {
            img.src = this.BLANK_THUMB;
            observer.observe(img);
        }

        div.appendChild(img);
        this.fitTile(img);
        if (!file.thumbnailUrl) this.showThumbSpinner(div, img);
        Folders.addChip(div, file);
        Flags.decorate(div, file);
        Edits.decorate(div, file);
        Dupes.decorate(div, file);
        // Just arrived (auto-check): a brief glow so it's easy to spot
        if (file._arrived && Date.now() - file._arrived < 6000) div.classList.add('is-new');

        // Drag onto a folder to move it there (Ctrl/Alt copies)
        if (this.dirHandle && !this.fixedFiles) {
            div.draggable = true;
            div.addEventListener('dragstart', (e) => Folders.dragStart(e, file));
        }

        div.onclick = (e) => this.handleGridClick(e, file);
        div.ondblclick = () => this.openSingle(file);
        return div;
    },

    // ---- Thumbnail pipeline ----
    //
    // Thumbnails are generated in a Web Worker (decode + downscale + encode
    // all happen off the main thread) through a small priority queue, so
    // scrolling never competes with image processing. After a folder loads,
    // every thumbnail is pre-generated in the background, and cached
    // thumbnails are kept for the whole session — scrolling anywhere in the
    // grid only ever assigns already-generated object URLs.

    THUMB_WIDTH: 320,
    THUMB_CONCURRENCY: 4,
    THUMB_FAST_PATH_BYTES: 50 * 1024, // files this small serve as their own thumbnail

    // Two workers from one source: 'thumb' (grid thumbnails, lots of small
    // jobs) and 'preview' (screen-sized single-view images), so a folder's
    // thumbnail pre-cache never delays the photo you are looking at.
    getImageWorker(kind = 'thumb') {
        const failedKey = '_' + kind + 'WorkerFailed', workerKey = '_' + kind + 'Worker';
        const jobsKey = '_' + kind + 'Jobs';
        if (this[failedKey]) return null;
        if (this[workerKey]) return this[workerKey];
        try {
            if (typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') {
                throw new Error('Worker/OffscreenCanvas unavailable');
            }
            const src = `
            // A JPEG's stored pixel size, from its frame header (null if not a
            // JPEG). Headers are small; a big one (embedded previews, color
            // profiles) is read further, up to 4 MB.
            const jpegSize = async (file) => {
                for (let len = 128 * 1024; ; len *= 4) {
                    const b = new Uint8Array(await file.slice(0, len).arrayBuffer());
                    if (b[0] !== 0xFF || b[1] !== 0xD8) return null;
                    let i = 2;
                    while (i + 9 < b.length) {
                        if (b[i] !== 0xFF) return null;
                        const m = b[i + 1];
                        if (m === 0xFF) { i++; continue; }
                        if (m === 0x01 || (m >= 0xD0 && m <= 0xD8)) { i += 2; continue; }
                        if (m === 0xD9 || m === 0xDA) return null;
                        if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) {
                            return { w: (b[i + 7] << 8) | b[i + 8], h: (b[i + 5] << 8) | b[i + 6] };
                        }
                        i += 2 + ((b[i + 2] << 8) | b[i + 3]);
                    }
                    if (b.length < len || len >= 4 * 1024 * 1024) return null;
                }
            };
            // Big JPEGs decode at a fraction of their size (n/8 — the decoder
            // skips most of the work, 4× faster on scans): the smallest that
            // still satisfies need(w, h). → { bmp, size, swapped } with the
            // orientation applied, or null to decode in full instead.
            // Off for the session where the decoder can't do it (no
            // orientation reported, or it keeps failing): no double decodes
            // WebKit's ImageDecoder decodes in full whatever size is asked for,
            // with no orientation, and can hang on a stream: off there from the start
            let scaledOff = typeof ImageDecoder === 'undefined' || typeof VideoFrame === 'undefined' || !('rotation' in VideoFrame.prototype), scaledFails = 0;
            const decodeScaled = async (file, need) => {
                if (scaledOff) return null;
                const size = await jpegSize(file);
                if (!size || !size.w || !size.h) return null;
                let n = 1;
                while (n < 8 && !need(Math.ceil(size.w * n / 8), Math.ceil(size.h * n / 8))) n++;
                if (n === 8) return null;
                const dec = new ImageDecoder({ data: file.stream(), type: 'image/jpeg',
                    desiredWidth: Math.ceil(size.w * n / 8), desiredHeight: Math.ceil(size.h * n / 8) });
                try {
                    const { image } = await dec.decode();
                    try {
                        // Only where the decoder reports the photo's orientation
                        // (and so applies it); and only a size that's enough
                        if (typeof image.rotation !== 'number') { scaledOff = true; return null; }
                        if (!need(image.codedWidth, image.codedHeight)) return null;
                        const bmp = await createImageBitmap(image);
                        scaledFails = 0;
                        return { bmp, size, swapped: image.rotation % 180 !== 0 };
                    } finally {
                        image.close();
                    }
                } catch (err) {
                    if (++scaledFails >= 5) scaledOff = true;
                    return null;
                } finally {
                    dec.close();
                }
            };
            // Previews not wanted any more (makePreview): stopped at the next step
            const dropped = new Set();
            const stop = (id) => { if (!dropped.has(id)) return false; dropped.delete(id); self.postMessage({ id, error: 'dropped' }); return true; };
            self.onmessage = async (e) => {
                if (e.data.cancel) { dropped.add(e.data.cancel); return; }
                const { id, file, targetWidth, type, edge } = e.data;
                try {
                    if (edge) {
                        // Screen-sized preview: long side \`edge\`
                        const scaled = await decodeScaled(file, (w, h) => Math.max(w, h) >= edge).catch(() => null);
                        if (scaled && stop(id)) { scaled.bmp.close(); return; }
                        const full = scaled ? scaled.bmp : await createImageBitmap(file);
                        if (stop(id)) { full.close(); return; }
                        const w = scaled ? (scaled.swapped ? scaled.size.h : scaled.size.w) : full.width;
                        const h = scaled ? (scaled.swapped ? scaled.size.w : scaled.size.h) : full.height;
                        if (Math.max(w, h) <= edge * 1.2) {
                            full.close();
                            self.postMessage({ id, result: { small: true, w, h } });
                            return;
                        }
                        const k = edge / Math.max(w, h);
                        const bmp = await createImageBitmap(full, {
                            resizeWidth: Math.max(1, Math.round(w * k)),
                            resizeHeight: Math.max(1, Math.round(h * k)),
                            resizeQuality: 'high'
                        });
                        full.close();
                        if (stop(id)) { bmp.close(); return; }
                        const canvas = new OffscreenCanvas(bmp.width, bmp.height);
                        canvas.getContext('2d').drawImage(bmp, 0, 0);
                        bmp.close();
                        const blob = await canvas.convertToBlob({ type, quality: 0.9 });
                        self.postMessage({ id, result: { blob, w, h } });
                        return;
                    }
                    // Thumbnail: \`targetWidth\` wide (either way round)
                    const scaled = await decodeScaled(file, (w, h) => Math.min(w, h) >= targetWidth).catch(() => null);
                    let bitmap;
                    if (scaled) {
                        bitmap = await createImageBitmap(scaled.bmp, { resizeWidth: targetWidth, resizeQuality: 'medium' });
                        scaled.bmp.close();
                    } else {
                        bitmap = await createImageBitmap(file, { resizeWidth: targetWidth, resizeQuality: 'medium' });
                    }
                    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
                    canvas.getContext('2d').drawImage(bitmap, 0, 0);
                    bitmap.close();
                    const blob = await canvas.convertToBlob(type === 'image/png' ? { type } : { type: 'image/jpeg', quality: 0.8 });
                    self.postMessage({ id, blob });
                } catch (err) {
                    self.postMessage({ id, error: String((err && err.message) || err) });
                }
            };`;
            const worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
            this[jobsKey] = new Map();
            worker.onmessage = (e) => {
                const jobs = this[jobsKey];
                const job = jobs.get(e.data.id);
                if (!job) return;
                jobs.delete(e.data.id);
                if (e.data.error) job.reject(new Error(e.data.error));
                else job.resolve(e.data.result || e.data.blob);
            };
            worker.onerror = () => {
                this[failedKey] = true;
                const jobs = this[jobsKey];
                this[jobsKey] = new Map();
                jobs.forEach(j => j.reject(new Error(kind + ' worker crashed')));
            };
            this[workerKey] = worker;
        } catch (e) {
            this[failedKey] = true;
            this[workerKey] = null;
        }
        return this[workerKey];
    },

    getThumbWorker() {
        return this.getImageWorker('thumb');
    },

    async generateThumbnailBlob(fileData) {
        // Keep alpha-capable formats as PNG so transparency doesn't go black
        const outType = /png|webp|gif/i.test(fileData.type || '') ? 'image/png' : 'image/jpeg';

        const worker = this.getImageWorker('thumb');
        if (worker) {
            try {
                return await new Promise((resolve, reject) => {
                    const id = (this._thumbSeq = (this._thumbSeq || 0) + 1);
                    this._thumbJobs.set(id, { resolve, reject });
                    worker.postMessage({ id, file: fileData, targetWidth: this.THUMB_WIDTH, type: outType });
                });
            } catch (e) {
                this.log('Thumbnail worker failed, using main thread: ' + e.message);
            }
        }

        // Main-thread fallback
        const bitmap = await createImageBitmap(fileData, { resizeWidth: this.THUMB_WIDTH });
        try {
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext('2d').drawImage(bitmap, 0, 0);
            return await new Promise(r => canvas.toBlob(r, outType, 0.8));
        } finally {
            bitmap.close();
        }
    },

    // Queue thumbnail generation. Urgent requests (visible tiles) jump the
    // queue ahead of background pre-caching. Returns a promise for the URL.
    ensureThumbnail(fileEntry, { urgent = false, force = false } = {}) {
        if (!force) {
            if (fileEntry.thumbnailUrl && !fileEntry._thumbStale) return Promise.resolve(fileEntry.thumbnailUrl);
            if (fileEntry._thumbPromise) {
                if (urgent) this.promoteThumbJob(fileEntry);
                return fileEntry._thumbPromise;
            }
        }

        if (!this._thumbQueue) this._thumbQueue = [];
        const job = { fileEntry, urgent };
        fileEntry._thumbPromise = new Promise((resolve, reject) => {
            job.resolve = resolve;
            job.reject = reject;
        });
        fileEntry._thumbPromise.catch(() => { }); // consumers may not await

        if (urgent) this._thumbQueue.unshift(job);
        else this._thumbQueue.push(job);
        this.pumpThumbQueue();
        return fileEntry._thumbPromise;
    },

    promoteThumbJob(fileEntry) {
        const q = this._thumbQueue || [];
        const i = q.findIndex(j => j.fileEntry === fileEntry);
        if (i >= 0) q[i].urgent = true;
        if (i > 0) q.unshift(q.splice(i, 1)[0]);
    },

    pumpThumbQueue() {
        this._thumbActive = this._thumbActive || 0;
        // The engine works on every core, so more at once go to it
        const most = Host.has('engine') ? Math.max(this.THUMB_CONCURRENCY, Math.min(12, navigator.hardwareConcurrency || 4)) : this.THUMB_CONCURRENCY;
        while (this._thumbActive < most && this._thumbQueue && this._thumbQueue.length) {
            // The folder's thumbnails made ahead wait while the photo on
            // screen is waiting for its preview (pumpPreviews starts them
            // again): up to 12 at once through the engine took every core
            // it needed. Those on screen (urgent) still come
            if (!this._thumbQueue[0].urgent && this.previewWaiting()) break;
            const job = this._thumbQueue.shift();
            this._thumbActive++;
            this.runThumbJob(job).finally(() => {
                this._thumbActive--;
                this.pumpThumbQueue();
            });
        }
    },

    async runThumbJob(job) {
        const fileEntry = job.fileEntry;
        for (let attempt = 0; ; attempt++) {
            try {
                await this.makeThumbnail(fileEntry);
                job.resolve(fileEntry.thumbnailUrl);
                return;
            } catch (e) {
                // A save landing mid-read invalidates the file snapshot: retry once
                if (attempt === 0) continue;
                fileEntry._thumbPromise = null;
                console.warn('Thumbnail error (will retry):', e);
                const fallback = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciPjx0ZXh0IHg9IjEwIiB5PSIyMCIgZm9udC1zaXplPSIyMCI+4pqcPC90ZXh0Pjwvc3ZnPg==';
                (fileEntry._thumbWaiters || []).forEach(img => { img.src = fallback; });
                fileEntry._thumbWaiters = [];
                job.reject(e);
                return;
            }
        }
    },

    async makeThumbnail(fileEntry) {
        // Don't read mid-save; the rotation queue is quick (EXIF patch)
        while (fileEntry.isBusy) await new Promise(r => setTimeout(r, 30));

        // Bytes read now include everything saved so far; any save that
        // lands while we decode shows up in the lag delta below.
        const savedAtRead = fileEntry._savedRotationTotal || 0;
        const editGen = fileEntry._editGen || 0;
        // The folder it's from: one opened meanwhile isn't asked for it,
        // nor given it to cache (the same name there is another photo)
        const folder = this.dirHandle;
        const left = () => this.dirHandle !== folder;
        // The Photos library has its own thumbnails: nothing to read or make
        if (fileEntry.handle && typeof fileEntry.handle.getThumbnail === 'function' && !fileEntry._edit) {
            const blob = await fileEntry.handle.getThumbnail(this.THUMB_WIDTH * (window.devicePixelRatio || 1));
            if ((fileEntry._editGen || 0) !== editGen) return;
            if (fileEntry.thumbnailUrl) URL.revokeObjectURL(fileEntry.thumbnailUrl);
            fileEntry.thumbnailUrl = URL.createObjectURL(blob);
            fileEntry.thumbLag = 0;
            fileEntry._thumbPromise = null;
            fileEntry._thumbStale = false;
            this.deliverThumbnail(fileEntry);
            return;
        }
        // The file as it is on disk. A HEIC, TIFF, JPEG XL or RAW is only
        // converted (readImage) when its thumbnail isn't cached: converting
        // first cost a full decode of every HEIC each time a folder opened
        const disk = await fileEntry.handle.getFile();
        if (!disk.size) throw new Error('empty file (still being written?)');
        const converted = Codec.decoded(fileEntry.name) || Raw.is(fileEntry.name);

        let blob;
        if (fileEntry._edit) {
            // Edited, not saved yet: from the edited preview (not cached)
            blob = await this.editedThumbnail(fileEntry);
        } else if (!converted && disk.size <= this.THUMB_FAST_PATH_BYTES) {
            // A copy, not the File itself — the File stops being readable
            // once the photo is rotated
            blob = new Blob([await disk.arrayBuffer()], { type: disk.type });
        } else {
            // Persistent cache: reopening a folder skips regeneration.
            // The key includes size+mtime, so edits invalidate naturally.
            const cacheKey = `${fileEntry.relPath || fileEntry.name}|${disk.size}|${disk.lastModified}`;
            // This browser's cache, then the folder's own (.jeditor) — made
            // on any computer that opened the folder — then generate
            blob = await this.idbGetThumb(cacheKey);
            if (!blob) {
                if (left()) return;
                blob = await FolderCache.getThumb(this, cacheKey);
                if (blob) this.idbPutThumb(cacheKey, blob);
                else {
                    if (left()) return;
                    blob = await this.engineThumbnail(fileEntry, folder) || await this.convertedThumbnail(fileEntry, disk);
                    if (left()) return;
                    if (blob) this.idbPutThumb(cacheKey, blob);
                }
            }
            if (left()) return;
            // Keep the folder's copy in step (skipped when it's there)
            if (blob) FolderCache.putThumb(this, cacheKey, blob);
        }
        if (!blob) throw new Error('Thumbnail encode failed');
        // Its edit changed meanwhile: a newer thumbnail is on the way
        if ((fileEntry._editGen || 0) !== editGen) return;

        if (fileEntry.thumbnailUrl) URL.revokeObjectURL(fileEntry.thumbnailUrl);
        fileEntry.thumbnailUrl = URL.createObjectURL(blob);
        fileEntry.thumbLag = (fileEntry._savedRotationTotal || 0) - savedAtRead;
        fileEntry._thumbPromise = null;
        fileEntry._thumbStale = false;
        this.deliverThumbnail(fileEntry);
    },

    // The app's engine makes it (Host.has('engine'): src/Engine.cs) from
    // the file on disk, decoding only as much as the thumbnail needs:
    // several times faster than a whole decode here. A RAW from the JPEG
    // inside it (engine/src/raw.rs, as raw.js finds it), and a HEIC when the
    // engine reads them (Host.has('engineHeic')). Null: the page makes it
    // (another kind of file, no path for the folder, or the engine couldn't)
    async engineThumbnail(fileEntry, handle = this.dirHandle) {
        if (!Host.has('engine') || !handle) return null;
        if (!/\.jpe?g$/i.test(fileEntry.name) && !Raw.is(fileEntry.name) && !(Host.has('engineHeic') && /\.hei[cf]$/i.test(fileEntry.name))) return null;
        if (!this._engineDir || this._engineDir.handle !== handle) {
            this._engineDir = { handle, path: Host.get().folderPath(handle).catch(() => null) };
        }
        const dir = await this._engineDir.path;
        if (!dir) return null;
        this._engineAsked = (this._engineAsked || 0) + 1; // test/grid-speed.perf.js counts them
        try {
            const r = await fetch(Host.get().engineThumb(dir, fileEntry.relPath || fileEntry.name, this.THUMB_WIDTH));
            return r.status === 200 ? await r.blob() : null;
        } catch (e) {
            return null;
        }
    },

    // A thumbnail made from the file: a HEIC, TIFF or JPEG XL straight from
    // the codecs' pixels, a RAW from the JPEG inside it, the rest as they are
    async convertedThumbnail(fileEntry, disk) {
        if (Codec.decoded(fileEntry.name)) {
            const blob = await Codec.thumbnail(disk, this.THUMB_WIDTH, /\.(tiff?|jxl)$/i.test(fileEntry.name)).catch(() => null);
            if (blob) return blob;
        }
        return this.generateThumbnailBlob(await this.readImage(fileEntry));
    },

    async editedThumbnail(file) {
        const src = await this.getDisplaySource(file);
        const bmp = await createImageBitmap(src.blob, { resizeWidth: this.THUMB_WIDTH, resizeQuality: 'medium' });
        try {
            const canvas = document.createElement('canvas');
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            canvas.getContext('2d').drawImage(bmp, 0, 0);
            const alpha = /\.(png|webp|gif)$/i.test(file.name);
            return await new Promise(r => canvas.toBlob(r, alpha ? 'image/png' : 'image/jpeg', 0.8));
        } finally {
            bmp.close();
        }
    },

    deliverThumbnail(fileEntry) {
        const url = fileEntry.thumbnailUrl;
        (fileEntry._thumbWaiters || []).forEach(img => {
            if (img._interim) {
                // Its picture already has the turn: straight, with no spin back
                img._interim = false;
                const was = img.style.transition;
                img.style.transition = 'none';
                this.turnThumb(img, 0);
                requestAnimationFrame(() => requestAnimationFrame(() => { img.style.transition = was; }));
            }
            img.decoding = 'async';
            img.onerror = () => { if (img.src === fileEntry.thumbnailUrl) this.thumbnailBroken(fileEntry); };
            img.src = url;
        });
        fileEntry._thumbWaiters = [];
        fileEntry._turnHeld = 0;
        // A tile drawn again while this was being made shows the old one
        for (const holder of [fileEntry._gridEl, fileEntry._stripEl]) {
            const img = holder && holder.isConnected && holder.querySelector(':scope > img');
            if (img && img.src !== url && img.src !== this.BLANK_THUMB) img.src = url;
        }
        this.applyPreviewRotation(fileEntry);
    },

    async loadImageThumbnail(fileEntry, imgElement, force = false) {
        if (!fileEntry) return;

        // Track elements that need this thumbnail
        if (!fileEntry._thumbWaiters) fileEntry._thumbWaiters = [];
        if (imgElement && !fileEntry._thumbWaiters.includes(imgElement)) {
            fileEntry._thumbWaiters.push(imgElement);
        }

        if (!force && fileEntry.thumbnailUrl && !fileEntry._thumbStale) {
            this.deliverThumbnail(fileEntry);
            return;
        }
        // Old pixels (turned or edited since, its tile not built then): made
        // again, unless that's under way already, and waited for
        const again = force || (fileEntry._thumbStale && !fileEntry._thumbPromise);
        await this.ensureThumbnail(fileEntry, { urgent: true, force: again }).catch(() => this.retryThumbnail(fileEntry));
    },

    // A thumbnail that couldn't be made, or made but not shown (the file
    // was caught half-written, say): try again a few times, a little later
    // each time, rather than leave the tile blank
    THUMB_RETRIES: 4,

    retryThumbnail(fileEntry) {
        const n = (fileEntry._thumbRetries || 0) + 1;
        if (n > this.THUMB_RETRIES) return;
        fileEntry._thumbRetries = n;
        setTimeout(() => {
            if (!this.files.includes(fileEntry) || fileEntry.thumbnailUrl) return;
            this.refreshThumbnailUI(fileEntry);
        }, 1500 * n);
    },

    thumbnailBroken(fileEntry) {
        if (!fileEntry.thumbnailUrl) return;
        URL.revokeObjectURL(fileEntry.thumbnailUrl);
        fileEntry.thumbnailUrl = null;
        fileEntry._thumbPromise = null;
        this.retryThumbnail(fileEntry);
    },

    // Drop cached thumbnails (in .jeditor) of photos that changed or are gone
    pruneFolderCache() {
        if (!FolderCache.enabled(this)) return;
        const keys = this.files.filter(f => f.size > this.THUMB_FAST_PATH_BYTES)
            .map(f => `${f.relPath || f.name}|${f.size}|${f.lastModified}`);
        // Another project opened while the cache was written: these keys
        // aren't its thumbnails, so nothing of it is pruned
        const dir = this.dirHandle;
        FolderCache.flush().then(() => { if (this.dirHandle === dir) return FolderCache.prune(this, keys); }).catch(() => { });
    },

    // Remove jEditor's data from the open folder: the trash (deleted photos
    // go for good) and the cache. For when an order is finished.
    async cleanUpFolder() {
        if (!this.dirHandle) return;
        if (!this.ensureWritable({ files: true })) return;
        const inTrash = await FolderCache.trashCount(this);
        const flagged = Flags.count();
        const edited = Edits.count();
        const items = [
            ...(edited ? [`Discards the edits kept in jEditor on ${edited} photo${edited === 1 ? '' : 's'} (the photos stay as they are on disk).`] : []),
            ...(inTrash ? [`Empties ${FolderCache.native() ? 'jEditor\'s trash' : 'the trash'}: ${inTrash} deleted photo${inTrash === 1 ? '' : 's'} will be gone for good.`] : []),
            ...(flagged ? [`Removes the flags (stars, rescan flags, color labels) from ${flagged} photo${flagged === 1 ? '' : 's'}.`] : []),
            ...(Notes.has() && !Notes.p.file ? ['Removes the project\'s notes.'] : []),
            'Removes cached thumbnails and duplicate data (rebuilt when needed), and the originals kept for undoing Auto crop.'
        ];
        const native = FolderCache.native();
        const ok = await UI.confirm({
            title: native ? 'Clean up this project?' : 'Clean up this folder?',
            message: native ? Host.say('Removes what jEditor keeps on {computer} for this project. Do this when a project is finished.')
                : 'Do this when a project is finished, before it goes to the customer.',
            items,
            note: 'Your photos are not touched.',
            ok: 'Clean up',
            danger: true
        });
        if (!ok) return;
        this.beginTask('cleanup', 'Cleaning up folder…');
        try {
            await Notes.flush();
            await FolderCache.cleanUp(this);
            Flags.clearAll();
            Edits.clearAll();
            await Notes.clear();
            // Trash undo steps can't be undone any more, and flags are gone
            this._undoStack = (this._undoStack || []).filter(e => !['trash', 'flags', 'auto-crop', 'edits', 'saved-edits'].includes(e.type));
            // (and what was undone: its copies in originals/ are gone too)
            this._redoStack = []; // (Clean Up removed their copies)
            const what = native ? 'Project cleaned up' : 'Folder cleaned up';
            this.showToast(inTrash ? `${what} — trash emptied (${inTrash})` : what, 3000);
        } catch (e) {
            this.showToast('Clean up failed: ' + e.message, 4000);
        } finally {
            this.endTask('cleanup');
        }
    },

    // Pre-generate every thumbnail in the background right after a folder
    // loads, so scrolling the grid only ever hits the cache.
    precacheThumbnails() {
        // (and the dates taken not kept yet, read quietly: sort-keys.js)
        SortKeys.soon();
        const missing = this.files.filter(f => !f.thumbnailUrl && !f._thumbPromise);
        if (missing.length === 0) return;

        const total = missing.length;
        const showProgress = total >= 30;
        if (showProgress) this.beginTask('precache', `Preparing previews 0/${total}`);
        const gen = this._precacheGen = (this._precacheGen || 0) + 1;
        let done = 0;
        missing.forEach(file => {
            this.ensureThumbnail(file, { urgent: false })
                .catch(() => { })
                .finally(() => {
                    done++;
                    if (!showProgress || gen !== this._precacheGen) return;
                    if (done === total) {
                        this.endTask('precache');
                        this.showToast(`All ${total} previews ready`, 2000, null, null, { kind: 'load' });
                        this.pruneFolderCache();
                    } else if (done % 25 === 0) {
                        this.updateTask('precache', `Preparing previews ${done}/${total}`);
                    }
                });
        });
    },


    handleGridClick(e, file) {
        this.releaseInfoTarget();
        if (e.ctrlKey || e.metaKey) {
            this.toggleSelection(file);
        } else if (e.shiftKey) {
            // Range selection: from the current photo to the clicked one
            const view = this.viewFiles();
            const idx = view.indexOf(file);
            const anchor = this.getCurrentIndex();
            const start = Math.min(anchor === -1 ? idx : anchor, idx);
            const end = Math.max(anchor === -1 ? idx : anchor, idx);
            this.selection.clear();
            for (let i = start; i <= end; i++) this.selection.add(view[i]);
            this.updateSelectionUI();
        } else {
            // Single select. Don't loadFile() here — that decodes the
            // full-resolution image into the hidden single view on every
            // grid click. Double-click / Enter opens the photo.
            this.setCurrent(file);
            this.selection.clear();
            this.selection.add(file);
            this.updateSelectionUI();
        }
    },

    toggleSelection(file) {
        if (this.selection.has(file)) {
            this.selection.delete(file);
        } else {
            this.selection.add(file);
        }
        this.updateSelectionUI();
    },

    clearSelection() {
        this.selection.clear();
        this.updateSelectionUI();
    },

    // Grid highlight: only tiles whose state changed are touched
    updateSelectionUI() {
        const shown = this._shownSelected || new Set();
        for (const f of shown) {
            if (!this.selection.has(f) && f._gridEl) f._gridEl.classList.remove('selected');
        }
        for (const f of this.selection) {
            if (f._gridEl && (!shown.has(f) || !f._gridEl.classList.contains('selected'))) f._gridEl.classList.add('selected');
        }
        this._shownSelected = new Set(this.selection);
        const active = this.currentFile && this.currentFile._gridEl;
        if (this._activeGridEl && this._activeGridEl !== active) this._activeGridEl.classList.remove('active');
        if (active) active.classList.add('active');
        this._activeGridEl = active || null;

        this.refreshInfoSoon();
        const bar = this.elements.selectionBar;
        if (this.selection.size > 0) {
            // Back before it had gone: it stays, as it was
            if (bar._leaving) { bar._leaving.cancel(); bar._leaving = null; }
            bar.classList.remove('leaving');
            const count = this.elements.selectionCount;
            count.textContent = this.selection.size.toLocaleString();
            const word = document.createElement('span');
            word.className = 'sel-word';
            word.textContent = ' selected';
            count.appendChild(word);
            document.getElementById('btn-clear-selection').title = `${this.selection.size.toLocaleString()} selected: clear the selection (Esc)`;
            // Sync needs a photo to sync from and one to sync onto
            document.getElementById('btn-sync').classList.toggle('hidden', this.selection.size < 2);
            // Shown once what's in it is in place, so it never shows at its
            // last width first
            bar.classList.remove('hidden');
        } else if (!bar.classList.contains('hidden') && !bar.classList.contains('leaving') && typeof Motion !== 'undefined' && Motion.on() && this.viewMode === 'grid') {
            // Goes the way it came: a short fade and slide down, then hidden
            bar.classList.add('leaving');
            const anim = bar.getAnimations().find(a => a.animationName === 'bar-out');
            if (!anim) { bar.classList.remove('leaving'); bar.classList.add('hidden'); return; }
            bar._leaving = anim;
            anim.finished.then(() => {
                if (bar._leaving !== anim) return;
                bar._leaving = null;
                bar.classList.add('hidden');
                bar.classList.remove('leaving');
            }, () => { });
        } else if (!bar.classList.contains('leaving')) {
            bar.classList.add('hidden');
        }
    },

    // Show one photo large (setView loads it)
    openSingle(file) {
        this.currentFile = file;
        this.setView('single');
    },

    toggleView() {
        this.setView(this.viewMode === 'single' ? 'grid' : 'single');
    },

    setView(mode) {
        // Single view needs a photo in the folder being shown
        if (mode === 'single' && !Folders.inView(this.currentFile)) {
            const first = this.viewFiles()[0];
            if (!first) {
                this.showToast('There are no photos in this folder');
                mode = 'grid';
            } else {
                this.currentFile = first;
            }
        }
        this.viewMode = mode;
        this._infoTarget = null;
        document.body.dataset.view = mode; // toasts and the phone layout follow the view
        const iconGrid = this.elements.btnToggleView.querySelector('.icon-grid');
        const iconSingle = this.elements.btnToggleView.querySelector('.icon-single');
        // Everything is shown or hidden first, and the sidebar and the
        // switch drawn after: they measure the window, and measuring it
        // half-changed laid the whole window out twice on the way back
        const grid = mode === 'grid';
        document.getElementById('main-view').classList.toggle('hidden', grid);
        this.elements.imageContainer.classList.toggle('hidden', grid);
        this.elements.gridView.classList.toggle('hidden', !grid);
        this.singleControls().classList.toggle('hidden', grid); // the floating controls
        this.elements.thumbnailStrip.classList.toggle('hidden', grid || !!this._stripOff);
        if (this.elements.stripResize) this.elements.stripResize.classList.toggle('hidden', grid || !!this._stripOff);
        this.elements.gridControls.classList.toggle('hidden', !grid);
        iconGrid.classList.toggle('hidden', grid);
        iconSingle.classList.toggle('hidden', !grid);
        Folders.render();
        this.refreshInfoSoon();

        if (grid) {
            this.syncGridTile(); // now, not when the resize observer gets round to it

            // Ensure selection UI is correct
            if (this.selection.size === 0 && Folders.inView(this.currentFile)) {
                this.selection.add(this.currentFile);
            }
            this.updateSelectionUI();

            // Scroll to current (after a moment, to allow layout)
            const current = this.currentFile;
            if (current && (current._gridEl || this._gridWin)) {
                setTimeout(() => {
                    const el = this.revealInGrid(current);
                    if (el) el.scrollIntoView({ block: 'center' });
                }, 10);
            }

        } else {
            this.showControls(false); // shown on the way in, then out of the way
            // Single view has no selection. Clear the tiles' highlight too, now
            // while the grid is hidden: left in place, the photos selected
            // last time lit up for a moment when the grid came back.
            this.selection.clear();
            this.updateSelectionUI();

            if (this.currentFile) this.loadFile(this.currentFile);
        }
    },

    loadIndex(index) {
        const view = this.viewFiles();
        if (view.length === 0) return;
        if (index < 0) index = view.length - 1;
        if (index >= view.length) index = 0;
        return this.loadFile(view[index]);
    },

    // Make `file` the current photo: header, counter, status chip, info
    // panel and film strip — everything except the big image.
    setCurrent(file) {
        this.currentFile = file;
        this.elements.fileName.textContent = file.name;
        Flags.updateHeader();
        Edits.updateHeader();
        this.updateFileCount();
        if (this._infoOpen) this.refreshInfoSoon();
        this.updateActiveThumbnail();
    },

    // ---- Single-view display pipeline ----
    //
    // Navigating must never show a blank frame. The photos either side of
    // the current one are decoded ahead of time into detached <img>
    // elements, so stepping to them is a DOM swap with no decode at all. A
    // photo that isn't ready yet shows its cached thumbnail immediately and
    // upgrades to full resolution the moment its decode finishes.

    DECODE_RADIUS: 1, // neighbors kept decoded each side (full-res scans are large)

    // ---- Display sources: screen-sized previews ----
    //
    // A 30-megapixel scan takes ~300 ms to decode and ~120 MB of memory,
    // yet the screen shows ~4 megapixels of it. The single view therefore
    // shows a screen-sized preview (made in a worker, cached per file
    // version in IndexedDB) and loads the original only when you zoom past
    // fit. Edits never use previews: crop and rotation always read the
    // original file and save it in its own format.

    // Previews kept in IndexedDB (oldest evicted): as many as fit about
    // 1.5 GB at this screen's preview size, so a 1600px preview (~0.4 MB)
    // keeps a few thousand and a 4K screen's (~2.5 MB) about 600 (it was
    // 400 of any size: a big order was made again on every visit)
    PREVIEW_CACHE_BYTES: 1.5 * 1024 * 1024 * 1024,
    previewCacheMax() {
        const edge = this.previewEdge();
        const bytes = edge * edge * (2 / 3) * 0.22; // a JPEG at 0.9, about
        return Math.max(400, Math.min(5000, Math.floor(this.PREVIEW_CACHE_BYTES / bytes)));
    },

    previewEdge() {
        const dpr = window.devicePixelRatio || 1;
        return Math.min(4096, Math.max(1600, Math.round(Math.max(screen.width, screen.height) * dpr)));
    },

    // What to show for `file` at screen size, read from its current bytes:
    // { url, blob?, isPreview, savedAtRead, w, h } with w×h the original size.
    // A photo with an edit not saved yet (edits.js) is shown with it, unless
    // raw: the crop editor and Auto crop work on the photo as it is.
    // viewer: asked for by the photo view, to show or have ready. Its
    // preview waits its turn and is dropped when you've moved on
    // (makePreview); anyone else's (Adjust, Crop, Duplicates) is made
    // whatever photo is on screen, and keeps one the viewer asked for too.
    getDisplaySource(file, { raw = false, viewer = false } = {}) {
        if (!raw && file._edit) return this.editedSource(file);
        if (file._sourcePromise) {
            if (!viewer) file._previewPinned = true;
            return file._sourcePromise;
        }
        file._previewPinned = !viewer;
        // How it went, for the log (loadFile): each step and its time
        const trace = file._trace = { t0: performance.now(), steps: [], from: '' };
        const step = (name, t) => trace.steps.push([name, Math.round(performance.now() - t)]);
        const p = (async () => {
            let t = performance.now();
            while (file.isBusy) await new Promise(r => setTimeout(r, 30));
            // Just rotated: carry its cached preview over first (a few ms)
            // instead of making a new one from the full scan
            if (file._cacheFrom) await this.carryCache(file).catch(() => { });
            if (performance.now() - t > 20) step('saving', t);
            const savedAtRead = file._savedRotationTotal || 0;
            // Keyed by the file on disk: a HEIC, TIFF, JPEG XL or RAW whose
            // preview is cached isn't converted at all (that full decode
            // came first, cached or not, on every open)
            t = performance.now();
            const disk = await file.handle.getFile();
            step('disk', t);
            const edge = this.previewEdge();
            const key = `p|${file.relPath || file.name}|${disk.size}|${disk.lastModified}|${edge}`;
            if (file._preview && file._preview.key === key) {
                trace.from = 'kept';
                return file._preview;
            }
            const keep = (rec) => {
                if (file._preview) URL.revokeObjectURL(file._preview.url);
                file._preview = {
                    key, blob: rec.blob, url: URL.createObjectURL(rec.blob),
                    isPreview: true, savedAtRead, w: rec.w, h: rec.h
                };
                return file._preview;
            };
            const converted = Codec.decoded(file.name) || Raw.is(file.name);
            t = performance.now();
            let rec = converted ? await this.idbGet('previews', key) : null;
            if (converted) step('cache', t);
            if (rec && rec.blob) {
                trace.from = 'cache';
                return keep(rec);
            }
            // The app's engine: a HEIC or RAW without converting it here first
            if (converted && this.engineMakes(file)) {
                rec = await this.makePreview(file, (slot) => this.enginePreview(file, edge, slot.signal), 'engine');
                if (rec) {
                    trace.from = 'engine';
                    this.idbPutPreview(key, rec);
                    return keep(rec);
                }
            }
            t = performance.now();
            const data = converted ? await this.readImage(file) : disk;
            if (converted) step('convert', t);

            // Already about screen size? The header says so: show the
            // original without decoding it in the worker first (that full
            // decode only to learn "it's small" doubled the load time of
            // screen-sized scans)
            t = performance.now();
            const head = new Uint8Array(await data.slice(0, 256 * 1024).arrayBuffer());
            const dims = ImageMeta.readPixelSize(head);
            if (dims && Math.max(dims.w, dims.h) <= edge * 1.2) {
                const src = await this.getOriginalSource(file, data, savedAtRead);
                step('read', t);
                trace.from = 'original';
                return { ...src, w: dims.w, h: dims.h };
            }

            if (!converted) {
                rec = await this.idbGet('previews', key);
                step('cache', t);
                if (rec) trace.from = 'cache';
            }
            if (!rec) {
                rec = await this.makePreview(file, (slot) => this.generatePreview(data, edge, slot.signal), 'worker');
                if (rec && rec.blob) {
                    trace.from = 'made';
                    this.idbPutPreview(key, rec);
                }
            }
            if (rec && rec.blob) return keep(rec);
            // Already screen-sized (or no worker): the original is the source
            t = performance.now();
            const src = await this.getOriginalSource(file, data, savedAtRead);
            step('read', t);
            trace.from = 'original';
            return src;
        })();
        file._sourcePromise = p;
        p.catch(() => { }).finally(() => { if (file._sourcePromise === p) file._sourcePromise = null; });
        return p;
    },

    // `blob` (the photo, or its preview) with `edit` on it, as a canvas:
    // spots, the crop and turns, adjustments, then paint. w×h is the
    // photo's own size; scale is how much smaller than that `blob` is
    async drawEdited(blob, edit, w = 0, h = 0) {
        const bmp = await createImageBitmap(blob);
        // Its size in the photo's own pixels (the preview is smaller)
        const scale = Math.max(w || bmp.width, h || bmp.height) / Math.max(bmp.width, bmp.height);
        let canvas, map, ed;
        try {
            // Spots first (retouch.js): on the whole photo
            const base = await Retouch.retouched(bmp, edit);
            ed = CropEditor.fromSnapshot(bmp.width, bmp.height, edit);
            canvas = ed.drawOutput(base);
            map = Develop.cropMap(ed, bmp.width, bmp.height);
            if (base !== bmp) base.width = base.height = 0;
        } finally {
            bmp.close();
        }
        if (edit.adj) Develop.applyCanvas(canvas, edit.adj, { scale: 1 / scale, map });
        // And paint over it all (paint.js; a new canvas when Paint's canvas
        // is bigger or smaller)
        const out = await Paint.onto(canvas, edit, ed);
        if (out !== canvas) canvas.width = canvas.height = 0;
        return { canvas: out, scale };
    },

    // Zoomed in on a photo with an edit not saved yet: the edit on the
    // photo's own pixels, as Save will write it, so 100% and past it show
    // real pixels (the screen-sized one only got bigger and softer)
    async editedFullSource(file) {
        const gen = file._editGen || 0, edit = file._edit;
        if (file._editedFull && file._editedFull.gen === gen) return file._editedFull;
        while (file.isBusy) await new Promise(r => setTimeout(r, 30));
        const savedAtRead = file._savedRotationTotal || 0;
        const { canvas } = await this.drawEdited(await this.readImage(file), edit);
        const alpha = /\.(png|webp|gif)$/i.test(file.name);
        const out = await new Promise(r => canvas.toBlob(r, alpha ? 'image/png' : 'image/jpeg', 0.95));
        canvas.width = canvas.height = 0;
        if (!out) throw new Error('encoding failed');
        if ((file._editGen || 0) !== gen || file._edit !== edit) throw new Error('edited meanwhile');
        if (file._editedFull) URL.revokeObjectURL(file._editedFull.url);
        file._editedFull = { gen, url: URL.createObjectURL(out), isPreview: false, edited: true, savedAtRead };
        return file._editedFull;
    },

    // The photo with its edit, at screen size: made from the photo's own
    // preview, so it's quick, and it's what Save will write (at full size)
    editedSource(file) {
        const gen = file._editGen || 0;
        if (file._editPromise && file._editPromise._gen === gen) return file._editPromise;
        const p = (async () => {
            const edit = file._edit;
            const raw = await this.getDisplaySource(file, { raw: true });
            const key = `${raw.url}|${gen}`;
            if (file._edited && file._edited.key === key) return file._edited;
            const blob = raw.blob || await (await fetch(raw.url)).blob();
            const { canvas, scale } = await this.drawEdited(blob, edit, raw.w, raw.h);
            const alpha = /\.(png|webp|gif)$/i.test(file.name);
            const out = await new Promise(r => canvas.toBlob(r, alpha ? 'image/png' : 'image/jpeg', 0.92));
            const w = Math.round(canvas.width * scale), h = Math.round(canvas.height * scale);
            canvas.width = canvas.height = 0;
            if (!out) throw new Error('encoding failed');
            const src = { key, blob: out, url: URL.createObjectURL(out), isPreview: true, edited: true, savedAtRead: raw.savedAtRead, w, h };
            if ((file._editGen || 0) !== gen) return src; // edited again meanwhile: not kept
            if (file._edited) URL.revokeObjectURL(file._edited.url);
            file._edited = src;
            return src;
        })();
        p._gen = gen;
        file._editPromise = p;
        p.catch(() => { }).finally(() => { if (file._editPromise === p) file._editPromise = null; });
        return p;
    },

    // An edit not saved yet was made, changed or dropped: show the photo
    // as it now will be
    editChanged(f) {
        this.dropEdited(f);
        f._dims = undefined;
        f._thumbStale = true;
        f._sourceGen = (f._sourceGen || 0) + 1; // in-flight decodes won't be cached
        f._decodePromise = null;
        this.dropDecoded(f);
        this.refreshThumbnailUI(f);
        if (this.currentFile === f && this.viewMode === 'single' && !this.cropState.active) this.loadFile(f);
        if (this._infoOpen && this.currentFile === f) this.fillInfoPanel(f);
    },

    // Forget the edited preview (and any being made)
    dropEdited(f) {
        f._editGen = (f._editGen || 0) + 1;
        if (f._edited) {
            URL.revokeObjectURL(f._edited.url);
            delete f._edited;
        }
        if (f._editedFull) {
            URL.revokeObjectURL(f._editedFull.url);
            delete f._editedFull;
        }
        f._editPromise = null;
    },

    // A File from getFile() is a snapshot: once the file on disk is written
    // (a rotation, a crop) reading it fails — and so does any blob URL made
    // from it, which showed up as a broken image with the file name. So the
    // displayed original is an in-memory copy of the bytes, remade whenever
    // the file has changed. (Only screen-sized photos and zoomed-in photos
    // are shown from the original; big scans use generated previews.)
    async getOriginalSource(file, data = null, savedAtRead = null) {
        if (!data) {
            while (file.isBusy) await new Promise(r => setTimeout(r, 30));
            savedAtRead = file._savedRotationTotal || 0;
            data = await this.readImage(file);
        }
        const version = `${data.size}|${data.lastModified}`;
        if (!file.fullImageUrl || file._fullVersion !== version) {
            const copy = new Blob([await data.arrayBuffer()], { type: data.type });
            if (file.fullImageUrl) URL.revokeObjectURL(file.fullImageUrl);
            file.fullImageUrl = URL.createObjectURL(copy);
            file._fullVersion = version;
            file._fullReadAt = savedAtRead;
        }
        return { url: file.fullImageUrl, isPreview: false, savedAtRead: file._fullReadAt };
    },

    // The viewer's picture from the app's engine (Host.has('engine'):
    // src/Engine.cs), straight from the file on disk: a RAW's JPEG decoded
    // only as much as the screen needs, a HEIC (Host.has('engineHeic')) on
    // every core rather than in WebAssembly. Not a JPEG: the page's worker
    // already decodes those scaled, and was as quick (the Speed run, #241).
    // { blob, w, h } as generatePreview's, or null: the page makes it
    engineMakes(file) {
        return Host.has('engine') && !!Host.get().enginePreview && !!this.dirHandle
            && (Raw.is(file.name) || (Host.has('engineHeic') && /\.hei[cf]$/i.test(file.name)));
    },

    async enginePreview(file, edge, signal) {
        if (!this.engineMakes(file)) return null;
        const handle = this.dirHandle;
        if (!this._engineDir || this._engineDir.handle !== handle) {
            this._engineDir = { handle, path: Host.get().folderPath(handle).catch(() => null) };
        }
        const dir = await this._engineDir.path;
        if (!dir) return null;
        try {
            const r = await fetch(Host.get().enginePreview(dir, file.relPath || file.name, edge), { signal });
            const w = +r.headers.get('X-Width'), h = +r.headers.get('X-Height');
            if (r.status !== 200 || !w || !h) return null;
            this._enginePreviews = (this._enginePreviews || 0) + 1; // test/grid-speed.perf.js counts them
            return { blob: await r.blob(), w, h };
        } catch (e) {
            if (signal && signal.aborted) throw this.cancelled();
            return null;
        }
    },

    // Worker: decode, downscale to `edge`, encode. { blob, w, h },
    // { small: true, w, h } when the image is already about screen size,
    // or null when no worker is available. `signal` (makePreview's) stops
    // it at its next step, and it throws `cancelled`.
    generatePreview(fileData, edge, signal = null) {
        const worker = this.getImageWorker('preview');
        if (!worker) return Promise.resolve(null);
        const alpha = /png|webp|gif/i.test(fileData.type || '');
        return new Promise((resolve, reject) => {
            const id = (this._thumbSeq = (this._thumbSeq || 0) + 1);
            const jobs = this._previewJobs;
            jobs.set(id, { resolve: (d) => resolve(d), reject: (e) => (e && e.message === 'dropped' ? reject(this.cancelled()) : resolve(null)) });
            if (signal) signal.addEventListener('abort', () => {
                if (!jobs.has(id)) return;
                jobs.delete(id);
                worker.postMessage({ cancel: id });
                reject(this.cancelled());
            });
            worker.postMessage({ id, file: fileData, edge, type: alpha ? 'image/webp' : 'image/jpeg' });
        });
    },

    // ---- Making previews: the photo on screen first ----
    //
    // A preview is made from the whole photo (a 24-megapixel JPEG: about a
    // quarter of a second where it can't be decoded scaled, more for a big
    // scan or a RAW). They used to be made as they were asked for, all at
    // once: hold → down and every photo passed asked for its own, so the
    // one you stopped on waited for them all (760 ms at 24 MP; 1.2 s while
    // the folder's thumbnails were still being made). Now they take turns
    // in a few slots. The photo on screen goes first and always has a slot:
    // the photos either side and the ones ahead leave one free. One asked
    // for by the photo view that's no longer near the photo on screen is
    // dropped before it starts, or stopped where it is (the worker skips
    // the rest of it, the engine's request is aborted). While a key is
    // held down (presses under 80 ms apart) the photo on screen waits
    // 60 ms before it starts, so the photos flown past aren't decoded at
    // all. Previews anyone else asks for (Adjust, Crop, Duplicates:
    // _previewPinned) are never dropped.
    previewSlots() {
        return (navigator.hardwareConcurrency || 4) >= 4 ? 3 : 2;
    },

    cancelled() {
        return Object.assign(new Error('not needed now'), { cancelled: true });
    },

    // How soon a preview is wanted: 0 the photo on screen, 1 either side
    // (or asked for by anyone else), 2 a few ahead, Infinity not near it
    // (a photo-view job that's dropped)
    previewRank(file) {
        if (file === this.currentFile) return 0;
        if (file._previewPinned) return 1;
        const view = this.viewFiles();
        const n = view.length;
        const i = view.indexOf(this.currentFile), j = view.indexOf(file);
        if (i < 0 || j < 0) return Infinity;
        const d = Math.min(Math.abs(i - j), n - Math.abs(i - j));
        return d <= this.DECODE_RADIUS ? 1 + d / 10 : d <= 4 ? 2 + d / 10 : Infinity;
    },

    // run(slot) makes the preview in `slot` ({ kind, signal }); null when
    // there's nothing to make it with. Throws `cancelled` when it was dropped.
    makePreview(file, run, how) {
        if (!this._pvQueue) {
            this._pvQueue = [];
            this._pvSlots = Array.from({ length: this.previewSlots() }, () => ({ job: null }));
        }
        return new Promise((resolve, reject) => {
            this._pvQueue.push({ file, run, how, resolve, reject, queuedAt: performance.now() });
            this.pumpPreviews();
        });
    },

    pumpPreviews() {
        const q = this._pvQueue;
        if (!q) return;
        // Those not wanted now go: before they start, or where they are
        // (their cores are the photo on screen's)
        for (let k = q.length - 1; k >= 0; k--) {
            if (this.previewRank(q[k].file) === Infinity) q.splice(k, 1)[0].reject(this.cancelled());
        }
        for (const slot of this._pvSlots) {
            if (slot.job && this.previewRank(slot.job.file) === Infinity) this.stopPreviewSlot(slot);
        }
        q.sort((a, b) => this.previewRank(a.file) - this.previewRank(b.file) || a.queuedAt - b.queuedAt);
        while (q.length) {
            const job = q[0];
            const urgent = this.previewRank(job.file) === 0;
            // A key held down: the photo on screen is likely flown past too
            const held = urgent && this._navGap < 80 ? 60 - (performance.now() - this._navAt) : 0;
            if (held > 0) {
                clearTimeout(this._pvHeld);
                this._pvHeld = setTimeout(() => this.pumpPreviews(), held + 1);
                break;
            }
            const free = this._pvSlots.filter(s => !s.job);
            // The photo on screen: any slot, or one taken from a job that
            // isn't wanted as much (the photo it's for left the window)
            let slot = free[0];
            if (!slot && urgent) {
                const busy = this._pvSlots.filter(s => s.job && !s.job.file._previewPinned && this.previewRank(s.job.file) !== 0);
                busy.sort((a, b) => this.previewRank(b.job.file) - this.previewRank(a.job.file));
                if (busy[0]) {
                    this.stopPreviewSlot(busy[0]);
                    slot = busy[0];
                }
            }
            // Anything else leaves a slot free for the photo on screen
            if (!slot || (!urgent && free.length < 2)) break;
            q.shift();
            this.startPreview(slot, job);
        }
        // Thumbnails held back while the photo on screen waited go on
        if (!this.previewWaiting()) this.pumpThumbQueue();
    },

    // The photo on screen is waiting for its preview
    previewWaiting() {
        const cur = this.currentFile;
        return !!cur && !!this._pvSlots && (this._pvSlots.some(s => s.job && s.job.file === cur) || this._pvQueue.some(j => j.file === cur));
    },

    startPreview(slot, job) {
        slot.job = job;
        job.startedAt = performance.now();
        const ctl = typeof AbortController === 'function' ? new AbortController() : null;
        job.ctl = ctl;
        const done = (fn) => (v) => {
            if (job.over) return;
            job.over = true;
            if (slot.job === job) slot.job = null;
            const tr = job.file._trace;
            if (tr) {
                tr.steps.push(['wait', Math.round(job.startedAt - job.queuedAt)]);
                tr.steps.push([job.how, Math.round(performance.now() - job.startedAt)]);
            }
            fn(v);
            this.pumpPreviews();
        };
        Promise.resolve()
            .then(() => job.run({ signal: ctl && ctl.signal }))
            .then(done(job.resolve), done(job.reject));
    },

    // Stop the job in a slot, to give the slot to the photo on screen
    stopPreviewSlot(slot) {
        const job = slot.job;
        if (!job) return;
        slot.job = null;
        job.over = true;
        if (job.ctl) job.ctl.abort();
        job.reject(this.cancelled());
    },

    // Decode a file's display source into a detached element (deduped).
    // For the photo view: its preview takes its turn (makePreview), and one
    // for a photo you've moved on from comes back { cancelled: true }
    decodeFull(file) {
        const cached = file._decodedEl;
        if (cached) return Promise.resolve(cached);
        if (file._decodePromise) return file._decodePromise;
        const p = (async () => {
            let cancelled = false;
            const attempt = async () => {
                try {
                    return await this.decodeInto(file, await this.getDisplaySource(file, { viewer: true }));
                } catch (e) {
                    if (e && e.cancelled) cancelled = true;
                    return null; // the file changed or vanished mid-read
                }
            };
            let el = await attempt();
            if (cancelled) return { _decoded: false, cancelled: true };
            if (!el || !el._decoded) {
                // Usually a save landed while this was loading: read the
                // file again rather than keep a broken image
                this.forgetSources(file);
                el = await attempt();
            }
            if (!el || !el._decoded) return el || { _decoded: false }; // unreadable — not cached
            // Cache unless the file was edited (and invalidated) meanwhile
            if (file._sourceGen === p._gen) {
                file._decodedEl = el;
                if (!this._decodedFiles) this._decodedFiles = new Set();
                this._decodedFiles.add(file);
            }
            return el;
        })();
        p._gen = file._sourceGen;
        file._decodePromise = p;
        p.catch(() => { }).finally(() => {
            if (file._decodePromise === p) file._decodePromise = null;
        });
        return p;
    },

    async decodeInto(file, src) {
        const el = new Image();
        el.decoding = 'async';
        el.draggable = false;
        el.alt = file.name;
        el.src = src.url;
        el._url = src.url;
        el._savedAtRead = src.savedAtRead;
        el._isPreview = !!src.isPreview;
        const t = performance.now();
        try {
            await el.decode();
            el._decoded = true;
            el._decodeMs = Math.round(performance.now() - t);
        } catch (e) {
            el._decoded = false; // undecodable file: still shown (as broken)
        }
        el._origW = src.w || el.naturalWidth;
        el._origH = src.h || el.naturalHeight;
        return el;
    },

    // Zoomed past fit on a preview: swap in the original for full detail
    async ensureFullRes() {
        const el = this.elements.currentImage;
        const file = this._displayFile;
        if (!el || !el._isPreview || !file || file !== this.currentFile || this._upgrading === file) return;
        this._upgrading = file;
        try {
            // (with an edit not saved yet: the original with the edit on it)
            const src = file._edit ? await this.editedFullSource(file) : await this.getOriginalSource(file);
            const full = await this.decodeInto(file, src);
            if (this.elements.currentImage !== el || !full._decoded) return;
            this.swapDisplay(full, 'full', file);
            this.dropDecoded(file);
            file._decodedEl = full;
            this._decodedFiles.add(file);
        } catch (e) {
            /* stay on the preview */
        } finally {
            this._upgrading = null;
        }
    },

    // Prepare previews a few photos ahead in the direction of travel, one at
    // a time, so paging through an order never waits on a decode.
    warmPreviews(file) {
        const view = this.viewFiles();
        const n = view.length;
        const i = view.indexOf(file);
        if (i === -1 || n < 3) return;
        const dir = this._navDir || 1;
        // After the photos either side (preloadNeighbours): they're next
        const sides = [view[(i + 1) % n], view[(i - 1 + n) % n]].map(f => f && f._decodePromise).filter(Boolean);
        if (sides.length) this._warmChain = (this._warmChain || Promise.resolve()).then(() => Promise.all(sides)).catch(() => { });
        for (let d = 2; d <= 4; d++) {
            const f = view[(i + d * dir + n * 4) % n];
            if (!f || f._preview || f._warming) continue;
            f._warming = true;
            this._warmChain = (this._warmChain || Promise.resolve())
                .then(() => this.getDisplaySource(f, { viewer: true }).catch(() => { }))
                .finally(() => { f._warming = false; });
        }
    },

    // Drop every cached display source of a file so the next load re-reads it
    forgetSources(file) {
        if (file.fullImageUrl) {
            URL.revokeObjectURL(file.fullImageUrl);
            delete file.fullImageUrl;
        }
        if (file._preview) {
            URL.revokeObjectURL(file._preview.url);
            delete file._preview;
        }
        file._sourcePromise = null;
    },

    dropDecoded(file) {
        delete file._decodedEl;
        if (this._decodedFiles) this._decodedFiles.delete(file);
    },

    // Put an element on screen as the single-view image. kind is 'full' or
    // 'thumb' (a placeholder, which carries the thumbnail's rotation lag).
    swapDisplay(el, kind, file) {
        const cur = this.elements.currentImage;
        if (el !== cur) {
            cur.removeAttribute('id');
            el.id = 'current-image';
            cur.replaceWith(el);
            this.elements.currentImage = el;
        }
        this._displayKind = kind;
        this._displayFile = file;
        // The redrawn photo has the turn in it: the held one is done
        if (file) file._turnHeldView = 0;
        if (kind === 'thumb') this.sizePlaceholder(el, file);
        el.style.transition = 'none'; // no spin/float from the previous photo's transform
        el.style.opacity = '1';
        this.updateImageTransform();
        requestAnimationFrame(() => { el.style.transition = ''; });
    },

    // A thumbnail is only 320px wide; size it like the full image will be
    sizePlaceholder(el, file) {
        const box = this.elements.imageContainer;
        const cw = box.clientWidth, ch = box.clientHeight;
        const nw = el.naturalWidth, nh = el.naturalHeight;
        if (!cw || !ch || !nw || !nh) return;
        const aspect = nw / nh;
        let w = cw, h = cw / aspect;
        if (h > ch) { h = ch; w = ch * aspect; }
        if (file && file._dims && file._dims.w < w) { w = file._dims.w; h = w / aspect; }
        el.style.width = w + 'px';
        el.style.height = h + 'px';
    },

    async loadFile(file) {
        if (!file) return;

        // Token guards against out-of-order async loads during rapid navigation
        const loadToken = (this._loadToken = (this._loadToken || 0) + 1);
        const now = performance.now();
        this._navGap = now - (this._navAt || -1e9); // under 80 ms: a key held down
        this._navAt = now;
        this.setCurrent(file);
        // Its preview, if it's already waiting as a neighbour's, goes first now
        this.pumpPreviews();

        // Reset zoom/pan (rotation display is per-file via getDisplayRotation)
        this.zoom = 1;
        this.panX = 0;
        this.panY = 0;
        this.elements.imageContainer.style.cursor = 'grab';

        const ready = file._decodedEl;
        const loadStart = performance.now();
        if (ready && ready._decoded) {
            // Preloaded neighbour: on screen this frame
            this.swapDisplay(ready, 'full', file);
            this.afterDisplay(file, ready);
            this.recordLoadTime(0);
        } else {
            // Show the cached thumbnail straight away (unless it is being
            // regenerated after an edit and would show the old pixels)...
            if (file.thumbnailUrl && !file._thumbStale) {
                const ph = new Image();
                ph.draggable = false;
                ph.alt = file.name;
                ph.src = file.thumbnailUrl;
                ph._savedAtRead = (file._savedRotationTotal || 0) - (file.thumbLag || 0);
                const showPlaceholder = () => {
                    if (this._loadToken !== loadToken) return;
                    if (this._displayFile === file && this._displayKind === 'full') return;
                    this.swapDisplay(ph, 'thumb', file);
                };
                if (ph.complete && ph.naturalWidth) showPlaceholder();
                else ph.decode().then(showPlaceholder, () => { });
            } else if (!(file._turnHeldView && this._displayFile === file)) {
                // Nothing cached yet: dim the previous photo while decoding
                // (not one turning to its kept rotation: it stays until redrawn)
                this.elements.currentImage.style.opacity = '0.3';
            }

            // ...then upgrade to full resolution when the decode lands
            try {
                let el = await this.decodeFull(file);
                if (this._loadToken !== loadToken) return;
                // Dropped just as you came back to it: asked for again
                if (el.cancelled) el = await this.decodeFull(file);
                if (this._loadToken !== loadToken) return;
                if (!el._decoded) {
                    // Keep the thumbnail (or previous photo) up instead of a
                    // broken-image icon
                    this.elements.currentImage.style.opacity = '1';
                    this.showToast(`Couldn't load ${file.name} — the file may be damaged or in use`, 4000);
                    return;
                }
                this.swapDisplay(el, 'full', file);
                this.afterDisplay(file, el);
                this.recordLoadTime(performance.now() - loadStart);
                this.logLoad(file, performance.now() - loadStart, el);
            } catch (err) {
                console.error('Error loading image:', err);
                this.elements.currentImage.style.opacity = '1';
            }
        }

        if (this._loadToken !== loadToken) return;
        this.preloadNeighbours(file);
        this.warmPreviews(file);
        this.cleanupObjectURLs();
    },

    // Each photo that wasn't ready when it was asked for, in the log (the
    // debug log, and the desktop apps' log): how long it took to show at
    // full quality, and where the time went, so a slow one says why.
    //   View: IMG_0041.jpg 412 ms (made: disk 2 · cache 3 · wait 160 · worker 231 · shown 16)
    // wait: other photos' previews ahead of it; worker or engine: making
    // its preview; cache: read from the previews kept; kept: still in memory;
    // original: shown as it is (a small photo); shown: decoding it to draw
    logLoad(file, ms, el) {
        const tr = file._trace;
        const parts = tr ? tr.steps.filter(([, v]) => v > 0).map(([k, v]) => `${k} ${v}`) : [];
        if (el && el._decodeMs !== undefined) parts.push(`shown ${el._decodeMs}`);
        const big = file._dims ? ` ${file._dims.w}×${file._dims.h}` : '';
        const line = `View: ${file.name}${big} ${Math.round(ms)} ms${ms >= 500 ? ' (slow)' : ''} (${(tr && tr.from) || '?'}${parts.length ? ': ' + parts.join(' · ') : ''})`;
        this.log(line);
        try {
            const n = typeof FolderCache !== 'undefined' && FolderCache.native();
            if (n && typeof n.log === 'function') n.log('info', line);
        } catch (e) { /* the debug log has it */ }
    },

    recordLoadTime(ms) {
        if (!this._loadTimes) this._loadTimes = [];
        this._loadTimes.push(ms);
        if (this._loadTimes.length > 20) this._loadTimes.shift();
    },

    afterDisplay(file, el) {
        if (el._decoded && el._origW) file._dims = { w: el._origW, h: el._origH };
    },

    // Decode the photos either side (wrapping, like navigation does) and
    // release decoded images that fell out of that window.
    preloadNeighbours(file) {
        const view = this.viewFiles();
        const n = view.length;
        const i = view.indexOf(file);
        if (i === -1 || n < 2) return;
        const keep = new Set([file]);
        for (let d = 1; d <= this.DECODE_RADIUS; d++) {
            keep.add(view[(i + d) % n]);
            keep.add(view[(i - d + n) % n]);
        }
        keep.forEach(f => {
            if (f !== file && !f.isBusy && !f.pendingRotation) this.decodeFull(f).catch(() => { });
        });
        (this._decodedFiles || new Set()).forEach(f => {
            if (!keep.has(f) && this.elements.currentImage !== f._decodedEl) this.dropDecoded(f);
        });
    },

    cleanupObjectURLs() {
        // Thumbnails are small (≈10–30 KB each) and are kept for the whole
        // session. Only full-size images are trimmed.
        const view = this.viewFiles();
        const cur = view.indexOf(this.currentFile);
        const pos = view === this.files ? null : new Map(view.map((f, i) => [f, i]));
        const windowSizeFull = 4; // in-memory copies of originals (see getOriginalSource)


        this.files.forEach((f, i) => {
            if (f === this.currentFile) return;
            const at = pos ? pos.get(f) : i;
            // Around the ends, as navigation (and preloadNeighbours) goes:
            // the last photo is the first one's neighbour, not 1,000 away
            const d = at === undefined || cur < 0 ? Infinity : Math.abs(at - cur);
            const dist = d === Infinity ? d : Math.min(d, view.length - d);
            if (dist > windowSizeFull && f.fullImageUrl && !f._decodePromise) {
                URL.revokeObjectURL(f.fullImageUrl);
                delete f.fullImageUrl;
                if (f._decodedEl && !f._decodedEl._isPreview) this.dropDecoded(f);
            }
            // A full-size edited photo (editedFullSource) is big, and made
            // again in a moment: only the one on screen is kept
            if (f._editedFull && this._upgrading !== f) {
                URL.revokeObjectURL(f._editedFull.url);
                delete f._editedFull;
                if (f._decodedEl && !f._decodedEl._isPreview) this.dropDecoded(f);
            }
            // Previews are small, but not free; far ones come back from IndexedDB
            if (dist > 60 && f._preview && !f._sourcePromise) {
                URL.revokeObjectURL(f._preview.url);
                delete f._preview;
            }
            // Edited previews too (made again from the preview when needed)
            if (dist > 60 && f._edited && !f._editPromise) {
                URL.revokeObjectURL(f._edited.url);
                delete f._edited;
            }
        });
    },

    navigate(direction) {
        const view = this.viewFiles();
        if (view.length === 0) return;
        this._navDir = direction < 0 ? -1 : 1;
        const n = view.length;
        const at = this.getCurrentIndex();
        if (at === -1) return this.goTo(view[0]);
        let newIndex = at + direction;
        if (Math.abs(direction) > 1) {
            // Row jumps in the grid stop at the edges instead of wrapping
            newIndex = Math.max(0, Math.min(n - 1, newIndex));
        } else {
            newIndex = (newIndex + n) % n;
        }
        this.goTo(view[newIndex]);
    },

    // Up and Down in the grid: a row's worth, or, when rows don't run on
    // (duplicates in the grid start each group on a new row), the photo
    // nearest above or below on screen
    navigateRow(dir) {
        if (!Dupes.inGrid) return this.navigate(dir * this.getGridColumnCount());
        const view = this.viewFiles();
        const at = this.currentFile && this.currentFile._gridEl;
        if (!at || !at.isConnected) return this.navigate(dir);
        const r = at.getBoundingClientRect();
        const cx = r.left + r.width / 2;
        let best = null, bestRow = Infinity, bestX = Infinity;
        for (const f of view) {
            const el = f._gridEl;
            if (!el || !el.isConnected || el === at) continue;
            const b = el.getBoundingClientRect();
            const dy = (b.top - r.top) * dir;
            if (dy < r.height / 2) continue;
            const dx = Math.abs(b.left + b.width / 2 - cx);
            if (dy < bestRow - 1 || (Math.abs(dy - bestRow) <= 1 && dx < bestX)) { best = f; bestRow = dy; bestX = dx; }
        }
        if (best) this.goTo(best);
    },

    goTo(file) {
        if (!file) return;
        if (this.viewMode !== 'grid') {
            this.loadFile(file);
            return;
        }
        // Grid: select and scroll — no full-resolution decode for a
        // photo that isn't being shown large
        this.setCurrent(file);
        this.selection.clear();
        this.selection.add(file);
        this.updateSelectionUI();
        const item = this.revealInGrid(file);
        if (item) {
            const rect = item.getBoundingClientRect();
            const containerRect = this.elements.gridView.getBoundingClientRect();
            if (rect.top < containerRect.top || rect.bottom > containerRect.bottom) {
                // A key held: at once, rather than a smooth scroll begun
                // again on every repeat, never catching up
                const held = typeof Motion !== 'undefined' && Motion.held;
                item.scrollIntoView({ block: 'center', behavior: held ? 'auto' : 'smooth' });
            }
        }
    },

    // Stacking toasts: each message gets its own glass pill; concurrent
    // operations stack instead of overwriting each other. Passing the same
    // `key` updates an existing toast in place (progress → done), and
    // duration 0 keeps a toast up (with a spinner) until it is updated with
    // a duration. The same message again while it's showing bumps a ×2
    // counter instead of stacking a copy. A toast with a button stays up
    // while hovered, and clicking it dismisses it; the others let clicks
    // through to the photos underneath.
    // action: { label, run } adds a button to the toast
    // opts.type: 'success' | 'error' | 'warn' | 'info' | 'progress' (guessed
    // from the message when left out)
    TOAST_MAX: 5,
    TOAST_ICONS: {
        success: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
        error: '<path d="M8 8l8 8"/><path d="M16 8l-8 8"/>',
        warn: '<path d="M12 8v5"/><path d="M12 16.6v.01"/>',
        info: '<path d="M12 11v5.5"/><path d="M12 7.6v.01"/>',
        trash: '<path d="M5 7h14"/><path d="M10 7V5h4v2"/><path d="M7 7l1 12h8l1-12"/>',
        undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
        folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
        rotate: '<path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4v5h-5"/>',
        photos: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 16l5-5 4 4 3-3 6 6"/>',
        flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
        star: '<path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z"/>',
        search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
        crop: '<path d="M6 2v14a2 2 0 0 0 2 2h14"/><path d="M18 22V8a2 2 0 0 0-2-2H2"/>'
    },

    toastType(message, duration) {
        if (duration === 0) return 'progress';
        if (/fail|couldn.t|could not|can.t|error|not supported|blocked|invalid|damaged|already exists|requires|need(s)? a folder/i.test(message)) return 'error';
        if (/^(nothing to|there are no|no changes|that was the last|these photos were opened read-only)/i.test(message)) return 'info';
        if (/^(undid|.*undone|restored|put \d+ photos? back|removed \d+ cop)/i.test(message)) return 'undo';
        if (/^(moved|copied) [\d,]+ photos? to /i.test(message)) return 'folder';
        if (/trash/i.test(message)) return 'trash';
        if (/^rotated/i.test(message)) return 'rotate';
        if (/^(straightened|cropped|auto-cropped)/i.test(message)) return 'crop';
        if (/new photo|^loaded|^found/i.test(message)) return 'photos';
        if (/^(saved|moved|copied|made|renamed|deleted|all .* ready|folder (is up to date|cleaned)|updated|exported|shortcuts reset|slideshow)/i.test(message)) return 'success';
        return 'info';
    },

    showToast(message, duration = 3000, key = null, action = null, opts = {}) {
        // Going back several steps (history.js) says so once, at the end
        if (this._quietToasts) return;
        // An undo's message: Redo on it, while that's still the next redo
        const redo = this._offerRedo;
        if (redo && !action && opts && opts.kind === 'undo') {
            action = {
                label: 'Redo',
                run: () => {
                    const s = this._redoStack || [];
                    if (s[s.length - 1] === redo) this.redo();
                    else this.showToast(Host.say('Something else changed since — use Ctrl+Shift+Z'));
                }
            };
        }
        // A kind turned off in Settings → Messages (errors always show)
        if (opts && opts.kind && opts.type !== 'error' && !this.toastOn(opts.kind)) return;
        message = Host.say(message);
        let stack = document.getElementById('toast-stack');
        if (!stack) {
            stack = document.createElement('div');
            stack.id = 'toast-stack';
            stack.setAttribute('role', 'status');
            stack.setAttribute('aria-live', 'polite');
            document.body.appendChild(stack);
            // Kept clear of the single view's controls (fit.js)
            if (typeof Fit !== 'undefined') Fit.watch(stack);
        }
        const live = [...stack.children].filter(t => !t.classList.contains('leaving'));
        let toast = key ? live.find(t => t.dataset.key === key) : null;
        // The same message again: count it rather than stack a copy
        if (!toast && !key && !action) {
            toast = live.find(t => !t.dataset.key && !t.classList.contains('has-action') && t._message === message);
            if (toast) {
                toast._repeat = (toast._repeat || 1) + 1;
                toast.classList.remove('bump');
                void toast.offsetWidth; // restart the bump animation
                toast.classList.add('bump');
            }
        }
        const isNew = !toast;
        if (isNew) {
            toast = document.createElement('div');
            toast.className = 'toast';
            if (key) toast.dataset.key = key;
            toast.addEventListener('mouseenter', () => this.pauseToast(toast));
            toast.addEventListener('mouseleave', () => this.resumeToast(toast));
            toast.addEventListener('click', (e) => {
                if (!e.target.closest('.toast-action')) this.dismissToast(toast);
            });
            stack.appendChild(toast);
            // Keep the stack short: the oldest finished toasts make way
            const extra = live.length + 1 - this.TOAST_MAX;
            if (extra > 0) live.filter(t => t._duration > 0).slice(0, extra).forEach(t => this.dismissToast(t));
        } else if (message !== toast._message || key) {
            toast._repeat = message === toast._message ? toast._repeat : 1;
        }
        const type = opts.type || this.toastType(message, duration);
        toast._message = message;
        toast._duration = duration;
        toast.className = `toast t-${type}` + (isNew ? '' : ' visible') +
            (toast.classList.contains('bump') ? ' bump' : '');

        // Icon · message · ×n · action
        toast.textContent = '';
        const icon = document.createElement('span');
        icon.className = 'toast-icon';
        icon.innerHTML = type === 'progress'
            ? '<span class="toast-spinner"></span>'
            : `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${this.TOAST_ICONS[opts.icon] || this.TOAST_ICONS[type] || this.TOAST_ICONS.info}</svg>`;
        const msg = document.createElement('span');
        msg.className = 'toast-msg';
        msg.textContent = message;
        toast.append(icon, msg);
        if (toast._repeat > 1) {
            const n = document.createElement('span');
            n.className = 'toast-count';
            n.textContent = `×${toast._repeat}`;
            toast.appendChild(n);
        }
        if (action) {
            const btn = document.createElement('button');
            btn.className = 'toast-action';
            btn.textContent = action.label;
            btn.addEventListener('click', () => {
                this.dismissToast(toast);
                action.run();
            });
            toast.appendChild(btn);
            toast.classList.add('has-action');
        }

        if (isNew) requestAnimationFrame(() => requestAnimationFrame(() => toast.classList.add('visible')));
        if (toast._timer) clearTimeout(toast._timer);
        toast._timer = null;
        toast._remaining = duration;
        if (duration > 0 && !toast._paused) this.resumeToast(toast, true);
        return toast;
    },

    pauseToast(toast) {
        toast._paused = true;
        if (!toast._timer) return;
        clearTimeout(toast._timer);
        toast._timer = null;
        toast._remaining = Math.max(400, toast._remaining - (performance.now() - toast._started));
    },

    resumeToast(toast, fresh = false) {
        if (!fresh) {
            toast._paused = false;
        }
        if (!(toast._duration > 0) || toast._timer) return;
        toast._started = performance.now();
        toast._timer = setTimeout(() => this.dismissToast(toast), toast._remaining);
    },

    // Slide out, then let the toasts below close the gap smoothly
    dismissToast(toast) {
        if (!toast || toast.classList.contains('leaving')) return;
        clearTimeout(toast._timer);
        toast.classList.add('leaving');
        toast.classList.remove('visible');
        toast.style.marginBottom = `-${toast.offsetHeight + 8}px`;
        setTimeout(() => toast.remove(), 300);
    },

    // ---- Keyboard shortcuts ----
    //
    // Every shortcut is a named action with default keys. Any of them can be
    // rebound in the Keyboard Shortcuts panel (?); changes persist in
    // localStorage under 'jeditor.keys'. Keys match exactly, modifiers
    // included, so Ctrl+C never triggers C. The crop editor has its own set.

    KEY_ACTIONS: [
        // [id, context, group, label, default keys]
        ['nav.prev', 'global', 'Navigate', 'Previous photo', ['ArrowLeft']],
        ['nav.next', 'global', 'Navigate', 'Next photo', ['ArrowRight']],
        ['nav.up', 'global', 'Navigate', 'Row up (grid)', ['ArrowUp']],
        ['nav.down', 'global', 'Navigate', 'Row down (grid)', ['ArrowDown']],
        ['nav.first', 'global', 'Navigate', 'First photo', ['Home']],
        ['nav.last', 'global', 'Navigate', 'Last photo', ['End']],
        ['edit.rotateLeft', 'global', 'Edit', 'Rotate left (whole selection in grid)', ['[', ',', 'Shift+ArrowLeft']],
        ['edit.rotateRight', 'global', 'Edit', 'Rotate right (whole selection in grid)', [']', '.', 'Shift+ArrowRight']],
        ['edit.rotate180', 'global', 'Edit', 'Rotate 180° (whole selection in grid)', ['\\']],
        ['edit.flipH', 'global', 'Edit', 'Flip left to right (whole selection in grid)', ['Shift+H']],
        ['edit.flipV', 'global', 'Edit', 'Flip upside down (whole selection in grid)', ['Shift+V']],
        ['edit.crop', 'global', 'Edit', 'Crop & straighten', ['C']],
        ['edit.adjust', 'global', 'Edit', 'Adjust: light, color, curves', ['E']],
        ['edit.paint', 'global', 'Edit', 'Paint: brushes, shapes, text and layers', ['B']],
        ['edit.copyAdjust', 'global', 'Edit', 'Copy the photo\'s adjustments', ['Ctrl+Shift+C']],
        ['edit.pasteAdjust', 'global', 'Edit', 'Paste adjustments (onto the selection in grid)', ['Ctrl+Shift+V']],
        ['edit.syncAdjust', 'global', 'Edit', 'Sync: the outlined photo\'s adjustments onto the rest of the selection', ['Ctrl+Shift+S']],
        ['edit.saveOver', 'global', 'Edit', 'Write edits to file: the original file is untouched until this writes your edits into it (the selection in grid; Ctrl+Z puts the original back)', ['Ctrl+S']],
        ['edit.copyImage', 'global', 'Edit', 'Copy the photo as it looks, to paste into another app', ['Ctrl+C']],
        ['edit.pasteImage', 'global', 'Edit', 'Paste an image from another app: a new picture, in Paint', ['Ctrl+V']],
        ['edit.rename', 'global', 'Edit', 'Rename (the selection in grid view)', ['F2']],
        ['edit.trash', 'global', 'Edit', 'Move to trash', ['Delete']],
        ['edit.undo', 'global', 'Edit', 'Undo', ['Ctrl+Z']],
        ['edit.redo', 'global', 'Edit', 'Redo', ['Ctrl+Shift+Z', 'Ctrl+Y']],
        ['edit.history', 'global', 'Edit', 'Undo history: go back several steps', ['H']],
        ['edit.selectAll', 'global', 'Edit', 'Select all (grid)', ['Ctrl+A']],
        ['flag.star', 'global', 'Flags', 'Pick / unpick', ['P']],
        ['flag.reject', 'global', 'Flags', 'Reject / unreject (the tile dims)', ['X']],
        ['flag.rescan', 'global', 'Flags', 'Needs rescan on / off', ['Shift+X']],
        ['flag.red', 'global', 'Flags', 'Red label', ['1']],
        ['flag.yellow', 'global', 'Flags', 'Yellow label', ['2']],
        ['flag.green', 'global', 'Flags', 'Green label', ['3']],
        ['flag.blue', 'global', 'Flags', 'Blue label', ['4']],
        ['flag.purple', 'global', 'Flags', 'Purple label', ['5']],
        ['flag.clear', 'global', 'Flags', 'Clear flags', ['U']],
        ['edit.autoCrop', 'global', 'Edit', 'Auto crop the selection (grid)', ['Shift+A']],
        ['edit.cropLike', 'global', 'Edit', 'Crop the selection like the last crop (grid)', ['Shift+P']],
        ['edit.upright', 'global', 'Edit', 'Turn upright (the selection, or the photo)', ['Shift+U']],
        ['edit.moveTo', 'global', 'Folders', 'Move to a folder…', ['M']],
        ['edit.copyTo', 'global', 'Folders', 'Copy to a folder…', ['Shift+M']],
        ['folders.new', 'global', 'Folders', 'New folder', ['Shift+N']],
        ['folders.up', 'global', 'Folders', 'Up one folder (grid)', ['Backspace', 'Alt+ArrowUp']],
        ['folders.all', 'global', 'Folders', 'Switch between All photos and folders (grid)', ['A']],
        ['folders.rail', 'global', 'Folders', 'Show / hide the sidebar', ['Ctrl+B']],
        ['view.toggle', 'global', 'View', 'Toggle grid / single view', ['Space']],
        ['view.grid', 'global', 'View', 'Grid view', ['G']],
        ['view.single', 'global', 'View', 'Single view', ['S']],
        ['view.open', 'global', 'View', 'Open photo (grid)', ['Enter']],
        ['view.back', 'global', 'View', 'Back to grid / clear selection', ['Escape']],
        ['view.zoomIn', 'global', 'View', 'Zoom in', ['+', '=']],
        ['view.zoomOut', 'global', 'View', 'Zoom out', ['-']],
        ['view.zoomFit', 'global', 'View', 'Zoom to fit', ['0']],
        ['view.info', 'global', 'View', 'Info: the photo, or the folder or selection in the grid', ['I']],
        ['view.notes', 'global', 'View', 'Notes: a scratchpad for this project', ['N']],
        ['view.fullscreen', 'global', 'View', 'Full screen', ['F']],
        ['view.slideshow', 'global', 'View', 'Slideshow', []],
        ['app.dupes', 'global', 'App', 'Find duplicates (WIP)', ['D']],
        ['app.convert', 'global', 'App', 'Convert: format, quality and storage…', []],
        ['app.import', 'global', 'App', 'Import from a camera or card…', ['Ctrl+I']],
        ['app.refresh', 'global', 'App', 'Rescan folder', ['R']],
        ['app.search', 'global', 'App', 'Find a photo or folder (Find anything)', ['Ctrl+F', '/']],
        ['app.palette', 'global', 'App', 'Find anything: photos, folders, projects and commands', ['Ctrl+K']],
        ['app.shortcuts', 'global', 'App', 'Keyboard shortcuts', ['?']],
        ['app.guide', 'global', 'App', 'Guide: how-tos and shortcuts', ['F1']],
        ['app.tour', 'global', 'App', 'Take the tour', []],
        ['app.home', 'global', 'App', 'Home', ['Ctrl+Shift+H']],
        ['app.settings', 'global', 'App', 'Settings', ['Ctrl+,']],
        ['app.debug', 'global', 'App', 'Debug console', ['Ctrl+Shift+D']],
        ['crop.save', 'crop', 'Crop & Straighten', 'Save', ['Enter']],
        ['crop.saveNext', 'crop', 'Crop & Straighten', 'Save, then crop next photo', ['Shift+Enter']],
        ['crop.cancel', 'crop', 'Crop & Straighten', 'Cancel', ['Escape']],
        ['crop.rotateLeft', 'crop', 'Crop & Straighten', 'Rotate left 90°', ['[']],
        ['crop.rotateRight', 'crop', 'Crop & Straighten', 'Rotate right 90°', [']']],
        ['crop.rotate180', 'crop', 'Crop & Straighten', 'Rotate 180°', ['\\']],
        ['crop.flipH', 'crop', 'Crop & Straighten', 'Flip left to right', ['Shift+H']],
        ['crop.flipV', 'crop', 'Crop & Straighten', 'Flip upside down', ['Shift+V']],
        ['crop.angleDown', 'crop', 'Crop & Straighten', 'Straighten −0.1°', [',']],
        ['crop.angleUp', 'crop', 'Crop & Straighten', 'Straighten +0.1°', ['.']],
        ['crop.angleDownBig', 'crop', 'Crop & Straighten', 'Straighten −1°', ['<']],
        ['crop.angleUpBig', 'crop', 'Crop & Straighten', 'Straighten +1°', ['>']],
        ['crop.angleZero', 'crop', 'Crop & Straighten', 'Straighten back to 0°', ['0']],
        ['crop.level', 'crop', 'Crop & Straighten', 'Level tool', ['L']],
        ['crop.loupe', 'crop', 'Crop & Straighten', 'Loupe (a close-up of the edge being dragged) on / off', ['M']],
        ['crop.zoomIn', 'crop', 'Crop & Straighten', 'Zoom in', ['+', '=']],
        ['crop.zoomOut', 'crop', 'Crop & Straighten', 'Zoom out', ['-']],
        ['crop.zoomFit', 'crop', 'Crop & Straighten', 'Zoom to fit the crop', ['Z']],
        ['crop.auto', 'crop', 'Crop & Straighten', 'Auto: straighten and crop to the print', ['Shift+A']],
        ['crop.undo', 'crop', 'Crop & Straighten', 'Undo last adjustment', ['Ctrl+Z']],
        ['crop.redo', 'crop', 'Crop & Straighten', 'Redo', ['Ctrl+Shift+Z', 'Ctrl+Y']],
        ['crop.aspect', 'crop', 'Crop & Straighten', 'Next aspect ratio', ['A']],
        ['crop.swap', 'crop', 'Crop & Straighten', 'Swap portrait / landscape', ['X']],
        ['crop.previous', 'crop', 'Crop & Straighten', 'Reuse previous crop', ['P']],
        ['crop.selectAll', 'crop', 'Crop & Straighten', 'Select whole image', ['Ctrl+A']],
        ['crop.reset', 'crop', 'Crop & Straighten', 'Reset', ['R']],
        ['adjust.done', 'adjust', 'Adjust', 'Back to Photos (what you did is kept)', ['Enter']],
        ['adjust.doneNext', 'adjust', 'Adjust', 'The next photo, in Adjust', ['Shift+Enter']],
        ['adjust.cancel', 'adjust', 'Adjust', 'Back to Photos (what you did is kept)', ['Escape']],
        ['adjust.before', 'adjust', 'Adjust', 'Before and after', ['\\']],
        ['adjust.auto', 'adjust', 'Adjust', 'Auto (levels from the photo)', ['Shift+A']],
        ['adjust.autoColor', 'adjust', 'Adjust', 'Auto color (each channel)', ['Shift+C']],
        ['adjust.whiteBalance', 'adjust', 'Adjust', 'White balance: click something gray', ['W']],
        ['adjust.reset', 'adjust', 'Adjust', 'Reset everything', ['R']],
        ['adjust.clip', 'adjust', 'Adjust', 'Show clipping: lost highlights red, lost shadows blue', ['J']],
        ['adjust.marks', 'adjust', 'Adjust', 'Show or hide the marks of spots, dust and scratches (in Heal and Restore)', ['H']],
        ['adjust.brushSmaller', 'adjust', 'Adjust', 'Brush smaller: spots, and a mask\'s brush (Alt + the wheel over the photo sizes it too, and Alt + right-drag sideways)', ['[']],
        ['adjust.brushBigger', 'adjust', 'Adjust', 'Brush bigger: spots, and a mask\'s brush (Alt + the wheel over the photo sizes it too, and Alt + right-drag sideways)', [']']],
        ['adjust.brushSofter', 'adjust', 'Adjust', 'Brush softer (Alt + right-drag up and down sets the softness too)', ['Shift+[']],
        ['adjust.brushHarder', 'adjust', 'Adjust', 'Brush harder (Alt + right-drag up and down sets the softness too)', ['Shift+]']],
        ['adjust.copy', 'adjust', 'Adjust', 'Copy the adjustments', ['Ctrl+Shift+C']],
        ['adjust.paste', 'adjust', 'Adjust', 'Paste adjustments', ['Ctrl+Shift+V']],
        ['adjust.sync', 'adjust', 'Adjust', 'Sync: these settings onto the others selected in the strip', ['Ctrl+Shift+S']],
        ['adjust.autoSync', 'adjust', 'Adjust', 'Auto Sync: what you change goes onto the others selected in the strip too', ['Ctrl+Alt+Shift+S']],
        ['adjust.saveOver', 'adjust', 'Adjust', 'Write edits to file: the original file is untouched until this writes your edits into it', ['Ctrl+S']],
        ['adjust.copyImage', 'adjust', 'Adjust', 'Copy the photo as it looks, to paste into another app', ['Ctrl+C']],
        ['adjust.pasteImage', 'adjust', 'Adjust', 'Paste an image from another app: a new picture, in Paint', ['Ctrl+V']],
        ['adjust.zoomIn', 'adjust', 'Adjust', 'Zoom in (Ctrl+wheel or a pinch zooms where the pointer is)', ['Ctrl+=', 'Ctrl++']],
        ['adjust.zoomOut', 'adjust', 'Adjust', 'Zoom out', ['Ctrl+-']],
        ['adjust.zoomFit', 'adjust', 'Adjust', 'Fit the photo (double-click: Fit or 100%)', ['Ctrl+0']],
        ['adjust.zoom100', 'adjust', 'Adjust', 'Show at 100% (zoomed in, drag or Space+drag moves about)', ['Ctrl+1']],
        ['adjust.undo', 'adjust', 'Adjust', 'Undo', ['Ctrl+Z']],
        ['adjust.redo', 'adjust', 'Adjust', 'Redo', ['Ctrl+Shift+Z', 'Ctrl+Y']],
        ['paint.done', 'paint', 'Paint', 'Crop, put down what\'s being moved, or back to Photos (what you did is kept)', ['Enter']],
        ['paint.cancel', 'paint', 'Paint', 'Put back what\'s being moved, or back to Photos (what you did is kept)', ['Escape']],
        ['paint.undo', 'paint', 'Paint', 'Undo', ['Ctrl+Z']],
        ['paint.redo', 'paint', 'Paint', 'Redo', ['Ctrl+Shift+Z', 'Ctrl+Y']],
        ['paint.move', 'paint', 'Paint', 'Move', ['V']],
        ['paint.rectSelect', 'paint', 'Paint', 'Rectangle select', ['M']],
        ['paint.lasso', 'paint', 'Paint', 'Lasso', ['L']],
        ['paint.wand', 'paint', 'Paint', 'Magic wand', ['W']],
        ['paint.brush', 'paint', 'Paint', 'Brush', ['B']],
        ['paint.pencil', 'paint', 'Paint', 'Pencil', ['N']],
        ['paint.eraser', 'paint', 'Paint', 'Eraser (again: block, soft)', ['E']],
        ['paint.heal', 'paint', 'Paint', 'Spot heal (again: heal)', ['J']],
        ['paint.clone', 'paint', 'Paint', 'Clone stamp', ['S']],
        ['paint.fill', 'paint', 'Paint', 'Fill (again: gradient, then recolor)', ['G']],
        ['paint.line', 'paint', 'Paint', 'Line', ['U']],
        ['paint.rect', 'paint', 'Paint', 'Rectangle', ['R']],
        ['paint.ellipse', 'paint', 'Paint', 'Ellipse', ['O']],
        ['paint.text', 'paint', 'Paint', 'Text', ['T']],
        ['paint.picker', 'paint', 'Paint', 'Color picker', ['I']],
        ['paint.hand', 'paint', 'Paint', 'Hand', ['H']],
        ['paint.crop', 'paint', 'Paint', 'Crop: drag past the picture for more canvas', ['C']],
        ['paint.smaller', 'paint', 'Paint', 'Brush (or line, or text) smaller (Alt + the wheel over the photo sizes a brush too, and Alt + right-drag sideways)', ['[']],
        ['paint.bigger', 'paint', 'Paint', 'Brush (or line, or text) bigger (Alt + the wheel over the photo sizes a brush too, and Alt + right-drag sideways)', [']']],
        ['paint.softer', 'paint', 'Paint', 'Brush softer (Alt + right-drag up and down sets the hardness too)', ['Shift+[']],
        ['paint.harder', 'paint', 'Paint', 'Brush harder (Alt + right-drag up and down sets the hardness too)', ['Shift+]']],
        ['paint.nudgeLeft', 'paint', 'Paint', 'Nudge left: with Move, the layer or what\'s selected; with a select tool, the outline (Shift: 10 px)', ['ArrowLeft']],
        ['paint.nudgeRight', 'paint', 'Paint', 'Nudge right', ['ArrowRight']],
        ['paint.nudgeUp', 'paint', 'Paint', 'Nudge up', ['ArrowUp']],
        ['paint.nudgeDown', 'paint', 'Paint', 'Nudge down', ['ArrowDown']],
        ['paint.nudgeLeft10', 'paint', 'Paint', 'Nudge left 10 px', ['Shift+ArrowLeft']],
        ['paint.nudgeRight10', 'paint', 'Paint', 'Nudge right 10 px', ['Shift+ArrowRight']],
        ['paint.nudgeUp10', 'paint', 'Paint', 'Nudge up 10 px', ['Shift+ArrowUp']],
        ['paint.nudgeDown10', 'paint', 'Paint', 'Nudge down 10 px', ['Shift+ArrowDown']],
        ['paint.layerAbove', 'paint', 'Paint', 'The layer above', ['Alt+]']],
        ['paint.layerBelow', 'paint', 'Paint', 'The layer below', ['Alt+[']],
        ['paint.layerUp', 'paint', 'Paint', 'Move the layer up', ['Ctrl+]']],
        ['paint.layerDown', 'paint', 'Paint', 'Move the layer down', ['Ctrl+[']],
        ['paint.swap', 'paint', 'Paint', 'Swap the colors', ['X']],
        ['paint.colours', 'paint', 'Paint', 'Black and white', ['D']],
        ['paint.selectAll', 'paint', 'Paint', 'Select all', ['Ctrl+A']],
        ['paint.deselect', 'paint', 'Paint', 'Select nothing', ['Ctrl+D']],
        ['paint.invert', 'paint', 'Paint', 'Invert the selection', ['Ctrl+Shift+I']],
        ['paint.clear', 'paint', 'Paint', 'Delete what\'s selected', ['Delete', 'Backspace']],
        ['paint.saveOver', 'paint', 'Paint', 'Write edits to file: the original file is untouched until this writes your edits into it', ['Ctrl+S']],
        ['paint.copy', 'paint', 'Paint', 'Copy what\'s selected, or the layer when nothing is', ['Ctrl+C']],
        ['paint.copyMerged', 'paint', 'Paint', 'Copy merged: the photo and the layers shown, as they look', ['Ctrl+Shift+C']],
        ['paint.paste', 'paint', 'Paint', 'Paste (an image copied in another app comes in as a layer)', ['Ctrl+V']],
        ['paint.pasteInPlace', 'paint', 'Paint', 'Paste in place: where it was copied from', ['Ctrl+Shift+V']],
        ['paint.import', 'paint', 'Paint', 'Bring in an image (as a layer)', ['Ctrl+Shift+O']],
        ['paint.newLayer', 'paint', 'Paint', 'New layer', ['Ctrl+Shift+N']],
        ['paint.transform', 'paint', 'Paint', 'Free transform: size, stretch, turn or flip the layer, or what\'s selected', ['Ctrl+T']],
        ['paint.duplicate', 'paint', 'Paint', 'Duplicate the layer', ['Ctrl+J']],
        ['paint.merge', 'paint', 'Paint', 'Merge the layer down', ['Ctrl+E']],
        ['paint.mergeVisible', 'paint', 'Paint', 'Merge the layers shown into one', ['Ctrl+Shift+E']],
        ['paint.clip', 'paint', 'Paint', 'Clip the layer to the one below (or unclip it)', ['Ctrl+Alt+G']],
        ['paint.group', 'paint', 'Paint', 'Put the layer in a group', ['Ctrl+G']],
        ['paint.ungroup', 'paint', 'Paint', 'Take the layer out of its group', ['Ctrl+Shift+G']],
        ['paint.lockAlpha', 'paint', 'Paint', 'Lock the layer\'s transparency', ['/']],
        ['paint.snap', 'paint', 'Paint', 'Snap to the canvas\'s edges and middle, on or off', ['Ctrl+;']],
        ['paint.viewLeft', 'paint', 'Paint', 'Rotate the view left (Shift-drag with the Hand turns it freely)', ['<']],
        ['paint.viewRight', 'paint', 'Paint', 'Rotate the view right', ['>']],
        ['paint.fit', 'paint', 'Paint', 'Fit the photo', ['0']],
        ['paint.actual', 'paint', 'Paint', 'Actual pixels', ['1']],
        ['paint.zoomIn', 'paint', 'Paint', 'Zoom in', ['+', '=']],
        ['paint.zoomOut', 'paint', 'Paint', 'Zoom out', ['-']],
        ['dupes.keepBest', 'dupes', 'Duplicates (WIP)', 'Back to the suggested keepers', ['K']],
        ['dupes.apply', 'dupes', 'Duplicates (WIP)', 'Trash every marked photo', ['Enter']],
        ['dupes.grid', 'dupes', 'Duplicates (WIP)', 'Show in grid', ['G']],
        ['dupes.close', 'dupes', 'Duplicates (WIP)', 'Close', ['Escape']]
    ],

    // Shortcut profiles: a starting set of keys, which can then be changed.
    // jEditor's own is KEY_ACTIONS' defaults; another lists only the keys it
    // changes. Profiles made by the user start from one of these (base) and
    // keep their own changes. Changes are kept per profile in localStorage:
    // 'jeditor.keys' for jEditor's (as before profiles), 'jeditor.keys.<id>'
    // for the others; 'jeditor.keyProfile' is the one in use.
    KEY_PROFILES: {
        jeditor: { name: 'jEditor' },
        // Lightroom Classic's Library and Crop keys, where jEditor has the
        // same action. Its 1–5 are star ratings, so the color labels are on
        // 6–9 as there (purple has no key in Lightroom).
        lightroom: {
            name: 'Lightroom Classic',
            keys: {
                'edit.rotateLeft': ['Ctrl+['],
                'edit.rotateRight': ['Ctrl+]'],
                'edit.rotate180': [],
                'edit.crop': ['R'],
                'edit.adjust': ['D'],
                'app.dupes': [],
                'flag.red': ['6'],
                'flag.yellow': ['7'],
                'flag.green': ['8'],
                'flag.blue': ['9'],
                'flag.purple': [],
                'view.single': ['E'],
                'view.toggle': [],
                'view.zoomIn': ['Ctrl+=', 'Ctrl++'],
                'view.zoomOut': ['Ctrl+-'],
                'view.zoomFit': ['Z'],
                'view.slideshow': ['Ctrl+Enter'],
                'folders.rail': ['F7'],
                'app.refresh': ['F5'],
                'app.shortcuts': ['Ctrl+/', '?'],
                'crop.save': ['Enter', 'R'],
                'crop.reset': ['Ctrl+Alt+R'],
                'crop.rotateLeft': ['Ctrl+['],
                'crop.rotateRight': ['Ctrl+]']
            }
        }
    },

    // Handlers return false when the key doesn't apply right now, which
    // lets the browser's default behavior through.
    keyHandlers() {
        const grid = () => this.viewMode === 'grid';
        const ed = CropEditor;
        return {
            'nav.prev': () => this.navigate(-1),
            'nav.next': () => this.navigate(1),
            'nav.up': () => grid() ? this.navigateRow(-1) : false,
            'nav.down': () => grid() ? this.navigateRow(1) : false,
            'nav.first': () => this.goTo(this.viewFiles()[0]),
            'nav.last': () => { const v = this.viewFiles(); this.goTo(v[v.length - 1]); },
            'edit.rotateLeft': () => grid() ? this.rotateBulk(-90) : this.rotateCurrent(-90),
            'edit.rotateRight': () => grid() ? this.rotateBulk(90) : this.rotateCurrent(90),
            'edit.rotate180': () => grid() ? this.rotateBulk(180) : this.rotateCurrent(180),
            'edit.flipH': () => grid() ? this.flipBulk('h') : this.flipCurrent('h'),
            'edit.flipV': () => grid() ? this.flipBulk('v') : this.flipCurrent('v'),
            'edit.crop': () => this.enterCrop(),
            'edit.adjust': () => this.enterAdjust(),
            'edit.paint': () => this.enterPaint(),
            'edit.copyAdjust': () => this.copyAdjust(),
            'edit.pasteAdjust': () => this.pasteAdjust(grid() && this.selection.size ? [...this.selection] : [this.currentFile]),
            'edit.syncAdjust': () => this.syncAdjust(),
            // Text picked out (in Info, say) is copied as text, as usual
            'edit.saveOver': () => this.saveOverOriginal(grid() && this.selection.size ? [...this.selection] : [this.currentFile]),
            'edit.copyImage': () => (String(getSelection()) ? false : this.copyImage()),
            // The paste event brings the image (paste below)
            'edit.pasteImage': () => false,
            'edit.rename': () => this.batchRename(grid() && this.selection.size ? [...this.selection] : [this.currentFile]),
            'edit.trash': () => this.moveToTrash(grid() && this.selection.size
                ? [...this.selection] : [this.currentFile]),
            'edit.undo': () => this.undo(),
            'edit.redo': () => this.redo(),
            'edit.history': () => History.toggle(),
            'edit.selectAll': () => {
                if (!grid()) return false;
                this.selection = new Set(this.viewFiles());
                this.updateSelectionUI();
            },
            'flag.star': () => Flags.apply('star'),
            'flag.rescan': () => Flags.apply('rescan'),
            'flag.reject': () => Flags.apply('reject'),
            'flag.red': () => Flags.apply('red'),
            'flag.yellow': () => Flags.apply('yellow'),
            'flag.green': () => Flags.apply('green'),
            'flag.blue': () => Flags.apply('blue'),
            'flag.purple': () => Flags.apply('purple'),
            'flag.clear': () => Flags.apply('clear'),
            'edit.autoCrop': () => this.batchAutoCrop(Folders.targets()),
            'edit.cropLike': () => this.cropLike(Folders.targets()),
            'edit.upright': () => this.turnUpright(Folders.targets()),
            'edit.moveTo': () => Folders.openPicker(Folders.targets(), 'move'),
            'edit.copyTo': () => Folders.openPicker(Folders.targets(), 'copy'),
            'folders.new': () => this.dirHandle ? Folders.newFolder() : false,
            'folders.up': () => {
                if (!grid() || !this.dirHandle || !Folders.scope) return false;
                Folders.setScope(Folders.parentOf(Folders.scope));
            },
            'folders.all': () => {
                if (!grid() || !this.dirHandle) return false;
                Folders.setScope(Folders.scope === null ? (Folders.map.has(Folders.lastScope) ? Folders.lastScope : '') : null);
            },
            'folders.rail': () => {
                // (the single view keeps it docked beside the photo: folders.js)
                if (!this.dirHandle || !(grid() || (this.viewMode === 'single' && !this.cropState.active && Folders.besideSingle()))) return false;
                Folders.toggleRail();
            },
            'view.toggle': () => this.toggleView(),
            'view.grid': () => this.setView('grid'),
            'view.single': () => this.setView('single'),
            'view.open': () => grid() ? this.setView('single') : false,
            'view.back': () => grid() ? this.clearSelection() : this.setView('grid'),
            'view.zoomIn': () => this.zoomBy(1.25),
            'view.zoomOut': () => this.zoomBy(0.8),
            'view.zoomFit': () => this.zoomBy(0),
            'view.info': () => this.toggleInfoPanel(),
            'view.notes': () => Notes.can() ? Notes.toggle() : false,
            'view.fullscreen': () => this.toggleFullscreen(),
            'view.slideshow': () => this.startSlideshow(),
            'app.dupes': () => this.openDupes(),
            // The photo open, the selection in the grid, else the whole project
            'app.convert': () => Convert.open(this.viewMode === 'single' && this.currentFile ? { files: [this.currentFile] }
                : this.viewMode === 'grid' && this.selection.size > 1 ? { files: [...this.selection] } : {}),
            'app.import': () => Import.open(),
            'app.refresh': () => this.refreshFolder(),
            'app.search': () => Flags.focusSearch(),
            'app.palette': () => Palette.toggle(),
            'app.shortcuts': () => this.toggleShortcutsPanel(),
            'app.guide': () => Guide.toggle(),
            'app.tour': () => Tour.start(),
            'app.settings': () => this.toggleCustomizePanel(true),
            'app.home': () => { this.goHome(); },
            'app.debug': () => this.toggleDebugConsole(),
            'crop.save': () => this.saveCrop(),
            'crop.saveNext': () => this.saveCrop({ next: true }),
            'crop.cancel': () => this.cancelCrop(),
            'crop.rotateLeft': () => ed.rotateQuarter(-1),
            'crop.rotateRight': () => ed.rotateQuarter(1),
            'crop.rotate180': () => ed.rotateHalf(),
            'crop.flipH': () => ed.flip('h'),
            'crop.flipV': () => ed.flip('v'),
            'crop.angleDown': () => ed.nudgeAngle(-0.1),
            'crop.angleUp': () => ed.nudgeAngle(0.1),
            'crop.angleDownBig': () => ed.nudgeAngle(-1),
            'crop.angleUpBig': () => ed.nudgeAngle(1),
            'crop.angleZero': () => ed.setAngle(0, { flash: true }),
            'crop.level': () => ed.toggleLevel(),
            'crop.loupe': () => ed.setLoupe(!ed.loupeOn()),
            'crop.zoomIn': () => ed.zoomBy(1.25),
            'crop.zoomOut': () => ed.zoomBy(0.8),
            'crop.zoomFit': () => ed.fitView(),
            'crop.auto': () => ed.autoDetect(),
            'crop.undo': () => { if (!ed.undo()) this.showToast('Nothing to undo', 1200); },
            'crop.redo': () => { if (!ed.redo()) this.showToast('Nothing to redo', 1200); },
            'crop.aspect': () => ed.cycleAspect(),
            'crop.swap': () => ed.swapOrientation(),
            'crop.previous': () => ed.usePrevious(),
            'crop.selectAll': () => ed.selectAll(),
            'crop.reset': () => ed.reset(),
            // No Done or Cancel: Adjust keeps what's done, as Lightroom does
            'adjust.done': () => Modes.go('photos'),
            'adjust.doneNext': () => Modes.stepBy(1),
            'adjust.cancel': () => (Adjust.picking ? Adjust.pickWhite(false) : Adjust.ready ? Modes.go('photos') : this.cancelAdjust()),
            'adjust.before': (e) => Adjust.beforeKey(e),
            'adjust.marks': () => (AdjustSpots.active() ? AdjustSpots.toggleShow() : false),
            'adjust.brushSmaller': () => Adjust.brushBy(1 / 1.2),
            'adjust.brushBigger': () => Adjust.brushBy(1.2),
            'adjust.brushSofter': () => Adjust.brushSoftBy(1),
            'adjust.brushHarder': () => Adjust.brushSoftBy(-1),
            'adjust.auto': () => Adjust.auto(),
            'adjust.autoColor': () => Adjust.auto({ color: true }),
            'adjust.whiteBalance': () => Adjust.pickWhite(Adjust.picking !== 'wb'),
            'adjust.reset': () => Adjust.reset(),
            'adjust.clip': () => Adjust.toggleClip(),
            'adjust.copy': () => Adjust.copy(),
            'adjust.paste': () => Adjust.paste(),
            'adjust.sync': () => AdjustSync.fromAdjust(),
            'adjust.autoSync': () => AdjustSync.toggleAuto(),
            'adjust.saveOver': () => this.saveOverOriginal([Adjust.file]),
            'adjust.copyImage': () => (String(getSelection()) ? false : this.copyImage(Adjust.file, Adjust.result())),
            'adjust.pasteImage': () => false,
            'adjust.zoomIn': () => Adjust.zoomBy(1.25),
            'adjust.zoomOut': () => Adjust.zoomBy(0.8),
            'adjust.zoomFit': () => Adjust.zoomFit(),
            'adjust.zoom100': () => Adjust.zoom100(),
            'adjust.undo': () => { if (!Adjust.undo()) this.showToast('Nothing to undo', 1200); },
            'adjust.redo': () => { if (!Adjust.redo()) this.showToast('Nothing to redo', 1200); },
            'paint.done': () => { if (PaintEditor.crop) PaintEditor.endCrop(true); else if (PaintEditor.float) PaintEditor.commitFloat(); else if (PaintEditor.poly) PaintEditor.endPoly(true); else Modes.go('photos'); },
            'paint.cancel': () => {
                if (PaintEditor.crop) PaintEditor.endCrop(false);
                else if (PaintEditor.float) PaintEditor.cancelFloat();
                else if (PaintEditor.poly) PaintEditor.endPoly(false);
                else if (PaintEditor.ready) Modes.go('photos');
                else this.cancelPaint();
            },
            'paint.undo': () => { if (!PaintEditor.undo()) this.showToast('Nothing to undo', 1200); },
            'paint.redo': () => { if (!PaintEditor.redo()) this.showToast('Nothing to redo', 1200); },
            'paint.move': () => PaintEditor.setTool('move'),
            'paint.rectSelect': () => PaintEditor.setTool(PaintEditor.tool === 'rect-select' ? 'ellipse-select' : 'rect-select'),
            'paint.lasso': () => PaintEditor.setTool('lasso'),
            'paint.wand': () => PaintEditor.setTool('wand'),
            'paint.brush': () => PaintEditor.setTool('brush'),
            'paint.pencil': () => PaintEditor.setTool('pencil'),
            'paint.eraser': () => PaintEditor.setTool({ eraser: 'eraser-block', 'eraser-block': 'eraser-soft' }[PaintEditor.tool] || 'eraser'),
            'paint.heal': () => PaintEditor.setTool(PaintEditor.tool === 'spot-heal' ? 'heal' : 'spot-heal'),
            'paint.clone': () => PaintEditor.setTool('clone'),
            'paint.fill': () => PaintEditor.setTool({ fill: 'gradient', gradient: 'recolor' }[PaintEditor.tool] || 'fill'),
            'paint.line': () => PaintEditor.setTool('line'),
            'paint.rect': () => PaintEditor.setTool('rect'),
            'paint.ellipse': () => PaintEditor.setTool('ellipse'),
            'paint.text': () => PaintEditor.setTool('text'),
            'paint.picker': () => PaintEditor.setTool('picker'),
            'paint.hand': () => PaintEditor.setTool('hand'),
            'paint.crop': () => { if (PaintEditor.crop) PaintEditor.endCrop(true); else PaintEditor.startCrop(); },
            'paint.smaller': () => PaintEditor.nudgeSize(1 / 1.2, true),
            'paint.bigger': () => PaintEditor.nudgeSize(1.2, true),
            'paint.softer': () => PaintEditor.nudgeHardness(-1),
            'paint.harder': () => PaintEditor.nudgeHardness(1),
            'paint.nudgeLeft': () => PaintEditor.nudge(-1, 0),
            'paint.nudgeRight': () => PaintEditor.nudge(1, 0),
            'paint.nudgeUp': () => PaintEditor.nudge(0, -1),
            'paint.nudgeDown': () => PaintEditor.nudge(0, 1),
            'paint.nudgeLeft10': () => PaintEditor.nudge(-10, 0),
            'paint.nudgeRight10': () => PaintEditor.nudge(10, 0),
            'paint.nudgeUp10': () => PaintEditor.nudge(0, -10),
            'paint.nudgeDown10': () => PaintEditor.nudge(0, 10),
            'paint.layerAbove': () => PaintEditor.stepLayer(1),
            'paint.layerBelow': () => PaintEditor.stepLayer(-1),
            'paint.layerUp': () => PaintEditor.moveLayer(1),
            'paint.layerDown': () => PaintEditor.moveLayer(-1),
            'paint.swap': () => PaintEditor.swapColours(),
            'paint.colours': () => PaintEditor.defaultColours(),
            'paint.selectAll': () => PaintEditor.selectAll(),
            'paint.deselect': () => PaintEditor.deselect(),
            'paint.invert': () => PaintEditor.invertSelection(),
            'paint.clear': () => PaintEditor.clearSelected(),
            'paint.saveOver': () => this.saveOverOriginal([PaintEditor.file]),
            'paint.copy': () => PaintEditor.copy(),
            'paint.copyMerged': () => PaintEditor.copy({ merged: true }),
            'paint.pasteInPlace': () => PaintEditor.paste({ inPlace: true }),
            'paint.paste': () => PaintEditor.pasteKey(),
            'paint.import': () => PaintEditor.pickImage(),
            'paint.newLayer': () => PaintEditor.addLayer(),
            'paint.transform': () => PaintEditor.freeTransform(),
            'paint.duplicate': () => PaintEditor.duplicateLayer(),
            'paint.merge': () => PaintEditor.mergeDown(),
            'paint.mergeVisible': () => PaintEditor.mergeVisible(),
            'paint.clip': () => PaintEditor.toggleClip(),
            'paint.group': () => PaintEditor.groupLayer(),
            'paint.ungroup': () => PaintEditor.ungroupLayer(),
            'paint.lockAlpha': () => PaintEditor.toggleLock(),
            'paint.snap': () => PaintEditor.toggleSnap(),
            'paint.viewLeft': () => PaintEditor.rotateViewTo(PaintEditor.viewAngle() - 15),
            'paint.viewRight': () => PaintEditor.rotateViewTo(PaintEditor.viewAngle() + 15),
            'paint.fit': () => PaintEditor.fit(),
            'paint.actual': () => PaintEditor.zoomTo(1),
            'paint.zoomIn': () => PaintEditor.zoomTo(PaintEditor.view.z * 1.25),
            'paint.zoomOut': () => PaintEditor.zoomTo(PaintEditor.view.z / 1.25),
            'dupes.keepBest': () => Dupes.keepBest(),
            'dupes.apply': () => Dupes.apply(),
            'dupes.grid': () => Dupes.showInGrid(),
            'dupes.close': () => Dupes.close()
        };
    },

    // Normalized combo for a keydown: 'Ctrl+Shift+D', 'Shift+ArrowLeft', 'C',
    // '?' … Cmd counts as Ctrl. Shift is implied by printable symbols ('?'
    // already is Shift+/), so it's only named for letters and named keys.
    comboFromEvent(e) {
        let k = e.key;
        if (!k || ['Control', 'Shift', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Unidentified'].includes(k)) return null;
        const legacy = { ' ': 'Space', Spacebar: 'Space', Esc: 'Escape', Del: 'Delete', Left: 'ArrowLeft', Right: 'ArrowRight', Up: 'ArrowUp', Down: 'ArrowDown' };
        k = legacy[k] || k;
        // [ and ] with Shift (or a Mac's Option), which change the character
        // they type: Shift+[ and Alt+[
        const brackets = { '{': '[', '}': ']', '“': '[', '‘': ']' };
        if (brackets[k] && /^Bracket/.test(e.code || '')) k = brackets[k];
        if (k.length === 1) k = k.toUpperCase();
        const mods = [];
        if (e.ctrlKey || e.metaKey) mods.push('Ctrl');
        if (e.altKey) mods.push('Alt');
        if (e.shiftKey && (k.length > 1 || /^[A-Z[\]]$/.test(k))) mods.push('Shift');
        return [...mods, k].join('+');
    },

    formatCombo(combo) {
        const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
        const names = {
            ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
            Escape: 'Esc', Delete: 'Del', Ctrl: isMac ? '⌘' : 'Ctrl'
        };
        const m = combo.match(/^((?:(?:Ctrl|Alt|Shift)\+)*)(.+)$/);
        const parts = m ? [...m[1].split('+').filter(Boolean), m[2]] : [combo];
        return parts.map(p => names[p] || p).join(' + ');
    },

    // The user's own profiles: [{ id, name, base }]
    customKeyProfiles() {
        try {
            const list = JSON.parse(localStorage.getItem('jeditor.keyProfiles') || '[]');
            return Array.isArray(list) ? list.filter(p => p && typeof p.id === 'string' && typeof p.name === 'string') : [];
        } catch (e) { return []; }
    },

    keyProfiles() {
        return [
            ...Object.entries(this.KEY_PROFILES).map(([id, p]) => ({ id, name: p.name, builtIn: true })),
            ...this.customKeyProfiles()
        ];
    },

    // The keys a profile starts with (what Reset goes back to)
    keyProfileDefaults(id = this.keyProfile) {
        const custom = this.customKeyProfiles().find(p => p.id === id);
        const base = this.KEY_PROFILES[custom ? custom.base : id] || this.KEY_PROFILES.jeditor;
        const out = {};
        this.KEY_ACTIONS.forEach(([aid, , , , keys]) => { out[aid] = [...((base.keys && base.keys[aid]) || keys)]; });
        return out;
    },

    keyStore(id = this.keyProfile) {
        return id === 'jeditor' ? 'jeditor.keys' : 'jeditor.keys.' + id;
    },

    loadKeyBindings() {
        let active = 'jeditor';
        try { active = localStorage.getItem('jeditor.keyProfile') || 'jeditor'; } catch (e) { /* private mode */ }
        if (!this.keyProfiles().some(p => p.id === active)) active = 'jeditor';
        this.keyProfile = active;
        this.keyBindings = this.keyProfileDefaults();
        try {
            const saved = JSON.parse(localStorage.getItem(this.keyStore()) || 'null');
            if (saved && typeof saved === 'object') {
                for (const [id, keys] of Object.entries(saved)) {
                    if (id in this.keyBindings && Array.isArray(keys)) {
                        this.keyBindings[id] = keys.filter(k => typeof k === 'string' && k);
                    }
                }
            }
        } catch (e) { /* corrupted → defaults */ }
        this.buildKeyMaps();
    },

    saveKeyBindings() {
        const changed = {};
        const defaults = this.keyProfileDefaults();
        this.KEY_ACTIONS.forEach(([id]) => {
            if (this.keyBindings[id].join('\n') !== defaults[id].join('\n')) changed[id] = this.keyBindings[id];
        });
        try { localStorage.setItem(this.keyStore(), JSON.stringify(changed)); } catch (e) { /* private mode */ }
        this.buildKeyMaps();
    },

    setKeyProfile(id) {
        if (!this.keyProfiles().some(p => p.id === id)) return;
        try { localStorage.setItem('jeditor.keyProfile', id); } catch (e) { /* private mode */ }
        this._recordingKey = null;
        this.loadKeyBindings();
        if (this.isShortcutsOpen()) this.renderShortcutsPanel();
    },

    // A new profile: the keys in use now, under a name, to change from there
    async newKeyProfile() {
        const all = this.keyProfiles();
        const current = all.find(p => p.id === this.keyProfile);
        const name = await UI.prompt({
            title: 'New shortcut profile',
            message: `It starts as a copy of “${current ? current.name : 'jEditor'}”. Change any key after.`,
            ok: 'Make',
            input: { label: 'Name', value: '' }
        });
        if (name === null || !name.trim()) return;
        if (all.some(p => p.name.toLowerCase() === name.trim().toLowerCase())) {
            this.showToast(`There's already a profile called “${name.trim()}”`, 3000);
            return;
        }
        const custom = this.customKeyProfiles().find(p => p.id === this.keyProfile);
        const base = custom ? custom.base : this.keyProfile;
        const id = 'custom-' + Date.now().toString(36);
        const list = [...this.customKeyProfiles(), { id, name: name.trim(), base }];
        try { localStorage.setItem('jeditor.keyProfiles', JSON.stringify(list)); } catch (e) { return; }
        const keys = this.keyBindings;
        this.keyProfile = id;
        this.keyBindings = keys;
        this.saveKeyBindings(); // the copy's changes from its base
        this.setKeyProfile(id);
        this.showToast(`Made “${name.trim()}”`, 2000);
    },

    async renameKeyProfile() {
        const list = this.customKeyProfiles();
        const p = list.find(x => x.id === this.keyProfile);
        if (!p) return;
        const others = this.keyProfiles().filter(x => x.id !== p.id);
        const name = await UI.prompt({
            title: 'Rename profile',
            ok: 'Rename',
            input: { label: 'Name', value: p.name }
        });
        if (name === null || !name.trim()) return;
        if (others.some(x => x.name.toLowerCase() === name.trim().toLowerCase())) {
            this.showToast(`There's already a profile called “${name.trim()}”`, 3000);
            return;
        }
        p.name = name.trim();
        try { localStorage.setItem('jeditor.keyProfiles', JSON.stringify(list)); } catch (e) { /* private mode */ }
        this.renderShortcutsPanel();
    },

    async deleteKeyProfile() {
        const p = this.customKeyProfiles().find(x => x.id === this.keyProfile);
        if (!p) return;
        const ok = await UI.confirm({ title: `Delete “${p.name}”?`, message: 'Its keys go. jEditor\'s own keys are used instead.', ok: 'Delete', danger: true });
        if (!ok) return;
        try {
            localStorage.setItem('jeditor.keyProfiles', JSON.stringify(this.customKeyProfiles().filter(x => x.id !== p.id)));
            localStorage.removeItem(this.keyStore(p.id));
        } catch (e) { /* private mode */ }
        this.setKeyProfile('jeditor');
    },

    buildKeyMaps() {
        this._keyMaps = { global: new Map(), crop: new Map(), adjust: new Map(), paint: new Map(), dupes: new Map() };
        this.KEY_ACTIONS.forEach(([id, ctx]) => {
            (this.keyBindings[id] || []).forEach(combo => {
                if (!this._keyMaps[ctx].has(combo)) this._keyMaps[ctx].set(combo, id);
            });
        });
    },

    // Give `combo` to action `id`, taking it away from any other action in
    // the same context. Returns the label of the action it was taken from.
    assignKey(id, combo) {
        const action = this.KEY_ACTIONS.find(a => a[0] === id);
        if (!action) return null;
        let takenFrom = null;
        this.KEY_ACTIONS.forEach(([other, ctx, , label]) => {
            if (other === id || ctx !== action[1]) return;
            const keys = this.keyBindings[other];
            if (keys.includes(combo)) {
                this.keyBindings[other] = keys.filter(k => k !== combo);
                takenFrom = label;
            }
        });
        if (!this.keyBindings[id].includes(combo)) this.keyBindings[id].push(combo);
        this.saveKeyBindings();
        return takenFrom;
    },

    removeKey(id, combo) {
        this.keyBindings[id] = (this.keyBindings[id] || []).filter(k => k !== combo);
        this.saveKeyBindings();
    },

    resetKeys(id = null) {
        const defaults = this.keyProfileDefaults();
        this.KEY_ACTIONS.forEach(([aid]) => {
            if (!id || aid === id) this.keyBindings[aid] = [...defaults[aid]];
        });
        this.saveKeyBindings();
    },

    bindKeyboard() {
        this.loadKeyBindings();
        if (this.boundHandleKey) window.removeEventListener('keydown', this.boundHandleKey);
        this.boundHandleKey = this.handleKey.bind(this);
        window.addEventListener('keydown', this.boundHandleKey);
        // The shortcut recorder listens first, in the capture phase
        window.addEventListener('keydown', (e) => this.recordKey(e), true);
    },

    // A button clicked (mouse, pen or touch) doesn't keep the keyboard:
    // kept, the next key (Esc, an arrow to the next photo) showed its
    // keyboard ring, stuck there until something else was clicked, and
    // Space or Enter pressed it again. In a dialog or a menu it keeps it
    // (Tab moves on from there). After the click's own handlers, which may
    // move it somewhere on purpose.
    releaseClickedButtons() {
        document.addEventListener('click', (e) => {
            const b = e.detail > 0 && e.target.closest && e.target.closest('button, [role="button"]');
            if (!b || b.closest('.dialog-overlay, [role="dialog"], [role="menu"], #context-menu')) return;
            setTimeout(() => { if (document.activeElement === b) b.blur(); }, 0);
        }, true);
    },

    isTypingTarget(t) {
        if (!t || !t.tagName) return false;
        if (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT') return true;
        return t.tagName === 'INPUT' && !['range', 'checkbox', 'radio', 'button'].includes(t.type);
    },

    handleKey(e) {
        if (this._recordingKey) return;

        // The rename tool, folder dialogs, Settings and the alert/confirm
        // dialogs handle their own keys
        const modal = Renamer.isOpen || Folders.isModalOpen() || Export.isOpen() || Recents.isPromptOpen() || AdjustSync.isOpen() || UI.isOpen() || Stored.isOpen() || Scan.isOpen() || Camera.isOpen() || Blank.isOpen() || (typeof Highlights !== 'undefined' && Highlights.isOpen()) || (typeof MetaEditor !== 'undefined' && MetaEditor.dialogOpen());

        // Find anything (palette.js): its key works everywhere, in each mode
        // and from inside a box being typed in; open, it has the keys
        if (!modal && !Palette.isOpen() && !this.isWhatsNewOpen() && !this.isShortcutsOpen()) {
            const c = this.comboFromEvent(e);
            if (c && (this.keyBindings['app.palette'] || []).includes(c)) {
                e.preventDefault();
                e.stopImmediatePropagation();
                Palette.open();
                return;
            }
        }
        if (modal || Palette.isOpen()) return;

        // What's New is modal: Esc closes it
        if (this.isWhatsNewOpen()) {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.toggleWhatsNew(false);
            }
            return;
        }

        // Shortcuts panel is modal: Esc closes it, other keys go to its inputs
        if (this.isShortcutsOpen()) {
            if (e.key === 'Escape') {
                e.preventDefault();
                this.toggleShortcutsPanel(false);
            }
            return;
        }
        if (this.isTypingTarget(e.target)) {
            if (e.key === 'Escape') e.target.blur();
            return;
        }

        const combo = this.comboFromEvent(e);
        if (!combo) return;
        // In a slideshow: Space pauses, the arrows step, any other key stops
        if (this._slide) {
            e.preventDefault();
            if (combo === 'Space') this.slidePause();
            else if (combo === 'ArrowRight' || combo === 'ArrowLeft') { this.slideStep(combo === 'ArrowRight' ? 1 : -1); this.slideReveal(); }
            else this.stopSlideshow();
            return;
        }
        this.stopSlideshow();

        // Escape closes an open context menu before anything else
        if (combo === 'Escape' && document.getElementById('context-menu')) {
            e.preventDefault();
            this.closeContextMenu();
            return;
        }
        if (combo === 'Escape' && History.isOpen()) {
            e.preventDefault();
            History.toggle(false);
            return;
        }

        const tool = this.cropState.tool;
        const context = this.cropState.active ? (tool === 'adjust' || tool === 'paint' ? tool : 'crop') : (Dupes.isOpen ? 'dupes' : 'global');
        let id = this._keyMaps[context].get(combo);
        // Duplicates: Undo (it says Ctrl+Z restores) works there too
        if (!id && context === 'dupes' && this._keyMaps.global.get(combo) === 'edit.undo') id = 'edit.undo';
        // The guide (guide.js) opens from every screen, and the home page
        // is a key away in every mode
        if (!id && ['app.guide', 'app.home'].includes(this._keyMaps.global.get(combo))) id = this._keyMaps.global.get(combo);
        // A focused button's own Enter/Space press isn't a shortcut there
        if (id && context === 'dupes' && e.target && e.target.tagName === 'BUTTON' && (combo === 'Enter' || combo === 'Space')) return;
        if (!id) return;
        // Only the shortcut list and debug console work from the start screen
        const onStart = this.elements.mainInterface.classList.contains('hidden');
        if (onStart && context === 'global' && !['app.shortcuts', 'app.debug', 'app.settings', 'app.import', 'edit.pasteImage', 'app.palette', 'app.guide'].includes(id)) return;
        if (context === 'crop' && CropEditor.busy) {
            e.preventDefault(); // saving: the crop being written stays as it is
            return;
        }
        if (context === 'crop' && !CropEditor.ready && id !== 'crop.cancel') {
            e.preventDefault();
            return;
        }
        if (context === 'adjust' && (Adjust.busy || (!Adjust.ready && id !== 'adjust.cancel'))) {
            e.preventDefault();
            return;
        }
        if (context === 'paint' && (PaintEditor.busy || (!PaintEditor.ready && id !== 'paint.cancel'))) {
            e.preventDefault();
            return;
        }
        if (context === 'paint' && e.target && e.target.tagName === 'BUTTON' && (combo === 'Enter' || combo === 'Space')) return;
        // A focused button's own Enter/Space press isn't a shortcut there
        if (context === 'adjust' && e.target && e.target.tagName === 'BUTTON' && (combo === 'Enter' || combo === 'Space')) return;

        const handler = this.actionOn(id) && this.keyHandlers()[id];
        if (!handler) return;
        if (handler(e) === false) return;
        e.preventDefault();
        e.stopImmediatePropagation();
    },

    // Auto crop is an experiment (Settings → Experimental), off to start
    // with: while it's off it shows nowhere and nothing runs it
    autoCropOn() {
        return typeof Experiments !== 'undefined' && Experiments.on('auto-crop');
    },

    // Shortcuts and menu commands that belong to an experiment
    ACTION_EXPERIMENTS: { 'edit.autoCrop': 'auto-crop', 'crop.auto': 'auto-crop' },

    actionOn(id) {
        const x = this.ACTION_EXPERIMENTS[id];
        return !x || (typeof Experiments !== 'undefined' && Experiments.on(x));
    },

    openDupes() {
        if (!this.dirHandle) {
            this.showToast('Open a folder to look for duplicates');
            return;
        }
        this.stopSlideshow();
        Dupes.init(this);
        Dupes.open();
    },

    // Only when turned on in Settings (off to start with)
    toggleDebugConsole() {
        const debugEl = document.getElementById('debug-console');
        if (!debugEl) return;
        if (!this.uiPrefs.debugConsole && !debugEl.classList.contains('open')) return;
        const show = debugEl.classList.toggle('open');
        this.log(show ? 'Console Show' : 'Console Hide');
        clearInterval(this._perfTimer);
        if (show) {
            this.updatePerfReadout();
            this._perfTimer = setInterval(() => this.updatePerfReadout(), 2000);
        }
    },

    // What the app is holding and doing right now — for "it got slow" reports
    perfSnapshot() {
        const files = this.files || [];
        const mb = (n) => (n / 1e6).toFixed(0) + ' MB';
        const previews = files.filter(f => f._preview);
        const times = this._loadTimes || [];
        const cur = this.currentFile;
        const out = [];
        if (performance.memory) {
            out.push(`JS heap ${mb(performance.memory.usedJSHeapSize)} of ${mb(performance.memory.jsHeapSizeLimit)}`);
        }
        out.push(`Undo: ${(this._undoStack || []).length} steps, ${mb(this.undoBytes())} of file copies`);
        out.push(`Images decoded: ${(this._decodedFiles || new Set()).size} · originals open: ${files.filter(f => f.fullImageUrl).length} · previews in memory: ${previews.length} (${mb(previews.reduce((n, f) => n + ((f._preview.blob && f._preview.blob.size) || 0), 0))})`);
        out.push(`Thumbnails: ${files.filter(f => f.thumbnailUrl).length}/${files.length} · queued ${(this._thumbQueue || []).length}`);
        out.push(`Background: ${[...(this._tasks || new Map()).values()].join('; ') || 'idle'}`);
        if (times.length) {
            const avg = times.reduce((a, b) => a + b, 0) / times.length;
            out.push(`Photo load (last ${times.length}): avg ${avg.toFixed(0)} ms, worst ${Math.max(...times).toFixed(0)} ms`);
        }
        if (cur && cur._dims) out.push(`Current photo: ${cur._dims.w} × ${cur._dims.h} (${(cur._dims.w * cur._dims.h / 1e6).toFixed(1)} MP), ${this.formatBytes(cur.size)}`);
        return out;
    },

    updatePerfReadout() {
        const el = document.getElementById('debug-perf');
        const consoleEl = document.getElementById('debug-console');
        if (!el || !consoleEl || !consoleEl.classList.contains('open')) {
            clearInterval(this._perfTimer);
            return;
        }
        el.textContent = this.perfSnapshot().join('\n');
    },

    zoomBy(factor) {
        if (this.viewMode !== 'single' || this.cropState.active) return false;
        this.zoomTo(factor === 0 ? 1 : this.zoom * factor, null, null, { reset: factor === 0 });
    },

    // ---- What's New (changelog.js) ----

    // -1, 0 or 1, comparing dotted version numbers
    compareVersions(a, b) {
        const pa = String(a).split('.').map(Number), pb = String(b).split('.').map(Number);
        for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
            const d = (pa[i] || 0) - (pb[i] || 0);
            if (d) return d > 0 ? 1 : -1;
        }
        return 0;
    },

    // A notice linking to what changed, on the first launch of each new
    // version only. Not on the very first visit (there's nothing "new"
    // yet). The newest version announced is remembered, so going back to
    // an older cached copy and forward again doesn't repeat it.
    checkForUpdateNotice() {
        if (typeof APP_VERSION === 'undefined' || typeof CHANGELOG === 'undefined') return;
        let seen = null;
        try {
            seen = localStorage.getItem('jeditor.seenVersion');
            if (!seen || this.compareVersions(APP_VERSION, seen) > 0) localStorage.setItem('jeditor.seenVersion', APP_VERSION);
        } catch (e) { return; /* private mode: no way to show it only once */ }
        if (!seen || this.compareVersions(APP_VERSION, seen) <= 0) return;
        this._newSince = seen;
        // A release with cards after the one before (2.1 after 2.0.x, 2.0
        // after 1.x): What's new's cards (highlights.js), once
        const cards = typeof Highlights !== 'undefined' && Highlights.firstTime(seen);
        if (cards) {
            setTimeout(() => { if (!Tour.running) Highlights.open(0, cards); }, 900);
            return;
        }
        setTimeout(() => this.showToast(`Updated to ${APP_VERSION}`, 10000, 'whatsnew',
            { label: 'What\'s new', run: () => this.toggleWhatsNew(true) }), 600);
    },

    // What's new: the newest release's cards (highlights.js), or the list in a theme
    openWhatsNew() {
        if (typeof Highlights !== 'undefined') Highlights.open();
        else this.toggleWhatsNew(true);
    },

    isWhatsNewOpen() {
        const p = document.getElementById('whatsnew-panel');
        return !!p && !p.classList.contains('hidden');
    },

    toggleWhatsNew(force = null) {
        const panel = document.getElementById('whatsnew-panel');
        if (!panel) return;
        const open = force !== null ? force : panel.classList.contains('hidden');
        panel.classList.toggle('hidden', !open);
        this.elements.headerControls.classList.remove('expanded');
        if (open) {
            this.renderWhatsNew();
            document.getElementById('whatsnew-list').scrollTop = 0;
        }
    },

    renderWhatsNew() {
        const list = document.getElementById('whatsnew-list');
        list.innerHTML = '';
        const entries = typeof CHANGELOG !== 'undefined' ? CHANGELOG : [];
        const current = typeof APP_VERSION !== 'undefined' ? APP_VERSION : null;
        for (const entry of entries) {
            const sec = document.createElement('section');
            const h = document.createElement('h4');
            const v = document.createElement('span');
            v.className = 'wn-version';
            v.textContent = entry.version;
            h.appendChild(v);
            const d = document.createElement('span');
            d.className = 'wn-date';
            const when = new Date(entry.date + 'T12:00:00');
            d.textContent = isNaN(when) ? entry.date : when.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
            h.appendChild(d);
            const tag = (text, cls) => {
                const t = document.createElement('span');
                t.className = 'wn-tag ' + cls;
                t.textContent = text;
                h.appendChild(t);
            };
            if (entry.version === current) tag('This version', 'current');
            else if (this._newSince && this.compareVersions(entry.version, this._newSince) > 0) tag('New', 'new');
            sec.appendChild(h);
            const ul = document.createElement('ul');
            entry.items.forEach((item, n) => {
                const li = document.createElement('li');
                // `key` → a key cap; everything else stays plain text
                String(item).split('`').forEach((part, i) => {
                    if (!part) return;
                    if (i % 2) {
                        const k = document.createElement('kbd');
                        k.textContent = part;
                        li.appendChild(k);
                    } else {
                        li.appendChild(document.createTextNode(part));
                    }
                });
                // What only the apps have (changelog.js: needs), where it isn't
                const needs = entry.needs && entry.needs[n];
                if (needs && !Host.has(needs)) {
                    const t = document.createElement('span');
                    t.className = 'wn-tag wn-apps';
                    // (an app without it: another system's)
                    const inApp = !!Host.get();
                    t.textContent = inApp ? 'Not in this app' : 'In the apps';
                    t.title = inApp ? 'This is in jEditor on another system' : 'This needs the Windows, Mac or Linux app';
                    li.append(' ', t);
                }
                ul.appendChild(li);
            });
            sec.appendChild(ul);
            list.appendChild(sec);
        }
    },

    // ---- Keyboard Shortcuts panel ----

    isShortcutsOpen() {
        const p = document.getElementById('shortcuts-panel');
        return !!p && !p.classList.contains('hidden');
    },

    toggleShortcutsPanel(force = null) {
        const panel = document.getElementById('shortcuts-panel');
        if (!panel) return;
        const open = force !== null ? force : panel.classList.contains('hidden');
        this._recordingKey = null;
        panel.classList.toggle('hidden', !open);
        if (open) {
            this.renderShortcutsPanel();
            document.getElementById('shortcuts-filter').value = '';
        }
    },

    // A key as the menus write it: Ctrl+Shift+C
    keyText(combo) {
        return this.formatCombo(combo).replace(/ \+ /g, '+');
    },

    // A command's name in a few words: without its brackets, and up to a
    // colon ("Write edits to file: the original…" is "Write edits to file",
    // "Brush (or line, or text) bigger" is "Brush bigger")
    shortLabel(label) {
        const bare = label.replace(/ \([^)]*\)/g, '');
        const cut = bare.indexOf(': ');
        return (cut > 0 ? bare.slice(0, cut) : bare).trim() || label;
    },

    // A brush's mouse ways, in this system's words: on a Mac, Option +
    // scroll and Ctrl+Option + drag (paint-editor.js sizeTip)
    mouseWords(label) {
        if (!Host.mac()) return label;
        return label.replace(/Alt \+ the wheel/g, 'Option + scroll').replace(/Alt \+ right-drag/g, 'Ctrl+Option + drag');
    },

    renderShortcutsPanel() {
        const list = document.getElementById('shortcuts-list');
        const filter = (document.getElementById('shortcuts-filter').value || '').trim().toLowerCase();
        list.innerHTML = '';
        this.renderKeyProfiles();
        const profileDefaults = this.keyProfileDefaults();
        const groups = new Map();
        this.KEY_ACTIONS.forEach(a => {
            const [id, , group, label] = a;
            if (!this.actionOn(id)) return;
            const keys = this.keyBindings[id];
            const text = (label + ' ' + keys.map(k => this.formatCombo(k) + ' ' + this.keyText(k)).join(' ')).toLowerCase();
            if (filter && !text.includes(filter)) return;
            if (!groups.has(group)) groups.set(group, []);
            groups.get(group).push(a);
        });

        groups.forEach((actions, group) => {
            const section = document.createElement('section');
            const h = document.createElement('h4');
            h.textContent = group;
            section.appendChild(h);
            actions.forEach(([id, , , label]) => {
                label = this.mouseWords(label);
                const defaults = profileDefaults[id];
                const row = document.createElement('div');
                row.className = 'sc-row';
                // A short name; the rest of a long one in its tooltip (audit M7)
                const name = document.createElement('span');
                name.className = 'sc-label';
                const short = this.shortLabel(label);
                name.textContent = short;
                if (short !== label) name.title = label;
                const keysEl = document.createElement('span');
                keysEl.className = 'sc-keys';

                this.keyBindings[id].forEach(combo => {
                    const kbd = document.createElement('button');
                    kbd.className = 'sc-key';
                    kbd.title = 'Remove this key';
                    kbd.textContent = this.keyText(combo);
                    kbd.onclick = () => { this.removeKey(id, combo); this.renderShortcutsPanel(); };
                    keysEl.appendChild(kbd);
                });

                const add = document.createElement('button');
                add.className = 'sc-add';
                if (this._recordingKey === id) {
                    add.textContent = 'Press a key… (Esc cancels)';
                    add.classList.add('recording');
                } else {
                    add.textContent = '+';
                    add.title = 'Add a key';
                }
                add.onclick = () => {
                    this._recordingKey = this._recordingKey === id ? null : id;
                    this.renderShortcutsPanel();
                };
                keysEl.appendChild(add);

                if (this.keyBindings[id].join('\n') !== defaults.join('\n')) {
                    const reset = document.createElement('button');
                    reset.className = 'sc-reset';
                    reset.title = 'Back to default: ' + (defaults.map(k => this.keyText(k)).join(', ') || 'none');
                    reset.textContent = '↺';
                    reset.onclick = () => { this.resetKeys(id); this.renderShortcutsPanel(); };
                    keysEl.appendChild(reset);
                }
                row.appendChild(name);
                row.appendChild(keysEl);
                section.appendChild(row);
            });
            list.appendChild(section);
        });
        if (!groups.size) list.textContent = 'No shortcuts match.';
    },

    // The profile picker: every profile, the one in use chosen; rename and
    // delete only for the user's own
    renderKeyProfiles() {
        const sel = document.getElementById('shortcuts-profile');
        if (!sel) return;
        sel.innerHTML = '';
        for (const p of this.keyProfiles()) {
            const o = document.createElement('option');
            o.value = p.id;
            o.textContent = p.name;
            sel.appendChild(o);
        }
        sel.value = this.keyProfile;
        const own = !this.KEY_PROFILES[this.keyProfile];
        document.getElementById('shortcuts-profile-rename').classList.toggle('hidden', !own);
        document.getElementById('shortcuts-profile-delete').classList.toggle('hidden', !own);
    },

    // Capture-phase listener: while recording, the next key press becomes
    // the new binding instead of doing anything else.
    recordKey(e) {
        const id = this._recordingKey;
        if (!id) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (e.key === 'Escape') {
            this._recordingKey = null;
            this.renderShortcutsPanel();
            return;
        }
        const combo = this.comboFromEvent(e);
        if (!combo) return; // a lone modifier: keep waiting for the real key
        this._recordingKey = null;
        const takenFrom = this.assignKey(id, combo);
        if (takenFrom) this.showToast(`${this.formatCombo(combo)} was moved from "${takenFrom}"`, 3000);
        this.renderShortcutsPanel();
    },

    initShortcutsPanel() {
        const panel = document.getElementById('shortcuts-panel');
        if (!panel) return;
        document.getElementById('shortcuts-close').addEventListener('click', () => this.toggleShortcutsPanel(false));
        document.getElementById('shortcuts-reset').addEventListener('click', () => {
            this.resetKeys();
            this.renderShortcutsPanel();
            this.showToast('Shortcuts reset to defaults', 2000);
        });
        document.getElementById('shortcuts-filter').addEventListener('input', () => this.renderShortcutsPanel());
        document.getElementById('shortcuts-profile').addEventListener('change', (e) => {
            this.setKeyProfile(e.target.value);
            const p = this.keyProfiles().find(x => x.id === e.target.value);
            if (p) this.showToast(`Shortcuts: ${p.name}`, 1600);
        });
        document.getElementById('shortcuts-profile-new').addEventListener('click', () => this.newKeyProfile());
        document.getElementById('shortcuts-profile-rename').addEventListener('click', () => this.renameKeyProfile());
        document.getElementById('shortcuts-profile-delete').addEventListener('click', () => this.deleteKeyProfile());
        // Click on the backdrop closes
        panel.addEventListener('mousedown', (e) => { if (e.target === panel) this.toggleShortcutsPanel(false); });
    },

    // Resize the grid's tiles and keep your place: the highlighted photo
    // stays where it is on screen (or, if it's out of sight, the photo in
    // the middle of the view)
    setGridSize(px) {
        const grid = this.elements.gridView;
        const anchor = this.gridAnchor();
        // On the grid, not the page: a variable on the page's root has every
        // part of the window styled again, 5 ms a step with 300 photos
        grid.style.setProperty('--grid-item-size', `${px}px`);
        this.syncGridTile();
        if (this._gridWin) this.updateGridWindow({ force: true });
        const el = anchor && (anchor.el._file ? this.revealInGrid(anchor.el._file) : anchor.el);
        if (el && el.isConnected) grid.scrollTop += this.tileTop(el) - anchor.top;
    },

    // Run fn (which rebuilds the grid) and scroll so the photo that anchored
    // the view is back where it was on screen
    keepGridPlace(fn) {
        const a = this.gridAnchor();
        const result = fn();
        if (a) this.restoreGridPlace(a);
        return result;
    },

    restoreGridPlace(a) {
        const grid = this.elements.gridView;
        const el = a.el._file ? this.revealInGrid(a.el._file)
            : grid.querySelector(`.folder-tile[data-folder-path="${CSS.escape(a.el.dataset.folderPath || '')}"]`);
        if (el && el.isConnected) grid.scrollTop += this.tileTop(el) - a.top;
    },

    // Where the view is, for when the grid changes width (its resize
    // observer runs after the change, too late to look)
    // Not while a new width is still to be seen: what's on screen then is
    // the new layout, and the observer puts back the place noted before it
    rememberGridPlace() {
        const grid = this.elements.gridView;
        if (!grid.clientWidth) { this._gridPlace = null; return; }
        const cs = getComputedStyle(grid);
        const w = grid.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
        if (this._gridW && Math.abs(w - this._gridW) > 0.5) return;
        this._gridPlace = this.gridAnchor();
    },

    gridAnchor() {
        const grid = this.elements.gridView;
        if (grid.classList.contains('hidden')) return null;
        const view = grid.getBoundingClientRect();
        const onScreen = (el) => {
            if (!el || !el.isConnected) return false;
            const r = el.getBoundingClientRect();
            return r.bottom > view.top && r.top < view.bottom;
        };
        let el = this.currentFile && this.currentFile._gridEl;
        if (!onScreen(el)) {
            el = null;
            // The tile nearest the middle of the view
            const midY = (view.top + view.bottom) / 2;
            let best = Infinity;
            for (const t of grid.children) {
                if (t.classList.contains('grid-spacer')) continue;
                const r = t.getBoundingClientRect();
                if (r.bottom < view.top || r.top > view.bottom) continue;
                const d = Math.abs((r.top + r.bottom) / 2 - midY);
                if (d < best) { best = d; el = t; }
            }
        }
        return el ? { el, top: this.tileTop(el) } : null;
    },

    // Where a tile sits, not where an animation has it this frame (a
    // selected tile's bounce scales it, motion.js): those end first, or the
    // grid keeps the place a few pixels off once they're over. Not the
    // scroll-driven ease at the grid's edges (style.css), which follows
    // the scrolling and has no end
    tileTop(el) {
        if (el.getAnimations) for (const a of el.getAnimations()) {
            if (a.timeline === document.timeline && isFinite(a.effect.getComputedTiming().endTime)) a.finish();
        }
        return el.getBoundingClientRect().top;
    },

    // Tiles scrolled out of sight aren't laid out (content-visibility), so
    // they need the real tile size to stand in at, or rows above you change
    // height and the grid jumps. The size is the column width, which the
    // slider sets only as a minimum.
    syncGridTile() {
        const grid = this.elements.gridView;
        if (!grid.clientWidth) return;
        // The selection bar centers on the grid, less its scrollbar
        // (each only when it changes, and the tile's size on the grid alone:
        // setting either on the page's root styles the whole window again)
        const bar = `${grid.offsetWidth - grid.clientWidth}px`;
        if (bar !== this._gridBar) document.documentElement.style.setProperty('--grid-scrollbar', this._gridBar = bar);
        const first = parseFloat(getComputedStyle(grid).gridTemplateColumns);
        if (first > 0 && first !== this._gridTile) grid.style.setProperty('--grid-tile', `${this._gridTile = first}px`);
    },

    getGridColumnCount() {
        // Read the resolved track list — tile size follows the slider, so a
        // hard-coded width sent Up/Down to the wrong photo after resizing
        const cols = getComputedStyle(this.elements.gridView).gridTemplateColumns;
        const count = cols && cols !== 'none' ? cols.split(' ').filter(Boolean).length : 1;
        return Math.max(1, count);
    },

    rotateCurrent(deg) {
        this.rotateImage(this.currentFile, deg);
    },

    refreshThumbnailUI(file) {
        if (!file) return;

        // A tile turning to a kept rotation keeps its picture until the
        // redrawn thumbnail replaces it (deliverThumbnail)
        const keep = (holder) => {
            const img = file._turnHeld && holder && holder.isConnected && holder.querySelector(':scope > img');
            if (!img || !img.src || img.src === this.BLANK_THUMB) return false;
            img._interim = true;
            Flags.decorate(holder, file);
            Edits.decorate(holder, file);
            this.loadImageThumbnail(file, img, true);
            return true;
        };
        const keptStrip = keep(file._stripEl), keptGrid = keep(file._gridEl);

        // 1. Refresh Strip Item
        const stripDiv = file._stripEl;
        if (!keptStrip && stripDiv && stripDiv.isConnected) {
            stripDiv.innerHTML = '';
            Flags.decorate(stripDiv, file);
            Edits.decorate(stripDiv, file);
            this.loadStripThumbnail(file, stripDiv, true);
        }

        // 2. Refresh Grid Item
        const gridDiv = file._gridEl;
        if (!keptGrid && gridDiv && gridDiv.isConnected) {
            gridDiv.innerHTML = '';
            // Recreate Image
            const img = document.createElement('img');
            img._file = file;
            img.alt = file.name;
            img.src = this.BLANK_THUMB;
            gridDiv.appendChild(img);
            this.showThumbSpinner(gridDiv, img);

            // Re-observe
            const gridObserver = this.elements.gridView._observer;
            if (gridObserver) gridObserver.observe(img);

            Folders.addChip(gridDiv, file);
            Flags.decorate(gridDiv, file);
            Edits.decorate(gridDiv, file);
            Dupes.decorate(gridDiv, file);

            // Force reload
            this.loadImageThumbnail(file, img, true);
        }

        // 3. Neither on screen (a big folder builds only the tiles near the
        // view): made again anyway, so the tile built later, Home's stack
        // and Info get the new one, never the old pixels kept till then
        const built = (el) => el && el.isConnected;
        if (!built(stripDiv) && !built(gridDiv) && !keptStrip && !keptGrid && file._thumbStale) {
            this.ensureThumbnail(file, { force: true }).catch(() => this.retryThumbnail(file));
        }
    },

    // ---- Rotation engine ----
    //
    // The preview is decoupled from the disk write. A rotation request:
    //   1. bumps file.pendingRotation and instantly CSS-rotates every preview
    //      of that file (grid tile, strip thumb, single view) — repeated
    //      clicks stack naturally (90 + 90 shows 180 immediately);
    //   2. a per-file queue drains pendingRotation to disk in the background.
    //
    // Saving an EXIF rotation doesn't change any pixels, so cached preview
    // bitmaps stay valid: we track how far each cached bitmap "lags" behind
    // the disk (thumbLag; per element in the single view) and keep
    // compensating with CSS. Nothing
    // is re-read or re-decoded after a rotation — that's what makes it snappy.
    // Lags reset to 0 whenever a preview is regenerated from fresh disk bytes.

    // `turns`: each photo's own turn (Turn upright), in place of `deg`
    // quiet: no toast (the scan window says how many it turned)
    async rotateBulk(deg, turns = null, { quiet = false } = {}) {
        if (!turns && this.selection.size === 0) return;
        if (!this.ensureWritable()) return;
        const degOf = (f) => turns ? turns.get(f) : deg;
        const byTurn = (files) => {
            const m = new Map();
            for (const f of files) m.set(degOf(f), [...(m.get(degOf(f)) || []), f]);
            return m;
        };

        // Snapshot the selection NOW: photos the user clicks or selects while
        // this batch is saving must never join it.
        const snapshot = turns ? [...turns.keys()] : [...this.selection];
        const filesToRotate = snapshot.filter(f => !/\.gif$/i.test(f.name));
        const skippedGifs = snapshot.length - filesToRotate.length;
        if (skippedGifs > 0) this.showToast(`Skipped ${skippedGifs} GIF${skippedGifs > 1 ? 's' : ''} (rotation would lose animation)`);
        if (filesToRotate.length === 0) return;
        // Kept with the other edits until they're saved (all of them with
        // the setting on; adjusted photos always)
        const kept = filesToRotate.filter(f => Edits.keeps(f));
        if (kept.length) {
            if (this.editsSaving()) return;
            for (const [d, files] of byTurn(kept)) {
                this.turnHeld(files, d);
                Edits.rotate(files, d);
            }
            if (kept.length === filesToRotate.length) {
                const n = kept.length;
                if (!quiet) this.showToast(`Turned ${n} photo${n > 1 ? 's' : ''} ${turns ? 'upright' : Math.abs(deg) === 180 ? '180°' : deg > 0 ? 'right' : 'left'}`, 1600, null, null, { kind: 'rotate' });
                return;
            }
            filesToRotate.splice(0, filesToRotate.length, ...filesToRotate.filter(f => !kept.includes(f)));
        }

        // One undo step for the whole selection (added to the history now,
        // filled as each photo is saved)
        let batchDone;
        const group = { type: 'group', label: 'rotation', items: [], count: filesToRotate.length, done: new Promise(res => { batchDone = res; }) };
        if (filesToRotate.length > 1) {
            this.pushUndo(group);
            for (const file of filesToRotate) file._undoGroup = group;
        }

        // Instant preview on every selected photo, before any disk work
        for (const file of filesToRotate) {
            file.pendingRotation = (file.pendingRotation || 0) + degOf(file);
            this.applyPreviewRotation(file);
        }

        // Each batch is its own task; overlapping batches stack in the
        // task pill (hover it to see every running task)
        const taskKey = 'rotate-batch-' + (this._batchSeq = (this._batchSeq || 0) + 1);
        const label = `${filesToRotate.length} photo${filesToRotate.length > 1 ? 's' : ''}`;
        this.beginTask(taskKey, `Rotating ${label}…`);

        // Save a few files at a time (rotations only read file headers now,
        // so memory stays flat); files already being saved by another batch
        // are awaited, not double-processed.
        let ok = true;
        let next = 0, done = 0;
        const worker = async () => {
            while (next < filesToRotate.length) {
                const file = filesToRotate[next++];
                try {
                    ok = (await this.processRotationQueue(file)) && ok;
                } finally {
                    if (file._undoGroup === group) file._undoGroup = null;
                }
                done++;
                if (filesToRotate.length >= 50 && done % 25 === 0) {
                    this.updateTask(taskKey, `Rotating ${done}/${filesToRotate.length}…`);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(4, filesToRotate.length) }, worker));

        this.endTask(taskKey);
        batchDone();
        // Nothing was saved (all failed): no empty undo step
        if (!group.items.length) this._undoStack = (this._undoStack || []).filter(e => e !== group);
        const how = turns ? 'upright' : Math.abs(deg) === 180 ? '180°' : deg > 0 ? 'right' : 'left';
        if (!ok || !quiet) this.showToast(ok ? `Rotated ${label} ${how}` : 'Some photos failed to rotate', 2000, null, null, ok ? { kind: 'rotate' } : {});
        this.log('Bulk rotation finished');
    },

    rotateImage(fileEntry, deg) {
        if (!fileEntry) return Promise.resolve(false);
        if (!this.ensureWritable()) return Promise.resolve(false);

        if (/\.gif$/i.test(fileEntry.name)) {
            this.showToast('GIF rotation is not supported (animation would be lost)');
            return Promise.resolve(false);
        }
        // Kept with the other edits until they're saved
        if (Edits.keeps(fileEntry)) {
            if (this.editsSaving()) return Promise.resolve(false);
            this.turnHeld([fileEntry], deg);
            return Promise.resolve(Edits.rotate([fileEntry], deg));
        }

        // Instant, stacking preview; the save happens in the background
        fileEntry.pendingRotation = (fileEntry.pendingRotation || 0) + deg;
        this.applyPreviewRotation(fileEntry);

        return this.processRotationQueue(fileEntry);
    },

    // One save queue per file. Returns the in-flight promise if the file is
    // already being saved, so concurrent callers await the same drain.
    processRotationQueue(fileEntry) {
        if (fileEntry._rotationQueue) return fileEntry._rotationQueue;
        fileEntry._rotationQueue = this.drainRotationQueue(fileEntry)
            .finally(() => { fileEntry._rotationQueue = null; });
        return fileEntry._rotationQueue;
    },

    async drainRotationQueue(fileEntry) {
        if (fileEntry._flipping) await fileEntry._flipping; // flipOnDisk
        fileEntry.isBusy = true;
        let undoEntry = null;
        try {
            // Process ALL queued rotations for this file (more may arrive
            // while a write is in flight — the loop picks them up)
            while (fileEntry.pendingRotation !== 0) {
                const currentDeg = fileEntry.pendingRotation;
                fileEntry.pendingRotation = 0;
                fileEntry.savingRotation = currentDeg;

                const normalizedDeg = ((currentDeg % 360) + 360) % 360;
                if (normalizedDeg === 0) { fileEntry.savingRotation = 0; continue; }

                // HARDENING: Fresh handle check
                const fileData = await fileEntry.handle.getFile();
                const isJpeg = /\.jpe?g$/i.test(fileEntry.name);
                // The version the cached thumbnail and preview were made
                // from; they're carried over to the new one after the save
                if (!fileEntry._cacheFrom) {
                    fileEntry._cacheFrom = { size: fileData.size, lastModified: fileData.lastModified, saved: fileEntry._savedRotationTotal || 0 };
                }
                const startUndo = (entry) => {
                    if (undoEntry || fileEntry._undoing) return;
                    undoEntry = entry;
                    // Part of a selection being rotated: one undo step for all
                    if (fileEntry._undoGroup) fileEntry._undoGroup.items.push(entry);
                    else this.pushUndo(entry);
                };
                const verify = () => this.dirHandle
                    ? this.verifyPermission(this.dirHandle, true)
                    : this.verifyPermission(fileEntry.handle, true);

                // Fastest path: the JPEG already has an orientation tag, so
                // only those two bytes change. They're written in place; the
                // browser copies the rest of the file natively, so nothing
                // beyond the header is read into memory (big scans, bulk
                // rotations). Undone by rotating back — no copy kept.
                let written = false;
                if (isJpeg) {
                    const patch = await this.orientationPatch(fileData, normalizedDeg);
                    if (patch) {
                        startUndo({ type: 'rotate', file: fileEntry, deg: 0, label: 'rotation' });
                        await verify();
                        written = await this.writeInPlace(fileEntry.handle, patch);
                    }
                }

                if (!written) {
                    const originalBuf = await fileData.arrayBuffer();
                    // Lossless rewrite (adds an orientation tag to a JPEG that
                    // has none — typical scanner output); this doesn't touch
                    // originalBuf, so it can still serve as the undo copy.
                    let blob = null;
                    if (isJpeg) {
                        try {
                            blob = this.rotateJpegLossless(originalBuf, normalizedDeg);
                        } catch (e) {
                            this.log('Lossless rotation unavailable, re-encoding: ' + e.message);
                        }
                    }
                    if (blob) {
                        startUndo({ type: 'rotate', file: fileEntry, deg: 0, label: 'rotation' });
                    } else {
                        // Re-encoding: undo needs the original bytes
                        startUndo({ type: 'bytes', file: fileEntry, blob: new Blob([originalBuf], { type: fileData.type }), label: 'rotation' });
                        // Slow path, so it registers in the task pill
                        this.beginTask('rot:' + fileEntry.name, `Rotating ${fileEntry.name}…`);
                        try {
                            blob = await this.rotateByReencoding(fileData, fileEntry.name, normalizedDeg);
                        } finally {
                            this.endTask('rot:' + fileEntry.name);
                        }
                    }
                    if (!blob) throw new Error('Blob conversion failed');
                    await verify();
                    const writable = await fileEntry.handle.createWritable();
                    await writable.write(blob);
                    await writable.close();
                }

                // Refresh sort metadata — the write changed both
                const newFileData = await fileEntry.handle.getFile();
                fileEntry.size = newFileData.size;
                fileEntry.lastModified = newFileData.lastModified;

                // The cached previews still show pre-save pixels; they now lag
                // the disk by currentDeg more. On-screen totals are unchanged,
                // so nothing needs repainting, reloading or re-decoding.
                fileEntry.thumbLag = (fileEntry.thumbLag || 0) + currentDeg;
                // Running total of saved rotation — preview loaders snapshot
                // this around their disk read to compute an exact lag even if
                // a save lands while they are decoding.
                fileEntry._savedRotationTotal = (fileEntry._savedRotationTotal || 0) + currentDeg;
                fileEntry.savingRotation = 0;
                if (undoEntry && undoEntry.type === 'rotate') undoEntry.deg += currentDeg;
            }
            return true;
        } catch (err) {
            console.error('Rotation failed:', err);
            // Nothing was written: drop an undo entry that would undo nothing
            if (undoEntry && undoEntry.type === 'rotate' && undoEntry.deg === 0) {
                this._undoStack = (this._undoStack || []).filter(e => e !== undoEntry);
            }
            // Roll back the optimistic preview so the screen matches disk
            fileEntry.pendingRotation = 0;
            fileEntry.savingRotation = 0;
            this.applyPreviewRotation(fileEntry);
            this.showToast(this.library ? `Couldn't save it back to Photos: ${err.message}` : 'Rotation failed: File may be in use', this.library ? 5000 : 3000);
            return false;
        } finally {
            fileEntry.isBusy = false;
            // Saved: bring the cached thumbnail and preview along
            if (fileEntry._cacheFrom) this.queueCacheCarry(fileEntry);
        }
    },

    // ---- Keeping caches through rotations ----
    //
    // Thumbnails and previews are cached per file version (size + date), and
    // saving a rotation changes both — so reopening a folder after rotating
    // a batch made every rotated photo again from the full scan. Only the
    // orientation changed, not the pixels: once a rotation is saved, the
    // cached copies (JPEGs themselves) get the same lossless orientation tag
    // and are stored under the new version. No decoding, so it's quick, and
    // it runs in the background.

    CARRY_CONCURRENCY: 2,

    queueCacheCarry(file) {
        if (!this._carryQueue) this._carryQueue = new Set();
        this._carryQueue.add(file);
        this.pumpCacheCarry();
    },

    pumpCacheCarry() {
        this._carrying = this._carrying || 0;
        while (this._carrying < this.CARRY_CONCURRENCY && this._carryQueue.size) {
            const file = this._carryQueue.values().next().value;
            this._carryQueue.delete(file);
            this._carrying++;
            this.carryCache(file).catch(e => this.log('Cache carry failed: ' + e.message))
                .finally(() => {
                    this._carrying--;
                    this.pumpCacheCarry();
                });
        }
    },

    carryCache(file) {
        if (!file._carryPromise) {
            file._carryPromise = this.doCarryCache(file).finally(() => { file._carryPromise = null; });
        }
        return file._carryPromise;
    },

    async doCarryCache(file) {
        const from = file._cacheFrom;
        // Mid-save: the save queues this again when it's done
        if (!from || file.isBusy || file.pendingRotation || file.savingRotation) return;
        const saved = file._savedRotationTotal || 0;
        const data = await file.handle.getFile();
        // Only on top of bytes the rotation engine wrote itself (a crop or
        // undo since then made the old copies wrong for this file)
        // ...and only when they changed (a save that failed wrote nothing)
        if (data.size !== file.size || data.lastModified !== file.lastModified ||
            (data.size === from.size && data.lastModified === from.lastModified)) {
            if (file._cacheFrom === from) file._cacheFrom = null;
            return;
        }
        const deg = (((saved - from.saved) % 360) + 360) % 360;
        const turn = async (blob) => {
            if (!blob) return null;
            const buf = await blob.arrayBuffer();
            const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
            if (b[0] !== 0xFF || b[1] !== 0xD8) return null; // not a JPEG (photos with transparency): made again when needed
            if (deg === 0) return new Blob([buf], { type: 'image/jpeg' });
            try {
                return this.rotateJpegLossless(buf, deg);
            } catch (e) {
                return null;
            }
        };
        const rel = file.relPath || file.name;

        let thumb = null;
        const thumbKey = `${rel}|${data.size}|${data.lastModified}`;
        if (from.size > this.THUMB_FAST_PATH_BYTES && data.size > this.THUMB_FAST_PATH_BYTES) {
            const oldKey = `${rel}|${from.size}|${from.lastModified}`;
            thumb = await turn(await this.idbGetThumb(oldKey) || await FolderCache.getThumb(this, oldKey));
        }
        const edge = this.previewEdge();
        const oldPreviewKey = `p|${rel}|${from.size}|${from.lastModified}|${edge}`;
        const oldPreview = await this.idbGet('previews', oldPreviewKey);
        const preview = oldPreview && await turn(oldPreview.blob);

        // Another rotation started meanwhile: it carries again from `from`
        if (file._cacheFrom !== from || file.isBusy || (file._savedRotationTotal || 0) !== saved) return;
        if (thumb) {
            this.idbPutThumb(thumbKey, thumb);
            FolderCache.putThumb(this, thumbKey, thumb);
        }
        if (preview) {
            const swap = deg % 180 !== 0;
            this.idbPutPreview(`p|${rel}|${data.size}|${data.lastModified}|${edge}`,
                { blob: preview, w: swap ? oldPreview.h : oldPreview.w, h: swap ? oldPreview.w : oldPreview.h });
            this.idbDelete('previews', oldPreviewKey);
        }
        file._cacheFrom = null;
    },

    // ---- Undo ----
    UNDO_LIMIT: 50,
    UNDO_MAX_BYTES: 256 * 1024 * 1024, // file copies kept for undo (crops, re-encodes)

    // Put one photo back: a rotation is turned back, a re-encode restored
    async undoFileEdit(entry) {
        const f = entry.file;
        if (f._rotationQueue) await f._rotationQueue;
        if (entry.type === 'flip') {
            await this.flipOnDisk(f, entry.axis, { deg: entry.deg || 0 });
            return;
        }
        if (entry.type === 'bytes') {
            f.pendingRotation = 0;
            f.savingRotation = 0;
            const before = { size: f.size, lastModified: f.lastModified };
            const writable = await f.handle.createWritable();
            await writable.write(entry.blob);
            await writable.close();
            // Only its metadata changed: the picture, and what's cached of it, stay
            if (entry.meta) await this.afterMetaChanged(f, before);
            else await this.afterFileChanged(f);
            return;
        }
        // Info's Edit for a RAW and the like: the .xmp beside it as it was,
        // or none (meta-editor.js)
        if (entry.type === 'sidecar') {
            const dir = f.parentDir || this.dirHandle;
            if (entry.text == null) {
                try { await dir.removeEntry(entry.name); } catch (e) { if (e.name !== 'NotFoundError') throw e; }
            } else {
                const w = await (await dir.getFileHandle(entry.name, { create: true })).createWritable();
                await w.write(new Blob([entry.text], { type: 'application/rdf+xml' }));
                await w.close();
            }
            f._meta = null;
            if (this._infoOpen) this.refreshInfoPanel();
            return;
        }
        f._undoing = true; // the reverse rotation isn't itself undoable
        try {
            f.pendingRotation = (f.pendingRotation || 0) - entry.deg;
            this.applyPreviewRotation(f);
            if (!(await this.processRotationQueue(f))) throw new Error('could not rotate back');
        } finally {
            f._undoing = false;
        }
    },

    pushUndo(entry) {
        if (!this._undoStack) this._undoStack = [];
        const stack = this._undoStack;
        if (!entry.at) entry.at = Date.now(); // for the undo history (history.js)
        // Something new done: what was undone can't be redone over it
        // (while redoing, the step redone comes back here instead)
        if (!this._redoing) this.clearRedo();
        stack.push(entry);
        while (stack.length > this.UNDO_LIMIT ||
            (stack.length > 1 && this.undoBytes() > this.UNDO_MAX_BYTES)) stack.shift();
        History.changed();
    },

    undoBytes() {
        const size = (e) => (e.blob ? e.blob.size : 0) + (e.items ? e.items.reduce((n, it) => n + size(it), 0) : 0);
        return (this._undoStack || []).reduce((n, e) => n + size(e), 0);
    },

    // The newest step taken back. True when it was (the undo history
    // goes back several steps through this)
    async undo() {
        const entry = (this._undoStack || []).pop();
        this._undoError = null;
        if (!entry) {
            this.showToast('Nothing to undo');
            return false;
        }
        History.changed();
        // Its opposite, made before it's undone: what Redo does
        let redo = null;
        try { redo = await this.redoFor(entry); } catch (e) { console.warn('No redo for this step:', e); }
        if (redo) redo.desc = History.describe(entry);
        // The undo's message offers Redo (showToast)
        this._offerRedo = redo;
        let ok = false;
        try {
            ok = await this.applyUndo(entry);
        } finally {
            this._offerRedo = null;
        }
        if (redo && ok) {
            if (redo.finish) redo.finish(this._undoResult);
            delete redo.finish;
            if (!this._redoStack) this._redoStack = [];
            this._redoStack.push(redo);
            // As many as the undo list keeps, and file copies in memory within its room
            const size = (e) => (e.blob ? e.blob.size : 0) + (e.items ? e.items.reduce((n, it) => n + size(it), 0) : 0);
            while (this._redoStack.length > this.UNDO_LIMIT ||
                (this._redoStack.length > 1 && this._redoStack.reduce((n, e) => n + size(e), 0) > this.UNDO_MAX_BYTES)) this.dropRedo(this._redoStack.shift());
        } else if (redo) {
            this.dropRedo(redo);
        }
        History.changed();
        return ok;
    },

    // A step taken back: true when it was. Undo runs it, and so does Redo
    // (a redo is the opposite of an undo, in the same form)
    async applyUndo(entry) {
        this._undoResult = undefined;
        try {
            if (entry.type === 'bytes') {
                await this.undoFileEdit(entry);
                this.showToast(`Undid ${entry.label} on ${entry.file.name}`, 3000, null, null, { kind: 'undo' });
            } else if (entry.type === 'rotate' || entry.type === 'flip') {
                await this.undoFileEdit(entry);
                this.showToast(`Undid ${entry.type === 'flip' ? 'flip' : 'rotation'} on ${entry.file.name}`, 3000, null, null, { kind: 'undo' });
            } else if (entry.type === 'group') {
                // A rotation of a whole selection: every photo, in one step
                // (once the batch has finished saving, so none are missed)
                await entry.done;
                const items = entry.items.slice();
                let next = 0, failed = 0;
                const worker = async () => {
                    while (next < items.length) {
                        const it = items[next++];
                        try { await this.undoFileEdit(it); } catch (e) { console.error('Undo failed for', it.file.name, e); failed++; }
                    }
                };
                const many = items.length > 1;
                const what = entry.label || 'rotation';
                if (many) this.beginTask('undo-group', `Undoing ${what} of ${items.length} photos…`);
                try {
                    await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
                } finally {
                    if (many) this.endTask('undo-group');
                }
                if (failed) throw new Error(`${failed} photo${failed === 1 ? '' : 's'} could not be put back`);
                this.showToast(`Undid ${what} on ${items.length} photo${items.length === 1 ? '' : 's'}`, 3000, null, null, { kind: 'undo' });
            } else if (entry.type === 'rename') {
                if (await this.renameFile(entry.file, entry.oldName, { skipUndo: true })) this.resortKeepingPlace([entry.file]);
                this.showToast('Rename undone', 3000, null, null, { kind: 'undo' });
            } else if (entry.type === 'batch-rename') {
                const ok = await this.renameMany(entry.items.map(it => ({ file: it.file, newName: it.oldName })), { skipUndo: true });
                if (!ok) throw new Error('could not restore the old names');
                this.showToast(`Rename undone (${entry.items.length} file${entry.items.length === 1 ? '' : 's'})`, 3000, null, null, { kind: 'undo' });
            } else if (entry.type === 'flags') {
                Flags.undo(entry);
            } else if (entry.type === 'auto-crop') {
                await this.undoAutoCrop(entry);
            } else if (entry.type === 'edits') {
                Edits.undo(entry);
            } else if (entry.type === 'saved-edits') {
                await this.undoSavedEdits(entry);
            } else if (entry.type === 'project-rename') {
                const to = await Places.undoRename(entry);
                if (!to) throw new Error('the old name couldn\'t be put back');
                this._undoResult = to;
            } else if (entry.type === 'relocate' || entry.type.startsWith('folder-')) {
                this._undoResult = await Folders.undo(entry);
            } else if (entry.type === 'transfer') {
                await Windows.undo(entry);
            } else if (entry.type === 'convert') {
                await Convert.undo(entry);
            } else if (entry.type === 'trash') {
                const n = await this.restoreManyFromTrash(entry.items);
                this.sortFiles();
                if (n < entry.items.length) this.showToast(`Restored ${n} of ${entry.items.length} photos — the rest are still in ${Host.words().bin}`, 4000);
                else this.showToast(`Restored ${n} photo${n > 1 ? 's' : ''}`, 3000, null, null, { kind: 'undo' });
            } else if (this.REDONE[entry.type]) {
                // Redo's own steps: done again by the action itself
                await this.REDONE[entry.type].call(this, entry);
            }
        } catch (e) {
            console.error('Undo failed:', e);
            this._undoError = e.message;
            this.showToast('Undo failed: ' + e.message);
            return false;
        } finally {
            History.changed();
        }
        return true;
    },

    // ---- Redo ----
    //
    // Each undo makes its opposite first, in the undo list's own form:
    // names, flags and edits as they are now, the photos' bytes copied
    // into .jeditor/originals (as Auto crop keeps its originals) before
    // they're written over. Redo takes that back through the same code as
    // Undo, and its opposite goes back on the undo list. Moving, copying,
    // deleting and converting are done again by the action itself (its
    // checks, its name clashes asked again, its own undo step), so a redo
    // never writes over a file without a copy kept, and never deletes one
    // but into the bin. Anything new done clears what can be redone.

    canRedo() {
        return !!(this._redoStack && this._redoStack.length);
    },

    async redo() {
        const stack = this._redoStack || [];
        const step = stack.pop();
        this._redoError = null;
        if (!step) {
            this.showToast('Nothing to redo', 1200);
            return false;
        }
        History.changed();
        const desc = step.desc || History.describe(step);
        const forward = !!this.REDONE[step.type];
        let back = null;
        if (!forward) {
            try {
                back = await this.redoFor(step);
            } catch (e) {
                // Nothing written without a way back
                console.error('Redo: no way to undo it again', e);
                stack.push(step);
                this._redoError = e.message;
                this.showToast('Couldn\'t redo: ' + e.message, 4000);
                History.changed();
                return false;
            }
        }
        const undos = this._undoStack || (this._undoStack = []);
        const top = undos[undos.length - 1];
        const quiet = this._quietToasts;
        this._redoing = true;
        // The undo's own message ("Undid…") isn't this one's
        if (!forward) this._quietToasts = true;
        let ok = false;
        try {
            ok = await this.applyUndo(step);
        } finally {
            this._quietToasts = quiet;
            this._redoing = false;
        }
        if (!forward) {
            if (ok && back) {
                if (back.finish) back.finish(this._undoResult);
                delete back.finish;
                back.desc = step.desc;
                this._redoing = true;
                try { this.pushUndo(back); } finally { this._redoing = false; }
            } else if (back) {
                this.dropRedo(back);
            }
        }
        // Done again by the action: it added its own undo step, or didn't
        // run (canceled, nothing left to do), and can be redone later
        if (forward && ok && undos[undos.length - 1] === top) ok = false;
        if (!ok) {
            if (!forward || !this._undoError) stack.push(step);
            this._redoError = this._undoError || 'it couldn\'t be done again';
            if (!forward) this.showToast('Redo failed: ' + this._redoError, 4000);
            History.changed();
            return false;
        }
        if (!forward) {
            const last = undos[undos.length - 1];
            this.showToast(`Redid: ${desc.detail ? `${desc.what}, ${desc.detail}` : desc.what}`, 3000, null, {
                label: 'Undo',
                run: () => {
                    const s = this._undoStack || [];
                    if (s[s.length - 1] === last) this.undo();
                    else this.showToast('Something else changed since — use Ctrl+Z');
                }
            }, { kind: 'undo' });
        }
        History.changed();
        return true;
    },

    // A redo step no longer kept: the copies it made go
    dropRedo(step) {
        if (step && step.backups) this.dropBackups(step.backups);
        if (step && step.type === 'group') step.items.forEach(it => this.dropRedo(it));
    },

    clearRedo() {
        const old = this._redoStack || [];
        this._redoStack = [];
        old.forEach(r => this.dropRedo(r));
    },

    async dropBackups(items) {
        const root = await FolderCache.root(this, false).catch(() => null);
        const dir = root && await root.getDirectoryHandle('originals').catch(() => null);
        if (!dir) return;
        for (const it of items) if (it.backupName) await dir.removeEntry(it.backupName).catch(() => { });
    },

    // A file's bytes as they are now, in memory
    async bytesOf(file) {
        if (file._rotationQueue) await file._rotationQueue.catch(() => { });
        const data = await file.handle.getFile();
        return new Blob([await data.arrayBuffer()], { type: data.type });
    },

    // Photos' bytes as they are now, before they're written over: copied
    // into .jeditor/originals (in memory without a project), as an Auto
    // crop step, which puts them back. edits: [{ file, edit }] put back too
    async snapshot(files, label, edits = null) {
        files = [...new Set(files.filter(Boolean))];
        const root = await FolderCache.root(this, true).catch(() => null);
        const dir = root && await root.getDirectoryHandle('originals', { create: true }).catch(() => null);
        const items = [];
        // (a big batch takes a while: it says so)
        const many = files.length > 3;
        if (many) this.beginTask('redo-copy', `Keeping copies to redo it… 0/${files.length}`);
        try {
            for (const file of files) {
                if (many) this.updateTask('redo-copy', `Keeping copies to redo it… ${items.length}/${files.length}`);
                const blob = await this.bytesOf(file);
                if (!dir) { items.push({ file, blob }); continue; }
                const backupName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-redo-${file.name}`;
                const backup = await dir.getFileHandle(backupName, { create: true });
                const w = await backup.createWritable();
                await w.write(blob);
                await w.close();
                items.push({ file, backup, backupName });
            }
        } catch (e) {
            await this.dropBackups(items);
            throw new Error(`a copy of ${files.length === 1 ? files[0].name : 'the photos'} couldn't be kept: ${e.message}`);
        } finally {
            if (many) this.endTask('redo-copy');
        }
        const entry = { type: 'auto-crop', label, items, backups: items.filter(it => it.backupName) };
        if (edits) entry.edits = edits;
        return entry;
    },

    // A photo whose metadata alone was written (Info's Edit; meta-editor.js):
    // its new size and date, its thumbnail and preview carried over (the
    // picture is the same), and its date taken read again
    async afterMetaChanged(f, before, changes = null) {
        const data = await f.handle.getFile();
        f._cacheFrom = { size: before.size, lastModified: before.lastModified, saved: f._savedRotationTotal || 0 };
        f.size = data.size;
        f.lastModified = data.lastModified;
        f._exif = undefined;
        f._exifReading = null;
        f._meta = null;
        f._fp = undefined;
        const m = changes && changes.taken ? changes.taken.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/) : null;
        f.dateTaken = m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime() : undefined;
        await this.carryCache(f).catch(() => { });
        if (this._infoOpen) this.refreshInfoSoon();
    },

    editsNow(files) {
        return files.map(file => ({ file, edit: file._edit || null }));
    },

    // The opposite of an undo step, as an undo step: Redo runs it. Null
    // when there's nothing to redo it with
    async redoFor(e) {
        const Fo = Folders;
        switch (e.type) {
            case 'bytes':
                return { type: 'bytes', file: e.file, label: e.label, meta: e.meta, blob: await this.bytesOf(e.file) };
            case 'sidecar':
                return { type: 'sidecar', file: e.file, name: e.name, label: e.label, text: typeof MetaEditor !== 'undefined' ? await MetaEditor.sidecarText(e.file) : null };
            case 'rotate':
                return { type: 'rotate', file: e.file, deg: -(e.deg || 0), label: e.label };
            case 'flip':
                // Its own opposite
                return { type: 'flip', file: e.file, axis: e.axis, deg: e.deg || 0, label: e.label };
            case 'group': {
                await e.done;
                const items = [];
                for (const it of e.items) {
                    const r = await this.redoFor(it);
                    if (!r) return null;
                    items.push(r);
                }
                return { type: 'group', label: e.label, count: items.length, items, done: Promise.resolve() };
            }
            case 'rename':
                return { type: 'rename', file: e.file, oldName: e.file.name };
            case 'batch-rename':
                return { type: 'batch-rename', items: e.items.map(it => ({ file: it.file, oldName: it.file.name })) };
            case 'flags':
                return { type: 'flags', kind: e.kind, on: e.on, items: e.items.map(it => ({ file: it.file, flags: it.file._flags ? { ...it.file._flags } : null })) };
            case 'edits':
                return { type: 'edits', label: e.label, items: this.editsNow(e.items.map(it => it.file)) };
            case 'auto-crop':
                return this.snapshot(e.items.map(it => it.file), e.label || 'auto crop', e.edits ? this.editsNow(e.edits.map(it => it.file)) : null);
            case 'saved-edits': {
                await e.group.done;
                const files = [...e.items.map(it => it.file), ...e.group.items.map(it => it.file)];
                return this.snapshot(files, 'write edits to file', this.editsNow(e.edits.map(it => it.file)));
            }
            case 'project-rename': {
                const name = String(e.path).split(/[\\/]/).filter(Boolean).pop();
                const r = { type: 'project-rename', path: null, name };
                r.finish = (to) => { r.path = to; };
                return r;
            }
            case 'folder-create':
                return { type: 'folder-make', paths: e.paths.slice() };
            case 'folder-make': {
                const r = { type: 'folder-create', paths: [] };
                r.finish = (made) => { r.paths = made || []; };
                return r;
            }
            case 'folder-rename':
                return { type: 'folder-rename', path: Fo.join(Fo.parentOf(e.path), e.name), name: Fo.baseName(e.path) };
            case 'folder-delete':
                return { type: 'folder-remove', path: e.path };
            case 'folder-remove':
                return { type: 'folder-delete', path: e.path };
            case 'relocate': {
                const files = e.copy ? e.items.map(it => it.src) : e.items.map(it => it.file);
                if (files.some(f => !f)) return null;
                return { type: 'relocate-again', copy: e.copy, dest: e.dest, files, created: (e.created || []).slice() };
            }
            case 'folder-out':
                return { type: 'out-again', dir: e.dir, copy: e.copy, where: e.where, items: e.items.map(it => ({ fromRel: it.fromRel, fromName: it.fromName })) };
            case 'transfer':
                return { type: 'transfer-again', copy: e.copy, where: e.where, items: e.items.map(it => ({ from: it.from, to: it.to })) };
            case 'convert': {
                const files = e.items.length ? e.items.map(it => it.file) : e.copies.map(c => c.src);
                if (!e.quality || files.some(f => !f || f.outside)) return null;
                return { type: 'convert-again', format: e.format, quality: e.quality, keep: !e.items.length, files };
            }
            case 'trash':
                return { type: 'retrash', files: e.items.map(it => it.file).filter(Boolean) };
            default:
                return null;
        }
    },

    // Those of these photos still open (one Set: a redo of thousands, one
    // by one through this.files, took seconds)
    stillHere(files) {
        const here = new Set(this.files);
        return files.filter(f => here.has(f));
    },

    // Redo's steps done again by the action itself, which adds its own undo step
    REDONE: {
        async 'retrash'(e) {
            // Only those put back (one deleted meanwhile is already gone)
            const files = this.stillHere(e.files);
            if (!files.length) throw new Error('those photos aren\'t here any more');
            await this.moveToTrash(files);
        },
        async 'relocate-again'(e) {
            const files = this.stillHere(e.files);
            if (!files.length) throw new Error('those photos aren\'t here any more');
            const created = [];
            for (const p of e.created) {
                try { created.push(...(await Folders.createPath('', p)).created); } catch (err) { /* it's there */ }
            }
            await Folders.relocate(files, e.dest, { copy: e.copy, created });
        },
        async 'out-again'(e) {
            const at = new Map(this.files.map(f => [Folders.dirOf(f) + '\n' + f.name, f]));
            const files = e.items.map(it => at.get(it.fromRel + '\n' + it.fromName)).filter(Boolean);
            if (!files.length) throw new Error('those photos aren\'t here any more');
            await Folders.sendFiles(e.dir, files, e.copy);
        },
        async 'transfer-again'(e) {
            await Windows.again(e);
        },
        async 'convert-again'(e) {
            const files = this.stillHere(e.files);
            if (!files.length) throw new Error('those photos aren\'t here any more');
            await Convert.again(e, files);
        }
    },

    // A file's bytes changed outside the rotation pipeline (undo/restore):
    // reset rotation bookkeeping and regenerate previews from disk.
    async afterFileChanged(f) {
        const newData = await f.handle.getFile();
        f.size = newData.size;
        f.lastModified = newData.lastModified;
        f.pendingRotation = 0;
        f.savingRotation = 0;
        f.thumbLag = 0;
        f._exif = undefined;
        f._exifReading = null;
        f.dateTaken = undefined;
        f._dims = undefined;
        f._glass = undefined;
        f._fp = undefined;
        f._cacheFrom = null; // new pixels: nothing to carry over
        f._thumbStale = true; // cached thumbnail shows the old pixels until regenerated
        if (f.fullImageUrl) {
            URL.revokeObjectURL(f.fullImageUrl);
            delete f.fullImageUrl;
        }
        if (f._preview) {
            URL.revokeObjectURL(f._preview.url);
            delete f._preview;
        }
        f._sourceGen = (f._sourceGen || 0) + 1; // in-flight decodes of old bytes won't be cached
        f._sourcePromise = null;
        f._decodePromise = null;
        this.dropDecoded(f);
        this.refreshThumbnailUI(f);
        this.applyPreviewRotation(f);
        if (this.currentFile === f && this.viewMode === 'single') this.loadFile(f);
        if (this._infoOpen && this.currentFile === f) this.fillInfoPanel(f);
    },

    // ---- Trash (safe delete) ----
    //
    // In the Windows app, deleted photos go to the Recycle Bin, all in one
    // go, and Ctrl+Z takes them back out. Elsewhere, and on a drive with no
    // Recycle Bin (network, USB), they're moved into the order's trash/
    // (folder-cache.js): a rename on disk, instant even for big scans, or a
    // copy and delete where moving isn't possible. Several at a time, and the
    // screen is updated once at the end, so deleting hundreds of photos
    // takes seconds.

    TRASH_CONCURRENCY: 6,

    async moveToTrash(files) {
        let list = [...new Set(files.filter(Boolean))];
        if (!list.length) return;
        if (!this.ensureWritable({ files: true })) return;
        if (!this.dirHandle) {
            this.showToast('Deleting requires opening a folder (not loose files)');
            return;
        }
        const many = list.length > 1;
        if (many) this.beginTask('trash', `Deleting 0/${list.length}`);
        const moved = new Set();
        const undoItems = [];
        const alreadyGone = [];
        let failed = 0, binned = 0;
        try {
            // The system's bin first, where the app has one
            if (Host.has('recycle')) {
                await Promise.all(list.map(f => f._rotationQueue
                    ? this.withTimeout(f._rotationQueue, this.TRASH_TIMEOUT_MS, 'Waiting for a rotation').catch(() => { }) : null));
                const results = await this.recycleFiles(list);
                const rest = [];
                for (const f of list) {
                    const r = results.get(f) || {};
                    if (r.token) {
                        moved.add(f);
                        undoItems.push({ file: f, recycled: r.token });
                        binned++;
                    } else if (r.gone) {
                        alreadyGone.push(f);
                    } else if (r.noBin) {
                        rest.push(f);
                    } else {
                        console.error('Recycle failed for', f.name, r.error);
                        failed++;
                    }
                }
                list = rest;
                if (many) this.updateTask('trash', `Deleting ${moved.size + alreadyGone.length + failed}/${moved.size + alreadyGone.length + failed + list.length}`);
            }
            if (list.length) failed += await this.trashIntoFolder(list, { moved, undoItems, alreadyGone });
        } finally {
            if (many) this.endTask('trash');
        }
        Flags.forgetFiles(alreadyGone);
        Edits.forgetFiles(alreadyGone);
        this.removeFilesFromApp([...moved].concat(alreadyGone));

        if (undoItems.length) {
            this.pushUndo({ type: 'trash', items: undoItems });
            const n = undoItems.length;
            const bin = Host.words().bin;
            const where = binned === n ? bin : binned ? `${bin} and jEditor's trash` : Host.has('recycle') ? `jEditor's trash (this drive has no ${bin.replace(/^the /, '')})` : bin;
            this.showToast(`Moved ${n} to ${where} — Ctrl+Z to restore`, 4000, null, null, { kind: 'delete' });
        }
        if (alreadyGone.length) {
            const n = alreadyGone.length;
            this.showToast(`${n} photo${n === 1 ? ' was' : 's were'} already deleted elsewhere`, 3500, null, null, { type: 'info' });
        }
        if (failed) {
            this.showToast(`Couldn't delete ${failed} photo${failed === 1 ? '' : 's'} — press R to check the folder`, 5000);
            Watch.request({ full: true }); // see what's really there
        }
    },

    // In the Windows app: photos to the Recycle Bin, in one go. → Map of
    // photo → { token } (Ctrl+Z restores it with this), { noBin } (its drive
    // has no Recycle Bin), { gone } (deleted already) or { error }
    async recycleFiles(files) {
        const out = new Map();
        const native = FolderCache.native();
        if (!native || !files.length) return out;
        const root = await FolderCache.orderPath(this);
        if (!root) {
            files.forEach(f => out.set(f, { noBin: true })); // where it is isn't known: jEditor's trash
            return out;
        }
        const ready = [];
        for (const f of files) {
            try {
                await f.handle.getFile(); // still there?
                // Joined as the app's paths are: "\" on Windows, "/" on a Mac
                const sep = root.includes('\\') ? '\\' : '/';
                const rel = (f.relPath || f.name).split('/').join(sep);
                ready.push({ f, path: root.replace(/[\\/]$/, '') + sep + rel });
            } catch (e) {
                out.set(f, e && e.name === 'NotFoundError' ? { gone: true } : { error: e.message });
            }
        }
        if (!ready.length) return out;
        let results;
        try {
            results = await native.recycle(ready.map(r => r.path));
        } catch (e) {
            results = [];
            ready.forEach(r => out.set(r.f, { error: e.message }));
        }
        ready.forEach((r, i) => { if (results[i]) out.set(r.f, results[i]); });
        return out;
    },

    // Photos into the order's trash/ (no Recycle Bin). Fills in what was
    // moved; → how many failed
    async trashIntoFolder(list, { moved, undoItems, alreadyGone }) {
        let trashDir;
        try {
            trashDir = await FolderCache.trashDir(this);
        } catch (e) {
            console.error('Trash unavailable:', e);
            this.showToast('Delete failed: ' + e.message);
            return list.length;
        }
        // Names already in the trash: one listing, not a lookup per photo
        const taken = new Set();
        try { for await (const e of trashDir.values()) taken.add(e.name.toLowerCase()); } catch (e) { /* empty */ }
        const many = list.length > 1;
        let failed = 0, next = 0, done = 0;
        const stamp = Date.now();
        const worker = async () => {
            while (next < list.length) {
                const i = next++;
                const f = list[i];
                try {
                    if (f._rotationQueue) await this.withTimeout(f._rotationQueue, this.TRASH_TIMEOUT_MS, 'Waiting for a rotation').catch(() => { });
                    let trashName = f.name;
                    if (taken.has(trashName.toLowerCase())) trashName = `${stamp}_${i}_${f.name}`; // avoid collision
                    taken.add(trashName.toLowerCase());
                    // One file Windows never answers for mustn't hold up the rest
                    await this.withTimeout(this.trashOne(f, trashDir, trashName), this.TRASH_TIMEOUT_MS, `Deleting ${f.name}`);
                    moved.add(f);
                    undoItems.push({ file: f, trashDir, trashName });
                } catch (e) {
                    if (e && e.name === 'NotFoundError') {
                        // Deleted already (in File Explorer, say): just take it off the screen
                        alreadyGone.push(f);
                    } else {
                        (e && e.name === 'TimeoutError' ? console.warn : console.error)('Trash failed for', f.name, e);
                        failed++;
                    }
                }
                done++;
                if (many && (done % 10 === 0 || done === list.length)) this.updateTask('trash', `Deleting ${done}/${list.length}`);
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.TRASH_CONCURRENCY, list.length) }, worker));
        return failed;
    },

    TRASH_TIMEOUT_MS: 30000,

    // Rejects with a TimeoutError if `promise` hasn't settled in `ms`
    withTimeout(promise, ms, what) {
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                const e = new Error(`${what} timed out`);
                e.name = 'TimeoutError';
                reject(e);
            }, ms);
        });
        return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
    },

    // One photo into the trash: move it, or copy then delete (always, in the
    // Windows app: see FolderCache.canMoveIn)
    async trashOne(f, trashDir, trashName) {
        if (typeof f.handle.move === 'function' && FolderCache.canMoveIn()) {
            try {
                await f.handle.move(trashDir, trashName);
                return;
            } catch (e) {
                if (e && e.name === 'NotFoundError') throw e; // the photo is gone
                // moving not supported here: copy instead
            }
        }
        const data = await f.handle.getFile(); // NotFoundError if it's gone already
        const th = await trashDir.getFileHandle(trashName, { create: true });
        const w = await th.createWritable();
        await w.write(data);
        await w.close();
        await (f.parentDir || this.dirHandle).removeEntry(f.name);
    },

    // Take photos out of the folder view in one pass
    removeFilesFromApp(gone) {
        if (!gone.length) return;
        const set = new Set(gone);
        const cur = this.currentFile;
        const wasCurrent = set.has(cur);
        // The photo after the current one (or before it) takes its place
        let next = null;
        if (wasCurrent) {
            const view = this.viewFiles();
            const idx = view.indexOf(cur);
            for (let i = idx + 1; i < view.length && !next && idx !== -1; i++) if (!set.has(view[i])) next = view[i];
            for (let i = idx - 1; i >= 0 && !next; i--) if (!set.has(view[i])) next = view[i];
        }
        // The whole selection went (deleted, moved): the next photo is
        // selected, so the selection bar stays and Delete goes on from there
        const selectionGone = this.selection.size > 0 && [...this.selection].every(f => set.has(f));
        let w = 0;
        for (const f of this.files) if (!set.has(f)) this.files[w++] = f;
        this.files.length = w;
        for (const f of gone) {
            this.selection.delete(f);
            if (f._gridEl) f._gridEl.remove();
            if (f._stripEl) f._stripEl.remove();
        }
        // A huge folder's grid and strip (only the tiles near the view) are
        // built again
        if (this._stripWin && this.files.length) this.renderThumbnails();
        if (this._gridWin && this.files.length) this.keepGridPlace(() => this.renderGrid());

        if (this.files.length === 0 && this.dirHandle && !this.fixedFiles) {
            // The last photo went: the project stays open, empty
            this.currentFile = null;
            this.setView('grid');
            this.renderGrid();
            Folders.showEmptyHeader();
        } else if (this.files.length === 0) {
            this.currentFile = null;
            this.elements.mainInterface.classList.add('hidden');
            this.elements.dropZone.classList.remove('hidden');
        } else if (wasCurrent && next) {
            if (this.viewMode === 'single') {
                this.loadFile(next);
            } else {
                this.setCurrent(next); // (its name in the top bar, not the one gone)
                if (selectionGone) this.selection.add(next);
            }
        }
        this.updateSelectionUI();
        if (this.getCurrentIndex() !== -1) this.updateFileCount();
        if (wasCurrent && !next && this.files.length) {
            // The last photo of the folder being shown went
            if (this.viewMode === 'single') this.setView('grid');
            else Folders.showEmptyHeader();
        }
        Folders.render();
    },

    // Put a photo back from the trash (undo): out of the Recycle Bin, or
    // moved back from trash/, or copied
    async restoreFromTrash(item) {
        const { file, trashDir, trashName } = item;
        const dest = file.parentDir || this.dirHandle;
        let nh = null;
        if (item.recycled) {
            const [r] = await FolderCache.native().restore([item.recycled]);
            if (!r || r.error) throw new Error((r && r.error) || 'not restored');
            nh = await dest.getFileHandle(file.name);
        }
        const th = nh ? null : await trashDir.getFileHandle(trashName);
        if (!nh && typeof th.move === 'function') {
            try {
                await th.move(dest, file.name);
                nh = th;
            } catch (e) { /* copy instead */ }
        }
        if (!nh) {
            const data = await th.getFile();
            nh = await dest.getFileHandle(file.name, { create: true });
            const w = await nh.createWritable();
            await w.write(data);
            await w.close();
            await trashDir.removeEntry(trashName);
        }
        file.handle = nh;
        const nd = await nh.getFile();
        file.size = nd.size;
        file.lastModified = nd.lastModified;
        this.files.push(file);
        if (this.elements.mainInterface.classList.contains('hidden') && this.files.length) {
            this.elements.mainInterface.classList.remove('hidden');
            this.elements.dropZone.classList.add('hidden');
        }
    },

    async restoreManyFromTrash(items) {
        const many = items.length > 1;
        if (many) this.beginTask('restore', `Restoring 0/${items.length}`);
        let next = 0, done = 0, failed = 0;
        const worker = async () => {
            while (next < items.length) {
                const it = items[next++];
                try {
                    await this.restoreFromTrash(it);
                } catch (e) {
                    console.error('Restore failed for', it.file.name, e);
                    failed++;
                }
                done++;
                if (many && (done % 10 === 0 || done === items.length)) this.updateTask('restore', `Restoring ${done}/${items.length}`);
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(this.TRASH_CONCURRENCY, items.length) }, worker));
        } finally {
            if (many) this.endTask('restore');
        }
        return items.length - failed;
    },

    // ---- Capture-date sort support ----

    // One reading at a time: a second call (each keystroke in Rename) waits
    // for the one running, rather than taking dates still being read as none
    async ensureDatesTaken() {
        while (this._readingDates) await this._readingDates;
        const missing = this.files.filter(f => f.dateTaken === undefined);
        if (!missing.length) return;
        this.beginTask('taken', 'Reading capture dates…');
        let i = 0;
        const workers = Array.from({ length: 8 }, async () => {
            while (i < missing.length) {
                const f = missing[i++];
                const exif = await this.getExifInfo(f);
                f.dateTaken = (exif && exif.dateTaken) ? exif.dateTaken.getTime() : (f.lastModified || 0);
            }
        });
        this._readingDates = Promise.all(workers).finally(() => { this._readingDates = null; this.endTask('taken'); });
        await this._readingDates;
        // Kept with the project, so it's instant next time (sort-keys.js)
        SortKeys.save();
    },

    // ---- Rename ----

    async renameFile(file, newName, { skipUndo = false } = {}) {
        newName = (newName || '').trim();
        if (!file || !newName || newName === file.name) return false;
        if (/[\\/:*?"<>|]/.test(newName)) {
            this.showToast('Name contains invalid characters');
            return false;
        }
        const ext = (file.name.match(/\.\w+$/) || [''])[0];
        if (!/\.\w+$/.test(newName)) newName += ext;
        if (!this.isImage(newName)) {
            this.showToast('Keep an image file extension');
            return false;
        }
        const oldName = file.name;
        const dir = file.parentDir || this.dirHandle;
        try {
            if (file._rotationQueue) await file._rotationQueue;
            // Refuse to overwrite an existing file
            if (dir) {
                let exists = false;
                try { await dir.getFileHandle(newName); exists = true; } catch (e) { /* free */ }
                if (exists) {
                    this.showToast(`"${newName}" already exists`);
                    return false;
                }
            }
            await this.moveFile(file, newName);
            if (!skipUndo) this.pushUndo({ type: 'rename', file, oldName });
            return true;
        } catch (e) {
            console.error('Rename failed:', e);
            this.showToast('Rename failed: ' + e.message);
            return false;
        }
    },

    // Rename on disk without checks (callers make sure the name is free)
    async moveFile(file, newName) {
        const dir = file.parentDir || this.dirHandle;
        const oldName = file.name;
        if (file._rotationQueue) await file._rotationQueue;
        if (typeof file.handle.move === 'function') {
            await file.handle.move(newName);
        } else if (dir) {
            const data = await file.handle.getFile();
            const nh = await dir.getFileHandle(newName, { create: true });
            const w = await nh.createWritable();
            await w.write(data);
            await w.close();
            await dir.removeEntry(oldName);
            file.handle = nh;
        } else {
            throw new Error('No folder access');
        }
        this.nameChanged(file, newName);
    },

    // A photo's name changed on disk (renamed, or converted: convert.js):
    // the screen and the flags and edits follow it
    nameChanged(file, newName) {
        file.name = newName;
        if (file.relPath) file.relPath = file.relPath.replace(/[^/]+$/, newName);
        // Flags or edits left by a photo that once had this name aren't this one's
        Flags.orphans.delete(file.relPath || file.name);
        if (Edits.orphans) Edits.orphans.delete(file.relPath || file.name);
        if (this.currentFile === file) {
            this.elements.fileName.textContent = newName;
            if (this._infoOpen) this.fillInfoPanel(file);
        }
        const gridImg = file._gridEl && file._gridEl.querySelector('img');
        if (gridImg) gridImg.alt = newName;
        if (file._gridEl) file._gridEl.dataset.name = newName;
    },

    // Rename many files at once ([{ file, newName }], names already
    // validated). New names may overlap old ones — shifting a sequence,
    // or a case-only change on Windows — so then every file first moves to
    // a temporary name. If anything fails part-way, all files go back to
    // their original names. One undo step reverts the whole batch.
    async renameMany(pairs, { skipUndo = false } = {}) {
        pairs = pairs.filter(p => p.file && p.newName && p.newName !== p.file.name);
        if (!pairs.length) return true;
        if (!this.ensureWritable({ files: true })) return false;
        const dirKey = (f) => { const r = f.relPath || f.name; return r.includes('/') ? r.slice(0, r.lastIndexOf('/')) : ''; };
        const original = new Map(pairs.map(p => [p.file, p.file.name]));
        const oldNames = new Set(pairs.map(p => dirKey(p.file) + '/' + p.file.name.toLowerCase()));

        // A target that isn't one of the batch's own names must be free on disk
        for (const p of pairs) {
            if (oldNames.has(dirKey(p.file) + '/' + p.newName.toLowerCase())) continue;
            const dir = p.file.parentDir || this.dirHandle;
            let exists = false;
            try { if (dir) { await dir.getFileHandle(p.newName); exists = true; } } catch (e) { /* free */ }
            if (exists) {
                this.showToast(`"${p.newName}" already exists — nothing was renamed`, 4000);
                return false;
            }
        }

        const twoPass = pairs.some(p => oldNames.has(dirKey(p.file) + '/' + p.newName.toLowerCase()));
        const stamp = Date.now().toString(36);
        const temp = (p, i) => `.jeditor-renaming-${stamp}-${i}${(p.file.name.match(/\.[^.]+$/) || [''])[0]}`;
        const total = pairs.length * (twoPass ? 2 : 1);
        let step = 0;
        const progress = () => {
            step++;
            if (step % 20 === 0 || step === total) this.updateTask('rename', `Renaming ${Math.min(step, total)}/${total}`);
        };
        this.beginTask('rename', `Renaming 0/${total}`);
        const touched = new Set();
        try {
            if (twoPass) {
                for (let i = 0; i < pairs.length; i++) {
                    await this.moveFile(pairs[i].file, temp(pairs[i], i));
                    touched.add(pairs[i].file);
                    progress();
                }
            }
            for (const p of pairs) {
                await this.moveFile(p.file, p.newName);
                touched.add(p.file);
                progress();
            }
        } catch (err) {
            console.warn('Batch rename failed, restoring names:', err);
            // Put everything back: via temporary names, so restored names
            // can't collide with half-finished ones
            const back = [...touched];
            for (let i = 0; i < back.length; i++) {
                try { await this.moveFile(back[i], `.jeditor-restoring-${stamp}-${i}${(back[i].name.match(/\.[^.]+$/) || [''])[0]}`); } catch (e) { /* keep going */ }
            }
            const stuck = [];
            for (const f of back) {
                try { await this.moveFile(f, original.get(f)); } catch (e) { stuck.push(f); }
            }
            this.endTask('rename');
            if (stuck.length) {
                // Said as it is: some kept a temporary name
                UI.alert({
                    title: 'The rename stopped part way',
                    message: `${err.message}\n\n${stuck.length} photo${stuck.length === 1 ? '' : 's'} couldn't get ${stuck.length === 1 ? 'its' : 'their'} name back and ${stuck.length === 1 ? 'is' : 'are'} still called:`,
                    items: stuck.slice(0, 12).map(f => `${f.name} (was ${original.get(f)})`).concat(stuck.length > 12 ? [`… and ${stuck.length - 12} more`] : [])
                });
                Watch.request({ full: true });
            } else {
                this.showToast(`Rename failed (${err.message}) — names were put back`, 5000);
            }
            return false;
        }
        this.endTask('rename');
        if (!skipUndo) {
            this.pushUndo({ type: 'batch-rename', items: pairs.map(p => ({ file: p.file, oldName: original.get(p.file) })) });
        }
        this.resortKeepingPlace(pairs.map(p => p.file));
        return true;
    },

    // After a rename the order can change (sorted by name): the grid stays
    // where it was scrolled to, the same photos stay selected, and the
    // renamed one stays in view, wherever the sort put it. (The grid was
    // emptied to be built again, and that sent it back to the top.)
    resortKeepingPlace(files = []) {
        const grid = this.elements.gridView;
        const top = grid.scrollTop;
        this.sortFiles(true, { sync: true });
        grid.scrollTop = top;
        if (this._gridWin) this.updateGridWindow();
        if (this.viewMode !== 'grid' || !grid.clientWidth) return;
        const file = files.find(f => f === this.currentFile) || files.find(f => this.selection.has(f)) || files[0];
        if (file) this.keepTileInView(this.revealInGrid(file) || file._gridEl);
    },

    // A tile scrolled just into view, when it isn't
    keepTileInView(el) {
        if (!el || !el.isConnected) return;
        const r = el.getBoundingClientRect(), g = this.elements.gridView.getBoundingClientRect();
        if (r.top < g.top || r.bottom > g.bottom) el.scrollIntoView({ block: 'nearest' });
    },

    // The Rename tool: patterns and numbering, for several photos (or all)
    openRename(files) {
        if (!this.ensureWritable({ files: true })) return;
        if (!this.dirHandle) {
            this.showToast('Renaming needs a folder opened with Open folder');
            return;
        }
        Renamer.open(this, files);
    },

    // One photo: its name edited where it shows (rename.js, InlineRename)
    promptRename(file = this.currentFile, where) {
        if (file) InlineRename.open(this, file, where);
    },

    // F2, the menus: one photo is renamed in place, two or more in the tool
    batchRename(files) {
        files = files.filter(Boolean);
        if (files.length === 1) this.promptRename(files[0]);
        else this.openRename(files);
    },

    // ---- Persistent thumbnail cache (IndexedDB) ----

    idb() {
        if (this._idbPromise !== undefined) return this._idbPromise;
        this._idbPromise = new Promise((resolve) => {
            try {
                const req = indexedDB.open('jeditor', 2);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains('thumbs')) db.createObjectStore('thumbs');
                    if (!db.objectStoreNames.contains('previews')) {
                        db.createObjectStore('previews').createIndex('t', 't');
                    }
                };
                req.onsuccess = () => resolve(req.result);
                req.onerror = () => resolve(null);
                req.onblocked = () => resolve(null);
            } catch (e) {
                resolve(null);
            }
        });
        return this._idbPromise;
    },

    async idbGet(store, key) {
        const db = await this.idb();
        if (!db) return null;
        return new Promise((res) => {
            try {
                const req = db.transaction(store, 'readonly').objectStore(store).get(key);
                req.onsuccess = () => res(req.result || null);
                req.onerror = () => res(null);
            } catch (e) {
                res(null);
            }
        });
    },

    idbGetThumb(key) {
        return this.idbGet('thumbs', key);
    },

    async idbDelete(store, key) {
        const db = await this.idb();
        if (!db) return;
        try {
            db.transaction(store, 'readwrite').objectStore(store).delete(key);
        } catch (e) { /* cache is best-effort */ }
    },

    async idbPutThumb(key, blob) {
        const db = await this.idb();
        if (!db) return;
        try {
            db.transaction('thumbs', 'readwrite').objectStore('thumbs').put(blob, key);
        } catch (e) { /* cache is best-effort */ }
    },

    // Previews are ~0.5 MB each, so the store is capped: past the limit the
    // oldest entries are evicted.
    async idbPutPreview(key, rec) {
        const db = await this.idb();
        if (!db) return;
        try {
            const tx = db.transaction('previews', 'readwrite');
            const store = tx.objectStore('previews');
            store.put({ blob: rec.blob, w: rec.w, h: rec.h, t: Date.now() }, key);
            const countReq = store.count();
            countReq.onsuccess = () => {
                let excess = countReq.result - this.previewCacheMax();
                if (excess <= 0) return;
                store.index('t').openKeyCursor().onsuccess = (e) => {
                    const cur = e.target.result;
                    if (!cur || excess-- <= 0) return;
                    store.delete(cur.primaryKey);
                    cur.continue();
                };
            };
        } catch (e) { /* cache is best-effort */ }
    },

    // ---- Fullscreen & slideshow ----

    // Full screen is the photo and its pills (the owner's pick F2): the
    // sidebar and the film strip step aside while it lasts, and come back
    // as they were. Ctrl+B and the strip button still bring them in. In
    // jEditor's own look; a slideshow has its own
    syncFullscreen() {
        const full = (!!document.fullscreenElement || document.documentElement.classList.contains('fullscreen'))
            && !document.documentElement.dataset.skin && !document.body.classList.contains('slideshow');
        if (full === !!this._fullAside) return;
        if (full) {
            this._fullAside = { strip: !this._stripOff, rail: typeof Folders !== 'undefined' && Folders.railOpen() };
            if (this._fullAside.strip) this.toggleThumbnailStrip();
            if (this._fullAside.rail) { Folders.aside = true; Folders.render(); }
        } else {
            const was = this._fullAside;
            this._fullAside = null;
            if (was.strip && this._stripOff) this.toggleThumbnailStrip();
            if (typeof Folders !== 'undefined' && Folders.aside) { Folders.aside = false; Folders.render(); }
        }
    },

    toggleFullscreen() {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            document.documentElement.requestFullscreen().catch(() => this.showToast('Fullscreen was blocked'));
        }
    },

    // A slideshow is the photo on black and nothing else (audit A9), with a
    // small glass control that shows when the mouse moves and fades after
    // 2 seconds. Space pauses, the arrows step, Esc or a click stops.
    SLIDE_SPEEDS: [3000, 5000, 10000],

    startSlideshow() {
        this.stopSlideshow();
        this.setView('single');
        if (!this.currentFile) return;
        this._slide = { ms: this._slideMs || this.SLIDE_SPEEDS[0], paused: false, full: !document.fullscreenElement };
        document.body.classList.add('slideshow');
        if (this._slide.full) document.documentElement.requestFullscreen().catch(() => { });
        this.slideControl();
        this.slideTick();
        requestAnimationFrame(() => this.updateImageTransform());
    },

    stopSlideshow() {
        if (this._slideshowTimer) {
            clearTimeout(this._slideshowTimer);
            this._slideshowTimer = null;
        }
        if (!this._slide) return;
        const full = this._slide.full;
        this._slide = null;
        clearTimeout(this._slideHide);
        document.body.classList.remove('slideshow');
        this.elements.currentImage.classList.remove('slide-out');
        const ctl = document.getElementById('slide-ctl');
        if (ctl) ctl.remove();
        document.removeEventListener('mousemove', this._slideMove);
        document.removeEventListener('fullscreenchange', this._slideFull);
        if (full && document.fullscreenElement) document.exitFullscreen().catch(() => { });
        requestAnimationFrame(() => this.updateImageTransform());
    },

    slideTick() {
        clearTimeout(this._slideshowTimer);
        this._slideshowTimer = null;
        if (this._slide && !this._slide.paused) this._slideshowTimer = setTimeout(() => this.slideStep(1), this._slide.ms);
    },

    // The next (or last) photo, through a short fade: out, then in once
    // the next one has drawn. It waits for the next photo itself, decoded
    // at full quality, before the fade begins, however long that takes (a
    // big scan on a network drive): the thumbnail stand-in a photo shows
    // while it loads (loadFile) never comes up in a slideshow, and a photo
    // stays as long as its next one isn't ready. Stepping again meanwhile
    // (the arrows) takes over from a step still waiting.
    async slideStep(dir) {
        if (!this._slide) return;
        const img = this.elements.currentImage;
        clearTimeout(this._slideshowTimer);
        const step = (this._slideStepN = (this._slideStepN || 0) + 1);
        const view = this.viewFiles();
        const at = view.indexOf(this.currentFile);
        const next = view.length > 1 && at !== -1 ? view[(at + (dir < 0 ? -1 : 1) + view.length) % view.length] : null;
        if (next && !(next._decodedEl && next._decodedEl._decoded)) {
            await this.decodeFull(next).catch(() => null);
            if (!this._slide || step !== this._slideStepN) return;
        }
        img.classList.add('slide-out');
        setTimeout(() => {
            if (!this._slide || step !== this._slideStepN) return;
            this.navigate(dir);
            // And the one after it, ready by the time it's due
            const later = this.viewFiles();
            const k = later.indexOf(this.currentFile);
            const after = k !== -1 && later.length > 2 ? later[(k + (dir < 0 ? -1 : 1) + later.length) % later.length] : null;
            if (after && !after.isBusy && !after.pendingRotation) this.decodeFull(after).catch(() => { });
            const back = () => img.classList.remove('slide-out');
            if (img.complete) requestAnimationFrame(back);
            else img.addEventListener('load', back, { once: true });
            setTimeout(back, 700);
            this.slideTick();
        }, 200);
    },

    slidePause() {
        if (!this._slide) return;
        this._slide.paused = !this._slide.paused;
        this.slideTick();
        this.slideSync();
        this.slideReveal();
    },

    slideSpeed() {
        if (!this._slide) return;
        const at = this.SLIDE_SPEEDS.indexOf(this._slide.ms);
        this._slide.ms = this._slideMs = this.SLIDE_SPEEDS[(at + 1) % this.SLIDE_SPEEDS.length];
        this.slideTick();
        this.slideSync();
    },

    slideControl() {
        const svg = (d) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
        const bar = document.createElement('div');
        bar.id = 'slide-ctl';
        bar.className = 'slide-ctl toolbar';
        bar.setAttribute('role', 'toolbar');
        bar.setAttribute('aria-label', 'Slideshow');
        const rows = [
            ['prev', 'Previous (←)', svg('<path d="m15 18-6-6 6-6"/>'), () => this.slideStep(-1)],
            ['pause', 'Pause (Space)', '', () => this.slidePause()],
            ['next', 'Next (→)', svg('<path d="m9 18 6-6-6-6"/>'), () => this.slideStep(1)],
            ['speed', 'Seconds on each photo', '', () => this.slideSpeed()],
            ['close', 'End the slideshow (Esc)', svg('<path d="M18 6 6 18M6 6l12 12"/>'), () => this.stopSlideshow()]
        ];
        for (const [id, title, icon, run] of rows) {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'tb-btn';
            b.dataset.slide = id;
            b.title = title;
            b.setAttribute('aria-label', title.replace(/ \(.*\)$/, ''));
            b.innerHTML = icon;
            b.addEventListener('click', (e) => { e.stopPropagation(); run(); });
            bar.append(b);
            if (id === 'next') bar.insertAdjacentHTML('beforeend', '<span class="tb-sep" aria-hidden="true"></span>');
        }
        this.elements.imageContainer.append(bar);
        this.slideSync();
        this._slideMove = () => this.slideReveal();
        document.addEventListener('mousemove', this._slideMove);
        // Leaving full screen (Esc there is the system's) ends it too
        this._slideFull = () => { if (!document.fullscreenElement && this._slide && this._slide.full) this.stopSlideshow(); };
        document.addEventListener('fullscreenchange', this._slideFull);
    },

    slideSync() {
        const bar = document.getElementById('slide-ctl');
        if (!bar || !this._slide) return;
        const p = bar.querySelector('[data-slide="pause"]');
        p.innerHTML = this._slide.paused
            ? '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z"/></svg>'
            : '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14M16 5v14"/></svg>';
        p.title = this._slide.paused ? 'Play (Space)' : 'Pause (Space)';
        p.setAttribute('aria-label', this._slide.paused ? 'Play' : 'Pause');
        bar.querySelector('[data-slide="speed"]').textContent = `${this._slide.ms / 1000} s`;
        bar.classList.toggle('paused', this._slide.paused);
    },

    // Shown while the mouse moves, gone 2 seconds after it rests (always
    // there while paused)
    slideReveal() {
        const bar = document.getElementById('slide-ctl');
        if (!bar) return;
        bar.classList.add('show');
        clearTimeout(this._slideHide);
        this._slideHide = setTimeout(() => { if (this._slide && !this._slide.paused) bar.classList.remove('show'); }, 2000);
    },

    // ---- Rubber-band selection in the grid ----

    initRubberBand() {
        const grid = this.elements.gridView;
        let band = null, startX = 0, startY = 0, active = false;

        grid.addEventListener('mousedown', (e) => {
            if (e.button !== 0 || e.target !== grid) return; // background only
            active = true;
            startX = e.clientX;
            startY = e.clientY;
            this._bandBase = (e.ctrlKey || e.metaKey) ? new Set(this.selection) : new Set();
            band = document.createElement('div');
            band.className = 'rubber-band';
            document.body.appendChild(band);
            e.preventDefault();
        });

        window.addEventListener('mousemove', (e) => {
            if (!active || !band) return;
            const x1 = Math.min(startX, e.clientX), y1 = Math.min(startY, e.clientY);
            const x2 = Math.max(startX, e.clientX), y2 = Math.max(startY, e.clientY);
            band.style.left = x1 + 'px';
            band.style.top = y1 + 'px';
            band.style.width = (x2 - x1) + 'px';
            band.style.height = (y2 - y1) + 'px';
            if (this._bandRaf) return;
            this._bandRaf = requestAnimationFrame(() => {
                this._bandRaf = null;
                const sel = new Set(this._bandBase);
                for (const el of grid.children) {
                    if (!el._file) continue; // folder tiles
                    const r = el.getBoundingClientRect();
                    if (r.right > x1 && r.left < x2 && r.bottom > y1 && r.top < y2) sel.add(el._file);
                }
                this.selection = sel;
                this.updateSelectionUI();
            });
        });

        window.addEventListener('mouseup', () => {
            if (!active) return;
            active = false;
            if (band) { band.remove(); band = null; }
        });
    },

    // ---- Export copies ----

    // Copies of `files` (edits in them, RAWs and HEICs as JPEGs). From the Export
    // window (export.js): `maxEdge` (0: full size) and `dir`, the folder
    // they go into, called `where`; the `quality` (%) of a JPEG, WebP, AVIF
    // or JPEG XL written; `meta` ('all', 'nogps': without the location,
    // 'none'); `colour` ('keep', or 'srgb': made sRGB, without a profile);
    // `pattern` (what they're called, in pieces: exportName; their own
    // names when it's '{name}' or not given), with `project` for its
    // {project}; `clash` (a name already there: 'replace' it, 'skip' the
    // photo, keep 'both', the copy numbered, or 'ask': askExisting, whose
    // Cancel stops the export there). Else asked here, into
    // "jEditor Export" in the project
    async exportCopies(files, { maxEdge = null, dir = null, where = '"jEditor Export"', format = 'same', quality = 95, meta = 'all', colour = 'keep', pattern = null, project = '', clash = 'replace' } = {}) {
        const list = files.filter(Boolean);
        if (!list.length) return;
        if (!this.dirHandle) {
            this.showToast('Export requires opening a folder');
            return;
        }
        const n = list.length;
        if (maxEdge === null) {
            const input = await UI.prompt({
                title: n === 1 ? 'Export a copy' : `Export ${n.toLocaleString()} copies`,
                message: 'Copies go to a "jEditor Export" folder inside this one. The originals aren\'t changed.' +
                    (list.some(f => f._edit) ? '\n\nEdited photos are exported with their edits.' : ''),
                input: { label: 'Longest side in pixels (leave empty for full size)', placeholder: 'Full size', inputMode: 'numeric' },
                ok: 'Export'
            });
            if (input === null) return;
            maxEdge = parseInt(input, 10) || 0;
        }

        try {
            dir = dir || await this.dirHandle.getDirectoryHandle('jEditor Export', { create: true });
            this.beginTask('export', `Exporting 0/${list.length}`);
            let done = 0, failed = 0, skipped = 0, stopped = false;
            const exported = [];
            const place = { dir, where, written: new Set(), rule: { clash } };
            for (const [i, f] of list.entries()) {
                try {
                    const copy = await this.exportMake(f, { i, total: list.length, maxEdge, format, quality, meta, colour, pattern, project });
                    const name = await this.exportPlace(place, copy.name, list.length - i - 1);
                    if (name === false) { skipped++; continue; }
                    if (name === null) { stopped = true; break; }
                    await this.exportWrite(dir, name, copy.out);
                    done++;
                    // Exported (with its edit as it is: no longer unsaved)
                    exported.push(f);
                } catch (e) {
                    failed++;
                    console.error('Export failed:', f.name, e);
                }
                this.updateTask('export', `Exporting ${done + failed + skipped}/${list.length}`);
            }
            this.endTask('export');
            if (exported.length) Unsaved.exported(exported, where);
            const left = skipped ? `, ${skipped} skipped (already there)` : '';
            const rest = list.length - done - failed - skipped;
            this.showToast(
                stopped ? (done ? `Export stopped: ${done} exported to ${where}, ${rest} not` : 'Export canceled: nothing was exported')
                    : failed ? `Exported ${done}, ${failed} failed${left}` : `Exported ${done} to ${where}${left}`
            , 4000, null, null, failed || stopped ? {} : { type: 'success' });
            return { done, failed, skipped, stopped };
        } catch (e) {
            this.endTask('export');
            this.showToast('Export failed: ' + e.message);
        }
    },

    // One photo's copy, made as Export's choices say → { out (a blob), name }
    async exportMake(f, { i = 0, total = 1, maxEdge = 0, format = 'same', quality = 95, meta = 'all', colour = 'keep', pattern = null, project = '' } = {}) {
        // A RAW: from its own JPEG, written as a JPEG (or the
        // format chosen). A HEIC: decoded (a PNG, or a JPEG when
        // edited), written as a JPEG (or the format chosen), with
        // the HEIC's EXIF
        const heif = Codec.isHeif(f.name);
        const raw = Raw.is(f.name) || heif;
        const file = raw ? await this.readImage(f) : await f.handle.getFile();
        let out = f._edit ? await this.renderEdited(f, file) : file;
        const from = heif ? (out.type === 'image/jpeg' ? 'jpeg' : 'png') : raw ? 'jpeg' : this.formatOf(f.name);
        const to = format === 'same' ? (heif ? 'jpeg' : from) : format;
        // As it is, unless its metadata or colour has to change
        // and can't be in place
        let again = maxEdge > 0 || to !== from || meta === 'none';
        if (!again && (meta === 'nogps' || colour === 'srgb')) {
            const bytes = new Uint8Array(await out.arrayBuffer());
            if (colour === 'srgb' && ImageMeta.hasProfile(bytes)) again = true;
            else if (meta === 'nogps') {
                const clean = ImageMeta.withoutLocation(bytes);
                if (clean) out = new Blob([clean], { type: out.type });
                else again = true;
            }
        }
        // Smaller, another format, or its metadata or colour: drawn again and written as that
        let bmp = null, scale = 1;
        if (again) {
            // (a JPEG XL or TIFF, as written or edited, decoded by the codecs).
            // Its colour as it is when its profile goes with it, else made sRGB
            const original = new Uint8Array(await (heif ? await f.handle.getFile() : file).arrayBuffer());
            const carries = colour === 'keep' && meta !== 'none' && !raw && to === from && (to === 'jpeg' || to === 'png')
                && ImageMeta.canCarryProfile(to === 'png' ? 'image/png' : 'image/jpeg', original) && ImageMeta.hasProfile(original);
            const coded = Codec.decoded('x.' + (f._edit ? Codec.of(f.name) || from : from));
            const src = coded ? await Codec.showable(out instanceof File ? out : new File([out], f.name)) : out;
            bmp = await createImageBitmap(src, carries ? { colorSpaceConversion: 'none' } : undefined);
            if (maxEdge > 0) scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
            const canvas = document.createElement('canvas');
            canvas.width = Math.round(bmp.width * scale);
            canvas.height = Math.round(bmp.height * scale);
            canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
            out = await this.encodeAs(canvas, to === 'gif' ? 'jpeg' : to, original, { quality, meta, colour });
            canvas.width = canvas.height = 0;
            bmp.close();
        }
        if (!out) throw new Error('encode failed');
        const ext = to === 'gif' && again ? 'jpg' : to === from && !raw ? null : Codec.ext(to === 'gif' ? 'jpeg' : to);
        const own = raw && to === 'jpeg' ? Raw.jpegName(f.name)
            : !ext ? f.name : f.name.replace(/\.[^.]+$/, '') + '.' + ext;
        return { out, name: this.exportName(pattern, { own, i, total, project, date: file.lastModified }) };
    },

    // What a copy's called in a folder it goes into: `place` { dir, where,
    // written (names this export has used there, lower case), rule: { clash } }.
    // A name already there is skipped (false), kept beside it ("name
    // (2).jpg"), written over, or asked about (null: the export stops). Two
    // of one export's own never share a name
    async exportPlace(place, name, rest) {
        const { dir, where, written, rule } = place;
        const there = (n) => written.has(n.toLowerCase()) ? true : dir.getFileHandle(n).then(() => true, () => false);
        if (rule.clash === 'skip' && await there(name)) return false;
        // (asked about one that was there before this export; "for all" answers the rest)
        let both = rule.clash === 'both';
        if (rule.clash === 'ask' && !written.has(name.toLowerCase()) && await there(name)) {
            const a = await this.askExisting(name, where, rest);
            if (!a) return null;
            both = a.answer === 'both';
            if (a.all) rule.clash = a.answer;
        }
        if (both || written.has(name.toLowerCase())) {
            const stem = name.replace(/\.[^.]+$/, ''), ext = (name.match(/\.[^.]+$/) || [''])[0];
            for (let k = 2; await there(name) && k < 10000; k++) name = `${stem} (${k})${ext}`;
        }
        written.add(name.toLowerCase());
        return name;
    },

    async exportWrite(dir, name, out) {
        const h = await dir.getFileHandle(name, { create: true });
        const w = await h.createWritable();
        await w.write(out);
        await w.close();
    },

    // A copy's name is already in the folder: replace it, keep both (the
    // copy numbered), or cancel, as the system's own file copy asks. With
    // more photos to come (`rest`), the answer can be for all of them.
    // { answer: 'replace' | 'both', all }, or null (cancel: the export stops)
    async askExisting(name, where, rest) {
        const a = await UI.choose({
            title: `“${name}” is already there`,
            message: `${where} already has a file with this name.`,
            ok: 'Keep both', alt: 'Replace',
            check: rest > 0 ? { label: 'Do this for all', note: 'Any other names that are already there', value: false } : null
        });
        if (!a) return null;
        const answer = (a.answer || a) === 'alt' ? 'replace' : 'both';
        return { answer, all: !!a.checked };
    },

    // What a copy is called: `pattern` with its pieces filled in, and the
    // extension of `own` (the photo's name as the copy would have it).
    // {name} its own name, {project} the project's, {date} the file's
    // date (2026-11-14), {n} its number in the export (001…). No pattern,
    // or only {name}: its own name as it is
    exportName(pattern, { own, i = 0, total = 1, project = '', date = 0 }) {
        if (!pattern || pattern.trim() === '{name}') return own;
        const stem = own.replace(/\.[^.]+$/, ''), ext = (own.match(/\.[^.]+$/) || [''])[0].toLowerCase();
        const d = new Date(date || Date.now());
        const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const digits = Math.max(3, String(total).length);
        const filled = pattern.replace(/\{(name|project|date|n)\}/g, (m, k) =>
            k === 'name' ? stem : k === 'project' ? project : k === 'date' ? day : String(i + 1).padStart(digits, '0'));
        // (never a path, nor a name the system refuses)
        const clean = filled.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 180);
        return (clean || stem) + ext;
    },

    // What a photo's file is, by its name: 'jpeg', 'png', 'webp', 'gif',
    // 'avif', 'jxl' or 'tiff'
    formatOf(name) {
        return /\.gif$/i.test(name || '') ? 'gif' : Codec.formatOf(name) || 'jpeg';
    },

    // A canvas written as a format, with the metadata of `original` (its
    // file's bytes) that's still true → Blob. AVIF and JPEG XL by the codecs
    // Export's choices (exportCopies): `quality` (%), `meta` ('all',
    // 'nogps', 'none') and `colour` ('srgb': no profile goes with it)
    async encodeAs(canvas, to, original, { quality = 95, meta = 'all', colour = 'keep' } = {}) {
        const w = canvas.width, h = canvas.height;
        const blobOf = (type, q) => new Promise(r => canvas.toBlob(r, type, q));
        let tiff = meta === 'none' ? null : ImageMeta.exifOf(original);
        if (tiff && meta === 'nogps') { tiff = new Uint8Array(tiff); ImageMeta.zeroGps(tiff, 0, tiff.length); }
        if (to === 'avif' || to === 'jxl' || to === 'tiff') return Codec.file(await blobOf('image/png'), to, to === 'tiff' ? Codec.FORMATS[to].quality : quality, tiff);
        const type = { png: 'image/png', webp: 'image/webp' }[to] || 'image/jpeg';
        const blob = await blobOf(type, type === 'image/png' ? undefined : Math.max(0.1, Math.min(1, quality / 100)));
        if (!blob) return null;
        if (meta === 'none') return blob;
        if (to === 'webp') return new Blob([Codec.withExif(new Uint8Array(await blob.arrayBuffer()), 'webp', tiff, w, h)], { type });
        // From the same kind of file: its metadata as Write edits to file copies it
        const kind = ImageMeta.jpegSegments(original, { partial: true }) ? 'jpeg' : ImageMeta.pngChunks(original, { partial: true }) ? 'png' : null;
        if (kind === (type === 'image/png' ? 'png' : 'jpeg')) {
            const moved = await ImageMeta.transplant(original, blob, type, w, h);
            if (meta === 'all' && colour === 'keep') return moved;
            let bytes = new Uint8Array(await moved.arrayBuffer());
            if (meta === 'nogps') bytes = ImageMeta.withoutLocation(bytes) || bytes;
            if (colour === 'srgb') bytes = ImageMeta.withoutProfile(bytes);
            return new Blob([bytes], { type });
        }
        // A JPEG or PNG from another format: its EXIF goes in
        if (tiff) return new Blob([Codec.withExif(new Uint8Array(await blob.arrayBuffer()), to === 'png' ? 'png' : 'jpeg', tiff, w, h)], { type });
        return blob;
    },

    // A photo with its edit not saved yet (edits.js), at full size, as
    // saving it would write it
    async renderEdited(f, data) {
        const edit = f._edit;
        const original = new Uint8Array(await data.arrayBuffer());
        const n = edit.n, eq = (a, b) => Math.abs(a - b) < 1e-6;
        const turnOnly = !edit.adj && !edit.paint && !edit.angle && eq(n.x0, -0.5) && eq(n.y0, -0.5) && eq(n.x1, 0.5) && eq(n.y1, 0.5);
        if (turnOnly && /\.jpe?g$/i.test(f.name)) {
            try {
                const b = this.rotateJpegLossless(original.buffer, edit.q * 90, edit.m ? (o) => this.flipOrientation(o, 'h', edit.q * 90) : null);
                if (b) return b;
            } catch (e) { /* re-encode */ }
        }
        const coded = Codec.of(f.name);
        const { type, quality } = coded ? { type: 'image/png' } : this.getSaveFormat(f.name);
        const canvas = await CropEditor.renderSnapshot(coded ? await this.readImage(f) : data, edit, type, original);
        if (!canvas) return data;
        const w = canvas.width, h = canvas.height;
        const blob = await new Promise(r => canvas.toBlob(r, type, quality));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('encoding failed');
        // AVIF and JPEG XL: written by the codecs, in their own format, with their EXIF
        if (coded) return Codec.file(blob, coded, Codec.FORMATS[coded].quality, ImageMeta.exifOf(new Uint8Array(await (await f.handle.getFile()).arrayBuffer())));
        // A HEIC (decoded already: never written): a JPEG, with the HEIC's EXIF
        if (Codec.isHeif(f.name)) {
            const exif = ImageMeta.exifOf(new Uint8Array(await (await f.handle.getFile()).arrayBuffer()));
            return new Blob([Codec.withExif(new Uint8Array(await blob.arrayBuffer()), 'jpeg', exif, w, h)], { type });
        }
        return ImageMeta.transplant(original, blob, type, w, h);
    },

    // A photo just scanned or shot: open it large once jEditor has it (in
    // another folder than the one showing: that folder). Not while you're
    // cropping, renaming or in a dialog.
    async showWhenIn(rel) {
        const token = (this._showToken = (this._showToken || 0) + 1);
        for (let i = 0; i < 40; i++) {
            if (token !== this._showToken) return; // a newer one came
            const f = this.files.find(x => (x.relPath || x.name) === rel);
            if (f) {
                if (this.cropState.active || UI.isOpen() || Renamer.isOpen) return;
                if (!Folders.inView(f) && Folders.scope !== null && Folders.scope !== undefined) Folders.setScope(Folders.dirOf(f));
                this.openSingle(f);
                return;
            }
            await new Promise(r => setTimeout(r, 150));
        }
    },

    // ---- Context menu ----

    initContextMenu() {
        document.addEventListener('contextmenu', (e) => {
            // Crop, Adjust and Paint: a menu where the photo is, as the pro
            // tools have it (audit A3). Each row runs what its key runs, and
            // shows the key
            if (this.cropState.active && !e.defaultPrevented) {
                const items = this.editStageItems(e.target);
                if (items) {
                    e.preventDefault();
                    this.openContextMenu(items, e.clientX, e.clientY);
                    return;
                }
            }
            if (this.cropState.active || Dupes.isOpen) { e.preventDefault(); return; }
            if (this.elements.mainInterface.classList.contains('hidden')) return;
            const folder = this.dirHandle && e.target.closest && e.target.closest('[data-folder-path]');
            if (folder) {
                e.preventDefault();
                this.openContextMenu(Folders.contextItems(folder.dataset.folderPath), e.clientX, e.clientY);
                return;
            }
            const tile = e.target.closest && e.target.closest('.grid-item');
            const inSingle = this.viewMode === 'single' && e.target.closest && e.target.closest('#image-container');
            const inGridBg = this.viewMode === 'grid' && e.target === this.elements.gridView;
            if (!tile && !inSingle && !inGridBg) return;
            e.preventDefault();
            this.openContextMenu(this.buildContextItems(tile, inSingle), e.clientX, e.clientY);
        });
        // A click off the menu closes it, but not the click (or the end of
        // the press) that opened it: whatever opened it, on a press (the sort
        // pill), a click (⋯, a menu's name) or a tap. openContextMenu notes
        // the press and the click it came in on
        this._press = 0;
        window.addEventListener('pointerdown', () => { this._press++; }, true);
        window.addEventListener('click', (e) => { this._click = e; }, true);
        window.addEventListener('click', (e) => {
            const menu = document.getElementById('context-menu');
            if (menu && (menu._click === e || (e.detail > 0 && menu._press === this._press))) return;
            this.closeContextMenu();
        });
        // A press anywhere off the menu closes it, even where the press is
        // stopped or never makes a click (a canvas, a right-click elsewhere).
        // The name of the menu that's open (the menu bar's, a theme's) is
        // left to its own click, so it can toggle its menu shut. On a photo
        // being cropped, adjusted or painted, the press only closes the
        // menu, as on a Mac: it paints no dot and moves no pin
        const off = (e) => {
            if (!document.getElementById('context-menu')) return;
            const t = e.target && e.target.closest ? e.target : null;
            if (t && t.closest('#context-menu, .ctx-fly')) return;
            if (e.type === 'pointerdown' && e.button === 0 && t && t.closest('[aria-haspopup][aria-expanded="true"], .th-menu.open')) return;
            this.closeContextMenu();
            if (e.type === 'pointerdown' && t && t.closest('.crop-stage, #adj-stage, #paint-stage')) {
                e.preventDefault();
                e.stopPropagation();
            }
        };
        window.addEventListener('pointerdown', off, true);
        window.addEventListener('contextmenu', off, true);
        window.addEventListener('blur', () => this.closeContextMenu());
        window.addEventListener('scroll', () => this.closeContextMenu(), true);
        // A resize closes it, as the window's own menus do, but not one that
        // comes just as it opens: the window settling (its size restored or
        // maximised after jEditor starts, the Mac's toolbar coming or going)
        // closed Home's Settings menu as it opened, so a click on it seemed
        // to do nothing (the owner, beta 173: "sometimes won't click")
        window.addEventListener('resize', () => {
            const menu = document.getElementById('context-menu');
            if (menu && performance.now() - menu._openedAt < 600) return;
            this.closeContextMenu();
        });
    },

    // The right-click menu on Crop's, Adjust's or Paint's photo, or null
    editStageItems(target) {
        const at = (sel) => target && target.closest && target.closest(sel);
        const h = this.keyHandlers();
        const run = (id) => () => { if (this.actionOn(id) && h[id]) h[id](); };
        const row = (label, id, danger = false) => (this.actionOn(id) ? [[label, run(id), danger, undefined, id]] : []);
        const tool = this.cropState.tool;
        if (tool !== 'adjust' && tool !== 'paint' && at('.crop-stage') && typeof CropEditor !== 'undefined' && CropEditor.ready) {
            return [
                ['Turn and flip', [...row('Rotate left', 'crop.rotateLeft'), ...row('Rotate right', 'crop.rotateRight'), ...row('Rotate 180°', 'crop.rotate180'),
                    ['—'], ...row('Flip left to right', 'crop.flipH'), ...row('Flip upside down', 'crop.flipV')]],
                ...row('Next aspect ratio', 'crop.aspect'),
                ...row('Swap portrait and landscape', 'crop.swap'),
                ...row('Straighten back to 0°', 'crop.angleZero'),
                ...row('Auto', 'crop.auto'),
                ['—'],
                ...row('Reset', 'crop.reset'),
                ['—'],
                ...row('Done', 'crop.save'),
                ...row('Done, then the next photo', 'crop.saveNext'),
                ...row('Cancel', 'crop.cancel')
            ];
        }
        if (tool === 'adjust' && at('#adj-stage') && typeof Adjust !== 'undefined' && Adjust.ready) {
            return [
                ...row('Before and after', 'adjust.before'),
                ['—'],
                ...row('Auto', 'adjust.auto'),
                ...row('Auto color', 'adjust.autoColor'),
                ...row('White balance: click something gray', 'adjust.whiteBalance'),
                ['—'],
                ...row('Copy adjustments', 'adjust.copy'),
                ...row('Paste adjustments', 'adjust.paste'),
                ['—'],
                ...row('Fit', 'adjust.zoomFit'),
                ...row('100%', 'adjust.zoom100'),
                ['—'],
                ...row('Reset all', 'adjust.reset', true)
            ];
        }
        if (tool === 'paint' && at('#paint-stage') && typeof PaintEditor !== 'undefined' && PaintEditor.ready) {
            const ed = PaintEditor;
            return [
                ...row('Copy', 'paint.copy'),
                ...row('Copy merged', 'paint.copyMerged'),
                ...row('Paste', 'paint.paste'),
                ...row('Paste in place', 'paint.pasteInPlace'),
                ['—'],
                ...row('Select all', 'paint.selectAll'),
                ...row('Select nothing', 'paint.deselect'),
                ...row('Invert the selection', 'paint.invert'),
                ...row('Delete what\'s selected', 'paint.clear'),
                ['—'],
                ...row('Free transform', 'paint.transform'),
                ...(typeof ed.layerItems === 'function' && ed.layers && ed.layers[ed.cur] ? [['The layer', ed.layerItems(ed.cur)]] : []),
                ...row('New layer', 'paint.newLayer')
            ];
        }
        return null;
    },

    buildContextItems(tile, inSingle) {
        const items = this.contextItemsFor(tile, inSingle);
        return this.library ? this.withoutFileChanges(items) : items;
    },

    // The Photos library's photos are moved, renamed, converted and deleted
    // in Photos: those go from its menus (and a separator left doubled)
    // Turn and flip, in a photo's right-click menu: one row, its six
    // commands in a menu beside it, each with its key
    turnItems(file) {
        return [
            ['Rotate left', () => this.rotateImage(file, -90), false, undefined, 'edit.rotateLeft'],
            ['Rotate right', () => this.rotateImage(file, 90), false, undefined, 'edit.rotateRight'],
            ['Rotate 180°', () => this.rotateImage(file, 180), false, undefined, 'edit.rotate180'],
            ['—'],
            ['Flip left to right', () => this.flipFiles([file], 'h'), false, undefined, 'edit.flipH'],
            ['Flip upside down', () => this.flipFiles([file], 'v'), false, undefined, 'edit.flipV'],
            ['—'],
            ['Turn upright', () => this.turnUpright([file]), false, undefined, 'edit.upright']
        ];
    },

    withoutFileChanges(items) {
        const changes = /^(Move |Copy (\S+ )?to…|Rename|Convert|Delete|New folder|New blank image|Paste image|Clean up folder)/;
        const out = [];
        for (const it of items) {
            if (typeof it[0] === 'string' && changes.test(it[0])) continue;
            if (it[0] === '—' && (!out.length || out[out.length - 1][0] === '—')) continue;
            out.push(it);
        }
        while (out.length && out[out.length - 1][0] === '—') out.pop();
        return out;
    },

    contextItemsFor(tile, inSingle) {
        if (tile) {
            const file = tile._file;
            if (!this.selection.has(file)) {
                this.setCurrent(file);
                this.selection = new Set([file]);
                this.updateSelectionUI();
            }
            const sel = [...this.selection];
            if (sel.length > 1) {
                const n = sel.length.toLocaleString();
                return [
                    ['flags', sel],
                    ['—'],
                    [`Rotate ${n} left`, () => this.rotateBulk(-90), false, undefined, 'edit.rotateLeft'],
                    [`Rotate ${n} right`, () => this.rotateBulk(90), false, undefined, 'edit.rotateRight'],
                    [`Rotate ${n} 180°`, () => this.rotateBulk(180), false, undefined, 'edit.rotate180'],
                    [`Flip ${n} left to right`, () => this.flipFiles(sel, 'h'), false, undefined, 'edit.flipH'],
                    [`Flip ${n} upside down`, () => this.flipFiles(sel, 'v'), false, undefined, 'edit.flipV'],
                    ...(this.autoCropOn() ? [[`Auto crop ${n}`, () => this.batchAutoCrop(sel), false, undefined, 'edit.autoCrop']] : []),
                    ...(this.getLastCrop() ? [[`Crop ${n} like the last crop`, () => this.cropLike(sel), false, undefined, 'edit.cropLike']] : []),
                    [`Turn ${n} upright`, () => this.turnUpright(sel), false, undefined, 'edit.upright'],
                    ...(Adjust.clipboard() ? [[`Paste adjustments onto ${n}`, () => this.pasteAdjust(sel), false, undefined, 'edit.pasteAdjust']] : []),
                    [`Sync adjustments from ${file.name}…`, () => this.syncAdjust(file, sel), false, undefined, 'edit.syncAdjust'],
                    ...(sel.some(f => f._edit) ? [
                        [`Write edits to file${sel.filter(f => f._edit).length === 1 ? '' : 's'} (${sel.filter(f => f._edit).length.toLocaleString()})`, () => this.saveOverOriginal(sel), false, undefined, 'edit.saveOver'],
                        [`Discard edits on ${sel.filter(f => f._edit).length.toLocaleString()}`, () => Edits.discard(sel)]] : []),
                    ['—'],
                    [`Move ${n} to…`, () => Folders.openPicker(sel, 'move'), false, undefined, 'edit.moveTo'],
                    [`Copy ${n} to…`, () => Folders.openPicker(sel, 'copy'), false, undefined, 'edit.copyTo'],
                    [`Rename ${n}…`, () => this.batchRename(sel), false, undefined, 'edit.rename'],
                    [`Export ${n}…`, () => Export.open({ files: sel })],
                    [`Convert ${n}…`, () => Convert.open({ files: sel })],
                    ...(this.canAddToPhotos() ? [[`Add ${n} to Photos library`, () => this.addToPhotos(sel)]] : []),
                    ['—'],
                    [`Delete ${n}`, () => this.moveToTrash(sel), true, undefined, 'edit.trash']
                ];
            }
            return [
                ['flags', [file]],
                ['—'],
                ['Open', () => this.openSingle(file), false, undefined, 'view.open'],
                ['—'],
                ['Turn and flip', this.turnItems(file)],
                ['Crop and straighten', () => { this.openSingle(file); this.enterCrop(); }, false, undefined, 'edit.crop'],
                ...(this.getLastCrop() ? [['Crop like the last crop', () => this.cropLike([file]), false, undefined, 'edit.cropLike']] : []),
                ['Adjust…', () => this.enterAdjust(file), false, undefined, 'edit.adjust'],
                ['Restore color', () => this.restoreColour([file])],
                ...(file._edit && file._edit.adj ? [['Copy adjustments', () => this.copyAdjust(file), false, undefined, 'edit.copyAdjust']] : []),
                ...(Adjust.clipboard() ? [['Paste adjustments', () => this.pasteAdjust([file]), false, undefined, 'edit.pasteAdjust']] : []),
                ['Paint…', () => this.enterPaint(file), false, undefined, 'edit.paint'],
                ...(file._edit ? [['Write edits to file', () => this.saveOverOriginal([file]), false, undefined, 'edit.saveOver'], ['Discard edit', () => Edits.discard([file])]] : []),
                ['—'],
                ['Move to…', () => Folders.openPicker([file], 'move'), false, undefined, 'edit.moveTo'],
                ['Copy to…', () => Folders.openPicker([file], 'copy'), false, undefined, 'edit.copyTo'],
                ['Copy image', () => this.copyImage(file), false, undefined, 'edit.copyImage'],
                ['Rename…', () => this.promptRename(file), false, undefined, 'edit.rename'],
                ['Info', () => { this.toggleInfoPanel(true, { file }); }, false, undefined, 'view.info'],
                ['Export…', () => Export.open({ files: [file] })],
                ['Convert…', () => Convert.open({ files: [file] })],
                ...(this.canAddToPhotos() ? [['Add to Photos library', () => this.addToPhotos([file])]] : []),
                ['—'],
                ['Delete', () => this.moveToTrash([file]), true, undefined, 'edit.trash']
            ];
        }
        if (inSingle) {
            const file = this.currentFile;
            return [
                ['flags', [file]],
                ['—'],
                ['Turn and flip', this.turnItems(file)],
                ['Crop and straighten', () => this.enterCrop(), false, undefined, 'edit.crop'],
                ['Adjust…', () => this.enterAdjust(), false, undefined, 'edit.adjust'],
                ...(file ? [['Restore color', () => this.restoreColour([file])]] : []),
                ...(file && file._edit && file._edit.adj ? [['Copy adjustments', () => this.copyAdjust(file), false, undefined, 'edit.copyAdjust']] : []),
                ...(Adjust.clipboard() ? [['Paste adjustments', () => this.pasteAdjust([file]), false, undefined, 'edit.pasteAdjust']] : []),
                ['Paint…', () => this.enterPaint(), false, undefined, 'edit.paint'],
                ...(file && file._edit ? [['Write edits to file', () => this.saveOverOriginal([file]), false, undefined, 'edit.saveOver'], ['Discard edit', () => Edits.discard([file])]] : []),
                ['—'],
                ['Move to…', () => Folders.openPicker([file], 'move'), false, undefined, 'edit.moveTo'],
                ['Copy to…', () => Folders.openPicker([file], 'copy'), false, undefined, 'edit.copyTo'],
                ['Copy image', () => this.copyImage(file), false, undefined, 'edit.copyImage'],
                ['Rename…', () => this.promptRename(file), false, undefined, 'edit.rename'],
                ['Info', () => this.toggleInfoPanel(true), false, undefined, 'view.info'],
                ['Export…', () => Export.open({ files: [file] })],
                ['Convert…', () => Convert.open({ files: [file] })],
                ...(this.canAddToPhotos() ? [['Add to Photos library', () => this.addToPhotos([file])]] : []),
                ['—'],
                ['Full screen', () => this.toggleFullscreen(), false, undefined, 'view.fullscreen'],
                ['Start slideshow', () => this.startSlideshow(), false, undefined, 'view.slideshow'],
                ['—'],
                ['Delete', () => this.moveToTrash([file]), true, undefined, 'edit.trash']
            ];
        }
        return [
            ['Select all', () => { this.selection = new Set(this.viewFiles()); this.updateSelectionUI(); }, false, undefined, 'edit.selectAll'],
            ['Clear selection', () => this.clearSelection()],
            ['—'],
            ...(this.dirHandle ? [['New folder…', () => Folders.newFolder(), false, undefined, 'folders.new']] : []),
            ...(Blank.can() ? [['New blank image…', () => Blank.open()]] : []),
            ...(Blank.can() && navigator.clipboard && navigator.clipboard.read ? [['Paste image', () => this.pasteFromMenu(), false, undefined, 'edit.pasteImage']] : []),
            ['Rename all…', () => this.openRename([])],
            ['Search…', () => Flags.focusSearch(), false, undefined, 'app.search'],
            [Folders.scope === null ? 'Project info' : 'Folder info', () => this.toggleInfoPanel(true, { folder: Folders.scope })],
            ...(this.files.some(f => Flags.has(f, 'rescan'))
                ? [['Copy rescan list', () => Flags.copyList(this.files.filter(f => Flags.has(f, 'rescan')), 'rescan')]] : []),
            ['Find duplicates… (WIP)', () => this.openDupes(), false, undefined, 'app.dupes'],
            ['Start slideshow', () => this.startSlideshow(), false, undefined, 'view.slideshow'],
            ['Full screen', () => this.toggleFullscreen(), false, undefined, 'view.fullscreen'],
            ['—'],
            // How this project saves edits (edits.js: its own choice; first-open.js asks once)
            ...Edits.menuItems(),
            ...(this.dirHandle && !this.readOnlyMode && Edits.count() ? [
                [`Write edits to file${Edits.count() === 1 ? '' : 's'} (${Edits.count().toLocaleString()} edited)`, () => this.saveOverOriginal(Edits.edited())]
            ] : []),
            ...(this.canAddToPhotos() && this.files.length ? [['Add all to Photos library', () => this.addToPhotos(this.viewFiles())]] : []),
            ['Clean up folder…', () => this.cleanUpFolder()]
        ];
    },

    // ---- Into the Mac's Photos library (photosAdd; bridge.js: photosAdd) ----

    // A folder project's photos can go into the library (not the library's own)
    canAddToPhotos() {
        return Host.has('photosAdd') && !!this.dirHandle && !this.library && !this.readOnlyMode;
    },

    // Photos as they are on disk into the library, in an album named after
    // the project (a scan order: an album per order). Their metadata goes
    // with them. Kept edits are saved first, so Photos gets the photo as it
    // looks here.
    async addToPhotos(files) {
        files = (files || []).filter(Boolean);
        if (!files.length || !this.canAddToPhotos()) return 0;
        const native = Host.get();
        const kept = files.filter(f => f._edit);
        if (kept.length) {
            const n = kept.length;
            this.showToast(`${n === files.length ? (n === 1 ? 'It has' : 'They have') : `${n.toLocaleString()} of them have`} edits kept in jEditor: Write edits to file first, so Photos gets them`, 5000);
            return 0;
        }
        let access = await native.photosAccess().catch(() => 'denied');
        if (access === 'ask') access = await native.photosAccess(true).catch(() => 'denied');
        if (access !== 'granted' && access !== 'limited') {
            this.showToast('jEditor isn\'t allowed to add to the Photos library: allow it in System Settings → Privacy & Security → Photos', 6000);
            return 0;
        }
        const base = await FolderCache.orderPath(this).catch(() => null);
        if (!base) {
            this.showToast('jEditor can\'t tell where these photos are on this Mac, so they can\'t go into Photos', 5000);
            return 0;
        }
        const album = this.dirHandle.name;
        const key = 'to-photos';
        const n = files.length;
        this.beginTask(key, `Adding ${n.toLocaleString()} photo${n === 1 ? '' : 's'} to Photos…`);
        try {
            const r = await native.photosAdd(files.map(f => base.replace(/\/+$/, '') + '/' + (f.relPath || f.name)), album);
            const added = (r && r.added) || 0;
            const where = r && r.album ? ` (the album “${r.album.name}”)` : '';
            this.showToast(`Added ${added.toLocaleString()} photo${added === 1 ? '' : 's'} to the Photos library${where}`, 4000);
            if (typeof Places !== 'undefined') Places.libraryList = null; // its albums and counts, again when next opened out
            return added;
        } catch (e) {
            this.showToast('Adding to Photos failed: ' + e.message, 5000);
            return 0;
        } finally {
            this.endTask(key);
        }
    },

    // Restore colour (develop.js: restoreAuto), one photo or many: each is
    // looked at on its own, from a small copy as it is, or with roll, the
    // photos are taken as faded together (restoreRoll: what they share, so
    // a frame with no black or a strong colour of its own comes out as the
    // others do). Kept as an Adjust setting (editable there, its strength
    // too). One undo step.
    async restoreColour(files, { roll = false } = {}) {
        files = files.filter(f => f && !/\.gif$/i.test(f.name));
        if (!files.length) return;
        if (files.length > 1 && !Edits.canKeep()) {
            this.showToast('Restoring several photos needs a folder opened with Open folder', 3000);
            return;
        }
        if (this.editsSaving && this.editsSaving()) return;
        const one = files.length === 1;
        if (one && !Edits.canKeep()) { this.enterAdjust(files[0]).then(() => Adjust.restore && Adjust.restore()); return; }
        const read = [];
        for (const f of files) {
            try { read.push({ f, px: await this.restoreSample(f) }); } catch (e) { /* not readable: left as it is */ }
        }
        if (!read.length) { this.showToast('Couldn\'t read those photos to restore them', 3000, null, null, { type: 'error' }); return; }
        const shared = roll ? Develop.restoreRoll(read.map(r => r.px)) : null;
        const items = read.map(({ f, px }) => {
            const now = (f._edit && f._edit.adj) || null;
            return { file: f, edit: Edits.withAdj(f._edit || null, Develop.restoreAuto(px, now, 100, 'auto', shared), f._edit || null) };
        });
        Edits.set(items, 'restore color');
        const kind = shared && Develop.RESTORE_TYPES[shared.type];
        const msg = one ? `Color restored: ${files[0].name}`
            : shared ? `Color restored on ${items.length.toLocaleString()} photos as one roll` + (shared.type === 'keep' ? '' : ` (${kind.name.toLowerCase()})`)
            : `Color restored on ${items.length.toLocaleString()} photos`;
        this.showToast(msg, 4000, null, one ? { label: 'Adjust it…', run: () => this.enterAdjust(files[0]) } : null, { kind: 'adjust' });
    },

    // A small copy of the photo as it is, before any edit (Adjust's sample size)
    async restoreSample(f) {
        const src = await this.getDisplaySource(f, { raw: true });
        const bmp = await createImageBitmap(src.blob || await (await fetch(src.url)).blob());
        const edge = (typeof Adjust !== 'undefined' && Adjust.SAMPLE) || 320;
        const s = Math.min(1, edge / Math.max(bmp.width, bmp.height));
        const w = Math.max(1, Math.round(bmp.width * s)), h = Math.max(1, Math.round(bmp.height * s));
        const c = new OffscreenCanvas(w, h);
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(bmp, 0, 0, w, h);
        if (bmp.close) bmp.close();
        return g.getImageData(0, 0, w, h).data;
    },

    // The selection bar's ⋯ menu: what doesn't earn a place on the bar
    selectionMoreItems() {
        const sel = [...this.selection];
        const n = sel.length.toLocaleString();
        // jEditor's own look: the pill has Rotate, Move to, Export and
        // Delete as icons; Rename and Sync are here instead
        const own = !document.documentElement.dataset.skin;
        const items = [
            ['flags', sel],
            ['—'],
            ...(own ? [[`Rename ${n}…`, () => this.batchRename(sel), false, undefined, 'edit.rename']] : []),
            ...(own && sel.length > 1 ? [['Sync adjustments…', () => this.syncAdjust(), false, undefined, 'edit.syncAdjust']] : []),
            // With Adjust's: each on its own, or as a roll: photos faded together (a film,
            // a box of prints) restored the same way
            [`Restore color of ${n}`, [
                ['Restore each on its own', () => this.restoreColour(sel)],
                ['Restore as one roll (faded together)', () => this.restoreColour(sel, { roll: true })]
            ]],
            // On the bar in the themes; in jEditor's own look only here (and [ ])
            [`Rotate ${n} left`, () => this.rotateBulk(-90), false, undefined, 'edit.rotateLeft'],
            [`Rotate ${n} right`, () => this.rotateBulk(90), false, undefined, 'edit.rotateRight'],
            [`Rotate ${n} 180°`, () => this.rotateBulk(180), false, undefined, 'edit.rotate180'],
            [`Copy ${n} to…`, () => Folders.openPicker(sel, 'copy'), false, undefined, 'edit.copyTo'],
            ...(own ? [] : [[`Export ${n}…`, () => Export.open({ files: sel })]]),
            [`Convert ${n}…`, () => Convert.open({ files: sel })],
            ...(this.canAddToPhotos() ? [[`Add ${n} to Photos library`, () => this.addToPhotos(sel)]] : []),
            ['—'],
            ['Select all', () => { this.selection = new Set(this.viewFiles()); this.updateSelectionUI(); }, false, undefined, 'edit.selectAll']
        ];
        return this.library ? this.withoutFileChanges(items) : items;
    },

    // items: [label, action, danger, checked, key] | ['—'] | ['flags', files]
    // action an array: a menu of its own, opened beside the row (in a theme,
    // whose menus are its own, its items are listed in place). key: the
    // command (KEY_COMMANDS) whose key shows at the right, as it's set now.
    // The eighth, note: a line in small letters under the label.
    // opts.above: x, y is the top-left of the button it opens from; the
    // menu opens upwards from there
    openContextMenu(items, x, y, opts = {}) {
        this.closeContextMenu();
        const menu = document.createElement('div');
        menu.id = 'context-menu';
        menu.setAttribute('role', 'menu');
        // The press and the click it opened on, which don't close it again
        menu._press = this._press;
        menu._click = this._click;
        menu._openedAt = performance.now();
        if (document.documentElement.dataset.skin) items = items.flatMap(it => Array.isArray(it[1]) ? it[1] : [it]);
        this.fillMenu(menu, items);
        if (menu.lastChild && menu.lastChild.className === 'ctx-divider') menu.lastChild.remove();
        // Arrow keys move through the items; Esc closes (handleKey)
        menu.addEventListener('keydown', (e) => this.menuKey(menu, e));
        // Given back on Esc when opened from the keyboard (after a click,
        // that button's keyboard ring would show, and stay: UI.sync)
        this._menuReturn = UI._pointer ? null : document.activeElement;
        document.body.appendChild(menu);
        const r = menu.getBoundingClientRect();
        const top = opts.above ? y - r.height : y;
        menu.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
        // Never under the window's top: a theme's bars, the Mac's toolbar (UI.topSafe)
        const safe = UI.topSafe() + 8;
        menu.style.top = Math.max(safe, Math.min(top, window.innerHeight - r.height - 8)) + 'px';
        const first = menu.querySelector('[role^="menuitem"]');
        if (first) first.focus({ preventScroll: true });
    },

    // A menu's rows (the right-click menu's, and a menu opened beside one)
    fillMenu(menu, items) {
        items.forEach(([label, action, danger, checked, key, more, off, note]) => {
            // A heading over the items after it
            if (action === null) {
                const h = document.createElement('div');
                h.className = 'ctx-heading';
                h.textContent = label;
                menu.appendChild(h);
                return;
            }
            if (label === 'flags') {
                if (this.dirHandle && !this.readOnlyMode) menu.appendChild(Flags.menuRow(action, { say: true }));
                return;
            }
            if (label === '—') {
                if (!menu.lastChild || menu.lastChild.className === 'ctx-divider') return;
                const hr = document.createElement('div');
                hr.className = 'ctx-divider';
                hr.setAttribute('role', 'separator');
                menu.appendChild(hr);
                return;
            }
            const btn = document.createElement('button');
            btn.textContent = label;
            btn.setAttribute('role', 'menuitem');
            if (danger) btn.classList.add('danger');
            // One that can't run now (the menu bar's): there, greyed out
            if (off) btn.disabled = true;
            // A setting that's on (true) or off (false): ticked when on
            if (typeof checked === 'boolean') {
                btn.setAttribute('role', 'menuitemcheckbox');
                btn.setAttribute('aria-checked', String(checked));
            }
            // A line under it saying what it does, in small letters
            if (note) {
                const n = document.createElement('small');
                n.className = 'ctx-note';
                n.textContent = note;
                btn.classList.add('ctx-noted');
                btn.appendChild(n);
            }
            const keys = key && this.keyBindings && this.keyBindings[key];
            if (keys && keys.length) {
                const k = document.createElement('span');
                k.className = 'ctx-key';
                k.textContent = this.formatCombo(keys[0]).replace(/ \+ /g, '+');
                btn.appendChild(k);
            }
            if (Array.isArray(action)) {
                // A menu of its own: opened by pointing at the row, a click,
                // Enter or the right arrow
                btn.classList.add('ctx-more');
                btn.setAttribute('aria-haspopup', 'menu');
                btn.setAttribute('aria-expanded', 'false');
                btn._items = action;
                btn.onclick = (ev) => { ev.stopPropagation(); this.openFly(btn, true); };
                btn.onmouseenter = () => this.openFly(btn);
            } else {
                btn.onclick = (ev) => {
                    ev.stopPropagation();
                    this.closeContextMenu();
                    action();
                };
                // Another row pointed at: the menu beside the last one goes
                if (menu.id === 'context-menu') btn.onmouseenter = () => this.closeFly();
                // A row with its own right-click menu (a look of yours: rename,
                // duplicate, delete), opened beside it
                if (Array.isArray(more) && more.length) {
                    btn.oncontextmenu = (ev) => {
                        ev.preventDefault();
                        ev.stopPropagation();
                        btn._items = more;
                        this.openFly(btn, true);
                    };
                }
            }
            // jEditor's own look: its picture at the left (menu-icons.js)
            if (!document.documentElement.dataset.skin && typeof MenuIcons !== 'undefined' && !btn.hasAttribute('aria-checked')) btn.prepend(MenuIcons.el(label, key));
            menu.appendChild(btn);
        });
        if (menu.lastChild && menu.lastChild.className === 'ctx-divider') menu.lastChild.remove();
    },

    // Arrow keys move through a menu's items; right opens the menu beside a
    // row and left goes back to it; Esc closes (handleKey)
    menuKey(menu, e) {
        const at = document.activeElement;
        if (e.key === 'ArrowRight' && at && at._items) {
            e.preventDefault();
            e.stopPropagation();
            this.openFly(at, true);
            return;
        }
        if (e.key === 'ArrowLeft' && menu._from) {
            e.preventDefault();
            e.stopPropagation();
            const from = menu._from;
            this.closeFly();
            from.focus({ preventScroll: true });
            return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        const all = [...menu.querySelectorAll('button')];
        const i = all.indexOf(at);
        const next = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1
            : (i + (e.key === 'ArrowDown' ? 1 : -1) + all.length) % all.length;
        all[next].focus();
    },

    // The menu beside a row of the right-click menu (Turn and flip): to its
    // right, or its left where there's no room. focus: opened by a click or
    // a key, so its first row takes the focus
    openFly(row, focus) {
        let fly = document.getElementById('context-fly');
        if (!fly || fly._from !== row) {
            this.closeFly();
            fly = document.createElement('div');
            fly.id = 'context-fly';
            fly.className = 'ctx-fly';
            fly.setAttribute('role', 'menu');
            fly._from = row;
            this.fillMenu(fly, row._items);
            fly.addEventListener('keydown', (e) => this.menuKey(fly, e));
            document.body.appendChild(fly);
            row.setAttribute('aria-expanded', 'true');
            const r = row.getBoundingClientRect(), f = fly.getBoundingClientRect();
            // Beside the menu's edge, not the row's (the rows sit inside its padding)
            const m = (row.closest('#context-menu, .ctx-fly') || row).getBoundingClientRect();
            const right = m.right + f.width + 8 <= window.innerWidth;
            fly.style.left = (right ? m.right + 2 : Math.max(8, m.left - f.width - 2)) + 'px';
            fly.style.top = Math.max(UI.topSafe() + 8, Math.min(r.top - (document.documentElement.dataset.skin ? 5 : 9), window.innerHeight - f.height - 8)) + 'px';
        }
        if (focus) {
            const first = fly.querySelector('button');
            if (first) first.focus({ preventScroll: true });
        }
    },

    closeFly() {
        const fly = document.getElementById('context-fly');
        if (!fly) return;
        if (fly._from) fly._from.setAttribute('aria-expanded', 'false');
        fly.remove();
    },

    closeContextMenu() {
        const menu = document.getElementById('context-menu');
        const fly = document.getElementById('context-fly');
        const inFly = !!fly && fly.contains(document.activeElement);
        this.closeFly();
        if (!menu) return;
        if (inFly && this._menuReturn && this._menuReturn.isConnected) this._menuReturn.focus({ preventScroll: true });
        const hadFocus = menu.contains(document.activeElement);
        menu.remove();
        if (hadFocus && this._menuReturn && this._menuReturn.isConnected) this._menuReturn.focus({ preventScroll: true });
    },

    // ---- Crop & Straighten (see crop.js) ----

    async enterCrop() {
        const file = this.currentFile;
        if (!file || this.cropState.active) return;
        if (!this.ensureWritable()) return;
        if (this.editsSaving()) return;
        if (/\.gif$/i.test(file.name)) {
            this.showToast('Cropping GIFs is not supported (animation would be lost)');
            return;
        }
        // The other photos selected with it: Save offers to crop them the same way
        this._cropOthers = this.selection.size > 1 && this.selection.has(file) ? [...this.selection].filter(f => f !== file) : null;
        if (this.viewMode !== 'single') this.setView('single');
        // Active from here on: keys go to the editor and rotation is blocked
        this.cropState.active = true;
        this.stopSlideshow();
        try {
            // A rotation still being written must land first — the editor
            // reads the file from disk so what you crop is what gets saved
            if (file._rotationQueue) await file._rotationQueue;
            await CropEditor.open(this, file);
        } catch (err) {
            console.error('Crop open failed:', err);
            this.cancelCrop();
            this.showToast('Could not open this photo for cropping');
        }
    },

    cancelCrop() {
        CropEditor.close();
        this.cropState.active = false;
    },

    // ---- Adjust (adjust.js) ----

    // Experiments turned on or off: what they show
    // panel: Settings' list of toolbar buttons drawn again too
    applyExperiments({ panel = true } = {}) {
        if (typeof Experiments !== 'undefined') Experiments.render();
        if (panel && this.isSettingsOpen()) this.renderCustomizePanel();
        if (panel && typeof Fit !== 'undefined') Fit.run();
    },

    async enterAdjust(file = this.currentFile) {
        if (!file || this.cropState.active) return;
        if (!this.ensureWritable()) return;
        if (this.editsSaving()) return;
        if (/\.gif$/i.test(file.name)) {
            this.showToast('GIFs can\'t be adjusted (the animation would be lost)');
            return;
        }
        if (this.currentFile !== file || this.viewMode !== 'single') this.openSingle(file);
        this.cropState.active = true;
        this.cropState.tool = 'adjust';
        this.stopSlideshow();
        try {
            if (file._rotationQueue) await file._rotationQueue;
            // The film strip moved in first, so it opens fitted beside it
            // (modes.js; Modes.render puts it back if it can't open)
            Modes.placeStrip('adjust');
            await Adjust.open(this, file);
        } catch (err) {
            console.error('Adjust open failed:', err);
            this.cancelAdjust();
            this.showToast('Could not open this photo to adjust it');
        }
        Modes.render();
    },

    cancelAdjust() {
        Adjust.close();
        this.cropState.active = false;
        this.cropState.tool = null;
        Modes.render();
    },

    // Done: kept with the photo in a project; written into it otherwise.
    // With next: the following photo, adjusted the same way to start from
    // if it has none of its own (Lightroom's "previous")
    // quiet: no message (another photo chosen in the mode's strip)
    async saveAdjust({ next = false, quiet = false } = {}) {
        const ed = Adjust;
        if (!ed.isOpen || !ed.ready || ed.busy) return;
        const file = ed.file;
        const adj = ed.result();
        const goNext = () => {
            if (!next) return;
            if (this.getCurrentIndex() >= this.viewFiles().length - 1) {
                this.showToast('That was the last photo');
                return;
            }
            this.navigate(1);
            this.enterAdjust();
        };
        if (!ed.changedSinceOpen()) {
            this.cancelAdjust();
            if (!next && !quiet) this.showToast('No changes', 1200);
            goNext();
            return;
        }
        // Straightened in Adjust (Geometry): the crop's angle and frame too
        const geo = ed.geoChanged();
        if (Edits.canKeep()) {
            const edit = Edits.withAdj(ed.withGeo(file._edit || null), adj);
            this.cancelAdjust();
            Edits.set([{ file, edit }], 'adjustments');
            if (!quiet) this.showToast(adj || (geo && edit) ? `Adjusted: kept in jEditor, the original is unchanged. ${Host.say('Ctrl+S')} saves over it` : 'Adjustments taken off', 2200, null, null, { kind: 'adjust' });
            goNext();
            return;
        }
        // No project: written into the photo, as a crop is
        ed.busy = true;
        this.beginTask('adjust-save', 'Saving…');
        try {
            const { type, quality } = this.getSaveFormat(file.name);
            const fileData = await file.handle.getFile();
            const original = new Uint8Array(await fileData.arrayBuffer());
            const canvas = await CropEditor.renderSnapshot(fileData, Edits.withAdj(ed.withGeo(null), adj) || { q: 0, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } }, type, original);
            if (!canvas) throw new Error('nothing to save');
            const w = canvas.width, h = canvas.height;
            let blob = await new Promise(r => canvas.toBlob(r, type, quality));
            canvas.width = canvas.height = 0;
            if (!blob) throw new Error('encoding failed');
            blob = await ImageMeta.transplant(original, blob, type, w, h);
            await this.verifyPermission(file.handle, true);
            file.isBusy = true;
            try {
                const writable = await file.handle.createWritable();
                await writable.write(blob);
                await writable.close();
            } finally {
                file.isBusy = false;
            }
            this.pushUndo({ type: 'bytes', file, blob: new Blob([original], { type: fileData.type }), label: 'adjustments' });
            ed.busy = false;
            this.cancelAdjust();
            await this.afterFileChanged(file);
            if (!quiet) this.showToast('Saved the adjustments', 1800, null, null, { kind: 'adjust' });
            goNext();
        } catch (err) {
            console.error('Saving adjustments failed:', err);
            this.showToast('Couldn\'t save the adjustments: ' + err.message, 4000);
        } finally {
            ed.busy = false;
            this.endTask('adjust-save');
        }
    },

    // ---- Paint (paint-editor.js; kept by paint.js) ----

    async enterPaint(file = this.currentFile) {
        if (!file) return;
        if (!this.ensureWritable()) return;
        if (this.editsSaving()) return;
        if (/\.gif$/i.test(file.name)) {
            this.showToast('GIFs can\'t be painted on (the animation would be lost)');
            return;
        }
        if (this.currentFile !== file || this.viewMode !== 'single') this.openSingle(file);
        this.cropState.active = true;
        this.cropState.tool = 'paint';
        this.stopSlideshow();
        try {
            if (file._rotationQueue) await file._rotationQueue;
            // The film strip moved in first, so it opens fitted beside it
            // (modes.js; Modes.render puts it back if it can't open)
            Modes.placeStrip('paint');
            await PaintEditor.open(this, file);
        } catch (err) {
            console.error('Paint open failed:', err);
            this.cancelPaint();
            this.showToast('Could not open this photo to paint on it');
        }
        Modes.render();
    },

    cancelPaint() {
        // (while it's being saved, the save closes it when it's written:
        // closing now would empty the layers it's still writing)
        if (PaintEditor.busy) return;
        PaintEditor.close();
        this.cropState.active = false;
        this.cropState.tool = null;
        Modes.render();
    },

    // Done: kept with the photo in a project (the layers in its folder);
    // painted into the photo otherwise
    // quiet: no message (another photo chosen in the mode's strip)
    async savePaint({ quiet = false } = {}) {
        const ed = PaintEditor;
        if (!ed.isOpen || !ed.ready || ed.busy) return;
        const file = ed.file;
        if (!ed.changedSinceOpen()) {
            this.cancelPaint();
            if (!quiet) this.showToast('No changes', 1200);
            return;
        }
        ed.busy = true;
        this.beginTask('paint-save', 'Saving the painting…');
        try {
            if (Edits.canKeep()) {
                const paint = await ed.keep();
                // (Paint's Image ▸ Rotate and Flip turn the photo's own edit)
                const base = ed.edit || file._edit || { q: 0, angle: 0, n: { x0: -0.5, y0: -0.5, x1: 0.5, y1: 0.5 } };
                const edit = { ...base, n: { ...base.n } };
                if (paint) edit.paint = paint;
                else delete edit.paint;
                ed.busy = false;
                this.cancelPaint();
                Edits.set([{ file, edit: Edits.isNothing(edit) ? null : edit }], 'painting');
                if (!quiet) this.showToast(paint ? `Painted: kept in jEditor, the original is unchanged. ${Host.say('Ctrl+S')} saves over it` : 'Painting taken off', 2200, null, null, { kind: 'adjust' });
                return;
            }
            // No project: painted into the photo
            const layers = ed.layersNow();
            const { type, quality } = this.getSaveFormat(file.name);
            const fileData = await file.handle.getFile();
            const original = new Uint8Array(await fileData.arrayBuffer());
            const bmp = await createImageBitmap(fileData);
            const photo = document.createElement('canvas');
            photo.width = bmp.width;
            photo.height = bmp.height;
            photo.getContext('2d').drawImage(bmp, 0, 0);
            bmp.close();
            // (a new canvas when Paint's canvas is bigger or smaller)
            const canvas = Paint.padded(photo, layers, null);
            if (canvas !== photo) photo.width = photo.height = 0;
            const w = canvas.width, h = canvas.height;
            let blob = await new Promise(r => canvas.toBlob(r, type, quality));
            canvas.width = canvas.height = 0;
            if (!blob) throw new Error('encoding failed');
            blob = await ImageMeta.transplant(original, blob, type, w, h);
            await this.verifyPermission(file.handle, true);
            file.isBusy = true;
            try {
                const writable = await file.handle.createWritable();
                await writable.write(blob);
                await writable.close();
            } finally {
                file.isBusy = false;
            }
            this.pushUndo({ type: 'bytes', file, blob: new Blob([original], { type: fileData.type }), label: 'painting' });
            ed.busy = false;
            this.cancelPaint();
            await this.afterFileChanged(file);
            if (!quiet) this.showToast('Saved the painting', 1800, null, null, { kind: 'adjust' });
        } catch (err) {
            console.error('Saving the painting failed:', err);
            this.showToast('Couldn\'t save the painting: ' + err.message, 4000);
        } finally {
            ed.busy = false;
            this.endTask('paint-save');
        }
    },

    // ---- Images on the system clipboard ----

    // Ctrl+C: the photo shown, or the one picked out in the grid
    imageTarget() {
        if (document.body.dataset.view !== 'grid' || !this.selection.size) return this.currentFile;
        return this.selection.has(this.currentFile) ? this.currentFile : [...this.selection][0];
    },

    // The photo as it looks (its crop, adjustments and paint; in Adjust,
    // adj: what's on screen now) onto the clipboard as a PNG, for other apps
    copyImage(file = this.imageTarget(), adj = undefined) {
        if (!file) return;
        if (!navigator.clipboard || !navigator.clipboard.write || typeof ClipboardItem !== 'function') {
            this.showToast('This browser can\'t copy pictures: use Export instead', 3000);
            return;
        }
        // Asked for now, while the key press still counts; the picture follows
        navigator.clipboard.write([new ClipboardItem({ 'image/png': this.imagePng(file, adj) })])
            .then(() => this.showToast(`Copied ${file.name}`, 1500, null, null, { type: 'success' }))
            .catch(e => this.showToast(`Couldn't copy ${file.name}: ${e.message}`, 3500));
    },

    async imagePng(file, adj) {
        const data = await this.readImage(file);
        const edit = adj === undefined ? file._edit || null : Edits.withAdj(file._edit || null, adj, file._edit);
        let canvas = edit ? await CropEditor.renderSnapshot(data, edit, 'image/png') : null;
        if (!canvas) {
            const bmp = await createImageBitmap(data);
            canvas = document.createElement('canvas');
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            canvas.getContext('2d').drawImage(bmp, 0, 0);
            bmp.close();
        }
        const blob = await new Promise(r => canvas.toBlob(r, 'image/png'));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('the picture couldn\'t be made');
        return blob;
    },

    // Ctrl+V in Photos or Adjust (Paint pastes into the painting itself)
    initPasteImage() {
        document.addEventListener('paste', (e) => {
            if (!e.clipboardData || this.isTypingTarget(e.target) || Modes.current() === 'paint') return;
            if (UI.isOpen() || this.cropState.active && this.cropState.tool !== 'adjust') return;
            const item = [...e.clipboardData.items].find(i => i.kind === 'file' && /^image\//.test(i.type));
            const blob = item && item.getAsFile();
            if (!blob) return;
            e.preventDefault();
            this.pasteImage(blob);
        });
    },

    // Paste image, from the menu: read from the clipboard (it may ask first)
    async pasteFromMenu() {
        try {
            for (const item of await navigator.clipboard.read()) {
                const type = item.types.find(t => /^image\//.test(t));
                if (type) return this.pasteImage(await item.getType(type));
            }
            this.showToast('No picture copied: copy one in another app first', 2500);
        } catch (e) {
            this.showToast(Host.keys('Press Ctrl+V to paste the picture'), 2500);
        }
    },

    // A picture from another app: saved as a new image (in the folder shown,
    // or where you choose with no project open), then opened in Paint
    async pasteImage(blob) {
        const ext = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif' }[blob.type] || 'png';
        if (Blank.can()) {
            const folder = Folders.newFolderParent();
            let name = `Pasted.${ext}`;
            const taken = Blank.taken(folder);
            for (let i = 2; taken.has(name.toLowerCase()); i++) name = `Pasted-${i}.${ext}`;
            return Blank.place(() => blob, name, folder);
        }
        if (Modes.current() !== 'photos' && !(await Modes.leave(true))) return null;
        if (typeof window.showSaveFilePicker === 'function') {
            let handle;
            try {
                handle = await window.showSaveFilePicker({ id: 'jeditor-paint', suggestedName: `Pasted.${ext}`, types: [{ description: 'Image', accept: { [blob.type || 'image/png']: [`.${ext}`] } }] });
            } catch (e) {
                return null; // cancelled
            }
            const out = await handle.createWritable();
            await out.write(blob);
            await out.close();
            Modes.next = 'paint';
            await this.openFileHandles([handle]);
            return this.files[0] || null;
        }
        if (typeof Picked !== 'undefined' && Picked.available()) {
            Modes.next = 'paint';
            await Picked.open([new File([blob], `Pasted.${ext}`, { type: blob.type || 'image/png' })]);
            return this.files[0] || null;
        }
        this.showToast('Open a folder first: the picture is saved into it', 3000);
        return null;
    },

    copyAdjust(file = this.currentFile) {
        if (!file) return;
        Adjust.remember(file._edit && file._edit.adj);
        this.showToast(file._edit && file._edit.adj ? `Copied the adjustments of ${file.name}` : 'Copied: no adjustments (pasting takes them off)', 1800, null, null, { kind: 'adjust' });
    },

    // Sync (adjust-sync.js): the outlined photo's adjustments onto the rest
    // of the selection
    syncAdjust(source = this.currentFile, files = [...this.selection]) {
        if (Modes.current() === 'adjust') return AdjustSync.fromAdjust();
        if (Modes.current() !== 'photos') {
            this.showToast('Sync is in Photos and Adjust: select the photos, then the one to sync from last');
            return;
        }
        AdjustSync.open(source, files);
    },

    // The copied adjustments onto these photos (their crops stay theirs)
    pasteAdjust(files) {
        files = files.filter(f => f && !/\.gif$/i.test(f.name));
        const clip = Adjust.clipboard();
        if (!clip) {
            this.showToast('Nothing copied yet: Copy adjustments on a photo first (Ctrl+Shift+C)');
            return;
        }
        if (!files.length) return;
        if (!Edits.canKeep()) {
            this.showToast('Pasting adjustments needs a folder opened with Open folder');
            return;
        }
        if (this.editsSaving()) return;
        // Each keeps its own spots (they're for its own specks)
        const own = (f) => f._edit && f._edit.adj && f._edit.adj.spots;
        Edits.set(files.map(f => ({ file: f, edit: Edits.withAdj(f._edit || null, own(f) ? { ...(clip.adj || {}), spots: own(f) } : clip.adj) })), 'paste');
        const n = files.length;
        this.showToast(`Pasted onto ${n === 1 ? files[0].name : n.toLocaleString() + ' photos'}`, 2000, null, null, { kind: 'adjust' });
    },

    getLastCrop() {
        if (this._lastCrop === undefined) {
            try { this._lastCrop = JSON.parse(localStorage.getItem('jeditor.lastCrop') || 'null'); } catch (e) { this._lastCrop = null; }
        }
        return this._lastCrop;
    },

    rememberCrop(snap) {
        this._lastCrop = snap;
        try { localStorage.setItem('jeditor.lastCrop', JSON.stringify(snap)); } catch (e) { /* private mode */ }
    },

    // After a crop is saved: with other photos selected, an offer to crop
    // them the same way (select, crop one, then the rest)
    cropSavedToast(msg, snap, plain = false) {
        const others = (this._cropOthers || []).filter(f => this.files.includes(f));
        this._cropOthers = null;
        if (plain || !others.length) {
            this.showToast(msg, 1800, null, null, { kind: 'crop' });
            return;
        }
        const n = others.length;
        this.showToast(msg, 8000, null, {
            label: `Crop the other ${n === 1 ? 'one' : n.toLocaleString()} the same way`,
            run: () => this.cropLike(others, snap)
        }); // shown even with crop messages off: it's a question
    },

    // Save the crop. With next: step to the following photo and open the
    // editor again — the fast path through a scan order.
    async saveCrop({ next = false } = {}) {
        const ed = CropEditor;
        if (!ed.isOpen || !ed.ready || ed.busy) return;
        const file = ed.file;
        const snap = ed.snapshot();
        const W = ed.W, H = ed.H;
        // For Auto crop's test set (crop-log.js): this crop, and Auto's
        const logged = CropLog.entry(this, ed, file);
        const bytesNow = () => file.handle.getFile().then(f => f.arrayBuffer());

        const goNext = () => {
            if (!next) return;
            if (this.getCurrentIndex() >= this.viewFiles().length - 1) {
                this.showToast('That was the last photo');
                return;
            }
            this.navigate(1);
            this.enterCrop();
        };

        // Kept in jEditor (edits.js): kept on the photo, not written
        // (an adjusted photo's always is, with its adjustments)
        if (Edits.keeps(file)) {
            CropLog.keep(logged, bytesNow);
            const had = file._edit;
            const none = ed.isIdentity() && !ed.q;
            this.rememberCrop(snap);
            this.cancelCrop();
            if (none && !(had && !Edits.wholePhoto(had))) this.showToast('No changes', 1500);
            else {
                Edits.set([{ file, edit: Edits.withAdj(none ? null : snap, had && had.adj, had) }], 'crop');
                this.cropSavedToast(none ? 'Back to the whole photo' : `Crop kept in jEditor; ${Host.say('Ctrl+S')} writes it to the file`, snap, next || none);
            }
            goNext();
            return;
        }

        // Flipped (and maybe turned), no crop or tilt: written losslessly
        // where the file allows, as a flip is
        if (ed.m && ed.isIdentity(true)) {
            if (logged) { const b = logged.auto ? bytesNow() : null; CropLog.keep(logged, () => b); }
            const deg = ed.q * 90;
            this.rememberCrop(snap);
            this.cancelCrop();
            this.flipOnDisk(file, 'h', { deg }).then(entry => {
                this.pushUndo(entry);
                this.showToast(`Flipped${deg ? ' and turned' : ''} ${file.name}`, 1500, null, null, { kind: 'rotate' });
            }, e => {
                console.error('Flip failed:', e);
                this.showToast('Flip failed: the file may be in use');
            });
            goNext();
            return;
        }

        // Only quarter turns and no crop: that's a rotation — do it
        // losslessly through the rotation engine instead of re-encoding
        if (ed.isIdentity()) {
            if (logged) { const b = logged.auto ? bytesNow() : null; CropLog.keep(logged, () => b); }
            const quarter = ed.q;
            this.rememberCrop(snap);
            this.cancelCrop();
            if (quarter) {
                const deg = quarter === 3 ? -90 : quarter * 90;
                this.rotateImage(file, deg);
                this.showToast(`Rotated ${deg > 0 ? 'right' : 'left'}${Math.abs(deg) === 180 ? ' 180°' : ''}`, 1500, null, null, { kind: 'rotate' });
            } else {
                this.showToast('No changes to save', 1500);
            }
            goNext();
            return;
        }

        ed.busy = true;
        this.beginTask('crop-save', 'Saving crop…');
        try {
            const { type, quality } = this.getSaveFormat(file.name);
            const fileData = await file.handle.getFile();
            const original = new Uint8Array(await fileData.arrayBuffer());
            CropLog.keep(logged, original);

            const canvas = await ed.renderFrozen(fileData, snap, W, H, type, original);
            const w = canvas.width, h = canvas.height;
            let blob = await new Promise(r => canvas.toBlob(r, type, quality));
            canvas.width = canvas.height = 0; // release the full-size buffer now
            if (!blob) throw new Error('encoding failed');
            // Keep EXIF (dates, camera), color profile and DPI
            blob = await ImageMeta.transplant(original, blob, type, w, h);

            if (this.dirHandle) await this.verifyPermission(this.dirHandle, true);
            else await this.verifyPermission(file.handle, true);

            file.isBusy = true;
            try {
                const writable = await file.handle.createWritable();
                await writable.write(blob);
                await writable.close();
            } finally {
                file.isBusy = false;
            }
            this.pushUndo({
                type: 'bytes',
                file,
                blob: new Blob([original], { type: fileData.type }),
                label: 'crop'
            });
            this.rememberCrop(snap);

            // The crop bakes everything upright — reset rotation bookkeeping
            file.pendingRotation = 0;
            file.savingRotation = 0;

            ed.busy = false;
            this.cancelCrop();
            await this.afterFileChanged(file);
            this.cropSavedToast(`Saved ${w} × ${h}`, snap, next);
            goNext();
        } catch (err) {
            console.error('Crop save failed:', err);
            this.showToast('Failed to save crop: ' + err.message, 4000);
        } finally {
            ed.busy = false;
            this.endTask('crop-save');
        }
    },

    // ---- Batch Auto crop ----
    //
    // Auto (find the print, straighten, crop to it) on many photos at once,
    // in the background, exactly as the crop editor would do it with the
    // aspect ratio last chosen there. Photos where no print edge is found,
    // or that are already cropped to the print, are left alone. The
    // originals are copied to .jeditor/originals first, so one Ctrl+Z puts
    // the whole batch back without holding hundreds of scans in memory.

    AUTO_CROP_CONCURRENCY: 2,

    // ask: false skips the "Auto crop N photos?" question (scans, see
    // scan.js); feeder: they're from a sheet feeder (CropAuto.detectFeeder)
    // Turn upright (Shift+U, and after a scan): each photo turned the way
    // up Upright finds, when it's sure; one undo step for them all.
    // `backs`: a scan's backs, turned with their fronts. Returns how many
    // were turned.
    async turnUpright(files, { backs = null, quiet = false } = {}) {
        files = files.filter(f => !/\.gif$/i.test(f.name));
        if (!files.length || !this.ensureWritable()) return 0;
        if (!Upright.load()) { if (!quiet) this.showToast('Turn upright isn\'t available here'); return 0; }
        const task = 'upright-' + (this._batchSeq = (this._batchSeq || 0) + 1);
        this.beginTask(task, `Finding which way is up (${files.length})…`);
        const turns = new Map();
        try {
            for (const [i, f] of files.entries()) {
                const deg = await this.uprightTurn(f);
                if (deg) {
                    turns.set(f, deg);
                    const back = backs && backs.get(f);
                    if (back) turns.set(back, deg);
                }
                if (files.length > 10 && i % 10 === 9) this.updateTask(task, `Finding which way is up (${i + 1}/${files.length})…`);
                await new Promise(r => setTimeout(r, 0));
            }
        } finally {
            this.endTask(task);
        }
        const n = [...turns.keys()].filter(f => files.includes(f)).length;
        if (!turns.size) {
            if (!quiet) this.showToast(files.length === 1 ? 'It looks upright already' : 'They all look upright already', 2000);
            return 0;
        }
        await this.rotateBulk(0, turns);
        return n;
    },

    // The turn that puts one photo upright, in degrees (0 when it's upright
    // already, or Upright isn't sure): from the file as saved, a turn
    // waiting with its other edits taken off
    async uprightTurn(f) {
        if (f._rotationQueue) await f._rotationQueue;
        let g = null;
        try { g = await Upright.guess(await this.readImage(f)); } catch (e) { this.log(`Turn upright: ${f.name}: ${e.message}`); }
        // Turns from the file as saved; a turn waiting with its other edits
        // is taken off (a flip held too: the turn up goes the other way round)
        const held = (f._edit && f._edit.q) || 0;
        const want = g && f._edit && f._edit.m ? -g.turns : g && g.turns;
        const q = g && g.sure >= Upright.SURE ? ((want - held) % 4 + 4) % 4 : 0;
        if (g) this.log(`Turn upright: ${f.name}: ${g.turns * 90}° (${Math.round(g.sure * 100)}% sure)${q ? '' : ', left as it is'}`);
        return q === 3 ? -90 : q * 90;
    },

    async batchAutoCrop(files, { ask = true, feeder = false, scan = false } = {}) {
        if (!this.autoCropOn()) return;
        if (!this.ensureWritable()) return;
        if (!this.dirHandle) {
            this.showToast('Auto crop needs a folder opened with Open folder');
            return;
        }
        const list = [...new Set(files.filter(Boolean))].filter(f => !/\.gif$/i.test(f.name));
        if (!list.length) {
            this.showToast(files.length ? 'GIFs can\'t be cropped (the animation would be lost)' : 'Select some photos first');
            return;
        }
        if (this._autoCropping) {
            this.showToast('Auto crop is already running');
            return;
        }
        if (Edits.on()) return this.editsSaving() ? undefined : this.batchAutoCropKept(list, { feeder, scan });
        // Adjusted photos keep theirs as edits too
        const adjusted = list.filter(f => Edits.keeps(f));
        if (adjusted.length) {
            if (this.editsSaving()) return;
            if (adjusted.length === list.length) return this.batchAutoCropKept(list, { feeder, scan });
            await this.batchAutoCropKept(adjusted, { feeder, scan });
            list.splice(0, list.length, ...list.filter(f => !adjusted.includes(f)));
        }
        if (ask && list.length > 50 && !await UI.confirm({
            title: `Auto crop ${list.length.toLocaleString()} photos?`,
            message: `Each is straightened and cropped to the print found on it. The originals are kept ${FolderCache.native() ? Host.say('by jEditor on {computer}') : 'in .jeditor/originals'}, so Ctrl+Z puts them all back.`,
            ok: 'Auto crop'
        })) return;
        this._autoCropping = true;
        const total = list.length;
        const key = 'auto-crop';
        const entry = { type: 'auto-crop', items: [] };
        let done = 0, cropped = 0, noEdge = 0, already = 0, failed = 0;
        const label = () => `Auto crop ${done}/${total}`;
        this.beginTask(key, label());
        try {
            await this.verifyPermission(this.dirHandle, true);
            const root = await FolderCache.root(this, true);
            const backups = await root.getDirectoryHandle('originals', { create: true });
            let next = 0;
            const worker = async () => {
                while (next < list.length) {
                    const f = list[next++];
                    try {
                        const r = await this.autoCropOne(f, backups, { feeder, scan });
                        if (r === 'none') noEdge++;
                        else if (r === 'same') already++;
                        else {
                            cropped++;
                            entry.items.push(r);
                        }
                    } catch (e) {
                        console.error('Auto crop failed for', f.name, e);
                        failed++;
                    }
                    done++;
                    this.updateTask(key, label());
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.AUTO_CROP_CONCURRENCY, list.length) }, worker));
        } catch (e) {
            this.showToast('Auto crop failed: ' + e.message, 4000);
            return;
        } finally {
            this.endTask(key);
            this._autoCropping = false;
        }
        if (entry.items.length) this.pushUndo(entry);
        const notes = [];
        if (noEdge) notes.push(`no print found on ${noEdge}`);
        if (already) notes.push(`${already} already cropped`);
        if (failed) notes.push(`${failed} failed`);
        const msg = (cropped ? `Auto-cropped ${cropped} photo${cropped === 1 ? '' : 's'}` : 'Nothing was cropped') +
            (notes.length ? ` — ${notes.join(', ')}` : '');
        const stillThere = entry.items.length;
        this.showToast(msg, cropped ? 6000 : 4000, null, stillThere ? {
            label: 'Undo',
            run: () => {
                const stack = this._undoStack || [];
                if (stack[stack.length - 1] === entry) this.undo();
                else this.showToast('Something else changed since — use Ctrl+Z');
            }
        } : null, { type: failed && !cropped ? 'error' : 'crop', kind: 'crop' });
    },

    // Batch Auto crop, edits kept in jEditor: each crop is kept as an
    // edit (nothing is written), so every one can be checked and changed
    // in the crop editor before the edits are saved
    async batchAutoCropKept(list, { feeder = false, scan = false } = {}) {
        this._autoCropping = true;
        const total = list.length;
        const key = 'auto-crop';
        const items = [];
        let done = 0, noEdge = 0, failed = 0;
        const label = () => `Auto crop ${done}/${total}`;
        this.beginTask(key, label());
        try {
            let next = 0;
            const worker = async () => {
                while (next < list.length) {
                    const f = list[next++];
                    try {
                        const ed = await this.detectCrop(f, { feeder, scan });
                        if (!ed) noEdge++;
                        else {
                            // (the photo's paint kept: withAdj's third argument)
                            const edit = Edits.withAdj(ed.isIdentity() && !ed.q ? null : ed.snapshot(), f._edit && f._edit.adj, f._edit);
                            // Auto's crop goes with it, for its test set
                            // when it's checked in the editor (crop-log.js)
                            if (edit && !ed.isIdentity()) edit.auto = ed._auto;
                            items.push({ file: f, edit });
                        }
                    } catch (e) {
                        console.error('Auto crop failed for', f.name, e);
                        failed++;
                    }
                    done++;
                    this.updateTask(key, label());
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.AUTO_CROP_CONCURRENCY + 1, list.length) }, worker));
        } finally {
            this.endTask(key);
            this._autoCropping = false;
        }
        const cropped = items.filter(it => it.edit).length;
        if (items.length) Edits.set(items, 'auto crop');
        const notes = [];
        if (noEdge) notes.push(`no print found on ${noEdge}`);
        if (items.length - cropped) notes.push(`${items.length - cropped} already cropped`);
        if (failed) notes.push(`${failed} failed`);
        const msg = (cropped ? `Auto-cropped ${cropped} photo${cropped === 1 ? '' : 's'} — check them, then Export or Write edits to files` : 'Nothing was cropped') +
            (notes.length ? ` — ${notes.join(', ')}` : '');
        const entry = (this._undoStack || [])[(this._undoStack || []).length - 1];
        this.showToast(msg, cropped ? 6000 : 4000, null, items.length ? {
            label: 'Undo',
            run: () => {
                const stack = this._undoStack || [];
                if (stack[stack.length - 1] === entry) this.undo();
                else this.showToast('Something else changed since — use Ctrl+Z');
            }
        } : null, { type: failed && !cropped ? 'error' : 'crop', kind: 'crop' });
    },

    // Auto crop's geometry for one photo, from the photo as it is on disk
    // (not its kept edit): a headless crop editor, or null (no print edge)
    async detectCrop(file, { feeder = false, scan = false } = {}) {
        if (file._rotationQueue) await file._rotationQueue;
        // Detect on the screen-sized preview, as the editor does
        const src = await this.getDisplaySource(file, { raw: true });
        let bmp, W, H;
        if (src.isPreview && src.blob) {
            bmp = await createImageBitmap(src.blob);
            W = src.w;
            H = src.h;
        } else {
            bmp = await createImageBitmap(await this.readImage(file));
            W = bmp.width;
            H = bmp.height;
        }
        try {
            const det = CropAuto.find(bmp, W, H, { feeder, scan });
            if (!det) return null;
            const ed = CropEditor.headless(W, H);
            ed.fitToPrint(det);
            ed._auto = CropLog.autoOf(ed, det);
            return ed;
        } finally {
            bmp.close();
        }
    },

    // One photo: 'none' (no print edge), 'same' (nothing to crop) or the
    // undo item { file, backup }
    async autoCropOne(file, backups, { feeder = false, scan = false } = {}) {
        if (file._rotationQueue) await file._rotationQueue;
        // Detect on the screen-sized preview, as the editor does
        const src = await this.getDisplaySource(file, { raw: true });
        let bmp, W, H;
        if (src.isPreview && src.blob) {
            bmp = await createImageBitmap(src.blob);
            W = src.w;
            H = src.h;
        } else {
            bmp = await createImageBitmap(await this.readImage(file));
            W = bmp.width;
            H = bmp.height;
        }
        let ed;
        try {
            const det = CropAuto.find(bmp, W, H, { feeder, scan });
            if (!det) return 'none';
            ed = CropEditor.headless(W, H);
            ed.fitToPrint(det);
        } finally {
            bmp.close();
        }
        if (ed.isIdentity()) return 'same';
        return this.writeCrop(file, ed, backups);
    },

    // The crop of a headless editor written over the photo, its original
    // copied to backups first: the undo item { file, backup, backupName }
    async writeCrop(file, ed, backups) {
        const { type, quality } = this.getSaveFormat(file.name);
        const fileData = await file.handle.getFile();
        const original = new Uint8Array(await fileData.arrayBuffer());
        const canvas = await ed.renderOutput(fileData, type, original);
        const w = canvas.width, h = canvas.height;
        let blob = await new Promise(r => canvas.toBlob(r, type, quality));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('encoding failed');
        blob = await ImageMeta.transplant(original, blob, type, w, h);

        // The original goes to .jeditor/originals before the file changes
        const backupName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-${file.name}`;
        const bh = await backups.getFileHandle(backupName, { create: true });
        const bw = await bh.createWritable();
        await bw.write(new Blob([original], { type: fileData.type }));
        await bw.close();

        file.isBusy = true;
        try {
            const writable = await file.handle.createWritable();
            await writable.write(blob);
            await writable.close();
        } finally {
            file.isBusy = false;
        }
        file.pendingRotation = 0;
        file.savingRotation = 0;
        await this.afterFileChanged(file);
        return { file, backup: bh, backupName };
    },

    // ---- Bulk crop ----
    //
    // One crop on many photos, as Lightroom syncs one: the same aspect,
    // frame and straighten, relative to each photo's size, turned with a
    // photo that's the other way round (CropEditor.likeOn). Each keeps its
    // own quarter turn. Written like batch Auto crop (originals kept, one
    // Ctrl+Z), or kept as edits when edits wait for Save. snap: a crop
    // editor snapshot, the last crop by default.

    // A photo's size as the crop editor sees it (EXIF turn applied)
    async cropDims(file) {
        if (file._rotationQueue) await file._rotationQueue;
        const src = await this.getDisplaySource(file, { raw: true });
        if (src.isPreview && src.w && src.h) return { W: src.w, H: src.h };
        const bmp = await createImageBitmap(await this.readImage(file));
        try {
            return { W: bmp.width, H: bmp.height };
        } finally {
            bmp.close();
        }
    },

    // The crop part of a kept edit for this photo (null: the whole photo,
    // unturned)
    async cropSnapFor(file, snap = this.getLastCrop()) {
        const { W, H } = await this.cropDims(file);
        const ed = CropEditor.likeOn(W, H, snap, (file._edit && file._edit.q) || 0, !!(file._edit && file._edit.m));
        return ed.isIdentity() && !ed.q ? null : ed.snapshot();
    },

    // The kept edits [{ file, edit }] that crop these photos with snap,
    // each keeping its adjustments and paint. Nothing is set: the caller
    // does Edits.set, so it can be one undo step with other changes.
    // each(): after every photo, for progress. A photo that fails is left out.
    async cropEdits(files, snap, each = () => { }) {
        const items = [];
        let next = 0;
        const worker = async () => {
            while (next < files.length) {
                const f = files[next++];
                try {
                    const crop = await this.cropSnapFor(f, snap);
                    items.push({ file: f, edit: Edits.withAdj(crop, f._edit && f._edit.adj, f._edit) });
                    each(f, !!crop);
                } catch (e) {
                    console.error('Crop failed for', f.name, e);
                    each(f, false, e);
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(this.AUTO_CROP_CONCURRENCY, files.length) }, worker));
        return items;
    },

    // For Adjust's Sync: the crop of source (its kept edit) on the other
    // photos, as cropEdits. Sync puts its adjustments on these and does
    // one Edits.set. null: source has no kept crop to sync.
    // edit: the source's crop if not as kept (Adjust's Geometry, being made)
    async cropEditsLike(source, files, edit = source && source._edit) {
        const e = edit;
        if (!e || Edits.wholePhoto(e)) return null;
        const { W, H } = await this.cropDims(source);
        const wide = (e.q % 2 ? H >= W : W >= H);
        return this.cropEdits(files.filter(f => f && f !== source && !/\.gif$/i.test(f.name)), { ...e, wide });
    },

    async cropLike(files, snap = this.getLastCrop()) {
        if (!snap) {
            this.showToast('No crop yet: crop a photo first, then use it on the others');
            return;
        }
        if (!this.ensureWritable()) return;
        const list = [...new Set(files.filter(Boolean))].filter(f => !/\.gif$/i.test(f.name));
        if (!list.length) {
            this.showToast(files.length ? 'GIFs can\'t be cropped (the animation would be lost)' : 'Select some photos first');
            return;
        }
        if (this._autoCropping) {
            this.showToast('A crop of many photos is already running');
            return;
        }
        if (this.editsSaving()) return;
        const kept = list.filter(f => Edits.keeps(f));
        const written = list.filter(f => !Edits.keeps(f));
        if (written.length && !this.dirHandle) {
            this.showToast('Cropping many photos needs a folder opened with Open folder');
            return;
        }
        this._autoCropping = true;
        const key = 'crop-like';
        let done = 0, cropped = 0, failed = 0;
        const label = () => `Cropping ${done}/${list.length}`;
        this.beginTask(key, label());
        const edits = [];
        const entry = { type: 'auto-crop', label: 'crop', items: [] };
        const run = async (items, one) => {
            let next = 0;
            const worker = async () => {
                while (next < items.length) {
                    const f = items[next++];
                    try {
                        if (await one(f)) cropped++;
                    } catch (e) {
                        console.error('Crop failed for', f.name, e);
                        failed++;
                    }
                    done++;
                    this.updateTask(key, label());
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.AUTO_CROP_CONCURRENCY, items.length) }, worker));
        };
        try {
            edits.push(...await this.cropEdits(kept, snap, (f, ok, err) => {
                if (ok) cropped++;
                if (err) failed++;
                done++;
                this.updateTask(key, label());
            }));
            if (written.length) {
                await this.verifyPermission(this.dirHandle, true);
                const backups = await (await FolderCache.root(this, true)).getDirectoryHandle('originals', { create: true });
                await run(written, async (f) => {
                    const { W, H } = await this.cropDims(f);
                    const ed = CropEditor.likeOn(W, H, snap);
                    if (ed.isIdentity()) return false;
                    entry.items.push(await this.writeCrop(f, ed, backups));
                    return true;
                });
            }
        } catch (e) {
            this.showToast('Crop failed: ' + e.message, 4000);
        } finally {
            this.endTask(key);
            this._autoCropping = false;
        }
        if (edits.length) Edits.set(edits, 'crop');
        if (entry.items.length) this.pushUndo(entry);
        const msg = (cropped ? `Cropped ${cropped} photo${cropped === 1 ? '' : 's'} the same way` : 'Nothing was cropped') +
            (failed ? ` — ${failed} failed` : '') + (cropped && kept.length && !written.length ? ' — check them, then Export or Write edits to files' : '');
        const last = (this._undoStack || [])[(this._undoStack || []).length - 1];
        this.showToast(msg, cropped ? 5000 : 3000, null, cropped ? {
            label: 'Undo',
            run: () => {
                const stack = this._undoStack || [];
                if (stack[stack.length - 1] === last) this.undo();
                else this.showToast('Something else changed since — use Ctrl+Z');
            }
        } : null, { type: failed && !cropped ? 'error' : 'crop', kind: 'crop' });
        return cropped;
    },

    // Put every photo of a batch back from .jeditor/originals
    async undoAutoCrop(entry) {
        const items = entry.items.slice();
        let failed = 0, next = 0;
        const notBack = entry.failedFiles || new Set();
        const many = items.length > 1;
        if (many) this.beginTask('undo-auto-crop', `Undoing ${entry.label || 'auto crop'} of ${items.length} photos…`);
        const worker = async () => {
            while (next < items.length) {
                const it = items[next++];
                try {
                    // (a redo's copy may be in memory, without a project)
                    await this.undoFileEdit({ type: 'bytes', file: it.file, blob: it.blob || await it.backup.getFile() });
                    if (it.backupName) {
                        try {
                            const backups = await (await FolderCache.root(this, false)).getDirectoryHandle('originals');
                            await backups.removeEntry(it.backupName);
                        } catch (e) { /* Clean Up removes it anyway */ }
                    }
                } catch (e) {
                    console.error('Undo failed for', it.file.name, e);
                    failed++;
                    notBack.add(it.file);
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
        } finally {
            if (many) this.endTask('undo-auto-crop');
        }
        // A redo's step: the edits as they were with those bytes
        if (entry.edits) Edits.restore(entry.edits.filter(e => !notBack.has(e.file)));
        if (failed) throw new Error(`${failed} photo${failed === 1 ? '' : 's'} could not be put back`);
        if (!entry.quiet) this.showToast(`Undid ${entry.label || 'auto crop'} on ${items.length} photo${items.length === 1 ? '' : 's'}`, 3000, null, null, { kind: 'undo' });
    },

    // ---- Saving edits kept until saved (edits.js) ----
    //
    // Each photo is rendered at full size from its own bytes, as the crop
    // editor saves, and written over the photo; a photo only turned is
    // turned losslessly by the rotation engine. The originals go to
    // originals/ first, as for batch Auto crop, and one Ctrl+Z puts every
    // photo back with its edit kept again. True when all were saved.

    // Write edits to file (Ctrl+S, the right-click menus, ⋯ in Adjust
    // and Paint): the photos' kept edits written into them (saveEdits).
    // From Adjust or Paint, what's there is kept first and the mode left,
    // as leaving it would
    // how: 'originals' or 'copies' to write without asking (the smoke test)
    async saveOverOriginal(files, { how = null } = {}) {
        files = (files || []).filter(Boolean);
        const tool = this.cropState.active ? this.cropState.tool : null;
        // No project: Adjust and Paint write into the photo when left
        if (!Edits.canKeep() && (tool === 'adjust' || tool === 'paint')) return tool === 'adjust' ? this.saveAdjust() : this.savePaint();
        if (this.cropState.active && this.cropState.tool === 'adjust') await this.saveAdjust({ quiet: true });
        else if (this.cropState.active && this.cropState.tool === 'paint') await this.savePaint({ quiet: true });
        else if (this.cropState.active) return false; // the crop editor: Enter keeps the crop first
        const list = files.filter(f => f._edit);
        if (!list.length) {
            this.showToast(files.length > 1 ? 'None of these has an edit to save' : 'No edits to save: the photo is as it is on disk', 2500);
            return false;
        }
        how = how || await this.askWriteEdits(list);
        if (!how) return false;
        if (how === 'copies') return this.saveEditCopies(list);
        return Edits.saveAll({ list });
    },

    // Write edits to file asks, unless told not to (Settings → Projects →
    // Saving, uiPrefs.writeEdits): into the originals, or as copies.
    // 'originals' | 'copies', or null (canceled)
    async askWriteEdits(list) {
        const set = this.uiPrefs.writeEdits;
        if (set === 'originals' || set === 'copies') return set;
        const n = list.length;
        const a = await UI.choose({
            title: n === 1 ? 'Write the edit to file' : `Write the edits of ${n.toLocaleString()} photos`,
            message: Host.say('Your edits are kept in jEditor either way.\n\n' +
                `Apply to the original${n === 1 ? '' : 's'} writes them into the photo file${n === 1 ? '' : 's'} (Ctrl+Z puts ${n === 1 ? 'it' : 'them'} back).\n` +
                `Save as cop${n === 1 ? 'y' : 'ies'} writes edited cop${n === 1 ? 'y' : 'ies'} next to ${n === 1 ? 'it' : 'them'}, named as Export names them, and leaves the original${n === 1 ? '' : 's'} untouched.`),
            ok: `Apply to the original${n === 1 ? '' : 's'}`,
            alt: `Save as cop${n === 1 ? 'y' : 'ies'}`,
            check: { label: 'Don\'t ask again', note: 'Settings → Projects → Saving can change this', value: false }
        });
        if (!a) return null;
        const how = a.answer === 'alt' ? 'copies' : 'originals';
        if (a.checked) {
            this.uiPrefs.writeEdits = how;
            this.saveUiPrefs();
        }
        return how;
    },

    // Save as copies: each edited photo's copy next to it, in its own
    // folder, named, sized and in the format Export's settings say. Never
    // over a photo: a name already there gets a new one (keep both), and
    // Export's plain {name} becomes "{name} edited". The originals and
    // their kept edits stay as they are.
    async saveEditCopies(list) {
        if (!this.ensureWritable({ files: true })) return false;
        const saved = Export.saved();
        Export.loadCopies(saved);
        let pattern = (Export.pattern || '').trim();
        if (!pattern || pattern === '{name}') pattern = '{name} edited';
        const byFolder = new Map();
        for (const f of list) {
            const d = Folders.dirOf(f);
            if (!byFolder.has(d)) byFolder.set(d, []);
            byFolder.get(d).push(f);
        }
        let done = 0;
        for (const [d, files] of byFolder) {
            let dir;
            try { dir = await Folders.handleFor(d); } catch (e) {
                this.showToast(`Couldn't open the folder ${d || 'of the project'}: ${e.message}`);
                continue;
            }
            const r = await this.exportCopies(files, {
                maxEdge: Export.size || 0, dir, where: d ? `"${Folders.baseName(d)}"` : 'the project folder',
                format: Export.format, quality: Export.quality, meta: Export.meta, colour: Export.colour,
                pattern, project: (this.dirHandle && this.dirHandle.name) || '', clash: 'both'
            });
            if (r) done += r.done;
        }
        // The copies are photos in the project now
        if (done) await Watch.rescan();
        return done > 0;
    },

    // Write edits to file is writing kept edits into the photos: a new
    // edit made meanwhile could be dropped or applied twice, so it waits
    editsSaving() {
        if (!this._savingEdits) return false;
        this.showToast('The edits are being saved into the photos. One moment…', 2500);
        return true;
    },

    async saveEdits(list) {
        if (!this.ensureWritable()) return false;
        if (!this.dirHandle) {
            this.showToast('Writing edits to the file needs a folder opened with Open folder');
            return false;
        }
        // RAW and HEIC files are never written (raw.js, codec.js): JPEG copies of them instead
        const never = (f) => Raw.is(f.name) || Codec.isHeif(f.name);
        const raws = list.filter(never);
        if (raws.length) {
            list = list.filter(f => !never(f));
            await this.exportCopies(raws);
            if (!list.length) return true;
        }
        if (this._savingEdits) {
            this.showToast('The edits are already being saved');
            return false;
        }
        this._savingEdits = true;
        const total = list.length;
        const key = 'save-edits';
        let batchDone;
        const group = { type: 'group', label: 'rotation', items: [], done: new Promise(res => { batchDone = res; }) };
        const entry = { type: 'saved-edits', items: [], group, edits: [] };
        let done = 0, failed = 0, changed = 0;
        const label = () => `Writing edits to files ${done}/${total}`;
        this.beginTask(key, label());
        try {
            await this.verifyPermission(this.dirHandle, true);
            const root = await FolderCache.root(this, true);
            const backups = await root.getDirectoryHandle('originals', { create: true });
            let next = 0;
            const worker = async () => {
                while (next < list.length) {
                    const f = list[next++];
                    const edit = f._edit;
                    try {
                        if (!edit) continue;
                        const r = await this.saveEditOne(f, edit, backups, group);
                        if (r === 'changed') changed++;
                        else {
                            entry.edits.push({ file: f, edit });
                            if (r !== 'turned') entry.items.push(r);
                        }
                    } catch (e) {
                        console.error('Saving the edit failed for', f.name, e);
                        failed++;
                    }
                    done++;
                    this.updateTask(key, label());
                }
            };
            await Promise.all(Array.from({ length: Math.min(this.AUTO_CROP_CONCURRENCY, list.length) }, worker));
        } catch (e) {
            this.showToast('Saving the edits failed: ' + e.message, 4000);
            return false;
        } finally {
            batchDone();
            this.endTask(key);
            this._savingEdits = false;
        }
        if (entry.edits.length) {
            this.pushUndo(entry);
            Edits.changed([]);
        }
        const saved = entry.edits.length;
        const notes = [];
        if (changed) notes.push(`${changed} changed on disk since the edit, so not saved (open Crop to check them)`);
        if (failed) notes.push(`${failed} failed`);
        this.showToast((saved ? (saved === 1 && entry.edits[0] ? `Saved over ${entry.edits[0].file.name}` : `Saved over ${saved} originals`) : 'Nothing was saved') +
            (notes.length ? ` — ${notes.join(', ')}` : ''), notes.length ? 6000 : 3000, null, saved ? {
            label: 'Undo',
            run: () => {
                const stack = this._undoStack || [];
                if (stack[stack.length - 1] === entry) this.undo();
                else this.showToast('Something else changed since — use Ctrl+Z');
            }
        } : null, { type: failed && !saved ? 'error' : 'crop', kind: 'crop' });
        return !failed && !changed;
    },

    // 'changed' (the photo isn't the one the edit was made on), 'turned'
    // (only turned: done by the rotation engine) or the undo item
    // { file, backup, backupName }
    async saveEditOne(file, edit, backups, group) {
        if (file._rotationQueue) await file._rotationQueue;
        const fileData = await file.handle.getFile();
        if (edit.size && fileData.size !== edit.size) return 'changed';
        const n = edit.n, eq = (a, b) => Math.abs(a - b) < 1e-6;
        if (!edit.adj && !edit.angle && eq(n.x0, -0.5) && eq(n.y0, -0.5) && eq(n.x1, 0.5) && eq(n.y1, 0.5) && !/\.gif$/i.test(file.name) && !Codec.of(file.name)) {
            const q = edit.q % 4;
            delete file._edit;
            // Flipped too: flipped and turned in one go (JPEG: losslessly)
            if (edit.m) {
                try {
                    group.items.push(await this.flipOnDisk(file, 'h', { deg: q * 90 }));
                } catch (e) {
                    file._edit = edit;
                    throw e;
                }
                this.dropEdited(file);
                return 'turned';
            }
            file.pendingRotation = q === 3 ? -90 : q * 90;
            file._undoGroup = group;
            try {
                if (!(await this.processRotationQueue(file))) {
                    file._edit = edit;
                    throw new Error('could not turn it');
                }
            } finally {
                if (file._undoGroup === group) file._undoGroup = null;
            }
            this.dropEdited(file);
            await this.afterFileChanged(file);
            return 'turned';
        }

        const { type, quality } = this.getSaveFormat(file.name);
        const original = new Uint8Array(await fileData.arrayBuffer());
        const canvas = await CropEditor.renderSnapshot(fileData, edit, type, original);
        if (!canvas) throw new Error('nothing to save');
        const w = canvas.width, h = canvas.height;
        let blob = await new Promise(r => canvas.toBlob(r, type, quality));
        canvas.width = canvas.height = 0;
        if (!blob) throw new Error('encoding failed');
        blob = await ImageMeta.transplant(original, blob, type, w, h);

        const backupName = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}-${file.name}`;
        const bh = await backups.getFileHandle(backupName, { create: true });
        const bw = await bh.createWritable();
        await bw.write(new Blob([original], { type: fileData.type }));
        await bw.close();

        file.isBusy = true;
        try {
            const writable = await file.handle.createWritable();
            await writable.write(blob);
            await writable.close();
        } finally {
            file.isBusy = false;
        }
        if (file._edit === edit) delete file._edit;
        file.pendingRotation = 0;
        file.savingRotation = 0;
        this.dropEdited(file);
        await this.afterFileChanged(file);
        return { file, backup: bh, backupName };
    },

    // Every photo back as it was, with its edit kept again
    async undoSavedEdits(entry) {
        await entry.group.done;
        let failed = 0;
        // A photo whose bytes couldn't be put back keeps its saved crop, so
        // its edit isn't kept again (it would be applied a second time)
        const notBack = new Set();
        try {
            if (entry.items.length) await this.undoAutoCrop({ items: entry.items, quiet: true, failedFiles: notBack });
        } catch (e) {
            failed++;
        }
        for (const it of entry.group.items) {
            try { await this.undoFileEdit(it); } catch (e) { console.error('Undo failed for', it.file.name, e); failed++; notBack.add(it.file); }
        }
        Edits.restore(entry.edits.filter(e => !notBack.has(e.file)));
        if (failed) throw new Error('some photos could not be put back');
        const n = entry.edits.length;
        this.showToast(`Put back ${n} photo${n === 1 ? '' : 's'} — the edits are kept again`, 3000, null, null, { kind: 'undo' });
    }
};

// Start
app.init();
