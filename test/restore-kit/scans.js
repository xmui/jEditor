// More for the dust kit (test/dust.test.js): what's in real scans that the
// dust finder must leave alone. Drawn on a kit scene made big (dusty's
// paint), so they're ours and the same on every machine.
//
//   wires: power lines and phone wires across a sky, thin and dark, long,
//          sagging a little between poles, often two or three side by side
//   faces: portraits, with eyes (each with a catchlight, a bright speck
//          as small as dust), brows, nostrils and lips
//
//   WIRES[id] / PORTRAITS[id] → [scene name, paint(rgb, W, H)]
//     paint draws on the big picture (Float32 rgb, 0–255) and returns
//     { wires: [{ pts, width }] } or { faces: [{ cx, cy, rx, ry, eyes,
//     features }] }, and avoid (where no dust is put: on a wire, on an eye)

// Antialiased: how much of the pixel at (x, y) is within half of d
const cover = (d, half) => Math.max(0, Math.min(1, half + 0.5 - d));
const put = (rgb, W, H, x, y, colour, a) => {
    if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
    const i = (y * W + x) * 3;
    for (let c = 0; c < 3; c++) rgb[i + c] += (colour[c] - rgb[i + c]) * Math.min(1, a);
};

// A wire from a to b, sagging by `sag` px in the middle (a catenary is
// near enough a parabola), as points every few px
function span(a, b, sag) {
    const n = Math.max(2, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6)), pts = [];
    for (let k = 0; k <= n; k++) {
        const t = k / n;
        pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t + sag * 4 * t * (1 - t)]);
    }
    return pts;
}

function line(rgb, W, H, pts, width, colour, alpha = 0.92) {
    const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), m = width + 2;
    for (let y = Math.max(0, Math.floor(Math.min(...ys) - m)); y <= Math.min(H - 1, Math.ceil(Math.max(...ys) + m)); y++) {
        for (let x = Math.max(0, Math.floor(Math.min(...xs) - m)); x <= Math.min(W - 1, Math.ceil(Math.max(...xs) + m)); x++) {
            let d = Infinity;
            for (let j = 0; j + 1 < pts.length; j++) {
                const [ax, ay] = pts[j], [bx, by] = pts[j + 1], dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
                const t = Math.max(0, Math.min(1, ((x + 0.5 - ax) * dx + (y + 0.5 - ay) * dy) / l2));
                d = Math.min(d, Math.hypot(x + 0.5 - ax - dx * t, y + 0.5 - ay - dy * t));
            }
            put(rgb, W, H, x, y, colour, alpha * cover(d, width / 2));
        }
    }
}

// An ellipse, filled, shaded a little (lighter at the top left)
function ellipse(rgb, W, H, cx, cy, rx, ry, colour, { shade = 0, alpha = 1, ang = 0 } = {}) {
    const R = Math.max(rx, ry) + 2, ca = Math.cos(ang), sa = Math.sin(ang);
    for (let y = Math.max(0, Math.floor(cy - R)); y <= Math.min(H - 1, Math.ceil(cy + R)); y++) {
        for (let x = Math.max(0, Math.floor(cx - R)); x <= Math.min(W - 1, Math.ceil(cx + R)); x++) {
            const px = x + 0.5 - cx, py = y + 0.5 - cy;
            const u = (px * ca + py * sa) / rx, v = (-px * sa + py * ca) / ry, e = Math.hypot(u, v);
            // the edge, about a pixel soft
            const a = Math.max(0, Math.min(1, (1 - e) * Math.min(rx, ry) + 0.5));
            if (a <= 0) continue;
            const k = 1 + shade * (-(u + v) / 2) - shade * 0.5 * e * e;
            put(rgb, W, H, x, y, colour.map(c => c * k), a * alpha);
        }
    }
}

// ---- Power lines ----

const WIRE = [34, 34, 38];

