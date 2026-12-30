# Прогноз v1 · нормативное приложение к ADR-0015 §6.1

PR-14 владеет forecast_facts и forecast_task, PR-15 — forecast_graph, P3B-08 — снимком, ключом, кэшем и RPC. [Контрольные байты](forecast-wire-v1.json) зафиксированы до реализации. Оболочка ADR-0013, запрос {abi:1,schema:1,op:S,payload:Input}, успех {abi:1,schema:1,ok:true,result:Output}, отказ по ADR-0013 без result. Внутренний v=1 обязателен с обеих сторон, несовместимое изменение повышает версию, неизвестная версия → unsupported_schema.

## Типы и отсутствие

S — непустая строка UTF-8 без нормализации, N — целое 0…9007199254740991, B — boolean, M — строка мс §2, D — такая же знаковая дельта, W — положительный вес (на входе число N, на выходе выше безопасного предела каноническая десятичная строка). I — индекс узла от нуля, K — [имя стадии §2.1,номер раунда ≥1]. T? означает T либо JSON null, T[] — массив, квадратные скобки с перечнем — кортеж фиксированной длины. Все поля обязательны ровно один раз, другие поля, пропуск, неверный тип → invalid_request. null означает отсутствие соответствующего значения, [] — пустую коллекцию. Неизвестный вариант перечисления → unsupported_value. Ошибки связности и конфликт данных → invalid_input, цикл зависимостей → task_graph_corrupt, численные пределы по §2.

## Единый Input

```text
{v:1,domain:"bb"|"development",scope:"task"|"goal"|"campaign",id:S,
 members:I[],as_of_ms:M,horizon_ms:M,zone:S,versions:Versions,
 seq:N,origins:[S,N][],nodes:Node[],edges:[I,I,Edge][],events:Event[],
 estimates:Estimate[],history:History[],approvals:Approval[],resources:Resource[],
 blocks:[I,S,M?][],factors:Factor[],target:[I,K]?,comparison:Change?,change:S?}
Versions={composition:N,task_graph_rev:N,policy:N,calendar:N,algorithm:S,
 scenario:[S,N]?,finish:S,dictionary:N}
Node={id:S,project:S,campaign:S,plan_rev:N,result_rev:N,route:Step[],
 state:"open"|"accepted"|"cancelled"|"incomplete",actual_ms:M?,labels:S[],priority:N}
Step={key:K,after:K[],role:S,needs:[S,N][],state:"ready"|"running"|"paused"|"done",
 spent_ms:M?,outcome:"pass"|"return"|"factor"|"missing",duration:[N,N,N,B]?}
Edge="blocks"|"integration"|"repeat"
Resource={id:S,kind:"role"|"global"|"provider_account"|"node"|"project"|"campaign",
 capacity:N?,windows:[M,M,N?][],outages:[M,M][],held:[S,I,K,N,M?][]}
Factor={key:[S,S,string,N],options:[S,N,M?][]}
Change=[S,S,N?]
Estimate={node:I,plan_rev:N,rev:N,author:S,attempt:S?,stages:K[],seconds:[N,N,N],
 hard:B,work_type:S?,dictionary:N?,source_ts:M,received_ts:M,seq:N}
Event={id:S,node:I,plan_rev:N,stage:K?,attempt:S?,rev:N?,origin:S,origin_seq:N,
 seq:N,source_ts:M,received_ts:M,kind:S,data:Data}
History={id:S,project:S,key:K,type:S?,bucket:N?,profile:S?,received_ts:M,
 active_ms:M?,state:"complete"|"censored"|"incomplete"|"archived"|"cancelled"}
Approval={domain:S,project:S,stage:S,type:S,bucket:N?,window_hash:S,
 method_rev:N,approved_by:S,approved_at:M}
```

