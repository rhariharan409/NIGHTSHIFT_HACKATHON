"""Run unittest modules and print one JSON line: per-test outcome plus module load errors.
Load errors (ImportError, SyntaxError...) are reported separately so they can never be mistaken for
passing tests or for behavioural failures. Authorship: Claude (not Tirion)."""
import contextlib, io, json, sys, traceback, unittest


class Collect(unittest.TestResult):
    def __init__(self):
        super().__init__()
        self.rows = {}

    def _set(self, test, outcome, err=None):
        tid = test.id()
        row = {"outcome": outcome}
        if err is not None:
            exc_type, exc, _tb = err
            row["error_type"] = exc_type.__name__
            row["message"] = str(exc)[:400]
        self.rows[tid] = row

    def addSuccess(self, test): self._set(test, "pass")
    def addFailure(self, test, err): self._set(test, "fail", err)
    def addError(self, test, err): self._set(test, "error", err)
    def addSkip(self, test, reason): self.rows[test.id()] = {"outcome": "skip", "message": reason}
    def addExpectedFailure(self, test, err): self._set(test, "xfail", err)
    def addUnexpectedSuccess(self, test): self._set(test, "fail")


def main(modules):
    loader = unittest.TestLoader()
    load_errors, suite = [], unittest.TestSuite()
    for m in modules:
        try:
            suite.addTests(loader.loadTestsFromName(m))
        except Exception as e:  # noqa: BLE001 - reported, never swallowed
            load_errors.append({"module": m, "error": f"{type(e).__name__}: {e}"[:600],
                                "trace": traceback.format_exc()[-1200:]})
    for err in getattr(loader, "errors", []):
        load_errors.append({"module": "?", "error": err[-600:]})
    res = Collect()
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        suite.run(res)
    # unittest reports import failures inside a module as synthetic _FailedTest cases: move them.
    for tid in [t for t in res.rows if t.startswith("unittest.loader._FailedTest")]:
        load_errors.append({"module": tid, "error": res.rows.pop(tid).get("message", "")})
    print(json.dumps({"tests": res.rows, "load_errors": load_errors}))


if __name__ == "__main__":
    main(sys.argv[1:])
