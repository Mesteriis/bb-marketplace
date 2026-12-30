//! Граница ABI v1 (ADR-0013 §3): единственное место с `unsafe`.
//!
//! Экспорты: `imperium_abi_version`, `imperium_alloc`, `imperium_free`, `imperium_call`. Память выделяет и
//! освобождает только модуль; хост пишет вход в блок, полученный из `imperium_alloc`, копирует выход и
//! вызывает `imperium_free` один раз. Модуль ведёт реестр живых блоков и **не разыменовывает ни одного
//! адреса, которого нет в реестре**: чужой/просроченный указатель, двойное освобождение и выход за блок
//! дают статус или молчаливый отказ, а не неопределённое поведение.
//!
//! Статус `imperium_call`: 0 — конверт ответа записан (в том числе `ok:false`); 1 — вход выше лимита,
//! вызов не выполнялся; 2 — нет памяти под ответ; 3 — ядро в состоянии `failed` (паника ранее или сейчас,
//! только на нативной цели); 4 — недопустимый адрес (блок не из `imperium_alloc` или выход за его границы);
//! 5 — ответ невозможно закодировать (результат вне грамматики вывода), буфер ответа пуст.
//!
//! Паника. На нативной цели `catch_unwind` превращает её в статус 3 и флаг `failed`. На
//! `wasm32-unknown-unknown` (panic=abort) паника — trap, `FAILED` НЕ выставляется, и сырой экземпляр после trap
//! продолжает отвечать, но согласованность его состояния (теневой стек, реестр блоков) не гарантируется.
//! Состояние `failed` на wasm держит ТОЛЬКО хост: адаптер сбрасывает ссылку на экспорты и новый экземпляр
//! создаёт лишь явным `start()`.
#![allow(unsafe_code)]
// На wasm32 `Addr` = `u32` и приведения к `usize` нужны; на нативной цели они тождественны.
#![allow(clippy::unnecessary_cast)]

use std::alloc::{Layout, alloc_zeroed, dealloc};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::dispatch::{ABI_VERSION, DEFAULT_LIMIT, HandleError, handle};

/// Адрес в линейной памяти: на wasm32 — `u32`, как в ABI; на нативной цели (тесты) — `usize`.
#[cfg(target_arch = "wasm32")]
pub type Addr = u32;
#[cfg(not(target_arch = "wasm32"))]
pub type Addr = usize;

pub const STATUS_OK: u32 = 0;
pub const STATUS_LIMIT: u32 = 1;
pub const STATUS_NO_MEMORY: u32 = 2;
pub const STATUS_FAILED: u32 = 3;
pub const STATUS_BAD_ADDRESS: u32 = 4;
pub const STATUS_ENCODE_FAILED: u32 = 5;

/// Наибольший блок: вход и выход по лимиту плюс запас.
const MAX_BLOCK: usize = 2 * DEFAULT_LIMIT;
const ALIGN: usize = 8;
const PTR_SLOT: usize = std::mem::size_of::<Addr>();

static FAILED: AtomicBool = AtomicBool::new(false);
/// Живые блоки: (адрес, длина). Линейный поиск: одновременно живы единицы блоков.
static BLOCKS: Mutex<Vec<(usize, usize)>> = Mutex::new(Vec::new());

fn blocks() -> std::sync::MutexGuard<'static, Vec<(usize, usize)>> {
    BLOCKS
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Диапазон `[addr, addr+len)` целиком лежит внутри одного живого блока.
fn inside_live_block(addr: usize, len: usize) -> bool {
    let Some(end) = addr.checked_add(len) else {
        return false;
    };
    blocks()
        .iter()
        .any(|&(start, size)| addr >= start && end <= start + size)
}

/// Выделить блок с нулевым заполнением и записать в реестр. `0` — отказ (нулевая длина, > MAX_BLOCK, нет памяти).
fn allocate(len: usize) -> usize {
    if len == 0 || len > MAX_BLOCK {
        return 0;
    }
    let Ok(layout) = Layout::from_size_align(len, ALIGN) else {
        return 0;
    };
    // SAFETY: `layout` имеет ненулевой размер (len > 0) и допустимое выравнивание.
    let ptr = unsafe { alloc_zeroed(layout) };
    if ptr.is_null() {
        return 0;
    }
    blocks().push((ptr as usize, len));
    ptr as usize
}

