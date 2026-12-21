// mini.html: tells the jEditor page that opened it that it's there
// (devdock.js: miniReady), which moves the panel into it. Opened any other way, it closes.
(function () {
    const ready = () => {
        try {
            if (window.opener && window.opener.DevDock) return window.opener.DevDock.miniReady(window);
        } catch (e) { /* not jEditor's */ }
        window.close();
    };
    if (document.readyState === 'complete') ready();
    else addEventListener('load', ready, { once: true });
})();
