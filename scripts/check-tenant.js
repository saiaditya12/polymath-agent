// Read-only, signed-out redirect comparison. Never sends credentials or Groq requests.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {openBrowser} from '../src/browser.js';
import {ORIGIN,COURSE} from '../src/config.js';
const root=await fs.mkdtemp(path.join(os.tmpdir(),'polymath-tenant-'));
const reports=[];
for(const [label,profile,entry] of [
  ['fresh-persistent', 'root', ORIGIN+'/courses'],
  ['reopened-persistent','root',ORIGIN+'/courses'],
  ['previous-deep-link','deep',COURSE],
]){
  const {context,page}=await openBrowser({profile:path.join(root,profile)});
  const navigations=[];
  page.on('framenavigated',frame=>{if(frame===page.mainFrame()){const u=new URL(frame.url());navigations.push(u.origin+u.pathname);}});
  try{
    await page.goto(entry,{waitUntil:'domcontentloaded'});
    await page.locator('input[type=password]').waitFor({timeout:30000});
    const u=new URL(page.url());
    reports.push({label,entry,final:u.origin+u.pathname,navigations,loginVisible:true,tenantPreserved:u.origin===ORIGIN});
  }catch(error){reports.push({label,error:error.name,final:new URL(page.url()).origin+new URL(page.url()).pathname});}
  finally{await context.close();}
}
console.log(JSON.stringify({checkedUtc:new Date().toISOString(),reports},null,2));
