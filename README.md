# Family Media для Lampa (версія 0.9)

Основний плагін: `family-media.js`. Адреса для Lampa: `https://skelafirst.github.io/Lampa/family-media.js`.

## 1. Сервер (Cloudflare, безкоштовний план)
1. dash.cloudflare.com → Workers & Pages → Create application → Import a repository → підключіть GitHub і виберіть `Lampa`.
2. Назва проєкту: `lampa-sync`. Натисніть Deploy. Базу D1 буде створено за файлом `wrangler.jsonc`.
3. У Worker: Settings → Variables and Secrets → Add → тип Secret, ім'я `KEY`, значення: випадковий рядок із 30+ символів.
4. Скопіюйте адресу Worker (`https://lampa-sync.....workers.dev`).

Якщо база не створилась сама: створіть D1 у Storage & Databases і додайте прив'язку з іменем `DB` у Bindings.

## 2. Плагін (GitHub Pages)
1. Файли лежать у репозиторії `SkelAFirsT/Lampa`.
2. Settings → Pages → Deploy from a branch → `main`, `/ (root)`.
3. У Lampa: Налаштування → Розширення → Додати плагін →
   `https://skelafirst.github.io/Lampa/family-media.js`, потім перезапустіть Lampa.

## 3. Налаштування
На кожному пристрої: Налаштування → Family Media → впишіть адресу сервера та ключ → «Синхронізувати зараз».

Ключ не записуйте в репозиторій.

## Обмеження версії 0.2
- Синхронізуються таймкоди та історія переглядів (не закладки). Якщо CUB сам синхронізує акаунт, історію веде він.
- Дані розділяються за акаунтом CUB та його профілем. Назву профілю можна задати вручну. Один пристрій краще закріпити за однією людиною, бо локальний прогрес Lampa без CUB спільний.
- Прогрес прив'язується так само, як у самій Lampa (за назвою тайтлу і номером серії).

## Тестове джерело
`https://skelafirst.github.io/Lampa/demo.js` додає в меню пункт «Вільні фільми» (Blender Foundation, CC BY) з вибором якості. Сервер синхронізації для нього не потрібен.

## Мої відео (films.json)
У картці фільму чи серіалу є кнопка «Family Media». Вона шукає тайтл у `films.json`.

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
