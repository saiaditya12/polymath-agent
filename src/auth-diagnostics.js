import {ORIGIN,LOGIN_ENTRY} from './config.js';
export function safeLocation(value) {
  try{const u=new URL(value);return u.origin+u.pathname;}catch{return 'unavailable';}
}
// Deliberately excludes query strings, headers, cookies, request/response bodies,
// storage, form values, credentials and account identifiers.
export function observeLogin(page) {
  const report={startedUtc:new Date().toISOString(),entry:LOGIN_ENTRY,expectedOrigin:ORIGIN,navigations:[],responses:[],organizationError:false};
  const navigation=frame=>{if(frame===page.mainFrame()&&report.navigations.length<30)report.navigations.push(safeLocation(frame.url()));};
  const response=r=>{
    const u=new URL(r.url());
    if(report.responses.length<60 && (r.request().isNavigationRequest()||/\/(?:login|auth|session|organi[sz]ation|tenant)(?:\/|$)/i.test(u.pathname)))
      report.responses.push({url:safeLocation(r.url()),method:r.request().method(),status:r.status()});
  };
  page.on('framenavigated',navigation);page.on('response',response);
  return {report,async check(){
    if(page.isClosed())return;
    if(await page.getByText(/you are trying to login to other organi[sz]ation/i).first().isVisible().catch(()=>false))report.organizationError=true;
  },close(){page.off('framenavigated',navigation);page.off('response',response);report.finishedUtc=new Date().toISOString();}};
}
