#!/usr/bin/env python3
"""Тест check_plans.py: повторный идентификатор задачи даёт код 1 с обеими позициями.

Запуск: python3 plugins/imperium/docs/tools/check_plans_test.py
"""
import pathlib, subprocess, sys, tempfile, unittest

TOOL = pathlib.Path(__file__).resolve().parent / 'check_plans.py'
FIELDS = ['Результат', 'Файлы', 'Вход', 'Выход', 'Зависит от', 'Проверки:', 'Команда', 'Ворота', 'Интеграция', 'Закрывает']


def card(tid, title):
    body = ''.join(f'- **{f}{"" if f.endswith(":") else ":"}** x\n' for f in FIELDS)
    return f'## {tid}. {title}\n\n{body}\n'


def run(root):
    return subprocess.run([sys.executable, str(TOOL), '--root', str(root)], capture_output=True, text=True)


def make_root(files):
    root = pathlib.Path(tempfile.mkdtemp(dir=tempfile.gettempdir()))
    (root / 'plans').mkdir()
    (root / 'acceptance-matrix.md').write_text('# matrix\n')
    for name, text in files.items():
        (root / 'plans' / name).write_text(text)
    return root


class DuplicateIdTest(unittest.TestCase):
    def test_duplicate_in_two_files_returns_1_with_both_positions(self):
        root = make_root({'a.md': card('P3A-01b', 'один'), 'b.md': '# t\n\n' + card('P3A-01b', 'два')})
        r = run(root)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        out = r.stdout + r.stderr
        self.assertIn('P3A-01b', out)
        self.assertIn('a.md:1', out)
        self.assertIn('b.md:3', out)

    def test_duplicate_in_one_file_returns_1(self):
        root = make_root({'a.md': card('P4-01', 'один') + card('P4-01', 'два')})
        r = run(root)
        self.assertEqual(r.returncode, 1, r.stdout + r.stderr)
        self.assertIn('a.md:1', r.stdout + r.stderr)
        self.assertIn('a.md:14', r.stdout + r.stderr)

    def test_no_duplicate_returns_0_and_counts_headings(self):
        root = make_root({'a.md': card('P3A-01', 'один') + card('P3A-01b', 'два'), 'b.md': card('P4-01', 'три')})
        r = run(root)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)
        self.assertIn('tasks 3', r.stdout)
        self.assertIn('headings 3', r.stdout)


if __name__ == '__main__':
    unittest.main()
