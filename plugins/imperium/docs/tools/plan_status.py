#!/usr/bin/env python3
"""Состояние карточек плана Империума: сколько слито, выдаваемо, ждёт решения — таблицей по пакетам.

Источники: карточки `plans/*.md` (поля «Зависит от» и «Версия 2») и `plans/status.csv` — по строке на карточку,
у которой есть состояние: `merged` (слита; коммит слияния в `imperium/integration`), `closed` (закрыта без своего
слияния — выполнена другими коммитами либо снята решением), `part` (слита часть; пояснение называет остаток),
`hold` (ждёт решения; пояснение называет, чьего и о чём). Карточка без строки считается по связям: все карточки
из «Зависит от» слиты либо закрыты — выдаваема, иначе ждёт предшественников. Частично слитая предшественница
выдачу не открывает. Карточка с полем «Версия 2» в первую версию не входит.

Строкой `NOTE` печатается слитая карточка, у которой предшественница не слита: это повод сверить таблицу.
Каждая ошибка таблицы — `ERROR plans/status.csv:строка КАРТОЧКА причина`; код возврата 1.

Запуск: python3 plugins/imperium/docs/tools/plan_status.py [--root каталог docs] [--json файл]
Инструмент документации: в продукт не входит.
"""
import collections, csv, json, pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import check_plans as cp

STATES = ('merged', 'closed', 'part', 'hold')
HEADER = ['card', 'state', 'commit', 'task', 'note']
COLUMNS = ('merged', 'part', 'issuable', 'hold', 'waiting')
FILE = 'plans/status.csv'


def read_status(root, plans, errors):
    rows = {}
    path = root / FILE
    with open(path, newline='', encoding='utf-8') as f:
        for n, r in enumerate(csv.reader(f), 1):
            if n == 1:
                if r != HEADER:
                    errors.append((n, '-', 'заголовок должен быть ' + ','.join(HEADER)))
                    return rows
                continue
            if not r:
                continue
            cid, state, commit, _task, note = (r + [''] * 5)[:5]
            if cid in rows:
                errors.append((n, cid, 'строка повторена'))
            elif cid not in plans.cards:
                errors.append((n, cid, 'карточки нет в плане'))
            elif state not in STATES:
                errors.append((n, cid, f'неизвестное состояние «{state}» (допустимы: {", ".join(STATES)})'))
            elif plans.field(cid, 'Версия 2')[0] is not None:
                errors.append((n, cid, 'карточка версии 2 не ведётся в состояниях первой версии'))
            elif state in ('merged', 'part') and not commit.strip():
                errors.append((n, cid, f'у состояния {state} нет коммита слияния'))
            elif state in ('part', 'hold') and not note.strip():
                errors.append((n, cid, f'у состояния {state} нет пояснения'))
            else:
                rows[cid] = state
    return rows


def classify(plans, rows):
    """Возвращает (класс по карточке, зависимости по карточке); long-run в расчёт не входят."""
    kind, deps = {}, {}
    cards = [t for t in plans.cards if not t.startswith('LR')]
    for t in cards:
        raw, ln = plans.field(t, 'Зависит от')
        deps[t] = [d for d in plans.ids_of(t, raw, ln, 'Зависит от') if d in plans.cards and d != t] if raw else []
    done = {t for t, s in rows.items() if s in ('merged', 'closed')}
    for t in cards:
        if plans.field(t, 'Версия 2')[0] is not None:
            kind[t] = 'version2'
        elif t in done:
            kind[t] = 'merged'
        elif t in rows:
            kind[t] = rows[t]
        else:
            kind[t] = 'issuable' if all(d in done for d in deps[t]) else 'waiting'
    return kind, deps


def main():
    root = pathlib.Path(sys.argv[sys.argv.index('--root') + 1]) if '--root' in sys.argv else cp.D
    plans = cp.Plans(root)
    plans.load()
    errors = []
    rows = read_status(root, plans, errors)
    for n, cid, why in errors:
        print(f'ERROR {FILE}:{n} {cid} {why}')
    if errors:
        return 1
    kind, deps = classify(plans, rows)
    table = collections.OrderedDict()
    for t, k in kind.items():
        table.setdefault(t.split('-')[0], collections.Counter())[k] += 1
    print('| Пакет | Всего | Слито | Частично | Выдаваемо | Ждёт решения | Ждёт предшественников | Версия 2 |')
    print('|---|---|---|---|---|---|---|---|')
    total = collections.Counter()
    for pfx in cp.PREFIXES:
        if pfx not in table:
            continue
        c = table[pfx]
        total.update(c)
        print(f'| {pfx} | {sum(c.values())} | ' + ' | '.join(str(c[k]) for k in COLUMNS) + f" | {c['version2']} |")
    first = sum(total[k] for k in COLUMNS)
    print(f'| **Первая версия** | {first} | ' + ' | '.join(str(total[k]) for k in COLUMNS) + ' | — |')
    lr = [t for t in plans.cards if t.startswith('LR')]
    lr2 = [t for t in lr if plans.field(t, 'Версия 2')[0] is not None]
    print(f"cards {len(kind)} first-version {first} version2 {total['version2']} long-run {len(lr)} long-run-version2 {len(lr2)}")
    done = {t for t, k in kind.items() if k == 'merged'}
    for t in sorted(done):
        for d in deps[t]:
            if d not in done:
                print(f'NOTE {t} слита, а предшественник {d} — {rows.get(d, kind[d])}')
    if '--json' in sys.argv:
        out = {k: sorted(t for t, v in kind.items() if v == k) for k in COLUMNS + ('version2',)}
        json.dump(out, open(sys.argv[sys.argv.index('--json') + 1], 'w'), ensure_ascii=False)
    return 0


if __name__ == '__main__':
    sys.exit(main())
