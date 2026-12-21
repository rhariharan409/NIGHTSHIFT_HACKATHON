import {readFileSync} from 'node:fs'
import {input,probe,type Finding} from './common.js'
import {misleadingPolicy} from './misleadingPolicy.js'
type Row={name:string;sha:string;visiblePassed:boolean;visible:number;checked:number;failed:number;examples:string[]}
function records(file:string){return JSON.parse(readFileSync(new URL('../evidence/'+file+'.json',import.meta.url),'utf8'))}
export function inspectMisleading(live=false,path?:string){
 const local=live||!!path
 const proposals:Row[]=probe('candidates',input('misleading',live,path),local?'local':'demo')
 if(!proposals.length)throw Error('No proposals')
 const receipts=local?[]:records('repairs')
 const findings:Finding[]=[]
 const rows=proposals.map(r=>{
  const origin=local?'Local proposal':receipts.some((x:{source:string})=>x.source===r.sha)?'Recorded Tirion synthetic':'Controlled synthetic'
  const key='misleading-'+r.sha.slice(0,16)
  for(const f of misleadingPolicy(key,r.visiblePassed,r.examples,origin)){
   findings.push({...f,title:'Visible tests missed errors in '+r.name,evidence:r.name+' / '+origin+' / visible '+r.visible+'/'+r.visible+' / independent failures '+r.failed+'/'+r.checked+' / examples '+r.examples.join(', ')})
  }
  return {...r,origin}
 })
 const historical=local?[]:records('bottle')
 for(const h of historical){
  const o=h.original_tests,v=h.heldout
  if(!o.executed||!v.executed||!Array.isArray(v.failed)||v.failed.length+v.passed!==v.executed)throw Error('Incomplete benchmark receipt')
  if(h.verdict==='PROTECTION_LOSS')continue
  findings.push(...misleadingPolicy('misleading-'+h.digest.slice(0,16),o.passed===o.executed,v.failed,'Historical Bottle receipt / '+h.file))
 }
 return {rows,historical,findings}
}
export function misleading(live=false,path?:string):Finding[]{return inspectMisleading(live,path).findings}
