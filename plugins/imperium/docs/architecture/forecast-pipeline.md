# forecast_pipeline v1

Чистая операция Rust для одного разрешённого среза заявки. F4 формирует вход из тройки F1 и фактов F2, преобразует ответ для `view.forecasts` и обрабатывает ошибки как недоступность прогноза. Мост использует конверт `{abi:1,schema:1,op:"forecast_pipeline",payload:Input}` и возвращает `{abi:1,schema:1,ok:true,result:Output}` либо стандартный конверт ошибки. Операция не участвует в принятии решений о выдаче. Для F4 нужен собственный экземпляр адаптера `RustCore`: трап wasm переводит вызвавший экземпляр в `failed`, прогноз и выдача не должны делить это состояние.

## Вход

```text
Input = {v:1, as_of_ms:M, horizon_ms:M, cards:Card[], pools:Pool[], focus_campaign?:S, campaigns?:Campaign[],
         gate?:Gate, ready_actual_ms?:M, stopped?:true,
         scenarios?:Scenario[], explain_cards?:S[]}
Card = {id:S, stage_key:S, plan_order:N, created_ms:M, after:S[], steps:Step[], campaign?:S,
        required:B, visible:B, actual_ms?:M, cancelled?:true}
Step = {key:S, role:"author"|"review"|"test"|"check"|"finish"|"summary",
        needs:S[], state:"ready"|"running", spent_ms:M|null,
        estimate:Estimate|null, fallback?:Estimate, gate?:Gate}
Campaign = {id:S, started_ms:M, last_author?:[M,N], last_review?:[M,N]}
Estimate = {kind:"triangle", triangle_ms:[M,M,M], hard:B}
         | {kind:"history", samples_ms:M[]}
Gate = {code:S, until_ms:M|null, conditional?:true}
Pool = {id:S, capacity:N|null, held_until_ms:(M|null)[]}
Scenario = {id:S, weight:N, durations:[card_id:S,step:S,remaining_ms:M|null][]}
```

- `M` — каноническая неотрицательная десятичная строка в мс до 9007199254740991 включительно. Сумма `as_of_ms` и `horizon_ms` укладывается в тот же предел. `as_of_ms`, `created_ms`, `actual_ms`, `ready_actual_ms`, `until_ms` и `held_until_ms` — абсолютное время UTC. Создание и фактическое завершение не позже среза. `N` — неотрицательное целое JSON в безопасном диапазоне. `S` — непустая строка, `B` — boolean. Поля с `?` можно опустить. Тройки возрастают нестрого, верхняя граница — 31536000000 мс. F4 переводит секунды F1 в мс. Нулевая точка `["0","0","0"]` задаёт явно мгновенный шаг.
- `after` содержит идентификаторы карточек, чья приёмка разблокирует старт. Текущие и будущие шаги каждой карточки идут в `steps` в порядке выполнения. После возврата вход содержит доработку и проверки нового круга. Закрытые карточки задаются `actual_ms` или `cancelled` и пустым `steps`. У первого шага в состоянии `running` все зависимости `after` должны быть приняты с `actual_ms`, иначе срез отклоняется с `invalid_input`. Для уже предложенного итога используется `ready_actual_ms`. `required` включает карточку в расчёт готовности, `visible` включает её в ответ. Можно передать скрытые узлы для последовательных стадий, предложения итога или предварительного остатка до плана. Последний задаётся шагом с историей от 8 допущенных полных остатков. Готовность без обязательного состава и факта — `unknown(no_estimate)`.
- Авторский шаг получает общий пул и пул `parallel` стадии через `needs`. Review и test получают общий пул проверяющих. Команды и качество обходятся без этих пулов. `finish` может занять пул слияния в ветку ёмкостью 1. Каждый шаг занимает по одному месту в каждом перечисленном пуле до своего завершения. `held_until_ms` описывает занятость вне моделируемых шагов, по одному элементу на место. `null` в ёмкости или моменте освобождения означает неизвестность. Уже идущий первый шаг сам занимает свои места и не дублируется в `held_until_ms`. Для готового шага `spent_ms:"0"`, для идущего `null` означает неполное покрытие.
- `gate` заявки или шага задаёт нижнюю границу будущего пуска. `until_ms:null` — открытое ожидание. Если действует и открытое ожидание, и запрет пуска до известного момента, эта граница сохраняется для расчёта конкуренции за пулы. Если есть `conditional:true`, условный расчёт повторяется на том же срезе со снятием этой границы. Идущий шаг уже занял место, поэтому запрет новых пусков заявки на него не действует. Условный расчёт сохраняет все остальные ограничения. Примеры кодов: `waiting_owner`, `bb_queue`, `provider_limit`.
- `estimate:null` даёт `no_estimate`, мягкая тройка — `tail_unknown`. Для работающего шага применяется условный остаток при `T > spent_ms`. История уже отобрана и допущена F4. При исчерпании можно передать `fallback`; при исчерпании обоих рядов — `reestimate`. Уже закрытое определяется фактом.
- `scenarios` задаёт от 1 до 100 явных вариантов с положительными целыми весами. Одинаковая пара `[card_id,step]` допустима один раз на сценарий. Переопределения — готовые остатки, `null` означает неизвестный исход. У шагов вне переопределений применяется точечная оценка. Несколько допустимых финишей берутся по фактическим весам без пересэмплирования.
- Строки `cards` сортируются по `(plan_order,created_ms,id)`, затем в том же порядке выдаются пуски. Перед каждой волной пусков освобождаются закончившие шаги. Мгновенное завершение в ходе волны открывает зависимые шаги в следующей волне на той же отметке. При неизвестном исходе будущий шаг учитывается в конкуренции с его первого возможного старта. При гарантированной задержке из-за одного пула остальные пулы проверяются заново в момент его освобождения. `after`, `needs`, `pools`, история, внешние освобождения, сценарии и переопределения не задают приоритет строками входа. Ограничения: 2000 карточек, 20000 шагов и 20000 связей `after`, 2000 образцов на ряд и 16 МиБ ABI. Коды ошибки операции: `invalid_input` для формы, ссылок и несовместимых состояний, `unsupported_version` для другой `v`, `limit_exceeded` для превышения пределов, `task_graph_corrupt` для цикла.

