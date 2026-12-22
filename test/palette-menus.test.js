// Find anything (app/palette.js) has every menu's commands. It reads the
// menus' own rows, so a row added to one is found with nothing to do; this
// is for a menu that's new. Every openContextMenu( in app/ is one of these:
// read by Find anything (Palette.menus), or left out, with why. One that
// isn't listed fails. (That what's read is all there: test/native.test.js.)
//
//   node test/palette-menus.test.js

const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', 'app');
const palette = fs.readFileSync(path.join(APP, 'palette.js'), 'utf8');
let failed = 0;
const check = (name, ok, detail = '') => {
    console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${ok || !detail ? '' : ': ' + detail}`);
    if (!ok) failed++;
};

// [file, how the call starts, what palette.js reads it with (a string that
// has to be in it) or { not: why it's left out }]
const MENUS = [
    ['adjust.js', 'this.moreItems()', 'Adjust.moreItems()'],
    ['adjust.js', '[[`Reset ${sec.dataset.resetName}`', 'Adjust.resetSection('],
    ['adjust.js', 'this.lookItems()', 'Adjust.lookItems()'],
    ['adjust.js', 'this.presetItems()', 'Adjust.presetItems()'],
    ['modes.js', 'AdjustSync.stripItems()', 'AdjustSync.stripItems()'],
    ['paint-editor.js', 'this.moreItems()', 'ed.moreItems()'],
    ['paint-editor.js', 'items, r.right + 6', 'this.paintTools()'],
    ['paint-editor.js', 'this.layerItems(i)', 'ed.layerItems(ed.cur)'],
    ['paint-editor.js', 'this.groupItems(g)', 'ed.groupItems('],
    ['paint-editor.js', "[['Use for the brush'", { not: 'for the color that was right-clicked' }],
    ['paint-editor.js', "[['Unlock the photo'", { not: 'for the photo\'s own row in Layers, on its lock too' }],
    ['script.js', 'this.selectionMoreItems()', 'a.selectionMoreItems()'],
    ['script.js', 'rows, e.clientX', 'a.elements.headerControls'], // which buttons the toolbar shows: the buttons, and Settings: Toolbar buttons
    ['script.js', 'items, e.clientX', 'a.KEY_ACTIONS'], // on Crop's, Adjust's or Paint's photo: all keys' commands
    ['script.js', 'Folders.contextItems(', 'Folders.contextItems('],
    ['script.js', 'this.buildContextItems(', 'a.buildContextItems('],
    ['start.js', "[\n                ['Scan…'", "Start.captureInto('scan')"],
    ['start.js', 'items, r.right - 260', "'project.new'"], // Settings' menu on Home: Settings, Help and Startup's
    ['start.js', 'list.map(rec', { not: 'which project opens first: Settings: Startup' }],
    ['flags.js', 'this.listItems(', 'Flags.listItems('],
    ['unsaved.js', 'items, r.left', 'Unsaved.menuItems()'],
    ['notes.js', 'this.menuItems()', 'Notes.menuItems()'],
    ['places.js', "[['New project…'", 'Places.newProject()'],
    ['places.js', 'items, e.clientX', 'Places.cardItems()'],
    ['places.js', 'this.cardItems()', 'Places.cardItems()'],
    ['places.js', 'drives.map(', "tab: 'usb'"],
    ['places.js', 'places.projectItems(', { not: 'for the project right-clicked in the picker; projects are found by name' }],
    ['menubar.js', 'rows, ', 'MenuBar.items('],
    ['convert.js', '[', 'Convert.choosePhotos()'],
    ['themes.js', 'items, r.left', { not: 'the themes\' menu bars, frozen: their commands are the menu bar\'s' }],
    ['export.js', 'items, r.left', { not: 'a choice inside the Export window' }],
    ['meta-editor.js', 'items, r.right', { not: 'inside the metadata window' }],
    ['devdock.js', '[', 'DevDock.commands('] // Pop out; its tick for when jEditor is minimized is only there
];

const used = new Set();
const unknown = [];
for (const file of fs.readdirSync(APP).filter(f => f.endsWith('.js') && f !== 'changelog.js')) {
    const src = fs.readFileSync(path.join(APP, file), 'utf8').replace(/\r\n/g, '\n');
    for (const m of src.matchAll(/\bopenContextMenu\(/g)) {
        const args = src.slice(m.index + m[0].length);
        if (/^items, x, y, opts/.test(args)) continue; // where it's made
        const i = MENUS.findIndex(([f, start]) => f === file && args.startsWith(start));
        if (i < 0) unknown.push(`${file}:${src.slice(0, m.index).split('\n').length}`);
        else used.add(i);
    }
}
check('every menu is one Find anything reads, or is left out here with why', !unknown.length,
    `${unknown.join(', ')}: add it to Palette.menus (app/palette.js) and to MENUS here`);
const gone = MENUS.filter((m, i) => !used.has(i)).map(m => `${m[0]} ${m[1]}`);
check('every menu listed here is still there', !gone.length, gone.join('; '));
const unread = MENUS.filter(m => typeof m[2] === 'string' && !palette.includes(m[2])).map(m => `${m[0]} ${m[1]} (${m[2]})`);
check('palette.js reads each one it should', !unread.length, unread.join('; '));

console.log(failed ? `\n${failed} check(s) failed` : '\nAll passed');
process.exit(failed ? 1 : 0);
