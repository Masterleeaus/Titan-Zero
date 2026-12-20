import test from 'node:test';import assert from 'node:assert/strict';
import {csvField,reportCsv} from '../../client/src/lib/business-reporting-csv.ts';
test('CSV quoting and formula defense without converting negative numeric amounts',()=>{assert.equal(csvField('a,"b"'),'"a,""b"""');assert.equal(csvField('=1+1'),'"\'=1+1"');assert.equal(csvField('  +SUM(A1)'),'"\'  +SUM(A1)"');assert.equal(csvField(-123),'"-123"');assert.equal(csvField(null),'');assert.equal(reportCsv(['x'],[[null]]),'"x"\r\n\r\n');assert.throws(()=>reportCsv(['x'],[[1,2]]));});
