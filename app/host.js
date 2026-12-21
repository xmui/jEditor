// The app jEditor runs in: the Windows app (src/bridge.js), the Mac or
// Linux app (mac/), or none (a browser). Whatever the app adds is on window.JEditorNative.
//
// Every app gives the page jEditor's storage and paths (dataDir,
// folderPath, openPath, exists): the order's data is kept by the app, not
// in a .jeditor folder (folder-cache.js). The rest are features, and each
// app lists the ones it has (JEditorNative.features). The UI asks for the
// one it needs, so an app without it never shows it (and the web, which
// has none of them: test/web.test.js clicks through it to check):
//
//   recycle      deleted photos to the system's bin, and back (Ctrl+Z)
//   reveal       show a folder in Explorer / Finder
//   places       the sidebar: projects, pinned folders, drives; photos dragged
//                onto one move there on the same drive and are copied onto
//                another, as the system does (Ctrl copies, Shift moves; on
//                a Mac Option and ⌘) (places.js: dropPhotos; folders.js: willCopy)
//   dragOut      photos dragged out of jEditor as files, into Explorer, Finder
//                or another app (folders.js: dragOut): the app starts the
//                system's own drag of them (JEditorNative.dragOut), and a drop
//                back in jEditor still takes them as photos (windows.js)
//   severalDrives  Export to a drive goes to several at once: To lists the
//                drives plugged in, with ticks (export.js, export-drives.js;
//                a folder's copied by JEditorNative.copyFolderTo)
//   flashDrives  what's opened from a USB stick or a memory card isn't kept
//                in Recent or on Home, unless the drive's right-click menu
//                ticks Show in Recents and Home (places.js: flashOf; the app
//                says which drives are flash, with each volume's own id)
//   windows      several windows, Split, moving photos between them
//   scan         scanning into the project
//   camera       tethered shooting
//   popout       Scan and Camera pop out of the dock (devdock.js) into a small
//                window of their own (window.open of mini.html; the app makes
//                it stay on top, out of the taskbar, snapping to the screen's
//                edges: src/MiniForm.cs), and pop out by themselves while
//                they're working when the window is minimized (the app says
//                so: jeditor-minimized)
//   backdrop     Mica / Acrylic behind the window
//   log          the app's log
//   updates      looking for a new version and installing it
//   permissions  the Mac's privacy settings jEditor needs, in one window
//   burn         burning a project onto a CD or DVD (disc.js)
//   folderMove   a new projects folder can take the projects along: each
//                copied, checked and only then removed (folder-move.js)
//   cacheFolder  Settings → Projects: where the cache is kept (folder-move.js)
//   themes       Settings → Appearance's themes, with their own title bar (themes.js);
//                paused, under Settings → Experimental (experiments.js)
//   photosLibrary  the Mac's Photos library in the sidebar (places.js): its albums
//                open as the project (photosAlbum: a folder handle); an edit is
//                saved back as a Photos edit on the photo as it is now, and
//                nothing is added, renamed or removed (app.fixedFiles)
//   photosAdd    Add to Photos library: a project's photos into Photos, in an
//                album named after it (script.js: addToPhotos)
//   engine       the app's own engine (engine/, Rust; docs/plans/fast-engine.md):
//                JPEG and RAW grid thumbnails (a RAW's from the JPEG inside
//                it), and the viewer's screen-sized picture of a RAW, made
//                from the file on disk, much faster than decoding the whole
//                photo in the page (script.js: engineThumbnail and
//                enginePreview; JEditorNative.engineThumb and enginePreview).
//                Today's code is the fallback, for the web and for whatever
//                the engine can't do
//   menuBar      a menu bar with every command and its key (menubar.js): the
//                Mac's along the top of the screen, Linux's in the window
//                (Alt shows it), and on Windows one the page draws, shown
//                when Alt is tapped
//   systemFonts  Paint's Text tool lists the fonts installed on the computer
//                (JEditorNative.fonts), in its Font picker; the web asks the
//                browser (queryLocalFonts, Chrome and Edge) and else has
//                Paint's five (paint-editor.js: loadFonts)
//   appReset     Settings → Troubleshooting (reset.js): after the page has
//                cleared what it keeps, the app clears its browser caches
//                and, for Reset jEditor, its own files (window place, last
//                folder: src/AppReset.cs, mac/main.js RESET_FILES), then
//                restarts (JEditorNative.resetApp). The web reloads instead
//   engineHeic   the engine does HEICs too, grid thumbnails and the viewer's
//                picture (libheif, with libde265; its DLLs beside the
//                engine's), natively and on every core, rather than the
//                page's decoder (the fallback)
//
// Files: an app may give the page folder handles of its own (mac/handles.js,
// for web views without File System Access). Those say a file's size and
// date without reading it: Host.stat(handle). Elsewhere it's getFile().
//
// Wording that names the system's own things comes from here too: in a
// text, {files} is Explorer, Finder or Files, {computer} this PC or this Mac, and
// {bin} where deleted photos go. On a Mac, keys are said the Mac's way:
// "Ctrl+Z" is "⌘Z" (the keys themselves already work with ⌘).


