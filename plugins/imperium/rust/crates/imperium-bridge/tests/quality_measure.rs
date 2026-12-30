use imperium_bridge::codec::{self, Value as V};
use imperium_bridge::dispatch::{DEFAULT_LIMIT, handle};

fn obj(fields: &[(&str, V)]) -> V {
    V::Object(
        fields
            .iter()
            .map(|(key, value)| ((*key).into(), value.clone()))
            .collect(),
    )
}

fn measure(path: &str, text: &str) -> String {
    let source = obj(&[
        ("abi", V::Int(1)),
        ("schema", V::Int(1)),
        ("op", V::Str("quality_measure_file".into())),
        (
            "payload",
            obj(&[
                ("path", V::Str(path.into())),
                ("text", V::Str(text.into())),
                ("rules_version", V::Str("complexity-1".into())),
            ]),
        ),
    ]);
    let bytes = codec::encode(&source, DEFAULT_LIMIT).unwrap();
    String::from_utf8(handle(&bytes, DEFAULT_LIMIT).unwrap()).unwrap()
}

fn measured(path: &str, text: &str, symbols: &str) {
    assert_eq!(
        measure(path, text),
        format!(
            r#"{{"abi":1,"ok":true,"result":{{"gaps":[],"status":"measured","symbols":{symbols}}},"schema":1}}"#
        ),
        "{path}: {text}",
    );
}

fn symbol(path: &str, name: &str, line: usize, end: usize, count: usize) -> String {
    format!(
        r#"{{"complexity":{count},"end_line":{end},"id":"{path}#{name}#1","line":{line},"name":"{name}"}}"#
    )
}

// По одному тесту на строку таблицы §6.2.
macro_rules! count_case {
    ($name:ident, $body:literal, $count:literal) => {
        #[test]
        fn $name() {
            measured(
                "a.js",
                concat!("async function f(){", $body, "}"),
                &format!("[{}]", symbol("a.js", "f", 1, 1, $count)),
            );
        }
    };
}

count_case!(if_and_else_if, "if(a){}else if(b){}else{}", 3);
count_case!(
    four_for_forms,
    "for(;;){} for(k in o){} for(x of xs){} for await(y of ys){}",
    5
);
count_case!(while_and_do_while, "while(a){} do{}while(b)", 3);
count_case!(
    cases_except_default,
    "switch(x){case 0:case 1:break;default:break}",
    3
);
count_case!(catch_without_parameter, "try{}catch{}finally{}", 2);
count_case!(nested_conditional, "return a ? b ? c : d : e", 3);
count_case!(logical_operators, "return (a && b || c) ?? d", 4);
count_case!(logical_assignments, "a &&= b; c ||= d; e ??= f", 4);

#[test]
fn required_forms() {
    let decisions = "if(x){}".repeat(10);
    for (path, text, name, end, complexity) in [
        ("a.js", "function f(of){return x?.5:0}".into(), "f", 1, 2),
        (
            "a.js",
            format!("function f(of){{return {}0}}", "x?.5:".repeat(10)),
            "f",
            1,
            11,
        ),
        (
            "a.ts",
            format!("class C{{default(){{{decisions}}}}}"),
            "C.default",
            1,
            11,
        ),
        (
            "a.ts",
            format!("const C={{default(){{{decisions}}}}}"),
            "C.default",
            1,
            11,
        ),
        (
            "a.ts",
            "function a\u{301}(){if(x){}}".into(),
            "a\u{301}",
            1,
            2,
        ),
        ("a.ts", r"function \u0066(){if(x){}}".into(), "f", 1, 2),
        (
            "a.js",
            "function f(of){return of / x && y / z}".into(),
            "f",
            1,
            2,
        ),
        (
            "a.js",
            format!(
                "function f(of){{return {}0}}",
                "(of / x && y / z)+".repeat(10)
            ),
            "f",
            1,
            11,
        ),
        (
            "a.js",
            "function f(){//ignore\u{2028}if\u{a0}(x){}}".into(),
            "f",
            2,
            2,
        ),
    ] {
        measured(
            path,
            &text,
            &format!("[{}]", symbol(path, name, 1, end, complexity)),
        );
    }
}

