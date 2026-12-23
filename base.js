/*
 * Моя база для Lampa. Версія 0.3
 *
 * Файл складається з двох незалежних частин:
 *   1. СИНХРОНІЗАЦІЯ таймкодів між пристроями (потрібен свій сервер, див. README.md)
 *   2. МОЇ ВІДЕО: кнопка в картці фільму чи серіалу, відео беруться з films.json
 */

/* ===================== 1. СИНХРОНІЗАЦІЯ ===================== */
(function () {
    'use strict';

    if (window.my_sync_started) return;
    window.my_sync_started = true;

    var DELAY = 60000;          // як часто відправляти під час перегляду
    var queue = {};             // hash -> запис, який ще не відправлено
    var known = {};             // hash -> updated, який уже є на сервері
    var timer = null;
    var busy = false;

    function setting(name) {
        return String(Lampa.Storage.get(name, '') || '').trim();
    }

    function ready() {
        return setting('my_sync_url') && setting('my_sync_key');
    }

    // окремий прогрес для кожної людини: однакова назва профілю = спільні таймкоди
    function profile() {
        return setting('my_sync_profile') || 'main';
    }

    // пояснення помилки звичайними словами
    function reason(code) {
        if (code === 401) return 'неправильний ключ';
        if (code === 404) return 'неправильна адреса сервера';
        if (code === 'network') return 'сервер не відповідає (перевірте адресу та інтернет)';
        if (code === 'json') return 'за цією адресою не наш сервер';
        return 'помилка сервера ' + code;
    }

    function request(method, path, body, done, fail) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, setting('my_sync_url').replace(/\/+$/, '') + path + '?profile=' + encodeURIComponent(profile()), true);
        xhr.timeout = 15000;
        xhr.setRequestHeader('Authorization', 'Bearer ' + setting('my_sync_key'));
        if (body) xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            var data;
            if (xhr.status !== 200) return fail(xhr.status);
            try { data = JSON.parse(xhr.responseText); } catch (e) { return fail('json'); }
            done(data);
        };
        xhr.onerror = xhr.ontimeout = function () { fail('network'); };
        xhr.send(body ? JSON.stringify(body) : null);
    }

    function remember(hash, road) {
        if (!road || typeof road !== 'object' || !road.updated) return;
        if (known[hash] >= road.updated) return;

        var item = { hash: String(hash) };
        ['percent', 'time', 'duration', 'updated', 'card', 'season', 'episode'].forEach(function (k) {
            if (typeof road[k] !== 'undefined') item[k] = road[k];
        });
        queue[hash] = item;
    }

    function schedule() {
        if (!timer) timer = setTimeout(push, DELAY);
    }

    function push(after) {
        clearTimeout(timer);
        timer = null;

        var keys = Object.keys(queue).slice(0, 200);
        if (!ready() || busy || !keys.length) {
            if (after) after();
            return;
        }

        var items = keys.map(function (k) { return queue[k]; });
        busy = true;

        request('POST', '/timeline', { items: items }, function () {
            busy = false;
            items.forEach(function (item) {
                known[item.hash] = item.updated;
                if (queue[item.hash] === item) delete queue[item.hash];
            });
            if (Object.keys(queue).length) push(after);
            else if (after) after();
        }, function () {
            busy = false;
            schedule();
            if (after) after();
        });
    }

    function apply(items) {
        var local = Lampa.Storage.get(Lampa.Timeline.filename(), {});

        items.forEach(function (item) {
            var old = local[item.hash];
            known[item.hash] = item.updated;
            if (old && old.updated >= item.updated) return;
            item.received = true;   // щоб Lampa не вважала це новим переглядом
            Lampa.Timeline.update(item);
        });
    }

    // спочатку забираємо з сервера, потім віддаємо те, чого там немає
    function sync(notify) {
        if (!ready()) {
            if (notify) Lampa.Noty.show('Вкажіть адресу сервера та ключ');
            return;
        }

        var asked = profile();

        request('GET', '/timeline', null, function (data) {
            if (asked !== profile()) return;    // профіль змінили, поки чекали відповідь
            var received = (data.items || []).length;
            apply(data.items || []);

            var local = Lampa.Storage.get(Lampa.Timeline.filename(), {});
            Object.keys(local).forEach(function (hash) { remember(hash, local[hash]); });

            push(function () {
                if (notify) Lampa.Noty.show(Object.keys(queue).length ? 'Не все відправлено, спробую пізніше' : 'Синхронізовано. Профіль: ' + profile() + ', записів на сервері було: ' + received);
            });
        }, function (code) {
            if (notify) Lampa.Noty.show('Не синхронізовано: ' + reason(code));
        });
    }

    function settings() {
        Lampa.SettingsApi.addComponent({
            component: 'my_sync',
            name: 'Моя синхронізація',
            icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9a8 8 0 0114-3l2 2M20 15a8 8 0 01-14 3l-2-2M20 3v5h-5M4 21v-5h5"/></svg>'
        });

        [['my_sync_url', 'Адреса сервера'], ['my_sync_key', 'Секретний ключ'], ['my_sync_profile', 'Профіль на цьому пристрої (наприклад, main)']].forEach(function (p) {
            Lampa.SettingsApi.addParam({
                component: 'my_sync',
                param: { name: p[0], type: 'input', values: '', default: '' },
                field: { name: p[1] },
                onChange: function () { queue = {}; known = {}; sync(false); }
            });
        });

        Lampa.SettingsApi.addParam({
            component: 'my_sync',
            param: { name: 'my_sync_now', type: 'button' },
            field: { name: 'Синхронізувати зараз' },
            onChange: function () { sync(true); }
        });
    }

    function start() {
        settings();

        Lampa.Timeline.listener.follow('update', function (e) {
            remember(e.data.hash, e.data.road);
            schedule();
        });

        // після закриття плеєра відправляємо одразу
        Lampa.Player.listener.follow('destroy', function () {
            setTimeout(function () { push(); }, 1000);
        });

        // повернулись у додаток: підтягуємо зміни з інших пристроїв
        document.addEventListener('visibilitychange', function () {
            if (document.hidden) push();
            else sync(false);
        });
        setInterval(function () { sync(false); }, 5 * 60000);

        sync(false);
    }

    if (window.appready) start();
    else Lampa.Listener.follow('app', function (e) {
        if (e.type === 'ready') start();
    });
})();

