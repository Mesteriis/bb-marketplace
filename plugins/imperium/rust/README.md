# Rust-ядро Империума

Workspace `plugins/imperium/rust` (ADR-0013). Один устанавливаемый плагин; готовому плагину компилятор не нужен — поставляется собранный `native/imperium-core.wasm` (собирает и коммитит интегратор, PR-04).

| crate | назначение |
|---|---|
| `imperium-core` | чистая библиотека: без SDK, БД, сети, часов и случайности; в собственном коде нет `unsafe` |
| `imperium-bridge` | тонкий слой связи: ABI v1 (`src/abi.rs` — единственное место с `unsafe`), кодек JSON (`src/codec.rs`), диспетчер операций (`src/dispatch.rs`); без внешних crates |

## Поставка (из `plugins/imperium`, без сети)

```sh
npm run check:licenses   # дерево и лицензии равны перечню; до исполнения сборочного кода
npm run build:native     # native/imperium-core.wasm, .sha256, BUILD-INFO.json; rust/ должен быть закоммичен
npm run verify:native    # состав, формат, свежесть, суммы, пути, состав пакета, двукратная пересборка
npm run check:rust       # всё вместе с fmt, clippy и тестами; холодная серия — с настоящими сборками
```

`npm run check` зовёт `verify:native:fast` (состав, формат, отпечаток входов сборки `BUILD-INFO.source_digest`, суммы; без git и cargo): после правки `rust/` без пересборки артефакта он красный. Окружение сборки очищается от настроек `CARGO_*` (кроме `CARGO_HOME`), `RUSTC*`, `RUSTFLAGS` и `RUSTUP_TOOLCHAIN`.

Артефакт собирает и коммитит только интегратор, отдельным коммитом после изменения `rust/` (в том числе этого файла: `BUILD-INFO.source_tree` — идентификатор всего дерева `rust/`). Код выхода 3 — `blocked_toolchain` (нет цели wasm32), это не успех.

## Команды (из `plugins/imperium/rust`, без сети)

```sh
cargo fmt --all -- --check
cargo clippy --locked --workspace --all-targets --offline -- -D warnings
# когнитивная сложность рабочих функций не выше 10 (порог — clippy.toml; правило и известный долг — ADR-0013 §9):
cargo clippy --locked --workspace --lib --offline -- -D clippy::cognitive_complexity
cargo test --locked --workspace --offline
# артефакт (цель wasm32-unknown-unknown установлена интегратором):
RUSTFLAGS="--remap-path-prefix=$PWD=/src --remap-path-prefix=$(rustc --print sysroot)=/rustc-sysroot --remap-path-prefix=${CARGO_HOME:-$HOME/.cargo}/registry/src=/cargo-registry" CARGO_INCREMENTAL=0 \
  cargo build --locked --release --target wasm32-unknown-unknown --offline -p imperium-bridge
# → target/wasm32-unknown-unknown/release/imperium_bridge.wasm
```

Второй `--remap-path-prefix` (sysroot) обязателен: без него в модуль попадают пути вида `/Users/<имя>/.rustup/…`, и sha256 зависит от машины сборки. Третий (исходники реестра Cargo) — то же для путей `/Users/<имя>/.cargo/registry/src/…` из внешних зависимостей. Запрос `rustc --print sysroot` выполняется из `rust/`: иначе он ответит за версию по умолчанию.

## Версия и зависимости

Версия Rust закреплена в `rust-toolchain.toml` — `1.98.0` (D294); версия по умолчанию на машине не меняется. У `imperium-core` четыре прямые зависимости `oxc` версии `=0.164.0`; закрытый перечень из 80 пакетов — `../docs/architecture/rust-dependencies.md`, лицензии — `../THIRD_PARTY_NOTICES.md`. Пакет или версия вне перечня — новое решение владельца (D305). Сеть нужна один раз и только интегратору: `cargo fetch --locked`; все остальные команды идут с `--locked --offline`.

Тесты связки TypeScript ↔ Rust собирают артефакт сами — во временный каталог `$TMPDIR/imperium-core-<хэш>-*`, не в `native/`: `cd .. && npx vitest run src/adapters/bb/rust-core tests/rust`.

## Операции ABI v1

`core_info`, `echo` (`test_panic` и `test_big` — только при `--features test-ops`, в поставку не входят). Конверт запроса `{abi, schema, op, payload}`, ответа `{abi, schema, ok, result}` или `{abi, schema, ok:false, error:{code, message_key, params}}`; канонический JSON (JCS), целые в ±(2^53−1), ID и время — строками, вход и выход ≤ 16 МиБ.

Память модуля принадлежит модулю: хост получает блок из `imperium_alloc`, пишет вход, вызывает `imperium_call`, копирует ответ и один раз вызывает `imperium_free`. Адреса вне блоков, выданных модулем, не разыменовываются (статус 4).

## Кодек и ADR-0013 §3а

Соответствие §3а — карточка PR-01b; 28 входов проходят через alt_categories (корпус QA T449: 279 из 307 reject совпадают с `category`, остальные 28 — только с допустимой соседней категорией). Поведение кодека в PR-01 закреплено как есть (решение D98); тесты сравнивают по `expect.category` с допуском `alt_categories`. Предел 1 000 000 токенов — тоже PR-01b.

## Замечание о размере памяти

Стек wasm по умолчанию — 1 МиБ, поэтому начальная линейная память больше 1 МиБ (18 страниц после первого вызова). Рост при 10 000 вызовов — ноль. Размер стека поставки не уменьшается: контракт измерения требует разбирать 256 пар скобок без trap (D314).