const WIRES = {
    // Three lines side by side over the sea, edge to edge
    'beach/three lines': ['beach', (rgb, W, H) => {
        const wires = [0, 1, 2].map(k => ({ pts: span([-4, 70 + k * 22], [W + 4, 46 + k * 22], 26), width: 1.6 }));
        for (const w of wires) line(rgb, W, H, w.pts, w.width, WIRE);
        return { wires };
    }],
    // A street: a pole, and wires from it both ways, over a sky
    'street/pole': ['street', (rgb, W, H) => {
        const pole = 230;
        line(rgb, W, H, [[pole, 40], [pole, H]], 12, [58, 48, 40], 1);
        line(rgb, W, H, [[pole - 40, 62], [pole + 40, 62]], 6, [58, 48, 40], 1);
        const wires = [];
        for (const [y0, y1, sag] of [[62, 110, 34], [62, 136, 40]]) {
            for (const xo of [-36, 36]) wires.push({ pts: span([pole + xo, y0], [xo < 0 ? -4 : W + 4, y1 + (xo < 0 ? -20 : 0)], sag), width: 1.8 });
        }
        wires.push({ pts: span([pole, 96], [W + 4, 190], 30), width: 2.4 });
        for (const w of wires) line(rgb, W, H, w.pts, w.width, WIRE);
        return { wires };
    }],
    // One wire alone, high over a lawn's sky
    'grass/one wire': ['grass', (rgb, W, H) => {
        const wires = [{ pts: span([-4, 38], [W + 4, 52], 16), width: 1.4 }];
        for (const w of wires) line(rgb, W, H, w.pts, w.width, WIRE);
        return { wires };
    }],
    // Two wires steeply across a sunset, from the corner
    'sunset/diagonal': ['sunset', (rgb, W, H) => {
        const wires = [{ pts: span([-4, 20], [W + 4, 300], 30), width: 2.2 }, { pts: span([-4, 50], [W + 4, 326], 30), width: 2.2 }];
        for (const w of wires) line(rgb, W, H, w.pts, w.width, [40, 26, 28]);
        return { wires };
    }]
};

// ---- Faces ----

// A face: skin, hair on top, eyes (sclera, iris, pupil, catchlight), brows,
// a nose's nostrils, lips. → { cx, cy, rx, ry, eyes, features } (features:
// every part of the face the finder must not touch, as circles)
function face(rgb, W, H, cx, cy, rx, ry, skin, { iris = [86, 58, 38], hair = [52, 36, 28], look = 0 } = {}) {
    ellipse(rgb, W, H, cx, cy + ry * 0.05, rx * 1.06, ry * 1.04, hair, { shade: 0.08 });
    ellipse(rgb, W, H, cx, cy, rx, ry, skin, { shade: 0.16 });
    // hair over the forehead
    ellipse(rgb, W, H, cx, cy - ry * 0.78, rx * 0.98, ry * 0.36, hair, { shade: 0.08 });
    const eyes = [], features = [];
    for (const side of [-1, 1]) {
        const ex = cx + side * rx * 0.38, ey = cy - ry * 0.12, ew = rx * 0.2, eh = Math.max(2.5, ry * 0.075);
        // the brow: a dark arc above
        const brow = span([ex - ew * 1.1, ey - eh * 2.2], [ex + ew * 1.1, ey - eh * 2.4], -eh * 1.2);
        line(rgb, W, H, brow, Math.max(2, ry * 0.035), hair.map(v => v * 0.9), 0.85);
        ellipse(rgb, W, H, ex, ey, ew, eh, [232, 226, 220]);
        const ir = Math.min(eh * 1.05, ew * 0.5), ix = ex + look * ew * 0.3;
        ellipse(rgb, W, H, ix, ey, ir, ir, iris, { shade: 0.1 });
        ellipse(rgb, W, H, ix, ey, ir * 0.45, ir * 0.45, [16, 12, 10]);
        // the catchlight: a little white speck, up and to the left
        const cr = Math.max(1.2, ir * 0.22);
        ellipse(rgb, W, H, ix - ir * 0.35, ey - ir * 0.35, cr, cr, [252, 252, 250]);
        // the lid's line
        line(rgb, W, H, span([ex - ew, ey], [ex + ew, ey], -eh * 1.6), Math.max(1.2, ry * 0.015), hair.map(v => v * 0.7), 0.8);
        eyes.push({ x: ex, y: ey, rx: ew, ry: eh, catch: { x: ix - ir * 0.35, y: ey - ir * 0.35, r: cr } });
        features.push({ x: ex, y: ey, r: ew * 1.15 }, { x: ex, y: ey - eh * 2.4, r: ew * 1.2 });
        // a nostril
        const nx = cx + side * rx * 0.1, ny = cy + ry * 0.3, nr = Math.max(1.5, rx * 0.04);
        ellipse(rgb, W, H, nx, ny, nr * 1.3, nr, skin.map(v => v * 0.45));
        features.push({ x: nx, y: ny, r: nr * 2 });
    }
    // the nose's shadow and the lips
    line(rgb, W, H, span([cx + rx * 0.03, cy - ry * 0.05], [cx + rx * 0.06, cy + ry * 0.26], 0), Math.max(2, rx * 0.04), skin.map(v => v * 0.82), 0.5);
    ellipse(rgb, W, H, cx, cy + ry * 0.55, rx * 0.3, ry * 0.08, [176, 84, 82].map((v, c) => (v + skin[c]) / 2 * 0.85), { shade: 0.1 });
    line(rgb, W, H, span([cx - rx * 0.28, cy + ry * 0.55], [cx + rx * 0.28, cy + ry * 0.55], ry * 0.02), Math.max(1.2, ry * 0.015), [96, 46, 44], 0.8);
    features.push({ x: cx, y: cy + ry * 0.55, r: rx * 0.34 });
    return { cx, cy, rx, ry, eyes, features };
}

