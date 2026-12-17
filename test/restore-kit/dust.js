// Dusty scans for the dust kit (test/dust.test.js): a kit scene made bigger
// (as a scan is), with film grain if asked, and dust put on it where we
// know it is: specks of every size, dark (dust on a print or a slide) and
// light (dust on a negative, printed), with soft edges, and hairs (short,
// thin, curled fibres). All made here, the same on every machine.
//
//   dusty(scene, { grain, specks, hairs, seed, scale })
//     → { w, h, px, clean, dust: [{ x, y, r }] , hairs: [{ pts, width }], painted }
//   grain: the film grain's strength (0–255 levels, about one standard
//   deviation), in clumps a pixel or two across, as film's is
//   paint(rgb, W, H): draws more on the big picture first (power lines,
//   faces: test/restore-kit/scans.js), before the grain; what it returns
//   is kept as `painted` (its avoid, if any, is added to avoid, and four
//   specks for each of its onto, [{ x, y, rx, ry }], are put in it; with
//   dustIn, { x0, y0, x1, y1 }, every speck is put in that box). avoid: [{ x, y, r }] (px) where no dust goes

const { enlarge } = require('./halftone');

function dusty(scene, { grain = 0, specks = 0, hairs = 0, seed = 1, scale = 5, light = 0.3, paint: draw = null, avoid = [] } = {}) {
    const { W, H, rgb } = enlarge(scene, scale);
    const painted = draw ? draw(rgb, W, H) : null;
    if (painted && painted.avoid) avoid = avoid.concat(painted.avoid);
    let s = seed >>> 0 || 1;
    const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const gauss = () => Math.sqrt(-2 * Math.log(1 - rnd())) * Math.cos(2 * Math.PI * rnd());
    const px = new Uint8ClampedArray(W * H * 4);
    // Grain: noise, softened a little so it clumps, the same in each channel
    // (with a little colour of its own)
    const noise = new Float32Array(W * H);
    if (grain) {
        const raw = new Float32Array(W * H);
        for (let i = 0; i < raw.length; i++) raw[i] = gauss();
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
            let t = 0, n = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const xx = x + dx, yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                const w = dx || dy ? 0.5 : 1;
                t += raw[yy * W + xx] * w; n += w * w;
            }
            noise[y * W + x] = t / Math.sqrt(n) * grain;
        }
    }
    for (let i = 0; i < W * H; i++) {
        for (let c = 0; c < 3; c++) px[i * 4 + c] = rgb[i * 3 + c] + noise[i] * (0.9 + 0.1 * c);
        px[i * 4 + 3] = 255;
    }
    const clean = new Uint8ClampedArray(px);
    const lum = (i) => 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    const paint = (x, y, colour, a) => {
        if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
        const i = (y * W + x) * 4;
        for (let c = 0; c < 3; c++) px[i + c] = px[i + c] + (colour[c] - px[i + c]) * Math.min(1, a);
    };
    const margin = 12;
    // Specks: round-ish, 1 to 6 pixels across the radius, soft at the edge
    const dust = [];
    for (let k = 0; k < specks; k++) {
        const r = 1 + rnd() * rnd() * 6;
        let x = margin + rnd() * (W - 2 * margin), y = margin + rnd() * (H - 2 * margin);
        // only where the painting says dust shows (a flat sky)
        const within = painted && painted.dustIn;
        if (within) { x = within.x0 + rnd() * (within.x1 - within.x0); y = within.y0 + rnd() * (within.y1 - within.y0); }
        // the first few on what the painting asked for (faces)
        const onto = painted && painted.onto;
        if (onto && k < onto.length * 4) {
            const o = onto[k % onto.length], a = rnd() * Math.PI * 2, t = Math.sqrt(rnd()) * 0.85;
            x = o.x + Math.cos(a) * o.rx * t; y = o.y + Math.sin(a) * o.ry * t;
        }
        if (dust.some(d => Math.hypot(d.x - x, d.y - y) < d.r + r + 8) || avoid.some(a => Math.hypot(a.x - x, a.y - y) < a.r + r + 3)) { k--; continue; }
        const base = lum(Math.round(y) * W + Math.round(x));
        // dark dust: much darker than what's there; light: much lighter.
        // Always plain to see (60 levels or more): dust that can't be seen
        // needn't be found, so dark on the darkest parts is light instead
        let isLight = rnd() < light;
        if (!isLight && base < 75) isLight = true;
        else if (isLight && base > 185) isLight = false;
        const v = isLight ? Math.min(255, Math.max(base + 60, base + 90 + rnd() * 80)) : Math.max(0, Math.min(base - 60, base * (0.1 + rnd() * 0.3)));
        const colour = [v, v, v];
        const a = 0.75 + rnd() * 0.25, sq = 0.7 + rnd() * 0.6, ang = rnd() * Math.PI;
        for (let yy = Math.floor(y - r - 2); yy <= Math.ceil(y + r + 2); yy++) for (let xx = Math.floor(x - r - 2); xx <= Math.ceil(x + r + 2); xx++) {
            const dx = xx + 0.5 - x, dy = yy + 0.5 - y;
            const u = dx * Math.cos(ang) + dy * Math.sin(ang), w = (-dx * Math.sin(ang) + dy * Math.cos(ang)) / sq;
            const d = Math.hypot(u, w);
            paint(xx, yy, colour, a * Math.max(0, Math.min(1, r + 0.5 - d)));
        }
        dust.push({ x, y, r: r * Math.max(1, sq), light: isLight });
    }
    // Hairs: thin curled fibres, 12 to 40 pixels long
    const hairList = [];
    for (let k = 0; k < hairs; k++) {
        const len = 12 + rnd() * 28, x0 = margin + len + rnd() * (W - 2 * margin - 2 * len), y0 = margin + len + rnd() * (H - 2 * margin - 2 * len);
        let ang = rnd() * Math.PI * 2, x = x0, y = y0;
        const bend = (rnd() - 0.5) * 0.25, pts = [[x, y]];
        for (let t = 0; t < len; t += 2) { ang += bend; x += Math.cos(ang) * 2; y += Math.sin(ang) * 2; pts.push([x, y]); }
        if (dust.some(d => pts.some(([px_, py]) => Math.hypot(d.x - px_, d.y - py) < d.r + 8)) || avoid.some(a => pts.some(([px_, py]) => Math.hypot(a.x - px_, a.y - py) < a.r + 3))) { k--; continue; }
        const width = 0.8 + rnd() * 0.8, base = lum(Math.round(y0) * W + Math.round(x0));
        const isLight = base < 75 || (base <= 185 && rnd() < light);
        const v = isLight ? Math.min(255, base + 100) : Math.max(0, Math.min(base - 60, base * 0.2)), colour = [v, v, v];
        const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
        for (let yy = Math.floor(Math.min(...ys) - 3); yy <= Math.ceil(Math.max(...ys) + 3); yy++) for (let xx = Math.floor(Math.min(...xs) - 3); xx <= Math.ceil(Math.max(...xs) + 3); xx++) {
            let d = Infinity;
            for (let j = 0; j + 1 < pts.length; j++) {
                const [ax, ay] = pts[j], [bx, by] = pts[j + 1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
                const t = Math.max(0, Math.min(1, ((xx + 0.5 - ax) * dx + (yy + 0.5 - ay) * dy) / l2));
                d = Math.min(d, Math.hypot(xx + 0.5 - ax - dx * t, yy + 0.5 - ay - dy * t));
            }
            paint(xx, yy, colour, 0.9 * Math.max(0, Math.min(1, width / 2 + 0.5 - d)));
        }
        hairList.push({ pts, width });
    }
    return { w: W, h: H, px, clean, dust, hairs: hairList, painted };
}

module.exports = { dusty };
