"""Структурная проверка приложения ADR-0014c. Продукт не импортируется."""
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1] / "architecture"
STATES = (
    "idle reading wait_git policy policy_fix pending wait_node running unknown recheck work choice base_blocked exhausted eligible bypassed review_pending review cancelled".split(),
    "free reserved unresolved cleared".split(),
    "absent revoked claimed starting closed".split(),
    "ready wait_core".split(),
)
EVENTS = """run
Git недоступен
Git восстановлен
база невалидна
база исправлена
изменены controls или политика
trap политики
снимок подтверждён
смена входа или головы
исправление кандидата
утрата основания
нет возможности запуска
ошибка зонда
возможность восстановлена
передача
захват
начало процесса
доказанный конец
утрата результата
результат шага
истёк срок сверки
сбор закончен
отзыв до захвата
доказан отзыв
нет старта после захвата
сверка эффекта
чужой или старый ответ
вердикт
trap оценки
продолжение S1
потолок поднят
отчёт
guidance
rerun
bypass
cancel
отклонение политики
review.request
выдача
отзыв поручения
закрытие работы
отказ ядра
ядро сверено
рестарт
шаг без запуска завершён
сигнал сверки без доказательства
получение S1
дубль или иной сигнал""".splitlines()
COUNTS = {"T": 64, "E": 18, "A": 36, "G": 17}
POLICY_FIX = {30: "T40/T41/T42", 31: "T57", 32: "T64", 40: "T60", 47: "T63"}


def check(adr, matrix):
    rules = set()
    for prefix, count in COUNTS.items():
        ids = re.findall(r"^\| (" + prefix + r"\d+) (?:·|\|)", adr, re.M)
        if ids != [f"{prefix}{n:02}" for n in range(1, count + 1)]:
            raise ValueError(f"{prefix}: нарушена нумерация 1…{count}")
        if prefix in ("T", "E"):
            rules.update(ids)
    refusals = re.findall(r"^- (D\d+) —", matrix, re.M)
    if refusals != ["D00", "D01", "D02", "D03", "D04"]:
        raise ValueError("Нарушена нумерация отказов")
    rules.update(refusals)
    tables = re.findall(r"(?:^\|[^\n]*\n)+", matrix + "\n", re.M)
    if len(tables) != len(STATES):
        raise ValueError("Ожидались четыре таблицы")
    used = set()
    total = 0
    for table, states in zip(tables, STATES):
        rows = [list(map(str.strip, line.split("|")[1:-1])) for line in table.splitlines()]
        if rows[0] != ["Событие", *states] or len(rows) != len(EVENTS) + 2:
            raise ValueError(f"{states[0]}: неверный состав состояний или событий")
        for i, (row, event) in enumerate(zip(rows[2:], EVENTS), 1):
            label = f"V{i:02} {event}"
            if len(row) != 1 + len(states) or row[0] != label:
                raise ValueError(f"{states[0]}: неверная строка {label}")
            for state, cell in zip(states, row[1:]):
                required = POLICY_FIX.get(i) if state == "policy_fix" else None
                if required and cell != required:
                    raise ValueError(f"{state} × {label}: требуется {required}")
                ids = cell.split("/")
                if not set(ids) <= rules or len(ids) != len(set(ids)):
                    raise ValueError(f"{state} × {label}: пустая, повторная или неизвестная ссылка {cell!r}")
                used.update(ids)
                total += 1
    if rules != used:
        raise ValueError(f"Нет ссылок на {sorted(rules - used)}")
    return total


if __name__ == "__main__":
    try:
        total = check((ROOT / "ADR-0014c-admission-and-execution.md").read_text(encoding="utf-8"),
                      (ROOT / "gate-matrix.md").read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        sys.exit(f"ERROR {error}")
    print(f"events {len(EVENTS)} states {sum(map(len, STATES))} cells {total} errors 0")
