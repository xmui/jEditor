// Retouch: spot and dust removal, done on the photo itself before it's
// cropped (Adjust's Spot removal, adjust-spots.js, is the screen). Like
// every adjustment it's kept with the photo's edit (`adj.spots`), never in
// the file, and done again whenever the photo is shown.
//
// A spot is a circle on the photo copied over from somewhere else on it:
//   clone: the source as it is, feathered in at the edge
//   heal:  the source's texture in the colour and brightness round the
//          spot: the difference between the two at the circle's edge is
//          spread smoothly over the inside (a membrane, solved on a small
//          grid), so a speck on a sky or a face takes on its surroundings
// Places are on the photo as it is on disk, before any crop or turn — x
// across 0–1, y down 0–1 — and sizes in heights of the photo, as masks'
// are, so a crop later doesn't move them and any size of the photo (a
// thumbnail, the preview, the full photo) gets the same result.
//
//   spots: [{ t: 'heal'|'clone'|'eye'|'line', x, y, r, sx, sy, f, o, d, pts }]
//     x, y: the spot; sx, sy: where it's copied from; r: its radius;
//     f: feather (0–1 of the radius); o: opacity (0–1); d: found by the
//     dust or scratch finder (so they can be cleared together)
//     line: a scratch or crease, along pts ([x, y, x, y, …], 2 to 64
//     points), r half its width: each pixel on it is filled from the two
//     sides of the line straight across it, so what crosses the scratch
//     (an edge, a horizon) carries on through it (x, y: its first point,
//     and sx, sy the same: it has no source)
//
// The scratch finder looks for scratches and creases: thin, long lines
// much lighter or darker than what's either side of them (a ridge, not
// the edge of something, which is lighter one side than the other), and
// puts a line on each.
//
// The dust finder looks for specks on scans: small dots much darker or
// lighter than what's round them, each alone on a plain part of the photo
// (what's round it no busier than the film's grain, and nothing like it
// carrying on past it: not leaves, gravel, letters or a wire), never on a
// face, and puts a heal spot on each, the surest first, its source picked
// from the surroundings that match best. The scratch finder leaves alone
// lines with busy ground either side, that wander or turn a corner, that
// are strongly coloured, and wires (dark lines on a sky that sag, run in
// twos or reach the frame's edge).
//
// Perspective (Adjust's Geometry) is done here too, first of all: the
// photo is warped, then the spots are done on the warped photo (so their
// places, and masks', are on the photo as it's straightened up).
//
//   persp: { v, h }  -100–100 each
//     v: vertical keystone. Below 0 the top is spread out (buildings shot
//        from below stop leaning back); above 0, the bottom is.
//     h: horizontal. Below 0 the left side is made taller; above 0, the
//        right side.
//   The photo keeps its size: the part of it the warp keeps is spread out
//   to fill it, so no empty corners ever show, as straightening's crop
//   keeps none.
//
// Lens fixes (Geometry's Lens) are done in the same pass, before the
// perspective, as a lens's faults are the photo's own:
//
//   lens: { dist, fringe, vig }  -100–100 each
//     dist:   distortion. Above 0 straightens lines that bow out (barrel,
//             wide lenses); below 0, lines that bow in (pincushion).
//     fringe: colour fringes on edges toward the corners (lateral
//             chromatic aberration): red and blue are made a touch bigger
//             or smaller than green, to sit on it again. Above 0 makes red
//             bigger and blue smaller; below 0 the other way.
//     vig:    dark corners. Above 0 brightens the corners (up to 2 stops),
//             in linear light, as the lens darkened them; below 0 darkens.
//   As with perspective, nothing empty ever shows at the edges.

