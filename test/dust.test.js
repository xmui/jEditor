// Dust kit: the restore kit's scenes, made the size of a small scan, some
// with film grain, with dust put on them where we know it is
// (test/restore-kit/dust.js), and Retouch.findDust run on each. Scored as
// the dust found, the dust missed and the spots put where there's none
// (false), over every case; the same scenes with no dust count the false
// spots on a clean scan. Scores are kept in test/restore-kit/dust-scores.json;
// this fails if fewer are found or more are false than kept.
//
// Then what the finder must leave alone (test/restore-kit/scans.js), with
// dust on it too, found as the app finds it (findDust, then findScratches):
//   power lines: wires across a sky. Scored as the dust found, the wires
//     marked (anything put on them) and the marks that are false
//   portraits: faces with eyes, catchlights, brows, nostrils and lips.
//     Scored as the faces found (Retouch.findFaces), the dust found (and of
//     it, on faces), the marks on a face's eyes and features (none, ever),
//     the false marks, and how well the dust on faces is healed: ΔE2000
//     against the clean scan on the dust's pixels (lower is better)
//   a motel sign (the owner's scan, made again): a leafy bush, black
//     letters, a logo, a pole and power lines, grass and a road, and a few
//     specks on the sky. At the app's own Sensitivity only the specks may
//     be marked: nothing else, ever
//   node test/dust.test.js           check against the scores
//   node test/dust.test.js --update  write the new scores
const fs = require('fs');
const path = require('path');
const { scenes } = require('./restore-kit/scenes');
const { dusty } = require('./restore-kit/dust');
const { WIRES, PORTRAITS, SIGN } = require('./restore-kit/scans');
const { lab, de2000 } = require('./restore-kit/deltae');

const src = fs.readFileSync(path.join(__dirname, '..', 'app', 'retouch.js'), 'utf8');
const Retouch = new Function(src + ';return Retouch;')();

// [scene, film grain (levels), specks, hairs]: a print (no grain), fine
// grain (a slow film) and heavy grain (a fast one, or a small negative)
const GRAINS = [['print', 0], ['fine grain', 5], ['heavy grain', 12]];
const SCENES = ['family', 'beach', 'grass', 'interior', 'sunset'];
const SENS = 50;
const SLACK = { found: 2, false: 3 };

const near = (p, pts) => {
    let d = Infinity;
    for (let j = 0; j + 1 < pts.length; j++) {
        const [ax, ay] = pts[j], [bx, by] = pts[j + 1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l2));
        d = Math.min(d, Math.hypot(p[0] - ax - dx * t, p[1] - ay - dy * t));
    }
    return d;
};

// What a finder's spots got right: dust found, missed, and spots on none
function score(img, spots) {
    const W = img.w, H = img.h;
    const S = spots.filter(s => s.t !== 'line').map(s => ({ x: s.x * W, y: s.y * H, r: s.r * H, used: false }));
    const L = spots.filter(s => s.t === 'line').map(s => ({ pts: s.pts.reduce((a, v, k) => (k % 2 ? a[a.length - 1].push(v * H) : a.push([v * W]), a), []), r: s.r * H, used: false }));
    let found = 0;
    for (const d of img.dust) {
        let hit = false;
        for (const s of S) if (Math.hypot(s.x - d.x, s.y - d.y) <= s.r + d.r + 2) { s.used = true; hit = true; }
        for (const l of L) if (near([d.x, d.y], l.pts) <= l.r + d.r + 2) { l.used = true; hit = true; }
        if (hit) found++;
    }
    let hairs = 0;
    for (const h of img.hairs) {
        // most of a hair covered (by a spot or a line)
        let covered = 0;
        for (const p of h.pts) {
            let on = false;
            for (const s of S) if (Math.hypot(s.x - p[0], s.y - p[1]) <= s.r + h.width) { s.used = true; on = true; }
            for (const l of L) if (near(p, l.pts) <= l.r + h.width) { l.used = true; on = true; }
            if (on) covered++;
        }
        if (covered >= h.pts.length * 0.6) hairs++;
    }
    const bad = S.filter(s => !s.used).length + L.filter(l => !l.used).length;
    return { dust: img.dust.length, found, hairsDrawn: img.hairs.length, hairs, false: bad };
}

const rows = [];
let seed = 1;
for (const [grainName, grain] of GRAINS) {
    for (const scene of SCENES) {
        const img = dusty(scenes[scene](), { grain, specks: 30, hairs: 4, seed: seed++ });
        const spots = Retouch.findDust({ width: img.w, height: img.h, data: img.px }, { sensitivity: SENS });
        const clean = dusty(scenes[scene](), { grain, seed: seed++ });
        const none = Retouch.findDust({ width: clean.w, height: clean.h, data: clean.px }, { sensitivity: SENS });
        rows.push({ id: `${scene}/${grainName}`, grain: grainName, ...score(img, spots), clean: none.length });
    }
}

