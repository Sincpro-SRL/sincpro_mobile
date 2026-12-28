"""In-process JSON-RPC gateway for the optional mobile contract check."""

import json
import sys
from dataclasses import dataclass
from pathlib import Path

from sincpro_framework import DataTransferObject, Feature, UseFramework
from sincpro_framework.ddd import Entity, EntityID
from sincpro_framework.entrypoints import RpcGateway, export_client_contract
from sincpro_framework.entrypoints.entrypoint.decorators import rpc


@dataclass(kw_only=True)
class Shipment(Entity):
    pass


class CommandConfirmShipment(DataTransferObject):
    shipment_id: EntityID[Shipment]
    version: int


shipping = UseFramework("shipping", log_after_execution=False)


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
        reply = gateway.handle(json.load(sys.stdin))
        (directory / "reply.json").write_text(json.dumps(reply), encoding="utf-8")
