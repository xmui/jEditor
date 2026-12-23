// Writing AVIF, JPEG XL, WebP, JPEG, PNG and TIFF (Convert, Export, Save
// edits), and reading JPEG XL, HEIC and TIFF where the engine can't: a few
// codec-worker.js workers, each doing one picture at a time.
//
//   Codec.ready()               whether the codecs load here (not in the
//                               single-file standalone.html, opened from disk)
//   Codec.encode(blob, format, quality, { crop, preview })
//                               → { bytes, w, h, rgb, preview }
//   Codec.showable(blob)        a JPEG XL, HEIC or TIFF as something the
//                               engine shows (itself when it can, else a PNG)
//   Codec.thumbnail(blob, w)    one of those as a grid thumbnail, w wide
//                               (a JPEG, or a PNG with alpha) → Blob
//   Codec.ofCanvas(canvas, type, quality)
//                               canvas.toBlob, off the page: the same bytes

const Codec = {
    // exts: what files of it are called (the first, when one's written);
    // lossless: no quality to choose
    FORMATS: {
        avif: { label: 'AVIF', exts: ['avif'], type: 'image/avif', quality: 60 },
        jxl: { label: 'JPEG XL', exts: ['jxl'], type: 'image/jxl', quality: 85 },
        webp: { label: 'WebP', exts: ['webp'], type: 'image/webp', quality: 80 },
        jpeg: { label: 'JPEG', exts: ['jpg', 'jpeg'], type: 'image/jpeg', quality: 90 },
        png: { label: 'PNG', exts: ['png'], type: 'image/png', lossless: true },
        tiff: { label: 'TIFF', exts: ['tif', 'tiff'], type: 'image/tiff', lossless: true }
    },

    // The format a file is, by its name, or null
    formatOf(name) {
        const ext = (/\.([^.]+)$/.exec(name || '') || [])[1];
        if (!ext) return null;
        return Object.keys(this.FORMATS).find(k => this.FORMATS[k].exts.includes(ext.toLowerCase())) || null;
    },

    ext(format) {
        return this.FORMATS[format].exts[0];
    },
    workers: [],
    queue: [],
    jobs: new Map(),
    nextId: 1,

    // As many as there are cores to spare, up to six
    size() {
        return Math.max(1, Math.min(6, (navigator.hardwareConcurrency || 4) - 1));
    },

    spawn() {
        const w = new Worker('codec-worker.js', { type: 'module' });
        w.busy = null;
        w.onmessage = (e) => this.settle(w, e.data);
        w.onerror = (e) => {
            e.preventDefault();
            const job = w.busy;
            w.busy = null;
            this.workers = this.workers.filter(x => x !== w);
            w.terminate();
            if (job) job.reject(new Error(e.message || 'the codec stopped'));
            this.pump();
        };
        this.workers.push(w);
        return w;
    },

    settle(w, data) {
        const job = w.busy;
        w.busy = null;
        if (job && job.id === data.id) {
            if (data.error) job.reject(new Error(data.error));
            else job.resolve(data);
        }
        this.pump();
        this.idleSoon();
    },

    // A minute with nothing to do: the workers go, and their codecs' memory
    // with them (they start again when wanted)
    idleSoon() {
        clearTimeout(this._idle);
        this._idle = setTimeout(() => { if (!this.queue.length && !this.workers.some(w => w.busy)) this.stop(); }, 60000);
    },

    stop() {
        clearTimeout(this._idle);
        for (const w of this.workers) {
            if (w.busy) w.busy.reject(new Error('stopped'));
            w.terminate();
        }
        this.workers = [];
    },

    pump() {
        while (this.queue.length) {
            let w = this.workers.find(x => !x.busy);
            if (!w && this.workers.length < this.size()) {
                try { w = this.spawn(); } catch (e) {
                    this.queue.splice(0).forEach(j => j.reject(e));
                    return;
                }
            }
            if (!w) return;
            const job = this.queue.shift();
            w.busy = job;
            w.postMessage({ id: job.id, ...job.msg }, job.move);
        }
    },

    // move: what's handed over to the worker, not copied
    run(msg, move = []) {
        return new Promise((resolve, reject) => {
            this.queue.push({ id: this.nextId++, msg, move, resolve, reject });
            this.pump();
        });
    },

    // Once: can a worker load the codecs here?
    ready() {
        if (!this._ready) {
            this._ready = (async () => {
                if (location.protocol === 'file:' || typeof Worker === 'undefined') return false;
                try {
                    await Promise.race([this.run({ op: 'ping', name: 'avif_enc' }), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 20000))]);
                    return true;
                } catch (e) {
                    console.warn('The AVIF and JPEG XL codecs are unavailable:', e.message);
                    return false;
                }
            })();
        }
        return this._ready;
    },

    // A canvas as a JPEG, PNG or WebP: what canvas.toBlob gives, byte for
    // byte, but the page isn't held up meanwhile and two can go at once.
    // toBlob itself where a worker can't, or when anything goes wrong
    async ofCanvas(canvas, type, quality) {
        const here = () => new Promise(r => canvas.toBlob(r, type, quality));
        if (!(await this.canvasReady())) return here();
        try {
            const bmp = await createImageBitmap(canvas);
            const { blob } = await this.run({ op: 'canvas', bmp, type, quality }, [bmp]);
            if (blob && blob.type === type) return blob;
        } catch (e) {
            console.warn('Encoding off the page failed, doing it here:', e.message);
        }
        return here();
    },

    // Once: does a worker start here, and can it write a canvas?
    canvasReady() {
        if (!this._canvasReady) {
            this._canvasReady = (async () => {
                if (location.protocol === 'file:' || typeof Worker === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;
                const c = document.createElement('canvas');
                c.width = c.height = 1;
                c.getContext('2d');
                try {
                    const bmp = await createImageBitmap(c);
                    const r = await Promise.race([this.run({ op: 'canvas', bmp, type: 'image/png' }, [bmp]), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 10000))]);
                    return !!r.blob;
                } catch (e) {
                    console.warn('Pictures are encoded on the page:', e.message);
                    return false;
                }
            })();
        }
        return this._canvasReady;
    },

    async encode(blob, format, quality, { crop = null, preview = false } = {}) {
        return this.run({ op: 'encode', file: blob, format, quality, crop, preview });
    },

    // Can the engine show JPEG XL itself? (Chromium can't yet: 141 can't,
    // even with its flag.) A tiny 1 × 1 JPEG XL, decoded once
    engineJxl() {
        if (this._engineJxl === undefined) {
            const b64 = '/woAELATAEiAKAD4AFUPAACoUBll3ODlXM+XHzospm1cZ2irbQsAAADgAfwrSRQZxyapDpnAIUksAhsXwwDGMMBTMseM00CQK0kA';
            this._engineJxl = createImageBitmap(new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: 'image/jxl' }))
                .then(b => { b.close(); return true; }, () => false);
        }
        return this._engineJxl;
    },

    // A JPEG XL, HEIC or TIFF file as something createImageBitmap and <img> take.
    // The last few are kept, so going back and forth doesn't decode again
    _shown: [],
    async showable(file) {
        if (this.isJxl(file.name || '') && await this.engineJxl()) return file;
        const key = `${file.name}|${file.size}|${file.lastModified}`;
        const hit = this._shown.find(x => x.key === key);
        if (hit) return hit.png;
        const { png } = await this.run({ op: 'decode', file });
        this._shown.unshift({ key, png });
        this._shown.length = Math.min(this._shown.length, 4);
        return png;
    },

    // Straight to thumbnail size in the worker: a full-size PNG made only to
    // be read again cost ~1 s a 12 MP HEIC, and pushed the photo being
    // looked at out of the few kept above
    async thumbnail(file, width, alpha = false) {
        if (this.isJxl(file.name || '') && await this.engineJxl()) return null;
        return (await this.run({ op: 'thumb', file, width, alpha })).blob;
    },

    isJxl(name) {
        return /\.jxl$/i.test(name);
    },

    // A file the engine can't show (JPEG XL, HEIC, TIFF): decoded by the codecs
    decoded(name) {
        return /\.(jxl|tiff?|heic|heif|hif)$/i.test(name || '');
    },

    // A HEIC or HEIF (iPhones; Sony's .hif). Never written: nothing here
    // writes HEIC, so like a RAW its turns, crops and adjustments are kept
    // as an edit, and Write edits to file and Export write JPEG copies
    isHeif(name) {
        return /\.(heic|heif|hif)$/i.test(name || '');
    },

    // 'avif', 'jxl' or 'tiff' for a file only the codecs write, else null
    of(name) {
        const f = this.formatOf(name);
        return f === 'avif' || f === 'jxl' || f === 'tiff' ? f : null;
    },

    // A picture as a file of this format, with this EXIF (meta.js: made
    // true for its upright pixels) → Blob
    async file(blob, format, quality, tiff = null) {
        const r = await this.encode(blob, format, quality);
        return new Blob([this.withExif(r.bytes, format, tiff, r.w, r.h)], { type: this.FORMATS[format].type });
    },

    withExif(bytes, format, tiff, w, h) {
        const t = tiff && ImageMeta.tiffForUpright(tiff, w, h);
        if (!t) return bytes;
        if (format === 'webp') return ImageMeta.withExifWebp(bytes, t, w, h);
        if (format === 'avif') return ImageMeta.withExifAvif(bytes, t);
        if (format === 'jxl') return ImageMeta.withExifJxl(bytes, t);
        if (format === 'jpeg') return ImageMeta.withExifJpeg(bytes, t);
        if (format === 'png') return ImageMeta.withExifPng(bytes, t);
        if (format === 'tiff') return ImageMeta.withExifTiff(bytes, t);
        return bytes;
    }
};
