//! PR-04c (долг ревью PR-04b, T1206): известные ответы SHA-256 `window_hash` на границах дополнения FIPS 180-4.
//! Ожидаемые значения получены независимой реализацией (литералы карточки), не самой функцией.
use imperium_core::forecast::window_hash;

fn of_letter_a(length: usize) -> String {
    window_hash(vec![b'a'; length])
}

#[test]
fn пустой_вход() {
    assert_eq!(
        of_letter_a(0),
        "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
    );
}

#[test]
fn последняя_длина_с_одним_блоком_55_байт() {
    assert_eq!(
        of_letter_a(55),
        "9f4390f8d30c2dd92ec9f095b65e2b9ae9b0a925a5258e241c9f1e910f734318"
    );
}

#[test]
fn длина_уходит_во_второй_блок_56_байт() {
    assert_eq!(
        of_letter_a(56),
        "b35439a4ac6f0948b6d6f9e3c6af0f5f590ce20f1bde7090ef7970686ec6738a"
    );
}

#[test]
fn ровно_один_блок_данных_64_байта() {
    assert_eq!(
        of_letter_a(64),
        "ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb"
    );
}