/// Освободить блок, если он в реестре и длина совпадает; иначе ничего (защита от двойного освобождения).
fn release(addr: usize, len: usize) {
    let mut live = blocks();
    let Some(index) = live
        .iter()
        .position(|&(start, size)| start == addr && size == len)
    else {
        return;
    };
    live.swap_remove(index);
    drop(live);
    if let Ok(layout) = Layout::from_size_align(len, ALIGN) {
        // SAFETY: блок выделен `alloc_zeroed` с тем же `layout` (адрес и длина найдены в реестре и тут же
        // удалены из него, поэтому освобождение происходит ровно один раз).
        unsafe { dealloc(addr as *mut u8, layout) };
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn imperium_abi_version() -> u32 {
    ABI_VERSION
}

/// Выделить `len` байт; `0` — отказ. Блок принадлежит модулю до `imperium_free`.
#[unsafe(no_mangle)]
pub extern "C" fn imperium_alloc(len: u32) -> Addr {
    #[allow(clippy::unnecessary_cast)]
    let addr = allocate(len as usize) as Addr;
    addr
}

/// Освободить блок, полученный из `imperium_alloc` (тот же адрес и длина). Неизвестный блок игнорируется.
#[unsafe(no_mangle)]
pub extern "C" fn imperium_free(ptr: Addr, len: u32) {
    #[allow(clippy::unnecessary_cast)]
    release(ptr as usize, len as usize);
}

/// Записать слово в слот хоста: слот обязан лежать внутри живого блока (проверено до вызова).
fn write_slot(addr: usize, bytes: &[u8]) {
    debug_assert!(inside_live_block(addr, bytes.len()));
    // SAFETY: вызывающий проверил `inside_live_block(addr, bytes.len())`: запись остаётся внутри
    // выделенного блока; блоки и `bytes` не пересекаются (`bytes` — стековый массив).
    unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), addr as *mut u8, bytes.len()) };
}

/// Выполнить вызов. Слоты: `out_ptr_ptr` (размер `Addr`) и `out_len_ptr` (4 байта) — внутри блоков хоста.
#[unsafe(no_mangle)]
pub extern "C" fn imperium_call(
    in_ptr: Addr,
    in_len: u32,
    out_ptr_ptr: Addr,
    out_len_ptr: Addr,
) -> u32 {
    let (in_ptr, in_len, ptr_slot, len_slot) = (
        in_ptr as usize,
        in_len as usize,
        out_ptr_ptr as usize,
        out_len_ptr as usize,
    );
    if !inside_live_block(ptr_slot, PTR_SLOT) || !inside_live_block(len_slot, 4) {
        return STATUS_BAD_ADDRESS;
    }
    write_slot(ptr_slot, &(0 as Addr).to_le_bytes());
    write_slot(len_slot, &0u32.to_le_bytes());
    if FAILED.load(Ordering::SeqCst) {
        return STATUS_FAILED;
    }
    if in_len > DEFAULT_LIMIT {
        return STATUS_LIMIT;
    }
    if in_len > 0 && !inside_live_block(in_ptr, in_len) {
        return STATUS_BAD_ADDRESS;
    }
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let input: &[u8] = if in_len == 0 {
            &[]
        } else {
            // SAFETY: `[in_ptr, in_ptr+in_len)` лежит внутри живого блока (проверено выше), блок инициализирован
            // (`alloc_zeroed`), хост в этот момент его не меняет (вызов синхронный), срез живёт до конца замыкания.
            unsafe { std::slice::from_raw_parts(in_ptr as *const u8, in_len) }
        };
        handle(input, DEFAULT_LIMIT)
    }));
    let response = match outcome {
        Ok(Ok(bytes)) => bytes,
        Ok(Err(HandleError::InputTooLarge)) => return STATUS_LIMIT,
        Ok(Err(HandleError::EncodeFailed)) => return STATUS_ENCODE_FAILED,
        Err(_) => {
            FAILED.store(true, Ordering::SeqCst);
            return STATUS_FAILED;
        }
    };
    let out = allocate(response.len());
    if out == 0 {
        return STATUS_NO_MEMORY;
    }
    // SAFETY: `out` — свежий блок длиной `response.len()`; `response` — отдельный `Vec`, пересечения нет.
    unsafe { std::ptr::copy_nonoverlapping(response.as_ptr(), out as *mut u8, response.len()) };
    write_slot(ptr_slot, &(out as Addr).to_le_bytes());
    write_slot(
        len_slot,
        &u32::try_from(response.len())
            .unwrap_or(u32::MAX)
            .to_le_bytes(),
    );
    STATUS_OK
}

