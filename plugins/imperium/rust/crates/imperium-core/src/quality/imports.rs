//! Прямые рёбра из дерева Oxc. Разрешение путей выполняется по деревьям Git на стороне адаптера.
use super::complexity::{Lines, MAX_SOURCE_BYTES, source_type};
use oxc_allocator::Allocator;
use oxc_ast::{AstKind, ast::*};
use oxc_ast_visit::{Visit, walk};
use oxc_parser::Parser;

#[derive(Debug, PartialEq, Eq)]
pub struct ImportEdge {
    pub specifier: String,
    pub line: usize,
    pub type_only: bool,
}

#[derive(Debug, Default)]
pub struct Imports {
    pub edges: Vec<ImportEdge>,
    pub nonliteral: Vec<usize>,
}

pub fn imports(path: &str, text: &str) -> Result<Imports, &'static str> {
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
    let mut scan = Scan {
        lines: Lines::new(text),
        out: Imports::default(),
        depth: 0,
        incomplete: false,
    };
    scan.visit_program(&parsed.program);
    if scan.incomplete {
        return Err("too_many");
    }
    scan.out.edges.sort_by_key(|edge| edge.line);
    scan.out.nonliteral.sort_unstable();
    scan.out.nonliteral.dedup();
    Ok(scan.out)
}

struct Scan<'a> {
    lines: Lines<'a>,
    out: Imports,
    depth: usize,
    incomplete: bool,
}

fn literal<'a, 'b>(expr: &'b Expression<'a>) -> Option<&'b str> {
    match expr.without_parentheses() {
        Expression::StringLiteral(value) => value.value.as_str(),
        Expression::TemplateLiteral(value) if value.expressions.is_empty() => value
            .quasis
            .first()?
            .value
            .cooked
            .as_ref()
            .and_then(|text| text.as_str()),
        _ => None,
    }
}

fn type_import(node: &ImportDeclaration<'_>) -> bool {
    node.import_kind == ImportOrExportKind::Type || node.specifiers.as_ref().is_some_and(|items|
        !items.is_empty() && items.iter().all(|item| matches!(item,
            ImportDeclarationSpecifier::ImportSpecifier(one) if one.import_kind == ImportOrExportKind::Type)))
}

impl Scan<'_> {
    fn record(&mut self, specifier: Option<&str>, start: u32, type_only: bool) {
        if self.out.edges.len() + self.out.nonliteral.len() >= 1_024 {
            self.incomplete = true;
            return;
        }
        let line = self.lines.line(start as usize);
        match specifier {
            Some(name) => self.out.edges.push(ImportEdge {
                specifier: name.into(),
                line,
                type_only,
            }),
            None => self.out.nonliteral.push(line),
        }
    }

    fn static_edge(&mut self, node: AstKind<'_>) {
        match node {
            AstKind::ImportDeclaration(item) => self.record(
                item.source.value.as_str(),
                item.span.start,
                type_import(item),
            ),
            AstKind::ExportAllDeclaration(item) => self.record(
                item.source.value.as_str(),
                item.span.start,
                item.export_kind == ImportOrExportKind::Type,
            ),
            AstKind::ExportFromDeclaration(item) => {
                let types = !item.specifiers.is_empty()
                    && item
                        .specifiers
                        .iter()
                        .all(|one| one.export_kind == ImportOrExportKind::Type);
                self.record(
                    item.source.value.as_str(),
                    item.span.start,
                    types || item.export_kind == ImportOrExportKind::Type,
                );
            }
            AstKind::TSImportType(item) => {
                self.record(item.source.value.as_str(), item.span.start, true)
            }
            AstKind::TSImportEqualsDeclaration(item) => {
                if let TSModuleReference::ExternalModuleReference(module) = &item.module_reference {
                    self.record(
                        module.expression.value.as_str(),
                        item.span.start,
                        item.import_kind == ImportOrExportKind::Type,
                    );
                }
            }
            _ => {}
        }
    }
}

macro_rules! bounded {
    ($visit:ident, $node:ty, $walk:ident) => {
        fn $visit(&mut self, node: &$node) {
            if self.depth >= 256 {
                self.incomplete = true;
            }
            if !self.incomplete {
                walk::$walk(self, node);
            }
        }
    };
}

impl<'a> Visit<'a> for Scan<'_> {
    fn enter_node(&mut self, node: AstKind<'a>) {
        self.depth += 1;
        if self.incomplete {
            return;
        }
        match node {
            AstKind::ImportExpression(item) => {
                self.record(literal(&item.source), item.span.start, false)
            }
            AstKind::CallExpression(item) if matches!(item.callee.without_parentheses(), Expression::Identifier(id) if id.name == "require") =>
            {
                self.record(
                    item.arguments
                        .first()
                        .and_then(Argument::as_expression)
                        .and_then(literal),
                    item.span.start,
                    false,
                );
            }
            _ => self.static_edge(node),
        }
    }

    fn leave_node(&mut self, _: AstKind<'a>) {
        self.depth -= 1;
    }

    bounded!(visit_expression, Expression<'a>, walk_expression);
    bounded!(visit_statement, Statement<'a>, walk_statement);
    bounded!(visit_ts_type, TSType<'a>, walk_ts_type);
    bounded!(
        visit_binding_pattern,
        BindingPattern<'a>,
        walk_binding_pattern
    );
    bounded!(
        visit_assignment_target,
        AssignmentTarget<'a>,
        walk_assignment_target
    );
    bounded!(
        visit_assignment_target_maybe_default,
        AssignmentTargetMaybeDefault<'a>,
        walk_assignment_target_maybe_default
    );
    bounded!(
        visit_member_expression,
        MemberExpression<'a>,
        walk_member_expression
    );
    bounded!(visit_jsx_child, JSXChild<'a>, walk_jsx_child);
    bounded!(visit_jsx_element, JSXElement<'a>, walk_jsx_element);
    bounded!(
        visit_jsx_member_expression,
        JSXMemberExpression<'a>,
        walk_jsx_member_expression
    );
    bounded!(
        visit_ts_qualified_name,
        TSQualifiedName<'a>,
        walk_ts_qualified_name
    );
}
