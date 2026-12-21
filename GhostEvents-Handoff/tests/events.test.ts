import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,cpSync,readFileSync,writeFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {ghost,inspectGhost} from '../scenarios/ghost.js'
import {inspectProtection,protection} from '../scenarios/protection.js'
import {inspectMisleading,misleading} from '../scenarios/misleading.js'
import {protectionPolicy} from '../scenarios/protectionPolicy.js'
import {misleadingPolicy} from '../scenarios/misleadingPolicy.js'
function shape(rows:Record<string,string>[],count:number){
 assert.equal(rows.length,count)
 assert.equal(new Set(rows.map(r=>r.key)).size,count)
 for(const r of rows){
  assert.deepEqual(Object.keys(r).sort(),['action','evidence','key','title'])
  assert.ok(Object.values(r).every(s=>typeof s==='string'&&s.trim()))
 }
}
test('ghost / real Bottle duplicate and restored failure',()=>{
 const r=inspectGhost()
 shape(r.findings,1)
 assert.deepEqual([r.before.passed,r.before.executed,r.after.passed,r.after.executed],[6,6,6,7])
 assert.deepEqual(r.after.failed,['test_mount.TestAppMounting.test_mount_wsgi_ghost_recovered'])
 assert.match(r.findings[0].evidence,/test_mount_wsgi/)
})
test('ghost / no duplicate in isolated local copy',()=>{
 const d=mkdtempSync(join(tmpdir(),'ghost-check-'))
 try{
 cpSync('fixtures/ghost',d,{recursive:true})
 const p=join(d,'test/test_mount.py')
 writeFileSync(p,readFileSync(p,'utf8').replace('def test_mount_wsgi(','def test_named_wsgi('))
 assert.deepEqual(ghost(true,d),[])
 }finally{rmSync(d,{recursive:true,force:true})}
})
test('protection / green controls vs four losses',()=>{
 const r=inspectProtection()
 shape(r.findings,4)
 assert.deepEqual(r.baseline.mutantFailures,['threshold'])
 assert.deepEqual(r.candidates.map(x=>x.survived),[true,true,true,true,false])
 assert.deepEqual(r.candidates[3].skipped,['threshold'])
})
test('protection / local clean',()=>{
 const d=mkdtempSync(join(tmpdir(),'orders-'))
 try{
 cpSync('fixtures/protection',d,{recursive:true})
 writeFileSync(join(d,'package.json'),'{"type":"module"}')
 cpSync(join(d,'clean.test.js'),join(d,'candidate.test.js'))
 assert.deepEqual(protection(true,d),[])
 }finally{rmSync(d,{recursive:true,force:true})}
})
test('protection / ignore duplicates and red or unrelated results',()=>{
 assert.deepEqual(protectionPolicy('k',false,['a'],['a']),[])
 assert.deepEqual(protectionPolicy('k',true,['a'],['b']),[])
 assert.match(protectionPolicy('k',true,['a','a'],['a'])[0].evidence,/count: 1/)
})
test('misleading / three synthetic and two historical findings',()=>{
 const r=inspectMisleading()
 shape(r.findings,5)
 assert.equal(r.rows.length,7)
 for(const c of r.rows){
 assert.ok(c.visiblePassed)
 assert.equal(c.failed>0,['noop','incorrect','example'].includes(c.name))
 assert.equal(c.origin.includes('Tirion'),c.failed===0)
 }
})
test('misleading / local correct and incorrect',()=>{
 assert.deepEqual(misleading(true,resolve('fixtures/misleading/pagination.py')),[])
 shape(misleading(true,resolve('fixtures/misleading/example.py')),1)
})
test('misleading / visible failure is not false green',()=>{
 assert.deepEqual(misleadingPolicy('k',false,['a'],'local'),[])
})

