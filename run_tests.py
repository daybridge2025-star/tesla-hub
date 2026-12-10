"""Single test entry for bridge dev mode: python -I run_tests.py"""
import subprocess, sys, pathlib, shutil
root = pathlib.Path(__file__).resolve().parent
node = shutil.which("node") or "node"
rc = 0
r = subprocess.run([node, "--test", "tests/collector.test.mjs", "tests/app-news.test.mjs"], cwd=root)
rc |= r.returncode
r = subprocess.run([sys.executable, "-I", str(root / "tests" / "check_app_static.py")], cwd=root)
rc |= r.returncode
print("ALL OK" if rc == 0 else "FAILED")
sys.exit(rc)
