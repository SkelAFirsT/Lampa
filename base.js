/*
 * Моя база для Lampa. Версія 0.4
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

    var STYLE = '<style id="my-videos-style">' +
        '.mv{padding:1.5em}' +
        '.mv__head{display:flex;gap:1.2em;align-items:flex-end;margin-bottom:1.4em}' +
        '.mv__poster{width:8em;height:12em;flex-shrink:0;border-radius:.8em;object-fit:cover;background:linear-gradient(160deg,#2f6f6a,#1d2740)}' +
        '.mv__title{font-size:2em;font-weight:700;line-height:1.15}' +
        '.mv__info{opacity:.6;margin-top:.4em}' +
        '.mv__tabs{display:flex;flex-wrap:wrap;gap:.6em;margin-bottom:1.1em}' +
        '.mv__tab{padding:.45em 1.1em;border-radius:2em;background:rgba(255,255,255,.08)}' +
        '.mv__tab.active{background:rgba(255,255,255,.25);font-weight:700}' +
        '.mv__row{display:flex;gap:1em;align-items:center;padding:.9em 1em;margin-bottom:.6em;border-radius:.9em;background:rgba(255,255,255,.07)}' +
        '.mv__num{width:2.6em;height:2.6em;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(255,255,255,.12);font-weight:700}' +
        '.mv__body{flex:1;min-width:0}' +
        '.mv__name{font-size:1.15em;margin-bottom:.45em}' +
        '.mv__row .time-line{display:block}.mv__row .time-line.hide{display:none}' +
        '.mv__tab.focus,.mv__row.focus{background:#fff;color:#000}' +
        '.mv__row.focus .mv__num{background:rgba(0,0,0,.1)}' +
        '.mv__empty{opacity:.7}' +
        '</style>';

    // наш власний екран зі списком відео
    function Screen(object) {
        var self = this;
        var card = object.movie;
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div></div>');
        var body = $('<div class="mv"></div>');
        var tabs = $('<div class="mv__tabs"></div>');
        var rows = $('<div></div>');
        var last = null;
        var alive = true;
        var name = card.title || card.name;

        // пульт, миша й дотик: прокручуємо список до вибраного елемента
        function selectable(element, enter) {
            element.on('hover:focus', function () {
                last = element[0];
                scroll.update(element, true);
            });
            element.on('hover:enter', enter);
            return element;
        }

        function header() {
            var head = $('<div class="mv__head"></div>');
            var year = String(card.release_date || card.first_air_date || '').slice(0, 4);
            var poster = card.poster_path ? Lampa.TMDB.image('t/p/w300' + card.poster_path) : card.img;
            var image = $('<img class="mv__poster">');
            var text = $('<div></div>');

            if (poster) image.attr('src', poster);
            text.append($('<div class="mv__title"></div>').text(name));
            text.append($('<div class="mv__info"></div>').text([year, card.original_title || card.original_name].filter(Boolean).join(' · ')));
            head.append(image).append(text);
            body.append(head);
        }

        function row(number, title, url, time, playTitle) {
            var element = $('<div class="mv__row selector"><div class="mv__num"></div><div class="mv__body"><div class="mv__name"></div></div></div>');

            element.find('.mv__num').text(number);
            element.find('.mv__name').text(title);
            // смужка прогресу від самої Lampa: оновлюється після перегляду
            element.find('.mv__body').append(Lampa.Timeline.render(time));

            selectable(element, function () {
                chooseQuality(playTitle, url, Lampa.Timeline.view(time.hash, Lampa.Timeline.link(card, time.season, time.episode)), 'content');
            });
            rows.append(element);
        }

        function season(episodes, number) {
            rows.empty();
            tabs.find('.mv__tab').removeClass('active').filter('[data-season="' + number + '"]').addClass('active');

            episodes.filter(function (ep) { return ep.season === number; }).forEach(function (ep) {
                var title = ep.title || 'Серія ' + ep.episode;
                row(ep.episode, title, ep.url, timeline(card, ep.season, ep.episode), name + ' · ' + title);
            });
        }

        function fill(entry) {
            if (!entry.episodes) return row('▶', 'Дивитись', entry.url, timeline(card), name);

            var episodes = entry.episodes.slice().sort(function (a, b) {
                return a.season - b.season || a.episode - b.episode;
            });
            var seasons = [];

            episodes.forEach(function (ep) {
                if (seasons.indexOf(ep.season) < 0) seasons.push(ep.season);
            });

            seasons.forEach(function (number) {
                var tab = $('<div class="mv__tab selector"></div>').text('Сезон ' + number).attr('data-season', number);

                tabs.append(selectable(tab, function () {
                    season(episodes, number);
                    self.start();
                }));
            });

            season(episodes, seasons[0]);
        }

        function ready(message) {
            if (!alive) return;
            if (message) rows.append($('<div class="mv__empty"></div>').text(message));
            self.activity.loader(false);
            self.activity.toggle();
        }

        this.create = function () {
            if (!$('#my-videos-style').length) $('head').append(STYLE);

            header();
            body.append(tabs).append(rows);
            scroll.minus();
            scroll.append(body);
            html.append(scroll.render());
            this.activity.loader(true);

            // ?t=... щоб зміни у films.json підхоплювались одразу
            load(LIST_URL + '?t=' + Date.now(), function (text) {
                var list, entry;

                if (!alive) return;
                try { list = JSON.parse(text); }
                catch (e) { return ready('Помилка у films.json: перевірте коми та лапки'); }

                entry = find(list, card);
                if (!entry) return ready('Цього тайтлу поки немає у films.json');

                fill(entry);
                ready();
            }, function () {
                ready('Не вдалося завантажити films.json');
            });
        };

        this.start = function () {
            function move(direction, otherwise) {
                return function () {
                    if (Navigator.canmove(direction)) Navigator.move(direction);
                    else if (otherwise) Lampa.Controller.toggle(otherwise);
                };
            }

            Lampa.Controller.add('content', {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(last, scroll.render());
                },
                left: move('left', 'menu'),
                right: move('right'),
                up: move('up', 'head'),
                down: move('down'),
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle('content');
        };

        this.render = function () { return html; };
        this.pause = function () {};
        this.stop = function () {};
        this.destroy = function () {
            alive = false;
            scroll.destroy();
            html.remove();
        };
    }

    function open(card) {
        Lampa.Activity.push({ url: '', title: 'Мої відео', component: 'my_videos', movie: card, page: 1 });
    }

    function register() { Lampa.Component.add('my_videos', Screen); }

    if (window.appready) register();
    else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') register(); });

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
