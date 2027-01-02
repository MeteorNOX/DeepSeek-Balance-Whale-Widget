import assert from 'node:assert/strict'
import {test,run} from './harness.mjs'
import {networkClock} from '../lib/network-clock.mjs'

function setup(error=365000) {
  let time=Date.parse('2026-12-28T00:55:00.500Z'), elapsed=0, calls=0
  function response(age=0) {
    return {status:401, headers:new Headers({date:new Date(time).toUTCString(),age:String(age)})}
  }
  const c=networkClock({wall:()=>time+error,mono:()=>elapsed,request:async(url,opts)=>{
    calls++
    assert.equal(url,'https://api.deepseek.com/')
    assert.equal(opts.method,'HEAD')
    assert.equal(opts.headers,undefined)
    assert.equal(opts.credentials,'omit')
    return response()
  }})
  return {c,response,advance(ms){time+=ms;elapsed+=ms},jump(ms){error+=ms},calls:()=>calls}
}

test('默认复用余额响应，不额外联网，快慢 365 秒均经两次确认后校准',async()=>{
  for(const skew of [365000,-365000]) {
    const {c,response,advance,calls}=setup(skew)
    assert.equal(await c.check(),false)
    assert.equal(c.accept(response(),c.begin()),false)
    assert.equal(c.status().confirming,true)
    advance(60000)
    assert.equal(c.accept(response(),c.begin()),true)
    assert.equal(c.status().offset,-skew)
    assert.equal(c.status().source,'balance')
    c.configure({networkClock:false,clockProbe:true})
    assert.equal(await c.check(true),false)
    assert.equal(c.status().offset,0)
    assert.equal(calls(),0)
  }
})

test('拒绝缓存、慢响应及跨改钟样本，休眠跳变后回退，手动查询合并并限频',async()=>{
  const {c,response,advance,jump,calls}=setup(0)
  assert.equal(c.accept(response(80),c.begin()),false)
  const slow=c.begin()
  advance(3000)
  assert.equal(c.accept(response(),slow),false)
  const moved=c.begin()
  jump(8000)
  assert.equal(c.accept(response(),moved),false)
  assert.deepEqual(await Promise.all([c.check(true),c.check(true)]),[true,true])
  assert.equal(calls(),2)
  assert.equal(await c.check(true),false)
  jump(70000)
  assert.equal(c.status().source,'local')
  assert.equal(calls(),2)
})

test('独立校时需开启，六小时内无重复探测，失败保留仍有效的时间',async()=>{
  const {c,calls,advance}=setup(0)
  c.configure({clockProbe:true})
  assert.equal(await c.check(),true)
  advance(21599000)
  assert.equal(await c.check(),false)
  advance(1000)
  assert.equal(await c.check(),true)
  assert.equal(calls(),2)
  const offline=networkClock({request:async()=>{throw Error('offline')}})
  assert.equal(offline.accept({headers:new Headers({date:new Date().toUTCString()})},offline.begin()),true)
  assert.equal(await offline.check(true),false)
  assert.equal(offline.status().source,'balance')
})

await run({name:'network-clock'})