const sum = (k, f = () => true) => rows.filter(f).reduce((s, r) => s + r[k], 0);
const total = { dust: sum('dust'), found: sum('found'), hairsDrawn: sum('hairsDrawn'), hairs: sum('hairs'), false: sum('false'), clean: sum('clean') };
console.log(`dust kit (Retouch.findDust at Sensitivity ${SENS}; ${rows[0].w || ''}`.replace(/; $/, '') + ')');
console.log('  case                      dust found  missed  hairs   false  false on a clean scan');
for (const r of rows) console.log('  ' + r.id.padEnd(24) + String(r.found).padStart(6) + '/' + String(r.dust).padEnd(3) + String(r.dust - r.found).padStart(6) + String(`${r.hairs}/${r.hairsDrawn}`).padStart(8) + String(r.false).padStart(8) + String(r.clean).padStart(8));
for (const [g] of GRAINS) {
    const f = r => r.grain === g;
    console.log('  ' + ('all ' + g).padEnd(24) + String(sum('found', f)).padStart(6) + '/' + String(sum('dust', f)).padEnd(3) + String(sum('dust', f) - sum('found', f)).padStart(6) + String(`${sum('hairs', f)}/${sum('hairsDrawn', f)}`).padStart(8) + String(sum('false', f)).padStart(8) + String(sum('clean', f)).padStart(8));
}
console.log('  ' + 'total'.padEnd(24) + String(total.found).padStart(6) + '/' + String(total.dust).padEnd(3) + String(total.dust - total.found).padStart(6) + String(`${total.hairs}/${total.hairsDrawn}`).padStart(8) + String(total.false).padStart(8) + String(total.clean).padStart(8));

// ---- Power lines and portraits ----

// As the app finds them: dust and hairs, then scratches
const findAll = (img) => {
    const I = { width: img.w, height: img.h, data: img.px };
    const dust = Retouch.findDust(I, { sensitivity: SENS });
    return dust.concat(Retouch.findScratches(I, { sensitivity: SENS, keep: dust }));
};
// Does a mark touch the circle (x, y, r) (px)?
const touches = (img, s, x, y, r) => s.t === 'line'
    ? Retouch.nearLine(s.pts, x / img.w, y / img.h, img.w, img.h) <= s.r * img.h + r
    : Math.hypot(s.x * img.w - x, s.y * img.h - y) <= s.r * img.h + r;
// Marks on none of the dust or hairs drawn
const falseMarks = (img, spots) => spots.filter(s => !img.dust.some(d => touches(img, s, d.x, d.y, d.r + 2))
    && !img.hairs.some(h => h.pts.some(p => touches(img, s, p[0], p[1], h.width + 1)))).length;
const found = (img, spots, list) => list.filter(d => spots.some(s => touches(img, s, d.x, d.y, d.r + 2))).length;

// Every spot done on the picture, as the app does them (a canvas of sorts)
const fixed = (img, spots) => {
    const W = img.w, H = img.h, data = new Uint8ClampedArray(img.px);
    const ctx = {
        getImageData(x, y, w, h) {
            const d = new Uint8ClampedArray(w * h * 4);
            for (let j = 0; j < h; j++) d.set(data.subarray(((y + j) * W + x) * 4, ((y + j) * W + x + w) * 4), j * w * 4);
            return { width: w, height: h, data: d };
        },
        putImageData(im, x, y) { for (let j = 0; j < im.height; j++) data.set(im.data.subarray(j * im.width * 4, (j + 1) * im.width * 4), ((y + j) * W + x) * 4); }
    };
    Retouch.applySpots(ctx, W, H, spots);
    return data;
};

const wireRows = [];
for (const [id, [scene, paint]] of Object.entries(WIRES)) {
    for (const [grainName, grain] of GRAINS.slice(0, 2)) {
        const img = dusty(scenes[scene](), { grain, specks: 30, hairs: 2, seed: seed++, paint });
        const spots = findAll(img), wires = img.painted.wires;
        const onWire = spots.filter(s => wires.some(w => w.pts.some(p => touches(img, s, p[0], p[1], w.width / 2 + 1))));
        wireRows.push({
            id: `${id}/${grainName}`, dust: img.dust.length, found: found(img, spots, img.dust),
            wires: wires.length, marked: wires.filter(w => spots.some(s => w.pts.some(p => touches(img, s, p[0], p[1], w.width / 2 + 1)))).length,
            onWire: onWire.length, false: falseMarks(img, spots)
        });
    }
}

