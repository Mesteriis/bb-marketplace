//! Замер complexity-1 по дереву oxc. Границы и имена принадлежат синтаксическим узлам.
use std::collections::BTreeMap;

use oxc_allocator::Allocator;
use oxc_ast::{AstKind, ast::*};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;
use oxc_span::{GetSpan, SourceType, Span};
use oxc_syntax::scope::ScopeFlags;

pub const RULES_VERSION: &str = "complexity-1";
pub const MAX_SOURCE_BYTES: usize = 1_048_576;
const MAX_WALK_DEPTH: usize = 512;
const MAX_TEMPLATES: usize = 32;

#[derive(Debug)]
pub struct MeasuredSymbol {
    pub id: String,
    pub name: String,
    pub line: usize,
    pub end_line: usize,
    pub complexity: usize,
}

pub(super) fn source_type(path: &str) -> Option<SourceType> {
    let path = path.to_ascii_lowercase();
    if [".d.ts", ".d.mts", ".d.cts"]
        .iter()
        .any(|suffix| path.ends_with(suffix))
    {
        return Some(SourceType::d_ts());
    }
    Some(match path.rsplit_once('.')?.1 {
        "js" => SourceType::mjs().with_unambiguous(true),
        "jsx" => SourceType::jsx().with_unambiguous(true),
        "ts" => SourceType::ts().with_unambiguous(true),
        "tsx" => SourceType::tsx().with_unambiguous(true),
        "mjs" => SourceType::mjs(),
        "mts" => SourceType::ts(),
        "cjs" => SourceType::cjs(),
        "cts" => SourceType::ts().with_commonjs(true),
        _ => return None,
    })
}

pub fn measure_complexity(path: &str, text: &str) -> Result<Vec<MeasuredSymbol>, &'static str> {
    if text.len() > MAX_SOURCE_BYTES {
        return Err("too_large");
    }
    let kind = source_type(path).ok_or("unsupported_language")?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let arena = Allocator::default();
    let parsed = Parser::new(&arena, text, kind).parse();
    if parsed.fatal_error || !parsed.diagnostics.is_empty() {
        return Err("parse_error");
    }
    let mut counter = Counter::new(text);
    counter.visit_program(&parsed.program);
    if counter.incomplete {
        return Err("parse_error");
    }
    Ok(counter.finish(path))
}

// Замкнутый перечень §6.2: все формы внутри строки получают одну прибавку.
fn decision(node: AstKind<'_>) -> bool {
    match node {
        AstKind::IfStatement(_) => true,
        AstKind::ForStatement(_) | AstKind::ForInStatement(_) | AstKind::ForOfStatement(_) => true,
        AstKind::WhileStatement(_) | AstKind::DoWhileStatement(_) => true,
        AstKind::SwitchCase(case) => case.test.is_some(),
        AstKind::CatchClause(_) => true,
        AstKind::ConditionalExpression(_) => true,
        AstKind::LogicalExpression(_) => true,
        AstKind::AssignmentExpression(expr) => expr.operator.is_logical(),
        _ => false,
    }
}

pub(super) struct Lines<'a> {
    text: &'a str,
    starts: Vec<usize>,
}

impl<'a> Lines<'a> {
    pub(super) fn new(text: &'a str) -> Self {
        let mut starts = vec![0];
        let mut chars = text.char_indices().peekable();
        while let Some((at, ch)) = chars.next() {
            if ch == '\r' && chars.peek().is_some_and(|(_, next)| *next == '\n') {
                continue;
            }
            if matches!(ch, '\r' | '\n' | '\u{2028}' | '\u{2029}') {
                starts.push(at + ch.len_utf8());
            }
        }
        Self { text, starts }
    }

    pub(super) fn line(&self, at: usize) -> usize {
        self.starts.partition_point(|start| *start <= at)
    }

    fn anonymous(&self, at: u32) -> String {
        let at = at as usize;
        let line = self.line(at);
        let column = self.text[self.starts[line - 1]..at].chars().count() + 1;
        format!("<anon@{line}:{column}>")
    }
}

