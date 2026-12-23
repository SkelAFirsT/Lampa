/* Тестове джерело: вільні фільми Blender Foundation (CC BY) для перевірки плеєра */
(function () {
    'use strict';

    if (window.my_demo_started) return;
    window.my_demo_started = true;

    var FILMS = [
        { title: 'Big Buck Bunny', url: 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8' },
        { title: 'Tears of Steel', url: 'https://demo.unified-streaming.com/k8s/features/stable/video/tears-of-steel/tears-of-steel.ism/.m3u8' }
    ];

    // список якостей із головного HLS-плейлиста, від найменшої до найбільшої
    function variants(text, base) {
        // якщо звук окремою доріжкою, пряме посилання на якість буде німим: лишаємо тільки «Авто»
        if (/#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/.test(text)) return [];

        var lines = text.split(/\r?\n/), found = {};

        for (var i = 0; i < lines.length; i++) {
            var m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(lines[i]);
            var next = (lines[i + 1] || '').trim();
            if (m && next && next.charAt(0) !== '#') found[m[1]] = new URL(next, base).href;
        }

        return Object.keys(found).sort(function (a, b) { return a - b; }).map(function (h) {
            return { title: h + 'p', url: found[h] };
        });
    }

    function play(film, url) {
        // той самий ключ для всіх якостей, щоб таймкод був спільний
        var timeline = Lampa.Timeline.view(Lampa.Utils.hash('my_demo ' + film.title));
        var item = { title: film.title, url: url, timeline: timeline };

        Lampa.Player.play(item);
        Lampa.Player.playlist([item]);
    }

    function select(title, items, onSelect) {
        var back = Lampa.Controller.enabled().name;

        Lampa.Select.show({
            title: title,
            items: items,
            onSelect: function (item) {
                Lampa.Controller.toggle(back);
                onSelect(item);
            },
            onBack: function () {
                Lampa.Controller.toggle(back);
            }
        });
    }

    function chooseQuality(film) {
        var xhr = new XMLHttpRequest();

        function show(list) {
            var items = [{ title: 'Авто', url: film.url }];
            if (list.length) items.push({ title: 'Найкраща', url: list[list.length - 1].url });
            select('Якість', items.concat(list), function (q) { play(film, q.url); });
        }

        xhr.open('GET', film.url, true);
        xhr.timeout = 15000;
        xhr.onload = function () {
            if (xhr.status !== 200) return Lampa.Noty.show('Відео недоступне: ' + xhr.status);
            show(variants(xhr.responseText, film.url));
        };
        xhr.onerror = xhr.ontimeout = function () { show([]); };
        xhr.send();
    }

    function start() {
        var icon = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>';

        Lampa.Menu.addButton(icon, 'Вільні фільми', function () {
            select('Вільні фільми', FILMS, chooseQuality);
        });
    }

    if (window.appready) start();
    else Lampa.Listener.follow('app', function (e) {
        if (e.type === 'ready') start();
    });
})();
