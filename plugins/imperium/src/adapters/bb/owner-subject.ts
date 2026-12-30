// P3D-01e (D813, D820): значения владельца для одного запуска — метка среды и проверка подписи.
// Ветвления — здесь: композиция только создаёт границу и связывает.
import type { ServerCryptoPort } from "../../core/application/assurance/crypto-port.ts";
import type { SubjectBoundary } from "../../core/application/transports/actor-resolution.ts";
import { readEnvironment } from "../../core/application/view/environment-read.ts";
import { proofClusterId, readMeta } from "../../core/storage/meta.ts";
import type { SubjectContext, SubjectParts } from "./imperium-start.ts";

/** Идентификатор владельца экземпляра (D816). */
export const OWNER_ID = "owner";

/** Метка среды: запись этого запуска есть — `P`, самая слабая; `G` корень не ставит никогда (D843, п. 4). */
export const envModeOf = ({ uow, nodeId, bootId }: SubjectContext) => () =>
  readEnvironment(uow, nodeId, bootId, false).hosts.some((host) => host.current) ? ("P" as const) : undefined;

function ownerProofOf({ uow, nodeId, bootId, log }: SubjectContext, crypto: ServerCryptoPort | null): SubjectParts["ownerProof"] {
  const meta = uow.read((rd) => readMeta(rd));
  const clusterId = meta.ok && meta.value !== null ? proofClusterId(meta.value) : undefined;
  // Подпись привязана к кластеру и узлу: без идентификатора кластера проверки нет — защищённая команда отклоняется.
  if (crypto === null || clusterId === undefined) return undefined;
  const envMode = envModeOf({ uow, nodeId, bootId, log });
  return {
    crypto, clusterId, nodeId, envMode: () => envMode() ?? "P",
    // Значений подписи и ключа в строке нет (D843, п. 9).
    notifyProofFailureUnrecorded: (info) => log(`Неверная подпись не учтена: ${info.reason}, счётчик ${info.counter_key}, команда ${info.correlation_id}`),
  };
}

export function subjectParts(context: SubjectContext, crypto: ServerCryptoPort | null, boundary: SubjectBoundary): SubjectParts {
  return {
    boundary,
    ownerProof: ownerProofOf(context, crypto),
    // Владелец — панель, задана у него фраза или нет (D1181).
    ownerConfigured: () => true,
  };
}