const Host = {
    get() {
        return window.JEditorNative || null;
    },

    // 'windows', 'mac' or 'linux' (an app), or 'web'
    platform() {
        const n = this.get();
        return n ? (n.platform || 'windows') : 'web';
    },

    has(feature) {
        const n = this.get();
        return !!n && Array.isArray(n.features) && n.features.includes(feature);
    },

    // A file's size and date → { size, lastModified }, without reading it
    // where the handle can say (the app's own handles: stat()); else from
    // getFile(), which with Chromium's handles doesn't read the file either
    stat(handle) {
        return typeof handle.stat === 'function' ? handle.stat() : handle.getFile();
    },

    mac() {
        const p = this.platform();
        if (p !== 'web') return p === 'mac';
        return /Mac/i.test(navigator.platform || navigator.userAgent || '');
    },

    words() {
        const app = !!this.get();
        const mac = this.mac();
        const linux = this.platform() === 'linux';
        return {
            files: mac ? 'Finder' : linux ? 'Files' : 'Explorer',
            computer: !app || linux ? 'this computer' : mac ? 'this Mac' : 'this PC',
            bin: this.has('recycle') ? (mac ? 'the Trash' : 'the Recycle Bin')
                : app ? 'jEditor\'s trash' : 'the trash in .jeditor'
        };
    },

    // "Show in {files}" → "Show in Finder"; on a Mac, "Ctrl+Z" → "⌘Z"
    say(text) {
        const w = this.words();
        return this.keys(String(text).replace(/\{(files|computer|bin)\}/g, (m, k) => w[k]));
    },

    // On a Mac: "Ctrl+Z" → "⌘Z", "Ctrl+Shift+Z" → "⇧⌘Z", "Ctrl+click" →
    // "⌘-click". Ctrl+wheel stays: zooming takes the Ctrl key (or a pinch)
    // there too.
    keys(text) {
        if (!this.mac()) return text;
        return text.replace(/\bCtrl\+(Alt\+|Shift\+)?(click\b|wheel\b)?/g, (m, mod, word) => {
            if (word === 'wheel') return m;
            const pre = mod === 'Shift+' ? '⇧' : mod === 'Alt+' ? '⌥' : '';
            return word ? `${pre}⌘-${word}` : `${pre}⌘`;
        });
    },

    // Once, as the page starts: hides what the app can't do (data-needs="scan")
    // and puts this system's words into the page's texts and tooltips
    apply(root = document.body) {
        // For the look of each app (tokens.css: data-platform)
        document.documentElement.dataset.platform = this.platform();
        root.querySelectorAll('[data-needs]').forEach(el => {
            if (!el.dataset.needs.split(/\s+/).every(f => this.has(f))) el.classList.add('host-missing');
        });
        const said = /\{(files|computer|bin)\}|\bCtrl\+/;
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode: n => said.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP
        });
        for (let n = walk.nextNode(); n; n = walk.nextNode()) n.nodeValue = this.say(n.nodeValue);
        for (const attr of ['title', 'aria-label', 'placeholder', 'data-native-text', 'data-native-title']) {
            root.querySelectorAll(`[${attr}*="{"], [${attr}*="Ctrl+"]`).forEach(el => el.setAttribute(attr, this.say(el.getAttribute(attr))));
        }
    }
};
