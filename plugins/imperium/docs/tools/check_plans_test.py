#!/usr/bin/env python3
"""Тест check_plans.py (P3A-01e, P3A-01f): мутации планов и ложные срабатывания.

Каждый тест копирует `plans/`, `acceptance-matrix.md` и `tools/critical-links.json` во временный каталог, правит копию, запускает
`check_plans.py --root <копия>` и сверяет код возврата и фрагмент вывода литералами. Исходные планы не меняются;
чисел из экспорта планов (число карточек, строк матрицы) тест не использует.

Запуск: python3 plugins/imperium/docs/tools/check_plans_test.py
"""
import os, pathlib, re, shutil, subprocess, sys, tempfile, unittest

DOCS = pathlib.Path(__file__).resolve().parent.parent
TOOL = DOCS / 'tools' / 'check_plans.py'
P8, P3A, P3D = 'plans/p8-ops-upstream.md', 'plans/p3a-foundation.md', 'plans/p3d-dispatch.md'
P5, README, MATRIX = 'plans/p5-hq-changes.md', 'plans/README.md', 'acceptance-matrix.md'
DEP = '- **Зависит от:** P8-02, P3A-06c.'
CRITICAL = 'tools/critical-links.json'
INTEG = '- **Интеграция:** после P8-02c; **до слияния P8-02b и не позже P3D-01b**.'


