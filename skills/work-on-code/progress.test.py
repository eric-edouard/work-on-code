import io
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from progress import bar, milestones, reconcile


class ProgressTest(unittest.TestCase):
    def test_milestones(self):
        with tempfile.TemporaryDirectory() as root:
            plan = Path(root) / "plan.md"
            plan.write_text("# Goal\n- [x] unrelated\n", encoding="utf-8")
            self.assertEqual(milestones(plan), "?")
            plan.write_text(
                "## Milestones\n- [X] D01\n  - [ ] nested\n* [ ] D02\n"
                "```md\n- [x] example\n```\n## Outcome\n- [x] ignored\n",
                encoding="utf-8",
            )
            self.assertEqual(milestones(plan), "1/2")

    def test_reconcile(self):
        with tempfile.TemporaryDirectory() as root:
            plan = Path(root) / "plan.md"
            plan.write_text("## Milestones\n- [x] M1 A · D01\n- [ ] M2 B · D01\n", encoding="utf-8")
            self.assertEqual(reconcile(plan), "- [x] M1 A\n- [ ] M2 B")
            a = {"step": "M1 A", "status": "completed"}
            b = {"text": "M2 B", "status": "running"}
            def check(items):
                return reconcile(plan, io.StringIO(json.dumps(items)))
            self.assertEqual(check([a, b]), "Milestones match")
            for stale in ([b, a], [a], [], [a, a], [a, dict(b, status="completed")],
                          [a, dict(b, status="unexpected")], [a, dict(b, text="Renamed")]):
                with self.assertRaises(ValueError):
                    check(stale)
            plan.write_text("## Milestones\n- [ ] M1 A\n- [ ] M2 B\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                check([a, b])
            plan.write_text("## Milestones\n- [ ] A · D01\n- [ ] A · D02\n", encoding="utf-8")
            with self.assertRaises(ValueError):
                reconcile(plan)

    def test_provider_cli(self):
        with tempfile.TemporaryDirectory() as root:
            path = Path(root) / "plan.md"
            path.write_text("## Milestones\n- [x] M1 A · D01\n- [ ] M2 B\n", encoding="utf-8")
            cli = [sys.executable, str(Path(__file__).with_name("progress.py")), "--plan", str(path), "--check"]
            def code(rows, *flags):
                return subprocess.run([*cli, *flags], input=json.dumps(rows),
                                      text=True, capture_output=True).returncode
            a = {"subject": "M1 A", "status": "completed", "id": "7"}
            b = {"subject": "M2 B", "status": "in_progress", "id": "5"}
            self.assertEqual(code([b, a]), 1)
            self.assertEqual(code([b, a], "--unordered"), 0)
            self.assertEqual(code([a, a], "--unordered"), 1)
            self.assertEqual(code([a, {"content": "M2 B", "status": "pending"}]), 0)
            self.assertEqual(code([a, {}]), 2)
            self.assertEqual(code([dict(a, status="paused")]), 3)

    def test_no_false_completion(self):
        self.assertEqual(bar("~99%", 5), "🟩🟩🟩🟩⬜ ~99%")
        self.assertEqual(bar("1/1", 5), "🟩🟩🟩🟩🟩 1/1")
        for invalid in ("~100%", "75%", "2/1", "0/0", "-1/2"):
            with self.assertRaises(ValueError):
                bar(invalid, 5)

    def test_checkpoint(self):
        cli = [sys.executable, str(Path(__file__).with_name("progress.py")), "--next", "Merge"]
        agent = "[Builder](t3-thread://v2/example/task%3A1)"
        pr = "[#2](https://example.org/2)"
        result = subprocess.run(
            [*cli, "--overall", "3/5", "--wave", "Wave 2", "--done", "Storage"],
            input=f"{agent}|1/2|Review {pr}\nMobile|?|Waiting on A | B\n",
            text=True, capture_output=True, check=True,
        )
        self.assertEqual(result.stdout,
            "**🟩🟩🟩🟩🟩🟩⬜⬜⬜⬜ 3/5** overall · Wave 2\n\n✅ Storage\n\n"
            "| Work | Progress | Status |\n|---|---|---|\n"
            f"| {agent} | 🟩🟩⬜⬜⬜ 1/2 | Review {pr} |\n"
            "| Mobile | Unknown | Waiting on A \\| B |\n\n**Next** Merge\n")
        solo = subprocess.run(cli, input="", text=True, capture_output=True, check=True)
        self.assertNotIn("|", solo.stdout)
        bad = subprocess.run(cli, input="invalid", text=True, capture_output=True)
        self.assertNotEqual(bad.returncode, 0)
        self.assertEqual(bad.stdout, "")


if __name__ == "__main__":
    unittest.main()
