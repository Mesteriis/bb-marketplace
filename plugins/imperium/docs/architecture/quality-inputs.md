# C-QUALITY-1. Снимок входов P7-05b (D120, T743)

## Обязанности сторон

Контракт охватывает все функции index.ts на 4a7fab0b6. Недоверен каждый аргумент данных после разбора из БД, адаптера и вызова другим кодом плагина, включая вложенные объекты, Proxy и геттеры. Проверка гарантирует согласованное использование полученных значений. Она не устанавливает подлинность содержимого Proxy. Вызывающий удостоверяет происхождение и полноту истории, diff, полномочия, личность и Decision. Передаёт именно удостоверенные данные, без смены источника между авторизацией и вызовом. Входные ссылки сами полномочий не дают. UnitOfWork, Tx, встроенные операции среды и код модуля доверены. Форму прочитанных данных и согласованность истории проверяет quality.

## Одно чтение

Один контекст снимка на вызов для всех аргументов данных. До предметной проверки получить собственные простые значения по схеме ниже. На каждый затребованный ключ объекта по его идентичности ровно один запрос собственного дескриптора, включая отсутствие, длину и индексы. Сохранять результат и для повторных ссылок между аргументами, в том числе при разных проекциях. Для строгих объектов один список собственных ключей, отказ при лишнем или исчезнувшем ключе. Не читать поля через get, has, spread, преобразование в JSON или повторную рефлексию. Не вызывать аксессоры. Допускаются записи с прототипом Object.prototype или null. Поля данных копировать рекурсивно в собственные записи и массивы без прототипа поставщика. Обязательные поля из прототипа, аксессор вместо поля, цикл на пути схемы, не тот тип и исключение при извлечении дают штатный отказ по таблице. Допускается прекратить чтение при первой ошибке. Проверки схемы, сообщения, выход, расчёт, SQL и событие используют только копию. Ни одна исходная ссылка на объект данных не выходит из нормализации, даже для неизменившейся записи.

Массив — Array.isArray, собственная целая длина 0…4294967295, собственные data-дескрипторы всех индексов от 0 до length−1. Копировать только их значения. Методы, итераторы, подклассы и прочие свойства массива игнорировать. Ловушки Proxy могут вернуть корректный дескриптор, тогда его первое значение и есть факт. Если ловушки get/has бросают, но не были вызваны, это само по себе не отказ. Бросок реально используемых операций, включая ownKeys, getPrototypeOf, getOwnPropertyDescriptor и проверку отозванного Proxy, перехватывать только на границе данных. Не превращать сбой Tx, SQL, commit или ошибку расчёта в отказ формы.

## Схема

Без аннотации поле — непустая после trim строка без приведения, N — безопасное целое ≥0, V — безопасное целое ≥1, B — boolean, ? допускает отсутствие или undefined, [] — плотный массив, + — непустой массив. K принимает М, К, С, Р. Неописанные поля вне строгих записей не копировать. Для необязательного nullable-текста U допускаются строка, null или отсутствие/undefined, последнее нормализуется в null.

- E строгая запись — id, task_id, level (claimed/found_in_code/verified_by_run/unverified), applicability (current/needs_review/reaffirmed/superseded), applicability_reason:U, superseded_by:U, covers_paths:строка[]+ канонических относительных путей, env_fingerprint, requirement_ids:строка[]+, contract_rev_id, source_commit, test_version, artifact_hash:U, node_id, thread_node_id, thread_id, profile_rev_ids:строка[]+, effective_config_hash, environment строго {bb_version,sdk_version,host_version}, command, started_at:N, finished_at:N, result (pass/fail/not_run/blocked/inconclusive), log_ref:U, executor, limits, simulated:B, assessed_candidate:U, reaffirmation? строго {by,at:N,reason,at_commit,evidence_id,contract_rev_id,env_fingerprint,test_version}. Все инварианты EvidenceSchema сохраняются, включая порядок времени, лог запуска, замену и связь решения с записью.
- F = {base_sha,candidate_sha,changed_paths:строки[],contract_rev_id,env_fingerprint,test_version}. Каноничность путей diff проверять на копии отдельно. A = {id,profile_id?,attempt_id?}. R = {reviewer:A,taskAuthor:A,reason,at:N,facts:F}.
- P = {id,task_id,version:V,text}. S = {task_id,candidate_sha,states:current/current_or_reaffirmed,live_pass:B,criterion?:P}. L = {criterion_id,criterion_version:V,criterion_text}.
- New = {id,task_id,text,mandatory:B,obligation_kind?:K}. C = New плюс version:V, changed_by:строка либо null. Только для чтения в представлении задачи и его отдельном C отсутствие mandatory означает true. T = {task_id,candidate_sha,criteria:C[],evidence:{record:E,covers:L[]}[]}.
- D = {id,criterion_id,criterion_version:V,action:remove/weaken}. X — {op:add,criterion:New}, {op:edit,id,text?,mandatory?:B} либо {op:remove,id}. H = {actor:A,taskAuthor:A,decision?:D,retired:{id,version:V,task_id?}[]}. W = {actor:A,taskAuthor:A,decision?:D,task_id,change:X,event:{id,originNodeId,sourceTs:N,receivedTs:N,correlationId}}. Для W клиентская retired не используется.

