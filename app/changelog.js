// What's new, newest first. Shown in the app (What's New) and used as the
// GitHub release notes. Every version bump needs an entry here: the tests
// check that the first entry is the current APP_VERSION.
// Text between `backticks` is shown as a key. beta: only ever a beta, never
// released; the release after it says what it had too (its notes).
//
// 2.0's and 2.1's lines each say what they are, for What's new's cards to
// count (highlights.js), so the numbers there can't go stale: { card: '…' }
// is told by one of its cards, { big: '…' } is a big upgrade and
// { polish: '…' } polish or a fix (a line added to 2.1 says which too:
// test/ui.test.js checks). They're plain lines again below, as every other
// entry's are, with what each is in kinds. What only the apps have is in
// needs (CHANGELOG_NEEDS, below).

const CHANGELOG = [
    {
        // 2.1: new features. Its lines each say what they are, as 2.0's
        // did: { card } told by one of What's new's cards (highlights.js),
        // { big } a big upgrade, { polish } polish or a fix
        version: '2.1.0', date: '2026-12-15',
        items: [
            { polish: 'Quicker and easier to hit: everything that moves uses the same short timings, Adjust\'s highlight glides to the part you choose, and small controls (the sidebar\'s arrows, eject, the sliders) take a click a little past their edges.' },
            { polish: 'In dark, Adjust\'s histogram is soft gray where the colors meet, not solid white.' },
            { polish: 'Paint\'s panel matches Adjust\'s: layers are plain rows with the one you\'re on in soft blue, the colors are round, and more layers fit.' },
            { polish: 'Adjust\'s panel is calmer and fits more: its four parts are one switch, the sliders sit closer together, and Look and the quick fixes are soft pills. The levels\' end handles show whole, a color wheel\'s lightness slider sits under its own wheel, and the curve is redrawn when you go from light to dark.' },
            { polish: 'The film strip is slimmer and shows every photo whole, at its own shape, close together on the photo\'s own background, so the photo above it is bigger. Drag its edge for a taller one, and double-click the edge for its usual height.' },
            { polish: 'Your accent color shows where you are, everywhere: the mode you\'re in, the folder the grid shows, a panel\'s tab. Words to press are that color too, icons are one even weight, and the panels\' headings are easier to pick out.' },
            { polish: 'Menus are as compact as the pills they open beside, so a long one fits a small window, and Export\'s list is tighter too. Comfortable (Settings → Appearance → Density) and touch screens keep the taller rows.' },
            { polish: 'The menu bar opens a menu again on the first click: shut by clicking its name, the next click on that name did nothing.' },
            { polish: 'Richer glass: more of the photo\'s own color glows through the pills and the menus, with a softer edge and light from above. The words on it read as well as before, and Settings → Glass still makes it clearer, frostier or solid.' },
            { polish: 'Photos in the grid look like prints: softly rounded and lifted off the page, closer together and larger, and one rises a little under the pointer. The ring, the tick and the flags are on the photo itself, not in the corners of the square round it.' },
            { polish: 'The sidebar floats: a round-cornered panel a little in from the window\'s edges, to match the pills and Adjust\'s and Paint\'s panels. Everything in it is where it was, and it still drags wider or narrower from its edge.' },
            { polish: 'Compact is more compact: the pills, buttons and sidebar rows are smaller and sit closer to the edges, so your photos are bigger. The words are the same size. Comfortable (Settings → Appearance → Density) keeps the bigger controls, and touch screens do too.' },
            { big: 'Scan and Camera share a panel down the right of the window instead of floating over the photos: a switch at the top goes from one to the other, the photos move over to make room, its edge drags to resize it (double-click for its usual width), and › folds it to a slim rail with its button and count (it\'s the rail in Adjust, Paint and Crop too). Its buttons float as glass over what\'s in it. Show each new photo is a switch that\'s always in view. Pop out moves the whole panel into a window that stays on top of every app and snaps to the screen\'s edges (drag its edges to resize it), and the photos take the full width, so a scan or a shoot keeps going with jEditor minimized: minimizing jEditor while it\'s working pops it out by itself, and popping it in (or bringing jEditor back) docks it again.' },
            { polish: 'Find anything (`Ctrl+F` or `Ctrl+K`) has every command: whatever a menu, a right-click menu, the toolbar or Home can do is there by name, with its key, New project, Rename several and Clean up folder among them, and so is each part of Settings, which opens at the right place. In Adjust it finds the sections and looks, in Paint every tool and layer command. What only applies sometimes, like Discard edit, shows only when it does.' },
            { polish: 'Every project on Home has a picture: one whose photos are only in its folders shows those, one whose pictures were never kept (or were lost) gets them made from the folder, an empty folder shows a folder, and a project on a drive that isn\'t plugged in shows what it had, dimmed.' },
            { polish: 'Photos dropped in the folder they\'re already in stay as they are: nothing is moved or copied, no "keep both" copies and no message, in the sidebar, the grid and the other windows.' },
            { big: 'Export to several drives at once, for giving the same photos to several people: with more than one USB drive or card plugged in, Export to the drive lists them, and you tick the ones you want. Each drive\'s progress shows as it goes. If one fails or is pulled out, the others carry on, and the report at the end names it, with Retry. Eject all is there when it\'s done.' },
            { polish: 'Keep edits in jEditor, for the open project, is a tick under its ⋯ in the sidebar: ticked, its edits are kept in jEditor; unticked, they\'re saved into the photos as you go. It\'s the same tick in the grid\'s right-click menu, where it was hard to find and its words changed each time.' },
            { polish: 'Tidied up: Adjust\'s sliders use the whole panel and its quick fixes share one row, Export says what it will write in a plain line instead of a tall gray box, icons are the same weight in menus, dialogs and the sidebar as on the toolbar, a dialog\'s buttons and boxes line up, and the faint gray words are easier to read in light.' },
            { big: 'Notes for each project: the notes button at the top right (or N, or Notes in the project\'s ⋯) opens a card to jot down anything about the order, saved as you type, with a dot on the button when a project has notes. They\'re plain text that can be Markdown, with a preview. They\'re kept in jEditor, away from your photos, or as a Notes.md in the project\'s folder if you\'d rather, and Find anything looks in them.' },
            { polish: 'A project\'s edits, flags and notes can\'t be lost to a bad moment: if they couldn\'t be read just as the project opened (being saved again right then, or held by another program), jEditor took them for none and could save over them, and clear out their paint layers. Now it tries again, never writes over what it couldn\'t read, and says so. If they\'re damaged, it keeps a copy.' },
            { polish: 'A project taken off Recents stays off: taken off just after it was opened, while its pictures for Home were still being saved, it could come back.' },
            { polish: 'Clean up always removes everything it says: just after a project opened, while Home\'s pictures of it were still being saved, it could leave the project\'s flags and edits behind and still say it was cleaned up. Now it waits, and says so if it can\'t.' },
            { polish: 'Adjust\'s sliders follow your hand more closely: each step of a drag changes only what\'s different in the panel, instead of having the window work out its look again every time.' },
            { polish: 'Dragging photos shows them as a little stack of their thumbnails with how many, in jEditor and dragged out to Explorer, Finder or another app too, instead of a plain file icon.' },
            { polish: 'Renaming a photo on its tile no longer blanks the window: picking the name\'s text with the mouse started a drag of the photo itself, and the window stopped drawing until it ended.' },
            { polish: 'A painting with more than 16 layers (masks count) saves and exports: it failed with "The image source is detached".' },
            { polish: 'Paint\'s brushes all have the same keys as Adjust\'s, heal, clone, dodge and the rest included: [ and ] size them, Shift+[ and Shift+] soften and harden them, Alt + the wheel over the photo sizes them (Option + scroll on a Mac), and Alt + right-drag (Ctrl+Option + drag on a Mac) sizes them sideways and sets the hardness up and down, shown as they\'ll paint. The plain wheel zooms, as with any tool. The tooltips and the shortcuts list say so.' },
            { polish: 'In the grid, the top bar always names the photo you\'re on: after deleting one, right-clicking one or opening a project at one of its folders, it could still show the last photo\'s name, or "filename.jpg 1 / 50".' },
            { polish: 'Rename several…, under a photo\'s name while you rename it in the top bar, is a small pill of its own, as is what\'s wrong with a name, instead of bare underlined words on the photo: clear over any photo, in light and dark.' },
            { card: 'USB sticks and memory cards stay out of Recent and Home: what\'s opened from one isn\'t kept there, as the stick comes and goes. Right-click the drive in the sidebar and tick Show in Recents and Home to keep that one\'s (remembered for the stick, whatever letter it gets). Hard drives, inside or plugged in, are as before.' },
            { card: 'Export to a drive asks where: Export → USB drive or card, or right-click the drive, opens a small Export to the drive sheet showing what goes and Where, the top of the drive or the last folder used there, with Choose… and New folder. Photos go straight into that folder, never into one jEditor makes up for them; a folder or the project goes in as itself, beside one of the same name. Dragging onto a drive still puts things at its top.' },
            { card: 'Stepping through photos in the viewer is smoother: the film strip follows once a frame instead of holding up every step (each step about 8 times quicker on a slow computer).' },
            { card: 'Scanning from the glass: Keep this area (in the preview, on to start with) keeps the boxes you scanned for that scanner, so Scan more, and the next time you scan, scans them again with no new preview. Several boxes are kept, each still its own photo. A small outline of the glass shows what will be scanned, with New preview to change it.' },
            { card: 'Photos no longer sometimes take a while to sharpen: the photo you\'re on is always made first, with room of its own, and work for photos you\'ve passed is stopped. Hold → through big photos and the one you stop on is sharp in about half the time it took (1.25 s before, while a folder\'s thumbnails were still being made, now about half a second). The folder\'s thumbnails wait while it loads, many more screen-sized previews are kept, and each photo that wasn\'t ready says in the log how long it took and why.' },
            { card: 'Drag photos onto any place in the sidebar: a USB drive or card, a pinned folder, another project or any folder in them. As in Explorer and Finder, on the same drive they move and onto another drive or card they\'re copied; hold Ctrl to copy or Shift to move (on a Mac, Option and ⌘). The same goes for the project\'s own folders. The place says what will happen (Move 3 to Wedding, Copy to Card), and `Ctrl+Z` undoes it. Photos drag from the film strip under a photo too.' },
            { card: 'Drag photos out of jEditor into Explorer, Finder, the desktop or another app, and they arrive as files (copies: the photos stay in the project). An edited photo goes as its file is on disk.' },
            { card: 'The slideshow shows each photo at full quality from the first moment: it waits for the next photo to be ready before moving on (and gets the one after it ready meanwhile), so a blurry stand-in never flashes up first.' },
            { polish: 'Home\'s stacks show their photos every time for a project opened before: the first photos\' thumbnails are made first (not left until the rest of a slow network folder is done), and in the Windows, Mac and Linux apps they\'re kept with the project on the computer too, so a stack never comes back blank.' },
            { polish: 'A turned photo\'s thumbnails always turn too: in a big folder, a photo turned while its thumbnail wasn\'t on screen kept showing the old way round in the grid and the film strip, even after a long while. Every thumbnail (the grid, the film strip, Home and Info) now shows it as it is.' },
            { card: 'Clicking the photo\'s name in the top bar renames it right there, in the grid too (not on its thumbnail), and Rename in Crop, Adjust or Paint edits the name in that mode\'s own name pill, not in a separate window.' },
            { polish: 'The film strip shows only when you look at a photo (and in Adjust and Paint), never over or under the grid, even after leaving full screen in the grid or turning it on there.' },
            { card: 'Export → USB drive or card with photos selected copies just those photos (into a new folder on the drive named after the project), not the whole project. Nothing in the project is moved or changed either way; All of the project is still a choice there.' },
            { big: 'Dust and scratches, made over (Adjust → Restore): one Find dust and scratches button does both, and every speck, hair and scratch it found shows as a close-up in the panel, biggest first. Click one that isn\'t dust and it\'s put back; point at one and it\'s ringed on the photo.' },
            { big: 'Find dust and scratches marks only dust: a speck or scratch alone on a plain part of the photo, as on a sky. It leaves alone leaves and grass, gravel, letters and logos, power lines and poles, and faces (their eyes, catchlights and freckles are theirs). On a scan of a motel sign with a bush, letters, a pole and wires, it put 233 marks where there was no dust; now none, and it still finds the dust on the sky. The surest come first, and Sensitivity sits beside Size and starts low; raise it to look for fainter ones.' },
            { big: 'A much better dust finder: it measures the film\'s grain first, and takes only what stands out from it and from the ring round it. On grainy film it no longer puts spots on the grain (on our test scans, 834 false spots before, 4 now), it finds dust next to an edge in the photo, and it finds hairs too, taking each off along a line.' },
            { big: 'Smart click: in Restore, click a speck or a hair the finder missed and the finder looks round the click, so the spot is just the speck\'s size, or a line follows the hair. A click on a spot takes it off.' },
            { big: 'The brush on the photo is a thin ring its size, black and white so it shows on any photo, instead of the crosshair; `[` and `]` size it. Hold Before (or `\\`) to look at the photo before, until you let go.' },
            { polish: 'Beta builds come less often, each with more in it: a new beta comes out when there\'s something ready to try, not with every change.' },
            { card: 'Renaming one photo is simple again: `F2`, Rename… or a click on its name makes the name a field right there, on its tile or in the name pill, with the name picked out but not its ending. `Enter` renames it, `Esc` leaves it. The Rename tool, with patterns and numbering, is for two or more photos (or Rename several… under the field).' },
            { polish: 'After a rename, the grid no longer jumps back to the top: it stays where it was, and the renamed photo stays selected and in view, even when the sort moves it.' },
            { polish: 'Copies exported into the project, or into a folder inside it, are the project\'s photos and stay: they no longer showed for a moment and then went. Leave them out of the project is off to start with, and a later export doesn\'t copy the copies again.' },
            { card: 'jEditor\'s own folders (`.jeditor` and what\'s in it, and the Windows app\'s jEditor cache folder) never open as a project, however they\'re opened: a short message says what the folder is and offers to open its project instead. They\'re never shown in the grid, the sidebar or the projects lists.' },
            { card: 'Two projects never keep flags and edits for the same photos: a folder inside a project opens as part of it (or not at all: "Just this folder" is gone), and a folder with a project inside it asks whether to open that one or make the whole folder one project, taking in the inner one\'s flags and edits (in the apps, what was kept for it too).' },
            { big: 'View → Show on thumbnails: flags, the edited dot and the unsaved dot can each be hidden on the grid\'s thumbnails (also in Settings → Toolbar & keys). Hidden, they still work: search, filters and the unsaved count are as before.' },
            { card: 'Burning CDs and DVDs, made over: a disc in the drive shows under This PC with its room, a blank one too, as it goes in and out. While it burns there\'s one status, its window, with the stages, a progress bar that moves and the time left (or one pill when it\'s closed). A project too big for one disc is split across as many as it needs by whole folders, each disc titled and numbered, with copies of each, three speeds and a check of each disc after burning, folded away under More options. Between discs it asks for the next one and says what to write on the last; at the end it says how each went. Choose With a CD/DVD player (closed, plays anywhere) or Like a USB flash drive (left open, to add more later).' },
            { polish: 'Labels on buttons, chips and switches sit level with their icons and in the middle of the button, in every font: the filter chip (its × sat high, and it was smaller than All photos and Folders beside it), the count on the selection pill, the flag list, Settings\' switches and the dialogs\' buttons. The duplicates chip\'s × matches the filter chip\'s.' },
            { polish: 'Updates on Windows go in every time: jEditor now ends completely when it closes, instead of sometimes staying behind unseen and keeping its files in use, and the setup ends one that\'s still there. If an update ever doesn\'t finish, jEditor says so the next time it opens, with Try again.' }
        ]
    },
    {
        version: '2.0.0', date: '2026-11-26',
        items: [
            { polish: 'On macOS 26, Adjust and Paint have one row at the top, as Photos does: the Mac\'s own toolbar has their buttons (Before and after in Adjust, Undo and Redo in Paint), Settings, ⋯ and Done, with the photo\'s name as its title, so the photo gets the room their second row took. The sidebar\'s button is beside the window\'s buttons in every mode.' },
            { polish: 'Customize the Mac\'s toolbar the Mac way: right-click it, or View → Customize Toolbar…, and drag buttons in or out. It\'s the same setting as Settings → Toolbar & keys, which now also chooses which of Adjust\'s and Paint\'s buttons are on their pill, on every platform.' },
            { card: 'Unsaved edits are counted: "12 unsaved" shows how many photos in the project have edits that aren\'t saved over their originals or exported yet, at the bottom of the sidebar, or in a small pill at the bottom left when it\'s closed. Click it to save them over the originals, export them, or show just those photos. Their thumbnails\' dots are amber. Export one and it\'s saved; edit it again and it\'s counted again. Info says when and where each photo was last exported, and Show exported photos finds them; exports you made before this update are found in the project\'s export folder. Nothing warns when you close: the edits are kept.' },
            { polish: 'Hints have jEditor\'s own look: point at a button and, after a moment, its hint comes up in a small glass card, with its key quietly at the right, as the menus show theirs. Once one has shown, the next comes at once as you move along. It sits under the button, above it near the bottom of the window, or beside it in Paint\'s tools, and never off the window; it goes while a button is held, a menu is open or you type or scroll. The keyboard\'s focus shows it too.' },
            { polish: 'Fewer hints: only those that teach something hidden (a key to hold, a double-click), each shown once, the first time it helps. Settings → Messages → Show tips again brings them back.' },
            { card: 'One top in every mode: Photos, Adjust and Paint have the same pills along the top, the modes at the left, the photo\'s name in the middle and the mode\'s own buttons at the right. In Adjust and Paint, Done is a blue button at the end of the name\'s pill and does what `Enter` does: back to Photos, with what you did kept. It slides in as the mode opens, and the pill stays in the middle.' },
            { polish: 'Switching between Photos, Adjust and Paint, the mode arriving fades in. The sidebar is as the new mode has it from the first frame, never flashing in. There\'s no fade with Settings → Animations off or with reduced motion.' },
            { card: 'A new shape in jEditor\'s own look: buttons, text fields, pop-up menus and switches are pills, and a button with only a picture on it is round.' },
            { polish: 'Settings is on the top-right pill in every mode, at its end just before ⋯ (the gear), in Photos, Adjust and Paint. The menu bar that Alt shows is made as the name pill above it is, the same glass, height and type, and slides in from under it, centered where the name pill is.' },
            { polish: 'The photo is never under the pills: at Fit, in Photos\' viewer, Adjust and Paint, it\'s fitted below the pills at the top, with a margin round it. Zoomed in, it fills the window, up to the top and under the panel at the right.' },
            { polish: 'Photos\' viewer: drag the photo with the hand at any zoom, Fit too (two fingers on a Mac\'s trackpad); it stays where you put it until the next photo, `0` or a double-click. At Fit it sits in the middle, and Settings → Toolbar & keys → Photo fills the window height uses the whole height instead, with the top buttons over the photo.' },
            { big: 'Full screen (`F`) is just the photo and its pills: the sidebar and the film strip step aside, and come back as they were when you leave. `Ctrl+B` and the strip\'s button still bring them in.' },
            { card: 'Menus are rounder and simpler: big glass cards with tall rows and a small picture beside each command.' },
            { card: 'Every right-click menu shows the key for each command that has one: Move to `M`, Copy to `Shift+M`, the flips, Turn upright, Sync, Select all, New folder, Full screen and the rest.' },
            { big: 'Windows and Linux: a menu bar with every command in it, File, Edit, View, Photo and Help, each with its key. Tap `Alt` or press `F10` to show it; it hides again when you\'re done. On a Mac the same menus are in the Mac\'s own menu bar.' },
            { big: 'Right-click the photo in Crop, Adjust or Paint for that mode\'s own menu, each command with its key: Crop\'s turns, flips and aspect ratios; Adjust\'s Before and after, Copy and Paste adjustments and Reset; Paint\'s Paste, Select all and the layer\'s menu.' },
            { polish: 'Select photos and a pill comes up at the bottom with the count, Rotate, Move to, Export and Delete; ⋯ has the rest.' },
            { polish: 'The grid\'s size pill matches the other pills, and the viewer\'s buttons and the selection pill come and go smoothly.' },
            { polish: 'The pill at the top right holds Scan, Camera, Crop and Info to start with, and More. Right-click it to choose what it shows; Customize… in Settings puts them in your order.' },
            { polish: 'Info (`I`) is a glass card, as Adjust\'s panel is, and stops above the film strip.' },
            { big: 'Edit a photo\'s information: Edit, at the top of Info (`I`), turns it into a short form for the title, caption, keywords, rating, author, copyright, date taken and place. It\'s saved into the photo without touching the picture (for a RAW, in an .xmp file beside it, as Lightroom does), so other apps see it too. Select several photos to change them all at once: a field that differs between them says Mixed and is left as each has it unless you change it. `Ctrl+Z` puts it back.' },
            { big: 'Dates for scans: ⋯ beside Taken in Info\'s Edit sets one date for a whole selection, shifts the dates by an amount (for a camera whose clock was wrong), or numbers them in the grid\'s order from a start time, a minute apart or any step, so a scanned order sorts as it was scanned. It shows the new dates first, and one `Ctrl+Z` puts them back.' },
            { polish: 'All fields… in Info\'s Edit shows every EXIF, IPTC and XMP field a photo has, to change, add or remove, with Find a field. Presets keep an author, a copyright and keywords to fill in on other photos.' },
            { polish: 'Showing and hiding the sidebar beside Adjust and Paint, or Info beside the grid, is quicker: the photo and the grid are laid out once, not on every frame. With Settings → Animations off, nothing moves at all.' },
            { polish: 'Settings is in grouped rows, each group a rounded card, as in the system\'s own settings. Appearance starts with Match system.' },
            { polish: 'Settings has a General page, first: what jEditor opens with, where your projects and the cache are kept, and Troubleshooting (the debug console, the log, Clear cache and restart, and Reset jEditor). Projects keeps what each project does.' },
            { big: 'Settings → Appearance → Glass strength: how much the glass holds back what\'s behind it, from clear to easy to read over the brightest photo, 25% to start with, so more of the photo shows through. Below 75% a faint shadow behind the words helps them read, and the icons get a little bolder as the glass gets clearer.' },
            { polish: 'Scroll bars are thin and round, with no arrows at their ends, and in a rounded pane they stay inside its corners.' },
            { big: 'Home is a key away from anywhere: `Ctrl+Shift+H` (`⌘⇧H` on a Mac), in Photos, Adjust and Paint, or File → Home. When jEditor opens offers Home, the last project or one you pick, the same in Settings and Home\'s gear menu.' },
            { polish: 'Every dialog has the same look: one backdrop, one set of buttons, and the focus ring only when you use the keyboard.' },
            { polish: 'Plain words throughout: buttons, menus and messages say what they do, in short everyday words and US spelling (color, gray, center), and no other app is named, except in the shortcut sets named after them.' },
            { big: 'jEditor follows the system\'s light or dark to start with, and light is finished: the film strip, Adjust\'s histogram and Crop are light in light mode too.' },
            { polish: 'Find anything with no match says what it looked for and offers every command. A project with no photos yet grays out what needs one and shows a picture of what to do.' },
            { polish: 'The keyboard shortcuts window (`?`) has short names, keys written as the menus write them, and the + to add a key only on the row you point at.' },
            { polish: 'The sidebar\'s switch between Photos, Adjust and Paint is a pill, with the mode you\'re in filled.' },
            { polish: 'Section headings are small and gray, in sentence case, everywhere: File info, Undo history, Flags, the shortcuts\' groups and the scan window.' },
            { big: 'Culling as in the pro photo tools: `P` picks, `X` rejects (the tile dims) and `U` clears both. Needs rescan moves to `Shift+X`. A pick is kept as before, so your projects keep their picks; search for is:picked or is:rejected.' },
            { polish: 'The row of flags and colors in the right-click menu says what each one does, with its key, as you point at it. Left and right move along it.' },
            { big: 'The slideshow is the photo alone on black. A small pill (back, pause, next, seconds on each photo, end) shows when the mouse moves and fades when it rests. `Space` pauses, the arrows step, and `Esc` or a click ends it.' },
            { polish: 'Crop feels better: the handles reach further and grow bolder under the pointer, the thirds and fine grid ease in and out, straightening shows the angle over a ruler and catches at level, and a quarter turn is seen turning.' },
            { polish: 'Crop\'s how-to shows as a small pill the first three times it opens, then fades; the guide keeps it. The bar fits in two rows down to 1024 wide, and Loupe is a filled button when it\'s on.' },
            { polish: 'Scan and Camera ask the first questions first: the scanner, Glass or Feeder, and where the photos go. Resolution, color and the rest fold under one line that says what they\'re set to, with Change…. With the camera\'s live view on, the round shutter (`F12`) is the one way to shoot.' },
            { polish: 'Adjust gives the photo the room: the sidebar starts folded (`Ctrl+B` opens it, and each mode remembers its own), the panel is a floating glass card, and each slider is one row, its name, the slider and its number.' },
            { polish: 'Adjust opens fitted with no zoom pill. Zoom in (`Ctrl`+wheel, a pinch, a double-click or `Ctrl+1`) and the pill comes up; back at Fit, it goes.' },
            { card: 'Adjust: Auto, beside Perspective in Geometry, finds the photo\'s long upright and level lines and sets Vertical and Horizontal so each set comes out straight.' },
            { big: 'Paint: layers fit what\'s on them and grow past the canvas. Move, transform or paste something past the edge and none of it is cut off: it\'s kept, hidden past the canvas and not exported, until you move it back or make the canvas bigger. Moving a whole layer shows the box round what\'s on it, not the whole canvas.' },
            { card: 'Paint: Warp. In Free transform (`Ctrl+T`), Mode → Warp puts a mesh of 16 points over what\'s lifted: drag one to bend it, drag inside to move it all, and Reset takes the bend out. It works on a layer, on what\'s selected, or on text, which becomes pixels.' },
            { polish: 'Paint: finer moves. What\'s moved goes in whole pixels, so it stays crisp and can go one pixel at a time. Snapping pulls from closer (5 pixels on screen, not 8), catches the middles of what\'s on other layers too, and holding `Ctrl` while dragging moves without snapping.' },
            { card: 'Paint: Symmetry. Each brush stroke is painted again mirrored left and right, top and bottom or both, or turned round the middle 3, 4, 6 or 8 times; its lines show faintly while a brush is chosen.' },
            { big: 'Paint: painters\' brushes in the Brush slot. Charcoal and the texture brush paint through a grain fixed to the picture (canvas, paper or sand), watercolor pools at its edges and glazes over what\'s under it, and the mixer blends its color with what it goes over. A pen\'s tilt lays round brushes on their side, and ⋯ → Brushes saves a brush and its settings.' },
            { polish: 'Paint matches Adjust: its panel is the same glass card, with the layers first, and the tool\'s options are a pill at the bottom of the photo. The zoom pill shows only once you zoom in.' },
            { polish: 'Paint: text has Bold and Italic as buttons that stay pressed, and Align as one control of three.' },
            { polish: 'Mac: the sidebar\'s buttons sit beside the traffic lights, in macOS 26\'s own toolbar, with the window\'s title after them, and Find anything is a button there too.' },
            { card: 'Redo in Photos: `Ctrl+Shift+Z` or `Ctrl+Y` (`⌘⇧Z` on a Mac) does again what `Ctrl+Z` took back: a turn, a flip, a crop, a rename, flags, an edit, Write edits to file, a new, renamed or deleted folder, a move or copy, a convert, a delete. The message after an undo has a Redo button, the Undo history shows what Redo does next above its steps, and Edit → Redo is there in Photos now too. Nothing is ever lost: before an undo writes over a photo, its bytes as they are are kept in `.jeditor/originals`, and a redone delete goes to the bin again. Doing something new clears what could be redone.' },
            { card: 'Find anything: `Ctrl+K` (`⌘K` on a Mac), or Find anything… in the Photos ▾ menu, opens one box that finds commands, photos, folders and your other projects as you type, and `Enter` runs the one you pick. It forgives typos and words in any order, says what a command will act on ("3 selected"), shows each command\'s key so you learn it, and puts what you use most first. It works in Photos, Adjust and Paint.' },
            { card: 'Home offers the two ways to start: Open a folder, or New project, which starts with a blank canvas (a size, a background, where to save it) and opens it in Paint. Convert stays a tile beside them, and Scan or Capture, Adjust a photo and Paint a photo are a quiet row underneath.' },
            { card: 'A welcome tour: a walk through the real app, one stop at a time, from the three apps and the sidebar to cropping, Scan, Duplicates and Convert. Each stop lights up its control, and the app keeps working under it, so you can try it. It\'s offered once on Home, and Take the tour is in the gear menu any time.' },
            { card: 'The guide: press `F1` anywhere for cards by topic, each with a little clip of what it does and its keys as they\'re set now, every keyboard shortcut, and a search. Watch the tour again is there too.' },
            { card: 'Home is a table of prints: your last folders lie there as stacks of their own photos (point at one and they fan out), a photo opened on its own is a print called Recent, and click either to open it straight in the grid. Under them, five big tiles start the main jobs: Open a folder, Scan or Capture, Convert, Adjust a photo and Paint a photo. The gear at the top right, beside the version, has Save edits when done and what jEditor opens with: this page, the last project or one you pick.' },
            { polish: 'What\'s new in 2.0 is seven cards, shown once after updating: the six biggest changes, each with a picture of the app and Show me to see where they are, then the rest, with See all for every line.' },
            { polish: 'Open a folder opens a card: search your recent folders and projects as you type, drag a folder in or Browse…, or pick one from Recent or your projects, each with its pictures and how many photos it has. The first time, the Windows, Mac and Linux apps ask where your projects are kept.' },
            { big: 'Windows, Mac and Linux: moving your projects folder (Settings → General → Folders, or Change… at the foot of the Open a folder card), or on Windows the cache folder, moves what\'s in it safely: it checks there\'s room first, copies each project and checks the copy byte for byte before removing the original, and stops without losing anything if a copy fails. You can also leave them where they are. Clear cache… is there too.' },
            { polish: 'Your projects are never lost: in the Windows, Mac and Linux apps the Recent list is kept on the computer too, so after Clear cache, an update or a lost profile they come back on their own and open by their path.' },
            { polish: 'A photo opened from the grid zooms out of its tile into place, and shrinks back into it when you go back to the grid. It\'s off when Settings → Animations is, and with reduced motion.' },
            { polish: 'One film strip in Photos, Adjust and Paint: it looks the same in all three, at the size you dragged it to, with the photos\' flags and pencils, and choosing a photo in it works the same way (in Adjust and Paint it opens in that mode). Hidden in Photos, it\'s hidden in Adjust and Paint too. The file name and location at the bottom left are gone: the name is at the top, and Info (`I`) has where it is.' },
            { card: 'Folders of iPhone photos (HEIC) open much faster: their thumbnails come from the small picture each HEIC carries, and once made they show straight from the cache, so 300 HEICs that took about four minutes to show every time now show in seconds. RAW photos open from the cache sooner too, and resizing the thumbnails in a big folder keeps the ones already drawn.' },
            { card: 'Mac: your Photos library is in the sidebar, under Locations. Open it out like a drive to see Favorites, Recently added and your albums, and click one to look through its photos (or Open, for the whole library). macOS asks once whether jEditor may see it; it\'s in jEditor → Permissions… too.' },
            { big: 'Mac: photos in the Photos library can be edited in jEditor: rotate, crop, Adjust and Paint them as any other. The edit is saved back into Photos on top of the photo as it is now, so edits made before in Photos or another app stay, and Photos keeps the original: its Revert to Original goes back to it. The edit shows in Photos and on your other devices. Renaming, moving and deleting are left to Photos. macOS may ask you to allow each change.' },
            { big: 'Mac: Add to Photos library, on a photo\'s right-click, the selection\'s ⋯ menu and the grid\'s right-click (Add all), puts a project\'s photos into Photos as they are, with their dates and metadata, in an album named after the project: a scan order becomes an album.' },
            { polish: 'Calmer motion in jEditor\'s own look, with a bounce where you touch it: a button or a pill you press gives a little and springs back, and a photo you select bounces with its tick popping in. What only appears stays calm: menus, dialogs, messages and badges fade in without overshooting, and dialogs open a little quicker.' },
            { polish: 'Fixed: coming back to the grid from a photo, the photos at its top and bottom showed whole for a moment, then faded and shrank. The grid\'s photos no longer fade and shrink at its edges as you scroll.' },
            { card: 'The sidebar is docked: it sits against the window\'s left edge, the full height of it, with small gray headings and compact rows, and stays beside the photo when you open one. The project\'s name at its top is a picker: click it to find a project by name, with your recent ones first, then All projects…, New project… and Open a folder…. Recents lists the last projects with how many photos each has, each drive shows how much room is free (red when under a tenth is left), and right-click → Rename… renames a project where it stands, with Undo. In a narrow window it lies over the grid, under the top row, as before.' },
            { polish: 'The sidebar\'s folder trees start folded, and Pinned has only what you pinned in jEditor, not Windows\' own Quick access.' },
            { polish: 'Fixed: a photo with an edit not saved yet (a crop, a turn or adjustments waiting for Save) stayed soft however far you zoomed in. Zoomed in, it\'s now drawn from the photo\'s own pixels with the edit on them, so 100% is sharp and past it you see the pixels as squares, as with any other photo.' },
            { card: 'Export is a proper export window. Copies has sections that stay closed until you need them, each saying what it\'s set to, named as in other photo editors: Photos (now the edited ones too), Export location (with what to do about existing files: choose a new name, overwrite or skip), File naming (the name in pieces: the photo\'s name, the project, the date, a number, with a live example), File settings (format, quality, color space), Image sizing, Metadata and After export (show the folder, eject the drive). The button says how many photos it exports. The six presets are gone: Save as preset… keeps your own settings under a name to pick again. Show preview puts the first photo beside the settings; it\'s off to start with. The line by the buttons says how many photos, about how big, and where they go.' },
            { polish: 'Home\'s stacks are tidier in jEditor\'s own look: each is a deck of the photos themselves, with no white border or tilt, and the photos behind show as dimmed edges above the first. Point at one and the deck opens upward a little, its photos lifting one after another like a wave, without covering the stack beside it. With the keys on a stack, the ring is round the whole stack.' },
            { polish: 'New project asks which kind: a folder for photos (an empty project in your projects folder, ready to scan, shoot or copy into) or a blank canvas (opened in Paint). Home\'s tile, the sidebar\'s New project and the project picker\'s all ask the same.' },
            { polish: 'Right-click the sidebar for New project…: on its empty space, on the Projects or Recents heading, and on a project, in every mode. It asks the same as Home\'s New project.' },
            { polish: 'Adjust: zoomed in past 100%, the photo\'s pixels show as sharp squares, as in Photos\' viewer, instead of being smoothed. At 100% and below it\'s smooth as before.' },
            { polish: 'Exporting copies asks when a file with the same name is already there, as copying files in Windows does: Keep both, Replace or Cancel, with Do this for all when there are more to come. Export location\'s Existing files can still be set to always choose a new name, overwrite or skip.' },
            { polish: 'A refined look, first steps: photos in the grid lie straight on the background, without a dark square behind each one, and what\'s selected has one soft ring. Sliders, headings, switches and buttons are the same in Photos, Adjust, Paint and Settings; dialogs are lighter, with smaller buttons; and the right-click menu shows each command\'s key and keeps the six turn and flip commands under one row, Turn and flip.' },
            { polish: 'Themes are paused for now: they\'re under Settings → Experimental again, off to start with, while the rest of jEditor changes. Turn them on there and the theme you chose comes straight back.' },
            { polish: 'Going back to the grid from a photo, and showing or hiding the folder list, is smoother: the window is no longer drawn again from scratch several times each time.' },
            { polish: 'The sidebar hides when you drag its edge in: past half its narrowest width it snaps away, and drag back out without letting go to keep it. Hidden, it leaves a thin line at the window\'s left edge; drag from the line to bring the sidebar back. `Ctrl+B` and the button work as before, it comes back as wide as it was, and jEditor remembers that it\'s hidden.' },
            { polish: 'The top of the sidebar is one row: Photos, Adjust and Paint as icons at the left (the one you\'re in in your accent color), and the sidebar button and Find anything at the right. Hide the sidebar and the same row stays where it was as a small pill, with the folder pill beside it, so the button to bring the sidebar back is right where you left it. It replaces the mode chip and the folder-list button in the folder pill.' },
            { polish: 'Adjust and Paint keep the sidebar beside them, as Photos does: the same row at its top, with the mode you\'re in chosen, and hiding it (the button, `Ctrl+B` or dragging its edge in) gives the photo the room. Their panel at the right hides the same way: drag its edge in until it snaps away, and drag the thin line it leaves at the window\'s edge to bring it back. Adjust and Paint each remember theirs.' },
            { card: 'Restore color, for faded prints and slides with a color cast (an expired red slide, a yellowed print): right-click a photo, or choose several and use the selection bar\'s ⋯, and each one\'s faded dyes are stretched back and its cast taken off, worked out from that photo. One `Ctrl+Z` undoes the lot, and Adjust it… opens the photo in Adjust, where Restore color has a strength slider under the histogram. Nothing in the file changes: it\'s an Adjust setting, kept with the photo.' },
            { big: 'Adjust\'s bar has Before and a ⋯ menu, where Reset, Copy settings, Paste settings and Sync went, each with its key. In it, Show clipping (`J`) marks what\'s lost: pure white red and pure black blue, on the photo, until you press `J` again.' },
            { card: 'Adjust and Paint have the viewer\'s pills at the top: the photo\'s name and size in one in the middle, with Done, and their buttons in a glass one at the right. The photo sits below them, and the zoom is a pill at the bottom in the middle once you zoom in. Glass follows Settings → Glass, Glass strength and Glass tint, as everywhere else.' },
            { big: 'Adjust: Backlight, in Quick fixes, fixes a photo taken against a bright sky or window in one click: what\'s in front is lifted and the bright part held back, by how much the photo needs (it sets Shadows and Highlights, so you can carry on from there). Red-eye, in Restore: click an eye that\'s red from a flash and the red goes to the eye\'s own dark, leaving a brown iris and the skin round it alone.' },
            { polish: 'Adjust\'s panel has four tools as icons under the histogram: Edit, Restore, Heal and Masks. Restore gathers the scan tools (Restore color, Red-eye and Find dust); Heal has Heal and Clone. Edit starts with Quick fixes: Auto, Restore color and Backlight (Auto color is in the ⋯ menu). Each section\'s Reset is on its heading\'s right-click menu, and Show spots, Show mask and Invert are switches.' },
            { polish: 'Adjust: Look is one line in Basic, the look\'s name, opening a menu of the films by process (Negative, Slide, Cinema, B&W, Creative), in place of the row of thumbnails. The groups\' headings are small and gray, as in the rest of the 2.0 look.' },
            { card: 'Adjust: Geometry straightens and squares up a photo. Draw a line, beside Straighten, lets you drag along something that should be level or upright (a horizon, a door frame), and the photo turns to match. Perspective\'s Vertical and Horizontal fix keystoning, such as buildings that lean back when shot from below, and its Auto finds the photo\'s straight lines and sets both so the upright ones stand parallel and the level ones run parallel. The photo keeps its size, so no empty corners show.' },
            { card: 'Adjust: Lens, in Geometry, fixes what a lens does to a photo. Distortion straightens lines that bow out (wide lenses) or, below 0, bow in. Fringes takes off the colored edges toward the corners. Dark corners brightens corners the lens darkened. Sync copies them to other photos taken with the same lens, under Lens fixes.' },
            { big: 'Paint: a ⋯ menu on the bar, with Select (select all, nothing, Invert `Ctrl+Shift+I`, Feather…, Grow… and Shrink…, round at the corners) and Layer (new, duplicate, merge down, bring in an image, delete).' },
            { big: 'Paint: hold `Alt` with a brush, the fill, a shape, the gradient or text and it\'s the color picker, with a loupe beside the pointer showing the pixels under it big. `Alt` + right-drag sizes the brush (sideways) and sets its hardness (up and down), showing it as it\'ll paint.' },
            { big: 'Paint: Lock transparency (`/`, or right-click a layer) keeps painting, fills, shapes and text to what\'s already on the layer. `Alt`-click a layer\'s eye to show it alone, `Ctrl`-click its thumbnail to select what\'s on it, and right-click a layer for its menu.' },
            { big: 'Paint: Copy merged (`Ctrl+Shift+C`) copies the photo and the layers shown, as they look together, and Paste in place (`Ctrl+Shift+V`) puts what you copied back where it came from.' },
            { big: 'Paint: the fill can Close gaps (Small, Medium or Large), so a line drawing with small gaps in its lines fills as one area instead of leaking out.' },
            { big: 'Paint: your saved colors, kept between sessions: + saves the brush color, right-click one to take it off. Choose a color… opens the system\'s color picker.' },
            { polish: 'Paint: the tools are ten slots in a glass pill down the left: tools of a kind share one (Select, Brush, Eraser, Heal, Fill, Shapes), showing the one used last; hold it or right-click it for the others. The chosen tool\'s options are a glass pill under the top one.' },
            { big: 'Paint: Image in the ⋯ menu turns and flips the photo (Rotate right, left or 180°, Flip left to right or upside down), with the layers going with it. It\'s the photo\'s own turn, kept as its edit as in Photos, never written into the original.' },
            { big: 'Paint: QuickShape. Hold still for a moment at the end of a stroke and it becomes the shape it looks like: a straight line, an arc, a circle or ellipse, a rectangle or square. Still holding, drag to turn and size it. A scribble that isn\'t a shape stays as drawn, and ⋯ → QuickShape turns it off.' },
            { big: 'Paint: ⋯ → History lists your steps under the layers, each by name. Click one to go back to it, or drag along the list to scrub back and forth. On a touch screen, tap with two fingers to undo and three to redo.' },
            { big: 'Paint: Recolor, the Fill slot\'s third tool (`G` again). Click a color and it becomes the brush color everywhere (or in what\'s selected), keeping its shading. Range is how far it reaches.' },
            { big: 'Paint: the Retro brushes, under their own heading in the Brush slot. The Pixel pencil paints square pixels on a grid the brush\'s size, the Spray can sprays hard dots (more the longer it\'s held), and the Stamp puts down one of our own little pictures: a star, heart, house, note, sun, leaf, cat or bolt.' },
            { card: 'Paint: Spot heal, Heal and the Clone stamp, in a Heal slot of their own. Spot heal (`J`) fills a mark or scratch you paint over from a place nearby that matches what\'s round it. Heal (`J` again) and the Clone stamp (`S`) copy from where you `Alt`-click, Heal in the colors round the stroke, the way Adjust\'s spot removal heals. With All layers they heal onto an empty layer above the photo.' },
            { big: 'Paint: Dodge, Burn and Sponge (under Tone) and Blur, Sharpen and Smudge (under Focus), in the Heal slot. Dodge and burn lighten and darken the shadows, midtones or highlights, the sponge takes color out or puts it in, and each has a Strength.' },
            { big: 'Paint: more brushes. Soft round and Hard round; Ink, thin when you go fast and thick when slow (and as hard as a pen\'s pressed); a see-through Marker that\'s darker where strokes cross; the Airbrush, which builds up as it\'s held; and the Block and Soft erasers (`E` again). ⋯ → Smoothing steadies a shaky hand, and ⋯ → Pen pressure can set the opacity instead of the size, or both.' },
            { big: 'Paint: Crop (`C`, or ⋯ → Image). Drag the frame\'s edges in to crop, or out past the picture to make the canvas bigger. Image ▸ Canvas size… adds room on every side. What\'s added is the background color and can be painted on, and Export writes the bigger canvas.' },
            { polish: 'Paint: the tool\'s options are a pill at the bottom of the photo, with what doesn\'t fit behind › at its end, and Undo, Redo and ⋯ are at the top right. Zoom (Fit, 100% and how far in you are) is a pill at the bottom too, once you zoom in, as in Adjust. Fixed: Paint\'s ⋯ button didn\'t show.' },
            { big: 'Paint: drag a photo from the film strip onto the picture and it comes in as a layer of its own, as a file dropped from outside does.' },
            { polish: 'Paint: more keys. The arrow keys nudge by a pixel (`Shift`: 10): with Move, the layer or what\'s selected on it; with a select tool, just the outline; and whatever you\'re moving. `Shift+[` and `Shift+]` make the brush softer or harder, `Alt+[` and `Alt+]` go to the layer below or above, and `Ctrl+[` and `Ctrl+]` move the layer down or up.' },
            { big: 'Paint: make your own brushes. Select part of the picture, or pick a picture file, in ⋯ → Brushes, and name it: what\'s dark in it (or, in a see-through picture, its shape) becomes the brush\'s tip, in your brush color. It\'s kept, under Yours in the Brush slot and in ⋯ → Brushes, with the tip chosen along the top.' },
            { big: 'Paint: ⋯ → View turns the view, not the picture, for drawing at a comfortable angle: Rotate the view left and right (`<` and `>`, 15° a time), or `Shift`-drag with the Hand to turn it freely. Its angle shows in the zoom pill; click it, or Put the view straight, to straighten it. Fit and Actual pixels are there too.' },
            { big: 'Paint: Snap (`Ctrl+;`, or ⋯ → View) puts a selection\'s or shape\'s corners, and what you\'re moving, onto the canvas\'s edges and middle when they come close, with a pink line to show it.' },
            { card: 'Paint: layer masks. ⋯ → Layer → Mask (or right-click a layer) adds one: all showing, from the selection, or hiding it all. Paint black on it to hide the layer there and white to show it again, and the layer\'s own pixels are never changed. Invert, Apply or Delete it from the same menu.' },
            { card: 'Paint: Free transform (`Ctrl+T`, or ⋯ → Layer) lifts the layer, or what\'s selected, to size, stretch, turn or flip it. Drag a corner to size it, a side to stretch it one way, the knob to turn it, or type its W, H and Angle along the top; then Done (`Enter`) or Cancel (`Esc`). Move\'s sides stretch it too.' },
            { card: 'Paint: text stays text. What you type goes on a layer of its own, marked T; click it with the Text tool, or double-click the layer, to change the words, font, size or color. Moving or transforming it keeps it text and sharp; painting on it, or Make it pixels in its right-click menu, makes it pixels.' },
            { card: 'Paint: shape layers. A line, rectangle or ellipse goes on a layer of its own (New layer, in its options, turns this off). Chosen with its tool out, changing the line, fill, opacity or colors changes it; moving or transforming it keeps it a shape, drawn sharp.' },
            { card: 'Paint: layer groups. `Ctrl+G` puts a layer in a group (or right-click it: Group with the layer below), and new layers made in it join it. The group has a row of its own above its layers: hide them all with its eye, close it to tidy the list, and right-click it to rename, merge, ungroup or delete it. Moving a layer past a group\'s edge takes it out, or in; `Ctrl+Shift+G` takes it out.' },
            { big: 'Paint: clipping masks, `Ctrl+Alt+G` or right-click a layer: Clip to the layer below. The layer then shows only where the one under it has paint, as through a stencil. Lock the layer (right-click) keeps everything off it until it\'s unlocked. ⋯ → Layer → Merge visible (`Ctrl+Shift+E`) puts the layers shown into one, as they look, and Flatten does the same without the hidden ones.' },
            { card: 'Paint: Free transform can skew, distort and put things in perspective. `Ctrl`-drag a corner, or pick a Mode along the top: Skew, Distort or Perspective. A layer you transform keeps its pixels as they were, so making it small and then big again comes out as sharp as before.' },
            { polish: 'Paint: Snap also catches the edges of what\'s on your other layers, and holding `R` and dragging turns the view (`R` tapped twice puts it straight; a tap on its own is still the rectangle).' },
            { card: 'Paint: adjustment layers. ⋯ → Layer → New adjustment layer adds Brightness/Contrast, Hue/Saturation, Levels, Black & white or Invert as a layer of its own that changes the picture under it without touching it: double-click it for its settings, in a card by the layers, hide it to compare, and its mask keeps it to part of the picture.' },
            { card: 'Paint: filters as layers. ⋯ → Filter adds a Gaussian blur, Motion blur, Unsharp mask, Add noise, Median or High pass the same way, on the picture under it, to change or take off later.' },
            { big: 'Paint: an Arrow, a Rounded rectangle (its Corners along the top) and a Polygon (click each corner; double-click, `Enter` or the first corner again closes it) in the Shapes slot, and a Style for shapes: Outline, Filled, or Outline and fill, filled with the background color.' },
            { big: 'Paint: text can be lined up Left, Center or Right, and given an Outline round its letters in the background color. Both stay with the text layer, to change later.' },
            { polish: 'Paint: Undo puffs. Each `Ctrl+Z`, and each redo, shows what it takes away or brings back fading off in a little puff, just that part, so you can see what changed. It\'s off with Settings → Animations and with reduced motion.' },
            { card: 'Restore color works the way dyes fade: each of a print\'s or slide\'s three dyes is brought back by how much it lost, measured from the paper\'s white to its darkest shadow, and a stain comes off the whites. A photo with one strong color of its own (a field of grass, a beach) keeps it instead of being turned gray, and a photo that hasn\'t faded is left nearly as it is. Photos restored before keep the way they were done.' },
            { card: 'Adjust: Restore color says what kind of fade it found (a faded print, a red or magenta slide, a red or orange cast, a yellowed print). Keep the colors fixes only the light and any stain, for a strong color that\'s real (a sunset), and is what it does by itself when it finds no fade. Pick gray sets it from something you click that should be gray.' },
            { card: 'Photos: Restore color of a selection can restore them as one roll, for photos faded together (a film, a box of prints): they\'re restored the same way, from what they share, so a frame with no black or a strong color of its own (a sunset) comes out as the others do. Each keeps its own light, can be tweaked in Adjust, and one `Ctrl+Z` undoes the lot.' },
            { card: 'Adjust: a look is never fixed. Picking one opens Dial in under its Amount, with the look\'s own Contrast, Fade, Warmth, shadow and highlight tints, Saturation, Vibrance, Color response (a small mixer of its own), Grain, Grain size, Grain color, Halation and Vignette. A change shows the look as modified, and Reset in the Look menu puts it back as it was made.' },
            { card: 'Adjust: Save as a look… (in the Look menu) keeps the look as you\'ve dialled it in, or your own settings, under a name, under Your looks in the menu; right-click one to rename, duplicate or delete it. A photo done with one of your looks keeps it as it was, even if you change or delete the look later.' },
            { card: 'Adjust: Descreen, in Restore under Printed photos, for a photo scanned from a magazine, newspaper or book. It finds the printed dot pattern and takes it off, keeping the edges; Descreen sets how much and Dot spacing how far apart the dots are (found for you). It shows best at 100%.' },
            { card: 'Adjust: scratches and creases, in Restore. Drag along one and it\'s taken off, filled from either side straight across, so an edge or a horizon it crosses carries on through; the line fits the scratch\'s width, and Size changes it. Find scratches puts a line on every scratch and crease it finds: check them, right-click any that aren\'t, and Clear found takes them off with the dust.' },
            { card: 'Adjust: Texture, Clarity and Dehaze, in Presence above Vibrance. Texture brings out (or smooths) fine detail such as skin, leaves and fabric; Clarity the contrast of bigger shapes, in the midtones, without halos round edges; Dehaze takes haze and fog off a distant view (or, below 0, puts it on). Each looks the same at every size of the photo.' },
            { card: 'Saving is simpler: edits are kept in jEditor, in Photos, Adjust and Paint alike, and the photo on disk stays as it is, so a batch of slide scans can be cropped, exported as copies and cropped again. When you want an edit in the file itself, Write edits to file (`Ctrl+S`, in a photo\'s right-click menu, on a selection, or under ⋯ in Adjust and Paint) asks whether to change the originals or save edited copies beside them, and `Ctrl+Z` puts the original back. Export makes edited copies. Settings → Projects → Saving can turn keeping off (then turns and crops go straight into the photo), and Clear… there removes the edits kept for the open project, leaving the photos as they are.' },
            { card: 'Paint: Text lists every font on your computer. Font opens a list with a search box, each font shown in its own typeface and the ones you used last at the top. A picture whose font isn\'t on this computer shows its text in Sans until the font is there. In a browser, only some can list the computer\'s fonts, and they ask first.' },
            { polish: 'Fixed: a right-click menu stayed open when you clicked off it onto a photo being adjusted or painted, a pane, or right-clicked somewhere else. A press anywhere off the menu closes it now, in every mode, and so does switching to another window. The press or tap that opens a menu no longer closes it again.' },
            { polish: 'Fixed: in Paint, an image dragged in or pasted bent out of shape when you dragged a corner. It now opens in plain Size and turn, so a corner sizes it; Warp, Skew and the other modes are only there when you choose them.' },
            { polish: 'Paint: Free transform keeps the shape. Dragging a corner sizes it in proportion while the lock between W and H is closed, as it is to start with; hold `Shift` to stretch it, or click the lock to open it. The pointer shows what a drag does: resize arrows on the corners and sides (turned with the box), a turning arrow just outside a corner, which turns it too, and the move arrows inside.' },
            { polish: 'Fixed: in Paint, copying and pasting a layer did nothing you could see. With nothing selected, `Ctrl+C` (or Copy the layer in its right-click menu) copies the whole layer, and `Ctrl+V` makes it again as a new layer, with its mask, text and filter settings, in the same picture or another one. It goes on the system clipboard too, to paste into other apps.' },
            { polish: 'Fixed: in Paint, Undo and Redo stalled the whole app for a moment on a big picture, and the Blur tool lagged far behind the pointer with a big brush. Undo\'s puff now looks the same but costs next to nothing, and Blur keeps up with the pointer.' },
            { polish: 'Fixed: in Adjust, opening another photo while the last one was still loading could leave a blank or wrongly sized picture, and the 1:1 view stayed empty for good if the full-size photo couldn\'t be read once. Adjust also redraws less while you move a slider, so it keeps up better on a big photo.' },
            { polish: 'Fixed in Photos: a thumbnail still being made when another folder opened could land on a photo of the same name there (scan0001.jpg in two orders); photos with the same date or size keep name order when sorted; and Redo of a big batch is quicker.' },
            { polish: 'Fixed in Paint: Delete, Fill, Recolor or Move on a feathered selection could leave a change Undo couldn\'t take back; a paste made bigger, smaller or turned wiped the rest of the layer it landed on; a turned layer\'s transform box came up straight; and moving or painting on a big picture lagged.' },
            { polish: 'Fixed: in Paint, typing text after clicking one of its options (Bold, the font, a color) sent the letters to the shortcuts instead: a capital M opened Copy to, and other letters changed the tool. While the text box is open, every letter goes in it.' },
            { big: 'In Paint, the photo at the bottom of the layers can be unlocked: click its lock, or right-click it. A copy of it, as it\'s shown, becomes a layer named Photo, to paint on, erase, move or delete like any other. Adjust doesn\'t change the copy after that, the original file is never touched, and Undo puts the photo back.' },
            { big: 'Settings → General has Troubleshooting, for when jEditor misbehaves. Clear cache and restart makes the thumbnails and the rest again and keeps your projects, recents, pins and settings. Reset jEditor… takes it back to how it was when it was installed, after saying what goes. Neither touches your photos, or your projects\' flags, edits and deleted photos.' },
            { polish: 'The first time you open a project, jEditor asks how it should save edits: keep them in jEditor, with your photos as they are until you choose Write edits to file, or write them into the photos as you go. Each project keeps its answer; right-click the grid\'s empty space to change it (since 2.1.0 it\'s under the project\'s ⋯ in the sidebar too, as Keep edits in jEditor). "Don\'t ask again" makes your answer the default for new projects; Settings → Projects → Saving has both.' },
            { polish: 'Sorting by date taken is instant: each photo\'s date taken is read once, in the background after a project opens, and kept with the project, so Newest taken and Oldest taken switch at once, on a network drive too, and a project sorted that way opens in that order. A photo changed outside jEditor is read again.' },
            { polish: 'Fixed: projects on a network drive (Z:, \\\\server\\share) on Windows didn\'t open, from Open a folder or from Recent. Opening never waits on the drive\'s folders now, Recent opens a project by its path (or says its drive may not be connected), and a project\'s answer about saving is kept however the share\'s path is written. Each step of opening goes in the log.' },
            { polish: 'Fixed: Sync from Adjust put on the crop last saved, not the one being made in Geometry; it syncs the crop you see now.' }
        ]
    },
    {
        version: '1.50.2', date: '2026-10-31', beta: true,
        items: [
            'Save edits when done is a switch on the project card, where you can see it. (In 2.0.0 it became Keep edits in jEditor, export copies, and edits are now always kept in jEditor.)',
            'Sync is in the grid\'s selection bar: select two or more photos, click the one to sync from last, then Sync… (beside Rename…) to put its crop and adjustments onto the rest. It\'s the same as `Ctrl+Shift+S`.',
            'Windows: scanning at high resolutions (1200 dpi and up) no longer makes jEditor lag. The scan is turned into a picture away from the window, the scan window\'s strip shows small copies instead of the full scans, and Turn upright looks at each photo in the background.',
            'Adjust zooms: `Ctrl`+wheel (`Cmd` on a Mac) or a pinch zooms about the pointer, `Ctrl+=` and `Ctrl+-` zoom in and out, `Ctrl+0` fits and `Ctrl+1` is 100%, and a double-click goes between Fit and 100%. Zoomed in, drag (or `Space`+drag) to move about. At 100% the photo is drawn from its full size, so it\'s sharp, and masks, spots and Before zoom with it. A small Fit · 100% chip in the corner shows the zoom.',
            'Adjust no longer pauses for a moment when you let go of a slider: the looks\' pictures are drawn again in a fraction of the time.',
            'Scrolling fast through a huge folder (Page Down, or a quick fling) is about twice as smooth: the photos ease in at the edges when you scroll along, and wait while you rush past.',
            'The sidebar\'s Projects list is shorter: three show, the pinned ones first, then Show more (Show less to fold it again). Search and New project are icons in the Projects heading, and the search box shows when you click its icon (`Esc` hides it). A pinned project is no longer listed again under Pinned.',
            'Scanning: Turn upright turns each photo as it comes in again, its back with it, instead of leaving them all to the end of the scan. Each is its own `Ctrl+Z`.',
            'Reload is back in the Windows, Mac and Linux apps: `Ctrl+R` (`Cmd+R` on a Mac, or View → Reload). If something in Adjust or Paint isn\'t kept yet, it asks first, as closing the window does. Plain `R` is still Rescan folder.',
            'Opening a folder with a photo app\'s library in it (Pictures on a Mac, with the Photos library) no longer lists the library\'s own thumbnails and previews as photos. Photos, iPhoto, Aperture and Lightroom libraries are left out, as Finder shows them as one item. To open them like folders, turn on Settings → Projects → Open photo libraries as folders.',
            'Opening a folder of more than 2,000 photos asks first, as it can take a while: Open, Cancel, or Don\'t ask again. Change the number in Settings → Projects → Ask before opening a huge folder, or leave it empty to never be asked. How long each step of opening takes now goes in the log.',
            'Mac (macOS 26): in Adjust and Paint, the mode button is the window\'s own, the same one as in Photos and in the same place, so it\'s easy to press: the page\'s own chip there sat under the title bar, which took most clicks on it.',
            'In Adjust and Paint, the chip naming the mode at the top left no longer runs into the photo\'s name in a narrow window: the name keeps clear of the chip and of the buttons on the right. On a Mac with macOS 26, the window\'s own title no longer shows through the chip either.',
            'Copying a project to a USB drive no longer puts a .jeditor folder on it: the photos go as they are. To take its flags and edits along for jEditor on another computer, tick Take its flags and edits too in Export. Eject when done is there for copies onto a drive and for discs too.',
            'Export → Copies is simpler and does more: pick what the copies are for (Full quality, Email, Web, Social, Print or Archive) and what that sets shows under it; Custom shows the fields. The last one used is picked next time. A sentence says what will happen, and pills set which photos, the names (their own or numbered) and where. The folder is named after what they\'re for ("Summer 2024 – for print"), and you can rename it. Copies kept in the project are left out of it, so Rescan doesn\'t list them (the Where menu changes that).',
            'Right-click a USB drive or card in the sidebar to Export the open project to it (copies of its photos) or Copy it there (the whole folder as it is). Right-click a disc drive to Burn the project to a disc.',
            'Liquid glass has cleaner corners: the bend turns smoothly round the corners of the sidebar and menus, with no crease, and a pill\'s round ends no longer smear into a blob. File info and History bend like the rest. In every glass, the sidebar\'s corner now follows the Photos · Adjust · Paint switch in it, and the menus\' rows and the messages follow their corners.',
            'Flip a photo left to right (`Shift+H`) or upside down (`Shift+V`), or a whole selection in the grid at once: from the right-click menu, beside Rotate, and in Crop and straighten too (right-click the photo). A JPEG is flipped without losing any quality, like a rotation, and `Ctrl+Z` puts it back. With Save edits when done, the flip waits with the other edits, and Adjust, Paint, Sync and Export all show it.',
            'Find duplicates shows every group on one page that scrolls, with big thumbnails and the size and date under each. The largest copy of each is kept and the rest marked; click a photo to change it, then Trash N photos does them all at once (`Ctrl+Z` brings them back). Not duplicates leaves a group alone.',
            'Show in grid, in Find duplicates (`G`): the grid shows only the duplicates, a group to a heading, the copy to keep marked Keep and the rest already selected, so Delete does the job. A Duplicates chip beside the search shows everything again.',
        ]
    },
    {
        version: '1.50.1', date: '2026-10-31',
        items: [
            'Windows: flags, edits, Auto crop originals and thumbnails are saved again. The latest Windows update to WebView2 (what jEditor shows its window with) stopped jEditor saving them where it kept them, in AppData. They\'re now kept in a hidden .jeditor-app folder in your user folder, and what was saved before moves there by itself the first time jEditor starts.',
            'Crop many photos the same way: select photos, crop one and Save, then Crop the other N the same way. Or select photos and press `Shift+P` (or Crop N like the last crop, right-clicking them) to use the last crop. Each gets the same aspect ratio, frame and straighten, fitted to its size, so a 4 × 6 stays 4 × 6; a portrait photo gets the frame turned to suit it. Each keeps its own quarter turn, and one `Ctrl+Z` puts them all back.',
            'Auto crop is an experiment for now, off to start with, while it\'s being fixed: turn it on in Settings → Experimental. While it\'s off, Auto and Every photo in the crop editor, Auto crop on the selection (`Shift+A`), Auto crop in the scan window and its settings page don\'t show, and no test scans are kept. Finding the prints on the glass in the scan window stays.',
            'Sync (`Ctrl+Shift+S`, Edit → Sync adjustments…, or right-click a selection): select photos, click the one to sync from last, and tick what goes onto the rest: its crop (fitted to each, as Crop like the last crop does), look, white balance, light, levels, curve, color mixer, grading, detail and effects. Masks and spot removal start unticked, since they belong to one photo. Each photo keeps what isn\'t ticked, and one `Ctrl+Z` undoes it on all of them.',
            'Sync and Auto Sync in Adjust: `Ctrl`+click photos in the strip to select them too, then Sync (`Ctrl+Shift+S`, or right-click the strip) puts the open photo\'s settings onto them. Auto Sync (`Ctrl+Alt+Shift+S`) sends each setting you change onto them as well, only that one, while an Auto sync chip at the top says it\'s on.',
            'Holding an arrow key in the grid no longer flashes black: the photos keep up, and the highlighted one stays in view.',
            'The thumbnail-size slider at the bottom right of the grid is back, beside the selection bar.',
            'The grid keeps your place when you show or hide the folder list (`Ctrl+B`) or resize the window.',
            'Paint fits a tall photo on screen as it opens, and again when the window changes size.',
        ]
    },
    {
        version: '1.50.0', date: '2026-10-29',
        items: [
            'Themes are part of jEditor now, no longer an experiment, in the Windows, Mac and Linux apps: no need to turn them on in Settings → Experimental. Choose one in Settings → Appearance: Windows XP (Royale, Royale Noir and Royale Red), Snow Leopard (Light and Dark) or the 1984 Macintosh, each with its own title bar and menus. The theme you chose is there at the next start.',
            'Themes on the Mac and Linux: the theme\'s own title bar works the window, and on a Mac jEditor\'s commands are in the menu bar at the top of the screen while Snow Leopard is on. In full screen there\'s no title bar. The themes\' menus have Copy image and Paste image too, and their own scroll bars again, sideways ones included.',
            'HEIC and HEIF photos (an iPhone\'s, and Sony\'s .hif) are shown with the rest, upright, everywhere. Crop, adjust and paint them like any photo: like a RAW, the HEIC is never changed, and Export and Save edits write a JPEG copy. Convert takes them too, into any of its formats.',
            'Much faster in huge folders (10,000 photos and more): the grid opens in about a second, scrolls smoothly, and Select all, a search cleared, opening a photo and going back to the grid are instant. After a jump, the thumbnails in the middle of the screen come first.',
            'The grid on the Mac no longer keeps itself busy when nothing is happening, so tiles, thumbnails, scrolling and clicks are all quicker there.',
            'A new look in the sidebar: just a list, with Photos · Adjust · Paint as a pill. The project is its heading (click its name to rename it), and its … has what the card\'s buttons had: Scan, Show in Explorer or Finder, Split, Pin, Rename, Export and Save edits when done.',
            'The selection bar in the grid is quieter: the count, then Move to…, Rename…, … and Delete. Rotate left and right are under its … (and on `[` and `]`).',
            'Animations: tiles bounce when selected, a folder\'s photos ripple in, deleted ones shrink away while the rest slide into place, new photos fly in, and the mode switch\'s highlight glides. Settings → Appearance → Animations turns them off; so does the system\'s Reduce motion.',
            'Glass, in Settings → Appearance: Crystal (the clearest, to start with), Liquid (bending what\'s under its edges), Clear, Opaque (faster on older computers) or Lens, with a tint if you like. The words on the glass are easier to read. The system\'s Reduce transparency or Increase contrast makes it solid.',
            'Adjust\'s panel has three tabs under the histogram: Edit, with the sliders in the usual order (Basic first: the looks, white balance, light, vibrance and saturation), Retouch for spots and dust, and Masks.',
            'A button you clicked no longer stays highlighted after you press a key or close a menu with `Esc`.',
            'On the Mac, Photos · Adjust · Paint stays clear of the traffic lights and the toolbar, at any toolbar size and on macOS 26.',
            'Delete on Windows: a photo another program has open for a moment is tried again, instead of Couldn\'t delete.'
        ]
    },
    {
        version: '1.46.1', date: '2026-10-23', beta: true,
        items: [
            'Drag the edge of the sidebar, or of Adjust\'s or Paint\'s panel, to make it wider or narrower: jEditor remembers each width, in its own look and in every theme. Double-click the edge to put it back. In the themes, project and folder names in the sidebar get the room they need instead of being cut short, and show in full when you point at them.',
            '`Ctrl+C` copies the photo as it looks, crop, adjustments and paint included, to paste into another app (in Photos and in Adjust; or Copy image in the right-click menu). `Ctrl+V` with a picture copied in another app makes it a new image in the folder you\'re in and opens it in Paint (or Paste image, right-clicking the grid).',
            'Adjust\'s Pick gray (`W`, at the top of Color) sets the white balance from the photo: click something that should be white or gray, and Temperature and Tint take the cast off it. One `Ctrl+Z` puts it back.',
            'Convert (right-click a photo, the selected photos, a folder or the project; the toolbar\'s Convert; or Convert photos… on the start page): turns photos into AVIF, JPEG XL, WebP, JPEG, PNG or TIFF, in the project or in any folder on your computer (Choose a folder…), without opening it. Choose the quality on a slider marked where the photos still look the same, with a close-up of one of yours, original beside after, and see what it does to their storage before it starts, now and after, by folder. While it works, dots in your photos\' colors turn hollow for the storage freed. The originals go to the bin (one `Ctrl+Z` puts them all back), or keep both; flags, edits, dates and camera details go with each photo.',
            'jEditor shows AVIF, JPEG XL and TIFF photos (TIFF scans are listed with the rest now), and Export can write copies as JPEG, PNG, TIFF, WebP, AVIF or JPEG XL.',
            'Themes reach every part of jEditor, not just the main window: dialogs, Settings, Crop, Adjust, Paint, Duplicates, the scan window, Info and Undo history, each built the way that era\'s apps built theirs. In Windows XP Royale, dialogs are XP windows, Settings is a property sheet with tabs, and Adjust and Paint have Office 2003 command bars and task panes. In Snow Leopard, dialogs are sheets, Settings is a Preferences window, Info and Undo history are HUD panels, and Adjust and Paint have an inspector. In 1984, Paint is MacPaint\'s palette of one-bit tools.',
            'Every toolbar button has its own icon in each theme, including Scan, Camera, Adjust, Paint, Duplicates, Full screen, Settings and What\'s new.',
            'Photos · Adjust · Paint at the top of the sidebar no longer gets cut off in a narrow window or with a wider font: it tightens, then leaves out its icons, so the words fit.',
            'A full toolbar wraps instead of running off the edge, and More opens at least four buttons across.',
            'In Paint, the layer buttons stay inside the panel, and a long hint shortens with … instead of pushing the options off screen.',
            'In Adjust, a section\'s buttons (such as Auto color) move under its name when there isn\'t room beside it.'
        ]
    },
    {
        version: '1.46.0', date: '2026-10-22', beta: true,
        items: [
            'Paint\'s brushes: the wheel over the photo sizes the brush (`[` and `]` too; `Ctrl`+wheel zooms), and as it changes the brush shows on the photo as it\'ll paint, with its size. Sizes follow the photo, so a brush is the same part of a small, low-resolution photo as of a big one, and the Size slider gives most of its length to small sizes. `Shift`-click paints a straight line on from the last stroke, a pen\'s pressure sizes the brush, and a brush too small to see has a cross round it.',
            'Paint\'s fill can fill the whole layer (Fill → Whole layer along the top), or all of what\'s selected, whatever colors are there.',
            'Turn upright (`Shift+U`, or the right-click menu) turns photos the right way up: jEditor\'s own small network looks at each one and turns it only when it\'s sure, and one `Ctrl+Z` undoes them all. The scan window does it to each photo as it comes in (Turn upright, on to start with), turning each back with its front.',
            'New, as an experiment in the Windows app (on in betas): themes, in Settings → Appearance. jEditor as an app of another time, the same jEditor laid out the way that era\'s apps were, with its own title bar and a menu bar: Windows XP in Royale, Royale Noir and Royale Red; Snow Leopard, Light or Dark; and 1984, the first Macintosh in one bit, whose Thumbnails setting shows the grid dithered, in black and white, or in color. The menus have jEditor\'s commands with their keys; the title bar moves, maximizes and closes the window. jEditor, first in the gallery, is the look you know.'
        ]
    },
    {
        version: '1.45.0', date: '2026-10-22',
        items: [
            'Adjust and Paint are part of jEditor now, no longer experiments: no need to turn them on in Settings → Experimental. Switch modes at the top of the sidebar, or press `E` for Adjust and `B` for Paint.',
            'Export is one window, from the Export button on a project\'s card: copy the project to a USB drive or card (with the room left on it, and Eject when it\'s done), burn it to a CD or DVD, or make copies of the selected photos, all of them or the starred, full size or smaller, into the project, onto a drive or into a folder you choose.',
            'Move to… and Copy to… go to any folder, outside the project too: Other folders on this PC… browses the drives, projects and the usual folders (type a name to make a new folder there), Choose a folder… opens the system\'s own folder window, and the last folders used are listed straight away. `Ctrl+Z` puts them back.',
            'Crop: while you drag a corner or side, a close-up of that spot shows in a corner at the photo\'s own pixels, with the crop\'s edge where it will be saved (the Loupe button, or `M`). The wheel or a pinch zooms the crop view about the pointer, + and - too; Space+drag or the middle button moves it, and `Z` fits it again.',
            'The scanner list has only the scanners plugged in and on (the rest under More), and it updates itself when one is plugged in or taken out. Each scanner offers only what it can do: its own resolutions, gray, both sides and glass sizes only where it has them.',
            'Resolutions in the scan window are never empty: the usual ones show at once while jEditor asks the scanner, and stay if it never answers. Resolutions above the scanner\'s optical one (an Epson\'s 1200 dpi from its 600) are offered under their own heading, Interpolated: more pixels, no more detail.',
            'The scan window can be resized by its edges and corners, and keeps its size; the photos coming in fill it. Show each one as it comes in is a switch in it while it scans.',
            'Auto crop each photo in the scan window is off to start with, so scans that are already right aren\'t cropped again. Turned on, it stays on.',
            'Scanning on an Epson FastFoto is set up exactly as FastFoto\'s own software sets it up, in the same order, with the photos sent as TIFF files, so its crops and colors match FastFoto\'s.',
            'Paint\'s brushes keep up with the pointer on a big photo, without lagging behind.'
        ]
    },
    {
        version: '1.44.1', date: '2026-10-18', beta: true,
        items: [
            'Closing the window in Adjust or Paint with something not kept yet asks Keep your changes? first (Keep, Don\'t keep or Cancel), instead of losing it.',
            'Scanning on an Epson sheet feeder (the FastFoto): each photo is cropped and straightened by Epson\'s own photo crop, the one FastFoto\'s software uses, so less of the scanner\'s backing is left around it.',
            'Scanning on an Epson sheet feeder starts from the scanner\'s own defaults with FastFoto\'s photo tone, so colors come out as they do in FastFoto\'s software, not stronger. Settings chosen in Epson\'s window (Scanner\'s own settings…) are still used when you\'ve chosen them.',
            'The scan window\'s choices are on/off switches, in two groups: Each photo (Auto crop, Show each one as it comes in) and The scanner (it crops each photo itself, and on an Epson feeder FastFoto\'s Curled photo correction and Reduce lines and streaks, both on to start with).',
            'The scan window always opens on screen: a spot it was dragged to in a bigger window is pulled back in, and it fits below that spot, scrolling inside.',
            'Paint starts with the photo as the bottom layer, locked, and a new layer on it ready to paint on.',
            'The debug console (`Ctrl+Shift+D`) is a switch in Settings → Toolbar & keys, off to start with, so the shortcut does nothing until it\'s turned on.'
        ]
    },
    {
        version: '1.44.0', date: '2026-10-18', beta: true,
        items: [
            'Spot removal in Adjust: click a speck of dust, a scratch or a blemish and it\'s healed from nearby, sized to the speck. Drag from it to choose where it\'s copied from; Heal blends it in, Clone copies exactly. Find dust puts a spot on every speck it finds on a scan, and Clear found takes them off again.',
            'Masks find the Sky and the Subject in the photo for you, then paint or erase to touch them up.',
            'RAW files (DNG, CR2, CR3, NEF, ARW, RAF and more) are shown with your photos, from the JPEG inside each one. Crop, adjust and paint them like any photo: the RAW file is never changed, and Export writes a JPEG.',
            'New, as an experiment (Settings → Experimental): Paint (`B`, or the brush button). Paint over a photo in layers with a brush, pencil, spray and eraser; fill, gradients, lines (with arrows), rectangles, ellipses and text; select by rectangle, ellipse, lasso or color, then move, scale and turn what\'s selected. Layers have opacity and blend modes. Painting is kept with the photo, to change again any time, and stays put when the photo is cropped later.',
            'Copy a project to a USB drive or card in one step (the USB button on the project\'s card in the sidebar): the room is checked first, its flags and edits go with it, and Copy and eject ejects the drive when it\'s done.',
            'A camera\'s card plugged in is offered to import (or `Ctrl+I`): into this project or a new one, in folders by day if you like, only the photos not imported before, and the card ejected after.',
            'In the Windows app, burn a project to a CD or DVD (the disc button on the project\'s card).',
            'Photos, Adjust and Paint are modes now: switch at the top of the sidebar, or with the chip top left when it\'s closed (in single view, and over Adjust and Paint too). Adjust and Paint have no Done bar any more: what you do is kept as you go (Esc goes back to Photos, where Ctrl+Z takes it off again), and a film strip runs along the bottom: choose another photo and it opens in the same mode. The Adjust and Paint buttons moved to the toolbar\'s ⋯ menu.',
            'The start page has Start in: Photos, Adjust or Paint, remembered, so a project opens straight into the mode you want. Paint there asks what to paint on: a new canvas (print sizes in inches at 300 dpi, screens and social posts, or any size in pixels, inches or centimeters) or an image or folder to open.',
            'Paint can bring in images: Bring in an image… under the layers (`Ctrl+Shift+O`), drop an image on it, or paste one copied in another app. Each comes in on a layer of its own, fitted and ready to move, size and turn.',
            'Right-click a folder (or the grid) → New blank image…: any size, from screens and social posts to prints at 300 dpi, on white, black, a color or nothing, saved as a PNG (with its resolution, so it prints at size) and opened in Paint.',
            'The scanner window is cleaner: its settings in sections, every box the same height and solid behind (nothing showing through or flickering), and after a scan the names carry on from it instead of showing numbers that are already taken.',
            'Crop: dragging a side out on a straightened photo no longer stops when one of its corners meets the photo\'s slanted edge. The crop slides out of the way (or, when it can\'t, gets a little shorter), so the side keeps following you to the photo\'s edge; the opposite side stays put.',
            'A project\'s .jeditor folder opened in the Windows or Mac app now keeps its edits, not only its flags.',
            'Smooth scrolling on the Mac: a mouse\'s wheel glides instead of jumping a notch at a time, everywhere that scrolls. On a trackpad, two fingers move a zoomed photo about (in Paint too) and a pinch zooms it, following your fingers at once; pinching the grid resizes the thumbnails as far as you pinch, and the film strip scrolls with a sideways swipe.'
        ]
    },
    {
        version: '1.43.1', date: '2026-10-18',
        items: [
            'Scanning on a sheet feeder that crops each photo itself (the Epson FastFoto, as it comes) no longer has Auto crop cut into the photos afterwards: the scanner has already cropped them, so Auto crop is skipped.',
            'Auto crop on a feeder scan no longer takes a plain band across a photo (a dark sky, a window frame) for the edge of the print when the photo fills the scan.',
            'Auto crop\'s test scans: one saved with Auto\'s crop is kept as right again (a scan\'s resolution stopped it), and a crop turned a quarter is no longer counted as moved.'
        ]
    },
    {
        version: '1.43.0', date: '2026-10-18',
        items: [
            'Auto crop\'s test scans now include photos cropped by a batch Auto crop (`Shift+A`, or after scanning) and then opened in the crop editor: fixed, they\'re kept as corrected, on the original scan; saved as they were, as right. Before, only photos Auto was used on in the editor counted.',
            'Settings → Auto crop → Recover: crops fixed in the editor after a batch Auto crop before this version become test scans too, for the open project, from the originals jEditor kept for undoing the batch.'
        ]
    },
    {
        version: '1.42.0', date: '2026-10-17',
        items: [
            'New, as an experiment (turn it on in Settings → Experimental): Adjust (`E`, or the sliders button): exposure, contrast, highlights, shadows, whites and blacks; temperature, tint, vibrance and saturation; levels on a live histogram, a curve, and a color mixer for the hue, saturation and brightness of each color. The photo changes as you drag, even a big scan. Auto sets the levels from the photo, and Auto color takes the cast off a faded print. `\\` shows before and after.',
            'Film simulations of real stocks, each shown on your photo, with an Amount from 0 to 200%. Color negative (C-41): Kodak Portra 160, 400 and 800, Ektar 100, Gold 200, UltraMax 400, Fujifilm Superia 400, Pro 400H and C200. Slide (E-6): Fujichrome Velvia 50 and 100, Provia 100F, Kodak Ektachrome E100, and Kodachrome 64. Cinema (ECN-2): Kodak Vision3 50D, 250D and 500T, CineStill 800T and 50D, with the red halation round the lights. Black and white: Kodak Tri-X 400, T-Max 100 and 400, Ilford HP5 Plus, FP4 Plus, Pan F Plus 50, Delta 3200 and SFX 200, Fujifilm Acros 100 II, each seeing red, green and blue as that film does. And Creative: cross process, instant, faded print, teal and orange, sepia and selenium toning. Presets save your own settings under a name.',
            'Color grading with three wheels (shadows, midtones, highlights) and their brightness, Blending and Balance; and Effects: a vignette (darker or lighter, with midpoint, feather and roundness), film grain (with color, as color film\'s dye clouds) and halation.',
            'Detail: sharpening (amount, radius, and masking to keep it to the edges), noise reduction that keeps edges, and color noise reduction for blotchy scans. A 1:1 view in the panel shows them on the full photo, where you click.',
            'Masks: change part of the photo. A linear gradient (darken a sky to the horizon), a radial gradient (lift a face, or inverted, darken the edges) or a brush (paint it on, erase it off), each with its own exposure, contrast, tones, white balance, vibrance and saturation, up to eight on a photo. Show mask tints what one covers. Masks stay on their spot when the photo is cropped later.',
            'Adjustments never change the photo: they\'re kept with the project and shown wherever the photo is, so they can be changed again any time. Export writes copies with them, Save edits… writes them into the photos (Ctrl+Z still puts the originals back).',
            'Copy and paste adjustments (`Ctrl+Shift+C`, `Ctrl+Shift+V`) onto one photo or a whole selection in the grid, and Done & next (`Shift+Enter`) to work through a project.',
            'Export with a longest side now resizes the photo with its edits, not the original.',
            'On the Mac, updates install themselves: Settings → Updates downloads the new version, checks it and puts it in place of this one, then jEditor opens again. No more dragging into Applications (jEditor needs to be in Applications for this).',
            'On Linux, Settings → Updates works for the .deb and Arch package too: it installs the new package with your system\'s installer (asking for your password) and reopens jEditor.',
            'On the Mac, a taller title bar: more room at the top of the window to drag it by.'
        ]
    },
    {
        version: '1.41.0', date: '2026-10-17',
        items: [
            'On iPhone, iPad and Android, the web version opens photos: Open photos picks them from Photos, Files or the gallery, edits are kept as you go, and Save… hands them back through the share sheet (Save to Photos, Save to Files, or another app). On Android, Install jEditor keeps it with your apps; on iPhone and iPad, Share → Add to Home Screen.',
            'Beta builds: Settings → Updates → Beta builds gets you new features first, in betas, before they\'re released. Settings → Experimental lists features still being made, each off until you turn it on.',
            'Each jEditor says which it is on its start screen ("Mac · 1.41.0"), and the web version offers the app for your computer: Windows, Mac or Linux.',
            'On the Mac (macOS 26), dragging the toolbar\'s empty space moves the window again, and double-clicking it zooms or minimizes as you\'ve set in Desktop & Dock.',
            'On the Mac, the first time jEditor opens, a window lists what macOS asks for (your Desktop, Documents and Downloads, USB drives and cards, and Full Disk Access if you like) and opens the right page of System Settings for each. It\'s in Settings → Projects → Permissions afterwards.',
            'On the Mac and Linux, jEditor starts more reliably: it reads its own files straight from disk.'
        ]
    },
    {
        version: '1.40.0', date: '2026-10-17',
        items: [
            'jEditor for Linux, a first version: jEditor-1.40.0-linux.AppImage runs on any 64-bit Linux (make it executable and open it), jEditor-1.40.0-linux.deb installs it on Debian, Ubuntu and Mint, and jEditor-1.40.0-linux.pacman on Arch Linux (sudo pacman -U). It has what the Mac app has: folders opened without asking, the sidebar with your projects, pinned folders and drives (USB drives and cards, with Eject), several windows and Split, and Show in Files. The AppImage updates itself from Settings → Updates.'
        ]
    },
    {
        version: '1.39.0', date: '2026-10-17',
        items: [
            'On macOS 26, jEditor\'s top row is the Mac\'s own toolbar, in real Liquid Glass: the window\'s buttons, the photo\'s name and where it is in the project, the folder list, All photos and Folders, sort, your toolbar buttons, More and a Mac search field. Everything works as before, keys and Settings → Toolbar too. The photo starts below the toolbar, so nothing covers it. Earlier macOS keeps jEditor\'s own glass toolbars.',
            'On the Mac, Homebrew: brew tap xmui/jeditor https://github.com/xmui/jEditor, then brew install --cask xmui/jeditor/jeditor (and brew upgrade for new versions).'
        ]
    },
    {
        version: '1.38.0', date: '2026-10-17',
        items: [
            'On the Mac, Liquid Glass: the toolbars, the folder panel, menus and messages take macOS 26\'s look, with a soft sheen and light along their edges, and stay easy to read over any photo. The photos themselves are never under glass. The title bar is gone: the window\'s buttons sit in the top-left corner, in line with the toolbars, and the top row moves the window.',
            'On the Mac, the sidebar: your projects folder, pinned folders and the drives (Locations), with how many photos each has, New project, Rename (flags and edits go with it), a folder dragged onto a USB drive to copy it, and Eject.',
            'On the Mac, several windows: File → New Window (⇧⌘N), ⌘-click a project to open it in one, Split puts two side by side, and photos dragged from one into the other move (or copy, with ⌥), with ⌘Z to undo.',
            'On the Mac, updates: Settings → Updates finds a new version, downloads it and opens it in Finder, to drag into Applications.',
            'On the Mac, messages say ⌘Z rather than Ctrl+Z.',
            'Settings → Glass has Off, for solid toolbars and panels.',
            'A project left in the single photo view is listed in the other windows\' Move to as well (Windows too).'
        ]
    },
    {
        version: '1.37.0', date: '2026-10-17',
        items: [
            'jEditor for Mac, a first version: download jEditor-1.37.0-mac.dmg from the release and drag it into Applications (Apple silicon and Intel, macOS 12 or later). It opens folders without asking for permission, uses the Mac\'s own folder picker, opens folders from Finder (Open With, or dropped on the Dock icon) and shows them in Finder. It has what the web version has; the sidebar, several windows and updates come next. It isn\'t signed by Apple yet: the first time, open it from System Settings → Privacy & Security → Open Anyway.'
        ]
    },
    {
        version: '1.36.0', date: '2026-10-17',
        items: [
            'jEditor is on the web again, at xmui.github.io/jEditor, and as one file (standalone.html) with every release: open it in Chrome or Edge. It has everything here but what only an app can do: scanning, the camera, the sidebar\'s projects and drives, several windows, the Recycle Bin and updates. Settings, recent folders and flags from the old web version carry over.',
            'Ready for a Mac app: jEditor now asks the app it runs in what it can do, and uses its words (Explorer or Finder, the Recycle Bin or the Trash). Nothing changes on Windows.'
        ]
    },
    {
        version: '1.35.1', date: '2026-10-16',
        items: [
            'jEditor is moving back to its first home on GitHub, xmui/jEditor, where it\'s becoming one app for Windows, Mac and the web. Updates now come from there; nothing changes on this PC, and Settings → Updates finds them as before.',
            'A project in the sidebar\'s list no longer sometimes shows no photo count: when the list was drawn again while counting, the count was known but not shown until the next redraw.'
        ]
    },
    {
        version: '1.35.0', date: '2026-10-16',
        items: [
            'Drag a folder onto a drive (or any folder) in the sidebar to copy it there: a project onto a customer\'s USB stick, say. It says how far it\'s got, with Stop; checks there\'s room first; and a copy that\'s stopped or fails leaves nothing behind. Folders come from the sidebar\'s lists, the open project\'s folder list, or Explorer (photos from Explorer are copied too). jEditor\'s own data stays behind.',
            'Drag a folder onto the rest of the sidebar to pin it.',
            'A USB drive in the sidebar shows how much room it has left, under its name, with a bar of how full it is (red when under a tenth is free).',
            'The New badge on a drive just plugged in sits in its row again, instead of taking a line of its own.',
            'The sidebar never scrolls sideways: long names are cut with an ellipsis.'
        ]
    },
    {
        version: '1.34.1', date: '2026-10-15',
        items: [
            'Rescan (`R`) no longer shows the same photo two or three times. Pressed while a project was still opening (a big one on a network drive takes a while), it found the photos not read yet and added them, and then the opening added them again. R now waits for the opening, which reads every photo anyway, and says so. Pressed several times in a row, the presses make one rescan, and a photo already shown is never added again.'
        ]
    },
    {
        version: '1.34.0', date: '2026-10-15',
        items: [
            'With photos selected on a narrower window, the selection bar moves off center, beside the size slider, before it gives up its labels or the slider goes.',
            'The pills refit as the photo count ("1446 / 1446") or the sort\'s name changes width, not just when the window does.',
            'The project list shows the open project\'s real photo count (1,446) instead of "1,000+": counting stops at 1,000 for the others, but the open one\'s photos are all known.',
            'Crop on a narrower window: Cancel sits with Save & next and Save on the bottom row, the tools above it, instead of Cancel at the start of the tools and Previous and Reset alone on a row.',
            'In the single view on a narrow window, messages go up a row instead of running into the prev / rotate / next pill.',
            'More (the … at the top right) opens its buttons on rows under the usual ones, at the same width, instead of stretching out over the file name; on a narrow window it stays above the folder list.',
            'Deleting (or moving away) the selected photos in the grid selects the next photo: the selection bar stays, and Delete goes on from there.',
            'Settings is tidied into pages, chosen on the left (along the top on a narrow window): Appearance (color, window, look), Toolbar & keys (keyboard shortcuts, layout, toolbar buttons), Messages, Projects (watching, cache, storage) and Updates, plus Auto crop (its test scans). It opens on the page you used last, keeps one size as you switch, and the arrow keys move between pages. Keyboard shortcuts moved from the bottom of Settings to Toolbar & keys.',
            'Renaming the open project works like renaming a photo in the top pill: the name on the project card is one button, with a pill behind it and a pencil by it on hover, and a single click renames (no more double-click).',
            'Fewer explainers in the sidebar: the folder-list hint, the projects-folder note and the empty Pinned note are gone (their buttons say it in their tooltips), and Pinned only shows once something is pinned. Undo history drops its how-to line too. Settings keeps its explanations.',
            'An empty grid has a button for the way out: Clear search when nothing matches the search or flag filter, All photos for an empty folder, and Scan or Show in Explorer for a project with no photos yet.'
        ]
    },
    {
        version: '1.33.0', date: '2026-10-15',
        items: [
            'Auto crop test scans, for a better Auto crop: when you save a crop on a photo Auto was used on, jEditor keeps the scan and where you cropped it on this PC (up to 1 GB), with whether Auto\'s crop was kept, corrected, or missed the print. Settings → Auto crop: turn it off, see how many are kept, Export… them to a folder, or Clear… them. Your photos aren\'t touched.'
        ]
    },
    {
        version: '1.32.0', date: '2026-10-15',
        items: [
            'A narrow window (half the screen or less, with or without the folder list) keeps every pill whole and none over another. Each row gives up its least needed parts in turn as the window narrows, measured rather than guessed: at the top, the sort becomes just its icon, then the photo count goes, then (in the grid) the file name; then header buttons move into More, least used first. The file pill moves off center rather than run under the buttons. At the bottom, "not saved yet" goes (the count stays), then the selection bar\'s labels, then the edits bar moves up above the size slider, the slider gets shorter, and last it goes (`Ctrl` + wheel still sizes the grid). Messages move up above the edits bar.',
            'More, opened on a narrow window, wraps onto a second row instead of running off the left edge.',
            'The folder pill switches to its short labels whenever the long ones would be cut off, so its search button no longer disappears.'
        ]
    },
    {
        version: '1.31.1', date: '2026-10-15',
        items: [
            'FastFoto scans no longer come out dark and oversaturated. Epson\'s FastFoto driver sends far more contrast than the FastFoto app saves, with the same stretch on every color, whatever its own settings. A FastFoto now starts at brightness 5, contrast −35 in the scan dock, which matches the app; it\'s said beside the sliders, and changing them is kept as before. This happens once, and only if you hadn\'t set your own brightness or contrast for it.',
            'The scan helper asks a TWAIN feeder for 8 bits a color, and Details says what the scanner sent (bits, and its brightness, contrast and gamma as scanned), for scans whose colors look wrong.'
        ]
    },
    {
        version: '1.31.0', date: '2026-10-15',
        items: [
            'Settings → Window background (Windows 11, version 22H2 or later): Mica or Acrylic behind jEditor, so the desktop shows softly through the start screen and the grid. Transparency sets how much shows through. Photos, Crop and Duplicates stay solid, so colors are judged as before. Solid, as before, to start with; it follows Windows\' Transparency effects setting.'
        ]
    },
    {
        version: '1.30.3', date: '2026-10-15',
        items: [
            'Deleting a photo on a network or USB drive (no Recycle Bin) no longer pops up "Can\'t open this file … contains system files". The photo goes to jEditor\'s trash on this PC, and moving it there was refused by Windows\' web engine; it\'s now copied there and then removed, as already happened after Cancel. Merging an old subfolder\'s .jeditor into the project\'s data could ask the same, once per file: fixed too.'
        ]
    },
    {
        version: '1.30.2', date: '2026-10-15',
        items: [
            'Auto crop on a scan that cut the print off at two opposite sides now works on real scans: 1.30.1 still said no print edge was found when the strips of bed were thin and grainy, because it looked for the bed all round the scan\'s edge first. It now looks at the two strips themselves: each one color the whole way along and ending at a straight edge, the two matching and parallel.'
        ]
    },
    {
        version: '1.30.1', date: '2026-10-15',
        items: [
            'Auto crop takes the bed off a scan that cut the print off at two opposite sides (a print a hair bigger than the scan area, or a feeder page cut to the photo): the strips of bed down the other two sides come off, and the photo is straightened by them. Before, Auto said no print edge was found.'
        ]
    },
    {
        version: '1.30.0', date: '2026-10-15',
        items: [
            'Scanner\'s own settings… (scan dock → Advanced, for a TWAIN feeder like the FastFoto): opens the scanner\'s own window just to choose its settings, such as Epson\'s color restoration and image enhancements, which jEditor can\'t name. Save there, and jEditor\'s feeder scans use them from then on. Forget goes back to the driver\'s defaults.',
            'Details lists the scanner\'s own settings with their values on each feeder scan, so a change made in its window shows.',
            'Renaming the open project: double-click its name on the project card, or the pencil that shows by the name on hover (as by a photo\'s name). The rename button is gone from the card.',
            'Settings → Messages: choose which messages pop up after you do something (rotating, flags, cropping, moving, deleting, renaming, undo, scanning, photos loaded). Rotation messages are off to start with. Errors and warnings always show.',
            'The edits-not-saved bar moved to the grid\'s bottom row, left of the size slider (above it when the row is full), with its buttons sitting evenly in it; it\'s no longer stacked under the file name, and the single view stays clear.',
            'With Save edits when done on, rotating a photo turns it smoothly again (in the grid and the big view) instead of jumping: the photo on screen turns, and the redrawn one takes its place.'
        ]
    },
    {
        version: '1.29.1', date: '2026-10-15',
        items: [
            'FastFoto colors: scans with the scanner cropping each photo itself asked the Epson driver for nothing about brightness and contrast, so it used whatever Epson Scan 2 last saved, which gave strong, oversaturated contrast. jEditor now asks for neutral brightness and contrast (its own sliders still apply), and Details shows what the driver had.'
        ]
    },
    {
        version: '1.29.0', date: '2026-10-14',
        items: [
            'Scan whole glass: next to Preview in the scan dock, it scans the whole glass as one photo at the resolution chosen, with no preview or boxes (Auto crop each photo still trims it to the print, when on).',
            'The scan and camera docks keep their buttons in sight: the settings scroll behind them, so Scan is never below the fold.',
            'American spelling throughout: color, gray, center, canceled. The scan color choice reads Grayscale.',
            'A project opens in one window only: opening it again (sidebar, Ctrl+click, Open in a new window) brings its window forward, so two windows can\'t write over each other\'s flags and edits.',
            'Scan more and Try again keep the names you typed (Smith-B-006 after Smith-B-005), and Scan or Preview pressed while jEditor is still asking the scanner what it can do waits instead of saying a scan is already running.',
            'Crop saves exactly the crop on screen when you press Save, and the editor waits while it writes. Edits made while Save edits is writing wait for it too, so none is lost or applied twice.',
            'Duplicates: the search stops when you close it, `Ctrl+Z` restores, and `Enter` on a button presses that button.',
            'Rename with {date} waits for capture dates instead of using file dates; a failed rename says which photos kept a temporary name.',
            'Renaming a project keeps its flags and edits in every case, and a photo renamed onto an old name doesn\'t take that photo\'s flags.',
            'Updates: a stalled download fails with a message instead of hanging, and a setup Windows blocks says so.',
            'A tethered shot that can\'t be saved is kept in a jEditor-unsaved folder instead of lost; the scan helper is shut down cleanly when a scan ends early.',
            'Smaller fixes: sidebar photo counts update, Preparing previews no longer sticks, PNG scans show their size and DPI, settings are shared safely between windows, and a crashed page reloads itself.'
        ]
    },
    {
        version: '1.28.0', date: '2026-10-14',
        items: [
            'Shortcut profiles: Keyboard shortcuts (`?`) has a Profile list. Lightroom Classic gives Lightroom\'s keys: `R` crop, `E` single view, `G` grid, `Ctrl+[` and `Ctrl+]` rotate, `P` star, `X` needs rescan, `U` clear, `6`–`9` color labels, `F5` rescan. Make your own with New profile…; each profile keeps its own changes.',
            'Opening a project while another was still loading could mix their photos and flags; the first open now stops.',
            'Flags changed just before switching project are saved to it, and can no longer erase the next project\'s flags. Taking the last flag off a photo is saved too.',
            'Kept edits follow photos that are renamed or moved.',
            'Renaming a folder only in capitals (wedding → Wedding) while a photo in it is open elsewhere now says it couldn\'t, instead of risking the folder.',
            'Auto crop no longer fails with "Maximum call stack size exceeded" on prints laid touching.',
            'The No flag filter shows unflagged photos; Esc in Rename only closes it; a camera date of 0000:00:00 is no date (not 1899).',
            'FastFoto auto-size scans work when the Windows user name has accents, and closing a window mid-scan no longer shows an error.'
        ]
    },
    {
        version: '1.27.0', date: '2026-10-14',
        items: [
            'A new photo finder behind Auto crop, batch Auto crop, feeder scans and Preview and crop. It learns the scan\'s background from its edge (a lid, a feeder\'s backing and the white past a short photo), so it copes with lid shading, dust, dark photos on a dark lid, white-bordered prints on a white lid, tilted prints and prints laid touching. Ordinary photos, even ones with a plain sky, aren\'t taken for scans.',
            'The FastFoto crops each photo itself: jEditor now turns on the scanner\'s own auto-size (as in Epson\'s software), with no scanner window. Advanced → The scanner crops each photo itself (on to start with); if a scanner can\'t, jEditor scans the usual way and crops each photo.',
            'Preview and crop: click a print to box it, tilted to match it; or drag to draw a box. The print-size boxes are gone. Choose the glass size under Glass (remembered for each scanner; the OpticBook A300 is known to be A3), and the preview is sharper (about 150 dpi, only to find the prints: the scan itself is at the resolution chosen).',
            'Each scanned photo opens large as it comes in, like the camera\'s (Show each photo as it comes in).',
            'A scanner unplugged, switched off or asleep, a paper jam or an empty feeder now gets a proper dialog saying what to check, with Try again (the names carry on).',
            'Settings are remembered for each scanner; a photo feeder starts at 300 dpi. The scanner\'s own window brings each photo over whole now, which was slow on the FastFoto, and Details times each page.',
            'New project in the sidebar: names a new folder in your projects folder and opens it.',
            'Rename projects and folders: right-click one in the sidebar → Rename…, or the pencil on the project card. Its flags, kept edits and thumbnails go with it, and a pin follows it.'
        ]
    },
    {
        version: '1.26.0', date: '2026-10-14',
        items: [
            'Save edits when done, a setting for each project (on its card in the sidebar, or right-click the grid). Crops, straightening, turns and batch Auto crop are kept on the photos instead of being saved into them straight away, so they can be changed as often as you like before anything is written.',
            'Recrop any time: Crop opens on the whole photo, at the crop you kept, so nothing is lost by cropping too tight. Batch Auto crop is the same: check each photo (Crop, then `Shift+Enter` for Done & next) and fix the ones it got wrong.',
            'The grid, film strip and viewer show each photo as it will be saved, with a pencil on the edited ones. The bar under the toolbar counts them, with Save and Discard. Save writes them into the photos (the originals are kept, so `Ctrl+Z` puts them back with the edits kept again) or exports copies of every photo, edited ones with their edits, into "jEditor Export".',
            'Kept edits stay with the project when jEditor is closed. Right-click a photo for Discard edit.',
            'Auto crop works on feeder scans (FastFoto): each page comes out the feeder\'s full length with the photo at the top and backing and white around it; Auto crop now finds the photo on such a page, trims everything else and straightens it. Shift+A and the crop editor\'s Auto recognize these pages too, so ones scanned before can be fixed.',
            'Scanners whose driver won\'t open with the newer TWAIN manager (the OpticBook A300): jEditor now tries again in Older TWAIN mode by itself, and when that works, keeps it on for that scanner and says so. A scanner that won\'t say what it has gets both How choices (the glass and the feeder) instead of none.',
            'Undo history: the new History button in the toolbar (or `H`) lists every step Ctrl+Z can take back, newest first: what it was, which photos and when. Click a step to go back to before it; jEditor asks first, naming everything that will be undone. Like the other toolbar buttons, it can be moved to More or hidden in Settings.'
        ]
    },
    {
        version: '1.25.0', date: '2026-10-14',
        items: [
            'Scanning uses jEditor\'s own settings now, no scanner window: How picks the glass (preview and crop) or the feeder, from what the scanner has. The scanner\'s own window is still there, under Advanced, for when you need its extras.',
            'Settings in the scan dock: resolution, color or grayscale, file type (JPEG with a quality, PNG, or TIFF), and brightness and contrast (shown on the preview as you move them). Saved setups keep a combination under a name to pick next time.',
            'The feeder (FastFoto): Sides is Front, Back or Both; with both, each back is saved beside its photo as Smith-014-b.jpg. The FastFoto sends the back as its front, so jEditor swaps them for it (Advanced → front and back are swapped; remembered for each scanner).',
            'Preview and crop: tilt a box to match a crooked print with the round handle above it (the photo comes out straight), and ↻ turns it a quarter so the photo comes out the right way up (the arrow shows which way). Add a box at an exact print size (wallet, 3½×5, 4×6, 5×7, 8×10, 8½×11), wide or tall, where there\'s room on the glass.'
        ]
    },
    {
        version: '1.24.1', date: '2026-10-13',
        items: [
            'Browsing in the sidebar no longer opens folders by mistake: in Pinned and This PC, clicking a folder only opens it out to show what\'s inside. Open (beside it when you point at it) or a double-click makes it the project. Projects in your projects folder still open with one click.',
            'Settings: dragging toolbar controls to reorder them works again (it was taken for photos being dropped in).'
        ]
    },
    {
        version: '1.24.0', date: '2026-10-13',
        items: [
            'Tethered shooting: Camera in the toolbar connects a Sony Alpha (A7 III, A7 IV and similar) over USB and shoots straight into the open project. Set the camera to PC Remote first: Menu → Network (or Setup) → USB Connection → PC Remote.',
            'The camera dock shows its live view (bigger with the expand button) and the last photos in. Take a photo with the round button, Take photo, or `F12` anywhere in jEditor; shots taken with the camera\'s own shutter button come in too. Each new photo opens large (it can be turned off).',
            'Photos are named in the project\'s sequence, like scans (Smith-014.jpg); RAW + JPEG keep one number (Smith-014.arw beside Smith-014.jpg). Keep a copy on the camera\'s card is on to start with.',
            'Details (`>_`) shows what the camera says, for when it doesn\'t connect. jEditor talks to the camera through Windows\' own driver: nothing else needs installing.'
        ]
    },
    {
        version: '1.23.0', date: '2026-10-13',
        items: [
            'Preview and crop, for a flatbed like the OpticBook: in the scan dock, choose How → Preview and crop. Lay prints on the glass, as many as fit; jEditor previews the glass, with no scanner window, and puts a box round each print it finds.',
            'Adjust the boxes: drag on the glass to add one, drag a box to move it, or its corners to resize it; × or `Delete` removes one. Choose the resolution (from what the scanner offers; 600 dpi to start with) and color or grayscale, then Scan: the glass is scanned once and each box saved as its own photo, named in order. Auto crop each photo then trims each to its print and straightens it.',
            'Scan more previews the glass again for the next prints, and the names carry on. How you scan is remembered for each scanner, and Stop works while it previews too.'
        ]
    },
    {
        version: '1.22.1', date: '2026-10-13',
        items: [
            'Details in the scan dock (the `>_` button): jEditor\'s log, live, showing what the scanner\'s driver is doing as it does it. Errors are in red. Copy copies the lines to send on; Log file shows the whole log in Explorer. It opens by itself when a scan fails.',
            'The log now also says how each TWAIN scan is set up (which TWAIN manager, transfer mode and whether it goes through the 32-bit helper).'
        ]
    },
    {
        version: '1.22.0', date: '2026-10-13',
        items: [
            'Two projects at once: New window (`Ctrl+Shift+N`, or `Ctrl`+click a project in the sidebar) opens another jEditor window, and Split (on the project card) puts this window and another side by side.',
            'Photos dragged from one window onto a folder in the other, or onto its photos, move there (hold `Ctrl` to copy). `M` lists the other window\'s folders too. `Ctrl+Z` puts them back.',
            'The scan dock: Scan now opens a panel that floats over the photos instead of a box in the way. Keep working, or work in another window, while it scans: it shows the last photos as they come in, with Stop, then Scan more (the names carry on) or Change settings. Drag it by its title; — makes it small.'
        ]
    },
    {
        version: '1.21.0', date: '2026-10-13',
        items: [
            'A new sidebar. At the top, the open project: its name, where it is, how many photos, and Scan, Show in Explorer and Pin. Then its folders, as before.',
            'Projects: every project in your projects folder (chosen the first time; click its name to change it), newest first, with how many photos and when each last changed, and a search box. Projects opened from elsewhere are listed under them. Click one to open it.',
            'Pinned: folders you pin (the pin beside any folder), and the folders pinned in Explorer\'s Quick Access. This PC: the drives, which open out. A USB drive plugged in is marked New, and can be ejected from here.',
            'The start screen shows the same projects, pinned folders and drives.',
            'A folder with no photos in it opens, ready to scan into or fill from Explorer, instead of saying No photos found. Deleting the last photo keeps the project open too.',
            'While a scan runs, a message says which scanner and offers Stop, for a scanner whose window never shows. If its driver doesn\'t respond, jEditor gives up on it after 5 seconds and starts the scanning helper afresh next time.',
            'Compatibility mode in the Scan box, for TWAIN scanners whose window never opens (some Plustek drivers, like the OpticBook\'s): it uses Windows\' older TWAIN manager and takes the whole image at once. Remembered for each scanner.',
            'Settings → Updates → Show log opens jEditor\'s log in Explorer, to send when something goes wrong.',
            'Order is now project everywhere on screen.'
        ]
    },
    {
        version: '1.20.2', date: '2026-10-13',
        items: [
            'Updating from inside jEditor no longer fails and rolls back: the setup now waits until jEditor has really closed before replacing its files.',
            'If an update still doesn\'t install, jEditor opens again on the version you had and says so, with where the setup\'s log is, instead of just closing.'
        ]
    },
    {
        version: '1.20.1', date: '2026-10-12',
        items: [
            'TWAIN scanners (the FastFoto through Epson Scan 2, not just its WIA version) now scan through a small 32-bit helper, the way NAPS2 does, using the scanners\' 32-bit drivers. It brings its own TWAIN manager, so nothing extra needs installing.',
            'Auto crop each photo (on to start with, in the Scan box): prints of any size are found on each scan and cropped to, as soon as the scan is in. Ctrl+Z puts the scans back as they were.',
            'Photos added to the open folder (by a scanner, say) just appear, without a message for each batch. R still says what changed.',
            'jEditor keeps a log of what it does (%LOCALAPPDATA%\\jEditor\\logs), including each scan step by step, for when something goes wrong.'
        ]
    },
    {
        version: '1.20.0', date: '2026-10-12',
        items: [
            'Scan straight into the open order: click Scan in the toolbar, pick the scanner, the folder and the names, and the scanner\'s own window opens (Epson Scan 2, Plustek). Each photo is saved into the order as it\'s scanned and shows up straight away, so a stack in the FastFoto feeder fills the grid while it scans.',
            'Names follow on from the folder\'s photos (Smith-014.jpg after Smith-013.jpg), each folder with its own sequence, and Scan more carries on where the last scan stopped. Names already taken are skipped, never overwritten.',
            'Browse other orders, folders and drives: the folder list has a Browse tab with your recent orders (switch with one click), the drives on this PC and the usual folders. Click into any folder to see how many photos it has, then Open as order. The start screen lists the drives too.',
            'Orders on a USB stick: plugging one in while jEditor is open offers to browse it, and it\'s listed first under Drives. Take it out and Browse steps back out of it.'
        ]
    },
    {
        version: '1.19.0', date: '2026-10-12',
        items: [
            'Order folders now hold only photos. What jEditor keeps for an order (flags, the thumbnail cache, Auto crop originals) is kept on this PC instead of in a .jeditor folder. An order\'s old .jeditor folder is moved out the next time it\'s opened, flags and all.',
            'Deleted photos go to the Windows Recycle Bin, and `Ctrl+Z` still brings them back. On a network or USB drive, which has no Recycle Bin, jEditor keeps them itself until you clean up.',
            'Stored orders (Settings → Folder → Manage…) lists every order jEditor keeps data for, newest first, with how much room each takes. Open an order again from there, remove its cache or everything, remove every cache at once, or remove orders whose folder is gone.',
            'Updates: jEditor looks for a new version once a day (Settings → Updates, where you can also check by hand or turn this off). Click Update and it downloads, installs and opens again on its own, still without admin rights.'
        ]
    },
    {
        version: '1.18.1', date: '2026-10-12',
        items: [
            'Messages and the progress pill moved to the bottom-left corner, so they no longer cover the middle of the photo. In the grid they sit beside the folder list when it\'s open.',
            'Fixed photos flashing as if selected for a moment when switching back to the grid: the ones selected the last time you were in the grid lit up again before clearing.'
        ]
    },
    {
        version: '1.18.0', date: '2026-10-12',
        items: [
            'Photos deleted in File Explorer no longer get stuck in jEditor. Deleting a photo that\'s already gone just takes it off the screen, a delete that Windows never finishes gives up on that file after 30 seconds instead of hanging, and a stuck operation no longer stops the folder watch from noticing photos deleted elsewhere.',
            'A photo a scanner is still saving is added once it\'s whole, not half-written, and a preview that can\'t be made or shown is tried again instead of staying blank.',
            'Folder details: in the grid, `I` (or Order info / Folder info in the right-click menus) shows the folder you\'re in: how many photos, here and with subfolders, total size, average and largest photo, file types, dates, flags, and for the whole order how much room jEditor\'s .jeditor folder takes (trash, cache, Auto crop originals). Select several photos to see the same for the selection. Single view still shows the photo\'s own details.',
            'The folder list shows the total for what you\'re looking at, such as 1,240 photos · 4.80 GB. Click it for the details. Hovering a folder shows its size too.',
            'The film strip\'s background is always black, in both themes.',
            'In single view, the controls above the film strip fade away a few seconds after they appear, leaving the photo the screen. Move the pointer to where they were and they come back. To do without them altogether, turn off Buttons above the film strip in Settings.',
            'The selection bar in the grid is centered on the photos again, beside the folder list when it\'s open.',
            'Opening an order whose subfolder has a .jeditor folder of its own (because that subfolder was once opened on its own) merges it into the order\'s and removes it, so the order has just one. Its deleted photos and Auto crop originals move into the order\'s .jeditor, named after the subfolder, and its flags join the order\'s. Its cache is dropped and rebuilt when needed. If anything can\'t be moved, that .jeditor is left where it is.'
        ]
    },
    {
        version: '1.17.0', date: '2026-10-12',
        items: [
            'A new look: one consistent set of colors, type, spacing, icons and buttons across every screen, with quieter neutral grays so the photo stands out and the accent color only marking what\'s selected, focused or the main action.',
            'Settings (the gear, or `Ctrl+,`) replaces Customize controls. New in it: a light theme (or match the system), the color behind photos (black, gray or light, for judging color), Comfortable density for bigger text and controls, and Subtle glass, which is faster on older computers.',
            'The toolbars no longer switch between light and dark as you move through bright and dark photos. They stay readable over any photo.',
            'Clean up, Export, error messages and the big Auto crop question are now dialogs in the app instead of browser pop-ups. Clean up lists what it will remove and starts on Cancel.',
            'The selection bar is grouped and never runs off the edge: Rotate, Auto crop, Move to, Rename and Delete, with Export, Copy to and Rotate 180° under ⋯.',
            'Selected photos show a tick as well as the colored ring, and the current photo has a white ring of its own, so the two are easy to tell apart. Tiles no longer grow on hover.',
            'Messages appear at the bottom center, above the toolbars, instead of covering the folder pill or the top of the grid. In crop and duplicates they appear at the top.',
            'Crop and straighten: the toolbar is regrouped with Save on the right, and the straighten slider and level line follow the accent color.',
            'The start screen is simpler, with Settings and Keyboard shortcuts at the bottom.',
            'Keyboard: every button, the folder list and the flag list can be reached with `Tab`, with a visible focus ring; the right-click menu works with the arrow keys; dialogs keep focus inside until they close. Toolbar buttons can be reordered with `Alt+↑` / `Alt+↓` in Settings.',
            'Works better in a narrow window and on tablets.'
        ]
    },
    {
        version: '1.16.0', date: '2026-10-12',
        items: [
            'jEditor watches the open folder. New photos (a scanner saving into the order, say) slot into the grid where they belong without losing your place, with a brief glow, and a message offers Show. Photos deleted or edited in another program are picked up too. Turn it off with Watch the folder for changes in Customize controls.',
            'Rescanning (`R`) and opening a folder are quicker, most of all on a network drive: folders are listed several at a time, and only new photos are opened. An unchanged order rescans in milliseconds. `R` now also notices photos removed or edited elsewhere.',
            'Flags: `P` stars a photo, `X` marks it as needing a rescan, `1`–`5` give it a color label (red, yellow, green, blue, purple) and `U` clears them. In the grid they apply to the selection. They show on the tiles, the film strip and beside the file name, and are kept with the order in .jeditor, so they follow renames and moves and go with the order to another computer. `Ctrl+Z` undoes them.',
            'The folder list has a Flags section with counts. Click one to show only those photos, then `Ctrl+A` selects them for Move to, Export or Delete. Right-click it to copy or save the list of names: the rescan list for whoever is on the scanner.',
            'The right-click menu starts with a row of flag buttons.',
            'Search: `Ctrl+F` or `/` (or the magnifier in the folder pill) finds photos by name and folder. Every word you type must match; `is:star`, `is:rescan`, `is:red` and the other colors find flags.',
            'Auto Crop on the selection bar (`Shift+A`) runs Auto on every selected photo in the background: it finds the print, straightens it and crops to it, with the aspect ratio last chosen in the crop editor. Photos with no print edge are left alone. The originals are kept in .jeditor/originals, so one `Ctrl+Z` puts the whole batch back.',
            'Opening a folder that\'s inside an order you\'ve opened before (one on the Recent list) offers to open the whole order at that folder instead, so the order keeps one .jeditor rather than getting a second one in the subfolder.',
            'Accent color in Customize controls: pick a swatch or any color, and everything blue follows it. Text on it turns dark when the color is light.',
            'Messages are quieter glass pills that match the top bar, with a small icon for what happened, and slide in and out smoothly. The same message twice shows ×2 instead of stacking, and a message with a button (Undo, Show) stays up while the pointer is on it.',
            'The selection bar keeps clear of the folder list, and of the grid size slider when there\'s room.'
        ]
    },
    {
        version: '1.15.1', date: '2026-10-07',
        items: [
            'Zooming the grid (the slider or `Ctrl` + wheel) keeps your place: the highlighted photo stays where it is on screen while the tiles grow or shrink around it. If it\'s out of sight, the photo in the middle of the view stays put instead.',
            'Rescanning the folder (`R`) keeps your place too: when new photos come in, the highlighted photo stays where it is on screen.',
            'Fixed the grid jumping after zooming, when rows above had been scrolled past.'
        ]
    },
    {
        version: '1.15.0', date: '2026-10-07',
        items: [
            'Recent orders on the start screen, under Open Folder: the last six folders you opened, newest first. Click one to open it again without picking it. Chrome may ask once more for permission to edit it.',
            'Hover a recent order and click × to take it off the list. The folder itself isn\'t touched.',
            'If a recent folder has been moved, renamed or deleted, jEditor says so and offers to take it off the list.',
            'The three pills along the top (folders, file name, controls) now match: same height, text and glass. They all follow the UI size setting.',
            'The folder pill is simpler: no photo count and no New folder button. New folder is at the bottom of the folder list, on `Shift+N`, and in the grid\'s right-click menu.',
            'The file path chip at the bottom left shows in single view only; the grid has the folder list and folder pill for that.',
            'Fixed grid tiles touching the row below when they stretch to fill the width; every tile now has the same gap all round.'
        ]
    },
    {
        version: '1.14.1', date: '2026-10-07',
        items: [
            'The folder controls in grid view are a pill at the top left, beside the other two, instead of a bar across the grid, so the grid starts higher up. The folder list toggle, All photos / Folders, the folder you\'re in and New folder are all in it; on a narrow window it keeps to the essentials.'
        ]
    },
    {
        version: '1.14.0', date: '2026-10-07',
        items: [
            'Folders, for collating an order into labeled folders. In grid view, a folder list on the left shows every folder (folders inside folders too) with its photo count. Click one to see just its photos.',
            'All photos shows every photo in the order, whatever folder it\'s in, with each photo\'s folder named on its tile. `A` switches between All photos and folders.',
            'Drag photos onto a folder to move them there. Hold `Ctrl` (or `Alt`) while dropping to copy them instead.',
            '`M` moves the selection (or the photo you\'re looking at) to a folder, `Shift+M` copies it. Type to find a folder, or type a new name to make the folder and move the photos into it in one go.',
            'If a photo with the same name is already in the folder, you\'re asked whether to keep both (the new one gets a number), skip it, or replace the old one (which goes to the trash).',
            'Make, rename and delete (empty) folders from the folder list, the bar above the grid (`Shift+N` makes one), or by right-clicking a folder.',
            'Hide the folder list (`Ctrl+B`) to work with folder tiles and a breadcrumb in the grid instead. `Backspace` goes up a folder.',
            'In a folder, `←` `→`, the film strip and Rename All cover that folder\'s photos only.',
            '`Ctrl+Z` undoes a move or copy in one step, including any photos it replaced and the folder made for it, and undoes making, renaming or deleting a folder.'
        ]
    },
    {
        version: '1.13.0', date: '2026-10-05',
        items: [
            'Opening a folder again after rotating photos is as quick as opening it with no changes. Before, every rotated photo\'s thumbnail and preview were made again from the full scan (120 big scans: 3.3 s → 0.2 s).',
            'Paging through photos you\'ve just rotated stays quick: their previews are kept instead of made again.',
            'Thumbnails and previews of JPEGs are made 2–4× faster, so a new order is ready sooner (2000 photos: 48 s → 21 s). The bigger the scans, the bigger the gain.',
            'Sorting by name is quicker on big orders.'
        ]
    },
    {
        version: '1.12.4', date: '2026-10-05',
        items: [
            'Rotate 180° is on `\\` now (it was `/`). Like any shortcut, it can be changed with `?`.'
        ]
    },
    {
        version: '1.12.3', date: '2026-10-05',
        items: [
            'Zoom goes up to 3200% of the photo\'s pixels. Past 100% the pixels show as sharp squares, with no smoothing.',
            'The mouse wheel zooms towards the pointer, the same amount each notch (about 25 notches from fit to 3200%). Trackpad pinch works too.',
            'A small readout shows the zoom level while zooming.',
            '`/` turns the photo 180° (the whole selection in the grid, and in the crop editor too). It\'s also in the right-click menu. (Moved to `\\` in 1.12.4.)',
            'Undoing a rotation of a grid selection puts back every photo in one step. Before, each `Ctrl+Z` undid one photo, and only the last 50 could be undone.',
            'Fixed double-click zooming to the wrong size (not 100%) on a photo that had been rotated.'
        ]
    },
    {
        version: '1.12.2', date: '2026-10-02',
        items: [
            'What\'s New: this list, in the More menu and on the start screen. The first time a new version opens, a notice links to it.',
            'The version shows in the window\'s title bar.'
        ]
    },
    {
        version: '1.12.1', date: '2026-10-02',
        items: [
            'Deleting many photos at once is much faster: they are moved into the trash instead of copied (300 photos: 13.6 s → 0.2 s). Undo is faster too.',
            'A progress pill shows while a big delete or restore runs.'
        ]
    },
    {
        version: '1.12.0', date: '2026-10-01',
        items: [
            'Crop and straighten: the frame stays in the middle and the photo moves behind it. After resizing, the view zooms so the crop fills the screen.',
            'Drag inside the frame to move the photo, outside it to rotate. Straightening turns the photo around the middle of the crop instead of shrinking the whole picture.',
            'Hold `Ctrl` (`⌘` on a Mac) and drag along a horizon or print edge to level it. `Shift` keeps the crop\'s shape, `Alt` resizes from the center.',
            'Auto (`Shift+A`) finds the print on a scan, straightens it and crops to its edges. Every photo runs Auto as each photo opens, for working through an order with `Shift+Enter`.',
            '`Ctrl+Z` and `Ctrl+Shift+Z` undo and redo inside the crop editor.',
            'Dragging outside the frame no longer draws a new crop box; it rotates instead.'
        ]
    },
    {
        version: '1.11.3', date: '2026-10-01',
        items: [
            'Grid and film-strip tiles show a spinner while their thumbnail loads, instead of a black square.',
            'Double-click a photo to zoom to 100% on that spot; double-click again to fit.'
        ]
    },
    {
        version: '1.11.2', date: '2026-10-01',
        items: [
            'Fixed the "Preparing previews" pill being unreadable on light photos.',
            'Scans that are already about screen size open faster.'
        ]
    },
    {
        version: '1.11.1', date: '2026-10-01',
        items: [
            'Fixed the web app sometimes failing to start for a few minutes after an update.'
        ]
    },
    {
        version: '1.11.0', date: '2026-10-01',
        items: [
            'jEditor keeps its data in a `.jeditor` folder inside the photo folder: the trash, plus cached thumbnails and duplicate data. Another computer opening the same order (say on a shared drive) gets them without recomputing.',
            'Clean Up Folder empties the trash and removes the cache when an order is finished.',
            'Batch rename: a name plus a sequence number, ordered by the current sort, date taken, name, date modified or size.',
            'Fixed photos sometimes showing a broken image after rotating.'
        ]
    },
    {
        version: '1.10.0', date: '2026-10-01',
        items: [
            'Smooth with 2000-photo orders: stepping through photos no longer hitches, and the grid and film strip stay quick.',
            'Rotating many photos at once is about 2.5× faster.',
            'The duplicate finder uses less memory and no longer freezes the page on big orders.'
        ]
    },
    {
        version: '1.9.2', date: '2026-10-01',
        items: [
            'Undo uses much less memory: rotations are undone by rotating back. Undo keeps up to 50 steps.',
            '`Ctrl+Shift+D` shows a performance readout, for troubleshooting slowdowns.'
        ]
    },
    {
        version: '1.9.1', date: '2026-09-28',
        items: [
            'The duplicate finder no longer groups unrelated scans: the scanner bed and borders are ignored, and each match shows a percentage.'
        ]
    },
    {
        version: '1.9.0', date: '2026-09-27',
        items: [
            'Rebuilt crop and straighten: always works from the photo on disk, never leaves empty corners, has print-size presets, Previous (reuse the last crop) and Save & Next.',
            'Crops keep the capture date, camera details, color profile and DPI.',
            'Rotating scanner JPEGs is lossless, even when they have no orientation tag.',
            'Big scans open instantly from a screen-sized preview; zooming in shows the original.',
            'Keyboard shortcuts can be viewed and changed (`?`).',
            'Find Duplicates (work in progress): exact copies and re-scans, reviewed side by side.'
        ]
    },
    {
        version: '1.8.1', date: '2026-07-09',
        items: ['The progress pill and messages moved to the top left, clear of the controls.']
    },
    {
        version: '1.8.0', date: '2026-07-09',
        items: [
            'Install jEditor as an app from Chrome or Edge; it works offline.',
            'Each version is published as a GitHub release with a single-file download.'
        ]
    },
    {
        version: '1.7.0', date: '2026-07-09',
        items: [
            'Customize the controls: reorder them, move them into More or hide them, make the pill vertical and change the UI size.',
            'The film strip can be resized by dragging its top edge.',
            'One pill shows all background work in progress.'
        ]
    },
    {
        version: '1.6.0', date: '2026-07-09',
        items: [
            'Undo (`Ctrl+Z`) for rotations, crops, renames and deletes.',
            'Delete moves photos to a trash folder instead of deleting them.',
            'Sort by date taken, rename photos, export resized copies, slideshow, and a right-click menu.',
            'Drag over the grid to select photos.'
        ]
    },
    {
        version: '1.5.0', date: '2026-07-08',
        items: ['File Info panel (`I`) with size, dates and camera, and the photo\'s location in the corner.']
    },
    {
        version: '1.4.1', date: '2026-07-08',
        items: ['Crop and film-strip buttons moved into the top-right controls.']
    },
    {
        version: '1.4.0', date: '2026-07-08',
        items: ['Smooth grid scrolling: thumbnails are made in the background for the whole folder.']
    },
    {
        version: '1.3.0', date: '2026-07-07',
        items: ['Rotation shows instantly everywhere while the file is saved in the background.']
    }
];