#[test]
fn nested_functions_and_asi() {
    for initializer in ["0", "x!"] {
        for before in [0, 5] {
            let text = format!(
                "function f(){{{}const q=()=>{initializer}\n{}}}",
                "if(x){}".repeat(before),
                "if(x){}".repeat(10 - before)
            );
            measured(
                "a.ts",
                &text,
                &format!(
                    "[{},{}]",
                    symbol("a.ts", "f", 1, 2, 11),
                    symbol("a.ts", "f.q", 1, 1, 1)
                ),
            );
        }
    }
    measured(
        "a.js",
        "function f(){return a.map(x=>x&&y)}",
        &format!("[{}]", symbol("a.js", "f", 1, 1, 2)),
    );
}

#[test]
fn regression_forms() {
    let decisions = "if(x){}".repeat(10);
    for (path, text, name, count) in [
        (
            "a.js",
            "function f(){return a < obj.extends ? 1 : 0}".into(),
            "f",
            2,
        ),
        (
            "a.js",
            format!(
                "function f(){{return {}0}}",
                "(a < obj.extends ? 1 : 0)+".repeat(10)
            ),
            "f",
            11,
        ),
        (
            "a.ts",
            "function f(){type T=A extends B?C:D}".into(),
            "f",
            1,
        ),
        (
            "a.js",
            "class C extends mix(B){if(){if(x){}}}".into(),
            "C.if",
            2,
        ),
        ("a.jsx", "function f(){return <A>{x&&y}</A>}".into(), "f", 2),
        ("a.tsx", "function f(){return <A></A>}".into(), "f", 1),
        ("a.ts", "function f(x:number){return x}".into(), "f", 1),
        ("a.mjs", "export function f(){}".into(), "f", 1),
        ("a.js", "export function f(){}".into(), "f", 1),
    ] {
        measured(
            path,
            &text,
            &format!("[{}]", symbol(path, name, 1, 1, count)),
        );
    }
    for (key, name) in [
        ("if", "z.if"),
        ("for", "z.for"),
        ("while", "z.while"),
        ("catch", "z.catch"),
        ("switch", "z.switch"),
    ] {
        measured(
            "a.ts",
            &format!("const z=x?{{{key}(){{{decisions}}}}}:{{}}"),
            &format!("[{}]", symbol("a.ts", name, 1, 1, 11)),
        );
    }
    for (key, name) in [
        ("return", "C.return"),
        ("throw", "C.throw"),
        ("await", "C.await"),
        ("new", "C.new"),
    ] {
        measured(
            "a.ts",
            &format!("class C{{{key}(){{{decisions}}}}}"),
            &format!("[{}]", symbol("a.ts", name, 1, 1, 11)),
        );
    }
    for name in ["yield", "await"] {
        measured(
            "a.js",
            &format!("function f({name}){{return {name} / x && y / z}}"),
            &format!("[{}]", symbol("a.js", "f", 1, 1, 2)),
        );
        let expression = format!("({name} / x && y / z)+").repeat(10);
        measured(
            "a.js",
            &format!("function f({name}){{return {expression}0}}"),
            &format!("[{}]", symbol("a.js", "f", 1, 1, 11)),
        );
    }
    measured("a.cjs", "var await=1", "[]");
}

#[test]
fn parser_refuses_the_whole_file() {
    for (path, text) in [
        ("a.js", "function good(){} function f(){return 1 < }"),
        ("a.js", "function f(){return x > > }"),
        ("a.js", "function f(){return x <}"),
        ("a.js", "function f(){return <A></B>}"),
        ("a.js", "function f(){return <A>{x&&y}</A>}"),
        ("a.jsx", "function f(){return <A></B>}"),
        ("a.js", "function f(x:number){return x}"),
        ("a.ts", "function f(){return <A></A>}"),
        ("a.cjs", "export function f(){}"),
        ("a.mjs", "var await=1"),
    ] {
        assert_eq!(
            measure(path, text),
            format!(
                r#"{{"abi":1,"ok":true,"result":{{"gaps":["{path}"],"reason":"parse_error","status":"failed","symbols":[]}},"schema":1}}"#
            ),
            "{path}: {text}"
        );
    }
}

