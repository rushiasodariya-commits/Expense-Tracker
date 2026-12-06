import assert from 'node:assert/strict';

export async function checkPhaseTwo({ call, js, until, click, button, root, putFile }) {
  const visible = text => until('document.body?.innerText.includes(' + JSON.stringify(text) + ')');
  const field = async (title, value) => {
    const selector = `[...document.querySelectorAll('label')].find(el => el.firstChild?.textContent.trim() === ${JSON.stringify(title)})`;
    await until('Boolean(' + selector + '?.querySelector("input, textarea, select"))');
    await js(String.raw`(() => {
    const label = ${selector};
    const el = label.querySelector('input, textarea, select');
    const ctor = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : el.tagName === 'SELECT' ? HTMLSelectElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(ctor.prototype, 'value').set.call(el, ${JSON.stringify(value)});
    el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input',{bubbles:true}));
  })()`);
  };
  const navigate = async (path, text) => { await js('location.hash = ' + JSON.stringify(path)); await visible(text); };
  const sample = 'A/c XX1234 debited by Rs.45.50 to Sample Corner on 30/11/2020 at 9:05 PM via UPI. UTR 123456789012. Avl Bal Rs.8,000';
  const ready = name => until('Boolean(' + button(name) + ' && !' + button(name) + '.disabled)');
  await call('Page.navigate', {url: root});
  await visible('Expense Tracker');
  await navigate('/accounts?panel=data', 'Import and sync');
  await navigate('/automation', 'Payment import');
  await field('Bank or UPI message', 'OTP 123456 for INR 500 payment');
  await click('Preview message');
  await visible('Verification messages cannot be imported.');
  await field('Bank or UPI message', sample);
  await click('Preview message');
  await visible('Review payment');
  await field('Account', 'upi');
  await field('Category', 'food');
  await js("[...document.querySelectorAll('label')].find(el=>el.textContent.includes('Remember this merchant')).querySelector('input').click()");
  await js("[...document.querySelectorAll('label')].find(el=>el.textContent.includes('Remember this account')).querySelector('input').click()");
  await ready('Confirm payment');
  await click('Confirm payment');
  await visible('Payment saved locally.');
  await field('Bank or UPI message', sample);
  await click('Preview message');
  await visible('This payment reference is already in the ledger or Trash.');
  await visible('Your confirmed merchant rule suggests Food');
  await field('Payment reference', '');
  await visible('match found.');
  assert.equal(await js(button('Confirm payment') + '.disabled'), true);

  await navigate('/accounts?panel=data', 'Import and sync');
  await click('Import Data');
  const csv = await putFile('fixture.csv', 'Date,Amount,Note,Account,Category\n2020-11-30,-45.50,Sample Corner,Bank,Food\n2020-11-30,-20.00,Mock CSV,Bank,Food\n');
  await call('DOM.enable');
  const {root: doc} = await call('DOM.getDocument');
  const {nodeId} = await call('DOM.querySelector',{nodeId:doc.nodeId,selector:'[role=dialog] input[type=file]'});
  await call('DOM.setFileInputFiles',{nodeId,files:[csv]});
  await click('Preview CSV');
  await visible('Possible duplicate');
  assert.equal(await js("[...document.querySelectorAll('[role=dialog] input[type=checkbox]')].filter(e=>e.checked).length"), 1);
  await click('Confirm CSV import');
  await visible('Import Complete');
  await click('Close');

  await navigate('/reconciliation', 'Balance reconciliation');
  await field('Account', 'cash');
  await field('Statement date', '2020-11-30');
  await field('Actual closing balance', '4490');
  await click('Compare balances');
  await visible('Difference');
  await field('Reason for adjustment', 'Mock statement correction');
  await click('Confirm adjustment');
  await visible('Adjustment recorded locally.');
  await visible('Mock statement correction');
  await click('Reverse adjustment');
  await click('Confirm reversal');
  await visible('Reversal recorded locally.');
  await visible('Reversed');

  await navigate('/automation', 'Payment import');
  await field('Bank or UPI message', 'Rs.50 debited to Mock Stream Bill on 31/01/2020. UTR 111555444777');
  await click('Preview message');
  await visible('Review payment');
  await field('Account', 'cash');
  await ready('Confirm payment');
  await click('Confirm payment');
  await visible('Payment saved locally.');

  await navigate('/subscriptions', 'Subscriptions');
  await click('Add subscription');
  await field('Name', 'Demo monthly plan');
  await field('Amount', '50');
  await field('Next due date', '2020-01-31');
  await field('Payment account', 'cash');
  await click('Save subscription');
  await visible('Subscription saved locally.');
  await click('Edit');
  await field('Name', 'Updated monthly plan');
  await click('Save subscription');
  await visible('Updated monthly plan');
  await click('Pause');
  await visible('Subscription paused.');
  await click('Resume');
  await visible('Subscription resumed.');
  await click('Record payment');
  await field('Payment date', '2020-01-31');
  await visible('Mock Stream Bill');
  const candidate = await js("[...document.querySelectorAll('option')].find(el=>el.textContent.includes('Mock Stream Bill')).value");
  await field('Possible matching payment', candidate);
  await ready('Confirm subscription payment');
  await click('Confirm subscription payment');
  await visible('Payment recorded and next due date advanced.');
  await visible('2020-02-29');
  await click('End');
  await click('Confirm end');
  await visible('Subscription ended.');
  console.log('Message import, merchant rules, CSV review, reconciliation and subscription workflows passed.');

  await navigate('/automation', 'Payment import');
  await until('Boolean(navigator.serviceWorker.controller)', 30000);
  await click('Enable incoming shares');
  await until('Boolean(' + button('Disable incoming shares') + ')');
  const send = async (text, file = false) => js(String.raw`(() => {
    const form = document.createElement('form');
    form.method='POST'; form.enctype='multipart/form-data'; form.action='receive-share';
    const input=document.createElement('input'); input.name='text'; input.value=${JSON.stringify(text)};
    form.append(input);
    if (${file}) {
      const attachment = document.createElement('input');
      attachment.name = 'image'; attachment.type = 'file';
      const data = new DataTransfer();
      data.items.add(new File(['mock invalid image'], 'sample.png', {type:'image/png'}));
      attachment.files = data.files;
      form.append(attachment);
    }
    document.body.append(form); form.submit(); return true;
  })()`);
  await send('INR 21 credited from Shared Sample on 2020-01-01');
  await visible('Review payment');
  assert.equal(await js("[...document.querySelectorAll('label')].find(el=>el.textContent.startsWith('Merchant or payee')).querySelector('input').value"), 'Shared Sample');
  await send('', true);
  await visible('The screenshot could not be read.');
  await click('Disable incoming shares');
  await until('Boolean(' + button('Enable incoming shares') + ')');
  await send('INR 21 credited from Hidden Share on 2020-01-01');
  await visible('Shared input is unavailable.');
  console.log('Opt-in service-worker share receipt and opt-out passed.');

  // Verify the Home and quick entry still render after the new workflows.
  await navigate('/', 'Expense Tracker');
  await until("document.querySelector('.phase-total')?.textContent.includes('₹')");
  await click('Add expense');
  await visible('Quick expense');
  await click('Discard draft');
  assert.ok(await js('document.documentElement.scrollWidth <= window.innerWidth'));
}
