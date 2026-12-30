#!/usr/bin/env python3
"""Сверка планов и матрицы приёмки Империума: карточки, граф связей, волны, индекс, матрица.

Источник связей — карточки (plans/README.md §2.8): `Зависит от` (блокирует старт), `Порядок интеграции`
(после/до/не позже), `Мягко` (двойник + повторный прогон, строка §4.3), `Перенесено из`/`Передано в`,
`Происхождение` (не входит в граф), `Исключена` (основание, почему в матрице и волнах нет),
`Версия 2` (основание; решение владельца D1086): карточка вне волн первой версии, карточка первой версии её не ждёт
(ни «Зависит от», ни «после», ни «Мягко»; «до карточки версии 2» допустимо), а строка матрицы, которую закрывают
карточки версии 2, помечена в начале причины блокировки: `**Версия 2**` — все задачи строки, `**Версия 2 — часть**` — часть.
Таблица волн §4.2 выводится из графа: по умолчанию сверяется (расхождение — ошибка), `--write-waves`
переписывает её. Каждая ошибка печатается строкой `ERROR файл:строка КАРТОЧКА причина`.
Код возврата 0 — чисто, 1 — есть ошибки.

P3A-01f: обороты порядка в свободных полях («Интеграция», «Результат», «Пояснение к связям») сверяются с графом;
критичные связи закреплены списком `tools/critical-links.json` (пропажа пары из графа — `critical_link_missing`);
`--refs` печатает строками `NOTE` идентификаторы из «Интеграции», которых нет в связях карточки (ошибкой не считается).

Запуск: python3 plugins/imperium/docs/tools/check_plans.py [--root каталог docs] [--write-waves] [--json файл] [--refs]
Инструмент документации: в продукт не входит.
"""
import collections, json, pathlib, re, sys

D = pathlib.Path(__file__).resolve().parent.parent
FIELDS = ['**Результат:**', '**Файлы:**', '**Вход:**', '**Выход:**', '**Зависит от:**', '**Проверки',
          '**Команда:**', '**Ворота:**', '**Интеграция:**', '**Закрывает:**']
PREFIXES = ['P3A', 'P3B', 'P3C', 'P3D', 'P31', 'P4', 'P5', 'P6A', 'P6B', 'P7', 'P8', 'PR', 'QD', 'LR']
ID = r'[A-Z][0-9A-Z]{0,3}-\d\d[a-z]?'
KNOWN_ID = r'(?:' + '|'.join(PREFIXES) + r')-\d\d[a-z]?'
HEAD = re.compile(r'## (?:\d+\. )?(' + ID + r')\. (.*)')
ROW = re.compile(r'^\| (R[\dX]+-\d\d) \| .*? \| .*? \| .*? \| .*? \| (.*?) \| (.*?) \| .*? \|$')
V2_ALL, V2_PART = '**Версия 2**', '**Версия 2 — часть**'
ORDER_KINDS = ('после', 'до', 'не позже')
# P3A-01f: свободные поля, где оборот порядка должен быть подтверждён прямой связью графа.
PROSE_FIELDS = ('Интеграция', 'Результат', 'Пояснение к связям')
ID_LIST = r'((?:' + ID + r'[\s,/и]*)+)'
# Длинная форма раньше короткой; границы слов — чтобы «перед» не находился в «передано».
PROSE_SEQUENCE = re.compile(r'\bсначала\s+(' + ID + r')\b[^.;]*?\bпотом\s+(' + ID + r')', re.I)
PROSE_CURRENT_FIRST = re.compile(r'\b(прежде чем|перед)\s+' + ID_LIST, re.I)   # текущая карточка раньше названной
PROSE_CURRENT_LATER = re.compile(r'\b(вслед за|следом за|только когда|не раньше|ждёт)\s+' + ID_LIST, re.I)
# «Карточку ждёт X», «её ждёт X» — ждёт X, а не текущая карточка: дополнение перед глаголом переворачивает направление.
PROSE_OBJECT_BEFORE_WAIT = re.compile(r'\b(карточку|задачу|её|ее|его|их|которую|которого|которые)\s+$', re.I)
CRITICAL_FILE = 'tools/critical-links.json'
CRITICAL_ROW = re.compile(r'^\s*\[\s*"(' + ID + r')"\s*,\s*"(' + ID + r')"\s*\]\s*,?\s*$')


