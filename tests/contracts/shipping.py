"""In-process JSON-RPC gateway for the optional mobile contract check."""

import json
import sys
from dataclasses import dataclass
from pathlib import Path

from sincpro_framework import BoundedContext, DataTransferObject, Feature
from sincpro_framework.ddd import Entity, EntityID
from sincpro_framework.entrypoints import RpcGateway, export_client_contract
from sincpro_framework.entrypoints.entrypoint.decorators import rpc


@dataclass(kw_only=True)
class Shipment(Entity):
    pass


class CommandConfirmShipment(DataTransferObject):
    shipment_id: EntityID[Shipment]
    version: int


shipping = BoundedContext("shipping", log_after_execution=False)


@shipping.feature(CommandConfirmShipment)
@rpc()
class ConfirmShipment(Feature):
    def execute(self, dto: CommandConfirmShipment) -> None:
        return None


if __name__ == "__main__":
    gateway = RpcGateway([shipping])
    directory = Path(sys.argv[1])
    if sys.argv[2] == "export":
        export_client_contract(gateway, directory)
    else:
        sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "examples" / "python"))
        from sincpro_mobile_runtime import MobileRuntime

        request = json.load(sys.stdin)
        runtime = MobileRuntime(lambda: gateway, dict)
        runtime.start()
        reply = runtime.dispatch(request["body"], request["key"])
        (directory / "reply.json").write_text(reply, encoding="utf-8")
