import sys, pathlib, tempfile, shutil, json
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
from ghost_probe import run_unit, restore_shadowed, summarise, SHIM
source=pathlib.Path(sys.argv[1]).resolve(strict=True)
with tempfile.TemporaryDirectory() as temp:
 root=pathlib.Path(temp)
 tests=root/'test'
 tests.mkdir()
 for name in ['bottle.py','test/tools.py','test/test_mount.py']:
  shutil.copyfile(source/name,root/name)
 def measure():
  result=summarise(run_unit(root,['test_mount'],sys.executable,tests,list(map(str,[root,SHIM,tests]))))
  if result['empty'] or result['load_errors'] or not result['executed']:raise RuntimeError(result)
  return result
 before=measure()
 recovered=restore_shadowed(tests/'test_mount.py')
 after=measure()
 print(json.dumps(dict(before=before,after=after,hidden=[r['test'] for r in recovered])))
