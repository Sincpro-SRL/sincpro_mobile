import { RecordSession } from "@sincpro/mobile/records";

import type { createInstallments } from "../../examples/collections/installments";
import {
  InstallmentForm,
  InstallmentList,
} from "../../examples/collections/InstallmentScreens";
import type { serviceInstallments } from "../../examples/collections/service-installments";

declare const local: ReturnType<typeof createInstallments>;
declare const service: ReturnType<typeof serviceInstallments>;
declare const onBack: () => void;
declare const openNumber: (key: number) => void;
declare const openString: (key: string) => void;
const localEditor = new RecordSession(local.records, [0]);
const serviceEditor = new RecordSession(service.records, ["D-0001"]);
void (<InstallmentList onBack={onBack} onOpen={openNumber} view={local} />);
void (<InstallmentList onBack={onBack} onOpen={openString} view={service} />);
void (<InstallmentForm model={local.model} session={localEditor} />);
void (<InstallmentForm model={service.model} session={serviceEditor} />);
// @ts-expect-error A service identifier is a string, not a local number.
void (<InstallmentList onBack={onBack} onOpen={openNumber} view={service} />);
// @ts-expect-error A balance is not part of the editable draft.
localEditor.change({ cents: 0 });

// @ts-expect-error A service DTO cannot be projected by the local aggregate mapper.
void (<InstallmentForm model={local.model} session={serviceEditor} />);