const hasFaces = typeof Retouch.findFaces === 'function';
const faceRows = [];
for (const [id, [scene, paint]] of Object.entries(PORTRAITS)) {
    for (const [grainName, grain] of GRAINS.slice(0, 2)) {
        const img = dusty(scenes[scene](), { grain, specks: 36, hairs: 2, seed: seed++, paint });
        const spots = findAll(img), faces = img.painted.faces;
        const inFace = (d) => faces.some(f => ((d.x - f.cx) / f.rx) ** 2 + ((d.y - f.cy) / f.ry) ** 2 < 0.8);
        const faceDust = img.dust.filter(inFace);
        // On a feature: an eye, a catchlight, a brow, a nostril, the lips
        const onFeature = spots.filter(s => faces.some(f => f.features.some(q => touches(img, s, q.x, q.y, q.r))
            || f.eyes.some(e => touches(img, s, e.catch.x, e.catch.y, e.catch.r + 1))));
        let facesFound = '-';
        if (hasFaces) {
            const F = Retouch.findFaces({ width: img.w, height: img.h, data: img.px });
            facesFound = faces.filter(f => F.some(g => Math.hypot(g.x * img.w - f.cx, g.y * img.h - f.cy) < f.rx * 0.5)).length;
            facesFound += F.length > facesFound ? ` +${F.length - facesFound}` : '';
        }
        // The heal on the dust on faces: ΔE against the clean scan
        const out = fixed(img, spots);
        let de = 0, n = 0;
        for (const d of faceDust) {
            const R = Math.ceil(d.r + 1);
            for (let y = Math.floor(d.y - R); y <= d.y + R; y++) for (let x = Math.floor(d.x - R); x <= d.x + R; x++) {
                if (Math.hypot(x + 0.5 - d.x, y + 0.5 - d.y) > d.r + 0.5) continue;
                const i = (y * img.w + x) * 4;
                de += de2000(lab(out[i], out[i + 1], out[i + 2]), lab(img.clean[i], img.clean[i + 1], img.clean[i + 2])); n++;
            }
        }
        faceRows.push({
            id: `${id}/${grainName}`, faces: faces.length, facesFound, dust: img.dust.length, found: found(img, spots, img.dust),
            faceDust: faceDust.length, faceFound: found(img, spots, faceDust), onFeature: onFeature.length,
            false: falseMarks(img, spots), de: n ? de / n : 0
        });
    }
}
// No faces where there are none
let falseFaces = 0;
if (hasFaces) {
    let s2 = 500;
    for (const [, grain] of GRAINS) for (const scene of SCENES) {
        const img = dusty(scenes[scene](), { grain, specks: 30, hairs: 4, seed: s2++ });
        falseFaces += Retouch.findFaces({ width: img.w, height: img.h, data: img.px }).length;
    }
    for (const [, [scene, paint]] of Object.entries(WIRES)) {
        const img = dusty(scenes[scene](), { grain: 5, specks: 30, seed: s2++, paint });
        falseFaces += Retouch.findFaces({ width: img.w, height: img.h, data: img.px }).length;
    }
}

// The motel sign, at the app's Sensitivity (Retouch's own, as the app starts)
const signRows = [];
for (const [id, [scene, paint]] of Object.entries(SIGN)) {
    for (const [grainName, grain] of GRAINS) {
        const img = dusty(scenes[scene](), { grain, specks: 12, seed: seed++, paint });
        const I = { width: img.w, height: img.h, data: img.px };
        const dust = Retouch.findDust(I), spots = dust.concat(Retouch.findScratches(I, { keep: dust }));
        signRows.push({ id: `${id}/${grainName}`, dust: img.dust.length, found: found(img, spots, img.dust), false: falseMarks(img, spots) });
    }
}

const tot = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
console.log('\n  power lines               dust found  wires marked  marks on wires  false');
for (const r of wireRows) console.log('  ' + r.id.padEnd(30) + `${r.found}/${r.dust}`.padStart(6) + `${r.marked}/${r.wires}`.padStart(12) + String(r.onWire).padStart(14) + String(r.false).padStart(9));
const W_T = { dust: tot(wireRows, 'dust'), found: tot(wireRows, 'found'), wires: tot(wireRows, 'wires'), marked: tot(wireRows, 'marked'), onWire: tot(wireRows, 'onWire'), false: tot(wireRows, 'false') };
console.log('  ' + 'total'.padEnd(30) + `${W_T.found}/${W_T.dust}`.padStart(6) + `${W_T.marked}/${W_T.wires}`.padStart(12) + String(W_T.onWire).padStart(14) + String(W_T.false).padStart(9));