def pos(name):
    return int(re.match(r'\d+', name.split('-')[1]).group())


class Plans:
    def __init__(self, root):
        self.root = root
        self.errors = []
        self.cards = {}      # id -> dict(title, file, line, body, start)
        self.positions = collections.defaultdict(list)
        self.headings = 0
        self.version2, self.rows_version2, self.rows_version2_part = {}, [], []

    def err(self, file, line, card, why):
        f = str(file)
        if f not in ('acceptance-matrix.md', CRITICAL_FILE) and not f.startswith('plans/'):
            f = 'plans/' + f
        self.errors.append((f, line, card or '-', why))

    # ---------- разбор ----------
    def load(self):
        for f in sorted((self.root / 'plans').glob('*.md')):
            if f.name == 'README.md':
                continue
            line = 1
            for part in re.split(r'(?m)^(?=## )', f.read_text()):
                start, line = line, line + part.count('\n')
                m = HEAD.match(part)
                if not m:
                    continue
                tid = m.group(1)
                self.headings += 1
                self.positions[tid].append(f'{f.name}:{start}')
                if tid.split('-')[0] not in PREFIXES:
                    self.err(f.name, start, tid, 'неизвестный префикс задачи (допустимы: ' + ', '.join(PREFIXES) + ')')
                self.cards[tid] = dict(title=m.group(2).strip(), file=f.name, start=start, body=part)

    def field(self, tid, name):
        c = self.cards[tid]
        m = re.search(r'(?m)^- \*\*' + re.escape(name) + r':\*\*(.*)$', c['body'])
        if not m:
            return None, c['start']
        return m.group(1).strip(), c['start'] + c['body'][:m.start()].count('\n')

    def ids_of(self, tid, text, line, what):
        """Разворачивает список ID и диапазонов `P3C-02…P3C-06`; остаток вне ID и разделителей — ошибка."""
        c = self.cards[tid]
        text = text.replace('...', '…')
        out = []
        for m in re.finditer('(' + ID + r')(?:…(' + ID + '))?', text):
            a, b = m.group(1), m.group(2)
            if b:
                if a.rsplit('-', 1)[0] != b.rsplit('-', 1)[0]:
                    self.err(c['file'], line, tid, f'{what}: диапазон {a}…{b} объединяет разные префиксы')
                    continue
                if pos(a) > pos(b):
                    self.err(c['file'], line, tid, f'{what}: обратный диапазон {a}…{b} (начало позже конца)')
                    continue
                span = [x for x in self.cards if x.rsplit('-', 1)[0] == a.rsplit('-', 1)[0] and pos(a) <= pos(x) <= pos(b)]
                if a not in self.cards or b not in self.cards:
                    self.err(c['file'], line, tid, f'{what}: конец диапазона {a}…{b} не найден среди карточек')
                out += span
            else:
                out.append(a)
        rest = re.sub('(' + ID + r')(?:…(' + ID + '))?', '', text)
        rest = re.sub(r'[\s,;.—–-]', '', rest)
        if rest:
            self.err(c['file'], line, tid, f'{what}: допустимы только ID и диапазоны; лишний текст «{rest[:40]}» '
                                            '(пояснения — в поле «Пояснение к связям»)')
        return out

    def known(self, tid, ref, line, what):
        if ref not in self.cards:
            self.err(self.cards[tid]['file'], line, tid, f'{what}: неизвестный ID {ref}')
            return False
        return True

    # ---------- граф ----------
    def graph(self):
        self.hard, self.order, self.soft, self.excluded, self.moved = {}, {}, {}, {}, {}
        self.version2 = {}
        for tid, c in self.cards.items():   # поле читается и у long-run: строки матрицы называют и их
            raw, ln = self.field(tid, 'Версия 2')
            if raw is None:
                continue
            if len(raw.strip('. —-')) < 5:
                self.err(c['file'], ln, tid, 'Версия 2: нужно основание')
            self.version2[tid] = raw
        for tid in self.cards:
            if tid.startswith('LR'):
                continue
            c = self.cards[tid]
            raw, ln = self.field(tid, 'Зависит от')
            deps = []
            if raw is not None:
                for d in self.ids_of(tid, raw, ln, 'Зависит от'):
                    if not self.known(tid, d, ln, 'Зависит от'):
                        continue
                    if d == tid:
                        self.err(c['file'], ln, tid, 'Зависит от: самоссылка')
                    elif d.startswith('LR'):
                        pass
                    elif d not in deps:
                        deps.append(d)
            self.hard[tid] = deps
            raw, ln = self.field(tid, 'Порядок интеграции')
            self.order[tid] = []
            if raw:
                for part in raw.split(';'):
                    part = part.strip().rstrip('.')
                    if not part:
                        continue
                    m = re.match('(' + '|'.join(ORDER_KINDS) + r')\s+(.*)$', part)
                    if not m:
                        self.err(c['file'], ln, tid, f'Порядок интеграции: ожидается «после|до|не позже ID», а не «{part[:40]}»')
                        continue
                    for d in self.ids_of(tid, m.group(2), ln, 'Порядок интеграции'):
                        if not self.known(tid, d, ln, 'Порядок интеграции'):
                            continue
                        if d == tid:
                            self.err(c['file'], ln, tid, 'Порядок интеграции: самоссылка')
                        elif not d.startswith('LR'):
                            self.order[tid].append((m.group(1), d))
            # свободное поле «Интеграция» не может содержать порядок, которого нет в структурном «Порядок интеграции»;
            # отсутствие структурного поля — не «ограничений нет», а те же ошибки (T452)
            iraw, iln = self.field(tid, 'Интеграция')
            if iraw:
                have = {('после' if k == 'после' else 'до', d) for k, d in self.order[tid]}
                for k, rest in re.findall(r'(после|до слияния|до|не позже)\s+((?:' + ID + r'[\s,/и]*)+)', iraw.replace('*', '')):
                    kind = 'после' if k == 'после' else 'до'
                    for d in re.findall(ID, rest):
                        if d in self.cards and (kind, d) not in have:
                            self.err(c['file'], iln, tid, f'Интеграция: «{k} {d}» не подтверждено полем «Порядок интеграции» '
                                                          '(добавьте структурную запись или уберите порядок из текста)')
            raw, ln = self.field(tid, 'Мягко')
            self.soft[tid] = []
            if raw:
                part = re.sub(r'\(.*?\)', '', raw)  # пояснения в скобках
                for d in self.ids_of(tid, part, ln, 'Мягко'):
                    if self.known(tid, d, ln, 'Мягко'):
                        self.soft[tid].append(d)
                        if d in self.hard[tid]:
                            self.err(c['file'], ln, tid, f'Мягко: {d} уже в «Зависит от» (связь не может быть и жёсткой, и мягкой)')
            raw, ln = self.field(tid, 'Исключена')
            if raw is not None:
                if len(raw.strip('. —-')) < 5:
                    self.err(c['file'], ln, tid, 'Исключена: нужно основание')
                else:
                    self.excluded[tid] = raw
                if tid in self.version2:
                    self.err(c['file'], ln, tid, 'карточка одновременно «Исключена» и «Версия 2»')
        for tid in self.hard:
            for d in self.hard[tid]:
                if d in self.excluded:
                    self.err(self.cards[tid]['file'], self.field(tid, 'Зависит от')[1], tid, f'Зависит от: {d} — исключённая карточка (инструмент), связь не имеет смысла')
            for k, d in self.order[tid]:
                if d in self.excluded:
                    self.err(self.cards[tid]['file'], self.field(tid, 'Порядок интеграции')[1], tid, f'Порядок интеграции: {k} {d} — исключённая карточка')
        # перенос обязательств
        gave, took = {}, {}
        for tid in self.hard:
            c = self.cards[tid]
            raw, ln = self.field(tid, 'Перенесено из')
            if raw:
                for m in re.finditer('(' + ID + r')\s*\((\d+)\)', raw):
                    took.setdefault(tid, []).append((m.group(1), m.group(2), ln))
            raw, ln = self.field(tid, 'Передано в')
            if raw:
                for m in re.finditer('(' + ID + r')\s*\((\d+)\)', raw):
                    gave.setdefault(tid, []).append((m.group(1), m.group(2), ln))
        for tid, lst in took.items():
            byn = collections.defaultdict(list)
            for src, n, ln in lst:
                byn[n].append(src)
            for n, srcs in byn.items():
                if len(set(srcs)) > 1:
                    self.err(self.cards[tid]['file'], lst[0][2], tid, f'Перенесено из: пункт ({n}) получен из нескольких источников ({", ".join(sorted(set(srcs)))}) — у пункта один источник')
            for src, n, ln in lst:
                c = self.cards[tid]
                if not self.known(tid, src, ln, 'Перенесено из'):
                    continue
                if src not in self.hard[tid]:
                    self.err(c['file'], ln, tid, f'Перенесено из {src}: {src} не назван в «Зависит от» получателя')
                if not any(g == tid and gn == n for g, gn, _ in gave.get(src, [])):
                    self.err(c['file'], ln, tid, f'Перенесено из {src} ({n}): в {src} нет записи «Передано в: {tid} ({n})»')
        for tid, lst in gave.items():
            for dst, n, ln in lst:
                c = self.cards[tid]
                if not self.known(tid, dst, ln, 'Передано в'):
                    continue
                if not any(s == tid and sn == n for s, sn, _ in took.get(dst, [])):
                    self.err(c['file'], ln, tid, f'Передано в {dst} ({n}): в {dst} нет записи «Перенесено из: {tid} ({n})»')
        # происхождение: ссылки на пункты индекса ревью README
        readme = (self.root / 'plans' / 'README.md').read_text()
        for tid in self.cards:
            raw, ln = self.field(tid, 'Происхождение')
            for t in re.findall(r'\bT\d{3}-\d\d\b', raw or ''):
                if not re.search(r'(?m)^\| ' + t + r' \|', readme):
                    self.err(self.cards[tid]['file'], ln, tid, f'Происхождение: пункт {t} не найден в индексе ревью README')
        # предшественники: жёсткие + порядок
        pred = {t: set(self.hard[t]) for t in self.hard}
        for t in self.hard:
            for kind, d in self.order[t]:
                if d not in pred:
                    continue
                if kind == 'после':
                    pred[t].add(d)
                else:
                    pred[d].add(t)
        self.pred = pred
        self.version2_links()
        self.prose_order()
        self.critical_links()
        self.levels = {}
        state = {}

        def visit(x, stack):
            if x in self.levels:
                return self.levels[x]
            if state.get(x) == 1:
                chain = stack[stack.index(x):] + [x]
                c = self.cards[x]
                self.err(c['file'], c['start'], x, 'цикл в связях: ' + ' → '.join(reversed(chain)) + ' (стрелка — «зависит от/после»)')
                return 0
            state[x] = 1
            lv = 0
            for p in sorted(pred[x]):
                lv = max(lv, 1 + visit(p, stack + [x]))
            state[x] = 2
            self.levels[x] = lv
            return lv

        for t in sorted(pred):
            visit(t, [])

    # ---------- версия 2 (D1086) ----------
    def version2_links(self):
        """Карточка первой версии не ждёт карточку версии 2: ни жёстко, ни порядком, ни двойником."""
        v2 = self.version2
        for tid in self.hard:
            c = self.cards[tid]
            if tid in v2:
                for kind, d in self.order[tid]:
                    if kind != 'после' and d in self.hard and d not in v2:
                        self.err(c['file'], self.field(tid, 'Порядок интеграции')[1], tid,
                                 f'Порядок интеграции: {kind} {d} — {d} карточка первой версии и не может ждать карточку версии 2')
                continue
            for d in self.hard[tid]:
                if d in v2:
                    self.err(c['file'], self.field(tid, 'Зависит от')[1], tid,
                             f'Зависит от: {d} — карточка версии 2, карточка первой версии не может её ждать')
            for kind, d in self.order[tid]:
                if kind == 'после' and d in v2:
                    self.err(c['file'], self.field(tid, 'Порядок интеграции')[1], tid,
                             f'Порядок интеграции: после {d} — карточка версии 2, карточка первой версии не может её ждать')
            for d in self.soft[tid]:
                if d in v2:
                    self.err(c['file'], self.field(tid, 'Мягко')[1], tid,
                             f'Мягко: {d} — карточка версии 2, заменить двойник в первой версии нечем')

    # ---------- порядок в прозе (P3A-01f) ----------
    def prose_pairs(self, tid, text):
        """Пары (раньше, потом, оборот) из оборотов порядка одного поля; «одновременно с X» пары не даёт."""
        text = text.replace('*', '').replace('`', '')
        pairs = []
        for m in PROSE_SEQUENCE.finditer(text):
            pairs.append((m.group(1), m.group(2), f'сначала {m.group(1)}, потом {m.group(2)}'))
        for m in PROSE_CURRENT_FIRST.finditer(text):
            for d in re.findall(ID, m.group(2)):
                pairs.append((tid, d, f'{m.group(1).lower()} {d}'))
        for m in PROSE_CURRENT_LATER.finditer(text):
            if m.group(1).lower() == 'ждёт' and PROSE_OBJECT_BEFORE_WAIT.search(text[:m.start()]):
                continue
            for d in re.findall(ID, m.group(2)):
                pairs.append((d, tid, f'{m.group(1).lower()} {d}'))
        return pairs

    def prose_order(self):
        for tid in self.hard:
            c = self.cards[tid]
            seen = set()
            for name in PROSE_FIELDS:
                raw, ln = self.field(tid, name)
                if not raw:
                    continue
                for first, then, phrase in self.prose_pairs(tid, raw):
                    if first == then or (first, then) in seen:
                        continue
                    seen.add((first, then))
                    unknown = [x for x in (first, then) if x not in self.cards]
                    if unknown:
                        self.err(c['file'], ln, tid, f'{name}: «{phrase}» — неизвестный ID {unknown[0]}')
                        continue
                    if then not in self.pred or first not in self.pred or first in self.excluded or then in self.excluded:
                        continue  # long-run и исключённые карточки в графе не участвуют
                    if first not in self.pred[then]:
                        self.err(c['file'], ln, tid, f'{name}: «{phrase}» не подтверждено связями: у {then} нет прямой связи '
                                                     f'«после {first}» (добавьте структурную запись или уберите порядок из текста)')

    # ---------- критичные связи (P3A-01f) ----------
    def critical_links(self):
        path = self.root / CRITICAL_FILE
        if not path.is_file():
            self.err(CRITICAL_FILE, 1, '-', 'critical_links_invalid: файл списка критичных связей не найден')
            return
        text = path.read_text()
        try:
            data = json.loads(text)
        except ValueError:
            data = None
        ok = isinstance(data, list) and len(data) > 0 and all(
            isinstance(x, list) and len(x) == 2 and all(isinstance(y, str) and re.fullmatch(ID, y) for y in x) for x in data)
        rows = [(i, CRITICAL_ROW.match(l)) for i, l in enumerate(text.splitlines(), 1)]
        rows = [(i, m.group(1), m.group(2)) for i, m in rows if m]
        if not ok or len(rows) != len(data):
            self.err(CRITICAL_FILE, 1, '-', 'critical_links_invalid: ожидается непустой JSON-массив пар ["раньше", "потом"], одна пара на строку')
            return
        seen = {}
        for ln, first, then in rows:
            if (first, then) in seen:
                self.err(CRITICAL_FILE, ln, then, f'critical_links_invalid: пара {first} → {then} повторена (строка {seen[(first, then)]})')
                continue
            seen[(first, then)] = ln
            if first not in self.cards or then not in self.cards:
                self.err(CRITICAL_FILE, ln, then, f'critical_link_missing: пара {first} → {then} называет неизвестный ID')
            elif first not in self.pred.get(then, ()):
                self.err(CRITICAL_FILE, ln, then, f'critical_link_missing: в графе нет прямой связи {first} → {then} '
                                                  '(у получателя нет «Зависит от» либо «после» на источник)')

    # ---------- ссылки «Интеграции» вне связей (P3A-01f, отчёт, не ошибка) ----------
    def loose_refs(self):
        notes = []
        for tid in self.hard:
            raw, ln = self.field(tid, 'Интеграция')
            if not raw:
                continue
            linked = set(self.hard[tid]) | {d for _, d in self.order[tid]} | set(self.soft[tid])
            for d in sorted(set(re.findall(ID, raw))):
                if d != tid and d in self.cards and d not in linked:
                    notes.append((self.cards[tid]['file'], ln, tid, d))
        return notes

    # ---------- таблица §4.3 ----------
    def soft_table(self):
        readme = self.root / 'plans' / 'README.md'
        text = readme.read_text()
        m = re.search(r'(?ms)^### 4\.3 .*?(?=^## |\Z)', text)
        base = text[:m.start()].count('\n') + 1 if m else 1
        rows = {}
        if m:
            for i, l in enumerate(m.group(0).splitlines()):
                r = re.match(r'^\| (' + ID + r') \| (' + ID + r') \| .*? \| (.*) \|$', l)
                if not r:
                    if re.match(r'^\| (?:P|L)', l):
                        self.err('README.md', base + i, '-', '§4.3: строка не разобрана: ' + l[:60])
                    continue
                key = (r.group(1), r.group(2))
                if key in rows:
                    self.err('README.md', base + i, key[0], f'§4.3: повтор пары {key[0]} → {key[1]}')
                rows[key] = (base + i, r.group(3))
        for (t, d), (ln, repl) in rows.items():
            if t not in self.cards or d not in self.cards:
                self.err('README.md', ln, t, f'§4.3: неизвестный ID в паре {t} → {d}')
                continue
            if 'повторный прогон' not in repl:
                self.err('README.md', ln, t, f'§4.3: пара {t} → {d}: нет условия «повторный прогон» после замены двойника')
            if d not in self.soft.get(t, []):
                self.err(self.cards[t]['file'], self.cards[t]['start'], t, f'§4.3 называет мягкую зависимость {d}, а в карточке нет «Мягко: {d}»')
        for t, ds in self.soft.items():
            for d in ds:
                if (t, d) not in rows:
                    self.err(self.cards[t]['file'], self.field(t, 'Мягко')[1], t, f'Мягко: {d} — нет строки в §4.3 README')

    # ---------- волны ----------
    def waves(self, write):
        path = self.root / 'plans' / 'README.md'
        text = path.read_text()
        m = re.search(r'(?m)^### 4\.2 Волны\n\n(\| Волна [^\n]*\n\|---[^\n]*\n)((?:\|[^\n]*\n)+)', text)
        if not m:
            self.err('README.md', 1, '-', '§4.2: таблица волн не найдена')
            return
        base = text[:m.start(2)].count('\n') + 1
        want = [t for t in self.cards if not t.startswith('LR') and t not in self.excluded and t not in self.version2]
        rows = []
        for i, l in enumerate(m.group(2).splitlines()):
            r = re.match(r'^\| (\d+) \| (\d+)(?:–(\d+))? \| (.*?) \| (.*) \|$', l)
            if not r:
                self.err('README.md', base + i, '-', '§4.2: строка таблицы волн не разобрана: ' + l[:60])
                continue
            lo, hi = int(r.group(2)), int(r.group(3) or r.group(2))
            rows.append(dict(n=r.group(1), lo=lo, hi=hi, body=r.group(4), cond=r.group(5), line=base + i))
        expect = 0
        for r in rows:
            if r['lo'] != expect or r['hi'] < r['lo']:
                self.err('README.md', r['line'], '-', f'§4.2: волна {r["n"]} охватывает уровни {r["lo"]}–{r["hi"]}, ожидалось начало с {expect}')
            expect = r['hi'] + 1
        top = max(self.levels.values(), default=0)
        if expect <= top:
            self.err('README.md', base + len(rows), '-', f'§4.2: уровни выше {expect - 1} (до {top}) не охвачены ни одной волной')
        if write:
            self._pending_write = (path, text, m, rows, want)
            return
        seen = collections.defaultdict(list)
        for r in rows:
            for lv, ids in re.findall(r'L(\d+): ([^;]*)', r['body']):
                for t in [x.strip() for x in ids.split(',') if x.strip()]:
                    seen[t].append((int(lv), r))
        for t, lst in seen.items():
            if t not in self.cards:
                self.err('README.md', lst[0][1]['line'], t, '§4.2: в таблице волн неизвестный ID')
            elif t in self.excluded or t.startswith('LR'):
                self.err('README.md', lst[0][1]['line'], t, '§4.2: исключённая/long-run карточка не должна быть в волнах')
            elif t in self.version2:
                self.err('README.md', lst[0][1]['line'], t, '§4.2: карточка версии 2 не должна быть в волнах')
            elif len(lst) > 1:
                self.err('README.md', lst[0][1]['line'], t, '§4.2: карточка учтена в таблице волн несколько раз')
            if t in self.levels and t not in self.excluded and t not in self.version2:
                lv, r = lst[0]
                if lv != self.levels[t]:
                    self.err('README.md', r['line'], t, f'§4.2: в таблице уровень {lv}, по связям карточек {self.levels[t]}')
                elif not r['lo'] <= lv <= r['hi']:
                    self.err('README.md', r['line'], t, f'§4.2: уровень {lv} вне диапазона волны {r["lo"]}–{r["hi"]}')
        for t in sorted(want):
            if t not in seen:
                c = self.cards[t]
                self.err(c['file'], c['start'], t, f'карточки нет в таблице волн §4.2 (уровень по связям {self.levels.get(t)}); внесите её или добавьте «Исключена: основание»')

    # ---------- индекс §8 ----------
    def index(self):
        text = (self.root / 'plans' / 'README.md').read_text()
        m = re.search(r'(?ms)^## 8\. Индекс задач.*', text)
        if not m:
            self.err('README.md', 1, '-', '§8: индекс задач не найден')
            return
        base = text[:m.start()].count('\n') + 1
        seen = collections.defaultdict(list)
        for i, l in enumerate(m.group(0).splitlines()):
            r = re.match(r'^\| (' + ID + r') \| .*? \| `?([\w.-]+\.md)`? \|', l)
            if r:
                seen[r.group(1)].append((base + i, r.group(2)))
        for t, lst in seen.items():
            if t not in self.cards:
                self.err('README.md', lst[0][0], t, '§8: в индексе есть ID без карточки')
            else:
                if len(lst) > 1:
                    self.err('README.md', lst[1][0], t, '§8: строка индекса повторена')
                if lst[0][1] != self.cards[t]['file']:
                    self.err('README.md', lst[0][0], t, f'§8: индекс называет файл {lst[0][1]}, карточка в {self.cards[t]["file"]}')
        for t, c in self.cards.items():
            if t not in seen:
                self.err(c['file'], c['start'], t, '§8: карточки нет в индексе задач README')

    # ---------- матрица ----------
    def matrix(self):
        closes = collections.defaultdict(set)
        for tid, c in self.cards.items():
            if tid.startswith('LR'):
                continue
            for fl in FIELDS:
                if fl not in c['body']:
                    self.err(c['file'], c['start'], tid, 'нет поля ' + fl)
            raw, ln = self.field(tid, 'Закрывает')
            for a, b in re.findall(r'(R\d\d-\d\d)(?:…(R\d\d-\d\d))?', raw or ''):
                if b:
                    for i in range(int(a[4:]), int(b[4:]) + 1):
                        closes[tid].add(f'{a[:3]}-{i:02d}')
                else:
                    closes[tid].add(a)
            if not closes[tid] and tid not in self.excluded:
                self.err(c['file'], ln, tid, 'Закрывает: пусто, а «Исключена: основание» нет — карточка не учтена ни в матрице, ни как исключение')
            if closes[tid] and tid in self.excluded:
                self.err(c['file'], ln, tid, 'карточка одновременно «Исключена» и закрывает строки матрицы')
        mfile = self.root / 'acceptance-matrix.md'
        rows = []
        for i, l in enumerate(mfile.read_text().splitlines(), 1):
            r = ROW.match(l)
            if r:
                rows.append((r.group(1), [x.strip() for x in r.group(2).split(',')], i))
                self.version2_row(r.group(1), rows[-1][1], r.group(3).strip(), i)
        listed = set()
        rowsets = collections.defaultdict(set)
        first = {}
        for rid, tl, ln in rows:
            if rid in first:
                self.err('acceptance-matrix.md', ln, rid, f'строка {rid} повторяется (первая — строка {first[rid]})')
            first.setdefault(rid, ln)
            seen = set()
            for t in tl:
                if t in seen:
                    self.err('acceptance-matrix.md', ln, rid, f'задача {t} названа в строке дважды')
                seen.add(t)
            for t in tl:
                if t in ('', '—', '-'):
                    self.err('acceptance-matrix.md', ln, rid, 'пустое поле «Задача плана» (строка без исполнителя)')
                elif t not in self.cards:
                    self.err('acceptance-matrix.md', ln, rid, f'задача {t} из матрицы не найдена среди карточек')
                else:
                    rowsets[t].add(rid)
                    listed.add((rid, t))
                    if not t.startswith('LR') and rid not in closes[t]:
                        self.err('acceptance-matrix.md', ln, rid, f'матрица называет {t}, а карточка {t} не «Закрывает» {rid}')
                    if t in self.excluded:
                        self.err('acceptance-matrix.md', ln, rid, f'матрица называет исключённую карточку {t}')
        allrows = {r for r, _, _ in rows}
        for t, cs in sorted(closes.items()):
            for r in sorted(cs):
                c = self.cards[t]
                if r not in allrows:
                    self.err(c['file'], self.field(t, 'Закрывает')[1], t, f'Закрывает: строки {r} нет в матрице')
                elif (r, t) not in listed:
                    self.err(c['file'], self.field(t, 'Закрывает')[1], t, f'Закрывает {r}, а в матрице эта задача в строке {r} не названа')
        self.rows, self.closes = rows, closes

    def version2_row(self, rid, tasks, block, ln):
        """Строка матрицы, которую закрывают карточки версии 2, помечена в причине блокировки — и только она."""
        known = [t for t in tasks if t in self.cards]
        v2 = [t for t in known if t in self.version2]
        names = ', '.join(v2)
        if v2 and len(v2) == len(known):
            self.rows_version2.append(rid)
            if not block.startswith(V2_ALL):
                self.err('acceptance-matrix.md', ln, rid, f'строку закрывают только карточки версии 2 ({names}), '
                                                          f'а причина блокировки не начинается с «{V2_ALL}»')
        elif v2:
            self.rows_version2_part.append(rid)
            if not block.startswith(V2_PART):
                self.err('acceptance-matrix.md', ln, rid, f'часть задач строки — версия 2 ({names}), '
                                                          f'а причина блокировки не начинается с «{V2_PART}»')
        elif block.startswith('**Версия 2'):
            self.err('acceptance-matrix.md', ln, rid, 'причина блокировки помечена «Версия 2», а карточек версии 2 в строке нет')

    def run(self, write_waves=False):
        self.load()
        for t, p in sorted(self.positions.items()):
            if len(p) > 1:
                self.err(p[0].split(':')[0], int(p[0].split(':')[1]), t, 'повторный ID карточки: ' + ', '.join(p))
        self.graph()
        self.soft_table()
        self.waves(write_waves)
        self.index()
        self.matrix()
        if write_waves:
            if self.errors:
                self.err('README.md', 1, '-', '--write-waves: таблица волн не переписана, пока в планах есть ошибки (исправьте их и повторите)')
            else:
                self.write_waves()
        return self.errors

    def write_waves(self):
        path, text, m, rows, want = self._pending_write
        for r in rows:
            parts = []
            for lv in range(r['lo'], r['hi'] + 1):
                ids = sorted(t for t in want if self.levels.get(t) == lv)
                if ids:
                    parts.append(f'L{lv}: ' + ', '.join(ids))
            r['body'] = '; '.join(parts)
        out = ''.join(f"| {r['n']} | {r['lo']}–{r['hi']} | {r['body']} | {r['cond']} |\n" if r['hi'] != r['lo']
                      else f"| {r['n']} | {r['lo']} | {r['body']} | {r['cond']} |\n" for r in rows)
        path.write_text(text[:m.start(2)] + out + text[m.end(2):])


