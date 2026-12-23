// Every surface of jEditor, for survey.js: [area, name, where to start,
// what opens it (run in the page), the part to measure, options].
// Start: 'home' (no project), 'grid' or 'photo' (a project open),
// 'first' (the first time it's opened). Options: { wait, hover, na }.
const K = (id) => `app.keyHandlers()[${JSON.stringify(id)}]();`;
const D = '.dialog-overlay:not(.hidden)';
const sel2 = `app.selection = new Set([app.files[1], app.files[2]]); app.updateSelectionUI();`;
const click = (s) => `document.querySelector(${JSON.stringify(s)}).click();`;
const wait = (ms) => `await new Promise(r => setTimeout(r, ${ms}));`;
const adjust = K('edit.adjust') + wait(1300);
const paint = K('edit.paint') + wait(1300);
const menuAt = (items) => `app.openContextMenu(${items}, 300, 120);`;
const rclick = (s, n = 0) => `{ const t = document.querySelectorAll(${JSON.stringify(s)})[${n}], r = t.getBoundingClientRect(); t.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + Math.min(30, r.width / 2), clientY: r.top + Math.min(12, r.height / 2) })); }`;
const M = '#context-menu';
// Three USB drives, for exporting to several at once
const drives = `JEditorNative.features.push('severalDrives'); window.__drives = [['E', 'Anna'], ['F', 'Ben'], ['G', 'Cleo']].map(([l, n]) => ({ path: l + ':\\\\', name: n + ' (' + l + ':)', kind: 'usb', total: 64e9, free: 60e9 })); await Places.refresh();`;
const bar = (name) => `MenuBar.open(); ${wait(150)} MenuBar.openMenu(${JSON.stringify(name)});`;
const settings = (p) => `app.toggleCustomizePanel(true); ${wait(250)} ${click(`.settings-nav [data-page="${p}"]`)}`;
const pane = (word) => `[...document.querySelectorAll('#adj-panes [role=tab]')].find(b => b.title.startsWith(${JSON.stringify(word)})).click();`;
const adjSec = (word) => adjust + `for (const d of document.querySelectorAll('#adj-panel details')) d.open = new RegExp(${JSON.stringify(word)}).test(d.querySelector('summary').textContent); ${wait(200)} [...document.querySelectorAll('#adj-panel details')].find(d => d.open).scrollIntoView({ block: 'start' });`;
const tool = (t) => paint + `PaintEditor.setTool(${JSON.stringify(t)});`;