- id задаёт объект scope, members — обязательный состав до замыкания. target задан только у forecast_task, прогнозирует одну стадию. Остальные операции получают null. change — код причины пересчёта либо null. Версии привязывают неизменяемые снимки, finish — правило завершения. actual_ms задан только при доказанной приёмке соответствующей версии, с датой события в границах среза. Для разработки аналогично подтверждение требуемой вехи. Исторический факт вне текущей выборки событий должен иметь подтверждение в закреплённом снимке. archived раскрывается по §1.
- route в порядке плана содержит все допустимые раунды до лимита включительно. after — ключи предшественников внутри узла, return активирует следующий раунд по §3.2. duration — закреплённая тройка секунд и hard, null при отсутствии или отдельном факторе. spent_ms=null при неполном покрытии. Покрытие в forecast_facts и forecast_task определяет [D183](forecast-coverage.md). Для фактов журнал первичен, Step отражает результат свёртки, при расхождении пересобрать снимок. Привязка истории к профилю и размеру по §3.1. window_hash — SHA-256 JCS упорядоченного окна History перед отбором.
- edges направлены от предшественника к зависимому, только связи расписания §1. needs — id ресурса и положительное число мест. windows заменяют исходную capacity на полуинтервале UTC, без пересечений, null — неизвестна. held — id резерва, задача, стадия, места, подтверждённое освобождение либо null. blocks содержат узел, причину и абсолютное время снятия либо null. Факторы §3.3 задают id варианта, вес и значение в мс (для duration длительность до вычитания активности, release — сдвиг от среза, outage — длительность простоя ресурса от среза, outcome — pass/return с null). У outcome id варианта — перечисление pass или return, неизвестное значение → unsupported_value. При непустом factors обязательна привязка версии сценария (versions.scenario не null), иначе invalid_input. Общие события используют id ресурса, пустую стадию и 0. comparison — одно вмешательство [вид,id,новая ёмкость либо null для снятия], null без сравнения.
- origins — границы источников. Data выбирается по kind. attempt.state_changed → {from:S?,to:S,confidence:S,profile:S?}, attempt.activity_gap → {start_ms:M,end_ms:M,reason:S}, turn → {thread_id:S,turn_id:S,turn_no:N,seq:N,kind:start|pause|resume|end,through_ms:M}, transition → {from:S?,to:S,result_rev:N}, interval → {category:S,start_ms:M,end_ms:M?}. Общие поля события вынесены в Event. Адаптеры проецируют факты §2.2, включая границы выдачи и приёмку, не вычисляют из них длительности. Позиции, ревизии и времена не подменять номерами элементов.

## До хэширования

1. Проверить уникальность id узлов и ресурсов, принадлежность всех I исходной таблице, ссылок по id и K своим таблицам, уникальность ключей стадий, факторов, вариантов, оценок (I,rev), рёбер и элементов множеств. Повтор событий обрабатывается по §2.2. Отсечь невидимое до формирования входа. Применить порядок источника и слияние §2.2, сохранить порядок событий, маршрутов, повторов и stages оценки. Не сортировать кортежи изнутри.
2. Отсортировать nodes по id, построить биекцию старого индекса в новый. Заменить I в members, обоих концах edges, events.node, estimates.node, blocks, held и target. Ссылки по строковым id оставить. Сортировать edges по новым индексам и виду, members численно, blocks и интервалы по кортежу, estimates по (node,rev), origins, needs, held по первому полю, resources по id, labels и after по значению. history по (received_ts,id) убывающе, approvals по всем полям в порядке объявления, factors и options по §3.3. Общий порядок возрастающий, числа и времена по значению, строки по байтам UTF-8, null первым, кортежи слева направо. При отсутствии иного правила разрешать равенство ключа по байтам JCS всей записи. Никакого отсева конкурентов до ключа.
3. Ключ — нижний hex SHA-256 UTF-8 JCS **всего нормализованного конверта запроса** без BOM и перевода строки, включая op. Ключи объектов по UTF-16. Обе реализации принимают и ненормализованный порядок наборов. Для [B,A], members=[1], edges=[[1,0,"blocks"]], target=[1,["author",1]] после нормализации [A,B], [0], [[0,1,"blocks"]], [0,["author",1]]. Для отдельных операций применять только допустимые поля target.

## Output