## Публичный порт и отказы

Единый внутренний отказ извлечения — snapshot_unavailable. Наружу сохранить типы и специализированные причины существующего порта согласно таблице. Код означает {ok:false,error:{code}} с русским сообщением. Для ProofVerdict причина означает {applicable:false,reason}. Ошибка извлечения (включая аксессор или ловушку) имеет приоритет над проверкой значений. Там, где приведена отдельная предметная причина, она относится только к успешно извлечённым данным. Не заменять прежние более точные предметные причины на корректно прочитанном снимке. При нескольких ошибках приоритет слева направо по аргументам, кроме явно указанного порядка.

| Вход | Аргументы данных | Результат отказа |
|---|---|---|
| validateEvidence | E | invalid_evidence |
| validateNewEvidence | E только current без кандидата и решения | invalid_evidence |
| checkSimulation | E, K, record/acceptance | invalid_evidence для E, simulated_evidence_denied для вида или этапа |
| checkProofSufficiency | ui_visible/process_recovery/no_rerun, (screenshot/log/trace/exit_code/test_report)[] | insufficient_check_type |
| assessApplicability | E, F | snapshot_unavailable |
| reassess | E, F | snapshot_unavailable |
| markNeedsReview | {record:E,facts:F}[] | snapshot_unavailable, fields:["#1"] при первой ошибке в позиции 1 с нуля, без частичного результата |
| reaffirm | E, R | snapshot_unavailable для записи, структуры запроса, акторов или сбоя чтения, diff_invalid для неканонического diff, invalid_reaffirmation для прочитанных неполных фактов, времени или обоснования |
| supersede | E, id замены | invalid_evidence |
| checkApplicabilityForRelease | E[], {candidate_sha,task_ids:строка[]+} | snapshot_unavailable для контейнера или цели, release_evidence_empty для [], release_evidence_not_current для негодной записи, fields по id из копии либо "#0" для первой без id |
| applyCriterionChange | C[], X, H | snapshot_unavailable для снимка, контекста и невозможности чтения, invalid_criterion для прочитанной неверной формы X |
| writeCriterionChange | доверенный unit, W | snapshot_unavailable до unit.run при сбое извлечения или неверном конверте, invalid_criterion для неверной формы X |
| decideProof | E, L[] либо undefined без критерия, S | сначала S → subject_invalid, затем E → record_invalid, затем покрытие → criterion_mismatch |
| criterionVerdict | T, C | subject_invalid для неверной формы задачи или C, criterion_mismatch для отсутствующей или неоднозначной редакции, record_invalid для испорченной записи, criterion_mismatch для неверного покрытия |
| missingEvidence | T | [] при невозможности получить критерии, иначе id недоказанных обязательных в порядке списка, включая дубли |
| evidenceComplete | T | false |
| evidenceCompleteProjection | T | {evidence_complete:false,missing:[]} при недоступном списке, иначе false и тот же список недостающих |
| blockerSatisfied | строка вида связи, id задачи, SHA, E[] | unresolved для повреждённого входа blocks, not_applicable для другого корректного вида |

