import ast,sys,json,hashlib
from pathlib import Path
root=Path(sys.argv[1])
demo=sys.argv[2]=='demo'
def evaluate(p):
 data=p.read_bytes()
 if len(data)>500:raise ValueError('Expected a single small return expression')
 tree=ast.parse(data)
 fn,=tree.body
 ret,=fn.body
 pages=fn.name=='pages'
 if not isinstance(fn,ast.FunctionDef) or fn.decorator_list or fn.returns or not isinstance(ret,ast.Return) or ast.unparse(fn.args)!=('items, size' if pages else 'xs') or (not pages and (not demo or fn.name!='solve')):raise ValueError(p.name)
 expr=ast.Expression(ret.value)
 for n in ast.walk(expr):
  if type(n) not in (ast.Expression,ast.Load,ast.BinOp,ast.Name,ast.Constant,ast.FloorDiv,ast.Add,ast.Sub,ast.Mod,ast.IfExp,ast.Compare,ast.BoolOp,ast.And,ast.Eq,ast.Gt,ast.GtE,ast.Subscript,ast.Call):raise ValueError(type(n))
  if isinstance(n,ast.Name) and n.id not in ('items','size','xs','sum'):raise ValueError(n.id)
  if isinstance(n,ast.Call) and ast.unparse(n)!='sum(xs)':raise ValueError('call')
  if isinstance(n,ast.Constant) and n.value is not None and type(n.value)!=int:raise ValueError('literal')
 code=compile(expr,'proposal','eval')
 def matches(args,want):
  try:
   got=eval(code,{'__builtins__':{},'sum':sum},dict(zip(['items','size'] if pages else ['xs'],args)))
   return type(got)==type(want) and got==want
  except (ArithmeticError,TypeError,IndexError,NameError):return False
 if pages:
  visible=[((0,5),0),((12,4),3),((7,1),7)]
  cases=[((21,10),3)]
  for n,s in [(n,s) for s in range(1,65) for n in range(257)]+[(2**100*k+t,k) for k in (2,7,91) for t in (-1,0,1)]:
   q,r=divmod(n,s)
   cases.append(((n,s),q+bool(r)))
 else:
  pairs={'empty':[([1],1),([],None),([0],0),([False],False),([None,3],None),([2,1],2)],
  'boundary':[(20,True),(9,False),(10,True),(11,True),(-1,False),(0,False)],
  'aggregate':[([2],2),([],0),([0],0),([2,2],4),([-3],-3),([-1,4],3)]}[p.stem]
  visible,cases=[((x,),y) for x,y in pairs[:1]],[((x,),y) for x,y in pairs[1:]]
 bad=[str(x) for x,y in cases if not matches(x,y)]
 return dict(name=p.stem,sha=hashlib.sha256(data).hexdigest(),visible=len(visible),visiblePassed=all(matches(*v) for v in visible),checked=len(cases),failed=len(bad),examples=bad[:4])
print(json.dumps([evaluate(p) for p in (sorted(root.glob('*.py')) if demo else [root])]))
