import assert from 'node:assert/strict';
import { resolve } from 'node:path';

export async function checkPhaseThree({ call, js, until, click, button, root }) {
  const visible = text => until('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  const navigate = async (path, text) => { await js('location.hash=' + JSON.stringify(path)); await visible(text); };
  const label = title => `[...document.querySelectorAll('label')].find(el => el.firstChild?.textContent.trim() === ${JSON.stringify(title)})`;
  const field = async (title, value) => {
    const selector = title === 'Friend name' ? 'document.querySelector(\'[aria-label="Friend name"]\')' : `${label(title)}?.querySelector('input,select')`;
    await until('Boolean(' + selector + ')');
    await js(`(() => {
      const input = ${selector};
      const select = input.tagName === 'SELECT';
      Object.getOwnPropertyDescriptor(select ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true }));
    })()`);
  };
  const ready = name => until('Boolean(' + button(name) + ' && !' + button(name) + '.disabled)');
  const submit = async name => { await ready(name); await click(name); };
  const chooseOption = async (title, match) => {
    const expression = `[...(${label(title)}?.querySelector('select')?.options ?? [])].find(option => option.textContent.includes(${JSON.stringify(match)}))?.value`;
    await until('Boolean(' + expression + ')');
    await field(title, await js(expression));
  };
  const activity = async name => {
    const item = `[...document.querySelectorAll('summary')].find(el => el.textContent.includes(${JSON.stringify(name)}))`;
    await until('Boolean(' + item + ')');
    await js(item + '.click()');
  };

  await call('Page.navigate', { url: root });
  await visible('Expense Tracker');
  await navigate('/accounts', 'More finance tools');
  await activity('More finance tools');
  await visible('Trips and events');
  await navigate('/friends', 'Friends ledger');
  await field('Friend name', 'Demo Alex');
  await submit('Add friend');
  await visible('Friend saved.');
  await click('New shared expense');
  await field('Description', 'QA shared dinner');
  await field('Bill total', '101.01');
  await field('My payment account', 'upi');
  await field('Category', 'food');
  await js("[...document.querySelectorAll('fieldset label')].find(el => el.textContent.trim() === 'Demo Alex').querySelector('input').click()");
  await submit('Record shared expense');
  await visible('Shared expense recorded.');
  await visible('Owes you');

  await navigate('/trips', 'Trips and events');
  await click('New event');
  await field('Event name', 'QA weekend');
  await field('Group budget', '500');
  await submit('Save event');
  await visible('Event saved.');
  await chooseOption('Existing shared bill', 'QA shared dinner');
  await submit('Link shared bill');
  await visible('Shared bill linked.');
  await chooseOption('Existing expense', 'Canteen');
  await submit('Link existing expense');
  await visible('Expense linked.');
  await click('Review event summary');
  await until("document.querySelector('pre')?.textContent.includes('221.01') && document.querySelector('pre')?.textContent.includes('170.50')");
  await activity('QA shared dinner');
  await submit('Unlink shared bill');
  await visible('Shared bill removed from this event.');
  await click('Archive event');
  await visible('Event archived.');
  await click('Reopen event');
  await visible('Event reopened.');

  await navigate('/friends', 'Friends ledger');
  await click('Settle');
  await field('Settlement amount', '10');
  await field('Settlement account', 'upi');
  await submit('Confirm settlement');
  await visible('Settlement recorded.');
  await visible('40.51');
  await activity('Settlement received');
  await click('Reverse settlement');
  await submit('Confirm settlement reversal');
  await visible('Settlement reversed.');
  await visible('50.51');

  await navigate('/savings', 'Savings goals');
  await click('New goal');
  await field('Goal name', 'QA bicycle');
  await field('Target amount', '250');
  await field('Preferred savings account', 'bank');
  await submit('Save goal');
  await visible('Goal saved.');
  await click('Add contribution');
  await field('Savings amount', '20');
  await submit('Confirm contribution');
  await visible('Virtual earmark');
  await click('Add contribution');
  await field('Savings amount', '15');
  await field('Transfer from', 'upi');
  await submit('Confirm contribution');
  await visible('Actual transfer');
  assert.equal(await js("document.querySelector('progress').value"), 3500);
  await click('Withdraw from goal');
  await field('Savings amount', '5');
  await submit('Confirm withdrawal');
  await visible('Withdrawal recorded.');
  assert.equal(await js("document.querySelector('progress').value"), 3000);

  await navigate('/calendar', 'Expense calendar');
  const month = await js("document.querySelector('.phase-card h2').textContent");
  await click('Previous month');
  await until("document.querySelector('.phase-card h2').textContent !== " + JSON.stringify(month));
  await click('Next month');
  const currentDay = "document.querySelector('.calendar-day[aria-pressed=true]')";
  await until(currentDay + "?.getAttribute('aria-label').includes('personal spending')");
  const day = await js(currentDay + ".getAttribute('aria-label').slice(0,10)");
  await js("[...document.querySelectorAll('label')].find(el => el.textContent.includes('Show earned income')).querySelector('input').click()");
  await until(currentDay + "?.getAttribute('aria-label').includes('income')");
  await js("[...document.querySelectorAll('a')].find(el => el.textContent === 'Open this day in History').click()");
  await visible('Showing transactions for ' + day);
  await visible('QA shared dinner');
  const dinner = "[...document.querySelectorAll('button')].find(el => el.textContent.includes('QA shared dinner'))";
  await js(dinner + '.click()');
  await visible('Receipt image');
  await click('Close details');

  await navigate('/history', 'Canteen');
  const openCanteen = async () => {
    const canteen = "[...document.querySelectorAll('button')].find(el => el.textContent.includes('Canteen'))";
    await until('Boolean(' + canteen + ')');
    await js(canteen + '.click()');
    await visible('Receipt image');
  };
  await openCanteen();
  await call('DOM.enable');
  const { root: doc } = await call('DOM.getDocument');
  const { nodeId } = await call('DOM.querySelector', { nodeId: doc.nodeId, selector: '[role=dialog] input[type=file]' });
  await call('DOM.setFileInputFiles', { nodeId, files: [resolve('public/pwa-192x192.png')] });
  await submit('Attach receipt');
  await visible('Receipt attached on this device.');
  await click('Preview receipt');
  await until("Boolean(document.querySelector('[role=dialog] img[alt=\"pwa-192x192.jpg\"]')?.naturalWidth)");
  await until('Boolean(navigator.serviceWorker?.controller)');
  await call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  try {
    await call('Page.reload');
    await openCanteen();
    await until("Boolean(document.querySelector('[role=dialog] img')?.naturalWidth)");
    await click('Remove receipt');
    await click('Confirm receipt removal');
    await visible('Receipt removed.');
  } finally {
    await call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  }
  assert.equal(await js("document.querySelector('[role=dialog] img')"), null);
  console.log('Phase 3 friends, events, savings, calendar and local receipt flows passed.');
}