const SKIN = { light: [222, 178, 150], medium: [196, 146, 112], dark: [128, 86, 62], warm: [214, 168, 138] };

const faces = (list) => (rgb, W, H) => {
    const out = list.map(([cx, cy, rx, ry, skin, opts]) => {
        // shoulders and a neck under it
        ellipse(rgb, W, H, cx, cy + ry * 2.1, rx * 2.2, ry * 1.1, opts && opts.top || [60, 70, 96], { shade: 0.1 });
        ellipse(rgb, W, H, cx, cy + ry * 1.05, rx * 0.42, ry * 0.4, skin.map(v => v * 0.9));
        return face(rgb, W, H, cx, cy, rx, ry, skin, opts);
    });
    return { faces: out, avoid: out.flatMap(f => f.features), onto: out.map(f => ({ x: f.cx, y: f.cy, rx: f.rx, ry: f.ry })) };
};

const PORTRAITS = {
    // Head and shoulders, in a studio
    'studio/portrait': ['studio', faces([[400, 250, 112, 142, SKIN.light]])],
    // Two people, one darker-skinned, side by side
    'studio/couple': ['studio', faces([[250, 260, 72, 92, SKIN.medium, { top: [120, 40, 40] }], [550, 250, 72, 92, SKIN.dark, { iris: [40, 26, 20], hair: [20, 16, 14] }]])],
    // A group outdoors: small faces (a print from a reunion)
    'grass/group': ['grass', faces([[150, 300, 40, 50, SKIN.light], [320, 290, 40, 50, SKIN.dark, { hair: [18, 14, 12] }], [490, 300, 40, 50, SKIN.warm, { look: 1 }], [650, 296, 40, 50, SKIN.medium, { hair: [130, 96, 60] }]])],
    // The family scene's face, with its eyes
    'family/face': ['family', faces([[312, 192, 74, 94, SKIN.warm]])]
};

// ---- A motel sign (the owner's scan, made again) ----
//
// What a film scan of a roadside sign has that isn't dust: a big leafy
// bush (texture everywhere), a marquee of black letters, a logo drawn in
// lines, a wooden pole and power lines, a road and grass. The specks are
// only on the sky, where dust shows most; nothing else may be marked.

// Letters, 5 × 7, as rows of bits
const FONT = {
    M: [17, 27, 21, 21, 17, 17, 17], O: [14, 17, 17, 17, 17, 17, 14], T: [31, 4, 4, 4, 4, 4, 4], E: [31, 16, 16, 30, 16, 16, 31],
    L: [16, 16, 16, 16, 16, 16, 31], V: [17, 17, 17, 17, 17, 10, 4], A: [14, 17, 17, 31, 17, 17, 17], C: [14, 17, 16, 16, 16, 17, 14],
    N: [17, 25, 21, 19, 17, 17, 17], Y: [17, 17, 10, 4, 4, 4, 4], S: [15, 16, 16, 14, 1, 1, 30], P: [30, 17, 17, 30, 16, 16, 16],
    I: [14, 4, 4, 4, 4, 4, 14], R: [30, 17, 17, 30, 20, 18, 17], H: [17, 17, 17, 31, 17, 17, 17], B: [30, 17, 17, 30, 17, 17, 30],
    D: [30, 17, 17, 17, 17, 17, 30], ' ': [0, 0, 0, 0, 0, 0, 0]
};
function text(rgb, W, H, str, x0, y0, px, colour) {
    let x = x0;
    for (const ch of str) {
        const rows = FONT[ch] || FONT[' '];
        rows.forEach((bits, r) => {
            for (let c = 0; c < 5; c++) if (bits & (16 >> c)) {
                for (let yy = 0; yy < px; yy++) for (let xx = 0; xx < px; xx++) put(rgb, W, H, Math.round(x + c * px + xx), Math.round(y0 + r * px + yy), colour, 0.95);
            }
        });
        x += 6 * px;
    }
}

