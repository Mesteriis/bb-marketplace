// T1556 (D1204): проверка присутствия владельца на этом Mac — системное окно LocalAuthentication (палец либо пароль Mac).
// Запускает только сервер плагина. `check` окна не показывает; `confirm <причина>` показывает причину владельцу.
// Коды выхода: 0 — да; 1 — отказ или отмена; 2 — спросить нечем (нет пальца и пароля, нет сеанса с экраном); 3 — сбой;
// 64 — неверный вызов.
import Foundation
import LocalAuthentication

let arguments = CommandLine.arguments
let check = arguments.count == 2 && arguments[1] == "check"
let confirm = arguments.count == 3 && arguments[1] == "confirm" && !arguments[2].isEmpty
guard check || confirm else { exit(64) }

let context = LAContext()
var failure: NSError?
guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &failure) else { exit(2) }
if check { exit(0) }

let done = DispatchSemaphore(value: 0)
var code: Int32 = 3
context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: arguments[2]) { confirmed, error in
  if confirmed {
    code = 0
  } else if let refusal = error as? LAError {
    switch refusal.code {
    case .userCancel, .appCancel, .systemCancel, .userFallback, .authenticationFailed: code = 1
    case .notInteractive, .passcodeNotSet: code = 2
    default: code = 3
    }
  }
  done.signal()
}
done.wait()
exit(code)
