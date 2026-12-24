// Стара адреса: підключає family-media.js. Краще замініть посилання в Lampa.
(function () {
    var script = document.createElement('script');
    script.src = document.currentScript.src.replace('base.js', 'family-media.js');
    document.head.appendChild(script);
})();
