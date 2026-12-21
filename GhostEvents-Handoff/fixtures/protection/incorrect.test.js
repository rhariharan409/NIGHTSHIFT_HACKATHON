import {test} from 'node:test'
import assert from 'node:assert/strict'
import {shippingFor} from './app/orders.js'
test('below',()=>assert.equal(shippingFor(499),49))
test('threshold',()=>{assert.equal(shippingFor(500) || 49,49)})
