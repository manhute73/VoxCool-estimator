import { historyEnabled, readJson, saveCalculation, reserve, json, failure } from '../history/store.js';
export async function POST(request) {
  if(!historyEnabled())return json(200,'history_disabled');
  try{
    const history=await readJson(request);
    await reserve(request,'calculation',120);
    const row=await saveCalculation(history);
    return json(200,'saved',{id:row.id});
  }catch(error){return failure(error);}
}