### Общие места заявок

При заданном `focus_campaign` каждая карточка указывает свою `campaign`. Зависимости и пределы параллельности стадий остаются внутри заявки. В пулах `authors` и `reviewers` первой идёт заявка без пусков в этом пуле, затем заявка с самым ранним последним пуском. При равном времени пуска сравниваются время начала заявки и её идентификатор. Число занятых мест не влияет на порядок. Пуск разбора изменения входит в историю пусков заявки. Идущий разбор представляется занятым местом. Внутри заявки действует обычный порядок карточек. После каждой выдачи прогноз пересчитывает приоритет. Время начала заявки и время последних пусков не позднее среза.

Граница пуска всей заявки, видимые карточки, готовность и пути ответа относятся к `focus_campaign`. Остальные доступные заявки участвуют в очередях. Фактическое место, представленное работающим шагом, учитывается один раз. Занятость проектов вне доступа передаётся только анонимными `held_until_ms`.

## Выход

```text
Output = {v:1, as_of_ms:M, horizon_ms:M, ready:Forecast,
          cards:{card_id:S, forecast:Forecast}[]}
Forecast = {target:"result_ready"|"accepted", p50:Position, p90:Position,
            method:"point"|"exact"|"common_pace_100"|"weighted_scenarios"|"none",
            source:"lead"|"history"|"mixed"|"actual"|"none", sample_count:N,
            assumptions:S[],
            conditional?:{conditions:Reason[], p50:Position, p90:Position}}
Position = {status:"value", remaining_ms:M, path?:Link[]}
         | {status:"actual", at_ms:M}
         | {status:"unknown"|"reestimate"|"beyond"|"cancelled"|"stopped", reasons:Reason[]}
Reason = {code:S, card_id?:S, stage_key?:S, step?:S, pool_id?:S, until_ms?:M}
Link = {card_id:S, stage_key:S, step:S, role:S, start_ms:M, finish_ms:M,
        source:"lead"|"history"|"none", sample_count:N, delay?:Reason}
```

