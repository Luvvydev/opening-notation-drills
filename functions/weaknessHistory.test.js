const {test} = require('node:test');
const assert = require('node:assert/strict');
const {normalizeAccount,mergeHistory,createWeaknessHandler} = require('./weaknessHistory');
const game = (id, playedAt, extra={}) => ({id,playedAt,speed:'rapid',rated:true,hanging:false,...extra});
const account = (games, trainedAt=null) => normalizeAccount({source:'chesscom',username:'Example',games,trainedAt});
test('deduplicates and preserves known metrics and earliest practice date',()=>{
 const merged=mergeHistory(account([game('a',10,{fork:true})],20),account([game('a',10),game('b',30)],25));
 assert.equal(merged.games.length,2); assert.equal(merged.games[1].fork,true); assert.equal(merged.trainedAt,20);
});
test('retains 100 games on either side of practice',()=>{
 const a=account(Array.from({length:200},(_,i)=>game(String(i),i+1)),101);
 const b=account([game('new',201)],101);
 assert.equal(mergeHistory(a,b).games.length,200);
});
test('rejects invalid data and strips unknown fields',()=>{
 assert.throws(()=>account([game('a',0)])); assert.equal(account([game('a',1,{secret:'x'})]).games[0].secret,undefined);
});
test('requires authentication before database access',async()=>{
 const handler=createWeaknessHandler({db:null,HttpsError:Error}); await assert.rejects(handler({action:'load'},{}),/unauthenticated/);
});
