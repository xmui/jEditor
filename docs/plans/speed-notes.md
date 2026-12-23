# Speed, bugs and usability: notes so far

Paused on Dec 23, 2026, until the new look is in. For the performance plan.

Numbers come from headless Chromium on 4 cores with **no graphics card**: WebGL, blur and compositing run on the processor. They're good for before and after, not for how it feels on a real PC. Single runs unless it says otherwise.

## Done, waiting as open PRs

- **#417, Adjust:** a slider step rewrote labels that hadn't changed, and the browser restyled much of the window. Restyling in a 40-step drag went from 238-281 ms to too small to list (two runs each); the whole drag is 5-8% quicker. Adds `test/feel.perf.js`.
- **#419, Photos:** the grid's top bar named the wrong photo after a delete or right-click, and showed "filename.jpg 1 / 50" when a project opened at one of its folders. Also fixes a random failure in `meta.test.js`.
- **#420, Paint:** a painting of more than 16 layers (masks count) couldn't be exported or written into its photo.
- **#421, Export:** two photos are made at once while another is written, encoded off the page. 125 files compared, all identical. Most exports take about half the time (12 photos to 2000 px: 1730 to 910 ms; to WebP: 17.6 to 10.1 s). With crops and adjustments, 7.5 to 6.8 s.

## Not started, biggest wins first

1. **`body:has(...)` rules in `style.css`.** About 20 on `body`, `:root` or `html` are rechecked on nearly any change to the page. Taken out as an experiment, time on styles went: arrow held over 20 photos 130 to 79 ms, to the grid 123 to 82, typing in search 53 to 25. The fix is a class or attribute on `body` set when the thing opens. Design has agreed to a PR of its own with no change to the look.
2. **Opening Adjust (516-660 ms) and Paint (300-410 ms).** Most of Adjust's is WebGL on the processor here, so measure on a real PC first. In Paint about 130 ms is `drawImage`.
3. **First screen of thumbnails.** 1.7 s with 3000 photos, 1.0-1.35 s with 60; mostly decoding. All 3000 took 70 s.
4. **Adjust's Saturation drag.** It makes a new color table at every step. Rewriting `Develop.lutAt` was tried: 6% quicker in isolation, not worth it.
5. **Export with adjustments** holds the page up for about 2 s at a time here (WebGL on the processor; check on a real PC).
6. **Forced layout in Adjust:** `fit()` measures each panel's canvas straight after `sync()` has changed the page.
7. **Write edits to file** still encodes on the page, one photo at a time. It writes over people's photos, so any change needs extra care.

## To look into

