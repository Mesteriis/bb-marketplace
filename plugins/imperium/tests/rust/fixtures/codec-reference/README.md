# T679 · PR-01b

Из каталога с SHA256SUMS запустите

```sh
shasum -a 256 -c SHA256SUMS
python3 -B -I tests/rust/fixtures/codec-reference/verify.py
```

Нужен Python 3.9+ со стандартной библиотекой. Проверка запускает test_literals.py и build_v2.py во временном каталоге, сверяет 90 литералов и 629 входов, завершается с ошибкой при несовпадении. Четыре исходных файла Python перенесены из T642 без правок. verify.py добавлен в T679.

Переносите дерево tests/ относительно plugins/imperium. README и SHA256SUMS сопровождают пакет. Для проверки после переноса используйте команду Python из каталога плагина. По T577-19 изменения всех трёх путей оформляет независимый тестировщик. Интегратору следует сохранить авторство и сверить историю из каталога плагина

```sh
git log --format='%h %an %s' --name-status -- tests/rust/fixtures/codec-corpus.json tests/rust/fixtures/codec-extra.json tests/rust/fixtures/codec-reference/
```

В формате imperium-codec-corpus/2 сравнивайте accept с каноническими байтами output (те же text, hex или gen, что у input), reject с точной парой category и offset. Смещения в байтах с нуля. Исторические ожидания исключены.