// Lines about what only the apps have (host.js features): by version, the
// start of the line and the feature. On the web What's new marks them "In
// the apps", and in an app without it "Not in this app", rather than
// promising them
// (script.js: renderWhatsNew). A line that names its system already ("On
// the Mac, …", "Windows: …") says so itself. test/parity.test.js checks
// each one is a line here, and that a line about scanning, the camera, the
// sidebar's drives and pins, windows, the bin or updates is marked.
const CHANGELOG_NEEDS = {
    '2.1.0': [['Scan and Camera share a panel', 'scan'], ['Scanning from the glass: Keep this area', 'scan'], ['Drag photos onto any place in the sidebar', 'places'], ['Drag photos out of jEditor', 'dragOut'], ['Burning CDs and DVDs, made over', 'burn'], ['Export → USB drive or card with photos selected', 'places'], ['Export to a drive asks where', 'places'], ['Export to several drives at once', 'severalDrives'], ['USB sticks and memory cards stay out of Recent', 'flashDrives']],
    '2.0.0': [['Scan and Camera ask the first questions first', 'scan'], ["The sidebar's folder trees start folded", 'places']],
    '1.50.2': [["The sidebar's Projects list is shorter", 'places'], ['Scanning: Turn upright turns each photo', 'scan'], ['Copying a project to a USB drive no longer', 'places'], ['Right-click a USB drive or card in the sidebar', 'places']],
    '1.45.0': [['Export is one window, from the Export button', 'places'], ['Move to… and Copy to… go to any folder', 'places'], ['The scanner list has only the scanners', 'scan'], ['Resolutions in the scan window', 'scan'], ['The scan window can be resized', 'scan'], ['Auto crop each photo in the scan window', 'scan']],
    '1.44.1': [['Scanning on an Epson sheet feeder (the FastFoto)', 'scan'], ['Scanning on an Epson sheet feeder starts', 'scan'], ['The scan window\'s choices', 'scan'], ['The scan window always opens', 'scan']],
    '1.44.0': [['Copy a project to a USB drive or card in one step', 'places'], ['The scanner window is cleaner', 'scan']],
    '1.43.1': [['Scanning on a sheet feeder that crops', 'scan'], ['Auto crop on a feeder scan', 'scan']],
    '1.41.0': [['Beta builds: Settings → Updates', 'updates']],
    '1.35.0': [['Drag a folder onto a drive', 'places'], ['Drag a folder onto the rest of the sidebar', 'places'], ['A USB drive in the sidebar', 'places'], ['The New badge on a drive', 'places']],
    '1.34.0': [['Fewer explainers in the sidebar', 'places']],
    '1.31.1': [['FastFoto scans no longer', 'scan'], ['The scan helper asks', 'scan']],
    '1.30.3': [['Deleting a photo on a network or USB drive', 'recycle']],
    '1.30.0': [['Scanner\'s own settings…', 'scan'], ['Details lists the scanner\'s own settings', 'scan']],
    '1.29.1': [['FastFoto colors', 'scan']],
    '1.29.0': [['Scan whole glass', 'scan'], ['The scan and camera docks', 'scan'], ['A project opens in one window only', 'windows'], ['Scan more and Try again', 'scan'], ['A tethered shot', 'camera']],
    '1.27.0': [['The FastFoto crops each photo itself', 'scan'], ['Preview and crop: click a print', 'scan'], ['A scanner unplugged', 'scan'], ['Settings are remembered for each scanner', 'scan'], ['New project in the sidebar', 'places'], ['Rename projects and folders', 'places']],
    '1.26.0': [['Scanners whose driver', 'scan']],
    '1.25.0': [['Scanning uses jEditor\'s own settings', 'scan'], ['Settings in the scan dock', 'scan'], ['The feeder (FastFoto)', 'scan']],
    '1.24.1': [['Browsing in the sidebar no longer', 'places']],
    '1.24.0': [['Tethered shooting', 'camera'], ['The camera dock', 'camera']],
    '1.23.0': [['Preview and crop, for a flatbed', 'scan'], ['Adjust the boxes: drag on the glass', 'scan'], ['Scan more previews the glass', 'scan']],
    '1.22.1': [['Details in the scan dock', 'scan'], ['The log now also says how each TWAIN', 'scan']],
    '1.22.0': [['Two projects at once', 'windows'], ['The scan dock', 'scan']],
    '1.21.0': [['A new sidebar. At the top', 'places'], ['Projects: every project in your projects folder', 'places'], ['Pinned: folders you pin', 'places'], ['The start screen shows the same projects', 'places'], ['While a scan runs', 'scan'], ['Compatibility mode in the Scan box', 'scan'], ['Settings → Updates → Show log', 'log']],
    '1.20.1': [['TWAIN scanners', 'scan'], ['Auto crop each photo (on to start with, in the Scan box)', 'scan']],
    '1.20.0': [['Scan straight into the open order', 'scan'], ['Browse other orders, folders and drives', 'places'], ['Orders on a USB stick', 'places']],
    '1.19.0': [['Deleted photos go to the Windows Recycle Bin', 'recycle'], ['Updates: jEditor looks for a new version', 'updates']]
};

for (const entry of CHANGELOG) {
    entry.kinds = entry.items.map(it => typeof it === 'string' ? null : Object.keys(it)[0]);
    entry.items = entry.items.map(it => typeof it === 'string' ? it : Object.values(it)[0]);
    const needs = CHANGELOG_NEEDS[entry.version] || [];
    entry.needs = entry.items.map(t => (needs.find(([start]) => t.startsWith(start)) || [])[1] || null);
}
