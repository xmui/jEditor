# The consistency survey

`survey.js` opens every surface in `surfaces.js` in light and dark, takes a
picture of each, and counts every button height, corner, text size, gap,
color, shadow and icon style in use. It's for the before and after of the
design work, and to grow into a test.

    PHOTOS=<a folder of JPEGs> node design/review/survey.js design/review/out

Add an area (`Adjust`) or part of a name to do just those. `SCALE=2` takes
pictures at twice the pixels, `WORKERS` sets how many run at once, and
`TWEAK=try.js` runs a script in the page first, to try a change. The whole
list takes about two minutes. A new screen, dialog or menu gets a line in
`surfaces.js`.

Dec 22, 2026, before the design work (122 surfaces, light): buttons with
words come in 15 heights, icon buttons 10, fields 8; 32 looks, 21 text
sizes and weights, 13 corners, 23 shadows, 21 icon styles.
