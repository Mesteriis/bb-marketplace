#!/usr/bin/env python3
"""Сверка матрицы приёмки и планов Империума.

Проверяет: у каждой карточки задачи плана есть обязательные поля; каждая задача,
названная в колонке «Задача плана» матрицы, существует и в «Закрывает» называет
эту строку; каждая строка, которую задача объявляет закрытой, есть в матрице
и называет эту задачу. Код возврата 0 — сверка чистая, 1 — есть расхождения.

Повторный идентификатор задачи (два заголовка с одним ID) — ошибка: печатается
`duplicate task ids: <ID> (<файл>:<строка>, <файл>:<строка>)`, код возврата 1.

Запуск: python3 plugins/imperium/docs/tools/check_plans.py [--root каталог docs] [--json файл]
"""
import collections, json, pathlib, re, sys

D = pathlib.Path(__file__).resolve().parent.parent
FIELDS = ['**Результат:**', '**Файлы:**', '**Вход:**', '**Выход:**', '**Зависит от:**', '**Проверки',
          '**Команда:**', '**Ворота:**', '**Интеграция:**', '**Закрывает:**']
HEAD = re.compile(r'## (?:\d+\. )?((?:P3A|P3B|P3C|P3D|P31|P4|P5|P6A|P6B|P7|P8|LR)-\d\d[a-z]?)\. (.*)')
ROW = re.compile(r'(?m)^\| (R[\dX]+-\d\d) \| .*? \| .*? \| .*? \| .*? \| (.*?) \| (.*?) \| .*? \|$')


def main():
    root = pathlib.Path(sys.argv[sys.argv.index('--root') + 1]) if '--root' in sys.argv else D
    tasks, closes, problems = {}, collections.defaultdict(set), []
    positions, headings = collections.defaultdict(list), 0
    for f in sorted((root / 'plans').glob('*.md')):
        if f.name == 'README.md':
            continue
        line = 1
        for part in re.split(r'(?m)^(?=## )', f.read_text()):
            start, line = line, line + part.count('\n')
            m = HEAD.match(part)
            if not m:
                continue
            tid = m.group(1)
            headings += 1
            positions[tid].append(f'{f.name}:{start}')
            tasks[tid] = (m.group(2).strip(), f.name)
            if tid.startswith('LR'):
                continue
            problems += [(tid, 'нет поля ' + fl) for fl in FIELDS if fl not in part]
            c = re.search(r'\*\*Закрывает:\*\*(.*)', part)
            if c:
                for a, b in re.findall(r'(R\d\d-\d\d)(?:…(R\d\d-\d\d))?', c.group(1)):
                    if b:
                        for i in range(int(a[4:]), int(b[4:]) + 1):
                            closes[tid].add(f'{a[:3]}-{i:02d}')
                    else:
                        closes[tid].add(a)
    duplicates = {t: p for t, p in positions.items() if len(p) > 1}
    for t, p in sorted(duplicates.items()):
        print(f'duplicate task ids: {t} ({", ".join(p)})')
    rows = ROW.findall((root / 'acceptance-matrix.md').read_text())
    missing, mismatch = set(), []
    for rid, tl, _ in rows:
        for t in [x.strip() for x in tl.split(',')]:
            if t not in tasks:
                missing.add(t)
            elif not t.startswith('LR') and rid not in closes[t]:
                mismatch.append((rid, t))
    claims = [(t, r) for t, cs in closes.items() for r in sorted(cs)
              if not any(r == rid and t in [x.strip() for x in tl.split(',')] for rid, tl, _ in rows)]
    print('tasks', len(tasks), 'headings', headings); print('problems', problems)
    print('missing task ids in matrix', sorted(missing))
    print('rows', len(rows), 'mismatch', len(mismatch)); print('claims not in matrix', len(claims))
    if '--json' in sys.argv:
        json.dump(dict(tasks=tasks, mismatch=mismatch, claims=claims), open(sys.argv[sys.argv.index('--json') + 1], 'w'), ensure_ascii=False)
    return 1 if (duplicates or problems or missing or mismatch or claims) else 0


if __name__ == '__main__':
    sys.exit(main())