function motel(rgb, W, H) {
    let seed = 4242;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    // the sky, deep blue to pale at the horizon, over everything first
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const t = Math.min(1, y / (H * 0.62)), i = (y * W + x) * 3;
        rgb[i] = 70 + 110 * t; rgb[i + 1] = 120 + 90 * t; rgb[i + 2] = 200 + 40 * t;
    }
    // grass, then the road, each with its own texture (blades, gravel)
    for (let y = Math.round(H * 0.7); y < H; y++) for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 3, road = y > H * 0.8;
        const n = (rnd() - 0.5) * (road ? 50 : 70);
        const base = road ? [104, 102, 98] : [74, 112, 50];
        for (let c = 0; c < 3; c++) rgb[i + c] = base[c] + n * (road ? 1 : 0.8 + 0.2 * c);
    }
    for (let k = 0; k < 900; k++) {      // grass blades and stones
        const x = rnd() * W, y = H * 0.7 + rnd() * H * 0.3, road = y > H * 0.8;
        if (road) ellipse(rgb, W, H, x, y, 1 + rnd() * 3, 1 + rnd() * 2, rnd() < 0.5 ? [60, 58, 56] : [160, 156, 150]);
        else line(rgb, W, H, [[x, y], [x + (rnd() - 0.5) * 4, y - 4 - rnd() * 8]], 1.2, rnd() < 0.5 ? [40, 80, 30] : [120, 160, 80], 0.8);
    }
    // the bush: hundreds of leaves, light and dark, over a dark middle
    const bx = 150, by = 400, brx = 150, bry = 120;
    ellipse(rgb, W, H, bx, by, brx, bry, [34, 62, 30]);
    for (let k = 0; k < 2600; k++) {
        const a = rnd() * Math.PI * 2, t = Math.sqrt(rnd());
        const x = bx + Math.cos(a) * brx * t, y = by + Math.sin(a) * bry * t;
        const g = rnd();
        const col = g < 0.3 ? [18, 34, 16] : g < 0.7 ? [56, 100, 44] : g < 0.92 ? [96, 148, 70] : [170, 200, 120];
        ellipse(rgb, W, H, x, y, 2 + rnd() * 5, 1.5 + rnd() * 3, col, { ang: rnd() * Math.PI, shade: 0.2 });
    }
    // the pole, and the sign on it: a white marquee of black letters, a logo
    line(rgb, W, H, [[560, 60], [560, H]], 14, [92, 70, 52], 1);
    for (let y = 70; y < H; y += 3) line(rgb, W, H, [[555 + rnd() * 10, y], [555 + rnd() * 10, y + 3]], 1, [70, 52, 40], 0.5);   // its grain
    const sx = 430, sy = 150, sw = 300, sh = 150;
    for (let y = sy; y < sy + sh; y++) for (let x = sx; x < sx + sw; x++) put(rgb, W, H, x, y, [236, 232, 220], 1);
    line(rgb, W, H, [[sx, sy], [sx + sw, sy], [sx + sw, sy + sh], [sx, sy + sh], [sx, sy]], 5, [170, 40, 36], 1);
    text(rgb, W, H, 'MOTEL', sx + 20, sy + 16, 7, [20, 20, 22]);
    text(rgb, W, H, 'VACANCY', sx + 22, sy + 86, 3, [20, 20, 22]);
    text(rgb, W, H, 'NO PETS', sx + 22, sy + 114, 3, [20, 20, 22]);
    // the logo: a little palm drawn in lines, in a circle
    ellipse(rgb, W, H, sx + 250, sy + 104, 28, 28, [20, 20, 22], { alpha: 0.9 });
    ellipse(rgb, W, H, sx + 250, sy + 104, 25, 25, [236, 232, 220]);
    line(rgb, W, H, [[sx + 250, sy + 126], [sx + 248, sy + 96]], 2.5, [20, 20, 22]);
    for (const a of [-2.4, -1.9, -1.2, -0.7]) line(rgb, W, H, [[sx + 248, sy + 96], [sx + 248 + Math.cos(a) * 18, sy + 96 + Math.sin(a) * 12 + 6]], 2, [20, 20, 22]);
    ellipse(rgb, W, H, sx + 238, sy + 100, 2.5, 2.5, [20, 20, 22]);
    // power lines, from the pole's crossbar both ways, and its crossbar
    line(rgb, W, H, [[520, 78], [600, 78]], 6, [92, 70, 52], 1);
    const wires = [];
    for (const [x1, y1, sag] of [[-4, 40, 30], [-4, 62, 34], [W + 4, 110, 26], [W + 4, 132, 30]]) {
        const xa = x1 < 0 ? 526 : 594;
        wires.push({ pts: span([xa, 76], [x1, y1], sag), width: 1.7 });
    }
    for (const w of wires) line(rgb, W, H, w.pts, w.width, [30, 30, 34]);
    // the dust goes only on the open sky (left of the pole, above the bush)
    return { wires, dustIn: { x0: 40, y0: 90, x1: 400, y1: 250 }, avoid: wires.flatMap(w => w.pts.map(([x, y]) => ({ x, y, r: 4 }))) };
}

const SIGN = { 'street/motel sign': ['street', motel] };

module.exports = { WIRES, PORTRAITS, SIGN, line, span, ellipse };
