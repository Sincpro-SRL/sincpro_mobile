import { type Criteria, criteria, type Page } from "@sincpro/criteria";
import { recordsFromService } from "@sincpro/mobile/records";

import type { InstallmentDraft, InstallmentView } from "./installment-view";

export interface InstallmentDTO {
  id: string;
  version: number;
  description: string;
  formattedBalance: string;
}

/** A service backed by a generated client, a Python bridge or the application's own adapter. */
export interface InstallmentService {
  read(id: string, signal?: AbortSignal): Promise<InstallmentDTO>;
  search(
    query: Criteria<InstallmentDTO>,
    signal?: AbortSignal,
  ): Promise<Page<InstallmentDTO>>;
  rename(id: string, version: number, description: string): Promise<InstallmentDTO>;
}

export function serviceInstallments(service: InstallmentService) {
  const records = recordsFromService<InstallmentDTO, string, InstallmentDraft>(
    "installments",
    {
      key: (row) => row.id,
      draft: (row) => ({ concept: row.description }),
      read: (id, signal) => service.read(id, signal),
      search: (query, signal) => service.search(query, signal),
      write: (row, draft) => service.rename(row.id, row.version, draft.concept.trim()),
    },
  );
  return {
    records,
    source: records.list(),
    model: (row) => ({
      id: records.key(row),
      concept: row.description,
      amount: row.formattedBalance,
    }),
    byConcept(concept?: string) {
      const query = criteria<InstallmentDTO>().order("description", "id");
      return concept === undefined ? query : query.selection(["description", "=", concept]);
    },
  } satisfies InstallmentView<InstallmentDTO, string>;
}
