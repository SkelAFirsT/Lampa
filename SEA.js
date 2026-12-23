(function () {
    'use strict';

    if (window.my_lampa_family_loaded) return;
    window.my_lampa_family_loaded = true;

    var PLUGIN_ID = 'my_family_lampa';

    // 1. ДЖЕРЕЛА — легко додавати, вимикати або змінювати хости
    var SOURCES = [
        { id: 'uaserials', name: 'UASerials', host: 'https://uaserials.my', enabled: true },
        { id: 'uaflix',    name: 'UAFlix',    host: 'https://uafix.net',    enabled: true, linkRe: /^\/(?!page\/|tags\/|xfsearch\/|user\/|index)[a-z-]+\/[a-z0-9-]+\/$/ },
        { id: 'eneyida',   name: 'Eneyida',   host: 'https://eneyida.tv',   enabled: true },
        { id: 'uafilm',    name: 'UAFilm',    host: 'https://klonua.com',   enabled: true },
        { id: 'kinotron',  name: 'Kinotron',  host: 'https://kinotron.tv',  enabled: false },
        { id: 'anitube',   name: 'AniTube',   host: 'https://anitube.in.ua', enabled: true, anime: true },
        { id: 'animeua',   name: 'AnimeUA',   host: 'https://animeua.club', enabled: true, anime: true },
        { id: 'animesvit', name: 'AnimeSvit', host: 'https://animesvit.tv', enabled: true, anime: true }
    ];

    var ICON_BTN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path fill="currentColor" d="M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20Zm-2 14.5v-9l7 4.5-7 4.5Z"/></svg>';
    var ICON_SETTINGS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M8 12h8M12 8v8"/></svg>';

    /* ===================== CUB-АКАУНТ / ПРОФІЛЬ ===================== */
    function readJsonStorage(key, fallback) {
        var raw = Lampa.Storage.get(key, null);
        if (raw == null) return fallback;
        if (typeof raw === 'string') {
            try { return JSON.parse(raw); } catch (e) { return fallback; }
        }
        return raw;
    }

    function getCubProfileKey() {
        var candidates = [
            readJsonStorage('account', null),
            readJsonStorage('cub_account', null),
            readJsonStorage('account_use', null)
        ];

        for (var i = 0; i < candidates.length; i++) {
            var acc = candidates[i];
            if (!acc || typeof acc !== 'object') continue;
            var profile = acc.profile || acc.user || acc;
            var id = profile.id || profile.email || profile.login || acc.id || '';
            var pid = profile.profile_id || acc.profile_id || '';
            if (id) return String(id) + (pid ? ':' + String(pid) : '');
        }

        var manual = String(Lampa.Storage.get('my_cub_fallback_key', '') || '').trim();
        return manual || 'default';
    }

    function viewedKey() {
        return 'my_viewed_' + getCubProfileKey();
    }

    function markViewed(key) {
        if (!key) return;
        var list = readJsonStorage(viewedKey(), []);
        if (!Array.isArray(list)) list = [];
        if (list.indexOf(key) === -1) {
            list.push(key);
            if (list.length > 3000) list = list.slice(-3000);
            Lampa.Storage.set(viewedKey(), list);
        }
    }

    function isViewed(key) {
        if (!key) return false;
        var list = readJsonStorage(viewedKey(), []);
        return Array.isArray(list) && list.indexOf(key) !== -1;
    }

    /* ===================== СИНХРОНІЗАЦІЯ (БЕЗ ТЕЛЕМЕТРІЇ) ===================== */
    var syncQueue = {};
    var syncTimer = null;

    function syncReady() {
        var url = String(Lampa.Storage.get('my_sync_url', '') || '').trim();
        var key = String(Lampa.Storage.get('my_sync_key', '') || '').trim();
        return !!(url && key);
    }

    function syncRequest(method, path, body, done, fail) {
        var base = String(Lampa.Storage.get('my_sync_url', '') || '').trim().replace(/\/+$/, '');
        var token = String(Lampa.Storage.get('my_sync_key', '') || '').trim();
        var xhr = new XMLHttpRequest();
        xhr.open(method, base + path, true);
        xhr.timeout = 15000;
        xhr.setRequestHeader('Authorization', 'Bearer ' + token);
        if (body) xhr.setRequestHeader('Content-Type', 'application/json');
        xhr.onload = function () {
            if (xhr.status !== 200) return fail(xhr.status);
            try { done(JSON.parse(xhr.responseText)); } catch (e) { fail('json'); }
        };
        xhr.onerror = xhr.ontimeout = function () { fail('network'); };
        xhr.send(body ? JSON.stringify(body) : null);
    }

    function syncPush() {
        clearTimeout(syncTimer);
        syncTimer = null;
        if (!syncReady()) return;

        var keys = Object.keys(syncQueue);
        if (!keys.length) return;

        var items = keys.map(function (k) { return syncQueue[k]; });
        syncQueue = {};

        syncRequest('POST', '/timeline', {
            profile: getCubProfileKey(),
            items: items
        }, function () {}, function () {
            items.forEach(function (it) { syncQueue[it.hash] = it; });
        });
    }

    function syncPull(notify) {
        if (!syncReady()) {
            if (notify && Lampa.Noty) Lampa.Noty.show('Вкажіть адресу сервера та ключ синхронізації');
            return;
        }
        var profile = getCubProfileKey();
        syncRequest('GET', '/timeline?profile=' + encodeURIComponent(profile), null, function (data) {
            var items = (data && data.items) || [];
            var local = (Lampa.Timeline && Lampa.Timeline.filename) ? readJsonStorage(Lampa.Timeline.filename(), {}) : {};
            items.forEach(function (item) {
                var old = local[item.hash];
                if (old && old.updated >= item.updated) return;
                item.received = true;
                if (Lampa.Timeline && Lampa.Timeline.update) Lampa.Timeline.update(item);
            });
            if (notify && Lampa.Noty) Lampa.Noty.show('Синхронізовано (' + profile + ')');
        }, function (code) {
            if (notify && Lampa.Noty) Lampa.Noty.show('Помилка синхронізації: ' + code);
        });
    }

    /* ===================== МЕРЕЖА, ASHDI ТА ПАРСИНГ ===================== */
    function isAndroidApp() {
        try {
            return typeof window.AndroidJS !== 'undefined' || !!(Lampa.Platform && Lampa.Platform.is && Lampa.Platform.is('android'));
        } catch (e) {
            return false;
        }
    }

    function isAshdi(url) {
        return /^https?:\/\/([a-z0-9-]+\.)*ashdi\.vip\//i.test(String(url || ''));
    }

    function decodeEntities(s) {
        return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, function (m, e) {
            if (e[0] === '#') {
                var code = (e[1] === 'x' || e[1] === 'X') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
                return isFinite(code) ? String.fromCharCode(code) : m;
            }
            var map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
            return map[e.toLowerCase()] || m;
        });
    }

    function stripTags(s) {
        return decodeEntities(String(s || '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    }

    function absUrl(href, host) {
        if (!href) return '';
        href = decodeEntities(String(href).trim());
        if (href.indexOf('//') === 0) return 'https:' + href;
        if (/^https?:\/\//i.test(href)) return href;
        return host.replace(/\/+$/, '') + '/' + href.replace(/^\/+/, '');
    }

    function fetchText(url, opts, done, fail) {
        opts = opts || {};
        var proxy = String(Lampa.Storage.get('my_proxy_url', '') || '').trim().replace(/\/+$/, '');
        var useProxy = !!(opts.useProxy && proxy);
        var target = useProxy
            ? (proxy + '/proxy?url=' + encodeURIComponent(url) + (opts.referer ? '&referer=' + encodeURIComponent(opts.referer) : ''))
            : url;

        var net = new Lampa.Reguest();
        net.timeout(15000);
        var headers = opts.headers || {};
        if (opts.referer) headers.Referer = opts.referer;

        var onOk = function (res) {
            done(typeof res === 'string' ? res : JSON.stringify(res || ''));
        };
        var onFail = function (err) {
            if (console && console.warn) console.warn('[my-lampa] fetch fail:', url, err);
            if (!useProxy && proxy) {
                return fetchText(url, { referer: opts.referer, headers: headers, body: opts.body, useProxy: true }, done, fail);
            }
            fail(err);
        };

        if (typeof net['native'] === 'function' && !useProxy) {
            net['native'](target, onOk, onFail, opts.body || false, { dataType: 'text', headers: headers });
        } else {
            net.silent(target, onOk, onFail, opts.body || false, { dataType: 'text', headers: headers });
        }
    }

    function normalizeQuery(s) {
        return String(s || '').replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').replace(/\s+/g, ' ').trim();
    }

    function parseSearchHtml(html, host, source) {
        var found = {};
        var re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
        var m;
        while ((m = re.exec(html))) {
            var hrefMatch = m[1].match(/\shref\s*=\s*["']([^"']+)["']/i);
            if (!hrefMatch) continue;
            var url = absUrl(hrefMatch[1], host);
            if (!/\/(\d+)-[^/]*\.html$/i.test(url)) continue;
            if (source.linkRe && !source.linkRe.test(url.replace(/^https?:\/\/[^/]+/, ''))) continue;

            var title = stripTags(m[2]);
            if (!title || title.length < 2) continue;
            if (!found[url]) found[url] = { url: url, title: title, source: source.id };
        }
        return Object.keys(found).map(function (k) { return found[k]; });
    }

    function searchSource(source, queries, done) {
        var host = String(Lampa.Storage.get('my_host_' + source.id, '') || source.host).replace(/\/+$/, '');
        var list = (queries || []).filter(Boolean);
        if (!list.length) return done([]);

        var idx = 0;
        var collected = {};

        function next() {
            if (idx >= list.length) {
                return done(Object.keys(collected).map(function (k) { return collected[k]; }));
            }
            var q = list[idx++];
            var body = 'do=search&subaction=search&search_start=0&full_search=0&result_from=1&story=' + encodeURIComponent(q);

            fetchText(host + '/index.php?do=search', {
                body: body,
                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }
            }, function (html) {
                parseSearchHtml(html, host, source).forEach(function (it) {
                    if (!collected[it.url]) collected[it.url] = it;
                });
                if (Object.keys(collected).length >= 5) {
                    return done(Object.keys(collected).map(function (k) { return collected[k]; }));
                }
                next();
            }, function () {
                next();
            });
        }

        next();
    }

    function resolveAshdi(url, pageUrl, done) {
        var direct = String(Lampa.Storage.get('my_ashdi_direct', true)) !== 'false';
        var referer = pageUrl || 'https://ashdi.vip/';

        fetchText(url, { referer: referer, useProxy: !direct }, function (text) {
            var m3u8 = (text.match(/https?:\/\/[^\s"'<>]+\.m3u8(?:\?[^\s"'<>]*)?/i) || [])[0];
            if (m3u8) {
                done({ title: 'Ashdi (HLS)', url: m3u8, isAshdi: true });
            } else {
                done({ title: 'Ashdi (плеєр)', url: url, isAshdi: true });
            }
        }, function (err) {
            if (console && console.warn) console.warn('[my-lampa] ashdi resolve failed:', url, err);
            done({ title: 'Ashdi (плеєр)', url: url, isAshdi: true });
        });
    }

    function extractStreamsFromPage(html, host) {
        var streams = [];
        var iframeRe = /<iframe\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi;
        var m;
        while ((m = iframeRe.exec(html))) {
            var src = absUrl(m[1], host);
            if (/youtube|youtu\.be|trailer/i.test(src)) continue;
            var ashdi = isAshdi(src);
            streams.push({
                title: ashdi ? 'Ashdi' : ('Плеєр (' + src.replace(/^https?:\/\//, '').split('/')[0] + ')'),
                url: src,
                isAshdi: ashdi
            });
        }

        var fileRe = /https?:\/\/[^\s"'<>]+\.(?:m3u8|mp4)(?:\?[^\s"'<>]*)?/gi;
        var seen = {};
        while ((m = fileRe.exec(html))) {
            if (!seen[m[0]]) {
                seen[m[0]] = true;
                var ashdiFile = isAshdi(m[0]);
                streams.push({
                    title: (ashdiFile ? 'Ashdi · ' : '') + (/\.m3u8/i.test(m[0]) ? 'HLS (Авто)' : 'MP4'),
                    url: m[0],
                    isAshdi: ashdiFile
                });
            }
        }
        return streams;
    }

    function parseHlsVariants(text, baseUrl, done) {
        if (/#EXT-X-MEDIA:.*TYPE=AUDIO.*URI=/.test(text)) return done([]);
        var lines = text.split(/\r?\n/);
        var byHeight = {};
        for (var i = 0; i < lines.length; i++) {
            var m = /^#EXT-X-STREAM-INF:.*RESOLUTION=\d+x(\d+)/.exec(lines[i]);
            var next = (lines[i + 1] || '').trim();
            if (m && next && next.charAt(0) !== '#') {
                try {
                    byHeight[m[1]] = new URL(next, baseUrl).href;
                } catch (e) {}
            }
        }
        var list = Object.keys(byHeight).sort(function (a, b) { return a - b; }).map(function (h) {
            return { title: h + 'p', url: byHeight[h] };
        });
        done(list);
    }

    /* ===================== ВІДТВОРЕННЯ ТА ЯКІСТЬ ===================== */
    function timelineFor(movie, season, episode) {
        var base = movie.original_title || movie.original_name || movie.title || movie.name || '';
        var key = episode ? [season, season > 10 ? ':' : '', episode, base].join('') : base;
        var hash = (Lampa.Utils && Lampa.Utils.hash) ? Lampa.Utils.hash(key) : key;
        var link = (Lampa.Timeline && Lampa.Timeline.link) ? Lampa.Timeline.link(movie, season, episode) : '';
        var view = (Lampa.Timeline && Lampa.Timeline.view) ? Lampa.Timeline.view(hash, link) : null;
        return { hash: hash, view: view };
    }

    function buildPlayerItem(title, stream, tl) {
        var item = { title: title, url: stream.url };
        if (tl && tl.view) item.timeline = tl.view;
        if (isAshdi(stream.url) && !isAndroidApp()) item.hls_type = 'native';
        return item;
    }

    function playStream(title, stream, tl, playlist) {
        var item = buildPlayerItem(title, stream, tl);
        var list = playlist || [item];
        Lampa.Player.play(item);
        Lampa.Player.playlist(list);
    }

    function openQualityAndPlay(title, stream, tl, back, playlist) {
        var url = stream.url;

        function showMenu(variants) {
            var items = [{ title: 'Авто', url: url }];
            if (variants.length) items.push({ title: 'Найкраща (' + variants[variants.length - 1].title + ')', url: variants[variants.length - 1].url });
            items = items.concat(variants);

            Lampa.Select.show({
                title: 'Якість — ' + title,
                items: items,
                onSelect: function (q) {
                    Lampa.Controller.toggle(back);
                    markViewed(tl.hash);
                    var chosenStream = { url: q.url, isAshdi: stream.isAshdi };
                    var list = playlist ? playlist.map(function (p, idx) {
                        if (idx !== 0) return p;
                        var nextItem = { title: p.title, url: q.url };
                        if (p.timeline) nextItem.timeline = p.timeline;
                        if (isAshdi(q.url) && !isAndroidApp()) nextItem.hls_type = 'native';
                        return nextItem;
                    }) : [buildPlayerItem(title, chosenStream, tl)];
                    playStream(title, chosenStream, tl, list);
                },
                onBack: function () { Lampa.Controller.toggle(back); }
            });
        }

        if (!/\.m3u8(\?|$)/i.test(url)) return showMenu([]);
        fetchText(url, { referer: isAshdi(url) ? 'https://ashdi.vip/' : '' }, function (text) {
            parseHlsVariants(text, url, showMenu);
        }, function () {
            showMenu([]);
        });
    }

    /* ===================== КОМПОНЕНТ ПОШУКУ ===================== */
    function MyParserComponent(object) {
        var scroll = new Lampa.Scroll({ mask: true, over: true, step: 250 });
        var html = $('<div class="my-parser"></div>');
        var movie = object.movie || {};
        var back = 'content';

        this.create = function () {
            var self = this;
            scroll.minus();
            html.append(scroll.render());
            self.activity.loader(true);

            var queries = [];
            [movie.title, movie.name, movie.original_title, movie.original_name].forEach(function (t) {
                var n = normalizeQuery(t);
                if (n && queries.indexOf(n) === -1) queries.push(n);
            });

            var isAnime = false;
            var genres = (movie.genre_ids || []).concat((movie.genres || []).map(function (g) { return g && g.id; }));
            if (genres.indexOf(16) >= 0 || String(movie.original_language || '').toLowerCase() === 'ja') isAnime = true;

            var activeSources = SOURCES.filter(function (s) {
                var v = Lampa.Storage.get('my_src_' + s.id, s.enabled);
                return v !== false && v !== 'false';
            });

            if (!isAnime) {
                var nonAnime = activeSources.filter(function (s) { return !s.anime; });
                if (nonAnime.length) activeSources = nonAnime;
            }

            var results = [];
            var left = activeSources.length;
            if (!left) {
                self.activity.loader(false);
                scroll.append($('<div style="padding:2em">Усі джерела вимкнено в налаштуваннях</div>'));
                self.activity.toggle();
                return html;
            }

            activeSources.forEach(function (src) {
                searchSource(src, queries, function (items) {
                    items.forEach(function (it) { it.sourceName = src.name; results.push(it); });
                    if (--left === 0) renderResults(results);
                });
            });

            function renderResults(list) {
                scroll.clear();
                var body = $('<div style="padding:1.5em"></div>');
                var heading = movie.title || movie.name || movie.original_title || movie.original_name || 'Пошук';
                var year = String(movie.release_date || movie.first_air_date || '').slice(0, 4);

                body.append($('<div style="font-size:1.4em;font-weight:700;margin-bottom:.3em">' + heading + (year ? ' (' + year + ')' : '') + '</div>'));
                body.append($('<div style="opacity:.7;margin-bottom:1.1em">Профіль CUB: ' + getCubProfileKey() + ' · Знайдено: ' + list.length + '</div>'));

                if (!list.length) {
                    body.append($('<div style="padding:1.5em;opacity:.75">Нічого не знайдено на активних джерелах. Спробуйте змінити дзеркало або увімкнути проксі в налаштуваннях.</div>'));
                }

                list.forEach(function (item) {
                    var row = $('<div class="selector" style="padding:.9em 1.2em;margin-bottom:.6em;border-radius:.6em;background:rgba(255,255,255,.08)"></div>');
                    row.append($('<div style="font-weight:700"></div>').text(item.title));
                    row.append($('<div style="opacity:.7;font-size:.9em"></div>').text(item.sourceName + ' · ' + item.url));
                    row.on('hover:enter', function () {
                        if (Lampa.Loading && Lampa.Loading.start) Lampa.Loading.start(function () { Lampa.Loading.stop(); });
                        fetchText(item.url, {}, function (pageHtml) {
                            if (Lampa.Loading && Lampa.Loading.stop) Lampa.Loading.stop();
                            var streams = extractStreamsFromPage(pageHtml, item.url);
                            if (!streams.length) return Lampa.Noty.show('Потоків не знайдено на сторінці');

                            var tl = timelineFor(movie);

                            Lampa.Select.show({
                                title: item.title,
                                items: streams.map(function (st, i) {
                                    return { title: st.title, subtitle: isViewed(tl.hash) ? 'Переглянуто' : '', idx: i };
                                }),
                                onSelect: function (sel) {
                                    var chosen = streams[sel.idx];
                                    var proceed = function (resolvedStream) {
                                        var orderedStreams = [resolvedStream].concat(
                                            streams.filter(function (_, idx) { return idx !== sel.idx; })
                                        );
                                        var orderedPlaylist = orderedStreams.map(function (st) {
                                            return buildPlayerItem(item.title + ' · ' + st.title, st, tl);
                                        });
                                        openQualityAndPlay(item.title, resolvedStream, tl, back, orderedPlaylist);
                                    };

                                    if (chosen.isAshdi && !/\.m3u8(\?|$)/i.test(chosen.url)) {
                                        if (Lampa.Loading && Lampa.Loading.start) Lampa.Loading.start(function () { Lampa.Loading.stop(); });
                                        resolveAshdi(chosen.url, item.url, function (resolved) {
                                            if (Lampa.Loading && Lampa.Loading.stop) Lampa.Loading.stop();
                                            proceed(resolved);
                                        });
                                    } else {
                                        proceed(chosen);
                                    }
                                },
                                onBack: function () { Lampa.Controller.toggle(back); }
                            });
                        }, function () {
                            if (Lampa.Loading && Lampa.Loading.stop) Lampa.Loading.stop();
                            Lampa.Noty.show('Не вдалося відкрити сторінку джерела');
                        });
                    });
                    body.append(row);
                });

                scroll.append(body);
                self.activity.loader(false);
                self.activity.toggle();
            }

            return html;
        };

        this.start = function () {
            Lampa.Controller.add(back, {
                toggle: function () {
                    Lampa.Controller.collectionSet(scroll.render());
                    Lampa.Controller.collectionFocus(false, scroll.render());
                },
                back: function () { Lampa.Activity.backward(); }
            });
            Lampa.Controller.toggle(back);
        };
        this.render = function () { return html; };
        this.pause = function () {};
        this.stop = function () {};
        this.destroy = function () { scroll.destroy(); html.remove(); };
    }

    /* ===================== НАЛАШТУВАННЯ ТА КНОПКА ===================== */
    function addSettings() {
        if (!Lampa.SettingsApi) return;

        Lampa.SettingsApi.addComponent({
            component: PLUGIN_ID,
            name: 'Мій парсер (UA)',
            icon: ICON_SETTINGS
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_cub_fallback_key', type: 'input', values: '', default: 'default' },
            field: { name: 'Резервний ключ профілю (якщо CUB не визначився)', description: 'Наприклад: me, wife, mom' }
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_ashdi_direct', type: 'trigger', default: true },
            field: { name: 'Ashdi напряму', description: 'Пробувати без проксі; при блокуванні підключиться проксі' }
        });

        SOURCES.forEach(function (src) {
            Lampa.SettingsApi.addParam({
                component: PLUGIN_ID,
                param: { name: 'my_src_' + src.id, type: 'trigger', default: src.enabled },
                field: { name: src.name, description: src.host }
            });
        });

        SOURCES.forEach(function (src) {
            Lampa.SettingsApi.addParam({
                component: PLUGIN_ID,
                param: { name: 'my_host_' + src.id, type: 'input', values: '', default: '' },
                field: { name: 'Дзеркало ' + src.name, description: 'За замовчуванням: ' + src.host }
            });
        });

        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_sync_url', type: 'input', values: '', default: '' },
            field: { name: 'Сервер синхронізації (опціонально)' }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_sync_key', type: 'input', values: '', default: '' },
            field: { name: 'Ключ синхронізації' }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_sync_now', type: 'button' },
            field: { name: 'Синхронізувати зараз' },
            onChange: function () { syncPull(true); }
        });
        Lampa.SettingsApi.addParam({
            component: PLUGIN_ID,
            param: { name: 'my_proxy_url', type: 'input', values: '', default: '' },
            field: { name: 'Свій проксі-сервер (опціонально)', description: 'Наприклад, твій Cloudflare Worker' }
        });
    }

    function addCardButton(e) {
        var render = e.object && e.object.activity && e.object.activity.render ? e.object.activity.render() : null;
        if (!render || !render.length) return;
        if (render.find('.my-family-btn').length) return;

        var btn = $('<div class="full-start__button selector my-family-btn">' + ICON_BTN + '<span>Мій UA</span></div>');
        btn.on('hover:enter', function () {
            Lampa.Activity.push({
                url: '',
                title: 'Мій UA (' + getCubProfileKey() + ')',
                component: 'my_family_parser',
                movie: e.data.movie,
                page: 1
            });
        });

        var torrent = render.find('.view--torrent');
        if (torrent.length) {
            torrent.before(btn);
        } else {
            var box = render.find('.full-start-new__buttons, .full-start__buttons').first();
            if (box.length) box.append(btn);
        }

        if (Lampa.Controller && Lampa.Controller.enabled && Lampa.Controller.enabled().name === 'full_start') {
            Lampa.Controller.toggle('full_start');
        }
    }

    function start() {
        Lampa.Component.add('my_family_parser', MyParserComponent);
        addSettings();

        if (Lampa.Timeline && Lampa.Timeline.listener) {
            Lampa.Timeline.listener.follow('update', function (e) {
                if (!e || !e.data || !e.data.road) return;
                syncQueue[e.data.hash] = {
                    hash: String(e.data.hash),
                    percent: e.data.road.percent,
                    time: e.data.road.time,
                    duration: e.data.road.duration,
                    updated: e.data.road.updated
                };
                if (!syncTimer) syncTimer = setTimeout(syncPush, 60000);
            });
        }

        if (Lampa.Player && Lampa.Player.listener) {
            Lampa.Player.listener.follow('destroy', function () {
                setTimeout(syncPush, 1000);
            });
        }

        Lampa.Listener.follow('full', function (e) {
            if (e.type === 'complite') addCardButton(e);
        });
    }

    if (window.appready) start();
    else Lampa.Listener.follow('app', function (e) {
        if (e.type === 'ready') start();
    });
})();