- `path` содержит цепочку выбранного сценария в порядке выполнения. Для готовности пути выдаются всегда при `value`, для карточек только по `explain_cards`. Остальные сроки рассчитываются в том же вызове. Причина задержки у звена может указывать на предшественника, освобождение внутреннего или внешнего места либо временную границу. Идентификаторы внешних работ в ответе отсутствуют.
- `common_pace_100` — приближённый метод второй поставки, принятый в D1415 по D162. Все шаги сценария получают один уровень условного квантиля от 1/100 до 100/100. Сортируются финиши, для каждого срока берутся 50-й и 90-й ранги. F4 передаёт `method`, окно показывает «примерно». Одной неточечной тройке соответствуют точные пороги PR‑14 при отсутствии конкуренции. У `weighted_scenarios` доля `beyond` входит в знаменатель. Неизвестный влияющий исход делает обе позиции неизвестными. Известная нулевая ёмкость до горизонта даёт `beyond`; неизвестная — `unknown`.
- `sample_count` — размер наибольшего применённого ряда по учтённым шагам. Для каждого звена `path` указан размер его собственного ряда после исключения истёкших образцов.
- Коды допущений: `pass_remaining_checks` для текущего состава, `instant_summary` при явно нулевом шаге роли `summary`. F4 добавляет календарное `at` к безусловному `value`, используя `as_of_ms`. `conditional` содержит только остатки и причины. Округление вверх до секунд выполняет окно.

## Полный пример

К срезу в 1000 мс карточка A может начать работу сразу. Автору нужно 100 с, ревью 20 с. Слияние задано мгновенным. Ревьюер занят внешней работой до 131000 мс, поэтому финиш наступает через 150 с после среза.

```json
{
  "abi": 1, "schema": 1, "op": "forecast_pipeline",
  "payload": {
    "v": 1, "as_of_ms": "1000", "horizon_ms": "3600000",
    "cards": [{
      "id": "A", "stage_key": "build", "plan_order": 0, "created_ms": "0",
      "after": [], "required": true, "visible": true,
      "steps": [
        {"key":"author","role":"author","needs":["authors","build"],"state":"ready","spent_ms":"0","estimate":{"kind":"triangle","triangle_ms":["100000","100000","100000"],"hard":true}},
        {"key":"review","role":"review","needs":["reviewers"],"state":"ready","spent_ms":"0","estimate":{"kind":"triangle","triangle_ms":["20000","20000","20000"],"hard":true}},
        {"key":"finish","role":"finish","needs":[],"state":"ready","spent_ms":"0","estimate":{"kind":"triangle","triangle_ms":["0","0","0"],"hard":true}}
      ]
    }],
    "pools": [
      {"id":"authors","capacity":2,"held_until_ms":[]},
      {"id":"build","capacity":1,"held_until_ms":[]},
      {"id":"reviewers","capacity":1,"held_until_ms":["131000"]}
    ],
    "explain_cards": []
  }
}
```

```json
{
  "abi": 1, "schema": 1, "ok": true,
  "result": {
    "v": 1, "as_of_ms": "1000", "horizon_ms": "3600000",
    "cards": [{"card_id":"A","forecast":{
      "target":"accepted","method":"point","source":"lead","sample_count":0,
      "assumptions":["pass_remaining_checks"],
      "p50":{"status":"value","remaining_ms":"150000"},
      "p90":{"status":"value","remaining_ms":"150000"}
    }}],
    "ready": {
      "target":"result_ready","method":"point","source":"lead","sample_count":0,
      "assumptions":["pass_remaining_checks"],
      "p50":{"status":"value","remaining_ms":"150000","path":[
        {"card_id":"A","stage_key":"build","step":"author","role":"author","start_ms":"1000","finish_ms":"101000","source":"lead","sample_count":0},
        {"card_id":"A","stage_key":"build","step":"review","role":"review","start_ms":"131000","finish_ms":"151000","source":"lead","sample_count":0,"delay":{"code":"pool_busy","pool_id":"reviewers","until_ms":"131000"}},
        {"card_id":"A","stage_key":"build","step":"finish","role":"finish","start_ms":"151000","finish_ms":"151000","source":"lead","sample_count":0}]},
      "p90":{"status":"value","remaining_ms":"150000","path":[
        {"card_id":"A","stage_key":"build","step":"author","role":"author","start_ms":"1000","finish_ms":"101000","source":"lead","sample_count":0},
        {"card_id":"A","stage_key":"build","step":"review","role":"review","start_ms":"131000","finish_ms":"151000","source":"lead","sample_count":0,"delay":{"code":"pool_busy","pool_id":"reviewers","until_ms":"131000"}},
        {"card_id":"A","stage_key":"build","step":"finish","role":"finish","start_ms":"151000","finish_ms":"151000","source":"lead","sample_count":0}]}
    }
  }
}
```
