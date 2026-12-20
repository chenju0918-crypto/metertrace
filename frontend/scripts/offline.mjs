// Build a single, network-free sample. Never copy this file into the Forge resource.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const read = (p) => readFileSync(p, 'utf8');
const files = readdirSync('dist-sandbox/assets');
const assets = (ext) => {
  const paths = files.filter((f) => f.endsWith(ext));
  assert.equal(paths.length, 1, 'Expected a single ' + ext + ' bundle');
  return read('dist-sandbox/assets/' + paths[0]);
};
const css = assets('.css');
const js = assets('.js');
assert.ok(!/url\((?!["']?data:)/.test(css), 'All fonts must be embedded');
assert.ok(
  !/import\s*\(|<script src|__bridge\.callBridge/.test(js),
  'No remote code or Forge bridge in this build',
);
assert.ok(js.includes('Offline sample'));
const licenses = [
  'react',
  'react-dom',
  'scheduler',
  'lucide-react',
  '@fontsource/ibm-plex-sans',
  '@fontsource/ibm-plex-mono',
]
  .map((id) => id + '\n' + read('node_modules/' + id + '/LICENSE'))
  .join('\n\n');
const notice =
  'Sample readings adapted from V E, S., Shin, C., & Cho, Y. (2021). Steel Industry Energy Consumption [Dataset]. UCI. https://doi.org/10.24432/C52G8C (CC BY 4.0, https://creativecommons.org/licenses/by/4.0/). Times, NMI, quality codes and faults are simulated.';
const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; connect-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>MeterTrace | Offline replay</title>
<style>${css}</style>
</head>
<body>
<noscript>Enable JavaScript to run these sample calculations in your browser.</noscript>
<div id="root"></div>
<script type="text/plain" id="third-party-notices">${[read('../LICENSE'), notice, licenses].join('\n\n').replaceAll('</script', '<\\/script')}</script>
<script>${js.replaceAll('</script', '<\\/script')}</script>
</body>
</html>
`;
writeFileSync('dist-sandbox/MeterTrace-Replay.html', html);
console.log('Offline replay ready (' + Buffer.byteLength(html) + ' bytes).');
