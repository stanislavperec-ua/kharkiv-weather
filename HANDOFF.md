# HANDOFF.md — Meteo Star

> Шпаргалка для входа в проект в новой сессии Claude.
> **Полная история проекта** — [PROJECT_STATUS.md](PROJECT_STATUS.md).
>
> **Дата обновления:** 1 декабря 2026
> **Текущая версия:** v1.65.0 (бот: закрытая RPC-точка `WeatherNow.now(lat, lon)` в конце bot/src/index.js для Service Binding; потребитель бот Svitlo, binding METEO / entrypoint WeatherNow; тест `TZ=UTC node scripts/test-weather-now.mjs`. Сайт не менялся. v1.64.2 ниже: автокалибровка дождя 45/15)
> **Состояние:** план «максимальной точности» (этапы 1–4) завершён и в проде; UI-апгрейд V1 (v1.56.0) завершён и в проде; проект в фазе накопления accuracy-данных — см. раздел 7

---

## 1. Цель проекта

Веб-агрегатор погоды для конкретной локации (Харьков и любая точка мира) с упором на **максимальную точность прогноза**. Использует усреднение 8 моделей Open-Meteo (7 физических + AIFS AI), с bias-калибровкой и взвешенным ансамблем на основе накопленных замеров. Telegram-бот для push-уведомлений по настраиваемым правилам. Всё на бесплатных сервисах (Open-Meteo, Cloudflare Workers free, GitHub Pages).

---

## 2. Контекст пользователя

**Стас** (Станислав Перец) — корпоративный юрист КНП в м. Південне Харьковской обл. Знает Python/Flask. Любит конкретику и пошаговую работу.

**Как работать:**
- Русский язык
- Тире `–` (en-dash), не `—` (em-dash)
- Пошагово: один шаг → подтверждение → следующий
- После каждого шага давать **кликабельные ссылки** (локалка / live / коммит / тег)
- **Деплой и push: автоматически, без вопросов** (изменено 10 июня 2026: «Подтверждаю и даю право делай сам автоматически»). После завершения И проверки этапа (тесты + смоук) Claude **сам** запускает `git merge → tag → push` → `cd bot && npx wrangler deploy` (если менялся `bot/`), затем health-check и ссылки. `wrangler login` сохранил токен локально. Непроверенное не выкатывать. Спрашивать только про опасное вне цикла: KV-миграции/удаление данных, секреты, broadcast, форс-пуши
- После правок поднимать локальный сервер сам: `python -m http.server 8765 --bind 127.0.0.1`
- Все изменения через feature-ветки: `feature/имя` или `fix/имя` → merge в main → тег → push

---

## 3. Текущее состояние (в production)

