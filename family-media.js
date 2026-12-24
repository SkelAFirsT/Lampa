/*
 * Family Media для Lampa. Версія 0.9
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
    var owner = '';             // чиї записи зараз у черзі
    var applying = false;       // щоб отримане з сервера не відправляти назад

    function setting(name) {
        return String(Lampa.Storage.get(name, '') || '').trim();
    }

    function ready() {
        return setting('my_sync_url') && setting('my_sync_key');
    }

    // окремий прогрес для кожної людини: однакова назва профілю = спільні таймкоди
    // простір = обліковий запис CUB, всередині нього профіль (тато, мама, дитина)
    function account() {
        var data = Lampa.Storage.get('account', '{}');
        return data && typeof data === 'object' ? data : {};
    }

    function space() {
        var data = account();
        var id = String(data.email || data.id || '').trim().toLowerCase();

        // на сервер іде лише відбиток, не сама пошта
        return data.token && id ? 'cub' + Lampa.Utils.hash(id) : 'local';
    }

    function profile() {
        var cub = account().profile || {};
        return (space() + '.' + (setting('my_sync_profile') || cub.id || 'main')).slice(0, 40);
    }

    // коли CUB сам синхронізує акаунт, історію веде він
    function ownHistory() {
        return !(Lampa.Account && Lampa.Account.Permit && Lampa.Account.Permit.sync);
    }

    function rememberHistory(card, when) {
        if (!card || !card.id || !ownHistory()) return;

        var hash = 'h:' + (card.original_name ? 'tv' : 'movie') + ':' + card.id;
        if (known[hash] >= when) return;

        var short = {};
        ['id', 'title', 'name', 'original_title', 'original_name', 'original_language', 'poster_path', 'poster', 'img',
            'release_date', 'first_air_date', 'vote_average', 'source'].forEach(function (k) {
            if (typeof card[k] !== 'undefined') short[k] = card[k];
        });
        queue[hash] = { hash: hash, updated: when, card: short };
    }

    function localHistory() {
        var data = Lampa.Storage.get('favorite', '{}') || {};
        return { ids: data.history || [], cards: data.card || [] };
    }

    function applyHistory(items) {
        if (!ownHistory()) return;

        // від старіших до новіших, щоб останнє переглянуте опинилось зверху
        items.sort(function (a, b) { return a.updated - b.updated; }).forEach(function (item) {
            known[item.hash] = item.updated;
            if (!item.card || localHistory().ids.indexOf(item.card.id) >= 0) return;

            applying = true;
            Lampa.Favorite.add('history', item.card, 100);
            applying = false;
        });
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

        applyHistory(items.filter(function (item) { return item.hash.indexOf('h:') === 0; }));

        items.filter(function (item) { return item.hash.indexOf('h:') !== 0; }).forEach(function (item) {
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

        // інший акаунт чи профіль: чужу чергу не переносимо
        if (owner !== asked) {
            queue = {};
            known = {};
            owner = asked;
        }

        request('GET', '/timeline', null, function (data) {
            if (asked !== profile()) return;    // профіль змінили, поки чекали відповідь
            var received = (data.items || []).length;
            apply(data.items || []);

            var local = Lampa.Storage.get(Lampa.Timeline.filename(), {});
            // якщо ця локальна історія вже належала іншому профілю, старі записи не копіюємо
            var owners = Lampa.Storage.get('my_sync_owners', '{}') || {};
            var file = Lampa.Timeline.filename();

            if (!owners[file] || owners[file] === asked) {
                Object.keys(local).forEach(function (hash) { remember(hash, local[hash]); });

                var history = localHistory();
                history.ids.forEach(function (id, i) {
                    var card = history.cards.filter(function (c) { return c.id === id; })[0];
                    rememberHistory(card, history.ids.length - i);
                });

                owners[file] = asked;
                Lampa.Storage.set('my_sync_owners', owners);
            }

            push(function () {
                if (notify) Lampa.Noty.show(Object.keys(queue).length ? 'Не все відправлено, спробую пізніше' : 'Синхронізовано (' + (space() === 'local' ? 'без акаунта CUB' : 'акаунт CUB') + ', профіль ' + (setting('my_sync_profile') || (account().profile || {}).name || 'main') + '). Записів: ' + received);
            });
        }, function (code) {
            if (notify) Lampa.Noty.show('Не синхронізовано: ' + reason(code));
        });
    }

    function settings() {
        Lampa.SettingsApi.addComponent({
            component: 'my_sync',
            name: 'Family Media',
            icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9a8 8 0 0114-3l2 2M20 15a8 8 0 01-14 3l-2-2M20 3v5h-5M4 21v-5h5"/></svg>'
        });

        [['my_sync_url', 'Адреса сервера'], ['my_sync_key', 'Секретний ключ'], ['my_sync_profile', 'Власна назва профілю (порожньо: профіль CUB)']].forEach(function (p) {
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

        Lampa.Favorite.listener.follow('add,added', function (e) {
            if (applying || e.where !== 'history') return;
            rememberHistory(e.card, Date.now());
            schedule();
        });

        // змінили обліковий запис або профіль CUB
        Lampa.Storage.listener.follow('change', function (e) {
            if (e.name === 'account') setTimeout(function () { sync(false); }, 1000);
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
    function find(list, card, known) {
        var type = card.original_name ? 'tv' : 'movie';
        var names = [card.title, card.original_title, card.name, card.original_name].concat(known || []).map(normalize).filter(Boolean);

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

    /* ---------- інформація про тайтл: TMDB та AniList ---------- */

    function isAnime(card) {
        var genres = (card.genre_ids || []).concat((card.genres || []).map(function (g) { return g.id; }));
        return card.original_language === 'ja' && genres.indexOf(16) >= 0;
    }

    // інші назви з TMDB
    function tmdbNames(card, done) {
        var type = card.original_name ? 'tv' : 'movie';

        if (!card.id || (card.source && card.source !== 'tmdb' && card.source !== 'cub')) return done([]);

        load(Lampa.TMDB.api(type + '/' + card.id + '/alternative_titles?api_key=' + Lampa.TMDB.key()), function (text) {
            var data;
            try { data = JSON.parse(text); } catch (e) { return done([]); }
            done((data.results || data.titles || []).map(function (t) { return t.title; }));
        }, function () { done([]); });
    }

    // назви, оцінка та наступна серія з AniList (лише для аніме)
    function anilist(card, done) {
        if (!isAnime(card)) return done(null);

        var year = parseInt(card.first_air_date || card.release_date, 10);
        var query = 'query ($search: String) { Page(perPage: 5) { media(search: $search, type: ANIME, sort: SEARCH_MATCH) {' +
            ' title { romaji english native } synonyms averageScore startDate { year } nextAiringEpisode { episode airingAt } } } }';
        var xhr = new XMLHttpRequest();

        xhr.open('POST', 'https://graphql.anilist.co', true);
        xhr.timeout = 15000;
        xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            var found;
            try {
                // щоб не сплутати з іншим аніме, рік початку має збігатися (плюс-мінус один)
                found = JSON.parse(xhr.responseText).data.Page.media.filter(function (m) {
                    return !year || Math.abs((m.startDate.year || 0) - year) <= 1;
                })[0];
            } catch (e) {}
            done(found || null);
        };
        xhr.onerror = xhr.ontimeout = function () { done(null); };
        xhr.send(JSON.stringify({ query: query, variables: { search: card.original_name || card.original_title } }));
    }

    // чекаємо на обидва сервіси і збираємо все разом
    function details(card, done) {
        var names = null, anime, waiting = 2;

        function finish() {
            if (--waiting) return;

            var all = [card.title, card.name, card.original_title, card.original_name].concat(names);
            if (anime) all = all.concat([anime.title.romaji, anime.title.english, anime.title.native], anime.synonyms);

            var seen = {};
            done(all.filter(function (n) {
                var key = normalize(n);
                if (!key || seen[key]) return false;
                return (seen[key] = true);
            }), anime);
        }

        tmdbNames(card, function (list) { names = list; finish(); });
        anilist(card, function (found) { anime = found; finish(); });
    }

    /* ---------- варіанти відтворення ---------- */

    // запис із одним url і запис зі списком variants зводимо до одного вигляду
    function variantsOf(item) {
        var list = item.variants || [{ source: item.source, voice: item.voice, url: item.url }];

        return list.filter(function (v) { return v.url; }).map(function (v) {
            return { source: v.source || 'Основне', voice: v.voice || 'Без назви', url: v.url };
        });
    }

    function unique(list) {
        return list.filter(function (value, i) { return list.indexOf(value) === i; });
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
        '.mv__about{margin-bottom:1.2em;line-height:1.5;opacity:.8}' +
        '.mv__label{opacity:.6;margin-right:.3em;align-self:center}' +
        '</style>';

    // наш власний екран зі списком відео
    function Screen(object) {
        var self = this;
        var card = object.movie;
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div></div>');
        var body = $('<div class="mv"></div>');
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

        var about = $('<div class="mv__about"></div>');
        var seasons = $('<div></div>');
        var sources = $('<div></div>');
        var voices = $('<div></div>');
        var store = 'my_videos_choice_' + (card.original_name ? 'tv_' : 'movie_') + (card.id || normalize(card.title || card.name));
        var chosen = {};        // вибрані сезон, джерело та озвучка
        var items = [];         // усі серії (або один фільм)

        // ряд вкладок; показуємо лише коли є з чого вибирати
        function bar(holder, label, key, values, text) {
            holder.empty();
            if (values.indexOf(chosen[key]) < 0) chosen[key] = values[0];
            if (values.length < 2) return;

            var line = $('<div class="mv__tabs"></div>').append($('<div class="mv__label"></div>').text(label));

            values.forEach(function (value) {
                var tab = $('<div class="mv__tab selector"></div>').text(text ? text(value) : value);

                if (value === chosen[key]) {
                    tab.addClass('active');
                    if (last && last.getAttribute && last.getAttribute('data-tab') === key) last = tab[0];
                }
                tab.attr('data-tab', key);

                line.append(selectable(tab, function () {
                    chosen[key] = value;
                    Lampa.Storage.set(store, chosen);   // пам'ятаємо вибір для цього тайтлу
                    last = tab[0];
                    draw();
                    self.start();
                }));
            });
            holder.append(line);
        }

        function row(item, variant) {
            var time = timeline(card, item.season, item.episode);
            var element = $('<div class="mv__row selector"><div class="mv__num"></div><div class="mv__body"><div class="mv__name"></div></div></div>');

            element.find('.mv__num').text(item.episode || '▶');
            element.find('.mv__name').text(item.title);
            // смужка прогресу від самої Lampa: спільна для всіх джерел та озвучок
            element.find('.mv__body').append(Lampa.Timeline.render(time));

            selectable(element, function () {
                var title = item.episode ? name + ' · ' + item.title : name;
                chooseQuality(title, variant.url, timeline(card, item.season, item.episode), 'content');
            });
            rows.append(element);
        }

        function draw() {
            var numbers = unique(items.map(function (i) { return i.season || 0; }));
            bar(seasons, 'Сезон', 'season', numbers, String);

            var current = items.filter(function (i) { return (i.season || 0) === chosen.season; });
            var all = [].concat.apply([], current.map(function (i) { return i.variants; }));

            bar(sources, 'Джерело', 'source', unique(all.map(function (v) { return v.source; })));
            bar(voices, 'Озвучка', 'voice', unique(all.filter(function (v) {
                return v.source === chosen.source;
            }).map(function (v) { return v.voice; })));

            rows.empty();
            current.forEach(function (item) {
                var variant = item.variants.filter(function (v) {
                    return v.source === chosen.source && v.voice === chosen.voice;
                })[0];
                if (variant) row(item, variant);
            });
        }

        function fill(entry) {
            var list = entry.episodes || [entry];

            items = list.map(function (ep) {
                return {
                    season: entry.episodes ? ep.season : 0,
                    episode: entry.episodes ? ep.episode : 0,
                    title: entry.episodes ? ep.title || 'Серія ' + ep.episode : 'Дивитись',
                    variants: variantsOf(ep)
                };
            }).filter(function (i) { return i.variants.length; }).sort(function (a, b) {
                return a.season - b.season || a.episode - b.episode;
            });

            var saved = Lampa.Storage.get(store, {});
            chosen = { season: saved.season, source: saved.source, voice: saved.voice };
            draw();
        }

        function showAbout(names, anime) {
            var lines = [];

            if (anime && anime.averageScore) lines.push('Оцінка AniList: ' + anime.averageScore + ' зі 100');
            if (anime && anime.nextAiringEpisode) {
                lines.push('Серія ' + anime.nextAiringEpisode.episode + ' виходить ' +
                    new Date(anime.nextAiringEpisode.airingAt * 1000).toLocaleDateString('uk-UA'));
            }
            if (names.length > 1) lines.push('Інші назви: ' + names.slice(1, 9).join(' / '));
            if (card.overview) lines.push(card.overview);

            lines.forEach(function (line) { about.append($('<div></div>').text(line)); });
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
            body.append(about).append(seasons).append(sources).append(voices).append(rows);
            scroll.minus();
            scroll.append(body);
            html.append(scroll.render());
            this.activity.loader(true);

            details(card, function (names, anime) {
                if (!alive) return;
                showAbout(names, anime);

                // ?t=... щоб зміни у films.json підхоплювались одразу
                load(LIST_URL + '?t=' + Date.now(), function (text) {
                    var list, entry;

                    if (!alive) return;
                    try {
                        list = JSON.parse(text);
                        entry = find(list, card, names);
                        if (entry) fill(entry);
                    }
                    catch (e) { return ready('Помилка у films.json: перевірте коми та лапки'); }

                    ready(entry ? '' : 'Цього тайтлу поки немає у films.json');
                }, function () {
                    ready('Не вдалося завантажити films.json');
                });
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
        Lampa.Activity.push({ url: '', title: 'Family Media', component: 'my_videos', movie: card, page: 1 });
    }

    // увесь список films.json: відкривається з бокового меню
    function openList() {
        var back = Lampa.Controller.enabled().name;

        load(LIST_URL + '?t=' + Date.now(), function (text) {
            var list;

            try { list = JSON.parse(text); }
            catch (e) { return Lampa.Noty.show('Помилка у films.json: перевірте коми та лапки'); }

            var items = list.map(function (entry) {
                return { title: entry.title || 'Без назви', subtitle: entry.type === 'tv' ? 'Серіал' : 'Фільм', entry: entry };
            });

            select('Family Media', items, back, function (item) {
                var entry = item.entry;
                var card = { id: entry.tmdb || 0, title: entry.title };

                // Lampa відрізняє серіал від фільму за полем original_name
                if (entry.type === 'tv') card.name = card.original_name = entry.original || entry.title;
                else card.original_title = entry.original || entry.title;

                open(card);
            });
        }, function () {
            Lampa.Noty.show('Не вдалося завантажити films.json');
        });
    }

    function register() {
        var icon = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>';

        Lampa.Component.add('my_videos', Screen);
        Lampa.Menu.addButton(icon, 'Family Media', openList);
        Lampa.Noty.show('Family Media 0.9 завантажено');
    }

    if (window.appready) register();
    else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') register(); });

    /* ---------- трейлери: офіційний список відео з TMDB, відтворення з YouTube ---------- */

    var LANGS = { uk: 'Українською', en: 'Англійською', ja: 'Японською', ko: 'Корейською' };
    var KINDS = { Trailer: 'Трейлер', Teaser: 'Тизер' };

    function openTrailers(card) {
        var back = Lampa.Controller.enabled().name;
        var type = card.original_name ? 'tv' : 'movie';
        var languages = ['uk', 'en', card.original_language].filter(Boolean).join(',');
        var url = Lampa.TMDB.api(type + '/' + card.id + '/videos?api_key=' + Lampa.TMDB.key() +
            '&language=uk&include_video_language=' + languages);

        load(url, function (text) {
            var list;

            try { list = JSON.parse(text).results || []; }
            catch (e) { return Lampa.Noty.show('Не вдалося прочитати список трейлерів'); }

            // спочатку українські, далі трейлери перед тизерами, новіші вище
            function rank(v) {
                return (v.iso_639_1 === 'uk' ? 0 : 2) + (v.type === 'Trailer' ? 0 : 1);
            }

            var items = list.filter(function (v) {
                return v.site === 'YouTube' && KINDS[v.type] && v.key;
            }).sort(function (a, b) {
                return rank(a) - rank(b) || String(b.published_at || '').localeCompare(String(a.published_at || ''));
            }).map(function (v) {
                return {
                    title: v.name || KINDS[v.type],
                    subtitle: KINDS[v.type] + ' · ' + (LANGS[v.iso_639_1] || v.iso_639_1),
                    url: 'https://www.youtube.com/watch?v=' + v.key
                };
            });

            if (!items.length) return Lampa.Noty.show('Для цього тайтлу трейлерів у TMDB немає');

            select('Трейлери', items, back, function (item) {
                var video = { title: item.title, url: item.url };

                Lampa.Player.play(video);
                Lampa.Player.playlist([video]);
            });
        }, function () {
            Lampa.Noty.show('Не вдалося отримати трейлери, перевірте інтернет');
        });
    }

    // Lampa повідомляє, що картка відкрилась: додаємо свою кнопку
    Lampa.Listener.follow('full', function (e) {
        if (e.type !== 'complite') return;

        var box = e.object.activity.render().find('.full-start-new__buttons');
        if (box.find('.my-trailers').length) return;

        // список джерел Lampa: звідси кнопку можна закріпити довгим натисканням
        var sources = e.object.activity.render().find('.buttons--container');

        var button = $('<div class="full-start__button selector my-videos" data-subtitle="Власний список films.json"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg><span>Family Media</span></div>');

        button.on('hover:enter', function () { open(e.data.movie); });
        sources.prepend(button);

        var trailers = $('<div class="full-start__button selector my-trailers"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3z" fill="currentColor"/></svg><span>Мої трейлери</span></div>');

        trailers.on('hover:enter', function () { openTrailers(e.data.movie); });
        box.append(trailers);
    });
})();
