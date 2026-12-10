"""Single test entry for bridge dev mode: python -I run_tests.py"""
import subprocess, sys, pathlib, shutil
root = pathlib.Path(__file__).resolve().parent
node = shutil.which("node") or "node"
rc = 0
rel = lambda p: str(p.relative_to(root)).replace("\\", "/")
tests = sorted(rel(p) for p in (root / "tests").glob("*.test.mjs"))
extra = sorted(rel(p) for p in (root / "tests_extra").glob("*.test.mjs")) if (root / "tests_extra").is_dir() else []
r = subprocess.run([node, "--test", *tests, *extra], cwd=root)
rc |= r.returncode
for chk in sorted((root / "tests").glob("check_*.py")):
    r = subprocess.run([sys.executable, "-I", str(chk)], cwd=root)
    rc |= r.returncode
print("ALL OK" if rc == 0 else "FAILED")
sys.exit(rc)