🌐 **Live:** https://meteo-star.github.io/kharkiv-weather/
🤖 **Bot:** [@MeteoStarBot](https://t.me/MeteoStarBot)
☁ **Worker:** https://meteo-star-bot.stanislav-perec.workers.dev
📦 **GitHub:** https://github.com/meteo-star/kharkiv-weather

**Что работает (v1.52.0):**
- Прогноз на 10 дней по 8 моделям с **weighted AVG** (вес = 1/MAE), **bias-correction**, **per-variable best** (🏆 отдельно для Tmax/Tmin/precip), **зелёное выделение** лидера в accuracy-таблице
- **Честные precip-метрики (v1.51.0):** точность осадков меряется по реальным мм из archive (ERA5/ERA5T), а не по вероятности-vs-прокси: `precipOccMiss` (% промахов «дождь/сухо», порог 0.5 мм, 1 − CSI) + `precipAmtMAE` (ошибка суточной суммы в мм). Только записи `actualSource='archive'`. В таблице: % промахов крупно + ±мм мелко. DevTools: `dumpPrecip()`
- **🎯 Smart-источник (v1.52.0):** per-variable веса (Tmax/Tmin/осадки — отдельные наборы, `w = 1/(err+ε)²` с shrinkage), температура членов дебиазится до смешивания (MOS-lite), мм-поля — взвешенная МЕДИАНА (не размазывает ливни). Зелёная main-кнопка в панели источников. Worker пишет `predictions.smart` в accuracy-записи — Smart сам доказывает себя в таблице. В боте Smart пока = avg (этап 4). DevTools: `dumpSmart()`
- **🎲 Ансамблевая вероятность осадков (v1.53.0):** Smart берёт вероятность дождя из настоящего ансамбля ECMWF ENS (ensemble-api.open-meteo.com, 51 член, бесплатно): p часа = доля членов с ≥0.1 мм, precip% дня = max почасовой доли, в модалке дня — строка «дождь в N% сценариев · P10–P90 мм». Сбой ансамбля → тихий fallback на веса моделей. Домен добавлен в CSP connect-src
- **🤖 Бот = Smart-экран (v1.54.0):** push'и для `source='smart'` агрегируются per-variable весами из KV (`getSmartConfig`: дебиаз температуры членов, медиана мм, precip-веса); precip_soon/rain_soon с окнами > 2ч у avg/smart-подписок берут вероятность из доли 51 сценария ECMWF ENS (`getEnsembleProbMap`, fc.ensP) — ансамбль 0% ВЕТИРУЕТ proxy-«mm→100%» (меньше ложных «скоро дождь»). Кэши per-grid на isolate (TTL 25 мин). Сбой KV/ансамбля → поведение как раньше. Тест: `scripts/test-bot-smart.mjs`
- **15-мин nowcast осадков** на hero — плашка «🌧 Дождь через ~30 мин» с 6 типами осадков (дождь / морось / снег / мокрый снег / ледяной дождь / гроза)
- **Реальный ground truth** в KV — бот каждую ночь в 05:00 UTC тянет наблюдения из Open-Meteo Archive (ERA5/ERA5T) и перезаписывает actual
- **Telegram-бот**: 6 типов правил, cron каждые 30 мин, веб-админка, magic-link `/login`, multi-account UI, групповые чаты, утренняя сводка с подразделами. Использует minutely_15 для precip_soon с windowHours ≤ 2. **i18n** на 16 языков (push'и приходят на родном языке юзера).
- **PWA** (iOS/Android), pull-to-refresh, sticky hero, dark+light темы
- **🌐 16 языков интерфейса** (v1.50.0): ru, uk, en, de, pl, cs, fr, it, es, ro, hu, sk, pt, nl, tr, el. Автодетект из `navigator.language` / `update.message.from.language_code`. iOS-style picker в Settings (3 кнопки RU/UK/EN + chevron на EN → bottom-sheet со всеми 16). Автосинк сайт↔бот при смене языка.

---

## 4. Ключевые файлы

| Файл | Что внутри |
|---|---|
| `index.html` | HTML-разметка, ~1000 строк |
| `app.js` | Вся клиентская логика, ванильный JS, **~19500 строк** (из них около 8000 строк: словарь I18N на 16 языков) |
| `style.css` | Liquid Glass UI, dark+light темы, responsive |
| `service-worker.js` | PWA cache strategies (network-first для HTML/JS, cache-first для assets) |
| `bot/src/index.js` | Cloudflare Worker, **~3300 строк**: webhook, команды бота, cron, accuracy-cron, HTTP API, закрытая RPC-точка `WeatherNow` (v1.65.0) |
| `bot/src/i18n.js` | **Словарь бота на 16 языков** + хелперы `t/tWhenStr/tPluralDays/tWindDir/tWeatherCodeLabel/tMoonName/tSourceFooter/detectLang` |
| `bot/wrangler.toml` | Конфиг Worker'а (account_id, KV bindings, cron, ADMIN_USER_ID) |
| `assets/scenes/` | 16 hero-фото (4 tod × 4 уровня облачности) |
| `admin.html` + `admin.js` | Веб-админка бота, защищена ADMIN_TOKEN |
| `PROJECT_STATUS.md` | Полная история и все уроки (1200+ строк) |
| `README.md` | Описание для GitHub |

**Ключевые JS-функции (app.js):**
- `parseAllModels(data, sources)` — парсит ответ Open-Meteo с 8 моделями
- `computeAverageForecast(forecasts, weights)` — взвешенный AVG
- `computeEnsembleWeights(modelIds)` — веса по 1/MAE
- `computeSmartWeights(modelIds, metric)` — per-variable веса Smart (α=2 + shrinkage), v1.52.0
- `computeSmartForecast(forecasts, modelIds)` — 🎯 Smart: дебиаз членов + per-variable веса + медиана мм, v1.52.0
- `applyBiasCorrection(forecast, srcId)` — bias-калибровка при отображении
- `nowcastInfo()` + `renderHeroNowcastHint()` — плашка nowcast
- `parseMinutely15(data)` — minutely-15 с поддержкой multi-model
- `downgradeWetHourlyConditions(hourly)` — синхронизация иконки часа с pmm
- `buildTodayOutlook(fc)` — строка-сводка «остаток дня + ночь» для hero/модалки (v1.55.0); helpers `remainingPrecipRange` (P25–P75 по моделям), `nightMinTemp`
- `renderDays(forecast)` — дни вертикальным списком строк (v1.56.0); `dayTempColor(tc)` — градиент по T для температурной полосы (общая шкала)
- `renderModalHourlyRow(d)` — почасовка в модалке дня вертикальным списком `.mh-*` (v1.56.0)
- `setupBottomDock()` — плавающий нижний док: scrollspy + клик-скролл + закрепление поверх контентных модалок (v1.56.0)

**Ключевые bot-функции:**
- `fetchWeather(lat, lon, sub)` — учитывает `sub.source` (AVG или одна модель)
- `averageHourlyMultiModel` / `averageMinutely15MultiModel` — агрегация для AVG (precipitation→mean, wc→max)
- `evaluateRule(rule, fc, sub)` — все 6 типов правил
- `findFirstWetMinutely(m15, windowMin, minMm, minProb, utcOffsetSec)` — 15-мин поиск для precip_soon ≤ 2ч
- `runCronCheck` / `runAccuracyCron` / `runObservationsCron` — cron-задачи
- `WeatherNow.now(lat, lon)` (v1.65.0): закрытая RPC-точка для других Worker-ов аккаунта через Service Binding (потребитель: бот Svitlo, binding `METEO`). Smart-температура текущего часа тем же путём, что сводка бота; кэш 15 мин / сбой 5 мин; держит ячейку в `acc:registry`. Тест: `TZ=UTC node scripts/test-weather-now.mjs`

---

## 5. Что недавно меняли (последние ~10 версий)

| Версия | Что |
|---|---|
| v1.35.0 | + ECMWF AIFS (AI-модель). Бот ECMWF 0.4° → 0.25° |
| v1.35.1 | Bias-correction по накопленным замерам (shrinkage + cap ±3°C) |
| v1.36.0 | Взвешенный AVG (w = 1/MAE), ACCURACY_STATE грузится до parseAllModels |
| v1.37.0 | Бот тянет ground truth из archive-api (вместо proxy от avg[0]) |
| v1.38.0 | Per-variable best (отдельный 🏆 для Tmax/Tmin/precip) |
| v1.39.0 | 15-мин nowcast плашка на hero (Open-Meteo minutely_15) |
| v1.40.0 | Бот использует minutely_15 для precip_soon с windowHours ≤ 2 |
| v1.40.1 | Fix: убран сбивающий «Без осадков 2 часа» при противоречии источников |
| v1.40.2 | Плашка различает дождь и снег по температуре |
| v1.41.0 | 6 категорий осадков (морось / мокрый снег / ледяной дождь / гроза) |
| v1.42.0 | Единый зелёный лидер в accuracy-таблице (без разделения AVG/модель) |
| v1.42.1 | Fix: иконки часов согласованы с реальным pmm (нет «дождя» при 0 мм/ч) |
| v1.42.2 | **CRITICAL fix**: nowcast плашка не работала с multi-model запросом — `parseMinutely15` искала голое поле, а API отдаёт с суффиксами моделей |
| v1.42.3 | **CRITICAL fix**: бот в Worker UTC парсил Open-Meteo local-times как UTC → все precip правила работали с окном в прошлое |
| v1.42.4 | Fix: whenStr UTC-дата + бот max→mean precipitation (как сайт) + storm требует cape ≥ 500 |
| v1.43.0 | Стрелки ‹ › и touch-swipe в почасовой ленте модалки дня |
| v1.43.1 | Footer «по данным X» в каждом уведомлении бота (avg / ECMWF / AIFS / GFS / ICON / GEM / JMA / Météo-France / UKMO) |
| v1.50.0 | **🌐 i18n релиз — 16 языков:** ru/uk/en + 13 новых (de/pl/cs/fr/it/es/ro/hu/sk/pt/nl/tr/el). Авто-detect, iOS-style picker, автосинк сайт↔бот через `/api/rules-set` body.lang, локализованный бот (`bot/src/i18n.js`), все push-уведомления и утренние сводки на родном языке. ~9000 переводов суммарно (сайт ~7000 + бот ~1100). RULE_DEFS, токены, alerts, aria-labels, единицы измерения — всё через `t()`. |
| v1.50.1 | **Hourly NOW-час: ярче подсветка + надёжное центрирование.** Подсветка текущего часа `.hour-cell.now` приведена к стилю `.day.today` (цианово-фиолетовый градиент, 3-слойное свечение, font-weight 700). Hover усилен. Центрирование при загрузке стало надёжным: флаг `_userScrolledHourly` (отслеживается через `wheel`+`touchmove`, без `pointerdown` чтобы случайный tap не отключал авто-центр) + 4 попытки центрирования (rAF×2 + 100/300/600 мс) ловят стабильный layout даже при медленных шрифтах или PWA cold-start. Ручной `scrollLeft` вместо `scrollIntoView` — mobile-friendly (не «утекает» в скролл страницы на iOS Safari, не зависит от поддержки `behavior:'instant'` который появился только в iOS 17.4). |
| v1.50.2 | **CRITICAL fix бота: уведомления о дожде в прошлом.** В `evaluateRule` для `rain_soon` и `precip_soon` (hourly-ветка с windowH > 2) цикл начинался с `i = nowIdx` — включая текущий час. В 14:30 cron видел mm в hourly[14:00] и слал «🌧 Скоро дождь сегодня в 14:00», хотя час уже на 30 мин прошёл. Фикс: `i = nowIdx + 1` — пропускаем текущий час, «скоро» по определению должно быть в будущем. Minutely-15-ветка (windowH ≤ 2) уже была корректной — там `findFirstWetMinutely` искала только в future минутах. Cooldown логика и `temp_below`/`temp_above`/`storm_alert` циклы НЕ менялись — для них включение текущего часа корректно. |
| v1.50.3 | **Precip cooldown 6ч→3ч + smart-reset на конец «дождевого эпизода».** Раньше после precip-уведомления бот замолкал на 6ч, даже если дождь закончился через 1ч и через 4ч начался новый — юзер не узнавал. Теперь: (1) cooldown precip_soon/rain_soon = 3ч; (2) в cron каждый тик evaluateRule вызывается даже в cooldown, и если осадков в окне НЕТ (fired=false) — `lastFired[ruleKey]` чистится, давая следующему дождю мгновенное уведомление. Защита от спама сохранена: если дождь идёт непрерывно — fired=true → cooldown не сбрасывается → spam-проверка работает. `temp_*`/`storm_alert`/`dry_streak` НЕ менялись (их cooldown логично долгий). |
| v1.51.0 | **Этап 1 «Честные осадки».** Старая precip-метрика была циклической: прогноз вероятности сравнивался с прокси от ансамбля (avg-прогноз дня-0), а не с фактом — AVG структурно выигрывал, модели без probability (AIFS/MF/JMA/UKMO) не участвовали вовсе. Теперь: `precipOccMiss` (% промахов «дождь/сухо», порог 0.5 мм, как 1 − CSI — сухо-сухо дни не считаются) + `precipAmtMAE` (ошибка мм/сутки) — обе только по `actualSource='archive'` (реальные ERA5-наблюдения, сервер копил мм с v1.37). `precipScoreOf()` на °C-шкале → входит в `accuracyComposite` → автоматически чинит и веса AVG. Окно записей 30→60 (сайт + бот). UI: ячейка осадков «N% ± X.Xмм», легенда-пояснение, ключи ×16 языков. `dumpPrecip()` в DevTools. Тест: `scripts/test-precip-metrics.mjs` (12 ассертов на реальном коде + живые данные). **Результат на проде:** Харьков — лидер осадков AVG (28.6%), Південне — лидер ECMWF (20% vs 33.3% у AVG); старый рейтинг показывал AVG лидером везде → гипотеза об артефакте подтверждена. |
| v1.56.0 | **UI-апгрейд V1 (3 этапа из PLAN_UI_UPGRADE.md, одна ветка `feature/day-rows`, мерж после всех этапов).** (1) Дни вертикальным списком строк (`renderDays`→`.day`/`.dr-*`): температурная полоса на ОБЩЕЙ шкале min/max всех дней (`dayTempColor`-градиент), маркер текущей t° на «Сегодня», полоска согласия `.dr-conf`, осадки %+мм, клик→`openModal`. (2) Почасовка в модалке дня вертикальным списком (`renderModalHourlyRow`→`.mh-*`): мини-полоса позиции t° в диапазоне дня, осадки+интенсивность, ветер; прошедшие часы приглушены, текущий — неон; убраны табы метрик+стрелки/swipe; сохранена Smart-строка ансамбля. (3) Плавающий нижний док (`setupBottomDock`/`#bottomDock`): 4 якоря Сейчас/Часы/Дни/Ещё, `dock.*`×16, неон активного, scrollspy (rAF-линия), клик→`window.scrollTo`+коррекция под sticky-шапку, закреплён поверх контентных модалок (день/ветер/осадки/давление/влажность, z-1300, `body.dock-modal-pinned`)/скрыт над утилитарными, стекло прозрачное без заливки `blur 4px`@supports, `html{overflow-anchor:none}`. + fix стрелок графика осадков (`renderPrecipChart`→`updateScrollArrows` после ширины). **Уроки:** backdrop-filter не рендерится в headless-превью (проверять стекло на реале); Chart.js CDN в превью не грузится; `position:fixed`+скролл — `window.scrollTo`, не `scrollIntoView` (body overflow-y:auto). SW v1.56.0-ui-upgrade. |
| v1.55.2 | **Fix: подсветка активного источника в панели при загрузке.** Hero показывал «по данным Smart», а в панели «Источник прогноза» подсвечивалось «Среднее». `renderSourceButtons()` (зовётся из `applyAll()` при загрузке/смене языка) синхронизировал `active` только для кнопок моделей в гриде; состояние `#mainSrcBtn`/`#smartSrcBtn` выставлялось лишь в `selectSource()` по клику, а у `#mainSrcBtn` класс `active` зашит в HTML. Фикс: `renderSourceButtons()` теперь синхронизирует и main/smart-кнопки с `currentSourceId` (чинит и двойной хайлайт для сохранённой модели). SW v1.55.2-source-picker-active. |
| v1.55.1 | **i18n-фикс: hero-плашка точности + добивка hardcoded-строк ×16.** Плашка «🏆 X обходит среднее» (`renderHeroAccuracyHint`, 8 фраз) была захардкожена по-русски на всех 16 языках. Аудит нашёл ещё: `_langPickerTitle` (switch → ro/hu/sk/pt/nl/tr/el падали в русский default!), `shortMetricUnit` («мм»/«гПа» в табе давления), пыльца («ч/м³»), тултип грозы («+Nч»), fallback-метки аккаунтов («Группа/Чат»). Всё вынесено в ключи (`accuracy.hint.*`, `settings.langPickerTitle`, `unit.*.short`, `pollen.unit`, `storm.hoursAhead`, `account.*`) и переведено ×16. Озвучка (`spokenTemp`) уже имела ветки на все 16 языков — не трогали. Проверено ru/en/el. SW v1.55.1-i18n-accuracy-hint. **Урок:** функции, добавленные до расширения списка языков, копят hardcoded — периодически аудитить грепом backtick-шаблонов/присваиваний с кириллицей. |
| v1.55.0 | **Строка-сводка «остаток дня + ночь» в карточке «Сейчас».** Под feels-строкой hero (и в модалке дня «СЕГОДНЯ») — строка вида «дождь до 19:00 · 0.3–3.2 мм · ночью до +18°». `buildTodayOutlook(fc)`: тайминг осадков (идёт → «до HH:00»; сухо → «до HH:00 сухо»; иначе «осадков не ожидается»; дождь/снег/осадки по T мокрых часов) + сумма мм межквартильным диапазоном P25–P75 по 8 моделям (`remainingPrecipRange`, не min–max — отсекает конвективный выброс) + минимум T ближайшей ночи (`nightMinTemp`). Окно — от NOW_HOUR до конца суток. Рендер в `renderHeroAndMetrics` (`#heroOutlook`), следует за источником. Локализация ×16 (`outlook.*`). SW v1.55.0-today-outlook. |
| v1.54.6 | **Устойчивость к отказу Open-Meteo (инцидент 11.06.2026 продолжился/повторился).** Диагностика прямыми curl: `api.open-meteo.com/v1/forecast` отдавал HTTP 000 (обрыв/вис) на 2 из 3 попыток, тяжёлый 8-модельный запрос висел 30с; при этом air-quality / archive / ensemble / geocoding поддомены отвечали мгновенно — лежал именно forecast-хост. v1.54.5 (best_match) не спасал: сегодня дох и лёгкий запрос. Два фикса: **(1)** `fetchOpenMeteoResilient` — ретрай forecast-запроса (heavy и degraded best_match) ТОЛЬКО на быстрых обрывах (<3с, cors/5xx); таймаут 15с и 4xx не ретраим (медленный обрыв = хост лёг, ретраи лишь множат спиннер). **(2)** Stale-cache фоллбек: при полном отказе и пустом `ACTIVE_FORECAST_BY_MODEL` — `loadForecastCacheRaw` (без TTL) поднимает последний прогноз, баннер `stale` «Прогноз не обновлён · последний прогноз от HH:MM» (`apiErr.staleTitle`/`apiErr.stale` ×16), `lastSuccess`=время кэша (footer честный). Повторный неудачный refresh держит `stale` (не откатывается к CORS), пока данные старше TTL. Деградированный/stale не кэшируется и не пишется в accuracy. Проверено в живой инцидент: ретраи в network-логе (3 попытки), stale-баннер на скрине, i18n в 7 языках, SW v1.54.6. |
| v1.54.5 | **Degraded-fallback (инцидент Open-Meteo 11.06.2026, ~07:00–11:00+ UTC+3).** Деградация была ИЗБИРАТЕЛЬНОЙ: лёгкие запросы отвечали (медленно), тяжёлый multi-model (8 моделей × 17 переменных × 10 дней) висел бесконечно → 15с-таймаут → юзер видел «не удалось загрузить» и на ПК, и на телефоне (к ~11:00 инцидент углубился до 503 на всё; ensemble-api жил всё время — отдельная инфраструктура). Фикс: при падении тяжёлого запроса `refreshForecast` пробует лёгкий `best_match` (одна модель, те же переменные) → `byModel = { avg: parsed }` (остальные источники откатываются через getForecast), баннер «Упрощённый прогноз» (`apiErr.degradedTitle`/`apiErr.degraded` ×16). Деградированный результат НЕ кэшируется и НЕ пишется в accuracy — следующий refresh снова пробует полный. Оба пути мертвы → прежний баннер ошибки. Проверено end-to-end в живой инцидент (тяжёлый падал по-настоящему, best_match — канон через перехват fetch). Урок: внешний API может отказывать ЧАСТИЧНО — по тяжести запроса; держать лёгкий запасной путь. |
| v1.54.4 | **Гроза-индикатор: подтверждение вместо одиночного сигнала (фидбек юзера «откуда гроза, если нет дождя»).** `stormRiskLevel` давал «умеренный» (2) от ГОЛОГО CAPE 800–1500 — жарким летом он висит сутками (это запас энергии, не гроза), вся 48ч-полоса горела оранжевым + баннер «Гроза идёт сейчас». Вторая причина: wc 95/96/99 — это MAX по 8 моделям, один outlier красил баннер (бот это чинил ещё в v1.42.4, сайт — нет). Теперь уровни ≥2 требуют: грозовой код → CAPE ≥ 500; голый CAPE → влажностный сигнал (p ≥ 30% или pmm ≥ 0.1). Иначе кап на уровень 1, чья легенда ровно об этом: «возможны отдалённые грозы, без осадков». Попутно закрыта дыра: CAPE > 2500 при LI ≥ −6 проваливался мимо всех веток в «нет риска». Баннер автоматически честный (требует уровень ≥2 в 6ч). Тест: `scripts/test-storm.mjs` (10 ассертов на реальном коде). |
| v1.54.3 | **Плитка «Осадки» = остаток дня (фидбек юзера 11.06, скрин 10:07).** Плитка показывала «80% · ~0.5 мм · слабый дождь», а график «Детали осадков» — ровный ноль: % брался за ВЕСЬ день (today.precip), а fallback-мм при сухом остатке подставлял полносуточный precipSum — «воскрешая» прошедший утренний дождь. Теперь все три числа плитки (%, мм, пик) — с NOW_HOUR до конца суток (то же окно, что у графика); fallback на полные сутки удалён (мм честно 0, «возможен слабый дождь» при prob ≥30% даёт precipIntensityKey). Зоны ответственности: карточка дня «СЕГОДНЯ» = весь день, плитка = остаток дня, nowcast hero = 2 часа. Проверено симуляцией NOW_HOUR (10:00/22:00/0:00) на реальных данных. **Попутное наблюдение:** при интенсивном тестировании api.open-meteo.com временно троттлит IP (429 без CORS-заголовков → в браузере «cors network»); ensemble-api на отдельной квоте. Graceful fallback'ы подтверждены в бою: при сбое основного fetch'а — кэш, при сбое ансамбля — веса моделей. |
| v1.54.2 | **Человеческие формулировки атрибуции (фидбек юзера).** «Ансамбль ECMWF» непонятен простому пользователю. `precip.byEns` → «по вариантам прогноза (всего {n})», `precip.ensNote` → «Вероятность = доля вариантов прогноза с осадками (всего {n})» ×16 языков — в стиле одобренной v1.53.1 строки модалки дня. Закреплённый урок: в UI вместо мет-терминов (ансамбль, члены, перцентили, ECMWF) — язык сценариев: «N из M вариантов прогноза». |
| v1.54.1 | **Семантика плитки осадков (фидбек юзера со скринов).** Smart с честной ансамблевой вероятностью обнажил старый баг: `precipDescKey` мапил ВЕРОЯТНОСТЬ на слова интенсивности («80% шанс мороси» → «сильный дождь» при 0.2 мм). Заменён на `precipIntensityKey(peakMm, totalMm, probPct)`: <1 мм/ч слабый, <4 умеренный, ≥4 сильный; мм~0 + prob≥30% → новый ключ «возможен слабый дождь». Попутно: подпись плитки была ru-hardcode для всех 16 языков → ключ `metric.rain.peakSub` ×16. Атрибуция ансамбля на «сегодня»: суффикс плитки «· ансамбль ECMWF (всего 51)» (`precip.byEns`) + строка в «Детали осадков» (`precip.ensNote`, #precipEnsNote, только Smart). Числительные ru/uk — паттерном «(всего {n})» (урок v1.53.1 повторился!). Проверка «график vs почасовые плитки»: оба читают один `getForecast(currentSourceId)` — расхождения на скринах юзера = разные ИСТОЧНИКИ между скринами (AVG mean размазывает 14–18ч, Smart медиана концентрирует в 17ч) и разные МЕТРИКИ (% вероятность vs мм/ч), не баг. |
| v1.54.0 | **Этап 4 «Синхронизация бота».** Push'и совпадают со Smart-экраном сайта. (1) `fetchWeather(..., env)`: для `source='smart'` агрегация per-variable весами из KV — `getSmartConfig` строит из записей локации tempW/maxW/minW/precW + эффективные дебиазы (`smartEffBias`); `averageHourlyMultiModel`/`averageDailyMultiModel` получили smart-режимы: температура — взвешенный mean с вычетом bias члена (почасовая — biasMid, упрощение midpoint vs интерполяция сайта), мм — взвешенная МЕДИАНА (daily precipitation_sum для smart — медиана вместо консервативного max), probability — precip-веса. `avg` НЕ тронут (без smartCfg код идентичен старому — регрессия покрыта тестом). (2) Ансамблевая вероятность в правилах: `runCronCheck` прикрепляет `fc.ensP` (карта время→% из 51 сценария ECMWF ENS, `getEnsembleProbMap`, forecast_days=3) для avg/smart-подписок с precip-правилами окна > 2ч; в `evaluateRule` rain_soon/precip_soon hourly-ветки prob берётся из ensP, и КЛЮЧЕВОЕ: ensP=0 ветирует proxy-правило «prob=0 + mm≥порога → 100%» (раньше один фантомный mm-выброс в mean заставлял слать «скоро дождь»; теперь нужно чтобы хоть {minProb}% сценариев реально видели дождь). Кэши per-grid (TTL 25 мин < cron 30 мин) — N подписок в одной точке не дёргают KV/API повторно. Все сбои → graceful: smartCfg=null → mean, ensP=null → старая логика. Сайт не менялся. Тест: `scripts/test-bot-smart.mjs` — 17 ассертов на реальном коде (включая «ensP=80 → fired с prob из ансамбля», «ensP=30 < порога → молчим»). Lead-корзины отложены (см. план, пункт 5). |
| v1.53.1 | **Человеческая формулировка ансамблевой строки.** Фидбек юзера: «51 членов» и «(P10–P90)» непонятны даже владельцу, не говоря о стороннем пользователе. Ключ `modal.precipBand` переписан ×16 языков: «Осадки в {p}% из {n} вариантов прогноза · скорее всего {lo}–{hi} мм за день». Заодно «дождь» → «осадки» (зимой это снег). Урок: технические термины метеорологии (члены ансамбля, перцентили) не выносить в UI — переводить на язык сценариев («N из M вариантов»). |
| v1.53.0 | **Этап 3 «🎲 Ансамблевая вероятность осадков».** Smart-источник берёт вероятности дождя из настоящего ансамбля ECMWF ENS (51 член: контрольный + 50 возмущённых) через ensemble-api.open-meteo.com (бесплатно, без ключа, +1 параллельный запрос в refreshForecast). `fetchEnsemblePrecip` + `parseEnsembleHourly`: p часа = доля членов с ≥0.1 мм/ч; precip% дня = max почасовой доли (зеркало семантики precipitation_probability_max); `precipBand {pDay, p10, p50, p90, members}` — квантили суточных сумм по членам. `computeSmartForecast(…, ensemble)`: override только вероятностей, мм-поля остаются медианой моделей. Выравнивание по startDate (фетчи у полуночи могут разъехаться → ансамбль пропускается). В модалке дня — строка «🎲 дождь в N% сценариев · P10–P90 мм» (ключ `modal.precipBand` ×16, только Smart, скрыта на сухих днях). CSP: + ensemble-api.open-meteo.com в connect-src (без этого fetch молча блокировался — найдено смоуком). AVG не тронут. Тест: `scripts/test-ensemble.mjs` (23 ассерта + live). **Живой пример:** завтра Харьков — ансамбль 82% сценариев с дождём (P50 = 1.2 мм), детерминированная вероятность была 23% — ансамбль вскрывает недоуверенность. Бот-часть (precip_soon по доле членов) перенесена в этап 4 — обе правки в evaluateRule, делать вместе. |
| v1.52.0 | **Этап 2 «🎯 Smart-источник».** Не «среднее» и не «жёсткий выбор лучшей модели», а per-variable заострённый ансамбль: для Tmax / Tmin / осадков — СВОИ веса `w = 1/(err+ε)²` (α=2; err осадков = precipScore из v1.51.0). Защиты: <3 замеров → медианный вес, <половины моделей с данными → uniform, глобальный shrink к uniform до 10 замеров (анти-winner's-curse). Температура членов дебиазится ДО смешивания (effectiveBias модели, MOS-lite; осадки не дебиазим — мм-bias не копится, prob-bias построен на legacy-прокси). Часовые t взвешиваются интерполированной смесью Tmin/Tmax-весов по позиции часа в суточном ходе (как bias-интерполяция). Мм-поля (pmm, precipSum) — взвешенная МЕДИАНА (1 ливень-выброс из 8 не размазывается в «морось везде»; pmmMax сохраняет сигнал для UI). `parseAllModels` → `result.smart` (try/catch → fallback avg). UI: зелёная main-кнопка `#smartSrcBtn` (i18n `sources.smartTitle/.smartSub` ×16, имя «Smart» language-neutral), грид моделей фильтруется по `s.model`. **Worker:** зеркальные функции (`smartStatsFromRecords` / `smartWeightsWorker` / `computeSmartDayWorker`, формулы синхронны с app.js!) пишут `predictions.smart` в каждую новую accuracy-запись → Smart копит собственные замеры и появляется в таблице точности через ~3 дня. `sub.source='smart'` принимается (footer «🎯 Smart»), но cron пока считает его как avg — этап 4. DevTools: `dumpSmart()` (веса по параметрам + дебиазы). Тест: `scripts/test-smart.mjs` (18 ассертов сайт+воркер на реальном коде + живые веса). **Живые веса (21 gt):** Харьков — Tmax: AIFS 20%, Tmin: AIFS 27%, осадки: AIFS 22%/MF 21%; Південне — Tmax: GEM 24%, Tmin: AIFS 27%, осадки: ECMWF 28% — три разных лидера по трём параметрам, ровно сценарий юзера. |

---

## 6. Что пробовали и не сработало (предостережения)

1. **RainViewer-blend для 0-2ч nowcast** (планировался v1.39) → не пошло: их free API даёт только тайлы (PNG), точечной интенсивности нет. Чтобы получить мм/ч в точке нужен tile-pixel sampling — хрупко. Заменено на **Open-Meteo minutely_15** (тот же endpoint, без ключа, 15-мин шаг). Работает.

2. **Google GraphCast** (`gfs_graphcast025`) — у Open-Meteo сейчас не публикует данных (null для всех 10 дней). Не использовать пока. Если когда-то заработает — добавим как 9-ю модель.

3. **«Без осадков 2 часа» плашка** (v1.39) → убрана в v1.40.1. Срабатывала при противоречии источников (minutely сухо, hourly дождь) и сбивала пользователя. Корректный случай «дождь скоро закончится» покрывает kind='now' с endsTs.

4. **Bot AVG с `max precipitation`** (v1.30-v1.42.3) → консервативная логика «лучше предупредить лишний раз» на практике давала false positives (1 outlier-модель растягивала окно дождя на весь день). В v1.42.4 синхронизировано с сайтом — `mean`.

5. **`new Date('2026-05-25T11:00').getTime()` в Cloudflare Worker** → парсится как UTC, не как локальное время. В Worker всегда добавлять `+ utcOffsetSec * 1000` при сравнении с timestamps из Open-Meteo (это локальные строки без `Z`). Везде где есть `new Date(times[i])` или `now.toISOString().slice(0,10)` — проверять offset. См. v1.42.3, v1.42.4.

6. **`stormByCode` без cape** → одна outlier-модель с кодом 95-99 (max wc по моделям) триггерила «гроза прогнозируется» при отсутствии реальной нестабильности. В v1.42.4 добавлено требование `cape ≥ 500` для code-based триггера.

7. **Не использовать `icon → icon_eu` миграцию** — `icon_seamless` (текущий) сам автоматически берёт ICON-EU для Европы. Менять имя модели не надо.

---

## 7. Следующий шаг

**План «режим максимальной точности» ЗАВЕРШЁН** (4 этапа, все на free tier, согласован 10 июня 2026, закрыт 11 июня v1.51.0→v1.54.2). Проект в фазе **накопления данных** — активной разработки не требуется.

**Что происходит само (без участия):**
- 04:00 UTC ежесуточно — Worker пишет прогнозы всех моделей + AVG + Smart в accuracy-записи KV (предсказания на T+1/T+2)
- 05:00 UTC — Worker перезаписывает actual реальными наблюдениями ERA5/ERA5T (archive-api), T-8…T-2
- каждые 30 мин — cron правил бота (push'и smart-подписок считаются smart-весами, precip-правила — по доле 51 сценария ансамбля)

**Что сделать при следующем заходе (через ~3-7 дней от 11 июня):**
1. Открыть [таблицу точности](https://meteo-star.github.io/kharkiv-weather/) — строка «Smart» должна появиться (копит замеры с ночи 11 июня) и со временем обойти AVG и одиночные модели. Если Smart систематически ХУЖЕ AVG спустя 2+ недели — пересмотреть SMART_ALPHA (2 → 1.5) или дебиаз.
2. В DevTools: `dumpSmart()` (веса по параметрам), `dumpPrecip()` (честные precip-метрики), `dumpAccuracy()`.
3. Решить, брать ли что-то из отложенного (пункт 5 ниже, ML/MOS, UX-backlog).

| Этап | Что | Статус |
|---|---|---|
| 1. Честные осадки | precip-метрики по реальным мм (occurrence + amount) вместо вероятности-vs-прокси | ✅ v1.51.0 |
| 2. Режим «🎯 Smart» | per-variable веса (Tmax/Tmin/precip — отдельные наборы) с заострением `w = 1/(err+ε)²` + shrinkage; взвешенная **медиана** для мм-полей; дебиаз членов до смешивания; Smart как источник рядом с AVG, Worker пишет его в accuracy-записи — докажет себя в таблице через ~3 дня | ✅ v1.52.0 |
| 3. Ансамблевая вероятность дождя | Open-Meteo **Ensemble API**: ECMWF ENS 51 член. P(дождь) = доля членов (час: ≥0.1 мм; день: max почасовой доли), полоса P10–P90 сумм в модалке дня. Только Smart-источник, graceful fallback | ✅ v1.53.0 (сайт) |
| 4. Синхронизация бота | per-variable веса в push'ах для smart-подписок + ансамблевая вероятность в precip-правилах (avg/smart, окна > 2ч), ансамбль ветирует proxy-100% | ✅ v1.54.0 |
| 5. Lead-корзины (отложено) | predictions на D+1…D+5 с полем lead, статистика D1–2 / D3–5. **Сознательно отложено:** требует смены структуры записей (несколько lead'ов на дату ломает date-ключёвый merge на сайте и × N раздувает KV/трафик), а на текущих ~25 записях per-bucket-статистика — чистый шум. Возвращаться при ≥120 записях (≈4 месяца накопления) | ⏸ |

Контекст решения (анализ 10 июня): жёсткий «выбор самой точной модели per параметр» отвергнут — на ~27-60 замерах разница топ-1/топ-2 внутри шума, лидер скачет (winner's curse). Заострённый per-variable ансамбль сходится к лучшей модели, когда разрыв реален, и остаётся ансамблем, когда модели неразличимы.

Известные ограничения (приняты): ERA5 — реанализ ~31 км, конвективные ливни в точке может размазывать (для occurrence ≥0.5 мм приемлемо); `todayIso()` на сайте — UTC-дата (00:00–03:00 по Харькову локальный fallback пишет actual на вчера; сервер авторитетен — не горит); ML/MOS-постпроцессинг отложен до накопления сезона данных.

Backlog из UX (не в фокусе): 🌫 уведомления при высоком AQI, 📅 calendar export (.ics), ⛈ storm_approaching с минутной точностью.

---

## 8. Доступы и секреты

**Cloudflare:**
- Account ID: `d9f70cbb1ffaec068c5c15d96a450132`
- KV namespaces: SUBSCRIPTIONS (`74dcbaee...`) / PAIRING (`e1e50578...`) / STATS (`32f4dd2c...`)
- Secrets (в репо НЕТ, загружаются через `wrangler secret put`): `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `ADMIN_TOKEN`
- Деплой: `cd bot && npx wrangler deploy`
- Логи: `cd bot && npx wrangler tail`
- Cron: `*/30 * * * *` + accuracy в 04:00 UTC + observations в 05:00 UTC

**Telegram:**
- Bot: `@MeteoStarBot`
- Admin user_id: `151252296` (Стас)

**Git:**
- Email для коммитов: `265459095+stanislavperec-ua@users.noreply.github.com`
- Локальный путь: `C:\Users\User\projects\kharkiv-weather`

---

## 9. Команды бота

**Юзер:** `/start`, `/help`, `/status`, `/location <город>`, `/pair <код>`, `/login`, `/unpair`, `/stop`

**Группы:** `/setup` (только админ/creator группы)

**Админ (`userId=151252296`):** `/admin_stats`, `/admin_list`, `/admin_broadcast`, `/admin_ban`, `/admin_unban`, `/admin_test`, `/admin_cron` (принудительный обход), `/admin_accuracy_cron`, `/admin_obs_cron` (archive-api сейчас), `/admin_cooldowns` (когда сработают правила), `/admin_summary_test` (отладка утренней сводки)

---

## 10. Локальный запуск

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Открыть http://127.0.0.1:8765/

**DevTools-функции для отладки** (window-scope):
- `dumpAccuracy()` — все накопленные предсказания и факты
- `dumpBias()` — raw vs effective bias по моделям
- `dumpWeights()` — текущее распределение весов в AVG
- `dumpPrecip()` — честные precip-метрики: occMiss / amtMAE / score (v1.51.0)
- `dumpSmart()` — per-variable веса Smart + применяемые дебиазы членов (v1.52.0)
- `resetAccuracy()` — полная очистка истории (для тестов)
- `mergeAccuracyKeys()` — слить все KV-ключи в текущий (fallback при смене координат)

**Тесты (извлекают реальные функции из app.js / bot, без дублирования логики):**
- `node scripts/test-precip-metrics.mjs` — precip-метрики: 12 ассертов + живые данные (Харьков + Південне)
- `node scripts/test-smart.mjs` — Smart: 18 ассертов (веса/медиана/дебиаз/воркер-синхронность) + живые Smart-веса
- `node scripts/test-ensemble.mjs` — ансамбль: 23 ассерта (квантили/парсер/override в Smart) + живой прогноз ENS
- `node scripts/test-bot-smart.mjs` — бот: 17 ассертов (smart-агрегация с дебиазом/медианой, регрессия avg, evaluateRule с fc.ensP — вето и fire)
- `node scripts/test-storm.mjs` — гроза-индикатор: 10 ассертов (подтверждение кода CAPE'ом, голый CAPE без влаги → уровень 1, дыра CAPE>2500)

---

## 11. Стек технологий

- **Frontend:** чистый HTML/CSS/JS (без npm, без сборщиков). Chart.js + Leaflet через CDN с SRI.
- **Hosting:** GitHub Pages
- **Backend (для бота):** Cloudflare Workers free tier + KV
- **Внешние API (все бесплатные, без ключей):**
  - `api.open-meteo.com/v1/forecast` — 8 моделей + minutely_15
  - `archive-api.open-meteo.com/v1/archive` — ERA5/ERA5T для ground truth
  - `air-quality-api.open-meteo.com/v1/air-quality` — AQI + пыльца
  - `geocoding-api.open-meteo.com/v1/search` — поиск городов
  - `nominatim.openstreetmap.org` — reverse-геокодинг
  - `tilecache.rainviewer.com` — тайлы радара (только UI)
  - `embed.windy.com` — iframe прогноза 72ч