```text
forecast_facts → {v:1,rows:Row[],gaps:Reason[]}
Row={node:I,key:K,attempt:S,active_ms:M?,elapsed_ms:M?,complete:B,
 intervals:[S,M,M][],original_rev:N?,current_rev:N?,profile:S?,type:S?,bucket:N?}
forecast_task и forecast_graph → Forecast
Forecast={v:1,domain:S,scope:S,id:S,finish:S,composition:N,as_of_ms:M,zone:S,
 source:S,n:N,censored:N,method:S,change:S?,distribution:Distribution?,
 pair:Pair,conditional:{conditions:Reason[],pair:Pair}?,delta:[D,D]?,
 gap_count:N,gaps:Reason[],path:S[],slack:[S,M][],limits:[S,S,W?,[D,D]?][]}
Pair={p50:Position,p90:Position,mass:[M|"beyond",W][]?}
Position={status:S,remaining_ms:M?,at_ms:M?,reasons:Reason[]}
Reason=[код:S,id:S,стадия:K?]
Distribution={kind:"triangle"|"discrete",triangle_ms:[M,M,M]?,spent_ms:M,points:[M,W][]}
```

Индексы rows канонические, сортировка по (node,key,attempt), интервалы [категория,начало,конец] по началу, концу и категории. При incomplete обе длительности null. Для forecast_task distribution содержит исходную тройку и e для аналитики (points=[]), иначе точки по T754-01 ниже, triangle_ms=null. Без применимой модели и для forecast_graph distribution=null. source — scenario, estimate, history_exact, history_type, mixed, fact или none по источникам влияющих стадий. n и censored — числа различных завершённых и цензурированных наблюдений выбранных групп, иначе 0. method — exact, analytic, none либо fact.

У каждой позиции свой список причин в порядке §3.2, без дублей. unknown, beyond и reestimate имеют оба числа null, причины соответственно из §3 (блок без срока — blocked), horizon и exhausted. value имеет оба числа, внутри conditional только remaining_ms, причины пусты. actual имеет только at_ms с датой факта, cancelled оба null, у обоих причины пусты и mass=[]. Обе позиции факта одинаковы. Условие release означает немедленное снятие указанного блока при прочих неизменных резервах и расписании. Иные допущения перечислять отдельными Reason. Без условия conditional=null. delta=null без сравнения или если хотя бы одна из четырёх позиций недоступна, иначе [вариант минус база P50, вариант минус база P90]. mass, path в порядке обхода, slack по id и limits [вид,id,масса задержек,дельта] по §3.3, включая потенциально влияющие ограничения с неизвестной массой по T754-05. Без сценария P50 path и slack пусты. gaps — объединение пробелов основного расчёта по §3.2, gap_count — его длина.

RPC v1 в оболочке приложения — forecast.task с {task_id:S} либо forecast.campaign ровно с одним из {campaign_id:S}, {goal_task_id:S}. Версия проекции определяется операцией v1, результат — Forecast от forecast_graph целиком без добавления ключа, форматирования дат или замены null. Права и ошибки приложения сохраняются.

## Проверка

В JSON перечислены name, request, response и key. Сравнить JCS соответствующих объектов байт в байт с каждым результатом native и wasm, ключи с P3B-08, графовые result с RPC. permutation — второй исходный запрос к тому же ответу и ключу. Часы T653 переведены в мс. В аналитике проверять первые целые мс прохождения порога, без округления к секундам. В actual дата 4000 при срезе 5000. Отдельно удалить поле conditional из ответа, заменить delta на [], убрать origins из входа — все три формы недопустимы.

У forecast_task finish="stage" независимо от финиша графа. У forecast_graph finish=versions.finish. Без численного результата method=none, кроме установленного факта. У №5 источник длительности scenario сохраняется даже при блокировке. В тройке Step источник scenario, Estimate — estimate. Предположения conditional задаются в порядке причин, release заменяет blocked только для расчёта условия. В №5 причина owner содержится во входе, ключ блока R. При двух разных причинах пример позиций — p50={status:"value",remaining_ms:"1000",at_ms:"1000",reasons:[]}, p90={status:"beyond",remaining_ms:null,at_ms:null,reasons:[["horizon","A",null]]}. При одновременной недоступности метода и календаря у обеих reasons=[["calendar_overlap","A",null],["method_unavailable","A",null]]. Для причины всей цели ключом служит id области. Пустая выборка для фактов даёт rows=[], gaps=[], без выдуманной нулевой длительности.

## Обязательные уточнения T754

Второй [корпус JCS](forecast-wire-t754.json) дополняет четыре исходные пары. Для успеха сравнивать request, key и response как выше. Для предметного отказа сопоставлять запрос и ответ, запись кэша запрещена.

### T754-01. Повтор времени

