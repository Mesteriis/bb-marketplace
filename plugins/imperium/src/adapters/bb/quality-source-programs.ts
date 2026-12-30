// Тексты штатных измерителей, которые входят в автономный host-бандл.
export const GO_COMPLEXITY = `// Измеряет присланный текст стандартным парсером Go.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io"
	"os"
	"strconv"
	"strings"
)

type symbol struct {
	Name       string \`json:"name"\`
	Line       int    \`json:"line"\`
	EndLine    int    \`json:"endLine"\`
	Complexity int    \`json:"complexity"\`
}

func decision(node ast.Node) bool {
	switch n := node.(type) {
	case *ast.IfStmt, *ast.ForStmt, *ast.RangeStmt:
		return true
	case *ast.CaseClause:
		return n.List != nil
	case *ast.CommClause:
		return n.Comm != nil
	case *ast.BinaryExpr:
		return n.Op == token.LAND || n.Op == token.LOR
	default:
		return false
	}
}

func receiverType(expr ast.Expr) string {
	switch n := expr.(type) {
	case *ast.Ident:
		return n.Name
	case *ast.StarExpr:
		return receiverType(n.X)
	case *ast.IndexExpr:
		return receiverType(n.X)
	case *ast.IndexListExpr:
		return receiverType(n.X)
	default:
		return ""
	}
}

func functionName(fn *ast.FuncDecl) string {
	if fn.Recv == nil || len(fn.Recv.List) == 0 {
		return fn.Name.Name
	}
	if owner := receiverType(fn.Recv.List[0].Type); owner != "" {
		return owner + "." + fn.Name.Name
	}
	return fn.Name.Name
}

func functions(file *ast.File, positions *token.FileSet) []symbol {
	result := make([]symbol, 0)
	for _, declaration := range file.Decls {
		fn, ok := declaration.(*ast.FuncDecl)
		if !ok || fn.Body == nil {
			continue
		}
		count := 1
		ast.Inspect(fn.Body, func(node ast.Node) bool {
			if decision(node) {
				count++
			}
			return true
		})
		result = append(result, symbol{
			functionName(fn), positions.PositionFor(fn.Pos(), false).Line,
			positions.PositionFor(fn.End(), false).Line, count,
		})
	}
	return result
}

type testCase struct {
	Name       []string \`json:"name"\`
	Line       int      \`json:"line"\`
	End        int      \`json:"end"\`
	Stop       *int     \`json:"stop"\`
	Assertions int      \`json:"assertions"\`
}

func receiver(params *ast.FieldList) string {
	if len(params.List) == 0 || len(params.List[0].Names) == 0 {
		return ""
	}
	return params.List[0].Names[0].Name
}

func selectedCall(node ast.Node, owner string) (*ast.CallExpr, string) {
	call, ok := node.(*ast.CallExpr)
	if !ok {
		return nil, ""
	}
	selector, ok := call.Fun.(*ast.SelectorExpr)
	if !ok {
		return nil, ""
	}
	identifier, ok := selector.X.(*ast.Ident)
	if !ok || identifier.Name != owner {
		return nil, ""
	}
	return call, selector.Sel.Name
}

func testStop(body *ast.BlockStmt, owner string) token.Pos {
	for index, statement := range body.List {
		switch part := statement.(type) {
		case *ast.ExprStmt:
			_, method := selectedCall(part.X, owner)
			switch method {
			case "Skip", "Skipf", "SkipNow":
				return statement.Pos()
			}
		case *ast.ReturnStmt:
			if index+1 < len(body.List) {
				return statement.Pos()
			}
		}
	}
	return token.NoPos
}

func subtest(node ast.Node, owner string) (*ast.FuncLit, string) {
	call, method := selectedCall(node, owner)
	if method != "Run" || len(call.Args) != 2 {
		return nil, ""
	}
	literal, ok := call.Args[0].(*ast.BasicLit)
	callback, hasBody := call.Args[1].(*ast.FuncLit)
	if !ok || !hasBody || literal.Kind != token.STRING {
		return nil, ""
	}
	title, err := strconv.Unquote(literal.Value)
	if err != nil {
		return nil, ""
	}
	return callback, title
}

type testReader struct {
	line  func(token.Pos) int
	cases []testCase
}

func (r *testReader) record(name []string, start token.Pos, body *ast.BlockStmt, owner string, inherited *int) {
	stopped := inherited
	if pos := testStop(body, owner); stopped == nil && pos.IsValid() {
		line := r.line(pos)
		stopped = &line
	}
	current := testCase{name, r.line(start), r.line(body.End()), stopped, 0}
	ast.Inspect(body, func(node ast.Node) bool {
		if callback, title := subtest(node, owner); callback != nil {
			child := append(append([]string(nil), name...), title)
			r.record(child, node.Pos(), callback.Body, receiver(callback.Type.Params), stopped)
			return false
		}
		_, method := selectedCall(node, owner)
		switch method {
		case "Error", "Errorf", "Fatal", "Fatalf", "Fail", "FailNow":
			current.Assertions++
		}
		_, assertion := selectedCall(node, "assert")
		if assertion != "" {
			current.Assertions++
		}
		_, nested := node.(*ast.FuncLit)
		return !nested
	})
	r.cases = append(r.cases, current)
}

func cases(file *ast.File, positions *token.FileSet) []testCase {
	reader := testReader{func(pos token.Pos) int { return positions.PositionFor(pos, false).Line }, make([]testCase, 0)}
	for _, declaration := range file.Decls {
		fn, ok := declaration.(*ast.FuncDecl)
		if ok && fn.Body != nil && fn.Recv == nil && strings.HasPrefix(fn.Name.Name, "Test") {
			reader.record([]string{fn.Name.Name}, fn.Pos(), fn.Body, receiver(fn.Type.Params), nil)
		}
	}
	return reader.cases
}

func main() {
	text, err := io.ReadAll(io.LimitReader(os.Stdin, 1048577))
	if err != nil || len(text) > 1048576 {
		os.Exit(2)
	}
	positions := token.NewFileSet()
	file, err := parser.ParseFile(positions, "source.go", text, parser.SkipObjectResolution)
	if err != nil {
		os.Exit(2)
	}
	var result any
	if len(os.Args) > 1 && os.Args[1] == "--test-cases" {
		result = cases(file, positions)
	} else {
		result = functions(file, positions)
	}
	if json.NewEncoder(os.Stdout).Encode(result) != nil {
		os.Exit(1)
	}
}
`;
export const PY_COMPLEXITY = `"""Измеряет присланный текст стандартным модулем ast."""
import ast
import json
import sys

FUNCTIONS = (ast.FunctionDef, ast.AsyncFunctionDef)
MATCH_CASE = getattr(ast, "match_case", ())
DIAGNOSTIC_GRAMMAR = (3, 14)
DECISIONS = (ast.If, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, ast.IfExp)


def decision(node):
    if isinstance(node, DECISIONS):
        return 1
    if isinstance(node, ast.BoolOp):
        return len(node.values) - 1
    if isinstance(node, ast.comprehension):
        return 1 + len(node.ifs)
    if isinstance(node, MATCH_CASE):
        pattern = node.pattern
        return int(not (isinstance(pattern, ast.MatchAs) and pattern.pattern is None and pattern.name is None))
    return 0


def schedule(stack, node, owner, active):
    if isinstance(node, ast.ClassDef):
        owner = (*owner, node.name)
    stack.extend((child, owner, active) for child in reversed(list(ast.iter_child_nodes(node))))


def functions(tree):
    result = []
    stack = [(tree, (), None)]
    while stack:
        node, owner, active = stack.pop()
        if isinstance(node, FUNCTIONS):
            owner = (*owner, node.name)
            start = min((item.lineno for item in node.decorator_list), default=node.lineno)
            active = {"name": ".".join(owner), "line": start, "endLine": node.end_lineno, "complexity": 1}
            result.append(active)
        elif active is not None:
            active["complexity"] += decision(node)
        schedule(stack, node, owner, active)
    result.sort(key=lambda symbol: symbol["line"])
    return result


def dotted_name(node):
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if not isinstance(node, ast.Name):
        return ""
    parts.append(node.id)
    return ".".join(reversed(parts))


def unittest_skips(tree):
    return {
        alias.asname or alias.name: "unittest." + alias.name
        for node in tree.body
        if isinstance(node, ast.ImportFrom) and node.level == 0 and node.module == "unittest"
        for alias in node.names
        if alias.name in ("skip", "skipIf")
    }


def skip_decorator(decorator, imports):
    call = isinstance(decorator, ast.Call)
    target = dotted_name(decorator.func if call else decorator)
    target = imports.get(target, target)
    if target in ("pytest.mark.skip", "unittest.skip"):
        return True
    args = decorator.args if call else []
    return target == "unittest.skipIf" and bool(args) and isinstance(args[0], ast.Constant) and args[0].value is True


def decorated_stop(node, imports):
    return next((d.lineno for d in node.decorator_list if skip_decorator(d, imports)), None)


def skips_test(statement):
    if not isinstance(statement, ast.Expr) or not isinstance(statement.value, ast.Call):
        return False
    return dotted_name(statement.value.func) in ("self.skipTest", "pytest.skip")


def body_stop(node):
    for index, statement in enumerate(node.body):
        if skips_test(statement):
            return statement.lineno
        if isinstance(statement, ast.Return) and index + 1 < len(node.body):
            return statement.lineno
    return None


def cases(tree):
    result = []
    imports = unittest_skips(tree)
    stack = [(node, [], None) for node in tree.body]
    while stack:
        node, groups, stopped = stack.pop()
        if isinstance(node, ast.ClassDef):
            stop = stopped or decorated_stop(node, imports)
            stack.extend((child, [*groups, node.name], stop) for child in node.body)
        elif isinstance(node, FUNCTIONS) and node.name.startswith("test"):
            stop = stopped or decorated_stop(node, imports) or body_stop(node)
            result.append(dict(name=[*groups, node.name], line=node.lineno, end=node.end_lineno,
                               stop=stop, assertions=sum(isinstance(item, ast.Assert) for item in ast.walk(node))))
    return result


def main():
    source = sys.stdin.buffer.read(1_048_577)
    if len(source) > 1_048_576:
        return 2
    if b"\\0" in source:
        return 2
    try:
        tree = ast.parse(source.decode("utf-8-sig"))
    except SyntaxError:
        # Старый парсер может отвергнуть допустимый синтаксис более новой грамматики.
        return 3 if sys.version_info[:2] < DIAGNOSTIC_GRAMMAR else 2
    except (UnicodeError, RecursionError, ValueError):
        return 2
    measure = cases if sys.argv[1:] == ["--test-cases"] else functions
    json.dump(measure(tree), sys.stdout)
    return 0


if __name__ == "__main__":
    sys.exit(main())
`;
