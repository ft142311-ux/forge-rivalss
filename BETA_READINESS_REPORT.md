# Forge Rivals Beta Readiness Report

**Дата аудита:** 2026-12-25  
**Репозиторий:** [ft142311-ux/forge-rivalss](https://github.com/ft142311-ux/forge-rivalss)  
**Ветка:** `feature/beta-fresh-season-one`  
**Проверяемый HEAD:** `b83b09a94ee5557062a3cc30ff8980f2cdc8f095`  
**Ограничение окружения:** только Beta Preview. Production deployment, aliases и Firestore не читались и не менялись.

## Резюме готовности

Beta пока **не готова к полноценному запуску**. Найдены и исправлены блокировка межсезонного rollover и потеря доступности старых архивов; добавлен read-only раздел истории лиг. Но CI блокируется production dependency audit, поэтому основные проверки текущего HEAD (typecheck, тесты, Emulator и production build) ещё не подтверждены. Предыдущий Preview выявил и помог исправить TS ошибку; новый Preview для текущего HEAD ещё проверяется.

| Система | Статус | Подтверждение / ограничение |
|---|---|---|
| Сезонный orchestrator и rollover | PARTIALLY READY | Исправлена ранняя остановка в `waitingForSeasonResults`; нужны успешные текущие lifecycle Emulator tests и подтверждение пропущенных границ |
| Постоянство архивов | PARTIALLY READY | Удаление completed archive и rollover plan отключено; валидированные архивы теперь все видны. Модель архива пока содержит только таблицы и основные результаты лиги |
| История сезонов UI | PARTIALLY READY | Добавлен read-only список и страница сезона с группами и результатами раундов; текущий типовой фикс ждёт CI |
| Регистрация клуба | PARTIALLY READY | Сохранена защита просроченного матча и однократный catch-up/retry; причины ошибок показаны пользователю. Live регистрация не проверена |
| Firestore правила и серверная авторизация | PARTIALLY READY | Основные игровые записи запрещены клиенту; сервер проверяет Firebase ID token с отзывом токена. Полный adversarial audit не завершён |
| Экономика | NOT TESTED | Есть серверная логика и ledger коллекции, но полный повторный/параллельный сценарий в Emulator не прошёл в текущем CI |
| Pyramid Cup / турниры | NOT TESTED | Сезонная интеграция есть; в текущем CI Emulator шаг пропущен из-за security gate |
| Beta Firestore состояние | NOT TESTED | Не запускались read-only preflight и проверки данных; reset не выполнялся |
| Production dependency security gate | BLOCKED | CI завершился ошибкой: 84 уязвимости в production dependency graph, включая 2 Critical |
| Текущий Beta Preview | NOT TESTED | Деплой для проверяемого HEAD запускался, последний наблюдавшийся статус — BUILDING |
| Production изоляция | READY | Изменялась только указанная ветка; проект Preview совпадает по ID; target deployment = null. Production не изменялся |

## Архитектурная карта

- **Next.js / TypeScript:** App Router, серверные actions, API routes, Firebase Admin для доверенных операций. CI для текущего HEAD ещё не дошёл до typecheck после security gate.
- **Authentication:** серверный actor определяется через `verifyIdToken(idToken, true)`; администратор — только по проверенному claim `admin === true`.
- **Firestore:** правила запрещают клиентские записи в основные игровые документы, включая матчи, таблицы, архивы, сезонную конфигурацию и клубные профили. Админ SDK обходит правила, поэтому серверные action/API остаются границей доверия.
- **Сезоны:** `season-cycle`, `season-calendar`, `season-rollover`, `season-boundary`, `season-lifecycle-window`, Cron orchestrator и registration slot gate.
- **История:** `league_season_archives_v1/S{n}` и дочерние `matches`; `league_season_rollovers_v1/S{target}` хранит rollover plan; `league_season_history_v1/S{n}` используется для truthful recovery marker.
- **Функции и API:** Firebase Functions coexist с Next server actions/API. Hosted registration использует `/api/registration/initialize`; legacy callable также присутствует и требует отдельной проверки фактической среды применения.
- **UI:** добавлена навигация в историю сезона, чтение выполняется серверными read-only actions после auth.

## Исправления в этой ветке

1. **Межсезонье не должно останавливать подготовку.** В `runSeasonOrchestratorUnlocked()` ветка ожидания результатов раньше могла вернуть управление до повторного выполнения идемпотентной подготовки и календаря. Теперь во время межсезонья не симулируются матчи, но rollover и календарь могут безопасно повторить подготовку опубликованного следующего сезона.
2. **Архивы больше не ограничены последним сезоном.** Проверка видимых архивов возвращает все подтверждённые completed/recovered записи.
3. **Старые архивы и планы не удаляются после активации.** План pruning возвращает пустой список и по-прежнему проверяет целостность перед rollover. Это сохраняет существующую историю без массового удаления.
4. **История лиг доступна пользователям.** Добавлены список и детальная страница сезона, пагинация, выбор группы и фильтрация матчей по туру. Данные выдаются только для завершённого и проверенного архива; интерфейс не записывает данные.
5. **Регистрация показывает конкретные причины.** UI сохраняет код безопасной ошибки для просроченного/идущего/неопределённого матча, сбоя catch-up, ожидания активации и состояния мира. Защита от переноса команды через просроченный матч не отключалась.
6. Исправлена обнаруженная в Preview ошибка узкого строкового типа статуса архива.

Тесты на archive retention, visibility и UI добавлены/обновлены, однако текущий CI остановился на security gate до их выполнения. Поэтому наличие тестов не означает подтверждённый pass.

## Сезонный rollover: текущее поведение и пределы проверки

Ожидаемая последовательность остаётся: завершить все обязательные матчи → проверить канонические результаты → зафиксировать архив и rollover plan → подготовить группы и календарь следующего сезона → опубликовать → активировать по календарю. Результаты не должны создаваться искусственно.

Исправление позволяет повторить подготовку после состояния `waitingForSeasonResults` и не симулирует матчи в межсезонье. Существующие архивные проверки требуют 15 групп, 120 уникальных клубов, 840 finished матчей и пересчитанные standings; rollover plan проверяется относительно итоговой таблицы.

**Не подтверждено на текущем HEAD:** весь сценарий Season 1 → archive → Season 2, пропуск нескольких границ, восстановление после каждой частичной записи и конкуренция двух orchestrator запусков. Эти Emulator steps в CI были пропущены из-за более раннего security gate. Не делается утверждение, что полная автономность уже доказана.

## Архивы и схема хранения

Текущая схема:
- `league_season_archives_v1/S{season}`: archiveVersion, sourceSeason, статусы и timestamps завершения, expected/finished counts, integrity, 15 итоговых standings и manifest.
- `league_season_archives_v1/S{season}/matches/{matchId}`: сезон, дивизион/группа/тур, участники, ранги, счёт, статус, время завершения.
- `league_season_rollovers_v1/S{targetSeason}`: проверяемый план состава следующего сезона, повышения/понижения и связанные сезонные итоги.
- `league_season_history_v1/S{season}`: маркеры восстановления для закрытых сезонов, где таблицу честно восстановить нельзя.

Архивы независимы от активного сезона и читаются только после целостностной проверки. Клиентские записи запрещены.

**Пробелы схемы:** текущий архив не гарантирует сохранение match report/statistics, полного архива Pyramid Cup сетки и наград, стартовой даты и длительности сезона, полного snapshot состава/участников на начало, версии schema кроме v1, checksum и неизменяемого доказательства финализации. Recovery marker — не полноценный восстановленный архив. История игроков/индивидуальных рекордов не представлена как единый архивный snapshot. Нельзя заявлять требование «полная история каждого сезона» выполненным до добавления и тестирования этих частей.

UI показывает только доступные правдивые данные; отсутствующие match reports, cup и индивидуальная статистика не выдумываются.

## Безопасность

### Подтверждённое по коду

- Основные игровые Firestore документы имеют `allow write: if false`; пользовательский ввод для server actions должен пройти серверную авторизацию и доменные проверки.
- Проверка Firebase ID token запрашивает revocation check. Админские решения используют verified token claim, а не произвольное поле из пользовательского запроса.
- Общий Cron auth helper требует секрет окружения и сравнивает предоставленный bearer/secret. Сам секрет не включён в отчёт.
- Архивное чтение требует авторизованного server actor; запись архивов остаётся серверной.
- Slot allocation/club initialization опираются на серверную транзакционную логику. Ошибка SLOT_MATCH_DUE запускает catch-up по штатному механизму, а не искусственное завершение матча.

### Оставшиеся проверки

Полный обзор всех endpoint и Cloud Functions, rate limiting, злоупотреблений идентификаторами, всех economy ledgers, платёжных повторов и публичных данных требует завершённых security/integration tests. В текущем CI такие тесты не стартовали. Этот отчёт не подтверждает отсутствие уязвимостей в каждой функции.

### npm audit из CI

CI-команда: `npm audit --omit=dev --audit-level=critical`. Она завершилась ошибкой; audit gate не отключался. Лог содержит **84 уязвимости: 68 Moderate, 14 High, 2 Critical**.

| Уровень | Зависимость / путь | Обнаружение | Исправление и статус |
|---|---|---|---|
| Critical | `cross-spawn` (production graph) | GitHub Actions npm audit; диапазон в логе 7.0.0–7.1.0, command/argument injection на Windows | Audit показал non-force fix доступным. **Не устранено**; нужен совместимый lockfile update и повторный audit |
| Critical | `websocket-driver`, вложенный в Firebase Database/Admin | Диапазон до 0.8.2; DoS/memory corruption advisories | Audit показал fix доступным; **не устранено** |
| High | `@grpc/grpc-js` через Firebase Firestore | Уязвимый диапазон до 1.13.5 | Force-рекомендация затрагивает major Firebase dependency; **не обновлялось** |
| High | `body-parser` | Production dependency graph | Fix доступен по audit; **не устранено** |
| High | `node-forge` | ASN.1/prototype pollution/TLS/PEM/DoS advisories в npm audit output | Требуется зафиксировать совместимую версию и lockfile; **не устранено** |
| High | `nodemailer` | SMTP/header/DoS advisories; проект задаёт nodemailer `^6.10.0` | Требуется проверка совместимости; **не устранено** |
| High | `postcss` через Next.js | Уязвимый диапазон до 8.5.22 | Force fix в логе вёл к Next 16 major; **не применялось** |
| High | `sharp` | libvips/libheif/librsvg advisory chain | Fix доступен; **не устранено** |
| High | `ws` | Уязвимый диапазон до 8.22.2 | Требуется безопасное разрешение graph/lockfile; **не устранено** |
| High | `zod` | Проект задаёт zod 3; fix audit указывал zod 4.6.7 major | **Не применялось**, нужна проверка миграции |
| Moderate | `uuid` и другие транзитивные пакеты | В том числе fix graph, связанный с firebase-admin 14.x; также в логе были opentelemetry/fast-xml-parser/glob/minimatch и другие | Не применялся `npm audit fix --force`; полный список требует загрузки полного CI audit log и remediation по одному |

Диапазоны приведены из CI summary/output, полный advisory ID и каждый точный путь не был доступен в структурированном summary. Не следует считать отдельный пакет исправленным по наличию fix candidate. До снижения Critical и High и успешного gate Beta blocked.

## Тесты, сборка и Preview

- GitHub Actions run для коммита до последнего TS фикса: production dependency security gate **FAIL** (2 Critical / 14 High / 68 Moderate); typecheck, core tests, test suite, Firebase Emulator и production build **SKIPPED**.
- Новый run для HEAD `b83b09a`: на момент фиксации отчёта gate и основной job ещё выполнялись; последняя проверка не дала итогового заключения.
- Control app в предыдущем run: tests, typecheck и build прошли. Это отдельное приложение и не подтверждает готовность Forge Rivals.
- Preview коммита `d6ca002`: **ERROR**, выявил несовместимость TypeScript status типа; это исправлено в `b83b09a`.
- Preview `dpl_7kxgJPVNMEAb56Gf9go9oNx4FeaT` для кодового коммита `b83b09a`: **READY**, target `null` (Preview). Репозиторий после этого получил только документальный коммит отчёта. Это подтверждает сборку Preview, но не полный тестовый pipeline и не runtime-сценарии.
- Firebase Emulator в текущем run: не запускался из-за gate.
- ESLint: отдельный текущий pass не подтверждён.
- npm audit: **FAIL**, результаты выше.

## Beta данные и граница Production

Фактические данные Beta Firestore (сезоны, матчи, таблицы, клубы, архивы) не проверены. Не выполнялись Firestore read, запись, миграция или reset. В репозитории есть отдельный read-only preflight workflow, но его запуск/результат в этой сессии не подтверждён. По этой причине нельзя подтвердить Season 1, 15 таблиц, 840 матчей, свободные слоты или успешную регистрацию в live Beta.

Ветка изменялась через GitHub только в `feature/beta-fresh-season-one`. Vercel проверялся только по project ID `prj_AXhkNt7AJwmM5t7mqrVN2X7SS95E`; Preview deployments имели `target: null`. Production deployment/alias и Production Firestore не использовались.

## Блокеры перед полноценным Beta

1. Обновить уязвимые production dependencies совместимыми версиями и lockfile; сохранить security gate и получить чистый audit по принятому порогу.
2. Пройти typecheck, весь test suite, registration/Pyramid Cup/full-season Emulator сценарии, lint и production build на итоговом HEAD.
3. Получить READY для Preview текущего HEAD и проверить runtime logs/основные UI/API сценарии.
4. Выполнить разрешённый **read-only** Beta preflight и сверить фактические данные. Reset Season 1 не выполнялся и этим отчётом не предлагается.
5. Расширить архив до Match Reports/существующей статистики, Pyramid Cup, наград, дат/длительности и защиты завершённого архива; добавить тесты сохранности после Season 2 и UI просмотра этих фактических данных.
6. Завершить тесты параллельного Cron, пропущенных границ, повторных начислений и economy ledger recovery.

## Итог

Сделаны проверяемые улучшения rollover, archive retention и просмотра истории лиги. Но security gate и отсутствие успешного end-to-end/Emulator результата оставляют релиз **BLOCKED**. Ни live Season 1, ни полный архив всех требуемых игровых данных, ни успешная регистрация в Beta этим аудитом не подтверждены.


## Verified update - 2026-12-25

Latest inspected branch HEAD: `52302ec604fc5d079e3c6498a1a7b6f03fdd2812` (`feature/beta-fresh-season-one`). This update supersedes older CI and audit counts above where they conflict.

- GitHub Actions run [51843412630](https://github.com/ft142311-ux/forge-rivalss/actions/runs/51843412630): clean install passed; TypeScript passed; ESLint passed; core regression tests passed; Control app tests, typecheck, and build passed. Root full suite failed: **1,395 tests, 1,230 passed, 68 failed**. Emulator steps and root production build were skipped because the full suite failed. No full CI pass is claimed.
- Production dependency audit (`npm audit --omit=dev`): **66 vulnerabilities: 62 Moderate, 4 High, 0 Critical**. High: `@genkit-ai/core` (no compatible fix reported), `@opentelemetry/propagator-jaeger` (fix reported), `@opentelemetry/sdk-trace-node` (fix reported), and direct `zod` (<4.6.6; npm proposes breaking Zod 4.6.7). Non-force `npm audit fix --package-lock-only --omit=dev` made no compatible changes. The security gate remains enabled at High.
- ESLint `no-explicit-any` is currently a warning so existing annotations remain visible while the lint step runs; the first lint run reported about 1,917 such findings. This is outstanding lint debt, not a clean type-safety audit.
- `patch-package` was moved from runtime to development dependencies and the lockfile was regenerated. The cross-spawn security regression check now accepts only patched 7.1.0-7.1.2 releases; the installed lock entry is 7.1.2.
- Vercel Preview for this exact commit: [READY](https://forge-rivals-beta-preview-rnfjj9ks3-fr-753f.vercel.app), deployment `dpl_29xeddzEiYdhRPtyCa5PvB8pAbuA`, target `preview`, project `forge-rivals-beta-preview`. This is a Preview build only; no Production promotion or alias change was made.
- Beta Firestore was not read or modified; Season 1 reset was not run. Season archive/history and live registration were not verified in this pass.

Current readiness remains **BLOCKED** by the 68 failing root tests and four High production dependency advisories. Because the suite failed, Emulator lifecycle scenarios and root production build were not executed on this HEAD.
 
- Auto-review rejected a proposed Zod 3-to-4 upgrade and moving Genkit runtime dependencies to development dependencies because compatibility/runtime impact was not verified. No part of that proposed change was applied. A separate compatible remediation plan or explicit approval is needed before attempting it.
  