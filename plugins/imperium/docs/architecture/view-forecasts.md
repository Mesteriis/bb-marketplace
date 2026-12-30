# view.forecasts

Запрос `{ runIds: string[], detailRunId?: string }`. В списке от 1 до 50 разных идентификаторов. `detailRunId` входит в список. Успешный ответ содержит только видимые заявки. Отсутствующий и недоступный идентификаторы одинаково отсутствуют в `forecasts`. Неверный запрос получает `{ "ok": false, "code": "invalid_input" }`.

`seat_queue` в причинах означает текущую очередь из состояния заявки. Задержка `pool_busy` в расчётном пути описывает ожидание места в прогнозе. У любого рассчитанного срока есть условие «Если дальше без возвратов». До записи вопроса владельцу исчерпание возвратов обозначается кодом `returns_exceeded`.

Для занятого места другой заявки используется верхний остаток её оценки. Если оценки нет, для работающего шага используется запас до лимита «минут на карточку» с допущением `card_time_limit`. После исчерпания оценки середина остатка равна затраченному времени шага с минимумом 30 секунд, а остаток с запасом вдвое больше середины. Оба ограничены остатком до лимита карточки. Допущение `estimate_exceeded` показывается как «Дольше оценки, срок грубый». У места, занятого карточкой с открытым вопросом владельцу, срок освобождения неизвестен. Остальные места считаются по своим срокам.

Типы окна находятся в `src/core/application/forecast/pipeline-view.ts`. Все моменты и длительности в ответе — целые числа в мс, кроме троек `detail.estimates[i].author/verify/finish`, которые заданы в секундах. В `detail.estimates[i].role` передаётся название роли на момент записи оценки. `scopeKey` — непрозрачный ключ состава. `readySource: "done"` обозначает известное время принятия, когда момент предложения итога неизвестен. Для `method: "common_pace_100"` окно подписывает сроки «примерно». В этой поставке `detail.history` используется только для сравнения.

`at` есть у безусловных `value` и `actual`. У условных остатков есть `remainingMs` и общее условие в `conditional.conditions`. `detail` выдаётся для `detailRunId`. `detail.p50Path` и `detail.p90Path` содержат пути для безусловных позиций. Коды в `blockers` обозначают ожидания и ограничения, а `gaps` — пробелы в оценках и фактах.

В большой заявке подробно раскрываются первые карточки по порядку плана в пределах бюджета ответа. У остальных сохраняются сроки, оценки и причины. Код `path_detail_limited` означает, что путь карточки опущен. Путь заявки рассчитывается по всему составу.

Код `run_deadline` в прогнозе готовности означает, что на определяющем срок пути новый тред потребуется после лимита заявки. `until` содержит момент лимита. Условный остаток показывает срок «если продолжите».

До принятия плана причину `no_plan` показывают как «Срок появится после плана». У причин и звеньев пути `stepName` берётся из проверки в закреплённой версии. Допущение `rework_as_first_pass` означает, что затраты автора на доработку оценены как первый проход.

При тех же фактах расчёт переиспользуется до 60 секунд. `now` показывает время выдачи, `asOf` — время расчёта. Окно уменьшает показанный остаток до безусловного `at` по своим часам.

## Идёт работа

Запрос `{ "runIds": ["run-1"], "detailRunId": "run-1" }`. Карточка №7 работает. Оценка в раскрытии подписывается ролью техлида.

