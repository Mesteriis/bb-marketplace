"""Полнота таблиц C-ART-1. Без импорта продукта и зависимостей."""
from pathlib import Path
import re
import sys

DOC = Path(__file__).resolve().parents[1] / "architecture/artifact-availability.md"
CODES = dict(zip(
    "busy miss bad io net off deny conflict invalid input manifest empty name path collision".split(),
    ("InProgress NotFound ArtifactCorrupt StorageFailed TransferFailed ArtifactStoreUnavailable "
     "OutOfScope AlreadyExists InvalidTransition InvalidInput InvalidManifest EmptyManifest "
     "NameTooLong PathTooLong NameCollision").split(),
))
RESULTS = set(CODES) | {"ok", "same", "new", "bytes", "skip", "zero"}
EVENTS = """put abc
повтор put abc
pull abc
повтор pull abc
getAvailability
verify для выдачи байтов
put конфликт с индексом
pull устаревший hash ссылки
рестарт
рестарт без файла
рестарт с XYZ
рестарт с EIO чтения привязки
getAvailability нет файла
getAvailability тело XYZ
getAvailability EIO чтения тела
put или pull после потери файла
put или pull после подмены XYZ
purge известной ссылки
purge закреплённой ссылки
чужой резерв x
передача y и pull x
передача y и чтение x
старый откат x
pull чужого проекта
глобальная уборка при занятом y
нет каталога при обращении к корню
отказ глобальной уборки частей до восстановления
сбой записи начала D
завершить публикацию проверенного тела
контрольное чтение abc
файл исчез при публикации
доказано несовпадение
EIO проверки
обрыв передачи и откат
отказ fsync или транзакции публикации
обрыв и отказ уборки
порча и отказ уборки
одиночный отказ отката отсутствия
одиночный отказ фиксации порчи
изменился размер после seal
занятая цель XYZ при commitPart
нет ссылки у источника при pull
verify без файла
verify с XYZ
verify при EIO чтения тела
отказ уборки после потери файла
откат после подтверждённого commit
чтение x после сбоя отката при передаче y""".splitlines()
WRITES = ["снять в absent", "начать downloading", "напрямую present",
          "отметить corrupt", "подтверждённое поколение"]
FIXED = {
    "E29": {"D": "H.ok"}, "E30": {"H": "P.ok"},
    "E31": {"D": "A.miss", "H": "A.miss"}, "E32": {"D": "C.bad", "H": "C.bad"},
    "E33": {"D": "A.io", "H": "P.io"}, "E37": {"D": "C.io"},
    "E38": {"D": "A.io", "H": "A.io"}, "E39": {"D": "C.io", "H": "C.io"},
    "E40": {"D": "A.io"}, "E41": {"D": "A.io"},
    "W01": {"D": "A.ok", "P": "A.ok", "C": "A.ok"},
    "W02": {"A": "D.ok", "C": "D.ok"}, "W03": {},
    "W04": {"D": "C.ok", "P": "C.ok"}, "W05": {"D": "P.ok", "P": "P.same"},
}


MANIFEST = [
    ("форма ссылки", "input"), ("path_traversal", "manifest"),
    ("manifest_empty", "empty"), ("name_too_long", "name"),
    ("path_too_long", "path"), ("name_collision", "collision"),
    ("too_large", "manifest"),
]
# Для каждого отказа оба пути обязаны вернуть один и тот же литерал.
FS = """mkdir incoming|A.io|EIO|none
mkdir blobs|A.io|EIO|none
mkdir поколения|A.io|EIO|none
write 1 затем EIO|A.io|EIO|none
write 1 затем 0|A.io|EIO|none
write 1 затем диск полон|A.io|ENOSPC|none
fsync части|A.io|EIO|none
fsync incoming|A.io|EIO|none
fsync поколения|A.io|EIO|none
fsync blobs|A.io|EIO|none
fsync корня|A.io|EIO|none
чтение цели EIO|A.io|EIO|none
rename и порча|C.bad|published_changed|none
rename и порча и unlink EIO|C.io|cleanup_failed:ArtifactCorrupt|body:XYZ
rename и порча и отказ Tx|C.io|tx|none
rename и порча и отказ Tx и unlink|C.io|cleanup_failed:ArtifactCorrupt|body:XYZ
порча и отказ close|C.io|EIO|none
порча части|C.bad|hash_mismatch|none
порча части и unlink EIO|C.io|cleanup_failed:ArtifactCorrupt|part:XYZ
потеря цели|A.miss|ENOENT|none
потеря цели и отказ remove|A.io|cleanup_failed:NotFound|none
write 1 затем EIO и unlink EIO|A.io|cleanup_failed:StorageFailed|part:a
write 1 затем 2|P.new|—|live:abc
второй замер XYZ и unlink EIO|C.io|cleanup_failed:ArtifactCorrupt|body:XYZ
rename отказ до переноса|A.io|EIO|none
rename отказ после переноса с доказанным владением|A.io|EIO|none
rename отказ до переноса и unlink EIO|A.io|cleanup_failed:StorageFailed|part:abc
fsync поколения и unlink EIO|A.io|cleanup_failed:StorageFailed|body:abc
порча части и отказ close при seal|C.io|EIO|none
порча цели и отказ close второго замера|C.io|EIO|none""".splitlines()
EFFECTS = ["ответ", "строка доступности", "индекс и закрепление",
           "SQL и транзакции", "тела", "части и операции ФС",
           "передача и выдача", "резервы", "event и outbox", "command_log"]