Для E[] релиза ошибка извлечения самого массива или индекса → snapshot_unavailable, повреждение прочитанной записи → release_evidence_not_current. Для T нечитаемый массив criteria → subject_invalid у индивидуального вердикта. В missingEvidence и проекции при нечитаемом критерии список считать недоступным. Данные T с недоступными доказательствами не подтверждают ни одного обязательного критерия. Для повреждённого task_id или candidate_sha при читаемых критериях вернуть все обязательные id. Сам по себе пустой missing никогда не доказывает готовность. Для корректного T индивидуальный вердикт сначала требует ровно один C с данным id, совпадающий по task_id задачи, version, text, mandatory, changed_by и obligation_kind. Затем применять decideProof по элементу списка. Отдельный decideProof списка задачи не получает. Для T732-05 запрос v1 с единственным покрытием v1 при [v2] или [] → criterion_mismatch, при [null] или дыре → subject_invalid, во всех случаях applicable=false и evidence_complete=false.

В writeCriterionChange передать в unit.run только копию W. Под блокировкой чтение активных строк и событий, проверка последовательности, расчёт и обе записи остаются в одной Tx. Все параметры DELETE, UPDATE и appendEvent происходят из этой копии и проверенного снимка Tx. Геттер версии решения → snapshot_unavailable до Tx. Собственное значение 1 при активной v2 → criterion_removal_requires_decision. В обоих случаях v2 остаётся, событий old-vote 0.

**Уточнение C-QUALITY-1 по D169 (P7-05c).** Для `blockerSatisfied("blocks","ship","C",records)` сначала проверить весь снимок E[]. Повреждённая запись лишает доверия весь снимок, поэтому короткий выход на первом успехе допустим только после полной проверки. Пусть G — применимый current live pass задачи ship для C, B — его копия с log_ref=null, F — корректная запись fail с логом и другим id. Для [G,B], [B,G], [G,null], дыры или геттера вместо второго элемента и [] ответ `unresolved`. Для [G], [F,G] и [G,F] ответ `resolved`. Для `discovered_from` даже с [G,B] ответ `not_applicable`. Это уточняет R3-04 без изменения отбора релиза.

Для validateEvidence, validateNewEvidence, checkSimulation и supersede отделять получение копии E от предметной проверки. Если копия получена, сохранять отказ validateEvidence целиком, включая message и fields. При успешной проверке E сохранять собственную диагностику операции. При невозможности получить копию действует таблица выше. Повторно читать оригинал нельзя.

В history внутри Tx после разбора JSON пропускать до проверки остальных полей только события с собственным непустым после trim строковым task_id другой задачи. Сравнение по исходному id точное. Неразборчивый JSON или недостоверный task_id исключают безопасный пропуск и дают snapshot_unavailable. Для своей задачи обязательны полная проверка записи, последовательности по rowid и согласованности с активными строками.

## Закрытый набор приёмки третьего захода

Один ID — одна форма. Варианты в строке обязательны, число ID не умножают. Сохранить проверки карточки и прежнюю серию, включая конкуренцию, откаты и предметные причины. Для всех отказов проверять значение без перехвата исключения тестом. Варианты N01–N03 применять к аргументам-записям, N04–N05 к массивам данных каждого публичного входа, кроме unit. Для N04 подставлять ошибку на позиции обязательного элемента. Для остальных форм обязательны указанные позиции.

