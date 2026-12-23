# Синхронізація таймкодів для Lampa (версія 0.1)

## 1. Сервер (Cloudflare, безкоштовний план)
1. dash.cloudflare.com → Storage & Databases → D1 → створіть базу `lampa-sync`.
2. Workers & Pages → створіть Worker `lampa-sync`, замініть його код на `worker/worker.js`, натисніть Deploy.
3. У Worker: Bindings → додайте D1 database, ім'я змінної `DB`, база `lampa-sync`.
4. Settings → Variables and Secrets → Secret з іменем `KEY`. Значення: довгий випадковий рядок (30+ символів).
5. Скопіюйте адресу Worker (`https://lampa-sync.....workers.dev`).

Назви пунктів у панелі Cloudflare можуть трохи відрізнятися.

## 2. Плагін (GitHub Pages)
1. Файли лежать у репозиторії `SkelAFirsT/Lampa`.
2. Settings → Pages → Deploy from a branch → `main`, `/ (root)`.
3. У Lampa: Налаштування → Розширення → Додати плагін →
   `https://skelafirst.github.io/Lampa/plugin.js`, потім перезапустіть Lampa.

## 3. Налаштування
На кожному пристрої: Налаштування → Моя синхронізація → впишіть адресу сервера та ключ → «Синхронізувати зараз».

Ключ не записуйте в репозиторій.

## Обмеження версії 0.1
- Синхронізуються лише таймкоди (не список історії та не закладки).
- Одна спільна база на всі профілі.
- Прогрес прив'язується так само, як у самій Lampa (за назвою тайтлу і номером серії).

## Тестове джерело
`https://skelafirst.github.io/Lampa/demo.js` додає в меню пункт «Вільні фільми» (Blender Foundation, CC BY) з вибором якості. Сервер синхронізації для нього не потрібен.
