#!/usr/bin/env python3
"""Тест plan_status.py: состояние карточек плана по `plans/status.csv` и связям «Зависит от».

Каждый тест строит во временном каталоге маленький план из восьми карточек и таблицу состояния, запускает
`plan_status.py --root <каталог>` и сверяет код возврата, строки таблицы и перечни литералами.

Запуск: python3 plugins/imperium/docs/tools/plan_status_test.py
"""
import json, os, pathlib, shutil, subprocess, sys, tempfile, unittest

TOOL = pathlib.Path(__file__).resolve().parent / 'plan_status.py'


def card(tid, deps='', extra=''):
    return f'## {tid}. Карточка {tid}\n\n{extra}- **Результат:** текст.\n- **Зависит от:** {deps or "—"}\n- **Закрывает:** R01-01.\n\n'


PLAN = (card('P3A-01') + card('P3A-02', 'P3A-01.') + card('P3B-01', 'P3A-02.') + card('P3B-02', 'P3A-01.')
        + card('P31-03', 'P3B-01.', '- **Версия 2:** несколько компьютеров — вторая версия.\n')
        + card('P4-01', 'P3A-01.') + card('P4-02', 'P4-01.') + card('QD-01', 'P3A-01.')
        + '## 1. LR-01. Прогон\n\nтекст\n\n')
STATUS = ('card,state,commit,task,note\n'
          'P3A-01,merged,abc1234,T1,\n'
          'P4-01,part,def5678,T2,слита первая часть\n'
          'P3B-02,hold,,,ждёт ответа владельца\n')


class StatusTest(unittest.TestCase):
    def setUp(self):
        self.root = pathlib.Path(tempfile.mkdtemp(prefix='ps-test-', dir=os.environ.get('TMPDIR', tempfile.gettempdir())))
        self.addCleanup(lambda: shutil.rmtree(self.root, ignore_errors=True))
        (self.root / 'plans').mkdir()
        (self.root / 'plans' / 'a.md').write_text(PLAN)
        self.status(STATUS)

    def status(self, text):
        (self.root / 'plans' / 'status.csv').write_text(text)

    def run_tool(self, *extra):
        r = subprocess.run([sys.executable, str(TOOL), '--root', str(self.root), *extra], capture_output=True, text=True)
        return r.returncode, r.stdout + r.stderr

    def test_01_table_by_package(self):
        rc, out = self.run_tool()
        self.assertEqual(rc, 0, out)
        self.assertIn('| P3A | 2 | 1 | 0 | 1 | 0 | 0 | 0 |', out)
        self.assertIn('| P3B | 2 | 0 | 0 | 0 | 1 | 1 | 0 |', out)
        self.assertIn('| P31 | 1 | 0 | 0 | 0 | 0 | 0 | 1 |', out)
        self.assertIn('| P4 | 2 | 0 | 1 | 0 | 0 | 1 | 0 |', out)
        self.assertIn('| QD | 1 | 0 | 0 | 1 | 0 | 0 | 0 |', out)
        self.assertIn('| **Первая версия** | 7 | 1 | 1 | 2 | 1 | 2 | — |', out)
        self.assertIn('long-run 1', out)
        self.assertNotIn('| P5 |', out)   # пакета без карточек в таблице нет

    def test_02_lists(self):
        path = self.root / 'out.json'
        rc, out = self.run_tool('--json', str(path))
        self.assertEqual(rc, 0, out)
        data = json.loads(path.read_text())
        self.assertEqual(data['issuable'], ['P3A-02', 'QD-01'])
        self.assertEqual(data['hold'], ['P3B-02'])
        self.assertEqual(data['waiting'], ['P3B-01', 'P4-02'])
        self.assertEqual(data['part'], ['P4-01'])
        self.assertEqual(data['merged'], ['P3A-01'])
        self.assertEqual(data['version2'], ['P31-03'])

    def test_03_part_does_not_unblock_and_closed_does(self):
        self.status(STATUS.replace('P4-01,part,def5678,T2,слита первая часть', 'P4-01,closed,,T2,снята решением'))
        rc, out = self.run_tool()
        self.assertEqual(rc, 0, out)
        self.assertIn('| P4 | 2 | 1 | 0 | 1 | 0 | 0 | 0 |', out)

    def test_04_hold_wins_over_open_dependencies(self):
        self.status(STATUS + 'P3B-01,hold,,,ждёт решения координатора\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 0, out)
        self.assertIn('| P3B | 2 | 0 | 0 | 0 | 2 | 0 | 0 |', out)

    def test_05_unknown_card(self):
        self.status(STATUS + 'P9X-99,merged,abc1234,T3,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P9X-99 карточки нет в плане', out)

    def test_06_unknown_state(self):
        self.status(STATUS + 'P3A-02,done,abc1234,T3,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P3A-02 неизвестное состояние «done»', out)

    def test_07_duplicate_row(self):
        self.status(STATUS + 'P3A-01,merged,abc1234,T1,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P3A-01 строка повторена', out)

    def test_08_merged_needs_commit(self):
        self.status(STATUS + 'P3A-02,merged,,T3,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P3A-02 у состояния merged нет коммита слияния', out)

    def test_09_hold_and_part_need_note(self):
        self.status(STATUS + 'P3A-02,hold,,,\nP3B-01,part,abc1234,T4,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P3A-02 у состояния hold нет пояснения', out)
        self.assertIn('ERROR plans/status.csv:6 P3B-01 у состояния part нет пояснения', out)

    def test_10_version2_card_is_not_first_version_even_when_listed(self):
        self.status(STATUS + 'P31-03,hold,,,ждёт владельца\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:5 P31-03 карточка версии 2 не ведётся в состояниях первой версии', out)

    def test_11_bad_header(self):
        self.status('id,state\nP3A-01,merged\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 1, out)
        self.assertIn('ERROR plans/status.csv:1 - заголовок должен быть card,state,commit,task,note', out)

    def test_12_merged_card_with_unmerged_dependency_is_reported(self):
        self.status(STATUS + 'P4-02,merged,abc1234,T5,\n')
        rc, out = self.run_tool()
        self.assertEqual(rc, 0, out)
        self.assertIn('NOTE P4-02 слита, а предшественник P4-01 — part', out)


if __name__ == '__main__':
    unittest.main()
