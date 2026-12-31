"""Build a temporary desktop test host. No path from this test ships in the library."""

import importlib.util
import json
import subprocess
import sys
import sysconfig
from pathlib import Path

output = Path(sys.argv[1]).resolve()
node = Path(sys.argv[2]).resolve()
here = Path(__file__).resolve().parent
example = here.parents[2] / "examples" / "python"
native = example / "native"
paths = [
    sysconfig.get_path("stdlib"),
    sysconfig.get_config_var("DESTSHARED"),
    str(here),
    str(example),
    str(Path(importlib.util.find_spec("sincpro_framework").origin).parents[1]),
    sysconfig.get_path("purelib"),
]
(output / "paths.h").write_text(
    "static const char *paths[] = {" + ",".join(map(json.dumps, paths)) + "};\n"
    + "static const char *db = " + json.dumps(str(output / "embedded.db")) + ";\n",
    encoding="utf-8",
)
lib = Path(sysconfig.get_config_var("LIBDIR"))
flags = ["-bundle", "-undefined", "dynamic_lookup"] if sys.platform == "darwin" else ["-shared"]
subprocess.run([
    "cc", "-Wall", "-Wextra", "-Werror", "-fPIC", *flags,
    "-I", str(node.parents[1] / "include" / "node"),
    "-I", sysconfig.get_path("include"), "-I", str(native), "-I", str(output),
    str(native / "runtime.c"), str(here / "addon.c"),
    str(lib / sysconfig.get_config_var("LDLIBRARY")), f"-Wl,-rpath,{lib}",
    "-o", str(output / "register.node"),
], check=True)
