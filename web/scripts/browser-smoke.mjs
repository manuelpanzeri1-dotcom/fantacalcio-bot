import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const port=4173,origin='http://127.0.0.1:'+port;
const staticServer=spawn('python3',['-m','http.server',String(port),'--directory','web'],{stdio:'ignore'});
let browser;
try{
  let ready=false;
  for(let i=0;i<60;i++){
    try{const response=await fetch(origin+'/');if(response.ok){ready=true;break;}}catch{}
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  assert.ok(ready,'The local static FantaHub server must start');
  browser=await chromium.launch({headless:true,args:['--no-sandbox']});
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const pageErrors=[];
  page.on('pageerror',error=>pageErrors.push(error.message));
  await page.route('**/api/me',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:'Sessione non attiva'})}));
  await page.route('**/api/register',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Le registrazioni pubbliche saranno aperte dopo la pubblicazione dei termini e dell’informativa privacy.'})}));
  await page.goto(origin+'/',{waitUntil:'domcontentloaded'});
  assert.equal(await page.title(),'FantaHub | Fantasy Intelligence');
  assert.equal(await page.locator('.brand').innerText().then(x=>x.includes('FantaHub')),true,'The FantaHub brand must render');
  await page.locator('#theme-toggle').click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='light');
  await page.locator('#theme-toggle').click();
  await page.waitForFunction(()=>document.documentElement.dataset.theme==='dark');
  await page.locator('#account-btn').click();
  assert.equal(await page.locator('#auth-modal').isVisible(),true,'The account modal must open');
  await page.locator('#register-tab').click();
  assert.equal(await page.locator('#name-wrap').isVisible(),true,'The registration tab must reveal the display-name field');
  await page.locator('#auth-name').fill('Browser Smoke');
  await page.locator('#auth-email').fill('browser-smoke@example.test');
  await page.locator('#auth-password').fill('browser-smoke-password');
  await page.locator('#auth-submit').click();
  await page.waitForFunction(()=>document.querySelector('#auth-message')?.textContent.includes('registrazioni pubbliche'));
  assert.ok((await page.locator('#auth-message').innerText()).includes('registrazioni pubbliche'),'The UI must show the legal registration gate returned by the API');
  await page.setViewportSize({width:390,height:844});
  const layout=await page.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(layout.scrollWidth<=layout.width+2,'The mobile page must not introduce horizontal page overflow: '+JSON.stringify(layout));
  assert.deepEqual(pageErrors,[],'The browser must not raise uncaught JavaScript errors');

  const signedInPage=await browser.newPage({viewport:{width:1440,height:900}});
  const signedInErrors=[];
  signedInPage.on('pageerror',error=>signedInErrors.push(error.message));
  await signedInPage.route('**/api/me',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({user:{id:'browser-user',email:'browser@example.test',display_name:'Browser Smoke'}})}));
  await signedInPage.route('**/api/leagues',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({leagues:[]})}));
  await signedInPage.goto(origin+'/',{waitUntil:'domcontentloaded'});
  await signedInPage.locator('#first-league-create').waitFor({state:'visible'});
  for(const section of ['dashboard','rose','listone','standings','calendar','market','radar','formation','opponent','premium','league']){
    await signedInPage.locator('.nav [data-page="'+section+'"]').click();
    await signedInPage.locator('#first-league-create').waitFor({state:'visible'});
    assert.equal(await signedInPage.locator('.nav [data-page="'+section+'"]').getAttribute('class').then(value=>value.includes('active')),true,'The '+section+' navigation item must switch the active view');
  }
  await signedInPage.setViewportSize({width:390,height:844});
  assert.equal(await signedInPage.locator('#mobile-more-menu').isVisible(),false,'The mobile overflow menu must stay hidden until requested');
  await signedInPage.locator('#mobile-more-toggle').click();
  assert.equal(await signedInPage.locator('#mobile-more-menu').isVisible(),true,'The mobile overflow menu must open from its toggle');
  await signedInPage.locator('#mobile-more-menu [data-page="standings"]').click();
  assert.equal(await signedInPage.locator('#mobile-more-menu').isVisible(),false,'Choosing a mobile menu section must close the overflow menu');
  const signedInLayout=await signedInPage.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(signedInLayout.scrollWidth<=signedInLayout.width+2,'The signed-in mobile shell must not introduce horizontal page overflow: '+JSON.stringify(signedInLayout));
  assert.deepEqual(signedInErrors,[],'The signed-in navigation must not raise uncaught JavaScript errors');
  await signedInPage.close();
  console.log('FantaHub browser smoke passed: desktop shell, theme toggle, auth/legal gate, authenticated empty-league navigation and mobile viewport.');
}finally{
  if(browser)await browser.close();
  staticServer.kill('SIGTERM');
}
