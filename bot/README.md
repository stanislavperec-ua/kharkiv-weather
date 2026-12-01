# Meteo Star Bot

Telegram-бот для push-уведомлений Meteo Star. Развёрнут как Cloudflare Worker.

## Архитектура

```
Telegram ──webhook──▶ Cloudflare Worker (этот код)
                       │
                       ├─ KV: SUBSCRIPTIONS  (подписки)
                       ├─ KV: PAIRING        (коды привязки к веб-фронту)
                       └─ KV: STATS          (статистика)

Cron (каждые 30 мин) ─▶ Worker.scheduled() ─▶ для каждой подписки:
                       │
                       1. fetch Open-Meteo по координатам
                       2. apply rules
                       3. если matched && не firing-cooldown → sendMessage
                       4. обновить lastFired в KV
```

## Установка (один раз)

### 1. Логин в Cloudflare

```powershell
cd bot
npm install
npx wrangler login
```

Откроется браузер — подтверди доступ.

### 2. Создание KV namespaces

```powershell
npx wrangler kv namespace create SUBSCRIPTIONS
npx wrangler kv namespace create PAIRING
npx wrangler kv namespace create STATS
```

Каждая команда выведет id. Вставь их в `wrangler.toml` вместо `REPLACE_ME_AFTER_kv_namespace_create`.

### 3. Сохранение секретов

```powershell
npx wrangler secret put TELEGRAM_BOT_TOKEN
# Введи токен от @BotFather, нажми Enter

npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
# Введи случайную строку (32+ символов). Используется для верификации
# что POST /webhook реально пришёл от Telegram.
```

Сгенерировать случайный секрет:
```powershell
[guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N')
```

### 4. Деплой

```powershell
npx wrangler deploy
```

Wrangler выведет URL вида:
```
https://meteo-star-bot.<your-subdomain>.workers.dev
```

### 5. Регистрация webhook в Telegram

```powershell
node scripts/set-webhook.js `
  https://meteo-star-bot.<your-subdomain>.workers.dev `
  1234567890:ABC-... `
  <тот же secret что в шаге 3>
```

### 6. Проверка

В Telegram открой своего бота и напиши `/start`. Должен ответить.

## Разработка

```powershell
npm run dev      # локальный сервер на http://localhost:8787
npm run tail     # стрим логов задеплоенного Worker'а
npm run deploy   # передеплой
```

## Команды бота

### Для всех:
- `/start` — подписаться (создаёт запись в KV SUBSCRIPTIONS)
- `/help` — список команд
- `/status` — твоя подписка
- `/location <город>` — сменить локацию (через Open-Meteo geocoding)
- `/stop` — отписаться

### Только для админа (ADMIN_USER_ID в wrangler.toml):
- `/admin_stats` — статистика дня
- `/admin_list [N]` — последние N подписок
- `/admin_broadcast <текст>` — рассылка всем
- `/admin_ban <chat_id>` — заблокировать
- `/admin_unban <chat_id>` — разблокировать
- `/admin_test <chat_id>` — тестовое сообщение

## RPC entry point `WeatherNow` (v1.65.0)

A named entry point for other Workers of the same Cloudflare account. It has no HTTP route, so it is not reachable from the internet: only a Worker with a Service Binding to it can call it.

Caller side (`wrangler.toml` of the calling Worker):

```toml
[[services]]
binding = "METEO"
service = "meteo-star-bot"
entrypoint = "WeatherNow"
```

```js
const r = await env.METEO.now(49.8913, 36.021);
// { ok: true, source: "smart", t: -6.2, feels: -10.3, code: 3, tMin: -8.3, tMax: -3.1,
//   hour: "2026-12-01T09:00", utcOffsetSec: 7200, cell: "49.9_36.0", samples: 58,
//   credit: "Open-Meteo.com, CC BY 4.0", at: 1796111000147 }
```

- `t` is the Smart temperature of the current hour, the same value the bot's own summary shows as "now" (`fetchWeather` with source `smart`, hour picked by `findNowIdx`). `feels` and `code` are from the same hour, `tMin`/`tMax` are today's local daily values. Numbers are rounded to 0.1.
- `source` is `smart` when `getSmartConfig` returned a config for the cell and `avg` when it returned null (KV read failed). A cell without accuracy data still reports `smart` with `samples: 0`: its weights are uniform, so the value equals the plain mean.
- `cell` is the 0.1° accuracy cell, `samples` the number of its records with observations.
- Never throws. Invalid coordinates give `{ ok: false, error: "invalid_coords" }`; Open-Meteo failures, bad data or a 10 s timeout give `{ ok: false, error: "upstream" }`.
- Answers are cached in memory per point (lat/lon rounded to 2 decimals): 15 minutes for a good answer, 5 minutes for a failure.
- Each computation keeps the point's cell in `acc:registry` (through `registerAccuracyLocation`, at most every 12 hours), so the daily accuracy cron keeps the cell's Smart weights fresh even if nobody opens the point on the site.
- Test: `TZ=UTC node scripts/test-weather-now.mjs [path-to-acc-cell.json]`.

## Структура подписки в KV

Ключ: `sub:<chat_id>` (например `sub:151252296`)

```json
{
  "chatId": 151252296,
  "userId": 151252296,
  "username": "stanislav",
  "firstName": "Stanislav",
  "lat": 49.9,
  "lon": 36.21,
  "name": "Высокий",
  "lang": "ru",
  "rules": [
    { "type": "rain_soon", "windowHours": 3 },
    { "type": "morning_summary", "hour": 7, "minute": 30 }
  ],
  "createdAt": "2026-05-17T...",
  "banned": false,
  "lastFired": {
    "rain_soon": "2026-05-17T08:00:00Z"
  }
}
```

## Лимиты Cloudflare Free tier

- 100,000 запросов/день (Worker invocations)
- KV: 100,000 reads/day, 1,000 writes/day, 1 GB storage
- Cron Triggers — бесплатно
- Webhook от Telegram — каждый update = 1 invocation

С запасом для ~100 подписок при cron каждые 30 мин:
- 48 cron-запусков/день × 100 подписок × 1 fetch погоды × 1 write = ~5000 writes/day ❗

Если упрёмся в лимит writes — group fetches по близким координатам.

## TODO (фазы Б2-Б5)

- [ ] Б2: cron-логика — реальная проверка правил каждые 30 мин
- [ ] Б3: UI настройки правил в самом приложении (Settings → Уведомления)
- [ ] Б4: полные admin-команды (уже частично)
- [ ] Б5: групповые чаты, веб-админка