Для discrete после условия T>e оставить каждое наблюдение либо вариант с его исходным весом, отсортировать по численному T−e, затем по байтам id наблюдения History или варианта Factor. Формировать points **до** накопления mass. После выбора метода и перебора в mass суммировать веса равных финишей, включая beyond. Вектор repeat при e=0, id a и b → points=[["1000",2],["1000",3]], mass=[["1000",5]]. Перестановка options сохраняет результат. Для №6 при e=0 в points остаётся 100 записей.

### T754-02. Снимок признаков

На каждом attempt.state_changed поле data.profile — assignment.profile_revision_id при назначении, связь через назначение именно этой execution_attempt, при отсутствии доказательства null. У разработки аналог из закреплённого назначения плана. В пределах (node,plan_rev,stage,attempt) использовать единственное различное ненулевое значение, при двух разных → invalid_input, при отсутствии → null. History.profile относится только к прошлому наблюдению.

Estimate.dictionary и work_type передают версию словаря из task.estimated и зафиксированный task_estimate.work_type той же (node,plan_rev,rev) по снимку меток на момент оценки (§3.1), у разработки из соответствующей записи плана. Нет снимка → оба null, при известном словаре и числе совпадений, отличном от одного, work_type=null. Ненулевой тип без версии → invalid_input. Не переопределять по Node.labels или versions.dictionary. Для Row использовать исходную ревизию §2.1 (при её отсутствии type и bucket равны null), для подбора прогноза — текущую. attempt оценки указывает автора, не фильтрует ключ замещения.

Пары forecast_facts для node=0, plan_rev=1, key=["author",1], attempt="t", history=[], оценка rev=1 с likely=128 до доказанного старта, другая ревизия отсутствует. Сравнить проекции Row [original_rev,current_rev,profile,type,bucket] при замене только указанного входа.
- profile="p1", dictionary=1, единственная словарная метка bug, work_type="bug" → [1,1,"p1","bug",7]. При profile="p2" → [1,1,"p2","bug",7].
- При p1 и замене только текущих labels на ["docs"] → [1,1,"p1","bug",7]. Замена снимка оценки на docs и work_type="docs" → [1,1,"p1","docs",7].
- При profile=null и отсутствии снимка → [1,1,null,null,7]. Без самой оценки и назначения → [null,null,null,null,null].

### T754-03. Противоречие порядков

После отсечения и дедупликации проверить содержимое и позиции (§2.2). Построить рёбра порядка между последовательными позициями источника и от каждого события одной ревизии попытки к каждому событию следующей видимой ревизии той же попытки (rev=null не участвует). Если есть цикл, пометить incomplete попытки с ребром ревизий внутри циклической компоненты сильной связности. Удалить **только для сериализации** все такие внутренние рёбра ревизий, сохранить все рёбра источника, затем выполнить слияние §2.2 с начала. Индексы нормализовать как обычно. Хэшировать весь полученный запрос, сохраняя исходные rev. Ядро повторно обнаруживает конфликт до свёртки, не выводит переходы из вынужденного порядка. У затронутой строки complete=false, active_ms=elapsed_ms=null, intervals=[], gap ["incomplete",id задачи,K], spent_ms стадии null. При влиянии на незавершённую цель обе позиции unknown(incomplete), mass=[].

Для A, t, author/1 события одного источника bb с (id,origin_seq,rev) (x,1,2),(y,2,1) на видимом срезе, одинаковые все поля каждого события при обеих доставках. [x,y] и [y,x] → events=[x,y] с rev=[2,1], один и тот же ключ SHA-256 JCS запроса с [x,y], один gap ["incomplete","A",["author",1]]. Ключ и обе доставки зафиксированы в order-conflict. Конфликт содержимого по-прежнему invalid_input до кэша.

### T754-04. Свидетельство стенда v1

