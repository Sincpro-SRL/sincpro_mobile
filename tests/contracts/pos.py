"""Test-only process boundary for the generated client and the bundled Python example."""

import json
import sys
from pathlib import Path

from sincpro_framework.entrypoints import export_client_contract

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "examples" / "python"))
from pos import register
from sincpro_mobile_runtime import MobileRuntime

directory = Path(sys.argv[1])
gateway = register(directory / "pos.db", "store", "first", "ana")
if sys.argv[2] == "export":
    export_client_contract(gateway, directory)
else:
    runtime = MobileRuntime(lambda: gateway, dict)
    runtime.start()
    request = json.load(sys.stdin)
    answer = runtime.dispatch(request["body"], request["key"])
    (directory / "reply.json").write_text(answer, encoding="utf-8")
