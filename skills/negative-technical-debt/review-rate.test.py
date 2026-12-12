import contextlib
import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

SCRIPT = Path(__file__).with_name("review-rate.py")
REPORT = runpy.run_path(str(SCRIPT))
PR = "https://github.com/example/project/pull/1"
NOW = "2026-01-02T00:00:00Z"
RUN = "00000000-0000-0000-0000-000000000001"


class ReviewRateTest(unittest.TestCase):
    def test_daily_costs_findings_escapes_and_gate_only_day(self):
        source = "a" * 64
        rows = []

        def event(second, kind, **data):
            rows.append((datetime(2026, 1, 2, 0, 0, second, tzinfo=timezone.utc), dict(event=kind, **data)))

        def span(number, at, until, stage, start, end, **target):
            span_id = f"00000000-0000-0000-0000-{number:012d}"
            event(at, "stage", span=span_id, stage=stage, model="codex/model", counter={"source": source, "tokens": start}, **target)
            if until is not None:
                event(until, "stage", end=span_id, counter={"source": source, "tokens": end})

        span(10, 0, 1, "plan", 40, 40, run=RUN)
        span(11, 2, 5, "build", 40, 56, run=RUN)
        span(12, 6, None, "build", 56, None, run=RUN)
        event(7, "link", run=RUN, pr=PR.upper() + "/", size="medium", risk="normal")
        event(8, "link", run=RUN, pr=PR, size="medium", risk="normal")
        span(13, 9, 11, "review", None, 60, pr=PR)
        span(14, 9, 12, "wait", 56, 60, pr=PR)
        span(15, 16, 20, "fix", 200, 220, pr=PR)
        span(16, 17, 18, "fix", 203, 206, pr=PR)
        event(20, "gate", repo="Example/Other", gate="types", code=1, tree="dirty")
        rows.append(rows[-1])
        event(21, "gate", repo="Example/Other", gate="types", code=2, tree="dirty")
        event(22, "gate", repo="Example/Other", gate="types", code=0, tree="dirty")
        event(23, "gate", repo="Example/Other", gate="/private/path", code=1)
        event(24, "stage", run=[], span=[], stage="build")
        verdict = """## Debt verdict
Risk: strict (coverage)
Reviewed-by: provider/reviewer
Compound: F1 [exact]: check cmd; F2 [none]: none
Fixes after review: abcdef2 [F2]
Findings: [{"id":"F1","category":"bug","disposition":"fixed-by-reviewer"},{"id":"F2","category":"coverage","disposition":"fix-now"},{"id":"F3","category":"debt","disposition":"track"},{"id":"F4","category":"invariant","disposition":"fix-now"},{"id":"F4","category":"invariant","disposition":"fix-now"}]
## Escaped bugs
Escapes: [{"evidence":"https://github.com/example/project/issues/4","introducedBy":"https://github.com/EXAMPLE/PROJECT/pull/6","missedControl":"gate"},{"evidence":"https://github.com/example/project/issues/5","introducedBy":null,"missedControl":"unknown"}]
"""
        merged = [
            {"url": PR, "mergedAt": NOW, "body": verdict, "additions": 2, "deletions": 0},
            {"url": PR[:-1] + "2", "mergedAt": NOW, "body": "## Debt verdict\nTrack: default\nFixes after review: abcdef1\nTracked issues: #5", "additions": 1, "deletions": 1},
        ]
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            REPORT["report"](rows, merged + merged, date(2026, 1, 2), skipped=1)
        result = output.getvalue()
        for line in (
            "unreadable rows 1", "example/other  2026-01-02  gate failures 2 recorded",
            "normal | 1 PRs | findings coverage 0/1", "1 fix commits across 1 PRs, 1 debt issues",
            "strict | 1 PRs | findings coverage 1/1 | escaped bugs documented 2",
            "bug / fixed-by-reviewer / gateability exact | 1", "coverage / fixed-by-builder / gateability none | 1",
            "debt / track / gateability n/a | 1", "invariant / fix-now / gateability unknown | 1",
            "plan 1s (1/1) | tokens 0 (1/1)", "build 3s (1/2 partial) | tokens 16 (1/2 partial)",
            "review 2s (1/1) | tokens missing (0/1)", "wait 3s (1/1)", "fix 5s (2/2) | tokens missing (0/2)",
            "introducing PR https://github.com/example/project/pull/6 | missed control gate",
            "introducing PR unknown | missed control unknown",
        ):
            self.assertIn(line, result)
        self.assertNotIn("/private/path", result)

    def test_local_cli_uses_only_the_owner_file_and_keeps_bad_rows_out(self):
        with tempfile.TemporaryDirectory() as home:
            path = Path(home) / ".agents/work-on-code-runs.jsonl"
            path.parent.mkdir()
            log = [
                {"at": NOW, "event": "pr", "pr": PR, "model": "private\nvalue", "risk": "strict"},
                {"at": NOW, "event": "pr", "pr": "file:///private/path"},
                {"at": "bad date", "event": "gate"},
                [],
            ]
            path.write_text("\n".join(map(json.dumps, log)) + "\n{broken")
            environment = {**os.environ, "HOME": home, "PATH": ""}
            result = subprocess.run([sys.executable, "-I", str(SCRIPT), "1000", "", "project", "--local"],
                                    env=environment, text=True, capture_output=True, check=True)
            self.assertIn("unreadable rows 3", result.stdout)
            self.assertIn(PR, result.stdout)
            self.assertIn("builder unknown", result.stdout)
            self.assertNotIn("private", result.stdout)
            self.assertEqual(result.stderr, "")

    def test_empty_findings_is_measured_and_missing_metadata_is_unknown(self):
        findings = REPORT["findings"]
        self.assertEqual(findings("Findings: []"), [])
        self.assertIsNone(findings("Fixes after review: abcdef1"))
        self.assertIsNone(findings('Findings: [{"id":"F1","category":"bug","disposition":"invalid"}]'))


    def test_verdict_headings_preserve_current_and_legacy_fields(self):
        prefix = "## Summary\nRisk: strict\n## Debt verdict\n## Fix now\nNone.\n## Track as debt issue\nNone.\n"
        suffix = '## Escaped bugs\nFindings: [{"id":"F1","category":"bug","disposition":"fix-now"}]\n'
        for fields, coverage in [
            ("```\nRisk: normal\nFindings: []\nVerdict: debt reduced\n```\n", "1/1"),
            ("Track: default\nFixes after review: abcdef1\nTracked issues: #5\nVerdict: debt reduced\n", "0/1"),
        ]:
            for newline in ("\n", "\r\n"):
                with self.subTest(coverage=coverage, newline=newline):
                    body = (prefix + fields + suffix).replace("\n", newline)
                    pr = {"url": PR, "mergedAt": NOW, "body": body, "additions": 1, "deletions": 0}
                    output = io.StringIO()
                    with contextlib.redirect_stdout(output):
                        REPORT["report"]([], [pr], date(2026, 1, 2))
                    result = output.getvalue()
                    self.assertIn(f"normal | 1 PRs | findings coverage {coverage}", result)
                    if coverage == "0/1":
                        self.assertIn("1 fix commits across 1 PRs, 1 debt issues", result)
                    self.assertNotIn("bug / fix-now", result)


if __name__ == "__main__":
    unittest.main()
