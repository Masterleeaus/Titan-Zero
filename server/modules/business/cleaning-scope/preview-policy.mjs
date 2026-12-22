import {ids,choice,tiers,frequencies,integer,array} from './validation.mjs';
import {validateTemplate} from './template-policy.mjs';
import {taskSet} from './task-policy.mjs';
import {materialPlan} from './material-policy.mjs';
import {previewMoney} from './preview-money.mjs';
import {BusinessHttpError} from '../business-http.mjs';
export function buildScopePreview(companyId,service,revision,input){
 ids(companyId,service.id,revision.id,revision.templateId);
 if(service.companyId!==companyId||revision.companyId!==companyId||revision.serviceId!==service.id)throw Error('Scope mismatch');
 if(revision.serviceVersion!==service.version||revision.version!==input.version||!service.active)throw new BusinessHttpError(409,'Service or template changed; review and publish a current revision');
 const config=validateTemplate(revision.config);if(!config.active)throw new BusinessHttpError(409,'Template inactive');
 const tier=choice(input.tier,tiers),frequency=choice(input.frequency,frequencies);integer(input.version,1,2147483647);
 const extras=array(input.extras,0,50);ids(...extras);const selected=taskSet(config.tasks,tier,extras);
 return {companyId,serviceId:service.id,serviceVersion:service.version,templateId:revision.templateId,revisionId:revision.id,version:revision.version,tier,frequency,selectedTasks:selected,materials:materialPlan(config.materials,selected),assumptions:config.assumptions,exclusions:config.exclusions,price:previewMoney(companyId,service,selected,config.frequencyDiscountBps[frequency],config.minimumCents),planningOnly:true,quoteCreated:false,taxVerified:false};
}