/* ===================== 2. МОЇ ВІДЕО ===================== */
(function () {
    'use strict';

    if (window.my_videos_started) return;
    window.my_videos_started = true;

    // films.json лежить поруч із цим файлом
    var SCRIPT = document.currentScript ? document.currentScript.src : '';
    var LIST_URL = SCRIPT.replace(/[^\/]*(\?.*)?$/, '') + 'films.json';

    // GET-запит, повертає текст відповіді
    function load(url, done, fail) {
        var xhr = new XMLHttpRequest();
        xhr.open('GET', url, true);
        xhr.timeout = 15000;
        xhr.onload = function () {
            if (xhr.status === 200) done(xhr.responseText);
            else fail();
        };
        xhr.onerror = xhr.ontimeout = fail;
        xhr.send();
    }

    // щоб "Big Buck Bunny" і "big  buck-bunny!" вважались однаковими
    function normalize(text) {
        return String(text || '').toLowerCase().replace(/[’'ʼ`]/g, '').replace(/[\s.,:;!?()\[\]"«»_-]+/g, ' ').trim();
    }

    // шукаємо картку у списку: спочатку за номером TMDB, потім за будь-якою з назв
    function find(list, card) {
        var type = card.original_name ? 'tv' : 'movie';
        var names = [card.title, card.original_title, card.name, card.original_name].map(normalize).filter(Boolean);

        return list.filter(function (entry) {
            if ((entry.type || 'movie') !== type) return false;
            if (entry.tmdb) return entry.tmdb === card.id;

            return [entry.title].concat(entry.titles || []).some(function (t) {
                return names.indexOf(normalize(t)) >= 0;
            });
        })[0];
    }

    // таймкод у тому ж форматі, що й у самій Lampa, тому позначки перегляду видно в картці
    function timeline(card, season, episode) {
        var key = episode
            ? [season, season > 10 ? ':' : '', episode, card.original_name].join('')
            : card.original_title || card.original_name;

        return Lampa.Timeline.view(Lampa.Utils.hash(key), Lampa.Timeline.link(card, season, episode));
    }

    // варіанти якості з головного HLS-плейлиста, від найменшої до найбільшої
    function variants(text, base) {
        // звук окремою доріжкою: пряме посилання на якість було б німим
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

    // вікно зі списком; back = куди повернути керування після закриття
    function select(title, items, back, onSelect) {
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

    function play(title, url, time) {
        var item = { title: title, url: url, timeline: time };

        Lampa.Player.play(item);
        Lampa.Player.playlist([item]);
    }

    function chooseQuality(title, url, time, back) {
        function show(list) {
            var items = [{ title: 'Авто', url: url }];
            if (list.length) items.push({ title: 'Найкраща', url: list[list.length - 1].url });
            select('Якість', items.concat(list), back, function (q) { play(title, q.url, time); });
        }

        // для звичайного mp4 вибирати нічого
        if (!/\.m3u8(\?|$)/.test(url)) return play(title, url, time);

        load(url, function (text) { show(variants(text, url)); }, function () { show([]); });
    }

    function open(card) {
        var back = Lampa.Controller.enabled().name;
        var name = card.title || card.name;

        // ?t=... щоб зміни у films.json підхоплювались одразу
        load(LIST_URL + '?t=' + Date.now(), function (text) {
            var list, entry;

            try { list = JSON.parse(text); }
            catch (e) { return Lampa.Noty.show('Помилка у films.json: перевірте коми та лапки'); }

            entry = find(list, card);
            if (!entry) return Lampa.Noty.show('Цього тайтлу немає у films.json');

            if (!entry.episodes) return chooseQuality(name, entry.url, timeline(card), back);

            var episodes = entry.episodes.slice().sort(function (a, b) {
                return a.season - b.season || a.episode - b.episode;
            });

            var items = episodes.map(function (ep) {
                var time = timeline(card, ep.season, ep.episode);

                return {
                    title: 'Сезон ' + ep.season + ', серія ' + ep.episode,
                    subtitle: time.percent ? 'Переглянуто ' + time.percent + '%' : '',
                    url: ep.url,
                    time: time
                };
            });

            select(name, items, back, function (item) {
                chooseQuality(name + ' · ' + item.title, item.url, item.time, back);
            });
        }, function () {
            Lampa.Noty.show('Не вдалося завантажити films.json');
        });
    }

    // Lampa повідомляє, що картка відкрилась: додаємо свою кнопку
    Lampa.Listener.follow('full', function (e) {
        if (e.type !== 'complite') return;

        var box = e.object.activity.render().find('.full-start-new__buttons');
        if (box.find('.my-videos').length) return;

        var button = $('<div class="full-start__button selector my-videos"><span>Мої відео</span></div>');

        button.on('hover:enter', function () { open(e.data.movie); });
        box.append(button);
    });
})();