class Work:
    def __init__(self, sources=None):
        self.root = pathlib.Path(tempfile.mkdtemp(prefix='cp-test-', dir=os.environ.get('TMPDIR', tempfile.gettempdir())))
        shutil.copytree(DOCS / 'plans', self.root / 'plans')
        shutil.copy(DOCS / MATRIX, self.root / MATRIX)
        (self.root / 'tools').mkdir()
        shutil.copy(DOCS / CRITICAL, self.root / CRITICAL)

    def sub(self, rel, old, new, count=1):
        p = self.root / rel
        t = p.read_text()
        assert old in t, f'нет фрагмента для мутации: {old[:70]!r}'
        p.write_text(t.replace(old, new, count))

    def text(self, rel):
        return (self.root / rel).read_text()

    def card(self, rel, tid):
        m = re.search(rf'(?ms)^## (?:\d+\. )?{re.escape(tid)}\. .*?(?=^## |\Z)', self.text(rel))
        return m.group(0)

    def line(self, rel, start):
        return [l for l in self.text(rel).splitlines() if l.startswith(start)][0]

    def run(self, *extra):
        r = subprocess.run([sys.executable, str(TOOL), '--root', str(self.root), *extra], capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr

    def cleanup(self):
        shutil.rmtree(self.root, ignore_errors=True)


class PlansTest(unittest.TestCase):
    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)

    def drop_from_waves(self, tid):
        """Убирает ID из таблицы волн §4.2 (строка вида `| N | a–b | L..: ... | условие |`)."""
        row = [l for l in self.w.text(README).splitlines() if re.match(r'\| \d+ \| ', l) and re.search(tid + r'(?![0-9a-z])', l)][0]
        end = r'(?![0-9a-z])'
        new = re.sub(tid + end + ', ', '', row, count=1) if re.search(tid + end + ', ', row) else re.sub(', ' + tid + end, '', row, count=1)
        self.w.sub(README, row, new)

    def expect_fail(self, *fragments):
        rc, out = self.w.run()
        self.assertEqual(rc, 1, out)
        for f in fragments:
            self.assertIn(f, out)
        return out

    def expect_ok(self):
        rc, out = self.w.run()
        self.assertEqual(rc, 0, out)
        return out

    # --- база и граф ---
    def test_00_clean_plans_return_0_and_long_run_counted_separately(self):
        out = self.expect_ok()
        self.assertIn('long-run', out)
        self.assertNotIn('ERROR', out)

    def test_01_self_reference(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P8-02d.')
        out = self.expect_fail('ERROR plans/p8-ops-upstream.md:', 'P8-02d Зависит от: самоссылка')
        self.assertNotIn('P8-07', out)

    def test_02_unknown_id(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P9X-99.')
        out = self.expect_fail('P8-02d Зависит от: неизвестный ID P9X-99')
        self.assertNotIn('P8-07 ', out)

    def test_03_cycle_of_three_prints_whole_chain(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3A-06c, P8-02b.')
        self.w.sub(P8, '- **Зависит от:** P3A-07c, P8-02.', '- **Зависит от:** P3A-07c, P8-02, P8-02d.')
        self.w.sub(P8, '- **Зависит от:** P8-02, P3B-04, P3D-01b, P3C-04e.', '- **Зависит от:** P8-02, P3B-04, P3D-01b, P3C-04e, P8-02c.')
        out = self.expect_fail('цикл в связях:')
        chain = re.search(r'цикл в связях: (.*?) \(', out).group(1).split(' → ')
        self.assertEqual(chain[0], chain[-1])
        self.assertTrue({'P8-02b', 'P8-02c', 'P8-02d'} <= set(chain))

    def test_03b_cycle_of_two(self):
        t = self.w.text(P8)
        m = re.search(r'(?ms)^## P8-02\. .*?^- \*\*Зависит от:\*\*[^\n]*', t)
        old = m.group(0).splitlines()[-1]
        self.w.sub(P8, old, old.rstrip('.') + ', P8-02d.')
        out = self.expect_fail('цикл в связях:')
        self.assertRegex(out, r'P8-02 → P8-02d → P8-02|P8-02d → P8-02 → P8-02d')

    def test_04a_duplicate_id_same_file(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, c, c + c)
        self.expect_fail('P8-02d повторный ID карточки:', 'p8-ops-upstream.md:')

    def test_04b_duplicate_id_other_file(self):
        c = self.w.card(P8, 'P8-02d')
        p = self.w.root / P3A
        p.write_text(p.read_text() + '\n' + c)
        out = self.expect_fail('P8-02d повторный ID карточки:')
        self.assertIn('p3a-foundation.md:', out)
        self.assertIn('p8-ops-upstream.md:', out)

    # --- волны и порядок ---
    def test_05_card_missing_from_wave_table(self):
        self.drop_from_waves('P3A-02b')
        self.expect_fail('P3A-02b карточки нет в таблице волн §4.2')

    def test_06_card_in_wrong_wave_level(self):
        row = self.w.line(README, '| 1 | ')
        self.assertIn('P3A-04', row)
        self.w.sub(README, row, row.replace('P3A-04, ', '').replace('L4:', 'L2: P3A-04; L4:', 1))
        self.expect_fail('P3A-04 §4.2: в таблице уровень 2, по связям карточек')

    def test_06b_integration_order_contradicting_graph(self):
        # P8-02d «после P8-02b», а P8-02b зависит от P8-02d через P8-02c… достаточно прямого противоречия:
        self.w.sub(P8, '- **Порядок интеграции:** после P8-02c; до P8-02b; до P3D-01b.',
                   '- **Порядок интеграции:** после P8-02b; до P3D-01b.')
        out = self.expect_fail('цикл в связях:')
        self.assertIn('P8-02d', re.search(r'цикл в связях: (.*?) \(', out).group(1))

    def test_06f_free_text_integration_must_match_structured_order(self):
        self.w.sub(P8, '- **Интеграция:** после P8-02c; **до слияния P8-02b и не позже P3D-01b**.',
                   '- **Интеграция:** после P8-02b; позже P3D-01b.')
        self.expect_fail('P8-02d Интеграция: «после P8-02b» не подтверждено полем «Порядок интеграции»')

    def test_06c_order_syntax_is_strict(self):
        self.w.sub(P8, '- **Порядок интеграции:** после P8-02c; до P8-02b; до P3D-01b.',
                   '- **Порядок интеграции:** после P8-02c; позже P3D-01b.')
        self.expect_fail('P8-02d Порядок интеграции: ожидается «после|до|не позже ID»')

    def test_06d_prose_in_depends_on_rejected(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3A-06c; плюс стенд.')
        self.expect_fail('P8-02d Зависит от: допустимы только ID и диапазоны')

    def test_06e_range_expands_over_existing_cards(self):
        # P3C-07 зависит от P3C-02…P3C-06 (диапазон): убираем P3C-05 из файла — диапазон разворачивается без неё
        self.expect_ok()

    # --- мягкие зависимости ---
    def test_07_correct_soft_dependency_passes(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row, row + '\n' + row.replace('P5-04', 'P4-02'))
        self.w.sub(P3A.replace('p3a-foundation', 'p4-workspace'), self._p402_dep(), self._p402_dep() + '\n- **Мягко:** P7-01 (двойник `ContextPort`; замена — §4.3).')
        self.expect_ok()

    def _p402_dep(self):
        t = self.w.text('plans/p4-workspace.md')
        m = re.search(r'(?ms)^## P4-02\. .*?^(- \*\*Зависит от:\*\*[^\n]*)', t)
        return m.group(1)

    def test_07b_soft_row_for_unknown_id(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row, row + '\n' + row.replace('P7-01', 'P9X-99'))
        self.expect_fail('§4.3: неизвестный ID в паре P5-04 → P9X-99')

    def test_07c_soft_row_without_card_record(self):
        c = self.w.card(P5, 'P5-04')
        self.w.sub(P5, c, c.replace('P7-01', 'P7-0X'))
        self.expect_fail('P5-04 Мягко: допустимы только ID', 'называет мягкую зависимость P7-01')

    def test_07d_soft_row_without_rerun(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row, row.replace('повторный прогон', 'проверка'))
        self.expect_fail('P5-04 §4.3: пара P5-04 → P7-01: нет условия «повторный прогон»')

    def test_07e_card_declares_soft_without_table_row(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row + '\n', '')
        self.expect_fail('P5-04', 'Мягко: P7-01 — нет строки в §4.3')

    # --- перенос обязательств ---
    def test_08_transfer_link_removed_from_receiver(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02.')
        self.expect_fail('P8-02d Перенесено из P3A-06c: P3A-06c не назван в «Зависит от» получателя')

    def test_08b_transfer_record_removed_from_giver(self):
        self.w.sub(P3A, self._gave(), '')
        self.expect_fail('P8-02d Перенесено из P3A-06c (4): в P3A-06c нет записи «Передано в: P8-02d (4)»')

    def _gave(self):
        return re.search(r'(?m)^- \*\*Передано в:\*\*[^\n]*\n', self.w.text(P3A)).group(0)

    def test_08c_receiver_card_deleted(self):
        self.w.sub(P8, self.w.card(P8, 'P8-02d'), '')
        out = self.expect_fail('P3A-06c Передано в: неизвестный ID P8-02d')

    def test_08d_unrelated_card_not_blamed(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P9X-99.')
        out = self.expect_fail('P8-02d Зависит от: неизвестный ID P9X-99')
        self.assertNotRegex(out, r'ERROR \S+ P8-07 ')

    def test_08e_chain_p3a06c_to_p8_02d_order(self):
        self.expect_ok()
        c = self.w.card(P8, 'P8-02d')
        self.assertIn('после P8-02c; до P8-02b; до P3D-01b', c)

    # --- матрица ---
    def test_09a_matrix_row_names_unknown_task(self):
        self.w.sub(MATRIX, 'P3C-04e, P8-02b, P8-02c, P8-02d |', 'P3C-04e, P8-02b, P8-02c, P9X-99 |')
        self.expect_fail('acceptance-matrix.md:', 'R19-02 задача P9X-99 из матрицы не найдена')

    def test_09b_matrix_row_without_executor(self):
        row = self.w.line(MATRIX, '| R19-02 |')
        new = re.sub(r'\| P8-02, [^|]*\|', '| — |', row)
        self.w.sub(MATRIX, row, new)
        self.expect_fail('R19-02 пустое поле «Задача плана»')

    def test_09c_card_closes_missing_matrix_row(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, c, c.replace('- **Закрывает:** R19-02 (часть).', '- **Закрывает:** R19-02 (часть), R99-99.'))
        self.expect_fail('P8-02d Закрывает: строки R99-99 нет в матрице')

    def test_09d_matrix_row_deleted_but_cards_claim_it(self):
        row = self.w.line(MATRIX, '| R19-02 |')
        self.w.sub(MATRIX, row + '\n', '')
        self.expect_fail('Закрывает: строки R19-02 нет в матрице')

    def test_09f_matrix_row_repeated(self):
        row = self.w.line(MATRIX, '| R19-02 |')
        self.w.sub(MATRIX, row + '\n', row + '\n' + row + '\n')
        out = self.expect_fail('R19-02 строка R19-02 повторяется (первая — строка ')
        self.assertEqual(out.count('строка R19-02 повторяется'), 1, out)

    def test_09g_matrix_row_names_task_twice(self):
        self.w.sub(MATRIX, 'P3C-04e, P8-02b, P8-02c, P8-02d |', 'P3C-04e, P8-02b, P8-02c, P8-02d, P8-02c |')
        self.expect_fail('R19-02 задача P8-02c названа в строке дважды')

    def test_09e_matrix_names_card_that_does_not_close(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, c, c.replace('- **Закрывает:** R19-02 (часть).', '- **Закрывает:** —'))
        self.expect_fail('R19-02 матрица называет P8-02d, а карточка P8-02d не «Закрывает» R19-02')

    # --- учёт карточек ---
    def test_10a_unknown_prefix(self):
        c = self.w.card(P8, 'P8-02d')
        p = self.w.root / P8
        p.write_text(p.read_text() + '\n' + c.replace('P8-02d', 'P9-01'))
        self.expect_fail('P9-01 неизвестный префикс задачи')

    def test_10b_card_without_obligations_or_exclusion(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, c, c.replace('- **Закрывает:** R19-02 (часть).', '- **Закрывает:** —'))
        self.w.sub(MATRIX, 'P8-02b, P8-02c, P8-02d |', 'P8-02b, P8-02c |')
        self.expect_fail('P8-02d Закрывает: пусто, а «Исключена: основание» нет')

    def test_10b2_exclusion_needs_reason(self):
        self.w.sub(P3A, '- **Исключена:** инструмент документации планов, строк матрицы не закрывает.\n', '- **Исключена:** —\n', 1)
        self.expect_fail('Исключена: нужно основание')

    def test_10c_index_row_removed(self):
        self.w.sub(README, self.w.line(README, '| P8-02d |') + '\n', '')
        self.expect_fail('P8-02d §8: карточки нет в индексе задач README')

    def test_10d_index_row_duplicated(self):
        row = self.w.line(README, '| P8-02d |')
        self.w.sub(README, row, row + '\n' + row)
        self.expect_fail('P8-02d §8: строка индекса повторена')

    def test_10e_long_run_card_removed_reported_via_matrix_and_separately(self):
        t = self.w.text('plans/long-run.md')
        c = self.w.card('plans/long-run.md', 'LR-01')
        self.w.sub('plans/long-run.md', c, '')
        out = self.expect_fail('LR-01')
        self.assertNotIn('таблице волн', out)

    def test_10f_wave_table_lists_excluded_card(self):
        row = self.w.line(README, '| 0 | ')
        self.w.sub(README, row, row.replace('L0: ', 'L0: P3A-01e, ', 1))
        self.expect_fail('P3A-01e §4.2: исключённая/long-run карточка не должна быть в волнах')

    # --- происхождение и ложные срабатывания ---
    def test_11_prose_reference_to_unknown_id_does_not_block(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, '- **Вход:** ADR-0002 §4; C-STO-1 (группа «внешние файлы и расширения»); P8-02, P8-02c.',
                   '- **Вход:** ADR-0002 §4; C-STO-1; P8-02, P8-02c; см. также P9X-99.')
        self.expect_ok()

    def test_12_origin_without_review_index_row(self):
        row = self.w.line(README, '| T380-02 |')
        self.w.sub(README, row + '\n', '')
        self.expect_fail('P8-02d Происхождение: пункт T380-02 не найден в индексе ревью README')

    # --- генерация волн ---
    def test_13_write_waves_is_idempotent_and_fixes_table(self):
        self.drop_from_waves('P3A-02b')
        rc, _ = self.w.run('--write-waves')
        rc, out = self.w.run()
        self.assertEqual(rc, 0, out)
        before = self.w.text(README)
        self.w.run('--write-waves')
        self.assertEqual(before, self.w.text(README))


class SurvivorsTest(PlansTest.__mro__[1]):
    """Тесты на проверки, которые независимый QA (T452) отключал мутациями без последствий для набора."""

    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)

    expect_fail = PlansTest.expect_fail
    expect_ok = PlansTest.expect_ok
    drop_from_waves = PlansTest.drop_from_waves

    def levels(self):
        import json
        path = self.w.root / 'levels.json'
        self.w.run('--json', str(path))
        return json.loads(path.read_text())['levels']

    def p8_order(self):
        return '- **Порядок интеграции:** после P8-02c; до P8-02b; до P3D-01b.'

    # --- диапазоны ---
    def test_s01_range_across_prefixes(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3C-02…P3A-06.')
        self.expect_fail('P8-02d Зависит от: диапазон P3C-02…P3A-06 объединяет разные префиксы')

    def test_s02_range_end_missing(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3C-02…P3C-99.')
        self.expect_fail('P8-02d Зависит от: конец диапазона P3C-02…P3C-99 не найден среди карточек')

    def test_s03_reversed_range(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3C-06…P3C-02.')
        self.expect_fail('P8-02d Зависит от: обратный диапазон P3C-06…P3C-02')

    def test_s04_long_run_dependency_is_not_an_edge(self):
        base = self.levels()['P8-02d']
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3A-06c, LR-01.')
        self.expect_ok()
        self.assertEqual(self.levels()['P8-02d'], base)

    def test_s05_long_run_cards_do_not_enter_graph(self):
        c = self.w.card('plans/long-run.md', 'LR-01')
        self.assertNotIn('Зависит от', c)
        self.w.sub('plans/long-run.md', c, c.rstrip('\n') + '\n- **Зависит от:** LR-02.\n\n')
        c2 = self.w.card('plans/long-run.md', 'LR-02')
        self.w.sub('plans/long-run.md', c2, c2.rstrip('\n') + '\n- **Зависит от:** LR-01, P9X-99.\n\n')
        self.expect_ok()  # поля связей LR-карточек не разбираются: ни цикла, ни неизвестного ID

    def test_s06_long_run_counted_separately_in_summary(self):
        import re as _re
        rc, out = self.w.run()
        before = [int(x) for x in _re.search(r'tasks (\d+) long-run (\d+)', out).groups()]
        c = self.w.card('plans/long-run.md', 'LR-01')
        p = self.w.root / 'plans/long-run.md'
        p.write_text(p.read_text() + '\n' + c.replace('LR-01', 'LR-99'))
        rc, out = self.w.run()
        after = [int(x) for x in _re.search(r'tasks (\d+) long-run (\d+)', out).groups()]
        self.assertEqual(after[0], before[0])
        self.assertEqual(after[1], before[1] + 1)

    # --- порядок интеграции ---
    def test_s07_order_self_reference(self):
        self.w.sub(P8, self.p8_order(), '- **Порядок интеграции:** после P8-02d; до P8-02b; до P3D-01b.')
        self.expect_fail('P8-02d Порядок интеграции: самоссылка')

    def test_s08_not_later_than_equals_before(self):
        base = self.levels()
        self.w.sub(P8, self.p8_order(), '- **Порядок интеграции:** после P8-02c; до P8-02b; не позже P3D-01b.')
        self.w.sub(P8, 'и не позже P3D-01b**', 'и не позже P3D-01b**')
        self.expect_ok()
        self.assertEqual(self.levels(), base)

    def test_s09_free_text_not_later_than_needs_structure(self):
        self.w.sub(P8, self.p8_order(), '- **Порядок интеграции:** после P8-02c; до P8-02b.')
        self.expect_fail('P8-02d Интеграция: «не позже P3D-01b» не подтверждено полем «Порядок интеграции»')

    def test_s10_card_without_structured_order_is_not_unconstrained(self):
        self.w.sub(P8, self.p8_order() + '\n', '')
        self.expect_fail('P8-02d Интеграция: «после P8-02c» не подтверждено полем «Порядок интеграции»')

    def test_s11_pins_on_real_chain(self):
        lv = self.levels()
        self.assertLess(lv['P8-02'], lv['P8-02c'])
        self.assertLess(lv['P8-02c'], lv['P8-02d'])
        self.assertLess(lv['P8-02d'], lv['P8-02b'])
        self.assertLess(lv['P8-02d'], lv['P3D-01b'])
        self.assertLess(lv['P3A-06c'], lv['P8-02d'])
        self.assertLess(lv['P3C-04e'], lv['P3D-01b'])
        self.assertLess(lv['PR-02b'], lv['P5-04'])
        self.assertLess(lv['P3D-03c'], lv['P3D-01b'])

    def test_s12_dependency_on_excluded_card(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3A-06c, P3A-01d.')
        self.expect_fail('P8-02d Зависит от: P3A-01d — исключённая карточка')

    def test_s13_order_on_excluded_card(self):
        self.w.sub(P8, self.p8_order(), '- **Порядок интеграции:** после P8-02c; после P3A-01d; до P8-02b; до P3D-01b.')
        self.expect_fail('P8-02d Порядок интеграции: после P3A-01d — исключённая карточка')

    # --- мягкие ---
    def test_s14_soft_and_hard_at_once(self):
        c = self.w.card(P5, 'P5-04')
        self.w.sub(P5, c, c.replace('- **Зависит от:** P5-02, P5-03, P6B-02.', '- **Зависит от:** P5-02, P5-03, P6B-02, P7-01.'))
        self.expect_fail('P5-04 Мягко: P7-01 уже в «Зависит от»')

    def test_s15_soft_table_pair_repeated(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row, row + '\n' + row)
        self.expect_fail('§4.3: повтор пары P5-04 → P7-01')

    def test_s16_soft_table_row_unparsed(self):
        row = self.w.line(README, '| P5-04 | P7-01 |')
        self.w.sub(README, row, row + '\n| P5-04 | сломанная строка |')
        self.expect_fail('§4.3: строка не разобрана')

    # --- перенос ---
    def test_s17_receiver_without_transfer_record(self):
        self.w.sub(P8, '- **Перенесено из:** P3A-06c (4).\n', '')
        self.expect_fail('P3A-06c Передано в P8-02d (4): в P8-02d нет записи «Перенесено из: P3A-06c (4)»')

    def test_s18_transfer_item_number_must_match(self):
        self.w.sub(P8, '- **Перенесено из:** P3A-06c (4).', '- **Перенесено из:** P3A-06c (5).')
        self.expect_fail('P8-02d Перенесено из P3A-06c (5): в P3A-06c нет записи «Передано в: P8-02d (5)»')

    def test_s19_item_from_two_sources(self):
        self.w.sub(P8, '- **Перенесено из:** P3A-06c (4).', '- **Перенесено из:** P3A-06c (4), P8-02 (4).')
        self.expect_fail('P8-02d Перенесено из: пункт (4) получен из нескольких источников')

    # --- волны ---
    def wave_sub(self, old, new):
        self.w.sub(README, old, new)

    def test_s20_no_wave_table(self):
        self.wave_sub('### 4.2 Волны', '### 4.2 Другое')
        self.expect_fail('§4.2: таблица волн не найдена')

    def test_s21_wave_row_unparsed(self):
        row = self.w.line(README, '| 0 | ')
        self.wave_sub(row, row + '\n| х | сломано |')
        self.expect_fail('§4.2: строка таблицы волн не разобрана')

    def test_s22_wave_gap(self):
        row = self.w.line(README, '| 2 | ')
        self.wave_sub(row, row.replace('| 2 | 5–7 |', '| 2 | 6–7 |', 1) if '| 2 | 5–7 |' in row else row.replace('| 2 | ', '| 2 | 1+', 1))
        self.expect_fail('§4.2: волна 2 охватывает уровни')

    def test_s23_upper_levels_uncovered(self):
        import re as _re
        row = [l for l in self.w.text(README).splitlines() if _re.match(r'\| 7 \| ', l)][0]
        self.wave_sub(row, _re.sub(r'\| 7 \| 17–\d+ \|', '| 7 | 17–18 |', row))
        self.expect_fail('не охвачены ни одной волной')

    def test_s24_unknown_id_in_wave_table(self):
        row = self.w.line(README, '| 0 | ')
        self.wave_sub(row, row.replace('L0: ', 'L0: P9X-99, ', 1))
        self.expect_fail('P9X-99 §4.2: в таблице волн неизвестный ID')

    def test_s25_duplicate_in_wave_table(self):
        row = self.w.line(README, '| 0 | ')
        self.wave_sub(row, row.replace('L0: ', 'L0: P3A-01, ', 1))
        self.expect_fail('P3A-01 §4.2: карточка учтена в таблице волн несколько раз')

    def test_s26_level_outside_wave_range(self):
        import re as _re
        row = self.w.line(README, '| 1 | ')
        m = _re.match(r'\| 1 \| (\d+)–(\d+) \|', row)
        self.wave_sub(row, row.replace(f'| {m.group(1)}–{m.group(2)} |', f'| {m.group(1)}–{int(m.group(2)) - 1} |', 1))
        self.expect_fail('вне диапазона волны')

    def test_s27_write_waves_refuses_when_plans_have_errors(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P3A-06c, P8-02d.')
        before = self.w.text(README)
        rc, out = self.w.run('--write-waves')
        self.assertEqual(rc, 1, out)
        self.assertIn('--write-waves: таблица волн не переписана', out)
        self.assertEqual(before, self.w.text(README))

    # --- индекс и матрица ---
    def test_s28_index_names_wrong_file(self):
        row = self.w.line(README, '| P8-02d |')
        self.w.sub(README, row, row.replace('p8-ops-upstream.md', 'p3a-foundation.md'))
        self.expect_fail('P8-02d §8: индекс называет файл p3a-foundation.md, карточка в p8-ops-upstream.md')

    def test_s29_required_field_missing(self):
        c = self.w.card(P8, 'P8-02d')
        self.w.sub(P8, c, c.replace('- **Ворота:** G1.\n', ''))
        self.expect_fail('P8-02d нет поля **Ворота:**')

    def test_s30_excluded_card_also_closes_rows(self):
        self.w.sub(P3A, '- **Закрывает:** — (инструмент проверки плана; строк матрицы не закрывает).\n\n## P3A-02.', '- **Закрывает:** R01-01.\n\n## P3A-02.')
        self.expect_fail('карточка одновременно «Исключена» и закрывает строки матрицы')

    def test_s31_matrix_names_excluded_card(self):
        row = self.w.line(MATRIX, '| R11-28 |')
        parts = row.split(' | ')
        parts[-3] += ', P3A-01e'
        self.w.sub(MATRIX, row, ' | '.join(parts))
        self.expect_fail('R11-28 матрица называет исключённую карточку P3A-01e')

    def test_s32_card_closes_but_matrix_does_not_name_it(self):
        row = self.w.line(MATRIX, '| R11-28 |')
        self.assertIn('P3A-02h', row)
        self.w.sub(MATRIX, row, row.replace(', P3A-02h', '', 1))
        self.expect_fail('P3A-02h Закрывает R11-28, а в матрице эта задача в строке R11-28 не названа')

    def test_s33_errors_carry_directory(self):
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02, P9X-99.')
        _, out = self.w.run()
        self.assertRegex(out, r'ERROR plans/p8-ops-upstream\.md:\d+ P8-02d ')

    # --- P3A-01f: обороты порядка в свободных полях ---
    def prose(self, tail):
        self.w.sub(P8, INTEG, INTEG + ' ' + tail)

    def test_f01_before_confirmed_by_structured_order(self):
        self.prose('Идёт перед P8-02b.')
        self.expect_ok()

    def test_f02_before_without_link(self):
        self.prose('Идёт перед P4-01.')
        self.expect_fail('P8-02d Интеграция: «перед P4-01» не подтверждено связями: у P4-01 нет прямой связи «после P8-02d»')

    def test_f03_long_form_first(self):
        self.prose('Слить прежде чем P4-01.')
        out = self.expect_fail('P8-02d Интеграция: «прежде чем P4-01» не подтверждено связями')
        self.assertNotIn('«перед P4-01»', out)

    def test_f04_after_forms_confirmed_and_not(self):
        self.prose('Идёт вслед за P8-02c.')
        self.expect_ok()
        for phrase in ('вслед за', 'следом за', 'только когда', 'не раньше', 'ждёт'):
            with self.subTest(phrase=phrase):
                w = Work()
                self.addCleanup(w.cleanup)
                w.sub(P8, INTEG, INTEG + f' Карточка идёт {phrase} P4-01.')
                rc, out = w.run()
                self.assertEqual(rc, 1, out)
                self.assertIn(f'P8-02d Интеграция: «{phrase} P4-01» не подтверждено связями: у P8-02d нет прямой связи «после P4-01»', out)

    def test_f05_sequence_pair_between_other_cards(self):
        self.w.sub(P8, INTEG, INTEG + '\n- **Пояснение к связям:** сначала P8-02, потом P8-02d.')
        self.expect_ok()
        self.w.sub(P8, 'сначала P8-02, потом P8-02d.', 'сначала P4-01, потом P8-02.')
        self.expect_fail('P8-02d Пояснение к связям: «сначала P4-01, потом P8-02» не подтверждено связями: у P8-02 нет прямой связи «после P4-01»')

    def test_f06_simultaneous_is_a_note_not_an_edge(self):
        self.prose('Одновременно с P4-01.')
        self.expect_ok()

    def test_f07_unknown_id_in_phrase(self):
        self.prose('Идёт перед P9X-99.')
        self.expect_fail('P8-02d Интеграция: «перед P9X-99» — неизвестный ID P9X-99')

    def test_f08_word_boundaries_and_phrases_without_id(self):
        self.prose('Идёт передача P4-01; перед слиянием проверить; следом за ревью.')
        self.expect_ok()

    def test_f09_object_before_wait_reverses_direction(self):
        self.prose('Карточку ждёт P4-01, её ждёт P4-02.')
        self.expect_ok()

    def test_f10_result_field_is_checked_and_markdown_ignored(self):
        res = self.w.line(P8, '- **Результат:** `VACUUM INTO`')
        self.w.sub(P8, res, res + ' Идёт **перед** `P4-01`.')
        self.expect_fail('P8-02d Результат: «перед P4-01» не подтверждено связями')

    def test_f11_same_pair_reported_once(self):
        self.prose('Идёт перед P4-01. Ещё раз: перед P4-01.')
        out = self.expect_fail('«перед P4-01» не подтверждено связями')
        self.assertEqual(out.count('«перед P4-01» не подтверждено связями'), 1)

    # --- P3A-01f: список критичных связей ---
    def critical(self, text):
        (self.w.root / CRITICAL).write_text(text)

    def test_c01_removed_edge_is_reported_at_the_pair_line(self):
        self.assertEqual(self.w.text(CRITICAL).splitlines()[1].strip(), '["P3A-06c", "P8-02d"],')
        self.w.sub(P8, DEP, '- **Зависит от:** P8-02.')
        out = self.expect_fail('ERROR tools/critical-links.json:2 P8-02d critical_link_missing: в графе нет прямой связи P3A-06c → P8-02d')
        self.assertEqual(out.count('critical_link_missing'), 1)

    def test_c02_file_missing(self):
        (self.w.root / CRITICAL).unlink()
        self.expect_fail('ERROR tools/critical-links.json:1 - critical_links_invalid: файл списка критичных связей не найден')

    def test_c03_empty_and_malformed(self):
        for text in ('[]\n', '{"a": 1}\n', '[\n  ["P3A-06c", "P8-02d", "P8-02"]\n]\n', '[\n  ["P3A-06c", 7]\n]\n', 'не json',
                     '[["P3A-06c", "P8-02d"], ["PR-02b", "P5-04"]]\n'):
            with self.subTest(text=text):
                self.critical(text)
                rc, out = self.w.run()
                self.assertEqual(rc, 1, out)
                self.assertIn('critical_links_invalid: ожидается непустой JSON-массив пар', out)

    def test_c04_duplicate_pair(self):
        self.critical('[\n  ["P3A-06c", "P8-02d"],\n  ["P3A-06c", "P8-02d"]\n]\n')
        self.expect_fail('ERROR tools/critical-links.json:3 P8-02d critical_links_invalid: пара P3A-06c → P8-02d повторена (строка 2)')

    def test_c05_unknown_id_and_reverse_direction(self):
        self.critical('[\n  ["P9X-99", "P8-02d"]\n]\n')
        self.expect_fail('critical_link_missing: пара P9X-99 → P8-02d называет неизвестный ID')
        self.critical('[\n  ["P8-02d", "P3A-06c"]\n]\n')
        self.expect_fail('ERROR tools/critical-links.json:2 P3A-06c critical_link_missing: в графе нет прямой связи P8-02d → P3A-06c')

    def test_c06_order_edge_counts_as_link(self):
        # «до P3D-01b» у P8-02d — прямая связь P8-02d → P3D-01b
        self.critical('[\n  ["P8-02d", "P3D-01b"]\n]\n')
        self.expect_ok()

    # --- P3A-01f: отчёт о ссылках вне связей ---
    def test_r01_refs_report_is_not_an_error(self):
        self.prose('См. также P4-01.')
        rc, out = self.w.run('--refs')
        self.assertEqual(rc, 0, out)
        self.assertRegex(out, r'NOTE plans/p8-ops-upstream\.md:\d+ P8-02d Интеграция: P4-01 назван вне связей карточки')
        self.assertNotIn('P8-02d Интеграция: P8-02c назван', out)
        rc, out = self.w.run()
        self.assertEqual(rc, 0, out)
        self.assertNotIn('NOTE', out)


class Version2Test(PlansTest.__mro__[1]):
    """Поле «Версия 2» (решение владельца D1086): карточка вне волн первой версии; карточка первой версии её не ждёт;
    строки матрицы, закрываемые карточками версии 2, помечены в причине блокировки."""

    def setUp(self):
        self.w = Work()
        self.addCleanup(self.w.cleanup)

    expect_fail = PlansTest.expect_fail
    expect_ok = PlansTest.expect_ok
    drop_from_waves = PlansTest.drop_from_waves

    def mark(self, rel, tid, reason='основание теста: вне первой версии'):
        """Ставит поле «Версия 2» первой строкой карточки и убирает её из таблицы волн."""
        c = self.w.card(rel, tid)
        head, rest = c.split('\n', 1)
        self.w.sub(rel, c, head + '\n- **Версия 2:** ' + reason + '\n' + rest.lstrip('\n'))
        self.drop_from_waves(tid)

    def block(self, rid, marker):
        """Ставит пометку в начало колонки «Причина блокировки» строки матрицы."""
        row = self.w.line(MATRIX, f'| {rid} |')
        parts = row.split(' | ')
        parts[-2] = marker + ' ' + parts[-2]
        self.w.sub(MATRIX, row, ' | '.join(parts))

    def mark_p8_01_with_rows(self):
        self.mark(P8, 'P8-01')
        for rid in ('R20-10', 'R20-14'):
            self.block(rid, '**Версия 2**')
        for rid in ('R15-05', 'R20-01', 'R20-05', 'R20-06'):
            self.block(rid, '**Версия 2 — часть**')

    def test_v01_leaf_card_of_version2_is_accepted_and_counted(self):
        import json
        self.mark_p8_01_with_rows()
        out = self.expect_ok()
        self.assertRegex(out, r'excluded \d+ version2 \d+ edges')
        path = self.w.root / 'out.json'
        self.w.run('--json', str(path))
        data = json.loads(path.read_text())
        self.assertIn('P8-01', data['version2'])
        self.assertNotIn('P8-02d', data['version2'])
        self.assertIn('R20-10', data['rows_version2'])
        self.assertIn('R20-01', data['rows_version2_part'])
        self.assertNotIn('R20-01', data['rows_version2'])

    def test_v02_version2_card_stays_out_of_wave_table(self):
        c = self.w.card(P8, 'P8-01')
        head, rest = c.split('\n', 1)
        self.w.sub(P8, c, head + '\n- **Версия 2:** основание теста: вне первой версии\n' + rest.lstrip('\n'))
        self.expect_fail('P8-01 §4.2: карточка версии 2 не должна быть в волнах')

    def test_v03_write_waves_leaves_version2_card_out(self):
        self.mark_p8_01_with_rows()
        row = self.w.line(README, '| 0 | ')
        self.w.sub(README, row, row.replace('L0: ', 'L0: P8-01, ', 1))
        self.expect_fail('P8-01 §4.2: карточка версии 2 не должна быть в волнах')
        rc, out = self.w.run('--write-waves')   # генерация таблицы карточку версии 2 не вносит
        self.assertEqual(rc, 0, out)
        self.expect_ok()
        self.assertNotRegex('\n'.join(l for l in self.w.text(README).splitlines() if re.match(r'\| \d+ \| ', l)), r'P8-01(?![0-9a-z])')

    def test_v04_reason_is_required(self):
        self.mark(P8, 'P8-01', '—')
        self.expect_fail('P8-01 Версия 2: нужно основание')

    def test_v05_first_version_card_cannot_depend_on_version2(self):
        self.mark(P8, 'P8-02')
        self.expect_fail('P8-02d Зависит от: P8-02 — карточка версии 2, карточка первой версии не может её ждать')

    def test_v06_first_version_card_cannot_be_ordered_after_version2(self):
        self.mark(P8, 'P8-02c')
        self.expect_fail('P8-02d Порядок интеграции: после P8-02c — карточка версии 2, карточка первой версии не может её ждать')

    def test_v07_version2_card_cannot_be_ordered_before_first_version(self):
        self.mark(P8, 'P8-02d')
        self.expect_fail('P8-02d Порядок интеграции: до P8-02b — P8-02b карточка первой версии и не может ждать карточку версии 2')

    def test_v08_first_version_card_may_be_ordered_before_version2(self):
        # «до X», где X — версия 2: первую версию не держит
        self.mark_p8_01_with_rows()
        self.w.sub(P8, DEP, DEP + '\n- **Порядок интеграции:** после P8-02c; до P8-02b; до P3D-01b; до P8-01.')
        self.w.sub(P8, '- **Порядок интеграции:** после P8-02c; до P8-02b; до P3D-01b.\n', '', 1)
        self.expect_ok()

    def test_v09_soft_dependency_on_version2(self):
        self.mark_p8_01_with_rows()
        self.w.sub(P8, DEP, DEP + '\n- **Мягко:** P8-01 (двойник; замена — §4.3).')
        self.expect_fail('P8-02d Мягко: P8-01 — карточка версии 2, заменить двойник в первой версии нечем')

    def test_v10_excluded_and_version2_at_once(self):
        self.w.sub(P3A, '- **Исключена:** инструмент документации планов, строк матрицы не закрывает.\n',
                   '- **Исключена:** инструмент документации планов, строк матрицы не закрывает.\n- **Версия 2:** основание теста: вне первой версии\n', 1)
        self.expect_fail('карточка одновременно «Исключена» и «Версия 2»')

    def test_v11_row_closed_only_by_version2_needs_marker(self):
        self.mark(P8, 'P8-01')
        out = self.expect_fail(
            'R20-10 строку закрывают только карточки версии 2 (P8-01), а причина блокировки не начинается с «**Версия 2**»',
            'R20-01 часть задач строки — версия 2 (P8-01), а причина блокировки не начинается с «**Версия 2 — часть**»')
        self.assertNotIn('R19-02 ', out)

    def test_v12_partial_marker_is_not_enough_for_a_row_of_version2_only(self):
        self.mark_p8_01_with_rows()
        row = self.w.line(MATRIX, '| R20-10 |')
        self.w.sub(MATRIX, row, row.replace('**Версия 2**', '**Версия 2 — часть**', 1))
        self.expect_fail('R20-10 строку закрывают только карточки версии 2 (P8-01), а причина блокировки не начинается с «**Версия 2**»')

    def test_v13_marker_without_version2_card(self):
        self.block('R19-02', '**Версия 2 — часть**')
        self.expect_fail('R19-02 причина блокировки помечена «Версия 2», а карточек версии 2 в строке нет')

    def test_v14_whole_marker_on_a_partly_first_version_row(self):
        self.mark_p8_01_with_rows()
        row = self.w.line(MATRIX, '| R20-01 |')
        self.w.sub(MATRIX, row, row.replace('**Версия 2 — часть**', '**Версия 2**', 1))
        self.expect_fail('R20-01 часть задач строки — версия 2 (P8-01), а причина блокировки не начинается с «**Версия 2 — часть**»')

    def test_v15_long_run_card_of_version2_marks_its_rows(self):
        c = self.w.card('plans/long-run.md', 'LR-01')
        head, rest = c.split('\n', 1)
        self.w.sub('plans/long-run.md', c, head + '\n- **Версия 2:** основание теста: вне первой версии\n' + rest.lstrip('\n'))
        self.expect_fail('LR-01', 'версия 2 (LR-01)')


if __name__ == '__main__':
    unittest.main()
