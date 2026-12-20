// Exercises the exact single-file replay through the DOM. No Jira credentials.
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM, VirtualConsole } from 'jsdom';
import axe from 'axe-core';

const html = readFileSync('dist-sandbox/MeterTrace-Replay.html', 'utf8');
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
async function fixture(t, hash = '#cutover-offset-6', expected = '3.000 kWh on the wrong register') {
  const errors = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => errors.push(e.message));
  const dom = new JSDOM(html, {
    url: 'https://example.test/metertrace/' + hash,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(w) {
      Object.assign(w, { TextEncoder, TextDecoder, structuredClone });
      w.fetch = () => {
        throw new Error('Unexpected network request');
      };
    },
  });
  t.after(() => dom.window.close());
  const d = dom.window.document;
  const find = (name) => {
    const b = Array.from(d.querySelectorAll('button')).find(
      (b) => b.textContent.trim() === name || b.getAttribute('aria-label') === name,
    );
    assert.ok(b, 'Expected button ' + name);
    return b;
  };
  const press = async (name) => {
    const b = find(name);
    assert.ok(!b.disabled);
    b.click();
    await settle();
    assert.deepEqual(errors, []);
  };
  const text = () => d.body.querySelector('#root').textContent;
  const headline = () => d.querySelector('h1')?.textContent;
  for (let i = 0; i < 20 && !headline() && !errors.length; i++) await settle();
  assert.deepEqual(errors, []);
  assert.equal(headline(), expected);
  return { win: dom.window, d, find, press, text, headline };
}

test('opening the replay starts with the four rows in the film', async (t) => {
  const { d, press, headline, text } = await fixture(t, '', '2.151 kWh on the wrong register');
  assert.equal(d.querySelectorAll('.slot').length, 18);
  await press('14:10');
  assert.match(headline(), /1\.087 kWh/);
  await press('Match 14:00');
  assert.match(headline(), /Every reading matches/);
  assert.match(text(), /Saved sample remains blocked/);
  await press('Discard');
  assert.match(headline(), /2\.151 kWh/);
});

test('only known fixture IDs can open a sample, even if the fragment looks like an issue', async (t) => {
  const { text } = await fixture(t, '#GRID-7');
  assert.doesNotMatch(text(), /GRID-7/);
  const other = await fixture(t, '#industrial', '75.210 kWh on the wrong register');
  assert.equal(other.d.querySelectorAll('.slot').length, 96);
});

test('single file is offline and cannot issue a Jira write', async (t) => {
  const { d, text } = await fixture(t);
  assert.match(text(), /Offline sample/);
  assert.match(d.querySelector('meta[http-equiv]').content, /connect-src 'none'/);
  assert.equal(d.querySelectorAll('link[href],script[src],iframe').length, 0);
  assert.doesNotMatch(text(), /Post evidence|Jira queues|Open Jira issue/);
  assert.ok(d.querySelector('#third-party-notices').textContent.includes('CC BY 4.0'));
});

test('preview, save, history and reset correctly separate the saved decision', async (t) => {
  const { d, press, headline, text } = await fixture(t);
  await press('10:15');
  assert.match(headline(), /1\.500 kWh/);
  assert.match(d.querySelector('.whatif .trial-result').textContent, /1\.500 kWh/);
  assert.equal(d.querySelectorAll('tbody tr').length, 3);
  await press('Match 10:00');
  assert.match(headline(), /Every reading matches/);
  assert.match(text(), /Saved sample remains blocked/);
  assert.match(d.querySelector('.whatif .trial-result').textContent, /Every reading matches/);
  assert.equal(d.querySelectorAll('tbody tr').length, 6);
  await press('Save sample revision');
  assert.match(text(), /6 readings changed/);
  assert.equal(d.querySelector('.whatif .trial-result'), null);
  await press('History');
  assert.equal(d.querySelectorAll('.revisions li').length, 2);
  await press('Reset');
  assert.match(headline(), /3\.000 kWh/);
});

test('missing slots prevent a clear verdict even when the cutover is corrected first', async (t) => {
  const { d, press, text, headline } = await fixture(t);
  await press('Missing readings');
  assert.equal(d.querySelectorAll('.slot.missing').length, 4);
  assert.match(text(), /Unknown/);
  assert.match(text(), /14:00–14:20 UTC\+10:00/);
  await press('Match 14:00');
  assert.match(headline(), /4 readings missing/);
  await press('Restore 4 readings');
  assert.match(headline(), /Every reading matches/);
  await press('Discard');
  await press('Restore 4 readings');
  assert.match(headline(), /2\.151/);
});

test('industrial load uses 96 readings and matched but opposite register deltas', async (t) => {
  const { d, win, press, text, headline } = await fixture(t);
  await press('Industrial load');
  assert.match(headline(), /75\.210/);
  assert.equal(d.querySelectorAll('.slot').length, 96);
  const slider = d.querySelector('[role=slider]');
  slider.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await settle();
  assert.match(slider.getAttribute('aria-valuetext'), /46,190 Wh/);
  await press('Zoom to cutover');
  assert.equal(d.querySelectorAll('.slot').length, 19);
  await press('Full day');
  await press('Registers');
  assert.match(text(), /\+75\.210 kWh/);
  assert.match(text(), /-75\.210 kWh/);
  await press('Source');
  assert.match(text(), /quality A/);
});