def main():
    root = pathlib.Path(sys.argv[sys.argv.index('--root') + 1]) if '--root' in sys.argv else D
    p = Plans(root)
    errors = p.run('--write-waves' in sys.argv)
    seen = set()
    for f, ln, card, why in errors:
        if (f, ln, card, why) in seen:
            continue
        seen.add((f, ln, card, why))
        print(f'ERROR {f}:{ln} {card} {why}')
    lr = [t for t in p.cards if t.startswith('LR')]
    print('tasks', len([t for t in p.cards if not t.startswith('LR')]), 'long-run', len(lr), 'headings', p.headings,
          'excluded', len(p.excluded), 'version2', len(p.version2), 'edges', sum(len(v) for v in p.hard.values()), 'errors', len(seen))
    if '--refs' in sys.argv:
        for f, ln, card, ref in p.loose_refs():
            print(f'NOTE plans/{f}:{ln} {card} Интеграция: {ref} назван вне связей карточки (структурная запись, пояснение либо «ссылка не связь»)')
    if '--json' in sys.argv:
        json.dump(dict(levels=p.levels, errors=sorted(seen), version2=sorted(p.version2), rows_version2=p.rows_version2,
                       rows_version2_part=p.rows_version2_part), open(sys.argv[sys.argv.index('--json') + 1], 'w'), ensure_ascii=False)
    return 1 if seen else 0


if __name__ == '__main__':
    sys.exit(main())
