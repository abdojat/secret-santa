import { test, expect } from '@playwright/test';
const password='browser-gift-2026';
async function auth(page, username, signup=true) {
  await page.getByRole('button',{name:signup?'Sign up':/Log in/}).first().click();
  const dialog=page.getByRole('dialog');
  if(signup) await dialog.getByLabel('Display name',{exact:true}).fill('Merry');
  await dialog.getByLabel('Username',{exact:true}).fill(username);
  await dialog.getByLabel('Password',{exact:true}).fill(password);
  if(signup) await dialog.getByLabel('Confirm password',{exact:true}).fill(password);
  await dialog.getByRole('button',{name:signup?'Create account':/^Log in/}).click();
  await expect(dialog).toBeHidden();
}
async function join(page){await page.getByRole('button',{name:/^Join Room/}).click();await expect(page.getByRole('heading',{name:'Browser family'})).toBeVisible();}

test('isolated browsers preserve invitations, synchronize rooms and reveal only their own recipient',async({browser})=>{
  const contexts=await Promise.all(Array.from({length:4},()=>browser.newContext({reducedMotion:'reduce'})));
  const [host,a,b,device]=await Promise.all(contexts.map(context=>context.newPage()));
  try {
    await host.goto('/');await auth(host,'browser_host');
    await host.getByRole('button',{name:'Create a Room'}).click();
    await host.getByLabel('Room name',{exact:true}).fill('Browser family');
    await host.getByRole('button',{name:'Create my room'}).click();
    await expect(host.getByRole('heading',{name:'Browser family'})).toBeVisible();
    const invitation=host.url();
    await a.goto(invitation);await expect(a.getByText('YOU’RE INVITED')).toBeVisible();
    await a.reload();await auth(a,'browser_alice');await join(a);
    await b.goto(invitation);await auth(b,'browser_bob');await join(b);
    await a.reload();await expect(a.getByRole('heading',{name:"Who's in?"})).toBeVisible();
    await device.goto(invitation);await auth(device,'browser_alice',false);
    await expect(device.getByRole('heading',{name:"Who's in?"})).toBeVisible();
    await device.getByRole('button',{name:'Back to Home'}).click();
    await expect(device.getByRole('heading',{name:'Browser family'})).toBeVisible();
    await device.getByRole('button',{name:'Open Room'}).click();
    await device.getByRole('button',{name:'Back to Home'}).click();
    await device.goBack();await expect(device.getByRole('heading',{name:"Who's in?"})).toBeVisible();
    await device.goForward();await expect(device.getByRole('heading',{name:'My Rooms'})).toBeVisible();
    await expect(host.getByText('@browser_alice',{exact:true})).toBeVisible();
    const aliceRow=host.locator('li').filter({hasText:'@browser_alice'});
    await aliceRow.getByRole('button',{name:'Remove Merry'}).click();
    await host.getByRole('dialog').getByRole('button',{name:'Remove participant'}).click();
    await expect(a).toHaveURL(/\/$/);await expect(a.getByRole('heading',{name:'My Rooms'})).toBeVisible();
    await a.goto(invitation);await join(a);
    await b.getByRole('button',{name:'Leave Room',exact:true}).click();
    await b.getByRole('dialog').getByRole('button',{name:'Leave Room',exact:true}).click();
    await expect(b).toHaveURL(/\/$/);await b.goto(invitation);await join(b);
    await contexts[1].setOffline(true);await a.waitForFunction(()=>!navigator.onLine);
    const revalidated=a.waitForResponse(response=>/\/api\/rooms\/[A-Z0-9]{6}$/.test(response.url())&&response.status()===200);
    await contexts[1].setOffline(false);await a.evaluate(()=>window.dispatchEvent(new Event('focus')));await revalidated;
    await expect(a.getByRole('heading',{name:"Who's in?"})).toBeVisible();
    await host.getByRole('button',{name:'Start Secret Santa'}).click();
    await host.getByRole('button',{name:'Yes, start the draw'}).click();
    const recipients=[];
    for(const page of [host,a,b]){
      await page.getByRole('button',{name:'Open your Secret Santa present'}).click();
      await expect(page.locator('.recipient-name')).toHaveText('Merry');
      recipients.push(await page.locator('.reveal-card > p').filter({hasText:/^@browser_/}).textContent());
      expect(await page.locator('.reveal-card').textContent()).not.toContain('Your lucky someone');
    }
    expect(new Set(recipients).size).toBe(3);
    await host.getByRole('button',{name:'Delete Room',exact:true}).click();
    await host.getByRole('dialog').getByRole('button',{name:'Delete Room',exact:true}).click();
    await Promise.all([host,a,b].map(page=>expect(page).toHaveURL(/\/$/)));
  } finally {await Promise.all(contexts.map(context=>context.close()));}
});

