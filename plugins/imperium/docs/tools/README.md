# Инструменты сверки документов

`check_plans.py` — сверка `acceptance-matrix.md` и `plans/*.md` (только стандартная библиотека Python 3).

Запуск из корня репозитория:

```
python3 plugins/imperium/docs/tools/check_plans.py
```

Чистый результат: `problems []`, `missing task ids in matrix []`, `mismatch 0`, `claims not in matrix 0`, код возврата 0. Любое расхождение даёт код 1. Необязательный `--json <файл>` сохраняет списки расхождений.
Запускать после каждой правки матрицы или карточек планов.
