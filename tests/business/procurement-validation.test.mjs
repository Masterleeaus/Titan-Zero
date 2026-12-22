import test from 'node:test';
import assert from 'node:assert/strict';
import {quantity,quantityText,cleanText,cents,page,dateOnly,stamp,requireIds} from '../../server/modules/business/procurement/validation.mjs';
test('fixed-scale quantities are exact and reject floats, exponent, overflow and negatives',()=>{
 for(const [v,n] of [['0',0],['0.001',1],['2.025',2025],['999999999.999',999999999999]]){assert.equal(quantity(v),n);assert.equal(quantity(quantityText(n)),n);}
 for(const v of [-1,1.2,'-1','1e3','01','0.0001','1000000000','NaN',''])assert.throws(()=>quantity(v),TypeError);
 assert.throws(()=>quantity('0',true),TypeError);
 assert.throws(()=>quantityText(1000000000000),TypeError);
});
test('bounded pagination, IDs, amount, text and calendar dates',()=>{
 assert.deepEqual(page({search:' clean ',limit:1,offset:100000}),{search:'clean',limit:1,offset:100000});
 for(const v of [{offset:-1},{limit:101},{limit:0},{search:'x'.repeat(101)}])assert.throws(()=>page(v),TypeError);
 assert.throws(()=>requireIds('foreign'),TypeError);
 assert.throws(()=>cents(2147483648),TypeError);
 assert.throws(()=>cents(1.2),TypeError);
 assert.equal(cleanText(' Cloth ',20),'Cloth');assert.equal(cleanText('',20,true),null);
 assert.throws(()=>cleanText('a\nb',20),TypeError);
 assert.equal(dateOnly('2028-02-29'),'2028-02-29');
 assert.throws(()=>dateOnly('2026-02-29'),TypeError);
 assert.equal(stamp('2026-12-19 07:00:00.123456+00'),'2026-12-19 07:00:00.123456+00');
 assert.throws(()=>stamp('not a timestamp'),TypeError);
});