#[test]
fn export_default_preserves_declared_function_name() {
    measured(
        "a.js",
        "export default function f(){if(x){}}",
        &format!("[{}]", symbol("a.js", "f", 1, 1, 2)),
    );
}

#[test]
fn named_scopes_deduplicate_ordinals_and_keep_ranges() {
    measured(
        "a.ts",
        "const C=class {\n  m(p=x&&y) { return p; }\n  m() {}\n};",
        r#"[{"complexity":2,"end_line":2,"id":"a.ts#C.m#1","line":2,"name":"C.m"},{"complexity":1,"end_line":3,"id":"a.ts#C.m#2","line":3,"name":"C.m"}]"#,
    );
    measured(
        "a.ts",
        "o.inner={ get value(){\rreturn x ?? y\r} };",
        &format!("[{}]", symbol("a.ts", "o.inner.value", 1, 3, 2)),
    );
}

#[test]
fn source_byte_boundary_and_first_diagnostics() {
    measured("a.js", &" ".repeat(1_048_576), "[]");
    assert_eq!(
        measure("a.js", &" ".repeat(1_048_577)),
        r#"{"abi":1,"ok":true,"result":{"gaps":["a.js"],"reason":"too_large","status":"failed","symbols":[]},"schema":1}"#
    );
    assert_eq!(
        measure("a.js", "function good(){}\nfunction f(){return `a${b}"),
        r#"{"abi":1,"ok":true,"result":{"gaps":["a.js"],"reason":"parse_error","status":"failed","symbols":[]},"schema":1}"#
    );
}

#[test]
fn transparent_wrappers_and_real_template_expressions() {
    measured(
        "a.ts",
        "function f(){const q=()=>a\n&&b; return x?1:0}",
        &format!(
            "[{},{}]",
            symbol("a.ts", "f", 1, 2, 2),
            symbol("a.ts", "f.q", 1, 2, 2)
        ),
    );
    measured(
        "a.tsx",
        "\u{feff}function π(){return <A b={a?1:2}>{x&&y}</A>}",
        &format!("[{}]", symbol("a.tsx", "π", 1, 1, 3)),
    );
    measured(
        "a.js",
        "function f(){return `${a /* ? */ ? `${b&&c}` : d}`}",
        &format!("[{}]", symbol("a.js", "f", 1, 1, 3)),
    );
    measured(
        "a.ts",
        "function f(){return a?.b?.(x)}",
        &format!("[{}]", symbol("a.ts", "f", 1, 1, 1)),
    );
}

#[test]
fn template_depth_is_checked_in_js_and_jsx() {
    let source = |depth| {
        let start = "`${".repeat(depth);
        let end = "}`".repeat(depth);
        format!("{start}0{end}")
    };
    measured(
        "a.js",
        &format!("function f(){{return {}}}", source(32)),
        &format!("[{}]", symbol("a.js", "f", 1, 1, 1)),
    );
    assert_eq!(
        measure("a.js", &format!("function f(){{return {}}}", source(33))),
        r#"{"abi":1,"ok":true,"result":{"gaps":["a.js"],"reason":"parse_error","status":"failed","symbols":[]},"schema":1}"#
    );
    measured(
        "a.tsx",
        &format!("function f(){{return <A>{{{}}}</A>}}", source(32)),
        &format!("[{}]", symbol("a.tsx", "f", 1, 1, 1)),
    );
    assert_eq!(
        measure(
            "a.tsx",
            &format!("function f(){{return <A>{{{}}}</A>}}", source(33))
        ),
        r#"{"abi":1,"ok":true,"result":{"gaps":["a.tsx"],"reason":"parse_error","status":"failed","symbols":[]},"schema":1}"#
    );
}

#[test]
fn accepts_uppercase_extensions_and_names_class_fields() {
    measured(
        "a.TS",
        "class C {\n handler=(x)=>x??y\n}",
        &format!("[{}]", symbol("a.TS", "C.handler", 2, 2, 2)),
    );
}