test('time zones, overlapping mappings and custom timestamps stay explicit', async (t) => {
  const { d, win, press, text, headline } = await fixture(t);
  await press('Time zones');
  assert.match(text(), /UTC\+10:00/);
  await press('Match 10:00');
  assert.match(headline(), /Every reading matches/);
  await press('Register overlap');
  assert.match(headline(), /3 overlapping/);
  await press('Enter a proposed timestamp');
  d.querySelector('input[name=time]').value = '2026-12-10T10:01:00Z';
  d.querySelector('.custom-time').dispatchEvent(
    new win.Event('submit', { bubbles: true, cancelable: true }),
  );
  await settle();
  assert.match(headline(), /Cutover inside a reading/);
});

test('a file with a blank Wh reading cannot replace the saved sample', async (t) => {
  const { d, win, press, headline } = await fixture(t);
  await press('Edit sample');
  const area = d.querySelector('textarea');
  Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set.call(
    area,
    '2026-12-10T10:00:00Z,,5',
  );
  area.dispatchEvent(new win.Event('input', { bubbles: true }));
  await settle();
  await press('Preview readings');
  assert.match(d.querySelector('[role=alert]').textContent, /Blank energy/);
  assert.match(headline(), /3\.000 kWh/);
});

test('axe DOM audit finds no serious or critical problems across four representative views', async (t) => {
  const { win, press } = await fixture(t);
  win.eval(axe.source);
  for (const name of ['Late cutover', 'Missing readings', 'Industrial load', 'Edit sample']) {
    await press(name);
    const report = await win.axe.run(win.document, { rules: { 'color-contrast': { enabled: false } } });
    const issues = report.violations
      .filter((i) => ['serious', 'critical'].includes(i.impact))
      .map((i) => i.id + ': ' + i.nodes[0].html.slice(0, 100));
    assert.equal(JSON.stringify(issues), '[]', name + ' ' + issues.join(' / '));
  }
});

test('judge guide links each visible example to the exact work order and a real export', async (t) => {
  const file = (name) => readFileSync('../judge-kit/' + name, 'utf8').trim();
  const dom = new JSDOM(file('index.html'), {
    url: 'https://example.test/metertrace/kit/',
    runScripts: 'dangerously',
    pretendToBeVisual: true,
  });
  t.after(() => dom.window.close());
  const d = dom.window.document;
  const options = d.querySelectorAll('#choices button');
  assert.equal(options.length, 7);
  const expected = ['2.151 kWh', 'Unknown', '0.000 kWh', '75.210 kWh', 'Unknown', '411 Wh', '911 Wh'];
  const names = [
    'MTR-9120_interval_reads.csv',
    'MTR-9120_missing_window.csv',
    'MTR-9120_interval_reads.csv',
    'industrial-actual-profile.csv',
    'MTR-4821_half_hour.csv',
    'MTR-4821_five_min_A.csv',
    'MTR-4821_five_min_B.csv',
  ];
  for (const [i, button] of [...options].entries()) {
    button.click();
    const plain = d.querySelector('#plain').getAttribute('href');
    const name = d.querySelector('#file').getAttribute('href');
    assert.equal(name, names[i]);
    assert.ok(file(name).length > 0);
    assert.equal(d.querySelector('#description').textContent, file(plain));
    assert.equal(d.querySelector('#amount').textContent, expected[i]);
    assert.equal(d.querySelectorAll('[aria-pressed="true"]').length, 1);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    assert.equal(d.querySelector('#try').hidden, i > 3);
  }
  assert.match(d.querySelector('meta[http-equiv]').content, /connect-src 'none'/);
  assert.equal(d.querySelectorAll('link[href],script[src],iframe').length, 0);
});

test('judge guide copies only on request and selects visible text when clipboard access fails', async (t) => {
  const copied = [];
  const dom = new JSDOM(readFileSync('../judge-kit/index.html', 'utf8'), {
    url: 'https://example.test/metertrace/kit/',
    runScripts: 'dangerously',
    beforeParse(w) {
      Object.defineProperty(w.navigator, 'clipboard', {
        value: {
          writeText: async (message) => {
            copied.push(message);
          },
        },
        configurable: true,
      });
    },
  });
  t.after(() => dom.window.close());
  const d = dom.window.document;
  const copy = (name) => d.querySelector('[data-copy="' + name + '"]').click();
  assert.deepEqual(copied, []);
  copy('summary');
  await settle();
  assert.deepEqual(copied, [d.querySelector('#summary').textContent]);
  assert.match(d.querySelector('[role=status]').textContent, /copied/);
  delete dom.window.navigator.clipboard;
  copy('description');
  await settle();
  assert.match(d.querySelector('[role=status]').textContent, /Text selected/);
  assert.equal(dom.window.getSelection().toString(), d.querySelector('#description').textContent);
  assert.equal(copied.length, 1);
});
