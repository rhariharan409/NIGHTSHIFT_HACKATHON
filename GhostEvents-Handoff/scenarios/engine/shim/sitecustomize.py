"""COMPATIBILITY SHIM ONLY - not a production repair.
Lets 2013-2015 Bottle revisions import on Python 3.11/3.12 by restoring names that the standard library
removed. It changes no Bottle source and no Bottle behaviour that the probes measure.
Loaded only through PYTHONPATH by ghost_probe.py for historical replays."""
import collections, collections.abc, inspect, re, sys, types

for _n in ("MutableMapping", "Mapping", "Callable", "Iterable", "Sequence"):
    if not hasattr(collections, _n):
        setattr(collections, _n, getattr(collections.abc, _n))

if not hasattr(inspect, "getargspec"):          # removed in 3.11
    def getargspec(f):
        s = inspect.getfullargspec(f)
        return s.args, s.varargs, s.varkw, s.defaults
    inspect.getargspec = getargspec

if "imp" not in sys.modules:                     # removed in 3.12; Bottle only uses imp.new_module
    try:
        import imp  # noqa: F401
    except ImportError:
        imp = types.ModuleType("imp")
        imp.new_module = types.ModuleType
        sys.modules["imp"] = imp

# Python 3.11+ rejects global inline flags such as (?mx) that are not at the start of a pattern.
# Older Pythons applied them globally with a warning; hoist them to the front to keep that meaning.
_orig_compile = re._compile
_flag_re = re.compile(r"\(\?([aiLmsux]+)\)")
def _compile(pattern, flags):
    if isinstance(pattern, str) and "(?" in pattern:
        found = _flag_re.findall(pattern)
        if found and not pattern.startswith("(?" + found[0] + ")"):
            pattern = "(?" + "".join(sorted(set("".join(found)))) + ")" + _flag_re.sub("", pattern)
    return _orig_compile(pattern, flags)
re._compile = _compile