module.exports = [
    // ---- Home and the first time ----
    ['Home', 'Welcome card', 'first', '', 'body'],
    ['Home', 'Home, nothing opened yet', 'home', '', '#drop-zone'],
    ['Home', 'Home, with recent projects', 'grid', `await app.closeFolder(); ${wait(1500)}`, '#drop-zone'],
    ['Home', 'Before you open a folder', 'home', `FirstOpen.welcome();`, '.first-open'],
    ['Home', 'How should this project save edits?', 'grid', `UI.confirm({ title: 'How should Summer trip save edits?', message: 'Keep in jEditor: your photos stay as they are.', ok: 'Keep in jEditor' });`, D],
    ['Home', 'Open a folder', 'home', `OpenCard.open(); ${wait(900)}`, D],
    ['Home', 'Project picker', 'grid', `Picker.open(document.querySelector('.sb-card-name'));`, '#sb-picker'],
    ['Home', 'Home gear menu', 'home', `document.querySelector('.home-bar button').click();`, 'body'],
    ['Home', 'Tour, first stop', 'grid', `Tour.start(); ${wait(900)}`, '.tour-card'],
    ['Home', 'Converting from Home', 'home', `Convert.run = { start: true, format: 'avif', list: { length: 120 }, done: 34, saved: 31457280, busyMs: 61200, paused: false, stopped: false }; Convert.paintStart();`, '#drop-zone'],
    // ---- Photos ----
    ['Photos', 'Grid', 'grid', '', '#main-interface'],
    ['Photos', 'Grid, two selected', 'grid', sel2, '#main-interface'],
    ['Photos', 'Grid by folder', 'grid', `[...document.querySelectorAll('.seg button')].find(b => b.textContent.trim() === 'Folders' && b.offsetParent).click();`, '#main-interface'],
    ['Photos', 'Search, nothing found', 'grid', `Flags.focusSearch(); ${wait(300)} { const i = document.activeElement; if (i && 'value' in i) { i.value = 'zzz'; i.dispatchEvent(new Event('input', { bubbles: true })); } } ${wait(600)}`, 'body'],
    ['Photos', 'Empty folder', 'grid', `await Places.open('D:\\\\Orders\\\\Empty'); ${wait(900)}`, 'body'],
    ['Photos', 'Single photo', 'photo', '', '#main-interface'],
    ['Photos', 'Single photo, sidebar closed', 'photo', K('folders.rail'), '#main-interface'],
    ['Photos', 'Zoomed to 100%', 'photo', `app.zoomBy(3);`, '#main-interface'],
    ['Photos', 'More (⋯) drawer', 'photo', click('#btn-more'), '#header-controls'],
    ['Photos', 'Info', 'photo', K('view.info'), '#info-panel'],
    ['Photos', 'Info, editing', 'photo', K('view.info') + wait(500) + `[...document.querySelectorAll('#info-panel button')].find(b => b.textContent.trim() === 'Edit').click();`, '#info-panel'],
    ['Photos', 'Notes', 'photo', K('view.notes'), '#notes-panel'],
    ['Photos', 'Notes menu', 'photo', K('view.notes') + wait(400) + menuAt(`Notes.menuItems()`), M],
    ['Photos', 'Undo history', 'photo', `app.rotateCurrent(90); ${wait(700)}` + K('edit.history'), '#history-panel'],
    ['Photos', 'Full screen', 'photo', `document.documentElement.classList.add('fullscreen');`, '#main-interface'],
    ['Photos', 'Slideshow', 'photo', K('view.slideshow'), 'body'],
    ['Photos', 'Find anything', 'grid', `Palette.open();`, '#palette'],
    ['Photos', 'Find anything, typed', 'grid', `Palette.open(); { const i = document.getElementById('palette-input'); i.value = 'rot'; i.dispatchEvent(new Event('input')); }`, '#palette'],
    ['Photos', 'Message (toast) with Undo', 'photo', `app.showToast('Rotated 3 photos', 60000, null, { label: 'Undo', run() {} });`, '.toast'],
    ['Photos', 'Working (task pill)', 'photo', `app.beginTask('x', 'Loading 240 photos…');`, 'body'],
    ['Photos', 'Find duplicates', 'grid', K('app.dupes') + wait(1500), '#dupes-panel'],
    // ---- Crop ----
    ['Crop', 'Crop and straighten', 'photo', K('edit.crop') + wait(700), '#crop-editor'],
    ['Crop', 'Crop, loupe on', 'photo', K('edit.crop') + wait(700) + `CropEditor.setLoupe(true);`, '#crop-editor'],
    // ---- Adjust ----
    ['Adjust', 'Edit: histogram, basic', 'photo', adjust, '#adjust-editor'],
    ['Adjust', 'Tone curve', 'photo', adjSec('curve'), '#adj-panel'],
    ['Adjust', 'Color mixer', 'photo', adjSec('mixer'), '#adj-panel'],
    ['Adjust', 'Color grading', 'photo', adjSec('grading'), '#adj-panel'],
    ['Adjust', 'Detail', 'photo', adjSec('Detail'), '#adj-panel'],
    ['Adjust', 'Geometry', 'photo', adjSec('Geometry'), '#adj-panel'],
    ['Adjust', 'Effects', 'photo', adjSec('Effects'), '#adj-panel'],
    ['Adjust', 'Restore', 'photo', adjust + pane('Restore'), '#adj-panel'],
    ['Adjust', 'Heal', 'photo', adjust + pane('Heal'), '#adj-panel'],
    ['Adjust', 'Masks, none yet', 'photo', adjust + pane('Masks'), '#adj-panel'],
    ['Adjust', 'Masks, one open', 'photo', adjust + pane('Masks') + wait(200) + `[...document.querySelectorAll('#adj-panel button')].find(b => b.textContent.trim() === 'Radial').click(); ${wait(500)}`, '#adj-panel'],
    ['Adjust', 'Before', 'photo', adjust + `[...document.querySelectorAll('#adjust-editor button')].find(b => b.textContent.trim() === 'Before').click();`, '#adjust-editor'],
    ['Adjust', '⋯ menu', 'photo', adjust + menuAt(`Adjust.moreItems()`), M],
    ['Adjust', 'Looks menu', 'photo', adjust + menuAt(`Adjust.lookItems()`), M],
    ['Adjust', 'Presets menu', 'photo', adjust + menuAt(`Adjust.presetItems()`), M],
    ['Adjust', 'Section right-click', 'photo', adjust + rclick('#adj-panel summary, #adj-panel .adj-sec-head'), M],
    ['Adjust', 'Strip right-click', 'photo', adjust + menuAt(`AdjustSync.stripItems()`), M],
    ['Adjust', 'Sync adjustments', 'photo', `AdjustSync.open(app.files[0], app.files.slice(1, 4), { adj: { exposure: 1 } });`, '#sync-panel'],
    // ---- Paint ----
    ['Paint', 'Brush', 'photo', tool('brush'), '#paint-editor'],
    ['Paint', 'Text', 'photo', tool('text'), '#paint-editor'],
    ['Paint', 'Selection', 'photo', tool('rect-select'), '#paint-editor'],
    ['Paint', 'Shape', 'photo', tool('rect'), '#paint-editor'],
    ['Paint', 'Fill', 'photo', tool('fill'), '#paint-editor'],
    ['Paint', 'Move', 'photo', tool('move'), '#paint-editor'],
    ['Paint', '⋯ menu', 'photo', paint + menuAt(`PaintEditor.moreItems()`), M],
    ['Paint', 'Layer right-click', 'photo', paint + menuAt(`PaintEditor.layerItems(0)`), M],
    ['Paint', 'Adjustment layers menu', 'photo', paint + menuAt(`PaintEditor.adjItems()`), M],
    ['Paint', 'Filters menu', 'photo', paint + menuAt(`PaintEditor.adjItems(true)`), M],
    ['Paint', 'Brushes menu', 'photo', paint + menuAt(`PaintEditor.brushItems()`), M],
    ['Paint', 'Color right-click', 'photo', paint + rclick('#paint-palette button'), M],
    ['Paint', 'New canvas', 'grid', `Blank.open();`, '#blank-panel'],
    // ---- Menus ----
    ...['File', 'Edit', 'View', 'Photo', 'Help'].map(n => ['Menus', `Menu bar: ${n}`, 'grid', bar(n), '.menu-bar, #context-menu']),
    ['Menus', 'Menu bar: Adjust', 'photo', adjust + bar('Adjust'), '.menu-bar, #context-menu'],
    ['Menus', 'Menu bar: Layer', 'photo', paint + bar('Layer'), '.menu-bar, #context-menu'],
    ['Menus', 'Menu bar: Select', 'photo', paint + bar('Select'), '.menu-bar, #context-menu'],
    ['Menus', 'Photo right-click, grid', 'grid', rclick('#grid-view .grid-item', 3), M],
    ['Menus', 'Photo right-click, two selected', 'grid', sel2 + rclick('#grid-view .grid-item', 2), M],
    ['Menus', 'Photo right-click, single', 'photo', rclick('#image-container'), M],
    ['Menus', 'Selection ⋯ menu', 'grid', sel2 + menuAt(`app.selectionMoreItems()`), M],
    ['Menus', 'Toolbar right-click', 'grid', rclick('#header-controls'), M],
    ['Menus', 'Sort menu', 'grid', `document.getElementById('sort-mode').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));`, M],
    ['Menus', 'Project ⋯ menu', 'grid', menuAt(`Places.cardItems()`), M],
    ['Menus', 'Folder right-click', 'grid', menuAt(`Folders.contextItems('Coast')`), M],
    ['Menus', 'Drive or place right-click', 'grid', rclick('#sb-places [data-path]'), M],
    ['Menus', 'Flag right-click', 'grid', `Flags.apply('star', [app.files[0]]); ${wait(300)}` + menuAt(`Flags.listItems('star')`), M],
    ['Menus', 'Unsaved menu', 'grid', menuAt(`Unsaved.menuItems()`), M],
    ['Menus', 'Mode chip menu', 'photo', K('folders.rail') + adjust + `{ const c = document.getElementById('mode-chip-float'); if (c) c.click(); }`, '.mode-menu'],
    ['Menus', 'Tooltip', 'photo', '', '.tip, #tip', { hover: '#btn-crop' }],
    // ---- Dialogs ----
    ['Dialogs', 'Question', 'grid', `UI.confirm({ title: 'Delete 3 photos?', message: 'They go to the Recycle Bin. Ctrl+Z puts them back.', danger: true });`, '#ui-dialog'],
    ['Dialogs', 'Name to type', 'grid', `UI.prompt({ title: 'New folder', message: 'Name the folder', value: 'Untitled folder' });`, '#ui-dialog'],
    ['Dialogs', 'Error', 'grid', `UI.alert({ title: "Couldn't read the card", message: 'The device is not ready.' });`, '#ui-dialog'],
    ['Dialogs', 'Rename', 'grid', sel2 + K('edit.rename'), '#rename-panel'],
    ['Dialogs', 'Move to…', 'grid', sel2 + K('edit.moveTo'), '#folder-picker'],
    ['Dialogs', 'Already there', 'grid', `Folders.askClash({ file: app.files[0], existing: app.files[1], dest: 'Coast', copy: false, canReplace: true, rest: 2, keepName: '01 Forest (2).jpg' });`, '#folder-clash'],
    ['Dialogs', 'New folder', 'grid', K('folders.new'), D],
    ['Dialogs', 'Export: copies', 'grid', `Export.open({ files: app.files.slice(0, 3) }); ${wait(600)}`, '#export-panel'],
    ['Dialogs', 'Export: a section open', 'grid', `Export.open({ files: app.files.slice(0, 3) }); ${wait(600)} for (const k of [2, 3]) { const b = document.querySelectorAll('#export-panel .ex-sec-head')[k]; if (b) b.click(); await new Promise(r => setTimeout(r, 150)); }`, '#export-panel'],
    ['Dialogs', 'Export: USB drive', 'grid', `Export.open({ files: app.files.slice(0, 3) }); ${wait(600)} document.querySelectorAll('#ex-tabs button')[1].click(); ${wait(500)}`, '#export-panel'],
    ['Dialogs', 'Export: several drives', 'grid', drives + `await Export.openDrive({ drive: window.__drives[0], files: app.files.slice(0, 5) }); ${wait(500)} [...document.querySelectorAll('#export-panel [role=checkbox], #export-panel input[type=checkbox]')].slice(1, 3).forEach(b => b.click()); ${wait(300)}`, '#export-panel'],
    ['Dialogs', 'Exporting to several drives', 'grid', drives + `ExportDrives.job = { app, running: true, stop: false, files: app.files.slice(0, 5), to: window.__drives.map((drive, n) => ({ drive, state: ['done', 'going', 'failed'][n], part: 0, done: new Set([0, 1, 2, 3, 4].slice(0, 5 - n)), skipped: 0, bad: 0, error: n === 2 ? 'It isn\\'t plugged in' : null })) }; ExportDrives.show();`, '#drives-panel'],
    ['Dialogs', 'Export: disc', 'grid', `Export.open({ path: 'D:\\\\Orders\\\\Summer trip', tab: 'disc' }); ${wait(900)}`, D],
    ['Dialogs', 'Convert', 'grid', `Convert.open({}); ${wait(2200)}`, '#cv-panel'],
    ['Dialogs', 'Part of a project', 'grid', `document.getElementById('order-prompt').classList.remove('hidden');`, '#order-prompt'],
    ['Dialogs', 'Import from a card', 'grid', `document.getElementById('import-panel').classList.remove('hidden');`, '#import-panel'],
    ['Dialogs', 'Stored projects', 'grid', `Stored.open(); ${wait(500)}`, '#stored-panel'],
    ['Dialogs', 'Keyboard shortcuts', 'grid', K('app.shortcuts'), '#shortcuts-panel'],
    ['Dialogs', "What's new", 'grid', `app.toggleWhatsNew();`, D],
    ['Dialogs', "What's new: the cards", 'grid', `Highlights.open(); ${wait(700)}`, '.hl-overlay'],
    ['Dialogs', 'Guide', 'grid', `Guide.open();`, '.guide'],
    ['Dialogs', 'Permissions (Mac)', 'grid', `{ const p = document.getElementById('permissions-panel'); p.removeAttribute('data-needs'); p.classList.remove('host-missing', 'hidden'); }`, '#permissions-panel'],
    ['Dialogs', 'Debug console', 'grid', K('app.debug'), 'body'],
    // ---- Settings ----
    ...[['general', 'General'], ['appearance', 'Appearance'], ['toolbar', 'Toolbar & keys'], ['messages', 'Messages'], ['projects', 'Projects'], ['experimental', 'Experimental'], ['updates', 'Updates']]
        .map(([p, n]) => ['Settings', n, 'grid', settings(p), '#settings-panel']),
    ['Settings', 'Auto crop (experiment on)', 'grid', `Experiments.set('auto-crop', true); ` + settings('autocrop'), '#settings-panel'],
    // ---- Scan and Camera ----
    ['Scan and Camera', 'Scan, setup', 'grid', `Scan.open(); ${wait(900)}`, '#dev-dock'],
    ['Scan and Camera', 'Scan, preview of the glass', 'grid', `Scan.open(); ${wait(700)} { const s = Scan.el('scan-device'); s.selectedIndex = 1; s.dispatchEvent(new Event('change')); } ${wait(400)} Scan.previewGlass(); ${wait(1500)}`, '#dev-dock'],
    ['Scan and Camera', 'Scanning', 'grid', `window.__scanHold = new Promise(() => {}); Scan.open(); ${wait(700)} Scan.start({}); ${wait(1500)}`, '#dev-dock'],
    ['Scan and Camera', 'No scanners', 'grid', `window.__scanners = { devices: [], problems: [] }; Scan.open(); ${wait(900)}`, '#dev-dock'],
    ['Scan and Camera', 'Camera, setup', 'grid', `Camera.open(); ${wait(900)}`, '#dev-dock'],
    ['Scan and Camera', 'Camera, shooting', 'grid', `Camera.open(); ${wait(900)} Camera.el('cam-go').click(); ${wait(1300)}`, '#dev-dock'],
    // ---- What the survey can't open ----
    ['Not in this survey', 'Window title bar and native file dialogs', '', '', '', { na: 'drawn by the system' }],
    ['Not in this survey', "Mac's own menu bar and toolbar", '', '', '', { na: 'needs a Mac' }],
    ['Not in this survey', 'Mini window (Scan and Camera, popped out)', '', '', '', { na: 'its own window: app/mini.html' }],
    ['Not in this survey', 'Themes', '', '', '', { na: 'paused' }]
];
