// К8 (T1575), contract.md «Кто записан автором»: автора из git владельца читают один раз, перед «Отдать в работу», —
// чтение долгое, поэтому до транзакции команды. Только связывание.
import { createPipelineAuthor } from "../adapters/bb/pipeline-author.ts";

export const pipelineAuthor = createPipelineAuthor();
