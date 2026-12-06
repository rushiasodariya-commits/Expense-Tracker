import assert from 'node:assert/strict';

export async function checkFinalAudit({ call, js, until, click, button, root, size }) {
  const visible = text => until('document.body.innerText.includes(' + JSON.stringify(text) + ')');
  const navigate = async (hash, text) => { await js('location.hash=' + JSON.stringify(hash)); await visible(text); };
  const setInput = async (selector, value) => {
    const input = `document.querySelector(${JSON.stringify(selector)})`;
    await until('Boolean(' + input + ')');
    await js(`(() => { const input = ${input};
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
  };
  await call('Page.navigate', { url: root });
  await visible('Expense Tracker');
  await size(320);
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  assert.equal(await js("matchMedia('(prefers-reduced-motion: reduce)').matches"), true);
  await navigate('/accounts', 'Accounts & Settings');
  await js("[...document.querySelectorAll('button.settings-link')].find(el => el.querySelector('strong').textContent === 'Categories').click()");
  await click('Edit Food category');
  await until("Boolean(document.querySelector('[aria-label=\"Category name\"]'))");
  assert.equal(await js("document.querySelector('[role=dialog]').scrollWidth <= document.querySelector('[role=dialog]').clientWidth + 1"), true);
  await click('Close categories');
  await js("[...document.querySelectorAll('button.settings-link')].find(el => el.querySelector('strong').textContent === 'Budgets').click()");
  await setInput('[aria-label="Budget name"]', 'Audit food budget');
  await setInput('[aria-label="Target amount"]', '0.001');
  assert.equal(await js(button('Add Budget') + '.disabled'), true);
  await setInput('[aria-label="Target amount"]', '500.01');
  await js("[...document.querySelectorAll('[role=dialog] label')].find(el => el.textContent.trim() === 'Food').querySelector('input').focus()");
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
  assert.equal(await js('document.activeElement.checked'), true);
  await click('Add Budget');
  await visible('Audit food budget');
  await visible('500.01');
  await click('Close budgets');
  await navigate('/accounts?panel=preferences', 'Home widgets');
  await js("[...document.querySelectorAll('summary')].find(el => el.textContent.trim() === 'Home widgets').click()");
  await click('Show Savings goals');
  await navigate('/', 'No open savings goals.');
  await navigate('/accounts?panel=preferences', 'App lock PIN');
  await js("[...document.querySelectorAll('summary')].find(el => el.textContent.trim() === 'App lock PIN').click()");
  await setInput('input[autocomplete=off][inputmode=numeric]', '123456');
  await setInput('label.block.mt-2:nth-of-type(2) input[autocomplete=off][inputmode=numeric]', '123456');
  await click('Enable app lock');
  await visible('Expense Tracker is locked');
  await until('Boolean(navigator.serviceWorker?.controller)');
  await call('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  try {
    await call('Page.reload');
    await visible('Expense Tracker is locked');
    await setInput('input[type=password]', '654321');
    await click('Unlock');
    await visible('Incorrect PIN.');
    await setInput('input[type=password]', '123456');
    await click('Unlock');
    await visible('Preferences');
  } finally {
    await call('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await call('Emulation.setEmulatedMedia', { features: [] });
  }
  await navigate('/analytics', 'Monthly report');
  await visible('Spending heatmap');
  console.log('Final audit passed exact budget input, keyboard category selection, 320px settings, saved widget and PIN gating after offline reload.');
}