struct Symbol {
    span: Span,
    name: String,
    complexity: usize,
}

struct Counter<'a, 's> {
    lines: Lines<'s>,
    parents: Vec<AstKind<'a>>,
    symbols: Vec<Symbol>,
    active: Vec<(Span, usize)>,
    templates: usize,
    incomplete: bool,
}

impl<'a, 's> Counter<'a, 's> {
    fn new(text: &'s str) -> Self {
        Self {
            lines: Lines::new(text),
            parents: Vec::new(),
            symbols: Vec::new(),
            active: Vec::new(),
            templates: 0,
            incomplete: false,
        }
    }

    fn start_symbol(&mut self, node: AstKind<'a>) {
        let span = node.span();
        let fallback = match node {
            AstKind::Function(function) => function.id.as_ref().map(|id| id.name.as_str()),
            AstKind::ArrowFunctionExpression(_) => None,
            _ => return,
        };
        let (owner, inner_span) = self.owner(span);
        if matches!(node, AstKind::ArrowFunctionExpression(_))
            && !self.active.is_empty()
            && matches!(owner.last(), Some(AstKind::CallExpression(call)) if call.callee.span().end <= inner_span.start)
        {
            return;
        }
        let (local, span) = self.local_name(owner, span, inner_span, fallback);
        let name = match self.active.last() {
            Some(&(_, parent)) => format!("{}.{}", self.symbols[parent].name, local),
            None => local,
        };
        self.active.push((node.span(), self.symbols.len()));
        self.symbols.push(Symbol {
            span,
            name,
            complexity: 1,
        });
    }