/// Ядро помечено `failed` (паника на нативной цели). Для диагностики и тестов.
pub fn is_failed() -> bool {
    FAILED.load(Ordering::SeqCst)
}

/// Сбросить признак `failed` — только для тестов (на wasm повторная загрузка создаёт новый экземпляр).
#[cfg(test)]
fn reset_failed() {
    FAILED.store(false, Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex as TestLock;

    /// Тесты делят глобальное состояние модуля (реестр, `failed`): выполняются по одному.
    static SERIAL: TestLock<()> = TestLock::new(());

    fn serial() -> std::sync::MutexGuard<'static, ()> {
        SERIAL.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Двойник хоста: пишет вход в блок модуля, вызывает, копирует и освобождает ответ.
    fn host_call(input: &[u8]) -> (u32, Vec<u8>) {
        let slots = imperium_alloc(16);
        assert_ne!(slots, 0);
        let in_ptr = if input.is_empty() {
            0
        } else {
            imperium_alloc(input.len() as u32)
        };
        if !input.is_empty() {
            assert_ne!(in_ptr, 0);
            // SAFETY: блок только что выделен длиной `input.len()`.
            unsafe {
                std::ptr::copy_nonoverlapping(input.as_ptr(), in_ptr as *mut u8, input.len())
            };
        }
        let status = imperium_call(in_ptr, input.len() as u32, slots, slots + 8);
        // SAFETY: слоты лежат в блоке из 16 байт; модуль записал туда адрес (8 байт) и длину (4 байта).
        let (out_ptr, out_len) = unsafe {
            (
                std::ptr::read_unaligned(slots as *const usize),
                std::ptr::read_unaligned((slots + 8) as *const u32),
            )
        };
        let out = if out_ptr != 0 {
            // SAFETY: блок ответа выделен модулем, длина — из слота.
            let copy =
                unsafe { std::slice::from_raw_parts(out_ptr as *const u8, out_len as usize) }
                    .to_vec();
            imperium_free(out_ptr, out_len);
            copy
        } else {
            assert_eq!(out_len, 0);
            Vec::new()
        };
        imperium_free(in_ptr, input.len() as u32);
        imperium_free(slots, 16);
        (status, out)
    }

    fn req(op: &str, payload: &str) -> Vec<u8> {
        format!(r#"{{"abi":1,"schema":1,"op":"{op}","payload":{payload}}}"#).into_bytes()
    }

    #[test]
    fn abi_version_is_one() {
        assert_eq!(imperium_abi_version(), 1);
    }

    #[test]
    fn core_info_through_the_abi() {
        let _g = serial();
        let (status, out) = host_call(&req("core_info", "{}"));
        assert_eq!(status, STATUS_OK);
        assert_eq!(
            String::from_utf8(out).unwrap(),
            r#"{"abi":1,"ok":true,"result":{"core_version":"0.1.0","schema_version":1},"schema":1}"#
        );
    }

    #[test]
    fn allocation_rules() {
        let _g = serial();
        assert_eq!(imperium_alloc(0), 0, "нулевая длина — отказ");
        assert_eq!(imperium_alloc(u32::MAX), 0, "блок выше потолка — отказ");
        let p = imperium_alloc(64);
        assert_ne!(p, 0);
        assert_eq!(p % ALIGN, 0, "выравнивание 8");
        imperium_free(p, 64);
        imperium_free(p, 64); // двойное освобождение — без эффекта и без UB
    }

    #[test]
    fn free_with_wrong_length_or_foreign_pointer_is_ignored() {
        let _g = serial();
        let p = imperium_alloc(32);
        imperium_free(p, 31); // длина не та — блок жив
        assert!(inside_live_block(p, 32));
        let local = [0u8; 8];
        imperium_free(local.as_ptr() as Addr, 8); // чужой адрес — игнор
        imperium_free(1, 1);
        imperium_free(0, 0);
        imperium_free(p, 32);
        assert!(!inside_live_block(p, 1));
    }

    #[test]
    fn call_rejects_addresses_outside_live_blocks() {
        let _g = serial();
        let slots = imperium_alloc(16);
        // Вход вне блоков.
        let local = [0u8; 64];
        assert_eq!(
            imperium_call(local.as_ptr() as Addr, 64, slots, slots + 8),
            STATUS_BAD_ADDRESS
        );
        // Вход выходит за границу блока.
        let small = imperium_alloc(8);
        assert_eq!(
            imperium_call(small, 9, slots, slots + 8),
            STATUS_BAD_ADDRESS
        );
        // Слот вне блока и слот на границе блока.
        assert_eq!(
            imperium_call(small, 8, local.as_ptr() as Addr, slots + 8),
            STATUS_BAD_ADDRESS
        );
        assert_eq!(
            imperium_call(small, 8, slots + 13, slots + 8),
            STATUS_BAD_ADDRESS
        );
        // Переполнение суммы адреса и длины.
        assert_eq!(
            imperium_call(usize::MAX - 2, 8, slots, slots + 8),
            STATUS_BAD_ADDRESS
        );
        imperium_free(small, 8);
        imperium_free(slots, 16);
    }

    #[test]
    fn input_over_the_limit_is_refused_before_any_read() {
        let _g = serial();
        let slots = imperium_alloc(16);
        // Длина выше лимита при заведомо недопустимом адресе: статус 1, чтения нет.
        assert_eq!(
            imperium_call(8, (DEFAULT_LIMIT + 1) as u32, slots, slots + 8),
            STATUS_LIMIT
        );
        imperium_free(slots, 16);
    }

    #[test]
    fn empty_input_is_an_error_envelope_not_a_crash() {
        let _g = serial();
        let (status, out) = host_call(&[]);
        assert_eq!(status, STATUS_OK);
        assert!(
            String::from_utf8(out)
                .unwrap()
                .contains(r#""message_key":"core.codec.empty""#)
        );
    }

    #[test]
    fn exactly_the_limit_is_accepted() {
        let _g = serial();
        let head = br#"{"abi":1,"schema":1,"op":"echo","payload":""#;
        let tail = br#""}"#;
        let mut input = head.to_vec();
        input.resize(DEFAULT_LIMIT - tail.len(), b'a');
        input.extend_from_slice(tail);
        assert_eq!(input.len(), DEFAULT_LIMIT);
        let (status, out) = host_call(&input);
        assert_eq!(status, STATUS_OK);
        // Обёртка ответа короче обёртки запроса: ответ укладывается в лимит и содержит всё содержимое.
        assert!(
            out.len() <= DEFAULT_LIMIT && out.starts_with(br#"{"abi":1,"ok":true,"result":"aaa"#)
        );
    }

    #[test]
    fn panic_becomes_failed_status_and_stays_failed() {
        let _g = serial();
        let (status, _) = host_call(&req("test_panic", "{}"));
        assert_eq!(status, STATUS_FAILED);
        assert!(is_failed());
        let (again, out) = host_call(&req("core_info", "{}"));
        assert_eq!(again, STATUS_FAILED, "после сбоя новые вызовы отказывают");
        assert!(out.is_empty());
        reset_failed();
        let (ok, _) = host_call(&req("core_info", "{}"));
        assert_eq!(ok, STATUS_OK);
    }

    #[test]
    fn output_over_the_limit_is_replaced_by_a_short_refusal() {
        let _g = serial();
        let (status, out) = host_call(&req("test_big", r#"{"bytes":16777216}"#));
        assert_eq!(status, STATUS_OK);
        let text = String::from_utf8(out).unwrap();
        assert!(
            text.contains("limit_exceeded") && text.len() < 200,
            "{text}"
        );
    }

    #[test]
    fn unencodable_result_gives_status_5_and_empty_output() {
        let _g = serial();
        let (status, out) = host_call(&req("test_bad_int", "{}"));
        assert_eq!(status, STATUS_ENCODE_FAILED);
        assert!(out.is_empty());
    }
}