```json
{
  "ok": true,
  "value": {
    "now": 50400000,
    "seq": 126,
    "forecasts": [{
      "runId": "run-1",
      "runRev": 8,
      "version": 2,
      "scopeKey": "scope-example-1",
      "asOf": 50400000,
      "horizonMs": 86400000,
      "readySource": null,
      "ready": {
        "target": "result_ready",
        "p50": { "status": "value", "remainingMs": 1200000, "at": 51600000 },
        "p90": { "status": "value", "remainingMs": 4200000, "at": 54600000 },
        "source": "lead",
        "method": "common_pace_100",
        "sampleCount": 0,
        "assumptions": ["pass_remaining_checks", "instant_summary"],
        "blockers": [],
        "gaps": [],
        "detail": {
          "p50Path": [{"cardId":"card-7","stageKey":"build","step":"author","role":"author","start":50400000,"finish":51600000,"source":"lead","sampleCount":0}],
          "p90Path": [{"cardId":"card-7","stageKey":"build","step":"author","role":"author","start":50400000,"finish":54600000,"source":"lead","sampleCount":0}],
          "estimates": [{"planTaskId":"plan-2","planRound":1,"stageKey":"plan","planKey":"work-7","at":50300000,"actorId":"lead-1","role":"Техлид","author":[900,1200,5400],"verify":[[10,20,40]],"finish":[1,2,5]}],
          "history": [{"cardId":"card-7","sampleCount":0,"excluded":0,"unfinished":1}]
        }
      },
      "cards": [{
        "cardId": "card-7",
        "rev": 4,
        "round": 1,
        "forecast": {
          "target": "accepted",
          "p50": { "status": "value", "remainingMs": 1200000, "at": 51600000 },
          "p90": { "status": "value", "remainingMs": 4200000, "at": 54600000 },
          "source": "lead",
          "method": "common_pace_100",
          "sampleCount": 0,
          "assumptions": ["pass_remaining_checks"],
          "blockers": [],
          "gaps": [],
          "detail": {
            "p50Path": [{"cardId":"card-7","stageKey":"build","step":"author","role":"author","start":50400000,"finish":51600000,"source":"lead","sampleCount":0}],
            "p90Path": [{"cardId":"card-7","stageKey":"build","step":"author","role":"author","start":50400000,"finish":54600000,"source":"lead","sampleCount":0}],
            "estimates": [{"planTaskId":"plan-2","planRound":1,"stageKey":"plan","planKey":"work-7","at":50300000,"actorId":"lead-1","role":"Техлид","author":[900,1200,5400],"verify":[[10,20,40]],"finish":[1,2,5]}],
            "history": [{"cardId":"card-7","sampleCount":0,"excluded":0,"unfinished":1}]
          }
        }
      }]
    }]
  }
}
```

## Ждёт ответа владельца

Запрос `{ "runIds": ["run-2"] }`. Карточка №7 ждёт ответа без срока. У карточки №9 своё место, поэтому у неё есть даты.

```json
{
  "ok": true,
  "value": {
    "now": 50400000,
    "seq": 140,
    "forecasts": [{
      "runId": "run-2",
      "runRev": 10,
      "version": 2,
      "scopeKey": "scope-example-2",
      "asOf": 50400000,
      "horizonMs": 86400000,
      "readySource": null,
      "ready": {
        "target": "result_ready",
        "p50": { "status": "unknown" },
        "p90": { "status": "unknown" },
        "source": "lead",
        "method": "common_pace_100",
        "sampleCount": 0,
        "assumptions": ["pass_remaining_checks", "instant_summary"],
        "blockers": [{"code":"waiting_owner","cardId":"card-7","stageKey":"build","since":50340000}],
        "gaps": [],
        "conditional": {
          "conditions": [{"code":"waiting_owner","cardId":"card-7","stageKey":"build","since":50340000}],
          "p50": { "status": "value", "remainingMs": 1200000 },
          "p90": { "status": "value", "remainingMs": 4200000 }
        }
      },
      "cards": [{
        "cardId": "card-7",
        "rev": 5,
        "round": 1,
        "forecast": {
          "target": "accepted",
          "p50": { "status": "unknown" },
          "p90": { "status": "unknown" },
          "source": "lead",
          "method": "common_pace_100",
          "sampleCount": 0,
          "assumptions": ["pass_remaining_checks"],
          "blockers": [{"code":"waiting_owner","cardId":"card-7","stageKey":"build","since":50340000}],
          "gaps": [],
          "conditional": {
            "conditions": [{"code":"waiting_owner","cardId":"card-7","stageKey":"build","since":50340000}],
            "p50": { "status": "value", "remainingMs": 1200000 },
            "p90": { "status": "value", "remainingMs": 4200000 }
          }
        }
      }, {
        "cardId": "card-9",
        "rev": 2,
        "round": 1,
        "forecast": {
          "target": "accepted",
          "p50": { "status": "value", "remainingMs": 100000, "at": 50500000 },
          "p90": { "status": "value", "remainingMs": 100000, "at": 50500000 },
          "source": "lead",
          "method": "point",
          "sampleCount": 0,
          "assumptions": ["pass_remaining_checks"],
          "blockers": [],
          "gaps": []
        }
      }]
    }]
  }
}
```
