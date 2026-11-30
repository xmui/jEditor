// Dust kit: the restore kit's scenes, made the size of a small scan, some
// with film grain, with dust put on them where we know it is
// (test/restore-kit/dust.js), and Retouch.findDust run on each. Scored as
// the dust found, the dust missed and the spots put where there's none
// (false), over every case; the same scenes with no dust count the false
// spots on a clean scan. Scores are kept in test/restore-kit/dust-scores.json;
// this fails if fewer are found or more are false than kept.
//   node test/dust.test.js           check against the scores
//   node test/dust.test.js --update  write the new scores
const fs = require('fs');
const path = require('path');
const { scenes } = require('./restore-kit/scenes');
const { dusty } = require('./restore-kit/dust');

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

const fails = [];
const file = path.join(__dirname, 'restore-kit', 'dust-scores.json');
if (process.argv.includes('--update')) {
    fs.writeFileSync(file, JSON.stringify({ sensitivity: SENS, ...total }, null, 2) + '\n');
    console.log('  scores written');
} else if (fs.existsSync(file)) {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (total.found < kept.found - SLACK.found) fails.push(`dust found: ${kept.found} → ${total.found}`);
    if (total.hairs < kept.hairs - 1) fails.push(`hairs found: ${kept.hairs} → ${total.hairs}`);
    if (total.false > kept.false + SLACK.false) fails.push(`false spots: ${kept.false} → ${total.false}`);
    if (total.clean > kept.clean + SLACK.false) fails.push(`false spots on clean scans: ${kept.clean} → ${total.clean}`);
} else fails.push('no scores kept: run node test/dust.test.js --update');

if (fails.length) {
    for (const f of fails) console.log('  FAIL: ' + f);
    process.exit(1);
}
console.log('  ok');
