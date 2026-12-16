import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';

const port=4173,origin='http://127.0.0.1:'+port;
const artifactDir=process.env.RUNNER_TEMP||join(process.cwd(),'artifacts');
await mkdir(artifactDir,{recursive:true});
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
  await page.waitForFunction(()=>{const link=[...document.querySelectorAll('link[rel="stylesheet"]')].find(item=>item.href.endsWith('/fantahub-2.css'));return !!link?.sheet;});
  assert.equal(await page.title(),'FantaHub | Fantasy Intelligence');
  await page.locator('.fh-guest-hero').waitFor({state:'visible'});
  assert.ok((await page.locator('.fh-guest-hero').innerText()).includes('Tutta sotto controllo'),'The guest homepage must explain the league-intelligence product');
  const desktopNav=await page.locator('header.topbar nav.nav').evaluate(el=>{const r=el.getBoundingClientRect(),s=getComputedStyle(el);return {position:s.position,left:r.left,right:r.right,width:r.width,top:r.top}});
  assert.equal(desktopNav.position,'fixed','Desktop navigation must render as a persistent workspace rail');
  assert.ok(desktopNav.left<30&&desktopNav.width>=200&&desktopNav.width<=250,'Desktop navigation rail must stay anchored to the left edge: '+JSON.stringify(desktopNav));
  const guestCtaBackground=await page.locator('.fh-guest-hero [data-account-cta]').evaluate(el=>getComputedStyle(el).backgroundImage);
  assert.match(guestCtaBackground,/255,\s*173,\s*105/,'Guest primary CTA must use the FantaHub orange identity: '+guestCtaBackground);
  await page.screenshot({path:join(artifactDir,'fantahub-desktop-guest.png'),fullPage:true});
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
  await signedInPage.route('**/api/legends/world',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({
    profile:{club_name:'Browser Legends FC',season:1,level:1,division:'Bronze',coins:2500,reputation:0,stadium_level:1,training_level:1,academy_level:1,medical_level:1},
    players:[],market:[],matches:[],actions:[],leaderboard:[],scoutReports:[],fixtures:[],seasonHistory:[],hallOfFame:[],divisionTable:[],challenges:{incoming:[],sent:[]},staff:[],
    power:0,trainedToday:false,academyDoneToday:false,academyAvailable:false,youthDoneToday:false,youthAvailable:false,injuredCount:0,playedToday:false
  })}));
  await signedInPage.goto(origin+'/',{waitUntil:'domcontentloaded'});
  await signedInPage.locator('#first-league-create').waitFor({state:'visible'});
  await signedInPage.locator('.nav [data-page="legends"]').click();
  await signedInPage.getByRole('heading',{name:'Campioni di Legends'}).waitFor({state:'visible'});
  assert.equal(await signedInPage.locator('.lm-hero h2').innerText(),'Browser Legends FC','The independent Legends Manager must render the club profile');
  const legendsBrand=await signedInPage.locator('.brand-mark').evaluate(el=>getComputedStyle(el).backgroundImage);
  assert.match(legendsBrand,/255,\\s*179,\\s*107/,'The brand mark must use the orange identity on the authenticated app: '+legendsBrand);
  const legendsAccent=await signedInPage.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--fh-lime').trim());
  assert.equal(legendsAccent,'#ff8a32','Legacy Legends lime tokens must be remapped to orange: '+legendsAccent);
  assert.ok((await signedInPage.locator('.lm-future-note').innerText()).includes('calendario condiviso di 36 giornate'),'The Legends UI must describe implemented competitions accurately');
  assert.ok((await signedInPage.locator('.lm-future-note').innerText()).includes('scheduler esterno non ancora collegato'),'The Legends UI must disclose that fully offline scheduled advancement is not configured');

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
  await signedInPage.locator('#mobile-more-toggle').click();
  await signedInPage.locator('#mobile-more-menu [data-page="legends"]').click();
  await signedInPage.locator('.lm-hero').waitFor({state:'visible'});
  assert.ok(await signedInPage.locator('details.lm-mobile-disclosure').count()>=4,'Secondary Legends sections must collapse into mobile disclosures');
  assert.equal(await signedInPage.locator('details.lm-mobile-disclosure[open]').count(),0,'Secondary Legends sections must start collapsed on mobile');
  await signedInPage.screenshot({path:join(artifactDir,'fantahub-mobile-legends.png'),fullPage:true});
  const legendsMobileLayout=await signedInPage.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(legendsMobileLayout.scrollWidth<=legendsMobileLayout.width+2,'The independent Legends Manager must fit a mobile viewport without horizontal overflow: '+JSON.stringify(legendsMobileLayout));
  const signedInLayout=await signedInPage.evaluate(()=>({width:document.documentElement.clientWidth,scrollWidth:document.documentElement.scrollWidth}));
  assert.ok(signedInLayout.scrollWidth<=signedInLayout.width+2,'The signed-in mobile shell must not introduce horizontal page overflow: '+JSON.stringify(signedInLayout));
  assert.deepEqual(signedInErrors,[],'The signed-in navigation must not raise uncaught JavaScript errors');
  const lockedPage=await browser.newPage({viewport:{width:390,height:844}});
  const lockedErrors=[];
  lockedPage.on('pageerror',error=>lockedErrors.push(error.message));
  await lockedPage.route('**/api/me',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({user:{id:'locked-user',email:'locked@example.test',display_name:'Locked User'}})}));
  await lockedPage.route('**/api/leagues',route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({leagues:[]})}));
  await lockedPage.route('**/api/legends/world',route=>route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:'Legends Manager è incluso in Premium Lega e Pro.'})}));
  await lockedPage.goto(origin+'/',{waitUntil:'domcontentloaded'});
  await lockedPage.locator('#mobile-more-toggle').click();
  await lockedPage.locator('#mobile-more-menu [data-page="legends"]').click();
  await lockedPage.locator('#legends-premium-cta').waitFor({state:'visible'});
  assert.ok((await lockedPage.locator('#page-content').innerText()).includes('Premium Lega'),'An account without Legends entitlement must receive a clear Premium upgrade path');
  assert.equal(await lockedPage.locator('#legends-premium-cta').innerText(),'Crea o unisciti a una lega','A user without a league must be guided to create or join one before buying Premium Lega');
  await lockedPage.locator('#legends-premium-cta').click();
  await lockedPage.locator('#first-league-create').waitFor({state:'visible'});
  assert.deepEqual(lockedErrors,[],'The locked Legends upgrade screen and its next step must not raise uncaught JavaScript errors');
  await lockedPage.close();
  await signedInPage.close();
  console.log('FantaHub browser smoke passed: desktop shell, theme toggle, auth/legal gate, authenticated empty-league navigation and mobile viewport.');
}finally{
  if(browser)await browser.close();
  staticServer.kill('SIGTERM');
}
