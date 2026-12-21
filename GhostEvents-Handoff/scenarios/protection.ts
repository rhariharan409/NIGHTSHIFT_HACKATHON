import {join} from 'node:path'
import {input,id,type Finding} from './common.js'
import {runSuite} from './engine/runner.js'
import {protectionPolicy} from './protectionPolicy.js'
const mutation={id:'M01',file:'orders.js',category:'boundary',behaviour:'free shipping excluded at threshold',search:'subtotal >= FREE_SHIPPING_THRESHOLD',replace:'subtotal > FREE_SHIPPING_THRESHOLD'}
export function inspectProtection(live=false,path?:string){
 const root=input('protection',live,path)
 function check(name:string){
  const suite=join(root,name+'.test.js')
  const good=runSuite(root,'app',suite)
  if(good.crashed||!good.executed||good.failed.length)throw Error(name+' needs a passing, nonempty suite')
  const bad=runSuite(root,'app',suite,mutation)
  if(bad.crashed||!bad.mutationValid||bad.executed!==good.executed||bad.failed.some(x=>!good.passed.includes(x)))throw Error('Invalid mutation run '+name)
  return {name,passed:good.executed,skipped:good.skipped,mutantFailures:bad.failed,survived:!bad.failed.length}
 }
 const baseline=check('baseline')
 if(baseline.survived)throw Error('No baseline protection established')
 const candidates=(live||path?['candidate']:['removed','weakened','incorrect','skipped','clean']).map(check)
 const findings=candidates.flatMap(c=>protectionPolicy('protection-'+c.name+'-'+id(c),true,[mutation.id],c.survived?[mutation.id]:[]).map(f=>({...f,evidence:c.name+' / '+mutation.behaviour+' / '+f.evidence})))
 return {baseline,candidates,findings}
}
export function protection(live=false,path?:string):Finding[]{return inspectProtection(live,path).findings}