console.log('\n  portraits                 faces   dust found  on faces  on eyes etc  false  ΔE healed on faces');
for (const r of faceRows) console.log('  ' + r.id.padEnd(26) + `${r.facesFound}/${r.faces}`.padStart(6) + `${r.found}/${r.dust}`.padStart(13) + `${r.faceFound}/${r.faceDust}`.padStart(10) + String(r.onFeature).padStart(13) + String(r.false).padStart(7) + r.de.toFixed(2).padStart(10));
const F_T = { faces: tot(faceRows, 'faces'), facesFound: hasFaces ? tot(faceRows, 'facesFound' in faceRows[0] && typeof faceRows[0].facesFound === 'number' ? 'facesFound' : 'faces') : 0, dust: tot(faceRows, 'dust'), found: tot(faceRows, 'found'), faceDust: tot(faceRows, 'faceDust'), faceFound: tot(faceRows, 'faceFound'), onFeature: tot(faceRows, 'onFeature'), false: tot(faceRows, 'false'), de: +(faceRows.reduce((s, r) => s + r.de, 0) / faceRows.length).toFixed(3) };
if (hasFaces) F_T.facesFound = faceRows.reduce((s, r) => s + parseInt(r.facesFound, 10), 0);
console.log('  ' + 'total'.padEnd(26) + `${hasFaces ? F_T.facesFound : '-'}/${F_T.faces}`.padStart(6) + `${F_T.found}/${F_T.dust}`.padStart(13) + `${F_T.faceFound}/${F_T.faceDust}`.padStart(10) + String(F_T.onFeature).padStart(13) + String(F_T.false).padStart(7) + F_T.de.toFixed(2).padStart(10));
console.log(`  faces found on the ${SCENES.length * GRAINS.length + Object.keys(WIRES).length} scans with none: ${hasFaces ? falseFaces : '-'}`);
console.log('\n  a motel sign (only the specks on the sky)  specks found  marked elsewhere');
for (const r of signRows) console.log('  ' + r.id.padEnd(42) + `${r.found}/${r.dust}`.padStart(8) + String(r.false).padStart(15));
const S_T = { dust: tot(signRows, 'dust'), found: tot(signRows, 'found'), false: tot(signRows, 'false') };

const fails = [];
const file = path.join(__dirname, 'restore-kit', 'dust-scores.json');
if (process.argv.includes('--update')) {
    fs.writeFileSync(file, JSON.stringify({ sensitivity: SENS, ...total, wires: W_T, portraits: { ...F_T, falseFaces }, sign: S_T }, null, 2) + '\n');
    console.log('  scores written');
} else if (fs.existsSync(file)) {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (total.found < kept.found - SLACK.found) fails.push(`dust found: ${kept.found} → ${total.found}`);
    if (total.hairs < kept.hairs - 1) fails.push(`hairs found: ${kept.hairs} → ${total.hairs}`);
    if (total.false > kept.false + SLACK.false) fails.push(`false spots: ${kept.false} → ${total.false}`);
    if (total.clean > kept.clean + SLACK.false) fails.push(`false spots on clean scans: ${kept.clean} → ${total.clean}`);
    const kw = kept.wires, kp = kept.portraits;
    if (S_T.false > 0) fails.push(`motel sign: ${S_T.false} marks on the bush, the letters, the lines or the road (none, ever)`);
    if (kept.sign && S_T.found < kept.sign.found - 1) fails.push(`motel sign, specks found: ${kept.sign.found} → ${S_T.found}`);
    if (!kw || !kp) fails.push('no scores kept for power lines and portraits: run node test/dust.test.js --update');
    else {
        if (W_T.found < kw.found - SLACK.found) fails.push(`power lines, dust found: ${kw.found} → ${W_T.found}`);
        if (W_T.marked > kw.marked) fails.push(`power lines, wires marked: ${kw.marked} → ${W_T.marked}`);
        if (W_T.false > kw.false + SLACK.false) fails.push(`power lines, false marks: ${kw.false} → ${W_T.false}`);
        if (F_T.facesFound < kp.facesFound) fails.push(`portraits, faces found: ${kp.facesFound} → ${F_T.facesFound}`);
        if (falseFaces > kp.falseFaces) fails.push(`faces found where there are none: ${kp.falseFaces} → ${falseFaces}`);
        if (F_T.found < kp.found - SLACK.found) fails.push(`portraits, dust found: ${kp.found} → ${F_T.found}`);
        if (F_T.faceFound < kp.faceFound - 1) fails.push(`portraits, dust on faces found: ${kp.faceFound} → ${F_T.faceFound}`);
        if (F_T.onFeature > 0) fails.push(`portraits: ${F_T.onFeature} marks on eyes, catchlights, brows, nostrils or lips (none, ever)`);
        if (F_T.false > kp.false + SLACK.false) fails.push(`portraits, false marks: ${kp.false} → ${F_T.false}`);
        if (F_T.de > kp.de + 0.3) fails.push(`portraits, ΔE healed on faces: ${kp.de} → ${F_T.de}`);
    }
} else fails.push('no scores kept: run node test/dust.test.js --update');

if (fails.length) {
    for (const f of fails) console.log('  FAIL: ' + f);
    process.exit(1);
}
console.log('  ok');