- After 40 photos and four rounds of Adjust and Paint, the page's memory hardly grows (11 to 12 MB), but the browser's processes do (1.9 to 2.2 GB).
- Letting layer pictures go without closing them (#420) lets memory rise higher before the browser frees it: 200 big layers peaked at about 1.7 GB.

## Not covered yet

- Going through each mode by hand, looking for annoyances. The bugs above came from reading code and testing suspicions.
- Scan, Camera, dialogs, network drives, slow USB drives, HEICs.
- Real Windows and Mac: graphics card, blur and glass, the engine, start-up.

## Baseline, small project (60 photos), one cold run

"Stuck" is the longest the page was held up; over 50 ms is felt.

```
  start: Home on screen                          184 ms (all loaded: 223 ms, 291 ms in all)
  open project: first photo, sharp                  407 ms   stuck   38 ms   busy     0 ms
  to the grid: first screen of thumbnails          1016 ms   stuck   68 ms   busy    63 ms
  grid: scroll while thumbnails are made             16 ms   stuck   25 ms   busy     0 ms
  thumbnails: all made, after that               0.0 s
  grid: scroll, all made                              8 ms   stuck   19 ms   busy     0 ms
  grid: click a photo                                12 ms   stuck    9 ms   busy     0 ms
  grid: flag it (star)                               33 ms   stuck   15 ms   busy     0 ms
  grid: select all                                   47 ms   stuck   21 ms   busy     0 ms
  grid: flag all of them                             44 ms   stuck   25 ms   busy     0 ms
  grid: undo that                                    45 ms   stuck   17 ms   busy     0 ms
  grid: turn all of them                             57 ms   stuck   42 ms   busy     0 ms
  grid: undo the turn                                39 ms   stuck   17 ms   busy     0 ms
  search: typed, results shown                       81 ms   stuck   52 ms   busy     0 ms
  search: cleared                                    29 ms   stuck   19 ms   busy     0 ms
  Find anything: opens                               42 ms   stuck   18 ms   busy     0 ms
  Find anything: typing "crop"                      162 ms   stuck   20 ms   busy     0 ms
  Settings: opens                                    28 ms   stuck   13 ms   busy     0 ms
  viewer: open a photo                               22 ms   stuck   18 ms   busy     0 ms
  viewer: ...sharp                                   25 ms   stuck   16 ms   busy     0 ms
  viewer: next (looked at 0.8 s), sharp              30 ms   stuck   17 ms   busy     0 ms
  viewer: next again, sharp                          11 ms   stuck    9 ms   busy     0 ms
  viewer: previous, sharp                            26 ms   stuck   16 ms   busy     0 ms
  viewer: arrow held (20 photos), sharp              28 ms   stuck   33 ms   busy     0 ms
  viewer: zoom in with the wheel                    622 ms   stuck   28 ms   busy     0 ms
  viewer: drag it about                             631 ms   stuck   21 ms   busy     0 ms
  viewer: turn it                                    28 ms   stuck   10 ms   busy     0 ms
  viewer: undo the turn                              24 ms   stuck   12 ms   busy     0 ms
  crop: opens                                        73 ms   stuck   22 ms   busy     0 ms
  crop: drag the angle                             1034 ms   stuck   36 ms   busy     0 ms
  crop: cancel, back to the photo                    13 ms   stuck   11 ms   busy     0 ms
  adjust: opens                                     516 ms   stuck  366 ms   busy   415 ms
  adjust: drag exposure                            3550 ms   stuck   70 ms   busy  2615 ms
  adjust: drag saturation                          4731 ms   stuck  122 ms   busy  3812 ms
  adjust: drag sharpen                             5300 ms   stuck  160 ms   busy  4136 ms
  adjust: undo                                      143 ms   stuck  103 ms   busy   104 ms
  adjust: next photo                                610 ms   stuck  380 ms   busy   482 ms
  adjust: back to Photos                             40 ms   stuck   33 ms   busy     0 ms
  paint: opens                                      302 ms   stuck  179 ms   busy   142 ms
  paint: a brush stroke                            2097 ms   stuck   32 ms   busy     0 ms
  paint: a second stroke                           2071 ms   stuck   32 ms   busy     0 ms
  paint: undo                                        55 ms   stuck   29 ms   busy     0 ms
  paint: redo                                        52 ms   stuck   30 ms   busy     0 ms
  paint: back to Photos                              40 ms   stuck   35 ms   busy     0 ms
  back to the grid                                   52 ms   stuck   18 ms   busy     0 ms
  export 8 photos, turned                          2816 ms   stuck  151 ms   busy   833 ms
  memory: after 40 photos, 4 × Adjust and Paint  heap 9 → 9 MB, elements 8288 → 8313, listeners 1746 → 1765, processes 1779 → 2029 MB
```

## Baseline, big project (3000 photos), one cold run

First number: until it showed. "Stuck": the longest the page was held up.

- Home 292 ms; first photo sharp 848; first screen of thumbnails 1719; all thumbnails 70.4 s
- Grid scroll: stuck 60 while thumbnails are made, 27 after
- Select all 66, flag all 99, undo 54, turn all 76, search 111, search cleared 98
- Viewer: open 33, next 24-31, previous 7, turn 34; arrow held, stuck 74
- Crop opens 70; angle drag, stuck 59
- Adjust opens 658; next photo 66; back 45; undo 154
- Paint opens 407; strokes, stuck 34-44; undo 68; back 69
- Back to the grid 104; export of 8 turned photos 3904
