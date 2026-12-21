import {inspectGhost} from './scenarios/ghost.js'
import {inspectProtection} from './scenarios/protection.js'
import {inspectMisleading} from './scenarios/misleading.js'
const jobs={ghost:inspectGhost,protection:inspectProtection,misleading:inspectMisleading}
const [name,path]=process.argv.slice(2)
if(name&&!Object.hasOwn(jobs,name))throw Error('Unknown source')
for(const [key,run] of Object.entries(jobs)){
 if(!name||name===key) console.log(JSON.stringify({source:key,...run(!!path,path)}))
}