- N01 — null, undefined, функция с правильными полями, примитив вместо записи, обязательное поле отсутствует или только у прототипа → отказ порта.
- N02 — собственный геттер поля, включая environment.bb_version и reaffirmation.at_commit, бросающий или меняющий значение → отказ, вызовов геттера 0.
- N03 — отозванный Proxy и исключение получения дескриптора, прототипа записи или списка ключей строгой записи → отказ порта без TypeError.
- N04 — объект с length, some, includes и итератором вместо массива, дыра, [null], [undefined], унаследованный индекс → отказ соответствующей позиции.
- N05 — индексный геттер с броском или сменой значения → отказ, вызовов 0. Для пакета из трёх пар повредить по очереди каждую, fields соответственно ["#0"], ["#1"], ["#2"], записей 0.
- N06 — пустые covers и blockerEvidence со своим some=true, чужой task_ids со своим includes=true, ложный итератор → criterion_mismatch, unresolved, release_evidence_not_current. Вызовов подмен 0.
- N07 — индекс 0 массива релиза хранит чужую запись, get возвращает годную → release_evidence_not_current. Мутант чтения input[i] обязан уронить утверждение.
- N08 — changed_paths содержит покрытый src/core/quality/x.ts, get впоследствии скрывает его → needs_review, evidenceComplete=false, blocks unresolved, релиз release_evidence_not_current.
- N09 — Proxy id с подменой ev-1 на foreign → возвращается только ["ev-1"]. Меняющийся дескриптор id отдаёт ev-1 первым, повторных запросов 0.
- N10 — simulated=true и подмена live_pass с true на false → not_live_pass. Отсутствие states, live_pass или обоих, subjectNull, subjectObject → subject_invalid.
- N11 — cover с функцией вместо элемента, null, чужим текстом или версией → criterion_mismatch. Новое доказательство с чужим решением при current → invalid_evidence, пересмотр → snapshot_unavailable.
- N12 — retired без истории, с дырой, повтором, убыванием, пересечением с активной версией, чужой задачей, 0, небезопасной версией или переполнением следующей → snapshot_unavailable.
- N13 — retired[0].version=2 меняется на 1 при повторном чтении или reduce возвращает 0 → добавление даёт v3, при аксессоре → snapshot_unavailable.
- N14 — в SQLite add v1, remove v1, add v2, затем old-vote с геттером 1→2 и отдельно Proxy с первым дескриптором 1 → оба точных отказа из правила writeCriterionChange выше. Проверить также изменение исходных change.id, actor.id и event.id после входа в unit.run, в SQL и событии только исходные проверенные значения.
- N15 — журнал add v1, edit v1 при активной v1 или повтор remove v1 с новым id → snapshot_unavailable, изменений 0. Отключение consistent краснит первое утверждение.
- N16 — T732-05, четыре списка выше, отдельно дубли одного id и несовпадение текста при том же номере → criterion_mismatch для дублей и текста, подтверждений 0.
- N17 — changed_paths=["./src/core/quality/x.ts"] → needs_review с diff_invalid, ручное подтверждение → diff_invalid. Чужая база пересмотра → snapshot_unavailable.
- N18 — пустой релиз → release_evidence_empty, пустые критерии → {evidence_complete:false,missing:[]}, только screenshot для process_recovery и no_rerun → insufficient_check_type, имитация на acceptance К/С/Р → simulated_evidence_denied.

Зелёные контроли на полных снимках одной задачи ship с разными actor и taskAuthor, критерием check v1 «boots once», покрытием той же версии и текста, записью ev-1, если не оговорено иное.

- G01 — current, verified_by_run, живой pass A без assessed_candidate и решения → оба валидатора ok=true, после изменения исходного environment копия неизменна.
- G02 — A→C, changed_paths=[], остальные факты совпадают → current на C, markNeedsReview возвращает ok=true,value=[].
- G03 — покрытый путь A→C → одна изменённая запись в пакете, независимое обоснованное reaffirm → reaffirmed на C, supersede другой записью ev-2 → superseded_by="ev-2".
- G04 — живая current на C → decideProof и criterionVerdict applicable=true, missingEvidence=[], evidenceComplete=true, проекция {evidence_complete:true,missing:[]}.
- G05 — проверенная reaffirmed на C → blocks resolved и отбор ["ev-1"], discovered_from → not_applicable.
- G06 — screenshot для ui_visible и log для process_recovery → ok=true. Имитация на record для К и на acceptance для М → ok=true, живой pass ею не подтверждается.
- G07 — подтверждённая пустая история → v1, после удаления и нового добавления с прежним или другим текстом → v2, после второго удаления → v3. После удалений 1,3 с промежуточной правкой → v4.
- G08 — штатная запись W с верным решением v2 удаляет одну v2 и добавляет одно событие с её версией и id решения. Ошибка commit остаётся ошибкой хранилища, после отката удалено 0.
- G09 — валидная current на C с бросающими get/has Proxy, собственными корректными дескрипторами, массив-подкласс с бросающими методами → отбор ["ev-1"], вызовов ловушек get/has и методов 0. Одна ссылка на C в списке и аргументе → одно чтение каждого поля, applicable=true.

## Вне P7-05b

Нет проверки подлинности за вызывающего, поиска полностью скрытого отката БД, распознавания всех Proxy, защиты от произвольного исполнения кода ловушкой, исчерпания ресурсов, подмены встроенных функций среды или порта. Это предел модели доверия. Потребители по README §2.7 отвечают за подключение и доверенный снимок, P5-05 за атомарное применение пакета, P7-06 за независимую приёмку, P7-07 за решение о готовности релиза. Внутренние функции вне index.ts не образуют новых публичных входов.