    /// Прозрачные обёртки и ветви условного значения сохраняют владельца инициализатора.
    fn owner(&self, mut span: Span) -> (&[AstKind<'a>], Span) {
        let mut cut = self.parents.len();
        while cut > 0 {
            let node = self.parents[cut - 1];
            if !transparent(node, span) {
                break;
            }
            span = node.span();
            cut -= 1;
        }
        (&self.parents[..cut], span)
    }

    fn local_name(
        &self,
        owners: &[AstKind<'a>],
        span: Span,
        value: Span,
        fallback: Option<&str>,
    ) -> (String, Span) {
        let Some((parent, rest)) = owners.split_last() else {
            return (self.named(fallback, span), span);
        };
        match *parent {
            AstKind::MethodDefinition(method) if method.value.span == value => {
                let name = property_name(&method.key);
                let class = class_name(rest);
                (
                    self.qualified(class.as_deref(), name.as_deref(), method.span),
                    method.span,
                )
            }
            AstKind::PropertyDefinition(prop)
                if prop.value.as_ref().is_some_and(|init| init.span() == value) =>
            {
                let name = property_name(&prop.key);
                let class = class_name(rest);
                (
                    self.qualified(class.as_deref(), name.as_deref(), span),
                    span,
                )
            }
            AstKind::ObjectMethodProperty(method) if method.value.span == value => (
                self.object_member(rest, &method.key, method.span),
                method.span,
            ),
            AstKind::ObjectProperty(prop) if prop.value.span() == value => {
                (self.object_member(rest, &prop.key, span), span)
            }
            AstKind::VariableDeclarator(decl)
                if decl.init.as_ref().is_some_and(|init| init.span() == value) =>
            {
                (
                    self.named(
                        decl.id
                            .get_identifier_name()
                            .as_ref()
                            .map(|name| name.as_str()),
                        span,
                    ),
                    span,
                )
            }
            AstKind::AssignmentExpression(expr) if expr.right.span() == value => (
                self.named(assignment_name(&expr.left).as_deref(), span),
                span,
            ),
            _ => (self.named(fallback, span), span),
        }
    }

    fn object_member(&self, owners: &[AstKind<'a>], key: &PropertyKey<'a>, span: Span) -> String {
        self.qualified(
            object_name(owners).as_deref(),
            property_name(key).as_deref(),
            span,
        )
    }

    fn named(&self, known: Option<&str>, span: Span) -> String {
        known.map_or_else(|| self.lines.anonymous(span.start), str::to_owned)
    }

    fn qualified(&self, owner: Option<&str>, key: Option<&str>, span: Span) -> String {
        match (owner, key) {
            (Some(owner), Some(key)) => format!("{owner}.{key}"),
            (_, key) => self.named(key, span),
        }
    }

    fn finish(mut self, path: &str) -> Vec<MeasuredSymbol> {
        self.symbols.sort_by_key(|symbol| symbol.span.start);
        let mut ordinals = BTreeMap::<String, usize>::new();
        self.symbols
            .into_iter()
            .map(|symbol| {
                let ordinal = ordinals.entry(symbol.name.clone()).or_default();
                *ordinal += 1;
                MeasuredSymbol {
                    id: format!("{path}#{}#{ordinal}", symbol.name),
                    name: symbol.name,
                    line: self.lines.line(symbol.span.start as usize),
                    end_line: self.lines.line(symbol.span.end.saturating_sub(1) as usize),
                    complexity: symbol.complexity,
                }
            })
            .collect()
    }
}

fn transparent(node: AstKind<'_>, value: Span) -> bool {
    match node {
        AstKind::ParenthesizedExpression(n) => n.expression.span() == value,
        AstKind::TSAsExpression(n) => n.expression.span() == value,
        AstKind::TSSatisfiesExpression(n) => n.expression.span() == value,
        AstKind::TSNonNullExpression(n) => n.expression.span() == value,
        AstKind::TSTypeAssertion(n) => n.expression.span() == value,
        AstKind::ConditionalExpression(n) => {
            n.consequent.span() == value || n.alternate.span() == value
        }
        _ => false,
    }
}

fn property_name(key: &PropertyKey<'_>) -> Option<String> {
    key.static_name()
        .and_then(|name| name.as_str().map(str::to_owned))
}

fn class_name(parents: &[AstKind<'_>]) -> Option<String> {
    let [outer @ .., AstKind::Class(class), AstKind::ClassBody(_)] = parents else {
        return None;
    };
    if let Some(id) = &class.id {
        return Some(id.name.to_string());
    }
    match outer.last()? {
        AstKind::VariableDeclarator(decl) if decl.init.as_ref()?.span() == class.span => {
            decl.id.get_identifier_name().map(|name| name.to_string())
        }
        AstKind::AssignmentExpression(expr) if expr.right.span() == class.span => {
            assignment_name(&expr.left)
        }
        _ => None,
    }
}

fn object_name(parents: &[AstKind<'_>]) -> Option<String> {
    let (AstKind::ObjectExpression(object), ancestors) = parents.split_last()? else {
        return None;
    };
    let mut value = object.span;
    let mut properties = Vec::new();
    for &node in ancestors.iter().rev() {
        match node {
            AstKind::VariableDeclarator(decl) if decl.init.as_ref()?.span() == value => {
                return Some(join_properties(
                    decl.id.get_identifier_name()?.to_string(),
                    properties,
                ));
            }
            AstKind::AssignmentExpression(expr) if expr.right.span() == value => {
                return Some(join_properties(assignment_name(&expr.left)?, properties));
            }
            AstKind::ObjectProperty(prop) if prop.value.span() == value => {
                properties.push(property_name(&prop.key)?)
            }
            AstKind::ObjectExpression(_) => {}
            _ if transparent(node, value) => {}
            _ => break,
        }
        value = node.span();
    }
    None
}

fn join_properties(root: String, mut properties: Vec<String>) -> String {
    properties.push(root);
    properties.reverse();
    properties.join(".")
}

fn assignment_name(target: &AssignmentTarget<'_>) -> Option<String> {
    let Some(member) = target.as_member_expression() else {
        return target.get_identifier_name().map(str::to_owned);
    };
    let mut parts = vec![member.static_property_name()?.as_str()?.to_owned()];
    let mut receiver = member.object();
    while let Some(member) = receiver.as_member_expression() {
        parts.push(member.static_property_name()?.as_str()?.to_owned());
        receiver = member.object();
    }
    let start = match receiver {
        Expression::Identifier(id) => id.name.as_str(),
        Expression::ThisExpression(_) => "this",
        _ => return None,
    };
    parts.push(start.into());
    parts.reverse();
    Some(parts.join("."))
}

// Эти точки разрывают рекурсивные цепочки обходчика oxc. После предела
// прекращаем спуск и выдаём отказ всего файла, включая уже посещённые символы.
macro_rules! bounded_visit {
    ($visit:ident, $node:ty, $walk:ident) => {
        fn $visit(&mut self, node: &$node) {
            if self.parents.len() >= MAX_WALK_DEPTH {
                self.incomplete = true;
            }
            if !self.incomplete {
                walk::$walk(self, node);
            }
        }
    };
}

impl<'a> Visit<'a> for Counter<'a, '_> {
    fn enter_node(&mut self, node: AstKind<'a>) {
        if matches!(node, AstKind::TemplateLiteral(_)) {
            self.templates += 1;
            if self.templates > MAX_TEMPLATES {
                self.incomplete = true;
            }
        }
        self.start_symbol(node);
        if let Some(&(_, symbol)) = self.active.last() {
            self.symbols[symbol].complexity += usize::from(decision(node));
        }
        self.parents.push(node);
    }

    fn leave_node(&mut self, node: AstKind<'a>) {
        self.parents.pop();
        if matches!(node, AstKind::TemplateLiteral(_)) {
            self.templates -= 1;
        }
        if matches!(
            node,
            AstKind::Function(_) | AstKind::ArrowFunctionExpression(_)
        ) && self
            .active
            .last()
            .is_some_and(|&(span, _)| span == node.span())
        {
            self.active.pop();
        }
    }

    fn visit_function(&mut self, function: &Function<'a>, flags: ScopeFlags) {
        if function.body.is_some() {
            walk::walk_function(self, function, flags);
        }
    }

    fn visit_ts_type(&mut self, _: &TSType<'a>) {}
    fn visit_ts_interface_declaration(&mut self, _: &TSInterfaceDeclaration<'a>) {}
    fn visit_ts_type_alias_declaration(&mut self, _: &TSTypeAliasDeclaration<'a>) {}

    bounded_visit!(visit_expression, Expression<'a>, walk_expression);
    bounded_visit!(visit_statement, Statement<'a>, walk_statement);
    bounded_visit!(
        visit_binding_pattern,
        BindingPattern<'a>,
        walk_binding_pattern
    );
    bounded_visit!(
        visit_assignment_target_maybe_default,
        AssignmentTargetMaybeDefault<'a>,
        walk_assignment_target_maybe_default
    );
    bounded_visit!(
        visit_assignment_target,
        AssignmentTarget<'a>,
        walk_assignment_target
    );
    bounded_visit!(
        visit_member_expression,
        MemberExpression<'a>,
        walk_member_expression
    );
    bounded_visit!(visit_jsx_child, JSXChild<'a>, walk_jsx_child);
    bounded_visit!(visit_jsx_element, JSXElement<'a>, walk_jsx_element);
    bounded_visit!(
        visit_jsx_member_expression,
        JSXMemberExpression<'a>,
        walk_jsx_member_expression
    );
    bounded_visit!(
        visit_ts_qualified_name,
        TSQualifiedName<'a>,
        walk_ts_qualified_name
    );
    bounded_visit!(
        visit_ts_namespace_declaration,
        TSNamespaceDeclaration<'a>,
        walk_ts_namespace_declaration
    );
    bounded_visit!(
        visit_ts_import_type_qualifier,
        TSImportTypeQualifier<'a>,
        walk_ts_import_type_qualifier
    );
}