test('cross-tab logout, temporary outage, mobile layout and expired sessions',async({browser})=>{
  const context=await browser.newContext({reducedMotion:'reduce',viewport:{width:375,height:812}});
  const page=await context.newPage();
  try {
    await page.goto('/');await auth(page,'mobile_host');
    const tab=await context.newPage();await tab.goto('/');await expect(tab.getByRole('heading',{name:'My Rooms'})).toBeVisible();
    await page.getByRole('button',{name:'Log out',exact:true}).click();
    await expect(tab.getByRole('button',{name:'Log in',exact:true})).toBeVisible();
    await auth(tab,'mobile_host',false);
    await tab.route('**/api/rooms/mine',route=>route.abort());
    await tab.getByRole('button',{name:'Refresh',exact:true}).click();
    await expect(tab.getByRole('button',{name:'Log out',exact:true})).toBeVisible();
    await tab.unroute('**/api/rooms/mine');
    await tab.getByRole('button',{name:'Create a Room'}).click();
    const dialog=tab.getByRole('dialog');await dialog.getByLabel('Room name',{exact:true}).fill('Mobile');
    await dialog.getByRole('button',{name:'Create my room'}).click();
    await expect(tab.getByRole('heading',{name:'Mobile'})).toBeVisible();
    expect(await tab.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
    await tab.request.post('/__test/expire');
    await tab.reload();
    await expect(tab.getByRole('button',{name:'Log in to join'})).toBeVisible();
    expect(tab.url()).toContain('/room/');
  }finally{await context.close();}
});

test('authentication dialogs trap focus and clear passwords when closed',async({page})=>{
  await page.goto('/');await page.getByRole('button',{name:'Log in',exact:true}).click();
  await page.getByLabel('Password',{exact:true}).fill('private-password');
  await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button',{name:'Log in',exact:true}).click();
  await expect(page.getByLabel('Password',{exact:true})).toHaveValue('');
  const dialog=page.getByRole('dialog');await dialog.getByRole('button',{name:'Sign up',exact:true}).focus();
  await page.keyboard.press('Tab');await expect(dialog.getByRole('button',{name:'Close dialog'})).toBeFocused();
});


test('temporary invitation failure keeps its URL and supports retry',async({page})=>{
  await page.route('**/api/rooms/ABC123/preview',route=>route.abort());
  await page.goto('/room/ABC123');
  await expect(page.getByRole('heading',{name:'Invitation unavailable'})).toBeVisible();
  expect(page.url()).toContain('/room/ABC123');
  await page.unroute('**/api/rooms/ABC123/preview');
  await page.route('**/api/rooms/ABC123/preview',route=>route.fulfill({json:{code:'ABC123',name:'Recovered invitation',isMember:false}}));
  await page.getByRole('button',{name:'Retry invitation'}).click();
  await expect(page.getByRole('heading',{name:'Recovered invitation'})).toBeVisible();
  expect(page.url()).toContain('/room/ABC123');
});


test('switching accounts preserves the invitation and clears previous room access',async({page})=>{
  await page.goto('/');await auth(page,'switch_host');
  await page.getByRole('button',{name:'Create a Room'}).click();
  await page.getByLabel('Room name',{exact:true}).fill('Switch room');
  await page.getByRole('button',{name:'Create my room'}).click();
  await expect(page.getByRole('heading',{name:"Who's in?"})).toBeVisible();const invitation=page.url();
  await page.getByRole('button',{name:'Log out',exact:true}).click();
  await expect(page.getByRole('button',{name:'Log in to join'})).toBeVisible();expect(page.url()).toBe(invitation);
  await auth(page,'switch_guest');await expect(page.getByRole('button',{name:/^Join Room/})).toBeVisible();
  await expect(page.getByRole('button',{name:'Delete Room',exact:true})).toBeHidden();
  await page.getByRole('button',{name:/^Join Room/}).click();await expect(page.getByRole('heading',{name:"Who's in?"})).toBeVisible();
  await expect(page.getByRole('button',{name:'Leave Room',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Log out',exact:true}).click();await auth(page,'switch_host',false);
  await expect(page.getByRole('button',{name:'Delete Room',exact:true})).toBeVisible();expect(page.url()).toBe(invitation);
});
