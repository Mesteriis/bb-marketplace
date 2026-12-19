import type { AdapterResult, CallOptions } from "./errors.ts";

export interface NodeEnvelope {
  readonly kind: string;
  readonly payload: string;
}

/** Исходящая доставка на узел федерации. Мутирующий метод назван `sendToNode` (ADR-0007 §3 п.4 (i)). */
export interface FederationOut {
  sendToNode(nodeId: string, envelope: NodeEnvelope, options?: CallOptions): Promise<AdapterResult<{ readonly delivered: true }>>;
}
