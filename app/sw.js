importScripts('./version.js');

const CACHE_NAME = 'jeditor-v' + APP_VERSION;
const ASSETS = [
    './',
    './index.html',
    './style.css',
    './script.js',
    './tips.js',
    './ui.js',
    './guide.js',
    './tour.js',
    './highlights.js',
    './whatsnew/adjust-dark.webp',
    './whatsnew/adjust-light.webp',
    './whatsnew/fan-adjust-dark.webp',
    './whatsnew/fan-adjust-light.webp',
    './whatsnew/fan-paint-dark.webp',
    './whatsnew/fan-paint-light.webp',
    './whatsnew/fan-photos-dark.webp',
    './whatsnew/fan-photos-light.webp',
    './whatsnew/old.webp',
    './whatsnew/paint-dark.webp',
    './whatsnew/paint-light.webp',
    './whatsnew/photos-dark.webp',
    './whatsnew/photos-light.webp',
    './whatsnew/save-dark.webp',
    './whatsnew/save-light.webp',
    './whatsnew/burn-dark.webp',
    './whatsnew/burn-light.webp',
    './whatsnew/drag-dark.webp',
    './whatsnew/drag-light.webp',
    './whatsnew/drive-dark.webp',
    './whatsnew/drive-light.webp',
    './whatsnew/projects-dark.webp',
    './whatsnew/projects-light.webp',
    './whatsnew/viewer-dark.webp',
    './whatsnew/viewer-light.webp',
    './fit.js',
    './tokens.css',
    './version.js',
    './changelog.js',
    './meta.js',
    './meta-fields.js',
    './meta-editor.js',
    './codec.js',
    './codec-worker.js',
    './tiff-codec.js',
    './codecs/avif_enc.js',
    './codecs/avif_enc.wasm',
    './codecs/jxl_enc.js',
    './codecs/jxl_enc.wasm',
    './codecs/jxl_dec.js',
    './codecs/jxl_dec.wasm',
    './codecs/heif_dec.js',
    './host.js',
    './wheel.js',
    './experiments.js',
    './start.js',
    './folder-move.js',
    './reset.js',
    './sort-keys.js',
    './open-card.js',
    './palette.js',
    './first-open.js',
    './picked.js',
    './permissions.js',
    './motion.js',
    './folder-cache.js',
    './photo-find.js',
    './upright-model.js',
    './upright.js',
    './crop-auto.js',
    './crop-boxes.js',
    './crop.js',
    './crop-log.js',
    './raw.js',
    './retouch.js',
    './select.js',
    './develop.js',
    './adjust.js',
    './adjust-masks.js',
    './adjust-spots.js',
    './adjust-sync.js',
    './paint.js',
    './paint-heal.js',
    './paint-editor.js',
    './dupes.js',
    './rename.js',
    './folders.js',
    './flags.js',
    './edits.js',
    './unsaved.js',
    './history.js',
    './notes.js',
    './watch.js',
    './recents.js',
    './import.js',
    './blank.js',
    './modes.js',
    './themes.js',
    './disc.js',
    './export.js',
    './export-drives.js',
    './convert.js',
    './icon.png',
    './icon-192.png',
    './icon-maskable-512.png',
    './manifest.json'
];

self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS))
    );
    self.skipWaiting();
});

self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then((keys) => {
            return Promise.all(
                keys.map((key) => {
                    if (key !== CACHE_NAME) return caches.delete(key);
                })
            );
        })
    );
});

self.addEventListener('fetch', (e) => {
    e.respondWith(
        fetch(e.request).catch(() => caches.match(e.request))
    );
});