const Retouch = {
    MAX_SPOTS: 500,
    MIN_R: 0.0008,
    MAX_R: 0.25,
    LINE_POINTS: 64,

    // ---- Settings ----

    cleanSpots(list) {
        if (!Array.isArray(list)) return null;
        const num = (x) => typeof x === 'number' && isFinite(x);
        const r5 = (x) => +(+x).toFixed(5);
        const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
        const out = [];
        for (const s of list) {
            if (out.length >= this.MAX_SPOTS) break;
            if (!s || typeof s !== 'object' || ![s.x, s.y, s.r, s.sx, s.sy].every(num)) continue;
            const c = {
                t: s.t === 'clone' ? 'clone' : s.t === 'eye' ? 'eye' : 'heal',
                x: r5(clamp(s.x, -0.5, 1.5)), y: r5(clamp(s.y, -0.5, 1.5)),
                r: r5(clamp(s.r, this.MIN_R, this.MAX_R)),
                sx: r5(clamp(s.sx, -0.5, 1.5)), sy: r5(clamp(s.sy, -0.5, 1.5)),
                f: r5(clamp(num(s.f) ? s.f : 0.5, 0, 1)),
                o: r5(clamp(num(s.o) ? s.o : 1, 0.05, 1))
            };
            if (s.t === 'line') {
                const p = Array.isArray(s.pts) ? s.pts : [];
                if (p.length < 4 || p.length % 2 || !p.every(num)) continue;
                c.t = 'line';
                c.pts = p.slice(0, this.LINE_POINTS * 2).map(v => r5(clamp(v, -0.5, 1.5)));
                c.x = c.sx = c.pts[0];
                c.y = c.sy = c.pts[1];
            }
            if (s.d) c.d = 1;
            // Copied from itself: nothing to do
            if (c.t !== 'eye' && c.t !== 'line' && Math.abs(c.x - c.sx) < 1e-5 && Math.abs(c.y - c.sy) < 1e-5) continue;
            out.push(c);
        }
        return out.length ? out : null;
    },

    // The spots of an edit (or of adjustments), or null
    spotsOf(e) {
        const adj = e && (e.adj !== undefined ? e.adj : e);
        return (adj && Array.isArray(adj.spots) && adj.spots.length) ? adj.spots : null;
    },

    // Anything to do to the photo before it's cropped (its perspective
    // and its spots)
    needed(edit) {
        return !!(this.spotsOf(edit) || this.perspOf(edit) || this.lensOf(edit));
    },

    // The whole photo (an ImageBitmap or canvas, as on disk) warped and
    // with its spots: a canvas, or `src` itself when there's nothing to do
    async retouched(src, edit) {
        if (!this.needed(edit)) return src;
        const persp = this.perspOf(edit), lens = this.lensOf(edit);
        const c = persp || lens ? this.warp(src, persp, lens) : document.createElement('canvas');
        if (!persp && !lens) {
            c.width = src.width;
            c.height = src.height;
            c.getContext('2d', { willReadFrequently: true }).drawImage(src, 0, 0);
        }
        const spots = this.spotsOf(edit);
        if (spots) this.applySpots(c.getContext('2d', { willReadFrequently: true }), c.width, c.height, spots);
        return c;
    },

    // ---- Perspective ----

    PERSP_MAX: 100,
    // How far in a side's ends come at ±100 (a part of the photo's width
    // or height, each end)
    PERSP_K: 0.2,

    cleanPersp(p) {
        if (!p || typeof p !== 'object') return null;
        const out = {};
        for (const k of ['v', 'h']) {
            const x = p[k];
            if (typeof x !== 'number' || !isFinite(x)) continue;
            const r = Math.round(Math.min(this.PERSP_MAX, Math.max(-this.PERSP_MAX, x)));
            if (r) out[k] = r;
        }
        return Object.keys(out).length ? out : null;
    },

    // An edit's (or adjustments') perspective, or null
    perspOf(e) {
        const adj = e && (e.adj !== undefined ? e.adj : e);
        return adj ? this.cleanPersp(adj.persp) : null;
    },

    // ---- Lens ----

    LENS_MAX: 100,
    // At ±100: distortion's k (r' = r (1 + k r²), r 1 at the corners),
    // fringes' part of the radius red and blue are moved by, and the
    // corners' stops of light
    LENS_K: 0.25,
    LENS_F: 0.004,
    LENS_STOPS: 2,

    cleanLens(l) {
        if (!l || typeof l !== 'object') return null;
        const out = {};
        for (const k of ['dist', 'fringe', 'vig']) {
            const x = l[k];
            if (typeof x !== 'number' || !isFinite(x)) continue;
            const r = Math.round(Math.min(this.LENS_MAX, Math.max(-this.LENS_MAX, x)));
            if (r) out[k] = r;
        }
        return Object.keys(out).length ? out : null;
    },

    lensOf(e) {
        const adj = e && (e.adj !== undefined ? e.adj : e);
        return adj ? this.cleanLens(adj.lens) : null;
    },

    // Where the warped photo's corners come from on the photo (0–1):
    // top left, top right, bottom right, bottom left
    perspQuad(p) {
        const k = this.PERSP_K / this.PERSP_MAX;
        const v = (p && p.v) || 0, h = (p && p.h) || 0;
        const top = Math.max(0, -v) * k, bottom = Math.max(0, v) * k;
        const left = Math.max(0, -h) * k, right = Math.max(0, h) * k;
        return [
            [top, left], [1 - top, right],
            [1 - bottom, 1 - right], [bottom, 1 - left]
        ];
    },

    // The map from the warped photo (u, v: 0–1) to the photo (0–1): a
    // homography from the unit square to perspQuad (Heckbert's), as
    // [a, b, c, d, e, f, g, h]: x = (a u + b v + c) / (g u + h v + 1),
    // y = (d u + e v + f) / (g u + h v + 1)
    perspMap(p) {
        const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = this.perspQuad(p);
        const dx3 = x0 - x1 + x2 - x3, dy3 = y0 - y1 + y2 - y3;
        if (Math.abs(dx3) < 1e-12 && Math.abs(dy3) < 1e-12) {
            return [x1 - x0, x2 - x1, x0, y1 - y0, y2 - y1, y0, 0, 0];
        }
        const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2;
        const det = dx1 * dy2 - dx2 * dy1;
        const g = (dx3 * dy2 - dx2 * dy3) / det;
        const h = (dx1 * dy3 - dx3 * dy1) / det;
        return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
    },

    // A point on the warped photo (0–1) to where it is on the photo
    perspPoint(M, u, v) {
        const w = M[6] * u + M[7] * v + 1;
        return [(M[0] * u + M[1] * v + M[2]) / w, (M[3] * u + M[4] * v + M[5]) / w];
    },

    // The whole photo (W × H) warped, its lens fixed first (lens may be
    // null): a canvas the same size, each pixel read (bilinear) from where
    // perspMap, then the lens, put it
    warp(src, persp, lens) {
        const W = src.width, H = src.height;
        const s = document.createElement('canvas');
        s.width = W;
        s.height = H;
        const sg = s.getContext('2d', { willReadFrequently: true });
        sg.drawImage(src, 0, 0);
        const from = sg.getImageData(0, 0, W, H).data;
        const out = sg.createImageData(W, H);
        const to = out.data;
        const M = this.perspMap(persp || null);
        const [a, b, c, d, e, f, g, h] = M;
        lens = this.cleanLens(lens);
        const k = lens ? -(lens.dist || 0) / this.LENS_MAX * this.LENS_K : 0;
        const fr = lens ? (lens.fringe || 0) / this.LENS_MAX * this.LENS_F : 0;
        // Lines that bow in, and fringes: the corners would come from
        // outside the photo, so it's all shrunk to keep them on it
        const norm = (k > 0 ? 1 / (1 + k) : 1) / (1 + Math.abs(fr));
        const stops = lens ? (lens.vig || 0) / this.LENS_MAX * this.LENS_STOPS : 0;
        const D2 = (W * W + H * H) / 4;
        // Dark corners: in linear light
        let lin = null, back = null;
        if (stops) {
            lin = new Float32Array(256);
            for (let i = 0; i < 256; i++) { const v = i / 255; lin[i] = v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
            back = new Uint8ClampedArray(4097);
            for (let i = 0; i <= 4096; i++) { const v = i / 4096; back[i] = 255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055) + 0.5; }
        }
        // One channel (ch, or all four when ch < 0) read at (fx, fy), pixels
        const read = (fx, fy, ch, o) => {
            if (fx < 0) fx = 0; else if (fx > W - 1) fx = W - 1;
            if (fy < 0) fy = 0; else if (fy > H - 1) fy = H - 1;
            const ix = fx | 0, iy = fy | 0;
            const tx = fx - ix, ty = fy - iy;
            const ix1 = ix + 1 < W ? ix + 1 : ix, iy1 = iy + 1 < H ? iy + 1 : iy;
            const p00 = (iy * W + ix) * 4, p10 = (iy * W + ix1) * 4, p01 = (iy1 * W + ix) * 4, p11 = (iy1 * W + ix1) * 4;
            const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
            if (ch >= 0) {
                to[o + ch] = from[p00 + ch] * w00 + from[p10 + ch] * w10 + from[p01 + ch] * w01 + from[p11 + ch] * w11;
                return;
            }
            for (let q = 0; q < 4; q++) to[o + q] = from[p00 + q] * w00 + from[p10 + q] * w10 + from[p01 + q] * w01 + from[p11 + q] * w11;
        };
        let o = 0;
        for (let y = 0; y < H; y++) {
            const v = (y + 0.5) / H;
            const bx = b * v + c, by = e * v + f, bw = h * v + 1;
            for (let x = 0; x < W; x++, o += 4) {
                const u = (x + 0.5) / W;
                const w = g * u + bw;
                let px = (a * u + bx) / w, py = (d * u + by) / w;
                if (!lens) {
                    read(px * W - 0.5, py * H - 0.5, -1, o);
                    continue;
                }
                const dx = (px - 0.5) * W, dy = (py - 0.5) * H;
                const r2 = (dx * dx + dy * dy) / D2;
                const sc = (1 + k * r2) * norm;
                const cx = W / 2 - 0.5, cy = H / 2 - 0.5;
                read(cx + dx * sc, cy + dy * sc, -1, o);
                if (fr) {
                    read(cx + dx * sc * (1 - fr), cy + dy * sc * (1 - fr), 0, o);
                    read(cx + dx * sc * (1 + fr), cy + dy * sc * (1 + fr), 2, o);
                }
                if (stops) {
                    const gain = Math.pow(2, stops * r2 * sc * sc);
                    for (let q = 0; q < 3; q++) {
                        const l = lin[to[o + q]] * gain;
                        to[o + q] = back[l >= 1 ? 4096 : (l * 4096 + 0.5) | 0];
                    }
                }
            }
        }
        sg.putImageData(out, 0, 0);
        return s;
    },

    // The inverse of perspMap: a point on the photo (0–1) to where it is
    // on the warped photo
    perspInverse(M) {
        const [a, b, c, d, e, f, g, h] = M;
        const A = e - f * h, B = c * h - b, C = b * f - c * e;
        const D = f * g - d, E = a - c * g, F = c * d - a * f;
        const G = d * h - e * g, Hh = b * g - a * h, I = a * e - b * d;
        return [A / I, B / I, C / I, D / I, E / I, F / I, G / I, Hh / I];
    },

    // ---- Auto perspective ----

    // The photo's long straight lines, from a small copy: the near upright
    // ones (within 30° of it) and the near level ones, each as its two
    // ends (0–1) and its length (its weight). An edge pixel votes for the
    // lines along its edge (a Hough transform, steered by the edge's
    // direction), and the strongest lines are taken, each to where its
    // pixels end
    findLines(src, size = 480) {
        const sc = Math.min(1, size / Math.max(src.width, src.height));
        const W = Math.max(8, Math.round(src.width * sc)), H = Math.max(8, Math.round(src.height * sc));
        const c = document.createElement('canvas');
        c.width = W;
        c.height = H;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(src, 0, 0, W, H);
        const d = g.getImageData(0, 0, W, H).data;
        c.width = c.height = 0;
        const Y = new Float32Array(W * H);
        for (let i = 0, o = 0; i < Y.length; i++, o += 4) Y[i] = 0.299 * d[o] + 0.587 * d[o + 1] + 0.114 * d[o + 2];
        // Edges (Sobel): the strongest tenth, and strong enough to be one
        const mag = new Float32Array(W * H), dir = new Float32Array(W * H);
        for (let y = 1; y < H - 1; y++) {
            for (let x = 1; x < W - 1; x++) {
                const i = y * W + x;
                const gx = Y[i - W + 1] + 2 * Y[i + 1] + Y[i + W + 1] - Y[i - W - 1] - 2 * Y[i - 1] - Y[i + W - 1];
                const gy = Y[i + W - 1] + 2 * Y[i + W] + Y[i + W + 1] - Y[i - W - 1] - 2 * Y[i - W] - Y[i - W + 1];
                mag[i] = Math.hypot(gx, gy);
                dir[i] = Math.atan2(gy, gx);
            }
        }
        const sorted = Float32Array.from(mag).sort();
        const cut = Math.max(40, sorted[Math.floor(sorted.length * 0.9)]);
        const px = [], py = [], pa = [];
        for (let i = 0; i < mag.length; i++) {
            if (mag[i] < cut) continue;
            // The edge's normal, folded to -90°–90°
            let t = dir[i];
            if (t >= Math.PI / 2) t -= Math.PI; else if (t < -Math.PI / 2) t += Math.PI;
            px.push(i % W - W / 2);
            py.push(((i / W) | 0) - H / 2);
            pa.push(t);
        }
        const deg = Math.PI / 180, step = 0.5 * deg, spread = 3 * deg, span = 30 * deg;
        const R = Math.ceil(Math.hypot(W, H) / 2) + 1, nr = 2 * R + 1, nt = Math.round(2 * span / step) + 1;
        const family = (upright) => {
            // A line's normal at θ from the family's own: across for the
            // upright ones, down for the level ones
            const base = upright ? 0 : Math.PI / 2;
            const acc = new Float32Array(nt * nr);
            const mine = [];
            for (let k = 0; k < pa.length; k++) {
                let t = pa[k] - base;
                if (t >= Math.PI / 2) t -= Math.PI; else if (t < -Math.PI / 2) t += Math.PI;
                if (Math.abs(t) > span) continue;
                mine.push(k);
                const j0 = Math.max(0, Math.round((t - spread + span) / step));
                const j1 = Math.min(nt - 1, Math.round((t + spread + span) / step));
                for (let j = j0; j <= j1; j++) {
                    const th = base + j * step - span;
                    const r = Math.round(px[k] * Math.cos(th) + py[k] * Math.sin(th)) + R;
                    acc[j * nr + r]++;
                }
            }
            const lines = [];
            const least = 0.15 * (upright ? H : W);
            // A line's pixels, once found, aren't another's
            const used = new Uint8Array(pa.length);
            for (let n = 0; n < 40 && lines.length < 16; n++) {
                let best = 0, at = -1;
                for (let i = 0; i < acc.length; i++) if (acc[i] > best) { best = acc[i]; at = i; }
                if (best < least) break;
                const j = (at / nr) | 0, r = at % nr - R;
                // Not again, nor its near neighbours
                for (let jj = Math.max(0, j - 6); jj <= Math.min(nt - 1, j + 6); jj++) {
                    for (let rr = Math.max(0, r + R - 6); rr <= Math.min(nr - 1, r + R + 6); rr++) acc[jj * nr + rr] = 0;
                }
                // Its own pixels (on it, and edges along it), and the line
                // through them that fits best, twice: finer than the votes
                let th = base + j * step - span, rho = r, mx = 0, my = 0, lo = 0, hi = 0, count = 0;
                for (let pass = 0; pass < 2; pass++) {
                    const cs = Math.cos(th), sn = Math.sin(th);
                    const on = [];
                    for (const k of mine) {
                        if (used[k] || Math.abs(px[k] * cs + py[k] * sn - rho) > 1.5) continue;
                        let dt = pa[k] - th;
                        while (dt > Math.PI / 2) dt -= Math.PI;
                        while (dt < -Math.PI / 2) dt += Math.PI;
                        if (Math.abs(dt) <= 2 * spread) on.push(k);
                    }
                    count = on.length;
                    if (count < least) break;
                    mx = 0; my = 0;
                    for (const k of on) { mx += px[k]; my += py[k]; }
                    mx /= count; my /= count;
                    let sxx = 0, syy = 0, sxy = 0;
                    for (const k of on) {
                        const dx = px[k] - mx, dy = py[k] - my;
                        sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
                    }
                    // The normal: the direction the pixels spread least
                    let t = 0.5 * Math.atan2(2 * sxy, sxx - syy) + Math.PI / 2;
                    if (Math.cos(t - th) < 0) t -= Math.PI;
                    th = t;
                    rho = mx * Math.cos(th) + my * Math.sin(th);
                    lo = Infinity; hi = -Infinity;
                    for (const k of on) {
                        const s = -px[k] * Math.sin(th) + py[k] * Math.cos(th);
                        if (s < lo) lo = s;
                        if (s > hi) hi = s;
                    }
                }
                if (count < least || hi - lo < least) continue;
                const cs = Math.cos(th), sn = Math.sin(th);
                // Its pixels, and the stroke's other edge beside them
                for (const k of mine) if (Math.abs(px[k] * cs + py[k] * sn - rho) <= 3) used[k] = 1;
                const end = (s) => [(rho * cs - s * sn + W / 2) / W, (rho * sn + s * cs + H / 2) / H];
                const [x0, y0] = end(lo), [x1, y1] = end(hi);
                lines.push({ x0, y0, x1, y1, w: count });
            }
            return lines;
        };
        return { W, H, upright: family(true), level: family(false) };
    },

    // The Vertical and Horizontal that make the photo's upright lines
    // parallel, and its level ones: {v, h}, or null when there aren't
    // lines enough to go by (two at least, of a set, well apart). A set
    // left parallel can still lean, all together: Straighten's for that
    autoPersp(src) {
        const { W, H, upright, level } = this.findLines(src);
        // Lines well apart across (the upright ones) or down (the level)
        const apart = (ls, up) => {
            if (ls.length < 2) return false;
            const at = ls.map(l => up ? (l.x0 + l.x1) / 2 : (l.y0 + l.y1) / 2);
            return Math.max(...at) - Math.min(...at) > 0.2;
        };
        const useV = apart(upright, true), useH = apart(level, false);
        if (!useV && !useH) return null;
        // How far a set's lines are from parallel, once warped: the spread
        // of their angles (each line weighted by its length)
        const spread = (ls, up, Mi) => {
            let sw = 0, s1 = 0, s2 = 0;
            for (const l of ls) {
                const [u0, v0] = this.perspPoint(Mi, l.x0, l.y0), [u1, v1] = this.perspPoint(Mi, l.x1, l.y1);
                let dx = (u1 - u0) * W, dy = (v1 - v0) * H;
                if (!up) [dx, dy] = [dy, -dx];
                if (dy < 0) { dx = -dx; dy = -dy; }
                const a = Math.atan2(dx, dy);
                sw += l.w; s1 += l.w * a; s2 += l.w * a * a;
            }
            const m = s1 / sw;
            return s2 / sw - m * m;
        };
        const cost = (v, h) => {
            const Mi = this.perspInverse(this.perspMap({ v, h }));
            return (useV ? spread(upright, true, Mi) : 0) + (useH ? spread(level, false, Mi) : 0);
        };
        // Every tenth, then each step round the best
        let best = { v: 0, h: 0, c: cost(0, 0) };
        const search = (v0, h0, reach, by) => {
            const c0 = best;
            for (let v = v0 - reach; v <= v0 + reach; v += by) {
                if (Math.abs(v) > this.PERSP_MAX || (!useV && v)) continue;
                for (let h = h0 - reach; h <= h0 + reach; h += by) {
                    if (Math.abs(h) > this.PERSP_MAX || (!useH && h)) continue;
                    const c = cost(v, h);
                    if (c < best.c - 1e-12) best = { v, h, c };
                }
            }
            return best !== c0;
        };
        search(0, 0, this.PERSP_MAX, 10);
        search(best.v, best.h, 9, 1);
        return { v: best.v, h: best.h };
    },

    // ---- Doing them ----

    // Every spot, one after another (a later one sees the earlier ones'
    // work), onto a canvas holding the whole photo at W × H
    applySpots(ctx, W, H, spots) {
        for (const s of spots) this.applySpot(ctx, W, H, s);
    },

    // One spot's pixels: the box round it and round its source
    spotBoxes(W, H, s) {
        const R = Math.max(0.75, s.r * H);
        const cx = s.x * W, cy = s.y * H;
        const dx = (s.sx - s.x) * W, dy = (s.sy - s.y) * H;
        const x0 = Math.floor(cx - R - 1), y0 = Math.floor(cy - R - 1);
        const x1 = Math.ceil(cx + R + 1), y1 = Math.ceil(cy + R + 1);
        return { R, cx, cy, dx, dy, x0, y0, x1, y1 };
    },

    applySpot(ctx, W, H, s) {
        if (s.t === 'line') { this.applyLine(ctx, W, H, s); return; }
        const b = this.spotBoxes(W, H, s);
        // The spot's box on the canvas
        const bx0 = Math.max(0, b.x0), by0 = Math.max(0, b.y0), bx1 = Math.min(W, b.x1), by1 = Math.min(H, b.y1);
        if (bx1 <= bx0 || by1 <= by0) return;
        // And its source's (whole pixels: the shift is rounded, so the
        // texture is copied, not resampled)
        const ox = Math.round(b.dx), oy = Math.round(b.dy);
        const sx0 = Math.max(0, Math.min(W - 1, bx0 + ox)), sy0 = Math.max(0, Math.min(H - 1, by0 + oy));
        const sx1 = Math.max(sx0 + 1, Math.min(W, bx1 + ox)), sy1 = Math.max(sy0 + 1, Math.min(H, by1 + oy));
        const dst = ctx.getImageData(bx0, by0, bx1 - bx0, by1 - by0);
        const src = ctx.getImageData(sx0, sy0, sx1 - sx0, sy1 - sy0);
        this.spotPixels(dst, bx0, by0, src, sx0, sy0, ox, oy, b, s);
        ctx.putImageData(dst, bx0, by0);
    },

    // The work on pixels: dst (an ImageData at bx0, by0 on the photo) gets
    // the spot, copied from src (at sx0, sy0), shifted by (ox, oy)
    spotPixels(dst, bx0, by0, src, sx0, sy0, ox, oy, b, s) {
        const w = dst.width, h = dst.height, D = dst.data, S = src.data;
        const sw = src.width, sh = src.height;
        const R = b.R, Ri = R * (1 - s.f);
        const sAt = (x, y) => {
            // (x, y) on the photo, from the source (its edges repeated)
            let u = x + ox - sx0, v = y + oy - sy0;
            if (u < 0) u = 0; else if (u >= sw) u = sw - 1;
            if (v < 0) v = 0; else if (v >= sh) v = sh - 1;
            return (v * sw + u) * 4;
        };
        // How much of the spot each pixel gets
        const weight = (x, y) => {
            const d = Math.hypot(x + 0.5 - b.cx, y + 0.5 - b.cy);
            if (d >= R) return 0;
            if (d <= Ri) return 1;
            const t = (R - d) / Math.max(1e-6, R - Ri);
            return t * t * (3 - 2 * t);
        };
        // Heal: the difference (photo − source) round the edge, spread
        // smoothly over the inside
        // Red-eye: in the circle, a pixel as red as a flash makes it takes
        // the eye's own dark (its green and blue), the more the redder
        if (s.t === 'eye') {
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    const k = weight(bx0 + x, by0 + y) * s.o;
                    if (k <= 0) continue;
                    const i = (y * w + x) * 4;
                    const r = D[i], g = D[i + 1], bl = D[i + 2], gb = (g + bl) / 2;
                    // (a brown iris or skin is under 1.9 times as red)
                    if (r < 50 || r < gb * 1.9) continue;
                    const red = Math.min(1, (r / Math.max(1, gb) - 1.9) / 1.1);
                    const to = Math.min(g, bl) * 0.9;
                    D[i] = Math.round(r + (to - r) * k * red);
                    D[i + 1] = Math.round(g + (g * 0.9 - g) * k * red);
                    D[i + 2] = Math.round(bl + (bl * 0.9 - bl) * k * red);
                }
            }
            return;
        }
        let field = null;
        if (s.t === 'heal') field = this.membrane(dst, bx0, by0, S, sAt, b);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const X = bx0 + x, Y = by0 + y;
                const k = weight(X, Y) * s.o;
                if (k <= 0) continue;
                const i = (y * w + x) * 4, j = sAt(X, Y);
                for (let c = 0; c < 3; c++) {
                    let v = S[j + c];
                    if (field) v += field(X + 0.5, Y + 0.5, c);
                    D[i + c] = Math.round(D[i + c] + (Math.min(255, Math.max(0, v)) - D[i + c]) * k);
                }
            }
        }
    },

    // ---- Scratches and creases (lines) ----

    // A line's points in pixels of a W × H picture, and its box (with room
    // either side for what it's filled from)
    lineBox(W, H, s) {
        const R = Math.max(0.75, s.r * H), P = [];
        for (let i = 0; i + 1 < s.pts.length; i += 2) P.push([s.pts[i] * W, s.pts[i + 1] * H]);
        const m = 2 * R + 4;
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (const [x, y] of P) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
        return { R, P, x0: Math.floor(x0 - m), y0: Math.floor(y0 - m), x1: Math.ceil(x1 + m), y1: Math.ceil(y1 + m) };
    },

    applyLine(ctx, W, H, s) {
        const b = this.lineBox(W, H, s);
        const bx0 = Math.max(0, b.x0), by0 = Math.max(0, b.y0), bx1 = Math.min(W, b.x1), by1 = Math.min(H, b.y1);
        if (bx1 <= bx0 || by1 <= by0) return;
        const img = ctx.getImageData(bx0, by0, bx1 - bx0, by1 - by0);
        this.linePixels(img, bx0, by0, b, s);
        ctx.putImageData(img, bx0, by0);
    },

    // The work on pixels: img (an ImageData at bx0, by0 on the photo) with
    // the line filled. Each pixel near the line takes its nearest place on
    // it; it's filled from the two sides, straight across the line there
    // (just past its edge, a little along it averaged in), mixed by how
    // far across it is.
    linePixels(img, bx0, by0, b, s) {
        const w = img.width, h = img.height, D = img.data, S = new Uint8ClampedArray(D);
        const R = b.R, Ri = R * (1 - s.f), out = R + 1.5;
        const n = w * h;
        const dist = new Float32Array(n).fill(Infinity), seg = new Int16Array(n).fill(-1), foot = new Float32Array(n * 2), off = new Float32Array(n);
        const segs = [];
        for (let k = 0; k + 1 < b.P.length; k++) {
            const [ax, ay] = b.P[k], [cx, cy] = b.P[k + 1];
            const dx = cx - ax, dy = cy - ay, len = Math.hypot(dx, dy);
            if (len < 1e-6) continue;
            const tx = dx / len, ty = dy / len;
            segs.push([ax, ay, tx, ty, len]);
            const si = segs.length - 1;
            const x0 = Math.max(0, Math.floor(Math.min(ax, cx) - R - 1) - bx0), x1 = Math.min(w, Math.ceil(Math.max(ax, cx) + R + 1) - bx0);
            const y0 = Math.max(0, Math.floor(Math.min(ay, cy) - R - 1) - by0), y1 = Math.min(h, Math.ceil(Math.max(ay, cy) + R + 1) - by0);
            for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
                const px = bx0 + x + 0.5 - ax, py = by0 + y + 0.5 - ay;
                const along = Math.min(len, Math.max(0, px * tx + py * ty));
                const fx = ax + tx * along, fy = ay + ty * along;
                const d = Math.hypot(bx0 + x + 0.5 - fx, by0 + y + 0.5 - fy);
                const i = y * w + x;
                if (d < dist[i]) { dist[i] = d; seg[i] = si; foot[i * 2] = fx; foot[i * 2 + 1] = fy; off[i] = px * -ty + py * tx; }
            }
        }
        // Bilinear, from the picture as it was (edges repeated)
        const at = (X, Y, c) => {
            let u = X - bx0 - 0.5, v = Y - by0 - 0.5;
            u = u < 0 ? 0 : u > w - 1 ? w - 1 : u;
            v = v < 0 ? 0 : v > h - 1 ? h - 1 : v;
            const i0 = Math.floor(u), j0 = Math.floor(v), i1 = Math.min(w - 1, i0 + 1), j1 = Math.min(h - 1, j0 + 1);
            const fu = u - i0, fv = v - j0;
            const p = (i, j) => S[(j * w + i) * 4 + c];
            return (p(i0, j0) * (1 - fu) + p(i1, j0) * fu) * (1 - fv) + (p(i0, j1) * (1 - fu) + p(i1, j1) * fu) * fv;
        };
        const spread = Math.max(1, Math.min(3, R));
        for (let i = 0; i < n; i++) {
            const d = dist[i];
            if (d >= R) continue;
            const k = (d <= Ri ? 1 : (() => { const t = (R - d) / Math.max(1e-6, R - Ri); return t * t * (3 - 2 * t); })()) * s.o;
            if (k <= 0) continue;
            const [, , tx, ty] = segs[seg[i]];
            const nx = -ty, ny = tx, fx = foot[i * 2], fy = foot[i * 2 + 1];
            const t = Math.max(0, Math.min(1, (off[i] + out) / (2 * out)));
            for (let c = 0; c < 3; c++) {
                let a = 0, z = 0;
                for (const q of [-spread, 0, spread]) {
                    const qx = fx + tx * q, qy = fy + ty * q;
                    a += at(qx - nx * out, qy - ny * out, c);
                    z += at(qx + nx * out, qy + ny * out, c);
                }
                const v = (a * (1 - t) + z * t) / 3;
                D[i * 4 + c] = Math.round(D[i * 4 + c] + (v - D[i * 4 + c]) * k);
            }
        }
    },

    // Half the width (photo heights) of the scratch a drag went along
    // (pts, photo units): how far either side the pixels stay much lighter
    // or darker than further out, across the line at points along it;
    // null when there's no scratch there
    fitLine(Y, W, H, pts, most = 0.01) {
        const P = [];
        for (let i = 0; i + 1 < pts.length; i += 2) P.push([pts[i] * W, pts[i + 1] * H]);
        const lim = Math.max(3, most * H);
        const at = (x, y) => Y[Math.min(H - 1, Math.max(0, Math.round(y - 0.5))) * W + Math.min(W - 1, Math.max(0, Math.round(x - 0.5)))];
        const widths = [];
        for (let k = 0; k + 1 < P.length; k++) {
            const [ax, ay] = P[k], [bx, by] = P[k + 1], len = Math.hypot(bx - ax, by - ay);
            if (len < 1) continue;
            const tx = (bx - ax) / len, ty = (by - ay) / len, nx = -ty, ny = tx;
            for (let q = 0; q < len; q += 3) {
                const cx = ax + tx * q, cy = ay + ty * q;
                // the profile across, the line's middle its oddest pixel
                const prof = [];
                for (let o = -Math.ceil(lim * 1.6); o <= Math.ceil(lim * 1.6); o++) prof.push(at(cx + nx * o, cy + ny * o));
                const mid = prof.length >> 1, edge = [...prof.slice(0, 3), ...prof.slice(-3)].sort((a, b) => a - b);
                const bg = (edge[2] + edge[3]) / 2;
                let best = mid;
                for (let o = mid - 2; o <= mid + 2; o++) if (Math.abs(prof[o] - bg) > Math.abs(prof[best] - bg)) best = o;
                const peak = prof[best] - bg;
                if (Math.abs(peak) < 0.05) continue;
                let lo = best, hi = best;
                while (lo > 0 && (prof[lo - 1] - bg) * Math.sign(peak) > Math.abs(peak) * 0.35) lo--;
                while (hi < prof.length - 1 && (prof[hi + 1] - bg) * Math.sign(peak) > Math.abs(peak) * 0.35) hi++;
                if (lo === 0 || hi === prof.length - 1) continue;
                widths.push(Math.max(Math.abs(lo - mid), Math.abs(hi - mid)) + 0.5);
            }
        }
        if (widths.length < 2) return null;
        widths.sort((a, b) => a - b);
        const half = widths[Math.floor(widths.length * 0.75)] + 1;
        return half <= lim ? half / H : null;
    },

    // Scratches and creases on a picture (ImageData of the whole photo):
    // lines for them. sensitivity 0–100; widest: the widest looked for
    // and shortest, in heights of the photo.
    // Each is traced: from the strongest ridge pixel not yet on a line,
    // along the ridge's own direction (from the pixels round it), a few
    // pixels a step, centred again across it each step, over short gaps
    // (where it crosses something as light as itself); then kept if it's
    // long, thin and a ridge.
    findScratches(img, { sensitivity = 30, widest = 0.006, shortest = 0.04, max = 30, keep = [], faces = true } = {}) {
        const W = img.width, H = img.height, n = W * H;
        const Y = this.luma(img);
        const maxW = Math.max(5, widest * H), minLen = Math.max(24, shortest * H);
        const r = Math.max(3, Math.round(maxW * 1.5));
        const B = this.blur(Y, W, H, r);
        const D = new Float32Array(n);
        for (let i = 0; i < n; i++) D[i] = Y[i] - B[i];
        const sens = Math.min(100, Math.max(0, sensitivity)) / 100;
        // (how faint a line it traces stays as it was at 50 below that: a
        // low Sensitivity is strict about what's round a line, below)
        const thr = 0.09 - 0.06 * Math.max(sens, 0.5);
        // The film's grain (as the dust finder measures it), as D sees it
        const S1 = this.blur(Y, W, H, 1, 1), S2 = this.blur(S1, W, H, 2, 1), E = new Float32Array(n);
        for (let i = 0; i < n; i++) E[i] = S1[i] - S2[i];
        const grain = this.noiseMap(E, W, H).low;
        // and how busy each part of the picture is (texture: leaves, gravel,
        // letters), as the same measure: the mean of |E| round it
        const absE = new Float32Array(n);
        for (let i = 0; i < n; i++) absE[i] = Math.abs(E[i]);
        const busyMap = this.blur(absE, W, H, 2, 2);
        const plainBar = Math.max(Math.max(grain, 0.004) * 0.8 * (1.6 + 2 * sens * sens), 0.02);
        const plainAt = (x, y) => {
            const ix = Math.round(x - 0.5), iy = Math.round(y - 0.5);
            return ix < 0 || iy < 0 || ix >= W || iy >= H || busyMap[iy * W + ix] <= plainBar;
        };
        const at = (x, y) => {
            const ix = Math.round(x - 0.5), iy = Math.round(y - 0.5);
            return ix < 0 || iy < 0 || ix >= W || iy >= H ? 0 : D[iy * W + ix];
        };
        const used = new Uint8Array(n);
        const seeds = [];
        // (each step of a line, and where one starts, clear of the grain
        // too: on a grainy film its clumps are as strong as a faint line)
        const stepBar = Math.max(thr * 0.6, grain * 3.5), seedBar = Math.max(thr * 1.5, grain * 6);
        for (let i = 0; i < n; i++) if (Math.abs(D[i]) > seedBar) seeds.push(i);
        seeds.sort((p, q) => Math.abs(D[q]) - Math.abs(D[p]));
        const step = 3, look = Math.max(2, Math.ceil(maxW / 2)), gaps = 4;
        // The ridge's direction at (x, y): the long way of the like pixels round it
        const direction = (x, y, sign) => {
            let sxx = 0, syy = 0, sxy = 0, m = 0;
            const R = Math.ceil(maxW * 1.5) + 3;
            for (let dy = -R; dy <= R; dy++) for (let dx = -R; dx <= R; dx++) {
                if (at(x + dx, y + dy) * sign < thr * 0.7) continue;
                sxx += dx * dx; syy += dy * dy; sxy += dx * dy; m++;
            }
            if (m < 4) return null;
            const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
            const l1 = (sxx + syy) / 2 + Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy), l2 = (sxx + syy) / 2 - Math.sqrt(((sxx - syy) / 2) ** 2 + sxy * sxy);
            if (l1 < 3 * Math.max(1e-6, l2)) return null;   // a blob, not a line
            return [Math.cos(ang), Math.sin(ang)];
        };
        const found = [];
        let tried = 0;
        for (const i0 of seeds) {
            if (used[i0] || found.length >= max * 3 || tried > 4000) continue;
            tried++;
            const sign = D[i0] > 0 ? 1 : -1;
            const x0 = i0 % W + 0.5, y0 = ((i0 / W) | 0) + 0.5;
            const dir0 = direction(x0, y0, sign);
            if (!dir0) { used[i0] = 1; continue; }
            // Both ways from the seed
            const half = (ux, uy) => {
                const path = [];
                let x = x0, y = y0, miss = 0;
                for (let k = 0; k < 4000; k++) {
                    const nx = x + ux * step, ny = y + uy * step;
                    if (nx < 0 || ny < 0 || nx >= W || ny >= H) break;
                    // across: the strongest like pixel near the line
                    let best = 0, bo = 0;
                    for (let o = -look; o <= look; o++) {
                        const v = at(nx - uy * o, ny + ux * o) * sign;
                        if (v > best || (v === best && Math.abs(o) < Math.abs(bo))) { best = v; bo = o; }
                    }
                    if (best > stepBar) {
                        const cx = nx - uy * bo, cy = ny + ux * bo;
                        // the direction follows a gentle bend
                        const dx = cx - x, dy = cy - y, l = Math.hypot(dx, dy) || 1;
                        let vx = ux * 0.75 + dx / l * 0.25, vy = uy * 0.75 + dy / l * 0.25;
                        const vl = Math.hypot(vx, vy);
                        ux = vx / vl; uy = vy / vl;
                        x = cx; y = cy;
                        miss = 0;
                        path.push([x, y, 1]);
                    } else {
                        if (++miss > gaps) break;
                        x = nx; y = ny;
                        path.push([x, y, 0]);
                    }
                }
                while (path.length && !path[path.length - 1][2]) path.pop();
                return path;
            };
            const fwd = half(dir0[0], dir0[1]), back = half(-dir0[0], -dir0[1]);
            const path = back.reverse().concat([[x0, y0, 1]], fwd);
            let len = 0;
            for (let k = 1; k < path.length; k++) len += Math.hypot(path[k][0] - path[k - 1][0], path[k][1] - path[k - 1][1]);
            // Marked as looked at, so it isn't traced again
            for (const [x, y] of path) {
                for (let dy = -look; dy <= look; dy++) for (let dx = -look; dx <= look; dx++) {
                    const ix = Math.round(x - 0.5) + dx, iy = Math.round(y - 0.5) + dy;
                    if (ix >= 0 && iy >= 0 && ix < W && iy < H) used[iy * W + ix] = 1;
                }
            }
            if (len < minLen) continue;
            // How wide (the like pixels either side of its middle), and a
            // ridge, not an edge: either side of it is as the ground is
            const widths = [], sides = [], mids = [];
            let mid = 0, sideA = 0, sideB = 0, m = 0, chroma = 0;
            for (let k = 1; k < path.length; k++) {
                if (!path[k][2]) continue;
                const [x, y] = path[k], [px, py] = path[k - 1];
                const l = Math.hypot(x - px, y - py) || 1, ux = (x - px) / l, uy = (y - py) / l;
                // out to where it's under 40% of its middle (or the threshold)
                const cut = Math.max(thr * 0.5, at(x, y) * sign * 0.4);
                let lo = 0, hi = 0;
                while (lo > -maxW * 1.5 && at(x + uy * (lo - 1), y - ux * (lo - 1)) * sign > cut) lo--;
                while (hi < maxW * 1.5 && at(x + uy * (hi + 1), y - ux * (hi + 1)) * sign > cut) hi++;
                widths.push(hi - lo + 1);
                const o = (hi - lo + 1) / 2 + 2.5;
                mid += at(x, y); sideA += at(x + uy * o, y - ux * o); sideB += at(x - uy * o, y + ux * o); m++;
                mids.push(at(x, y) * sign);
                {
                    const ix = Math.min(W - 1, Math.max(0, Math.round(x - 0.5))), iy = Math.min(H - 1, Math.max(0, Math.round(y - 0.5))), j = (iy * W + ix) * 4, dd = img.data;
                    chroma += Math.max(dd[j], dd[j + 1], dd[j + 2]) - Math.min(dd[j], dd[j + 1], dd[j + 2]);
                }
                // what's either side, a little way out: plain, for a scratch
                const q = o + 6;
                sides.push(plainAt(x + uy * q, y - ux * q) && plainAt(x - uy * q, y + ux * q) ? 1 : 0);
            }
            if (m < 3) continue;
            widths.sort((p, q) => p - q);
            const width = widths[Math.floor(widths.length * 0.75)];
            if (width > maxW) continue;
            mid /= m; sideA /= m; sideB /= m;
            if (mid * sign < thr) continue;
            if (sideA * sign < -0.35 * Math.abs(mid) || sideB * sign < -0.35 * Math.abs(mid)) continue;
            // Across smooth ground: along most of it, what's either side is
            // as plain as the film's grain (not leaves, gravel or letters;
            // it may cross an edge or two of the photo's own)
            if (sides.reduce((a, v) => a + v, 0) < sides.length * (0.7 - 0.2 * sens)) continue;
            // fairly straight end to end: a scratch or a crease may bend,
            // but doesn't wander (as a trace along grain or texture does)
            if (Math.hypot(path[path.length - 1][0] - path[0][0], path[path.length - 1][1] - path[0][1]) < len * 0.6) continue;
            const pts = this.simplify(path.map(([x, y]) => [x, y]), 0.75, this.LINE_POINTS);
            // and never turns a corner (a trace that ran from a wire onto a
            // sign's edge does): its heading, every 12 px or so, changes slowly
            const way = this.along(pts, 12), heads = [];
            for (let k = 1; k < way.length; k++) heads.push(Math.atan2(way[k][1] - way[k - 1][1], way[k][0] - way[k - 1][0]));
            let corner = false;
            for (let k = 2; k < heads.length; k++) {
                const t = Math.abs(Math.atan2(Math.sin(heads[k] - heads[k - 2]), Math.cos(heads[k] - heads[k - 2])));
                if (t > 0.8) { corner = true; break; }
            }
            if (corner) continue;
            // grey, as a scratch is (the film's dyes gone, or dirt in it): a
            // strongly coloured line is something's edge (a sign's border)
            if (chroma / m > 70) continue;
            // a short one is as strong along all of it (not two specks
            // joined across the grain between them)
            const ms = mids.slice().sort((p, q) => p - q);
            if (len < H * 0.15 && ms[Math.floor(ms.length * 0.2)] < 0.3 * ms[Math.floor(ms.length * 0.8)]) continue;
            found.push({ pts, half: width / 2 + 1, score: Math.abs(mid) * len, sign, len, mid: Math.abs(mid), mids });
        }
        // Wires and poles are the scene's, not the film's; and a line on a
        // face is the face's (lips, lids, a nose's shadow)
        const wires = this.wires(found, Y, W, H);
        const F = faces && W >= 64 && H >= 64 ? this.findFaces(img) : [];
        const inFace = (x, y) => F.some(f => {
            const c = Math.cos(f.ang), s2 = Math.sin(f.ang), dx = (x / W - f.x) * W / H, dy = y / H - f.y;
            const u = dx * c + dy * s2, v = -dx * s2 + dy * c;
            return (u / (f.rx * 1.15)) ** 2 + (v / (f.ry * 1.15)) ** 2 < 1;
        });
        for (const f of found) {
            const way = this.along(f.pts, 6);
            if (F.length && way.filter(([x, y]) => inFace(x, y)).length > way.length * 0.5) wires.add(f);
        }
        found.sort((p, q) => q.score - p.score);
        const out = [];
        for (const f of found) {
            if (out.length >= max) break;
            if (wires.has(f)) continue;
            const rr = Math.min(this.MAX_R, Math.max(this.MIN_R, f.half / H));
            const p = f.pts.flatMap(([x, y]) => [x / W, y / H]);
            // Mostly on a line already there (a stronger one, or one kept): left
            const onLine = (s2) => {
                if (s2.t !== 'line') return false;
                const q = s2.pts, R2 = s2.r * H + rr * H + 2;
                let on = 0, all = 0;
                for (const [x, y] of this.along(f.pts, 2)) {
                    all++;
                    for (let k = 0; k + 3 < q.length; k += 2) {
                        const ax = q[k] * W, ay = q[k + 1] * H, dx = q[k + 2] * W - ax, dy = q[k + 3] * H - ay, l2 = dx * dx + dy * dy || 1;
                        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2));
                        if (Math.hypot(x - ax - dx * t, y - ay - dy * t) <= R2) { on++; break; }
                    }
                }
                return on > all * 0.6;
            };
            if (keep.some(onLine) || out.some(onLine)) continue;
            out.push({ t: 'line', x: p[0], y: p[1], sx: p[0], sy: p[1], r: rr, f: 0.3, o: 1, d: 1, pts: p });
        }
        return out;
    },

    // Which of the lines found (from findScratches) are wires, a pole's
    // edge or another line of the scene's own, not a scratch: dark, on
    // plain bright ground (a sky), long and even, and one or more of:
    // sagging (a wire hangs down between its poles, a scratch never
    // bows the same way), alongside another like it (wires run in twos
    // and threes), reaching the frame's edge at both ends. → a Set
    wires(found, Y, W, H) {
        const out = new Set();
        const dark = found.filter(f => f.sign < 0 && f.len > Math.min(W, H) * 0.25);
        const angle = (f) => { const a = f.pts[0], b = f.pts[f.pts.length - 1]; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
        for (const f of dark) {
            const P = f.pts, a = P[0], b = P[P.length - 1];
            const cl = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
            // even: its contrast hardly changes along it (a scratch's does)
            const v = f.mids.slice().sort((p, q) => p - q);
            const even = v[Math.floor(v.length * 0.2)] > 0.5 * v[Math.floor(v.length * 0.8)];
            // on bright ground
            let bright = 0, m = 0;
            for (const [x, y] of this.along(P, 8)) {
                for (const side of [-6, 6]) {
                    const nx = -(b[1] - a[1]) / cl, ny = (b[0] - a[0]) / cl;
                    const ix = Math.round(x + nx * side), iy = Math.round(y + ny * side);
                    if (ix < 0 || iy < 0 || ix >= W || iy >= H) continue;
                    bright += Y[iy * W + ix]; m++;
                }
            }
            if (!m || bright / m < 0.35 || !even) continue;
            // sagging: its middle below the line between its ends, by a little
            let sag = 0;
            const horiz = Math.abs(b[0] - a[0]) > Math.abs(b[1] - a[1]) * 0.6;
            if (horiz) {
                const mp = P[P.length >> 1], t = (mp[0] - a[0]) / ((b[0] - a[0]) || 1);
                sag = (mp[1] - (a[1] + (b[1] - a[1]) * t)) / cl;
            }
            const sags = sag > 0.004 && sag < 0.2;
            const bows = sag < -0.004;
            const edge = (p) => p[0] < 6 || p[1] < 6 || p[0] > W - 7 || p[1] > H - 7;
            const ends = edge(a) || edge(b);
            const twin = dark.some(g => g !== f && Math.abs(Math.sin(angle(g) - angle(f))) < 0.12
                && Math.abs(this.nearLine(g.pts.flatMap(([x, y]) => [x / W, y / H]), P[P.length >> 1][0] / W, P[P.length >> 1][1] / H, W, H)) < Math.min(W, H) * 0.2);
            // (one traced across a pole, from one span to the next, bows
            // up: that counts against it only when it's alone)
            const points = (sags ? 1 : 0) + (twin ? 1 : 0) + (ends ? 1 : 0) - (bows && !twin && !ends ? 2 : 0);
            if (points >= 1 && horiz) out.add(f);
            else if (points >= 2) out.add(f);
        }
        return out;
    },

    // Points every `gap` pixels along a path ([[x, y], …])
    along(path, gap) {
        const out = [path[0]];
        for (let k = 1; k < path.length; k++) {
            const [ax, ay] = path[k - 1], [bx, by] = path[k], l = Math.hypot(bx - ax, by - ay);
            for (let q = gap; q <= l; q += gap) out.push([ax + (bx - ax) * q / l, ay + (by - ay) * q / l]);
        }
        return out;
    },

    // A path ([[x, y], …]) with the points it doesn't need taken out
    // (Douglas–Peucker, to within tol), at most `most` points
    simplify(path, tol, most) {
        if (path.length <= 2) return path.slice();
        let t = tol, out;
        do {
            const keepIt = new Uint8Array(path.length);
            keepIt[0] = keepIt[path.length - 1] = 1;
            const st = [[0, path.length - 1]];
            while (st.length) {
                const [a, b] = st.pop();
                const [ax, ay] = path[a], [bx, by] = path[b], dx = bx - ax, dy = by - ay, l = Math.hypot(dx, dy) || 1;
                let far = -1, fd = t;
                for (let k = a + 1; k < b; k++) {
                    const d = Math.abs((path[k][0] - ax) * dy - (path[k][1] - ay) * dx) / l;
                    if (d > fd) { fd = d; far = k; }
                }
                if (far >= 0) { keepIt[far] = 1; st.push([a, far], [far, b]); }
            }
            out = path.filter((p, k) => keepIt[k]);
            t *= 1.5;
        } while (out.length > most);
        return out;
    },

    // The healing field: (x, y, channel) → what to add to the source there.
    // Solved on a small grid over the spot's box: cells outside the circle
    // keep the difference measured there (averaged over the cell), cells
    // inside are relaxed until each is the mean of its neighbours (a soap
    // film stretched over the edge's values); read back bilinearly.
    membrane(dst, bx0, by0, S, sAt, b) {
        const w = dst.width, h = dst.height, D = dst.data;
        const R = b.R;
        // Cells: up to 40 across, at least a pixel each
        const span = 2 * R + 2;
        const G = Math.max(3, Math.min(40, Math.ceil(span)));
        const cell = span / G;
        const gx0 = b.cx - R - 1, gy0 = b.cy - R - 1;
        const N = G + 2; // a ring of fixed cells all round
        const val = [new Float32Array(N * N), new Float32Array(N * N), new Float32Array(N * N)];
        const fixed = new Uint8Array(N * N);
        const cnt = new Float32Array(N * N);
        // The difference, cell by cell, from pixels outside the circle
        // (and just inside its edge, where the feather starts mixing)
        const edge = Math.max(R - 1.5, R * 0.85);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const X = bx0 + x + 0.5, Y = by0 + y + 0.5;
                if (Math.hypot(X - b.cx, Y - b.cy) < edge) continue;
                const gi = Math.min(N - 1, Math.max(0, Math.floor((X - gx0) / cell) + 1));
                const gj = Math.min(N - 1, Math.max(0, Math.floor((Y - gy0) / cell) + 1));
                const k = gj * N + gi, i = (y * w + x) * 4, j = sAt(bx0 + x, by0 + y);
                for (let c = 0; c < 3; c++) val[c][k] += D[i + c] - S[j + c];
                cnt[k]++;
            }
        }
        let mean = [0, 0, 0], m = 0;
        for (let k = 0; k < N * N; k++) {
            if (!cnt[k]) continue;
            for (let c = 0; c < 3; c++) { val[c][k] /= cnt[k]; mean[c] += val[c][k]; }
            fixed[k] = 1;
            m++;
        }
        if (!m) return null;
        mean = mean.map(v => v / m);
        // Cells with no outside pixels, far from the edge: unknown
        for (let gj = 0; gj < N; gj++) {
            for (let gi = 0; gi < N; gi++) {
                const k = gj * N + gi;
                const cxp = gx0 + (gi - 0.5) * cell, cyp = gy0 + (gj - 0.5) * cell;
                const inside = Math.hypot(cxp - b.cx, cyp - b.cy) < edge;
                if (inside && fixed[k]) fixed[k] = 0;
                if (!fixed[k]) for (let c = 0; c < 3; c++) val[c][k] = mean[c];
            }
        }
        // The outermost ring of cells, if empty, takes its neighbour's
        for (let k = 0; k < N * N; k++) if (!fixed[k] && !cnt[k]) {
            const gi = k % N, gj = (k - gi) / N;
            if (gi === 0 || gj === 0 || gi === N - 1 || gj === N - 1) fixed[k] = 1;
        }
        // Relaxed (over-relaxed Gauss–Seidel)
        const iters = Math.min(400, 20 + G * 8);
        for (let it = 0; it < iters; it++) {
            for (let gj = 1; gj < N - 1; gj++) {
                for (let gi = 1; gi < N - 1; gi++) {
                    const k = gj * N + gi;
                    if (fixed[k]) continue;
                    for (let c = 0; c < 3; c++) {
                        const v = val[c];
                        const avg = (v[k - 1] + v[k + 1] + v[k - N] + v[k + N]) / 4;
                        v[k] += 1.85 * (avg - v[k]);
                    }
                }
            }
        }
        return (X, Y, c) => {
            const fx = (X - gx0) / cell + 0.5, fy = (Y - gy0) / cell + 0.5;
            const i0 = Math.min(N - 2, Math.max(0, Math.floor(fx))), j0 = Math.min(N - 2, Math.max(0, Math.floor(fy)));
            const tx = Math.min(1, Math.max(0, fx - i0)), ty = Math.min(1, Math.max(0, fy - j0));
            const v = val[c], k = j0 * N + i0;
            const top = v[k] + (v[k + 1] - v[k]) * tx, bot = v[k + N] + (v[k + N + 1] - v[k + N]) * tx;
            return top + (bot - top) * ty;
        };
    },

    // ---- Picking a source ----

    // Brightness of a whole picture (ImageData), 0–1
    luma(img) {
        const n = img.width * img.height, Y = new Float32Array(n), d = img.data;
        for (let i = 0; i < n; i++) Y[i] = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) / 255;
        return Y;
    },

    // Where to copy a spot at (x, y), radius r (photo units) from: the
    // place nearby whose surroundings look most like the spot's, never
    // overlapping it, inside the photo. Y: the photo's brightness at W × H.
    autoSource(Y, W, H, x, y, r, avoid = null) {
        const R = Math.max(1, r * H), cx = x * W, cy = y * H;
        const step = Math.max(1, R / 5);
        // The ring round the spot: what the source's ring should match
        const ring = [];
        for (let a = 0; a < 24; a++) {
            const t = a / 24 * Math.PI * 2;
            for (const k of [1.15, 1.45, 1.8]) ring.push([Math.cos(t) * R * k, Math.sin(t) * R * k]);
        }
        // And the inside, sparsely (a source that's itself a speck is no good)
        const inner = [];
        for (let yy = -R; yy <= R; yy += step) for (let xx = -R; xx <= R; xx += step) if (xx * xx + yy * yy <= R * R) inner.push([xx, yy]);
        const at = (px, py) => {
            const ix = Math.min(W - 1, Math.max(0, Math.round(px))), iy = Math.min(H - 1, Math.max(0, Math.round(py)));
            return Y[iy * W + ix];
        };
        const want = ring.map(([dx, dy]) => at(cx + dx, cy + dy));
        const wantMean = want.reduce((a, b) => a + b, 0) / want.length;
        let best = null;
        for (const dist of [2.3, 3, 4, 5.5]) {
            for (let a = 0; a < 16; a++) {
                const t = a / 16 * Math.PI * 2 + dist;
                const qx = cx + Math.cos(t) * R * dist, qy = cy + Math.sin(t) * R * dist;
                if (qx - R * 1.8 < 0 || qy - R * 1.8 < 0 || qx + R * 1.8 > W || qy + R * 1.8 > H) continue;
                if (avoid && avoid.some(s => Math.hypot(qx - s.x * W, qy - s.y * H) < (R + s.r * H) * 1.1)) continue;
                let e = 0;
                ring.forEach(([dx, dy], i) => { const d = at(qx + dx, qy + dy) - want[i]; e += d * d; });
                e /= ring.length;
                // Its inside should be as plain as its surroundings
                let v = 0;
                for (const [dx, dy] of inner) { const d = at(qx + dx, qy + dy) - wantMean; v += d * d; }
                v /= Math.max(1, inner.length);
                const score = e + 0.5 * v + 0.0004 * dist;
                if (!best || score < best.score) best = { score, sx: qx / W, sy: qy / H };
            }
        }
        if (best) return { sx: best.sx, sy: best.sy };
        // A spot at the very edge: straight in from it
        const ix = cx < W / 2 ? 1 : -1, iy = cy < H / 2 ? 1 : -1;
        return { sx: (cx + ix * R * 2.5) / W, sy: (cy + iy * R * 0.5) / H };
    },

    // The radius (photo heights) that covers the speck clicked at (x, y):
    // the pixels round there much darker or lighter than their
    // surroundings, joined to the one clicked (or near it); null if
    // there's no speck there, or it's bigger than `most`
    fitSpeck(Y, W, H, x, y, most) {
        const R = Math.max(2, Math.ceil(most * H * 1.5));
        const cx = Math.round(x * W - 0.5), cy = Math.round(y * H - 0.5);
        const x0 = Math.max(0, cx - R), y0 = Math.max(0, cy - R), x1 = Math.min(W - 1, cx + R), y1 = Math.min(H - 1, cy + R);
        if (x1 <= x0 || y1 <= y0) return null;
        // The surroundings: the median of a ring round the box's edge
        const ring = [];
        for (let i = x0; i <= x1; i++) ring.push(Y[y0 * W + i], Y[y1 * W + i]);
        for (let j = y0; j <= y1; j++) ring.push(Y[j * W + x0], Y[j * W + x1]);
        ring.sort((a, b) => a - b);
        const bg = ring[ring.length >> 1];
        const spread = Math.max(0.02, ring[Math.floor(ring.length * 0.9)] - ring[Math.floor(ring.length * 0.1)]);
        const thr = Math.max(0.06, spread * 1.2);
        const odd = (i, j) => Math.abs(Y[j * W + i] - bg) > thr;
        // The odd pixel nearest the click, within a few pixels
        let seed = null;
        for (let d = 0; d <= 3 && !seed; d++) {
            for (let j = cy - d; j <= cy + d && !seed; j++) for (let i = cx - d; i <= cx + d && !seed; i++) {
                if (i >= x0 && i <= x1 && j >= y0 && j <= y1 && odd(i, j)) seed = [i, j];
            }
        }
        if (!seed) return null;
        const seen = new Set([seed[1] * W + seed[0]]);
        const stack = [seed];
        let far = 0;
        while (stack.length) {
            const [i, j] = stack.pop();
            // Touching the box's edge: not a speck (or a big one)
            if (i <= x0 || j <= y0 || i >= x1 || j >= y1) return null;
            far = Math.max(far, Math.hypot(i + 0.5 - x * W, j + 0.5 - y * H));
            for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
                const ii = i + di, jj = j + dj, k = jj * W + ii;
                if (!seen.has(k) && odd(ii, jj)) { seen.add(k); stack.push([ii, jj]); }
            }
        }
        const r = (far + 1.5) * 1.25 / H;
        return r <= most ? r : null;
    },

    // ---- The dust finder ----

    // Box blurs, three passes (about a Gaussian), of a W × H field
    blur(src, W, H, r, passes = 3) {
        const a = new Float32Array(src), b = new Float32Array(src.length);
        const pass = (from, to, horiz) => {
            const len = horiz ? W : H, lines = horiz ? H : W;
            const k = 2 * r + 1;
            for (let l = 0; l < lines; l++) {
                const at = horiz ? (i) => l * W + i : (i) => i * W + l;
                let sum = 0;
                for (let i = -r; i <= r; i++) sum += from[at(Math.min(len - 1, Math.max(0, i)))];
                for (let i = 0; i < len; i++) {
                    to[at(i)] = sum / k;
                    sum += from[at(Math.min(len - 1, i + r + 1))] - from[at(Math.max(0, i - r))];
                }
            }
        };
        for (let i = 0; i < passes; i++) { pass(a, b, true); pass(b, a, false); }
        return a;
    },

    // How grainy each part of the picture is: the spread of D (detail, the
    // picture less what's round it) in tiles, robustly (the median of |D|,
    // so a speck in a tile doesn't count), each tile then the most of it
    // and its neighbours (an edge or texture raises its tile's bar). → a
    // function (x, y) → the spread there, as one standard deviation
    noiseMap(D, W, H, T = 32) {
        const TW = Math.ceil(W / T), TH = Math.ceil(H / T), BINS = 512, TOP = 0.25;
        const raw = new Float32Array(TW * TH), hist = new Uint32Array(BINS);
        for (let ty = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++) {
            hist.fill(0);
            let n = 0;
            for (let y = ty * T; y < Math.min(H, ty * T + T); y++) for (let x = tx * T; x < Math.min(W, tx * T + T); x++) {
                hist[Math.min(BINS - 1, Math.floor(Math.abs(D[y * W + x]) / TOP * BINS))]++;
                n++;
            }
            let k = 0, c = 0;
            while (k < BINS - 1 && c + hist[k] < n / 2) c += hist[k++];
            raw[ty * TW + tx] = (k + 0.5) / BINS * TOP * 1.4826;
        }
        const map = new Float32Array(TW * TH);
        for (let ty = 0; ty < TH; ty++) for (let tx = 0; tx < TW; tx++) {
            // its own, and a little of the busiest neighbour
            let m = 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                const x = tx + dx, y = ty + dy;
                if (x >= 0 && y >= 0 && x < TW && y < TH) m = Math.max(m, raw[y * TW + x]);
            }
            map[ty * TW + tx] = Math.max(raw[ty * TW + tx], m * 0.6);
        }
        const at = (x, y) => map[Math.min(TH - 1, (y / T) | 0) * TW + Math.min(TW - 1, (x / T) | 0)];
        // The film's own grain: about the same all over a frame, so the
        // quietest parts of it say what it is (texture only adds to it)
        const sorted = Array.from(raw).sort((a, b) => a - b);
        at.low = sorted[Math.floor(sorted.length * 0.2)] || 0;
        return at;
    },

    // Specks and hairs on a picture (ImageData of the whole photo, any
    // size): a heal spot on each speck, a line along each hair. sensitivity
    // 0–100; maxSize: the biggest speck looked for, in heights of the photo
    //
    // A speck is a small blob much darker or lighter than what's round it,
    // by more than the picture's own grain and texture there (noiseMap): the
    // picture is softened a little first, so film grain's clumps don't
    // stand out, and each blob is judged as a whole (its contrast against
    // the grain, for its size). A hair is a thin, curled mark on a smooth
    // part, standing out the same way, that isn't the edge of anything
    // (what's either side of it is alike).
    findDust(img, { sensitivity = 30, maxSize = 0.016, max = 100, keep = [], faces = true } = {}) {
        const W = img.width, H = img.height, n = W * H;
        const Y = this.luma(img);
        // What's round each pixel, a little bigger than the biggest speck
        const maxPx = Math.max(2, maxSize * H);
        const r = Math.max(2, Math.round(maxPx * 1.2));
        const B = this.blur(Y, W, H, r);
        // Softened a little (3 × 3): the grain's clumps evened out
        const S = this.blur(Y, W, H, 1, 1);
        const D = new Float32Array(n);
        for (let i = 0; i < n; i++) D[i] = S[i] - B[i];
        // The grain: what's left of the softened picture less a little
        // wider blur of it (fine, so the scene's own shapes hardly count)
        const S2 = this.blur(S, W, H, 2, 1), E = new Float32Array(n);
        for (let i = 0; i < n; i++) E[i] = S[i] - S2[i];
        // (as D sees it: the grain spreads 1.8 times as far there)
        const sigE = this.noiseMap(E, W, H), sigma = (x, y) => sigE(x, y) * 1.8, grain = sigE.low * 1.8;
        const sens = Math.min(100, Math.max(0, sensitivity)) / 100;
        // Measured on the dust kit (test/dust.test.js)
        const thr = 0.08 - 0.05 * sens;      // how much darker or lighter, at least
        const k = 7 - 3 * sens;              // and how many times the grain there
        const mark = new Uint8Array(n);
        for (let y = 0; y < H; y++) {
            for (let x = 0; x < W; x++) {
                const i = y * W + x, d = D[i];
                if (Math.abs(d) > Math.max(thr * 1.4, k * 0.5 * sigma(x, y))) mark[i] = d < 0 ? 1 : 2;
            }
        }
        // Joined into blobs
        const seen = new Uint8Array(n);
        const found = [];
        const stack = [];
        const pixels = [];
        const longest = maxPx * 6;
        for (let i0 = 0; i0 < n; i0++) {
            if (!mark[i0] || seen[i0]) continue;
            const kind = mark[i0];
            let area = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, minX = W, minY = H, maxX = 0, maxY = 0, sum = 0, peak = 0;
            pixels.length = 0;
            stack.push(i0);
            seen[i0] = 1;
            let tooBig = false;
            while (stack.length) {
                const i = stack.pop();
                const x = i % W, y = (i - x) / W;
                area++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
                if (x < minX) minX = x; if (x > maxX) maxX = x;
                if (y < minY) minY = y; if (y > maxY) maxY = y;
                const a = Math.abs(D[i]);
                sum += a;
                if (a > peak) peak = a;
                if (pixels.length < 4000) pixels.push(i);
                if (area > longest * longest) { tooBig = true; continue; }
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const xx = x + dx, yy = y + dy;
                        if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                        const j = yy * W + xx;
                        if (mark[j] === kind && !seen[j]) { seen[j] = 1; stack.push(j); }
                    }
                }
            }
            if (tooBig) continue;
            const bw = maxX - minX + 1, bh = maxY - minY + 1, big = Math.max(bw, bh);
            const cx = sx / area + 0.5, cy = sy / area + 0.5;
            const g = sigma(cx, cy);
            // As a whole, against the grain: its contrast summed over it is
            // what a blob of grain that size could hardly add up to
            const snr = sum / (Math.max(g, 0.004) * Math.sqrt(area));
            if (peak < thr || peak < k * g || snr < k * 1.6) continue;
            // How fast what's round it changes (a hair is only looked for
            // on a smooth part)
            const xl = Math.max(0, Math.round(cx - 0.5) - r), xr = Math.min(W - 1, Math.round(cx - 0.5) + r);
            const yt = Math.max(0, Math.round(cy - 0.5) - r), yb = Math.min(H - 1, Math.round(cy - 0.5) + r);
            const row = Math.min(H - 1, Math.round(cy - 0.5)) * W, col = Math.min(W - 1, Math.round(cx - 0.5));
            const grad = Math.max(Math.abs(B[row + xr] - B[row + xl]), Math.abs(B[yb * W + col] - B[yt * W + col]));
            if (!isFinite(grad)) continue;
            // Its shape: how much longer than wide (the spread's two ways)
            const vx = sxx / area - (sx / area) ** 2, vy = syy / area - (sy / area) ** 2, vxy = sxy / area - (sx / area) * (sy / area);
            const h1 = (vx + vy) / 2, h2 = Math.sqrt(((vx - vy) / 2) ** 2 + vxy * vxy);
            const thin = big > 4 && (h1 + h2) > 6 * Math.max(0.05, h1 - h2);
            if (thin) {
                // A hair: long and thin, on a smooth part (not an edge)
                if (big < maxPx * 1.2 || big > longest || grad > thr * 1.2 || g > thr * 0.6) continue;
                const hair = this.hairLine(pixels, W, H);
                if (!hair) continue;
                // alone on plain ground, as a speck is, and not carrying on
                // past its ends (a wire, a pole's edge, a letter's stroke)
                const P = hair.pts, contrast = sum / area;
                const lone = this.alone(D, mark, W, H, cx, cy, big / 2 + 2, big / 2 + 2 + Math.max(4, big * 0.4));
                if (lone.spread > Math.max(grain, 0.006) * (1.3 + 2 * sens * sens)) continue;
                const sgn = kind === 1 ? -1 : 1;
                let goes = false;
                for (const [i0, i1] of [[0, 2], [P.length - 2, P.length - 4]]) {
                    if (i1 < 0 || i1 >= P.length) continue;
                    const ex = P[i0] * W, ey = P[i0 + 1] * H, dx = ex - P[i1] * W, dy = ey - P[i1 + 1] * H, dl = Math.hypot(dx, dy) || 1;
                    let on = 0, all = 0;
                    for (let t = 3; t <= 3 + big * 0.6; t += 1.5) {
                        let best = 0;
                        for (let o = -1.5; o <= 1.5; o += 0.75) {
                            const x = Math.round(ex + dx / dl * t - dy / dl * o - 0.5), y = Math.round(ey + dy / dl * t + dx / dl * o - 0.5);
                            if (x >= 0 && y >= 0 && x < W && y < H) best = Math.max(best, D[y * W + x] * sgn);
                        }
                        all++;
                        if (best > contrast * 0.35) on++;
                    }
                    if (all && on > all * 0.6) goes = true;
                }
                if (goes) continue;
                found.push({ hair, score: sum * 2, sure: contrast / Math.max(lone.spread, grain, 0.004) });
                continue;
            }
            if (big > maxPx * 2 || area > maxPx * maxPx * 3) continue;   // a thing, not a speck
            // Darker (or lighter) than even the darkest (lightest) of what's
            // round it: dust. Next to an edge of the photo's own, what's
            // marked is only its darker side, as dark as the ring's dark part
            const ring = this.ringGap(S, W, H, cx, cy, Math.hypot(bw, bh) / 2 + 2, kind === 1 ? -1 : 1, pixels);
            if (ring < Math.max(thr * 0.8, k * 0.6 * g)) continue;
            // Alone on a smooth part: what's round it is as plain as the
            // grain (not leaves, gravel or grass), and nothing like it
            // carries on past it (a letter's strokes, a line, a logo)
            const R0 = Math.hypot(bw, bh) / 2 + 1.5;
            const lone = this.alone(D, mark, W, H, cx, cy, R0, R0 + Math.max(4, R0 * 1.5));
            // (against the film's grain, from its quietest parts: on leaves
            // or gravel the local measure would take texture for grain).
            // How plain it must be follows the Sensitivity: strict when low
            // (a strong speck's own halo widens it a little)
            const plain = Math.max(grain, 0.006) * (1.1 + 2 * sens * sens) + ring * 0.012;
            if (lone.spread > plain || lone.busy > 0.005 + 0.06 * sens || ring < 4 * lone.spread) continue;
            const rad = Math.max(1.2, Math.hypot(bw, bh) / 2 * 1.35 + 1);
            // how sure: its contrast against what's round it
            found.push({ x: cx / W, y: cy / H, r: rad / H, kind, score: sum * Math.sqrt(area), sure: ring / Math.max(lone.spread, g, 0.004) });
        }
        // The surest first (against what's round each), so a cap keeps the
        // best; nothing on a face (eyes, catchlights, freckles are its own)
        found.sort((a, b) => (b.sure || 0) - (a.sure || 0) || b.score - a.score);
        const F = faces && W >= 64 && H >= 64 ? this.findFaces(img) : [];
        const onFace = (x, y) => F.some(f => {
            const c = Math.cos(f.ang), s2 = Math.sin(f.ang), dx = (x - f.x) * W / H, dy = y - f.y;
            const u = dx * c + dy * s2, v = -dx * s2 + dy * c;
            return (u / (f.rx * 1.15)) ** 2 + (v / (f.ry * 1.15)) ** 2 < 1;
        });
        // Two specks alike, side by side and close: a face's nostrils or
        // eyes, even one too small to be found as a face; dust is rarely
        // so matched
        const specks = found.filter(f => !f.hair);
        for (const a of specks) for (const b of specks) {
            if (a === b || a.pair || b.pair || a.kind !== b.kind) continue;
            const dx = (b.x - a.x) * W, dy = (b.y - a.y) * H, d = Math.hypot(dx, dy), ra = a.r * H, rb = b.r * H;
            if (Math.max(ra, rb) > 1.3 * Math.min(ra, rb) || Math.abs(dy) > Math.abs(dx) * 0.2 || d > (ra + rb) * 2.5) continue;
            a.pair = b.pair = true;
        }
        const out = [];
        const avoid = keep.slice();
        const covered = (x, y, r) => avoid.some(s => s.t === 'line'
            ? s.pts && this.nearLine(s.pts, x, y, W, H) < (s.r + r) * H
            : Math.hypot((s.x - x) * W, (s.y - y) * H) < Math.max(s.r, r) * H);
        for (const f of found) {
            if (out.length >= max) break;
            if (f.hair) {
                const { pts, half } = f.hair;
                if (covered(pts[0], pts[1], half / H)) continue;
                if (onFace(pts[0], pts[1]) || onFace(pts[pts.length - 2], pts[pts.length - 1])) continue;
                const s = { t: 'line', x: pts[0], y: pts[1], sx: pts[0], sy: pts[1], r: Math.max(this.MIN_R, half / H), f: 0.3, o: 1, pts, d: 1 };
                out.push(s);
                avoid.push(s);
                continue;
            }
            // Already covered by a spot there
            if (covered(f.x, f.y, f.r) || onFace(f.x, f.y) || f.pair) continue;
            const r0 = Math.min(this.MAX_R, Math.max(this.MIN_R, f.r, 1.5 / H));
            const src = this.autoSource(Y, W, H, f.x, f.y, r0, avoid.concat(out).filter(s => s.t !== 'line'));
            const s = { t: 'heal', x: f.x, y: f.y, r: r0, sx: src.sx, sy: src.sy, f: 0.35, o: 1, d: 1 };
            out.push(s);
            avoid.push(s);
        }
        return out;
    },

    // How far a blob stands out from the ring round it (radius R): its
    // core (the strongest third of it) against the ring's own darkest fifth
    // for a dark one (sign -1), lightest for a light one (sign 1)
    ringGap(S, W, H, cx, cy, R, sign, pixels) {
        const core = pixels.map(i => S[i] * sign).sort((a, b) => b - a);
        const n = Math.max(1, Math.ceil(core.length / 3));
        let c = 0;
        for (let k = 0; k < n; k++) c += core[k];
        c /= n;
        const ring = [];
        for (const rr of [R, R + 1.5]) {
            const m = Math.max(16, Math.round(rr * 6));
            for (let k = 0; k < m; k++) {
                const a = k / m * Math.PI * 2, x = Math.round(cx - 0.5 + Math.cos(a) * rr), y = Math.round(cy - 0.5 + Math.sin(a) * rr);
                if (x < 0 || y < 0 || x >= W || y >= H) continue;
                ring.push(S[y * W + x] * sign);
            }
        }
        if (!ring.length) return 0;
        ring.sort((a, b) => b - a);
        const top = ring[Math.floor(ring.length * 0.2)];
        return c - top;
    },

    // The ring round a blob (from R0 to R1, px): how spread its detail is
    // (D, robustly: the middle half's width, as one standard deviation),
    // and how much of it is marked as standing out too (busy, 0–1)
    alone(D, mark, W, H, cx, cy, R0, R1) {
        const v = [];
        let busy = 0, all = 0;
        const x0 = Math.max(0, Math.floor(cx - R1)), x1 = Math.min(W - 1, Math.ceil(cx + R1));
        const y0 = Math.max(0, Math.floor(cy - R1)), y1 = Math.min(H - 1, Math.ceil(cy + R1));
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
            if (d < R0 || d > R1) continue;
            const i = y * W + x;
            v.push(D[i]);
            all++;
            if (mark[i]) busy++;
        }
        if (v.length < 8) return { spread: 1, busy: 1 };
        v.sort((a, b) => a - b);
        return { spread: (v[Math.floor(v.length * 0.75)] - v[Math.floor(v.length * 0.25)]) / 1.35, busy: busy / all };
    },

    // A hair's pixels → a line along it ({ pts in 0–1, half its width in
    // px }), or null: in order along its long way, a point every few pixels
    hairLine(pixels, W, H) {
        let mx = 0, my = 0;
        for (const i of pixels) { mx += i % W; my += (i / W) | 0; }
        mx /= pixels.length; my /= pixels.length;
        let sxx = 0, syy = 0, sxy = 0;
        for (const i of pixels) { const dx = i % W - mx, dy = ((i / W) | 0) - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
        const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy), ux = Math.cos(ang), uy = Math.sin(ang);
        // binned along it: the middle of each bin
        const along = pixels.map(i => { const x = i % W + 0.5, y = ((i / W) | 0) + 0.5; return [(x - mx) * ux + (y - my) * uy, x, y]; });
        along.sort((a, b) => a[0] - b[0]);
        const len = along[along.length - 1][0] - along[0][0];
        if (len < 4) return null;
        const step = 3, bins = [];
        for (const [t, x, y] of along) {
            const b = Math.floor((t - along[0][0]) / step);
            (bins[b] || (bins[b] = [])).push([x, y]);
        }
        const P = bins.filter(Boolean).map(b => [b.reduce((s, p) => s + p[0], 0) / b.length, b.reduce((s, p) => s + p[1], 0) / b.length]);
        if (P.length < 2) return null;
        // a curl folds back on itself: not a hair this can follow
        const width = pixels.length / Math.max(1, len);
        if (width > 4) return null;
        const pts = this.simplify(P, 0.6, this.LINE_POINTS).flatMap(([x, y]) => [x / W, y / H]);
        return { pts, half: width / 2 + 1.2 };
    },

    // ---- Faces ----

    // Faces on a picture (ImageData of the whole photo): [{ x, y, rx, ry,
    // ang, eyes: [{ x, y, r }] }], x, y across and down 0–1, sizes in
    // heights of the photo, ang the tilt (radians). The dust and scratch
    // finders leave them alone: eyes, catchlights, brows, nostrils, lips
    // and freckles are the face's own.
    //
    // Found by their eyes: on a smaller copy, skin (by its colour), and in
    // it small dark marks with skin all round; two alike side by side,
    // with skin between them (the nose's bridge) and under each (the
    // cheeks), and a mouth below (a darker or redder line) are a face, its
    // size from how far apart the eyes are. Faces seen from the side, or
    // with their eyes shut or hidden, aren't found.
    findFaces(img) {
        const cache = this._faces || (this._faces = new WeakMap());
        if (cache.has(img)) return cache.get(img);
        const W0 = img.width, H0 = img.height, d0 = img.data;
        const sc = Math.min(1, 640 / Math.max(W0, H0));
        const W = Math.max(1, Math.round(W0 * sc)), H = Math.max(1, Math.round(H0 * sc)), n = W * H;
        // Made smaller (each pixel the average of the ones it covers)
        const R = new Float32Array(n), G = new Float32Array(n), B = new Float32Array(n);
        for (let y = 0; y < H; y++) {
            const ya = Math.floor(y / sc), yb = Math.max(ya + 1, Math.min(H0, Math.floor((y + 1) / sc)));
            for (let x = 0; x < W; x++) {
                const xa = Math.floor(x / sc), xb = Math.max(xa + 1, Math.min(W0, Math.floor((x + 1) / sc)));
                let r = 0, g = 0, b = 0, m = 0;
                for (let yy = ya; yy < yb; yy++) for (let xx = xa; xx < xb; xx++) {
                    const k = (yy * W0 + xx) * 4;
                    r += d0[k]; g += d0[k + 1]; b += d0[k + 2]; m++;
                }
                const i = y * W + x;
                R[i] = r / m; G[i] = g / m; B[i] = b / m;
            }
        }
        // Skin: by its chroma (YCbCr), warmer than it is green or blue
        const Y = new Float32Array(n), Cr = new Float32Array(n), skin = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            const r = R[i], g = G[i], b = B[i];
            Y[i] = 0.299 * r + 0.587 * g + 0.114 * b;
            Cr[i] = 128 + 0.5 * r - 0.4187 * g - 0.0813 * b;
            const cb = 128 - 0.1687 * r - 0.3313 * g + 0.5 * b;
            skin[i] = Cr[i] >= 134 && Cr[i] <= 178 && cb >= 78 && cb <= 128 && r > g && r > b && Y[i] > 35 ? 1 : 0;
        }
        // The skin round each pixel: how much of it there is, and how light
        const rr = Math.max(3, Math.round(Math.min(W, H) / 80));
        const SK = this.blur(skin, W, H, rr, 2);
        const SY = new Float32Array(n);
        for (let i = 0; i < n; i++) SY[i] = skin[i] * Y[i];
        const SYb = this.blur(SY, W, H, rr, 2);
        // Dark marks in skin: much darker than the skin round them (a
        // little softened, so grain's clumps don't count)
        const Ys = this.blur(Y, W, H, 1, 1);
        const dark = new Uint8Array(n), skinY = new Float32Array(n);
        for (let i = 0; i < n; i++) {
            skinY[i] = SK[i] > 0.05 ? SYb[i] / SK[i] : 0;
            if (skin[i] || SK[i] < 0.3) continue;
            if (Ys[i] < skinY[i] * 0.62) dark[i] = 1;
        }
        const skinAt = (x, y) => { const ix = Math.round(x), iy = Math.round(y); return ix < 0 || iy < 0 || ix >= W || iy >= H ? 0 : skin[iy * W + ix]; };
        // How much of a box (centre, half sizes) is skin
        const skinIn = (cx, cy, hx, hy) => {
            let s = 0, m = 0;
            const st = Math.max(1, Math.min(hx, hy) / 4);
            for (let y = cy - hy; y <= cy + hy; y += st) for (let x = cx - hx; x <= cx + hx; x += st) { s += skinAt(x, y); m++; }
            return m ? s / m : 0;
        };
        // Joined into marks
        const seen = new Uint8Array(n), marks = [], stack = [];
        for (let i0 = 0; i0 < n; i0++) {
            if (!dark[i0] || seen[i0]) continue;
            let area = 0, sx = 0, sy = 0, x0 = W, y0 = H, x1 = 0, y1 = 0, sumY = 0, deep = 1;
            stack.push(i0); seen[i0] = 1;
            while (stack.length) {
                const i = stack.pop(), x = i % W, y = (i - x) / W;
                area++; sx += x; sy += y; sumY += Y[i];
                deep = Math.min(deep, Ys[i] / Math.max(1, skinY[i]));
                if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
                for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx, yy = y + dy;
                    if (xx < 0 || yy < 0 || xx >= W || yy >= H) continue;
                    const j = yy * W + xx;
                    if (dark[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
                }
            }
            const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
            // (an eye's dark is its iris and pupil, much darker than skin)
            if (area < 2 || bw > W / 4 || bh > H / 4 || bh > bw * 1.6 || deep > 0.45) continue;
            const cx = sx / area + 0.5, cy = sy / area + 0.5;
            // skin all round it
            const m = Math.max(2, Math.max(bw, bh) * 0.6);
            let ring = 0, rn = 0;
            for (let a = 0; a < 24; a++) {
                const t = a / 24 * Math.PI * 2;
                ring += skinAt(cx + Math.cos(t) * (bw / 2 + m), cy + Math.sin(t) * (bh / 2 + m)); rn++;
            }
            if (ring / rn < 0.55) continue;
            marks.push({ x: cx, y: cy, w: bw, h: bh, area, dark: sumY / area });
        }
        if (marks.length > 400) marks.length = 400;
        this._dbg = { marks, W, H, skin };
        // Pairs of them: eyes
        const cands = [];
        for (let a = 0; a < marks.length; a++) for (let b = 0; b < marks.length; b++) {
            const A = marks[a], Bm = marks[b];
            if (Bm.x <= A.x) continue;
            const dx = Bm.x - A.x, dy = Bm.y - A.y, d = Math.hypot(dx, dy);
            if (Math.abs(dy) > dx * 0.36 || d < 9) continue;
            const size = Math.max(A.w, Bm.w, 2);
            if (d < size * 1.5 || d > size * 10 + 8) continue;
            if (Math.max(A.area, Bm.area) > 3.5 * Math.min(A.area, Bm.area)) continue;
            const sa = Math.max(A.w, A.h), sb = Math.max(Bm.w, Bm.h);
            if (Math.max(sa, sb) > 1.8 * Math.min(sa, sb)) continue;
            if (Math.abs(A.y - Bm.y) > Math.max(A.h, Bm.h) * 1.5 + d * 0.15) continue;
            const ux = dx / d, uy = dy / d, px = -uy, py = ux;   // across, and down the face
            const mx = (A.x + Bm.x) / 2, my = (A.y + Bm.y) / 2;
            // the nose's bridge, between them; the cheeks, under each
            if (skinIn(mx, my, d * 0.1, d * 0.1) < 0.6) continue;
            let cheeks = 0;
            for (const E of [A, Bm]) cheeks += skinIn(E.x + px * d * 0.5, E.y + py * d * 0.5, d * 0.12, d * 0.08);
            if (cheeks < 1.3) continue;
            // each with its whites beside it: lighter than the skin round
            // it, one side or the other (a speck of dust has none),
            const whites = (E) => {
                const sy = skinY[Math.round(E.y) * W + Math.round(E.x)];
                const best = [0, 0];
                for (const side of [0, 1]) for (let o = E.w / 2; o <= E.w / 2 + Math.max(2, d * 0.22); o += 0.5) {
                    for (let v = -Math.max(1, E.h / 3); v <= Math.max(1, E.h / 3); v += 0.5) {
                        const x = Math.round(E.x + ux * o * (side * 2 - 1) + px * v), y = Math.round(E.y + uy * o * (side * 2 - 1) + py * v);
                        if (x >= 0 && y >= 0 && x < W && y < H) best[side] = Math.max(best[side], Ys[y * W + x] / Math.max(1, sy));
                    }
                }
                // the lighter side, and the other (an eye's whites are
                // most often both sides of it)
                return [Math.max(...best), Math.min(...best)];
            };
            // (alike in both: the same light falls on them)
            const [wa, wa2] = whites(A), [wb, wb2] = whites(Bm);
            if (Math.min(wa, wb) < 1.2 || Math.max(wa, wb) > Math.min(wa, wb) * 1.3) continue;
            // nothing like another pair of eyes under them, whites and all
            // (these would be brows, or hair over a forehead)
            const under = (side) => marks.some(M => {
                if (M === A || M === Bm) return false;
                const ox = (M.x - mx) * ux + (M.y - my) * uy, oy = (M.x - mx) * px + (M.y - my) * py;
                return oy > d * 0.2 && oy < d * 1.4 && ox * side > d * 0.25 && ox * side < d * 0.8 && whites(M)[0] >= 1.15;
            });
            if (under(-1) && under(1)) continue;
            // the face: its size from the eyes
            const rx = d * 1.32, ry = rx * 1.27;
            const cx = mx + px * ry * 0.12, cy = my + py * ry * 0.12;
            // mostly skin
            let sk = 0, sm = 0;
            for (let k = 0; k < 120; k++) {
                const t = k / 120 * Math.PI * 2, rad = 0.25 + 0.6 * ((k * 7) % 11) / 10;
                const u = Math.cos(t) * rx * rad, v = Math.sin(t) * ry * rad;
                sk += skinAt(cx + u * ux + v * px, cy + u * uy + v * py); sm++;
            }
            if (sk / sm < 0.5) continue;
            // a mouth: under the eyes, a line darker or redder than the skin by it
            const mouth = [], cheek = [];
            for (let t = 0.85; t <= 1.45; t += 0.05) {
                let yv = 0, cr = 0, m = 0;
                for (let o = -0.3; o <= 0.3; o += 0.05) {
                    const x = Math.round(mx + px * d * t + ux * d * o), y = Math.round(my + py * d * t + uy * d * o);
                    if (x < 0 || y < 0 || x >= W || y >= H) continue;
                    yv += Y[y * W + x]; cr += Cr[y * W + x]; m++;
                }
                if (m) mouth.push([yv / m, cr / m]);
            }
            for (const E of [A, Bm]) {
                const x = Math.round(E.x + px * d * 0.6), y = Math.round(E.y + py * d * 0.6);
                if (x >= 0 && y >= 0 && x < W && y < H) cheek.push([Y[y * W + x], Cr[y * W + x]]);
            }
            if (mouth.length < 5 || !cheek.length) continue;
            const cy0 = cheek.reduce((s, c) => s + c[0], 0) / cheek.length, cc0 = cheek.reduce((s, c) => s + c[1], 0) / cheek.length;
            const darker = Math.max(...mouth.map(m => (cy0 - m[0]) / Math.max(20, cy0)));
            const redder = Math.max(...mouth.map(m => m[1] - cc0));
            if (darker < 0.12 && redder < 6) continue;
            // the eyes darker than the mouth's line (dust on skin is plain dark; eyes have more to them)
            const score = 2 * Math.min(1.5, wa2, wb2) + (sk / sm) + cheeks / 2 + Math.min(1, darker * 3) + Math.min(1, redder / 12);
            cands.push({ cx, cy, rx, ry, ang: Math.atan2(uy, ux), d, eyes: [A, Bm], score });
        }
        // The likeliest first; none in another's
        cands.sort((p, q) => q.score - p.score);
        const faces = [];
        const inside = (f, x, y) => {
            const c = Math.cos(f.ang), s2 = Math.sin(f.ang), u = (x - f.cx) * c + (y - f.cy) * s2, v = -(x - f.cx) * s2 + (y - f.cy) * c;
            return (u / f.rx) ** 2 + (v / f.ry) ** 2 < 1.1;
        };
        for (const f of cands) {
            if (faces.some(g => inside(g, f.cx, f.cy) || f.eyes.some(e => inside(g, e.x, e.y)) || inside(f, g.cx, g.cy))) continue;
            faces.push(f);
            if (faces.length >= 40) break;
        }
        const out = faces.map(f => ({
            x: f.cx / W, y: f.cy / H, rx: f.rx / H, ry: f.ry / H, ang: f.ang,
            eyes: f.eyes.map(e => ({ x: e.x / W, y: e.y / H, r: Math.max(e.w, e.h) / 2 / H }))
        }));
        cache.set(img, out);
        return out;
    },

    // How far (x, y) (0–1) is from a line's points (0–1), in px
    nearLine(pts, x, y, W, H) {
        let d = Infinity;
        for (let k = 0; k + 3 < pts.length; k += 2) {
            const ax = pts[k] * W, ay = pts[k + 1] * H, bx = pts[k + 2] * W, by = pts[k + 3] * H;
            const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1;
            const t = Math.max(0, Math.min(1, ((x * W - ax) * dx + (y * H - ay) * dy) / l2));
            d = Math.min(d, Math.hypot(x * W - ax - dx * t, y * H - ay - dy * t));
        }
        return d;
    }
};
