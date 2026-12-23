/* Моя синхронізація таймкодів для Lampa. Версія 0.1 */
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

    function request(method, path, body, done, fail) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, setting('my_sync_url').replace(/\/+$/, '') + path, true);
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

        request('GET', '/timeline', null, function (data) {
            apply(data.items || []);

            var local = Lampa.Storage.get(Lampa.Timeline.filename(), {});
            Object.keys(local).forEach(function (hash) { remember(hash, local[hash]); });

            push(function () {
                if (notify) Lampa.Noty.show(Object.keys(queue).length ? 'Не все відправлено' : 'Таймкоди синхронізовано');
            });
        }, function (code) {
            if (notify) Lampa.Noty.show('Помилка синхронізації: ' + code);
        });
    }

    function settings() {
        Lampa.SettingsApi.addComponent({
            component: 'my_sync',
            name: 'Моя синхронізація',
            icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9a8 8 0 0114-3l2 2M20 15a8 8 0 01-14 3l-2-2M20 3v5h-5M4 21v-5h5"/></svg>'
        });

        [['my_sync_url', 'Адреса сервера'], ['my_sync_key', 'Секретний ключ']].forEach(function (p) {
            Lampa.SettingsApi.addParam({
                component: 'my_sync',
                param: { name: p[0], type: 'input', values: '', default: '' },
                field: { name: p[1] },
                onChange: function () { sync(false); }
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
