# Моя база для Lampa (версія 0.6)

Основний плагін: `base.js`. Адреса для Lampa: `https://skelafirst.github.io/Lampa/base.js`.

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
   `https://skelafirst.github.io/Lampa/base.js`, потім перезапустіть Lampa.

## 3. Налаштування
На кожному пристрої: Налаштування → Моя синхронізація → впишіть адресу сервера та ключ → «Синхронізувати зараз».

Ключ не записуйте в репозиторій.

## Обмеження версії 0.2
- Синхронізуються лише таймкоди (не список історії та не закладки).
- Профіль задається в налаштуваннях кожного пристрою. Один пристрій краще закріпити за однією людиною, бо локальний прогрес Lampa без CUB спільний.
- Прогрес прив'язується так само, як у самій Lampa (за назвою тайтлу і номером серії).

## Тестове джерело
`https://skelafirst.github.io/Lampa/demo.js` додає в меню пункт «Вільні фільми» (Blender Foundation, CC BY) з вибором якості. Сервер синхронізації для нього не потрібен.

## Мої відео (films.json)
У картці фільму чи серіалу є кнопка «Мої відео». Вона шукає тайтл у `films.json`.

Серіал записується так:

```json
{
  "type": "tv",
  "title": "Назва як у картці",
  "titles": ["Інша назва", "Original name"],
  "episodes": [
    { "season": 1, "episode": 1, "url": "https://ваш-сервер/s1e1.m3u8" }
  ]
}
```

Замість назв можна вказати `"tmdb": номер` тайтлу.

### Кілька джерел та озвучок
Замість `url` у фільму чи серії вкажіть список `variants`:

```json
{ "season": 1, "episode": 1, "variants": [
  { "source": "Домашній сервер", "voice": "Українська", "url": "https://ваш-сервер/uk.m3u8" },
  { "source": "Домашній сервер", "voice": "Оригінал", "url": "https://ваш-сервер/ja.m3u8" }
] }
```
