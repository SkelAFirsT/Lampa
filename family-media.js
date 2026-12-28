/*
 * Family Media для Lampa. Версія 1.2
 *
 * Самодостатній сімейний медіа-плагін: показує лише відео з вашого списку films.json.
 *
 * Будова файлу:
 *   0. Спільні помічники
 *   1. Синхронізація таймкодів та історії (необов'язкова, потрібен свій сервер)
 *   2. Джерела даних: модель варіанту, DataSource, статистика надійності
 *   3. Відео: якість, плейлист, інформація про тайтл
 *   4. Екран
 *   5. Кнопки, меню, трейлери
 */
(function () {
'use strict';

if (window.family_media_started) return;
window.family_media_started = true;

/* ===================== 0. СПІЛЬНІ ПОМІЧНИКИ ===================== */
var VERSION = '1.2';

// адреса самого файлу: визначається лише під час завантаження
var SCRIPT = document.currentScript ? document.currentScript.src : '';

// Lampa інколи повертає JSON рядком замість об'єкта
function readJson(key, fallback) {
    var value = Lampa.Storage.get(key, '');

    if (typeof value === 'string') {
        try { value = JSON.parse(value); }
        catch (e) { return fallback; }
    }
    return value && typeof value === 'object' ? value : fallback;
}

// відписка, яка не кидає помилок на різних версіях Lampa
function unfollow(listener, name, handler) {
    try {
        if (listener && typeof listener.remove === 'function') listener.remove(name, handler);
    }
    catch (e) {}
}

/* ===================== 1. СИНХРОНІЗАЦІЯ ===================== */
(function () {
    'use strict';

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
        return readJson('account', {});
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
        var data = readJson('favorite', {});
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
        var local = readJson(Lampa.Timeline.filename(), {});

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

            var local = readJson(Lampa.Timeline.filename(), {});
            // якщо ця локальна історія вже належала іншому профілю, старі записи не копіюємо
            var owners = readJson('my_sync_owners', {});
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

/* ===================== 2. ДЖЕРЕЛО ДАНИХ ===================== */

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

/* ---------- єдина модель варіанту ---------- */

// якості з набору { "720p": адреса, "4K": адреса }, від найменшої до найбільшої
function fromMap(map) {
    return Object.keys(map || {}).filter(function (name) {
        return map[name];
    }).map(function (name) {
        var height = /4k/i.test(name) ? 2160 : /2k/i.test(name) ? 1440 : parseInt(name, 10) || 0;
        return { title: name, height: height, url: map[name] };
    }).sort(function (a, b) {
        return a.height - b.height;
    });
}

// усе, що віддає будь-який постачальник, зводиться до одного вигляду
function toVariant(raw, season, episode) {
    if (!raw) return null;

    var list = fromMap(raw.qualityMap);
    var url = raw.url || (list.length ? list[list.length - 1].url : '');
    var label = raw.sourceLabel || raw.source || 'Основне';

    if (!url) return null;

    return {
        sourceId: raw.sourceId || label,
        sourceLabel: label,
        voice: raw.voice || 'Без назви',
        season: season,
        episode: episode,
        quality: raw.quality || '',
        qualityMap: raw.qualityMap || null,
        subtitles: (Array.isArray(raw.subtitles) ? raw.subtitles : []).filter(function (sub) { return sub && sub.url; }),
        url: url,
        priority: Number(raw.priority) || 0
    };
}

// записи кількох постачальників складаються в один: серія до серії, варіанти разом
function merge(results) {
    var series = false, byKey = {}, items = [];

    results.forEach(function (result) {
        series = series || result.entry.series;

        result.entry.items.forEach(function (raw) {
            var key = raw.season + 'x' + raw.episode;
            var item = byKey[key];

            if (!item) {
                item = byKey[key] = { season: raw.season, episode: raw.episode, title: '', variants: [] };
                items.push(item);
            }
            item.title = item.title || raw.title || '';

            raw.variants.forEach(function (one) {
                var variant = toVariant(one, item.season, item.episode);
                if (!variant) return;

                var double = item.variants.some(function (other) {
                    return other.sourceId === variant.sourceId && other.voice === variant.voice && other.url === variant.url;
                });
                if (double) return;

                variant.provider = result.provider;
                item.variants.push(variant);
            });
        });
    });

    return {
        series: series,
        items: items.filter(function (item) {
            return item.variants.length;
        }).sort(function (a, b) {
            return a.season - b.season || a.episode - b.episode;
        })
    };
}

/* ---------- постачальники ---------- */

/*
 * Постачальник має вигляд:
 *   instant                               true, якщо resolve відповідає одразу, без мережі
 *   getEntry(card, knownNames, callback)  callback(entry, помилка); немає тайтлу: callback(null)
 *   resolve(variant, callback)            callback({ url, qualityMap, subtitles }, помилка)
 *
 *   entry = { series: true|false, items: [{ season, episode, title, variants: [сирі варіанти] }] }
 */

// ваш список films.json
var filmsProvider = {
    instant: true,

    // своя адреса з налаштувань, інакше films.json поруч із плагіном
    url: function () {
        var own = String(Lampa.Storage.get('family_list_url', '') || '').trim();
        var url = own || (SCRIPT ? SCRIPT.split('?')[0].replace(/[^\/]*$/, '') + 'films.json' : '');

        // ?t=... щоб зміни у списку підхоплювались одразу
        return url ? url + (url.indexOf('?') < 0 ? '?' : '&') + 't=' + Date.now() : '';
    },

    list: function (callback) {
        var url = this.url();

        if (!url) return callback(null, 'Вкажіть адресу films.json у налаштуваннях Family Media');

        load(url, function (text) {
            var list;

            try { list = JSON.parse(text); }
            catch (e) {}

            if (!Array.isArray(list)) return callback(null, 'Помилка у films.json: перевірте дужки, коми та лапки');
            callback(list.filter(Boolean));
        }, function () {
            callback(null, 'Не вдалося завантажити films.json');
        });
    },

    // шукаємо картку у списку: спочатку за номером TMDB, потім за будь-якою з назв
    getEntry: function (card, knownNames, callback) {
        var self = this;

        self.list(function (list, error) {
            if (!list) return callback(null, error);

            var type = card.original_name ? 'tv' : 'movie';
            var names = [card.title, card.original_title, card.name, card.original_name]
                .concat(knownNames || []).map(normalize).filter(Boolean);

            var found = list.filter(function (entry) {
                if ((entry.type || 'movie') !== type) return false;
                if (entry.tmdb) return entry.tmdb === card.id;

                return [entry.title, entry.original].concat(entry.titles || []).some(function (title) {
                    return title && names.indexOf(normalize(title)) >= 0;
                });
            })[0];

            callback(found ? self.prepare(found) : null);
        });
    },

    // запис із films.json: фільм або серія з одним посиланням чи списком variants
    prepare: function (entry) {
        var series = Array.isArray(entry.episodes);

        return {
            series: series,
            items: (series ? entry.episodes : [entry]).map(function (ep, index) {
                return {
                    season: series ? Number(ep.season) || 1 : 0,
                    episode: series ? Number(ep.episode) || index + 1 : 0,
                    title: series ? ep.title || '' : '',
                    variants: ep.variants || [ep]
                };
            })
        };
    },

    resolve: function (variant, callback) {
        callback({ url: variant.url, qualityMap: variant.qualityMap, subtitles: variant.subtitles });
    }
};

/*
 * Увесь інтерфейс отримує дані лише через цей об'єкт. Щоб додати своє джерело,
 * допишіть постачальника в providers, не чіпаючи екран.
 *
 *   list(callback)                        записи для пункту меню
 *   getEntry(card, knownNames, callback)  серії та варіанти від усіх постачальників
 *   resolveStream(variant, callback)      посилання перед відтворенням
 */
var DataSource = {
    providers: [filmsProvider],

    isInstant: function () {
        return this.providers.every(function (provider) { return provider.instant; });
    },

    list: function (callback) {
        filmsProvider.list(callback);
    },

    getEntry: function (card, knownNames, callback) {
        var results = [], errors = [], left = this.providers.length, done = false;
        var timer = setTimeout(finish, 15000);      // мовчазний постачальник не тримає екран

        function finish() {
            if (done) return;
            done = true;
            clearTimeout(timer);

            var found = results.filter(Boolean);
            callback(found.length ? merge(found) : null, found.length ? undefined : errors[0]);
        }

        this.providers.forEach(function (provider, index) {
            var answered = false;

            function answer(entry, error) {
                if (answered) return;
                answered = true;

                if (entry) results[index] = { provider: index, entry: entry };
                if (error) errors.push(error);
                if (--left === 0) finish();
            }

            try { provider.getEntry(card, knownNames, answer); }
            catch (e) {
                if (answered) throw e;
                answer(null, 'Помилка джерела');
            }
        });
    },

    resolveStream: function (variant, callback) {
        (this.providers[variant.provider] || this.providers[0]).resolve(variant, callback);
    }
};

/* ---------- надійність джерел: лише на цьому пристрої, нікуди не надсилається ---------- */

var STATS = 'family_source_stats';  // { sourceId: { ok, fail, avgMs } }
var ANY = '*';                      // «Всі джерела»
var broken = {};                    // посилання, що не запустились; діє до перезапуску Lampa

function isBroken(variant) {
    return broken[variant.url] === true;
}

function noteSource(variant, ok, ms) {
    var all = readJson(STATS, {});
    var stat = all[variant.sourceId] || { ok: 0, fail: 0, avgMs: 0 };

    if (ok) {
        stat.avgMs = Math.round((stat.avgMs * stat.ok + ms) / (stat.ok + 1));
        stat.ok++;
    }
    else {
        stat.fail++;
        broken[variant.url] = true;
    }

    // давні спостереження з часом важать менше
    if (stat.ok + stat.fail > 50) {
        stat.ok = Math.round(stat.ok / 2);
        stat.fail = Math.round(stat.fail / 2);
    }

    all[variant.sourceId] = stat;
    Lampa.Storage.set(STATS, all);
}

// найкращі першими: без збою в цьому сеансі, далі priority, надійність і швидкість
function rank(list) {
    var all = readJson(STATS, {});

    function reliability(variant) {
        var stat = all[variant.sourceId] || { ok: 0, fail: 0 };
        return Math.round((stat.ok + 1) / (stat.ok + stat.fail + 2) * 10);
    }

    function seconds(variant) {
        var stat = all[variant.sourceId];
        return stat && stat.ok ? Math.round(stat.avgMs / 1000) : 2;
    }

    return list.map(function (variant, index) {
        return { variant: variant, index: index };
    }).sort(function (a, b) {
        return isBroken(a.variant) - isBroken(b.variant) ||
            b.variant.priority - a.variant.priority ||
            reliability(b.variant) - reliability(a.variant) ||
            seconds(a.variant) - seconds(b.variant) ||
            a.index - b.index;
    }).map(function (one) {
        return one.variant;
    });
}

// найкращий варіант для вибраних джерела та озвучки
function pick(list, source, voice) {
    return rank(list.filter(function (variant) {
        return variant.voice === voice && (source === ANY || variant.sourceId === source);
    }))[0];
}

/* ===================== 3. ВІДЕО ===================== */

// таймкод у тому ж форматі, що й у самій Lampa, тому позначки перегляду видно в картці
function timeline(card, season, episode) {
    // для серіалу Lampa бере спершу original_name, для фільму original_title
    var key = episode
        ? [season, season > 10 ? ':' : '', episode, card.original_name || card.original_title || card.name || card.title].join('')
        : card.original_title || card.original_name || card.title || card.name;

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

        if (m && next && next.charAt(0) !== '#') {
            try { found[m[1]] = new URL(next, base).href; }
            catch (e) {}
        }
    }

    return Object.keys(found).sort(function (a, b) { return a - b; }).map(function (h) {
        return { title: h + 'p', height: Number(h), url: found[h] };
    });
}

// якщо постачальник сам дав qualityMap, HLS-плейлист розбирати не треба
function qualities(url, done, map) {
    var ready = fromMap(map);

    if (ready.length) return done(ready.length > 1 ? ready : []);
    if (!/\.m3u8(\?|#|$)/i.test(url)) return done([]);
    load(url, function (text) { done(variants(text, url)); }, function () { done([]); });
}

// та сама висота або найближча менша; 'max' = найбільша; 0 = «Авто»
function pickQuality(list, height, auto) {
    if (!height || !list.length) return auto;
    if (height === 'max') return list[list.length - 1].url;

    var url = list[0].url;
    list.forEach(function (q) {
        if (q.height <= height) url = q.url;
    });
    return url;
}

// посилання, яке плеєр зможе відкрити; інакше порожній рядок
function cleanUrl(url) {
    if (typeof url !== 'string') return '';
    url = url.trim();

    var scheme = /^([a-z][a-z0-9+.-]+):/i.exec(url);

    if (!scheme) return url;        // відносна адреса на своєму сервері
    if (!/^(https?|file|content|blob|rtsp|rtmp)$/i.test(scheme[1])) return '';
    if (/^http/i.test(url) && !/^https?:\/\/[^\/?#\s]/i.test(url)) return '';
    return url;
}

// resolveStream можуть переписати, тому помилка чи мовчання джерела не повинні ламати плеєр
function resolve(variant, done) {
    var finished = false, timer = 0;

    function finish(stream, error) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);

        var url = cleanUrl(stream && stream.url);
        done(url, url ? '' : error || 'Посилання порожнє або зіпсоване', stream || {});
    }

    try { DataSource.resolveStream(variant, finish); }
    catch (e) {
        if (finished) throw e;
        finish(null);
    }

    if (!finished) timer = setTimeout(function () { finish(null, 'Джерело не відповідає'); }, 20000);
}

// посилання для всього списку одразу; там, де не вийшло, буде порожній рядок
function resolveAll(list, done) {
    var urls = [], left = list.length, next = 0, over = false, timer = 0;

    function end() {
        if (over) return;
        over = true;
        clearTimeout(timer);
        done(urls);
    }

    function keep(index, url) {
        urls[index] = url;
        if (--left === 0) end();
        else if (!DataSource.isInstant()) setTimeout(step, 0);
    }

    function step() {
        if (over || next >= list.length) return;

        var index = next++;
        resolve(list[index].variant, function (url) { keep(index, url); });
    }

    if (DataSource.isInstant()) {
        while (next < list.length) step();
    }
    else {
        timer = setTimeout(end, 15000);         // довше зовнішній плеєр не чекає
        for (var i = 0; i < 4; i++) step();     // не більше 4 запитів одночасно
    }
}

// Lampa шукає поточну серію в черзі за адресою, тому однакові адреси треба розрізняти
function distinct(url, index, taken) {
    if (taken[url] !== undefined && taken[url] !== index) url += '#fm' + index;
    taken[url] = index;
    return url;
}

// адреса серії, до якої плеєр дійде пізніше: Lampa викличе цю функцію перед перемиканням
function playlistUrl(record, height, wanted) {
    function open(call) {
        var video = record.video;

        resolve(record.variant, function (url, error, stream) {
            function go(address) {
                if (!wanted()) return;      // плеєр тим часом закрили
                video.url = address;
                call();
            }

            if (!wanted()) return;

            if (!url) {
                Lampa.Noty.show(video.title + ': ' + error);
                // порожнє відео, щоб черга лишилась цілою і можна було перемкнути далі
                return go(record.mark('about:blank#broken'));
            }
            if (stream.subtitles && stream.subtitles.length) video.subtitles = stream.subtitles;
            if (!height) return go(record.mark(url));

            qualities(url, function (list) { go(record.mark(pickQuality(list, height, url))); }, stream.qualityMap);
        });
    }
    return open;
}

/* ---------- інформація про тайтл: TMDB та AniList ---------- */

function fromTmdb(card) {
    return Boolean(card.id) && (!card.source || card.source === 'tmdb' || card.source === 'cub');
}

function tmdbJson(path, done) {
    var url = Lampa.TMDB.api(path + (path.indexOf('?') < 0 ? '?' : '&') + 'api_key=' + Lampa.TMDB.key());

    load(url, function (text) {
        var data;
        try { data = JSON.parse(text); } catch (e) {}
        done(data || null);
    }, function () { done(null); });
}

function isAnime(card) {
    var genres = (card.genre_ids || []).concat((card.genres || []).map(function (g) { return g.id; }));
    return card.original_language === 'ja' && genres.indexOf(16) >= 0;
}

// інші назви з TMDB
function tmdbNames(card, done) {
    if (!fromTmdb(card)) return done([]);

    tmdbJson((card.original_name ? 'tv/' : 'movie/') + card.id + '/alternative_titles', function (data) {
        done(((data && (data.results || data.titles)) || []).map(function (t) { return t.title; }));
    });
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

function unique(list) {
    return list.filter(function (value, i) { return list.indexOf(value) === i; });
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

/* ===================== 4. ЕКРАН ===================== */

var RANGE = 50;     // скільки серій в одному діапазоні
var SEEN = 85;      // з якого відсотка серія вважається переглянутою
var SWITCH_TIMEOUT = 6000;      // скільки чекати на новий потік, перш ніж повернути попередній

var EYE = '<svg class="mv__eye" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';

// без властивості gap: її не розуміють старі телевізори
var STYLE = '<style id="family-media-style">' +
    '.mv{padding:1.5em}' +
    '.mv__head{position:relative;overflow:hidden;border-radius:1em;margin-bottom:1.2em;color:#fff}' +
    '.mv__backdrop,.mv__shade{position:absolute;top:0;left:0;right:0;bottom:0}' +
    '.mv__backdrop{background-size:cover;background-position:center 25%;opacity:.6}' +
    '.mv__shade{background:linear-gradient(90deg,rgba(0,0,0,.85),rgba(0,0,0,.45) 60%,rgba(0,0,0,.1))}' +
    '.mv__head:not(.mv__head--backdrop) .mv__shade{display:none}' +
    '.mv__cover{position:relative;display:flex;align-items:flex-end;padding:1.2em}' +
    '.mv__poster{width:8em;height:12em;margin-right:1.2em;flex-shrink:0;border-radius:.8em;object-fit:cover;background:linear-gradient(160deg,#2f6f6a,#1d2740)}' +
    '.mv__title{font-size:2em;font-weight:700;line-height:1.15}' +
    '.mv__info{opacity:.7;margin-top:.4em}' +
    '.mv__about{margin-bottom:1.2em;line-height:1.5;opacity:.8}' +
    '.mv__overview{display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}' +
    '.mv__tabs{display:flex;flex-wrap:wrap;margin-bottom:.5em}' +
    '.mv__label{opacity:.6;align-self:center;margin:0 .8em .6em 0}' +
    '.mv__tab{padding:.45em 1.1em;margin:0 .6em .6em 0;border-radius:2em;background:rgba(255,255,255,.08)}' +
    '.mv__tab.active{background:rgba(255,255,255,.25);font-weight:700}' +
    '.mv__row{display:flex;align-items:center;padding:.8em 1em;margin-bottom:.6em;border-radius:.9em;background:rgba(255,255,255,.07)}' +
    '.mv__num{width:2.6em;height:2.6em;margin-right:1em;flex-shrink:0;display:flex;align-items:center;justify-content:center;border-radius:50%;background:rgba(255,255,255,.12);font-weight:700}' +
    '.mv__thumb{position:relative;width:10em;height:5.6em;margin-right:1em;flex-shrink:0;overflow:hidden;border-radius:.6em;background:rgba(255,255,255,.1)}' +
    '.mv__thumb img{width:100%;height:100%;object-fit:cover}' +
    '.mv__thumb .mv__num{position:absolute;left:.35em;bottom:.35em;width:auto;min-width:1.9em;height:1.9em;padding:0 .4em;margin:0;border-radius:1em;background:rgba(0,0,0,.75);color:#fff;font-size:.9em}' +
    '.mv__body{flex:1;min-width:0}' +
    '.mv__name{font-size:1.15em;margin-bottom:.4em}' +
    '.mv__meta{opacity:.6;font-size:.9em;margin-bottom:.4em}.mv__meta:empty{display:none}' +
    '.mv__eye{display:none;width:1.1em;height:1.1em;margin-right:.4em;vertical-align:-.15em}' +
    '.mv__row--seen .mv__eye{display:inline-block}' +
    '.mv__row--seen .mv__text,.mv__row--seen .mv__thumb img{opacity:.5}' +
    '.mv__row .time-line{display:block}.mv__row .time-line.hide{display:none}' +
    '.mv__tab.focus,.mv__row.focus{background:#fff;color:#000}' +
    '.mv__row.focus .mv__num{background:rgba(0,0,0,.1)}' +
    '.mv__row.focus .mv__thumb .mv__num{background:rgba(0,0,0,.75)}' +
    '.mv__empty{opacity:.7}' +
    '@media screen and (max-width:480px){' +
        '.mv{padding:1em}.mv__poster{width:6em;height:9em;margin-right:.9em}.mv__title{font-size:1.5em}' +
        '.mv__thumb{width:7.2em;height:4.1em;margin-right:.8em}.mv__row{padding:.7em}' +
    '}' +
    '</style>';

function Screen(object) {
    var self = this;
    var card = object.movie;
    var name = card.title || card.name;
    var uid = 'fm' + Date.now();        // щоб упізнати свої відео в плеєрі

    var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
    var html = $('<div></div>');
    var body = $('<div class="mv"></div>');
    var head = $('<div class="mv__head"><div class="mv__backdrop"></div><div class="mv__shade"></div><div class="mv__cover"><img class="mv__poster"><div><div class="mv__title"></div><div class="mv__info"></div></div></div></div>');
    var about = $('<div></div>');
    var seasonBar = $('<div></div>');
    var sourceBar = $('<div></div>');
    var voiceBar = $('<div></div>');
    var rangeBar = $('<div></div>');
    var rows = $('<div></div>');

    var store = 'my_videos_choice_' + (card.original_name ? 'tv_' : 'movie_') + (card.id || normalize(name));
    var chosen = {};        // вибрані сезон, джерело, озвучка, діапазон
    var items = [];         // усі серії (або один фільм)
    var series = false;
    var visible = [];       // серії вибраного сезону з вибраною озвучкою
    var shown = [];         // картки на екрані: { item, element }
    var byHash = {};
    var byKey = {};
    var meta = {};          // дані сезонів із TMDB
    var asked = {};
    var last = null;        // останній активний елемент
    var playing = '';       // остання серія, яку показував плеєр
    var queued = {};        // хеш таймкоду -> серія з черги плеєра
    var outside = false;    // чергу віддано зовнішньому плеєру
    var focusTimer = 0;
    var request = 0;        // номер останньої дії користувача
    var launches = 0;
    var session = null;     // черга, яку зараз грає плеєр
    var swap = null;        // перемикання озвучки, що триває
    var starting = null;    // відео, старт якого ще не підтверджено (для статистики)
    var redraw = false;     // озвучку змінили в плеєрі, вкладки треба оновити
    var alive = true;

    function withStills() {
        return series && Boolean(card.original_name) && fromTmdb(card);
    }

    function key(item) {
        return item.season + 'x' + item.episode;
    }

    // пульт, миша й дотик: запам'ятовуємо фокус і прокручуємо до елемента
    function selectable(element, enter) {
        element.on('hover:focus', function () {
            last = element[0];
            scroll.update(element, true);
        });
        element.on('hover:enter', function () {
            last = element[0];
            enter();
        });
        return element;
    }

    /* ----- шапка та опис ----- */

    function paintHead() {
        var year = String(card.release_date || card.first_air_date || '').slice(0, 4);
        var poster = card.poster_path ? Lampa.TMDB.image('t/p/w300' + card.poster_path) : card.img;

        head.find('.mv__title').text(name);
        head.find('.mv__info').text([year, card.original_title || card.original_name].filter(Boolean).join(' · '));
        if (poster) head.find('.mv__poster').attr('src', poster);

        if (card.backdrop_path) {
            head.addClass('mv__head--backdrop');
            head.find('.mv__backdrop').css('background-image', 'url("' + Lampa.TMDB.image('t/p/w780' + card.backdrop_path) + '")');
        }
    }

    // картка з бокового меню не має зображень: беремо їх із TMDB
    function complete(done) {
        if (!fromTmdb(card) || card.poster_path || card.backdrop_path || card.img) return done();

        tmdbJson((card.original_name ? 'tv/' : 'movie/') + card.id + '?language=uk', function (data) {
            if (!alive) return;
            if (data) {
                ['poster_path', 'backdrop_path', 'overview', 'release_date', 'first_air_date'].forEach(function (k) {
                    if (data[k] && !card[k]) card[k] = data[k];
                });
                paintHead();
            }
            done();
        });
    }

    function showAbout(names, anime) {
        var lines = [];

        if (anime && anime.averageScore) lines.push('Оцінка AniList: ' + anime.averageScore + ' зі 100');
        if (anime && anime.nextAiringEpisode) {
            lines.push('Серія ' + anime.nextAiringEpisode.episode + ' виходить ' +
                new Date(anime.nextAiringEpisode.airingAt * 1000).toLocaleDateString('uk-UA'));
        }
        if (names.length > 1) lines.push('Інші назви: ' + names.slice(1, 9).join(' / '));

        about.addClass('mv__about').empty();
        lines.forEach(function (line) { about.append($('<div></div>').text(line)); });
        if (card.overview) about.append($('<div class="mv__overview"></div>').text(card.overview));
    }

    /* ----- картки серій ----- */

    function episodeData(item) {
        return (meta[item.season] || {})[item.episode];
    }

    function episodeName(item) {
        var data = episodeData(item);
        return item.title || (data && data.name) || '';
    }

    function playTitle(item) {
        if (!series) return name;

        var title = episodeName(item);
        return name + ' · Серія ' + item.episode + (title ? ' · ' + title : '');
    }

    // прикрашаємо картку на місці, щоб не втратити фокус
    function decorate(info) {
        var data = episodeData(info.item);
        if (!data) return;

        info.element.find('.mv__text').text(episodeName(info.item) || 'Серія ' + info.item.episode);
        if (data.runtime) info.element.find('.mv__meta').text(data.runtime + ' хв');

        var thumb = info.element.find('.mv__thumb');
        if (data.still_path && thumb.length && !thumb.find('img').length) {
            thumb.prepend($('<img>').attr('src', Lampa.TMDB.image('t/p/w300' + data.still_path)));
        }
    }

    function loadSeason(season) {
        if (!withStills() || asked[season]) return;
        asked[season] = true;

        tmdbJson('tv/' + card.id + '/season/' + season + '?language=uk', function (data) {
            if (!alive) return;
            if (!data || !data.episodes) {
                asked[season] = false;     // спробуємо ще раз при наступному перемиканні
                return;
            }

            meta[season] = {};
            data.episodes.forEach(function (ep) { meta[season][ep.episode_number] = ep; });
            shown.forEach(decorate);
        });
    }

    function row(entry) {
        var item = entry.item;
        var time = timeline(card, item.season, item.episode);
        var element = $('<div class="mv__row selector"></div>');
        var number = $('<div class="mv__num"></div>').text(item.episode || '▶');
        var info = $('<div class="mv__body"><div class="mv__name">' + EYE + '<span class="mv__text"></span></div><div class="mv__meta"></div></div>');

        element.append(withStills() ? $('<div class="mv__thumb"></div>').append(number) : number);
        element.append(info);
        info.find('.mv__text').text(series ? item.title || 'Серія ' + item.episode : 'Дивитись');
        // смужка прогресу від самої Lampa: спільна для всіх джерел та озвучок
        info.append(Lampa.Timeline.render(time));
        element.toggleClass('mv__row--seen', time.percent >= SEEN);

        selectable(element, function () { watch(item); });

        byHash[time.hash] = element;
        byKey[key(item)] = element;
        shown.push({ item: item, element: element });
        rows.append(element);
        decorate(shown[shown.length - 1]);
    }

    /* ----- вкладки ----- */

    // ряд вкладок; показуємо лише коли є з чого вибирати
    function bar(holder, label, field, values, text) {
        holder.empty();
        if (values.indexOf(chosen[field]) < 0) chosen[field] = values[0];
        if (values.length < 2) return null;

        var line = $('<div class="mv__tabs"></div>').append($('<div class="mv__label"></div>').text(label));

        values.forEach(function (value) {
            var tab = $('<div class="mv__tab selector"></div>').text(text ? text(value) : value).attr('data-tab', field);

            if (value === chosen[field]) {
                tab.addClass('active');
                // після перемальовування фокус лишається на вибраній вкладці
                if (last && last.getAttribute && last.getAttribute('data-tab') === field) last = tab[0];
            }

            line.append(selectable(tab, function () {
                request++;
                chosen[field] = value;
                if (field !== 'range') chosen.range = 0;
                Lampa.Storage.set(store, chosen);       // пам'ятаємо вибір для цього тайтлу
                draw();
                self.start();
            }));
        });
        holder.append(line);
        return line;
    }

    function draw() {
        bar(seasonBar, 'Сезон', 'season', unique(items.map(function (i) { return i.season; })));

        var current = items.filter(function (i) { return i.season === chosen.season; });
        var all = [].concat.apply([], current.map(function (i) { return i.variants; }));

        // «Всі джерела» стоїть останнім, щоб без вибору все працювало як раніше
        var labels = {};
        all.forEach(function (v) { labels[v.sourceId] = v.sourceLabel; });

        var sources = unique(all.map(function (v) { return v.sourceId; }));
        if (sources.length > 1) sources.push(ANY);

        bar(sourceBar, 'Джерело', 'source', sources, function (id) {
            return id === ANY ? 'Всі джерела' : labels[id];
        });
        bar(voiceBar, 'Озвучка', 'voice', unique(all.filter(function (v) {
            return chosen.source === ANY || v.sourceId === chosen.source;
        }).map(function (v) { return v.voice; })));

        visible = [];
        current.forEach(function (item) {
            var variant = pick(item.variants, chosen.source, chosen.voice);
            if (variant) visible.push({ item: item, variant: variant });
        });

        var pages = [];
        for (var i = 0; i < Math.ceil(visible.length / RANGE); i++) pages.push(i);

        var line = bar(rangeBar, 'Серії', 'range', pages, function (page) {
            var end = Math.min((page + 1) * RANGE, visible.length) - 1;
            return visible[page * RANGE].item.episode + '–' + visible[end].item.episode;
        });

        if (line) {
            var button = $('<div class="mv__tab selector" data-tab="jump">Серія №</div>');
            line.append(selectable(button, askNumber));
        }

        rows.empty();
        shown = [];
        byHash = {};
        byKey = {};

        var page = chosen.range || 0;
        visible.slice(page * RANGE, (page + 1) * RANGE).forEach(row);
        if (series) loadSeason(chosen.season);
    }

    function indexOfKey(wanted) {
        for (var i = 0; i < visible.length; i++) {
            if (key(visible[i].item) === wanted) return i;
        }
        return -1;
    }

    // відкриває потрібний діапазон і ставить фокус на серію
    function focusEpisode(wanted) {
        var index = indexOfKey(wanted);
        if (index < 0) return false;

        var page = Math.floor(index / RANGE);
        if (page !== chosen.range) {
            chosen.range = page;
            draw();
        }
        last = byKey[wanted][0];
        return true;
    }

    function askNumber() {
        request++;
        Lampa.Input.edit({ title: 'Номер серії', value: '', free: true, nosave: true, nomic: true, layout: 'nums', confirmOnly: true }, function (value) {
            var number = parseInt(value, 10);

            if (!alive) return;
            if (number && !focusEpisode(chosen.season + 'x' + number)) Lampa.Noty.show('Серії ' + number + ' тут немає');
            // Lampa після поля вводу повертає керування в налаштування, тому забираємо назад
            self.start();
        });
    }

    // серія, на якій зупинились: остання за часом, а якщо додивлена, то наступна
    function resume() {
        var best = -1, newest = 0, percent = 0;

        visible.forEach(function (entry, i) {
            var time = timeline(card, entry.item.season, entry.item.episode);

            if (time.percent > 0 && (time.updated || 0) >= newest) {
                best = i;
                newest = time.updated || 0;
                percent = time.percent;
            }
        });

        if (best >= 0 && percent >= SEEN && best + 1 < visible.length) best++;
        return best;
    }

    function fill(entry) {
        series = entry.series;
        items = entry.items;

        var saved = readJson(store, {});
        chosen = { season: saved.season, source: saved.source, voice: saved.voice, range: 0 };
        draw();

        if (series) {
            var index = resume();
            if (index >= 0) focusEpisode(key(visible[index].item));
        }
    }

    /* ----- відтворення ----- */

    // повертає перевірку: чи відповідь мережі ще потрібна користувачеві
    function ticket() {
        var number = ++request;
        var from = Lampa.Controller.enabled().name;

        return function () {
            return !alive || number !== request || Lampa.Player.opened() ||
                Lampa.Controller.enabled().name !== from ||
                Lampa.Activity.active().activity !== self.activity;
        };
    }

    function watch(item) {
        var index = indexOfKey(key(item));
        if (index < 0) return;

        // весь сезон, а не лише діапазон на екрані; варіанти обираємо заново з урахуванням збоїв
        var queue = visible.map(function (entry) {
            return { item: entry.item, variant: pick(entry.item.variants, chosen.source, chosen.voice) };
        });
        var current = queue[index];
        var stale = ticket();

        resolve(current.variant, function (url, error, stream) {
            if (stale()) return;
            if (!url) return Lampa.Noty.show(playTitle(current.item) + ': ' + error);

            qualities(url, function (list) {
                if (stale()) return;
                if (!list.length) return enqueue(queue, current, url, 0);

                var options = [
                    { title: 'Авто', url: url, height: 0 },
                    { title: 'Найкраща', url: list[list.length - 1].url, height: 'max' }
                ].concat(list);

                select('Якість', options, 'content', function (quality) {
                    enqueue(queue, current, quality.url, quality.height);
                });
            }, stream.qualityMap);
        });
    }

    function enqueue(queue, current, url, height) {
        // зовнішній плеєр приймає в черзі лише готові посилання
        var external = Lampa.Storage.field('player') !== 'inner';

        // повільне джерело і вбудований плеєр: кожне посилання запитаємо, коли дійде черга
        if (!DataSource.isInstant() && !external) return launch(queue, current, url, height, null, external);

        var stale = ticket();
        resolveAll(queue, function (urls) {
            if (!stale()) launch(queue, current, url, height, urls, external);
        });
    }

    function launch(queue, current, url, height, urls, external) {
        var run = uid + '.' + (++launches);
        var taken = Object.create(null);
        var records = [], playlist = [], first = {}, skipped = 0;

        function wanted() {
            if (!Lampa.Player.opened()) return false;

            var now = typeof Lampa.Player.playdata === 'function' && Lampa.Player.playdata();
            return !now || now.familyRun === run;
        }

        session = { run: run, records: records, height: height, external: external, wanted: wanted };
        swap = null;
        queued = {};
        outside = false;

        queue.forEach(function (entry, i) {
            var item = entry.item;
            var ready = urls ? urls[i] : '';

            // зіпсоване посилання не потрапляє в чергу й не заважає іншим серіям
            if (entry !== current && urls && !ready) return skipped++;

            // таймкод залежить лише від тайтлу, сезону та серії, тому озвучку можна міняти
            var video = { title: playTitle(item), timeline: timeline(card, item.season, item.episode), family: uid, familyRun: run, familyIndex: records.length };
            var record = { item: item, video: video, variant: entry.variant };
            var position = records.length;

            record.mark = function (address) {
                return distinct(address, position, taken);
            };

            if (series) {
                video.season = item.season;
                video.episode = item.episode;
                queued[video.timeline.hash] = key(item);
            }

            if (entry === current) {
                video.url = record.mark(url);
                if (entry.variant.subtitles.length) video.subtitles = entry.variant.subtitles;
            }
            else setAddress(record, ready);

            voiceMenu(record);
            records.push(record);
            playlist.push(video);

            // копія, щоб плейлист не посилався сам на себе
            if (entry === current) Object.keys(video).forEach(function (k) { first[k] = video[k]; });
        });

        if (playlist.length > 1) first.playlist = playlist;
        if (skipped) Lampa.Noty.show('Пропущено серій без робочого посилання: ' + skipped);

        Lampa.Storage.set(store, chosen);
        if (card.id && (card.poster_path || card.backdrop_path || card.img)) Lampa.Favorite.add('history', card, 100);

        Lampa.Player.play(first);
        Lampa.Player.playlist(playlist);
    }

    // адреса серії в черзі: готова, якщо її вже знаємо, інакше ліниво
    function setAddress(record, ready) {
        var video = record.video;

        if (record.variant.subtitles.length) video.subtitles = record.variant.subtitles;
        else delete video.subtitles;

        if (ready && (session.external || !session.height)) video.url = record.mark(ready);
        else video.url = playlistUrl(record, session.height, session.wanted);
    }

    /* ----- озвучка та джерело під час перегляду ----- */

    // кнопка «Озвучка» в панелі плеєра: Lampa будує меню з data.voiceovers
    function voiceMenu(record) {
        if (record.item.variants.length < 2 || !Lampa.PlayerVideo) return;

        record.video.voiceovers = record.item.variants.map(function (variant) {
            return {
                name: variant.voice,
                label: variant.sourceLabel,
                ignore_translate: true,
                variant: variant,
                onSelect: function () { switchTo(variant); }
            };
        });
        markSelected(record);
    }

    function markSelected(record) {
        (record.video.voiceovers || []).forEach(function (option) {
            option.selected = option.enabled = option.variant === record.variant;
        });
    }

    // відео з нашої черги, яке зараз у плеєрі
    function playingNow() {
        var data = session && Lampa.Player.opened() && Lampa.Player.playdata();
        if (!data || data.familyRun !== session.run) return null;

        return { data: data, record: session.records[data.familyIndex] };
    }

    function switchTo(variant) {
        var now = playingNow();
        if (!now) return;

        var record = now.record, data = now.data;

        if (swap) {
            markSelected(record);
            return Lampa.Noty.show('Зачекайте, перемикання ще триває');
        }
        if (variant === record.variant) return;

        var element = Lampa.PlayerVideo.video();
        var job = swap = {
            data: data,
            record: record,
            from: record.variant,
            fromUrl: data.url,
            to: variant,
            // поки відео не стартувало, позиція нульова: тоді беремо збережену
            position: (element && element.currentTime) || data.timeline.time || 0,
            paused: Boolean(element && element.paused && element.currentTime),
            back: false,
            attempt: 0,
            timer: 0
        };

        resolve(variant, function (url, error, stream) {
            if (swap !== job) return;

            if (!url) {
                swap = null;
                noteSource(variant, false);
                markSelected(record);
                return Lampa.Noty.show(variant.voice + ': ' + error);
            }
            qualities(url, function (list) {
                if (swap === job) startStream(pickQuality(list, session.height, url), stream.subtitles || variant.subtitles);
            }, stream.qualityMap);
        });
    }

    // підставляє інший потік, не закриваючи плеєр
    function startStream(url, subtitles) {
        var job = swap;
        var attempt = ++job.attempt;
        var address = job.record.mark(url);

        // поки новий потік не на місці, Lampa не має записувати нульову позицію
        job.data.timeline.waiting_for_user = true;
        job.data.timeline.continued = true;

        job.data.url = job.record.video.url = address;
        if (Lampa.PlayerPlaylist && Lampa.PlayerPlaylist.url) Lampa.PlayerPlaylist.url(address);

        job.since = Date.now();
        clearTimeout(job.timer);
        job.timer = setTimeout(function () { streamFailed(job, attempt); }, SWITCH_TIMEOUT);

        Lampa.PlayerVideo.destroy(true);
        Lampa.PlayerVideo.url(address, true);
        if (Lampa.Player.subtitles) Lampa.Player.subtitles(subtitles || []);
    }

    function streamReady() {
        var job = swap;
        if (Lampa.Player.playdata() !== job.data) return cancelSwap();

        clearTimeout(job.timer);
        swap = null;

        Lampa.PlayerVideo.to(Math.max(0, job.position - 1));
        if (job.paused) Lampa.PlayerVideo.pause();
        job.data.timeline.waiting_for_user = false;

        if (job.back) return;

        noteSource(job.to, true, Date.now() - job.since);
        adopt(job.record, job.to);
    }

    // не стартував вчасно або з помилкою: один раз повертаємось на попередній, далі не пробуємо
    function streamFailed(job, attempt) {
        if (swap !== job || job.attempt !== attempt) return;
        if (Lampa.Player.playdata() !== job.data) return cancelSwap();

        if (job.back) {
            cancelSwap();
            return Lampa.Noty.show('Не вдалося відновити відтворення, відкрийте серію ще раз');
        }

        job.back = true;
        noteSource(job.to, false);
        markSelected(job.record);
        Lampa.Noty.show(job.to.voice + ' (' + job.to.sourceLabel + ') не запускається, повертаємо попередню');
        startStream(job.fromUrl, job.from.subtitles);
    }

    // плеєр пішов далі або закрився, поки перемикали: черга лишається зі старим варіантом
    function cancelSwap() {
        if (!swap) return;

        clearTimeout(swap.timer);
        swap.data.timeline.waiting_for_user = false;
        swap.record.video.url = swap.record.mark(swap.fromUrl);
        markSelected(swap.record);
        swap = null;
    }

    // після вдалого перемикання решта черги переходить на ту саму озвучку й джерело
    function adopt(record, variant) {
        record.variant = variant;
        markSelected(record);

        chosen.voice = variant.voice;
        if (chosen.source !== ANY) chosen.source = variant.sourceId;
        Lampa.Storage.set(store, chosen);
        redraw = true;

        session.records.forEach(function (other) {
            if (other === record) return;

            // немає в цьому джерелі: та сама озвучка з іншого; немає озвучки: серія лишається зі своєю
            var next = pick(other.item.variants, chosen.source, chosen.voice) || pick(other.item.variants, ANY, chosen.voice);
            if (!next || next === other.variant) return;

            var ready = '';
            if (DataSource.isInstant()) {
                resolve(next, function (url) { ready = url; });
                if (!ready) return;     // зіпсоване посилання не підставляємо
            }
            other.variant = next;
            markSelected(other);
            setAddress(other, ready);
        });
    }

    /* ----- події Lampa ----- */

    function onTimeline(e) {
        if (!alive || !e.data || !e.data.road) return;

        var element = byHash[e.data.hash];
        if (element) element.toggleClass('mv__row--seen', e.data.road.percent >= SEEN);

        // зовнішній плеєр не повідомляє про перемикання, тож дивимось, чий таймкод він повернув
        if (outside && queued[e.data.hash]) {
            playing = queued[e.data.hash];
            returnFocus();
        }
    }

    function onStart(data) {
        if (swap && data !== swap.data) cancelSwap();
        starting = null;

        if (!alive || !data || data.family !== uid) return;
        if (series) playing = data.season + 'x' + data.episode;

        var record = session && session.records[data.familyIndex];
        if (record) starting = { data: data, variant: record.variant, at: Date.now() };
    }

    function onCanPlay() {
        if (swap) {
            if (swap.since) streamReady();
        }
        else if (starting && Lampa.Player.playdata() === starting.data) {
            noteSource(starting.variant, true, Date.now() - starting.at);
            starting = null;
        }
    }

    function onVideoError(error) {
        if (!error || !error.fatal) return;

        if (swap) {
            // пауза, щоб Lampa встигла обробити помилку, перш ніж міняти потік
            var job = swap, attempt = job.attempt;
            if (job.since) setTimeout(function () { streamFailed(job, attempt); }, 0);
        }
        else if (starting && Lampa.Player.playdata() === starting.data) {
            noteSource(starting.variant, false);
            starting = null;
        }
    }

    function onPlayerClose() {
        cancelSwap();
        starting = null;
        returnFocus();
    }

    function onExternal(data) {
        if (alive && data && data.family === uid) outside = true;
    }

    // остання серія грала з іншого джерела чи озвучки: відкриваємо вкладки, де вона є
    function showPlayed(wanted) {
        var records = session ? session.records : [];

        for (var i = 0; i < records.length; i++) {
            if (key(records[i].item) !== wanted) continue;

            chosen.voice = records[i].variant.voice;
            if (chosen.source !== ANY) chosen.source = records[i].variant.sourceId;
            Lampa.Storage.set(store, chosen);
            draw();
            return focusEpisode(wanted);
        }
        return false;
    }

    // після плеєра фокус стає на останню серію, навіть якщо черга пішла далі
    function returnFocus() {
        clearTimeout(focusTimer);

        // пауза, бо під час перемикання серій плеєр закривається й одразу відкривається знову
        focusTimer = setTimeout(function () {
            if (!alive || Lampa.Player.opened() || (!playing && !redraw)) return;

            var changed = redraw;
            if (redraw) draw();

            var found = playing && (focusEpisode(playing) || showPlayed(playing));
            redraw = false;
            playing = '';
            if ((found || changed) && Lampa.Controller.enabled().name === 'content') self.start();
        }, 300);
    }

    /* ----- життєвий цикл екрана ----- */

    function ready(message) {
        if (!alive) return;
        if (message) rows.append($('<div class="mv__empty"></div>').text(message));
        self.activity.loader(false);
        self.activity.toggle();
    }

    this.create = function () {
        if (!$('#family-media-style').length) $('head').append(STYLE);

        paintHead();
        body.append(head).append(about).append(seasonBar).append(sourceBar).append(voiceBar).append(rangeBar).append(rows);
        scroll.minus();
        scroll.append(body);
        html.append(scroll.render());
        this.activity.loader(true);

        Lampa.Timeline.listener.follow('update', onTimeline);
        Lampa.Player.listener.follow('start', onStart);
        Lampa.Player.listener.follow('destroy', onPlayerClose);
        Lampa.Player.listener.follow('external', onExternal);
        if (Lampa.PlayerVideo) {
            Lampa.PlayerVideo.listener.follow('canplay', onCanPlay);
            Lampa.PlayerVideo.listener.follow('error', onVideoError);
        }

        complete(function () {
            var names = null, waiting = false;

            // спершу шукаємо за назвами з картки, щоб не чекати на TMDB та AniList
            function lookup(known, final) {
                DataSource.getEntry(card, known, function (entry, error) {
                    if (!alive) return;
                    if (entry) {
                        fill(entry);
                        return ready(entry.items.length ? '' : 'У записі немає жодного посилання');
                    }
                    if (error || final) return ready(error || 'Цього тайтлу поки немає у films.json');
                    if (names) lookup(names, true);
                    else waiting = true;
                });
            }

            details(card, function (list, anime) {
                if (!alive) return;
                names = list;
                showAbout(list, anime);
                if (waiting) lookup(names, true);
            });
            lookup([], false);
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
                var root = scroll.render();

                // елемент могли перемалювати, тоді фокус візьме перший доступний
                if (last && !$.contains(root[0], last)) last = null;
                Lampa.Controller.collectionSet(root);
                Lampa.Controller.collectionFocus(last || false, root);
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
        request++;
        clearTimeout(focusTimer);
        unfollow(Lampa.Timeline.listener, 'update', onTimeline);
        unfollow(Lampa.Player.listener, 'start', onStart);
        unfollow(Lampa.Player.listener, 'destroy', onPlayerClose);
        unfollow(Lampa.Player.listener, 'external', onExternal);
        if (Lampa.PlayerVideo) {
            unfollow(Lampa.PlayerVideo.listener, 'canplay', onCanPlay);
            unfollow(Lampa.PlayerVideo.listener, 'error', onVideoError);
        }
        cancelSwap();
        scroll.destroy();
        html.remove();
    };
}

/* ===================== 5. КНОПКИ, МЕНЮ, ТРЕЙЛЕРИ ===================== */

var asked = 0;      // номер останнього запиту списку чи трейлерів

// чи встиг користувач піти далі, поки відповідала мережа
function latest(controller) {
    var number = ++asked;
    var activity = Lampa.Activity.active().activity;

    return function () {
        return number !== asked || Lampa.Player.opened() ||
            Lampa.Controller.enabled().name !== controller || Lampa.Activity.active().activity !== activity;
    };
}

function open(card) {
    Lampa.Activity.push({ url: '', title: 'Family Media', component: 'my_videos', movie: card, page: 1 });
}

// увесь список: відкривається з бокового меню
function openList() {
    var back = Lampa.Controller.enabled().name;
    var stale = latest(back);

    DataSource.list(function (list, error) {
        if (stale()) return;
        if (!list) return Lampa.Noty.show(error);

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
    });
}

function register() {
    var icon = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg>';

    Lampa.SettingsApi.addParam({
        component: 'my_sync',
        param: { name: 'family_list_url', type: 'input', values: '', default: '' },
        field: { name: 'Адреса films.json (порожньо: поруч із плагіном)' }
    });
    Lampa.Component.add('my_videos', Screen);
    Lampa.Menu.addButton(icon, 'Family Media', openList);
    Lampa.Noty.show('Family Media ' + VERSION + ' завантажено');
}

/* ---------- трейлери: офіційний список відео з TMDB, відтворення з YouTube ---------- */

var LANGS = { uk: 'Українською', en: 'Англійською', ja: 'Японською', ko: 'Корейською' };
var KINDS = { Trailer: 'Трейлер', Teaser: 'Тизер' };

function openTrailers(card) {
    var back = Lampa.Controller.enabled().name;
    var type = card.original_name ? 'tv' : 'movie';
    var languages = ['uk', 'en', card.original_language].filter(Boolean).join(',');
    var url = Lampa.TMDB.api(type + '/' + card.id + '/videos?api_key=' + Lampa.TMDB.key() +
        '&language=uk&include_video_language=' + languages);
    var stale = latest(back);

    load(url, function (text) {
        var list;

        if (stale()) return;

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
        if (stale()) return;
        Lampa.Noty.show('Не вдалося отримати трейлери, перевірте інтернет');
    });
}

// Lampa повідомляє, що картка відкрилась: додаємо свої кнопки
Lampa.Listener.follow('full', function (e) {
    if (e.type !== 'complite') return;

    var render = e.object.activity.render();

    // головний ряд кнопок: у нових збірках, а далі в старих і в темах
    var row = render.find('.full-start-new__buttons');
    if (!row.length) row = render.find('.full-start__buttons');
    row = row.first();

    // щоб після повернення пульт лишався на нашій кнопці, а не стрибав на «Дивитись»
    function remember(button) {
        button.on('hover:focus hover:enter hover:touch', function () {
            var start = e.link && e.link.items && e.link.items[0];
            if (start) start.last = button[0];
        });
    }

    if (!render.find('.my-videos').length) {
        // список джерел Lampa: звідси кнопку можна закріпити довгим натисканням
        var sources = render.find('.buttons--container').first();
        var button = $('<div class="full-start__button selector my-videos" data-subtitle="Власний список films.json"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 4l13 8-13 8z"/></svg><span>Family Media</span></div>');

        button.on('hover:enter', function () { open(e.data.movie); });

        // список джерел відкривається кнопкою «Дивитись»; без неї ставимо кнопку в головний ряд
        if (sources.length && (render.find('.button--play').length || !row.length)) sources.prepend(button);
        else {
            row.append(button);
            remember(button);
        }
    }

    if (!render.find('.my-trailers').length) {
        var trailers = $('<div class="full-start__button selector my-trailers"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M10 9l5 3-5 3z" fill="currentColor"/></svg><span>Мої трейлери</span></div>');

        trailers.on('hover:enter', function () { openTrailers(e.data.movie); });
        remember(trailers);
        row.append(trailers);
    }
});

if (window.appready) register();
else Lampa.Listener.follow('app', function (e) { if (e.type === 'ready') register(); });
})();