def check_faults(rows):
    if rows[0] != ["ID", "Событие", "put", "pull", "reason", "Остаток"] or len(rows) != len(FS) + 2:
        raise ValueError("F: состав столбцов или число событий")
    for n, spec in enumerate(FS, 1):
        label, cell, reason, residue = spec.split("|")
        key = f"F{n:02}"
        if rows[n + 1] != [key, label, cell, cell, reason, residue]:
            raise ValueError(f"{key}: событие, переход, причина или остаток")
    return len(FS) * 2


def check_effects(rows):
    if rows[0] != ["ID", "Наблюдение", "E", "W", "F", "M"] or len(rows) != len(EFFECTS) + 2:
        raise ValueError("S: состав матриц или число наблюдений")
    for n, label in enumerate(EFFECTS, 1):
        key = f"S{n:02}"
        modes = ["check" if n <= 8 else "zero"] * 3
        modes.append("check" if n == 1 else "zero")
        if rows[n + 1] != [key, label, *modes]:
            raise ValueError(f"{key}: неверное назначение обязательной проверки")


def check_cell(key, state, cell, states):
    target, _, result = cell.partition(".")
    valid = len(target) == 1 and target in states and result in RESULTS
    if result in {"invalid", "busy", "zero"}:
        valid &= target == state
    if result in {"same", "new", "bytes"}:
        valid &= target == "P"
    if key.startswith("M"):
        valid &= cell == state + "." + MANIFEST[int(key[1:]) - 1][1]
    if key in FIXED:
        valid &= cell == FIXED[key].get(state, state + ".invalid")
    if key in {"E20", "E25"}:
        valid &= cell == state + ".busy"
    if key in {"E23", "E47"}:
        valid &= cell == state + ".zero"
    if not valid:
        raise ValueError(f"{key} × {state}: недопустимая клетка {cell!r}")


def check_table(rows, prefix, states, labels):
    if rows[0] != ["ID", "Событие", *states] or len(rows) != len(labels) + 2:
        raise ValueError(f"{prefix}: состав столбцов или число событий")
    count = 0
    for i, (row, label) in enumerate(zip(rows[2:], labels), 1):
        key = f"{prefix}{i:02}"
        if len(row) != 2 + len(states) or row[:2] != [key, label]:
            raise ValueError(f"{key}: состав строки или имя события")
        for state, cell in zip(states, row[2:]):
            check_cell(key, state, cell, states)
            count += 1
    return count


def check(text):
    blocks = re.findall(r"(?:^\|[^\n]*\n)+", text + "\n", re.M)
    if len(blocks) != 6:
        raise ValueError("Ожидаются словарь отказов, матрицы E/W/F/M и наблюдения S")
    tables = []
    for block in blocks:
        lines = block.splitlines()
        if any(not line.endswith("|") for line in lines):
            raise ValueError("Нет закрывающей границы строки")
        rows = [list(map(str.strip, line.split("|")[1:-1])) for line in lines]
        if len(rows) < 2 or rows[1] != ["---"] * len(rows[0]):
            raise ValueError("Нарушена разметка таблицы")
        tables.append(rows)
    codes, events, writes, faults, manifest, effects = tables
    if codes[2:] != [[k, v] for k, v in CODES.items()]:
        raise ValueError("Нарушен словарь отказов")
    check_effects(effects)
    return (check_table(events, "E", "ADPCOBLH", EVENTS),
            check_table(writes, "W", "ADPC", WRITES),
            check_faults(faults),
            check_table(manifest, "M", "ADPCOBLH", [name for name, _ in MANIFEST]))


if __name__ == "__main__":
    try:
        main, raw, faults, manifest = check(DOC.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        print(f"ERROR {error}", file=sys.stderr)
        sys.exit(1)
    print(f"operations {main} writes {raw} filesystem {faults} manifest {manifest} "
          f"effects {len(EFFECTS)} cells {main + raw + faults + manifest} errors 0")
