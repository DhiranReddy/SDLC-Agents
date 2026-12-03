export const browserScript = String.raw`
const {chromium}=require(process.argv[3]||'/workspace/tools/playwright');
const axePath=process.argv[4]||'/workspace/tools/axe.min.js';
const input=JSON.parse(process.argv[2]);
const origin='http://127.0.0.1:'+input.port;
(async()=>{
 const browser=await chromium.launch({headless:true,args:['--no-sandbox','--disable-dev-shm-usage']});
 const report={path:input.path,origin:'isolated preview loopback',viewports:[],screenshots:[]};
 try {
  for(const viewport of [{name:'desktop',width:1280,height:800},{name:'mobile',width:390,height:844}]){
   const context=await browser.newContext({viewport:{width:viewport.width,height:viewport.height},serviceWorkers:'block',bypassCSP:true});
   const errors=[];const blocked=[];
   await context.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===origin) await route.continue();
    else {if(blocked.length<30)blocked.push(url.protocol+'//'+url.host);await route.abort();}
   });
   const page=await context.newPage();
   page.on('pageerror',error=>{if(errors.length<30) errors.push(error.message.slice(0,500));});
   page.on('console',message=>{if(message.type()==='error'&&errors.length<30) errors.push(message.text().slice(0,500));});
   const response=await page.goto(origin+input.path,{waitUntil:'domcontentloaded',timeout:20000});
   await page.waitForTimeout(500);
   await page.addScriptTag({path:axePath});
   const violations=await page.evaluate(async()=>{
    const result=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21aa']}});
    return result.violations.slice(0,50).map(item=>({id:item.id,impact:item.impact,description:item.description,nodes:item.nodes.length}));
   });
   const horizontalOverflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1);
   const shot=await page.screenshot({fullPage:false,animations:'disabled',timeout:10000});
   if(shot.length>2*1024*1024)throw Error('Screenshot exceeds artifact limit');
   report.screenshots.push({name:viewport.name+'.png',data:shot.toString('base64')});
   report.viewports.push({...viewport,http_status:response?.status()??null,console_errors:errors,blocked_origins:blocked,violations,horizontal_overflow:horizontalOverflow});
   await context.close();
  }
  process.stdout.write(JSON.stringify(report));
 } finally {await browser.close();}
})().catch(error=>{process.stderr.write(String(error.message).slice(0,2000));process.exitCode=1;});
`;