Только в стенде для №7, 7.reverse, 7.new и 7.boundary дополнительно к результату ABI фиксировать `{v:1,ids:S[],model_calls:N,executor_writes:N}` на каждый опыт и каждый адаптер. ids — фактическая последовательность id применённых оценок после отсечения и дедупликации в порядке свёртки, без удаления повторов из самой трассы. Оба счётчика измеряет перехват портов хоста от начала чтения до выдачи, включая повторные доставки. Отсутствие наблюдателя проваливает опыт. Для 7 и 7.reverse ожидать {"executor_writes":0,"ids":["a"],"model_calls":0,"v":1}, для 7.new и 7.boundary — {"executor_writes":0,"ids":["a","b"],"model_calls":0,"v":1}. При сравнении полного expected присоединить эти три поля без v к проекции q и mass. Для остальных 23 наборов сравнить проекцию ABI с expected без добавлений, измерения хоста проверить отдельно по forecast-adapters.md. Ядро и RPC не возвращают свидетельство. PR-14 и PR-15 сверяют свои вычисляемые поля, P3B-08 отвечает за совмещённую проверку всех 27.

### T754-05. Ограничения

Для forecast_graph начинать перебор ограничений для limits только при основной паре, где каждая позиция имеет статус value либо beyond (включая смешанную пару). При unknown, reestimate, actual или cancelled перебора нет, limits=[]. У forecast_task всегда limits=[]. Явное comparison задаёт отдельный расчёт верхней delta, не добавляет ограничение в перебор, не удаляет его и не заменяет основную пару на conditional. При разрешённом переборе в limits сначала известные положительные массы по §3.3, затем отдельная группа [вид,id,null,null] по возрастанию пары вид/id (байты UTF-8). Включать в неё каждое проверяемое ограничение, для которого нельзя установить массу ускорения хотя бы из-за одного неопределимого сравнения положительного веса. Не выдавать частичную сумму. Доказанный ноль исключать. Для известной массы дельту вычислять только при четырёх value. Верхняя delta относится к comparison, при неопределённости равна null. Основные pair, gaps, path и slack не заменять данными варианта. Вид block адресует по id задачи все её ограничения старта из blocks как одну группу. Вектор overlap — снять блок старта ["block","A",null] до 8000 мс, работа 10000 мс, простой author [3000,8000), горизонт 20000. База заканчивается в 18000, вариант с нуля даёт unknown(calendar_overlap) дважды. Ограничение ресурса в одиночной задаче без конкурентов не задерживает старт.

**T764-01.** В №5 из forecast-wire-v1.json с comparison=null и при замене только этого поля на ["block","R",null] ответ целиком побайтно одинаков. База unknown/unknown, mass=[], conditional после release сохраняет [["7200000",1]] без дат, delta=null, limits=[]. Ключ запроса меняется. В overlap из forecast-wire-t754.json база value/value, при снятии блока вариант unknown/unknown → limits=[["block","A",null,null]], delta=null. При замене comparison на null в overlap состав limits тот же. Сверить также result в RPC. Ключ для 5 после замены — `cf6cc1a150b86761f2ee12d8284a7a3343af8ef83894ca475fc6678f93af87bb`. Ключ для overlap после замены — `8f4c2ab5f4f193d4afb2ac95605c8972918f0983c24fb063179bf6749ef00508`.

### T754-06. Предметные отказы

У всех трёх операций сначала действуют правила ABI, кодека и внешнего конверта ADR-0013 без изменений. После них для ошибки payload вернуть UTF-8 JCS `{"abi":1,"error":{"code":"C","message_key":"core.forecast.C","params":{}},"ok":false,"schema":1}`, подставив код C в оба места. Никаких путей полей, offset или result. Порядок при нескольких нарушениях:
1. Не объект, нет v или неверный тип v → invalid_request, целая версия кроме 1 → unsupported_schema без разбора её полей.
2. У известной версии дефект структуры, имени поля, обязательности, типа, длины кортежа или записи числа → invalid_request. Для неизвестного дискриминатора не проверять содержимое неизвестной ветви. Затем неизвестное перечисление → unsupported_value.
3. Превышение входного лимита количества или диапазона §2 → limit_exceeded. Невалидная оценка §2.1, включая неверную тройку и покрытие стадий, → invalid_estimate. Остальные нарушения ссылок, уникальности и согласованности → invalid_input. Цикл зависимостей задач → task_graph_corrupt. Переполнение при расчёте → limit_exceeded. Неполнота §2.2 и недоступность метода — штатные результаты.
4. Вектор missing-origins — из analytic удалён только payload.origins. Тот же отказ для удаления origins из корректных forecast_graph и forecast_facts. Пропущенный conditional и delta=[] в ответе — дефекты протокола ответа ADR-0013, к предметным отказам не относятся.
