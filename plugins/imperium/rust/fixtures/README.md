# Фикстуры графа зависимостей

Происхождение (нижние пять файлов не менялись, скопированы как есть):
независимый набор приёмки QA, задача T401, составлен по контракту C-DOM-1 без чтения реализации.
Источник: внутренний прогон `tasks/T401/out/`
(на коммите основания `cfff1646d`).

- `dependency-cases.json` — наш набор разработчика (T399, версия 2 по контракту C-DOM-1 6992853e), ожидания выписаны вручную; `legacy`+`difference` — намеренные отличия от прежнего TS-кода.
- `graph-acceptance.json`, `graph-acceptance.md` — 38 сценариев и 7 генерируемых цепочек по 50 000 рёбер (T401).
- `small-graphs.json` — все графы до 4 вершин: 65 536 строк (T401); `naive_reach.py` — генератор эталона (T401).
- `questions.md` — открытые вопросы контракта Q1–Q10 к архитектору (T401).

Читают: `crates/imperium-core/tests/{dependency_fixtures,acceptance_t401}.rs` и
`tests/rust-parity/{dependency-fixtures,acceptance-t401}.test.ts`.
