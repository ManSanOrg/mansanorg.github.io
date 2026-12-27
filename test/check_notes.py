"""Runs every python example in a notes folder and compares it with the ```text block after it.

python check_notes.py path/to/notes
"""
import re, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

BLOCK = re.compile(r"^```python\n(.*?)^```\n(?:(?!^```).)*?^```text\n(.*?)^```", re.S | re.M)


def check(job):
    name, code, expected = job
    run = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=60)
    same = [l.rstrip() for l in run.stdout.splitlines()] == [l.rstrip() for l in expected.splitlines()]
    return name, same and run.returncode == 0, run.stdout + run.stderr


jobs, bad = [], 0
for path in sorted(Path(sys.argv[1]).glob("*.md")):
    text = path.read_text(encoding="utf-8")
    found = BLOCK.findall(text)
    if len(found) != text.count("```python"):
        print(f"BAD  {path.name}: a python example has no output block after it")
        bad += 1
    jobs += [(path.name, code, out) for code, out in found]
with ThreadPoolExecutor(4) as pool:
    for name, ok, output in pool.map(check, jobs):
        print("ok  " if ok else "BAD ", name, "" if ok else "\n" + output)
        bad += not ok
print(f"{len(jobs)} examples run, {bad} problems")
sys.exit(bool(bad or not jobs))
